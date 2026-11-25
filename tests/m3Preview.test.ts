import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAppearance } from '../src/domain/appearance.ts';
import type { BodyRecord } from '../src/domain/types.ts';
import {
  ALL_M3_PREVIEW_VARIANTS, M3_PREVIEW_CATALOG, M3_PREVIEW_ROOT,
  M3_PREVIEW_VARIANTS, hasCompleteM3PreviewManifest,
  reviewMaterialId, reviewMaterialPaths
} from '../src/domain/m3Preview.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';

const ADDRESS = '9007199254741999';
const planet = (id: number, klass: string): BodyRecord => ({
  id, kind: 'Planet', name: 'test ' + id, scan: { PlanetClass: klass }
});

test('M3 v03 preview contains exactly ten unique approved 2K materials', () => {
  assert.equal(ALL_M3_PREVIEW_VARIANTS.length, 10);
  assert.equal(new Set(ALL_M3_PREVIEW_VARIANTS).size, 10);
  assert.ok(ALL_M3_PREVIEW_VARIANTS.includes('icy_pale_quixel_v03'));
  assert.ok(!ALL_M3_PREVIEW_VARIANTS.includes('icy_pale_quixel_v01'));
  assert.ok(!ALL_M3_PREVIEW_VARIANTS.includes('icy_pale_quixel_v02'));
  assert.equal(M3_PREVIEW_ROOT, '/textures/m3-preview/');
});

test('stable exact-decimal address/BodyID selection handles each terrestrial type', () => {
  for (const [klass, expected] of [
    ['High metal content body', M3_PREVIEW_VARIANTS.hmc],
    ['Rocky body', M3_PREVIEW_VARIANTS.rocky],
    ['Icy body', M3_PREVIEW_VARIANTS.icy],
    ['Rocky ice body', M3_PREVIEW_VARIANTS.rockyIce],
    ['Metal rich body', M3_PREVIEW_VARIANTS.metalRich]
  ] as const) {
    const body = planet(7, klass);
    const id = reviewMaterialId(body, ADDRESS);
    const expectedIds: readonly string[] = expected;
    assert.ok(id !== null && expectedIds.includes(id), klass);
    assert.equal(id, reviewMaterialId(body, ADDRESS), klass);
    assert.ok(reviewMaterialPaths(id!).albedo.endsWith('_2k_albedo.png'));
  }
  const rockyIce = planet(7, 'Rocky ice body');
  assert.equal(reviewMaterialId(rockyIce, ADDRESS),
               'rocky_ice_fractured_quixel_v01');
  assert.notEqual(reviewMaterialId(planet(7, 'High metal content body'), ADDRESS),
                  reviewMaterialId(planet(7, 'Rocky body'), ADDRESS));
  assert.equal(reviewMaterialId(planet(8, 'Water world'), ADDRESS), null);
  assert.equal(reviewMaterialId(planet(8, 'Icy body'), 'not-decimal'), null);
  assert.equal(reviewMaterialId({ id: 0, kind: 'Star', name: 'Sun',
    scan: { StarType: 'G' } }, ADDRESS), null);
});

test('both viewers share opt-in albedo, normal, roughness and legacy fallback', () => {
  const body = planet(11, 'Icy body');
  const appearance = classifyAppearance(body);
  const original = surfaceRecipe(body, appearance, ADDRESS, 'original');
  assert.equal(original.texturePath, '/textures/ice.svg');
  assert.equal(original.normalTexturePath, null);
  assert.equal(original.roughnessTexturePath, null);
  const preview = surfaceRecipe(body, appearance, ADDRESS, 'm3-preview');
  assert.ok(preview.reviewMaterialId);
  assert.equal(preview.texturePath,
               M3_PREVIEW_ROOT + preview.reviewMaterialId + '_2k_albedo.png');
  assert.equal(preview.normalTexturePath,
               M3_PREVIEW_ROOT + preview.reviewMaterialId + '_2k_normal.png');
  assert.equal(preview.roughnessTexturePath,
               M3_PREVIEW_ROOT + preview.reviewMaterialId + '_2k_roughness.png');
  assert.equal(preview.roughness, 1);
  assert.equal(preview.fallbackTexturePath, '/textures/ice.svg');
});

test('M3 preview does not change gas, ocean, earth or stellar materials', () => {
  const records = [
    planet(12, 'Class III gas giant'),
    planet(13, 'Water world'),
    planet(14, 'Earthlike body'),
    { id: 0, kind: 'Star' as const, name: 'Sun', scan: { StarType: 'G' } }
  ];
  for (const body of records) {
    const appearance = classifyAppearance(body);
    const original = surfaceRecipe(body, appearance, ADDRESS);
    const preview = surfaceRecipe(body, appearance, ADDRESS, 'm3-preview');
    assert.equal(preview.texturePath, original.texturePath);
    assert.equal(preview.normalTexturePath, null);
    assert.equal(preview.roughnessTexturePath, null);
  }
});

test('preview is only offered with a complete v03 install marker', () => {
  const valid = { catalog: M3_PREVIEW_CATALOG,
                  installedProfiles: [...ALL_M3_PREVIEW_VARIANTS] };
  assert.equal(hasCompleteM3PreviewManifest(valid), true);
  assert.equal(hasCompleteM3PreviewManifest(null), false);
  assert.equal(hasCompleteM3PreviewManifest({ ...valid,
    catalog: 'wrong' }), false);
  assert.equal(hasCompleteM3PreviewManifest({ ...valid,
    installedProfiles: ALL_M3_PREVIEW_VARIANTS.slice(0, -1) }), false);
  assert.equal(hasCompleteM3PreviewManifest({ ...valid,
    installedProfiles: [...ALL_M3_PREVIEW_VARIANTS.slice(0, -1),
                        ALL_M3_PREVIEW_VARIANTS[0]] }), false);
  assert.throws(() => reviewMaterialPaths('unapproved-material'), /Unknown/);
});
