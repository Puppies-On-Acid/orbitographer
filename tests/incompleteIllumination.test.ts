import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { offsetAtTime } from '../src/domain/kepler.ts';
import { lightingGeometryAt, orbitLink, recordedFrameRoot } from '../src/domain/illuminationGeometry.ts';
import { buildSchematicLayout, illustrativeOrbitFor } from '../src/domain/schematicOrbits.ts';
import { computeSystemIllumination, displayVisibleY } from '../src/domain/stellarRadiometry.ts';
import { eclipseBodies, eclipseBodiesFor, eclipseGeometry } from '../src/domain/eclipses.ts';
import { DEMO_SYSTEMS } from '../src/domain/demoGallery.ts';
import { displayLightSet, systemLightingExposure, withEclipses } from '../src/rendering/lightingDisplay.ts';
import { planetaryDisplay } from '../src/rendering/planetVisibility.ts';
import { ultracoolLighting } from '../src/rendering/ultracoolLighting.ts';
import { companionLightNotice, planetLightingNotice } from '../src/rendering/bodyModelNotes.ts';
import type { BodyRecord, RawScan, Vector3 } from '../src/domain/types.ts';

/**
 * Planetary illumination for systems whose journal geometry is
 * incomplete (unscanned barycentres, missing ascending node or phase).
 * The hierarchies, object identifiers and numerical inputs are synthetic.
 */
const EPOCH = Date.parse('2026-11-27T12:00:00Z');
const DAY = 86_400_000;
const ADDRESS = '18446744073709551615'; // > 2^53: must stay decimal text
const close = (actual: number, expected: number, relative = 1e-9, label = '') =>
  assert.ok(Math.abs(actual - expected) <= relative * Math.abs(expected) + 1e-12, `${label} ${actual} != ${expected}`);
const star = (id: number, scan: RawScan = {}): BodyRecord => ({ id, name: 'Star ' + id, kind: 'Star',
  scan: { StarType: 'K', Radius: 4e8, SurfaceTemperature: 4000, ...scan } });
const planet = (id: number, scan: RawScan = {}): BodyRecord => ({ id, name: 'World ' + id, kind: 'Planet',
  scan: { PlanetClass: 'Icy body', Radius: 3.8e6, ...scan } });
const bary = (id: number, scan: RawScan): BodyRecord => ({ id, name: 'Barycentre ' + id, kind: 'Barycentre', scan });
const tree = (bodies: BodyRecord[], address = ADDRESS) => buildHierarchy({ address, name: 'Issue 88 fixture', bodies });
const stamp = new Date(EPOCH - 3 * DAY).toISOString();
/** Complete orbit (node and phase recorded). */
const full = (parents: Record<string, number>[], axis: number, period: number, extra: RawScan = {}): RawScan => ({
  Parents: parents, SemiMajorAxis: axis, OrbitalPeriod: period, Eccentricity: 0.05, OrbitalInclination: 4, Periapsis: 30,
  AscendingNode: 20, MeanAnomaly: 10, timestamp: stamp, ...extra
});
/** January-2021-style Scan: size, shape and period recorded, but no node and no phase. */
const partial = (parents: Record<string, number>[], axis: number, period: number, extra: RawScan = {}): RawScan => ({
  Parents: parents, SemiMajorAxis: axis, OrbitalPeriod: period, Eccentricity: 0.05, OrbitalInclination: 4, Periapsis: 30,
  timestamp: stamp, ...extra
});
const dist = (a: Vector3, b: Vector3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const sub = (a: Vector3, b: Vector3): Vector3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a: Vector3, b: Vector3): Vector3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const unit = (v: Vector3): Vector3 => { const l = Math.hypot(v.x, v.y, v.z); return { x: v.x / l, y: v.y / l, z: v.z / l }; };
const offsetOf = (t: ReturnType<typeof tree>, id: number, utc: number) => offsetAtTime(t.nodes.get(id)!.orbit.elements!, utc);

/** Star, planet and moon below an UNSCANNED non-root barycentre (Null 5), itself below an unscanned root (Null 0). */
function belowUnscanned(barycentreScan?: RawScan) {
  const bodies = [
    star(1, full([{ Null: 5 }, { Null: 0 }], 4e10, 3e8)),
    planet(2, full([{ Null: 5 }, { Null: 0 }], 1.5e11, 2e7)),
    planet(3, full([{ Planet: 2 }, { Null: 5 }, { Null: 0 }], 4e8, 1.2e6, { Radius: 1.7e6 }))
  ];
  if (barycentreScan) bodies.push(bary(5, { Parents: [{ Null: 0 }], ...barycentreScan }));
  return tree(bodies);
}

// ---- 1. Root cause: reference structure ----------------------------------
test('reference structure: strict solver positions only the anchor; every body lacks node and phase', () => {
  const t = tree([
    star(1, partial([{ Null: 0 }], 2e12, 7e9, { Eccentricity: 0.12, Periapsis: 280 })),
    star(2, partial([{ Null: 0 }], 3e12, 7e9, { Eccentricity: 0.12, Periapsis: 100 }), ),
    planet(4, partial([{ Star: 1 }, { Null: 0 }], 6e11, 5e8)),
    planet(5, partial([{ Planet: 4 }, { Star: 1 }, { Null: 0 }], 1.2e9, 4e7, { Radius: 1.8e6 }))
  ]);
  const positions = positionsAt(t, EPOCH, 'linear', 1);
  assert.deepEqual([...positions].filter(([, v]) => v).map(([id]) => id), [0], 'only the inferred root barycentre is anchored');
  for (const id of [1, 2, 4, 5]) assert.equal(t.nodes.get(id)!.orbit.quality, 'unknown');
  // Strict (Physical) lighting is honestly unresolved, with a stated reason.
  const strict = computeSystemIllumination(t, EPOCH, 5);
  assert.equal(strict.status, 'unknown');
  assert.equal(strict.totalBolometricWm2, 0);
  assert.equal(strict.estimated, 0);
  assert.equal(strict.basis, 'none');
  assert.ok(strict.contributions.every(c => c.status === 'source-unpositioned'));
  assert.match(strict.contributions[0].reason!, /lacks ascending node, orbital phase/);
});

