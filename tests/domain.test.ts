import test from 'node:test';
import assert from 'node:assert/strict';
import { solveKepler, compressDistance, compressOffset, offsetAtE, offsetAtTime, readOrbit } from '../src/domain/kepler.ts';
import { buildHierarchy, positionsAt, systemAnchorId } from '../src/domain/hierarchy.ts';
import { LightingGeometry } from '../src/domain/illuminationGeometry.ts';
import { orbitResolutionText, orbitResolution } from '../src/domain/orbitResolution.ts';
import { fitPeriodToThirtySeconds, advanceClock } from '../src/domain/clock.ts';
import { ELITE_YEAR_OFFSET, eliteTimeInput, formatEliteUtc, parseEliteTimeInput } from '../src/domain/eliteTime.ts';
import { spinAt } from '../src/domain/spin.ts';
import { forecastPotentialOverlaps } from '../src/domain/encounters.ts';
import { classifyAppearance, PLANET_VARIANT_IDS, STELLAR_IMAGE_IDS } from '../src/domain/appearance.ts';
import { DEMO_SYSTEM } from '../src/domain/demo.ts';
import { bodyRadiusInScene, displayOffset, metresPerLinearUnit, ringRadiiInScene } from '../src/domain/displayScale.ts';
import { isManualPanDrag, isRightPanHeld, isSceneBodyPick, panSpeedForCloseView } from '../src/domain/cameraInteraction.ts';
import { isAsteroidBeltCluster } from '../src/domain/orbitingBands.ts';
import type { BodyRecord } from '../src/domain/types.ts';

