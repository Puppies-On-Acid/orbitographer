//! The community-data setting and store, behind the Tauri
//! commands in `main.rs`.
//!
//! Off by default. While off nothing here opens the store, changes a snapshot
//! or makes a network request. Imports read text the user picked; they work
//! whether or not the feature is on, but stored data is only used while it is
//! on. P3: [`CommunityData::fetch`] is the only path to the network
//! ([`super::live`]); it runs only while on, never for a system that already
//! has a stored answer (unless the user asks to refresh), and always through
//! the shared usage-policy limiter.

use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};

use serde_json::Value;

use crate::catalog::{self, GalacticPosition, SystemSnapshot};

use super::{
    live, snapshot,
    store::{import_responses, utc_now, Store, Stored, FILE_NAME},
};

pub const CONFIG: &str = "community-data.json";
const MIB: u64 = 1024 * 1024;
/// Upper bound for the optional limit (the store is expected to be small).
pub const MAX_LIMIT_MIB: u32 = 100_000;
/// After an automatic request fails, the same system is not requested again
/// automatically for this long in this session (Refresh still can).
pub const AUTO_RETRY_AFTER: Duration = Duration::from_secs(600);

#[derive(Clone, Default, Deserialize, Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Preferences {
    enabled: bool,
    /// 0 means no limit (the default).
    limit_mib: u32,
    /// P4: a folder the user chose for the store; absent = beside the
    /// journal catalogue (the default). Older files without it stay valid.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder: Option<PathBuf>,
}

/// P4: where the store lives. `choose` opens a folder dialog; `default`
/// moves it back beside the journal catalogue.
#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CommunityLocationChange {
    Choose,
    Default,
}

/// A partial update from the settings panel.
#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CommunityChange {
    pub enabled: Option<bool>,
    pub limit_mib: Option<u32>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommunityStatus {
    pub enabled: bool,
    pub limit_mib: u32,
    pub systems: u64,
    pub bytes: u64,
    /// The store file beside the journal catalogue, when the catalogue is ready.
    pub location: Option<String>,
    /// P4: the user chose the folder (otherwise beside the catalogue).
    pub custom_location: bool,
    pub last_error: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommunityImport {
    pub imported: Vec<CommunityImportedSystem>,
    pub rejected: Vec<String>,
    /// Systems removed afterwards to respect the optional limit.
    pub evicted: u64,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommunityImportedSystem {
    /// Decimal text: 64-bit addresses never cross IPC as numbers.
    pub address: String,
    pub name: String,
    pub bodies: u32,
}

/// The result of one fetch attempt; `outcome` is one of `off` (setting off,
/// nothing sent), `stored` (already stored, nothing sent), `skipped` (failed
/// recently this session, nothing sent), `rateLimited` (nothing sent; try
/// again after `retryAfterMs`), `fetched`, `notFound` or `failed`.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommunityFetch {
    pub outcome: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl CommunityFetch {
    fn of(outcome: &'static str) -> Self {
        Self { outcome, retry_after_ms: None, message: None }
    }
}

/// One Spansh search. `outcome` is `off` (nothing sent),
/// `invalid` (nothing sent; `message` says why), `rateLimited` (nothing sent;
/// retry after `retryAfterMs`), `found` (`results` may be empty) or `failed`.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommunitySearch {
    pub outcome: &'static str,
    /// Spansh's total match count (it stops counting at 10,000).
    pub count: u64,
    /// At most ten, best match first.
    pub results: Vec<CommunitySearchResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommunitySearchResult {
    /// Exact decimal `SystemAddress` (id64).
    pub address: String,
    pub name: String,
    /// Light years, Elite galactic frame.
    pub x: f64,
    pub y: f64,
    pub z: f64,
    /// The journal catalogue already has this system (open it normally).
    pub in_catalogue: bool,
    /// A Spansh answer is stored (opening sends nothing).
    pub stored: bool,
}

/// A stored community system offered by the offline picker.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommunityStoredSystem {
    pub address: String,
    pub name: String,
}

impl CommunitySearch {
    fn of(outcome: &'static str) -> Self {
        Self { outcome, count: 0, results: Vec::new(), retry_after_ms: None, message: None }
    }
}

/// One search match: exact id64, name and Elite galactic coordinates (ly).
type SearchMatch = (u64, String, [f64; 3]);

/// Parse a search answer: `{ count, results: [{ id64, name, x, y, z }] }`
/// per Spansh's documented schema. Ids stay exact; at most ten are kept.
fn parse_search(raw: &str) -> Result<(u64, Vec<SearchMatch>), String> {
    let value: Value =
        serde_json::from_str(raw).map_err(|_| "Spansh's search answer was not the expected JSON.".to_string())?;
    let results = value
        .get("results")
        .and_then(Value::as_array)
        .ok_or_else(|| "Spansh's search answer had no results list.".to_string())?;
    let mut out = Vec::new();
    for result in results.iter().take(10) {
        let id64 = result.get("id64").and_then(Value::as_u64);
        let name = result.get("name").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty());
        let coord = |key: &str| result.get(key).and_then(Value::as_f64).filter(|v| v.is_finite());
        match (id64, name, coord("x"), coord("y"), coord("z")) {
            (Some(id64), Some(name), Some(x), Some(y), Some(z)) => out.push((id64, name.to_string(), [x, y, z])),
            _ => return Err("Spansh's search answer did not match its documented format.".into()),
        }
    }
    let count = value.get("count").and_then(Value::as_u64).unwrap_or(out.len() as u64).max(out.len() as u64);
    Ok((count, out))
}

