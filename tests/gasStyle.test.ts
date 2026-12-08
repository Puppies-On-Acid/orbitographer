import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { GGG_EMISSION_THRESHOLDS, GGG_MODES, bakeGas, gasEmissionRampWidening, gasPixel, gasPixelRgba, gasRecipe, gasSpecKey, validGasBakeSpec } from '../src/domain/gasAppearance.ts';
import type { GasBakeSpec } from '../src/domain/gasAppearance.ts';
import { GAS_REGIONS, GAS_STYLE_EPOCH, GGG_MODE_STRENGTH_V3, GGG_STORM_CENTRE_MIN_STORMS, gasStyle, ladderGroups } from '../src/domain/gasStyle.ts';
import type { GasStyleContext } from '../src/domain/gasStyle.ts';
import { GAS_REVIEW_CASES } from '../src/domain/gasReviewCatalog.ts';
import { predictGreenGasGiant } from '../src/domain/greenGasGiant.ts';
import type { GasClassKey } from '../src/domain/gasGiantPhysics.ts';
import {
  GAS_RELIEF_TILT_CAP, gasCloudShadow, gasReliefDepth, gasReliefParams, gasReliefTilt, gasSlantAttenuation, gasTerminatorGate
} from '../src/domain/gasRelief.ts';
import { gasStyleKey } from '../src/domain/gasStyle.ts';
import { gasDecodeSrgb, gasStormGeometry } from '../src/domain/gasAppearance.ts';
import { GAS_COLUMN_OUTPUT, GAS_RELIEF_DECLARATIONS, gasReliefOf } from '../src/rendering/gasMaterial.ts';
import { GAS_GPU_FRAGMENT, GAS_GPU_PROTOTYPE_VERSION, gasGpuInputs } from '../src/rendering/gasGpuPrototype.ts';
import type { BodyRecord, RawScan } from '../src/domain/types.ts';

const address = '10477373803';
const recipeOf = (scan: RawScan, id = 30, at = address) => {
  const b: BodyRecord = { id, name: 'Test ' + id, kind: 'Planet', scan: { event: 'Scan', BodyID: id, ...scan } };
  return gasRecipe(b, classifyAppearance(b), at)!;
};
const ctx: GasStyleContext = { baseStorms: 8, hazeAlbedo: [1, 1, 1], deepAlbedo: [1, 1, 1], greenMode: null };
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
// sRGB code -> OKLCH (test-side inverse of the recipe's conversion).
function oklch(rgb: readonly number[]) {
  const lin = rgb.map(c => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  const l = Math.cbrt(0.4122214708 * lin[0] + 0.5363325363 * lin[1] + 0.0514459929 * lin[2]);
  const m = Math.cbrt(0.2119034982 * lin[0] + 0.6806995451 * lin[1] + 0.1073969566 * lin[2]);
  const s = Math.cbrt(0.0883024619 * lin[0] + 0.2817188376 * lin[1] + 0.6299787005 * lin[2]);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L, C: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180 / Math.PI) + 360) % 360 };
}
const KINDS = Object.keys(GAS_REGIONS) as GasClassKey[];

test('gas-layers-4 maps are pinned per family (change only with GAS_ART_VERSION); style epoch frozen', () => {
  assert.equal(GAS_STYLE_EPOCH, 'gas-style-1');
  assert.equal(GAS_GPU_PROTOTYPE_VERSION, 'gas-gpu-layers-3');
  const hashes: Record<string, string> = {};
  for (const { label, scan } of GAS_REVIEW_CASES) hashes[label] = sha(bakeGas(recipeOf(scan).bake, 64, 32));
  // Determinism across calls (no hidden state), and distinct families.
  for (const { label, scan } of GAS_REVIEW_CASES) assert.equal(sha(bakeGas(recipeOf(scan).bake, 64, 32)), hashes[label], label);
  assert.ok(new Set(Object.values(hashes)).size >= GAS_REVIEW_CASES.length - 1);
  const pinned = PINNED_V4;
  assert.equal(Object.keys(pinned).length, GAS_REVIEW_CASES.length, 'every review family is pinned');
  for (const label of Object.keys(pinned)) assert.equal(hashes[label], pinned[label], label);
});

test('style stream is fixed-length: the ladder changes only colour groups, never the other draws', () => {
  for (const kind of KINDS) for (let seed = 1; seed < 40; seed++) {
    const a = gasStyle(kind, seed * 2654435761 >>> 0, null, ctx);
    const pred = predictGreenGasGiant({ PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 137, MassEM: 135, Radius: 63339228 });
    const b = gasStyle(kind, seed * 2654435761 >>> 0, pred, ctx);
    for (const key of ['contrast', 'turbulence', 'mottle', 'stormScale', 'relief', 'calm', 'waveK'] as const) assert.equal(a[key], b[key], kind + key);
    assert.deepEqual(a.groupColors, b.groupColors, kind);
  }
});