test('Kepler equation convergence near e=1', () => {
  for (const e of [0, 0.6, 0.9, 0.95, 0.99, 0.999, 0.9999]) {
    for (let i = 0; i <= 240; i++) {
      const m = (2 * Math.PI * i) / 240;
      const E = solveKepler(m, e);
      const target = ((m % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      assert.ok(Math.abs(E - e * Math.sin(E) - target) < 1e-10, 'e=' + e + ', m=' + m);
    }
  }
});
test('invalid orbital numbers do not create imaginary positions', () => {
  const missing = readOrbit({ SemiMajorAxis: 1e9, OrbitalPeriod: 10 });
  assert.equal(missing.quality, 'unknown');
  const incomplete = readOrbit({
    SemiMajorAxis: 1e9, Eccentricity: 0, OrbitalInclination: 0,
    Periapsis: 0, AscendingNode: 0, OrbitalPeriod: 1000
  });
  assert.equal(incomplete.quality, 'geometryOnly');
  assert.equal(incomplete.elements, null);
});
test('Elite Dangerous periapsis and ascending-node signs use the ED reference frame', () => {
  const geometry = {
    semiMajorAxis: 1e9, eccentricity: 0, inclinationDeg: 0,
    periapsisDeg: 20, ascendingNodeDeg: 40
  };
  // Independent analytic circular-orbit reference: at M = 0 and i = 0,
  // ED's -20/-40 degree angles put the orbit at -60 degrees in XY.
  const atPeriapsis = offsetAtE(geometry, 0);
  const toleranceM = 1e-3;
  assert.ok(Math.abs(atPeriapsis.x - 5e8) < toleranceM);
  assert.ok(Math.abs(atPeriapsis.y + 1e9 * Math.sqrt(3) / 2) < toleranceM);
  assert.ok(Math.abs(atPeriapsis.z) < toleranceM);
  // At i = 30 degrees, ascending node 90 degrees and M = 90 degrees,
  // the orbit tilts towards +Z, not an inverted surface/plane.
  const inclined = offsetAtE({
    semiMajorAxis: 1e9, eccentricity: 0, inclinationDeg: 30,
    periapsisDeg: 0, ascendingNodeDeg: 90
  }, Math.PI / 2);
  assert.ok(Math.abs(inclined.x - Math.sqrt(3) * 5e8) < toleranceM);
  assert.ok(Math.abs(inclined.z - 5e8) < toleranceM);
});

test('phase timestamp remains distinct from a later sparse Scan event timestamp', () => {
  const scan = { SemiMajorAxis: 1e7, Eccentricity: 0,
    OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0,
    OrbitalPeriod: 1000, MeanAnomaly: 90,
    MeanAnomalyTimestamp: '2026-01-01T00:00:00Z',
    timestamp: '2026-11-13T00:00:00Z' };
  const orbit = readOrbit(scan);
  assert.equal(orbit.quality, 'full');
  assert.equal(orbit.elements!.epochMs, Date.parse('2026-01-01T00:00:00Z'));
  assert.equal(readOrbit({ ...scan, MeanAnomalyTimestamp: 'not-a-time' }).quality, 'geometryOnly');
});

test('circular orbit returns to origin phase after one period', () => {
  const scan = { SemiMajorAxis: 1e9, Eccentricity: 0, OrbitalInclination: 0,
    Periapsis: 0, AscendingNode: 0, MeanAnomaly: 0, OrbitalPeriod: 120,
    timestamp: '2026-11-12T00:00:00Z' };
  const elements = readOrbit(scan).elements!;
  const first = offsetAtTime(elements, elements.epochMs);
  const again = offsetAtTime(elements, elements.epochMs + 120_000);
  assert.ok(Math.abs(first.x - again.x) < 1);
  assert.ok(Math.abs(first.y - again.y) < 1);
});
test('log scale is continuous at zero and does not invent an orbit gap', () => {
  assert.equal(compressDistance(0), 0);
  assert.ok(compressDistance(1) > 0 && compressDistance(1) < 1e-6);
  assert.ok(compressDistance(1e6) < 0.03); // A 1,000-km orbit is no longer 1.7 scene units wide.
  assert.ok(compressDistance(1e8) > compressDistance(1e6));
  assert.throws(() => compressDistance(-1), RangeError);
  assert.throws(() => compressDistance(Number.POSITIVE_INFINITY), RangeError);
});

test('log scale is strictly increasing and retains large-orbit calibration', () => {
  const distances = [0, 1, 1e3, 1e6, 1e7, 1e8, 5e8, 1e9, 1e10, 1e11, 1e14];
  const values = distances.map(compressDistance);
  for (let i = 1; i < values.length; i++) {
    assert.ok(values[i] > values[i - 1], 'distance ' + distances[i]);
  }
  // The smooth allowance saturates near the former 1.7-unit pad at normal moon/planet scales.
  const formerAtOneBillion = 1.7 + 8 * Math.log10(2);
  assert.ok(Math.abs(compressDistance(1e9) - formerAtOneBillion) < 0.001);
  assert.ok(values.at(-1)! / values[3] < 5000);
});

test('log compression preserves orbital direction and parent-relative path alignment', () => {
  const vector = { x: 3e8, y: -4e8, z: 0 };
  const compressed = compressOffset(vector);
  assert.ok(Math.abs(compressed.x / compressed.y - vector.x / vector.y) < 1e-12);
  assert.ok(Math.abs(Math.hypot(compressed.x, compressed.y, compressed.z) -
    compressDistance(5e8)) < 1e-12);

  const tree = buildHierarchy(DEMO_SYSTEM);
  const at = Date.parse('2026-11-12T12:00:00Z');
  const places = positionsAt(tree, at, 'logarithmic');
  const parent = places.get(4)!;
  const child = places.get(5)!;
  const expected = compressOffset(offsetAtTime(tree.nodes.get(5)!.orbit.elements!, at));
  assert.ok(parent && child);
  assert.ok(Math.abs((child.x - parent.x) - expected.x) < 1e-9);
  assert.ok(Math.abs((child.y - parent.y) - expected.y) < 1e-9);
  assert.ok(Math.abs((child.z - parent.z) - expected.z) < 1e-9);
});
test('demo positions real orbiters without inventing belt-cluster coordinates', () => {
  const tree = buildHierarchy(DEMO_SYSTEM);
  assert.equal(tree.nodes.get(1)?.parentId, 0);
  assert.equal(tree.nodes.get(5)?.parentId, 4);
  assert.equal(tree.nodes.get(11)?.parentId, 10);
  assert.equal(tree.nodes.get(12)?.parentId, 2);
  const positions = positionsAt(tree, Date.parse('2026-11-12T12:00:00Z'));
  assert.equal(positions.size, DEMO_SYSTEM.bodies.length);
  for (const [id, point] of positions) {
    const node = tree.nodes.get(id)!;
    if (isAsteroidBeltCluster(node)) {
      // The belt cloud is rendered relative to its star; the journal provides
      // no independent orbital elements or position for this cluster Scan.
      assert.equal(node.orbit.quality, 'unknown');
      assert.equal(point, null, 'belt cluster ' + id + ' must not invent a position');
      assert.ok(positions.get(node.parentId!),
        'belt cluster ' + id + ' must retain its known parent position');
      continue;
    }
    assert.ok(point && Number.isFinite(point.x), 'bad x for ' + id);
    assert.ok(point && Number.isFinite(point.y), 'bad y for ' + id);
    assert.ok(point && Number.isFinite(point.z), 'bad z for ' + id);
  }
});
test('unknown orbital phase does not collapse a planet onto its star', () => {
  const tree = buildHierarchy({
    address: '9007199254740993', name: 'test', bodies: [
      { id: 0, name: 'Star', kind: 'Star', scan: { StarType: 'G' } },
      { id: 1, name: 'Unknown phase', kind: 'Planet',
        scan: { Parents: [{ Star: 0 }], SemiMajorAxis: 1e9, Eccentricity: 0,
          OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0 } }
    ]
  });
  const positions = positionsAt(tree, Date.now());
  assert.equal(positions.get(1), null);
});
test('a synthetic barycentre parent is inferred from a descendant chain', () => {
  const star: BodyRecord = { id: 9, name: 'X', kind: 'Star', scan: {
    Parents: [{ Null: 7 }, { Null: 0 }], SemiMajorAxis: 1e8, Eccentricity: 0,
    OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0, MeanAnomaly: 0,
    OrbitalPeriod: 1000, timestamp: '2026-11-12T00:00:00Z'
  }};
  const tree = buildHierarchy({ address: '9', name: 'test', bodies: [star] });
  assert.equal(tree.nodes.get(7)?.parentId, 0);
  assert.equal(tree.nodes.get(9)?.parentId, 7);
});
test('fit-to-30 affects one shared clock, allows very large warp', () => {
  const speed = fitPeriodToThirtySeconds(31_557_600);
  assert.equal(speed, 1_051_920);
  assert.equal(advanceClock(1000, 30_000, speed!), 31_557_601_000);
  assert.equal(fitPeriodToThirtySeconds(null), null);
});
test('appearance manifest covers 212 planet and 27 star IDs', () => {
  assert.equal(PLANET_VARIANT_IDS.length, 212);
  assert.equal(new Set(PLANET_VARIANT_IDS).size, 212);
  assert.equal(STELLAR_IMAGE_IDS.length, 27);
});
test('water/ammonia/helium giant families do not overlap', () => {
  const make = (name: string): BodyRecord => ({
    id: 1, kind: 'Planet', name, scan: { PlanetClass: name }
  });
  assert.ok(classifyAppearance(make('Gas giant with ammonia based life')).preset.startsWith('GGA'));
  assert.ok(classifyAppearance(make('Gas giant with water based life')).preset.startsWith('GGW'));
  assert.ok(classifyAppearance(make('Helium rich gas giant')).preset.startsWith('GGH'));
  assert.ok(classifyAppearance(make('Water giant')).preset.startsWith('WTG'));
});

test('multiple unattached stars are not all invented at the system origin', () => {
  const tree = buildHierarchy({
    address: '70', name: 'partial',
    bodies: [
      { id: 0, name: 'Primary', kind: 'Star', scan: { StarType: 'G' } },
      { id: 9, name: 'Unresolved secondary', kind: 'Star', scan: { StarType: 'M' } }
    ]
  });
  const positions = positionsAt(tree, Date.now());
  assert.deepEqual(positions.get(0), { x: 0, y: 0, z: 0 });
  assert.equal(positions.get(9), null);
});


test('linear scale preserves real distances and relative moon separations', () => {
  const tree = buildHierarchy(DEMO_SYSTEM);
  const unit = metresPerLinearUnit(tree);
  assert.ok(Number.isFinite(unit) && unit > 0);
  const time = Date.parse('2026-11-12T12:00:00Z');
  const places = positionsAt(tree, time, 'linear', unit);
  const parent = places.get(4)!;
  const moon = places.get(5)!;
  const expected = offsetAtTime(tree.nodes.get(5)!.orbit.elements!, time);
  assert.ok(parent && moon);
  assert.ok(Math.abs((moon.x - parent.x) - expected.x / unit) < 1e-9);
  assert.ok(Math.abs((moon.y - parent.y) - expected.y / unit) < 1e-9);
  assert.ok(Math.abs((moon.z - parent.z) - expected.z / unit) < 1e-9);
});

test('linear and logarithmic modes are different projections of the same orbit', () => {
  const tree = buildHierarchy(DEMO_SYSTEM);
  const sample = { x: 8e10, y: -4e10, z: 2e10 };
  const units = metresPerLinearUnit(tree);
  const linear = displayOffset(sample, 'linear', units);
  const logarithmic = displayOffset(sample, 'logarithmic', units);
  assert.ok(Math.abs(linear.y / linear.x + 0.5) < 1e-12);
  assert.ok(Math.abs(logarithmic.y / logarithmic.x + 0.5) < 1e-12);
  assert.notEqual(Math.hypot(linear.x, linear.y, linear.z),
    Math.hypot(logarithmic.x, logarithmic.y, logarithmic.z));
});

test('changing playback speed does not reset accumulated simulation time', () => {
  const startingUtc = Date.parse('2026-11-12T12:00:00Z');
  const accelerated = advanceClock(startingUtc, 1000, 1000);
  const realTimeAgain = advanceClock(accelerated, 1000, 1);
  assert.equal(realTimeAgain, startingUtc + 1_001_000);
});


test('real body radii have the same metre scale as real orbital distances', () => {
  const metresPerUnit = metresPerLinearUnit(buildHierarchy(DEMO_SYSTEM));
  const radiusMetres = 6_700_000;
  const orbitMetres = 145_000_000_000;
  const realRadius = bodyRadiusInScene(radiusMetres, 'Planet', 'real', metresPerUnit);
  assert.ok(realRadius !== null);
  const displayedOrbit = displayOffset({ x: orbitMetres, y: 0, z: 0 }, 'linear', metresPerUnit);
  assert.ok(Math.abs(realRadius / displayedOrbit.x - radiusMetres / orbitMetres) < 1e-12);
  assert.ok(bodyRadiusInScene(radiusMetres, 'Planet', 'exaggerated', metresPerUnit)! > realRadius);
  assert.equal(bodyRadiusInScene(null, 'Planet', 'real', metresPerUnit), null);
  assert.equal(bodyRadiusInScene(-10, 'Star', 'real', metresPerUnit), null);
});

test('real ring radii use the same metres per scene unit as their parent', () => {
  const unit = 5e9;
  const bounds = ringRadiiInScene(8.4e7, 1.28e8, 0.002, 'real', unit)!;
  assert.equal(bounds.inner, 8.4e7 / unit);
  assert.equal(bounds.outer, 1.28e8 / unit);
  assert.ok(Math.abs(bounds.outer / bounds.inner - 1.28e8 / 8.4e7) < 1e-12);
  assert.equal(ringRadiiInScene(100, 99, 0, 'real', unit), null);
});

test('only a right-button drag detaches camera tracking', () => {
  assert.equal(isManualPanDrag(2, 2, 12, 0), true);
  assert.equal(isManualPanDrag(2, 2, 2, 1), false);
  assert.equal(isManualPanDrag(2, 0, 12, 0), false);
  assert.equal(isManualPanDrag(0, 1, 15, 0), false);
  assert.equal(isManualPanDrag(1, 4, 15, 0), false);
});

test('measured EXAG radii match for single moons and same-size planets; crowding is optional', () => {
  const radiusMetres = 2e6;
  const planet = bodyRadiusInScene(radiusMetres, 'Planet', 'exaggerated', 1e9)!;
  const moon = bodyRadiusInScene(radiusMetres, 'Planet', 'exaggerated', 1e9,
    { isMoon: true, siblingMoons: 2 })!;
  const crowdedMoon = bodyRadiusInScene(radiusMetres, 'Planet', 'exaggerated', 1e9,
    { isMoon: true, siblingMoons: 12 })!;
  assert.equal(moon, planet);
  assert.ok(crowdedMoon < moon && crowdedMoon >= moon * 0.8);
  assert.equal(
    bodyRadiusInScene(radiusMetres, 'Planet', 'real', 1e9,
      { isMoon: true, siblingMoons: 12 }),
    bodyRadiusInScene(radiusMetres, 'Planet', 'real', 1e9)
  );
  assert.equal(bodyRadiusInScene(radiusMetres, 'Star', 'exaggerated', 1e9,
    { isMoon: true, siblingMoons: 12 }),
  bodyRadiusInScene(radiusMetres, 'Star', 'exaggerated', 1e9));
});

test('Elite game calendar maps to real UTC without moving the orbital epoch', () => {
  assert.equal(ELITE_YEAR_OFFSET, 1286);
  const utc = Date.parse('2026-11-13T20:49:05Z');
  assert.equal(formatEliteUtc(utc), '3312-11-13 20:49:05 UTC (Elite)');
  assert.equal(eliteTimeInput(utc), '3312-11-13T20:49:05');
  assert.equal(parseEliteTimeInput('3312-11-13T20:49:05'), utc);
  assert.equal(parseEliteTimeInput('3312-11-13T20:49'), Date.parse('2026-11-13T20:49:00Z'));
  assert.equal(parseEliteTimeInput('3312-11-13T20:49:60'), null);
  assert.equal(parseEliteTimeInput('3312-11-31T20:49:05'), null);
  assert.equal(parseEliteTimeInput('3312-02-29T10:00:00'), null);
  assert.equal(parseEliteTimeInput('3300-01-01T00:00:00'), Date.parse('2014-01-01T00:00:00Z'));
});

test('body preview spin respects signed journal RotationPeriod and AxialTilt', () => {
  const reference = Date.parse('2014-12-16T00:00:00Z');
  const prograde = { RotationPeriod: 100, AxialTilt: Math.PI / 3 };
  const retrograde = { RotationPeriod: -100, AxialTilt: Math.PI / 3 };
  assert.ok(Math.abs(spinAt(prograde, reference + 25_000).angleRad - Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(spinAt(retrograde, reference + 25_000).angleRad - 3 * Math.PI / 2) < 1e-12);
  assert.equal(spinAt(prograde, reference).tiltRad, Math.PI / 3);
  assert.equal(spinAt(prograde, reference + 100_000).angleRad, 0);
  assert.equal(spinAt({}, reference).periodSec, null);
  assert.equal(spinAt({}, reference).tiltRad, null);
  assert.equal(spinAt({ RotationPeriod: 0 }, reference).periodSec, null);
  assert.equal(spinAt({ RotationPeriod: -100 }, reference).periodSec, -100);
});

test('encounter forecast uses physical radii and predicts an orbital overlap', async () => {
  const at = '2026-11-13T00:00:00Z';
  const t0 = Date.parse(at);
  const orbitScan = (period: number, anomaly: number) => ({
    Parents: [{ Star: 0 }], Radius: 300_000, SemiMajorAxis: 10_000_000,
    Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0,
    AscendingNode: 0, OrbitalPeriod: period, MeanAnomaly: anomaly, timestamp: at
  });
  const tree = buildHierarchy({ address: '8', name: 'Synthetic test encounter', bodies: [
    { id: 0, name: 'Host', kind: 'Star', scan: { Radius: 100_000 } },
    { id: 1, name: 'Fast', kind: 'Planet', scan: orbitScan(10_000, 0) },
    { id: 2, name: 'Slow', kind: 'Planet', scan: orbitScan(20_000, 180) }
  ]});
  const result = await forecastPotentialOverlaps(tree, t0, 1);
  assert.equal(result.eligibleBodies, 3);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].bodyA, 'Fast');
  assert.equal(result.events[0].bodyB, 'Slow');
  assert.ok(Math.abs(result.events[0].firstContactUtcMs - (t0 + 10_000_000)) < 500_000);
  assert.equal(result.events[0].ongoingAtStart, false);
});
test('encounter scan excludes unknown radii/phase and never infers physical sizes', async () => {
  const tree = buildHierarchy({ address: '9', name: 'Sparse', bodies: [
    { id: 0, name: 'Star', kind: 'Star', scan: { Radius: 1e6 } },
    { id: 1, name: 'No radius', kind: 'Planet', scan: {
      Parents: [{ Star: 0 }], SemiMajorAxis: 1e7, Eccentricity: 0, OrbitalInclination: 0,
      Periapsis: 0, AscendingNode: 0, MeanAnomaly: 0, OrbitalPeriod: 10000,
      timestamp: '2026-11-13T00:00:00Z'
    } },
    { id: 2, name: 'No phase', kind: 'Planet', scan: {
      Parents: [{ Star: 0 }], Radius: 1e6, SemiMajorAxis: 1e7, Eccentricity: 0,
      OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0, OrbitalPeriod: 10000
    } }
  ]});
  const result = await forecastPotentialOverlaps(tree, Date.parse('2026-11-13T00:00:00Z'), 1);
  assert.equal(result.physicalBodies, 3);
  assert.equal(result.eligibleBodies, 1);
  assert.deepEqual(result.events, []);
  await assert.rejects(forecastPotentialOverlaps(tree, 0, -1), /Unsupported forecast horizon/);
});

test('physically separated orbital shells do not trigger false collision reports', async () => {
  const at = '2026-11-13T00:00:00Z';
  const scan = (radiusM: number, semiMajor: number) => ({
    Parents: [{ Star: 0 }], Radius: radiusM, SemiMajorAxis: semiMajor,
    Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0,
    AscendingNode: 0, OrbitalPeriod: 100000, MeanAnomaly: 0, timestamp: at
  });
  const tree = buildHierarchy({ address: '20', name: 'Separated', bodies: [
    { id: 0, name: 'Host', kind: 'Star', scan: { Radius: 100000 } },
    { id: 1, name: 'Inner', kind: 'Planet', scan: scan(500000, 1e9) },
    { id: 2, name: 'Outer', kind: 'Planet', scan: scan(500000, 4e9) }
  ]});
  const result = await forecastPotentialOverlaps(tree, Date.parse(at), 7);
  assert.equal(result.events.length, 0);
  assert.equal(result.candidatePairs, 0);
});

test('already intersecting synthetic worlds are reported as ongoing at scan start', async () => {
  const at = '2026-11-13T00:00:00Z';
  const spinlessOrbit = {
    Parents: [{ Star: 0 }], Radius: 250000, SemiMajorAxis: 1e7, Eccentricity: 0,
    OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0,
    OrbitalPeriod: 100000, MeanAnomaly: 10, timestamp: at
  };
  const tree = buildHierarchy({ address: '21', name: 'Overlap', bodies: [
    { id: 0, name: 'Host', kind: 'Star', scan: { Radius: 100000 } },
    { id: 1, name: 'First', kind: 'Planet', scan: spinlessOrbit },
    { id: 2, name: 'Second', kind: 'Planet', scan: { ...spinlessOrbit } }
  ]});
  const start = Date.parse(at);
  const result = await forecastPotentialOverlaps(tree, start, 1);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].ongoingAtStart, true);
  assert.equal(result.events[0].firstContactUtcMs, start);
});

