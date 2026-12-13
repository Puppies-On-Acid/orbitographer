#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Orbitographer's native shell. Catalog operations require a ready data
//! connection and use the same lease as setup and relocation.
//!
//! **Command contract.** Command names, argument names (snake_case here,
//! camelCase in JavaScript) and the camelCase JSON payloads are a public API
//! between `src-tauri` and `src`. Mirror types live in `src/domain/types.ts`,
//! `src/domain/catalogContents.ts` and `src/domain/galacticCoordinates.ts`;
//! `tests/tauriContract.test.ts` checks
//! that both sides agree. Prefer additive changes (new optional fields, new
//! commands) and change both sides in the same commit.
//!
//! - 64-bit `SystemAddress` values always cross the boundary as decimal
//!   strings: JavaScript numbers lose precision above 2^53.
//! - Every command returns `Result<_, String>`; the frontend sees an `Err` as a
//!   rejected `invoke` promise carrying that message.
//! - `refresh_catalog` (journal import, potentially long) runs on a blocking
//!   worker thread. Potentially broad record metadata reads also use blocking workers.

mod background_tasks;
mod catalog;
mod data_storage;
mod discovery;
mod discovery_criteria;
mod hardware_capacity;
#[cfg(all(debug_assertions, feature = "issue130-research"))]
mod issue130_research;
mod material_cache;
mod material_service;
mod material_transport;
mod records;
mod system_records;
#[cfg(windows)]
mod uninstall_cleanup;
use catalog::{ContentsFilter, ImportReport, SystemSearchPage, SystemSnapshot};
use data_storage::{DataConnection, DataStorage};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::Manager;

struct AppState {
    storage: Arc<DataStorage>,
    background: background_tasks::BackgroundTasks,
    refresh_gate: Arc<CatalogRefreshGate>,
}

/// A frontend request is not the lifetime of a native import: reloads and
/// remounts can leave a blocking worker running after its caller disappears.
/// Serialize native imports before opening SQLite, not by competing for its
/// write lock. The guard remains with the blocking worker through settlement.
#[derive(Default)]
struct CatalogRefreshGate(Mutex<()>);

impl CatalogRefreshGate {
    fn lock(&self) -> Result<MutexGuard<'_, ()>, String> {
        self.0.lock().map_err(|_| "Journal indexing state is unavailable.".into())
    }
    /// Short user edits never queue behind a long import.
    fn try_lock(&self) -> Result<MutexGuard<'_, ()>, String> {
        self.0.try_lock().map_err(|error| match error {
            std::sync::TryLockError::WouldBlock => {
                "The catalog is busy (journal indexing or another edit). Try again in a moment.".to_owned()
            }
            std::sync::TryLockError::Poisoned(_) => "Journal indexing state is unavailable.".to_owned(),
        })
    }
}

/// Capacity only, never current usage or shared video memory. No persistent
/// hardware identifier is collected. Adapter selection is checked against the
/// actual renderer on the frontend (DXGI enumeration alone cannot identify it).
#[derive(serde::Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HardwareCapacity {
    installed_ram_bytes: Option<u64>,
    adapters: Option<Vec<GraphicsCapacity>>,
}

#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphicsCapacity {
    pub(crate) vendor_id: u32,
    pub(crate) device_id: u32,
    pub(crate) dedicated_video_bytes: u64,
}