/// P4: a folder the user may choose for the store: an existing local folder
/// (not a link, junction or cloud placeholder), outside any
/// Orbitographer-owned material cache and outside the journal folder.
fn check_folder(folder: &Path, journal: Option<&Path>) -> Result<(), String> {
    if !folder.is_absolute() {
        return Err("Choose a complete folder path.".into());
    }
    crate::material_cache::location::check_path(folder, true)
        .map_err(|_| "Choose an existing local folder (not a link or an online-only placeholder).".to_string())?;
    if crate::material_cache::location::inside_cache(folder) {
        return Err("Choose a folder outside Orbitographer's material cache.".into());
    }
    if let Some(journal) = journal {
        if let (Ok(folder), Ok(journal)) = (fs::canonicalize(folder), fs::canonicalize(journal)) {
            if folder.starts_with(&journal) {
                return Err("Choose a folder outside your Elite Dangerous journal folder.".into());
            }
        }
    }
    Ok(())
}

/// Whether two store paths name the same file (the target may not exist yet).
fn same_location(a: &Path, b: &Path) -> bool {
    let resolve =
        |path: &Path| -> Option<PathBuf> { Some(fs::canonicalize(path.parent()?).ok()?.join(path.file_name()?)) };
    match (resolve(a), resolve(b)) {
        (Some(a), Some(b)) => a == b,
        _ => a == b,
    }
}

/// Copy the store with SQLite's backup API into a staged file beside the
/// target, verify it, then publish it without overwriting anything.
fn copy_store(from: &Path, to: &Path) -> Result<(), String> {
    let failed = |error: &dyn std::fmt::Display| format!("Could not copy community data ({error}).");
    let parent = to.parent().ok_or_else(|| "The new folder is unavailable.".to_string())?;
    let staged = tempfile::NamedTempFile::new_in(parent).map_err(|e| failed(&e))?;
    {
        let source = rusqlite::Connection::open_with_flags(from, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| failed(&e))?;
        source
            .backup(rusqlite::MAIN_DB, staged.path(), None::<fn(rusqlite::backup::Progress)>)
            .map_err(|e| failed(&e))?;
        let copy = rusqlite::Connection::open(staged.path()).map_err(|e| failed(&e))?;
        copy.query_row("PRAGMA journal_mode=DELETE", [], |_| Ok(())).map_err(|e| failed(&e))?;
        let check: String = copy.query_row("PRAGMA integrity_check", [], |row| row.get(0)).map_err(|e| failed(&e))?;
        if check != "ok" {
            return Err("The copied community data failed SQLite's integrity check.".into());
        }
    }
    staged.as_file().sync_all().map_err(|e| failed(&e))?;
    staged.persist_noclobber(to).map_err(|e| failed(&e.error))?;
    Ok(())
}

pub struct CommunityData {
    config: PathBuf,
    prefs: Mutex<Preferences>,
    last_error: Mutex<Option<String>>,
    limiter: live::Limiter,
    /// Built on the first request only, so an app with the setting off never
    /// prepares a connection at all.
    client: OnceLock<Result<live::Client, String>>,
    /// Automatic attempts this session that produced no stored answer.
    attempted: Mutex<HashMap<u64, Instant>>,
}

/// Parse a 200 body and require it to describe the system that was asked for.
fn accept_found(raw: &str, address: u64) -> Result<Value, String> {
    let value: Value =
        serde_json::from_str(raw).map_err(|_| "Spansh's answer was not the expected JSON.".to_string())?;
    match value.get("system").and_then(|system| system.get("id64")).and_then(Value::as_u64) {
        Some(id64) if id64 == address => Ok(value),
        Some(_) => Err("Spansh answered with a different system.".into()),
        None => Err("Spansh's answer did not describe a system.".into()),
    }
}

pub fn store_path(catalog_database: &Path) -> PathBuf {
    catalog_database.parent().unwrap_or_else(|| Path::new(".")).join(FILE_NAME)
}

/// Upper bound for the preference file; a larger one is not ours.
pub(crate) const MAX_CONFIG_BYTES: usize = 4096;

fn parse_preferences(bytes: &[u8]) -> Option<Preferences> {
    let parsed = (bytes.len() <= MAX_CONFIG_BYTES).then(|| serde_json::from_slice(bytes).ok()).flatten();
    parsed.filter(|p: &Preferences| p.limit_mib <= MAX_LIMIT_MIB)
}

fn read_preferences(path: &Path) -> Preferences {
    fs::read(path).ok().and_then(|b| parse_preferences(&b)).unwrap_or_default()
}

/// The uninstaller's "remove preferences" choice: the file's new contents with
/// community data off and the limit and store folder kept, so stored data is
/// not orphaned. `None` when `bytes` is not a file this app would read.
#[cfg(windows)]
pub(crate) fn switched_off_preferences(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut prefs = parse_preferences(bytes)?;
    if !prefs.enabled {
        return Some(bytes.to_vec());
    }
    prefs.enabled = false;
    serde_json::to_vec(&prefs).ok()
}

impl CommunityData {
    pub fn new(config_dir: &Path) -> Self {
        let config = config_dir.join(CONFIG);
        Self {
            prefs: Mutex::new(read_preferences(&config)),
            config,
            last_error: Mutex::new(None),
            limiter: live::Limiter::default(),
            client: OnceLock::new(),
            attempted: Mutex::new(HashMap::new()),
        }
    }