test('Elite calendar July 3314 corresponds to July 2028 UTC for the disputed encounter', () => {
  assert.equal(parseEliteTimeInput('3314-07-26T04:40:00'),
    Date.parse('2028-07-26T04:40:00Z'));
});

test('five and ten year searches find a modeled contact beyond one year', async () => {
  const at = '2026-11-13T00:00:00Z';
  const start = Date.parse(at);
  const orbit = (periodSec: number, meanAnomalyDeg: number) => ({
    Parents: [{ Star: 0 }], Radius: 100_000, SemiMajorAxis: 10_000_000,
    Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0,
    AscendingNode: 0, OrbitalPeriod: periodSec, MeanAnomaly: meanAnomalyDeg,
    timestamp: at
  });
  const tree = buildHierarchy({ address: '22', name: 'Long-range test', bodies: [
    { id: 0, name: 'Host', kind: 'Star', scan: { Radius: 100_000 } },
    { id: 1, name: 'Inner moon', kind: 'Planet', scan: orbit(400 * 86400, 0) },
    { id: 2, name: 'Outer moon', kind: 'Planet', scan: orbit(800 * 86400, 180) }
  ]});
  const oneYear = await forecastPotentialOverlaps(tree, start, 365);
  assert.equal(oneYear.events.length, 0, 'conjunction is after the first year');
  assert.equal(oneYear.incompletePairs, 0);
  const fiveYears = await forecastPotentialOverlaps(tree, start, 1825);
  assert.equal(fiveYears.candidatePairs, 1);
  assert.equal(fiveYears.completePairs, 1);
  assert.equal(fiveYears.incompletePairs, 0);
  assert.equal(fiveYears.events.length, 1);
  assert.ok(Math.abs(fiveYears.events[0].firstContactUtcMs -
    (start + 400 * 86400_000)) < 5 * 86400_000);
  const tenYears = await forecastPotentialOverlaps(tree, start, 3650);
  assert.equal(tenYears.events.length, 1);
  assert.equal(tenYears.completePairs, 1);
  assert.ok(Math.abs(tenYears.events[0].firstContactUtcMs -
    fiveYears.events[0].firstContactUtcMs) < 1000);
});

