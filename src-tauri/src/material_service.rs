//! Application-owned settings and capability lifecycle for generated materials.
use crate::{
    allowed_navigation,
    data_storage::DataStorage,
    material_cache::{self, format::hex, location::GIB, scheduler::Scheduler, Store},
    material_transport::{reply, serve_material, single, Access, Transfers, SHIPPING},
    AppState,
};
use hyper::{header::HeaderValue, server::conn::http1, service::service_fn, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde::{Deserialize, Serialize};
use std::{
    convert::Infallible,
    fs::File,
    io::{self, Read},
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{Manager, Wry};
use tokio::sync::Semaphore;

pub(crate) const CONFIG: &str = "material-cache.json";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Preferences {
    enabled: bool,
    capacity_gib: u8,
    folder: Option<PathBuf>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self { enabled: false, capacity_gib: (material_cache::DEFAULT_QUOTA / GIB) as u8, folder: None }
    }
}

impl Preferences {
    fn quota(&self) -> u64 {
        u64::from(self.capacity_gib) * GIB
    }
}

#[cfg(windows)]
pub(crate) fn is_owned_preferences(bytes: &[u8]) -> bool {
    serde_json::from_slice::<Preferences>(bytes).is_ok_and(|prefs| {
        (1..=20).contains(&prefs.capacity_gib) && prefs.folder.as_ref().is_none_or(|folder| folder.is_absolute())
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    enabled: bool,
    capacity_gib: u8,
    used_bytes: Option<u64>,
    location: PathBuf,
    custom_location: bool,
    problem: Option<&'static str>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Change {
    Update { enabled: bool, capacity_gib: u8 },
    ChooseLocation,
    DefaultLocation,
    Clear,
}

#[derive(Serialize)]
pub struct Capability {
    endpoint: String,
    token: String,
}

struct State {
    prefs: Preferences,
    store: Option<Arc<Store>>,
    token: Option<HeaderValue>,
    suspended: bool,
}

pub struct MaterialService {
    config: PathBuf,
    local: PathBuf,
    endpoint: Option<String>,
    scheduler: Arc<Scheduler>,
    transfers: Transfers,
    closing: AtomicBool,
    state: Mutex<State>,
}

pub struct BoundListener {
    socket: TcpListener,
    endpoint: String,
}

impl BoundListener {
    pub fn bind(context: &mut tauri::Context<Wry>) -> io::Result<Self> {
        let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        socket.set_nonblocking(true)?;
        let endpoint = format!("http://{}", socket.local_addr()?);
        let security = &mut context.config_mut().app.security;
        for csp in [&mut security.csp, &mut security.dev_csp].into_iter().flatten() {
            let mut directives: std::collections::HashMap<_, _> = csp.clone().into();
            directives.entry("connect-src".to_string()).or_default().push(&endpoint);
            *csp = directives.into();
        }
        Ok(Self { socket, endpoint })
    }

    pub fn start(self, service: Arc<MaterialService>) {
        let host = HeaderValue::from_str(&self.endpoint[7..]).expect("validated local endpoint");
        let origin = HeaderValue::from_static(if tauri::is_dev() {
            "http://127.0.0.1:1420"
        } else if cfg!(windows) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        });
        tauri::async_runtime::spawn(async move {
            let Ok(socket) = tokio::net::TcpListener::from_std(self.socket) else { return };
            let connections = Arc::new(Semaphore::new(8));
            loop {
                service.transfers.expire();
                let Ok(accepted) = tokio::time::timeout(Duration::from_secs(1), socket.accept()).await else {
                    continue;
                };
                let Ok((stream, peer)) = accepted else { break };
                if !peer.ip().is_loopback() {
                    continue;
                }
                let Ok(lease) = connections.clone().try_acquire_owned() else { continue };
                let _ = stream.set_nodelay(true);
                let (service, host, origin) = (service.clone(), host.clone(), origin.clone());
                tauri::async_runtime::spawn(async move {
                    let handler = service_fn(move |request: hyper::Request<hyper::body::Incoming>| {
                        let (service, host, origin) = (service.clone(), host.clone(), origin.clone());
                        async move {
                            let headers = request.headers();
                            let response = if single(headers, "host") == Some(&host)
                                && single(headers, "origin") == Some(&origin)
                                && request.uri().authority().is_none()
                            {
                                let access = service.access();
                                serve_material(request, &service.transfers, access, SHIPPING, &origin).await
                            } else {
                                reply(StatusCode::FORBIDDEN, "", None)
                            };
                            Ok::<_, Infallible>(response)
                        }
                    });
                    let mut server = http1::Builder::new();
                    server
                        .timer(TokioTimer::new())
                        .header_read_timeout(Duration::from_secs(4))
                        .max_headers(24)
                        .max_buf_size(32 * 1024);
                    let connection = server.serve_connection(TokioIo::new(stream), handler);
                    let _ = tokio::time::timeout(Duration::from_secs(45), connection).await;
                    drop(lease);
                });
            }
        });
    }
}

fn open_preferences(path: &Path) -> Preferences {
    let read = || -> io::Result<Preferences> {
        let mut bytes = Vec::new();
        File::open(path)?.take(65537).read_to_end(&mut bytes)?;
        if bytes.len() > 65536 {
            return Err(io::Error::other("Material cache preference too large"));
        }
        let prefs: Preferences = serde_json::from_slice(&bytes)?;
        if !(1..=20).contains(&prefs.capacity_gib) {
            return Err(io::Error::other("Invalid material cache capacity"));
        }
        Ok(prefs)
    };
    read().unwrap_or_default()
}

fn new_token() -> io::Result<HeaderValue> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(HeaderValue::from_str(&hex(&bytes)).expect("hexadecimal capability"))
}

fn reconcile(store: &Store) -> io::Result<()> {
    while store.maintenance()? {}
    Ok(())
}

impl MaterialService {
    #[cfg(windows)]
    pub(crate) fn config_directory(&self) -> &Path {
        self.config.parent().expect("application config directory")
    }

    pub fn new(config_dir: PathBuf, local: PathBuf, listener: Option<&BoundListener>) -> Self {
        let config = config_dir.join(CONFIG);
        Self {
            endpoint: listener.map(|listener| listener.endpoint.clone()),
            scheduler: Scheduler::new(2),
            transfers: Transfers::new(),
            closing: AtomicBool::new(false),
            state: Mutex::new(State { prefs: open_preferences(&config), store: None, token: None, suspended: false }),
            local,
            config,
        }
    }

    fn root(&self, prefs: &Preferences) -> PathBuf {
        material_cache::app_local_path(prefs.folder.as_deref().unwrap_or(&self.local))
    }

    fn open(&self, storage: &DataStorage, prefs: &Preferences) -> io::Result<Arc<Store>> {
        let connection = storage.connection().map_err(|_| io::Error::other("Catalogue protection unavailable"))?;
        #[allow(unused_mut)]
        let mut protected = vec![connection.database_path, connection.effective_journal_directory, self.config.clone()];
        #[cfg(windows)]
        protected.push(self.local.join("EBWebView"));
        if prefs.folder.is_none() {
            material_cache::location::ensure_private_app_dir(&self.local)?;
        }
        let store = Store::open(&self.root(prefs), &protected, prefs.quota())?;
        reconcile(&store)?;
        Ok(Arc::new(store))
    }

    fn persist(&self, prefs: &Preferences) -> io::Result<()> {
        let dir = self.config.parent().expect("application config directory");
        material_cache::location::ensure_private_app_dir(dir)?;
        let file = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&file, prefs)?;
        file.as_file().sync_all()?;
        file.persist(&self.config).map_err(|error| error.error)?;
        Ok(())
    }

    fn access(&self) -> Option<Access> {
        if self.closing.load(Ordering::Acquire) {
            return None;
        }
        let state = self.state.try_lock().ok()?;
        if state.suspended || !state.prefs.enabled {
            return None;
        }
        let store = state.store.clone()?;
        let epoch = store.generation();
        Some(Access { store, scheduler: self.scheduler.clone(), token: state.token.clone()?, epoch })
    }

    fn available(&self, state: &mut State, storage: &DataStorage) -> io::Result<()> {
        if state.store.is_some() || !(state.prefs.enabled || self.root(&state.prefs).try_exists()?) {
            return Ok(());
        }
        let store = self.open(storage, &state.prefs)?;
        store.set_enabled(state.prefs.enabled)?;
        store.set_suspended(state.suspended)?;
        state.token = state.prefs.enabled.then(new_token).transpose()?;
        state.store = Some(store);
        Ok(())
    }

    fn status(&self, state: &State, unavailable: bool) -> Status {
        let disk = state.store.as_ref().map(|store| store.storage_status());
        let problem = if unavailable
            || disk.as_ref().is_some_and(Result::is_err)
            || (state.prefs.enabled && self.endpoint.is_none())
        {
            Some("unavailable")
        } else if disk.as_ref().is_some_and(|result| matches!(result, Ok((_, true)))) {
            Some("insufficientSpace")
        } else {
            None
        };
        Status {
            enabled: state.prefs.enabled,
            capacity_gib: state.prefs.capacity_gib,
            used_bytes: match disk {
                Some(Ok((bytes, _))) => Some(bytes),
                _ if problem.is_none() => Some(0),
                _ => None,
            },
            location: self.root(&state.prefs),
            custom_location: state.prefs.folder.is_some(),
            problem,
        }
    }

    fn update(&self, state: &mut State, storage: &DataStorage, next: Preferences, relocate: bool) -> io::Result<()> {
        let replace = relocate && self.root(&next) != self.root(&state.prefs);
        let requires_store = replace || (next.enabled && state.store.is_none());
        let new_store = requires_store.then(|| self.open(storage, &next)).transpose()?;
        let token = if next.enabled && (requires_store || !state.prefs.enabled) {
            Some(new_token()?)
        } else if next.enabled {
            state.token.clone()
        } else {
            None
        };
        self.persist(&next)?;
        if replace || !next.enabled {
            if let Some(old) = &state.store {
                old.set_enabled(false)?;
            }
            self.transfers.invalidate();
        }
        if let Some(store) = new_store {
            state.store = Some(store);
        }
        state.prefs = next;
        state.token = token;
        if let Some(store) = &state.store {
            store.resize(state.prefs.quota())?;
            store.set_suspended(state.suspended)?;
            store.set_enabled(state.prefs.enabled)?;
            reconcile(store)?;
        }
        Ok(())
    }

    pub fn shutdown(&self) {
        self.closing.store(true, Ordering::Release);
        if let Ok(mut state) = self.state.try_lock() {
            state.token = None;
            if let Some(store) = &state.store {
                let _ = store.set_enabled(false);
            }
            self.transfers.invalidate();
        }
    }
}