// ---- 2. Exact relative frames ---------------------------------------------
test('unscanned root barycentre: the strict solver already anchors it, lighting is exact and unchanged', () => {
  const t = tree([star(1, full([{ Null: 0 }], 1e10, 3e8)), planet(2, full([{ Star: 1 }, { Null: 0 }], 1.5e11, 2e7))]);
  assert.equal(t.nodes.get(0)!.inferred, true);
  const physical = positionsAt(t, EPOCH, 'linear', 1);
  assert.ok(physical.get(2));
  const legacy = computeSystemIllumination(t, EPOCH, 2, physical);
  const viaGeometry = computeSystemIllumination(t, EPOCH, 2, lightingGeometryAt(t, EPOCH, { estimates: true }));
  assert.equal(legacy.status, 'known');
  assert.deepEqual(viaGeometry, legacy, 'no estimate is created where recorded geometry already exists');
  assert.equal(legacy.basis, 'recorded');
});

test('unscanned INTERMEDIATE barycentre: planet and moon are lit exactly from the star in the common frame', () => {
  const t = belowUnscanned();
  const physical = positionsAt(t, EPOCH, 'linear', 1);
  assert.equal(physical.get(2), null, 'the absolute solver cannot place the subtree (unchanged)');
  assert.equal(physical.get(1), null);
  // Without any new input the default API now resolves the common frame exactly.
  const planetLight = computeSystemIllumination(t, EPOCH, 2);
  assert.equal(planetLight.status, 'known');
  assert.equal(planetLight.basis, 'recorded');
  assert.equal(planetLight.estimated, 0);
  const planetPos = offsetOf(t, 2, EPOCH), starPos = offsetOf(t, 1, EPOCH);
  const c = planetLight.contributions[0];
  assert.equal(c.status, 'contributing');
  assert.equal(c.basis, 'recorded');
  close(c.distanceM!, dist(planetPos, starPos), 1e-12, 'planet-star distance');
  const dir = unit(sub(starPos, planetPos));
  for (const k of ['x', 'y', 'z'] as const) close(c.directionToSource![k], dir[k], 1e-12, 'direction ' + k);
  // The moon's displacement composes its own link with the planet's.
  const moonPos = add(planetPos, offsetOf(t, 3, EPOCH));
  const moon = computeSystemIllumination(t, EPOCH, 3).contributions[0];
  close(moon.distanceM!, dist(moonPos, starPos), 1e-12, 'moon-star distance');
  assert.equal(computeSystemIllumination(t, EPOCH, 3).status, 'known');
  assert.equal(recordedFrameRoot(t, 3), 5, 'exact frame rooted at the unscanned barycentre');
});

test('nested unresolved frames: two unscanned barycentres in a chain still give exact relative lighting', () => {
  const t = tree([
    star(1, full([{ Null: 6 }, { Null: 4 }, { Null: 0 }], 2e10, 3e8)),
    planet(2, full([{ Null: 6 }, { Null: 4 }, { Null: 0 }], 2e11, 3e7))
  ]);
  assert.deepEqual([...t.nodes.values()].filter(n => n.inferred).map(n => n.id).sort(), [0, 4, 6]);
  const r = computeSystemIllumination(t, EPOCH, 2);
  assert.equal(r.status, 'known');
  close(r.contributions[0].distanceM!, dist(offsetOf(t, 2, EPOCH), offsetOf(t, 1, EPOCH)), 1e-12);
});

test('translation invariance: supplying the missing barycentre orbit changes nothing for the pair', () => {
  const without = belowUnscanned();
  const withOrbit = belowUnscanned(full([{ Null: 0 }], 9e11, 5e9, { Eccentricity: 0.3, AscendingNode: 77, MeanAnomaly: 123 }));
  assert.ok(positionsAt(withOrbit, EPOCH, 'linear', 1).get(2), 'with the orbit the solver anchors everything');
  for (const utc of [EPOCH, EPOCH + 40 * DAY, EPOCH + 3.3e7]) for (const id of [2, 3]) {
    const a = computeSystemIllumination(without, utc, id), b = computeSystemIllumination(withOrbit, utc, id);
    assert.equal(b.status, 'known');
    close(a.totalBolometricWm2, b.totalBolometricWm2, 1e-9, 'flux ' + id);
    close(a.contributions[0].distanceM!, b.contributions[0].distanceM!, 1e-9, 'distance ' + id);
    for (const k of ['x', 'y', 'z'] as const) close(a.contributions[0].directionToSource![k], b.contributions[0].directionToSource![k], 1e-8, 'dir ' + id + k);
  }
});