test('encounter first contact is independent of shared parent orbital translation', async () => {
  const at = '2026-11-13T00:00:00Z';
  const moon = (_id: number, parent: number, periodSec: number, meanAnomalyDeg: number) => ({
    Parents: [{ Planet: parent }, { Star: 0 }], Radius: 300_000,
    SemiMajorAxis: 10_000_000, Eccentricity: 0,
    OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0,
    OrbitalPeriod: periodSec, MeanAnomaly: meanAnomalyDeg, timestamp: at
  });
  const planet = {
    Parents: [{ Star: 0 }], Radius: 1e6, SemiMajorAxis: 1e11,
    Eccentricity: 0.3, OrbitalInclination: 26, Periapsis: 33,
    AscendingNode: 62, OrbitalPeriod: 1e8, MeanAnomaly: 38, timestamp: at
  };
  const tree = buildHierarchy({ address: '23', name: 'Moving parent', bodies: [
    { id: 0, name: 'Host', kind: 'Star', scan: { StarType: 'G' } },
    { id: 1, name: 'Planet', kind: 'Planet', scan: planet },
    { id: 2, name: 'Moon A', kind: 'Planet', scan: moon(2, 1, 10_000, 0) },
    { id: 3, name: 'Moon B', kind: 'Planet', scan: moon(3, 1, 20_000, 180) }
  ]});
  const report = await forecastPotentialOverlaps(tree, Date.parse(at), 1);
  const moonPair = report.events.find(e => e.bodyAId === 2 && e.bodyBId === 3);
  assert.ok(moonPair, 'parent motion must cancel for sibling moon collision');
  assert.ok(Math.abs(moonPair.firstContactUtcMs - (Date.parse(at) + 10_000_000)) < 500_000);
});