test('EDGGG band groups: one band = one colour group; distinct bands keep their depth order; at most three groups', () => {
  const classV = predictGreenGasGiant({ PlanetClass: 'Sudarsky class V gas giant', SurfaceTemperature: 1652.536377, MassEM: 3454.735, Radius: 66480000 });
  assert.deepEqual(ladderGroups(classV), [0, 0, 0, 0, 0, 0, 0]);
  const waterLife = predictGreenGasGiant({ PlanetClass: 'Gas giant with water based life', SurfaceTemperature: 157.416763, MassEM: 46.166, Radius: 49980000 });
  assert.deepEqual(ladderGroups(waterLife), [0, 0, 0, 1, 1, 2, 2]);
  // Four bands (Class I, 110 K, dense) collapse in order to three groups.
  const four = predictGreenGasGiant({ PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 110, MassEM: 5000 * (4 / 3 * Math.PI * 3e7 ** 3) / 5.97219e24, Radius: 3e7 });
  const g = ladderGroups(four)!;
  assert.ok(g.every((x, i) => i === 0 || x >= g[i - 1]) && Math.max(...g) <= 2 && g[0] === 0, String(g));
  assert.equal(ladderGroups(predictGreenGasGiant({ PlanetClass: 'Helium rich gas giant', SurfaceTemperature: 200, MassEM: 100, Radius: 5e7 })), null);
  assert.equal(ladderGroups(null), null);
});

test('class appearance regions: narrow families stay narrow, broad families are diverse; no collapsed variation', () => {
  const sample = (kind: GasClassKey) => Array.from({ length: 96 }, (_, i) => gasStyle(kind, (i + 1) * 2246822519 >>> 0, null, ctx));
  for (const kind of KINDS) {
    const styles = sample(kind), prim = styles.map(s => oklch(s.groupColors[0]));
    // Distinct styles and real spread of lightness and structure (statistical, not frequencies).
    assert.equal(new Set(styles.map(s => JSON.stringify(s))).size, styles.length, kind);
    const sd = (xs: number[]) => { const m = xs.reduce((a, b) => a + b) / xs.length; return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length); };
    assert.ok(sd(prim.map(p => p.L)) > 0.04, kind + ' lightness spread');
    assert.ok(sd(styles.map(s => s.contrast)) > 0.08 && sd(styles.map(s => s.turbulence)) > 0.08, kind + ' structure spread');
    assert.ok(styles.some(s => s.calm) && styles.some(s => !s.calm), kind + ' calm and active worlds');
  }
  const chroma = (kind: GasClassKey) => sample(kind).map(s => oklch(s.groupColors[0]).C);
  assert.ok(Math.max(...chroma('gas2')) < 0.06, 'Class II stays near-neutral');
  assert.ok(Math.max(...chroma('gas5')) < 0.05, 'Class V stays muted');
  for (const p of sample('gas5').map(s => oklch(s.groupColors[0]))) assert.ok(p.L < 0.62, 'Class V never pale/golden');
  for (const p of sample('gas4').map(s => oklch(s.groupColors[0]))) assert.ok(p.h < 60 || p.h > 355, 'Class IV primary is red/maroon/brown: ' + p.h);
  const hues = (kind: GasClassKey) => new Set(sample(kind).map(s => Math.floor(oklch(s.groupColors[0]).h / 45)));
  assert.ok(hues('gas1').size >= 5 && hues('gas3').size >= 4 && hues('helium').size >= 4, 'broad families span several hue sectors');
});

test('every review recipe carries a valid style; Package B fields untouched by it', () => {
  for (const { label, scan } of GAS_REVIEW_CASES) {
    const spec = recipeOf(scan).bake;
    assert.ok(spec.layers?.style && validGasBakeSpec(spec), label);
    const bad: GasBakeSpec = { ...spec, layers: { ...spec.layers!, style: { ...spec.layers!.style!, groups: [0, 0, 0, 0, 0, 0, 9] } } };
    assert.equal(validGasBakeSpec(bad), false, label);
    const other = { ...spec, layers: { ...spec.layers!, style: { ...spec.layers!.style!, contrast: spec.layers!.style!.contrast / 2 } } };
    assert.notEqual(gasSpecKey(other), gasSpecKey(spec), 'style is part of the key');
  }
});

test('gas-layers-4 maps are seamless in longitude and continuous at both poles', () => {
  for (const { scan } of GAS_REVIEW_CASES) {
    const spec = recipeOf(scan).bake;
    for (const v of [0, 0.02, 0.3, 0.5, 0.97, 1]) assert.deepEqual(gasPixel(spec, 0, v), gasPixel(spec, 1, v));
    for (const v of [0, 1]) {
      const ref = gasPixel(spec, 0, v);
      for (const u of [0.13, 0.5, 0.77]) assert.ok(gasPixel(spec, u, v).every((c, i) => Math.abs(c - ref[i]) <= 1), 'pole ' + v);
    }
  }
});

