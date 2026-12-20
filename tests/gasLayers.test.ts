import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { classifyAppearance } from '../src/domain/appearance.ts';
import {
  GAS_ART_VERSION, GAS_IDENTITY_EPOCH, GAS_LEGACY_ART_VERSION, GGG_MODES, bakeGas, gasDecodeSrgb, gasEncodeSrgb, gasPixelRgba,
  gasRecipe, gasSpecArtVersion, gasSpecKey, legacyGasSpec, validGasBakeSpec
} from '../src/domain/gasAppearance.ts';
import type { GasBakeSpec, GasLayerSpec } from '../src/domain/gasAppearance.ts';
import { GAS_REVIEW_CASES } from '../src/domain/gasReviewCatalog.ts';
import { GAS_COLUMN_SHADING_VERSION, gasColumnEmission } from '../src/domain/gasColumnShading.ts';
import { persistentMaterialKey } from '../src/domain/persistentMaterialKey.ts';
import { gasTextureKey } from '../src/rendering/gasTextureCache.ts';
import { GAS_COLUMN_OUTPUT, configureGasMaterial, gasEmissionColor } from '../src/rendering/gasMaterial.ts';
import { gasGpuInputs, GAS_GPU_FRAGMENT } from '../src/rendering/gasGpuPrototype.ts';
import type { BodyRecord, GasObservation, RawScan } from '../src/domain/types.ts';
import { GGG_MODE_STRENGTH_V3, GGG_STORM_CENTRE_MIN_STORMS } from '../src/domain/gasStyle.ts';