test('stars in unrelated unresolved frames are unavailable and the irradiance is partial or unknown, never estimated', () => {
  const t = tree([
    star(1, full([{ Null: 5 }], 1e10, 3e8)),
    star(7, full([{ Null: 8 }], 1e10, 3e8)),
    planet(2, full([{ Null: 5 }], 1.5e11, 2e7))
  ]);
  const r = computeSystemIllumination(t, EPOCH, 2, lightingGeometryAt(t, EPOCH, { estimates: true }));
  const same = r.contributions.find(c => c.sourceId === 1)!, other = r.contributions.find(c => c.sourceId === 7)!;
  assert.equal(same.status, 'contributing');
  assert.equal(other.status, 'source-unpositioned');
  assert.match(other.reason!, /share no recorded ancestor/);
  assert.equal(r.status, 'partial');
  assert.equal(r.estimated, 0, 'an unrelated frame is not estimable: there is no recorded relation at all');
  const pair = lightingGeometryAt(t, EPOCH, { estimates: true }).displacement(2, 7);
  assert.equal(pair.basis, 'unresolved');
  assert.equal(pair.block, 'unrelated');
});

// ---- 3. Missing elements and stellar data ---------------------------------
test('missing phase and node: Physical is unresolved, Exploration gives a labelled estimate bounded by the recorded orbit', () => {
  const a = 7.5e11, e = 0.0008;
  const t = tree([star(1, { SemiMajorAxis: undefined }), planet(2, partial([{ Star: 1 }, { Null: 0 }], a, 5e8, { Eccentricity: e }))]);
  const strict = computeSystemIllumination(t, EPOCH, 2);
  assert.equal(strict.status, 'unknown');
  assert.equal(strict.displayBolometricWm2, 0, 'Physical shows no light');
  const estimated = computeSystemIllumination(t, EPOCH, 2, lightingGeometryAt(t, EPOCH, { estimates: true }));
  const c = estimated.contributions[0];
  assert.equal(c.status, 'estimated');
  assert.equal(c.basis, 'estimated');
  assert.match(c.reason!, /^Illustrative geometry: orbit of World 2 lacks ascending node, orbital phase/);
  assert.ok(c.distanceM! >= a * (1 - e) * (1 - 1e-9) && c.distanceM! <= a * (1 + e) * (1 + 1e-9), 'distance stays on the recorded orbit');
  // Same blackbody law as recorded lighting: F = sigma T^4 (R/d)^2.
  const expected = 5.670374419e-8 * 4000 ** 4 * (4e8 / c.distanceM!) ** 2;
  close(c.bolometricWm2, expected, 1e-12);
  assert.equal(estimated.totalBolometricWm2, 0, 'physical totals never include an estimate');
  assert.equal(estimated.status, 'unknown', 'physical status ignores estimates');
  assert.equal(estimated.basis, 'estimated');
  assert.equal(estimated.estimated, 1);
  assert.equal(estimated.displayBolometricWm2, c.bolometricWm2);
});

test('a link without a recorded semi-major axis (or an unscanned orbit) blocks even the estimate and says why', () => {
  const t = tree([
    star(1, partial([{ Null: 0 }], 2e12, 8e9)),
    planet(2, partial([{ Null: 13 }, { Star: 1 }, { Null: 0 }], 1e8, 8e6)),
    planet(3, { Parents: [{ Star: 1 }, { Null: 0 }], Eccentricity: 0.1 })
  ]);
  const g = lightingGeometryAt(t, EPOCH, { estimates: true });
  const pair = g.displacement(2, 1);
  assert.equal(pair.basis, 'unresolved');
  assert.equal(pair.block, 'unknown-link');
  assert.match(pair.reason!, /Barycentre 13 was never scanned, so no orbit is recorded for it/);
  assert.equal(computeSystemIllumination(t, EPOCH, 2, g).displayBolometricWm2, 0);
  const noAxis = g.displacement(3, 1);
  assert.equal(noAxis.block, 'unknown-link');
  assert.match(noAxis.reason!, /semi-major axis of World 3 is not recorded/);
});

test('missing or invalid stellar properties are never replaced, whatever the geometry basis', () => {
  const orbits = { Parents: [{ Null: 5 }] };
  const t = tree([
    star(1, full(orbits.Parents, 1e10, 3e8, { Radius: undefined })),
    star(4, full(orbits.Parents, 1.2e10, 3e8, { SurfaceTemperature: -5 })),
    star(6, partial(orbits.Parents, 1.4e10, 3e8)),
    planet(2, partial(orbits.Parents, 1.5e11, 2e7))
  ]);
  const r = computeSystemIllumination(t, EPOCH, 2, lightingGeometryAt(t, EPOCH, { estimates: true }));
  assert.equal(r.contributions.find(c => c.sourceId === 1)!.status, 'source-data-unavailable');
  assert.equal(r.contributions.find(c => c.sourceId === 4)!.status, 'source-data-unavailable');
  assert.match(r.contributions.find(c => c.sourceId === 1)!.reason!, /Missing Radius/);
  assert.match(r.contributions.find(c => c.sourceId === 4)!.reason!, /Invalid SurfaceTemperature/);
  assert.equal(r.contributions.find(c => c.sourceId === 6)!.status, 'estimated', 'only the star with valid R and T is lit');
  assert.equal(r.estimated, 1);
  // A star known only from Parents has no radius or temperature to estimate with.
  const unscanned = tree([planet(2, partial([{ Star: 9 }], 1.5e11, 2e7))]);
  const u = computeSystemIllumination(unscanned, EPOCH, 2, lightingGeometryAt(unscanned, EPOCH, { estimates: true }));
  assert.equal(u.contributions[0].status, 'source-data-unavailable');
  assert.equal(u.displayBolometricWm2, 0);
});

