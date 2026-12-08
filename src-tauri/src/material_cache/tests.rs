use super::*;
use format::Kind;
use scheduler::{Priority, Scheduler, STAGING_BYTES};
use std::sync::Arc;

const LAYOUT: Layout = Layout { kind: Kind::Gas, width: 32, height: 32 };
const A: Digest = [1; 32];
const B: Digest = [2; 32];
const C: Digest = [3; 32];

fn drain(store: &Store) {
    for _ in 0..32 {
        if !store.maintenance().unwrap() {
            return;
        }
    }
    panic!("maintenance did not settle");
}

fn fixture() -> (tempfile::TempDir, Store) {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::open(&temp.path().join("materials"), &[], DEFAULT_QUOTA).unwrap();
    drain(&store);
    (temp, store)
}

fn put(store: &Store, recipe: Digest, level: u8) {
    store.write(store.generation().unwrap(), recipe, LAYOUT, &vec![level; LAYOUT.bytes().unwrap()]).unwrap();
}

fn get(store: &Store, recipe: Digest) -> Option<Vec<u8>> {
    store.read(store.generation()?, recipe, LAYOUT.bytes().unwrap()).unwrap().map(|p| p.bytes)
}

#[test]
fn header_rejects_versions_codec_layout_and_unbounded_sizes() {
    let bytes = vec![11; LAYOUT.bytes().unwrap()];
    let header = Envelope::new(LAYOUT, &bytes).unwrap().encode();
    assert_eq!(Envelope::decode(&header).unwrap().decoded, hash(&bytes));
    for i in [0, 8, 10, 12, 13, 14, 15, 18, 22, 24, 28] {
        let mut invalid = header;
        invalid[i] ^= 128;
        assert!(Envelope::decode(&invalid).is_err(), "offset {i}");
    }
    assert!(Envelope::new(Layout { width: 4096, height: 4096, ..LAYOUT }, &[]).is_err());
    let stellar = Layout { kind: Kind::Stellar, ..LAYOUT };
    let packed = Envelope::new(stellar, &bytes).unwrap().encode();
    assert_eq!(Envelope::decode(&packed).unwrap().layout, stellar);
    assert_ne!(packed[15], header[15], "stellar activity is linear while gas albedo is sRGB");
    let mut obsolete = packed;
    obsolete[15] = header[15];
    assert!(Envelope::decode(&obsolete).is_err());
}

#[test]
fn restart_is_byte_identical_and_recipes_share_one_object() {
    let (temp, store) = fixture();
    put(&store, A, 77);
    put(&store, B, 77);
    assert_eq!(fs::read_dir(&store.objects).unwrap().count(), 1);
    assert!(Store::open(&store.root, &[], DEFAULT_QUOTA).is_err());
    drop(store);
    let restarted = Store::open(&temp.path().join("materials"), &[], DEFAULT_QUOTA).unwrap();
    drain(&restarted);
    assert_eq!(get(&restarted, A).unwrap(), vec![77; LAYOUT.bytes().unwrap()]);
    assert_eq!(get(&restarted, A), get(&restarted, B));
    // Replacing one alias does not remove the object still owned by the other.
    put(&restarted, A, 78);
    assert_eq!(get(&restarted, B).unwrap()[0], 77);
    assert_eq!(fs::read_dir(&restarted.objects).unwrap().count(), 2);
}

#[test]
fn loss_truncation_and_same_length_corruption_become_misses() {
    let (_temp, store) = fixture();
    put(&store, A, 1);
    let generation = store.generation().unwrap();
    assert!(store.read(generation, A, 12).unwrap().is_none());
    assert!(get(&store, A).is_some());
    let object = || fs::read_dir(&store.objects).unwrap().next().unwrap().unwrap().path();
    let path = object();
    let mut bytes = fs::read(&path).unwrap();
    bytes[HEADER_BYTES] ^= 1;
    fs::write(&path, &bytes).unwrap();
    assert!(get(&store, A).is_none());
    put(&store, A, 1);
    fs::OpenOptions::new().write(true).open(object()).unwrap().set_len(12).unwrap();
    assert!(get(&store, A).is_none());
    put(&store, A, 1);
    fs::remove_file(object()).unwrap();
    assert!(get(&store, A).is_none());
    put(&store, A, 1);
    assert_eq!(get(&store, A).unwrap()[0], 1);
}

