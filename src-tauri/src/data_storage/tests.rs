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
        storage.apply(&self.journal, &self.default_db, false, false).unwrap()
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
    assert!(storage.apply(Path::new("relative"), &f.default_db, false, false).is_err());
    assert!(storage.apply(&f.journal.join("missing"), &f.default_db, false, false).is_err());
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

    let new = storage.apply(&f.journal, &f.moved, false, false).unwrap();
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
    assert!(storage.apply(&f.journal, &f.moved, false, false).is_err());
    assert_eq!(fs::read(&destination).unwrap(), b"other catalog");
    fs::remove_file(&destination).unwrap();
    fs::write(sidecar(&destination, "-wal"), b"other WAL").unwrap();
    assert!(storage.apply(&f.journal, &f.moved, false, false).is_err());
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
        let writer = scope.spawn(|| storage.apply(&f.journal, &f.moved, false, false));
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
    let failure = storage.apply(&f.journal, &f.moved, false, false).unwrap_err().to_string();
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
    let recovery_storage = f.storage();
    let state = recovery_storage.connection().unwrap();
    assert!(!state.configured);
    assert_eq!(state.journal_directory, f.journal);
    let recovery = state.recovery.expect("missing catalog enters recovery");
    assert_eq!(recovery.reason, "missing");
    assert!(!recovery.saved_catalog_present);
    assert!(recovery.message.contains("Catalog not found"), "{}", recovery.message);
    assert_eq!(recovery.saved_database_path, path);
    assert!(recovery_storage.with_catalog(|_, _| Ok::<_, String>(())).is_err());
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
    assert!(storage.apply(&f.journal, &f.moved, false, false).is_err());
    let connection = storage.apply(&f.journal, &f.moved, true, false).unwrap();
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
    assert!(debug.apply(&f.journal, &f.default_db, false, false).is_err());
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
    let saved = storage.apply(&other, &f.default_db, false, false).unwrap();
    assert_eq!(saved.journal_directory, other);
    assert_eq!(saved.effective_journal_directory, f.journal);
    assert_eq!(saved.database_path, path);
    assert_eq!(import(&storage).processed_events, 0);
    drop(storage);
    assert_eq!(f.storage().connection().unwrap().effective_journal_directory, other);
    assert_eq!(catalog::get_setting(&path, "current_address").unwrap().as_deref(), Some(ADDRESS));
}

