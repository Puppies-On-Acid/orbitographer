//! Owns native startup, the catalog leases, and the external path preference.
use crate::catalog;
use rusqlite::{
    backup::{Backup, StepResult},
    Connection, OpenFlags, TransactionBehavior,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU8, Ordering},
        Arc, Mutex, RwLock,
    },
    time::Duration,
};
use tempfile::NamedTempFile;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const DATABASE_NAME: &str = "orbitographer.sqlite3";
const CONFIG_NAME: &str = "data-connection.json";
const ACTIVE: u8 = 0;
const CANCELLED: u8 = 1;
const COMMITTING: u8 = 2;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedConnection {
    version: u32,
    journal_directory: PathBuf,
    database_directory: PathBuf,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataConnection {
    pub configured: bool,
    pub journal_directory: PathBuf,
    pub database_directory: PathBuf,
    pub database_path: PathBuf,
    pub effective_journal_directory: PathBuf,
    pub database_override: bool,
}

pub struct ActiveCatalog {
    pub database: PathBuf,
    journal: PathBuf,
    _lease: File,
}

enum Session {
    Unchecked,
    FirstRun,
    Ready(ActiveCatalog),
}

pub struct DataStorage {
    config_dir: PathBuf,
    default_database_dir: PathBuf,
    default_journal: PathBuf,
    database_override: Option<PathBuf>,
    journal_override: Option<PathBuf>,
    // Held for the process lifetime. Per-catalog leases also cover profiles
    // that independently select the same SQLite file, including aliases.
    profile_lease: Mutex<Option<File>>,
    session: RwLock<Session>,
    operation: Mutex<Option<Arc<AtomicU8>>>,
}

pub fn default_journal_directory() -> Result<PathBuf> {
    Ok(dirs::home_dir()
        .ok_or("Cannot resolve the Windows user profile.")?
        .join("Saved Games")
        .join("Frontier Developments")
        .join("Elite Dangerous"))
}

fn env_path(variable: &str) -> Option<PathBuf> {
    std::env::var_os(variable).filter(|value| !value.to_string_lossy().trim().is_empty()).map(PathBuf::from)
}

impl DataStorage {
    pub fn new(config_dir: PathBuf, default_database_dir: PathBuf) -> Result<Self> {
        Ok(Self::with_paths(
            config_dir,
            default_database_dir,
            default_journal_directory()?,
            if cfg!(debug_assertions) { env_path("ORBITOGRAPHER_DATABASE_PATH") } else { None },
            env_path("ORRERY_JOURNAL_DIR"),
        ))
    }

    fn with_paths(
        config_dir: PathBuf,
        default_database_dir: PathBuf,
        default_journal: PathBuf,
        database_override: Option<PathBuf>,
        journal_override: Option<PathBuf>,
    ) -> Self {
        Self {
            config_dir,
            default_database_dir,
            default_journal,
            database_override,
            journal_override,
            profile_lease: Mutex::new(None),
            session: RwLock::new(Session::Unchecked),
            operation: Mutex::new(None),
        }
    }

    pub fn connection(&self) -> Result<DataConnection> {
        let mut session = self.session.write().map_err(|_| "Catalog state is unavailable.")?;
        if matches!(*session, Session::Unchecked) {
            *session = self.bootstrap()?;
        }
        Ok(self.describe(&session))
    }

    fn bootstrap(&self) -> Result<Session> {
        if let Some(path) = &self.database_override {
            let path = std::path::absolute(path)?;
            let directory = ensure_directory(parent(&path)?)?;
            let path = directory.join(path.file_name().ok_or("Invalid debug database path.")?);
            if canonical_display(&self.default_database_dir).ok().as_ref() == Some(&directory)
                && path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.eq_ignore_ascii_case(DATABASE_NAME))
            {
                return Err("The debug override must point to an isolated catalog, outside the default catalog.".into());
            }
            let lease = catalog_lease(&path)?;
            if !path.try_exists()? {
                OpenOptions::new().write(true).create_new(true).open(&path)?;
            }
            catalog::initialize_existing(&path)?;
            let journal = self.legacy_journal(&path)?;
            return Ok(Session::Ready(ActiveCatalog { database: path, journal, _lease: lease }));
        }

        {
            let mut profile = self.profile_lease.lock().map_err(|_| "Configuration state is unavailable.")?;
            if profile.is_none() {
                fs::create_dir_all(&self.config_dir)?;
                *profile = Some(lock_file(&self.config_dir.join("data-connection.lock"))?);
            }
        }
        let config = self.config_dir.join(CONFIG_NAME);
        match fs::read(&config) {
            Ok(bytes) => {
                let saved: SavedConnection =
                    serde_json::from_slice(&bytes).map_err(|err| format!("Cannot read {}: {err}", config.display()))?;
                if saved.version != 1
                    || !saved.database_directory.is_absolute()
                    || !saved.journal_directory.is_absolute()
                {
                    return Err(format!("Invalid catalog configuration at {}.", config.display()).into());
                }
                let path = existing_database(&saved.database_directory.join(DATABASE_NAME))?;
                let lease = catalog_lease(&path)?;
                check_catalog(&open_readonly(&path)?)?;
                catalog::initialize_existing(&path)?;
                return Ok(Session::Ready(ActiveCatalog {
                    database: path,
                    journal: saved.journal_directory,
                    _lease: lease,
                }));
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(err.into()),
        }

        let legacy = self.default_database_dir.join(DATABASE_NAME);
        if !legacy.try_exists()? {
            check_destination(&legacy)?;
            return Ok(Session::FirstRun);
        }
        let database = existing_database(&legacy)?;
        let lease = catalog_lease(&database)?;
        check_catalog(&open_readonly(&database)?)?;
        let journal = self.legacy_journal(&database)?;
        catalog::initialize_existing(&database)?;
        self.save(&journal, parent(&database)?)?;
        Ok(Session::Ready(ActiveCatalog { database, journal, _lease: lease }))
    }

    fn legacy_journal(&self, database: &Path) -> Result<PathBuf> {
        Ok(catalog::get_setting(database, "journal_directory")?
            .filter(|path| !path.trim().is_empty())
            .map(PathBuf::from)
            .map(std::path::absolute)
            .transpose()?
            .unwrap_or_else(|| self.default_journal.clone()))
    }

    fn describe(&self, session: &Session) -> DataConnection {
        let (configured, journal, database) = match session {
            Session::Ready(active) => (true, active.journal.clone(), active.database.clone()),
            _ => (false, self.default_journal.clone(), self.default_database_dir.join(DATABASE_NAME)),
        };
        DataConnection {
            configured,
            journal_directory: journal.clone(),
            database_directory: database.parent().unwrap_or(&self.default_database_dir).into(),
            database_path: database,
            effective_journal_directory: self.journal_override.as_ref().unwrap_or(&journal).clone(),
            database_override: self.database_override.is_some(),
        }
    }

    pub fn with_catalog<T, E: std::fmt::Display>(
        &self,
        use_catalog: impl FnOnce(&ActiveCatalog, &Path) -> std::result::Result<T, E>,
    ) -> std::result::Result<T, String> {
        if self.operation.lock().map_err(|_| "Catalog state is unavailable.")?.is_some() {
            return Err("A data connection change is in progress.".into());
        }
        let session = self.session.try_read().map_err(|_| "The catalog is starting or changing connections.")?;
        let Session::Ready(active) = &*session else {
            return Err("Confirm data setup before using the catalog.".into());
        };
        use_catalog(active, self.journal_override.as_deref().unwrap_or(&active.journal)).map_err(|err| err.to_string())
    }

    pub fn cancel(&self) -> bool {
        self.operation
            .lock()
            .ok()
            .and_then(|operation| {
                operation
                    .as_ref()
                    .map(|state| state.compare_exchange(ACTIVE, CANCELLED, Ordering::AcqRel, Ordering::Acquire).is_ok())
            })
            .unwrap_or(false)
    }

    pub fn is_changing(&self) -> bool {
        self.operation.lock().is_ok_and(|operation| operation.is_some())
    }

    pub fn apply(
        &self,
        journal_directory: &Path,
        database_directory: &Path,
        use_existing: bool,
    ) -> Result<DataConnection> {
        let operation = Operation::begin(&self.operation)?;
        let mut session = self.session.write().map_err(|_| "Catalog state is unavailable.")?;
        operation.check()?;
        if matches!(*session, Session::Unchecked) {
            return Err("Open the data connection screen before confirming setup.".into());
        }
        let journal = canonical_display(&absolute_directory(journal_directory)?)
            .map_err(|err| format!("Cannot find the journal folder {}: {err}", journal_directory.display()))?;
        if crate::material_cache::location::inside_cache(&journal) {
            return Err("Choose a journal folder outside the material cache.".into());
        }
        // After confirmation this checks access to the directory, without
        // inspecting any journal entries or opening files.
        fs::read_dir(&journal).map_err(|err| format!("Cannot read the journal folder {}: {err}", journal.display()))?;
        let requested_directory = absolute_directory(database_directory)?;
        if let Session::Ready(active) = &*session {
            if use_existing {
                return Err("Use a new destination folder to migrate the active catalog.".into());
            }
            if self.database_override.is_some()
                && canonical_display(&requested_directory).ok().as_deref() != Some(parent(&active.database)?)
            {
                return Err("Database relocation is unavailable with the debug database override.".into());
            }
        }
        let directory = ensure_directory(&requested_directory)?;
        if crate::material_cache::location::inside_cache(&directory) {
            return Err("Choose a catalogue folder outside the material cache.".into());
        }
        let database = directory.join(DATABASE_NAME);

        match &*session {
            Session::Ready(active) if parent(&active.database)? == directory => {
                operation.commit()?;
                if self.database_override.is_some() {
                    catalog::put_setting(&active.database, "journal_directory", &journal.to_string_lossy())?;
                } else {
                    self.save(&journal, &directory)?;
                }
                if let Session::Ready(active) = &mut *session {
                    active.journal = journal;
                }
            }
            Session::FirstRun if use_existing => {
                let database = existing_database(&database)?;
                let lease = catalog_lease(&database)?;
                check_catalog(&open_readonly(&database)?)?;
                operation.commit()?;
                catalog::initialize_existing(&database)?;
                self.save(&journal, &directory)?;
                *session = Session::Ready(ActiveCatalog { database, journal, _lease: lease });
            }
            _ => {
                check_destination(&database)?;
                let lease = catalog_lease(&database)?;
                check_destination(&database)?;
                let staged = NamedTempFile::new_in(&directory)?;
                let origin = match &*session {
                    Session::Ready(active) => Some(open_readwrite(&active.database)?),
                    _ => None,
                };
                // The reserved write lock blocks even external SQLite writers
                // until publication or rollback, while the backup reads WAL.
                let writer_fence = origin
                    .as_ref()
                    .map(|conn| rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate))
                    .transpose()?;
                if let Session::Ready(active) = &*session {
                    backup_and_verify(&active.database, staged.path(), &operation)?;
                } else {
                    catalog::initialize_existing(staged.path())?;
                }
                staged.as_file().sync_all()?;
                operation.commit()?;
                check_destination(&database)?;
                drop(staged.persist_noclobber(&database).map_err(|err| err.error)?);
                if let Err(cause) = self.save(&journal, &directory) {
                    if let Err(cleanup) = fs::remove_file(&database) {
                        return Err(format!(
                            "{cause}. The original connection is active. A copy remains at {}: {cleanup}",
                            database.display()
                        )
                        .into());
                    }
                    return Err(cause);
                }
                drop(writer_fence);
                *session = Session::Ready(ActiveCatalog { database, journal, _lease: lease });
            }
        }
        Ok(self.describe(&session))
    }

    fn save(&self, journal: &Path, directory: &Path) -> Result<()> {
        let target = self.config_dir.join(CONFIG_NAME);
        let mut temp = NamedTempFile::new_in(&self.config_dir)?;
        serde_json::to_writer(
            temp.as_file_mut(),
            &SavedConnection { version: 1, journal_directory: journal.into(), database_directory: directory.into() },
        )?;
        temp.as_file_mut().write_all(b"\n")?;
        temp.as_file().sync_all()?;
        temp.persist(&target).map_err(|err| format!("Cannot save {}: {}", target.display(), err.error))?;
        Ok(())
    }
}

