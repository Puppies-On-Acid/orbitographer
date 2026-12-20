import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import {
  EARTH_FLUX_WM2, HZ_BOUNDARIES, KOPPARAPU_2014, SOLAR_LUMINOSITY_W, bodyZoneAt, boundaryFlux, classify,
  habitableZoneContours, habitableZoneHosts, massVariantText, orbitExposure, recordedTerraformState, starHabitableZone,
  weightFlux, zoneIndicesAtPoint
} from '../src/domain/habitableZones.ts';
import { positionsAt } from '../src/domain/hierarchy.ts';
import { systemSources } from '../src/domain/stellarRadiometry.ts';
import { syzygyVeilDemo } from '../src/domain/eclipseDemo.ts';
import type { BodyRecord, RawScan, SystemSnapshot } from '../src/domain/types.ts';

const AU = 149_597_870_700, RSUN = 695_700_000, GM_SUN = 1.3271244e20;
const EPOCH = '2026-12-17T00:00:00Z', EPOCH_MS = Date.parse(EPOCH);
const period = (axis: number, gm: number) => 2 * Math.PI * Math.sqrt(axis ** 3 / gm);
const close = (actual: number, expected: number, rel: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= rel * Math.abs(expected), what + ': ' + actual + ' vs ' + expected);

function snapshot(records: [number, string, BodyRecord['kind'], RawScan][]): SystemSnapshot {
  const address = '9007199254711100';
  return { address, name: 'HZ bench', bodies: records.map(([id, name, kind, fields]) => ({ id, name, kind,
    scan: { timestamp: EPOCH, BodyID: id, SystemAddress: address, ...fields } })) };
}
const planet = (axis: number, extra: RawScan = {}): RawScan => ({ PlanetClass: 'Rocky body', Radius: 6.4e6, MassEM: 1,
  Parents: [{ Star: 0 }], SemiMajorAxis: axis, OrbitalPeriod: period(axis, GM_SUN), Eccentricity: 0, OrbitalInclination: 0,
  Periapsis: 0, AscendingNode: 0, MeanAnomaly: 0, ...extra });
const sun = (fields: RawScan = {}): RawScan => ({ StarType: 'G', StellarMass: 1, Radius: RSUN, SurfaceTemperature: 5772, ...fields });

test('Kopparapu coefficients reproduce the solar effective fluxes and the published solar distances', () => {
  for (const b of HZ_BOUNDARIES) assert.equal(boundaryFlux(b, 5780), KOPPARAPU_2014[b][0]);
  close(EARTH_FLUX_WM2, 1361, 0.001, 'present Earth flux');
  close(SOLAR_LUMINOSITY_W, 3.828e26, 0.001, 'nominal solar luminosity');
  const zone = starHabitableZone(systemSources(buildHierarchy(snapshot([[0, 'Sun', 'Star', sun()]])))[0]);
  assert.equal(zone.status, 'ok');
  // Kopparapu et al. 2014 quote 0.95 (runaway) and 1.67 AU (maximum greenhouse) for the Sun.
  close(zone.distancesM!.runawayGreenhouse / AU, 1 / Math.sqrt(boundaryFlux('runawayGreenhouse', 5772)!), 1e-9, 'runaway');
  close(zone.distancesM!.runawayGreenhouse / AU, 0.95, 0.01, 'runaway (published)');
  close(zone.distancesM!.maximumGreenhouse / AU, 1.67, 0.01, 'maximum greenhouse (published)');
  assert.ok(zone.distancesM!.recentVenus < zone.distancesM!.runawayGreenhouse);
  assert.ok(zone.distancesM!.earlyMars > zone.distancesM!.maximumGreenhouse);
});

test('stars outside 2600-7200 K are never extrapolated', () => {
  assert.equal(boundaryFlux('runawayGreenhouse', 2599), null);
  assert.equal(boundaryFlux('earlyMars', 7201), null);
  const tree = buildHierarchy(snapshot([
    [0, 'WD', 'Star', { StarType: 'DA', StellarMass: 0.6, Radius: 8e6, SurfaceTemperature: 12000 }],
    [1, 'b', 'Planet', planet(0.01 * AU)]
  ]));
  assert.equal(starHabitableZone(systemSources(tree)[0]).status, 'outside-model');
  assert.equal(bodyZoneAt(tree, 1, EPOCH_MS).status, 'outside-model');
  assert.equal(orbitExposure(tree, 1, EPOCH_MS).status, 'unavailable');
});