test('circular collision timing honors Elite sign of periapsis in the analytic path', async () => {
  const at = '2026-11-13T00:00:00Z';
  const start = Date.parse(at);
  const orbit = (periodSec: number, periapsisDeg: number) => ({
    Parents: [{ Star: 0 }], Radius: 300_000, SemiMajorAxis: 10_000_000,
    Eccentricity: 0, OrbitalInclination: 0, Periapsis: periapsisDeg,
    AscendingNode: 0, OrbitalPeriod: periodSec,
    MeanAnomaly: 0, timestamp: at
  });
  const tree = buildHierarchy({ address: '24', name: 'Circular phase regression', bodies: [
    { id: 0, name: 'Host', kind: 'Star', scan: { StarType: 'G' } },
    { id: 1, name: 'Moon A', kind: 'Planet', scan: orbit(10_000, 0) },
    { id: 2, name: 'Moon B', kind: 'Planet', scan: orbit(20_000, 90) }
  ]});
  const result = await forecastPotentialOverlaps(tree, start, 1);
  assert.equal(result.incompletePairs, 0);
  assert.equal(result.events.length, 1);
  // The ED sign of periapsis means the starting relative phase is +90 deg.
  // The synodic period is 20,000 s, so the next conjunction is 270/360
  // of one synodic cycle, about 15,000 seconds from the starting epoch.
  assert.ok(Math.abs(result.events[0].firstContactUtcMs - (start + 15_000_000)) < 250_000);
});