struct Operation<'a> {
    slot: &'a Mutex<Option<Arc<AtomicU8>>>,
    state: Arc<AtomicU8>,
}

impl<'a> Operation<'a> {
    fn begin(slot: &'a Mutex<Option<Arc<AtomicU8>>>) -> Result<Self> {
        let mut active = slot.lock().map_err(|_| "Configuration state is unavailable.")?;
        if active.is_some() {
            return Err("A data connection change is already in progress.".into());
        }
        let state = Arc::new(AtomicU8::new(ACTIVE));
        *active = Some(state.clone());
        Ok(Self { slot, state })
    }

    fn check(&self) -> Result<()> {
        if self.state.load(Ordering::Acquire) == CANCELLED {
            return Err("Data connection change cancelled.".into());
        }
        Ok(())
    }

    fn commit(&self) -> Result<()> {
        self.state
            .compare_exchange(ACTIVE, COMMITTING, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "Data connection change cancelled.")?;
        Ok(())
    }
}

impl Drop for Operation<'_> {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.slot.lock() {
            *slot = None;
        }
    }
}

fn parent(path: &Path) -> Result<&Path> {
    path.parent().ok_or_else(|| "Select an absolute storage folder.".into())
}

fn absolute_directory(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute() {
        return Err("Enter an absolute folder path.".into());
    }
    Ok(path.to_owned())
}