test('gas-layers-4 Green Gas Giants: morphology-specific, integrated with the clouds, band-limited emission', () => {
  assert.deepEqual([...GGG_MODE_STRENGTH_V3], [0.68, 0.8, 0.85, 0.85, 0.85, 0.7]);
  assert.deepEqual(GGG_EMISSION_THRESHOLDS.map(t => [...t]), [[0.55, 0.95], [0.25, 0.9], [0.56, 1], [0.3, 0.85], [0.15, 0.95], [0.3, 0.9]]);
  assert.equal(GGG_MODES[4], 'selective'); assert.equal(GGG_MODES[5], 'storm-centres');
  // gasStyle enforces the storm-centre vortex floor, also on calm worlds, and only for mode 5.
  for (let seed = 1; seed < 60; seed++) {
    const five = gasStyle('waterLife', seed * 7919 >>> 0, null, { ...ctx, baseStorms: 1, greenMode: 5 });
    assert.ok(five.storms >= GGG_STORM_CENTRE_MIN_STORMS && five.greenStrength === GGG_MODE_STRENGTH_V3[5]);
    const four = gasStyle('waterLife', seed * 7919 >>> 0, null, { ...ctx, baseStorms: 1, greenMode: 4 });
    assert.ok(four.storms < GGG_STORM_CENTRE_MIN_STORMS);
    assert.equal(gasStyle('waterLife', seed * 7919 >>> 0, null, ctx).greenStrength, 0);
  }
  const m17: RawScan = { PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 133.998352, MassEM: 220.366837, Radius: 66635716, RotationPeriod: 1e5 };
  const base = recipeOf(m17).bake;
  const withMode = (mode: number, coverage = 0.2): GasBakeSpec => {
    const l = base.layers!, st = l.style!;
    const storms = mode === 5 ? Math.max(st.storms, GGG_STORM_CENTRE_MIN_STORMS) : st.storms;
    return { ...base, layers: { ...l, greenMode: mode, greenCoverage: coverage, emission: 0.6, style: { ...st, storms, greenStrength: GGG_MODE_STRENGTH_V3[mode] } } };
  };
  const stats = (spec: GasBakeSpec, w = 256, h = 128) => {
    const px = bakeGas(spec, w, h);
    let emissive = 0, green = 0, jumps = 0, pairs = 0;
    const lums: number[] = [];
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 250) emissive++;
      if (px[i + 1] > px[i] + 25 && px[i + 1] > px[i + 2] + 25) { green++; lums.push(px[i] * 0.2126 + px[i + 1] * 0.7152 + px[i + 2] * 0.0722); }
    }
    // Neighbouring-texel emission steps (source aliasing), measured where any of
    // the pair emits: absolute (> 64/255) and peak-relative (> 0.35 peak) step
    // rates, the 99th-percentile step and, separately, the longitude-wrap column.
    const steps: number[] = [];
    const em = (x: number, y: number) => 255 - px[(y * w + ((x + w) % w)) * 4 + 3];
    let peak = 0, wrap = 0, rel = 0;
    for (let i = 3; i < px.length; i += 4) peak = Math.max(peak, 255 - px[i]);
    for (let y = 0; y < h; y++) {
      wrap = Math.max(wrap, Math.abs(em(w - 1, y) - em(0, y)));
      for (let x = 0; x < w; x++) {
        const a = em(x, y), c = em(x + 1, y), d = y + 1 < h ? em(x, y + 1) : a;
        if (a > 8 || c > 8 || d > 8) {
          pairs++; const m = Math.max(Math.abs(a - c), Math.abs(a - d)); steps.push(m);
          if (m > 64) jumps++; if (m > 0.35 * peak) rel++;
        }
      }
    }
    steps.sort((p, q) => p - q);
    const mean = lums.reduce((t, v) => t + v, 0) / Math.max(1, lums.length);
    const sd = Math.sqrt(lums.reduce((t, v) => t + (v - mean) ** 2, 0) / Math.max(1, lums.length));
    return { emissive: emissive / (w * h), green: green / (w * h), pairs, peak, wrap, jumpRate: pairs ? jumps / pairs : 0,
      relRate: pairs ? rel / pairs : 0, p99: steps[Math.floor(steps.length * 0.99)] ?? 0, greenLumSd: sd };
  };
  const all = [0, 1, 2, 3, 4, 5].map(mode => stats(withMode(mode, 0.5), 2048, 1024));
  for (const [mode, st] of all.entries()) {
    assert.ok(st.emissive > 0.0005, GGG_MODES[mode] + ' emits');
    // Green pigment keeps the cloud structure (no flat fill): brightness varies inside green areas.
    assert.ok(st.greenLumSd > 6, GGG_MODES[mode] + ' green brightness sd ' + st.greenLumSd);
  }
  // Band-limited emission (owner aliasing finding; Gemini-strengthened gate):
  // full emission, two predicted-GGG bodies, the 2K map AND the 512 preview.
  const water: RawScan = { PlanetClass: 'Gas giant with water based life', SurfaceTemperature: 176.666702, MassEM: 408.532623, Radius: 75062848, RotationPeriod: 60000 };
  for (const body of [m17, water]) {
    const b2 = recipeOf(body).bake;
    for (const mode of [0, 1, 2, 3, 4, 5]) {
      const l = b2.layers!, st = l.style!;
      const spec = { ...b2, layers: { ...l, greenMode: mode, greenCoverage: 0.5, emission: 1,
        style: { ...st, storms: mode === 5 ? Math.max(st.storms, GGG_STORM_CENTRE_MIN_STORMS) : st.storms, greenStrength: GGG_MODE_STRENGTH_V3[mode] } } };
      const full = stats(spec, 2048, 1024), preview = stats(spec, 512, 256);
      const label = (r: typeof full) => body.PlanetClass + ' ' + GGG_MODES[mode] + ': ' + JSON.stringify({ ...r, greenLumSd: undefined });
      // Never vacuous: every case emits and has measured pairs.
      assert.ok(full.pairs > 1000 && full.peak > 150 && preview.pairs > 100 && preview.peak > 0, label(full) + label(preview));
      // Full map: peak-relative gates (steps > 35 % of the peak are rare; only isolated
      // texels at strong vortex shear remain), p99 below 40 % of the peak, a
      // continuous longitude wrap, plus the absolute gate.
      assert.ok(full.relRate < 0.01 && full.p99 <= 0.4 * full.peak && full.wrap <= 0.3 * full.peak, label(full));
      assert.ok(full.jumpRate < 0.03 && full.p99 <= 90, label(full));
      // 512 preview: absolute gate; its emission ramp is widened, so it is dimmer than
      // the full map (disclosed trade-off) and never brighter.
      assert.ok(preview.jumpRate < 0.03 && preview.p99 <= 90 && preview.peak < 0.5 * full.peak, label(preview));
    }
  }
  // The preview's emission ramp is widened by its texel spacing; the full map is unchanged.
  assert.equal(gasEmissionRampWidening(2048), 0);
  assert.equal(gasEmissionRampWidening(512), 0.6);
  assert.ok(Math.abs(gasEmissionRampWidening(1024) - 0.25) < 1e-12);
  // Morphology coverage ordering: storm centres and selective stay subtle, extensive is widespread.
  assert.ok(all[5].green < all[2].green * 0.25 && all[4].green < all[2].green * 0.4, JSON.stringify(all.map(a => a.green)));
  // Emission only where green dominates: companion-tinted pixels never emit.
  assert.ok(base.layers!.companion > 0, 'fixture has a companion tint');
  for (const mode of [0, 1, 2, 3, 4, 5]) {
    const spec = withMode(mode, 0.6);
    let checked = 0;
    for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) {
      const c = gasPixelRgba(spec, (x + 0.5) / 128, y / 63);   // full-map semantics
      if (c[3] < 250) { checked++; assert.ok(c[1] >= c[0] && c[1] >= c[2], 'non-green emissive pixel in mode ' + mode); }
    }
    assert.ok(checked > 0, 'mode ' + mode + ' emits somewhere');
  }
  // Olive (negative eye depth) storm centres emit too (vortex envelope, not eye sign).
  assert.ok(stats({ ...withMode(5), study: 'olive' as const }).emissive > 0.0005, 'olive storm centres emit');
  // Package B storm centres never emitted (the defect Package C corrected).
  const packageB = { ...withMode(5), layers: { ...withMode(5).layers!, green: 0.35, style: null } };
  assert.equal(stats(packageB).emissive, 0);
});