    fn prefs(&self) -> Preferences {
        self.prefs.lock().map(|p| p.clone()).unwrap_or_default()
    }

    fn note_error(&self, error: Option<String>) {
        if let Ok(mut slot) = self.last_error.lock() {
            *slot = error;
        }
    }

    /// Compose stored data into `snapshot` while enabled. Failures leave the
    /// journal snapshot untouched and are reported through the status.
    pub fn apply(&self, catalog_database: &Path, snapshot: &mut SystemSnapshot) {
        if !self.prefs().enabled {
            return;
        }
        let Ok(address) = snapshot.address().parse::<u64>() else { return };
        let stored = Store::open(&self.store_location(catalog_database)).and_then(|store| store.get(address));
        match stored {
            Ok(stored) => snapshot::apply(snapshot, stored.as_ref()),
            Err(error) => self.note_error(Some(error.to_string())),
        }
    }

    pub fn status(&self, catalog_database: Option<&Path>) -> CommunityStatus {
        let prefs = self.prefs();
        let path = catalog_database.map(|db| self.store_location(db));
        // Only read usage when the file exists: status must not create it.
        let usage = path
            .as_deref()
            .filter(|p| p.is_file())
            .and_then(|p| Store::open(p).and_then(|s| s.usage()).ok())
            .unwrap_or_default();
        CommunityStatus {
            enabled: prefs.enabled,
            limit_mib: prefs.limit_mib,
            systems: usage.systems,
            bytes: usage.bytes,
            location: path.map(|p| p.to_string_lossy().into_owned()),
            custom_location: prefs.folder.is_some(),
            last_error: self.last_error.lock().ok().and_then(|e| e.clone()),
        }
    }

    pub fn update(&self, change: CommunityChange, catalog_database: Option<&Path>) -> io::Result<()> {
        let mut next = self.prefs();
        if let Some(enabled) = change.enabled {
            next.enabled = enabled;
        }
        if let Some(limit) = change.limit_mib {
            if limit > MAX_LIMIT_MIB {
                return Err(io::Error::other(format!("The limit must be at most {MAX_LIMIT_MIB} MiB.")));
            }
            next.limit_mib = limit;
        }
        self.persist(&next)?;
        if let Ok(mut prefs) = self.prefs.lock() {
            *prefs = next.clone();
        }
        if let (Some(db), true) = (catalog_database, next.limit_mib > 0) {
            let path = self.store_location(db);
            if path.is_file() {
                Store::open(&path)
                    .and_then(|s| s.enforce_limit(u64::from(next.limit_mib) * MIB))
                    .map_err(|e| io::Error::other(e.to_string()))?;
            }
        }
        Ok(())
    }