// ---- 4. Partially resolved multi-star lighting -----------------------------
test('partially resolved multi-star: recorded + estimated are kept separate and labelled mixed', () => {
  const t = tree([
    star(1, full([{ Null: 5 }], 1e10, 3e8)),
    star(3, partial([{ Null: 5 }], 3e11, 6e9, { Radius: 6e8, SurfaceTemperature: 3200 })),
    planet(2, full([{ Null: 5 }], 1.5e11, 2e7))
  ]);
  const off = computeSystemIllumination(t, EPOCH, 2);
  const on = computeSystemIllumination(t, EPOCH, 2, lightingGeometryAt(t, EPOCH, { estimates: true }));
  assert.equal(off.contributions.find(c => c.sourceId === 3)!.status, 'source-unpositioned');
  assert.equal(off.status, 'partial');
  assert.equal(on.status, 'partial', 'physical status still reports the gap');
  assert.equal(on.basis, 'mixed');
  assert.equal(on.contributing, 1);
  assert.equal(on.estimated, 1);
  assert.equal(on.totalBolometricWm2, off.totalBolometricWm2, 'physical totals identical with and without estimates');
  assert.deepEqual(on.totalVisibleXyzWm2, off.totalVisibleXyzWm2);
  const estimatedFlux = on.contributions.find(c => c.sourceId === 3)!.bolometricWm2;
  close(on.displayBolometricWm2, on.totalBolometricWm2 + estimatedFlux, 1e-12);
  // The recorded star's contribution is bit-identical in both.
  assert.deepEqual(on.contributions.find(c => c.sourceId === 1), off.contributions.find(c => c.sourceId === 1));
  // Display light set: both stars get a slot, the estimate is flagged.
  const exposure = systemLightingExposure(t, true);
  const set = displayLightSet(on, exposure);
  assert.equal(set.lights.length, 2);
  assert.deepEqual(set.estimatedSourceIds, [3]);
  assert.equal(set.basis, 'mixed');
  assert.equal(set.status, 'partial');
});

test('fully resolved controls match the pre-change Windows baseline with estimates on or off', () => {
  const baselineRows = [];
  for (const demo of DEMO_SYSTEMS) {
    const t = buildHierarchy(demo);
    const utc = EPOCH;
    const physical = positionsAt(t, utc, 'linear', 1);
    const bodies = [...t.nodes.values()];
    if (!bodies.filter(n => n.kind === 'Star').every(n => physical.get(n.id))) continue;
    const targets = [];
    for (const node of bodies) {
      if (node.kind !== 'Planet' || !physical.get(node.id)) continue;
      const legacy = computeSystemIllumination(t, utc, node.id, physical);
      const off = computeSystemIllumination(t, utc, node.id, lightingGeometryAt(t, utc, { estimates: false, physical }));
      const on = computeSystemIllumination(t, utc, node.id, lightingGeometryAt(t, utc, { estimates: true, physical }));
      assert.deepEqual(off, legacy, demo.address + ' ' + node.id);
      assert.deepEqual(on, legacy, demo.address + ' ' + node.id + ' (estimates on)');
      assert.equal(on.estimated, 0);
      targets.push([node.id, on.status, on.reason, on.contributing, on.unavailable, on.totalBolometricWm2,
        on.totalVisibleXyzWm2, on.totalVisibleLinearRgbWm2,
        on.contributions.map(s => [s.sourceId, s.status, s.reason, s.distanceM, s.directionToSource,
          s.angularRadiusRad, s.bolometricWm2, s.visibleXyzWm2, s.visibleLinearRgbWm2])]);
    }
    if (targets.length) baselineRows.push([demo.address, systemLightingExposure(t), targets]);
    assert.deepEqual(systemLightingExposure(t, true), systemLightingExposure(t), demo.address + ' exposure');
  }
  assert.equal(baselineRows.length, 16);
  // Per-demo digests (first 16 hex of SHA-256 per row), so a change in one demo shows alone.
  // 15 of 16 equal the rows behind the previous combined pin; only the gas demo
  // 9007199254755999 changed (Water giant with life removed).
  // Radiant Maelstrom 9007199254745999 and Umbral Harbor 9007199254752999 re-pinned (the W sample's
  // radius and the M sample's class were corrected to agree with 4 pi R^2 sigma T^4 and class).
  const perDemo: Record<string, string> = {"9007199254741999": "5d3fb8ed1cc2037a", "9007199254742999": "6833cea3631ec338", "9007199254743999": "7109ad5eb06661e4", "9007199254744999": "6cbe5353592e1958", "9007199254745999": "262bf7e9ff05df5c", "9007199254746999": "e45596c5e05354d7", "9007199254747999": "e4f36efaf8560caf", "9007199254748999": "c25d4947112ae800", "9007199254749999": "35effd9080f86e95", "9007199254750999": "2c51df751f4eecf5", "9007199254751999": "c25d522fd341de9f", "9007199254752999": "549d5d56f1ad0a73", "9007199254753999": "c3a7bdac2ac6b40e", "9007199254754999": "74c3febf5d1d5e02", "9007199254755999": "395cf0ec4319f65a", "9007199254756999": "379855a0c3467a11"};
  for (const row of baselineRows) assert.equal(createHash('sha256').update(JSON.stringify(row)).digest('hex').slice(0, 16), perDemo[row[0] as string], 'demo ' + row[0]);
  // Measured independently with the actual pre-change code and the same synthetic demos.
  // Re-pinned 2026-12-05: the Banded Choir gas demo lost its
  // "Water giant with life" body (not an Elite class), shifting that one demo's
  // review-case axes; a row-by-row diff against the previous pin
  // (d17116c9c88c70b1b9d28c08427b832239d7463f7e07d353dfeeb45e584f2a40) shows only
  // demo 9007199254755999 changed (18 -> 17 targets); all other demos identical.
  // Re-pinned 2026-12-13: only demos 9007199254745999 and
  // 9007199254752999 changed (corrected W radius / M class); the per-demo rows above show it.
  assert.equal(createHash('sha256').update(JSON.stringify(baselineRows)).digest('hex'),
    'a166ba619fa3117c06f26c0561b9b5c5ea5536c96e115a5e642ba88d867b550e');
});

