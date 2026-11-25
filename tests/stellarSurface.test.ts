import test from 'node:test';
import assert from 'node:assert/strict';
import { bakeStellarMap, stellarPixel, stellarSample, STELLAR_MAP_WIDTH, STELLAR_MAP_HEIGHT } from '../src/domain/stellarSurface.ts';
import { STELLAR_FIRST_PASS_FAMILIES } from '../src/domain/materialCatalog.ts';

test('stellar spherical maps have identical seam/pole limits across all families and variants', () => {
  for (const family of STELLAR_FIRST_PASS_FAMILIES) for (let variant = 0; variant < 3; variant++) {
    for (const v of [0, 0.13, 0.5, 0.87, 1]) assert.equal(stellarPixel(family, variant, 0, v), stellarPixel(family, variant, 1, v));
    for (const u of [0, 0.13, 0.5, 0.87, 1]) for (const v of [0, 1]) assert.equal(stellarPixel(family, variant, u, v), stellarPixel(family, variant, 0, v));
  }
});
test('original stellar bakes are deterministic, opaque and morphologically distinct', () => {
  const signatures = new Set<string>();
  for (const family of STELLAR_FIRST_PASS_FAMILIES.filter(f => f !== 'N')) {
    const pixels = bakeStellarMap(family, 0, 64, 32);
    assert.deepEqual(pixels, bakeStellarMap(family, 0, 64, 32));
    assert.notDeepEqual(pixels, bakeStellarMap(family, 1, 64, 32));
    // Brown A is packed internal heat and dwarf A is spot coverage (M5
    // Package D); opacity is enforced by the shader for both.
    if (family === 'B' || family === 'A' || family === 'F') assert.ok(pixels.every((n, i) => i % 4 !== 3 || n === 0), family + ' has no spots');
    // M5 Package D: the radiative B dwarf has no granulation (R constant);
    // its structure is the broad radiative-patch field in G.
    const tones = new Set(pixels.filter((_, i) => i % 4 === (family === 'B' ? 1 : 0)));
    assert.ok(tones.size > 25, family + ' needs a detailed tonal range');
    if (family === 'B') assert.equal(new Set(pixels.filter((_, i) => i % 4 === 0)).size, 1, 'B has no granulation');
    signatures.add(pixels.slice(0, 256).join(','));
  }
  assert.equal(signatures.size, 7);
  assert.equal(STELLAR_MAP_WIDTH, 2048); assert.equal(STELLAR_MAP_HEIGHT, 1024);
  assert.throws(() => bakeStellarMap('G', 0, 1, 8));
  assert.throws(() => bakeStellarMap('G', 5, 8, 8));
});
test('packed emission, regional activity and fine detail retain independent seamless information', () => {
  for (const family of STELLAR_FIRST_PASS_FAMILIES) {
    for (const v of [0, 0.17, 0.53, 0.89, 1]) assert.deepEqual(stellarSample(family, 2, 0, v), stellarSample(family, 2, 1, v));
    for (const v of [0, 1]) assert.deepEqual(stellarSample(family, 1, 0.21, v), stellarSample(family, 1, 0.82, v));
  }
  const map = bakeStellarMap('G', 1, 128, 64);
  let independent = 0;
  for (let i = 0; i < map.length; i += 4) if (map[i] !== map[i+1] && map[i+1] !== map[i+2]) independent++;
  assert.ok(independent > 7000);
});
