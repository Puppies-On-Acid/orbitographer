import test from 'node:test';
import { WHITE_DWARF_DISPLAY_GAIN } from '../src/domain/stellarAppearance.ts';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { stellarRecipe, stellarTextureKey } from '../src/domain/stellarAppearance.ts';
import { bakeStellarMap, stellarPixel, stellarSample } from '../src/domain/stellarSurface.ts';
import { stellarEffectRecipe, whiteDwarfPulsation } from '../src/domain/stellarEffects.ts';
import { STELLAR_BATCH6_FAMILIES, STELLAR_RENDERED_FAMILIES, WHITE_DWARF_FAMILIES } from '../src/domain/materialCatalog.ts';
import { WHITE_DWARF_CODES } from '../src/domain/whiteDwarfs.ts';
import { configureStellarMaterial, SUPERGIANT_SHADING } from '../src/rendering/stellarMaterial.ts';
import { nearestTinyBodyPick, TINY_BODY_PICK_PIXELS } from '../src/domain/cameraInteraction.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const ADDRESS = '18446744073709551615';
const CODES = ['O', ...WHITE_DWARF_CODES] as const;
const VARIABLE = ['DAV', 'DBV', 'DOV', 'DCV'];
const star = (StarType: string, scan: Record<string, unknown> = {}, id = 1): BodyRecord => ({ id, name: 'Synthetic', kind: 'Star', scan: { StarType, ...scan } });
const tones = (map: Uint8Array) => Array.from(map.filter((_, i) => i % 4 === 0)).sort((a, b) => a - b);
const pct = (sorted: number[], p: number) => sorted[Math.floor(sorted.length * p)];
const spread = (map: Uint8Array) => { const t = tones(map); return pct(t, 0.95) - pct(t, 0.05); };
const roughness = (map: Uint8Array) => { let d = 0; for (let i = 0; i < map.length - 4; i += 4) d += Math.abs(map[i] - map[i + 4]); return d / (map.length / 4); };
const correlation = (a: Uint8Array, b: Uint8Array) => {
  const x = Array.from(a.filter((_, i) => i % 4 === 0)), y = Array.from(b.filter((_, i) => i % 4 === 0));
  const mx = x.reduce((s, v) => s + v) / x.length, my = y.reduce((s, v) => s + v) / y.length;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < x.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxy / Math.sqrt(sxx * syy);
};

test('batch 6 brings the catalogue to 49 exact literals: O plus the fifteen white dwarfs', () => {
  assert.deepEqual([...STELLAR_BATCH6_FAMILIES], [...CODES]);
  assert.deepEqual([...WHITE_DWARF_FAMILIES], [...WHITE_DWARF_CODES]);
  assert.equal(STELLAR_RENDERED_FAMILIES.length, 49);
  assert.equal(new Set(STELLAR_RENDERED_FAMILIES).size, 49, 'no duplicate literal');
  for (const pending of ['DZ', 'DBA', 'DQV', 'O_SuperGiant', 'X']) assert.equal(stellarRecipe(star(pending), ADDRESS), null, pending + ' stays unrendered');
});

test('recipes: exact family, own namespaces, facts preserved, identity-seeded, temperature-led', () => {
  for (const code of CODES) {
    const source = star(code, { SurfaceTemperature: code === 'O' ? 41000 : 24000, Subclass: 5, Luminosity: code === 'O' ? 'V' : 'VII',
      Radius: code === 'O' ? 6.9e9 : 5.6e6, StellarMass: code === 'O' ? 38 : 0.62, RotationPeriod: -1800, AxialTilt: 0.3 });
    const before = structuredClone(source);
    const recipe = stellarRecipe(source, ADDRESS)!;
    assert.equal(recipe.family, code); assert.deepEqual(source, before, 'scan untouched');
    assert.equal(stellarRecipe(star(code.toLowerCase()), ADDRESS)!.family, code, 'case-insensitive whole literal');
    assert.equal(recipe.facts.rotationPeriodSec, -1800, 'signed rotation preserved');
    assert.equal(recipe.facts.radiusMetres, code === 'O' ? 6.9e9 : 5.6e6, 'physical radius preserved');
    assert.equal(stellarTextureKey(recipe), (code === 'O' ? 'o-star-1:' : 'white-dwarf-1:') + code + ':' + recipe.variant);
    assert.deepEqual(recipe, stellarRecipe(source, ADDRESS), 'deterministic');
    assert.notEqual(recipe.seed, stellarRecipe(source, '18446744073709551614')!.seed, 'adjacent 64-bit address');
    const effects = stellarEffectRecipe(recipe);
    assert.equal(effects.loops, 0, 'no magnetic loops or prominences');
    if (code !== 'O') { assert.equal(effects.chroma, 0); assert.equal(effects.corona, 0); assert.equal(effects.activity, 0); }
    assert.equal(recipe.environment || recipe.variability, false, 'optional effects default OFF');
    const bare = stellarRecipe(star(code), ADDRESS)!;
    assert.equal(bare.facts.temperatureK, null); assert.equal(bare.displayEmission, (WHITE_DWARF_CODES as readonly string[]).includes(code) ? WHITE_DWARF_DISPLAY_GAIN : 1, 'no invented thermal scale (item 17: WD class display gain only)');
  }
  // DO is never ordinary-O art.
  assert.notEqual(stellarTextureKey(stellarRecipe(star('DO'), ADDRESS)!).split(':')[0], 'o-star-1');
  // White-dwarf colour is led by the recorded temperature, across the full range.
  const wd = (code: string, T: number) => stellarRecipe(star(code, { SurfaceTemperature: T }), ADDRESS)!.color;
  const blueness = (c: number) => (c & 255) - ((c >> 16) & 255);
  assert.ok(blueness(wd('DA', 40000)) > blueness(wd('DA', 12000)) && blueness(wd('DA', 12000)) > blueness(wd('DA', 4500)), 'hotter is bluer');
  assert.ok(blueness(wd('DC', 4500)) < 0, 'a cool white dwarf is warm-tinted, not electric blue');
  // Same temperature, different hydrogen/helium/featureless suffix: nearly the same colour (valid).
  for (const [a, b] of [['DA', 'DB'], ['DA', 'DC'], ['DB', 'DC']]) {
    const ca = wd(a, 16000), cb = wd(b, 16000);
    for (const shift of [16, 8, 0]) assert.ok(Math.abs(((ca >> shift) & 255) - ((cb >> shift) & 255)) <= 8, `${a}/${b} similar at equal T`);
  }
  // Extremes stay finite.
  for (const T of [1, 4000, 200000, 1e7]) assert.ok(Number.isFinite(wd('DOV', T)) && Number.isFinite(stellarRecipe(star('O', { SurfaceTemperature: T }), ADDRESS)!.displayEmission));
});

