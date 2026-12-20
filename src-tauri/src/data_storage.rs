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

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupRecovery {
    pub reason: String,
    pub message: String,
    pub saved_database_path: PathBuf,
    pub saved_database_directory: PathBuf,
    pub default_database_directory: PathBuf,
    pub saved_catalog_present: bool,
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
    pub journal_candidates: Vec<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<StartupRecovery>,
}

pub struct ActiveCatalog {
    pub database: PathBuf,
    journal: PathBuf,
    _lease: File,
}

impl ActiveCatalog {
    /// The journal folder in use (other data may not be placed inside it).
    pub fn journal(&self) -> &Path {
        &self.journal
    }
}

struct RecoveryState {
    saved_journal: PathBuf,
    info: StartupRecovery,
}

enum Session {
    Unchecked,
    FirstRun,
    Recovery(RecoveryState),
    Ready(ActiveCatalog),
}

pub struct DataStorage {
    config_dir: PathBuf,
    default_database_dir: PathBuf,
    default_journal: PathBuf,
    journal_candidates: Vec<PathBuf>,
    database_override: Option<PathBuf>,
    journal_override: Option<PathBuf>,
    // Held for the process lifetime. Per-catalog leases also cover profiles
    // that independently select the same SQLite file, including aliases.
    profile_lease: Mutex<Option<File>>,
    session: RwLock<Session>,
    // Independent of the session and SQLite locks held throughout bootstrap.
    startup_progress: Mutex<Option<catalog::StartupProgress>>,
    operation: Mutex<Option<Arc<AtomicU8>>>,
}

#[cfg(any(target_os = "linux", test))]
const ELITE_PROTON_APP_ID: &str = "359320";
#[cfg(any(target_os = "linux", test))]
const MAX_VDF_BYTES: usize = 256 * 1024;
#[cfg(any(target_os = "linux", test))]
const MAX_STEAM_LIBRARIES: usize = 64;

#[cfg(any(target_os = "linux", test))]
fn proton_journal_subpath(steam_library: &Path) -> PathBuf {
    steam_library
        .join("steamapps")
        .join("compatdata")
        .join(ELITE_PROTON_APP_ID)
        .join("pfx")
        .join("drive_c")
        .join("users")
        .join("steamuser")
        .join("Saved Games")
        .join("Frontier Developments")
        .join("Elite Dangerous")
}

/// Bounded parser for Valve KeyValues `libraryfolders.vdf` (both modern
/// `"path" "..."` and legacy numeric `"1" "/path"` layouts). Rejects relative
/// paths and caps output so discovery never performs unbounded filesystem scans.
#[cfg(any(target_os = "linux", test))]
fn parse_steam_library_folders(content: &str) -> Vec<PathBuf> {
    let mut libraries = Vec::new();
    for line in content.lines() {
        if libraries.len() >= MAX_STEAM_LIBRARIES {
            break;
        }
        let mut tokens = Vec::with_capacity(2);
        let mut chars = line.chars().peekable();
        while let Some(ch) = chars.next() {
            if ch == '/' && chars.peek() == Some(&'/') {
                break;
            }
            if ch == '"' {
                let mut value = String::new();
                while let Some(next) = chars.next() {
                    if next == '\\' {
                        if let Some(escaped) = chars.next() {
                            value.push(escaped);
                        }
                    } else if next == '"' {
                        break;
                    } else {
                        value.push(next);
                    }
                }
                tokens.push(value);
                if tokens.len() >= 2 {
                    break;
                }
            }
        }
        if tokens.len() == 2 {
            let key = tokens[0].trim();
            let candidate = tokens[1].trim();
            let is_path_key =
                key.eq_ignore_ascii_case("path") || (!key.is_empty() && key.bytes().all(|b| b.is_ascii_digit()));
            if is_path_key && candidate.starts_with('/') {
                libraries.push(PathBuf::from(candidate));
            }
        }
    }
    libraries
}

