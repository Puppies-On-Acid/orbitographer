import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOCUMENTATION_IMAGES, auditPublicAssets, checkOutputFiles, checkTrackedSource, documentationImageFor }
  from '../scripts/m7/check-public-assets.mjs';

const pins = JSON.parse(readFileSync(new URL('../scripts/m7/approved-public-runtime-assets.v1.json', import.meta.url), 'utf8'));
const edgggBytes = readFileSync(new URL('../src/data/ggg/edggg-catalogue.v1.json', import.meta.url));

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

// Owner-approved documentation screenshots (Beta showcase). The rules are
// exercised with synthetic WebP fixtures and test-only pins; the frozen real
// pins are checked for shape here and against real bytes where present.
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function webp(fill: string, length: number): Buffer {
  const bytes = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(length - 12, fill)]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  return bytes;
}
const shot = webp('s', 160);
const shotPath = 'docs/images/showcase/fixture-shot.webp';
const fixturePins = [{ path: shotPath, bytes: shot.length, sha256: sha256(shot) }];
const toFull = (root: string, rel: string) => path.join(root, ...rel.split('/'));
function sourceTree(root: string, files: Record<string, Buffer | string>) {
  const required: string[] = [pins.derived_nebula.path, 'public/textures/m3-preview/manifest.json',
    'public/textures/m3-library/manifest.json', 'scripts/m7/approved-public-runtime-assets.v1.json'];
  const edgggPath = 'src/data/ggg/edggg-catalogue.v1.json';
  const fixtures: Record<string, Buffer | string> = {
    ...Object.fromEntries(required.map(rel => [rel, '{}'])), [edgggPath]: edgggBytes, ...files
  };
  for (const [rel, bytes] of Object.entries(fixtures)) {
    mkdirSync(path.dirname(toFull(root, rel)), { recursive: true });
    writeFileSync(toFull(root, rel), bytes);
  }
  // Approved runtime PNGs are checked by name here (their bytes by checkPngs).
  return [...[...pins.maps, ...pins.tiles].map((pin: { path: string }) => pin.path), ...Object.keys(fixtures)];
}

test('EDGGG catalogue must be tracked at its reviewed path with exact bytes', () => withRoot(root => {
  const edgggPath = 'src/data/ggg/edggg-catalogue.v1.json';
  const paths = sourceTree(root, {});
  assert.deepEqual(pins.derived_edggg, { path: edgggPath, bytes: edgggBytes.length, sha256: sha256(edgggBytes) });
  assert.equal(checkTrackedSource(root, paths).trackedSourceFiles, paths.length);
  assert.throws(() => checkTrackedSource(root, paths.filter(rel => rel !== edgggPath)), /required public source file not tracked:.*edggg/);
  const modified = Buffer.from(edgggBytes);
  modified[0] ^= 1;
  writeFileSync(toFull(root, edgggPath), modified);
  assert.throws(() => checkTrackedSource(root, paths), /EDGGG runtime catalogue differs from pinned source/);
}));

test('documentation screenshot pins are exact showcase WebP paths with byte-level hashes', () => {
  assert.equal(DOCUMENTATION_IMAGES.length, 10);
  assert.ok(Object.isFrozen(DOCUMENTATION_IMAGES));
  const paths = new Set<string>(), hashes = new Set<string>();
  for (const pin of DOCUMENTATION_IMAGES) {
    assert.ok(Object.isFrozen(pin));
    assert.match(pin.path, /^docs\/images\/showcase\/[a-z0-9-]+\.webp$/);
    assert.match(pin.sha256, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(pin.bytes) && pin.bytes > 1000, pin.path);
    assert.ok(!paths.has(pin.path) && !hashes.has(pin.sha256), pin.path);
    paths.add(pin.path); hashes.add(pin.sha256);
  }
});

