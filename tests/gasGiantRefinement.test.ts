import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { GAS_ART_VERSION, GAS_IDENTITY_EPOCH, GGG_EMISSION_THRESHOLDS, bakeGas, gasIdentitySeed, gasPixel, gasRecipe, gasSpecKey } from '../src/domain/gasAppearance.ts';
import type { GasRecipe } from '../src/domain/gasAppearance.ts';
import {
  CIRCULATION_REFERENCE, GAS_CLASS_KEYS, GAS_CLASS_PHYSICS, GAS_DISPLAY_LIMITS, REFERENCE_GRAVITY, gasCirculation, gasGiantModel, temperatureTone
} from '../src/domain/gasGiantPhysics.ts';
import { MAP_CONSISTENCY_FRACTION, fitOpticsToAlbedo, gasAirmass, gasColumnReflectance, gasNadir } from '../src/domain/gasColumnShading.ts';
import { GAS_REVIEW_CASES } from '../src/domain/gasReviewCatalog.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';
import { GAS_COLUMN_OUTPUT, GAS_PROGRAM, GAS_RELIEF_DECLARATIONS, configureGasMaterial, createGasColumnUniforms } from '../src/rendering/gasMaterial.ts';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { PHYSICAL_LIGHT_PROGRAM, createPhysicalLightUniforms, patchPhysicalLightShader } from '../src/rendering/physicalLightMaterial.ts';
import { patchRingShadow } from '../src/rendering/ringShadow.ts';
import type { RingShadowSource } from '../src/rendering/ringShadow.ts';
import type { BodyRecord, RawScan } from '../src/domain/types.ts';

const address = '9007199254741999';
const body = (scan: RawScan, id = 30): BodyRecord => ({ id, name: 'Synthetic', kind: 'Planet', scan });
const recipeOf = (scan: RawScan, id = 30, system = address) => { const b = body(scan, id); return gasRecipe(b, classifyAppearance(b), system)!; };
const solar = [{ Name: 'Hydrogen', Percent: 73.5 }, { Name: 'Helium', Percent: 26.5 }];
const classI = (extra: RawScan = {}): RawScan => ({ PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 106, SurfaceGravity: 12,
  Radius: 4.8e7, RotationPeriod: 1.13e5, AtmosphereComposition: solar, ...extra });

test('Rhines circulation: band scale grows with sqrt(Omega a), neutral at the reference and when data is missing', () => {
  const ref = CIRCULATION_REFERENCE;
  const at = (rotationPeriodS: number | null, radiusM: number | null) =>
    gasCirculation({ kind: 'gas1', rotationPeriodS, radiusM, temperatureK: null });
  assert.equal(at(ref.rotationPeriodS, ref.radiusM).jetRatio, 1);
  assert.ok(Math.abs(at(ref.rotationPeriodS / 2, ref.radiusM).jetRatio - Math.SQRT2) < 1e-12, 'twice the spin rate: sqrt(2) more jets');
  assert.equal(at(ref.rotationPeriodS / 100, ref.radiusM).jetRatio, GAS_DISPLAY_LIMITS.jetRatio[1]);
  assert.equal(at(ref.rotationPeriodS * 400, ref.radiusM).jetRatio, GAS_DISPLAY_LIMITS.jetRatio[0], 'slow, tidally locked rotators: broad bands');
  for (const missing of [at(null, ref.radiusM), at(ref.rotationPeriodS, null)])
    assert.deepEqual(missing, { jetRatio: 1, vortexRatio: 1, polarOnsetDeg: 62, tone: 0 });
  const fast = at(ref.rotationPeriodS / 2, ref.radiusM), slow = at(ref.rotationPeriodS * 2, ref.radiusM);
  assert.ok(fast.vortexRatio < 1 && slow.vortexRatio > 1, 'vortex size follows the deformation radius');
  assert.ok(fast.polarOnsetDeg > 62 && slow.polarOnsetDeg < 62, 'banding reaches further poleward on fast rotators');
  // Retrograde (negative) recorded periods use |P|.
  assert.equal(gasGiantModel(classI({ RotationPeriod: -1.13e5 }))!.circulation.jetRatio, gasGiantModel(classI())!.circulation.jetRatio);
});