const address = '10477373803';
const body = (scan: RawScan, id = 30): BodyRecord => ({ id, name: 'Test ' + id, kind: 'Planet', scan: { event: 'Scan', BodyID: id, ...scan } });
const recipeOf = (scan: RawScan, id = 30, observations: GasObservation[] | null = null) => {
  const b = body(scan, id);
  return gasRecipe(b, classifyAppearance(b), address, observations)!;
};
const m17: RawScan = { PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 133.998352, MassEM: 220.366837, Radius: 66635716, RotationPeriod: 1e5 };
const plain: RawScan = { PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 141.3, MassEM: 317.8, Radius: 69911000, RotationPeriod: 1e5 };
const observed = (kind: GasObservation['observation'], id = 30): GasObservation => ({ bodyId: id, bodyName: 'Test ' + id, observation: kind,
  note: null, createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z', identityConflict: false });
const alphaOf = (spec: GasBakeSpec, w = 128, h = 64) => {
  const px = bakeGas(spec, w, h);
  let emissive = 0, max = 0;
  for (let i = 3; i < px.length; i += 4) { if (px[i] < 255) emissive++; max = Math.max(max, 255 - px[i]); }
  return { fraction: emissive / (w * h), max };
};

test('gas-layers-2 (Package B) maps stay pinned per family when the style is removed; identity epoch frozen', () => {
  assert.equal(GAS_ART_VERSION, 'gas-layers-4');
  assert.equal(GAS_LEGACY_ART_VERSION, 'gas-families-4');
  assert.equal(GAS_IDENTITY_EPOCH, 'gas-families-4');
  const pinned: Record<string, string> = {
    'Class I': '61c6019c1c7f5f38559b43629f7cde55435a9bab513dc3f21fdea9ac9e06d772',
    'Class II': 'c028f5c9bb4a5437e7121aa6bec806c52817077a2158beea8a8e62f3f0e23c33',
    'Class III - rose': 'fec400bfeaaef6d025869a65036b50c947fcfeafe17bd97cc00682e022f8ad3a',
    'Class III - indigo': 'cbbdc36f281f5dd80d24e90b02edc8a8e4de47f4e0c17368202174cf5ff58f05',
    'Class IV': '632b9d48d1d4772515828098ffccbef87cfb0c1987bc0891fcac9797adb882ae',
    'Class V': '5179f84cb671a763f1325c0384099a4c26e65abbba59eb991da9e2879b2bce8d',
    'Ammonia life': 'be3a43ce1d4be2f0e9c6a11f6ce1599cd0bb974da5f0afd9ae11b051b5fbe3b7',
    'Water life - copper': 'a2a425971b3413bd202f49da5c91e5df3e009ebc5e09137c1721035f3e03e9da',
    'Water life - slate': '702a5ac315071e6f482d4a203dd36e701d20d8fa7bcec68beff2ad2dda65da5f',
    'Helium': '0d5c0ea0428908943b61597b9682fef0511fffaf01b2ec13e64b72decbe93fec',
    'Helium rich': '5e8464368803abafc232a15b15cdfa31e517d69ec6bcf2d71973200b4a2f36aa',
    'Water giant': '5e2b4f385f84bdc591dec37760522ea6d91d3a68f976ff85a6491e98c951940e',
    'Incomplete data': '05200723c447f48f4c2b58741d4ed4266ca5232bdf4c0c0f5d986c0d3292836a'
  };
  for (const { label, scan } of GAS_REVIEW_CASES) {
    const spec = recipeOf(scan).bake;
    assert.ok(spec.layers?.style, label);
    const packageB = { ...spec, layers: { ...spec.layers!, style: null } };
    assert.equal(createHash('sha256').update(bakeGas(packageB, 64, 32)).digest('hex'), pinned[label], label);
  }
});

test('legacy draws are untouched: layers are drawn after the gas-families-4 draws', () => {
  for (const { label, scan } of GAS_REVIEW_CASES) {
    const { layers, ...rest } = recipeOf(scan).bake;
    assert.ok(layers, label);
    // The non-layer fields are exactly what gas-families-4 produced (pinned in gasGiantRefinement).
    assert.ok(validGasBakeSpec({ ...rest, layers: null }), label);
  }
  assert.equal(legacyGasSpec('rose', 0).layers, null);
});

test('namespaces: legacy keys unchanged, layered keys never collide with gas-families-4 payloads', async () => {
  const spec = recipeOf(plain).bake, legacy = { ...spec, layers: null };
  assert.equal(gasSpecArtVersion(legacy), 'gas-families-4');
  assert.equal(gasSpecArtVersion(spec), 'gas-layers-4');
  assert.equal(gasSpecArtVersion({ ...spec, layers: { ...spec.layers!, style: null } }), 'gas-layers-2');
  assert.ok(gasTextureKey({ bake: legacy }).startsWith('gas-families-4:'));
  assert.ok(gasTextureKey({ bake: spec }).startsWith('gas-layers-4:'));
  assert.ok(gasTextureKey({ bake: { ...spec, layers: { ...spec.layers!, style: null } } }).startsWith('gas-layers-2:'));
  assert.ok(!gasSpecKey(legacy).includes(';'));
  const { layers: _drop, ...withoutField } = legacy;
  void _drop;
  assert.equal(await persistentMaterialKey({ family: 'gas', spec: legacy }),
    await persistentMaterialKey({ family: 'gas', spec: withoutField as GasBakeSpec }), 'null layers = the key shape from before multilayer clouds');
  assert.notEqual(await persistentMaterialKey({ family: 'gas', spec }), await persistentMaterialKey({ family: 'gas', spec: legacy }));
  const other = { ...spec, layers: { ...spec.layers!, haze: spec.layers!.haze + 0.001 } };
  assert.notEqual(gasSpecKey(other), gasSpecKey(spec), 'every layer field is part of the key');
});

test('layer validation rejects malformed layer specs', () => {
  const good = recipeOf(plain).bake;
  assert.ok(validGasBakeSpec(good));
  const bad: Partial<GasLayerSpec>[] = [{ tones: [0, 0] }, { haze: 0.9 }, { greenMode: 9 }, { greenLayer: 7 }, { seed: -1 },
    { emission: Number.NaN }, { hazeColor: [0, 0, 300] as unknown as [number, number, number] }];
  for (const change of bad) assert.equal(validGasBakeSpec({ ...good, layers: { ...good.layers!, ...change } }), false, JSON.stringify(change));
});

test('only identity-consistent green evidence draws green; predictions are not observations', () => {
  const predicted = recipeOf(m17);
  assert.equal(predicted.ggg?.verdict, 'predicted');
  assert.ok(predicted.bake.layers!.green > 0);
  assert.equal(predicted.bake.layers!.greenLayer, 5, 'the predicted crack rung names the green logical layer');
  const refuted = recipeOf(m17, 30, [observed('notGreen')]);
  assert.equal(refuted.ggg?.verdict, 'conflict');
  assert.equal(refuted.bake.layers!.green, 0, 'a conflict is never drawn green');
  assert.equal(recipeOf(plain).bake.layers!.green, 0);
  const edge: RawScan = { PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 120.72538, MassEM: 83.17791, Radius: 57642944, RotationPeriod: 1e5 };
  assert.equal(recipeOf(edge).ggg?.verdict, 'candidate');
  assert.equal(recipeOf(edge).bake.layers!.green, 0, 'uncertain candidates are never drawn green');
  const nudged: RawScan = { PlanetClass: 'Sudarsky class II gas giant', SurfaceTemperature: 166.724182, MassEM: 95.072899, Radius: 52542176, RotationPeriod: 1e5 };
  assert.equal(recipeOf(nudged).bake.layers!.green, 0, 'unpredictable giants are never drawn green');
  assert.equal(recipeOf(m17, 30, [{ ...observed('green'), identityConflict: true }]).bake.layers!.green > 0, true,
    'a conflicted observation does not suppress a deterministic prediction');
  const confirmed = recipeOf(plain, 30, [observed('green')]);
  assert.equal(confirmed.ggg?.verdict, 'confirmed');
  assert.ok(confirmed.bake.layers!.green > 0);
  assert.equal(recipeOf(plain, 30, [observed('green', 31)]).bake.layers!.green, 0, 'another body’s observation never applies');
  assert.deepEqual(gasEmissionColor(recipeOf(plain)), [0, 0, 0]);
  assert.ok(gasEmissionColor(predicted)[1] > gasEmissionColor(predicted)[0], 'green-dominant illustrative emission');
});

test('every green morphology is localized: emission bounded, never the whole globe; non-GGG maps never emit', () => {
  const base = recipeOf(m17).bake;
  for (let mode = 0; mode < GGG_MODES.length; mode++) for (const coverage of [0.15, 0.85]) {
    // gas-layers-4 strengths and the storm-centre vortex floor, as gasRecipe sets them.
    const st = base.layers!.style!;
    const style = { ...st, greenStrength: GGG_MODE_STRENGTH_V3[mode], storms: mode === 5 ? Math.max(st.storms, GGG_STORM_CENTRE_MIN_STORMS) : st.storms };
    const spec = { ...base, layers: { ...base.layers!, greenMode: mode, greenCoverage: coverage, emission: 1, style } };
    // Full-map semantics on a 128 x 64 grid (a 128-px bake would use the preview's
    // widened emission ramp). gas-layers-4 emission has deliberately soft fringes,
    // so the faint-inclusive fraction grows; STRONG emission (e > 0.2) stays localized.
    let any = 0, strong = 0, max = 0;
    for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) {
      const a = gasPixelRgba(spec, (x + 0.5) / 128, y / 63)[3];
      if (a < 255) any++; if (a < 204) strong++; max = Math.max(max, 255 - a);
    }
    const fraction = any / 8192, strongFraction = strong / 8192;
    assert.ok(strongFraction < 0.25 && fraction < 0.45, GGG_MODES[mode] + ' coverage ' + coverage + ': strong ' + strongFraction + ', any ' + fraction);
    assert.ok(max > 50, GGG_MODES[mode] + ' emits');
  }
  for (const { label, scan } of GAS_REVIEW_CASES) assert.equal(alphaOf(recipeOf(scan).bake).fraction, 0, label);
  assert.equal(alphaOf(legacyGasSpec('olive', 1)).fraction, 0);
});

test('layered and GGG maps stay seamless in longitude and uniform at both poles (RGB and emission alpha)', () => {
  for (const spec of [recipeOf(plain).bake, recipeOf(m17).bake]) for (let mode = 0; mode < GGG_MODES.length; mode++) {
    const s = { ...spec, layers: { ...spec.layers!, greenMode: mode } };
    for (const v of [0, 0.03, 0.1, 0.45, 0.93, 1]) assert.deepEqual(gasPixelRgba(s, 0, v), gasPixelRgba(s, 1, v));
    for (const v of [0, 1]) for (const u of [0.1, 0.4, 0.9]) assert.deepEqual(gasPixelRgba(s, 0, v), gasPixelRgba(s, u, v));
  }
});

test('linear-light helpers round-trip sRGB codes', () => {
  for (const code of [0, 1, 10, 64, 128, 200, 255]) assert.ok(Math.abs(gasEncodeSrgb(gasDecodeSrgb(code)) - code) < 1e-9);
  assert.equal(gasDecodeSrgb(-20), 0);
  assert.equal(gasDecodeSrgb(400), 1);
});

test('gas-column-3 emission (kept in gas-column-4): independent of stellar light/eclipse, attenuated only along the view path, zero without a mask', () => {
  assert.equal(GAS_COLUMN_SHADING_VERSION, 'gas-column-5');
  const optics = recipeOf(m17).optics!;
  const colour: [number, number, number] = [0.05, 0.6, 0.1];
  assert.deepEqual(gasColumnEmission(0, colour, 1, optics, 1), [0, 0, 0]);
  const nadir = gasColumnEmission(1, colour, 1, optics, 1), limb = gasColumnEmission(1, colour, 1, optics, 0.05);
  for (let i = 0; i < 3; i++) assert.ok(limb[i] < nadir[i] && nadir[i] <= colour[i]);
  assert.deepEqual(gasColumnEmission(1, colour, 1, null, 0.05), colour, 'no layer: no attenuation');
  // GLSL: the emission term sits outside the per-star loop (no eclipseVis, ring shadow or 1/pi).
  const loopEnd = GAS_COLUMN_OUTPUT.lastIndexOf('}'), term = GAS_COLUMN_OUTPUT.indexOf('gasEmission * gasEmissionMask');
  assert.ok(term > loopEnd);
  assert.ok(GAS_COLUMN_OUTPUT.slice(term).includes('exp( -gasExtinctionTau * gasM )'));
  assert.ok(!GAS_COLUMN_OUTPUT.slice(term).includes('eclipseVis'));
});

test('gas material stays opaque and scales emission by the observer exposure only', () => {
  const material = new THREE.MeshStandardMaterial({ transparent: true, alphaTest: 0.5, opacity: 0.4, alphaHash: true });
  const write = configureGasMaterial(material, null, null, [0.1, 0.5, 0.2]);
  assert.equal(material.transparent, false);
  assert.equal(material.alphaTest, 0);
  assert.equal(material.opacity, 1);
  assert.equal(material.alphaHash, false);
  const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: THREE.ShaderLib.physical.vertexShader,
    fragmentShader: THREE.ShaderLib.physical.fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, null as never);
  const emission = shader.uniforms.gasEmission.value as THREE.Vector3;
  write({ lights: [], floor: 0, key: 0, gain: 0, observerGain: 0.5, status: 'none', merged: { sources: 0, visibleFraction: 0, directionalError: 0 } } as never);
  assert.deepEqual(emission.toArray(), [0.05, 0.25, 0.1]);
  write(null);
  assert.deepEqual(emission.toArray(), [0.1, 0.5, 0.2]);
});

