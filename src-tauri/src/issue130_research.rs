//! Native half of the Windows-only synthetic and terrestrial storage research harness.
mod transport;
pub use transport::{configure, start};

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering::Relaxed},
        Arc, Mutex,
    },
    time::Instant,
};
use tauri::ipc::{InvokeBody, Request, Response};

const MAX_PAYLOAD: usize = 25 * 1024 * 1024;
const MAX_DISK: u64 = 3 * 1024 * 1024 * 1024;

pub struct Research {
    files: PathBuf,
    token: String,
    terrain: bool,
    active: AtomicUsize,
    reserved: AtomicU64,
    samples: Mutex<Vec<Sample>>,
    engine: Option<(Arc<crate::material_cache::Store>, Arc<crate::material_cache::scheduler::Scheduler>)>,
    _lease: File,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Sample {
    id: u16,
    kind: &'static str,
    bytes: usize,
    copy_ms: f64,
    hash_ms: f64,
    io_ms: f64,
    blocking_ms: f64,
}

#[derive(Serialize)]
pub struct Stats {
    token: String,
    samples: Vec<Sample>,
    endpoint: String,
}

fn valid_hex(value: &str, len: usize) -> bool {
    value.len() == len && value.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn regular_path(path: &Path, directory: bool) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    let reparse = {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let reparse = metadata.file_type().is_symlink();
    if reparse || !(if directory { metadata.is_dir() } else { metadata.is_file() }) {
        return Err(io::Error::other("Unexpected research path type"));
    }
    Ok(())
}

impl Research {
    pub fn workspace(&self) -> &Path {
        self.files.parent().expect("validated isolated workspace")
    }

    pub fn from_environment() -> io::Result<Option<Self>> {
        let Some(root) = std::env::var_os("ORBITOGRAPHER_ISSUE130_ROOT").map(PathBuf::from) else {
            return Ok(None);
        };
        let invalid = || io::Error::other("Research mode requires a fresh, isolated QA directory");
        if !root.is_absolute()
            || !root.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.starts_with("issue130-run-"))
        {
            return Err(invalid());
        }
        regular_path(&root, true)?;
        let marker = root.join("marker");
        regular_path(&marker, false)?;
        let mut token = String::new();
        File::open(&marker)?.take(33).read_to_string(&mut token)?;
        if !valid_hex(&token, 32) {
            return Err(invalid());
        }
        let terrain_mode = std::env::var("ORBITOGRAPHER_ISSUE130_TERRAIN").ok();
        let terrain = matches!(terrain_mode.as_deref(), Some("enabled" | "disabled"));
        if terrain {
            for ancestor in root.ancestors() {
                regular_path(ancestor, true)?;
            }
            let mut secret = [0; 32];
            getrandom::fill(&mut secret).map_err(|error| io::Error::other(error.to_string()))?;
            token = crate::material_cache::format::hex(&secret);
        }
        for (variable, child) in [
            ("ORBITOGRAPHER_DATABASE_PATH", "synthetic.sqlite"),
            ("ORRERY_JOURNAL_DIR", "empty-journals"),
            ("WEBVIEW2_USER_DATA_FOLDER", "webview"),
        ] {
            let expected = root.join(child);
            if std::env::var_os(variable).as_deref() != Some(expected.as_os_str()) {
                return Err(invalid());
            }
            if child != "synthetic.sqlite" {
                regular_path(&expected, true)?;
            } else if expected.try_exists()? {
                regular_path(&expected, false)?;
            }
        }
        let files = root.join("file-payloads");
        regular_path(&files, true)?;
        let lease_path = files.join("lease");
        match regular_path(&lease_path, false) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(err),
        }
        let mut lease_options = OpenOptions::new();
        lease_options.write(true).create(true).truncate(false);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            lease_options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
        }
        let lease = lease_options.open(&lease_path)?;
        regular_path(&lease_path, false)?;
        lease.try_lock()?;
        let mut bytes = 0;
        for (count, entry) in fs::read_dir(&files)?.enumerate() {
            let entry = entry?;
            if count > 300 {
                return Err(invalid());
            }
            if entry.file_name() == "lease" {
                continue;
            }
            let path = entry.path();
            regular_path(&path, false)?;
            bytes += entry.metadata()?.len();
            if bytes > MAX_DISK {
                return Err(invalid());
            }
        }
        let engine = if terrain_mode.as_deref() == Some("enabled")
            || (!terrain && std::env::var_os("ORBITOGRAPHER_ISSUE130_ENGINE").is_some_and(|value| value == "1"))
        {
            use crate::material_cache::{scheduler::Scheduler, Store, DEFAULT_QUOTA};
            let open = || -> io::Result<Store> {
                let store = Store::open(
                    &crate::material_cache::app_local_path(&root),
                    &[root.join("empty-journals"), root.join("synthetic.sqlite"), root.join("webview")],
                    DEFAULT_QUOTA,
                )?;
                for _ in 0..32 {
                    if !store.maintenance()? {
                        break;
                    }
                }
                Ok(store)
            };
            match open() {
                Ok(store) => {
                    let concurrency =
                        if std::env::var("ORBITOGRAPHER_ISSUE130_CONCURRENCY").as_deref() == Ok("2") { 2 } else { 1 };
                    Some((Arc::new(store), Scheduler::new(concurrency)))
                }
                Err(err) if terrain => {
                    eprintln!("Terrestrial research cache is unavailable ({:?})", err.kind());
                    None
                }
                Err(err) => return Err(err),
            }
        } else {
            None
        };
        Ok(Some(Self {
            files,
            token,
            terrain,
            active: AtomicUsize::new(0),
            reserved: AtomicU64::new(bytes),
            samples: Mutex::new(Vec::new()),
            engine,
            _lease: lease,
        }))
    }

    fn enter(&self) -> Result<Permit<'_>, String> {
        self.active
            .fetch_update(Relaxed, Relaxed, |n| (n < 2).then_some(n + 1))
            .map_err(|_| "Research concurrency exceeded")?;
        Ok(Permit(&self.active))
    }

    fn record(&self, sample: Sample) {
        let mut samples = self.samples.lock().expect("research sample lock");
        if samples.len() < 512 {
            samples.push(sample);
        }
    }

    fn path(&self, digest: &str) -> PathBuf {
        self.files.join(format!("{digest}.bin"))
    }
}

