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
mod external_data;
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

/// Remember the main window's size, position and maximized state.
///
/// Stored as one small JSON file beside the other preferences in the app
/// config directory. Coordinates are physical pixels, as Tauri reports them.
/// A missing, corrupt, oversized or unsafe file always means "use defaults";
/// it is never an error shown to the user. Restoring never changes physics,
/// rendering or catalogue data.
mod window_state {
    use serde::{Deserialize, Serialize};
    use std::{
        fs,
        io::{self, Read, Write},
        path::{Path, PathBuf},
        sync::Mutex,
    };

    pub(crate) const FILE: &str = "window-state.json";
    const VERSION: u32 = 1;
    /// The file is tiny; anything bigger is not ours.
    const MAX_FILE_BYTES: u64 = 4096;
    /// Smallest saved size treated as sane (the real minimum is enforced by the window).
    const MIN_DIMENSION: u32 = 300;
    const MAX_DIMENSION: u32 = 65_535;
    const MAX_COORDINATE: i32 = 100_000;
    /// Height of the title-bar strip that must stay reachable after a restore.
    const TITLE_STRIP: i64 = 48;
    /// Minimum visible part of that strip, so the window can always be grabbed.
    const MIN_VISIBLE_WIDTH: i64 = 160;
    const MIN_VISIBLE_HEIGHT: i64 = 24;

    #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
    pub(crate) struct Saved {
        version: u32,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        maximized: bool,
    }

    /// A monitor's full bounds in physical pixels.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub(crate) struct Monitor {
        pub(crate) x: i32,
        pub(crate) y: i32,
        pub(crate) width: u32,
        pub(crate) height: u32,
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub(crate) enum Placement {
        /// Saved position is reachable on a connected monitor.
        Exact { x: i32, y: i32, width: u32, height: u32 },
        /// Saved position is not usable (monitor gone, off-screen): keep the size, centre the window.
        SizeOnly { width: u32, height: u32 },
    }

    /// Decide how to restore `saved` against the monitors connected right now.
    /// `monitors[0]` must be the monitor that will host a centred window (the window's current one).
    /// `None` means the saved state is unusable or there is nothing to restore against.
    pub(crate) fn plan(saved: &Saved, monitors: &[Monitor]) -> Option<(bool, Placement)> {
        let sane = saved.version == VERSION
            && (MIN_DIMENSION..=MAX_DIMENSION).contains(&saved.width)
            && (MIN_DIMENSION..=MAX_DIMENSION).contains(&saved.height)
            && (-MAX_COORDINATE..=MAX_COORDINATE).contains(&saved.x)
            && (-MAX_COORDINATE..=MAX_COORDINATE).contains(&saved.y);
        if !sane {
            return None;
        }
        let usable: Vec<&Monitor> = monitors.iter().filter(|m| m.width > 0 && m.height > 0).collect();
        let host = usable.first()?;
        // Bounding box of all monitors: the most a window can sensibly span. Do NOT clamp to a single
        // monitor here: a window may legitimately span several, and monitors of equal area but
        // different shape (landscape and portrait) must not cap each other.
        let left = usable.iter().map(|m| i64::from(m.x)).min()?;
        let top = usable.iter().map(|m| i64::from(m.y)).min()?;
        let right = usable.iter().map(|m| i64::from(m.x) + i64::from(m.width)).max()?;
        let bottom = usable.iter().map(|m| i64::from(m.y) + i64::from(m.height)).max()?;
        let width = u32::try_from((right - left).min(i64::from(saved.width))).ok()?;
        let height = u32::try_from((bottom - top).min(i64::from(saved.height))).ok()?;
        let strip_left = i64::from(saved.x);
        let strip_right = strip_left + i64::from(width);
        let strip_top = i64::from(saved.y);
        let strip_bottom = strip_top + TITLE_STRIP;
        let reachable = monitors.iter().any(|m| {
            let visible_width = strip_right.min(i64::from(m.x) + i64::from(m.width)) - strip_left.max(i64::from(m.x));
            let visible_height = strip_bottom.min(i64::from(m.y) + i64::from(m.height)) - strip_top.max(i64::from(m.y));
            visible_width >= MIN_VISIBLE_WIDTH.min(i64::from(width)) && visible_height >= MIN_VISIBLE_HEIGHT
        });
        let placement = if reachable {
            Placement::Exact { x: saved.x, y: saved.y, width, height }
        } else {
            // Centred on the host monitor, so it must fit there.
            Placement::SizeOnly { width: width.min(host.width), height: height.min(host.height) }
        };
        Some((saved.maximized, placement))
    }

