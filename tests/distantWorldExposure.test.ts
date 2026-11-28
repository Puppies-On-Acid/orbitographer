import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { DEMO_SYSTEM } from '../src/domain/demo.ts';
import { SOLAR_REFERENCE, STEFAN_BOLTZMANN, computeSystemIllumination } from '../src/domain/stellarRadiometry.ts';
import {
  LIGHTING_DISPLAY, MAX_OBSERVER_GAIN, MAX_VISIBLE_DISPLAY_GAIN, MIN_ADAPTED_REFERENCE_RATIO, OBSERVER_ADAPTATION,
  VISIBLE_CALIBRATION_WM2, displayKey, displayLightSet, observerAdaptation, systemLightingExposure, whiteBalanced
} from '../src/rendering/lightingDisplay.ts';
import type { DisplayLightSet, SystemExposure } from '../src/rendering/lightingDisplay.ts';
import { planetaryDisplay, visibilityStrength } from '../src/rendering/planetVisibility.ts';
import { beltLightInputs, beltParticleRadiance } from '../src/rendering/asteroidBeltShading.ts';
import { BELT_VERTEX_SHADER } from '../src/rendering/asteroidBeltView.ts';
import type { BodyRecord, BodyTree, RawScan, Vector3 } from '../src/domain/types.ts';

/**
 * Regression (2026-11-19, owner report): a planet ~30 AU from a G+K binary
 * rendered black in Physical mode. The physical irradiance was correct; the
 * ADR-0022 display bound fixed the camera at 1 AU solar daylight with no
 * observer adaptation, so ~1/1000 of daylight became key ~0.004 of 5.
 * Fix: a bounded, partial, time-independent observer exposure per system.
 * All fixtures are SYNTHETIC (nominal solar values; no journal data).
 */
const AU = SOLAR_REFERENCE.astronomicalUnitM, RSUN = SOLAR_REFERENCE.radiusM, TSUN = SOLAR_REFERENCE.temperatureK;
const K = LIGHTING_DISPLAY.keyIrradiance;
const EPOCH = Date.parse('2026-11-19T00:00:00Z');
const ADDRESS = '18446744073709551615'; // > 2^53: decimal text only
const close = (actual: number, expected: number, relative = 1e-12, label = '') =>
  assert.ok(Math.abs(actual - expected) <= relative * Math.abs(expected) + 1e-300, `${label} ${actual} != ${expected}`);
const flux = (radius: number, temperature: number, distance: number) => STEFAN_BOLTZMANN * temperature ** 4 * (radius / distance) ** 2;
const luma = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
/** K4-like companion with exactly 0.25 nominal solar luminosity. */
const K_TEMP = 4524, K_RADIUS = RSUN * 0.5 * (TSUN / K_TEMP) ** 2;
const G_SCAN: RawScan = { StarType: 'G', Radius: RSUN, SurfaceTemperature: TSUN };
const K_SCAN: RawScan = { StarType: 'K', Radius: K_RADIUS, SurfaceTemperature: K_TEMP };
const PLANET: RawScan = { PlanetClass: 'High metal content body', Radius: 6e6 };
const orbit = (parents: Record<string, number>[], axis: number, period: number, extra: RawScan = {}): RawScan => ({
  Parents: parents, SemiMajorAxis: axis, OrbitalPeriod: period, Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0,
  AscendingNode: 0, MeanAnomaly: 0, timestamp: new Date(EPOCH).toISOString(), ...extra
});
const tree = (bodies: BodyRecord[]) => buildHierarchy({ address: ADDRESS, name: 'SYNTHETIC distant-world exposure', bodies });
const star = (id: number, scan: RawScan): BodyRecord => ({ id, name: 'Synthetic star ' + id, kind: 'Star', scan });
const world = (id: number, scan: RawScan): BodyRecord => ({ id, name: 'Synthetic world ' + id, kind: 'Planet', scan });