#[test]
fn restart_discards_interrupted_staging_publication_and_bad_index() {
    let (temp, store) = fixture();
    put(&store, A, 11);
    let root = store.root.clone();
    let interrupted = store.objects.join("stage-interrupted");
    fs::write(&interrupted, [1, 2]).unwrap();
    let flushed = store.objects.join("stage-flushed");
    let data = vec![12; LAYOUT.bytes().unwrap()];
    let header = Envelope::new(LAYOUT, &data).unwrap().encode();
    let raw = [&header[..], &data[..]].concat();
    fs::write(&flushed, &raw).unwrap();
    let published = store.path(&hash(&header));
    fs::write(&published, &raw).unwrap();
    drop(store);
    let restored = Store::open(&root, &[], DEFAULT_QUOTA).unwrap();
    drain(&restored);
    assert!(get(&restored, A).is_some());
    assert!(!interrupted.exists() && !flushed.exists() && !published.exists());
    drop(restored);
    fs::write(root.join(INDEX_FILES[0]), b"not a sqlite database").unwrap();
    let rebuilt = Store::open(&root, &[], DEFAULT_QUOTA).unwrap();
    drain(&rebuilt);
    assert!(get(&rebuilt, A).is_none());
    assert!(fs::read_dir(&rebuilt.objects).unwrap().next().is_none());
    drop(temp);
}

#[test]
fn reduced_quota_evicts_least_recent_and_waits_for_active_readers() {
    let (_temp, store) = fixture();
    put(&store, A, 11);
    put(&store, B, 22);
    put(&store, C, 33);
    assert!(get(&store, A).is_some());
    let mut state = store.lock().unwrap();
    let original = store.usage(&state).unwrap();
    let amount = store.charge((HEADER_BYTES + LAYOUT.bytes().unwrap()) as u64);
    state.quota = original - amount;
    drop(state);
    drain(&store);
    assert!(get(&store, B).is_none());
    assert!(get(&store, A).is_some() && get(&store, C).is_some());
    let content = hash(&Envelope::new(LAYOUT, &vec![11; LAYOUT.bytes().unwrap()]).unwrap().encode());
    store.lock().unwrap().pins.insert(content, 1);
    store.clear().unwrap();
    assert!(store.maintenance().unwrap() && store.path(&content).exists());
    store.lock().unwrap().pins.clear();
    drain(&store);
    assert!(!store.path(&content).exists());
    assert!(store.resize(0).is_err() && store.resize(21 * GIB).is_err());
    assert!(store.resize(GIB).is_ok());
}

#[test]
fn disabling_lower_quality_navigation_and_clear_reject_stale_operations() {
    let (_temp, store) = fixture();
    put(&store, A, 1);
    for action in ["disable", "low", "navigate", "clear"] {
        let stale = store.generation().unwrap();
        match action {
            "disable" => store.set_enabled(false).unwrap(),
            "low" => store.set_suspended(true).unwrap(),
            "navigate" => store.supersede().unwrap(),
            "clear" => store.clear().unwrap(),
            _ => unreachable!(),
        }
        assert!(store.read(stale, A, LAYOUT.bytes().unwrap()).unwrap().is_none());
        assert!(store.write(stale, B, LAYOUT, &vec![2; LAYOUT.bytes().unwrap()]).is_err());
        store.set_enabled(true).unwrap();
        store.set_suspended(false).unwrap();
        drain(&store);
        assert!(get(&store, B).is_none());
    }
    assert!(get(&store, A).is_none());
}

#[test]
fn interrupted_clear_stays_invalid_after_restart() {
    let (_temp, store) = fixture();
    let root = store.root.clone();
    put(&store, A, 1);
    store.clear().unwrap();
    drop(store);
    let reopened = Store::open(&root, &[], DEFAULT_QUOTA).unwrap();
    assert!(reopened.generation().is_none());
    drain(&reopened);
    assert!(get(&reopened, A).is_none());
}

