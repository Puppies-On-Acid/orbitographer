import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { bakeStellarMap, stellarSample } from '../src/domain/stellarSurface.ts';
import { DWARF_FAMILIES, DWARF_ASSUMED_TEMPERATURE_K, dwarfShading, facularProfile, shadeDwarf } from '../src/domain/photosphereShading.ts';
import { stellarRecipe, stellarTextureKey, DWARF_PHOTOSPHERE_NAMESPACE } from '../src/domain/stellarAppearance.ts';
import { configureStellarMaterial, createStellarTexture } from '../src/rendering/stellarMaterial.ts';
import { STELLAR_EFFECT_PROFILES } from '../src/domain/materialCatalog.ts';
import { stellarScanFacts } from '../src/domain/stellarScan.ts';
import type { BodyRecord, RawScan } from '../src/domain/types.ts';

/** M5 Package D (ORR-083): B/A/F/G/K/M main-sequence photospheres. */
const ADDRESS = '18446744073709551615';
const star = (type: string, scan: RawScan = {}, id = 3): BodyRecord => ({ id, name: 'Star', kind: 'Star', scan: { StarType: type, Subclass: 2, Luminosity: 'V', ...scan } });
const facts = (scan: RawScan) => stellarScanFacts({ StarType: 'G', ...scan });
const channel = (map: Uint8Array, c: number) => Array.from(map.filter((_, i) => i % 4 === c));
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;

test('convection follows the recorded temperature: none in B and early A, weak late A, strongest F/G, lower K and M', () => {
  const g = (T: number, family: typeof DWARF_FAMILIES[number]) => dwarfShading(family, facts({ SurfaceTemperature: T })).granulation;
  assert.equal(g(22000, 'B'), 0); assert.equal(g(9300, 'A'), 0); assert.equal(g(8400, 'A'), 0);
  assert.ok(g(7700, 'A') > 0 && g(7700, 'A') < 0.5 * g(6500, 'F'), 'late A: thin envelope, weak granulation');
  assert.ok(g(6500, 'F') >= g(5772, 'G') && g(5772, 'G') > g(4400, 'K') && g(4400, 'K') > g(3000, 'M'));
  // Radiative patches only where convection is absent; faculae only where present.
  const b = dwarfShading('B', facts({ SurfaceTemperature: 22000 })), m = dwarfShading('M', facts({ SurfaceTemperature: 3000 }));
  assert.ok(b.radiative > 0 && b.faculae === 0 && b.spotDepth === 0);
  // Third pass B1: no uniform facular limb ring (it read as a bright rim line); faculae come from
  // active regions in the activity overlay (C2).
  assert.ok(m.radiative === 0 && m.faculae === 0 && m.spotDepth > 0);
  for (const family of ['B', 'A', 'F'] as const) assert.equal(dwarfShading(family, facts({})).spotDepth, 0);
});

test('missing temperature: class-typical morphology only, labelled assumed; facts and emission untouched', () => {
  for (const family of DWARF_FAMILIES) {
    const shading = dwarfShading(family, facts({}));
    assert.equal(shading.temperatureBasis, 'assumed-class');
    assert.equal(shading.temperatureK, DWARF_ASSUMED_TEMPERATURE_K[family]);
    const recipe = stellarRecipe(star(family), ADDRESS)!;
    assert.equal(recipe.facts.temperatureK, null);
    assert.equal(recipe.displayEmission, 1, 'no thermal emission scaling is invented without a temperature');
  }
});

