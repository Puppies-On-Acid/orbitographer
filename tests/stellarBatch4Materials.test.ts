import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { stellarRecipe, stellarTextureKey } from '../src/domain/stellarAppearance.ts';
import { bakeStellarMap, stellarPixel, stellarSample } from '../src/domain/stellarSurface.ts';
import { stellarEffectRecipe } from '../src/domain/stellarEffects.ts';
import { STELLAR_BATCH4_FAMILIES, STELLAR_RENDERED_FAMILIES, SUPERGIANT_FAMILIES } from '../src/domain/materialCatalog.ts';
import { configureStellarMaterial, SUPERGIANT_SHADING } from '../src/rendering/stellarMaterial.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const ADDRESS = '18446744073709551615';
const CODES = ['A_BlueWhiteSuperGiant', 'B_BlueWhiteSuperGiant', 'F_WhiteSuperGiant'] as const;
const star = (StarType: string, scan: Record<string, unknown> = {}, id = 1): BodyRecord => ({ id, name: 'Synthetic', kind: 'Star', scan: { StarType, ...scan } });
const tones = (map: Uint8Array) => Array.from(map.filter((_, i) => i % 4 === 0)).sort((a, b) => a - b);
const pct = (sorted: number[], p: number) => sorted[Math.floor(sorted.length * p)];
const spread = (map: Uint8Array) => { const t = tones(map); return pct(t, 0.95) - pct(t, 0.05); };
/** Mean absolute neighbour difference: high for fine granulation, low for broad structure. */
const roughness = (map: Uint8Array) => { let d = 0; for (let i = 0; i < map.length - 4; i += 4) d += Math.abs(map[i] - map[i + 4]); return d / (map.length / 4); };

test('batch 4 extends the rendered catalogue with exactly the three supergiant literals', () => {
  assert.deepEqual([...STELLAR_BATCH4_FAMILIES], [...CODES]);
  assert.deepEqual([...SUPERGIANT_FAMILIES], [...CODES]);
  assert.equal(STELLAR_RENDERED_FAMILIES.length, 49, '30 after batch 4, 33 after batch 5, 49 after batch 6');
  for (const code of CODES) assert.ok((STELLAR_RENDERED_FAMILIES as readonly string[]).includes(code));
  for (const pending of ['DZ', 'O_SuperGiant']) assert.equal(stellarRecipe(star(pending), ADDRESS), null, pending + ' remains unrendered');
});