test('gas-layers-4 storm-centre emission forms spiral arms, not filled ovals', () => {
  // Owner finding: neon ovals. Around each emitting vortex the night emission must
  // vary strongly with angle (two arms), sampled on a ring at 0.55 vortex radii.
  const m17: RawScan = { PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 133.998352, MassEM: 220.366837, Radius: 66635716, RotationPeriod: 1e5 };
  const water: RawScan = { PlanetClass: 'Gas giant with water based life', SurfaceTemperature: 176.666702, MassEM: 408.532623, Radius: 75062848, RotationPeriod: 60000 };
  let rings = 0;
  for (const body of [m17, water]) {
    const b = recipeOf(body).bake, l = b.layers!, st = l.style!;
    const spec: GasBakeSpec = { ...b, layers: { ...l, greenMode: 5, greenCoverage: 0.5, emission: 1,
      style: { ...st, storms: Math.max(st.storms, GGG_STORM_CENTRE_MIN_STORMS), greenStrength: GGG_MODE_STRENGTH_V3[5] } } };
    const g = gasStormGeometry(spec);
    for (let i = 0; i < g.lat.length; i++) {
      if (Math.abs(g.lat[i]) > 1) continue;
      const values: number[] = [];
      for (let k = 0; k < 32; k++) {
        const t = k / 32 * 2 * Math.PI, xx = 0.55 * Math.cos(t), yy = 0.55 * Math.sin(t);
        const lon = g.lon[i] + xx * g.width[i] / Math.cos(g.lat[i]), lat = g.lat[i] + yy * g.height[i];
        const u = ((lon / (2 * Math.PI)) % 1 + 1) % 1, v = Math.min(1, Math.max(0, lat / Math.PI + 0.5));
        values.push(255 - gasPixelRgba(spec, u, v)[3]);
      }
      const mean = values.reduce((a, c) => a + c, 0) / values.length;
      if (mean < 15) continue;   // vortices outside the green concentration
      const sd = Math.sqrt(values.reduce((a, c) => a + (c - mean) ** 2, 0) / values.length);
      rings++;
      assert.ok(sd / mean > 0.3, 'storm ' + i + ' emission ring mean ' + mean.toFixed(1) + ' sd ' + sd.toFixed(1));
    }
  }
  assert.ok(rings >= 2, 'emitting vortices measured: ' + rings);
});