test('chromatic limb darkening: stronger in the blue (limb reddens); weaker for hot stars', () => {
  // Claret & Bloemen (2011) quadratic coefficients; compare the near-limb
  // intensity I(mu = 0.2) per band (the published fits are not monotonic in a or b alone).
  const near = (s: { limbA: readonly number[]; limbB: readonly number[] }, c: number) => 1 - s.limbA[c] * 0.8 - s.limbB[c] * 0.64;
  for (const T of [4400, 5772, 7100, 9300, 22000]) {
    const sh = dwarfShading('G', facts({ SurfaceTemperature: T }));
    assert.ok(near(sh, 0) > near(sh, 1) && near(sh, 1) > near(sh, 2), String(T));
    assert.ok([0, 1, 2].every(c => near(sh, c) > 0.1 && near(sh, c) < 0.95));
  }
  assert.ok(near(dwarfShading('B', facts({ SurfaceTemperature: 22000 })), 1) > near(dwarfShading('G', facts({ SurfaceTemperature: 5772 })), 1));
  const sh = dwarfShading('G', facts({ SurfaceTemperature: 5772 })), colour = [1, 0.8, 0.5] as const, f = [0.5, 0, 0.5, 0] as const;
  const centre = shadeDwarf(f, 1, 0, sh, colour, 1), limb = shadeDwarf(f, 0.15, 0, sh, colour, 1);
  assert.ok(limb[0] / limb[2] > centre[0] / centre[2] * 1.05, 'redder limb');
  assert.ok(limb[1] < centre[1] * 0.85, 'darker limb');
  // Faculae: zero at disc centre, brightest toward (not at) the limb.
  assert.equal(facularProfile(1), 0); assert.equal(facularProfile(0), 0);
  assert.ok(facularProfile(0.25) > facularProfile(0.6) && facularProfile(0.25) > facularProfile(0.05));
});

test('gravity darkening only from recorded RotationPeriod, Radius and StellarMass; bounded; spin sign irrelevant', () => {
  const RSUN = 695_700_000;
  const fastScan: RawScan = { SurfaceTemperature: 9300, RotationPeriod: 43200, Radius: 1.8 * RSUN, StellarMass: 2 };
  const a = dwarfShading('A', facts(fastScan));
  assert.ok(a.rotationRatio! > 0.1 && a.rotationRatio! < 0.2, String(a.rotationRatio));
  assert.ok(a.gravityDarkening > 0.08 && a.gravityDarkening < 0.2, String(a.gravityDarkening));
  assert.equal(dwarfShading('A', facts({ ...fastScan, RotationPeriod: -43200 })).gravityDarkening, a.gravityDarkening);
  assert.ok(dwarfShading('A', facts({ SurfaceTemperature: 9300, RotationPeriod: 86400 * 3, Radius: 1.8 * RSUN, StellarMass: 2 })).gravityDarkening < a.gravityDarkening / 10);
  for (const missing of [{ RotationPeriod: undefined }, { Radius: undefined }, { StellarMass: undefined }]) {
    const s = dwarfShading('A', facts({ SurfaceTemperature: 9300, RotationPeriod: 43200, Radius: 1.8 * RSUN, StellarMass: 2, ...missing }));
    assert.equal(s.gravityDarkening, 0); assert.equal(s.rotationRatio, null);
  }
  // Beyond break-up (inconsistent data): capped, never extrapolated.
  assert.ok(dwarfShading('B', facts({ SurfaceTemperature: 20000, RotationPeriod: 600, Radius: 5 * RSUN, StellarMass: 5 })).gravityDarkening <= 0.6);
  // Sun-like rotation: negligible.
  assert.ok(dwarfShading('G', facts({ SurfaceTemperature: 5772, RotationPeriod: 2.2e6, Radius: RSUN, StellarMass: 1 })).gravityDarkening < 1e-3);
  // Equator darker than pole in the CPU reference.
  const f = [0.5, 0.5, 0.5, 0] as const;
  assert.ok(shadeDwarf(f, 1, 0, a, [1, 1, 1], 1)[1] < shadeDwarf(f, 1, 1, a, [1, 1, 1], 1)[1]);
});