#[cfg(windows)]
fn query_hardware_capacity() -> HardwareCapacity {
    use windows::Win32::Graphics::Dxgi;
    use windows::Win32::System::SystemInformation::GetPhysicallyInstalledSystemMemory;

    let mut kib = 0u64;
    // SAFETY: a valid writable u64 pointer for the documented Windows API.
    let installed_ram_bytes = unsafe { GetPhysicallyInstalledSystemMemory(&mut kib) }
        .ok()
        .and_then(|_| kib.checked_mul(1024))
        .filter(|bytes| *bytes > 0);
    // SAFETY: the factory and adapter methods use owned COM handles and return
    // initialized descriptors; no graphics device/context or raw pointer is retained.
    let adapters = (|| -> Option<Vec<GraphicsCapacity>> {
        let factory: Dxgi::IDXGIFactory1 = unsafe { Dxgi::CreateDXGIFactory1() }.ok()?;
        let mut result = Vec::new();
        for index in 0..64 {
            let adapter = match unsafe { factory.EnumAdapters1(index) } {
                Ok(adapter) => adapter,
                Err(error) if error.code() == Dxgi::DXGI_ERROR_NOT_FOUND => return Some(result),
                Err(_) => return None,
            };
            let desc = unsafe { adapter.GetDesc1() }.ok()?;
            let excluded = (Dxgi::DXGI_ADAPTER_FLAG_SOFTWARE | Dxgi::DXGI_ADAPTER_FLAG_REMOTE).0 as u32;
            if desc.Flags & excluded != 0 {
                continue;
            }
            result.push(GraphicsCapacity {
                vendor_id: desc.VendorId,
                device_id: desc.DeviceId,
                dedicated_video_bytes: desc.DedicatedVideoMemory as u64,
            });
        }
        // Enumeration was incomplete, so never infer eligibility from a prefix.
        None
    })();
    HardwareCapacity { installed_ram_bytes, adapters }
}