test('high warp accounts for all visible elapsed time, including a long rendered-frame stall', () => {
  const start = Date.parse('2026-11-13T00:00:00Z');
  const accelerated = advanceClock(start, 12_000, 1_000_000);
  assert.equal(accelerated, start + 12_000_000_000,
    'visible elapsed time may not be clamped to two seconds');
  assert.equal(advanceClock(accelerated, 1_000, 0), accelerated,
    'pausing preserves the exact simulated instant');
});

test('direct long-epoch Kepler position repeats without accumulating per-frame drift', () => {
  const scan = {
    timestamp: '2026-09-12T12:25:25Z', Parents: [{ Planet: 8 }],
    SemiMajorAxis: 191_959_667.205811, Eccentricity: 0.004706,
    OrbitalInclination: 0.044693, Periapsis: 353.830058,
    AscendingNode: 22.212103, OrbitalPeriod: 352_967.053652,
    MeanAnomaly: 144.423408
  };
  const orbit = readOrbit(scan).elements;
  assert.ok(orbit);
  const original = offsetAtTime(orbit, orbit.epochMs);
  const future = offsetAtTime(orbit, orbit.epochMs + 1000 * orbit.periodSec * 1000);
  assert.ok(Math.hypot(original.x - future.x,
    original.y - future.y, original.z - future.z) < 1,
    '1000 orbital cycles must not accumulate integration error');
});