    /// Read the saved state. Any problem yields `None`.
    pub(crate) fn load(path: &Path) -> Option<Saved> {
        let mut file = fs::File::open(path).ok()?;
        let metadata = file.metadata().ok()?;
        if !metadata.is_file() || metadata.len() > MAX_FILE_BYTES {
            return None;
        }
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
        (&mut file).take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes).ok()?;
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return None;
        }
        serde_json::from_slice::<Saved>(&bytes).ok().filter(|saved| saved.version == VERSION)
    }

    fn write(path: &Path, saved: &Saved) -> io::Result<()> {
        // On a brand-new profile nothing has created the config directory yet, so create it the way
        // the rest of the app does (private on Linux, checked if it already exists).
        let directory = path.parent().ok_or_else(|| io::Error::other("configuration directory is missing"))?;
        crate::material_cache::location::ensure_private_app_dir(directory)?;
        let mut temp = tempfile::NamedTempFile::new_in(directory)?;
        serde_json::to_writer(temp.as_file_mut(), saved).map_err(io::Error::other)?;
        temp.as_file_mut().write_all(b"\n")?;
        temp.as_file().sync_all()?;
        temp.persist(path).map_err(|err| err.error)?;
        Ok(())
    }

    #[derive(Default)]
    struct Inner {
        latest: Option<Saved>,
        persisted: Option<Saved>,
    }

    /// Latest known good window state, written to disk only when it changed.
    pub(crate) struct Store {
        path: PathBuf,
        inner: Mutex<Inner>,
    }

    impl Store {
        pub(crate) fn new(path: PathBuf) -> Self {
            let persisted = load(&path);
            Self { path, inner: Mutex::new(Inner { latest: persisted, persisted }) }
        }

        pub(crate) fn saved(&self) -> Option<Saved> {
            self.inner.lock().ok().and_then(|inner| inner.persisted)
        }

        /// Record a normal (not maximized) window rectangle.
        pub(crate) fn record_normal(&self, x: i32, y: i32, width: u32, height: u32) {
            if let Ok(mut inner) = self.inner.lock() {
                inner.latest = Some(Saved { version: VERSION, x, y, width, height, maximized: false });
            }
        }

        /// Record that the window is maximized, keeping the last normal rectangle for un-maximizing.
        pub(crate) fn record_maximized(&self, fallback: impl FnOnce() -> Option<(i32, i32, u32, u32)>) {
            if let Ok(mut inner) = self.inner.lock() {
                if let Some(latest) = inner.latest.as_mut() {
                    latest.maximized = true;
                } else if let Some((x, y, width, height)) = fallback() {
                    inner.latest = Some(Saved { version: VERSION, x, y, width, height, maximized: true });
                }
            }
        }

        /// Write the latest state if it differs from what is on disk. Failures are ignored on
        /// purpose: remembering the window is a convenience and must never block closing the app.
        pub(crate) fn persist(&self) {
            let Ok(mut inner) = self.inner.lock() else { return };
            if let Some(latest) = inner.latest {
                if inner.persisted != Some(latest) && write(&self.path, &latest).is_ok() {
                    inner.persisted = Some(latest);
                }
            }
        }
    }

    /// Move the freshly built (still hidden) window to its saved place. Positions first, so a
    /// move to a monitor with a different scale settles before the final size is applied.
    pub(crate) fn restore(window: &tauri::WebviewWindow, saved: Option<Saved>) {
        let Some(saved) = saved else { return };
        let mut monitors: Vec<Monitor> = window
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .map(|m| Monitor { x: m.position().x, y: m.position().y, width: m.size().width, height: m.size().height })
            .collect();
        let current = window.current_monitor().ok().flatten().map(|m| Monitor {
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
        });
        if let Some(index) = current.and_then(|current| monitors.iter().position(|m| *m == current)) {
            monitors.swap(0, index);
        }
        let Some((maximized, placement)) = plan(&saved, &monitors) else { return };
        match placement {
            Placement::Exact { x, y, width, height } => {
                let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
                let _ = window.set_size(tauri::PhysicalSize::new(width, height));
            }
            Placement::SizeOnly { width, height } => {
                let _ = window.set_size(tauri::PhysicalSize::new(width, height));
                let _ = window.center();
            }
        }
        if maximized {
            let _ = window.maximize();
        }
    }

    /// Track the main window from its events and save when it closes.
    pub(crate) fn on_event(window: &tauri::Window, event: &tauri::WindowEvent) {
        use tauri::Manager;
        if window.label() != "main" {
            return;
        }
        let Some(store) = window.try_state::<Store>() else { return };
        match event {
            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => observe(window, &store),
            tauri::WindowEvent::CloseRequested { .. } => {
                observe(window, &store);
                store.persist();
            }
            tauri::WindowEvent::Destroyed => store.persist(),
            _ => {}
        }
    }

    fn observe(window: &tauri::Window, store: &Store) {
        // A minimized window reports a parking position; a fullscreen one is not a user layout.
        if window.is_minimized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
            return;
        }
        let rectangle = || {
            let position = window.outer_position().ok()?;
            let size = window.inner_size().ok()?;
            Some((position.x, position.y, size.width, size.height))
        };
        if window.is_maximized().unwrap_or(false) {
            store.record_maximized(rectangle);
        } else if let Some((x, y, width, height)) = rectangle() {
            store.record_normal(x, y, width, height);
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        const PRIMARY: Monitor = Monitor { x: 0, y: 0, width: 2560, height: 1440 };
        const LEFT: Monitor = Monitor { x: -1920, y: 0, width: 1920, height: 1080 };

        fn saved(x: i32, y: i32, width: u32, height: u32, maximized: bool) -> Saved {
            Saved { version: VERSION, x, y, width, height, maximized }
        }

        #[test]
        fn a_visible_window_is_restored_exactly() {
            let plan = plan(&saved(100, 80, 1540, 920, false), &[PRIMARY]);
            assert_eq!(plan, Some((false, Placement::Exact { x: 100, y: 80, width: 1540, height: 920 })));
        }

        #[test]
        fn maximized_state_is_carried_with_the_normal_rectangle() {
            let plan = plan(&saved(100, 80, 1540, 920, true), &[PRIMARY]);
            assert_eq!(plan, Some((true, Placement::Exact { x: 100, y: 80, width: 1540, height: 920 })));
        }

        #[test]
        fn a_monitor_left_of_the_primary_uses_negative_coordinates() {
            let plan = plan(&saved(-1800, 40, 1500, 900, false), &[PRIMARY, LEFT]);
            assert_eq!(plan, Some((false, Placement::Exact { x: -1800, y: 40, width: 1500, height: 900 })));
        }

        #[test]
        fn an_unplugged_monitor_keeps_the_size_and_centres() {
            let plan = plan(&saved(-1800, 40, 1500, 900, false), &[PRIMARY]);
            assert_eq!(plan, Some((false, Placement::SizeOnly { width: 1500, height: 900 })));
        }

        #[test]
        fn a_window_entirely_off_screen_is_not_placed_there() {
            for (x, y) in [(5000, 100), (100, 5000), (-9000, -9000), (2560, 0), (0, 1440)] {
                let plan = plan(&saved(x, y, 1500, 900, false), &[PRIMARY]);
                assert_eq!(plan, Some((false, Placement::SizeOnly { width: 1500, height: 900 })), "{x},{y}");
            }
        }

        #[test]
        fn a_hidden_title_bar_is_not_restored() {
            // Window mostly above the top edge: its title strip is off-screen.
            let plan = plan(&saved(100, -500, 1500, 900, false), &[PRIMARY]);
            assert_eq!(plan, Some((false, Placement::SizeOnly { width: 1500, height: 900 })));
        }

        #[test]
        fn a_window_partly_past_an_edge_stays_if_the_title_bar_can_be_grabbed() {
            let plan = plan(&saved(2000, 100, 1500, 900, false), &[PRIMARY]);
            assert_eq!(plan, Some((false, Placement::Exact { x: 2000, y: 100, width: 1500, height: 900 })));
        }

        // The owner's layout: a 3440x1440 landscape and a 1440x3440 portrait monitor
        // have the same pixel area, which once capped every restore to the portrait width of 1440.
        const WIDE: Monitor = Monitor { x: 0, y: 0, width: 3440, height: 1440 };
        const PORTRAIT: Monitor = Monitor { x: 3440, y: -1000, width: 1440, height: 3440 };
        const SMALL: Monitor = Monitor { x: -1920, y: 200, width: 1920, height: 1080 };

        #[test]
        fn equal_area_landscape_and_portrait_monitors_do_not_cap_the_width() {
            for order in [[WIDE, PORTRAIT, SMALL], [PORTRAIT, WIDE, SMALL], [SMALL, PORTRAIT, WIDE]] {
                let plan = plan(&saved(200, 100, 3000, 1300, false), &order);
                assert_eq!(plan, Some((false, Placement::Exact { x: 200, y: 100, width: 3000, height: 1300 })));
            }
        }

        #[test]
        fn a_window_may_span_several_monitors() {
            let plan = plan(&saved(0, 0, 4800, 1400, false), &[WIDE, PORTRAIT, SMALL]);
            assert_eq!(plan, Some((false, Placement::Exact { x: 0, y: 0, width: 4800, height: 1400 })));
        }

        #[test]
        fn a_centred_fallback_fits_the_host_monitor() {
            // Saved on a monitor that is gone: centred on monitors[0], so clamp to it.
            let plan = plan(&saved(9000, 100, 3000, 1300, false), &[SMALL, WIDE]);
            assert_eq!(plan, Some((false, Placement::SizeOnly { width: 1920, height: 1080 })));
        }

        #[test]
        fn a_window_larger_than_every_monitor_is_clamped() {
            let plan = plan(&saved(0, 0, 4000, 3000, false), &[PRIMARY]);
            assert_eq!(plan, Some((false, Placement::Exact { x: 0, y: 0, width: 2560, height: 1440 })));
        }

        #[test]
        fn insane_values_and_missing_monitors_are_ignored() {
            assert_eq!(plan(&saved(0, 0, 10, 10, false), &[PRIMARY]), None);
            assert_eq!(plan(&saved(0, 0, 70_000, 900, false), &[PRIMARY]), None);
            assert_eq!(plan(&saved(2_000_000, 0, 1500, 900, false), &[PRIMARY]), None);
            assert_eq!(plan(&saved(0, 0, 1500, 900, false), &[]), None);
            assert_eq!(plan(&saved(0, 0, 1500, 900, false), &[Monitor { x: 0, y: 0, width: 0, height: 0 }]), None);
            let mut other = saved(0, 0, 1500, 900, false);
            other.version = 99;
            assert_eq!(plan(&other, &[PRIMARY]), None);
        }

        #[test]
        fn missing_corrupt_oversized_and_unknown_files_mean_defaults() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join(FILE);
            assert_eq!(load(&path), None);
            fs::write(&path, b"not json").unwrap();
            assert_eq!(load(&path), None);
            fs::write(&path, b"{\"version\":1,\"x\":0}").unwrap();
            assert_eq!(load(&path), None);
            fs::write(&path, b"{\"version\":2,\"x\":0,\"y\":0,\"width\":900,\"height\":700,\"maximized\":false}")
                .unwrap();
            assert_eq!(load(&path), None);
            fs::write(&path, vec![b' '; 5000]).unwrap();
            assert_eq!(load(&path), None);
            fs::remove_file(&path).unwrap();
            fs::create_dir(&path).unwrap();
            assert_eq!(load(&path), None);
        }

        #[test]
        fn state_round_trips_and_is_written_only_when_it_changes() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join(FILE);
            let store = Store::new(path.clone());
            assert_eq!(store.saved(), None);
            store.persist();
            assert!(!path.exists(), "nothing observed yet, nothing written");
            store.record_normal(10, 20, 1200, 800);
            store.persist();
            assert_eq!(load(&path), Some(saved(10, 20, 1200, 800, false)));
            let first = fs::metadata(&path).unwrap().modified().unwrap();
            store.persist();
            assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), first);
            store.record_maximized(|| None);
            store.persist();
            assert_eq!(load(&path), Some(saved(10, 20, 1200, 800, true)));
            assert_eq!(Store::new(path).saved(), Some(saved(10, 20, 1200, 800, true)));
        }

        #[test]
        fn maximizing_before_any_normal_rectangle_uses_the_fallback_once() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join(FILE);
            let store = Store::new(path.clone());
            store.record_maximized(|| Some((0, 0, 2560, 1400)));
            store.persist();
            assert_eq!(load(&path), Some(saved(0, 0, 2560, 1400, true)));
        }

        #[test]
        fn a_missing_config_directory_is_created_so_a_first_run_is_remembered() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("absent").join(FILE);
            let store = Store::new(path.clone());
            store.record_normal(10, 20, 1200, 800);
            store.persist();
            assert_eq!(load(&path), Some(saved(10, 20, 1200, 800, false)));
        }
    }
}

