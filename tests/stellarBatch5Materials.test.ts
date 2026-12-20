import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { stellarRecipe, stellarTextureKey } from '../src/domain/stellarAppearance.ts';
import { bakeStellarMap, stellarPixel, stellarSample } from '../src/domain/stellarSurface.ts';
import { stellarActivity, stellarEffectRecipe } from '../src/domain/stellarEffects.ts';
import { COOL_GIANT_FAMILIES, STELLAR_BATCH5_FAMILIES, STELLAR_RENDERED_FAMILIES, STELLAR_EFFECT_PROFILES } from '../src/domain/materialCatalog.ts';
import { configureStellarMaterial, SUPERGIANT_SHADING } from '../src/rendering/stellarMaterial.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const ADDRESS = '18446744073709551615';
const CODES = ['K_OrangeGiant', 'M_RedGiant', 'M_RedSuperGiant'] as const;
const star = (StarType: string, scan: Record<string, unknown> = {}, id = 1): BodyRecord => ({ id, name: 'Synthetic', kind: 'Star', scan: { StarType, ...scan } });
const tones = (map: Uint8Array) => Array.from(map.filter((_, i) => i % 4 === 0)).sort((a, b) => a - b);
const pct = (sorted: number[], p: number) => sorted[Math.floor(sorted.length * p)];
/** Mean absolute neighbour difference: high for fine granulation, low for broad structure. */
const roughness = (map: Uint8Array) => { let d = 0; for (let i = 0; i < map.length - 4; i += 4) d += Math.abs(map[i] - map[i + 4]); return d / (map.length / 4); };
/** Large-scale brightness variation: standard deviation of 16x16-texel block means (256x128 map). */
const broadVariation = (map: Uint8Array) => {
  const means: number[] = [];
  for (let by = 0; by < 8; by++) for (let bx = 0; bx < 16; bx++) {
    let sum = 0;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) sum += map[((by * 16 + y) * 256 + bx * 16 + x) * 4];
    means.push(sum / 256);
  }
  const mu = means.reduce((a, b) => a + b) / means.length;
  return Math.sqrt(means.reduce((a, b) => a + (b - mu) ** 2, 0) / means.length);
};

test('batch 5 extends the rendered catalogue with exactly the three cool-giant literals', () => {
  assert.deepEqual([...STELLAR_BATCH5_FAMILIES], [...CODES]);
  assert.deepEqual([...COOL_GIANT_FAMILIES], [...CODES]);
  assert.equal(STELLAR_RENDERED_FAMILIES.length, 49, '33 after batch 5, plus O and fifteen white dwarfs');
  for (const pending of ['DZ', 'K_OrangeSuperGiant', 'M_Giant']) assert.equal(stellarRecipe(star(pending), ADDRESS), null, pending + ' remains unrendered');
});