test('close-view pan remains perceptible without overaccelerating wide views', () => {
  assert.equal(panSpeedForCloseView(100, 10), 1);
  assert.equal(panSpeedForCloseView(10, 10), 1);
  assert.equal(panSpeedForCloseView(1, 5), 5);
  assert.equal(panSpeedForCloseView(0.001, 5), 8);
  assert.equal(panSpeedForCloseView(0, 5), 1);
  assert.equal(panSpeedForCloseView(Number.NaN, 5), 1);
  assert.equal(panSpeedForCloseView(1, Number.POSITIVE_INFINITY), 1);
});

test('camera host label clicks never accidentally raycast their underlying spheres', () => {
  assert.equal(isSceneBodyPick(true, 0, 0, 0, 0), true);
  assert.equal(isSceneBodyPick(true, 0, 0, 5, 3), true);
  assert.equal(isSceneBodyPick(true, 0, 0, 7, 0), false);
  assert.equal(isSceneBodyPick(false, 0, 0, 0, 0), false);
  assert.equal(isSceneBodyPick(true, 2, 2, 0, 0), false);
  assert.equal(isSceneBodyPick(false, 2, 2, 30, 0), false);
  assert.equal(isManualPanDrag(2, 2, 30, 0), true);
});

test('right drag requests redraw while paused even after follow-release bookmark clears', () => {
  assert.equal(isRightPanHeld(2), true);
  assert.equal(isRightPanHeld(3), true, 'right + left buttons still include a right pan');
  assert.equal(isRightPanHeld(0), false);
  assert.equal(isRightPanHeld(1), false, 'left-only orbit uses OrbitControls change events');
  assert.equal(isRightPanHeld(4), false, 'middle-button gesture is not a right pan');
  assert.equal(isManualPanDrag(2, 2, 12, 0), true,
    'the follow-release path clears its bookmark but must not disable repaint');
});

test('scene uses reverse-Z or logarithmic depth exclusively', async () => {
  const { chooseSceneDepthMode } = await import('../src/rendering/depthPolicy.ts');
  assert.deepEqual(chooseSceneDepthMode(true), {
    reversedDepthBuffer: true, logarithmicDepthBuffer: false
  });
  assert.deepEqual(chooseSceneDepthMode(false), {
    reversedDepthBuffer: false, logarithmicDepthBuffer: true
  });
});

test('foreground opaque sphere occludes background body and floating label', async () => {
  const { sphereOccludesBody } = await import('../src/domain/sceneOcclusion.ts');
  const eye = { x: 0, y: 0, z: 0 };
  const target = { x: 0, y: 0, z: -20 };
  assert.equal(sphereOccludesBody(eye, target, { x: 0, y: 0, z: -10 }, 2), true);
  assert.equal(sphereOccludesBody(eye, target, { x: 4, y: 0, z: -10 }, 2), false);
  assert.equal(sphereOccludesBody(eye, target, { x: 0, y: 0, z: -30 }, 2), false);
  assert.equal(sphereOccludesBody(eye, target, { x: 0, y: 0, z: 5 }, 2), false);
  assert.equal(sphereOccludesBody(eye, target, { x: 0, y: 0, z: -10 }, 0), false);
  assert.equal(sphereOccludesBody(eye, target, { x: 0, y: 0, z: -10 }, Number.NaN), false);
});


const robustnessEpoch = Date.UTC(2026, 0, 1);
const robustnessScan = {
  SemiMajorAxis: 1e9, Eccentricity: 0, AscendingNode: 0, Periapsis: 0,
  OrbitalInclination: 0, MeanAnomaly: 0, OrbitalPeriod: 600, timestamp: '2026-01-01T00:00:00Z'
};
function robustnessBody(id: number, Parents: unknown[], extra = {}): BodyRecord {
  return { id, name: 'Synthetic ' + id, kind: id === 0 ? 'Star' : 'Planet',
    scan: { ...robustnessScan, Parents, ...extra } };
}
function robustnessTree(bodies: BodyRecord[]) {
  return buildHierarchy({ name: 'Synthetic robustness', address: '9007199254740993', bodies });
}
function permutations<T>(items: T[]): T[][] {
  if (!items.length) return [[]];
  return items.flatMap((item, index) => permutations(items.filter((_, i) => i !== index))
    .map(rest => [item, ...rest]));
}