/** One star (at the root barycentre) and one circular world at `distanceM`. */
function single(starScan: RawScan, distanceM: number, extraWorld: RawScan = {}, more: BodyRecord[] = []): BodyTree {
  return tree([
    { id: 0, name: 'Root', kind: 'Barycentre', scan: {} },
    star(1, { ...starScan, ...orbit([{ Null: 0 }], 1, 1e9) }),
    world(10, { ...PLANET, ...orbit([{ Star: 1 }, { Null: 0 }], distanceM, 3.15e7 * (distanceM / AU) ** 1.5, extraWorld) }),
    ...more
  ]);
}
/** A close G+K pair about root barycentre 0 and a circumbinary world at 30 AU. */
function circumbinary(stars: ('G' | 'K')[] = ['G', 'K']): BodyTree {
  return tree([
    { id: 0, name: 'Barycentre', kind: 'Barycentre', scan: {} },
    ...(stars.includes('G') ? [star(2, { ...G_SCAN, ...orbit([{ Null: 0 }], 0.04 * AU, 2.6e6) })] : []),
    ...(stars.includes('K') ? [star(3, { ...K_SCAN, ...orbit([{ Null: 0 }], 0.05 * AU, 2.6e6, { MeanAnomaly: 180 }) })] : []),
    world(10, { ...PLANET, ...orbit([{ Null: 0 }], 30 * AU, 30 ** 1.5 * 3.15e7 / Math.sqrt(1.6), { MeanAnomaly: 90 }) })
  ]);
}
const lightAt = (t: BodyTree, utc = EPOCH) => computeSystemIllumination(t, utc, 10, positionsAt(t, utc, 'linear', 1));
const setFor = (t: BodyTree, utc = EPOCH) => displayLightSet(lightAt(t, utc), systemLightingExposure(t));

test('observer exposure constants derive from the 1 AU calibration, CIECAM02 slope and the photopic limit', () => {
  close(OBSERVER_ADAPTATION.luminousEfficacyLmPerW * VISIBLE_CALIBRATION_WM2, 125_324.5, 1e-5, 'calibration illuminance (lux)');
  close(MIN_ADAPTED_REFERENCE_RATIO, 5 * Math.PI / 683 / VISIBLE_CALIBRATION_WM2, 1e-15);
  close(MIN_ADAPTED_REFERENCE_RATIO, 1.25338e-4, 1e-4);
  close(MAX_OBSERVER_GAIN, MIN_ADAPTED_REFERENCE_RATIO ** -0.8, 1e-15);
  assert.ok(MAX_OBSERVER_GAIN > 1300 && MAX_OBSERVER_GAIN < 1340, 'about +10.4 stops: ' + MAX_OBSERVER_GAIN);
  for (const invalid of [null, undefined, NaN, Infinity, -1, 0]) assert.equal(observerAdaptation(invalid), 1, 'no adaptation without data');
  for (const r of [1, 1.0001, 10, 1e6]) assert.equal(observerAdaptation(r * VISIBLE_CALIBRATION_WM2), 1);
  // Continuous at r = 1 and at the photopic limit; non-increasing in E_a.
  close(observerAdaptation(VISIBLE_CALIBRATION_WM2 * (1 - 1e-12)), 1, 1e-10);
  close(observerAdaptation(VISIBLE_CALIBRATION_WM2 * MIN_ADAPTED_REFERENCE_RATIO * (1 + 1e-12)), MAX_OBSERVER_GAIN, 1e-10);
  assert.equal(observerAdaptation(VISIBLE_CALIBRATION_WM2 * 1e-12), MAX_OBSERVER_GAIN);
  let previousGain = Infinity, previousKey = 0;
  for (let r = 1e-9; r <= 10; r *= 1.07) {
    const a = observerAdaptation(r * VISIBLE_CALIBRATION_WM2);
    const key = displayKey(r * VISIBLE_CALIBRATION_WM2, r * VISIBLE_CALIBRATION_WM2, a);
    assert.ok(a <= previousGain + 1e-9 && a >= 1 && a <= MAX_OBSERVER_GAIN);
    assert.ok(key >= previousKey && key <= K * (1 + 1e-12), 'brighter systems are never displayed darker; never above the daylight key');
    previousGain = a; previousKey = key;
  }
});