test('approved documentation screenshots pass at their exact path and are optional', () => withRoot(root => {
  const paths = sourceTree(root, { [shotPath]: shot, 'docs/images/showcase/README.md': '# Showcase\n' });
  assert.deepEqual(checkTrackedSource(root, paths, fixturePins), { trackedSourceFiles: paths.length, documentationImages: 1 });
  const without = paths.filter(rel => rel !== shotPath);
  assert.equal(checkTrackedSource(root, without, fixturePins).documentationImages, 0);
}));

test('changed documentation screenshot bytes are rejected', () => withRoot(root => {
  const flipped = Buffer.from(shot); flipped[40] ^= 1;
  assert.throws(() => checkTrackedSource(root, sourceTree(root, { [shotPath]: flipped }), fixturePins), /not byte-identical/);
  const longer = webp('s', shot.length + 2);
  assert.throws(() => checkTrackedSource(root, sourceTree(root, { [shotPath]: longer }), fixturePins), /not byte-identical/);
  const notWebp = Buffer.from(shot); notWebp.write('RIFX', 0);
  assert.throws(() => checkTrackedSource(root, sourceTree(root, { [shotPath]: notWebp }), [{ ...fixturePins[0], sha256: sha256(notWebp) }]),
    /not byte-identical/);
  // The frozen real pins reject any other bytes at an approved path.
  const real = DOCUMENTATION_IMAGES[0].path;
  assert.throws(() => checkTrackedSource(root, sourceTree(root, { [real]: shot })), /not byte-identical/);
}));

test('unauthorized documentation and other images are rejected', () => {
  for (const [rel, pattern] of [
    ['docs/images/showcase/unreviewed.webp', /unapproved documentation image path/],
    ['docs/images/showcase/notes.txt', /unapproved documentation image path/],
    ['docs/images/hero.svg', /unapproved documentation image path/],
    ['docs/screenshot.webp', /unapproved binary art/],
    ['docs/screenshot.png', /unapproved binary art/],
    ['docs/screenshot.avif', /unapproved binary art/],
    ['hero.jpg', /unapproved binary art/]
  ] as const) withRoot(root => {
    assert.throws(() => checkTrackedSource(root, sourceTree(root, { [rel]: webp('u', 96) }), fixturePins), pattern, rel);
  });
});

test('approved screenshot bytes are rejected at any runtime or other source path', () => {
  for (const rel of ['public/textures/m3-preview/hero.webp', 'public/showcase.bin', 'src/assets/hero.webp',
    'src-tauri/icons/hero.png', 'docs/SHOWCASE-copy.webp']) withRoot(root => {
    assert.throws(() => checkTrackedSource(root, sourceTree(root, { [rel]: shot }), fixturePins),
      /outside their documentation path/, rel);
  });
});

test('application output and installer payload reject documentation screenshots byte for byte', () => withRoot(root => {
  const output = (rel: string, bytes: Buffer | string) => {
    mkdirSync(path.dirname(toFull(root, rel)), { recursive: true });
    writeFileSync(toFull(root, rel), bytes);
    return [rel, toFull(root, rel)] as const;
  };
  const clean = new Map([output('index.html', '<!doctype html>'), output('assets/index-abc.js', 'export {};')]);
  assert.equal(checkOutputFiles(clean, fixturePins), 2);
  for (const rel of ['assets/hero.webp', 'assets/renamed-hero.bin', 'showcase/hero-orrery.txt']) {
    assert.throws(() => checkOutputFiles(new Map([...clean, output(rel, shot)]), fixturePins),
      /documentation screenshot in application output/, rel);
  }
}));

test('real public showcase screenshots match their pins where present', t => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (!existsSync(toFull(repo, DOCUMENTATION_IMAGES[0].path))) {
    t.skip('public-only showcase screenshots are not part of the private checkout');
    return;
  }
  for (const pin of DOCUMENTATION_IMAGES) {
    const bytes = readFileSync(toFull(repo, pin.path));
    assert.equal(documentationImageFor(bytes), pin, pin.path);
  }
});