/// Live journal updates. A light native loop notices new journal
/// lines within a fraction of a second and tells the interface, which runs the
/// existing incremental import (`refresh_catalog`) and its follow-up (current
/// system, automatic inspection, discovery framing). No import runs here and
/// nothing is read beyond file sizes.
///
/// - Every `TICK` the newest journal is checked through a handle held open
///   (sharing read, write and delete, so Elite Dangerous is never blocked).
///   The handle's size is exact even while Windows has not yet updated the
///   folder entry of a file another program keeps open.
/// - Every `SCAN_TICKS` ticks the journal folder is listed (names, sizes and
///   modification times only). A new or changed journal file counts as a
///   change; the newest file by modification time becomes the one checked.
/// - Nothing runs while the data connection is not ready or is changing; the
///   folder is re-read from the data connection on each scan, so a changed
///   journal folder is picked up without a restart.
///
/// Cost while idle: one size query per tick and one folder listing every two
/// seconds. The interface keeps a slow fallback refresh for anything missed.
mod journal_watch {
    use std::{
        collections::HashMap,
        fs::{self, File},
        path::{Path, PathBuf},
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
        time::{Duration, SystemTime},
    };

    /// Event name; mirrored by `JOURNAL_CHANGED_EVENT` in `src/domain/types.ts`.
    pub(crate) const EVENT: &str = "journal-changed";
    pub(crate) const TICK: Duration = Duration::from_millis(250);
    pub(crate) const SCAN_TICKS: u32 = 8;