test('ordinary olive/green pigment stays non-emissive', () => {
  const ammonia = recipeOf({ PlanetClass: 'Gas giant with ammonia based life', SurfaceTemperature: 141.137665, MassEM: 86.495, Radius: 53425000, RotationPeriod: 77700 });
  assert.equal(ammonia.ggg?.renderGreen, false);
  const px = bakeGas(ammonia.bake, 128, 64);
  for (let i = 3; i < px.length; i += 4) assert.equal(px[i], 255);
  assert.deepEqual(gasPixelRgba(ammonia.bake, 0.3, 0.5)[3], 255);
});

test('gas-relief-1 CPU reference: nadir unchanged, shadows only toward taller neighbours, bounded tilt', () => {
  assert.equal(gasReliefParams(null), null);
  const p = gasReliefParams(1)!;
  assert.equal(gasSlantAttenuation(p, 1, 1, 1), 1, 'nadir view and sun leave deep regions unchanged');
  assert.ok(gasSlantAttenuation(p, 1, 4, 2) < gasSlantAttenuation(p, 0.2, 4, 2), 'deeper is dimmer at slant');
  assert.equal(gasSlantAttenuation(p, 0, 5, 5), 1, 'high clouds are not attenuated');
  const step = 2 * Math.PI / 2048;
  assert.equal(gasCloudShadow(p, 0.5, 0.2, 0.98, [0.5, 0.5, 0.5]), 1, 'flat field: no shadow');
  assert.ok(gasCloudShadow(p, 0.4, 0.05, 0.999, [0.65, 0.65, 0.65]) < 0.6, 'taller cloud toward a low sun shadows');
  assert.equal(gasCloudShadow(p, 0.5, 0.95, 0.31, [0.54, 0.54, 0.54]), 1, 'high sun over typical relief: no shadow');
  assert.ok(gasCloudShadow(p, 0.5, 0.95, 0.31, [0.54, 0.54, 0.54]) > gasCloudShadow(p, 0.5, 0.1, 0.995, [0.54, 0.54, 0.54]), 'shadows grow toward the terminator');
  assert.equal(gasCloudShadow(p, 0.5, -0.1, 0.99, [1, 1, 1]), 1, 'star below horizon handled by mu0');
  assert.equal(gasCloudShadow(p, 0.4, 0.05, 0.999, [0.65, 0.65, 0.65], 0), 1, 'footprint fade removes shadows');
  // Shadows depend on the matched-mip height difference only (no fixed centre bias).
  assert.equal(gasCloudShadow(p, 0.2, 0.05, 0.999, [0.45, 0.45, 0.45]), gasCloudShadow(p, 0.4, 0.05, 0.999, [0.65, 0.65, 0.65]));
  const [gx, gy] = gasReliefTilt(p, [5, 5], [9, 9], step);
  assert.ok(Math.hypot(gx, gy) <= GAS_RELIEF_TILT_CAP + 1e-12);
  // Terminator gate (C-R3 M1): no light below the horizon unless the cloud is elevated.
  assert.equal(gasTerminatorGate(p, -0.05, 0, 0.02), 0, 'mean/deep cloud: dark past the terminator');
  assert.equal(gasTerminatorGate(p, -0.05, -0.2, 0.02), 0);
  assert.ok(gasTerminatorGate(p, -0.05, 0.2, 0.02) > 0, 'elevated cloud still catches the light');
  assert.equal(gasTerminatorGate(p, 0.5, 0, 0.02), 1);
  assert.ok(gasReliefDepth(0.3) === 0 && gasReliefDepth(0) === 0 && gasReliefDepth(-0.3) === 1);
});