test('an Earth analogue is in the conservative zone for its whole orbit; Venus and Mars analogues are not', () => {
  const tree = buildHierarchy(snapshot([
    [0, 'Sun', 'Star', sun()],
    [1, 'Venus', 'Planet', planet(0.723 * AU)],
    [2, 'Earth', 'Planet', planet(AU, { TerraformState: 'Terraformable' })],
    [3, 'Mars', 'Planet', planet(1.524 * AU, { Eccentricity: 0.0934 })]
  ]));
  assert.equal(bodyZoneAt(tree, 1, EPOCH_MS).zone, 'too-hot');
  assert.equal(bodyZoneAt(tree, 2, EPOCH_MS).zone, 'conservative');
  const earth = orbitExposure(tree, 2, EPOCH_MS);
  assert.equal(earth.method, 'single-star-geometry');
  assert.equal(earth.fractions!.conservative, 1);
  assert.equal(earth.transitions.length, 0);
  close(earth.minEarthFluxes!, 1, 1e-6, 'Earth flux');
  // Elite's record stays a separate fact.
  assert.equal(recordedTerraformState(tree, 2), 'Terraformable');
  assert.equal(recordedTerraformState(tree, 1), null);
});

test('an eccentric orbit gives time fractions without phase and dated crossings with phase', () => {
  const axis = 1.5 * AU;
  const noPhase = planet(axis, { Eccentricity: 0.4 });
  delete noPhase.MeanAnomaly;
  const geometryOnly = buildHierarchy(snapshot([[0, 'Sun', 'Star', sun()], [1, 'b', 'Planet', noPhase]]));
  const blind = orbitExposure(geometryOnly, 1, EPOCH_MS);
  assert.equal(blind.method, 'single-star-geometry');
  assert.ok(blind.transitions.length >= 2);
  assert.ok(blind.transitions.every(t => t.utcMs === null));
  const sum = Object.values(blind.fractions!).reduce((a, b) => a + b, 0);
  close(sum, 1, 1e-9, 'fractions sum');
  // Kepler's second law: most time is spent far out, so colder zones dominate.
  assert.ok(blind.fractions!['too-cold'] + blind.fractions!['optimistic-outer'] > blind.fractions!.conservative);
  const phased = orbitExposure(buildHierarchy(snapshot([[0, 'Sun', 'Star', sun()], [1, 'b', 'Planet', planet(axis, { Eccentricity: 0.4 })]])), 1, EPOCH_MS);
  assert.deepEqual(phased.fractions, blind.fractions);
  const per = period(axis, GM_SUN) * 1000;
  assert.ok(phased.transitions.every(t => t.utcMs! >= EPOCH_MS && t.utcMs! < EPOCH_MS + per));
  assert.ok(phased.transitions.every((t, i, all) => i === 0 || all[i - 1].utcMs! <= t.utcMs!));
});

test('spectral weighting: cool starlight counts more toward the inner boundaries than the same flux of sunlight', () => {
  const g = weightFlux([{ temperatureK: 5780, fluxWm2: EARTH_FLUX_WM2 }]);
  const m = weightFlux([{ temperatureK: 3500, fluxWm2: EARTH_FLUX_WM2 }]);
  assert.ok(m.indices!.runawayGreenhouse > g.indices!.runawayGreenhouse);
  // Two equal stars add linearly.
  const two = weightFlux([{ temperatureK: 5000, fluxWm2: 600 }, { temperatureK: 5000, fluxWm2: 600 }]);
  const one = weightFlux([{ temperatureK: 5000, fluxWm2: 1200 }]);
  for (const b of HZ_BOUNDARIES) close(two.indices![b], one.indices![b], 1e-12, b);
  assert.equal(classify(g.indices!), 'conservative');
});

