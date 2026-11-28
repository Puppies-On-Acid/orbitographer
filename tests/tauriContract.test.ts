import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { SystemSnapshot } from '../src/domain/types.ts';

/**
 * M5 Package F: the Rust <-> TypeScript (Tauri) command contract.
 *
 * Commands, argument names and camelCase JSON payloads are a public API
 * between `src-tauri` and `src` (see the module docs of src-tauri/src/main.rs
 * and CONTRIBUTING.md). These checks read both sources and fail when one side
 * is renamed, added or removed without the other.
 */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const mainRs = read('../src-tauri/src/main.rs');
const catalogRs = read('../src-tauri/src/catalog.rs');
const recordsRs = read('../src-tauri/src/records.rs');
const backgroundRs = read('../src-tauri/src/background_tasks.rs');
const storageRs = read('../src-tauri/src/data_storage.rs');
const service = read('../src/services/catalog.ts');
const types = read('../src/domain/types.ts') + read('../src/domain/catalogContents.ts') +
  read('../src/domain/galacticCoordinates.ts') + read('../src/domain/galacticRecords.ts') +
  read('../src/domain/backgroundTasks.ts');

const camel = (snake: string) => snake.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** `#[tauri::command] fn name(state, a: T, b: U)` -> { name: [a, b] } (state excluded). */
function rustCommands(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of mainRs.matchAll(/#\[tauri::command\]\s*(?:async\s+)?fn\s+(\w+)\s*\(([^)]*)\)/g)) {
    const args = m[2].replace(/<[^>]*>/g, '').split(',').map(a => a.trim()).filter(Boolean)
      .map(a => a.split(':')[0].trim()).filter(a => a !== 'state' && a !== 'app');
    out.set(m[1], args);
  }
  return out;
}

/** Fields of a Rust struct as JSON keys (camelCase when the struct renames). */
function rustFields(struct: string): string[] {
  const m = (catalogRs + recordsRs + backgroundRs + storageRs).match(new RegExp(`((?:#\\[[^\\]]*\\]\\s*|///[^\\n]*\\n\\s*)*)pub struct ${struct}\\s*\\{([^}]*)\\}`));
  assert.ok(m, 'Rust struct ' + struct);
  const renames = /rename_all\s*=\s*"camelCase"/.test(m[1]);
  return [...m[2].matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?(\w+)\s*:/gm)].map(f => renames ? camel(f[1]) : f[1]).sort();
}

/** Fields of a TypeScript interface (optional markers stripped). */
function tsFields(name: string): string[] {
  const m = types.match(new RegExp(`export interface ${name}\\s*\\{([\\s\\S]*?)\\n\\}`));
  assert.ok(m, 'TypeScript interface ' + name);
  const body = m[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  return [...body.matchAll(/^\s*(\w+)\??\s*:/gm)].map(f => f[1]).sort();
}

test('every registered Tauri command has exactly one frontend wrapper, and vice versa', () => {
  const registered = mainRs.match(/generate_handler!\[([^\]]*)\]/)?.[1].split(',').map(s => s.trim()).filter(Boolean).sort();
  const declared = [...rustCommands().keys()].sort();
  const invoked = [...service.matchAll(/invoke(?:<[^>]*>)?\('(\w+)'/g)].map(m => m[1]).sort();
  assert.deepEqual(registered, declared, 'generate_handler! lists every #[tauri::command]');
  assert.deepEqual(invoked, declared, 'src/services/catalog.ts wraps every command once');
});

test('frontend invoke arguments match the Rust parameter names (camelCase in JS)', () => {
  for (const [command, args] of rustCommands()) {
    const call = service.match(new RegExp(`invoke(?:<[^>]*>)?\\('${command}'(?:,\\s*\\{([^}]*)\\})?\\)`));
    assert.ok(call, 'invoke of ' + command);
    const sent = (call[1] ?? '').split(',').map(s => s.trim().split(':')[0].trim()).filter(Boolean).sort();
    assert.deepEqual(sent, args.map(camel).sort(), command + ' arguments');
  }
});

test('Rust payload structs and their TypeScript mirror types have the same fields', () => {
  const pairs: [rust: string, ts: string][] = [
    ['SystemSearchPage', 'SystemSearchPage'], ['SystemSummary', 'SystemSummary'], ['BodyMatch', 'BodyMatch'],
    ['SystemSnapshot', 'SystemSnapshot'], ['BodyRecord', 'BodyRecord'], ['GalacticPosition', 'GalacticPositionRecord'],
    ['ImportReport', 'ImportReport'], ['CoordinateBackfillReport', 'CoordinateBackfillReport'],
    ['ContentsFilter', 'ContentsQuery'],
    ['AvailableRecord', 'AvailableRecord'], ['RecordHolder', 'RecordHolder'],
    ['RecordLeaderboard', 'RecordLeaderboard'], ['BodyRecordBadge', 'BodyRecordBadge'],
    ['BackgroundTask', 'BackgroundTask'], ['DataConnection', 'DataConnection']
  ];
  for (const [rust, ts] of pairs) assert.deepEqual(tsFields(ts), rustFields(rust), `${rust} <-> ${ts}`);
});

test('64-bit SystemAddress crosses the boundary as a decimal string, never a JS number', () => {
  assert.match(catalogRs, /combined\.insert\("SystemAddress"\.into\(\), Value::String\(address\.into\(\)\)\)/);
  assert.match(types, /address: string; \/\/ decimal string; never coerce a 64-bit system address to JS number/);
  assert.match(service, /invoke<SystemSnapshot>\('get_system', \{ address \}\)/);
});


test('the Rust-serialized IPC fixture retains exact address, measurement types and absent coordinates', () => {
  const snapshot: SystemSnapshot = JSON.parse(read('./fixtures/catalog-ipc.json'));
  assert.equal(typeof snapshot.address, 'string');
  assert.equal(BigInt(snapshot.address), 2n ** 64n - 1n);
  assert.equal(snapshot.galacticPosition, null);
  assert.equal(snapshot.firstScanAt, null);
  assert.equal(snapshot.lastVisitedAt, null);
  assert.equal(snapshot.bodies.length, 1);
  const [body] = snapshot.bodies;
  assert.equal(body.kind, 'Planet');
  assert.equal(body.id, 42);
  assert.equal(body.scan.SystemAddress, snapshot.address);
  assert.equal(body.scan.Radius, 2000);
});