#[cfg(unix)]
#[test]
fn failed_atomic_config_replacement_removes_the_unpublished_copy_unix() {
    use std::os::unix::fs::PermissionsExt;
    let f = Fixture::new();
    let storage = f.storage();
    let original = f.connect(&storage).database_path;
    let config = fs::read(f.setup_file()).unwrap();
    // Make the config directory read-only so NamedTempFile::new_in fails (non-root).
    fs::set_permissions(&f.config, fs::Permissions::from_mode(0o500)).unwrap();
    let probe = NamedTempFile::new_in(&f.config);
    if probe.is_ok() {
        // Running as root bypasses mode 0o500; restore permissions and skip assertion.
        let _ = fs::set_permissions(&f.config, fs::Permissions::from_mode(0o700));
        return;
    }
    let failure = storage.apply(&f.journal, &f.moved, false, false).unwrap_err().to_string();
    fs::set_permissions(&f.config, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(!failure.is_empty());
    assert_eq!(storage.connection().unwrap().database_path, original);
    assert_eq!(fs::read(f.setup_file()).unwrap(), config);
    assert!(!f.moved.join(DATABASE_NAME).exists());
    assert!(original.exists());
}

#[test]
fn parse_steam_library_folders_handles_modern_legacy_escaped_and_rejects_relative() {
    let vdf = r#"
"libraryfolders"
{
    // comment line
    "0"
    {
        "path"		"/home/.../.local/share/Steam"
        "label"		""
    }
    "1"
    {
        "path"		"/mnt/nvme/Steam Library/Games"
    }
    "2"		"/media/cmdr/My \"Drive\"/SteamLibrary"
    "3"		"relative/should/be/ignored"
    "4"		"C:\\Windows\\NotPosix"
}
"#;
    let parsed = parse_steam_library_folders(vdf);
    assert_eq!(
        parsed,
        vec![
            PathBuf::from("/home/.../.local/share/Steam"),
            PathBuf::from("/mnt/nvme/Steam Library/Games"),
            PathBuf::from("/media/cmdr/My \"Drive\"/SteamLibrary"),
        ]
    );
}

#[test]
fn linux_proton_discovery_handles_single_flatpak_extra_library_and_ambiguity() {
    let root = tempfile::tempdir().unwrap();
    let home = canonical_display(root.path()).unwrap();

    // 0 candidates: falls back to editable conventional primary Steam Proton path
    let (default_none, cands_none) = discover_linux_journal_candidates(&home);
    assert!(cands_none.is_empty());
    assert_eq!(default_none, proton_journal_subpath(&home.join(".local/share/Steam")));

    // Single native Steam Proton candidate: auto-selected unambiguously
    let steam_root = home.join(".local/share/Steam");
    let steam_journals = proton_journal_subpath(&steam_root);
    fs::create_dir_all(&steam_journals).unwrap();
    #[cfg(unix)]
    {
        // Symlinked alias (~/.steam/steam -> ~/.local/share/Steam) must deduplicate to ONE candidate
        fs::create_dir_all(home.join(".steam")).unwrap();
        std::os::unix::fs::symlink(&steam_root, home.join(".steam/steam")).unwrap();
    }
    let (default_one, cands_one) = discover_linux_journal_candidates(&home);
    assert_eq!(cands_one.len(), 1);
    assert_eq!(default_one, canonical_display(&steam_journals).unwrap());

    // Add a second distinct candidate via Flatpak Steam -> must NOT silently guess
    let flatpak_journals = proton_journal_subpath(&home.join(".var/app/com.valvesoftware.Steam/.local/share/Steam"));
    fs::create_dir_all(&flatpak_journals).unwrap();
    let (default_multi, cands_multi) = discover_linux_journal_candidates(&home);
    assert_eq!(cands_multi.len(), 2);
    assert_eq!(default_multi, PathBuf::new(), "ambiguous multiple candidates must not silently pick one");

    // Additional Steam library via libraryfolders.vdf (POSIX absolute paths on Unix)
    #[cfg(unix)]
    {
        let extra_lib = home.join("External Games/Steam Library");
        let extra_journals = proton_journal_subpath(&extra_lib);
        fs::create_dir_all(&extra_journals).unwrap();
        fs::create_dir_all(steam_root.join("steamapps")).unwrap();
        let vdf = format!(
            "\"libraryfolders\"\n{{\n  \"0\"\n  {{\n    \"path\" \"{}\"\n  }}\n  \"1\"\n  {{\n    \"path\" \"{}\"\n  }}\n}}\n",
            steam_root.display(),
            extra_lib.display()
        );
        fs::write(steam_root.join("steamapps/libraryfolders.vdf"), vdf).unwrap();
        let (default_three, cands_three) = discover_linux_journal_candidates(&home);
        assert_eq!(cands_three.len(), 3);
        assert_eq!(default_three, PathBuf::new());
        assert!(cands_three.contains(&canonical_display(&extra_journals).unwrap()));
    }
}

#[test]
fn manual_custom_wine_prefix_with_spaces_reads_journals_without_modifying_them() {
    let f = Fixture::new();
    let wine_journals = f
        .moved
        .join("Custom Wine Prefix")
        .join("drive_c")
        .join("users")
        .join("cmdr")
        .join("Saved Games")
        .join("Frontier Developments")
        .join("Elite Dangerous");
    fs::create_dir_all(&wine_journals).unwrap();
    let log_path = wine_journals.join("Journal.2026-12-07T120000.01.log");
    let raw = format!(
        "{{\"timestamp\":\"2026-12-07T12:00:00Z\",\"event\":\"Location\",\"StarSystem\":\"Linux Prefix\",\"SystemAddress\":{ADDRESS},\"StarPos\":[10,20,30]}}\n"
    );
    fs::write(&log_path, &raw).unwrap();
    let before = fs::read(&log_path).unwrap();

    // Ambiguous candidates force explicit selection until the user enters a path
    let storage = DataStorage::with_paths_and_candidates(
        f.config.clone(),
        f.default_db.clone(),
        PathBuf::new(),
        vec![f.journal.clone(), wine_journals.clone()],
        None,
        None,
    );
    let initial = storage.connection().unwrap();
    assert!(!initial.configured);
    assert_eq!(initial.journal_candidates.len(), 2);
    assert!(storage.apply(Path::new(""), &f.default_db, false, false).is_err());

    let connected = storage.apply(&wine_journals, &f.default_db, false, false).unwrap();
    assert!(connected.configured);
    assert_eq!(import(&storage).processed_events, 1);
    assert_eq!(fs::read(&log_path).unwrap(), before, "journal files must stay strictly read-only");
    assert_eq!(catalog::get_setting(&connected.database_path, "current_address").unwrap().as_deref(), Some(ADDRESS));
}

#[cfg(unix)]
#[test]
fn unix_symlinks_inaccessible_journals_and_private_config_permissions_behave_safely() {
    use std::os::unix::fs::PermissionsExt;
    let f = Fixture::new();
    let link_journal = f.moved.join("linked journal");
    fs::create_dir_all(&f.moved).unwrap();
    std::os::unix::fs::symlink(&f.journal, &link_journal).unwrap();
    f.journal();

    let storage = f.storage();
    assert!(!storage.connection().unwrap().configured);
    // Newly created config directory is owner-only (0700) on Unix
    let mode = fs::metadata(&f.config).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o700);

    // Symlinked journal directory resolves canonically and imports cleanly
    let connected = storage.apply(&link_journal, &f.default_db, false, false).unwrap();
    assert_eq!(connected.journal_directory, f.journal);
    assert_eq!(import(&storage).processed_events, 2);

    // Inaccessible directory (0000) is rejected cleanly when non-root
    let locked_dir = f.moved.join("no-access");
    fs::create_dir(&locked_dir).unwrap();
    fs::set_permissions(&locked_dir, fs::Permissions::from_mode(0o000)).unwrap();
    let readable = fs::read_dir(&locked_dir).is_ok();
    if !readable {
        let err = storage.apply(&locked_dir, &f.default_db, false, false).unwrap_err().to_string();
        assert!(err.contains("Cannot read the journal folder"), "{err}");
    }
    let _ = fs::set_permissions(&locked_dir, fs::Permissions::from_mode(0o700));
}