test('relief shader: per-star shadow inside the light loop, ring-shadow hook intact, emission never shadowed', () => {
  const loop = GAS_COLUMN_OUTPUT.indexOf('for ( int i = 0; i < PHYSICAL_LIGHT_MAX'), emission = GAS_COLUMN_OUTPUT.indexOf('gasEmission * gasEmissionMask');
  assert.ok(GAS_COLUMN_OUTPUT.includes('vec3 gasSource = physicalLightColor[ i ] * eclipseVis[ i ];'), 'ring-shadow hook unchanged');
  const lit = GAS_COLUMN_OUTPUT.indexOf('gasLit = 1.0 - gasRelief.z * gasOcc');
  assert.ok(lit > loop && lit < emission, 'cloud shadow is per star');
  assert.ok(!GAS_COLUMN_OUTPUT.slice(emission).includes('gasLit') && !GAS_COLUMN_OUTPUT.slice(emission).includes('gasSlant'), 'emission is not shadowed');
  assert.ok(GAS_RELIEF_DECLARATIONS.includes('textureLod( map'));
  // Relief needs a gas-layers-3/4 style only (independent of the High-only scattering column).
  assert.ok(GAS_COLUMN_OUTPUT.includes('smoothstep( -gasLift,'), 'terminator gate on the direct deck term');
  assert.ok(/gasStep > 0\.0 \? max\( dot\( gasNormal, towardSource \), 0\.0 \) \* smoothstep\( -gasLift, [0-9.]+, gasMuRaw \) : gasMu0;/.test(GAS_COLUMN_OUTPUT),
    'relief off keeps the gas-column-3 deck term exactly');
  assert.ok(GAS_COLUMN_OUTPUT.includes('fwidth( normal )'), 'isotropic footprint (no pole inflation)');
  const r = recipeOf({ PlanetClass: 'Sudarsky class II gas giant', SurfaceTemperature: 213, MassEM: 746, Radius: 77157000, RotationPeriod: 1e5 });
  assert.ok(gasReliefOf(r));
  assert.equal(gasReliefOf(null), null);
});

test('GPU inputs mirror the CPU style: storm count, linear layer colours in depth order, style branch present', () => {
  const r = recipeOf({ PlanetClass: 'Gas giant with water based life', SurfaceTemperature: 157.416763, MassEM: 46.166, Radius: 49980000, RotationPeriod: 1e5 });
  const inputs = gasGpuInputs(r.bake, 64, 32);
  assert.equal(inputs.styleOn.value, 1);
  assert.equal(inputs.stormCount.value, r.bake.layers!.style!.storms);
  assert.ok(GAS_GPU_FRAGMENT.includes('vec4 styled(float u, float v)') && GAS_GPU_FRAGMENT.includes('if(styleOn==1)'));
  // Every style vortex is uploaded (regression: slots beyond spec.storms were zero).
  const st = r.bake.layers!.style!;
  assert.ok(st.storms > r.bake.storms, 'fixture exercises more style vortices than Package B');
  for (let i = 0; i < st.storms; i++) assert.ok(inputs.storms.value[i].z > 0 && inputs.storms.value[i].w > 0, 'vortex ' + i);
  const legacy = gasGpuInputs({ ...r.bake, layers: null }, 64, 32);
  assert.equal(legacy.styleOn.value, 0);
  assert.equal(legacy.stormCount.value, r.bake.storms);
});

test('every style field reaches the bake key', () => {
  const st = recipeOf({ PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 120, MassEM: 135, Radius: 63e6, RotationPeriod: 1e5 }).bake.layers!.style!;
  const key = gasStyleKey(st);
  for (const field of Object.keys(st) as (keyof typeof st)[]) {
    const v = st[field] as unknown;
    let changed: unknown;
    if (typeof v === 'number') changed = v + (Number.isInteger(v) ? 1 : 0.011);
    else if (typeof v === 'boolean') changed = !v;
    else if (typeof v === 'string') changed = v === 'ladder' ? 'seeded' : 'ladder';
    else if (Array.isArray(v) && Array.isArray(v[0])) changed = v.map((c: number[], i: number) => i === 0 ? [(c[0] + 1) % 256, c[1], c[2]] : c);
    else if (Array.isArray(v)) changed = (v as number[]).map((x, i) => i === 0 ? (x + 1) % 256 : x);
    assert.notEqual(gasStyleKey({ ...st, [field]: changed }), key, 'field ' + String(field) + ' missing from the key');
  }
});

