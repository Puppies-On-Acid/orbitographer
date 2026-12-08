import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';

// Issue #130: the storage research bridge is development-only. Vite replaces
// import.meta.env.DEV with false in production, so these gates fold to false and
// the bridge cannot be bundled or selected there, even if VITE_ISSUE130_TERRAIN
// is set while building.
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const gate = /typeof import\.meta\.env !== 'undefined' && !!import\.meta\.env\.DEV &&\s*import\.meta\.env\.VITE_ISSUE130_TERRAIN === '1'/;

test('both research gates require a DEV build as well as the research variable', () => {
  assert.match(read('src/rendering/terrestrialPersistence.ts'), new RegExp('export const terrainResearch = ' + gate.source));
  assert.match(read('src/rendering/terrestrialPersistence.worker.ts'), new RegExp('const researchHeaders = ' + gate.source));
});

test('no other source reads the research variable directly', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(new URL('../' + dir, import.meta.url))) {
      const path = dir + '/' + name;
      if (statSync(new URL('../' + path, import.meta.url)).isDirectory()) walk(path);
      else if (/\.(?:ts|tsx)$/.test(name)) files.push(path);
    }
  };
  walk('src');
  const readers = files.filter(path => read(path).includes('VITE_ISSUE130_TERRAIN'));
  assert.deepEqual(readers.sort(), ['src/rendering/terrestrialPersistence.ts', 'src/rendering/terrestrialPersistence.worker.ts']);
});