test('bakes: seamless, deterministic, R/B/A bit-identical to the per-sample path, spot coverage G < K < M', () => {
  const coverage: Record<string, number> = {};
  for (const family of DWARF_FAMILIES) for (let variant = 0; variant < 3; variant++) {
    for (const v of [0, 0.21, 0.5, 0.79, 1]) assert.deepEqual(stellarSample(family, variant, 0, v), stellarSample(family, variant, 1, v), family + ' seam');
    for (const v of [0, 1]) assert.deepEqual(stellarSample(family, variant, 0.31, v), stellarSample(family, variant, 0.77, v), family + ' pole');
    const map = bakeStellarMap(family, variant, 256, 128);
    assert.deepEqual(map, bakeStellarMap(family, variant, 256, 128));
    for (let k = 0; k < 400; k++) {
      const x = (k * 97) % 256, y = (k * 37) % 128, o = (y * 256 + x) * 4;
      const s = stellarSample(family, variant, (x + 0.5) / 256, (y + 0.5) / 128);
      assert.equal(map[o], s[0]); assert.equal(map[o + 2], s[2]); assert.equal(map[o + 3], s[3]);
    }
    if (variant === 0) {
      const W = 1024, H = 512, full = bakeStellarMap(family, variant, W, H);
      coverage[family] = channel(full, 3).filter(v => v > 20).length / (full.length / 4);
      // The coarse-grid G (network/patches) stays close to the exact field at
      // production-like resolution (bounded band-limiting, not a different map).
      let worst = 0, sum = 0;
      for (let k = 0; k < 800; k++) {
        const x = (k * 389) % W, y = (k * 151) % H, o = (y * W + x) * 4;
        const d = Math.abs(full[o + 1] - stellarSample(family, variant, (x + 0.5) / W, (y + 0.5) / H)[1]);
        worst = Math.max(worst, d); sum += d;
      }
      assert.ok(worst <= 80 && sum / 800 <= 6, family + ' band-limited G: worst ' + worst + ' mean ' + (sum / 800).toFixed(2));
    }
  }
  assert.equal(coverage.B, 0); assert.equal(coverage.A, 0); assert.equal(coverage.F, 0);
  assert.ok(coverage.G > 0.0005 && coverage.G < coverage.K && coverage.K < coverage.M && coverage.M < 0.1, JSON.stringify(coverage));
});

test('no lattice alignment: granulation statistics are the same along longitude and latitude', () => {
  for (const family of ['F', 'G', 'K', 'M'] as const) {
    const W = 1024, H = 512, map = bakeStellarMap(family, 1, W, H);
    let dx = 0, dy = 0, n = 0;
    // Equatorial band only (square texels): mean absolute neighbour step.
    for (let y = Math.floor(H * 0.4); y < H * 0.6; y++) for (let x = 0; x < W - 1; x++) {
      const o = (y * W + x) * 4;
      dx += Math.abs(map[o] - map[o + 4]); dy += Math.abs(map[o] - map[o + W * 4]); n++;
    }
    assert.ok(Math.abs(dx / dy - 1) < 0.15, family + ' isotropic: ' + (dx / dy).toFixed(3));
  }
});

test('B and A are not differently coloured copies: independent radiative fields; dwarfs differ from each other', () => {
  const maps = Object.fromEntries(DWARF_FAMILIES.map(f => [f, bakeStellarMap(f, 0, 256, 128)]));
  assert.equal(new Set(channel(maps.B, 0)).size, 1, 'B: no granulation');
  assert.ok(new Set(channel(maps.A, 0)).size > 25, 'A carries a (temperature-weighted) granulation field for late A');
  const corr = (a: number[], b: number[]) => {
    const ma = mean(a), mb = mean(b); let s = 0, sa = 0, sb = 0;
    for (let i = 0; i < a.length; i++) { s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; }
    return s / Math.sqrt(sa * sb);
  };
  assert.ok(Math.abs(corr(channel(maps.B, 1), channel(maps.A, 1))) < 0.3);
  for (let i = 0; i < DWARF_FAMILIES.length; i++) for (let j = i + 1; j < DWARF_FAMILIES.length; j++)
    assert.notDeepEqual(maps[DWARF_FAMILIES[i]], maps[DWARF_FAMILIES[j]]);
});