test('style stream is fixed-length across class priors (no conditional draws)', () => {
  // The accent share and relief are the last structure draws; a conditional draw
  // earlier would shift them between bodies whose earlier gates differ.
  for (let seed = 1; seed < 200; seed++) {
    const a = gasStyle('gas1', seed * 40503 >>> 0, null, ctx), b = gasStyle('gas1', seed * 40503 >>> 0, null, { ...ctx, baseStorms: 3 });
    assert.equal(a.relief, b.relief); assert.equal(a.billows, b.billows); assert.equal(a.stormProminence, b.stormProminence);
  }
});

test('large high-latitude vortices: seamless at u=0/1, continuous across the antipodal meridian and single-valued at the poles', () => {
  const base = recipeOf({ PlanetClass: 'Sudarsky class III gas giant', SurfaceTemperature: 560, MassEM: 400, Radius: 72e6, RotationPeriod: 4e6 }).bake;
  const st = base.layers!.style!;
  const spec: GasBakeSpec = { ...base, stormSize: 2.5, layers: { ...base.layers!, style: { ...st, storms: 24, stormScale: 1.35, stormAspect: 0.8, stormProminence: 1 } } };
  const g = gasStormGeometry(spec);
  for (let i = 0; i < g.lon.length; i++) {
    // Width cap: r2 > 12 at |dlon| = pi.
    const r2 = (Math.PI * Math.cos(g.lat[i]) / g.width[i]) ** 2;
    assert.ok(r2 > 12, 'vortex ' + i + ' reaches the antipode');
    // Antipodal meridian: neighbouring samples across lon_i + pi differ smoothly.
    const u = ((g.lon[i] + Math.PI) / (2 * Math.PI)) % 1, v = g.lat[i] / Math.PI + 0.5;
    // A tear is a jump that survives a vanishing step (continuous detail shrinks with it).
    const a = gasPixelRgba(spec, (u - 1e-7 + 1) % 1, v), b = gasPixelRgba(spec, (u + 1e-7) % 1, v);
    assert.ok(a.every((c, k) => Math.abs(c - b[k]) <= 1), 'tear at vortex ' + i + ': ' + a + ' vs ' + b);
  }
  for (const v of [0, 1]) {
    const ref = gasPixelRgba(spec, 0, v);
    for (const u of [0.1, 0.37, 0.5, 0.81]) assert.ok(gasPixelRgba(spec, u, v).every((c, k) => Math.abs(c - ref[k]) <= 1), 'pole ' + v + ' u ' + u);
  }
  for (const v of [0.05, 0.5, 0.95]) assert.deepEqual(gasPixelRgba(spec, 0, v), gasPixelRgba(spec, 1, v));
});

test('a real storm-centre GGG recipe emits from its vortex cores, with at least the minimum vortex count', () => {
  const T0 = { PlanetClass: 'Gas giant with water based life', SurfaceTemperature: 210, MassEM: 389.048157, Radius: 74_427_544, RotationPeriod: 1e5 };
  let found = null;
  for (let id = 1; id < 3000 && !found; id++) {
    const r = recipeOf(T0, id, '18446744073709550002');
    if (r.ggg?.renderGreen && r.bake.layers!.greenMode === 5) found = r;
  }
  assert.ok(found, 'a storm-centre body exists');
  const st = found.bake.layers!.style!;
  assert.ok(st.storms >= GGG_STORM_CENTRE_MIN_STORMS && st.greenStrength === GGG_MODE_STRENGTH_V3[5]);
  const px = bakeGas(found.bake, 256, 128);
  let emissive = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] < 250) emissive++;
  assert.ok(emissive > 0, 'storm-centre GGG emits');
});

test('GPU inputs carry the exact CPU style values (depth-ordered layer colours, vortex style, thresholds, overrides)', () => {
  const r = recipeOf({ PlanetClass: 'Sudarsky class IV gas giant', SurfaceTemperature: 1138, MassEM: 2771, Radius: 69.8e6, RotationPeriod: 1.35e5 });
  const l = r.bake.layers!, st = l.style!, inputs = gasGpuInputs(r.bake, 64, 32);
  for (let j = 0; j < 7; j++) {
    const c = st.groupColors[st.groups[6 - j]], v = inputs.layerColor.value[j];
    for (const [k, comp] of (['x', 'y', 'z'] as const).entries()) assert.ok(Math.abs(v[comp] - gasDecodeSrgb(c[k]) * (1 + l.tones[6 - j])) < 1e-12);
  }
  const g = gasStormGeometry(r.bake);
  for (let i = 0; i < st.storms; i++) { assert.equal(inputs.stormStyle.value[i].x, g.tint[i]); assert.equal(inputs.stormStyle.value[i].y, g.weight[i]); }
  assert.deepEqual(inputs.hazeP.value.toArray().slice(0, 3), [...st.layerHaze]);
  assert.deepEqual(inputs.deepP.value.toArray().slice(0, 3), [...st.layerDeep]);
  assert.equal(inputs.greenQ.value.y, l.greenLayer, 'green placement keeps the Package B convention');
  assert.deepEqual(inputs.emitThresholds.value.toArray(), [...GGG_EMISSION_THRESHOLDS[l.greenMode], 0, 0]);
  assert.equal(inputs.styleE.value.x, st.billows);
  assert.equal(inputs.styleD.value.z, (0.55 + 0.45 * st.turbulence) * (st.calm ? 0.5 : 1));
});