fn trusted(webview: &tauri::Webview) -> bool {
    webview.label() == "main" && webview.url().is_ok_and(|url| allowed_navigation(&url, tauri::is_dev()))
}

#[tauri::command]
pub async fn material_cache_settings(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    change: Option<Change>,
) -> Result<Status, String> {
    if !trusted(&webview) {
        return Err("Material cache is unavailable.".into());
    }
    let service = app.state::<Arc<MaterialService>>().inner().clone();
    let storage = app.state::<AppState>().storage.clone();
    let selected = if matches!(change, Some(Change::ChooseLocation)) {
        crate::pick_folder_dialog(app.clone(), "Choose a parent folder for the material cache", None).await?
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = service.state.lock().map_err(|_| "Material cache is unavailable.")?;
        let unavailable = service.available(&mut state, &storage).is_err();
        let mut next = state.prefs.clone();
        let relocate = matches!(change, Some(Change::ChooseLocation | Change::DefaultLocation));
        match change {
            None | Some(Change::ChooseLocation) if selected.is_none() => return Ok(service.status(&state, unavailable)),
            Some(Change::ChooseLocation) => next.folder = selected,
            Some(Change::DefaultLocation) => next.folder = None,
            Some(Change::Update { enabled, capacity_gib }) => {
                if !(1..=20).contains(&capacity_gib) {
                    return Err("Enter a capacity from 1 to 20 GiB.".into());
                }
                next.enabled = enabled;
                next.capacity_gib = capacity_gib;
            }
            Some(Change::Clear) => {
                if unavailable {
                    return Err("The material cache is unavailable. Check its location and try again.".into());
                }
                if let Some(store) = &state.store {
                    let token = state
                        .prefs
                        .enabled
                        .then(new_token)
                        .transpose()
                        .map_err(|_| "Could not refresh the material cache.")?;
                    store.clear().and_then(|()| reconcile(store)).map_err(|_| "Could not clear the material cache.")?;
                    state.token = token;
                    service.transfers.invalidate();
                }
                return Ok(service.status(&state, false));
            }
            None => return Ok(service.status(&state, unavailable)),
        }
        service.update(&mut state, &storage, next, relocate).map_err(|_| {
            if relocate {
                "Could not change the cache location. Choose an available local folder outside your exploration data."
            } else {
                "Could not update the material cache. Check the cache location and available space."
            }
        })?;
        Ok(service.status(&state, false))
    })
    .await
    .map_err(|_| "Material cache is unavailable.")?
}