struct Permit<'a>(&'a AtomicUsize);
impl Drop for Permit<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Relaxed);
    }
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn elapsed(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

fn error(err: impl std::fmt::Display) -> String {
    err.to_string()
}

#[derive(Serialize)]
pub struct MaterialConfig {
    endpoint: String,
    token: String,
}

fn trusted_main(webview: &tauri::Webview) -> bool {
    webview.label() == "main"
        && webview.url().is_ok_and(|url| {
            let origin = if tauri::is_dev() { "http://127.0.0.1:1420" } else { "http://tauri.localhost" };
            url.origin().ascii_serialization() == origin && url.username().is_empty() && url.password().is_none()
        })
}

#[tauri::command]
pub fn issue130_material_config(app: tauri::AppHandle, webview: tauri::Webview) -> Option<MaterialConfig> {
    use tauri::Manager;
    if !trusted_main(&webview) {
        return None;
    }
    let research = app.try_state::<Research>()?;
    if !research.terrain || research.engine.is_none() {
        return None;
    }
    Some(MaterialConfig {
        endpoint: app.try_state::<transport::Listener>()?.endpoint.clone(),
        token: research.token.clone(),
    })
}

#[tauri::command]
pub async fn issue130_engine_control(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    research: tauri::State<'_, Research>,
    action: String,
) -> Result<bool, String> {
    use tauri::Manager;
    if !trusted_main(&webview) {
        return Err("Research is disabled".into());
    }
    let (store, _) = research.engine.as_ref().ok_or("Research engine disabled")?;
    if action == "minimize-qa" {
        app.get_webview_window("main").ok_or("Missing QA window")?.minimize().map_err(error)?;
        return Ok(false);
    }
    let store = store.clone();
    let qa_root = research.files.parent().expect("validated QA root").to_path_buf();
    tauri::async_runtime::spawn_blocking(move || -> io::Result<bool> {
        match action.as_str() {
            "disable" => store.set_enabled(false)?,
            "enable" => store.set_enabled(true)?,
            "low" => store.set_suspended(true)?,
            "standard" => store.set_suspended(false)?,
            "supersede" => store.supersede()?,
            "resize-min" => store.resize(1024 * 1024 * 1024)?,
            "verify-relocation" => {
                let relocated = store.relocate(
                    &qa_root.join("relocated-cache"),
                    &[qa_root.join("synthetic.sqlite"), qa_root.join("empty-journals"), qa_root.join("webview")],
                )?;
                relocated.maintenance()?;
                store.set_enabled(true)?;
            }
            "clear" => store.clear()?,
            "maintenance" => return store.maintenance(),
            _ => return Err(io::Error::other("Unsupported QA lifecycle action")),
        }
        if matches!(action.as_str(), "disable" | "low" | "clear" | "supersede") {
            if let Some(listener) = app.try_state::<transport::Listener>() {
                listener.discard_pending_upload();
            }
        }
        Ok(false)
    })
    .await
    .map_err(error)?
    .map_err(error)
}

#[tauri::command]
pub fn issue130_stats(app: tauri::AppHandle) -> Result<Stats, String> {
    use tauri::Manager;
    let research = app.try_state::<Research>().ok_or("Research is disabled")?;
    if research.terrain {
        return Err("Synthetic controls disabled".into());
    }
    let samples = std::mem::take(&mut *research.samples.lock().map_err(error)?);
    let endpoint = app.state::<transport::Listener>().endpoint.clone();
    Ok(Stats { token: research.token.clone(), samples, endpoint })
}

#[tauri::command]
pub async fn issue130_write(research: tauri::State<'_, Research>, request: Request<'_>) -> Result<Response, String> {
    if research.terrain {
        return Err("Synthetic controls disabled".into());
    }
    let _permit = research.enter()?;
    let start = Instant::now();
    let id = request
        .headers()
        .get("x-issue130-id")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u16>().ok())
        .ok_or("Missing research operation id")?;
    let echo = request.headers().get("x-issue130-echo").is_some();
    let InvokeBody::Raw(payload) = request.body() else {
        return Err("Expected binary IPC".into());
    };
    if payload.is_empty() || payload.len() > MAX_PAYLOAD {
        return Err("Research payload size exceeded".into());
    }
    let payload = payload.clone();
    let copy_ms = elapsed(start);
    let bytes = payload.len();
    if echo {
        research.record(Sample { id, kind: "echo", bytes, copy_ms, hash_ms: 0.0, io_ms: 0.0, blocking_ms: 0.0 });
        return Ok(Response::new(payload));
    }
    write_payload(&research, id, payload, copy_ms).await.map(|key| Response::new(key.into_bytes()))
}