test('recipes: exact family, own texture namespace, facts preserved, identity-seeded, temperature-led', () => {
  for (const code of CODES) {
    const source = star(code, { SurfaceTemperature: code[0] === 'B' ? 18000 : code[0] === 'A' ? 9000 : 7000, Subclass: 3, Luminosity: 'Ia',
      Radius: 4e10, StellarMass: 14, RotationPeriod: -2.2e6, AxialTilt: 0.3 });
    const before = structuredClone(source);
    const recipe = stellarRecipe(source, ADDRESS)!;
    assert.equal(recipe.family, code); assert.deepEqual(source, before, 'scan untouched');
    assert.equal(stellarRecipe(star(code.toLowerCase()), ADDRESS)!.family, code, 'case-insensitive whole literal');
    assert.equal(recipe.brownDwarf || recipe.youngStar || recipe.blackHole || recipe.enhanced, false);
    assert.equal(recipe.facts.spectralDesignation, null);
    assert.equal(recipe.facts.rotationPeriodSec, -2.2e6, 'signed rotation preserved');
    assert.equal(recipe.facts.radiusMetres, 4e10); assert.equal(recipe.facts.massSolar, 14); assert.equal(recipe.facts.luminosityClass, 'Ia');
    assert.equal(stellarTextureKey(recipe), 'supergiant-1:' + code + ':' + recipe.variant);
    assert.notEqual(stellarTextureKey(recipe), stellarTextureKey({ family: code[0] as never, variant: recipe.variant }), 'not an ordinary-star map');
    assert.notEqual(recipe.seed, stellarRecipe(source, '18446744073709551614')!.seed, 'adjacent 64-bit address');
    assert.deepEqual(recipe, stellarRecipe(source, ADDRESS), 'deterministic');
    assert.equal(stellarEffectRecipe(recipe).loops, 0, 'no compact loop arcade or prominences');
    // Missing temperature: class-only colour, no invented thermal emission scale.
    const bare = stellarRecipe(star(code), ADDRESS)!;
    assert.equal(bare.facts.temperatureK, null); assert.equal(bare.facts.radiusMetres, null); assert.equal(bare.facts.massSolar, null);
    assert.equal(bare.displayEmission, 1); assert.ok(Number.isFinite(bare.color));
    assert.equal(stellarRecipe(star(code), '')!.seed, 0, 'missing identity: one neutral illustration');
  }
  // Recorded temperature leads colour; a label never overrides it.
  const hot = stellarRecipe(star('A_BlueWhiteSuperGiant', { SurfaceTemperature: 11000 }), ADDRESS)!.color;
  const cool = stellarRecipe(star('A_BlueWhiteSuperGiant', { SurfaceTemperature: 7600 }), ADDRESS)!.color;
  assert.ok((hot & 255) - ((hot >> 16) & 255) > (cool & 255) - ((cool >> 16) & 255), 'hotter is bluer');
  const a = stellarRecipe(star('A_BlueWhiteSuperGiant', { SurfaceTemperature: 9000 }), ADDRESS)!.color;
  const f = stellarRecipe(star('F_WhiteSuperGiant', { SurfaceTemperature: 7000 }), ADDRESS)!.color;
  const b = stellarRecipe(star('B_BlueWhiteSuperGiant', { SurfaceTemperature: 20000 }), ADDRESS)!.color;
  assert.ok(((f >> 16) & 255) - (f & 255) > ((a >> 16) & 255) - (a & 255), 'F warmer than A');
  assert.ok((b & 255) - ((b >> 16) & 255) > (a & 255) - ((a >> 16) & 255), 'B bluer than A');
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

test('not recoloured or enlarged dwarfs: independent structure versus A/B/F, WR and S-type', () => {
  const map = (code: string) => bakeStellarMap(code as never, 0, 256, 128);
  const sg = Object.fromEntries(CODES.map(code => [code, map(code)]));
  // Supergiant structure is broad: far smoother texel-to-texel than dwarf
  // granulation. M5 Package D: the B and A dwarfs are radiative (no
  // granulation), so A/B supergiants are compared with convective F/G dwarf
  // granulation, and must not reuse the A/B dwarfs' radiative pattern.
  for (const [code, dwarf] of [['A_BlueWhiteSuperGiant', 'G'], ['B_BlueWhiteSuperGiant', 'G'], ['F_WhiteSuperGiant', 'F']] as const) {
    assert.ok(roughness(sg[code]) < roughness(map(dwarf)) * 0.5, code + ' is not ' + dwarf + ' granulation');
  }
  for (const [code, dwarf] of [['A_BlueWhiteSuperGiant', 'A'], ['B_BlueWhiteSuperGiant', 'B']] as const) {
    const g = (m: Uint8Array) => Array.from(m.filter((_, i) => i % 4 === 1));
    const a = g(sg[code]), b = g(map(dwarf));
    const ma = a.reduce((s, v) => s + v) / a.length, mb = b.reduce((s, v) => s + v) / b.length;
    let sab = 0, saa = 0, sbb = 0;
    for (let i = 0; i < a.length; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
    assert.ok(Math.abs(sab / Math.sqrt(saa * sbb)) < 0.3, code + ' pattern independent of the ' + dwarf + ' dwarf');
  }
  // A and B: restrained, low-contrast radiative surfaces with no dark spot tail.
  for (const code of ['A_BlueWhiteSuperGiant', 'B_BlueWhiteSuperGiant'] as const) {
    const t = tones(sg[code]);
    assert.ok(pct(t, 0.01) > 255 * 0.42, code + ' has no sunspot-dark patches');
    assert.ok(spread(sg[code]) < 255 * 0.3, code + ' low contrast');
  }
  // B differs from the Wolf–Rayet wind base: no fine clumping (much smoother).
  assert.ok(roughness(sg.B_BlueWhiteSuperGiant) < roughness(map('WN')) * 0.5, 'B supergiant is not a WR pseudo-photosphere');
  // F: visible large convection, gentler than S-type giant cells/absorption.
  assert.ok(spread(sg.F_WhiteSuperGiant) > 255 * 0.08, 'F has convective structure');
  assert.ok(pct(tones(sg.F_WhiteSuperGiant), 0.05) > pct(tones(map('S')), 0.05), 'F has no molecular absorption patches');
  assert.ok(spread(sg.F_WhiteSuperGiant) < spread(map('S')), 'F convection subdued relative to S-type giants');
});

test('supergiant shading branch: own kind and parameters; all other families keep their uniforms', () => {
  const compile = (code: string) => {
    const material = new THREE.MeshBasicMaterial();
    configureStellarMaterial(material, stellarRecipe(star(code, { SurfaceTemperature: 9000 }), ADDRESS)!);
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <opaque_fragment>' };
    material.onBeforeCompile(shader as never, null as never);
    return { material, shader };
  };
  for (const code of CODES) {
    const { material, shader } = compile(code);
    assert.equal(shader.uniforms.stellarKind.value, 3);
    assert.deepEqual((shader.uniforms.supergiantShape.value as THREE.Vector4).toArray(), [...SUPERGIANT_SHADING[code]!.shape]);
    assert.match(shader.fragmentShader, /stellarKind == 3/);
    assert.equal(material.transparent, false); assert.equal(material.depthWrite, true); assert.equal(material.toneMapped, false);
  }
  for (const code of ['WN', 'AeBe', 'CN']) assert.equal(compile(code).shader.uniforms.stellarKind.value, 0, code);
  // M5 Package D: B-M main-sequence dwarfs use their own branch.
  for (const code of ['A', 'B', 'F', 'G']) assert.equal(compile(code).shader.uniforms.stellarKind.value, 4, code);
  assert.equal(compile('L').shader.uniforms.stellarKind.value, 1);
  assert.equal(compile('N').shader.uniforms.stellarKind.value, 2);
  // A and B scatter bluer toward the limb, F warmer.
  assert.ok(SUPERGIANT_SHADING.B_BlueWhiteSuperGiant!.limbTint[2] > SUPERGIANT_SHADING.B_BlueWhiteSuperGiant!.limbTint[0]);
  assert.ok(SUPERGIANT_SHADING.F_WhiteSuperGiant!.limbTint[0] > SUPERGIANT_SHADING.F_WhiteSuperGiant!.limbTint[2]);
});
