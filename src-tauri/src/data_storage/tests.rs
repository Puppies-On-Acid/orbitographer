use super::*;

const ADDRESS: &str = "18446744073709551610";

struct Fixture {
    _root: tempfile::TempDir,
    config: PathBuf,
    default_db: PathBuf,
    journal: PathBuf,
    moved: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let base = canonical_display(root.path()).unwrap();
        let journal = base.join("journal test");
        fs::create_dir(&journal).unwrap();
        Self {
            _root: root,
            config: base.join("profile"),
            default_db: base.join("app data"),
            journal,
            moved: base.join("catalog destination"),
        }
    }

    fn storage(&self) -> DataStorage {
        DataStorage::with_paths(self.config.clone(), self.default_db.clone(), self.journal.clone(), None, None)
    }

    fn connect(&self, storage: &DataStorage) -> DataConnection {
        assert!(!storage.connection().unwrap().configured);
        storage.apply(&self.journal, &self.default_db, false).unwrap()
    }

    fn setup_file(&self) -> PathBuf {
        self.config.join(CONFIG_NAME)
    }

    fn journal(&self) {
        let log = format!(concat!(
            "{{\"timestamp\":\"2026-11-25T12:00:00Z\",\"event\":\"Location\",\"StarSystem\":\"Storage QA\",\"SystemAddress\":{0},\"StarPos\":[1,2,3]}}\n",
            "{{\"timestamp\":\"2026-11-25T12:00:01Z\",\"event\":\"Scan\",\"StarSystem\":\"Storage QA\",\"SystemAddress\":{0},\"BodyID\":0,\"BodyName\":\"Storage QA\",\"StarType\":\"O\",\"Radius\":695700000,\"StellarMass\":1}}\n"
        ), ADDRESS);
        fs::write(self.journal.join("Journal.storage-test.log"), log).unwrap();
    }
}

fn import(storage: &DataStorage) -> ImportReport {
    storage
        .with_catalog(|active, journal| catalog::import_journals_with_progress(&active.database, journal, &mut |_| {}))
        .unwrap()
}
use crate::catalog::ImportReport;

#[test]
fn bundled_sqlite_runtime_meets_the_security_baseline() {
    let connection = rusqlite::Connection::open_in_memory().unwrap();
    let version: String = connection.query_row("SELECT sqlite_version()", [], |row| row.get(0)).unwrap();
    println!("Linked bundled SQLite: {version}");
    assert!(rusqlite::version_number() >= 3_054_000, "SQLite 3.54.0 or later required; linked {version}");
}

#[test]
fn first_run_gates_catalog_and_leaves_journals_alone_until_confirmation() {
    let f = Fixture::new();
    f.journal();
    let storage = f.storage();
    assert!(storage.with_catalog(|_, _| -> Result<()> { panic!("catalog callback reached") }).is_err());
    let defaults = storage.connection().unwrap();
    assert!(!defaults.configured);
    assert_eq!(defaults.journal_directory, f.journal);
    assert_eq!(defaults.database_directory, f.default_db);
    assert!(!f.default_db.exists());
    assert!(!f.setup_file().exists());
    assert!(storage.apply(Path::new("relative"), &f.default_db, false).is_err());
    assert!(storage.apply(&f.journal.join("missing"), &f.default_db, false).is_err());
    assert!(!f.default_db.exists());
    assert!(!f.setup_file().exists());
    drop(storage); // Closing the app before confirmation leaves setup pending.
    let storage = f.storage();
    let configured = f.connect(&storage);
    assert_eq!(configured.database_path.file_name().unwrap(), DATABASE_NAME);
    assert!(f.setup_file().exists());
    assert!(catalog::get_setting(&configured.database_path, "current_address").unwrap().is_none());
    assert_eq!(import(&storage).processed_events, 2);
}

