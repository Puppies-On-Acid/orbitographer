import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { offsetAtTime, readOrbit } from '../src/domain/kepler.ts';
import {
  SOLAR_REFERENCE, STEFAN_BOLTZMANN, blackbodyVisibleResponse, cieXyzBar, computeAllIllumination,
  computeSystemIllumination, planckSpectralExitance, stellarSourceFacts, systemSources
} from '../src/domain/stellarRadiometry.ts';
import {
  LIGHTING_DISPLAY, VISIBLE_CALIBRATION_WM2, PHYSICAL_LIGHT_SHADER_SOURCES, displayKey, displayLightSet, meanLightDirection,
  systemLightingExposure, whiteBalanced
} from '../src/rendering/lightingDisplay.ts';
import {
  configurePhysicalLighting, createPhysicalLightUniforms, patchPhysicalLightShader, writePhysicalLights
} from '../src/rendering/physicalLightMaterial.ts';
import { configureGasMaterial } from '../src/rendering/gasMaterial.ts';
import { inspectorFromScene, sceneSpinFrame, setSceneSpin } from '../src/rendering/bodySpin.ts';
import { spinAt } from '../src/domain/spin.ts';
import { DEMO_SYSTEMS } from '../src/domain/demoGallery.ts';
import type { BodyRecord, RawScan, Vector3 } from '../src/domain/types.ts';

const AU = SOLAR_REFERENCE.astronomicalUnitM, RSUN = SOLAR_REFERENCE.radiusM, TSUN = SOLAR_REFERENCE.temperatureK;
const EPOCH = Date.parse('2026-11-18T00:00:00Z');
const ADDRESS = '18446744073709551615'; // > 2^53: must stay decimal text
const close = (actual: number, expected: number, relative = 1e-12, label = '') =>
  assert.ok(Math.abs(actual - expected) <= relative * Math.abs(expected) + 1e-300, `${label} ${actual} != ${expected}`);
const star = (id: number, scan: RawScan = {}): BodyRecord => ({ id, name: 'Star ' + id, kind: 'Star',
  scan: { StarType: 'G', Radius: RSUN, SurfaceTemperature: TSUN, ...scan } });
const planet = (id: number, scan: RawScan = {}): BodyRecord => ({ id, name: 'World ' + id, kind: 'Planet', scan: { PlanetClass: 'Rocky body', Radius: 6e6, ...scan } });
const tree = (bodies: BodyRecord[]) => buildHierarchy({ address: ADDRESS, name: 'Synthetic lighting fixture', bodies });
const at = (entries: [number, Vector3 | null][]) => new Map(entries);
const flux = (radius: number, temperature: number, distance: number) => STEFAN_BOLTZMANN * temperature ** 4 * (radius / distance) ** 2;
const orbit = (parents: Record<string, number>[], axis: number, period: number, extra: RawScan = {}): RawScan => ({
  Parents: parents, SemiMajorAxis: axis, OrbitalPeriod: period, Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0,
  AscendingNode: 0, MeanAnomaly: 0, timestamp: new Date(EPOCH).toISOString(), ...extra
});

// ---- 1. Reference irradiance --------------------------------------------
test('solar reference star at one astronomical unit gives ~1361 W/m^2 bolometric (tolerance 0.1%)', () => {
  const t = tree([star(1), planet(2)]);
  const result = computeSystemIllumination(t, EPOCH, 2, at([[1, { x: 0, y: 0, z: 0 }], [2, { x: AU, y: 0, z: 0 }]]));
  assert.equal(result.status, 'known');
  assert.ok(Math.abs(result.totalBolometricWm2 - 1361) / 1361 < 1e-3, String(result.totalBolometricWm2));
  close(result.totalBolometricWm2, 1361.1632307, 1e-8);
  const facts = stellarSourceFacts(t.nodes.get(1)!)!;
  close(facts.luminosityW!, 3.828e26, 1e-3, 'nominal solar luminosity');
  close(facts.luminosityW! / (4 * Math.PI * AU * AU), result.totalBolometricWm2, 1e-12, 'L/(4 pi d^2)');
  assert.deepEqual(result.contributions[0].directionToSource, { x: -1, y: 0, z: 0 });
});

// ---- 2. Scaling laws ------------------------------------------------------
test('inverse-square distance, radius-squared and temperature-to-the-fourth scaling', () => {
  const F = (scan: RawScan, d: number) => computeSystemIllumination(tree([star(1, scan), planet(2)]), EPOCH, 2,
    at([[1, { x: 0, y: 0, z: 0 }], [2, { x: 0, y: d, z: 0 }]])).totalBolometricWm2;
  const base = F({}, AU);
  close(F({}, 2 * AU), base / 4, 1e-12, '2d');
  close(F({}, 10 * AU), base / 100, 1e-12, '10d');
  close(F({ Radius: 2 * RSUN }, AU), 4 * base, 1e-12, '2R');
  for (const k of [0.5, 1.7, 3]) close(F({ SurfaceTemperature: k * TSUN }, AU), k ** 4 * base, 1e-12, 'kT');
  close(F({ Radius: 0.4 * RSUN, SurfaceTemperature: 3100 }, 0.3 * AU), flux(0.4 * RSUN, 3100, 0.3 * AU), 1e-12);
  // A missing mass never removes a star with valid R, T and position.
  assert.ok(F({ StellarMass: undefined }, AU) > 0);
});