// ---- 5. Eclipses and occultation ---------------------------------------------
test('eclipse geometry inside an unanchored exact frame equals the anchored twin (translation invariant)', () => {
  const orphan = belowUnscanned(), anchored = belowUnscanned(full([{ Null: 0 }], 9e11, 5e9));
  const g = lightingGeometryAt(orphan, EPOCH, { estimates: true });
  const frameBodies = eclipseBodiesFor(orphan, g, 2);
  assert.deepEqual(frameBodies.map(b => b.id), [1, 2, 3], 'star, planet and moon share the exact frame');
  const orphanGeometry = eclipseGeometry(2, [[1]], frameBodies, 1)!;
  const twinGeometry = eclipseGeometry(2, [[1]], eclipseBodies(anchored, positionsAt(anchored, EPOCH, 'linear', 1)), 1)!;
  assert.equal(orphanGeometry.occluders.length, twinGeometry.occluders.length);
  assert.deepEqual(orphanGeometry.masks, twinGeometry.masks);
  close(orphanGeometry.sources[0]!.radius, twinGeometry.sources[0]!.radius, 1e-12);
  for (const [i, o] of orphanGeometry.occluders.entries()) {
    for (const k of ['x', 'y', 'z', 'radius'] as const) close(o[k], twinGeometry.occluders[i][k], 1e-7, 'occluder ' + o.id + k);
  }
  // Anchored receivers keep using the absolute solution exactly.
  const ga = lightingGeometryAt(anchored, EPOCH, { estimates: true });
  assert.deepEqual(eclipseBodiesFor(anchored, ga, 2), eclipseBodies(anchored, ga.physical));
});

test('eclipses are never fabricated from estimated geometry', () => {
  const t = tree([
    star(1, full([{ Null: 5 }], 1e10, 3e8)),
    star(4, partial([{ Null: 5 }], 2e11, 5e9, { Radius: 5e8 })),
    planet(2, full([{ Null: 5 }], 1.5e11, 2e7)),
    planet(3, partial([{ Planet: 2 }, { Null: 5 }], 4e8, 1.2e6, { Radius: 1.7e6 }))
  ]);
  const g = lightingGeometryAt(t, EPOCH, { estimates: true });
  const bodies = eclipseBodiesFor(t, g, 2);
  assert.deepEqual(bodies.map(b => b.id), [1, 2], 'neither the estimated moon nor the estimated star enters the occultation frame');
  const lit = computeSystemIllumination(t, EPOCH, 2, g);
  const set = displayLightSet(lit, systemLightingExposure(t, true));
  assert.deepEqual(set.estimatedSourceIds, [4]);
  const eclipsed = withEclipses(planetaryDisplay(set, 'exploration'), 2, bodies, 1);
  const estimatedSlot = set.lights.findIndex(l => l.sourceIds.includes(4));
  assert.ok(estimatedSlot >= 0);
  if (eclipsed.eclipse) assert.equal(eclipsed.eclipse.masks[estimatedSlot], 0);
  assert.equal(eclipsed.eclipse?.sources[estimatedSlot] ?? null, null, 'an estimated star has no eclipse source');
});

// ---- 6. Determinism, animation and scale independence -------------------------
test('estimated lighting is deterministic: same system and UTC give identical results regardless of build order', () => {
  const bodies = [star(1, partial([{ Null: 0 }], 2e12, 8e9)), planet(2, partial([{ Star: 1 }, { Null: 0 }], 7e11, 4e8)), planet(3, partial([{ Planet: 2 }, { Star: 1 }, { Null: 0 }], 1e9, 3e6))];
  const a = tree(bodies), b = tree([...bodies].reverse());
  const run = (t: typeof a, utc: number) => computeSystemIllumination(t, utc, 3, lightingGeometryAt(t, utc, { estimates: true }));
  assert.deepEqual(run(a, EPOCH), run(b, EPOCH));
  assert.deepEqual(run(a, EPOCH), run(a, EPOCH));
  // A different exact decimal SystemAddress is a different (but still stable) illustration; distances stay on the recorded orbit.
  const other = tree(bodies, '18446744073709551614');
  const x = run(a, EPOCH).contributions[0], y = run(other, EPOCH).contributions[0];
  assert.notDeepEqual(x.directionToSource, y.directionToSource);
  assert.equal(a.address, ADDRESS, 'address text is untouched');
});