    fn is_journal(name: &str) -> bool {
        name.starts_with("Journal.") && name.ends_with(".log")
    }

    #[derive(Clone, Copy, PartialEq, Eq, Debug)]
    struct Entry {
        len: u64,
        modified: Option<SystemTime>,
    }

    /// The watch state for one journal folder; `scan` and `tick` report whether anything changed.
    #[derive(Default)]
    pub(crate) struct Watch {
        folder: Option<PathBuf>,
        listing: HashMap<String, Entry>,
        active: Option<(PathBuf, File, u64)>,
    }

    impl Watch {
        /// Forget everything (no folder, or the connection is changing).
        pub(crate) fn clear(&mut self) {
            *self = Self::default();
        }

        /// List `folder`. The first listing of a folder is the baseline and reports no change.
        pub(crate) fn scan(&mut self, folder: &Path) -> bool {
            if self.folder.as_deref() != Some(folder) {
                self.clear();
                self.folder = Some(folder.to_path_buf());
                self.listing = list(folder);
                self.follow_newest();
                return false;
            }
            let listing = list(folder);
            let changed = listing.len() != self.listing.len()
                || listing.iter().any(|(name, entry)| self.listing.get(name) != Some(entry));
            self.listing = listing;
            let switched = self.follow_newest();
            changed || switched
        }

