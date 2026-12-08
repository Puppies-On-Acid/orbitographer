import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('one canonical application version across frontend, Tauri, Cargo and the UI', () => {
  const version = JSON.parse(read('../package.json')).version as string;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  // Tauri reads the version from package.json rather than duplicating it.
  assert.equal(JSON.parse(read('../src-tauri/tauri.conf.json')).version, '../package.json');
  assert.match(read('../src-tauri/Cargo.toml'), new RegExp('\\[package\\]\\s*name = "orbitographer"\\s*version = "' + version.replace(/\./g, '\\.') + '"'));
  assert.match(read('../src-tauri/Cargo.lock'), new RegExp('name = "orbitographer"\\r?\\nversion = "' + version.replace(/\./g, '\\.') + '"'));
  const app = read('../src/ui/App.tsx');
  assert.match(app, /Orbitographer <span>·<\/span> v\{APP_VERSION\}/);
  assert.doesNotMatch(app, /v\d+\.\d+\.\d+|\b0\.1\.0\b/, 'no hard-coded version strings in the UI');
  assert.match(read('../src/appVersion.ts'), /import \{ version \} from '\.\.\/package\.json'/);
});