#[test]
fn clear_during_read_and_staged_write_drops_deliveries_and_reservations() {
    let (_temp, store) = fixture();
    put(&store, A, 1);
    let epoch = store.generation().unwrap();
    let len = LAYOUT.bytes().unwrap();
    let pixels = store.read_with(epoch, A, len, || store.clear().unwrap()).unwrap();
    assert!(pixels.is_none());
    drain(&store);
    let epoch = store.generation().unwrap();
    let result = store.write_with(epoch, B, LAYOUT, &vec![2; len], || store.clear().unwrap());
    assert!(result.is_err());
    assert_eq!(store.lock().unwrap().reserved, 0);
    drain(&store);
    assert!(fs::read_dir(&store.objects).unwrap().next().is_none());
}

#[test]
fn roots_are_owned_local_independent_and_protect_catalogue_bytes() {
    let (temp, store) = fixture();
    let catalog = temp.path().join("catalog.sqlite");
    let journal = temp.path().join("journals");
    let catalogue_db = Connection::open(&catalog).unwrap();
    catalogue_db
        .execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE history (body INTEGER); INSERT INTO history VALUES(42);")
        .unwrap();
    let catalogue_files = [catalog.clone(), catalog.with_extension("sqlite-wal"), catalog.with_extension("sqlite-shm")];
    let catalogue_before = catalogue_files.each_ref().map(|path| fs::read(path).unwrap());
    fs::create_dir(&journal).unwrap();
    let protected = [catalog.clone(), journal.clone()];
    assert!(Store::open(&journal.join("cache"), &protected, DEFAULT_QUOTA).is_err());
    assert!(Store::open(temp.path(), &protected, DEFAULT_QUOTA).is_err());
    assert!(Store::open(&store.objects.join("nested-cache"), &protected, DEFAULT_QUOTA).is_err());
    let foreign = temp.path().join("foreign");
    fs::create_dir(&foreign).unwrap();
    fs::write(foreign.join("keep"), b"keep").unwrap();
    assert!(Store::open(&foreign, &protected, DEFAULT_QUOTA).is_err());
    let junction = temp.path().join("junction");
    let status = std::process::Command::new("cmd.exe")
        .args(["/D", "/C", "mklink", "/J"])
        .arg(&junction)
        .arg(&foreign)
        .output()
        .unwrap();
    assert!(status.status.success(), "could not create isolated junction");
    assert!(Store::open(&junction.join("cache"), &protected, DEFAULT_QUOTA).is_err());
    assert!(Store::open(&junction, &protected, DEFAULT_QUOTA).is_err());
    put(&store, A, 1);
    let relocated = Store::open(&temp.path().join("relocated"), &protected, DEFAULT_QUOTA).unwrap();
    drain(&relocated);
    assert!(get(&relocated, A).is_none() && get(&store, A).is_some());
    relocated.clear().unwrap();
    drain(&relocated);
    assert_eq!(catalogue_files.map(|path| fs::read(path).unwrap()), catalogue_before);
    assert_eq!(fs::read(foreign.join("keep")).unwrap(), b"keep");
}

#[test]
fn refused_disk_reservations_and_permission_failures_preserve_index() {
    use std::os::windows::fs::OpenOptionsExt;
    let (_temp, store) = fixture();
    assert_eq!(reserve(10 * GIB), 5 * GIB);
    assert_eq!(reserve(160 * GIB), 8 * GIB);
    assert_eq!(reserve(400 * GIB), 10 * GIB);
    put(&store, A, 5);
    let generation = store.generation().unwrap();
    let path = fs::read_dir(&store.objects).unwrap().next().unwrap().unwrap().path();
    let locked = OpenOptions::new().read(true).share_mode(0).open(path).unwrap();
    assert!(store.read(generation, A, LAYOUT.bytes().unwrap()).is_err());
    drop(locked);
    assert!(get(&store, A).is_some());
    store.lock().unwrap().reserved = 20 * GIB;
    assert!(store.write(generation, B, LAYOUT, &vec![7; LAYOUT.bytes().unwrap()]).is_err());
    store.lock().unwrap().reserved = 0;
    assert!(get(&store, B).is_none());
}