test('missing star data makes the zone a lower bound, black holes give no light', () => {
  const partial = buildHierarchy(snapshot([
    [0, 'AB', 'Barycentre', {}],
    [1, 'A', 'Star', { ...sun(), Parents: [{ Null: 0 }], SemiMajorAxis: 0.05 * AU, OrbitalPeriod: period(0.1 * AU, GM_SUN * 2),
      Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0, MeanAnomaly: 0 }],
    [2, 'B', 'Star', { StarType: 'K', StellarMass: 1, Parents: [{ Null: 0 }], SemiMajorAxis: 0.05 * AU, OrbitalPeriod: period(0.1 * AU, GM_SUN * 2),
      Eccentricity: 0, OrbitalInclination: 0, Periapsis: 180, AscendingNode: 0, MeanAnomaly: 0 }],
    [3, 'c', 'Planet', { ...planet(1.2 * AU), Parents: [{ Null: 0 }], OrbitalPeriod: period(1.2 * AU, GM_SUN * 2) }]
  ]));
  const zone = bodyZoneAt(partial, 3, EPOCH_MS);
  assert.equal(zone.status, 'lower-bound');
  assert.equal(zone.zone, null);
  assert.ok(zone.recordedStarsZone);
  const hole = buildHierarchy(snapshot([[0, 'BH', 'Star', { StarType: 'H', StellarMass: 10, Radius: 30000 }], [1, 'b', 'Planet', planet(AU)]]));
  assert.equal(bodyZoneAt(hole, 1, EPOCH_MS).status, 'no-light');
});

test('circumbinary exposure samples the physical ephemeris of every star', () => {
  const tree = buildHierarchy(syzygyVeilDemo());
  const earthLike = [...tree.nodes.values()].find(n => n.scan.PlanetClass === 'Earthlike body')!;
  const exposure = orbitExposure(tree, earthLike.id, EPOCH_MS, 180);
  assert.equal(exposure.method, 'sampled-ephemeris');
  assert.equal(exposure.coverage, 1);
  close(Object.values(exposure.fractions!).reduce((a, b) => a + b, 0), 1, 1e-9, 'fractions sum');
  assert.ok(exposure.maxEarthFluxes! >= exposure.minEarthFluxes!);
  // A point contour agrees with the body classification at the body's own position.
  const pos = positionsAt(tree, EPOCH_MS, 'linear', 1);
  const point = zoneIndicesAtPoint(tree, pos, pos.get(earthLike.id)!)!;
  const body = bodyZoneAt(tree, earthLike.id, EPOCH_MS);
  close(point.earthFluxes, body.flux.earthFluxes, 1e-9, 'point vs body flux');
});

test('runaway limit follows the recorded planet mass within the published 0.1-5 Earth-mass fits only', () => {
  const t = 5780;
  assert.equal(boundaryFlux('runawayGreenhouse', t, 1), boundaryFlux('runawayGreenhouse', t));
  close(boundaryFlux('runawayGreenhouse', t, 5)!, 1.188, 1e-12, '5 M⊕');
  close(boundaryFlux('runawayGreenhouse', t, 0.1)!, 0.990, 1e-12, '0.1 M⊕');
  const two = boundaryFlux('runawayGreenhouse', t, 2)!;
  assert.ok(two > 1.107 && two < 1.188, 'interpolated between 1 and 5 M⊕');
  // Outside the fits, and for the other limits, the 1 M⊕ curve stays.
  assert.equal(boundaryFlux('runawayGreenhouse', t, 20), boundaryFlux('runawayGreenhouse', t));
  assert.equal(boundaryFlux('maximumGreenhouse', t, 5), boundaryFlux('maximumGreenhouse', t));
  // A heavier planet can sit closer in and stay below its runaway limit.
  const near = (mass: number) => buildHierarchy(snapshot([[0, 'Sun', 'Star', sun()], [1, 'b', 'Planet', planet(0.93 * AU, { MassEM: mass })]]));
  assert.equal(bodyZoneAt(near(5), 1, EPOCH_MS).zone, 'conservative');
  assert.equal(bodyZoneAt(near(1), 1, EPOCH_MS).zone, 'optimistic-inner');
  assert.equal(massVariantText(50), '1 M⊕ fits (recorded mass outside the 0.1–5 M⊕ fits)');
});

