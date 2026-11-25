import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fnv1a32, mulberry32 } from '../src/domain/seededRandom.ts';
import { beltSeed } from '../src/domain/asteroidBelts.ts';
import { ringSeed } from '../src/domain/planetaryRings.ts';
import { volumeSeed } from '../src/domain/nebulaVolumes.ts';
import { identitySeed } from '../src/domain/planetaryNebulaInterior.ts';
import { appearanceSeed } from '../src/domain/materialCatalog.ts';
import { galacticSkyRequest, skyStars } from '../src/domain/galacticSky.ts';
import type { GalacticContext } from '../src/domain/galacticCoordinates.ts';

test('fnv1a32 matches the published 32-bit FNV-1a reference vectors', () => {
  assert.equal(fnv1a32(''), 0x811c9dc5);
  assert.equal(fnv1a32('a'), 0xe40c292c);
  assert.equal(fnv1a32('foobar'), 0xbf9cf968);
});

test('mulberry32 reproduces the pre-consolidation sequence, in [0, 1)', () => {
  // Seed 1 through the module-local copies used at 1caf7a0 (rings, belts,
  // nebula volumes/interiors, Galactic sky), scaled back to 32-bit integers.
  const r = mulberry32(1);
  const first = [r(), r(), r()];
  assert.deepEqual(first.map(v => Math.round(v * 4294967296)), [2693262067, 11749833, 2265367787]);
  const s = mulberry32(0xdeadbeef);
  for (let i = 0; i < 1000; i++) { const v = s(); assert.ok(v >= 0 && v < 1); }
});

test('M5 Package F consolidation: every existing illustrative seed is unchanged', () => {
  // Captured from the per-module implementations at 1caf7a0 before they
  // were consolidated into seededRandom.ts. Any change here reshuffles
  // approved looks: bump the owning recipe version instead.
  assert.equal(beltSeed('10477373803', 3, 'A Belt', 0), 21785753);
  assert.equal(ringSeed('10477373803', 5, 'Saturn A Ring', 1), 708837441);
  assert.equal(volumeSeed('Lagoon Nebula', 'Lagoon Sector NI-S b4-10'), 1432153609);
  assert.equal(identitySeed('NGC 7027 Nebula', 'NGC 7027 Sector'), 3186917755);
  assert.equal(appearanceSeed('9007199254754999', 4), 3198026932);
  const context = { status: 'known', position: { x: 25.21875, y: -20.90625, z: 25899.96875 } } as unknown as GalacticContext;
  const stars = skyStars(galacticSkyRequest(context, 'enhanced'));
  let checksum = 0;
  for (let i = 0; i < stars.directions.length; i++) {
    checksum = (checksum * 31 + Math.round(stars.directions[i] * 1e6) + Math.round(stars.colors[i] * 1e6)) | 0;
  }
  assert.deepEqual({ count: stars.count, checksum }, { count: 36800, checksum: -292254836 });
});

test('no module re-implements the FNV-1a loop or mulberry32 outside seededRandom.ts', () => {
  const offenders: string[] = [];
  const scan = (dir: string) => {
    for (const entry of readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })) {
      const path = dir + entry.name;
      if (entry.isDirectory()) { scan(path + '/'); continue; }
      if (!/\.(ts|tsx)$/.test(entry.name) || entry.name === 'seededRandom.ts') continue;
      const text = readFileSync(new URL(path, import.meta.url), 'utf8');
      if (/2166136261|0x811c9dc5/.test(text) || /0x6d2b79f5/.test(text)) offenders.push(path);
    }
  };
  scan('../src/');
  // stellarAppearance folds its version tag into an existing seed with the
  // FNV prime only (no offset basis): a different, documented mixing step.
  assert.deepEqual(offenders, []);
});
