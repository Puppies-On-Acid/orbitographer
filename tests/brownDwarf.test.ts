import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { stellarRecipe, stellarTextureKey, brownVisibleEmission } from '../src/domain/stellarAppearance.ts';
import { bakeStellarMap, stellarSample } from '../src/domain/stellarSurface.ts';
import { configureStellarMaterial, createStellarEffects } from '../src/rendering/stellarMaterial.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const body = (family: string, temperature: unknown = 1273): BodyRecord => ({
  id: 0, name: 'Synthetic test', kind: 'Star',
  scan: { StarType: family, SurfaceTemperature: temperature, Subclass: 0, Luminosity: 'V' }
});
const families = ['L', 'T', 'Y'] as const;
test('L/T/Y retain exact journal identity, unusual temperatures and unknown measurements', () => {
  for (const [i, family] of families.entries()) {
    const source = body(family, [1974, 1273, 632][i]), before = structuredClone(source);
    const recipe = stellarRecipe(source, '18446744073709551615')!;
    assert.equal(recipe.family, family);
    assert.equal(recipe.facts.temperatureK, source.scan.SurfaceTemperature);
    assert.equal(recipe.facts.spectralDesignation, null);
    assert.equal(recipe.facts.rotationPeriodSec, null);
    assert.equal(recipe.facts.radiusMetres, null);
    assert.deepEqual(source, before);
    assert.notEqual(recipe.seed, stellarRecipe(source, '18446744073709551614')!.seed);
  }
  // TTS is a T Tauri star, never the T brown dwarf; AeBe is not an A star.
  assert.equal(stellarRecipe(body('TTS'), '42')!.family, 'TTS');
  // Only a RECORDED L/T/Y-like temperature selects the ultracool rendering regime;
  // the journal classification stays exactly TTS.
  assert.equal(stellarRecipe(body('TTS', 4300), '42')!.brownDwarf, false);
  const cold = stellarRecipe(body('TTS', 1500), '42')!;
  assert.equal(cold.family, 'TTS'); assert.equal(cold.brownDwarf, true); assert.equal(cold.bakeFamily, 'L');
  assert.equal(stellarRecipe(body('TTS', 900), '42')!.bakeFamily, 'T');
  assert.equal(stellarRecipe(body('AeBe'), '42')!.family, 'AeBe');
  for (const family of ['L0V', 'Y0V', 'T_massive', 'WR', 'SC', 'TT', 'AE']) assert.equal(stellarRecipe(body(family), '42'), null);
});
test('visible thermal tail is dim, monotonic and bounded; unknown temperature is not invented', () => {
  assert.ok(brownVisibleEmission(1974) > brownVisibleEmission(1273));
  assert.ok(brownVisibleEmission(1273) > brownVisibleEmission(632));
  assert.ok(brownVisibleEmission(632) < 1e-10);
  for (const t of [null, NaN, Infinity, -1, 0]) assert.equal(brownVisibleEmission(t), 0);
  for (const t of [1, 632, 1273, 1974, 5000, 1e20]) assert.ok(brownVisibleEmission(t) <= .2);
  for (const invalid of [undefined, null, '1273', NaN, -1]) assert.equal(stellarRecipe({ ...body('T'), scan: { StarType: 'T', SurfaceTemperature: invalid } }, '42')!.facts.temperatureK, null);
});
test('enhanced exposure is explicit, shares original map and leaves accepted hot-star output unchanged', () => {
  for (const family of families) {
    const a = stellarRecipe(body(family), '42')!, b = stellarRecipe(body(family), '42', true)!;
    assert.equal(a.enhanced, false); assert.equal(b.enhanced, true);
    assert.ok(b.displayEmission > a.displayEmission);
    assert.equal(a.seed, b.seed); assert.equal(stellarTextureKey(a), stellarTextureKey(b));
    assert.ok(stellarTextureKey(a).startsWith('brown-dwarf-4:'));
  }
  for (const family of ['B','A','F','G','K','M','N']) assert.deepEqual(stellarRecipe(body(family), '42'), stellarRecipe(body(family), '42', true));
});

