import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const startup = read('../src/ui/DataConnection.tsx');
const app = read('../src/ui/App.tsx');
const native = read('../src-tauri/src/main.rs');

test('the main workspace starts only after native configuration, and browser demo bypasses startup', () => {
  assert.match(read('../src/main.tsx'), /<DataConnectionStartup render=\{initialConnection => <App initialConnection=\{initialConnection\}/);
  assert.match(startup, /if \(!desktop \|\| connection\?\.configured\) return render\(connection\);/);
  assert.match(app, /window\.setInterval\(\(\) => void refresh\(\), 6000\)/);
  assert.match(app, /if \(!desktop \|\| connectionBusy\.current\) return Promise\.resolve\(false\)/);
  const setup = native.match(/\.setup\(move \|app\| \{([\s\S]*?)\}\)\s*\.on_window_event/)?.[1] ?? '';
  assert.match(setup, /let storage = DataStorage::new[\s\S]*?app\.manage\(AppState \{[\s\S]*?\.build\(\)\?/);
  assert.doesNotMatch(native, /catalog::initialize|create_dir_all/);
});

test('every catalog IPC command uses the native readiness and relocation gate', () => {
  for (const command of ['search_systems', 'get_system', 'list_record_metrics', 'list_record_planet_classes',
    'get_record_leaderboard_page', 'get_system_record_badges', 'current_system_address', 'get_background_tasks', 'refresh_catalog']) {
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
  assert.match(startup, /showModal\(\)/);
  assert.match(startup, /await cancelDataConnectionChange\(\)/);
});

test('the native folder picker is wired only to the explicit Browse buttons', () => {
  assert.equal(startup.match(/void browse\(/g)?.length, 2);
  assert.match(startup, /aria-label="Browse journal folder"\s*onClick=\{\(\) => void browse\(journalDirectory, setJournal\)\}/);
  assert.match(startup, /aria-label="Browse database folder" onClick=\{\(\) => void browse\(databaseDirectory, setDatabase\)\}/);
});