    fn persist(&self, prefs: &Preferences) -> io::Result<()> {
        let dir = self.config.parent().ok_or_else(|| io::Error::other("configuration folder unavailable"))?;
        fs::create_dir_all(dir)?;
        let file = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&file, prefs)?;
        file.as_file().sync_all()?;
        file.persist(&self.config).map_err(|error| error.error)?;
        Ok(())
    }

    /// Store every Spansh system in `contents` (raw file text, never parsed
    /// in the webview). Each system is validated before it is stored.
    pub fn import(&self, catalog_database: &Path, contents: &str) -> Result<CommunityImport, String> {
        let responses = import_responses(contents).map_err(|e| e.to_string())?;
        let store = Store::open(&self.store_location(catalog_database)).map_err(|e| e.to_string())?;
        let retrieved_at = utc_now();
        let mut result = CommunityImport { imported: Vec::new(), rejected: Vec::new(), evicted: 0 };
        for (index, response) in responses.iter().enumerate() {
            match store.put_found(response, &retrieved_at) {
                Ok(system) => result.imported.push(CommunityImportedSystem {
                    address: system.address.to_string(),
                    name: system.name,
                    bodies: system.bodies.len() as u32,
                }),
                Err(error) => result.rejected.push(format!("system {}: {error}", index + 1)),
            }
        }
        let limit = self.prefs().limit_mib;
        if limit > 0 {
            result.evicted = store.enforce_limit(u64::from(limit) * MIB).map_err(|e| e.to_string())?;
        }
        self.note_error(None);
        Ok(result)
    }

    fn failed(&self, message: String) -> CommunityFetch {
        self.note_error(Some(message.clone()));
        CommunityFetch { outcome: "failed", retry_after_ms: None, message: Some(message) }
    }

    fn recently_attempted(&self, address: u64, now: Instant) -> bool {
        self.attempted
            .lock()
            .ok()
            .and_then(|map| map.get(&address).copied())
            .is_some_and(|at| now.saturating_duration_since(at) < AUTO_RETRY_AFTER)
    }

    fn mark_attempted(&self, address: u64, now: Instant) {
        if let Ok(mut map) = self.attempted.lock() {
            map.retain(|_, at| now.saturating_duration_since(*at) < AUTO_RETRY_AFTER);
            map.insert(address, now);
        }
    }

    fn client(&self) -> Result<&live::Client, String> {
        self.client.get_or_init(live::Client::new).as_ref().map_err(Clone::clone)
    }

    /// P3: ask Spansh for one system and store the answer. Sends nothing while
    /// the setting is off, for an already stored system (unless `refresh`), for
    /// a system that failed recently this session (unless `refresh`), or when
    /// the usage-policy limiter says to wait. An answer that arrives after the
    /// setting was turned off is discarded.
    pub async fn fetch(&self, catalog_database: &Path, address: u64, refresh: bool) -> CommunityFetch {
        if !self.prefs().enabled {
            return CommunityFetch::of("off");
        }
        let path = self.store_location(catalog_database);
        if !refresh {
            match Store::open(&path).and_then(|store| store.get(address)) {
                Ok(Some(_)) => return CommunityFetch::of("stored"),
                Ok(None) => {}
                Err(error) => return self.failed(error.to_string()),
            }
            if self.recently_attempted(address, Instant::now()) {
                return CommunityFetch::of("skipped");
            }
        }
        if let Err(wait) = self.limiter.try_acquire(Instant::now()) {
            let retry_after_ms = u64::try_from(wait.as_millis()).unwrap_or(u64::MAX).max(1);
            return CommunityFetch { outcome: "rateLimited", retry_after_ms: Some(retry_after_ms), message: None };
        }
        self.mark_attempted(address, Instant::now());
        let response = match self.client() {
            Ok(client) => client.dump(address).await,
            Err(message) => return self.failed(message),
        };
        if !self.prefs().enabled {
            return CommunityFetch::of("off");
        }
        let store = match Store::open(&path) {
            Ok(store) => store,
            Err(error) => return self.failed(error.to_string()),
        };
        let retrieved_at = utc_now();
        let stored = match response {
            live::Response::Found(raw) => match accept_found(&raw, address) {
                Ok(value) => store.put_found(&value, &retrieved_at).map(|_| "fetched"),
                Err(message) => return self.failed(message),
            },
            live::Response::NotFound => store.put_not_found(address, &retrieved_at).map(|_| "notFound"),
            live::Response::Failed { message, pause } => {
                if let Some(pause) = pause {
                    self.limiter.pause(Instant::now(), pause);
                }
                return self.failed(message);
            }
        };
        let outcome = match stored {
            Ok(outcome) => outcome,
            Err(error) => return self.failed(format!("Spansh's answer could not be stored: {error}")),
        };
        if let Ok(mut map) = self.attempted.lock() {
            map.remove(&address);
        }
        let limit = self.prefs().limit_mib;
        if limit > 0 {
            if let Err(error) = store.enforce_limit(u64::from(limit) * MIB) {
                return self.failed(error.to_string());
            }
        }
        self.note_error(None);
        CommunityFetch::of(outcome)
    }

    /// P4: search Spansh by name or id64. Sends nothing while off, for an
    /// invalid query, or when the shared limiter says to wait.
    pub async fn search(&self, catalog_database: &Path, query: &str) -> CommunitySearch {
        if !self.prefs().enabled {
            return CommunitySearch::of("off");
        }
        let query = match live::normalize_query(query) {
            Ok(query) => query,
            Err(message) => return CommunitySearch { message: Some(message.into()), ..CommunitySearch::of("invalid") },
        };
        if let Err(wait) = self.limiter.try_acquire(Instant::now()) {
            let retry_after_ms = u64::try_from(wait.as_millis()).unwrap_or(u64::MAX).max(1);
            return CommunitySearch { retry_after_ms: Some(retry_after_ms), ..CommunitySearch::of("rateLimited") };
        }
        let response = match self.client() {
            Ok(client) => client.search(&query).await,
            Err(message) => return self.search_failed(message),
        };
        if !self.prefs().enabled {
            return CommunitySearch::of("off");
        }
        let raw = match response {
            live::Response::Found(raw) => raw,
            live::Response::NotFound => return CommunitySearch::of("found"),
            live::Response::Failed { message, pause } => {
                if let Some(pause) = pause {
                    self.limiter.pause(Instant::now(), pause);
                }
                return self.search_failed(message);
            }
        };
        let (count, matches) = match parse_search(&raw) {
            Ok(parsed) => parsed,
            Err(message) => return self.search_failed(message),
        };
        let addresses: Vec<String> = matches.iter().map(|(id, ..)| id.to_string()).collect();
        let known = catalog::known_addresses(catalog_database, &addresses).unwrap_or_default();
        let ids: Vec<u64> = matches.iter().map(|(id, ..)| *id).collect();
        let stored = Store::open(&self.store_location(catalog_database))
            .and_then(|store| store.found_addresses(&ids))
            .unwrap_or_default();
        self.note_error(None);
        CommunitySearch {
            count,
            results: matches
                .into_iter()
                .map(|(id, name, [x, y, z])| CommunitySearchResult {
                    in_catalogue: known.contains(&id.to_string()),
                    stored: stored.contains(&id),
                    address: id.to_string(),
                    name,
                    x,
                    y,
                    z,
                })
                .collect(),
            ..CommunitySearch::of("found")
        }
    }

    fn search_failed(&self, message: String) -> CommunitySearch {
        self.note_error(Some(message.clone()));
        CommunitySearch { message: Some(message), ..CommunitySearch::of("failed") }
    }

    /// P4 (owner decision D2): stored community systems matching `query`,
    /// excluding systems the journal catalogue already lists. Offline; empty
    /// while community data is off.
    pub fn stored_systems(
        &self,
        catalog_database: &Path,
        query: &str,
        limit: usize,
    ) -> Result<Vec<CommunityStoredSystem>, String> {
        if !self.prefs().enabled {
            return Ok(Vec::new());
        }
        let path = self.store_location(catalog_database);
        if !path.exists() {
            return Ok(Vec::new());
        }
        let matches = Store::open(&path)
            .and_then(|store| store.find_by_name(query, limit.saturating_mul(2)))
            .map_err(|error| error.to_string())?;
        let addresses: Vec<String> = matches.iter().map(|(id, _)| id.to_string()).collect();
        let known = catalog::known_addresses(catalog_database, &addresses).map_err(|error| error.to_string())?;
        Ok(matches
            .into_iter()
            .filter(|(id, _)| !known.contains(&id.to_string()))
            .take(limit)
            .map(|(id, name)| CommunityStoredSystem { address: id.to_string(), name })
            .collect())
    }

    /// P4: a view of a system the journals never recorded, built only from
    /// its stored Spansh answer. `None` while off, when nothing (or only
    /// "not found") is stored, or for a malformed address.
    pub fn community_system(&self, catalog_database: &Path, address: &str) -> Option<SystemSnapshot> {
        if !self.prefs().enabled {
            return None;
        }
        let id = address.parse::<u64>().ok()?;
        let path = self.store_location(catalog_database);
        if !path.exists() {
            return None;
        }
        let stored = Store::open(&path).and_then(|store| store.get(id)).ok()??;
        let Stored::Found { system, retrieved_at, .. } = &stored else { return None };
        let observed_at = system.source_updated_at.clone().unwrap_or_else(|| retrieved_at.clone());
        let position = system.coords.map(|coords| GalacticPosition::community(coords, observed_at));
        let mut view = SystemSnapshot::community_only(id.to_string(), system.name.clone(), position);
        snapshot::apply_community_only(&mut view, &stored);
        Some(view)
    }

    /// The store file in use: the chosen folder, or beside the catalogue.
    pub fn store_location(&self, catalog_database: &Path) -> PathBuf {
        match self.prefs().folder {
            Some(folder) => folder.join(FILE_NAME),
            None => store_path(catalog_database),
        }
    }

    /// P4: move the store to a folder the user chose (`Some`) or back beside
    /// the catalogue (`None`), as the catalogue itself relocates: a verified
    /// SQLite copy that never overwrites a file, with the previous file left
    /// in place. If the folder already holds community data (for example a
    /// copy left by an earlier move), the current data is merged into it,
    /// newest answer per system kept, so nothing fetched is lost.
    /// Returns a reader-facing sentence.
    pub fn relocate(
        &self,
        catalog_database: &Path,
        journal: Option<&Path>,
        folder: Option<PathBuf>,
    ) -> Result<String, String> {
        if let Some(folder) = &folder {
            check_folder(folder, journal)?;
        }
        let from = self.store_location(catalog_database);
        let to = folder.as_ref().map_or_else(|| store_path(catalog_database), |folder| folder.join(FILE_NAME));
        let message = if same_location(&from, &to) {
            "Community data is already stored there."
        } else if to.exists() {
            let target = Store::open(&to)
                .and_then(|store| store.usage().map(|_| store))
                .map_err(|error| format!("The file already in that folder is not usable community data ({error})."))?;
            if from.is_file() {
                target
                    .merge_from(&from)
                    .map_err(|error| format!("Could not merge community data into that folder ({error})."))?;
            }
            "That folder already held community data; your current data was merged into it (the newest answer for each system is kept). The previous file was left where it was."
        } else if from.is_file() {
            copy_store(&from, &to)?;
            "Community data was copied to the new folder. The previous file was left where it was; you can delete it."
        } else {
            "Community data will be stored in the new folder."
        };
        let mut next = self.prefs();
        next.folder = folder;
        self.persist(&next).map_err(|error| format!("Could not save the new location ({error})."))?;
        if let Ok(mut prefs) = self.prefs.lock() {
            *prefs = next.clone();
        }
        if next.limit_mib > 0 && to.is_file() {
            Store::open(&to)
                .and_then(|store| store.enforce_limit(u64::from(next.limit_mib) * MIB))
                .map_err(|error| error.to_string())?;
        }
        Ok(message.into())
    }

    pub fn clear(&self, catalog_database: &Path) -> Result<(), String> {
        let path = self.store_location(catalog_database);
        if path.is_file() {
            Store::open(&path).and_then(|s| s.clear()).map_err(|e| e.to_string())?;
        }
        self.note_error(None);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::BodyRecord;
    use serde_json::json;

    const ADDRESS: u64 = 9_370_295_291;

    fn sample() -> String {
        json!({"system": {"id64": ADDRESS, "name": "Sys", "date": "2026-12-09T22:50:33Z", "bodies": [
            {"id64": (1u64 << 55) + ADDRESS, "bodyId": 1, "name": "Sys 1", "type": "Planet",
             "updateTime": "2026-12-09T22:47:00Z", "reserveLevel": "Major"}]}})
        .to_string()
    }

    fn journal_snapshot() -> SystemSnapshot {
        SystemSnapshot::for_tests(
            ADDRESS.to_string(),
            "Sys".into(),
            vec![BodyRecord {
                id: 1,
                name: "Sys 1".into(),
                kind: "Planet".into(),
                scan: json!({"event":"Scan"}),
                community: None,
            }],
            Some(1),
        )
    }

    #[test]
    fn off_by_default_and_never_touches_snapshots_or_files_while_off() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("catalog.sqlite");
        let service = CommunityData::new(dir.path());
        let status = service.status(Some(&db));
        assert!(!status.enabled);
        assert_eq!((status.systems, status.limit_mib), (0, 0));
        let mut snap = journal_snapshot();
        service.apply(&db, &mut snap);
        assert!(snap.community.is_none());
        assert!(!store_path(&db).exists(), "nothing created while off");
    }

    #[test]
    fn import_then_enable_composes_and_settings_persist() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("catalog.sqlite");
        let service = CommunityData::new(dir.path());
        let imported = service.import(&db, &sample()).unwrap();
        assert_eq!(imported.imported[0].address, ADDRESS.to_string());
        assert!(imported.rejected.is_empty());
        let mut snap = journal_snapshot();
        service.apply(&db, &mut snap);
        assert!(snap.community.is_none(), "stored but not used while off");
        service.update(CommunityChange { enabled: Some(true), limit_mib: Some(50) }, Some(&db)).unwrap();
        service.apply(&db, &mut snap);
        assert_eq!(snap.bodies[0].scan["ReserveLevel"], json!("MajorResources"));
        let reloaded = CommunityData::new(dir.path());
        let status = reloaded.status(Some(&db));
        assert_eq!((status.enabled, status.limit_mib, status.systems), (true, 50, 1));
        assert!(status.location.unwrap().ends_with(FILE_NAME));
        service.clear(&db).unwrap();
        assert_eq!(service.status(Some(&db)).systems, 0);
    }

    #[test]
    fn bad_input_is_reported_not_stored() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("catalog.sqlite");
        let service = CommunityData::new(dir.path());
        assert!(service.import(&db, "{}").is_err());
        let mixed = format!(
            "[{}, {{\"id64\": 1.5, \"name\": \"x\", \"bodies\": []}}]",
            json!(serde_json::from_str::<serde_json::Value>(&sample()).unwrap()["system"])
        );
        let result = service.import(&db, &mixed).unwrap();
        assert_eq!((result.imported.len(), result.rejected.len()), (1, 1));
        assert!(service
            .update(CommunityChange { enabled: None, limit_mib: Some(MAX_LIMIT_MIB + 1) }, Some(&db))
            .is_err());
        fs::write(dir.path().join(CONFIG), b"{\"enabled\":true,\"surprise\":1}").unwrap();
        assert!(!CommunityData::new(dir.path()).status(None).enabled, "unknown preference shape falls back to off");
    }

    fn run<F: std::future::Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }

    /// P3: every path that must not reach the network returns before the
    /// client is even built (no test here sends a request).
    #[test]
    fn fetch_sends_nothing_while_off_stored_recently_failed_or_rate_limited() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("catalog.sqlite");
        let service = CommunityData::new(dir.path());
        assert_eq!(run(service.fetch(&db, ADDRESS, false)).outcome, "off");
        assert_eq!(run(service.fetch(&db, ADDRESS, true)).outcome, "off", "Refresh is off too");
        assert!(!store_path(&db).exists(), "nothing created while off");

        service.update(CommunityChange { enabled: Some(true), limit_mib: None }, Some(&db)).unwrap();
        service.import(&db, &sample()).unwrap();
        assert_eq!(run(service.fetch(&db, ADDRESS, false)).outcome, "stored", "never re-requested on revisit");

        let other = ADDRESS + 1;
        service.mark_attempted(other, Instant::now());
        assert_eq!(run(service.fetch(&db, other, false)).outcome, "skipped");

        service.limiter.try_acquire(Instant::now()).unwrap();
        let limited = run(service.fetch(&db, other, true));
        assert_eq!(limited.outcome, "rateLimited");
        assert!(limited.retry_after_ms.is_some_and(|ms| (1..=1000).contains(&ms)));
        assert!(service.client.get().is_none(), "no connection was ever prepared");
        let json = serde_json::to_value(&limited).unwrap();
        assert_eq!(json["outcome"], json!("rateLimited"));
        assert!(json.get("message").is_none());
    }

    #[test]
    fn answers_must_describe_the_requested_system() {
        let body = sample();
        assert!(accept_found(&body, ADDRESS).is_ok());
        assert_eq!(accept_found(&body, ADDRESS + 1).unwrap_err(), "Spansh answered with a different system.");
        assert!(accept_found("<html>busy</html>", ADDRESS).is_err());
        assert!(accept_found("{\"error\":\"x\"}", ADDRESS).is_err());
        // 64-bit addresses above 2^53 compare exactly.
        let big = 18_014_398_509_481_985u64;
        let exact = format!("{{\"system\":{{\"id64\":{big}}}}}");
        assert!(accept_found(&exact, big).is_ok());
        assert!(accept_found(&exact, big - 1).is_err());
    }

    #[test]
    fn automatic_retries_wait_after_a_failure_but_refresh_does_not() {
        let service = CommunityData::new(tempfile::tempdir().unwrap().path());
        let t0 = Instant::now();
        service.mark_attempted(7, t0);
        assert!(service.recently_attempted(7, t0 + Duration::from_secs(60)));
        assert!(!service.recently_attempted(7, t0 + AUTO_RETRY_AFTER));
        assert!(!service.recently_attempted(8, t0));
    }

    fn with_coords(id: u64, name: &str) -> String {
        json!({"system": {"id64": id, "name": name, "date": "2026-12-09T22:50:33Z",
            "coords": {"x": -12.5, "y": 3.25, "z": 41000.0}, "bodies": [
            {"id64": (1u64 << 55) + id, "bodyId": 1, "name": format!("{name} 1"), "type": "Planet",
             "updateTime": "2026-12-09T22:47:00Z"}]}})
        .to_string()
    }

    fn enabled(dir: &Path) -> (CommunityData, PathBuf) {
        let db = dir.join("catalog.sqlite");
        let service = CommunityData::new(dir);
        service.update(CommunityChange { enabled: Some(true), limit_mib: None }, Some(&db)).unwrap();
        (service, db)
    }

    #[test]
    fn search_sends_nothing_while_off_invalid_or_rate_limited() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("catalog.sqlite");
        let service = CommunityData::new(dir.path());
        assert_eq!(run(service.search(&db, "Sol")).outcome, "off");
        service.update(CommunityChange { enabled: Some(true), limit_mib: None }, Some(&db)).unwrap();
        let invalid = run(service.search(&db, " x "));
        assert_eq!(invalid.outcome, "invalid");
        assert!(invalid.message.unwrap().contains("two characters"));
        service.limiter.try_acquire(Instant::now()).unwrap();
        let limited = run(service.search(&db, "Sol"));
        assert_eq!(limited.outcome, "rateLimited");
        assert!(limited.retry_after_ms.is_some());
        assert!(service.client.get().is_none(), "no connection was ever prepared");
        let json = serde_json::to_value(&limited).unwrap();
        assert_eq!(json["results"], json!([]));
        assert!(json.get("message").is_none());
    }

    #[test]
    fn search_answers_follow_the_documented_shape_with_exact_ids() {
        let big = 18_014_398_509_481_985u64;
        let raw = format!(
            "{{\"query\":\"gr\",\"count\":42,\"results\":[{{\"id64\":{big},\"name\":\"Graea Hypue TJ-Q d5-19\",\"x\":-1.5,\"y\":2,\"z\":3.25}}]}}"
        );
        let (count, results) = parse_search(&raw).unwrap();
        assert_eq!(count, 42);
        assert_eq!(results, vec![(big, "Graea Hypue TJ-Q d5-19".to_string(), [-1.5, 2.0, 3.25])]);
        let many: Vec<String> =
            (0..15).map(|i| format!("{{\"id64\":{i},\"name\":\"S{i}\",\"x\":0,\"y\":0,\"z\":0}}")).collect();
        let (count, results) = parse_search(&format!("{{\"results\":[{}]}}", many.join(","))).unwrap();
        assert_eq!((count, results.len()), (10, 10), "at most ten kept; a missing count is at least the kept number");
        assert!(parse_search("{\"results\":[{\"id64\":1,\"name\":\"S\",\"x\":0,\"y\":0}]}").is_err(), "missing z");
        assert!(parse_search("{\"results\":[{\"id64\":-1,\"name\":\"S\",\"x\":0,\"y\":0,\"z\":0}]}").is_err());
        assert!(parse_search("{\"error\":\"x\"}").is_err());
        assert!(parse_search("<html>").is_err());
        assert_eq!(parse_search("{\"count\":0,\"results\":[]}").unwrap(), (0, Vec::new()));
    }

    #[test]
    fn stored_systems_offer_only_unvisited_stored_systems_while_on() {
        let dir = tempfile::tempdir().unwrap();
        let (service, db) = enabled(dir.path());
        service.import(&db, &with_coords(ADDRESS, "Flyiedge TP-K c10-10")).unwrap();
        service.import(&db, &with_coords(ADDRESS + 1, "Flyiedge AB-C d1")).unwrap();
        // The journal catalogue knows the second one: the normal picker lists it.
        let conn = rusqlite::Connection::open(&db).unwrap();
        conn.execute_batch(
            "CREATE TABLE systems (address TEXT PRIMARY KEY, name TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT '');",
        )
        .unwrap();
        conn.execute("INSERT INTO systems(address,name) VALUES(?1,'Flyiedge AB-C d1')", [(ADDRESS + 1).to_string()])
            .unwrap();
        drop(conn);
        let found = service.stored_systems(&db, "flyiedge", 20).unwrap();
        assert_eq!(
            found,
            vec![CommunityStoredSystem { address: ADDRESS.to_string(), name: "Flyiedge TP-K c10-10".into() }]
        );
        service.update(CommunityChange { enabled: Some(false), limit_mib: None }, Some(&db)).unwrap();
        assert!(service.stored_systems(&db, "flyiedge", 20).unwrap().is_empty(), "off: nothing offered");
    }

    #[test]
    fn an_unvisited_stored_system_opens_as_a_community_only_view() {
        let dir = tempfile::tempdir().unwrap();
        let (service, db) = enabled(dir.path());
        assert!(service.community_system(&db, &ADDRESS.to_string()).is_none(), "nothing stored");
        service.import(&db, &with_coords(ADDRESS, "Flyiedge TP-K c10-10")).unwrap();
        let view = service.community_system(&db, &ADDRESS.to_string()).unwrap();
        assert!(view.bodies.is_empty(), "never shaped as journal bodies");
        assert_eq!(view.community_bodies.len(), 1);
        let community = view.community.as_ref().unwrap();
        assert!(community.community_only_system && !community.missing_info);
        assert_eq!(community.status, "stored");
        let json = serde_json::to_value(&view).unwrap();
        assert_eq!(json["name"], json!("Flyiedge TP-K c10-10"));
        assert_eq!(json["galacticPosition"]["sourceEvent"], json!("Spansh"), "labelled, not a journal StarPos");
        assert_eq!(json["galacticPosition"]["z"], json!(41000.0));
        assert_eq!(json["galacticPosition"]["observedAt"], json!("2026-12-09T22:50:33Z"));
        assert_eq!(json["community"]["communityOnlySystem"], json!(true));
        assert!(json.get("firstScanAt").is_none_or(Value::is_null));
        assert!(service.community_system(&db, "not-a-number").is_none());
        service.update(CommunityChange { enabled: Some(false), limit_mib: None }, Some(&db)).unwrap();
        assert!(service.community_system(&db, &ADDRESS.to_string()).is_none(), "off: stays not found");
    }

    fn found_at(store: &Path, id: u64, name: &str, at: &str) {
        Store::open(store)
            .unwrap()
            .put_found(&json!({"system": {"id64": id, "name": name, "bodies": []}}), at)
            .unwrap();
    }

    fn retrieved(store: &Path, id: u64) -> Option<String> {
        match Store::open(store).unwrap().get(id).unwrap()? {
            Stored::Found { retrieved_at, .. } | Stored::NotFound { retrieved_at } => Some(retrieved_at),
        }
    }

    #[test]
    fn relocating_copies_verifies_and_leaves_the_previous_file() {
        let dir = tempfile::tempdir().unwrap();
        let (service, db) = enabled(dir.path());
        let chosen = dir.path().join("chosen");
        fs::create_dir(&chosen).unwrap();
        let default = store_path(&db);
        found_at(&default, ADDRESS, "Sys", "2026-12-16T01:00:00Z");
        let message = service.relocate(&db, None, Some(chosen.clone())).unwrap();
        assert!(message.contains("copied"), "{message}");
        let moved = chosen.join(FILE_NAME);
        assert_eq!(service.store_location(&db), moved);
        assert_eq!(retrieved(&moved, ADDRESS).as_deref(), Some("2026-12-16T01:00:00Z"));
        assert!(default.is_file(), "the previous file is left in place");
        let status = service.status(Some(&db));
        assert!(status.custom_location);
        assert_eq!(status.location.as_deref(), Some(moved.to_string_lossy().as_ref()));
        assert_eq!(status.systems, 1);
        // The choice survives a restart; older preference files without it stay valid.
        assert_eq!(CommunityData::new(dir.path()).store_location(&db), moved);
        fs::write(dir.path().join(CONFIG), r#"{"enabled":true,"limitMib":0}"#).unwrap();
        assert!(CommunityData::new(dir.path()).prefs().enabled);
        assert_eq!(service.relocate(&db, None, Some(chosen)).unwrap(), "Community data is already stored there.");
    }

    #[test]
    fn moving_back_merges_the_newest_answer_per_system_so_nothing_is_lost() {
        let dir = tempfile::tempdir().unwrap();
        let (service, db) = enabled(dir.path());
        let chosen = dir.path().join("chosen");
        fs::create_dir(&chosen).unwrap();
        let default = store_path(&db);
        found_at(&default, ADDRESS, "Sys", "2026-12-16T01:00:00Z");
        service.relocate(&db, None, Some(chosen.clone())).unwrap();
        // Fetched while away: a refresh of the same system and a new one.
        found_at(&chosen.join(FILE_NAME), ADDRESS, "Sys", "2026-12-16T05:00:00Z");
        found_at(&chosen.join(FILE_NAME), ADDRESS + 1, "New", "2026-12-16T05:00:00Z");
        // The stale copy left at the default location gets an even older extra row.
        found_at(&default, ADDRESS + 2, "Old only", "2026-12-15T00:00:00Z");
        let message = service.relocate(&db, None, None).unwrap();
        assert!(message.contains("merged"), "{message}");
        assert!(!service.status(Some(&db)).custom_location);
        assert_eq!(retrieved(&default, ADDRESS).as_deref(), Some("2026-12-16T05:00:00Z"), "newer answer kept");
        assert!(retrieved(&default, ADDRESS + 1).is_some(), "data fetched while away is kept");
        assert!(retrieved(&default, ADDRESS + 2).is_some(), "rows only in the target are kept");
        // Merging never replaces a newer row with an older one.
        let other = dir.path().join("other");
        fs::create_dir(&other).unwrap();
        found_at(&other.join(FILE_NAME), ADDRESS, "Sys", "2026-12-14T00:00:00Z");
        service.relocate(&db, None, Some(other.clone())).unwrap();
        assert_eq!(retrieved(&other.join(FILE_NAME), ADDRESS).as_deref(), Some("2026-12-16T05:00:00Z"));
    }

    #[test]
    fn unsuitable_folders_are_refused_and_nothing_changes() {
        let dir = tempfile::tempdir().unwrap();
        let (service, db) = enabled(dir.path());
        let journal = dir.path().join("journals");
        let inside_journal = journal.join("sub");
        fs::create_dir_all(&inside_journal).unwrap();
        let cache = dir.path().join("cache");
        fs::create_dir(&cache).unwrap();
        fs::write(cache.join("owner"), "orbitographer-material-cache-v1\n").unwrap();
        let inside_cache = cache.join("sub");
        fs::create_dir(&inside_cache).unwrap();
        for (folder, expected) in [
            (inside_journal, "journal folder"),
            (journal.clone(), "journal folder"),
            (inside_cache, "material cache"),
            (dir.path().join("missing"), "existing local folder"),
            (PathBuf::from("relative"), "complete folder path"),
        ] {
            let error = service.relocate(&db, Some(&journal), Some(folder.clone())).unwrap_err();
            assert!(error.contains(expected), "{folder:?}: {error}");
        }
        assert!(!service.status(Some(&db)).custom_location, "nothing changed");
        assert_eq!(service.store_location(&db), store_path(&db));
    }
}