test('temperature tone is the log position inside the class span; unknown temperature is neutral', () => {
  for (const kind of GAS_CLASS_KEYS) {
    const [lo, hi] = GAS_CLASS_PHYSICS[kind].temperatureRangeK;
    assert.equal(temperatureTone(kind, lo), -1);
    assert.equal(temperatureTone(kind, hi), 1);
    assert.ok(Math.abs(temperatureTone(kind, Math.sqrt(lo * hi))) < 1e-12);
    assert.equal(temperatureTone(kind, null), 0);
  }
});

test('column optics: recorded gravity and composition set the Rayleigh column; missing gravity draws no layer', () => {
  const at = (extra: RawScan) => gasGiantModel(classI(extra))!;
  // (Above the display clamp: 20 and 80 m/s^2.)
  const light = at({ SurfaceGravity: 20 }).optics!, heavy = at({ SurfaceGravity: 80 }).optics!;
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(light.rayleighTau[i] / heavy.rayleighTau[i] - 4) < 1e-9, 'column ∝ 1/g');
  assert.ok(light.rayleighTau[2] > light.rayleighTau[1] && light.rayleighTau[1] > light.rayleighTau[0], 'lambda^-4: blue > green > red');
  // Helium scatters ~7 % as strongly as H2 and is twice as heavy.
  const enriched = at({ AtmosphereComposition: [{ Name: 'Hydrogen', Percent: 66 }, { Name: 'Helium', Percent: 34 }] }).optics!;
  assert.ok(enriched.rayleighTau[1] < at({}).optics!.rayleighTau[1]);
  // Derived gravity (MassEM + Radius) is used and labelled when SurfaceGravity is absent.
  const derived = at({ SurfaceGravity: undefined, MassEM: 58 });
  assert.equal(derived.facts.gravitySource, 'derived (MassEM, Radius)');
  assert.ok(derived.optics);
  const none = at({ SurfaceGravity: undefined });
  assert.equal(none.optics, null);
  assert.ok(none.notes.unknown.some(n => /no gas-column limb layer/.test(n)));
  // Missing composition uses a flagged class proxy, never silently.
  const proxy = at({ AtmosphereComposition: undefined });
  assert.equal(proxy.facts.compositionSource, 'class proxy');
  assert.ok(proxy.notes.illustrative.some(n => /AtmosphereComposition not recorded/.test(n)));
  // Display bounds are applied and disclosed.
  const extreme = at({ SurfaceGravity: 0.2 });
  assert.ok(extreme.optics!.extinctionTau.every(t => t <= GAS_DISPLAY_LIMITS.maxExtinction + 1e-12));
  assert.ok(extreme.notes.illustrative.some(n => /limited for display/.test(n)));
  assert.equal(REFERENCE_GRAVITY, 24.79);
});

test('water giants absorb red through recorded methane/water; helium giants are clearer than hydrogen giants', () => {
  const water = gasGiantModel({ PlanetClass: 'Water giant', SurfaceTemperature: 172, SurfaceGravity: 42, Radius: 2.1e7, RotationPeriod: 1.04e5,
    AtmosphereComposition: [{ Name: 'Water', Percent: 98.41 }, { Name: 'Ammonia', Percent: 0.53 }, { Name: 'Methane', Percent: 0.53 }] })!.optics!;
  const haze = GAS_CLASS_PHYSICS.waterGiant.haze;
  const absorbedRed = water.extinctionTau[0] - water.rayleighTau[0] - haze.tau * (REFERENCE_GRAVITY / 42) * (680 / 550) ** -haze.angstrom;
  assert.ok(absorbedRed > 0.01, 'methane band absorption in red');
  const he = gasGiantModel({ PlanetClass: 'Helium gas giant', SurfaceTemperature: 250, SurfaceGravity: 30, Radius: 6e7, RotationPeriod: 9e4,
    AtmosphereComposition: [{ Name: 'Helium', Percent: 92 }, { Name: 'Hydrogen', Percent: 8 }] })!.optics!;
  const h = gasGiantModel(classI({ SurfaceGravity: 30 }))!.optics!;
  // Even above its deeper illustrative level (1.5 vs 0.7 bar) the helium column scatters far less.
  assert.ok(he.rayleighTau[2] < 0.35 * h.rayleighTau[2]);
});