#[cfg(target_os = "linux")]
fn query_hardware_capacity() -> HardwareCapacity {
    let installed_ram_bytes =
        std::fs::read_to_string("/proc/meminfo").ok().and_then(|s| hardware_capacity::parse_proc_meminfo_bytes(&s));
    let adapters = hardware_capacity::scan_drm_adapters(Path::new("/sys/class/drm"));
    HardwareCapacity { installed_ram_bytes, adapters }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn query_hardware_capacity() -> HardwareCapacity {
    HardwareCapacity::default()
}

/// One read-only startup probe, independent of journal/catalog readiness.
#[tauri::command]
async fn get_hardware_capacity() -> Result<HardwareCapacity, String> {
    tauri::async_runtime::spawn_blocking(query_hardware_capacity).await.map_err(|err| err.to_string())
}

/// Name/address search, optionally restricted (AND) by a journal-contents
/// filter evaluated against the indexed facets of every cached body.
#[tauri::command]
async fn search_systems(
    state: tauri::State<'_, AppState>,
    query: String,
    offset: i64,
    limit: i64,
    contents: Option<ContentsFilter>,
) -> Result<SystemSearchPage, String> {
    let storage = Arc::clone(&state.storage);
    tauri::async_runtime::spawn_blocking(move || {
        storage.with_catalog(|active, _| {
            catalog::search_systems(&active.database, &query, offset, limit, &contents.unwrap_or_default())
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// One cached system with every body's merged Scan JSON and its recorded
/// galactic position (`null` when no valid `StarPos` was observed).
#[tauri::command]
fn get_system(state: tauri::State<'_, AppState>, address: String) -> Result<SystemSnapshot, String> {
    state.storage.with_catalog(|active, _| catalog::get_system(&active.database, &address))
}

/// Reevaluate the displayed system without replacing its scene or camera state.
#[tauri::command]
async fn get_system_discoveries(
    state: tauri::State<'_, AppState>,
    address: String,
    discovery_thresholds: discovery_criteria::Overrides,
) -> Result<Vec<catalog::BodyMatch>, String> {
    let storage = Arc::clone(&state.storage);
    tauri::async_runtime::spawn_blocking(move || {
        storage.with_catalog(|active, _| {
            catalog::get_system_discoveries(&active.database, &address, &discovery_thresholds)
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Issue #102: record (`observation` = `green`/`notGreen`) or retract
/// (`null`) the user's own Green Gas Giant observation of one exact body.
/// Local data only; journal facts are never modified.
#[tauri::command]
async fn edit_gas_giant_observation(
    state: tauri::State<'_, AppState>,
    address: String,
    body_id: i64,
    observation: Option<String>,
    note: Option<String>,
) -> Result<Vec<discovery::green_gas_giant::GasObservation>, String> {
    let storage = Arc::clone(&state.storage);
    let refresh_gate = state.refresh_gate.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _gate = refresh_gate.try_lock()?;
        storage.with_catalog(|active, _| {
            catalog::edit_gas_observation(&active.database, &address, body_id, observation.as_deref(), note.as_deref())
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Indexed record families supported by actual local Scan measurements.
#[tauri::command]
async fn list_record_metrics(state: tauri::State<'_, AppState>) -> Result<Vec<records::AvailableRecord>, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || storage.with_catalog(|active, _| records::available(&active.database)))
        .await
        .map_err(|err| err.to_string())?
}

/// Exact PlanetClass values that actually exist in the local records index.
#[tauri::command]
async fn list_record_planet_classes(state: tauri::State<'_, AppState>) -> Result<Vec<String>, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        storage.with_catalog(|active, _| records::planet_classes(&active.database))
    })
    .await
    .map_err(|err| err.to_string())?
}

/// One bounded page (at most `records::MAX_RECORD_PAGE` rows) of a record
/// leaderboard with competition ranks for the complete filtered population.
/// Scope is all/planet/moon/star; one category is selected at a time and the
/// scanned galaxy is never fetched in one response. `async` runs the query on
/// Tauri's worker pool, never the window's main (message-loop) thread.
#[tauri::command]
async fn get_record_leaderboard_page(
    state: tauri::State<'_, AppState>,
    metric: String,
    scope: String,
    planet_class: Option<String>,
    ascending: bool,
    offset: i64,
    limit: i64,
) -> Result<records::RecordLeaderboard, String> {
    state.storage.with_catalog(|active, _| {
        records::leaderboard_page(&active.database, &metric, &scope, planet_class.as_deref(), ascending, offset, limit)
    })
}

/// Issue #162 (UI-05): exact row position of one holder in a leaderboard
/// population, so a badge can scroll its entry into view without fetching
/// the leaderboard. Runs on Tauri's worker pool.
#[tauri::command]
async fn get_record_position(
    state: tauri::State<'_, AppState>,
    metric: String,
    scope: String,
    planet_class: Option<String>,
    ascending: bool,
    system_address: String,
    body_id: i64,
) -> Result<records::RecordPosition, String> {
    state.storage.with_catalog(|active, _| {
        records::record_position(
            &active.database,
            &metric,
            &scope,
            planet_class.as_deref(),
            ascending,
            &system_address,
            body_id,
        )
    })
}

/// Per-body top-ten (competition rank) personal badges. Never ships raw scans or a full catalog
/// across the Tauri boundary; exact SystemAddress remains a decimal string.
#[tauri::command]
async fn get_system_record_badges(
    state: tauri::State<'_, AppState>,
    address: String,
    mode: records::RecordBadgeMode,
) -> Result<Vec<records::BodyRecordBadge>, String> {
    if matches!(mode, records::RecordBadgeMode::Off) {
        return Ok(Vec::new());
    }
    state.storage.with_catalog(|active, _| records::badges(&active.database, &address, mode))
}

/// Decimal address of the system the journals last placed the player in, as of
/// the last `refresh_catalog` (the setting is written only by the importer).
#[tauri::command]
fn current_system_address(state: tauri::State<'_, AppState>) -> Result<Option<String>, String> {
    state.storage.with_catalog(|active, _| catalog::get_setting(&active.database, "current_address"))
}

/// A short independent snapshot read; never waits for the catalog session.
#[tauri::command]
fn get_startup_progress(state: tauri::State<'_, AppState>) -> Result<Option<catalog::StartupProgress>, String> {
    Ok(state.storage.startup_progress())
}

#[tauri::command]
async fn get_data_connection(state: tauri::State<'_, AppState>) -> Result<DataConnection, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || storage.connection().map_err(|err| err.to_string()))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
async fn save_data_connection(
    state: tauri::State<'_, AppState>,
    journal_directory: String,
    database_directory: String,
    use_existing: bool,
    confirm_replace: bool,
) -> Result<DataConnection, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        storage
            .apply(Path::new(&journal_directory), Path::new(&database_directory), use_existing, confirm_replace)
            .map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
fn cancel_data_connection_change(state: tauri::State<'_, AppState>) -> bool {
    state.storage.cancel()
}

#[cfg(windows)]
pub(crate) async fn pick_folder_dialog(
    app: tauri::AppHandle,
    title: &'static str,
    initial_directory: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_title(title);
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        if let Some(initial) = initial_directory {
            if initial.is_absolute() && initial.is_dir() {
                dialog = dialog.set_directory(initial);
            }
        }
        dialog.pick_folder()
    })
    .await
    .map_err(|err| err.to_string())
}

#[cfg(target_os = "linux")]
pub(crate) async fn pick_folder_dialog(
    app: tauri::AppHandle,
    title: &'static str,
    initial_directory: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    use gtk::prelude::*;
    use std::{cell::RefCell, rc::Rc};

    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_for_main = app.clone();
    app.run_on_main_thread(move || {
        let parent = app_for_main.get_webview_window("main").and_then(|window| window.gtk_window().ok());
        let dialog = gtk::FileChooserNative::new(
            Some(title),
            parent.as_ref(),
            gtk::FileChooserAction::SelectFolder,
            Some("Select"),
            Some("Cancel"),
        );
        dialog.set_modal(true);
        if let Some(initial) = initial_directory {
            if initial.is_absolute() && initial.is_dir() {
                let _ = dialog.set_current_folder(initial);
            }
        }
        let sender = Rc::new(RefCell::new(Some(tx)));
        let holder = Rc::new(RefCell::new(Some(dialog.clone())));
        dialog.connect_response(move |dlg, response| {
            let chosen = if response == gtk::ResponseType::Accept { dlg.filename() } else { None };
            dlg.hide();
            holder.borrow_mut().take();
            if let Some(tx) = sender.borrow_mut().take() {
                let _ = tx.send(chosen);
            }
        });
        dialog.show();
    })
    .map_err(|err| err.to_string())?;
    rx.await.map_err(|_| "Folder selection was interrupted.".to_owned())
}

#[cfg(not(any(windows, target_os = "linux")))]
pub(crate) async fn pick_folder_dialog(
    app: tauri::AppHandle,
    title: &'static str,
    initial_directory: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    let _ = (app, title, initial_directory);
    Err("Enter the folder path directly on this platform.".into())
}

#[tauri::command]
async fn browse_data_folder(app: tauri::AppHandle, initial_directory: String) -> Result<Option<String>, String> {
    let initial = PathBuf::from(&initial_directory);
    let initial = (initial.is_absolute() && initial.is_dir()).then_some(initial);
    pick_folder_dialog(app, "Select a folder", initial)
        .await
        .map(|selected| selected.map(|path| path.to_string_lossy().into_owned()))
}

/// Live task snapshot; a listener can recover progress after startup even
/// when indexing began before its event subscription was ready.
#[tauri::command]
fn get_background_tasks(state: tauri::State<'_, AppState>) -> Result<Vec<background_tasks::BackgroundTask>, String> {
    state.storage.with_catalog(|_, _| Ok::<_, String>(state.background.snapshot()))
}

/// Incrementally import new journal lines into the catalog and report counts.
/// After an upgrade that adds a versioned replay, the first call re-reads every
/// journal once (large `processedEvents`); later calls read appended lines only.
#[tauri::command]
async fn refresh_catalog(state: tauri::State<'_, AppState>) -> Result<ImportReport, String> {
    // Initial historical import can be substantial; avoid blocking the UI thread.
    let storage = state.storage.clone();
    let activity = state.background.clone();
    let refresh_gate = state.refresh_gate.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Wait on the application gate, not SQLite's bounded busy timeout.
        // No storage lease or Activity mutation while waiting. Genuine
        // external database contention still follows the existing error path.
        let _refresh = refresh_gate.lock()?;
        storage.with_catalog(|active, journal| {
            let mut started = false;
            let result = catalog::import_journals_with_progress(&active.database, journal, &mut |progress| {
                if !started {
                    activity.start(background_tasks::JOURNAL_ID, background_tasks::JOURNAL_LABEL);
                    started = true;
                }
                activity.progress(
                    background_tasks::JOURNAL_ID,
                    progress.phase,
                    progress.completed,
                    progress.total,
                    progress.unit,
                    progress.detail,
                );
            });
            match &result {
                Ok(report) => {
                    let deferred = report.deferred_journal_files;
                    let message = if started && deferred > 0 {
                        format!(
                            "Catalog partially updated · {} systems indexed · {} new events · {} journal file(s) \
                             deferred and will be retried",
                            report.system_count, report.processed_events, deferred
                        )
                    } else if started {
                        format!(
                            "Catalog ready · {} systems indexed · {} new events",
                            report.system_count, report.processed_events
                        )
                    } else {
                        format!(
                            "Journal indexing recovered · catalog up to date · {} systems indexed",
                            report.system_count
                        )
                    };
                    let complete = deferred == 0;
                    activity.settle_journal(
                        started,
                        background_tasks::JournalRefresh::Succeeded { message: &message, complete },
                    );
                }
                Err(err) => {
                    let message = err.to_string();
                    activity.settle_journal(started, background_tasks::JournalRefresh::Failed(&message));
                }
            }
            result
        })
    })
    .await
    .map_err(|err| err.to_string())?
}

/// Only the packaged app origin or the configured debug development server
/// may navigate the privileged main WebView. External URLs have no IPC there.
fn allowed_navigation(url: &tauri::Url, development: bool) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    match (url.scheme(), url.host_str(), url.port_or_known_default()) {
        ("http", Some("127.0.0.1"), Some(1420)) => development,
        ("http", Some("tauri.localhost"), Some(80)) => cfg!(windows),
        ("tauri", Some("localhost"), None) => !cfg!(windows),
        _ => false,
    }
}

#[cfg(test)]
#[test]
fn main_webview_navigation_allows_only_the_exact_application_origin() {
    let allows = |url: &str, dev| allowed_navigation(&tauri::Url::parse(url).unwrap(), dev);
    let app_origin = if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" };
    assert!(allows(&format!("{app_origin}/index.html?scene=demo#top"), false));
    assert!(allows("http://127.0.0.1:1420/", true));
    assert!(!allows("http://127.0.0.1:1420/", false));
    for url in [
        "https://example.invalid/",
        "http://tauri.localhost.example.invalid/",
        "http://tauri.localhost:1420/",
        "http://user@tauri.localhost/",
        "file:///C:/example.html",
        "data:text/html,example",
        "about:blank",
        "http://localhost:1420/",
    ] {
        assert!(!allows(url, true), "{url}");
        assert!(!allows(url, false), "{url}");
    }
}

/// Flush only the app's known browser preference keys on the next trusted
/// launch after an explicit settings cleanup. The exploration connection stays.
#[tauri::command]
fn finish_uninstall_preferences(app: tauri::AppHandle, webview: tauri::Webview, acknowledge: bool) -> bool {
    #[cfg(windows)]
    {
        if webview.label() != "main" || !webview.url().is_ok_and(|url| allowed_navigation(&url, tauri::is_dev())) {
            return false;
        }
        let Some(materials) = app.try_state::<Arc<material_service::MaterialService>>() else { return false };
        let config = materials.config_directory();
        if !uninstall_cleanup::pending_reset(config) {
            return false;
        }
        !acknowledge || uninstall_cleanup::acknowledge_reset(config).is_ok()
    }
    #[cfg(not(windows))]
    {
        let _ = (app, webview, acknowledge);
        false
    }
}

fn main() {
    let context = tauri::generate_context!();
    #[cfg(windows)]
    if let Some(ok) = uninstall_cleanup::cleanup_mode(&context.config().identifier) {
        std::process::exit(if ok { 0 } else { 1 });
    }
    let builder = tauri::Builder::default();
    #[cfg(all(debug_assertions, feature = "issue130-research"))]
    let (builder, context) = issue130_research::configure(builder, context).expect("configure isolated research");
    let mut context = context;
    let material_listener = cfg!(any(windows, target_os = "linux"))
        .then(|| material_service::BoundListener::bind(&mut context).ok())
        .flatten();
    builder
        .setup(move |app| {
            #[cfg(all(debug_assertions, feature = "issue130-research"))]
            issue130_research::start(app)?;
            let profile_paths =
                (app.path().app_config_dir()?, app.path().app_data_dir()?, app.path().app_local_data_dir()?);
            #[cfg(all(debug_assertions, feature = "issue130-research"))]
            let profile_paths = app.try_state::<issue130_research::Research>().map_or(profile_paths, |research| {
                let profile = research.workspace().join("shipping-profile");
                (profile.join("config"), profile.join("data"), profile.join("local"))
            });
            let (config_dir, data_dir, local_dir) = profile_paths;
            let storage = DataStorage::new(config_dir.clone(), data_dir).map_err(std::io::Error::other)?;
            app.manage(AppState {
                storage: Arc::new(storage),
                background: background_tasks::BackgroundTasks::new(app.handle().clone()),
                refresh_gate: Arc::new(CatalogRefreshGate::default()),
            });
            let materials =
                Arc::new(material_service::MaterialService::new(config_dir, local_dir, material_listener.as_ref()));
            app.manage(materials.clone());
            if let Some(listener) = material_listener {
                listener.start(materials);
            }
            let window = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .ok_or_else(|| std::io::Error::other("Main window configuration missing"))?;
            tauri::WebviewWindowBuilder::from_config(app, window)?
                .on_navigation(|url| allowed_navigation(url, tauri::is_dev()))
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if let Some(state) = window.try_state::<AppState>() {
                    if state.storage.is_changing() {
                        api.prevent_close();
                        state.storage.cancel();
                    }
                }
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(materials) = window.try_state::<Arc<material_service::MaterialService>>() {
                    materials.shutdown();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            search_systems,
            get_system,
            get_system_discoveries,
            edit_gas_giant_observation,
            list_record_metrics,
            list_record_planet_classes,
            get_record_leaderboard_page,
            get_record_position,
            get_system_record_badges,
            get_background_tasks,
            current_system_address,
            refresh_catalog,
            get_data_connection,
            get_startup_progress,
            get_hardware_capacity,
            save_data_connection,
            cancel_data_connection_change,
            browse_data_folder,
            finish_uninstall_preferences,
            material_service::material_cache_settings,
            material_service::material_cache_capability,
            material_service::material_cache_suspend,
            #[cfg(all(debug_assertions, feature = "issue130-research"))]
            issue130_research::issue130_stats,
            #[cfg(all(debug_assertions, feature = "issue130-research"))]
            issue130_research::issue130_write,
            #[cfg(all(debug_assertions, feature = "issue130-research"))]
            issue130_research::issue130_read,
            #[cfg(all(debug_assertions, feature = "issue130-research"))]
            issue130_research::issue130_engine_control,
            #[cfg(all(debug_assertions, feature = "issue130-research"))]
            issue130_research::issue130_material_config
        ])
        .run(context)
        .expect("failed to launch Orbitographer");
}