#[tauri::command]
pub async fn material_cache_capability(app: tauri::AppHandle, webview: tauri::Webview) -> Option<Capability> {
    if !trusted(&webview) {
        return None;
    }
    let service = app.state::<Arc<MaterialService>>().inner().clone();
    let storage = app.state::<AppState>().storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let endpoint = service.endpoint.clone()?;
        if service.closing.load(Ordering::Acquire) {
            return None;
        }
        let mut state = service.state.lock().ok()?;
        if !state.prefs.enabled {
            return None;
        }
        service.available(&mut state, &storage).ok()?;
        let token = state.token.as_ref()?.to_str().ok()?.to_owned();
        Some(Capability { endpoint, token })
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
pub async fn material_cache_suspend(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    suspended: bool,
) -> Result<(), String> {
    if !trusted(&webview) {
        return Err("Material cache is unavailable.".into());
    }
    let service = app.state::<Arc<MaterialService>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = service.state.lock().map_err(|_| "Material cache is unavailable.")?;
        state.suspended = suspended;
        if let Some(store) = &state.store {
            store.set_suspended(suspended).map_err(|_| "Material cache is unavailable.")?;
        }
        if suspended {
            service.transfers.invalidate();
        }
        Ok(())
    })
    .await
    .map_err(|_| "Material cache is unavailable.")?
}