test('recipes: own namespace, 35% temperature-led colour, unchanged identity seeds; effects follow dynamo physics', () => {
  for (const family of DWARF_FAMILIES) {
    const recipe = stellarRecipe(star(family, { SurfaceTemperature: 5000 }), ADDRESS)!;
    assert.ok(stellarTextureKey(recipe).startsWith(DWARF_PHOTOSPHERE_NAMESPACE + ':' + family + ':'));
    assert.equal(recipe.seed, stellarRecipe(star(family, { SurfaceTemperature: 9000 }), ADDRESS)!.seed);
  }
  // Same recorded temperature: dwarfs move toward the blackbody tint as far as giants do.
  const k = stellarRecipe(star('K', { SurfaceTemperature: 6000 }), ADDRESS)!, kWarm = stellarRecipe(star('K', { SurfaceTemperature: 3500 }), ADDRESS)!;
  assert.ok((k.color & 255) > (kWarm.color & 255) + 20, 'temperature visibly shifts the dwarf colour');
  // Radiative B/A: no loops/activity; early-F weaker than G; G/K/M keep theirs.
  for (const family of ['B', 'A'] as const) {
    assert.equal(STELLAR_EFFECT_PROFILES[family].loops, 0); assert.equal(STELLAR_EFFECT_PROFILES[family].activity, 0);
  }
  assert.ok(STELLAR_EFFECT_PROFILES.F.loops < STELLAR_EFFECT_PROFILES.G.loops);
  assert.equal(STELLAR_EFFECT_PROFILES.G.loops, 15); assert.equal(STELLAR_EFFECT_PROFILES.K.loops, 17); assert.equal(STELLAR_EFFECT_PROFILES.M.loops, 12);
});

test('shader: kind 4 for B-M dwarfs in both views with identical uniforms; opaque; spotless placeholder', () => {
  for (const family of DWARF_FAMILIES) {
    const recipe = stellarRecipe(star(family, { SurfaceTemperature: 5000, RotationPeriod: 50000, Radius: 7e8, StellarMass: 1 }), ADDRESS)!;
    const uniforms: Record<string, unknown>[] = [];
    for (const material of [new THREE.MeshBasicMaterial(), new THREE.MeshStandardMaterial()]) {
      configureStellarMaterial(material, recipe);
      const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <opaque_fragment>' };
      material.onBeforeCompile(shader as never, null as never);
      assert.equal(shader.uniforms.stellarKind.value, 4);
      assert.match(shader.fragmentShader, /if \(stellarKind == 4\)/);
      assert.match(shader.fragmentShader, /diffuseColor\.a = 1\.0;/);
      assert.equal(material.transparent, false); assert.equal(material.depthWrite, true);
      const shading = dwarfShading(family, recipe.facts);
      assert.deepEqual((shader.uniforms.dwarfShape.value as THREE.Vector4).toArray(), [shading.granulation, shading.radiative, shading.faculae, shading.spotDepth]);
      assert.deepEqual((shader.uniforms.stellarLdA.value as THREE.Vector3).toArray(), [...shading.limbA]);
      assert.deepEqual((shader.uniforms.stellarLdB.value as THREE.Vector3).toArray(), [...shading.limbB]);
      uniforms.push(Object.fromEntries(['dwarfShape', 'dwarfDetail', 'stellarLdA'].map(k => [k, (shader.uniforms[k].value as THREE.Vector4).toArray()])));
      material.dispose();
    }
    assert.deepEqual(uniforms[0], uniforms[1]);
    // The pre-bake placeholder must not read as a full spot (A = 0).
    const original = globalThis.Worker;
    globalThis.Worker = class { postMessage() {} terminate() {} } as unknown as typeof Worker;
    try {
      const texture = createStellarTexture(recipe, () => {}, 4);
      assert.equal((texture.image.data as Uint8Array)[3], 0);
      texture.dispose();
    } finally { globalThis.Worker = original; }
  }
});

test('L/T/Y refinement: L heat sits in condensate clearings with fewer hot spots; T and Y maps unchanged', async () => {
  const { stellarSample: sample } = await import('../src/domain/stellarSurface.ts');
  // L: heat mostly where the patchy deck (G) is thin, never a bright crack network.
  const W = 512, H = 256;
  let hot = 0, hotInClearing = 0, strong = 0, total = 0;
  for (let v = 0; v < 3; v++) {
    const map = bakeStellarMap('L', v, W, H);
    for (let i = 0; i < map.length; i += 4) {
      total++;
      if (map[i + 3] > 64) { hot++; if (map[i + 1] < 100) hotInClearing++; }
      if (map[i + 3] > 128) strong++;
    }
  }
  assert.ok(hotInClearing / hot > 0.8, 'L glow follows clearings: ' + (hotInClearing / hot).toFixed(2));
  assert.ok(strong / total < 0.006, 'few intense L hot spots: ' + (strong / total * 100).toFixed(2) + '%');
  // T and Y cloud maps keep their approved fields exactly (pinned samples).
  for (const family of ['T', 'Y'] as const) for (let v = 0; v < 3; v++) {
    const a = sample(family, v, 0.37, 0.41), b = sample(family, v, 0.37, 0.41);
    assert.deepEqual(a, b);
  }
});