test('CPU column shading: Lambert without a layer, the baked map at nadir, a veiled limb and a dark night side', () => {
  const albedo = [0.5, 0.42, 0.3] as const;
  assert.deepEqual(gasColumnReflectance(albedo, 0.6, 0.9, -0.3, null), albedo.map(a => a * 0.6));
  const optics = gasGiantModel(classI({ SurfaceGravity: 8 }))!.optics!;
  const nadir = gasColumnReflectance(albedo, 1, 1, -1, optics);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(nadir[i] - albedo[i]) < 1e-12, 'nadir equals the approved map');
  assert.deepEqual(gasColumnReflectance(albedo, 0, 0.7, -0.7, optics), [0, 0, 0], 'self-shadowed night side receives nothing');
  // Toward the limb at fixed sun the layer veils the map and its blue rises relative to red.
  const limb = gasColumnReflectance(albedo, 0.8, 0.1, -0.5, optics), plain = albedo.map(a => a * 0.8);
  assert.ok(limb[2] / limb[0] > plain[2] / plain[0]);
  // Vanishing optical depth converges to Lambert.
  const thin = { ...optics, rayleighTau: [1e-7, 1e-7, 1e-7] as const, hazeScatterTau: [0, 0, 0] as const, extinctionTau: [1e-7, 1e-7, 1e-7] as const };
  const r = gasColumnReflectance(albedo, 0.4, 0.5, 0.1, thin);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(r[i] - albedo[i] * 0.4) < 1e-5);
  // Spherical airmass cap keeps the limb finite.
  assert.ok(gasAirmass(0, optics.airmassCap) === optics.airmassCap && gasAirmass(1, optics.airmassCap) <= 1);
  const n = gasNadir(optics);
  assert.ok(n.transmission.every(t => t > 0 && t <= 1) && n.scatter.every(s => s >= 0));
});

test('map consistency: the layer never out-shines the family cloud albedo at nadir (dark low-gravity Class III keeps its bands)', () => {
  const optics = gasGiantModel(classI({ PlanetClass: 'Sudarsky class III gas giant', SurfaceTemperature: 378, SurfaceGravity: 4 }))!.optics!;
  const dark = [0.028, 0.046, 0.15] as const;
  assert.ok(gasNadir(optics).scatter.some((s, i) => s > dark[i]), 'raw column would veil the indigo map');
  const fit = fitOpticsToAlbedo(optics, dark);
  assert.ok(fit.scale > 0 && fit.scale < 1);
  gasNadir(fit.optics).scatter.forEach((s, i) => assert.ok(s <= MAP_CONSISTENCY_FRACTION * dark[i] + 1e-12));
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(fit.optics.rayleighTau[i] / optics.rayleighTau[i] - fit.scale) < 1e-12, 'one factor: spectral shape kept');
  const bright = [0.6, 0.6, 0.6] as const;
  assert.equal(fitOpticsToAlbedo(gasGiantModel(classI())!.optics!, bright).scale, 1, 'consistent optics are unchanged');
  const recipe = recipeOf({ PlanetClass: 'Sudarsky class III gas giant', SurfaceTemperature: 378, SurfaceGravity: 4, Radius: 5.8e7, RotationPeriod: 4.5e4, AtmosphereComposition: solar });
  assert.equal(recipe.study, 'indigo');
  assert.ok(recipe.layerScale < 1 && recipe.optics);
});

test('journal-driven variety: rotation, temperature and identity change the map deterministically', () => {
  const base = recipeOf(classI());
  assert.deepEqual(recipeOf(classI()), base, 'same body, same recipe');
  assert.notEqual(recipeOf(classI({ RotationPeriod: 3e4 })).bake.jets, base.bake.jets);
  assert.notEqual(recipeOf(classI({ SurfaceTemperature: 60 })).bake.saturation, base.bake.saturation);
  const other = recipeOf(classI(), 31);
  assert.notEqual(other.bake.noiseSeed, base.bake.noiseSeed);
  assert.notEqual(gasSpecKey(other.bake), gasSpecKey(base.bake));
  assert.deepEqual(bakeGas(base.bake, 64, 32), bakeGas(recipeOf(classI()).bake, 64, 32));
  assert.notDeepEqual(bakeGas(base.bake, 64, 32), bakeGas(other.bake, 64, 32));
  // Only life classes carry the illustrative bloom.
  for (const { label, scan } of GAS_REVIEW_CASES) {
    const r = recipeOf(scan);
    assert.equal(r.bake.bloom > 0, /life/i.test(label), label);
  }
});