#[cfg(any(target_os = "linux", test))]
fn read_bounded_vdf(path: &Path) -> Option<String> {
    use std::io::Read;
    #[cfg(target_os = "linux")]
    let file = {
        use std::os::unix::fs::OpenOptionsExt;
        // Open non-blocking so a FIFO/named pipe or special device can never
        // hang discovery, while still following legitimate Steam symlinks
        // (e.g. `~/.steam/steam` or a symlinked `libraryfolders.vdf`).
        let file = OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC).open(path).ok()?;
        let meta = file.metadata().ok()?;
        if !meta.file_type().is_file() || meta.len() > MAX_VDF_BYTES as u64 {
            return None;
        }
        file
    };
    #[cfg(not(target_os = "linux"))]
    let file = {
        let file = File::open(path).ok()?;
        let meta = file.metadata().ok()?;
        if !meta.file_type().is_file() || meta.len() > MAX_VDF_BYTES as u64 {
            return None;
        }
        file
    };
    let mut bytes = Vec::new();
    file.take((MAX_VDF_BYTES + 1) as u64).read_to_end(&mut bytes).ok()?;
    if bytes.len() > MAX_VDF_BYTES {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// Safe, bounded discovery of conventional Linux Steam Proton, Flatpak Steam
/// and additional Steam library journal directories. Never scans arbitrary
/// filesystems, never modifies game directories, and deduplicates symlinked
/// roots by canonical path so aliases never create false ambiguity.
#[cfg(any(target_os = "linux", test))]
fn discover_linux_journal_candidates(home: &Path) -> (PathBuf, Vec<PathBuf>) {
    let conventional_primary = proton_journal_subpath(&home.join(".local").join("share").join("Steam"));
    let steam_roots = [
        home.join(".local").join("share").join("Steam"),
        home.join(".steam").join("debian-installation"),
        home.join(".steam").join("steam"),
        home.join(".steam").join("root"),
        home.join(".var").join("app").join("com.valvesoftware.Steam").join(".local").join("share").join("Steam"),
        home.join(".var").join("app").join("com.valvesoftware.Steam").join("data").join("Steam"),
    ];

    let mut libraries = Vec::new();
    let mut seen_libraries = std::collections::HashSet::new();
    let mut push_library = |lib: PathBuf| {
        if libraries.len() >= MAX_STEAM_LIBRARIES {
            return;
        }
        if let Ok(canonical) = canonical_display(&lib) {
            if seen_libraries.insert(canonical.clone()) {
                libraries.push(canonical);
            }
        }
    };

    for root in steam_roots {
        if !root.is_dir() {
            continue;
        }
        for vdf in [root.join("steamapps").join("libraryfolders.vdf"), root.join("config").join("libraryfolders.vdf")] {
            if let Some(content) = read_bounded_vdf(&vdf) {
                for extra in parse_steam_library_folders(&content) {
                    push_library(extra);
                }
            }
        }
        push_library(root);
    }

    let mut candidates = Vec::new();
    let mut seen_candidates = std::collections::HashSet::new();
    for library in libraries {
        let candidate = proton_journal_subpath(&library);
        if let Ok(canonical) = canonical_display(&candidate) {
            if canonical.is_dir() && fs::read_dir(&canonical).is_ok() && seen_candidates.insert(canonical.clone()) {
                candidates.push(canonical);
            }
        }
    }

    let default = match candidates.as_slice() {
        // Single unambiguous existing Steam/Proton prefix: pre-populate it.
        [single] => single.clone(),
        // Multiple distinct prefixes: leave empty so the user selects explicitly.
        [_, _, ..] => PathBuf::new(),
        // None found: pre-populate conventional editable default (manual Wine/Proton entry supported).
        [] => conventional_primary,
    };
    (default, candidates)
}

#[cfg(test)]
pub fn default_journal_directory() -> Result<PathBuf> {
    Ok(default_journal_discovery()?.0)
}

fn default_journal_discovery() -> Result<(PathBuf, Vec<PathBuf>)> {
    #[cfg(target_os = "linux")]
    {
        let home = dirs::home_dir().ok_or("Cannot resolve the user home directory.")?;
        Ok(discover_linux_journal_candidates(&home))
    }
    #[cfg(not(target_os = "linux"))]
    {
        Ok((
            dirs::home_dir()
                .ok_or("Cannot resolve the Windows user profile.")?
                .join("Saved Games")
                .join("Frontier Developments")
                .join("Elite Dangerous"),
            Vec::new(),
        ))
    }
}

fn env_path(variable: &str) -> Option<PathBuf> {
    std::env::var_os(variable).filter(|value| !value.to_string_lossy().trim().is_empty()).map(PathBuf::from)
}

impl DataStorage {
    pub fn new(config_dir: PathBuf, default_database_dir: PathBuf) -> Result<Self> {
        let (default_journal, journal_candidates) = default_journal_discovery()?;
        Ok(Self::with_paths_and_candidates(
            config_dir,
            default_database_dir,
            default_journal,
            journal_candidates,
            if cfg!(debug_assertions) { env_path("ORBITOGRAPHER_DATABASE_PATH") } else { None },
            env_path("ORRERY_JOURNAL_DIR"),
        ))
    }

    #[cfg(test)]
    fn with_paths(
        config_dir: PathBuf,
        default_database_dir: PathBuf,
        default_journal: PathBuf,
        database_override: Option<PathBuf>,
        journal_override: Option<PathBuf>,
    ) -> Self {
        Self::with_paths_and_candidates(
            config_dir,
            default_database_dir,
            default_journal,
            Vec::new(),
            database_override,
            journal_override,
        )
    }

    fn with_paths_and_candidates(
        config_dir: PathBuf,
        default_database_dir: PathBuf,
        default_journal: PathBuf,
        journal_candidates: Vec<PathBuf>,
        database_override: Option<PathBuf>,
        journal_override: Option<PathBuf>,
    ) -> Self {
        Self {
            config_dir,
            default_database_dir,
            default_journal,
            journal_candidates,
            database_override,
            journal_override,
            profile_lease: Mutex::new(None),
            session: RwLock::new(Session::Unchecked),
            startup_progress: Mutex::new(None),
            operation: Mutex::new(None),
        }
    }

    pub fn connection(&self) -> Result<DataConnection> {
        let mut session = self.session.write().map_err(|_| "Catalog state is unavailable.")?;
        if matches!(*session, Session::Unchecked | Session::Recovery(_)) {
            self.report_startup(catalog::StartupProgress::stage("Checking the saved data connection", false));
            let result = self.bootstrap();
            if let Ok(mut progress) = self.startup_progress.lock() {
                *progress = None;
            }
            *session = result?;
        }
        Ok(self.describe(&session))
    }

    pub fn startup_progress(&self) -> Option<catalog::StartupProgress> {
        self.startup_progress.lock().ok().and_then(|progress| progress.clone())
    }

    fn report_startup(&self, mut next: catalog::StartupProgress) {
        if let Ok(mut progress) = self.startup_progress.lock() {
            // Keep the upgrade heading through subsequent preparation/commit stages.
            next.upgrading |= progress.as_ref().is_some_and(|previous| previous.upgrading);
            *progress = Some(next);
        }
    }

    fn bootstrap(&self) -> Result<Session> {
        if let Some(path) = &self.database_override {
            let path = std::path::absolute(path)?;
            let directory = ensure_directory(parent(&path)?)?;
            let path = directory.join(path.file_name().ok_or("Invalid debug database path.")?);
            if canonical_display(&self.default_database_dir).ok().as_ref() == Some(&directory)
                && path.file_name().and_then(|name| name.to_str()).is_some_and(database_name_matches)
            {
                return Err("The debug override must point to an isolated catalog, outside the default catalog.".into());
            }
            let lease = catalog_lease(&path)?;
            if !path.try_exists()? {
                OpenOptions::new().write(true).create_new(true).open(&path)?;
            }
            catalog::initialize_existing_with_progress(&path, &mut |event| self.report_startup(event))?;
            let journal = self.legacy_journal(&path)?;
            return Ok(Session::Ready(ActiveCatalog { database: path, journal, _lease: lease }));
        }

        {
            let mut profile = self.profile_lease.lock().map_err(|_| "Configuration state is unavailable.")?;
            if profile.is_none() {
                ensure_private_directory(&self.config_dir)?;
                *profile = Some(lock_file(&self.config_dir.join("data-connection.lock"))?);
            }
        }
        let config = self.config_dir.join(CONFIG_NAME);
        match fs::read(&config) {
            Ok(bytes) => {
                let saved: SavedConnection = match serde_json::from_slice(&bytes) {
                    Ok(parsed) => parsed,
                    Err(err) => {
                        return Ok(self.recovery_session(
                            "invalidConfig",
                            format!("Cannot read saved connection configuration at {}: {err}", config.display()),
                            config,
                            self.default_database_dir.clone(),
                            self.default_journal.clone(),
                            false,
                        ));
                    }
                };
                if saved.version != 1
                    || !saved.database_directory.is_absolute()
                    || !saved.journal_directory.is_absolute()
                {
                    let preserved_journal = if saved.journal_directory.is_absolute() {
                        saved.journal_directory
                    } else {
                        self.default_journal.clone()
                    };
                    return Ok(self.recovery_session(
                        "invalidConfig",
                        format!("Invalid catalog configuration at {}.", config.display()),
                        config,
                        self.default_database_dir.clone(),
                        preserved_journal,
                        false,
                    ));
                }
                return Ok(self.open_saved_catalog(&saved.database_directory, saved.journal_directory));
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(err.into()),
        }

        let legacy = self.default_database_dir.join(DATABASE_NAME);
        if !legacy.try_exists()? {
            check_destination(&legacy)?;
            return Ok(Session::FirstRun);
        }
        let opened = self.open_saved_catalog(&self.default_database_dir, self.default_journal.clone());
        match opened {
            Session::Ready(mut active) => {
                let journal = self.legacy_journal(&active.database)?;
                self.save(&journal, parent(&active.database)?)?;
                active.journal = journal;
                Ok(Session::Ready(active))
            }
            recovery => Ok(recovery),
        }
    }

    fn recovery_session(
        &self,
        reason: &str,
        message: String,
        saved_database_path: PathBuf,
        saved_database_directory: PathBuf,
        saved_journal: PathBuf,
        saved_catalog_present: bool,
    ) -> Session {
        Session::Recovery(RecoveryState {
            saved_journal,
            info: StartupRecovery {
                reason: reason.to_owned(),
                message,
                saved_database_path,
                saved_database_directory,
                default_database_directory: self.default_database_dir.clone(),
                saved_catalog_present,
            },
        })
    }

    fn open_saved_catalog(&self, saved_directory: &Path, saved_journal: PathBuf) -> Session {
        let expected_path = saved_directory.join(DATABASE_NAME);
        let fail = |reason: &str, message: String, present: bool| {
            self.recovery_session(
                reason,
                message,
                expected_path.clone(),
                saved_directory.to_path_buf(),
                saved_journal.clone(),
                present,
            )
        };

        if let Some(root) = volume_root(saved_directory) {
            if let Err(err) = fs::metadata(&root) {
                if err.kind() == io::ErrorKind::PermissionDenied {
                    return fail(
                        "inaccessible",
                        format!(
                            "Access was denied to the saved catalog location at {}. Check permissions and try again, or choose another catalog.",
                            expected_path.display()
                        ),
                        false,
                    );
                }
                if err.kind() == io::ErrorKind::NotFound || is_disconnected_io_error(&err) {
                    return fail(
                        "disconnected",
                        format!(
                            "The drive or location for the saved catalog at {} is not connected. Reconnect the drive and try again, or choose another catalog.",
                            expected_path.display()
                        ),
                        false,
                    );
                }
            }
        }

        match fs::symlink_metadata(&expected_path) {
            Err(err) if err.kind() == io::ErrorKind::PermissionDenied => {
                return fail(
                    "inaccessible",
                    format!(
                        "Cannot access the saved catalog at {} (permission denied). Check folder permissions and try again, or choose another catalog.",
                        expected_path.display()
                    ),
                    false,
                );
            }
            Err(err) if is_disconnected_io_error(&err) => {
                return fail(
                    "disconnected",
                    format!(
                        "The drive or location for the saved catalog at {} is not connected. Reconnect the drive and try again, or choose another catalog.",
                        expected_path.display()
                    ),
                    false,
                );
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                let message = match fs::metadata(saved_directory) {
                    Err(dir_err) if dir_err.kind() == io::ErrorKind::PermissionDenied => {
                        return fail(
                            "inaccessible",
                            format!(
                                "Cannot access the saved catalog folder at {} (permission denied). Check folder permissions and try again, or choose another catalog.",
                                saved_directory.display()
                            ),
                            false,
                        );
                    }
                    Err(dir_err) if is_disconnected_io_error(&dir_err) => {
                        return fail(
                            "disconnected",
                            format!(
                                "The drive or location for the saved catalog at {} is not connected. Reconnect the drive and try again, or choose another catalog.",
                                expected_path.display()
                            ),
                            false,
                        );
                    }
                    Ok(meta) if meta.is_dir() => format!(
                        "Catalog not found at {}. The file may have been deleted or moved. Restore the file, locate a moved catalog, or create a new catalog.",
                        expected_path.display()
                    ),
                    _ => format!(
                        "Catalog not found at {} because its saved folder no longer exists. Restore the folder, locate a moved catalog, or create a new catalog.",
                        expected_path.display()
                    ),
                };
                return fail("missing", message, false);
            }
            Err(err) => {
                return fail(
                    "inaccessible",
                    format!("Cannot access the saved catalog at {}: {err}", expected_path.display()),
                    false,
                );
            }
            Ok(_) => {}
        }

        let resolved = match existing_database(&expected_path) {
            Ok(path) => path,
            Err(err) => {
                return fail("inaccessible", err.to_string(), true);
            }
        };

        let lease = match catalog_lease_classified(&resolved) {
            Ok(lease) => lease,
            Err((reason, message)) => return fail(reason, message, true),
        };

        if let Err((reason, message)) = verify_database_file_access(&resolved) {
            return fail(reason, message, true);
        }

        self.report_startup(catalog::StartupProgress::stage("Verifying your exploration catalog", false));
        let readonly = match open_readonly(&resolved) {
            Ok(conn) => conn,
            Err(err) => {
                let (reason, message) = classify_sqlite_error(&resolved, &err);
                return fail(reason, message, true);
            }
        };
        if let Err((reason, message)) = check_catalog_classified(&resolved, &readonly) {
            return fail(reason, message, true);
        }
        drop(readonly);

        if let Err(err) = catalog::initialize_existing_with_progress(&resolved, &mut |event| self.report_startup(event))
        {
            let (reason, message) = classify_sqlite_error(&resolved, &err);
            return fail(reason, message, true);
        }

        Session::Ready(ActiveCatalog { database: resolved, journal: saved_journal, _lease: lease })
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
        let (configured, journal, database_dir, database_path, recovery) = match session {
            Session::Ready(active) => (
                true,
                active.journal.clone(),
                active.database.parent().unwrap_or(&self.default_database_dir).to_path_buf(),
                active.database.clone(),
                None,
            ),
            Session::Recovery(state) => (
                false,
                state.saved_journal.clone(),
                state.info.saved_database_directory.clone(),
                state.info.saved_database_path.clone(),
                Some(state.info.clone()),
            ),
            _ => (
                false,
                self.default_journal.clone(),
                self.default_database_dir.clone(),
                self.default_database_dir.join(DATABASE_NAME),
                None,
            ),
        };
        DataConnection {
            configured,
            journal_directory: journal.clone(),
            database_directory: database_dir,
            database_path,
            effective_journal_directory: self.journal_override.as_ref().unwrap_or(&journal).clone(),
            database_override: self.database_override.is_some(),
            journal_candidates: self.journal_candidates.clone(),
            recovery,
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
        confirm_replace: bool,
    ) -> Result<DataConnection> {
        let operation = Operation::begin(&self.operation)?;
        let mut session = self.session.write().map_err(|_| "Catalog state is unavailable.")?;
        operation.check()?;
        if matches!(*session, Session::Unchecked) {
            return Err("Open the data connection screen before confirming setup.".into());
        }
        if matches!(*session, Session::Recovery(_)) && !confirm_replace {
            return Err("Confirm replacing the saved catalog connection before continuing.".into());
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
        if crate::material_cache::location::inside_cache(&requested_directory) {
            return Err("Choose a catalogue folder outside the material cache.".into());
        }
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
        let directory = if use_existing {
            canonical_display(&requested_directory).map_err(|err| {
                format!("Catalog folder {} was not found or cannot be accessed: {err}", requested_directory.display())
            })?
        } else {
            ensure_directory(&requested_directory)?
        };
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
            Session::FirstRun | Session::Recovery(_) if use_existing => {
                let database = existing_database(&database)?;
                let lease = catalog_lease_classified(&database).map_err(|(_, msg)| msg)?;
                verify_database_file_access(&database).map_err(|(_, msg)| msg)?;
                let readonly = open_readonly(&database).map_err(|err| classify_sqlite_error(&database, &err).1)?;
                check_catalog_classified(&database, &readonly).map_err(|(_, msg)| msg)?;
                drop(readonly);
                operation.commit()?;
                catalog::initialize_existing(&database).map_err(|err| classify_sqlite_error(&database, &err).1)?;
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
                        let status = if matches!(*session, Session::Ready(_)) {
                            "The original connection is active."
                        } else {
                            "The previous connection was preserved."
                        };
                        return Err(
                            format!("{cause}. {status} A copy remains at {}: {cleanup}", database.display()).into()
                        );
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

fn ensure_private_directory(directory: &Path) -> io::Result<()> {
    crate::material_cache::location::ensure_private_app_dir(directory)
}

fn database_name_matches(name: &str) -> bool {
    #[cfg(windows)]
    {
        name.eq_ignore_ascii_case(DATABASE_NAME)
    }
    #[cfg(not(windows))]
    {
        name == DATABASE_NAME
    }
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
        || !resolved.file_name().and_then(|name| name.to_str()).is_some_and(database_name_matches)
    {
        return Err("Select the folder containing the actual orbitographer.sqlite3 file.".into());
    }
    Ok(resolved)
}

fn volume_root(path: &Path) -> Option<PathBuf> {
    let mut components = path.components();
    match (components.next(), components.next()) {
        (Some(std::path::Component::Prefix(prefix)), Some(std::path::Component::RootDir)) => {
            let mut root = PathBuf::from(prefix.as_os_str());
            root.push(std::path::MAIN_SEPARATOR_STR);
            Some(root)
        }
        _ => None,
    }
}

fn is_disconnected_io_error(err: &io::Error) -> bool {
    #[cfg(windows)]
    {
        // ERROR_INVALID_DRIVE (15), ERROR_NOT_READY (21), ERROR_BAD_NETPATH (53),
        // ERROR_DEV_NOT_EXIST (55), ERROR_BAD_NET_NAME (67),
        // ERROR_DEVICE_NOT_CONNECTED (1167), ERROR_NETWORK_UNREACHABLE (1231),
        // ERROR_HOST_UNREACHABLE (1232)
        matches!(err.raw_os_error(), Some(15 | 21 | 53 | 55 | 67 | 1167 | 1231 | 1232))
    }
    #[cfg(not(windows))]
    {
        let _ = err;
        false
    }
}

fn is_sharing_or_lock_io_error(err: &io::Error) -> bool {
    #[cfg(windows)]
    {
        // ERROR_SHARING_VIOLATION (32), ERROR_LOCK_VIOLATION (33)
        matches!(err.raw_os_error(), Some(32 | 33))
    }
    #[cfg(not(windows))]
    {
        err.kind() == io::ErrorKind::WouldBlock
    }
}

fn catalog_lease_classified(path: &Path) -> std::result::Result<File, (&'static str, String)> {
    let lock_path = sidecar(path, ".lock");
    let file =
        OpenOptions::new().read(true).write(true).create(true).truncate(false).open(&lock_path).map_err(|err| {
            let reason = if is_sharing_or_lock_io_error(&err) {
                "locked"
            } else if is_disconnected_io_error(&err) {
                "disconnected"
            } else {
                "inaccessible"
            };
            (reason, format!("Cannot access {}: {err}", lock_path.display()))
        })?;
    file.try_lock().map_err(|err| {
        (
            "locked",
            format!(
                "Cannot lock {}: {err}. Close any other Orbitographer instance using this catalog and click Try again.",
                lock_path.display()
            ),
        )
    })?;
    Ok(file)
}

fn verify_database_file_access(path: &Path) -> std::result::Result<(), (&'static str, String)> {
    OpenOptions::new().read(true).write(true).open(path).map(|_| ()).map_err(|err| {
        if is_sharing_or_lock_io_error(&err) {
            (
                "locked",
                format!(
                    "The catalog at {} is locked by another program. Close that program and try again, or choose another catalog.",
                    path.display()
                ),
            )
        } else if is_disconnected_io_error(&err) {
            (
                "disconnected",
                format!(
                    "The drive or location for the catalog at {} is not connected. Reconnect it and try again, or choose another catalog.",
                    path.display()
                ),
            )
        } else {
            (
                "inaccessible",
                format!(
                    "Cannot open the catalog at {} for reading and writing ({err}). Check file permissions or read-only attributes and try again.",
                    path.display()
                ),
            )
        }
    })
}

fn classify_sqlite_error(path: &Path, err: &rusqlite::Error) -> (&'static str, String) {
    use rusqlite::ErrorCode;
    match err {
        rusqlite::Error::SqliteFailure(ffi, _)
            if matches!(ffi.code, ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) =>
        {
            (
                "locked",
                format!(
                    "The catalog at {} is currently locked by another process ({err}). Close it and try again, or choose another catalog.",
                    path.display()
                ),
            )
        }
        rusqlite::Error::SqliteFailure(ffi, _)
            if matches!(ffi.code, ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) =>
        {
            (
                "corrupted",
                format!(
                    "The catalog at {} appears corrupted or is not a valid SQLite database ({err}). Back up the file before replacing this connection, or locate another catalog.",
                    path.display()
                ),
            )
        }
        rusqlite::Error::SqliteFailure(ffi, _)
            if matches!(ffi.code, ErrorCode::CannotOpen | ErrorCode::PermissionDenied | ErrorCode::ReadOnly) =>
        {
            (
                "inaccessible",
                format!(
                    "Cannot open the catalog at {} ({err}). Check permissions and try again, or choose another catalog.",
                    path.display()
                ),
            )
        }
        _ => (
            "corrupted",
            format!(
                "The catalog at {} could not be opened as a valid Orbitographer catalog ({err}). Back up the file before replacing this connection, or locate another catalog.",
                path.display()
            ),
        ),
    }
}

fn check_catalog_classified(path: &Path, conn: &Connection) -> std::result::Result<(), (&'static str, String)> {
    for (table, fields) in [
        ("systems", "address,name,updated_at"),
        ("bodies", "system_address,body_id,scan_json"),
        ("cursors", "file_path,byte_offset"),
        ("settings", "key,value"),
    ] {
        if let Err(err) = conn.prepare(&format!("SELECT {fields} FROM {table} LIMIT 0")) {
            let (reason, _) = classify_sqlite_error(path, &err);
            return Err((
                reason,
                format!("The file at {} is not a valid Orbitographer catalog ({table}): {err}", path.display()),
            ));
        }
    }
    Ok(())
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
