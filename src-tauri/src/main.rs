#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Orbitographer's native shell: opens the local SQLite catalog and exposes
//! the Tauri commands the frontend calls through `src/services/catalog.ts`.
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

mod catalog;
use catalog::{AppState, ContentsFilter, ImportReport, SystemSearchPage, SystemSnapshot};
use tauri::Manager;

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
    catalog::search_systems(&state.database, &query, offset, limit, &contents.unwrap_or_default())
        .map_err(|err| err.to_string())
}

/// One cached system with every body's merged Scan JSON and its recorded
/// galactic position (`null` when no valid `StarPos` was observed).
#[tauri::command]
fn get_system(state: tauri::State<'_, AppState>, address: String) -> Result<SystemSnapshot, String> {
    catalog::get_system(&state.database, &address).map_err(|err| err.to_string())
}

/// Decimal address of the system the journals last placed the player in, as of
/// the last `refresh_catalog` (the setting is written only by the importer).
#[tauri::command]
fn current_system_address(state: tauri::State<'_, AppState>) -> Result<Option<String>, String> {
    catalog::get_setting(&state.database, "current_address").map_err(|err| err.to_string())
}

/// The journal folder the importer reads (see `catalog::journal_directory`:
/// an `ORRERY_JOURNAL_DIR` override wins over the saved setting).
#[tauri::command]
fn get_journal_directory(state: tauri::State<'_, AppState>) -> Result<String, String> {
    catalog::journal_directory(&state.database)
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|err| err.to_string())
}

/// Persist a user-chosen journal folder after checking that it exists.
#[tauri::command]
fn set_journal_directory(state: tauri::State<'_, AppState>, path: String) -> Result<(), String> {
    let candidate = std::path::PathBuf::from(path);
    if !candidate.is_dir() {
        return Err("The selected journal folder does not exist.".into());
    }
    catalog::put_setting(&state.database, "journal_directory", &candidate.to_string_lossy())
        .map_err(|err| err.to_string())
}

/// Incrementally import new journal lines into the catalog and report counts.
/// After an upgrade that adds a versioned replay, the first call re-reads every
/// journal once (large `processedEvents`); later calls read appended lines only.
#[tauri::command]
async fn refresh_catalog(state: tauri::State<'_, AppState>) -> Result<ImportReport, String> {
    // Initial historical import can be substantial; avoid blocking the UI thread.
    let database = state.database.clone();
    tauri::async_runtime::spawn_blocking(move || catalog::import_journals(&database))
        .await
        .map_err(|err| err.to_string())?
        .map_err(|err| err.to_string())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let directory = app.path().app_data_dir()?;
            std::fs::create_dir_all(&directory)?;
            let mut database = directory.join("orbitographer.sqlite3");
            // DEBUG builds only: native QA can point the app at a disposable
            // catalog copy so schema migrations and synthetic journals never
            // touch the owner's real catalog. Release builds ignore it.
            if cfg!(debug_assertions) {
                if let Ok(path) = std::env::var("ORBITOGRAPHER_DATABASE_PATH") {
                    if !path.trim().is_empty() {
                        database = std::path::PathBuf::from(path);
                        if let Some(parent) = database.parent() {
                            std::fs::create_dir_all(parent)?;
                        }
                    }
                }
            }
            catalog::initialize(&database)?;
            app.manage(AppState { database });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            search_systems,
            get_system,
            current_system_address,
            refresh_catalog,
            get_journal_directory,
            set_journal_directory
        ])
        .run(tauri::generate_context!())
        .expect("failed to launch Orbitographer");
}