test('seed derivation and per-family maps are pinned (change only with GAS_ART_VERSION)', () => {
  // Issue #102: the approved gas-families-4 maps are the `layers: null` path,
  // reproduced bit for bit; production recipes add gas-layers-4 (pinned in gasStyle.test.ts).
  assert.equal(GAS_ART_VERSION, 'gas-layers-4');
  assert.equal(gasIdentitySeed('9007199254741999', 4), 808696051);
  assert.equal(gasIdentitySeed('10477373803', 1), 2150928766);
  const pinned: Record<string, string> = {
    'Class I': '02335b48dcfa2881fc12d3489638e32aba6326ea83a74035d87bd7e8a3dd5dd7',
    'Class II': 'a8eb8de59a7f75b4916ce40947628256d0618953a47fbaf4abb515dba292e526',
    'Class III - rose': '4d090b2639519b7dbb32d38c55b071d25bcf805f0d34d5a94c1767916ecae5c2',
    'Class III - indigo': 'e4747f0ee3e1eccde784b678f716511ef1bb8d1077ebb9a3696c9259bb5d627a',
    'Class IV': '30122863cbd7e88244b47040172b97894387a55d233d20b2a3149380eced0c8b',
    'Class V': 'e5282075c64bbd2b6613f5b0d9099ed5897358ca286e76447eafff486a942077',
    'Ammonia life': '83141346f280c728be175f10dda47409a3df544168faa89b4d57c366f24ae11f',
    'Water life - copper': 'fa50f6270c4c45e47bf4dbb1937d3ff2e3f5883a1883a5300d3c074497df1c4c',
    'Water life - slate': '19dfa9c74837e4c8a8797701d0eac3799c0ecfd146f6d56055c4a0f2ef5a15b9',
    'Helium': '9a8ab0cbd1539e0bf80087efbea6084632844b857387b0373c802317e65d6dbd',
    'Helium rich': '52e020a1196baf768f29407be6b7ab96df210187e96d2b286e44938ade6d1dec',
    'Water giant': 'c64fb6274941bbd0c06371dd80327979cacd2481c8f6abe0c7c3124c3e6c3d0d',
    'Incomplete data': 'bb4c6fd32c7edc8ff3e114d9a078853a042aae868397eb8d73ad711ebfcd9bcd'
  };
  for (const { label, scan } of GAS_REVIEW_CASES)
    assert.equal(createHash('sha256').update(bakeGas({ ...recipeOf(scan).bake, layers: null }, 64, 32)).digest('hex'), pinned[label], label);
});

test('per-body maps (polar regions, blooms, new morphologies) stay seamless in longitude and at both poles', () => {
  for (const { scan } of GAS_REVIEW_CASES) {
    const spec = recipeOf(scan).bake;
    for (const v of [0, 0.03, 0.1, 0.45, 0.93, 1]) assert.deepEqual(gasPixel(spec, 0, v), gasPixel(spec, 1, v));
    for (const v of [0, 1]) for (const u of [0.1, 0.4, 0.9]) assert.deepEqual(gasPixel(spec, 0, v), gasPixel(spec, u, v));
  }
});

test('shared recipe: both art modes and both views use the same spec and optics', () => {
  const b = body(classI()), appearance = classifyAppearance(b);
  const low = surfaceRecipe(b, appearance, address, 'original').gas!, high = surfaceRecipe(b, appearance, address, 'm3-preview').gas!;
  assert.deepEqual(low, high);
  assert.ok(low.optics && low.model.optics);
});