#[cfg(target_os = "linux")]
#[test]
fn linux_vdf_discovery_skips_fifo_and_oversized_and_follows_legitimate_symlinks() {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let root = tempfile::tempdir().unwrap();
    let home = canonical_display(root.path()).unwrap();

    // Create a real POSIX FIFO at steamapps/libraryfolders.vdf (must NOT block!).
    let steam_root = home.join(".local/share/Steam");
    fs::create_dir_all(steam_root.join("steamapps")).unwrap();
    fs::create_dir_all(steam_root.join("config")).unwrap();
    let fifo_path = steam_root.join("steamapps/libraryfolders.vdf");
    let c_fifo = CString::new(fifo_path.as_os_str().as_bytes()).unwrap();
    // SAFETY: `c_fifo` is a valid NUL-terminated path inside our disposable tempdir.
    assert_eq!(unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o600) }, 0, "mkfifo failed");

    // Create a legitimate symlinked config/libraryfolders.vdf pointing to a regular VDF file.
    let extra_lib = home.join("External/SteamLibrary");
    let extra_journals = proton_journal_subpath(&extra_lib);
    fs::create_dir_all(&extra_journals).unwrap();
    let real_vdf = home.join("real-libraryfolders.vdf");
    let vdf_text =
        format!("\"libraryfolders\"\n{{\n  \"0\"\n  {{\n    \"path\" \"{}\"\n  }}\n}}\n", extra_lib.display());
    fs::write(&real_vdf, vdf_text).unwrap();
    std::os::unix::fs::symlink(&real_vdf, steam_root.join("config/libraryfolders.vdf")).unwrap();

    // Create an oversized regular VDF (> MAX_VDF_BYTES) under ~/.steam/debian-installation.
    let debian_root = home.join(".steam/debian-installation");
    fs::create_dir_all(debian_root.join("steamapps")).unwrap();
    let huge_vdf = " ".repeat(MAX_VDF_BYTES + 1024);
    fs::write(debian_root.join("steamapps/libraryfolders.vdf"), huge_vdf).unwrap();

    // Run discovery in a worker thread with a hard 2-second timeout to prove FIFO never blocks.
    let (tx, rx) = std::sync::mpsc::channel();
    let home_clone = home.clone();
    std::thread::spawn(move || {
        let _ = tx.send(discover_linux_journal_candidates(&home_clone));
    });
    let (default, candidates) =
        rx.recv_timeout(Duration::from_secs(2)).expect("Steam VDF discovery must never block on a FIFO");
    assert_eq!(candidates, vec![canonical_display(&extra_journals).unwrap()]);
    assert_eq!(default, canonical_display(&extra_journals).unwrap());
}

