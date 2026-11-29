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
//!   worker thread. The other commands are short SQLite reads/writes.

mod background_tasks;
mod catalog;
mod data_storage;
mod records;
mod system_records;
use catalog::{ContentsFilter, ImportReport, SystemSearchPage, SystemSnapshot};
use data_storage::{DataConnection, DataStorage};
use std::{path::Path, sync::Arc};
use tauri::Manager;

struct AppState {
    storage: Arc<DataStorage>,
    background: background_tasks::BackgroundTasks,
}

/// Name/address search, optionally restricted (AND) by a journal-contents
/// filter evaluated against the indexed facets of every cached body.
#[tauri::command]
fn search_systems(
    state: tauri::State<'_, AppState>,
    query: String,
    offset: i64,
    limit: i64,
    contents: Option<ContentsFilter>,
) -> Result<SystemSearchPage, String> {
    state.storage.with_catalog(|active, _| {
        catalog::search_systems(&active.database, &query, offset, limit, &contents.unwrap_or_default())
    })
}

/// One cached system with every body's merged Scan JSON and its recorded
/// galactic position (`null` when no valid `StarPos` was observed).
#[tauri::command]
fn get_system(state: tauri::State<'_, AppState>, address: String) -> Result<SystemSnapshot, String> {
    state.storage.with_catalog(|active, _| catalog::get_system(&active.database, &address))
}

/// Indexed record families supported by actual local Scan measurements.
#[tauri::command]
fn list_record_metrics(state: tauri::State<'_, AppState>) -> Result<Vec<records::AvailableRecord>, String> {
    state.storage.with_catalog(|active, _| records::available(&active.database))
}

/// Exact PlanetClass values that actually exist in the local records index.
#[tauri::command]
fn list_record_planet_classes(state: tauri::State<'_, AppState>) -> Result<Vec<String>, String> {
    state.storage.with_catalog(|active, _| records::planet_classes(&active.database))
}

/// Top five record holders. Scope is all/planet/moon/star; one category is
/// selected at a time and never requires fetching the entire scanned galaxy.
#[tauri::command]
fn get_record_leaderboard(
    state: tauri::State<'_, AppState>,
    metric: String,
    scope: String,
    planet_class: Option<String>,
    ascending: bool,
) -> Result<records::RecordLeaderboard, String> {
    state.storage.with_catalog(|active, _| {
        records::leaderboard(&active.database, &metric, &scope, planet_class.as_deref(), ascending)
    })
}

/// Per-body top-five personal badges. Never ships raw scans or a full catalog
/// across the Tauri boundary; exact SystemAddress remains a decimal string.
#[tauri::command]
fn get_system_record_badges(
    state: tauri::State<'_, AppState>,
    address: String,
) -> Result<Vec<records::BodyRecordBadge>, String> {
    state.storage.with_catalog(|active, _| records::badges(&active.database, &address))
}

/// Decimal address of the system the journals last placed the player in, as of
/// the last `refresh_catalog` (the setting is written only by the importer).
#[tauri::command]
fn current_system_address(state: tauri::State<'_, AppState>) -> Result<Option<String>, String> {
    state.storage.with_catalog(|active, _| catalog::get_setting(&active.database, "current_address"))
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
) -> Result<DataConnection, String> {
    let storage = state.storage.clone();
    tauri::async_runtime::spawn_blocking(move || {
        storage
            .apply(Path::new(&journal_directory), Path::new(&database_directory), use_existing)
            .map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
fn cancel_data_connection_change(state: tauri::State<'_, AppState>) -> bool {
    state.storage.cancel()
}

#[tauri::command]
async fn browse_data_folder(app: tauri::AppHandle, initial_directory: String) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let mut dialog = rfd::FileDialog::new().set_title("Select a folder");
            if let Some(window) = app.get_webview_window("main") {
                dialog = dialog.set_parent(&window);
            }
            let initial = Path::new(&initial_directory);
            if initial.is_absolute() && initial.is_dir() {
                dialog = dialog.set_directory(initial);
            }
            dialog.pick_folder().map(|path| path.to_string_lossy().into_owned())
        })
        .await
        .map_err(|err| err.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (app, initial_directory);
        Err("Enter the folder path directly on this platform.".into())
    }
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
    tauri::async_runtime::spawn_blocking(move || {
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

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let storage = DataStorage::new(app.path().app_config_dir()?, app.path().app_data_dir()?)
                .map_err(std::io::Error::other)?;
            app.manage(AppState {
                storage: Arc::new(storage),
                background: background_tasks::BackgroundTasks::new(app.handle().clone()),
            });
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
        })
        .invoke_handler(tauri::generate_handler![
            search_systems,
            get_system,
            list_record_metrics,
            list_record_planet_classes,
            get_record_leaderboard,
            get_system_record_badges,
            get_background_tasks,
            current_system_address,
            refresh_catalog,
            get_data_connection,
            save_data_connection,
            cancel_data_connection_change,
            browse_data_folder
        ])
        .run(tauri::generate_context!())
        .expect("failed to launch Orbitographer");
}