test('normal exposure retains restrained internal glow without inventing journal measurements', () => {
  const normal = families.map((family, i) => stellarRecipe(body(family, [1974,1273,632][i]), '42')!);
  assert.ok(normal[0].displayEmission > normal[1].displayEmission);
  assert.ok(normal[1].displayEmission > normal[2].displayEmission);
  for (const recipe of normal) assert.ok(recipe.displayEmission >= .012 && recipe.displayEmission <= .04);
  for (const family of families) {
    const recipe = stellarRecipe(body(family, null), '42')!;
    assert.equal(recipe.facts.temperatureK, null);
    assert.ok(recipe.displayEmission >= .012);
    assert.equal(brownVisibleEmission(null), 0);
  }
});
test('all nine brown cloud maps are deterministic, distinct and seamless in every packed channel', () => {
  const maps = new Set<string>();
  for (const family of families) for (let variant = 0; variant < 3; variant++) {
    const map = bakeStellarMap(family, variant, 64, 32);
    assert.deepEqual(map, bakeStellarMap(family, variant, 64, 32));
    maps.add(Buffer.from(map).toString('base64'));
    for (const v of [0,.13,.5,.87,1]) assert.deepEqual(stellarSample(family, variant, 0, v), stellarSample(family, variant, 1, v));
    for (const v of [0,1]) assert.deepEqual(stellarSample(family, variant, .27, v), stellarSample(family, variant, .71, v));
  }
  assert.equal(maps.size, 9);
});
test('brown dwarfs have no unobserved corona/prominences and use matching scene/inspector emission', () => {
  for (const family of families) for (const enhanced of [false,true]) {
    const recipe = stellarRecipe(body(family), '42', enhanced)!;
    const effects = createStellarEffects(recipe);
    let meshes = 0; effects.group.traverse(o => { if (o instanceof THREE.Mesh) meshes++; });
    assert.equal(meshes, 0); effects.dispose(); effects.dispose();
    const emissions = [], lighting: number[][] = [];
    for (const material of [new THREE.MeshBasicMaterial(), new THREE.MeshStandardMaterial()]) {
      const update = configureStellarMaterial(material, recipe);
      const shader = { uniforms: {}, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <opaque_fragment>' } as THREE.WebGLProgramParametersWithUniforms;
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer); update(1700000000000, 1000);
      assert.equal(shader.uniforms.stellarKind.value, 1);
      assert.equal(shader.uniforms.stellarActivity.value, 0);
      assert.equal(material.transparent, false);
      assert.equal(material.depthWrite, true);
      const heat = shader.uniforms.brownHeat.value as THREE.Vector3;
      lighting.push([...heat.toArray(), ...(shader.uniforms.brownScatter.value as THREE.Vector3).toArray(), ...(shader.uniforms.brownEmber.value as THREE.Vector3).toArray()]);
      if (enhanced) assert.deepEqual(heat.toArray(), [1,0,0]);
      else {
        // Third pass D1: T/Y night sides near black (background scale 0.3).
        assert.equal(heat.x, { L: .65, T: .3, Y: .3 }[family], 'cloud background brightness');
        // No ember strands (y) or pockets (z) on brown dwarfs.
        assert.equal(heat.y, 0); assert.equal(heat.z, 0);
        if (family === 'Y') {
          assert.equal(heat.y, 0, 'Y has diffuse warmth only, no strand core');
          assert.deepEqual((shader.uniforms.brownScatter.value as THREE.Vector3).toArray(), [0,0,4]);
        }
      }
      emissions.push(shader.uniforms.stellarEmission.value); material.dispose();
    }
    assert.deepEqual(emissions, [recipe.displayEmission, recipe.displayEmission]);
    assert.deepEqual(lighting[0], lighting[1], 'orrery and inspector share all lighting parameters');
  }
});

test('subsurface heat masks are sparse and feathered, with less active area from L to T to Y', () => {
  const coverage: number[] = [];
  for (const family of families) {
    let active = 0, feathered = 0, count = 0;
    for (let variant = 0; variant < 3; variant++) {
      const pixels = bakeStellarMap(family, variant, 128, 64);
      for (let i = 3; i < pixels.length; i += 4) {
        count++;
        if (pixels[i] > 8) active++;
        if (pixels[i] > 0 && pixels[i] < 128) feathered++;
      }
    }
    assert.ok(active / count > .002 && active / count < .4, family+' must have limited heat areas');
    assert.ok(feathered > active, family+' needs soft low-intensity fringes');
    coverage.push(active / count);
  }
  assert.ok(coverage[0] > coverage[1] && coverage[1] > coverage[2]);
});