#[cfg(all(test, any(windows, target_os = "linux")))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn first_launch_and_invalid_preferences_keep_the_cache_disabled() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join(CONFIG);
        for invalid in [None, Some("{}"), Some(r#"{"enabled":true,"capacityGib":21,"folder":null}"#)] {
            if let Some(value) = invalid {
                fs::write(&path, value).unwrap();
            }
            let prefs = open_preferences(&path);
            assert!(!prefs.enabled);
            assert_eq!(prefs.quota(), 5 * GIB);
            assert!(prefs.folder.is_none());
        }
    }

    #[test]
    fn relocation_retires_the_old_epoch_and_preserves_unowned_files_and_failed_preferences() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let storage = DataStorage::new(root.join("config"), root.join("catalogue")).unwrap();
        let service = MaterialService::new(root.join("config"), root.join("local"), None);
        let mut state = service.state.lock().unwrap();
        let default = Preferences { enabled: true, ..Preferences::default() };
        service.update(&mut state, &storage, default, false).unwrap();
        let old = state.store.clone().unwrap();
        assert!(old.generation().is_some());

        let custom = root.join("custom");
        fs::create_dir(&custom).unwrap();
        fs::write(custom.join("unrelated.txt"), b"leave intact").unwrap();
        let moved = Preferences { enabled: true, capacity_gib: 3, folder: Some(custom.clone()) };
        service.update(&mut state, &storage, moved, true).unwrap();
        assert!(old.generation().is_none());
        assert!(state.store.as_ref().unwrap().generation().is_some());
        assert_eq!(open_preferences(&service.config).folder.as_deref(), Some(custom.as_path()));
        assert_eq!(open_preferences(&service.config).quota(), 3 * GIB);
        assert_eq!(fs::read(custom.join("unrelated.txt")).unwrap(), b"leave intact");

        let bad = root.join("unowned");
        fs::create_dir(&bad).unwrap();
        fs::create_dir(material_cache::app_local_path(&bad)).unwrap();
        let sentinel = material_cache::app_local_path(&bad).join("keep.txt");
        fs::write(&sentinel, b"leave intact").unwrap();
        let invalid = Preferences { enabled: true, capacity_gib: 1, folder: Some(bad) };
        let live_token = state.token.clone().unwrap();
        assert!(service.update(&mut state, &storage, invalid, true).is_err());
        assert_eq!(open_preferences(&service.config).folder.as_deref(), Some(custom.as_path()));
        assert_eq!(state.token, Some(live_token));
        assert_eq!(fs::read(sentinel).unwrap(), b"leave intact");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_service_sets_private_app_dir_modes_without_modifying_user_parent() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let config_parent = root.join("xdg-config");
        let local_parent = root.join("xdg-data");
        let custom_parent = root.join("custom-parent");
        for dir in [&config_parent, &local_parent, &custom_parent] {
            fs::create_dir(dir).unwrap();
            fs::set_permissions(dir, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let config_dir = config_parent.join("orbitographer");
        let local_dir = local_parent.join("orbitographer");
        let storage = DataStorage::new(config_dir.clone(), root.join("catalogue")).unwrap();
        let service = MaterialService::new(config_dir.clone(), local_dir.clone(), None);
        let mut state = service.state.lock().unwrap();

        let default = Preferences { enabled: true, ..Preferences::default() };
        service.update(&mut state, &storage, default, false).unwrap();
        assert_eq!(fs::metadata(&config_dir).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(&local_dir).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(&config_parent).unwrap().permissions().mode() & 0o777, 0o755);
        assert_eq!(fs::metadata(&local_parent).unwrap().permissions().mode() & 0o777, 0o755);

        let moved = Preferences { enabled: true, capacity_gib: 2, folder: Some(custom_parent.clone()) };
        service.update(&mut state, &storage, moved, true).unwrap();
        assert_eq!(fs::metadata(&custom_parent).unwrap().permissions().mode() & 0o777, 0o755);
        assert_eq!(
            fs::metadata(material_cache::app_local_path(&custom_parent)).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }
}