// ---- 3. Additivity, black holes and order independence -------------------
test('two identical stars at equal distance give 2F; a black hole adds zero; order never changes the sum', () => {
  const positions = at([[1, { x: AU, y: 0, z: 0 }], [3, { x: 0, y: AU, z: 0 }], [4, { x: 0, y: 0, z: AU }], [2, { x: 0, y: 0, z: 0 }]]);
  const bodies = [star(1), star(3), star(4, { StarType: 'H', Radius: 30000, SurfaceTemperature: 0, StellarMass: 9 }), planet(2)];
  const forward = computeSystemIllumination(tree(bodies), EPOCH, 2, positions);
  const reversed = computeSystemIllumination(tree([...bodies].reverse()), EPOCH, 2, positions);
  close(forward.totalBolometricWm2, 2 * flux(RSUN, TSUN, AU), 1e-12);
  assert.equal(forward.status, 'known');
  assert.equal(forward.contributing, 2);
  assert.equal(forward.contributions.find(c => c.sourceId === 4)!.status, 'black-hole');
  assert.equal(forward.contributions.find(c => c.sourceId === 4)!.bolometricWm2, 0);
  assert.deepEqual(reversed, forward, 'Map insertion order must not change any value');
  assert.deepEqual(forward.contributions.map(c => c.sourceId), [1, 3, 4]);
  assert.deepEqual(forward.contributions[0].directionToSource, { x: 1, y: 0, z: 0 });
  assert.deepEqual(forward.contributions[1].directionToSource, { x: 0, y: 1, z: 0 });
  // Supermassive spelling likewise contributes nothing, and is not "unknown".
  const smbh = computeSystemIllumination(tree([star(1, { StarType: 'SupermassiveBlackHole', Radius: 1e10, SurfaceTemperature: 0 }), planet(2)]),
    EPOCH, 2, at([[1, { x: 0, y: 0, z: 0 }], [2, { x: AU, y: 0, z: 0 }]]));
  assert.equal(smbh.status, 'known');
  assert.equal(smbh.totalBolometricWm2, 0);
  assert.match(smbh.reason!, /black holes/);
});

// ---- 4. Opposite sides: two separately lit hemispheres -------------------
test('unequal stars on opposite sides light two hemispheres independently (no averaged sun)', () => {
  const t = tree([star(1), star(5, { StarType: 'M', Radius: 0.4 * RSUN, SurfaceTemperature: 3100 }), planet(2)]);
  const result = computeSystemIllumination(t, EPOCH, 2, at([[1, { x: -AU, y: 0, z: 0 }], [5, { x: 0.25 * AU, y: 0, z: 0 }], [2, { x: 0, y: 0, z: 0 }]]));
  const [g, m] = result.contributions;
  assert.deepEqual(g.directionToSource, { x: -1, y: 0, z: 0 });
  assert.deepEqual(m.directionToSource, { x: 1, y: 0, z: 0 });
  close(g.bolometricWm2, flux(RSUN, TSUN, AU), 1e-12);
  close(m.bolometricWm2, flux(0.4 * RSUN, 3100, 0.25 * AU), 1e-12);
  const set = displayLightSet(result, { referenceVisibleWm2: result.totalVisibleXyzWm2[1], sampledBodies: 1, samples: 1 });
  assert.equal(set.lights.length, 2);
  const lambert = (n: Vector3) => set.lights.map(l => Math.max(0, n.x * l.direction.x + n.y * l.direction.y + n.z * l.direction.z) * (l.color[0] + l.color[1] + l.color[2]));
  const west = lambert({ x: -1, y: 0, z: 0 }), east = lambert({ x: 1, y: 0, z: 0 }), pole = lambert({ x: 0, y: 0, z: 1 });
  assert.ok(west[0] > 0 && west[1] === 0, 'G star alone lights the -x hemisphere');
  assert.ok(east[1] > 0 && east[0] === 0, 'M dwarf alone lights the +x hemisphere');
  assert.deepEqual(pole, [0, 0], 'terminator of both lights');
  // The M dwarf is redder than the G star in the display colours.
  const [gl, ml] = set.lights;
  assert.ok(ml.color[0] / ml.color[2] > 2 * gl.color[0] / gl.color[2]);
  // Same gain for every source: colour ratios follow physical visible RGB.
  close(ml.color[1] / gl.color[1], whiteBalanced(m.visibleLinearRgbWm2)[1] / whiteBalanced(g.visibleLinearRgbWm2)[1], 1e-12);
});