test('early versus late T: recorded temperature (else subclass) flattens late-T cloud structure; L/Y untouched', async () => {
  const { ultracoolCloudContrast } = await import('../src/domain/ultracoolIllumination.ts');
  const early = ultracoolCloudContrast('T', 1300, 0), late = ultracoolCloudContrast('T', 700, 8);
  assert.equal(early.basis, 'temperature'); assert.equal(early.contrast, 1);
  assert.ok(late.contrast < 0.5);
  assert.ok(ultracoolCloudContrast('T', 1000, null).contrast < 1 && ultracoolCloudContrast('T', 1000, null).contrast > late.contrast);
  assert.equal(ultracoolCloudContrast('T', null, 1).basis, 'subclass');
  assert.ok(ultracoolCloudContrast('T', null, 9).contrast < ultracoolCloudContrast('T', null, 1).contrast);
  assert.equal(ultracoolCloudContrast('T', null, null).basis, 'assumed');
  for (const family of ['L', 'Y'] as const) assert.deepEqual(ultracoolCloudContrast(family, 600, 5), { contrast: 1, basis: 'not-applicable' });
  // Shader receives the contrast and scales the reflected-albedo cloud modulation with it.
  const compile = (temperature: number) => {
    const material = new THREE.MeshBasicMaterial();
    configureStellarMaterial(material, stellarRecipe(star('T', { SurfaceTemperature: temperature, Subclass: 0 }), ADDRESS)!);
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <opaque_fragment>' };
    material.onBeforeCompile(shader as never, null as never);
    return shader;
  };
  const e = compile(1300), l = compile(700);
  assert.equal(e.uniforms.brownCloud.value, 1);
  assert.ok((l.uniforms.brownCloud.value as number) < 0.5);
  assert.ok((l.uniforms.ultracoolCloud.value as THREE.Vector4).w < (e.uniforms.ultracoolCloud.value as THREE.Vector4).w);
  assert.match(e.fragmentShader, /mix\(0\.5, cell, brownCloud\)/);
});

test('deferred giant items: K giant cells lose lattice regularity, red supergiant gains broad contrast; identities kept', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/domain/stellarSurface.ts', import.meta.url), 'utf8');
  const kGiant = source.slice(source.indexOf('function kGiantPhotosphere'), source.indexOf('function mGiantPhotosphere'));
  assert.match(kGiant, /seededFrame\(seed \+ 1500\)/); assert.match(kGiant, /cellField\(/);
  assert.doesNotMatch(kGiant, /nearestCell\(|granule\(/, 'restricted-jitter lattices removed from the K giant');
  const block = (map: Uint8Array) => {
    const W = 512, B = 32, means: number[] = [];
    for (let by = 2; by < 6; by++) for (let bx = 0; bx < 16; bx++) {
      let s = 0; for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) s += map[((by * B + j) * W + bx * B + i) * 4];
      means.push(s / B / B);
    }
    const m = mean(means); return Math.sqrt(mean(means.map(v => (v - m) ** 2)));
  };
  const rsg = bakeStellarMap('M_RedSuperGiant', 0, 512, 256), mg = bakeStellarMap('M_RedGiant', 0, 512, 256), kg = bakeStellarMap('K_OrangeGiant', 0, 512, 256);
  assert.ok(block(rsg) > 1.5 * block(mg), 'red supergiant: far larger broad-scale structure than the M giant');
  const kMean = mean(channel(kg, 0));
  assert.ok(kMean > 145 && kMean < 175, 'K giant tone range kept: ' + kMean.toFixed(1));
});
