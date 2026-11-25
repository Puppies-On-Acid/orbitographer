import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { auditPublicAssets } from '../scripts/m7/check-public-assets.mjs';

const pins = JSON.parse(readFileSync(new URL('../scripts/m7/approved-public-runtime-assets.v1.json', import.meta.url), 'utf8'));

test('public runtime pins include only 30 approved composites and 29 detail PNGs', () => {
  assert.equal(pins.schema, 1);
  assert.equal(pins.maps.length, 30);
  assert.equal(pins.tiles.length, 29);
  const names = new Set<string>();
  for (const pin of [...pins.maps, ...pins.tiles]) {
    assert.match(pin.path, /^public\/textures\/m3-(?:preview|library)\/[a-z0-9_]+\.png$/);
    assert.ok(!names.has(pin.path), pin.path);
    names.add(pin.path);
    assert.match(pin.sha256, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(pin.bytes) && pin.bytes > 100);
  }
  assert.equal(pins.derived_nebula.path, 'src/data/nebulae/edastro-nebulae.v1.json');
  assert.equal(pins.derived_nebula.rows, 5875);
  assert.deepEqual(pins.derived_nebula.counts, { real: 182, procgen: 166, planetary: 5527 });
});

function withRoot(run: (root: string) => void) {
  const root = mkdtempSync(path.join(tmpdir(), 'orbitographer-m7-public-assets-'));
  try { run(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('public source rejects missing approved derived assets', () => withRoot(root => {
  mkdirSync(path.join(root, 'public', 'textures'), { recursive: true });
  assert.throws(() => auditPublicAssets(root, 'source'), /missing approved derived PNG/);
}));

test('public build rejects unapproved extra raster files', () => withRoot(root => {
  const textureDir = path.join(root, 'dist', 'textures');
  mkdirSync(textureDir, { recursive: true });
  writeFileSync(path.join(textureDir, 'unapproved-source.png'), 'raw');
  assert.throws(() => auditPublicAssets(root, 'dist'), /unreviewed derived PNG/);
}));

test('public check only accepts source and dist phase', () => {
  assert.throws(() => auditPublicAssets('/unused', 'private'), /phase must be source or dist/);
});