#[test]
fn legacy_upgrade_preserves_cursor_history_records_and_saved_folder() {
    let f = Fixture::new();
    f.journal();
    fs::create_dir(&f.default_db).unwrap();
    let path = f.default_db.join(DATABASE_NAME);
    catalog::initialize(&path).unwrap();
    catalog::put_setting(&path, "journal_directory", &f.journal.to_string_lossy()).unwrap();
    catalog::import_journals_with_progress(&path, &f.journal, &mut |_| {}).unwrap();
    let expected = open_readonly(&path).unwrap();
    let storage = f.storage();
    let active = storage.connection().unwrap();
    assert!(active.configured);
    assert_eq!(active.database_path, path);
    assert_eq!(active.journal_directory, f.journal);
    assert_eq!(import(&storage).processed_events, 0);
    assert!(f.setup_file().exists());
    for table in ["systems", "bodies", "cursors", "system_history", "record_metrics", "record_system_metrics"] {
        let sql = format!("SELECT COUNT(*) FROM {table}");
        assert!(expected.query_row(&sql, [], |row| row.get::<_, i64>(0)).unwrap() > 0, "{table}");
    }
    assert_eq!(catalog::get_setting(&path, "current_address").unwrap().as_deref(), Some(ADDRESS));
}

#[test]
fn relocation_keeps_uncheckpointed_wal_data_and_reopens_the_copy() {
    let f = Fixture::new();
    f.journal();
    let storage = f.storage();
    let original = f.connect(&storage).database_path;
    assert_eq!(import(&storage).processed_events, 2);
    let writer = open_readwrite(&original).unwrap();
    writer.execute_batch("PRAGMA wal_autocheckpoint=0; PRAGMA user_version=17; CREATE TABLE qa_wal (address TEXT PRIMARY KEY, payload BLOB);").unwrap();
    writer.execute("INSERT INTO qa_wal VALUES (?1, x'cafef00d')", [ADDRESS]).unwrap();
    assert!(fs::metadata(sidecar(&original, "-wal")).unwrap().len() > 32);

    let new = storage.apply(&f.journal, &f.moved, false).unwrap();
    assert_eq!(new.database_path, f.moved.join(DATABASE_NAME));
    assert!(original.is_file());
    assert_eq!(catalog::get_setting(&new.database_path, "current_address").unwrap().as_deref(), Some(ADDRESS));
    assert_eq!(import(&storage).processed_events, 0);
    let copy = open_readonly(&new.database_path).unwrap();
    let row: (String, String) =
        copy.query_row("SELECT address,hex(payload) FROM qa_wal", [], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
    assert_eq!(row, (ADDRESS.into(), "CAFEF00D".into()));
    assert_eq!(copy.query_row("PRAGMA user_version", [], |row| row.get::<_, u32>(0)).unwrap(), 17);
    drop(copy);
    drop(writer);
    drop(storage);
    assert_eq!(f.storage().connection().unwrap().database_path, new.database_path);
}

#[test]
fn conflicts_and_orphaned_sidecars_keep_the_original_active() {
    let f = Fixture::new();
    let storage = f.storage();
    let original = f.connect(&storage).database_path;
    let config = fs::read(f.setup_file()).unwrap();
    fs::create_dir(&f.moved).unwrap();
    let destination = f.moved.join(DATABASE_NAME);
    fs::write(&destination, b"other catalog").unwrap();
    assert!(storage.apply(&f.journal, &f.moved, false).is_err());
    assert_eq!(fs::read(&destination).unwrap(), b"other catalog");
    fs::remove_file(&destination).unwrap();
    fs::write(sidecar(&destination, "-wal"), b"other WAL").unwrap();
    assert!(storage.apply(&f.journal, &f.moved, false).is_err());
    assert!(!destination.exists());
    assert_eq!(fs::read(f.setup_file()).unwrap(), config);
    assert_eq!(storage.connection().unwrap().database_path, original);
}

#[test]
fn migration_waits_for_catalog_users_and_can_be_cancelled() {
    let f = Fixture::new();
    let storage = f.storage();
    let original = f.connect(&storage).database_path;
    std::thread::scope(|scope| {
        let (entered, ready) = std::sync::mpsc::channel();
        let (release, finish) = std::sync::mpsc::channel();
        let reader = scope.spawn(|| {
            storage
                .with_catalog(move |_, _| -> Result<()> {
                    entered.send(()).unwrap();
                    finish.recv().unwrap();
                    Ok(())
                })
                .unwrap()
        });
        ready.recv_timeout(Duration::from_secs(3)).unwrap();
        let writer = scope.spawn(|| storage.apply(&f.journal, &f.moved, false));
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while !storage.is_changing() && std::time::Instant::now() < deadline {
            std::thread::yield_now();
        }
        assert!(storage.with_catalog(|_, _| Ok::<_, String>(())).is_err());
        assert!(storage.cancel());
        release.send(()).unwrap();
        reader.join().unwrap();
        assert!(writer.join().unwrap().unwrap_err().to_string().contains("cancelled"));
    });
    assert_eq!(storage.connection().unwrap().database_path, original);
    assert!(!f.moved.exists());
}

#[cfg(windows)]
#[test]
fn failed_atomic_config_replacement_removes_the_unpublished_copy() {
    use std::os::windows::fs::OpenOptionsExt;
    let f = Fixture::new();
    let storage = f.storage();
    let original = f.connect(&storage).database_path;
    let config = fs::read(f.setup_file()).unwrap();
    // Read sharing without delete sharing blocks Windows atomic replacement.
    let held = OpenOptions::new().read(true).share_mode(1).open(f.setup_file()).unwrap();
    let failure = storage.apply(&f.journal, &f.moved, false).unwrap_err().to_string();
    assert!(failure.contains("Cannot save"), "{failure}");
    assert_eq!(storage.connection().unwrap().database_path, original);
    drop(held);
    assert_eq!(fs::read(f.setup_file()).unwrap(), config);
    assert!(!f.moved.join(DATABASE_NAME).exists());
    assert!(original.exists());
}

#[test]
fn configured_missing_database_fails_closed_and_keeps_the_config() {
    let f = Fixture::new();
    let storage = f.storage();
    let path = f.connect(&storage).database_path;
    drop(storage);
    let before = fs::read(f.setup_file()).unwrap();
    fs::rename(&path, f.default_db.join("recovery.sqlite3")).unwrap();
    assert!(f.storage().connection().unwrap_err().to_string().contains("Catalog not found"));
    assert!(!path.exists());
    assert_eq!(fs::read(f.setup_file()).unwrap(), before);
}

#[test]
fn explicit_existing_custom_catalog_is_neither_replaced_nor_silently_adopted() {
    let f = Fixture::new();
    fs::create_dir(&f.moved).unwrap();
    let path = f.moved.join(DATABASE_NAME);
    catalog::initialize(&path).unwrap();
    catalog::put_setting(&path, "current_address", ADDRESS).unwrap();
    let storage = f.storage();
    assert!(!storage.connection().unwrap().configured);
    assert!(storage.apply(&f.journal, &f.moved, false).is_err());
    let connection = storage.apply(&f.journal, &f.moved, true).unwrap();
    assert_eq!(connection.database_path, path);
    assert_eq!(catalog::get_setting(&path, "current_address").unwrap().as_deref(), Some(ADDRESS));
    assert!(!f.default_db.exists());
}

#[test]
fn concurrent_profiles_are_excluded_and_debug_overrides_do_not_persist_setup() {
    let f = Fixture::new();
    let storage = f.storage();
    let active = f.connect(&storage);
    assert!(f.storage().connection().unwrap_err().to_string().contains("Close any other"));
    let debug_db = f.moved.join("disposable.sqlite3");
    let debug = DataStorage::with_paths(
        f.config.join("debug"),
        f.default_db.clone(),
        f.journal.clone(),
        Some(debug_db.clone()),
        Some(f.journal.clone()),
    );
    assert_eq!(debug.connection().unwrap().database_path, debug_db);
    assert!(debug.connection().unwrap().database_override);
    assert!(!f.config.join("debug").exists());
    assert!(debug.apply(&f.journal, &f.default_db, false).is_err());
    assert!(active.database_path.exists());
}

#[test]
fn changing_journal_folder_preserves_history_and_override_precedence() {
    let f = Fixture::new();
    f.journal();
    let storage = DataStorage::with_paths(
        f.config.clone(),
        f.default_db.clone(),
        f.journal.clone(),
        None,
        Some(f.journal.clone()),
    );
    let path = f.connect(&storage).database_path;
    assert_eq!(import(&storage).processed_events, 2);
    let other = f.moved.join("chosen journal");
    fs::create_dir_all(&other).unwrap();
    let saved = storage.apply(&other, &f.default_db, false).unwrap();
    assert_eq!(saved.journal_directory, other);
    assert_eq!(saved.effective_journal_directory, f.journal);
    assert_eq!(saved.database_path, path);
    assert_eq!(import(&storage).processed_events, 0);
    drop(storage);
    assert_eq!(f.storage().connection().unwrap().effective_journal_directory, other);
    assert_eq!(catalog::get_setting(&path, "current_address").unwrap().as_deref(), Some(ADDRESS));
}