function physicalShader() {
  const source = THREE.ShaderLib.physical;
  return { uniforms: {}, vertexShader: source.vertexShader, fragmentShader: source.fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
}
test('Issue #102: the differential cloud-motion prototype is retired; gas maps render static', () => {
  // Owner decision (Package C): no animated cloud drift. One static program,
  // relief samples exactly the shown map, and no build flag can re-enable motion.
  const material = new THREE.MeshStandardMaterial();
  configureGasMaterial(material, null, null, [0, 0, 0], null);
  assert.equal(material.customProgramCacheKey(), GAS_PROGRAM + ':' + PHYSICAL_LIGHT_PROGRAM);
  assert.match(GAS_RELIEF_DECLARATIONS, /return gasLightness\( textureLod\( map, uv, lod \)\.rgb \);/);
  assert.doesNotMatch(GAS_RELIEF_DECLARATIONS, /gasRelief[ABW]/);
  assert.equal(existsSync(new URL('../src/domain/gasMotion.ts', import.meta.url)), false);
  const walk = (dir: URL): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(new URL(e.name + '/', dir)) : /\.(ts|tsx)$/.test(e.name) ? [readFileSync(new URL(e.name, dir), 'utf8')] : []);
  for (const source of walk(new URL('../src/', import.meta.url)))
    assert.doesNotMatch(source, /VITE_ISSUE102_GAS_MOTION|gasMotion|setGasMotionClock|GAS_MOTION/);
});
test('GLSL never calls smoothstep with descending literal edges (undefined in GLSL ES; CPU parity)', () => {
  // Issue #102 Gemini review: write descending ramps as 1.0 - smoothstep(lo, hi, x).
  const files = (dir: URL): URL[] => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? files(new URL(e.name + '/', dir)) : /\.(ts|tsx|glsl)$/.test(e.name) ? [new URL(e.name, dir)] : []);
  let checked = 0;
  for (const file of files(new URL('../src/rendering/', import.meta.url))) {
    // Comments stripped; literal edges with an optional exponent or f suffix.
    const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    for (const m of source.matchAll(/smoothstep\s*\(\s*(-?\d*\.?\d+(?:e-?\d+)?)f?\s*,\s*(-?\d*\.?\d+(?:e-?\d+)?)f?\s*,/g)) {
      checked++;
      assert.ok(Number(m[1]) < Number(m[2]), file.pathname + ': ' + m[0]);
    }
  }
  assert.ok(checked > 20, 'scanned ' + checked + ' literal smoothstep calls');
  // The CPU-supplied emission ramps are ascending too.
  for (const [lo, hi] of GGG_EMISSION_THRESHOLDS) assert.ok(lo < hi);
});
test('gas program: one cache key for every giant, column uniforms only, ring shadows reach deck and layer', () => {
  const keys = new Set<string>();
  for (const { scan } of GAS_REVIEW_CASES) {
    const material = new THREE.MeshStandardMaterial();
    configureGasMaterial(material, null, (recipeOf(scan) as GasRecipe).optics);
    keys.add(material.customProgramCacheKey());
  }
  assert.equal(keys.size, 1, 'optics are uniforms: no per-body shader variant');
  assert.ok([...keys][0].startsWith(GAS_PROGRAM + ':'));
  // The custom output replaces the diffuse line and carries the ring-shadow site.
  const shader = physicalShader();
  Object.assign(shader.uniforms, createGasColumnUniforms(null));
  patchPhysicalLightShader(shader, createPhysicalLightUniforms(), 'diffuse', { declarations: '', output: GAS_COLUMN_OUTPUT });
  assert.match(shader.fragmentShader, /vec3 gasSource = physicalLightColor\[ i \] \* eclipseVis\[ i \];/);
  const ring: RingShadowSource = { texture: new THREE.DataTexture(new Uint8Array(4), 1, 1), rhoRange: [1.5, 2.5], samples: 1 } as unknown as RingShadowSource;
  patchRingShadow(shader, ring);
  assert.match(shader.fragmentShader, /vec3 gasSource = physicalLightColor\[ i \] \* eclipseVis\[ i \] \* physicalRingShadow\( towardSource \);/);
  // Null optics are an exact zero layer (pre-refinement Lambert shading) with a
  // FINITE airmass cap: a zero cap made a star below the horizon NaN-poison
  // every other star's light (caught by the Package E two-star eclipse check).
  const zero = createGasColumnUniforms(null);
  assert.ok(zero.gasInvCap2.value > 0 && Number.isFinite(zero.gasInvCap2.value));
  assert.match(GAS_COLUMN_OUTPUT + '', /gasAirmass\( gasMu0 \)/);
  assert.equal(zero.gasExtinctionTau.value.lengthSq(), 0);
  assert.deepEqual(zero.gasNadirTransmission.value.toArray(), [1, 1, 1]);
});