        /// Check the newest journal's size through its open handle.
        pub(crate) fn tick(&mut self) -> bool {
            let Some((_, file, len)) = self.active.as_mut() else { return false };
            match file.metadata() {
                Ok(metadata) if metadata.len() != *len => {
                    *len = metadata.len();
                    true
                }
                Ok(_) => false,
                // Deleted or unreadable: drop it; the next scan picks the newest again.
                Err(_) => {
                    self.active = None;
                    false
                }
            }
        }

        /// Keep a handle on the newest journal (latest modification time, then name). True when it changed to another file.
        fn follow_newest(&mut self) -> bool {
            let Some(folder) = self.folder.clone() else { return false };
            let newest = self
                .listing
                .iter()
                .max_by(|a, b| a.1.modified.cmp(&b.1.modified).then_with(|| a.0.cmp(b.0)))
                .map(|(name, _)| folder.join(name));
            let current = self.active.as_ref().map(|(path, _, _)| path.clone());
            if newest == current {
                return false;
            }
            let had_one = current.is_some();
            self.active = newest.and_then(|path| {
                let file = File::open(&path).ok()?;
                let len = file.metadata().ok()?.len();
                Some((path, file, len))
            });
            had_one
        }

        #[cfg(test)]
        pub(crate) fn active_name(&self) -> Option<String> {
            self.active
                .as_ref()
                .and_then(|(path, _, _)| path.file_name())
                .map(|name| name.to_string_lossy().into_owned())
        }
    }

    fn list(folder: &Path) -> HashMap<String, Entry> {
        let Ok(entries) = fs::read_dir(folder) else { return HashMap::new() };
        entries
            .filter_map(|entry| entry.ok())
            .filter_map(|entry| {
                let name = entry.file_name().to_str()?.to_owned();
                if !is_journal(&name) {
                    return None;
                }
                let metadata = entry.metadata().ok()?;
                metadata.is_file().then(|| (name, Entry { len: metadata.len(), modified: metadata.modified().ok() }))
            })
            .collect()
    }