test('photospheres: seamless, deterministic, opaque; O and white dwarfs are independent original maps', () => {
  for (const code of ['O', 'DA', 'DQ', 'DOV'] as const) for (let variant = 0; variant < 3; variant++) {
    for (const v of [0, 0.25, 0.5, 0.83, 1]) assert.equal(stellarPixel(code, variant, 0, v), stellarPixel(code, variant, 1, v), code + ' seam');
    for (const v of [0, 1]) assert.deepEqual(stellarSample(code, variant, 0.37, v), stellarSample(code, variant, 0, v), code + ' pole');
  }
  const map = (code: string) => bakeStellarMap(code as never, 0, 256, 128);
  const maps = Object.fromEntries(CODES.map(code => [code, map(code)]));
  for (const code of CODES) {
    assert.deepEqual(maps[code], map(code));
    assert.notDeepEqual(maps[code], bakeStellarMap(code, 1, 256, 128));
    assert.ok(maps[code].every((value, i) => i % 4 !== 3 || value === 255), 'opaque');
  }
  for (let i = 0; i < CODES.length; i++) for (let j = i + 1; j < CODES.length; j++) assert.notDeepEqual(maps[CODES[i]], maps[CODES[j]], CODES[i] + '/' + CODES[j]);
  // O: hot radiative surface, not dwarf granulation (M5 Package D: the B
  // dwarf is itself radiative, so compare with convective G granulation and
  // require independence from the B dwarf), not the B-supergiant patches,
  // not a Wolf-Rayet wind base.
  assert.ok(roughness(maps.O) < roughness(map('G')) * 0.2, 'O is not dwarf granulation');
  assert.equal(spread(map('B')), 0, 'the B dwarf carries no granulation field at all');
  assert.ok(roughness(maps.O) < roughness(map('WN')) * 0.5, 'O is not a WR clump field');
  assert.ok(roughness(maps.O) > roughness(map('B_BlueWhiteSuperGiant')) * 1.2, 'O carries finer flecks than the B supergiant');
  assert.ok(Math.abs(correlation(maps.O, map('B_BlueWhiteSuperGiant'))) < 0.3, 'O pattern independent of the B supergiant');
  assert.ok(pct(tones(maps.O), 0.01) > 255 * 0.42, 'no sunspot-dark patches');
  // White dwarfs: very smooth; DQ is not a Carbon giant; DA/DB/DC comparable.
  for (const code of WHITE_DWARF_CODES) {
    assert.ok(roughness(maps[code]) < 1.6, code + ' smooth'); assert.ok(spread(maps[code]) < 16, code + ' subdued');
  }
  assert.ok(pct(tones(maps.DQ), 0.01) > pct(tones(map('C')), 0.01) + 80, 'DQ has no carbon-giant smog');
  for (const [a, b] of [['DA', 'DB'], ['DA', 'DC']]) assert.ok(Math.abs(pct(tones(maps[a]), 0.5) - pct(tones(maps[b]), 0.5)) <= 4);
});

