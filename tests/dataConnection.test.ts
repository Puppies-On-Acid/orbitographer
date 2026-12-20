import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatDatabasePathPreview } from '../src/domain/databasePathPreview.ts';
import {
  canSubmitConnection,
  initialRecoveryDatabaseDirectory,
  recoveryGuidance,
  recoveryTitle,
  type StartupRecovery,
  type StartupRecoveryReason
} from '../src/domain/types.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const startup = read('../src/ui/DataConnection.tsx');
const app = read('../src/ui/App.tsx');
const native = read('../src-tauri/src/main.rs');

test('the main workspace starts only after native configuration, and browser demo bypasses startup', () => {
  assert.match(read('../src/main.tsx'), /<DataConnectionStartup render=\{initialConnection => <App initialConnection=\{initialConnection\}/);
  assert.match(startup, /if \(!desktop \|\| connection\?\.configured\) return render\(connection\);/);
  assert.match(app, /window\.setInterval\(\(\) => void refresh\(\{ quiet: true \}\), JOURNAL_FALLBACK_REFRESH_MS\)/);
  assert.match(app, /if \(!desktop \|\| connectionBusy\.current\) return Promise\.resolve\(false\)/);
  const setup = native.match(/\.setup\(move \|app\| \{([\s\S]*?)\}\)\s*\.on_window_event/)?.[1] ?? '';
  // The storage is shared (Arc) with the journal watch.
  assert.match(setup, /let storage = Arc::new\(DataStorage::new[\s\S]*?app\.manage\(AppState \{[\s\S]*?\.build\(\)\?/);
  assert.doesNotMatch(native, /catalog::initialize|create_dir_all/);
});

test('every catalog IPC command uses the native readiness and relocation gate', () => {
  for (const command of ['search_systems', 'get_system', 'list_record_metrics', 'list_record_planet_classes',
    'get_record_leaderboard_page', 'get_system_record_badges', 'current_system_address', 'get_background_tasks', 'refresh_catalog',
    'community_data_settings', 'import_community_data', 'fetch_community_data', 'search_community_systems', 'stored_community_systems', 'community_data_location', 'clear_community_data']) {
    const body = native.split(`fn ${command}(`)[1]?.split('#[tauri::command]')[0];
    assert.ok(body?.includes('with_catalog('), command);
  }
});

test('the shared connection dialog distinguishes create, open, and migrate', () => {
  assert.match(startup, /Journal & Database Connection/);
  assert.match(startup, /Create a new catalog/);
  assert.match(startup, /Use an existing Orbitographer catalog/);
  assert.match(startup, /Migrate catalog & save/);
  assert.match(startup, /The original will be kept for recovery/);
  assert.match(startup, /browseDataFolder\(value\)/);
  // The form is embedded in Settings > Data & storage; a connection change can neither be closed nor navigated away from while it runs.
  assert.match(startup, /export function ConnectionForm\(/);
  assert.doesNotMatch(startup, /DataConnectionDialog/);
  assert.match(startup, /await cancelDataConnectionChange\(\)/);
});

test('the native folder picker is wired only to the explicit Browse buttons', () => {
  assert.equal(startup.match(/void browse\(/g)?.length, 2);
  assert.match(startup, /aria-label="Browse journal folder"\s*onClick=\{\(\) => void browse\(journalDirectory, setJournal\)\}/);
  assert.match(startup, /aria-label="Browse database folder" onClick=\{\(\) => void browse\(databaseDirectory, setDatabase\)\}/);
});

test('database path preview handles Windows, UNC and POSIX paths including literal backslashes in POSIX names', () => {
  const winSavedDir = 'C:\\ProgramData\\Orbitographer\\dev.orbitographer.app';
  const winSavedPath = winSavedDir + '\\orbitographer.sqlite3';
  const posixSavedDir = '/var/lib/orbitographer/dev.orbitographer.app';
  const posixSavedPath = posixSavedDir + '/orbitographer.sqlite3';

  // Unchanged directory keeps exact native path
  assert.equal(formatDatabasePathPreview(winSavedDir, winSavedDir, winSavedPath), winSavedPath);
  assert.equal(formatDatabasePathPreview(posixSavedDir, posixSavedDir, posixSavedPath), posixSavedPath);

  // Windows drive and UNC paths
  assert.equal(formatDatabasePathPreview('D:\\Orbitographer\\Data', winSavedDir, winSavedPath), 'D:\\Orbitographer\\Data\\orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('D:\\Orbitographer\\Data\\', winSavedDir, winSavedPath), 'D:\\Orbitographer\\Data\\orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('D:\\', winSavedDir, winSavedPath), 'D:\\orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('D:/', winSavedDir, winSavedPath), 'D:\\orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('D:', winSavedDir, winSavedPath), 'D:\\orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('\\\\nas\\elite\\catalog\\', winSavedDir, winSavedPath), '\\\\nas\\elite\\catalog\\orbitographer.sqlite3');

  // POSIX absolute paths, roots and literal backslashes in directory names
  assert.equal(formatDatabasePathPreview('/srv/orbitographer/data', posixSavedDir, posixSavedPath), '/srv/orbitographer/data/orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('/srv/orbitographer/data///', posixSavedDir, posixSavedPath), '/srv/orbitographer/data/orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('/', posixSavedDir, posixSavedPath), '/orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('///', posixSavedDir, posixSavedPath), '/orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('/srv/orbitographer/my\\dir', posixSavedDir, posixSavedPath), '/srv/orbitographer/my\\dir/orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('/srv/orbitographer/weird\\', posixSavedDir, posixSavedPath), '/srv/orbitographer/weird\\/orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('/srv/orbitographer/weird\\/', posixSavedDir, posixSavedPath), '/srv/orbitographer/weird\\/orbitographer.sqlite3');

  // Relative paths follow the saved connection's platform convention
  assert.equal(formatDatabasePathPreview('my\\dir', posixSavedDir, posixSavedPath), 'my\\dir/orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('catalog', winSavedDir, winSavedPath), 'catalog\\orbitographer.sqlite3');
  assert.equal(formatDatabasePathPreview('', posixSavedDir, posixSavedPath), 'orbitographer.sqlite3');
});

test('startup recovery exposes all four safe actions, displays the unavailable path, and gates replacement on explicit confirmation', () => {
  assert.match(startup, /Locate existing catalog/);
  assert.match(startup, /Create new catalog/);
  assert.match(startup, /Try again/);
  assert.match(startup, /Exit/);
  assert.match(startup, /recovery\.savedDatabasePath/);
  assert.match(startup, /Saved journal folder preserved:/);
  assert.match(startup, /type="checkbox"[^>]*checked=\{confirmReplace\}/);
  assert.match(startup, /saveDataConnection\(journalDirectory\.trim\(\), databaseDirectory\.trim\(\), useExisting, recovering && confirmReplace\)/);
  assert.match(startup, /recovering && !processing \? 'Back' : 'Cancel'/);
});

test('startup recovery distinguishes every failure cause with tailored titles, guidance, and safe default destinations', () => {
  const reasons: StartupRecoveryReason[] = ['missing', 'disconnected', 'inaccessible', 'locked', 'corrupted', 'invalidConfig'];
  const titles = new Set<string>();
  const guidances = new Set<string>();
  for (const reason of reasons) {
    const recovery: StartupRecovery = {
      reason,
      message: `Problem (${reason})`,
      savedDatabasePath: 'H:\\Fixture\\Orbitographer Beta\\orbitographer.sqlite3',
      savedDatabaseDirectory: 'H:\\Fixture\\Orbitographer Beta',
      defaultDatabaseDirectory: 'D:\\Fixture\\Local\\Orbitographer Beta',
      savedCatalogPresent: reason === 'inaccessible' || reason === 'locked' || reason === 'corrupted'
    };
    const title = recoveryTitle(reason);
    const guidance = recoveryGuidance(recovery);
    assert.ok(title.length > 10, reason);
    assert.ok(guidance.length > 20, reason);
    titles.add(title);
    guidances.add(guidance);
    // Creating a new catalog always defaults to the safe local default folder, never a broken/occupied saved path.
    assert.equal(initialRecoveryDatabaseDirectory(recovery, 'new'), recovery.defaultDatabaseDirectory);
    // Locating an existing catalog starts at the saved folder (except invalidConfig, which falls back to default).
    assert.equal(
      initialRecoveryDatabaseDirectory(recovery, 'existing'),
      reason === 'invalidConfig' ? recovery.defaultDatabaseDirectory : recovery.savedDatabaseDirectory
    );
  }
  assert.equal(titles.size, reasons.length);
  assert.equal(guidances.size, reasons.length);
});

test('canSubmitConnection requires explicit confirmation during recovery while keeping normal setup unaffected', () => {
  const base = {
    processing: false,
    journalDirectory: 'D:\\Fixture\\Saved Games\\Elite Dangerous',
    databaseDirectory: 'D:\\Fixture\\Local\\Orbitographer Beta'
  };
  assert.equal(canSubmitConnection({ ...base, recoveryMode: null, confirmReplace: false }), true);
  assert.equal(canSubmitConnection({ ...base, recoveryMode: 'existing', confirmReplace: false }), false);
  assert.equal(canSubmitConnection({ ...base, recoveryMode: 'new', confirmReplace: false }), false);
  assert.equal(canSubmitConnection({ ...base, recoveryMode: 'existing', confirmReplace: true }), true);
  assert.equal(canSubmitConnection({ ...base, recoveryMode: 'new', confirmReplace: true }), true);
  assert.equal(canSubmitConnection({ ...base, recoveryMode: 'new', confirmReplace: true, processing: true }), false);
  assert.equal(canSubmitConnection({ ...base, recoveryMode: 'new', confirmReplace: true, journalDirectory: '   ' }), false);
  assert.equal(canSubmitConnection({ ...base, recoveryMode: 'existing', confirmReplace: true, databaseDirectory: '' }), false);
});

test('startup progress is independently polled and displays real per-stage counts', () => {
  const storage = read('../src-tauri/src/data_storage.rs');
  assert.match(storage, /startup_progress: Mutex<Option<catalog::StartupProgress>>/);
  const snapshot = storage.split('pub fn startup_progress(')[1].split('fn report_startup')[0];
  assert.doesNotMatch(snapshot, /session\.\w+\(|with_catalog|\.database/);
  assert.match(startup, /await getStartupProgress\(\)/);
  assert.match(startup, /return stop;/);
  assert.match(startup, /<progress[^>]*value=\{count\}/);
  assert.match(startup, /% of this stage/);
  assert.match(startup, /Updating your exploration catalog/);
});

test('retry presents startup progress instead of the previous recovery alert', () => {
  const render = startup.slice(startup.indexOf('const retryConnection ='), startup.indexOf('function StartupProgressView'));
  assert.match(render, /setProgress\(null\);\s*setElapsed\(0\);\s*setChecking\(true\);\s*setRetry/);
  assert.match(render, /\{checking \? <section[\s\S]*?Updating your exploration catalog[\s\S]*?<StartupProgressView[^>]*\/>\s*<\/section> : connection && recovery/);
  assert.match(render, /onRetry=\{retryConnection\}/);
  const recovery = startup.slice(startup.indexOf('function StartupRecoveryPanel'), startup.indexOf('/** The connection form'));
  assert.doesNotMatch(recovery, /StartupProgressView/);
});

test('the automatic journal check changes nothing in the masthead; a manual refresh turns the icon only', () => {
  const masthead = read('../src/ui/Masthead.tsx');
  const css = read('../src/ui/style.css');
  // Only a refresh the player asked for shows progress; the timer's refresh is quiet.
  assert.match(app, /if \(!options\.quiet\) showRefreshProgress\(task\);/);
  assert.match(app, /if \(!options\.quiet\) showRefreshProgress\(refreshInFlightRef\.current\);/, 'a click during an automatic check shows its progress');
  assert.equal((app.match(/setLoading\(true\)/g) ?? []).length, 1, 'progress is set in one place');
  // The button keeps its label, width and enabled state while busy.
  assert.match(masthead, /className="text-button catalog-refresh" type="button" aria-busy=\{status\.loading\}/);
  assert.match(masthead, /<RefreshIcon \/><span>Refresh<\/span><\/button>/);
  assert.doesNotMatch(masthead, /Refreshing/);
  assert.match(css, /\.catalog-refresh\[aria-busy="true"\] \.ob-icon \{ animation: ob-refresh-turn/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.catalog-refresh\[aria-busy="true"\] \.ob-icon \{ animation: none; \} \}/);
});

test('The native journal watch drives quiet refreshes; the timer is only a fallback', async () => {
  const { JOURNAL_CHANGED_EVENT, JOURNAL_FALLBACK_REFRESH_MS } = await import('../src/domain/types.ts');
  assert.equal(JOURNAL_CHANGED_EVENT, 'journal-changed');
  assert.equal(JOURNAL_FALLBACK_REFRESH_MS, 30_000);
  // Rust and TypeScript name the same event.
  assert.match(native, /pub\(crate\) const EVENT: &str = "journal-changed";/);
  assert.match(native, /journal_watch::spawn\(/);
  assert.match(native, /let _ = events\.emit\(journal_watch::EVENT, \(\)\);/);
  // The watch never runs while the data connection changes, and stops with the window.
  assert.match(native, /if storage\.is_changing\(\) \{\s*return None;/);
  assert.match(native, /state\.journal_watch_stop\.store\(true/);
  const service = read('../src/services/catalog.ts');
  assert.match(service, /return listen\(JOURNAL_CHANGED_EVENT, \(\) => onChange\(\)\);/);
  // Each report runs the quiet import; a report during an import queues exactly one more after it.
  assert.match(app, /if \(!inFlight\) \{ void refresh\(\{ quiet: true \}\); return; \}/);
  assert.match(app, /if \(queued\) return;\s*queued = true;\s*void inFlight\.finally\(\(\) => \{ queued = false; if \(active\) void refresh\(\{ quiet: true \}\); \}\);/);
  assert.match(app, /return \(\) => \{ active = false; unlisten\?\.\(\); window\.clearInterval\(interval\); \};/);
  assert.doesNotMatch(app, /setInterval\([^)]*6000\)/);
});