test('reported G+K binary at ~30 AU: correct additive irradiance (~2.17x Pluto), two independent sources', () => {
  const both = lightAt(circumbinary()), g = lightAt(circumbinary(['G'])), k = lightAt(circumbinary(['K']));
  assert.equal(both.status, 'known'); assert.equal(both.contributing, 2);
  close(both.totalBolometricWm2, g.totalBolometricWm2 + k.totalBolometricWm2, 1e-12, 'bolometric additivity');
  for (let c = 0; c < 3; c++) {
    close(both.totalVisibleXyzWm2[c], g.totalVisibleXyzWm2[c] + k.totalVisibleXyzWm2[c], 1e-12, 'visible XYZ additivity');
    close(both.totalVisibleLinearRgbWm2[c], g.totalVisibleLinearRgbWm2[c] + k.totalVisibleLinearRgbWm2[c], 1e-12, 'visible RGB additivity');
  }
  // Independent of the renderer: sigma T^4 (R/d)^2 at each star's own distance.
  const positions = positionsAt(circumbinary(), EPOCH, 'linear', 1), p = positions.get(10)!;
  for (const [id, scan] of [[2, G_SCAN], [3, K_SCAN]] as const) {
    const s = positions.get(id)!, d = Math.hypot(s.x - p.x, s.y - p.y, s.z - p.z);
    close(both.contributions.find(c => c.sourceId === id)!.bolometricWm2, flux(scan.Radius as number, scan.SurfaceTemperature as number, d), 1e-12);
  }
  const solar1au = flux(RSUN, TSUN, AU), pluto = flux(RSUN, TSUN, 39.5 * AU);
  close(both.totalBolometricWm2, solar1au * 1.25 / 900, 5e-3, 'owner estimate 1361 x 1.25 / 30^2');
  close(both.totalBolometricWm2 / pluto, 1.25 * 39.5 ** 2 / 900, 5e-3, '~2.17x Pluto');
  const [a, b] = both.contributions;
  const dot = a.directionToSource!.x * b.directionToSource!.x + a.directionToSource!.y * b.directionToSource!.y + a.directionToSource!.z * b.directionToSource!.z;
  assert.ok(dot < 1 - 1e-9, 'each star keeps its own direction');
  // The K star is redder per watt than the G star.
  const ratio = (c: typeof a) => c.visibleLinearRgbWm2[0] / c.visibleLinearRgbWm2[2];
  assert.ok(ratio(both.contributions.find(c => c.sourceId === 3)!) > ratio(both.contributions.find(c => c.sourceId === 2)!));
});

test('the reported planet is no longer crushed to black, and is still displayed dimmer than daylight', () => {
  const t = circumbinary(), illumination = lightAt(t), set = setFor(t), exposure = systemLightingExposure(t);
  const r = exposure.adaptationVisibleWm2! / VISIBLE_CALIBRATION_WM2;
  assert.ok(r > 1e-3 && r < 2e-3, 'about 1/750 of 1 AU solar visible light: ' + r);
  // Before this correction (A = 1) the key was Y x MAX_GAIN ~ 0.007 (black).
  const before = illumination.totalVisibleXyzWm2[1] * MAX_VISIBLE_DISPLAY_GAIN;
  assert.ok(before < 0.01);
  close(set.observerGain, r ** -0.8, 1e-12, 'partial adaptation');
  close(set.key, before * set.observerGain, 1e-12, 'linear display range: exposure only multiplies the camera gain');
  // The world's light at this instant differs slightly from its orbit median (binary motion).
  close(set.key, K * r ** 0.2 * illumination.totalVisibleXyzWm2[1] / exposure.adaptationVisibleWm2!, 1e-9, 'median displayed at K r^0.2, linear about it');
  assert.ok(set.key > 1 && set.key < 0.3 * K, 'readable, yet clearly dimmer than 1 AU daylight: ' + set.key);
  // Physical facts are untouched by the display: same W/m^2 as computed alone.
  assert.deepEqual(lightAt(t), illumination);
  assert.equal(set.floor, 0);
});