// Integration code review (2026-11-22): seed stability and missing-data honesty.
test('the identity seed has a fixed epoch, independent of GAS_ART_VERSION', () => {
  assert.equal(GAS_IDENTITY_EPOCH, 'gas-families-4', 'frozen: never change (it would reshuffle every giant)');
  assert.equal(gasIdentitySeed('9007199254741999', 4), 808696051);
});

test('a recorded composition without any gas of tabulated optics falls back to the flagged class proxy', () => {
  // Only unknown gas names: recorded, but unusable.
  const unknown = recipeOf(classI({ AtmosphereComposition: [{ Name: 'Mystery', Percent: 100 }] }));
  assert.equal(unknown.model.facts.compositionSource, 'class proxy');
  assert.match(unknown.model.notes.illustrative.join('\n'), /recorded without any gas of tabulated optics: class proxy/);
  assert.ok(!unknown.model.notes.recorded.some(line => /AtmosphereComposition/.test(line)), 'never labelled recorded');
  // Only non-positive shares are discarded on normalisation: genuinely not recorded.
  const empty = recipeOf(classI({ AtmosphereComposition: [{ Name: 'Hydrogen', Percent: 0 }, { Name: 'Helium', Percent: -1 }] }));
  assert.equal(empty.model.facts.compositionSource, 'class proxy');
  assert.match(empty.model.notes.illustrative.join('\n'), /AtmosphereComposition not recorded: class proxy/);
  // A usable recording is still used as recorded.
  assert.equal(recipeOf(classI({ AtmosphereComposition: [{ Name: 'Hydrogen', Percent: 74 }, { Name: 'Helium', Percent: 26 }] })).model.facts.compositionSource, 'recorded');
});

test('a 0 K temperature is not presented as a recorded tone; both missing circulation fields are named', () => {
  const zero = recipeOf(classI({ SurfaceTemperature: 0 }));
  assert.ok(!zero.model.notes.recorded.some(line => /SurfaceTemperature/.test(line)));
  assert.ok(zero.model.notes.unknown.some(line => /SurfaceTemperature recorded as 0 K \(not physical\)/.test(line)));
  assert.equal(zero.model.circulation.tone, 0);
  const bare = recipeOf(classI({ RotationPeriod: undefined, Radius: undefined }));
  assert.ok(bare.model.notes.unknown.some(line => /RotationPeriod and Radius not recorded/.test(line)));
});

test('gas-column-2: nadir equals the map for every pixel, including map tones darker than the layer scatter', () => {
  const r = recipeOf(classI({ SurfaceGravity: 2.5 }));
  assert.ok(r.optics);
  const n = gasNadir(r.optics!);
  for (const albedo of [[0, 0, 0], [n.scatter[0] * 0.3, n.scatter[1] * 0.5, n.scatter[2] * 0.9], [0.4, 0.3, 0.2], [0.9, 0.9, 0.9]] as [number, number, number][]) {
    const out = gasColumnReflectance(albedo, 1, 1, -1, r.optics);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(out[c] - albedo[c]) < 1e-9, 'nadir = map ' + albedo + ' ch' + c + ': ' + out[c]);
  }
  // Bright pixels (map >= nadir scatter) keep the gas-column-1 result exactly.
  const bright: [number, number, number] = [0.5, 0.5, 0.5], mu0 = 0.4, mu = 0.6, cs = -0.3;
  const out = gasColumnReflectance(bright, mu0, mu, cs, r.optics);
  const m0 = gasAirmass(mu0, r.optics!.airmassCap), m = gasAirmass(mu, r.optics!.airmassCap);
  for (let c = 0; c < 3; c++) {
    const v1 = (bright[c] - n.scatter[c]) / n.transmission[c] * mu0 * Math.exp(-r.optics!.extinctionTau[c] * (m0 + m));
    assert.ok(out[c] > v1, 'layer scatter adds light');
  }
  assert.equal(GAS_PROGRAM, 'gas-layers-4-gas-column-5-gas-relief-1');
});