fn canonical_display(path: &Path) -> io::Result<PathBuf> {
    let absolute = path.canonicalize()?;
    #[cfg(windows)]
    if let Some(text) = absolute.to_str() {
        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            return Ok(PathBuf::from(format!(r"\\{unc}")));
        }
        if let Some(drive) = text.strip_prefix(r"\\?\") {
            if drive.as_bytes().get(1) == Some(&b':') {
                return Ok(PathBuf::from(drive));
            }
        }
    }
    Ok(absolute)
}

fn ensure_directory(directory: &Path) -> Result<PathBuf> {
    fs::create_dir_all(directory)
        .map_err(|err| format!("Cannot use database folder {}: {err}", directory.display()))?;
    Ok(canonical_display(directory)?)
}

fn existing_database(path: &Path) -> Result<PathBuf> {
    if !path.is_file() {
        return Err(format!(
            "Catalog not found at {}. Restore the original file or reconnect its drive.",
            path.display()
        )
        .into());
    }
    // Normalize only the directory. A database symlink or reparse alias can
    // otherwise resolve to a different file than its WAL and lease.
    let resolved = canonical_display(path)?;
    if parent(&resolved)? != canonical_display(parent(path)?)?
        || !resolved
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case(DATABASE_NAME))
    {
        return Err("Select the folder containing the actual orbitographer.sqlite3 file.".into());
    }
    Ok(resolved)
}