async fn write_payload(research: &Research, id: u16, payload: Vec<u8>, copy_ms: f64) -> Result<String, String> {
    let bytes = payload.len();
    research
        .reserved
        .fetch_update(Relaxed, Relaxed, |n| {
            let next = n + bytes as u64;
            (next <= MAX_DISK).then_some(next)
        })
        .map_err(|_| "Research storage quota exceeded")?;
    let root = research.files.clone();
    let (key, hash_ms, io_ms, blocking_ms) = tauri::async_runtime::spawn_blocking(move || -> io::Result<_> {
        let start = Instant::now();
        let key = digest(&payload);
        let hash_ms = elapsed(start);
        let io_start = Instant::now();
        let mut temp = tempfile::NamedTempFile::new_in(&root)?;
        temp.write_all(&payload)?;
        temp.as_file().sync_all()?;
        match temp.persist_noclobber(root.join(format!("{key}.bin"))) {
            Ok(_) => {}
            Err(err) if err.error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(err) => return Err(err.error),
        }
        Ok((key, hash_ms, elapsed(io_start), elapsed(start)))
    })
    .await
    .map_err(error)?
    .map_err(error)?;
    research.record(Sample { id, kind: "write", bytes, copy_ms, hash_ms, io_ms, blocking_ms });
    Ok(key)
}

#[tauri::command]
pub async fn issue130_read(
    research: tauri::State<'_, Research>,
    id: u16,
    key: String,
    bytes: usize,
) -> Result<Response, String> {
    if research.terrain {
        return Err("Synthetic controls disabled".into());
    }
    let _permit = research.enter()?;
    read_payload(&research, id, key, bytes).await.map(Response::new)
}

async fn read_payload(research: &Research, id: u16, key: String, bytes: usize) -> Result<Vec<u8>, String> {
    if !valid_hex(&key, 64) || bytes == 0 || bytes > MAX_PAYLOAD {
        return Err("Invalid research read parameters".into());
    }
    let path = research.path(&key);
    let (payload, hash_ms, io_ms, blocking_ms) = tauri::async_runtime::spawn_blocking(move || -> io::Result<_> {
        let start = Instant::now();
        regular_path(&path, false)?;
        let file = File::open(path)?;
        if file.metadata()?.len() != bytes as u64 {
            return Err(io::Error::other("Invalid stored length"));
        }
        let mut payload = Vec::with_capacity(bytes);
        file.take(bytes as u64 + 1).read_to_end(&mut payload)?;
        let io_ms = elapsed(start);
        let hash_start = Instant::now();
        if payload.len() != bytes || digest(&payload) != key {
            return Err(io::Error::other("Stored integrity failure"));
        }
        Ok((payload, elapsed(hash_start), io_ms, elapsed(start)))
    })
    .await
    .map_err(error)?
    .map_err(error)?;
    research.record(Sample { id, kind: "read", bytes, copy_ms: 0.0, hash_ms, io_ms, blocking_ms });
    Ok(payload)
}