test('single-star contours are circles at the analytic boundary distances; binary contours enclose both stars', () => {
  const tree = buildHierarchy(snapshot([[0, 'Sun', 'Star', sun()], [1, 'Earth', 'Planet', planet(AU)]]));
  assert.deepEqual(habitableZoneHosts(tree), [0]);
  const pos = positionsAt(tree, EPOCH_MS, 'linear', 1);
  const contour = habitableZoneContours(tree, 0, pos, 24);
  assert.equal(contour.status, 'ok');
  const zone = starHabitableZone(systemSources(tree)[0]);
  for (const b of HZ_BOUNDARIES) for (const p of contour.boundaries[b]) close(Math.hypot(p!.x, p!.y, p!.z), zone.distancesM![b], 1e-6, b);
  const veil = buildHierarchy(syzygyVeilDemo());
  const hosts = habitableZoneHosts(veil);
  assert.ok(hosts.includes(0), 'the binary barycentre hosts circumbinary planets');
  const binary = habitableZoneContours(veil, 0, positionsAt(veil, EPOCH_MS, 'linear', 1), 48);
  assert.equal(binary.status, 'ok');
  const radii = binary.boundaries.maximumGreenhouse.filter(Boolean).map(p => Math.hypot(p!.x, p!.y, p!.z));
  assert.ok(radii.length === 48 && Math.min(...radii) > 0.12 * AU, 'outer conservative edge lies beyond the pair');
  assert.ok(Math.max(...radii) / Math.min(...radii) < 1.2, 'nearly circular far from a compact pair');
});

test('contours with an unresolved star are lower bounds; no in-model star gives none', () => {
  const tree = buildHierarchy(snapshot([
    [0, 'Sun', 'Star', sun()], [1, 'b', 'Planet', planet(AU)],
    [2, 'Far', 'Star', { StarType: 'K', StellarMass: 0.7, Parents: [{ Star: 0 }], SemiMajorAxis: 300 * AU, OrbitalPeriod: period(300 * AU, GM_SUN),
      Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0, MeanAnomaly: 0 }]
  ]));
  const contour = habitableZoneContours(tree, 0, positionsAt(tree, EPOCH_MS, 'linear', 1), 12);
  assert.equal(contour.status, 'lower-bound');
  assert.equal(contour.gaps, 1);
  const wd = buildHierarchy(snapshot([[0, 'WD', 'Star', { StarType: 'DA', StellarMass: 0.6, Radius: 8e6, SurfaceTemperature: 12000 }], [1, 'b', 'Planet', planet(0.01 * AU)]]));
  assert.equal(habitableZoneContours(wd, 0, positionsAt(wd, EPOCH_MS, 'linear', 1), 12).status, 'unavailable');
});

test('a host star with unknown relative position still gives a flagged colder-limit exposure and a lower-bound contour', () => {
  const noPhaseStar = (fields: RawScan): RawScan => { const f = { ...fields }; delete f.MeanAnomaly; return f; };
  const tree = buildHierarchy(snapshot([
    [0, 'AB', 'Barycentre', {}],
    [1, 'A', 'Star', noPhaseStar({ ...sun(), Parents: [{ Null: 0 }], SemiMajorAxis: 20 * AU, OrbitalPeriod: period(60 * AU, GM_SUN * 1.6),
      Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0, MeanAnomaly: 0 })],
    [2, 'B', 'Star', noPhaseStar({ StarType: 'M', StellarMass: 0.6, Radius: 4e8, SurfaceTemperature: 3500, Parents: [{ Null: 0 }],
      SemiMajorAxis: 40 * AU, OrbitalPeriod: period(60 * AU, GM_SUN * 1.6), Eccentricity: 0, OrbitalInclination: 0, Periapsis: 180, AscendingNode: 0 })],
    [3, 'A 1', 'Planet', { ...planet(AU), Parents: [{ Star: 1 }, { Null: 0 }] }]
  ]));
  const exposure = orbitExposure(tree, 3, EPOCH_MS);
  assert.equal(exposure.method, 'host-star-only');
  assert.equal(exposure.status, 'partial');
  assert.equal(exposure.fractions!.conservative, 1);
  assert.match(exposure.reasons.join(), /colder limits/);
  const contour = habitableZoneContours(tree, 1, positionsAt(tree, EPOCH_MS, 'linear', 1), 12);
  assert.equal(contour.status, 'lower-bound');
  assert.equal(contour.gaps, 1);
  const zone = starHabitableZone(systemSources(tree).find(s => s.id === 1)!);
  close(Math.hypot(contour.boundaries.runawayGreenhouse[0]!.x, contour.boundaries.runawayGreenhouse[0]!.y, contour.boundaries.runawayGreenhouse[0]!.z), zone.distancesM!.runawayGreenhouse, 1e-6, 'host-only boundary');
});