test('time controls: pause, seek and reset reproduce exact states; a recorded period animates, a missing period is static', () => {
  const moving = tree([star(1, { SemiMajorAxis: undefined }), planet(2, partial([{ Star: 1 }], 2e11, 3e7, { Eccentricity: 0.3 }))]);
  const still = tree([star(1, { SemiMajorAxis: undefined }), planet(2, partial([{ Star: 1 }], 2e11, 3e7, { Eccentricity: 0.3, OrbitalPeriod: undefined }))]);
  const at = (t: typeof moving, utc: number) => computeSystemIllumination(t, utc, 2, lightingGeometryAt(t, utc, { estimates: true })).contributions[0];
  const t0 = EPOCH, t1 = EPOCH + 20 * DAY;
  assert.notDeepEqual(at(moving, t0).directionToSource, at(moving, t1).directionToSource, 'a recorded period moves the illustrative orbit');
  assert.notEqual(at(moving, t0).distanceM, at(moving, t1).distanceM, 'an eccentric orbit changes the distance');
  assert.deepEqual(at(still, t0), at(still, t1), 'without a period the placement is static');
  // seek away and back, reset to the start: states are pure functions of UTC.
  const first = at(moving, t0);
  at(moving, t1); at(moving, EPOCH - 400 * DAY);
  assert.deepEqual(at(moving, t0), first);
});