test('GPU baker: one fixed uniform layout for legacy and layered specs; alpha written linearly', () => {
  const legacy = gasGpuInputs(legacyGasSpec('rose', 0), 64, 32), layered = gasGpuInputs(recipeOf(m17).bake, 64, 32);
  assert.deepEqual(Object.keys(legacy).sort(), Object.keys(layered).sort());
  assert.equal(legacy.layersOn.value, 0);
  assert.equal(layered.layersOn.value, 1);
  assert.match(GAS_GPU_FRAGMENT, /outColor=vec4\(decodeSRGB\(rgb\),\(255\.0-floor\(255\.0\*emit\+0\.5\)\)\/255\.0\);/);
});

test('Package B GGG maps (style removed) stay byte-identical to the preserved 72133db checkpoint', () => {
  // Hashes computed at 72133db (.local Package B export) and here: identical (2026-12-05).
  const pinned = ["5c80b7c880eb404120af117ebc17c2e33c8111e0672699e462e6d25ad7cf4386", "631458a9243edad930659f8a614147eb1dc2c0d5bd7b9d995e8df0ad1686be19", "09356157e4b16deca9bd558738689556d6f0be8bb002624e7f4961c6772a2d18", "410e883e78a62e79c59ea26d85e5c8f88589c54fdba6de352bd3287ab2cb043e", "ef1321d5424511bf5f151fbc7b514bea3e84e6a37f498ae3c62ed74de56082d1", "b960ec41607504cf89ae02fc4a02fd388ec864b6a39092f4cdb12ac7dac49bc6"];
  const r = recipeOf(m17).bake, spec = { ...r, layers: { ...r.layers!, style: null } };
  for (let mode = 0; mode < 6; mode++)
    assert.equal(createHash('sha256').update(bakeGas({ ...spec, layers: { ...spec.layers!, greenMode: mode, emission: 1 } }, 64, 32)).digest('hex'), pinned[mode], GGG_MODES[mode]);
});