// Pinned once the art was tuned (64x32 bakes). Change only with GAS_ART_VERSION.
const PINNED_V4: Record<string, string> = {
  'Class I': '8dd103a2c0de3e00e63c35088a710cb161c5cd1523770183eee5fa1ed64736da',
  'Class II': '6644a0199f258a5de6fffb369a276077bf592c7b93ebc6ab3595ba2297aa58f1',
  'Class III - rose': 'eaad4e875cb2703b4ae06432047d735a3226b47b4667cc78fb38e10e3bdbd5b4',
  'Class III - indigo': '2d4a7b486e66dee51529d8f9295e86d324b960e0741ca1101cff1056a0483b5b',
  'Class IV': 'cc21fa175811e25c510290bcd4eef27cda5d2d65ade5af82aaf20e9bf75be168',
  'Class V': 'a1694aadb93f98f3e58e475f4e8d6b5ab94e7885007d66b80e0452ceef552ade',
  'Ammonia life': '9692e14ba766e0031aa5fa04a455fb84d4f181e1732172323b482a5505b7fb27',
  'Water life - copper': 'f1c5f962590831f7b18e5b0ab84b16bbda6d01b16fd7fc18ec4d98358db78040',
  'Water life - slate': '81db01479d3ec9bde78e142a9b6463ca08dba2b8af96a4836838ed5324a56a06',
  'Helium': '24e563383ee45546e1e826fbc3660cdfb4adbcbf626dff6e651fa937e43b751c',
  'Helium rich': '8061f746a9398e271a8c59180b1aee06853e630a13d65d1b45f4eb6b61a83405',
  'Water giant': '6753b832ed42b7956cdbaa5db62bf8a95da0705cb54e76cb9bb1a967353fef66',
  'Incomplete data': 'dfdbfd81a23cbcd8c16142b89680916c9addef4173075142b703dc943ef17100'
};

test('inspector model notes disclose illustrative per-giant art and display-exaggerated, brightness-derived relief', async () => {
  const { buildBodyModelNotes } = await import('../src/rendering/bodyModelNotes.ts');
  const { buildHierarchy } = await import('../src/domain/hierarchy.ts');
  const star = { id: 1, name: 'S', kind: 'Star' as const, scan: { event: 'Scan', BodyID: 1, StarType: 'G', StellarMass: 1, Radius: 6.96e8, SurfaceTemperature: 5772 } };
  const giant = { id: 2, name: 'G', kind: 'Planet' as const, scan: { event: 'Scan', BodyID: 2, Parents: [{ Star: 1 }], PlanetClass: 'Sudarsky class I gas giant',
    SurfaceTemperature: 124, MassEM: 4.86, Radius: 18848346, SurfaceGravity: 5.45, RotationPeriod: 127462, SemiMajorAxis: 1.5e11, OrbitalPeriod: 3.15e7 } };
  const tree = buildHierarchy({ address, name: 'T', bodies: [star, giant] } as never);
  const note = buildBodyModelNotes({ body: tree.nodes.get(2)!, lightingTree: tree, systemAddress: address, surfaceMode: 'm3-preview', simTime: Date.parse('2026-12-05T00:00:00Z'),
    planetDisplayMode: 'physical', brownEnhanced: false, youngEnvironment: false, evolvedEnvironment: false, compactEffects: false, terrestrialLibrary: false })
    .find(n => n.id === 'gas-model')!;
  assert.match(note.detail, /Illustrative: per-giant colours and cloud patterns are original procedural art/);
  assert.match(note.detail, /display-exaggerated and generated from the procedural map’s cloud brightness/);
  assert.match(note.detail, /temperature bands published by the EDGGG community research/, 'Class I with complete inputs uses the ladder');
  // Issue #102 limb haze: the display-thickened shell is disclosed like a terrestrial limb.
  assert.match(note.detail, /limb haze above the cloud tops is drawn by the same atmosphere shell as terrestrial worlds/);
  assert.match(note.detail, /the hydrostatic scale height\) so the limb is resolvable; vertical optical depth unchanged, limb optical depth lower than physical/);
});