test('estimates use physical metres only: independent of LOG/REAL distance and EXAG/REAL size', () => {
  const source = readFileSync(new URL('../src/domain/illuminationGeometry.ts', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const forbidden of [/displayScale/, /visualScaleV2/, /logarithmic/, /compressDistance/, /displayOffset/, /exaggerat/i, /metresPerUnit/]) {
    assert.doesNotMatch(source, forbidden, String(forbidden));
  }
  assert.equal(computeSystemIllumination.length, 3, 'no display-mode parameter');
  assert.equal(lightingGeometryAt.length, 2);
  const t = tree([star(1, { SemiMajorAxis: undefined }), planet(2, partial([{ Star: 1 }], 1.5e11, 3e7, { Eccentricity: 0 }))]);
  const c = computeSystemIllumination(t, EPOCH, 2, lightingGeometryAt(t, EPOCH, { estimates: true })).contributions[0];
  close(c.distanceM!, 1.5e11, 1e-9, 'circular orbit radius in metres');
});

test('co-orbiting siblings share one illustrative phase, so a binary pair stays on opposite sides of its barycentre', () => {
  const t = tree([
    star(1, partial([{ Null: 0 }], 2e12, 7e9, { Eccentricity: 0.12, OrbitalInclination: -30, Periapsis: 280 })),
    star(2, partial([{ Null: 0 }], 3e12, 7e9, { Eccentricity: 0.12, OrbitalInclination: -30, Periapsis: 100, StarType: 'M', Radius: 3e8, SurfaceTemperature: 2800 }))
  ]);
  assert.equal(illustrativeOrbitFor(t, 2)!.meanAnomalyDeg, illustrativeOrbitFor(t, 1)!.meanAnomalyDeg);
  const g = lightingGeometryAt(t, EPOCH, { estimates: true });
  for (const utc of [EPOCH, EPOCH + 2000 * DAY, EPOCH + 31_000 * DAY]) {
    const gg = lightingGeometryAt(t, utc, { estimates: true });
    const v1 = gg.displacement(0, 1).vector!, v2 = gg.displacement(0, 2).vector!;
    const cross = Math.hypot(v1.y * v2.z - v1.z * v2.y, v1.z * v2.x - v1.x * v2.z, v1.x * v2.y - v1.y * v2.x);
    assert.ok(cross <= 1e-6 * Math.hypot(v1.x, v1.y, v1.z) * Math.hypot(v2.x, v2.y, v2.z), 'collinear through the barycentre');
    assert.ok(v1.x * v2.x + v1.y * v2.y + v1.z * v2.z < 0, 'opposite sides');
    close(Math.hypot(v1.x, v1.y, v1.z) / Math.hypot(v2.x, v2.y, v2.z), 2e12 / 3e12, 1e-6, 'radius ratio = semi-major axis ratio');
    const separation = gg.displacement(1, 2).vector!;
    const a = 2e12 + 3e12, e = 0.12;
    assert.ok(Math.hypot(separation.x, separation.y, separation.z) >= a * (1 - e) * (1 - 1e-9) && Math.hypot(separation.x, separation.y, separation.z) <= a * (1 + e) * (1 + 1e-9));
  }
  assert.equal(g.displacement(1, 2).basis, 'estimated');
  // Siblings that differ in period are independent (no false coupling).
  const independent = tree([
    star(1, partial([{ Null: 0 }], 2e12, 7e9)), star(2, partial([{ Null: 0 }], 3e12, 9.9e9))
  ]);
  assert.notEqual(illustrativeOrbitFor(independent, 2)!.meanAnomalyDeg, illustrativeOrbitFor(independent, 1)!.meanAnomalyDeg);
  // The viewport illustration and the lighting estimate use the same orbit.
  const layout = buildSchematicLayout(t)!;
  for (const id of [1, 2]) {
    const entry = layout.entries.get(id)!;
    const orbit = illustrativeOrbitFor(t, id)!;
    assert.deepEqual(entry.geometry, orbit.geometry);
    assert.equal(entry.meanAnomalyDeg, orbit.meanAnomalyDeg);
    assert.equal(orbitLink(t, id)!.illustrative!.meanAnomalyDeg, orbit.meanAnomalyDeg);
  }
});

test('binary inference borrows recorded node, phase and epoch only from a compatible barycentric peer', () => {
  const a = full([{ Null: 0 }], 2e11, 864_000);
  const b = partial([{ Null: 0 }], 3e11, 864_000, { Periapsis: 210 });
  const make = (x: RawScan, y: RawScan) => tree([star(1, x), star(2, y)]);
  const paired = make(a, b);
  const derived = illustrativeOrbitFor(paired, 2)!;
  assert.equal(derived.geometry.ascendingNodeDeg, 20);
  assert.equal(derived.meanAnomalyDeg, 10);
  assert.equal(derived.epochMs, Date.parse(stamp));
  assert.equal(paired.nodes.get(2)!.scan.MeanAnomaly, undefined);
  assert.equal(buildSchematicLayout(paired)!.entries.get(2)!.epochMs, derived.epochMs);

  const later = new Date(Date.parse(stamp) + DAY).toISOString();
  const asynchronous = make(a, { ...b, MeanAnomaly: 46, timestamp: later });
  const aligned = illustrativeOrbitFor(asynchronous, 2)!;
  assert.equal(aligned.geometry.ascendingNodeDeg, 20);
  assert.equal(aligned.meanAnomalyDeg, 46);
  assert.equal(aligned.epochMs, Date.parse(later));

  for (const invalid of [
    { ...b, Periapsis: 30 },
    { ...b, AscendingNode: 170 },
    { ...b, MeanAnomaly: 45, timestamp: later },
    { ...b, MeanAnomaly: 46, timestamp: 'invalid' }
  ]) {
    const independent = illustrativeOrbitFor(make(a, invalid), 2)!;
    assert.notEqual(independent.geometry.ascendingNodeDeg, 20);
  }
  const nonBarycentric = tree([star(9), star(1, { ...a, Parents: [{ Star: 9 }] }),
    star(2, { ...b, Parents: [{ Star: 9 }] })]);
  assert.notEqual(illustrativeOrbitFor(nonBarycentric, 2)!.geometry.ascendingNodeDeg, 20);
  const ambiguous = tree([star(1, a), star(2, b), star(3, b)]);
  assert.notEqual(illustrativeOrbitFor(ambiguous, 2)!.geometry.ascendingNodeDeg, 20);
});

test('brown-dwarf reflection keeps the recorded balance separate from Exploration estimates', () => {
  const dwarf = star(2, partial([{ Null: 0 }], 2e11, 100_000_000, { StarType: 'Y', SurfaceTemperature: 550 }));
  const estimated = tree([star(1, full([{ Null: 0 }], 1e11, 100_000_000)), dwarf]);
  const body = estimated.nodes.get(2)!;
  const lit = ultracoolLighting(estimated, EPOCH, 2, 'Y', 550, systemLightingExposure(estimated, true),
    lightingGeometryAt(estimated, EPOCH, { estimates: true }));
  assert.equal(lit.balance.incidentVisibleY, 0);
  assert.ok(lit.displayBalance.incidentVisibleY > 0 && lit.weight > 0 && lit.set.lights.length > 0);
  for (const mode of ['Physical', 'Recorded Data Only']) {
    const strict = companionLightNotice(estimated, body, EPOCH, false);
    assert.match(strict.summary, /unknown.*no reflected light/, mode);
    assert.equal(strict.illumination.estimated, 0, mode);
  }
  const note = companionLightNotice(estimated, body, EPOCH, true);
  assert.match(note.summary, /Estimated companion light/);
  assert.doesNotMatch(note.summary + note.text, /no reflected light drawn|physical day-side/);

  const mixed = tree([star(1, full([{ Null: 0 }], 1e11, 1e8)),
    star(3, partial([{ Null: 0 }], 4e11, 2e8)),
    star(2, full([{ Null: 0 }], 2e11, 1e8, { StarType: 'Y', SurfaceTemperature: 550 }))]);
  const mixedBody = mixed.nodes.get(2)!;
  const recorded = companionLightNotice(mixed, mixedBody, EPOCH, false);
  const combined = companionLightNotice(mixed, mixedBody, EPOCH, true);
  assert.match(recorded.summary, /1 star.*partial/);
  assert.match(combined.summary, /Recorded \+ estimated companion light/);
  assert.match(combined.text, /Recorded-geometry visible irradiance/);
  assert.equal(combined.illumination.totalVisibleXyzWm2[1], recorded.illumination.totalVisibleXyzWm2[1]);
});

// ---- 7. Exposure, leakage and Recorded Data Only ----------------------------------
test('estimated lighting never leaks into Physical mode, exposure of recorded systems, or scientific outputs', () => {
  const estimatedOnly = tree([star(1, { SemiMajorAxis: undefined }), planet(2, partial([{ Star: 1 }], 1.5e11, 3e7))]);
  // Physical: no light, no exposure reference, empty light set.
  const physicalExposure = systemLightingExposure(estimatedOnly);
  assert.equal(physicalExposure.referenceVisibleWm2, null);
  const strict = computeSystemIllumination(estimatedOnly, EPOCH, 2);
  assert.equal(displayLightSet(strict, physicalExposure).lights.length, 0);
  // Exploration: a reference exists only because of the labelled estimate.
  const exploration = systemLightingExposure(estimatedOnly, true);
  assert.ok(exploration.referenceVisibleWm2! > 0);
  const lit = computeSystemIllumination(estimatedOnly, EPOCH, 2, lightingGeometryAt(estimatedOnly, EPOCH, { estimates: true }));
  const set = displayLightSet(lit, exploration);
  assert.equal(set.lights.length, 1);
  assert.equal(set.basis, 'estimated');
  assert.equal(set.status, 'unknown', 'the physical status stays unknown');
  assert.ok(displayVisibleY(lit) > 0 && lit.totalVisibleXyzWm2[1] === 0);
  // A system with any recorded lighting keeps its exposure exactly (no Exploration/Physical shift).
  const mixed = tree([
    star(1, full([{ Null: 5 }], 1e10, 3e8)),
    star(3, partial([{ Null: 5 }], 3e11, 6e9, { Radius: 6e8, SurfaceTemperature: 3200 })),
    planet(2, full([{ Null: 5 }], 1.5e11, 2e7)),
    planet(4, partial([{ Star: 3 }, { Null: 5 }], 9e10, 1e7))
  ]);
  assert.deepEqual(systemLightingExposure(mixed, true), systemLightingExposure(mixed));
  // The strict solver, forecasts and encounters never see an estimate.
  assert.equal(positionsAt(estimatedOnly, EPOCH, 'linear', 1).get(2) ?? null, null);
  for (const file of ['encounters.ts', 'encounterDiagnostics.ts', 'encounterWindows.ts', 'encounterNavigation.ts', 'orbitResolution.ts', 'hierarchy.ts']) {
    const text = readFileSync(new URL('../src/domain/' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /illuminationGeometry|illustrativeOrbit|estimates/, file + ' must stay strictly physical');
  }
});

test('Recorded Data Only and Physical view disable the estimate; Exploration enables it, in the inspector notes and the App wiring', () => {
  const t = tree([star(1, { SemiMajorAxis: undefined }), planet(2, partial([{ Star: 1 }], 1.5e11, 3e7))]);
  const body = t.nodes.get(2)!;
  const off = planetLightingNotice(t, body, EPOCH, false);
  assert.doesNotMatch(off.summary + off.text, /ESTIMATED/);
  assert.match(off.summary, /unlit/);
  const on = planetLightingNotice(t, body, EPOCH, true);
  assert.match(on.summary, /ESTIMATED/);
  assert.match(on.text, /Physical view shows no light from these stars/);
  assert.equal(off.illumination.totalBolometricWm2, on.illumination.totalBolometricWm2, 'physical figures are identical');
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  assert.equal((app.match(/estimatedLighting=\{!recordedDataOnly\}/g) ?? []).length, 3, 'orrery (which also lights the flat map portraits), inspector preview and model notes read the same preference');
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.match(scene, /const estimates = planetDisplayRef\.current === 'exploration' && estimatedLightingRef\.current;/);
  const preview = readFileSync(new URL('../src/rendering/BodyPreview3D.tsx', import.meta.url), 'utf8');
  assert.match(preview, /const estimates = planetDisplayRef\.current === 'exploration' && estimatedLightingRef\.current;/);
});

test('mixed light reaches the renderer contract and inspector with matching provenance', () => {
  const t = tree([
    star(1, full([{ Null: 5 }], 1e10, 3e8)),
    star(3, partial([{ Null: 5 }], 3e11, 6e9, { Radius: 6e8, SurfaceTemperature: 3200 })),
    planet(2, full([{ Null: 5 }], 1.5e11, 2e7))
  ]);
  const pipeline = (utc: number) => {
    const g = lightingGeometryAt(t, utc, { estimates: true });
    return planetaryDisplay(displayLightSet(computeSystemIllumination(t, utc, 2, g), systemLightingExposure(t, true)), 'exploration');
  };

  const note = planetLightingNotice(t, t.nodes.get(2)!, EPOCH, true).illumination;
  assert.equal(note.basis, 'mixed');
  assert.equal(note.contributing, 1);
  assert.equal(note.estimated, 1);
  const set = pipeline(EPOCH);
  assert.equal(set.basis, 'mixed');
  assert.deepEqual(set.lights.flatMap(light => light.sourceIds).sort(), [1, 3]);
  assert.ok(set.lights.every(light => light.color.some(channel => channel > 0)));
});

test('unresolved worlds with a recorded radius take the lit material path in the orrery; stars and radius-less bodies do not', () => {
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.match(scene, /const litSchematic = schematic && node\.kind === 'Planet'\s*&& typeof node\.scan\.Radius === 'number' && Number\.isFinite\(node\.scan\.Radius\) && node\.scan\.Radius > 0;/);
  assert.match(scene, /: schematic && !litSchematic \? new THREE\.MeshBasicMaterial\(/, 'only unlit schematic bodies keep the flat material');
  assert.match(scene, /clouds: plan\.clouds && atmosphereOn && \(!schematic \|\| litSchematic\)/);
  assert.match(scene, /if \(star \|\| \(schematic && !litSchematic\)\) starRingViews\.set\(node\.id, ringView\);/, 'a lit world is lit once, through physicalLights');
  assert.match(scene, /id, occluders && !physical\.get\(id\) \? eclipseBodiesFor\(tree, geometry, id\) : occluders,/);
});

test('exposure sampling spans the illustrative periods, so an estimate-only system is sampled over its whole orbit', () => {
  const t = tree([star(1, { SemiMajorAxis: undefined }), planet(2, partial([{ Star: 1 }], 1.5e11, 3e7, { Eccentricity: 0.4 }))]);
  const recorded = systemLightingExposure(t);
  assert.equal(recorded.samples, 1, 'no recorded period: one sample, no reference');
  const exploration = systemLightingExposure(t, true);
  assert.equal(exploration.samples, 32);
  assert.equal(exploration.sampledBodies, 1);
  assert.deepEqual(systemLightingExposure(t, true), exploration, 'cached and deterministic');
});