test('Earth at 1 AU keeps the approved key; Pluto readable; distant and negligible light darkens monotonically', () => {
  const keys: number[] = [];
  for (const au of [1, 5.2, 30, 39.5, 80, 300, 2000, 20000]) {
    const t = single(G_SCAN, au * AU), set = setFor(t);
    const y = lightAt(t).totalVisibleXyzWm2[1];
    assert.ok(set.gain <= MAX_VISIBLE_DISPLAY_GAIN * MAX_OBSERVER_GAIN * (1 + 1e-12));
    assert.ok(set.key <= K * (1 + 1e-9));
    if (au === 1) { close(set.observerGain, 1, 1e-9); close(set.key, K, 1e-6, 'approved 1 AU daylight key'); }
    if (au === 39.5) {
      close(set.key, K * (y / VISIBLE_CALIBRATION_WM2) ** 0.2, 1e-9);
      assert.ok(set.key > 1 && set.key < 1.3, 'Pluto-distance sunlight readable but dim: ' + set.key);
    }
    if (au >= 2000) {
      assert.equal(set.observerGain, MAX_OBSERVER_GAIN, 'beyond the photopic limit adaptation stops');
      assert.ok(set.key < 0.01, 'genuinely negligible light stays dark: ' + set.key);
    }
    keys.push(set.key);
  }
  for (let i = 1; i < keys.length; i++) assert.ok(keys[i] < keys[i - 1], 'farther is always darker: ' + keys.join(', '));
});