// ---- 5. Time-dependent binary and trinary --------------------------------
function trinary() {
  // Eccentric inner G+K pair about barycentre 1; distant M star orbits the
  // root opposite barycentre 1; circumbinary world 10 orbits barycentre 1.
  const outer = 2.5e9 * 3600; // s
  return tree([
    { id: 0, name: 'Root', kind: 'Barycentre', scan: {} },
    { id: 1, name: 'Barycentre 1', kind: 'Barycentre', scan: orbit([{ Null: 0 }], 2e12, outer, { MeanAnomaly: 10 }) },
    star(2, orbit([{ Null: 1 }, { Null: 0 }], 0.6 * AU, 3.2e7, { Eccentricity: 0.4, Periapsis: 20 })),
    star(3, { StarType: 'K', Radius: 0.75 * RSUN, SurfaceTemperature: 4500, ...orbit([{ Null: 1 }, { Null: 0 }], 0.9 * AU, 3.2e7, { Eccentricity: 0.4, Periapsis: 200 }) }),
    star(4, { StarType: 'M', Radius: 0.3 * RSUN, SurfaceTemperature: 3200, ...orbit([{ Null: 0 }], 6e12, outer, { MeanAnomaly: 190 }) }),
    planet(10, orbit([{ Null: 1 }, { Null: 0 }], 3 * AU, 1.6e8, { Eccentricity: 0.1, OrbitalInclination: 12, AscendingNode: 40 }))
  ]);
}
test('binary/trinary irradiance follows the Kepler ephemeris at two UTCs; pause/seek/reset are exact', () => {
  const t = trinary();
  const element = (id: number) => readOrbit(t.nodes.get(id)!.scan).elements!;
  const add = (a: Vector3, b: Vector3) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
  for (const utc of [EPOCH, EPOCH + 97.3 * 86400e3]) {
    const bary = offsetAtTime(element(1), utc);
    const expected = new Map<number, Vector3>([
      [2, add(bary, offsetAtTime(element(2), utc))], [3, add(bary, offsetAtTime(element(3), utc))],
      [4, offsetAtTime(element(4), utc)], [10, add(bary, offsetAtTime(element(10), utc))]
    ]);
    const result = computeSystemIllumination(t, utc, 10);
    assert.equal(result.status, 'known');
    assert.equal(result.contributing, 3);
    let total = 0;
    for (const c of result.contributions) {
      const s = expected.get(c.sourceId)!, p = expected.get(10)!;
      const d = Math.hypot(s.x - p.x, s.y - p.y, s.z - p.z);
      close(c.distanceM!, d, 1e-9, 'distance');
      const node = t.nodes.get(c.sourceId)!.scan;
      close(c.bolometricWm2, flux(node.Radius as number, node.SurfaceTemperature as number, d), 1e-9, 'flux');
      close(c.directionToSource!.x, (s.x - p.x) / d, 1e-9); close(c.directionToSource!.z, (s.z - p.z) / d, 1e-9);
      total += c.bolometricWm2;
    }
    close(result.totalBolometricWm2, total, 1e-12);
    // Exact pause/seek/reset: identical UTC reproduces identical input.
    assert.deepEqual(computeSystemIllumination(t, utc, 10), result);
    assert.deepEqual(computeAllIllumination(t, utc).get(10), result);
  }
  const a = computeSystemIllumination(t, EPOCH, 10), b = computeSystemIllumination(t, EPOCH + 97.3 * 86400e3, 10);
  assert.notEqual(a.totalBolometricWm2, b.totalBolometricWm2, 'flux evolves with orbital phase');
  // Smooth evolution: 1-minute steps change flux by far less than 0.1%.
  for (let k = 0; k < 50; k++) {
    const u = EPOCH + k * 6e5;
    const f0 = computeSystemIllumination(t, u, 10).totalBolometricWm2, f1 = computeSystemIllumination(t, u + 6e4, 10).totalBolometricWm2;
    assert.ok(Math.abs(f1 - f0) / f0 < 1e-3);
  }
  // Extreme time (100000x warp for months, far-future seek) stays finite.
  for (const utc of [EPOCH + 1e5 * 86400e3 * 30, Date.parse('3305-01-01T00:00:00Z')]) {
    const r = computeSystemIllumination(t, utc, 10);
    assert.ok(Number.isFinite(r.totalBolometricWm2) && r.totalBolometricWm2 > 0);
  }
});

