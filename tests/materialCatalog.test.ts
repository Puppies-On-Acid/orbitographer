import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTHORED_TEXTURES, AUTHORED_TEXTURE_PATHS, MATERIAL_CATALOG_VERSION,
  REFERENCE_MATERIAL_MANIFEST, appearanceSeed, surfaceMaterialFor
} from '../src/domain/materialCatalog.ts';
import {
  PLANET_VARIANT_IDS, RESERVED_PLANET_IDS, STELLAR_IMAGE_IDS,
  classifyAppearance
} from '../src/domain/appearance.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const planet = (id: number, klass: string, extras: Record<string, unknown> = {}): BodyRecord => ({
  id, name: 'synthetic ' + id, kind: 'Planet', scan: { PlanetClass: klass, ...extras }
});
const star = (id: number, subtype: string): BodyRecord => ({
  id, name: 'synthetic star', kind: 'Star', scan: { StarType: subtype }
});

test('M3 manifest accounts for all reference IDs, including six reserved originals', () => {
  assert.equal(PLANET_VARIANT_IDS.length, 212);
  assert.equal(STELLAR_IMAGE_IDS.length, 27);
  assert.equal(REFERENCE_MATERIAL_MANIFEST.length, 239);
  const planetIds = REFERENCE_MATERIAL_MANIFEST.filter(m => m.kind === 'Planet');
  const starIds = REFERENCE_MATERIAL_MANIFEST.filter(m => m.kind === 'Star');
  assert.deepEqual(planetIds.map(m => m.imageId), PLANET_VARIANT_IDS);
  assert.deepEqual(starIds.map(m => m.imageId), [...STELLAR_IMAGE_IDS]);
  const reserved = planetIds.filter(m => m.status === 'reserved').map(m => m.imageId);
  assert.deepEqual(reserved.sort(), [...RESERVED_PLANET_IDS].sort());
  assert.equal(planetIds.filter(m => m.status === 'reference-base-family').length, 206);
  assert.ok(starIds.every(m => m.status === 'reference-base-family'));
  assert.equal(new Set(planetIds.map(m => m.imageId)).size, 212);
  assert.equal(new Set(starIds.map(m => m.imageId)).size, 27);
});

test('all currently bundled M3 material art is attributable original work', () => {
  assert.equal(new Set(AUTHORED_TEXTURES.map(a => a.id)).size, AUTHORED_TEXTURES.length);
  assert.equal(new Set(AUTHORED_TEXTURE_PATHS).size, AUTHORED_TEXTURE_PATHS.length);
  assert.ok(AUTHORED_TEXTURES.every(asset =>
    asset.author === 'Orbitographer' &&
    asset.path.startsWith('/textures/') && asset.path.endsWith('.svg')));
  assert.ok(AUTHORED_TEXTURES.some(asset => asset.id === 'gas-cool'));
  assert.ok(AUTHORED_TEXTURES.some(asset => asset.id === 'rocky-basalt'));
  assert.ok(AUTHORED_TEXTURES.some(asset => asset.id === 'stellar-photosphere'));
  const known = new Set(AUTHORED_TEXTURES.map(a => a.id));
  for (const reference of REFERENCE_MATERIAL_MANIFEST) {
    if (reference.baseTextureId !== null) {
      assert.ok(known.has(reference.baseTextureId),
        'Missing original authored map: ' + reference.imageId);
    }
  }
});

test('both viewers can select the same material recipe from observed Scan fields', () => {
  const entries: Array<[BodyRecord, string | null]> = [
    [planet(1, 'Rocky body'), '/textures/rocky.svg'],
    [planet(2, 'Rocky body', { SurfaceTemperature: 950 }), '/textures/rocky-basalt.svg'],
    [planet(3, 'High metal content body', { SurfaceTemperature: 1000 }), '/textures/rocky-basalt.svg'],
    [planet(4, 'Icy body'), '/textures/ice.svg'],
    [planet(5, 'Earthlike body'), '/textures/earth.svg'],
    [planet(6, 'Water world'), '/textures/water.svg'],
    [planet(7, 'Gas giant with water based life'), '/textures/gas-cool.svg'],
    [planet(8, 'Class II gas giant'), '/textures/gas-cool.svg'],
    [planet(9, 'Class I gas giant'), '/textures/gas.svg'],
    [star(0, 'G'), '/textures/star-photosphere.svg'],
    [star(10, 'H'), null]
  ];
  for (const [body, expected] of entries) {
    const appearance = classifyAppearance(body);
    const material = surfaceMaterialFor(body, appearance);
    assert.equal(material.texturePath, expected, body.name + ' / ' + appearance.preset);
    assert.equal(material.approximate, true, 'M3 does not claim full 212-rule parity');
  }
});

test('missing real-world environment data does not pretend volcanic temperature', () => {
  const unknown = planet(1, 'Rocky body');
  const observed = planet(1, 'Rocky body', { SurfaceTemperature: 850 });
  assert.equal(surfaceMaterialFor(unknown, classifyAppearance(unknown)).assetId, 'rocky-regolith');
  assert.equal(surfaceMaterialFor(observed, classifyAppearance(observed)).assetId, 'rocky-basalt');
});

test('appearance seeds preserve exact 64-bit decimal addresses', () => {
  assert.equal(MATERIAL_CATALOG_VERSION, 'm3-foundation-1');
  const a = appearanceSeed('9007199254740992', 42);
  const b = appearanceSeed('9007199254740993', 42);
  assert.notEqual(a, b);
  assert.equal(a, appearanceSeed('9007199254740992', 42));
  assert.notEqual(a, appearanceSeed('9007199254740992', 43));
  assert.equal(appearanceSeed('18446744073709551615', 3),
    appearanceSeed('18446744073709551615', 3));
  assert.throws(() => appearanceSeed('', 1), RangeError);
  assert.throws(() => appearanceSeed('1e18', 1), RangeError);
  assert.throws(() => appearanceSeed('1', Number.MAX_SAFE_INTEGER + 1), RangeError);
});