test('one exposure per system: an eccentric orbit keeps inverse-square changes; no pumping over time', () => {
  const t = single(G_SCAN, 30 * AU, { Eccentricity: 0.445 });
  const exposure = systemLightingExposure(t), gain = observerAdaptation(exposure.adaptationVisibleWm2);
  const period = t.nodes.get(10)!.orbit.elements!.periodSec;
  let previous: { y: number; key: number } | null = null, minY = Infinity, maxY = 0;
  for (let k = 0; k < 24; k++) {
    const utc = EPOCH + period * 1000 * k / 24, set = setFor(t, utc), y = lightAt(t, utc).totalVisibleXyzWm2[1];
    assert.equal(set.observerGain, gain, 'time-independent observer exposure');
    if (y <= exposure.referenceVisibleWm2!) close(set.key, y * MAX_VISIBLE_DISPLAY_GAIN * gain, 1e-12, 'linear in absolute light');
    if (previous) assert.equal(Math.sign(set.key - previous.key), Math.sign(y - previous.y), 'display ordering = physical ordering');
    previous = { y, key: set.key }; minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  close(maxY / minY, ((1 + 0.445) / (1 - 0.445)) ** 2, 0.05, 'periapsis/apoapsis contrast survives');
});

test('mixed systems keep approved daylight: an Earth-lit world pins A = 1 and outer worlds keep ADR-0022 values', () => {
  const outer = world(11, { ...PLANET, ...orbit([{ Star: 1 }, { Null: 0 }], 30 * AU, 30 ** 1.5 * 3.15e7) });
  const t = single(G_SCAN, AU, {}, [outer]);
  assert.equal(observerAdaptation(systemLightingExposure(t).adaptationVisibleWm2), 1);
  const illumination = computeSystemIllumination(t, EPOCH, 11);
  const set = displayLightSet(illumination, systemLightingExposure(t));
  assert.equal(set.observerGain, 1);
  assert.equal(set.gain, MAX_VISIBLE_DISPLAY_GAIN, 'outer world exactly as before (Exploration remains the aid)');
  // The approved synthetic Asterion demo is unchanged for every body.
  const asterion = buildHierarchy(DEMO_SYSTEM), e = systemLightingExposure(asterion);
  assert.equal(observerAdaptation(e.adaptationVisibleWm2), 1);
  const physical = positionsAt(asterion, EPOCH, 'linear', 1);
  for (const node of asterion.nodes.values()) if (node.kind === 'Planet') {
    const s = displayLightSet(computeSystemIllumination(asterion, EPOCH, node.id, physical), e);
    assert.equal(s.observerGain, 1);
    const legacy = displayLightSet(computeSystemIllumination(asterion, EPOCH, node.id, physical), { ...e, adaptationVisibleWm2: null });
    assert.deepEqual(s, legacy, node.name + ' display set identical to the unadapted contract');
  }
});

test('Y and T brown dwarfs never produce daylight; the PR #15 red-daylight failure cannot recur', () => {
  const Y: RawScan = { StarType: 'Y', Radius: 0.09 * RSUN, SurfaceTemperature: 632 };
  for (const d of [1.1 * (Y.Radius as number), 0.01 * AU, AU, 100 * AU]) {
    const t = single(Y, d), set = setFor(t);
    assert.equal(lightAt(t).status, 'known');
    assert.ok(set.key < 1e-5, 'Y light stays effectively black: key ' + set.key);
    assert.ok(set.lights.every(l => l.color.every(c => c >= 0 && c < 1e-4)));
    assert.ok(set.observerGain === MAX_OBSERVER_GAIN, 'far below the photopic limit');
  }
  // Realistic T-dwarf planets stay dark.
  const T: RawScan = { StarType: 'T', Radius: 0.1 * RSUN, SurfaceTemperature: 1000 };
  for (const d of [0.005 * AU, 0.02 * AU, 0.5 * AU]) assert.ok(setFor(single(T, d)).key < 0.05, 'T planet at ' + d / AU + ' AU');
  // A warm T/L surface-grazing contrivance is bounded and visibly red, not white daylight.
  const warm: RawScan = { StarType: 'T', Radius: 0.1 * RSUN, SurfaceTemperature: 1273 };
  const hot = setFor(single(warm, 1.1 * (warm.Radius as number)));
  assert.ok(hot.key < 0.5 * K, 'below daylight: ' + hot.key);
  const [r, g, b] = hot.lights[0].color;
  assert.ok(r > 2 * g && r > 20 * b, 'deep-red CIE luminance, never neutral daylight: ' + hot.lights[0].color.join(','));
  // A Y dwarf added to a lit G system changes nothing perceptible.
  const mixed = tree([
    { id: 0, name: 'Root', kind: 'Barycentre', scan: {} },
    star(1, { ...G_SCAN, ...orbit([{ Null: 0 }], AU, 3.15e7) }), star(2, { ...Y, ...orbit([{ Null: 0 }], AU, 3.15e7, { MeanAnomaly: 180 }) }),
    world(10, { ...PLANET, ...orbit([{ Star: 1 }, { Null: 0 }], 30 * AU, 30 ** 1.5 * 3.15e7) })]);
  const lit = setFor(mixed), yLight = lit.lights.find(l => l.sourceIds.includes(2));
  assert.ok(!yLight || luma(yLight.color) < 1e-9 * lit.key, 'Y contribution negligible next to G light');
});

test('missing or invalid stellar data: no adaptation level, no light, no solar substitute', () => {
  for (const bad of [{ Radius: undefined }, { SurfaceTemperature: undefined }, { Radius: -5 }, { SurfaceTemperature: 0 }]) {
    const t = single({ ...G_SCAN, ...bad } as RawScan, 30 * AU), exposure = systemLightingExposure(t), set = setFor(t);
    assert.equal(exposure.adaptationVisibleWm2, null); assert.equal(exposure.referenceVisibleWm2, null);
    assert.equal(set.observerGain, 1); assert.equal(set.key, 0); assert.deepEqual(set.lights, []);
    assert.equal(lightAt(t).status, 'unknown');
  }
  // A partial system adapts only to the light it can resolve.
  const partial = tree([
    { id: 0, name: 'Barycentre', kind: 'Barycentre', scan: {} },
    star(2, { ...G_SCAN, ...orbit([{ Null: 0 }], 0.04 * AU, 2.6e6) }),
    star(3, { StarType: 'K', Radius: K_RADIUS, ...orbit([{ Null: 0 }], 0.05 * AU, 2.6e6, { MeanAnomaly: 180 }) }),
    world(10, { ...PLANET, ...orbit([{ Null: 0 }], 30 * AU, 30 ** 1.5 * 3.15e7) })]);
  assert.equal(lightAt(partial).status, 'partial');
  close(systemLightingExposure(partial).adaptationVisibleWm2!, systemLightingExposure(circumbinary(['G'])).adaptationVisibleWm2!, 1e-3);
});

test('Physical hemispheres: each star lights its own day side, terminators and the night side stay exactly dark', () => {
  // Static geometry: G on +x, K on -x, both at 30 AU from the world.
  const t = circumbinary(), at = new Map<number, Vector3 | null>([[2, { x: 30 * AU, y: 0, z: 0 }], [3, { x: -30 * AU, y: 0, z: 0 }], [10, { x: 0, y: 0, z: 0 }]]);
  const illumination = computeSystemIllumination(t, EPOCH, 10, at);
  const set = planetaryDisplay(displayLightSet(illumination, systemLightingExposure(t)), 'physical');
  assert.equal(set.lights.length, 2); assert.equal(set.visibility!.strength, 0); assert.equal(set.floor, 0);
  const irradiance = (n: Vector3) => set.lights.reduce((sum, l) => sum.map((v, c) => v + l.color[c] * Math.max(0,
    n.x * l.direction.x + n.y * l.direction.y + n.z * l.direction.z)), [0, 0, 0]);
  const gSide = irradiance({ x: 1, y: 0, z: 0 }), kSide = irradiance({ x: -1, y: 0, z: 0 });
  const wb = (id: number) => whiteBalanced(illumination.contributions.find(c => c.sourceId === id)!.visibleLinearRgbWm2);
  for (let c = 0; c < 3; c++) close(gSide[c] / kSide[c], wb(2)[c] / wb(3)[c], 1e-9, 'per-channel physical ratio');
  assert.ok(gSide[0] / gSide[2] < kSide[0] / kSide[2], 'K hemisphere is warmer than the G hemisphere');
  assert.deepEqual(irradiance({ x: 0, y: 1, z: 0 }), [0, 0, 0], 'terminator of both stars');
  assert.deepEqual(irradiance({ x: 0, y: 0, z: -1 }), [0, 0, 0], 'no ambient: a surface facing neither star is dark');
  assert.ok(luma(gSide) > 1, 'the observer-exposed day side is readable');
});

test('Exploration and Physical share direct light and exposure; only Exploration adds the labelled cue', () => {
  const set = setFor(circumbinary());
  const physical = planetaryDisplay(set, 'physical'), exploration = planetaryDisplay(set, 'exploration');
  const { visibility: v1, ...p } = physical, { visibility: v2, ...e } = exploration;
  assert.deepEqual(p, e, 'same direct lights, key, gain and observer exposure');
  assert.equal(v1!.strength, 0); assert.ok(v2!.strength > 0 && v2!.strength < 0.6, 'cue still present but reduced by real light');
  const day = planetaryDisplay(setFor(single(G_SCAN, AU)), 'exploration');
  assert.equal(day.visibility!.strength, 0, 'no cue in daylight');
});

test('exposure is scale-mode, camera and selection independent; shared by orrery, inspector, rings and belts', () => {
  const a = systemLightingExposure(circumbinary()), b = systemLightingExposure(circumbinary());
  assert.deepEqual(a, b);
  assert.equal(observerAdaptation.length, 1, 'a function of the adaptation level only');
  const orrery = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  // Issue #88: one metre-based geometry per frame; the exposure takes the same Exploration-only estimate flag.
  assert.match(orrery, /const geometry = lightingGeometryAt\(tree, clock, \{ estimates \}\);\s*const physical = geometry\.physical;/);
  assert.match(orrery, /const lightingExposure = systemLightingExposure\(tree, estimates\);/);
  const inspector = readFileSync(new URL('../src/rendering/BodyPreview3D.tsx', import.meta.url), 'utf8');
  assert.match(inspector, /systemLightingExposure\(lightingTree, estimates\)/);
  // Stars, coronas and other self-emission keep the shared tone-mapping exposure.
  assert.equal(LIGHTING_DISPLAY.toneMappingExposure, 1.22);
  assert.doesNotMatch(orrery, /toneMappingExposure\s*=\s*[^;]*observer/i);
  // Belts: CPU reference and GLSL apply the same observer gain.
  const t = single(G_SCAN, 30 * AU), exposure = systemLightingExposure(t);
  const inputs = beltLightInputs(t, computeSystemIllumination(t, EPOCH, 1), 1, exposure, 30 * AU);
  assert.equal(inputs.observerGain, observerAdaptation(exposure.adaptationVisibleWm2));
  assert.ok(inputs.observerGain! > 1);
  const shaded = beltParticleRadiance(inputs, { albedo: [0.2, 0.2, 0.2], rho: 1, toHost: { x: 1, y: 0, z: 0 }, toViewer: { x: 1, y: 0, z: 0 }, mode: 'physical' });
  close(shaded.key, displayKey(inputs.host!.y, inputs.referenceY, inputs.observerGain), 1e-12);
  assert.ok(BELT_VERTEX_SHADER.includes('uniform float beltObserverGain;'));
  assert.ok(BELT_VERTEX_SHADER.includes('return min( DISPLAY_KEY * shaped, y * MAX_GAIN * beltObserverGain );'));
});

test('explicit exposures without an adaptation level reproduce the ADR-0022 bound exactly', () => {
  const illumination = lightAt(circumbinary());
  const legacy: SystemExposure = { referenceVisibleWm2: illumination.totalVisibleXyzWm2[1], sampledBodies: 1, samples: 1 };
  const set: DisplayLightSet = displayLightSet(illumination, legacy);
  assert.equal(set.observerGain, 1); assert.equal(set.gain, MAX_VISIBLE_DISPLAY_GAIN);
});

test('Exploration cue: approved dark-environment level is unchanged; readable worlds get less assistance; ordering kept', () => {
  // Y dwarf: the observer exposure is at its cap, yet the cue equals the unadapted (A = 1) cue exactly.
  const Y: RawScan = { StarType: 'Y', Radius: 0.09 * RSUN, SurfaceTemperature: 632 };
  const t = single(Y, 0.01 * AU), adapted = setFor(t);
  const unadapted = displayLightSet(lightAt(t), { ...systemLightingExposure(t), adaptationVisibleWm2: null });
  assert.equal(adapted.observerGain, MAX_OBSERVER_GAIN);
  assert.equal(planetaryDisplay(adapted, 'exploration').visibility!.strength, planetaryDisplay(unadapted, 'exploration').visibility!.strength);
  // The reported world: real light now carries most of the visibility.
  const g = setFor(circumbinary()), legacy = displayLightSet(lightAt(circumbinary()), { ...systemLightingExposure(circumbinary()), adaptationVisibleWm2: null });
  const cueNow = planetaryDisplay(g, 'exploration').visibility!.strength, cueBefore = planetaryDisplay(legacy, 'exploration').visibility!.strength;
  assert.ok(cueNow < cueBefore && cueNow > 0);
  assert.ok(g.key + cueNow > legacy.key + cueBefore, 'Exploration day side is not darker than before');
  // Within one system (fixed A) the neutral day side stays monotonic in physical light.
  for (const a of [1, 239.7, MAX_OBSERVER_GAIN]) {
    let previous = 0;
    for (let k = 1e-22; k < 1e3; k *= 1.04) {
      const day = k + visibilityStrength(k, 'exploration', k / a);
      assert.ok(day >= previous, 'A=' + a + ' k=' + k); previous = day;
      assert.ok(Math.abs(visibilityStrength(k * (1 + 1e-5), 'exploration', k * (1 + 1e-5) / a) - visibilityStrength(k, 'exploration', k / a)) < 1e-4);
    }
  }
  assert.equal(visibilityStrength(5, 'exploration', 5 / 1000), 0, 'daylight-displayed worlds get no cue');
});