test('recorded direct parent wins over indirect ancestry for all body orders', () => {
  const bodies = [
    robustnessBody(0, []), robustnessBody(1, [{ Star: 0 }]), robustnessBody(2, [{ Star: 0 }]),
    robustnessBody(3, [{ Planet: 1 }, { Star: 0 }], { SemiMajorAxis: 1e6 }),
    robustnessBody(4, [{ Planet: 3 }, { Planet: 2 }, { Star: 0 }])
  ];
  for (const ordered of permutations(bodies)) {
    const tree = robustnessTree(ordered);
    assert.equal(tree.nodes.get(3)?.parentId, 1);
    assert.deepEqual(positionsAt(tree, robustnessEpoch, 'linear', 1).get(3), { x: 1_001_000_000, y: 0, z: 0 });
  }
});

test('equally authoritative conflicts are unresolved and never anchor physics', () => {
  const root = robustnessBody(0, []);
  const inferred = [
    robustnessBody(1, [{ Null: 9 }, { Star: 0 }]), robustnessBody(2, [{ Null: 9 }, { Planet: 8 }])
  ];
  const direct = [robustnessBody(9, [{ Star: 0 }]), robustnessBody(9, [{ Planet: 8 }])];
  for (const records of [inferred, direct]) {
    for (const ordered of permutations([root, ...records])) {
      const tree = robustnessTree(ordered);
      assert.equal(tree.nodes.get(9)?.parentConflict, true);
      assert.equal(positionsAt(tree, robustnessEpoch, 'linear', 1).get(9), null);
      assert.match(orbitResolutionText(orbitResolution(tree, 9)) ?? '', /conflicting recorded parents/);
      assert.equal(new LightingGeometry(tree, robustnessEpoch, { estimates: true }).displacement(9, 0).vector, null);
    }
  }
  const self = robustnessTree([robustnessBody(0, [{ Star: 0 }])]);
  assert.equal(systemAnchorId(self), null);
  const cycle = robustnessTree([root, robustnessBody(1, [{ Planet: 2 }]), robustnessBody(2, [{ Planet: 1 }])]);
  assert.equal(positionsAt(cycle, robustnessEpoch, 'linear', 1).get(1), null);
});

test('reject unsafe finite orbit inputs without rewriting journal evidence', () => {
  const huge = robustnessBody(1, [{ Star: 0 }], { SemiMajorAxis: 1.7e308, Eccentricity: 0.9, MeanAnomaly: 180 });
  const invalidPeriod = robustnessBody(2, [{ Star: 0 }], { OrbitalPeriod: Number.MIN_VALUE });
  const invalidPhase = robustnessBody(3, [{ Star: 0 }], { timestamp: 'not a date' });
  const tree = robustnessTree([robustnessBody(0, []), huge, invalidPeriod, invalidPhase]);
  for (const mode of ['logarithmic', 'linear'] as const)
    for (const id of [1, 2, 3]) assert.equal(positionsAt(tree, robustnessEpoch, mode).get(id), null);
  assert.equal(tree.nodes.get(1)?.scan.SemiMajorAxis, 1.7e308);
  const overflowRates = readOrbit({ ...robustnessScan, SemiMajorAxis: 1e100,
    OrbitalPeriod: 1e-100, Eccentricity: 1 - Number.EPSILON });
  assert.equal(overflowRates.quality, 'geometryOnly');
  assert.match(overflowRates.reason ?? '', /numerical limits/);
  assert.equal(new LightingGeometry(tree, NaN).displacement(0, 1).vector, null);
  const extreme = robustnessTree([robustnessBody(0, []), robustnessBody(1, [{ Star: 0 }], { SemiMajorAxis: 1e100 })]);
  assert.equal(positionsAt(extreme, robustnessEpoch, 'linear', Number.MIN_VALUE).get(1), null);
});

test('near-parabolic solve controls anomaly and distance at periapsis and apoapsis', () => {
  const e = 1 - 1e-10;
  assert.equal(solveKepler(0, e), 0);
  const expected = 1e-6;
  const m = (1 - e) * expected + e * expected ** 3 / 6;
  assert.ok(Math.abs(solveKepler(m, e) - expected) < 1e-18);
  const orbit = readOrbit({ ...robustnessScan, Eccentricity: e }).elements!;
  assert.equal(offsetAtE(orbit, 0).x, 1e9 * (1 - e));
  assert.ok(Math.abs(offsetAtE(orbit, Math.PI).x + 1e9 * (1 + e)) < 1e-6);
});


test('an explicitly unknown phase epoch never borrows a later sparse Scan timestamp', () => {
  const scan = { ...robustnessScan, MeanAnomalyTimestamp: null };
  assert.equal(readOrbit(scan).quality, 'geometryOnly');
  assert.equal(readOrbit(robustnessScan).quality, 'full', 'legacy data without a separate field stays compatible');
});