#[cfg(target_os = "linux")]
#[test]
fn linux_private_config_dir_validates_safety_without_modifying_parent_permissions() {
    use std::os::unix::fs::PermissionsExt;
    let temp = tempfile::tempdir().unwrap();
    let base = canonical_display(temp.path()).unwrap();
    let parent = base.join("xdg-config-parent");
    fs::create_dir(&parent).unwrap();
    fs::set_permissions(&parent, fs::Permissions::from_mode(0o755)).unwrap();

    // 1. Creating app-owned config leaf sets 0700 on leaf and never chmods parent.
    let config_dir = parent.join("orbitographer");
    let storage = DataStorage::with_paths(config_dir.clone(), base.join("db"), base.join("journals"), None, None);
    assert!(!storage.connection().unwrap().configured);
    assert_eq!(fs::metadata(&config_dir).unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(fs::metadata(&parent).unwrap().permissions().mode() & 0o777, 0o755);
    drop(storage);

    // 2. Group/world-writable pre-existing config directory fails closed.
    let unsafe_dir = parent.join("world-writable");
    fs::create_dir(&unsafe_dir).unwrap();
    fs::set_permissions(&unsafe_dir, fs::Permissions::from_mode(0o777)).unwrap();
    let bad_storage = DataStorage::with_paths(unsafe_dir, base.join("db2"), base.join("journals"), None, None);
    assert!(bad_storage.connection().is_err());

    // 3. Symlinked config directory fails closed.
    let target_dir = parent.join("real-target");
    fs::create_dir(&target_dir).unwrap();
    fs::set_permissions(&target_dir, fs::Permissions::from_mode(0o700)).unwrap();
    let link_dir = parent.join("symlink-config");
    std::os::unix::fs::symlink(&target_dir, &link_dir).unwrap();
    let link_storage = DataStorage::with_paths(link_dir, base.join("db3"), base.join("journals"), None, None);
    assert!(link_storage.connection().is_err());
}

#[test]
fn recovery_locate_moved_catalog_requires_confirmation_and_preserves_data() {
    let f = Fixture::new();
    f.journal();
    let storage = f.storage();
    let original = f.connect(&storage).database_path;
    assert_eq!(import(&storage).processed_events, 2);
    drop(storage);

    // Move the catalog and remove its original folder, preserving data-connection.json.
    fs::create_dir_all(&f.moved).unwrap();
    let relocated = f.moved.join(DATABASE_NAME);
    fs::rename(&original, &relocated).unwrap();
    let _ = fs::remove_dir_all(&f.default_db);
    let before_config = fs::read(f.setup_file()).unwrap();
    let journal_before = fs::read(f.journal.join("Journal.storage-test.log")).unwrap();

    let storage = f.storage();
    let state = storage.connection().unwrap();
    assert!(!state.configured);
    assert_eq!(state.journal_directory, f.journal);
    let rec = state.recovery.as_ref().expect("recovery expected");
    assert_eq!(rec.reason, "missing");
    assert!(rec.message.contains("saved folder no longer exists"), "{}", rec.message);

    // Unconfirmed replacement must fail without touching config.
    assert!(storage.apply(&f.journal, &f.moved, true, false).unwrap_err().to_string().contains("Confirm replacing"));
    assert_eq!(fs::read(f.setup_file()).unwrap(), before_config);

    // Selecting a nonexistent folder for locate-existing must fail without creating it.
    let missing_dir = f.moved.join("does-not-exist");
    assert!(storage.apply(&f.journal, &missing_dir, true, true).is_err());
    assert!(!missing_dir.exists());
    assert_eq!(fs::read(f.setup_file()).unwrap(), before_config);

    // Explicit confirmation opens the moved catalog, preserves records & journal folder.
    let recovered = storage.apply(&f.journal, &f.moved, true, true).unwrap();
    assert!(recovered.configured);
    assert!(recovered.recovery.is_none());
    assert_eq!(recovered.database_path, relocated);
    assert_eq!(recovered.journal_directory, f.journal);
    assert_eq!(catalog::get_setting(&relocated, "current_address").unwrap().as_deref(), Some(ADDRESS));
    assert_eq!(import(&storage).processed_events, 0);
    assert_eq!(fs::read(f.journal.join("Journal.storage-test.log")).unwrap(), journal_before);
}

#[test]
fn recovery_create_new_catalog_after_intentional_deletion_requires_confirmation() {
    let f = Fixture::new();
    f.journal();
    let custom_journal = f.moved.join("saved-journals");
    fs::create_dir_all(&custom_journal).unwrap();
    fs::copy(f.journal.join("Journal.storage-test.log"), custom_journal.join("Journal.storage-test.log")).unwrap();

    let storage = f.storage();
    assert!(!storage.connection().unwrap().configured);
    let initial = storage.apply(&custom_journal, &f.default_db, false, false).unwrap();
    drop(storage);

    // Simulate user removing catalog directory while data-connection.json survives uninstall/reinstall.
    fs::remove_dir_all(&f.default_db).unwrap();
    let before_config = fs::read(f.setup_file()).unwrap();

    let storage = f.storage();
    let state = storage.connection().unwrap();
    assert!(!state.configured);
    assert_eq!(state.journal_directory, custom_journal);
    assert_eq!(state.recovery.as_ref().unwrap().reason, "missing");

    // Must not create a database without explicit confirmation.
    let fresh_dir = f.moved.join("fresh-catalog");
    assert!(storage.apply(&custom_journal, &fresh_dir, false, false).is_err());
    assert!(!fresh_dir.exists());
    assert_eq!(fs::read(f.setup_file()).unwrap(), before_config);

    // Confirmed creation succeeds and preserves journal directory.
    let created = storage.apply(&custom_journal, &fresh_dir, false, true).unwrap();
    assert!(created.configured);
    assert!(created.recovery.is_none());
    assert_eq!(created.database_path, fresh_dir.join(DATABASE_NAME));
    assert_eq!(created.journal_directory, custom_journal);
    assert_ne!(created.database_path, initial.database_path);
    assert_eq!(import(&storage).processed_events, 2);
}

#[test]
fn recovery_try_again_succeeds_after_file_restored_without_changing_config() {
    let f = Fixture::new();
    f.journal();
    let storage = f.storage();
    let path = f.connect(&storage).database_path;
    assert_eq!(import(&storage).processed_events, 2);
    drop(storage);

    let backup = f.default_db.join("temporarily-offline.sqlite3");
    fs::rename(&path, &backup).unwrap();
    let before_config = fs::read(f.setup_file()).unwrap();

    let storage = f.storage();
    let state = storage.connection().unwrap();
    assert!(!state.configured);
    assert_eq!(state.recovery.as_ref().unwrap().reason, "missing");

    // Restore the catalog and click Try again (re-calling connection()).
    fs::rename(&backup, &path).unwrap();
    let retried = storage.connection().unwrap();
    assert!(retried.configured);
    assert!(retried.recovery.is_none());
    assert_eq!(retried.database_path, path);
    assert_eq!(fs::read(f.setup_file()).unwrap(), before_config);
    assert_eq!(import(&storage).processed_events, 0);
}

#[cfg(windows)]
#[test]
fn recovery_detects_disconnected_drive_and_preserves_config() {
    let f = Fixture::new();
    let missing_drive = (b'D'..=b'Z')
        .rev()
        .map(|letter| PathBuf::from(format!("{}:\\", letter as char)))
        .find(|root| fs::metadata(root).is_err());
    let Some(drive) = missing_drive else {
        return;
    };
    fs::create_dir_all(&f.config).unwrap();
    let offline_dir = drive.join("Elite").join("Orbitographer Beta");
    let raw = serde_json::to_vec(&SavedConnection {
        version: 1,
        journal_directory: f.journal.clone(),
        database_directory: offline_dir.clone(),
    })
    .unwrap();
    fs::write(f.setup_file(), &raw).unwrap();

    let storage = f.storage();
    let state = storage.connection().unwrap();
    assert!(!state.configured);
    assert_eq!(state.journal_directory, f.journal);
    let rec = state.recovery.expect("disconnected drive enters recovery");
    assert_eq!(rec.reason, "disconnected");
    assert!(!rec.saved_catalog_present);
    assert_eq!(rec.saved_database_path, offline_dir.join(DATABASE_NAME));
    assert_eq!(rec.default_database_directory, f.default_db);
    assert_eq!(fs::read(f.setup_file()).unwrap(), raw);
}

#[test]
fn recovery_detects_locked_inaccessible_and_corrupted_catalogs_and_protects_files() {
    let f = Fixture::new();
    f.journal();
    let storage = f.storage();
    let path = f.connect(&storage).database_path;
    assert_eq!(import(&storage).processed_events, 2);
    drop(storage);
    let before_config = fs::read(f.setup_file()).unwrap();

    // 1. Locked catalog (another process holds the catalog lease lock).
    let held_lease = catalog_lease(&path).unwrap();
    let storage = f.storage();
    let locked = storage.connection().unwrap();
    assert!(!locked.configured);
    assert_eq!(locked.recovery.as_ref().unwrap().reason, "locked");
    assert!(locked.recovery.as_ref().unwrap().saved_catalog_present);
    assert_eq!(fs::read(f.setup_file()).unwrap(), before_config);
    drop(held_lease);
    // Try again after lock is released opens cleanly.
    let reopened = storage.connection().unwrap();
    assert!(reopened.configured);
    drop(storage);

    // 2. Inaccessible catalog (read-only database file).
    let mut perms = fs::metadata(&path).unwrap().permissions();
    perms.set_readonly(true);
    fs::set_permissions(&path, perms).unwrap();
    let storage = f.storage();
    let inaccessible = storage.connection().unwrap();
    assert!(!inaccessible.configured);
    assert_eq!(inaccessible.recovery.as_ref().unwrap().reason, "inaccessible");
    assert!(inaccessible.recovery.as_ref().unwrap().saved_catalog_present);
    assert_eq!(fs::read(f.setup_file()).unwrap(), before_config);
    let mut writable = fs::metadata(&path).unwrap().permissions();
    #[allow(clippy::permissions_set_readonly_false)]
    writable.set_readonly(false);
    fs::set_permissions(&path, writable).unwrap();
    assert!(storage.connection().unwrap().configured);
    drop(storage);

    // 3. Corrupted catalog (non-SQLite bytes): detected, never overwritten, recovery to unused folder works.
    let corrupt_bytes = b"not a sqlite database - preserve for user backup";
    fs::write(&path, corrupt_bytes).unwrap();
    let storage = f.storage();
    let corrupted = storage.connection().unwrap();
    assert!(!corrupted.configured);
    assert_eq!(corrupted.recovery.as_ref().unwrap().reason, "corrupted");
    assert!(corrupted.recovery.as_ref().unwrap().saved_catalog_present);
    // Creating a new catalog in the same folder MUST fail and MUST NOT overwrite the corrupted file.
    assert!(storage.apply(&f.journal, &f.default_db, false, true).is_err());
    assert_eq!(fs::read(&path).unwrap(), corrupt_bytes);
    assert_eq!(fs::read(f.setup_file()).unwrap(), before_config);
    // Locating the corrupted file MUST also fail without altering it or data-connection.json.
    assert!(storage.apply(&f.journal, &f.default_db, true, true).is_err());
    assert_eq!(fs::read(&path).unwrap(), corrupt_bytes);
    assert_eq!(fs::read(f.setup_file()).unwrap(), before_config);
    // Creating a new catalog in an unused folder succeeds while preserving the corrupted file intact.
    let fresh = f.moved.join("replacement");
    let replaced = storage.apply(&f.journal, &fresh, false, true).unwrap();
    assert!(replaced.configured);
    assert_eq!(replaced.database_path, fresh.join(DATABASE_NAME));
    assert_eq!(fs::read(&path).unwrap(), corrupt_bytes);
}

#[test]
fn recovery_detects_invalid_config_and_failed_save_preserves_original_config() {
    let f = Fixture::new();
    fs::create_dir_all(&f.config).unwrap();
    let invalid = b"{not valid json";
    fs::write(f.setup_file(), invalid).unwrap();

    let storage = f.storage();
    let state = storage.connection().unwrap();
    assert!(!state.configured);
    let rec = state.recovery.expect("invalid config enters recovery");
    assert_eq!(rec.reason, "invalidConfig");
    assert_eq!(fs::read(f.setup_file()).unwrap(), invalid);

    // Unconfirmed replacement refused; invalid file preserved.
    assert!(storage.apply(&f.journal, &f.moved, false, false).is_err());
    assert_eq!(fs::read(f.setup_file()).unwrap(), invalid);

    // Confirmed replacement creates a fresh catalog and updates config cleanly.
    let recovered = storage.apply(&f.journal, &f.moved, false, true).unwrap();
    assert!(recovered.configured);
    assert_eq!(recovered.database_path, f.moved.join(DATABASE_NAME));
}

#[cfg(windows)]
#[test]
fn failed_recovery_config_replacement_preserves_original_config_and_removes_new_file() {
    use std::os::windows::fs::OpenOptionsExt;
    let f = Fixture::new();
    let storage = f.storage();
    let path = f.connect(&storage).database_path;
    drop(storage);
    fs::remove_file(&path).unwrap();
    let before_config = fs::read(f.setup_file()).unwrap();

    let storage = f.storage();
    assert_eq!(storage.connection().unwrap().recovery.unwrap().reason, "missing");
    // Block atomic replacement of data-connection.json.
    let held = OpenOptions::new().read(true).share_mode(1).open(f.setup_file()).unwrap();
    let err = storage.apply(&f.journal, &f.moved, false, true).unwrap_err().to_string();
    assert!(err.contains("Cannot save"), "{err}");
    drop(held);
    assert_eq!(fs::read(f.setup_file()).unwrap(), before_config);
    assert!(!f.moved.join(DATABASE_NAME).exists());
    assert_eq!(storage.connection().unwrap().recovery.unwrap().reason, "missing");
}

#[test]
fn recovery_preserves_backups_rejects_wrong_schema_and_keeps_normal_reinstall_ready() {
    let f = Fixture::new();
    f.journal();
    let storage = f.storage();
    let path = f.connect(&storage).database_path;
    assert_eq!(import(&storage).processed_events, 2);
    drop(storage);

    // Normal reinstallation with retained data-connection.json and intact catalog opens Ready directly.
    let reinstall = f.storage();
    let ready = reinstall.connection().unwrap();
    assert!(ready.configured);
    assert!(ready.recovery.is_none());
    assert_eq!(ready.database_path, path);
    drop(reinstall);

    // Place a user backup beside the database and replace the live file with a valid non-Orbitographer SQLite DB.
    let backup_path = f.default_db.join("orbitographer.sqlite3.bak");
    fs::copy(&path, &backup_path).unwrap();
    let backup_bytes = fs::read(&backup_path).unwrap();
    fs::remove_file(&path).unwrap();
    let wrong_schema = rusqlite::Connection::open(&path).unwrap();
    wrong_schema.execute_batch("CREATE TABLE unrelated (id INTEGER PRIMARY KEY);").unwrap();
    drop(wrong_schema);
    let wrong_bytes = fs::read(&path).unwrap();
    let before_config = fs::read(f.setup_file()).unwrap();

    let storage = f.storage();
    let state = storage.connection().unwrap();
    assert!(!state.configured);
    let rec = state.recovery.expect("wrong-schema sqlite enters recovery");
    assert_eq!(rec.reason, "corrupted");
    assert!(rec.saved_catalog_present);
    assert!(rec.message.contains("not a valid Orbitographer catalog"), "{}", rec.message);
    // Attempting to create new catalog over the occupied folder fails and preserves both files + config.
    assert!(storage.apply(&f.journal, &f.default_db, false, true).is_err());
    assert_eq!(fs::read(&path).unwrap(), wrong_bytes);
    assert_eq!(fs::read(&backup_path).unwrap(), backup_bytes);
    assert_eq!(fs::read(f.setup_file()).unwrap(), before_config);
    // Recovering into a separate unused folder succeeds without touching backup or old file.
    let fresh = f.moved.join("clean-reinstall");
    let created = storage.apply(&f.journal, &fresh, false, true).unwrap();
    assert!(created.configured);
    assert_eq!(fs::read(&path).unwrap(), wrong_bytes);
    assert_eq!(fs::read(&backup_path).unwrap(), backup_bytes);
}

#[test]
fn startup_progress_snapshot_is_independent_of_the_session_lock() {
    let f = Fixture::new();
    let storage = f.storage();
    assert!(storage.startup_progress().is_none());
    let session = storage.session.write().unwrap();
    storage.report_startup(catalog::StartupProgress::stage("Rebuilding body classifications", true));
    storage.report_startup(catalog::StartupProgress::systems(32, 100));
    let snapshot = std::thread::scope(|scope| {
        let (sender, receiver) = std::sync::mpsc::channel();
        let storage = &storage;
        scope.spawn(move || {
            let _ = sender.send(storage.startup_progress());
        });
        let result = receiver.recv_timeout(Duration::from_secs(2));
        drop(session);
        result.unwrap().unwrap()
    });
    assert_eq!((snapshot.completed, snapshot.total), (Some(32), Some(100)));
    storage.report_startup(catalog::StartupProgress::stage("Finalizing catalog preparation", false));
    assert!(storage.startup_progress().unwrap().upgrading);
    *storage.startup_progress.lock().unwrap() = None;
    assert!(!storage.connection().unwrap().configured);
    assert!(storage.startup_progress().is_none());
}