// ---- 6. Display-mode / camera invariance ---------------------------------
test('physical lighting depends only on system + UTC, never on LOG/REAL, EXAG/REAL, camera or focus', () => {
  const t = trinary();
  const physical = computeSystemIllumination(t, EPOCH, 10, positionsAt(t, EPOCH, 'linear', 1));
  assert.deepEqual(computeSystemIllumination(t, EPOCH, 10), physical);
  // Sanity: display positions would give a different (wrong) answer.
  const wrong = computeSystemIllumination(t, EPOCH, 10, positionsAt(t, EPOCH, 'logarithmic', 1e9));
  assert.notEqual(wrong.totalBolometricWm2, physical.totalBolometricWm2);
  // The APIs take no display mode at all, and exposure depends on the tree only.
  assert.equal(computeSystemIllumination.length, 3);
  assert.equal(systemLightingExposure.length, 1);
  assert.deepEqual(displayLightSet(physical, systemLightingExposure(t)), displayLightSet(physical, systemLightingExposure(t)));
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  // M3 P6/P8: the same physical-only block also lights rings around stars and asteroid belts.
  // M5 Package D: L/T/Y companion starlight shares the same block.
  const block = scene.slice(scene.indexOf('if (physicalLights.size || starRingViews.size || beltHosts.size || ultracoolBodies.size)'), scene.indexOf('const trackedBefore')).replace(/\/\/.*$/gm, '');
  assert.ok(block.length > 100, 'physical lighting block found');
  // Issue #88: the block builds ONE physical LightingGeometry (exact relative frames; labelled
  // estimates only from the Exploration/Recorded-Data-Only flags, never from a display mode).
  assert.match(block, /const illumination = computeSystemIllumination\(tree, clock, id, geometry\);\s*const lit = starRingLights\(tree, illumination, view\.model, lightingExposure\)/);
  assert.doesNotMatch(block, /displayPositionsAt\(/);
  assert.match(block, /lightingGeometryAt\(tree, clock, \{ estimates \}\)/);
  assert.match(block, /const physical = geometry\.physical/);
  assert.match(block, /beltLightInputs\(tree, illumination, id, lightingExposure,/);
  assert.match(block, /ultracoolLighting\(tree, clock, id, dwarf\.family, dwarf\.temperatureK, lightingExposure, geometry\)/);
  assert.doesNotMatch(block, /modeRef|sizeRef|camera|scaleContext|linearMetresPerUnit/);
  const preview = readFileSync(new URL('../src/rendering/BodyPreview3D.tsx', import.meta.url), 'utf8');
  // Issue #170: every preview consumer uses the same bounded interpolated UTC.
  assert.match(preview, /const previewUtcMs = advanceSimulationClock\(time\.utcMs, elapsed, time\.warp\)\.utcMs/);
  assert.match(preview, /spinAt\(body\.scan, previewUtcMs\)/);
  assert.match(preview, /lightingGeometryAt\(lightingTree, previewUtcMs, \{ estimates \}\)/);
  assert.match(preview, /computeSystemIllumination\(lightingTree, previewUtcMs, body\.id, geometry\)/);
  assert.match(preview, /const utc = previewUtcMs;[\s\S]*?computeSystemIllumination\(lightingTree, utc, body\.id, geometry\)/);
  assert.match(preview, /ultracoolLighting\(lightingTree, previewUtcMs, body\.id,/);
  assert.doesNotMatch(preview, /time\.utcMs \+ elapsed \* time\.warp/);
  // The geometry module itself solves absolute positions in physical metres (never display units).
  const geometrySource = readFileSync(new URL('../src/domain/illuminationGeometry.ts', import.meta.url), 'utf8');
  assert.match(geometrySource, /positionsAt\(tree, utcMs, 'linear', 1\)/);
});

// ---- 7. Missing, invalid, extreme and partial data ----------------------
test('missing/invalid/overflow data and impossible geometry never yield confident irradiance', () => {
  const origin = { x: 0, y: 0, z: 0 }, one = { x: AU, y: 0, z: 0 };
  const single = (scan: RawScan, d: number = AU, planetScan: RawScan = {}) => computeSystemIllumination(
    tree([star(1, scan), planet(2, planetScan)]), EPOCH, 2, at([[1, origin], [2, { x: d, y: 0, z: 0 }]]));
  for (const [scan, kind] of [[{ Radius: undefined }, /Missing Radius/], [{ SurfaceTemperature: undefined }, /Missing SurfaceTemperature/],
    [{ Radius: 0 }, /Invalid Radius/], [{ Radius: -5 }, /Invalid Radius/], [{ SurfaceTemperature: '5772' }, /Invalid SurfaceTemperature/],
    [{ SurfaceTemperature: 1e80 }, /overflow/]] as const) {
    const r = single(scan as RawScan);
    assert.equal(r.status, 'unknown');
    assert.equal(r.totalBolometricWm2, 0);
    assert.match(r.contributions[0].reason!, kind);
  }
  const inside = single({ Radius: 2 * AU });
  assert.equal(inside.contributions[0].status, 'inside-photosphere');
  assert.equal(inside.status, 'unknown');
  const overlap = single({}, RSUN + 1e6, { Radius: 6e6 });
  assert.equal(overlap.contributions[0].status, 'overlapping-target');
  // Partial: one valid star, one unpositioned (under an inferred barycentre).
  const partial = tree([star(1), star(3, orbit([{ Null: 7 }, { Null: 0 }], AU, 3e7)), planet(2)]);
  const p = computeSystemIllumination(partial, EPOCH, 2, at([[1, origin], [2, one], [3, null]]));
  assert.equal(p.status, 'partial');
  assert.equal(p.contributions.find(c => c.sourceId === 3)!.status, 'source-unpositioned');
  assert.ok(partial.nodes.get(7)!.inferred);
  // Unscanned star known only from Parents.
  const unscanned = tree([planet(2, { Parents: [{ Star: 9 }] })]);
  assert.equal(systemSources(unscanned)[0].kind, 'unscanned');
  assert.equal(computeSystemIllumination(unscanned, EPOCH, 2, at([[2, origin], [9, one]])).status, 'unknown');
  // Missing target / unpositioned target / no stars at all.
  assert.equal(computeSystemIllumination(partial, EPOCH, 99).reason, 'Body not in this system');
  assert.equal(computeSystemIllumination(partial, EPOCH, 2, at([[2, null]])).reason, 'Body position unknown at this time');
  assert.equal(computeSystemIllumination(tree([planet(2)]), EPOCH, 2, at([[2, origin]])).reason, 'No star recorded in this system');
  // Identity is preserved exactly; nothing converts the address to Number.
  assert.equal(partial.address, ADDRESS);
  // Very long orbital period and very wide orbit remain finite.
  const wide = tree([star(1), planet(2, orbit([{ Star: 1 }], 1e15, 1e17))]);
  const w = computeSystemIllumination(wide, EPOCH, 2);
  assert.ok(Number.isFinite(w.totalBolometricWm2) && w.totalBolometricWm2 > 0 && w.totalBolometricWm2 < 1e-3);
});

test('compact, cool and hot stars use their own recorded values (no class-based luminosity)', () => {
  const cases: [string, number, number][] = [
    ['N', 11131, 8_273_001], ['DA', 0.013 * RSUN, 24000], ['DOV', 0.024 * RSUN, 150000], ['O', 9.5 * RSUN, 40000],
    ['L', 0.1 * RSUN, 1974], ['T', 0.095 * RSUN, 1273], ['Y', 0.09 * RSUN, 632], ['M_RedSuperGiant', 650 * RSUN, 3550]
  ];
  for (const [type, radius, temperature] of cases) {
    const r = computeSystemIllumination(tree([star(1, { StarType: type, Radius: radius, SurfaceTemperature: temperature }), planet(2)]),
      EPOCH, 2, at([[1, { x: 0, y: 0, z: 0 }], [2, { x: 30 * AU, y: 0, z: 0 }]]));
    close(r.totalBolometricWm2, flux(radius, temperature, 30 * AU), 1e-12, type);
    for (const v of [...r.totalVisibleXyzWm2, ...r.totalVisibleLinearRgbWm2]) assert.ok(Number.isFinite(v) && v >= 0, type);
  }
  // A neutron star is bolometrically bright but nearly invisible; a T dwarf
  // is IR-dominated: neither is treated as a sun-bright visible emitter.
  const n = blackbodyVisibleResponse(8_273_001), t = blackbodyVisibleResponse(1273), sun = blackbodyVisibleResponse(TSUN);
  assert.ok(n.xyzPerWatt[1] < 1e-5 * sun.xyzPerWatt[1]);
  assert.ok(t.xyzPerWatt[1] < 1e-3 * sun.xyzPerWatt[1]);
  assert.ok(t.visibleBandFraction < 1e-3 && sun.visibleBandFraction > 0.4 && sun.visibleBandFraction < 0.5);
});

// ---- 8. Visible spectrum and colour contracts ----------------------------
test('CIE fit and Planck integration reproduce standard colorimetry', () => {
  const sums = [0, 0, 0];
  for (let nm = 360; nm <= 830; nm++) cieXyzBar(nm).forEach((v, k) => { sums[k] += v; });
  for (const s of sums) assert.ok(Math.abs(s - 106.857) / 106.857 < 5e-3, String(s));
  const sun = blackbodyVisibleResponse(TSUN);
  const efficacy = 683 * sun.xyzPerWatt[1];
  assert.ok(efficacy > 88 && efficacy < 96, 'blackbody luminous efficacy ~93 lm/W: ' + efficacy);
  const [x, y, z] = sun.xyzPerWatt, sum = x + y + z;
  assert.ok(Math.abs(x / sum - 0.3264) < 2e-3 && Math.abs(y / sum - 0.3360) < 2e-3);
  // Planck: Wien peak near 502 nm for 5772 K.
  const peak = [480, 490, 500, 510, 520].map(nm => planckSpectralExitance(nm * 1e-9, TSUN));
  assert.ok(peak[2] > peak[0] && peak[2] > peak[4]);
});

test('visible colour is finite, nonnegative, white-balanced at 5772 K and smooth through high temperatures', () => {
  const sun = whiteBalanced(blackbodyVisibleResponse(TSUN).linearRgbPerWatt);
  close(sun[0], sun[1], 1e-12); close(sun[2], sun[1], 1e-12);
  let previous: number[] | null = null;
  for (let t = 50; t < 1e9; t *= 1.01) {
    const r = blackbodyVisibleResponse(t);
    for (const v of [...r.xyzPerWatt, ...r.linearRgbPerWatt, r.visibleBandFraction]) assert.ok(Number.isFinite(v) && v >= 0, String(t));
    const s = r.xyzPerWatt[0] + r.xyzPerWatt[1] + r.xyzPerWatt[2];
    if (t > 1500 && s > 0) {
      const xy = [r.xyzPerWatt[0] / s, r.xyzPerWatt[1] / s];
      if (previous) assert.ok(Math.hypot(xy[0] - previous[0], xy[1] - previous[1]) < 4e-3, 'chromaticity jump at ' + t);
      previous = xy;
    }
  }
  const hot = whiteBalanced(blackbodyVisibleResponse(40000).linearRgbPerWatt), cool = whiteBalanced(blackbodyVisibleResponse(3100).linearRgbPerWatt);
  assert.ok(hot[2] > hot[0] && cool[0] > cool[2]);
  // Hot limit is pale blue-white, not a saturated neon blue.
  const limit = whiteBalanced(blackbodyVisibleResponse(1e8).linearRgbPerWatt);
  assert.ok(limit[0] / limit[2] > 0.2 && limit[1] / limit[2] > 0.35);
});

test('linear-light additivity: per-source visible RGB sums to the total', () => {
  const r = computeSystemIllumination(trinary(), EPOCH, 10);
  for (let k = 0; k < 3; k++) {
    close(r.contributions.reduce((s, c) => s + c.visibleLinearRgbWm2[k], 0), r.totalVisibleLinearRgbWm2[k], 1e-12);
    close(r.contributions.reduce((s, c) => s + c.visibleXyzWm2[k], 0), r.totalVisibleXyzWm2[k], 1e-12);
  }
});

// ---- Display contract ----------------------------------------------------
test('display key is smooth, monotonic and bounded; floor is display-only; no star-count normalisation', () => {
  assert.equal(displayKey(0, 10), 0); assert.equal(displayKey(5, null), 0); assert.equal(displayKey(NaN, 10), 0);
  // A real radiometric reference still maps to the existing display key;
  // arbitrarily faint self-normalised systems no longer do.
  close(displayKey(VISIBLE_CALIBRATION_WM2, VISIBLE_CALIBRATION_WM2), LIGHTING_DISPLAY.keyIrradiance, 1e-12);
  let last = 0;
  for (let x = 1e-8; x < 1e8; x *= 1.1) {
    const value = displayKey(x, 1);
    assert.ok(value > last && Number.isFinite(value));
    last = value;
  }
  const slope = (x: number) => (displayKey(x * 1.000001, 1) - displayKey(x, 1)) / (x * 1e-6);
  close(slope(0.99999), slope(1.00001), 1e-3, 'C1 at the reference');
  const ceiling = LIGHTING_DISPLAY.keyIrradiance * (1 + LIGHTING_DISPLAY.belowReferenceExponent / LIGHTING_DISPLAY.aboveReferenceShoulder);
  assert.ok(displayKey(1e12, 1) < ceiling && displayKey(1e12, 1) > displayKey(1e11, 1), 'bounded, still monotonic near luminous stars');
  assert.ok(LIGHTING_DISPLAY.floorIrradiance < 0.02 * LIGHTING_DISPLAY.keyIrradiance);
  // A second identical star doubles physical light: the key rises; nothing is divided by N.
  const exposure = { referenceVisibleWm2: 100, sampledBodies: 1, samples: 1 };
  const one = computeSystemIllumination(tree([star(1), planet(2)]), EPOCH, 2, at([[1, { x: AU, y: 0, z: 0 }], [2, { x: 0, y: 0, z: 0 }]]));
  const two = computeSystemIllumination(tree([star(1), star(3), planet(2)]), EPOCH, 2,
    at([[1, { x: AU, y: 0, z: 0 }], [3, { x: -AU, y: 0, z: 0 }], [2, { x: 0, y: 0, z: 0 }]]));
  close(two.totalBolometricWm2, 2 * one.totalBolometricWm2, 1e-12);
  assert.ok(displayLightSet(two, exposure).key > displayLightSet(one, exposure).key);
  assert.equal(displayLightSet(two, exposure).lights.length, 2);
  // Unknown light: no direct display sources, only the floor.
  const unknown = computeSystemIllumination(tree([star(1, { Radius: undefined }), planet(2)]), EPOCH, 2, at([[1, { x: AU, y: 0, z: 0 }], [2, { x: 0, y: 0, z: 0 }]]));
  assert.deepEqual(displayLightSet(unknown, exposure).lights, []);
});

test('system exposure is deterministic and time-independent', () => {
  const t = trinary();
  const a = systemLightingExposure(t), b = systemLightingExposure(trinary());
  assert.deepEqual(a, b);
  assert.ok(a.referenceVisibleWm2! > 0 && a.sampledBodies === 1 && a.samples === LIGHTING_DISPLAY.exposureSamples);
  assert.equal(systemLightingExposure(tree([planet(2)])).referenceVisibleWm2, null);
});

// ---- 9. GPU source budget -------------------------------------------------
test('more than the shader budget: brightest keep slots, the rest merge with conserved power and reported error', () => {
  const K = PHYSICAL_LIGHT_SHADER_SOURCES;
  const bodies = [planet(100)];
  const positions = new Map<number, Vector3 | null>([[100, { x: 0, y: 0, z: 0 }]]);
  for (let i = 1; i <= K + 1; i++) {
    bodies.push(star(i, { Radius: RSUN * (1 + i / 10) }));
    const angle = i * 2.1;
    positions.set(i, { x: AU * Math.cos(angle), y: AU * Math.sin(angle), z: 0.2 * AU * i });
  }
  const r = computeSystemIllumination(tree(bodies), EPOCH, 100, positions);
  assert.equal(r.contributing, K + 1);
  const exposure = { referenceVisibleWm2: r.totalVisibleXyzWm2[1], sampledBodies: 1, samples: 1 };
  const set = displayLightSet(r, exposure);
  assert.equal(set.lights.length, K);
  assert.equal(set.merged.sources, 2);
  assert.ok(set.merged.visibleFraction > 0 && set.merged.visibleFraction < 0.25);
  assert.ok(set.merged.directionalError >= 0 && set.merged.directionalError <= 1);
  // Exactly the two faintest visible sources were merged.
  const faintest = [...r.contributions].sort((a, b) => a.visibleXyzWm2[1] - b.visibleXyzWm2[1]).slice(0, 2).map(c => c.sourceId).sort((a, b) => a - b);
  assert.deepEqual(set.lights.at(-1)!.sourceIds, faintest);
  // Total intercepted power (sum of colours) is conserved exactly.
  const shown = set.lights.reduce((s, l) => s + l.color[1], 0);
  const physical = r.contributions.reduce((s, c) => s + whiteBalanced(c.visibleLinearRgbWm2)[1], 0) * set.gain;
  close(shown, physical, 1e-12);
  // Within budget: nothing merged.
  const within = displayLightSet(computeSystemIllumination(tree(bodies.slice(0, K + 1)), EPOCH, 100, positions), exposure);
  assert.equal(within.merged.sources, 0);
  assert.equal(within.lights.length, K);
  // Worst case: two identical merged sources in exactly opposite directions
  // report a directional error of 1 (their mean direction cancels).
  const pair = tree([star(1), star(2), star(3, { Radius: 3 * RSUN }), planet(100)]);
  const opposite = displayLightSet(computeSystemIllumination(pair, EPOCH, 100, at([[100, { x: 0, y: 0, z: 0 }],
    [1, { x: 5 * AU, y: 0, z: 0 }], [2, { x: -5 * AU, y: 0, z: 0 }], [3, { x: 0, y: AU, z: 0 }]])), exposure, 2);
  assert.equal(opposite.merged.sources, 2);
  close(opposite.merged.directionalError, 1, 1e-9);
});

// ---- Renderer bridge ------------------------------------------------------
function physicalShader() {
  const source = THREE.ShaderLib.physical;
  return { uniforms: {}, vertexShader: source.vertexShader, fragmentShader: source.fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
}
test('shader bridge loops over every physical source via RE_Direct (solid) or Lambert (gas), with no scene lights', () => {
  const uniforms = createPhysicalLightUniforms();
  const solid = physicalShader();
  patchPhysicalLightShader(solid, uniforms, 'standard');
  assert.match(solid.fragmentShader, /RE_Direct\( directLight, geometryPosition/);
  assert.match(solid.fragmentShader, /irradiance \+= physicalLightFloor;\s*#include <lights_fragment_end>/);
  assert.match(solid.fragmentShader, /uniform vec3 physicalLightDirection\[PHYSICAL_LIGHT_MAX\]/);
  const gas = physicalShader();
  patchPhysicalLightShader(gas, uniforms, 'diffuse');
  assert.match(gas.fragmentShader, /vec3 outgoingLight = diffuseColor\.rgb \* \( physicalIrradiance \+ vec3\( planetVisibility\( normal \) \) \) \* RECIPROCAL_PI;/);
  assert.doesNotMatch(gas.fragmentShader, /vec3 outgoingLight = totalDiffuse/);
  assert.throws(() => patchPhysicalLightShader({ uniforms: {}, vertexShader: '', fragmentShader: 'void main(){}' } as unknown as THREE.WebGLProgramParametersWithUniforms, uniforms, 'standard'));
  // Materials expose writers that fill the same uniform layout.
  for (const update of [configurePhysicalLighting(new THREE.MeshStandardMaterial()), configureGasMaterial(new THREE.MeshStandardMaterial())]) {
    assert.equal(typeof update, 'function');
  }
  const set = displayLightSet(computeSystemIllumination(trinary(), EPOCH, 10), systemLightingExposure(trinary()));
  const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  writePhysicalLights(uniforms, set, rotation);
  assert.equal(uniforms.physicalLightCount.value, 3);
  const expected = new THREE.Vector3(set.lights[0].direction.x, set.lights[0].direction.y, set.lights[0].direction.z).applyQuaternion(rotation);
  assert.ok(uniforms.physicalLightDirection.value[0].distanceTo(expected) < 1e-12);
  assert.ok(uniforms.physicalLightColor.value.slice(3).every(c => c.lengthSq() === 0));
  close(uniforms.physicalLightFloor.value.x, LIGHTING_DISPLAY.floorIrradiance, 1e-12);
  writePhysicalLights(uniforms, null);
  assert.equal(uniforms.physicalLightCount.value, 0);
  // Orrery and inspector source: no point/ambient/studio lights for planets.
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(scene, /new THREE\.(PointLight|AmbientLight|DirectionalLight|HemisphereLight|SpotLight)/);
  // Solid planets use the same bridge, wrapped by the Priority 5 atmosphere only when recorded optics exist.
  // M3 P6: a ringed host also receives its own ring shadow (null for ringless bodies).
  // v0.5.6: the Atmospheres & clouds switch joins the DEV review A/B (atmosphereOn).
  // Issue #102: the gas program also receives its (illustrative) emission colour.
  assert.match(scene, /surface\.gas \? configureGasMaterial\(material, ringShadow, atmosphereOn \? surface\.gas\.optics : null, gasEmissionColor\(surface\.gas\), gasReliefOf\(surface\.gas\)\)\s*: optics \? configureAtmosphericLighting\(material, optics, 'surface', 1, ringShadow, surface\.aerosol\) : configurePhysicalLighting\(material, ringShadow\)/);
  assert.match(scene, /const atmosphereOn = reviewAtmosphere && plan\.atmospheres;/);
  assert.match(scene, /renderer\.toneMappingExposure = LIGHTING_DISPLAY\.toneMappingExposure;/);
  const preview = readFileSync(new URL('../src/rendering/BodyPreview3D.tsx', import.meta.url), 'utf8');
  assert.match(preview, /if \(!planet\) \{\s*\/\/ Stellar photospheres/);
  assert.match(preview, /if \(planet\) renderer\.toneMappingExposure = LIGHTING_DISPLAY\.toneMappingExposure;/);
  assert.match(preview, /withEclipses\(planetaryDisplay\(lightSet, planetDisplayRef\.current\), body\.id,/);
  assert.match(preview, /updatePhysicalLight\(eclipsed, inspectorRotation\)/);
});

test('inspector frame lights exactly the same surface points as the orrery at the same UTC', () => {
  const scans: RawScan[] = [
    { RotationPeriod: 86400 },
    { OrbitalInclination: 35, AscendingNode: -120, AxialTilt: Math.PI / 9, RotationPeriod: 400 },
    { OrbitalInclination: 171, AscendingNode: 77, AxialTilt: -1.2, RotationPeriod: -51234 },
    { OrbitalInclination: 3, AscendingNode: 300, AxialTilt: 0.4 }
  ];
  const directions = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-0.3, 0.8, 0.52).normalize(), new THREE.Vector3(0, 0, -1)];
  for (const scan of scans) {
    const frame = sceneSpinFrame(scan), toInspector = inspectorFromScene(frame);
    for (const utc of [EPOCH, EPOCH + 123456789]) {
      const orrery = setSceneSpin(new THREE.Quaternion(), frame, scan, utc);
      const pose = spinAt(scan, utc);
      // BodyPreview3D: axis.rotation.z = tilt; model.rotation.y = spin angle.
      const inspector = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, pose.tiltRad ?? 0))
        .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, pose.angleRad, 0)));
      for (const d of directions) {
        const localOrrery = d.clone().applyQuaternion(orrery.clone().invert());
        const localInspector = d.clone().applyQuaternion(toInspector).applyQuaternion(inspector.clone().invert());
        assert.ok(localOrrery.distanceTo(localInspector) < 1e-9, JSON.stringify(scan));
      }
    }
  }
  const set = displayLightSet(computeSystemIllumination(trinary(), EPOCH, 10), systemLightingExposure(trinary()));
  const mean = meanLightDirection(set)!;
  assert.ok(Math.abs(Math.hypot(mean.x, mean.y, mean.z) - 1) < 1e-12);
});

// ---- Representative approved demos ---------------------------------------
test('Lucent Crown, Vermilion Reach and Cobalt Throne worlds receive known multi-star light', () => {
  const expectations: [string, number][] = [['Lucent Crown · DEMO', 3], ['Vermilion Reach · DEMO', 3], ['Cobalt Throne · DEMO', 2]];
  for (const [name, stars] of expectations) {
    const system = DEMO_SYSTEMS.find(s => s.name === name)!;
    const t = buildHierarchy(system);
    const exposure = systemLightingExposure(t);
    assert.ok(exposure.referenceVisibleWm2! > 0, name);
    for (const utc of [EPOCH, EPOCH + 3650 * 86400e3]) {
      for (const [id, r] of computeAllIllumination(t, utc)) {
        if (r.status === 'unknown') continue; // the unscanned candidate body is not a Planet; moons included
        assert.equal(r.status, 'known', name + ' ' + id);
        assert.equal(r.contributing, stars, name + ' ' + id);
        assert.ok(Number.isFinite(r.totalBolometricWm2) && r.totalBolometricWm2 > 0);
        const set = displayLightSet(r, exposure);
        assert.equal(set.lights.length, stars);
        assert.ok(set.key > 0 && set.key < 6 * LIGHTING_DISPLAY.keyIrradiance);
      }
    }
  }
});