    /// Run the loop on its own thread until `stop` is set. `folder` returns the journal folder of a ready,
    /// unchanging data connection (None otherwise); `notify` is called at most once per tick.
    pub(crate) fn spawn(
        stop: Arc<AtomicBool>,
        folder: impl Fn() -> Option<PathBuf> + Send + 'static,
        notify: impl Fn() + Send + 'static,
    ) -> std::io::Result<std::thread::JoinHandle<()>> {
        std::thread::Builder::new().name("journal-watch".into()).spawn(move || {
            let mut watch = Watch::default();
            let mut ticks = 0u32;
            while !stop.load(Ordering::Relaxed) {
                let mut changed = false;
                if ticks.is_multiple_of(SCAN_TICKS) {
                    match folder() {
                        Some(path) => changed |= watch.scan(&path),
                        None => watch.clear(),
                    }
                }
                changed |= watch.tick();
                if changed {
                    notify();
                }
                ticks = ticks.wrapping_add(1);
                std::thread::sleep(TICK);
            }
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::io::Write;

        fn append(path: &Path, text: &str) {
            let mut file = fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
            file.write_all(text.as_bytes()).unwrap();
        }
        fn touch_later(path: &Path, seconds: u64) {
            let file = fs::OpenOptions::new().write(true).open(path).unwrap();
            file.set_modified(SystemTime::now() + Duration::from_secs(seconds)).unwrap();
        }

        #[test]
        fn the_first_listing_is_a_baseline_and_appends_to_the_newest_journal_are_seen_on_the_next_tick() {
            let dir = tempfile::tempdir().unwrap();
            let old = dir.path().join("Journal.2026-12-17T100000.01.log");
            let new = dir.path().join("Journal.2026-12-18T100000.01.log");
            append(&old, "{\"event\":\"Fileheader\"}\n");
            append(&new, "{\"event\":\"Fileheader\"}\n");
            touch_later(&new, 5);
            let mut watch = Watch::default();
            assert!(!watch.scan(dir.path()), "first listing is the baseline");
            assert_eq!(watch.active_name().as_deref(), Some("Journal.2026-12-18T100000.01.log"));
            assert!(!watch.tick(), "nothing appended yet");
            append(&new, "{\"event\":\"Scan\",\"BodyID\":4}\n");
            assert!(watch.tick(), "an appended line is seen on the next tick");
            assert!(!watch.tick(), "and reported once");
        }

        #[test]
        fn a_new_journal_file_is_a_change_and_becomes_the_watched_file() {
            let dir = tempfile::tempdir().unwrap();
            let first = dir.path().join("Journal.2026-12-18T100000.01.log");
            append(&first, "{}\n");
            let mut watch = Watch::default();
            watch.scan(dir.path());
            let second = dir.path().join("Journal.2026-12-18T120000.01.log");
            append(&second, "{}\n");
            touch_later(&second, 10);
            assert!(watch.scan(dir.path()), "a new journal (new game session) is a change");
            assert_eq!(watch.active_name().as_deref(), Some("Journal.2026-12-18T120000.01.log"));
            append(&second, "{\"event\":\"Scan\"}\n");
            assert!(watch.tick());
        }

        #[test]
        fn growth_of_an_older_journal_and_unrelated_files_are_handled() {
            let dir = tempfile::tempdir().unwrap();
            let old = dir.path().join("Journal.01.log");
            let new = dir.path().join("Journal.02.log");
            append(&old, "{}\n");
            append(&new, "{}\n");
            touch_later(&new, 5);
            let mut watch = Watch::default();
            watch.scan(dir.path());
            append(&dir.path().join("Status.json"), "{}");
            append(&dir.path().join("notes.txt"), "x");
            assert!(!watch.scan(dir.path()), "files that are not journals are ignored");
            append(&old, "{\"event\":\"Scan\"}\n");
            assert!(watch.scan(dir.path()), "a change to any journal is caught by the folder listing");
        }

        #[test]
        fn a_changed_folder_starts_a_new_baseline_and_clear_forgets_everything() {
            let a = tempfile::tempdir().unwrap();
            let b = tempfile::tempdir().unwrap();
            append(&a.path().join("Journal.01.log"), "{}\n");
            append(&b.path().join("Journal.09.log"), "{}\n");
            let mut watch = Watch::default();
            watch.scan(a.path());
            assert!(!watch.scan(b.path()), "another folder is a new baseline, not a change");
            assert_eq!(watch.active_name().as_deref(), Some("Journal.09.log"));
            watch.clear();
            assert!(watch.active_name().is_none());
            assert!(!watch.tick());
        }

        #[test]
        fn a_missing_folder_or_a_deleted_journal_is_quiet() {
            let dir = tempfile::tempdir().unwrap();
            let mut watch = Watch::default();
            assert!(!watch.scan(&dir.path().join("absent")));
            assert!(!watch.tick());
            let journal = dir.path().join("Journal.01.log");
            append(&journal, "{}\n");
            watch.scan(dir.path());
            drop(fs::remove_file(&journal));
            // Windows keeps a deleted-but-open file's size; elsewhere the handle still reads. Either way no panic.
            let _ = watch.tick();
            let _ = watch.scan(dir.path());
        }

        #[test]
        fn the_loop_notifies_on_an_append_and_stops_when_asked() {
            let dir = tempfile::tempdir().unwrap();
            let journal = dir.path().join("Journal.01.log");
            append(&journal, "{}\n");
            let stop = Arc::new(AtomicBool::new(false));
            let (sender, receiver) = std::sync::mpsc::channel();
            let folder = dir.path().to_path_buf();
            let handle = spawn(
                stop.clone(),
                move || Some(folder.clone()),
                move || {
                    let _ = sender.send(());
                },
            )
            .unwrap();
            std::thread::sleep(TICK * 2);
            append(&journal, "{\"event\":\"Scan\"}\n");
            assert!(receiver.recv_timeout(Duration::from_secs(3)).is_ok(), "an append is reported within a few ticks");
            stop.store(true, Ordering::Relaxed);
            handle.join().unwrap();
        }
    }
}

struct AppState {
    /// Optional community data (off by default; the only network
    /// use is `fetch_community_data`, and only while it is on).
    community: Arc<external_data::service::CommunityData>,
    storage: Arc<DataStorage>,
    background: background_tasks::BackgroundTasks,
    refresh_gate: Arc<CatalogRefreshGate>,
    /// Set when the main window closes; ends the journal watch loop.
    journal_watch_stop: Arc<std::sync::atomic::AtomicBool>,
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
/// An address the journals never recorded opens as a
/// community-only view when community data is on and Spansh's answer for it
/// is stored; otherwise it stays "not found" as before.
#[tauri::command]
fn get_system(state: tauri::State<'_, AppState>, address: String) -> Result<SystemSnapshot, String> {
    state.storage.with_catalog(|active, _| match catalog::get_system(&active.database, &address) {
        Ok(mut snapshot) => {
            // A no-op while community data is off.
            state.community.apply(&active.database, &mut snapshot);
            Ok::<_, rusqlite::Error>(snapshot)
        }
        Err(rusqlite::Error::QueryReturnedNoRows) => {
            state.community.community_system(&active.database, &address).ok_or(rusqlite::Error::QueryReturnedNoRows)
        }
        Err(error) => Err(error),
    })
}

/// Read or change the community-data setting (`change` omitted =
/// read only). The store lives beside the journal catalogue.
#[tauri::command]
fn community_data_settings(
    state: tauri::State<'_, AppState>,
    change: Option<external_data::service::CommunityChange>,
) -> Result<external_data::service::CommunityStatus, String> {
    let database = state.storage.with_catalog(|active, _| Ok::<_, String>(active.database.clone())).ok();
    if let Some(change) = change {
        state.community.update(change, database.as_deref()).map_err(|error| error.to_string())?;
    }
    Ok(state.community.status(database.as_deref()))
}

/// Store Spansh systems from a file the user picked. `contents`
/// is the file's raw text; it is parsed only here, so 64-bit ids stay exact.
#[tauri::command]
async fn import_community_data(
    state: tauri::State<'_, AppState>,
    contents: String,
) -> Result<external_data::service::CommunityImport, String> {
    let database = state.storage.with_catalog(|active, _| Ok::<_, String>(active.database.clone()))?;
    let community = Arc::clone(&state.community);
    tauri::async_runtime::spawn_blocking(move || community.import(&database, &contents))
        .await
        .map_err(|error| error.to_string())?
}

/// Ask Spansh for one system (decimal `address`) and store the
/// answer. Sends nothing while community data is off, for an already stored
/// system unless `refresh`, or when the usage-policy limiter says to wait.
/// The webview never talks to the network: this runs natively.
#[tauri::command]
async fn fetch_community_data(
    state: tauri::State<'_, AppState>,
    address: String,
    refresh: Option<bool>,
) -> Result<external_data::service::CommunityFetch, String> {
    let address: u64 = address.parse().map_err(|_| "Invalid system address.".to_string())?;
    let database = state.storage.with_catalog(|active, _| Ok::<_, String>(active.database.clone()))?;
    let community = Arc::clone(&state.community);
    Ok(community.fetch(&database, address, refresh.unwrap_or(false)).await)
}

/// Search Spansh by name or id64 (submit only; at most ten
/// results). Sends nothing while community data is off, for an invalid
/// query, or while the usage-policy limiter says to wait.
#[tauri::command]
async fn search_community_systems(
    state: tauri::State<'_, AppState>,
    query: String,
) -> Result<external_data::service::CommunitySearch, String> {
    let database = state.storage.with_catalog(|active, _| Ok::<_, String>(active.database.clone()))?;
    let community = Arc::clone(&state.community);
    Ok(community.search(&database, &query).await)
}

/// Stored community systems matching `query` for the system
/// picker's offline search (never the network; empty while off).
#[tauri::command]
fn stored_community_systems(
    state: tauri::State<'_, AppState>,
    query: String,
) -> Result<Vec<external_data::service::CommunityStoredSystem>, String> {
    state.storage.with_catalog(|active, _| state.community.stored_systems(&active.database, &query, 20))
}

/// Choose where community data is stored, as for the catalogue
/// and the material cache. `choose` opens a folder dialog (cancel = empty
/// message, nothing changes); `default` returns it beside the catalogue.
/// The store is copied and verified; the previous file is left in place.
#[tauri::command]
async fn community_data_location(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    change: external_data::service::CommunityLocationChange,
) -> Result<String, String> {
    use external_data::service::CommunityLocationChange;
    let (database, journal) = state
        .storage
        .with_catalog(|active, _| Ok::<_, String>((active.database.clone(), active.journal().to_path_buf())))?;
    let folder = match change {
        CommunityLocationChange::Choose => {
            let current = state.community.store_location(&database).parent().map(Path::to_path_buf);
            match pick_folder_dialog(app, "Choose a folder for community data (Spansh)", current).await? {
                Some(folder) => Some(folder),
                None => return Ok(String::new()),
            }
        }
        CommunityLocationChange::Default => None,
    };
    let community = Arc::clone(&state.community);
    tauri::async_runtime::spawn_blocking(move || community.relocate(&database, Some(&journal), folder))
        .await
        .map_err(|error| error.to_string())?
}

/// Delete every stored community record (journal data untouched).
#[tauri::command]
fn clear_community_data(state: tauri::State<'_, AppState>) -> Result<external_data::service::CommunityStatus, String> {
    let database = state.storage.with_catalog(|active, _| Ok::<_, String>(active.database.clone()))?;
    state.community.clear(&database)?;
    Ok(state.community.status(Some(&database)))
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

/// Record (`observation` = `green`/`notGreen`) or retract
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

/// Exact row position of one holder in a leaderboard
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

/// About-panel links. The page sends only one of these names, never a URL.
const PROJECT_LINKS: [(&str, &str); 3] = [
    ("repository", "https://github.com/Puppies-On-Acid/orbitographer"),
    ("discord", "https://discord.gg/S6X4GTDMJr"),
    ("email", "mailto:orbitographer@gmail.com"),
];

fn project_link_target(link: &str) -> Result<&'static str, String> {
    PROJECT_LINKS
        .iter()
        .find(|(name, _)| *name == link)
        .map(|(_, target)| *target)
        .ok_or_else(|| "Unknown project link".to_string())
}

/// Open one fixed project link with the operating system's default handler.
/// No shell is involved: the address is a single process argument, and the
/// child is not waited for.
#[tauri::command]
fn open_project_link(link: String) -> Result<(), String> {
    let target = project_link_target(&link)?;
    #[cfg(windows)]
    let launcher = "explorer.exe";
    #[cfg(target_os = "linux")]
    let launcher = "xdg-open";
    #[cfg(any(windows, target_os = "linux"))]
    {
        std::process::Command::new(launcher)
            .arg(target)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("Could not open {link}: {error}"))
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = target;
        Err("Opening links is not supported on this platform".to_string())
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
fn project_links_map_only_the_three_fixed_names() {
    assert_eq!(project_link_target("repository").unwrap(), "https://github.com/Puppies-On-Acid/orbitographer");
    assert_eq!(project_link_target("discord").unwrap(), "https://discord.gg/S6X4GTDMJr");
    assert_eq!(project_link_target("email").unwrap(), "mailto:orbitographer@gmail.com");
    for name in ["", "Repository", "https://example.invalid/", "mailto:x@example.invalid", "repository ", "calc.exe"] {
        assert!(project_link_target(name).is_err(), "{name}");
        assert!(open_project_link(name.to_string()).is_err(), "{name}");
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
            let storage = Arc::new(DataStorage::new(config_dir.clone(), data_dir).map_err(std::io::Error::other)?);
            app.manage(window_state::Store::new(config_dir.join(window_state::FILE)));
            let journal_watch_stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
            app.manage(AppState {
                community: Arc::new(external_data::service::CommunityData::new(&config_dir)),
                storage: storage.clone(),
                background: background_tasks::BackgroundTasks::new(app.handle().clone()),
                refresh_gate: Arc::new(CatalogRefreshGate::default()),
                journal_watch_stop: journal_watch_stop.clone(),
            });
            // Tell the interface as soon as a journal grows; it runs the usual incremental import.
            let events = app.handle().clone();
            journal_watch::spawn(
                journal_watch_stop,
                move || {
                    if storage.is_changing() {
                        return None;
                    }
                    storage.with_catalog(|_, journal| Ok::<_, String>(journal.to_path_buf())).ok()
                },
                move || {
                    use tauri::Emitter;
                    let _ = events.emit(journal_watch::EVENT, ());
                },
            )?;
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
            // Build hidden, move to the remembered place, then show, so the window
            // does not flash at the default position first. `show` always runs.
            let main_window = tauri::WebviewWindowBuilder::from_config(app, window)?
                .visible(false)
                .on_navigation(|url| allowed_navigation(url, tauri::is_dev()))
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .build()?;
            if let Some(store) = app.try_state::<window_state::Store>() {
                window_state::restore(&main_window, store.saved());
            }
            main_window.show()?;
            let _ = main_window.set_focus();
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
            window_state::on_event(window, event);
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(state) = window.try_state::<AppState>() {
                    state.journal_watch_stop.store(true, std::sync::atomic::Ordering::Relaxed);
                }
                if let Some(materials) = window.try_state::<Arc<material_service::MaterialService>>() {
                    materials.shutdown();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            search_systems,
            get_system,
            community_data_settings,
            import_community_data,
            fetch_community_data,
            search_community_systems,
            stored_community_systems,
            community_data_location,
            clear_community_data,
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
            open_project_link,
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