test('recipes: exact family, own texture namespace, facts preserved, identity-seeded, temperature-led', () => {
  for (const code of CODES) {
    const source = star(code, { SurfaceTemperature: code[0] === 'K' ? 4300 : 3500, Subclass: 2, Luminosity: code === 'M_RedSuperGiant' ? 'Iab' : 'III',
      Radius: 4.5e11, StellarMass: 15, RotationPeriod: -8.2e8, AxialTilt: 0.3 });
    const before = structuredClone(source);
    const recipe = stellarRecipe(source, ADDRESS)!;
    assert.equal(recipe.family, code); assert.deepEqual(source, before, 'scan untouched');
    assert.equal(stellarRecipe(star(code.toUpperCase()), ADDRESS)!.family, code, 'case-insensitive whole literal');
    assert.equal(recipe.brownDwarf || recipe.youngStar || recipe.blackHole || recipe.enhanced, false);
    assert.equal(recipe.facts.spectralDesignation, null);
    assert.equal(recipe.facts.rotationPeriodSec, -8.2e8, 'signed rotation preserved');
    assert.equal(recipe.facts.radiusMetres, 4.5e11, 'extreme radius preserved'); assert.equal(recipe.facts.massSolar, 15);
    assert.equal(stellarTextureKey(recipe), 'cool-giant-2:' + code + ':' + recipe.variant);
    assert.notEqual(stellarTextureKey(recipe), stellarTextureKey({ family: code[0] as never, variant: recipe.variant }), 'not a dwarf map');
    assert.notEqual(recipe.seed, stellarRecipe(source, '18446744073709551614')!.seed, 'adjacent 64-bit address');
    assert.deepEqual(recipe, stellarRecipe(source, ADDRESS), 'deterministic');
    assert.equal(stellarEffectRecipe(recipe).loops, 0, 'no prominences or loop arcades');
    const bare = stellarRecipe(star(code), ADDRESS)!;
    assert.equal(bare.facts.temperatureK, null); assert.equal(bare.facts.radiusMetres, null); assert.equal(bare.facts.massSolar, null);
    assert.equal(bare.displayEmission, 1, 'no invented thermal scale'); assert.ok(Number.isFinite(bare.color));
    assert.equal(stellarRecipe(star(code), '')!.seed, 0, 'missing identity: one neutral illustration');
  }
  // Recorded temperature leads colour (an atypical value is not overwritten).
  const warm = stellarRecipe(star('M_RedSuperGiant', { SurfaceTemperature: 4500 }), ADDRESS)!.color;
  const cool = stellarRecipe(star('M_RedSuperGiant', { SurfaceTemperature: 3200 }), ADDRESS)!.color;
  assert.ok(((warm >> 8) & 255) > ((cool >> 8) & 255), 'warmer recorded T is less red');
  const k = stellarRecipe(star('K_OrangeGiant', { SurfaceTemperature: 4300 }), ADDRESS)!.color;
  const m = stellarRecipe(star('M_RedGiant', { SurfaceTemperature: 3500 }), ADDRESS)!.color;
  const rsg = stellarRecipe(star('M_RedSuperGiant', { SurfaceTemperature: 3500 }), ADDRESS)!.color;
  assert.ok(((k >> 8) & 255) > ((m >> 8) & 255), 'K giant golden-orange, M giant redder');
  // Colour follows the recorded temperature, so an
  // equal recorded T gives an equal colour whatever the class (formerly: RSG deeper crimson).
  assert.equal(rsg, m, 'equal recorded temperature, equal colour');
});

test('photospheres: seamless, deterministic, opaque, variant- and code-distinct', () => {
  for (const code of CODES) for (let variant = 0; variant < 3; variant++) {
    for (const v of [0, 0.25, 0.5, 0.83, 1]) assert.equal(stellarPixel(code, variant, 0, v), stellarPixel(code, variant, 1, v), code + ' seam');
    for (const v of [0, 1]) assert.deepEqual(stellarSample(code, variant, 0.37, v), stellarSample(code, variant, 0, v), code + ' pole');
  }
  const maps = Object.fromEntries(CODES.map(code => [code, bakeStellarMap(code, 0, 128, 64)]));
  for (const code of CODES) {
    assert.deepEqual(maps[code], bakeStellarMap(code, 0, 128, 64));
    assert.notDeepEqual(maps[code], bakeStellarMap(code, 1, 128, 64));
    assert.ok(maps[code].every((value, i) => i % 4 !== 3 || value === 255), 'opaque');
  }
  for (let i = 0; i < CODES.length; i++) for (let j = i + 1; j < CODES.length; j++) assert.notDeepEqual(maps[CODES[i]], maps[CODES[j]]);
});

