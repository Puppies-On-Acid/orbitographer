//! SQLite contention during journal import (Package C-R). Package C reproduced
//! two transient failures with the production importer: `SQLITE_BUSY` while
//! another connection held the write lock, and `SQLITE_BUSY_SNAPSHOT` when a
//! competing commit landed after the import had started reading. Both came
//! from promoting a deferred read transaction to a write transaction, which
//! SQLite refuses at once instead of waiting for the busy timeout.
//!
//! Synthetic journals only; every catalog is a disposable temporary file.
use super::*;
use rusqlite::ErrorCode;
use std::io::Write;
use std::time::{Duration, Instant};

/// Above 2^63: exact 64-bit identity must survive every retry path.
const ADDRESS: &str = "18446744073709551610";

struct Fixture {
    _root: tempfile::TempDir,
    dir: PathBuf,
    db: PathBuf,
    journal: PathBuf,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().to_path_buf();
    let db = dir.join("contention.sqlite3");
    let journal = dir.join("Journal.2026-11-28T000000.01.log");
    fs::write(
        &journal,
        format!(
            "{}\n{}\n",
            format_args!(r#"{{"timestamp":"2026-11-28T00:00:00Z","event":"Location","SystemAddress":{ADDRESS},"StarSystem":"Contention"}}"#),
            format_args!(r#"{{"timestamp":"2026-11-28T00:01:00Z","event":"Scan","SystemAddress":{ADDRESS},"BodyID":1,"BodyName":"Contention 1","PlanetClass":"Rocky body","Radius":1000.0,"Parents":[{{"Star":0}}]}}"#),
        ),
    )
    .unwrap();
    initialize(&db).unwrap();
    assert_eq!(import_journals_with_progress(&db, &dir, &mut |_| {}).unwrap().processed_events, 2);
    Fixture { _root: root, dir, db, journal }
}

impl Fixture {
    fn append_scan(&self, body: i64) {
        let line = format!(
            r#"{{"timestamp":"2026-11-28T00:0{body}:00Z","event":"Scan","SystemAddress":{ADDRESS},"BodyID":{body},"BodyName":"Contention {body}","PlanetClass":"Icy body","Radius":2000.0,"Parents":[{{"Star":0}}]}}"#
        );
        fs::OpenOptions::new().append(true).open(&self.journal).unwrap().write_all((line + "\n").as_bytes()).unwrap();
    }
    /// Cursor bytes, body rows and the journal length: what must stay atomic.
    fn state(&self) -> (i64, i64, u64) {
        let conn = open(&self.db).unwrap();
        let cursor = conn.query_row("SELECT COALESCE(SUM(byte_offset),0) FROM cursors", [], |row| row.get(0)).unwrap();
        let bodies =
            conn.query_row("SELECT COUNT(*) FROM bodies WHERE system_address=?1", [ADDRESS], |row| row.get(0)).unwrap();
        (cursor, bodies, fs::metadata(&self.journal).unwrap().len())
    }
    fn body_ids(&self) -> Vec<i64> {
        let mut ids: Vec<i64> = get_system(&self.db, ADDRESS).unwrap().bodies.iter().map(|body| body.id).collect();
        ids.sort_unstable();
        ids
    }
    /// Another connection that holds the catalog's write lock until dropped.
    fn writer(&self) -> Connection {
        let conn = Connection::open(&self.db).unwrap();
        conn.execute_batch("BEGIN IMMEDIATE").unwrap();
        conn
    }
}

#[test]
fn overlapping_native_refreshes_wait_for_the_active_import_before_opening_sqlite() {
    use crate::CatalogRefreshGate;
    use std::sync::mpsc;

    let fx = fixture();
    fx.append_scan(2);
    let gate = CatalogRefreshGate::default();
    let (active_tx, active_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let (attempt_tx, attempt_rx) = mpsc::channel();
    let (entered_tx, entered_rx) = mpsc::channel();

    let (first_count, second_count) = std::thread::scope(|scope| {
        let first_gate = &gate;
        let first_db = &fx.db;
        let journal_dir = &fx.dir;
        let first = scope.spawn(move || {
            let _guard = first_gate.lock().unwrap();
            let mut announced = false;
            let report = import_journals_with_progress(first_db, journal_dir, &mut |_| {
                if !announced {
                    announced = true;
                    active_tx.send(()).unwrap();
                    release_rx.recv_timeout(Duration::from_secs(15)).unwrap();
                }
            })
            .unwrap();
            report.processed_events
        });
        active_rx.recv_timeout(Duration::from_secs(15)).unwrap();
        let second = scope.spawn(|| {
            attempt_tx.send(()).unwrap();
            let _guard = gate.lock().unwrap();
            entered_tx.send(()).unwrap();
            import_journals_with_progress(&fx.db, &fx.dir, &mut |_| {}).unwrap().processed_events
        });
        attempt_rx.recv_timeout(Duration::from_secs(15)).unwrap();
        let early = entered_rx.recv_timeout(Duration::from_millis(150));
        // Release even if a regression lets the second worker enter early.
        release_tx.send(()).unwrap();
        assert!(matches!(early, Err(mpsc::RecvTimeoutError::Timeout)));
        entered_rx.recv_timeout(Duration::from_secs(15)).unwrap();
        (first.join().unwrap(), second.join().unwrap())
    });
    assert_eq!((first_count, second_count), (1, 0));
    assert_eq!(fx.body_ids(), [1, 2]);
    let (cursor, bodies, length) = fx.state();
    assert_eq!((cursor as u64, bodies), (length, 2));
    assert_eq!(get_system(&fx.db, ADDRESS).unwrap().address, ADDRESS);
}

#[test]
fn import_waits_for_a_briefly_held_writer_then_commits_once() {
    let fx = fixture();
    fx.append_scan(2);
    let holder = fx.writer();
    let release = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        holder.execute_batch("COMMIT").unwrap();
    });
    let started = Instant::now();
    let report = import_journals_with_progress(&fx.db, &fx.dir, &mut |_| {}).expect("the import waits for the lock");
    release.join().unwrap();
    assert!(started.elapsed() >= Duration::from_millis(250), "the import should have waited for the writer");
    assert_eq!(report.processed_events, 1);
    assert_eq!(fx.body_ids(), [1, 2]);
    let (cursor, bodies, length) = fx.state();
    assert_eq!((cursor as u64, bodies), (length, 2));
    // Repeated polling never duplicates the committed event.
    assert_eq!(import_journals_with_progress(&fx.db, &fx.dir, &mut |_| {}).unwrap().processed_events, 0);
    assert_eq!(fx.state(), (cursor, 2, length));
}

#[test]
fn a_competing_commit_cannot_invalidate_the_import_snapshot() {
    let fx = fixture();
    fx.append_scan(3);
    let mut competitor: Option<rusqlite::Result<usize>> = None;
    let report = import_journals_with_progress(&fx.db, &fx.dir, &mut |step| {
        // The first progress event comes after the import has read its cursors
        // and before it writes anything: the window that produced BUSY_SNAPSHOT.
        if competitor.is_none() && step.phase == "Reading Elite Dangerous journals" {
            let other = Connection::open(&fx.db).unwrap();
            competitor = Some(other.execute("INSERT INTO settings(key,value) VALUES('competitor','1')", []));
        }
    })
    .expect("a competing writer must not invalidate the import");
    let attempt = competitor.expect("the import reported reading progress");
    assert_eq!(
        attempt.unwrap_err().sqlite_error_code(),
        Some(ErrorCode::DatabaseBusy),
        "the import holds the write lock for its whole transaction"
    );
    assert_eq!(report.processed_events, 1);
    assert_eq!(fx.body_ids(), [1, 3]);
    let (cursor, _, length) = fx.state();
    assert_eq!(cursor as u64, length);
    // Once the import commits, the other writer proceeds normally.
    Connection::open(&fx.db).unwrap().execute("INSERT INTO settings(key,value) VALUES('competitor','1')", []).unwrap();
}

#[test]
fn persistent_contention_fails_cleanly_and_the_next_poll_imports_exactly_once() {
    let fx = fixture();
    fx.append_scan(4);
    let before = fx.state();
    let holder = fx.writer();
    for _ in 0..3 {
        let started = Instant::now();
        let error = import_journals_within(&fx.db, &fx.dir, Duration::from_millis(150), &mut |_| {})
            .err()
            .expect("the lock is still held");
        let waited = started.elapsed();
        assert!(waited >= Duration::from_millis(120) && waited < Duration::from_secs(5), "bounded wait: {waited:?}");
        let message = error.to_string();
        assert!(message.contains("catalog database stayed locked"), "{message}");
        assert!(message.contains("retry"), "{message}");
        // Nothing was committed: rows and cursor move together or not at all.
        assert_eq!(fx.state(), before);
    }
    drop(holder);
    assert_eq!(import_journals_with_progress(&fx.db, &fx.dir, &mut |_| {}).unwrap().processed_events, 1);
    assert_eq!(import_journals_with_progress(&fx.db, &fx.dir, &mut |_| {}).unwrap().processed_events, 0);
    assert_eq!(fx.body_ids(), [1, 4]);
    let (cursor, bodies, length) = fx.state();
    assert_eq!((cursor as u64, bodies), (length, 2));
    assert_eq!(get_system(&fx.db, ADDRESS).unwrap().address, ADDRESS);
}

#[test]
fn unrelated_database_failures_keep_their_own_message() {
    let fx = fixture();
    fx.append_scan(5);
    let before = fx.state();
    let conn = Connection::open(&fx.db).unwrap();
    conn.execute_batch(
        "CREATE TRIGGER synthetic_failure BEFORE UPDATE ON cursors BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;",
    )
    .unwrap();
    let message = import_journals_with_progress(&fx.db, &fx.dir, &mut |_| {})
        .err()
        .expect("the trigger fails the import")
        .to_string();
    assert!(message.contains("synthetic failure") && !message.contains("locked"), "{message}");
    assert_eq!(fx.state(), before);
    conn.execute_batch("DROP TRIGGER synthetic_failure").unwrap();
    assert_eq!(import_journals_with_progress(&fx.db, &fx.dir, &mut |_| {}).unwrap().processed_events, 1);
}

/// WAL investigation: ordinary commands open a connection per call and drop
/// it before returning, so none of them can keep a read snapshot that holds
/// back a checkpoint. A pinned reader (the Package C experiment) still does.
#[test]
fn ordinary_commands_leave_no_reader_holding_back_a_checkpoint() {
    let fx = fixture();
    // Keep one idle connection open so the WAL file persists between calls.
    let observer = Connection::open(&fx.db).unwrap();
    let checkpoint = |conn: &Connection| -> (i64, i64, i64) {
        conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
    };
    fx.append_scan(6);
    import_journals_with_progress(&fx.db, &fx.dir, &mut |_| {}).unwrap();
    search_systems(&fx.db, "Contention", 0, 20, &ContentsFilter::default()).unwrap();
    get_system(&fx.db, ADDRESS).unwrap();
    get_setting(&fx.db, "current_address").unwrap();
    crate::records::available(&fx.db).unwrap();
    crate::records::badges(&fx.db, ADDRESS, crate::records::RecordBadgeMode::Notable).unwrap();
    import_journals_with_progress(&fx.db, &fx.dir, &mut |_| {}).unwrap();
    assert_eq!(checkpoint(&observer).0, 0, "no command may leave a reader behind");

    // Control: a reader that keeps its snapshot blocks a complete checkpoint.
    let reader = Connection::open(&fx.db).unwrap();
    reader.execute_batch("BEGIN").unwrap();
    let _: i64 = reader.query_row("SELECT COUNT(*) FROM bodies", [], |row| row.get(0)).unwrap();
    fx.append_scan(7);
    import_journals_with_progress(&fx.db, &fx.dir, &mut |_| {}).unwrap();
    assert_eq!(checkpoint(&observer).0, 1, "a pinned reader holds back the checkpoint");
    reader.execute_batch("COMMIT").unwrap();
    assert_eq!(checkpoint(&observer), (0, 0, 0), "the checkpoint completes once the reader releases it");
}