test('shading: O and white dwarfs on the table-driven branch; zero pulse elsewhere; V-class variation', () => {
  const compile = (code: string, compact = false, T = 20000) => {
    const material = new THREE.MeshBasicMaterial();
    const update = configureStellarMaterial(material, stellarRecipe(star(code, { SurfaceTemperature: T }), ADDRESS, false, false, false, compact)!);
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <opaque_fragment>' };
    material.onBeforeCompile(shader as never, null as never);
    return { material, shader, update };
  };
  for (const code of CODES) {
    const { material, shader } = compile(code);
    assert.equal(shader.uniforms.stellarKind.value, 3);
    assert.deepEqual((shader.uniforms.supergiantShape.value as THREE.Vector4).toArray(), [...SUPERGIANT_SHADING[code]!.shape]);
    assert.equal(material.transparent, false); assert.equal(material.depthWrite, true);
  }
  // White dwarfs: crisp, thin-atmosphere limb (almost no veil); O: soft, bluish limb.
  assert.ok(SUPERGIANT_SHADING.DA!.shape[0] < 0.2 && SUPERGIANT_SHADING.O!.shape[0] > 0.3);
  assert.ok(SUPERGIANT_SHADING.O!.limbTint[2] > SUPERGIANT_SHADING.O!.limbTint[0]);
  const t = Date.UTC(2026, 10, 18, 3);
  for (const code of [...WHITE_DWARF_CODES, 'O', 'B', 'G', 'N']) {
    // V-class variability is now the shared spherical-harmonic mode field (minutes-scale,
    // few-percent illustrative amplitudes), still only with Hot & compact stars on.
    const on = compile(code, true);
    on.update(t, 1);
    const pulse = on.shader.uniforms.stellarPulse.value as THREE.Vector3;
    assert.equal(pulse.x, 0, code + ' former two-mode wave retired');
    const modes = on.update.activity?.modeCount ?? 0;
    const wd = (WHITE_DWARF_CODES as readonly string[]).includes(code);
    if (VARIABLE.includes(code)) {
      assert.ok(modes > 0, code + ' subtle illustrative variation');
      for (let i = 0; i < modes; i++) assert.ok(on.update.activity!.modes[i * 4 + 2] > 0 && on.update.activity!.modes[i * 4 + 2] <= 0.3, code + ' bounded amplitude (item 17: realistic 1-30 %)');
    } else if (wd) assert.equal(modes, 0, code + ' never varies');
    const off = compile(code, false); off.update(t, 1);
    if (wd) assert.equal(off.update.activity?.modeCount ?? 0, 0, code + ' variation OFF by default');
  }
});

test('white-dwarf variation: deterministic, seekable, warp-bounded, independent of rotation', () => {
  const t0 = Date.UTC(2026, 10, 18);
  const a = whiteDwarfPulsation(77, t0 + 12345, 1);
  assert.deepEqual(a, whiteDwarfPulsation(77, t0 + 12345, 1), 'exact on seek/reset');
  assert.deepEqual(whiteDwarfPulsation(77, t0, 0), whiteDwarfPulsation(77, t0, 0), 'pause holds');
  assert.ok(a.firstSeconds >= 300 && a.firstSeconds <= 900 && a.secondSeconds > a.firstSeconds, 'schematic minutes-scale cadence');
  assert.equal(whiteDwarfPulsation(77, t0, 1000).amplitude, 0, 'fades out by 1000x');
  assert.equal(whiteDwarfPulsation(77, t0, 100000).amplitude, 0, 'extreme warp: no flicker');
  assert.ok(whiteDwarfPulsation(77, t0, 100).amplitude > 0.03);
  assert.notEqual(whiteDwarfPulsation(77, t0, 1).phase1, whiteDwarfPulsation(77, t0 + 60000, 1).phase1, 'evolves in time');
  // The model has no rotation input at all: same identity + time = same variation.
  const r1 = stellarRecipe(star('DAV', { RotationPeriod: 600 }), ADDRESS, false, false, false, true)!;
  const r2 = stellarRecipe(star('DAV', { RotationPeriod: -86400 }), ADDRESS, false, false, false, true)!;
  assert.equal(r1.seed, r2.seed);
  assert.deepEqual(whiteDwarfPulsation(r1.seed, t0, 1), whiteDwarfPulsation(r2.seed, t0, 1));
});

test('tiny-body selection: screen tolerance without enlarging geometry; large bodies keep exact picking', () => {
  const bodies = [{ id: 1, x: 100, y: 100, radiusPx: 0.3 }, { id: 2, x: 300, y: 100, radiusPx: 40 }, { id: 3, x: 108, y: 100, radiusPx: 0.5 }];
  assert.equal(nearestTinyBodyPick(bodies, 103, 101), 1, 'nearest tiny body within tolerance');
  assert.equal(nearestTinyBodyPick(bodies, 107, 100), 3);
  assert.equal(nearestTinyBodyPick(bodies, 100 + TINY_BODY_PICK_PIXELS + 2, 140), null, 'outside tolerance: nothing');
  assert.equal(nearestTinyBodyPick(bodies, 300, 100), null, 'a large body is never picked by tolerance (its mesh ray decides)');
  assert.equal(nearestTinyBodyPick([{ id: 9, x: NaN, y: 0, radiusPx: 0 }], 0, 0), null);
});