#[test]
fn sqlite_full_rejects_publication_and_reopens_with_committed_objects() {
    let (temp, store) = fixture();
    assert!(volume(&temp.path().join("unavailable")).is_err());
    put(&store, A, 11);
    {
        let state = store.lock().unwrap();
        let pages: u32 = state.db.pragma_query_value(None, "page_count", |row| row.get(0)).unwrap();
        state.db.pragma_update(None, "max_page_count", pages).unwrap();
    }
    let epoch = store.generation().unwrap();
    let mut rejected = None;
    for mark in 1u8..=254 {
        let recipe = hash(&[mark]);
        let payload = vec![mark; LAYOUT.bytes().unwrap()];
        if let Err(error) = store.write(epoch, recipe, LAYOUT, &payload) {
            assert!(error.to_string().contains("database or disk is full"), "{error}");
            assert!(get(&store, recipe).is_none());
            rejected = Some(recipe);
            break;
        }
    }
    let rejected = rejected.expect("the isolated SQLite page limit must force a full error");
    let root = store.root.clone();
    assert_eq!(store.lock().unwrap().reserved, 0);
    drop(store);
    let reopened = Store::open(&root, &[], DEFAULT_QUOTA).unwrap();
    drain(&reopened);
    assert!(get(&reopened, rejected).is_none());
    assert_eq!(get(&reopened, A).unwrap()[0], 11);
    let indexed: u32 =
        reopened.lock().unwrap().db.query_row("SELECT COUNT(*) FROM objects", [], |row| row.get(0)).unwrap();
    assert_eq!(fs::read_dir(&reopened.objects).unwrap().count(), indexed as usize);
}

#[test]
fn queue_priority_cancellation_and_read_coalescing_keep_hard_bounds() {
    tauri::async_runtime::block_on(async {
        use std::time::Duration;
        let (_temp, store) = fixture();
        put(&store, A, 31);
        let store = Arc::new(store);
        let gate = Scheduler::new(1);
        let slot = gate.acquire(Priority::Scene, true, format::MAX_PIXELS).await.unwrap();
        let background = tokio::spawn({
            let gate = gate.clone();
            async move { gate.acquire(Priority::Background, true, format::MAX_PIXELS).await.unwrap() }
        });
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(gate.acquire(Priority::Background, true, format::MAX_PIXELS).await.is_err());
        let mut readers = Vec::new();
        for _ in 0..2 {
            let gate = gate.clone();
            let store = store.clone();
            readers.push(tokio::spawn(async move {
                let epoch = store.generation().unwrap();
                gate.read(store, epoch, A, LAYOUT.bytes().unwrap(), Priority::Selected).await.unwrap()
            }));
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
        drop(slot);
        let first = tokio::time::timeout(Duration::from_secs(2), readers.remove(0)).await.unwrap().unwrap();
        let second = tokio::time::timeout(Duration::from_secs(2), readers.remove(0)).await.unwrap().unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        assert!(first.as_ref().as_ref().iter().all(|&byte| byte == 31));
        const {
            assert!(3 * format::MAX_PIXELS <= STAGING_BYTES);
        }
        assert!(!background.is_finished());
        drop((first, second));
        let admitted = tokio::time::timeout(Duration::from_secs(2), background).await.unwrap().unwrap();
        drop(admitted);
        assert!(gate.acquire(Priority::Selected, false, LAYOUT.bytes().unwrap()).await.is_ok());
    });
}

#[test]
fn thirty_two_queued_reads_and_two_active_buffers_are_enforced() {
    tauri::async_runtime::block_on(async {
        use std::time::Duration;
        let gate = Scheduler::new(2);
        let bytes = format::MAX_PIXELS;
        let one = gate.acquire(Priority::Scene, false, bytes).await.unwrap();
        let two = gate.acquire(Priority::Scene, false, bytes).await.unwrap();
        let pending: Vec<_> = (0..32)
            .map(|_| {
                let gate = gate.clone();
                tokio::spawn(async move { gate.acquire(Priority::Background, false, bytes).await })
            })
            .collect();
        tokio::time::timeout(Duration::from_secs(2), async {
            while gate.counts().1 != 32 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(gate.counts(), (2, 32, 2 * bytes));
        assert!(gate.acquire(Priority::Selected, false, bytes).await.is_err());
        for task in pending {
            task.abort();
            assert!(task.await.err().unwrap().is_cancelled());
        }
        drop((one, two));
        assert_eq!(gate.counts(), (0, 0, 0));
    });
}