fn lock_file(path: &Path) -> Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map_err(|err| format!("Cannot access {}: {err}", path.display()))?;
    file.try_lock().map_err(|err| {
        format!("Cannot lock {}: {err}. Close any other Orbitographer instance using this connection.", path.display())
    })?;
    Ok(file)
}

fn catalog_lease(path: &Path) -> Result<File> {
    lock_file(&sidecar(path, ".lock"))
}

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut value = path.as_os_str().to_owned();
    value.push(suffix);
    value.into()
}

fn check_destination(path: &Path) -> Result<()> {
    for candidate in [path.to_owned(), sidecar(path, "-wal"), sidecar(path, "-shm"), sidecar(path, "-journal")] {
        match fs::symlink_metadata(&candidate) {
            Ok(_) => {
                return Err(format!(
                    "Destination already contains {}. Choose an unused folder to create or migrate a catalog.",
                    candidate.display()
                )
                .into())
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(err.into()),
        }
    }
    Ok(())
}

fn open_readonly(path: &Path) -> rusqlite::Result<Connection> {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
}

fn open_readwrite(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.busy_timeout(Duration::from_secs(3))?;
    Ok(conn)
}

fn check_catalog(conn: &Connection) -> Result<()> {
    for (table, fields) in [
        ("systems", "address,name,updated_at"),
        ("bodies", "system_address,body_id,scan_json"),
        ("cursors", "file_path,byte_offset"),
        ("settings", "key,value"),
    ] {
        conn.prepare(&format!("SELECT {fields} FROM {table} LIMIT 0"))
            .map_err(|err| format!("This file is not a recognized Orbitographer catalog ({table}): {err}"))?;
    }
    Ok(())
}

fn schema(conn: &Connection) -> rusqlite::Result<Vec<(String, String, String)>> {
    let mut stmt = conn.prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name")?;
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
    rows.collect()
}

fn backup_and_verify(source: &Path, staged: &Path, operation: &Operation<'_>) -> Result<()> {
    operation.check()?;
    let src = open_readonly(source)?;
    let mut copy = open_readwrite(staged)?;
    {
        let backup = Backup::new(&src, &mut copy)?;
        let mut busy = 0;
        loop {
            operation.check()?;
            match backup.step(128)? {
                StepResult::Done => break,
                StepResult::More => {
                    busy = 0;
                }
                StepResult::Busy | StepResult::Locked if busy < 60 => {
                    busy += 1;
                    std::thread::sleep(Duration::from_millis(25));
                }
                _ => return Err("SQLite could not acquire a consistent catalog backup.".into()),
            }
        }
    }
    // A completed copy is a standalone file, even when the source uses WAL.
    copy.query_row("PRAGMA journal_mode=DELETE", [], |_| Ok(()))?;
    operation.check()?;
    let mut integrity = copy.prepare("PRAGMA integrity_check")?;
    let mut rows = integrity.query([])?;
    if rows.next()?.map(|row| row.get::<_, String>(0)).transpose()?.as_deref() != Some("ok") || rows.next()?.is_some() {
        return Err("The migrated catalog failed SQLite integrity verification.".into());
    }
    check_catalog(&copy)?;
    let expected = schema(&src)?;
    if schema(&copy)? != expected {
        return Err("The migrated catalog schema does not match.".into());
    }
    for pragma in ["user_version", "application_id"] {
        let value = |conn: &Connection| conn.query_row(&format!("PRAGMA {pragma}"), [], |row| row.get::<_, i64>(0));
        if value(&src)? != value(&copy)? {
            return Err(format!("The migrated catalog changed {pragma}.").into());
        }
    }
    for (kind, name, _) in expected {
        if kind != "table" {
            continue;
        }
        operation.check()?;
        verify_table(&src, &copy, &name, operation)?;
    }
    drop(rows);
    drop(integrity);
    let mode: String = copy.query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))?;
    if mode != "wal" {
        return Err("Cannot enable WAL on the migrated catalog.".into());
    }
    operation.check()
}

fn verify_table(src: &Connection, copy: &Connection, name: &str, operation: &Operation<'_>) -> Result<()> {
    // Backup preserves table b-trees. Compare the contents in rowid or
    // WITHOUT ROWID primary-key order, using bounded memory on large scans.
    let sql = format!("SELECT * FROM \"{}\" NOT INDEXED", name.replace('"', "\"\""));
    let (mut original, mut migrated) = (src.prepare(&sql)?, copy.prepare(&sql)?);
    let columns = original.column_count();
    let (mut expected, mut actual) = (original.query([])?, migrated.query([])?);
    let mut row_count: usize = 0;
    loop {
        match (expected.next()?, actual.next()?) {
            (None, None) => return Ok(()),
            (Some(left), Some(right)) => {
                for index in 0..columns {
                    if left.get_ref(index)? != right.get_ref(index)? {
                        return Err(format!("The migrated table {name} has different contents.").into());
                    }
                }
            }
            _ => return Err(format!("The migrated table {name} has a different row count.").into()),
        }
        row_count += 1;
        if row_count.is_multiple_of(1024) {
            operation.check()?;
        }
    }
}

#[cfg(test)]
mod tests;