test('dwarf / giant / supergiant are structurally distinct, not recoloured or enlarged textures', () => {
  const map = (code: string) => bakeStellarMap(code as never, 0, 256, 128);
  const kg = map('K_OrangeGiant'), mg = map('M_RedGiant'), rsg = map('M_RedSuperGiant');
  // Cell scale: dwarf granulation >> K giant cells >> M giant islands >> supergiant structures.
  assert.ok(roughness(kg) < roughness(map('K')) * 0.5, 'K giant cells far larger than K dwarf granulation');
  assert.ok(roughness(mg) < roughness(map('M')) * 0.2, 'M giant islands far larger than M dwarf granulation');
  assert.ok(roughness(mg) < roughness(kg) * 0.5, 'M giant coarser than K giant');
  assert.ok(roughness(rsg) < roughness(mg), 'red supergiant coarsest');
  // Broad brightness differences grow from K giant to red supergiant (spanning much of the disc).
  assert.ok(broadVariation(kg) > broadVariation(map('K')), 'K giant more coherent than K dwarf');
  assert.ok(broadVariation(mg) > broadVariation(kg) * 1.5);
  assert.ok(broadVariation(rsg) > broadVariation(mg) * 1.5, 'enormous asymmetric structures');
  // M giant is not an S-type or Carbon star: softer (no lanes) and without their deep molecular/smog absorbers.
  for (const other of ['MS', 'S', 'C', 'CN']) {
    const o = map(other);
    assert.ok(roughness(mg) < roughness(o) * 0.8, 'M giant softer than ' + other);
    assert.ok(pct(tones(mg), 0.01) > pct(tones(o), 0.01) + 20, 'M giant lacks ' + other + ' absorber tail');
  }
});

test('evolved shading branch: cool giants use kind 3 with reddening limbs; other families unchanged', () => {
  const compile = (code: string) => {
    const material = new THREE.MeshBasicMaterial();
    configureStellarMaterial(material, stellarRecipe(star(code, { SurfaceTemperature: 3600 }), ADDRESS)!);
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <opaque_fragment>' };
    material.onBeforeCompile(shader as never, null as never);
    return { material, shader };
  };
  for (const code of CODES) {
    const { material, shader } = compile(code);
    assert.equal(shader.uniforms.stellarKind.value, 3);
    assert.deepEqual((shader.uniforms.supergiantShape.value as THREE.Vector4).toArray(), [...SUPERGIANT_SHADING[code]!.shape]);
    const tint = SUPERGIANT_SHADING[code]!.limbTint;
    assert.ok(tint[0] >= tint[1] && tint[1] > tint[2], code + ' limb reddens');
    assert.equal(material.transparent, false); assert.equal(material.depthWrite, true); assert.equal(material.toneMapped, false);
  }
  for (const code of ['MS', 'S', 'C', 'CN']) assert.equal(compile(code).shader.uniforms.stellarKind.value, 0, code);
  // M5 Package D: K/M/G dwarfs use the main-sequence branch, not kind 3.
  for (const code of ['K', 'M', 'G']) assert.equal(compile(code).shader.uniforms.stellarKind.value, 4, code);
  assert.equal(compile('A_BlueWhiteSuperGiant').shader.uniforms.stellarKind.value, 3);
});

test('slow illustrative surface evolution: own cadence, independent of rotation; others unchanged', () => {
  const t0 = Date.UTC(2026, 10, 18), hour = 3600000;
  const cadence = CODES.map(code => STELLAR_EFFECT_PROFILES[code].cadence!);
  assert.ok(cadence[0] > 1 && cadence[1] > cadence[0] && cadence[2] > cadence[1], 'K < M giant < red supergiant');
  for (const family of ['G', 'K', 'M', 'MS', 'WN', 'A_BlueWhiteSuperGiant'] as const) assert.equal(STELLAR_EFFECT_PROFILES[family].cadence, undefined, family + ' keeps the default');
  // Default cadence reproduces the previous function exactly.
  for (const seed of [0, 17, 99991]) assert.deepEqual(stellarActivity(seed, t0, 1), stellarActivity(seed, t0, 1, 1));
  // Over six hours a dwarf's phase moves far more than a red supergiant's.
  const move = (c: number) => { const a = stellarActivity(7, t0, 1, c).phase, b = stellarActivity(7, t0 + 6 * hour, 1, c).phase; return Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a))); };
  assert.ok(move(cadence[2]) < move(1) * 0.05);
  // Pause/seek reproducible; extreme warp settles.
  assert.deepEqual(stellarActivity(7, t0 + 5e9, 0, cadence[2]), stellarActivity(7, t0 + 5e9, 0, cadence[2]));
  assert.equal(stellarActivity(7, t0, 100000, cadence[2]).strength, 0);
});
