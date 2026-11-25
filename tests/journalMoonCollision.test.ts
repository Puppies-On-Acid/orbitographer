import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { forecastPairRecurrences, forecastPotentialOverlaps, nextConfirmedRecurringOverlap, siblingSynodicDays, summarizePairRecurrences } from '../src/domain/encounters.ts';
import { orbitChordErrorBoundMetres, orbitPathSegments } from '../src/domain/orbitPrecision.ts';
import { physicalPairSeparationAt, localClosestApproachAfter } from '../src/domain/encounterDiagnostics.ts';
import { readOrbit } from '../src/domain/kepler.ts';
import { numberField } from '../src/domain/types.ts';
import { conservativeContactWindows } from '../src/domain/encounterWindows.ts';
import { conservativeSeparationChangeBoundM } from '../src/domain/intervalBounds.ts';
import { activeEncounterForPair, nextContactCursor } from '../src/domain/encounterNavigation.ts';

/**
 * Compact physics-only regression based on two 2026 Elite journal Scan events
 * supplied for a collision investigation. No original journal text, commander
 * details, SystemAddress or other unrelated user data are committed.
 *
 * Shared parent 8 has a real orbit, so a missing shared-parent cancellation
 * or a mistaken journal angle sign shifts these moons by thousands of km.
 */
const EPOCH = '2026-09-12T12:25:25Z';
const SYSTEM = {
  address: 'not-a-real-address',
  name: 'Observed Moon Geometry Regression',
  bodies: [
    { id: 0, name: 'Reference star', kind: 'Star' as const, scan: { StarType: 'G' } },
    { id: 8, name: 'Host planet', kind: 'Planet' as const, scan: {
      timestamp: '2026-09-12T12:25:30Z', Parents: [{ Star: 0 }],
      Radius: 9_909_473,
      SemiMajorAxis: 135_553_902_387.61902, Eccentricity: 0.000129,
      OrbitalInclination: -0.028987, Periapsis: 280.44058,
      AscendingNode: 10.956808, OrbitalPeriod: 23_866_878.74794,
      MeanAnomaly: 245.792505
    } },
    { id: 11, name: 'Moon 2 b', kind: 'Planet' as const, scan: {
      timestamp: EPOCH, Parents: [{ Planet: 8 }, { Star: 0 }],
      Radius: 537_448.25,
      SemiMajorAxis: 191_959_667.205811, Eccentricity: 0.004706,
      OrbitalInclination: 0.044693, Periapsis: 353.830058,
      AscendingNode: 22.212103, OrbitalPeriod: 352_967.053652,
      MeanAnomaly: 144.423408
    } },
    { id: 12, name: 'Moon 2 c', kind: 'Planet' as const, scan: {
      timestamp: '2026-09-12T12:25:32Z', Parents: [{ Planet: 8 }, { Star: 0 }],
      Radius: 502_269.53125,
      SemiMajorAxis: 192_579_877.376556, Eccentricity: 0.002466,
      OrbitalInclination: 0.659101, Periapsis: 129.975358,
      AscendingNode: -170.866813, OrbitalPeriod: 354_679.077864,
      MeanAnomaly: 17.312427
    } }
  ]
};

const EXPECTED_CONTACT_UTC = Date.parse('2028-07-26T05:02:59Z');
const OBSERVATORY_REFERENCE_UTC = Date.parse('2028-07-26T04:40:00Z');

test('surveyed moons are nearby, not opposite each other at the Observatory reference', () => {
  const tree = buildHierarchy(SYSTEM);
  const positions = positionsAt(tree, OBSERVATORY_REFERENCE_UTC, 'linear', 1);
  const a = positions.get(11);
  const b = positions.get(12);
  assert.ok(a && b, 'both moons must have resolvable positions');
  const centreDistance = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  // Independent calculation: 1,053.214 km at 04:40. The former unsigned
  // angle convention incorrectly placed the moons ~323,814 km apart.
  assert.ok(Math.abs(centreDistance - 1_053_214) < 500,
    'ED angle conventions, anomaly epochs and shared parent must agree');
  const radii = 537_448.25 + 502_269.53125;
  assert.ok(centreDistance > radii, 'their surfaces have not met by 04:40');
});

test('surveyed eccentric moons have a July 3314 contact in the next day', async () => {
  const tree = buildHierarchy(SYSTEM);
  const report = await forecastPotentialOverlaps(tree, OBSERVATORY_REFERENCE_UTC, 1);
  assert.equal(report.candidatePairs, 1);
  const event = report.events.find(item =>
    item.bodyAId === 11 && item.bodyBId === 12);
  assert.ok(event, 'must retain the detected candidate even with partial timing coverage');
  assert.equal(event.ongoingAtStart, false);
  assert.ok(Math.abs(event.firstContactUtcMs - EXPECTED_CONTACT_UTC) < 5 * 60_000,
    'modeled first contact should be near 05:03 Elite UTC');
});

test('five-year scan from 3312 includes the observed July 3314 moon candidate', async () => {
  const tree = buildHierarchy(SYSTEM);
  const start = Date.parse('2026-11-13T00:00:00Z');
  const report = await forecastPotentialOverlaps(tree, start, 1825);
  assert.equal(report.candidatePairs, 1);
  const event = report.events.find(item =>
    item.bodyAId === 11 && item.bodyBId === 12);
  assert.ok(event, 'long-range budget must still surface the modeled July 3314 contact');
  assert.ok(Math.abs(event.firstContactUtcMs - EXPECTED_CONTACT_UTC) < 10 * 60_000);
});

test('detailed moon orbit polyline resolves substantially below collision penetration', () => {
  const moon = SYSTEM.bodies[2].scan;
  const geometry = readOrbit(moon).geometry;
  const radius = numberField(moon, 'Radius');
  assert.ok(geometry && radius !== null);
  const ordinary = orbitPathSegments(geometry, radius, false);
  const detailed = orbitPathSegments(geometry, radius, true);
  // The old 192-chord error is about 25.7 km for this orbit; the
  // refined selected curve must be better than 0.2 km.
  assert.ok(orbitChordErrorBoundMetres(geometry.semiMajorAxis, 192) > 25_000);
  assert.ok(orbitChordErrorBoundMetres(geometry.semiMajorAxis, ordinary) < 2_000);
  assert.ok(orbitChordErrorBoundMetres(geometry.semiMajorAxis, detailed) < 200);
  assert.ok(detailed > ordinary);
  assert.ok(detailed <= 4096);
});

test('orbit-path precision remains bounded for enormous and unknown-radius orbits', () => {
  const distant = { semiMajorAxis: 2e15, eccentricity: 0.98,
    inclinationDeg: 13, periapsisDeg: 50, ascendingNodeDeg: 30 };
  assert.ok(orbitPathSegments(distant, null, false) <= 2048);
  assert.ok(orbitPathSegments(distant, null, true) <= 4096);
  assert.throws(() => orbitPathSegments({ ...distant, eccentricity: 1 }, null, true),
    RangeError);
});

test('physical separation of real moons is independent of display and accurate to kilometre scale', () => {
  const tree = buildHierarchy(SYSTEM);
  const atReport = physicalPairSeparationAt(tree, 11, 12, OBSERVATORY_REFERENCE_UTC);
  assert.ok(atReport);
  assert.ok(Math.abs(atReport.centreMetres - 1_053_214) < 500);
  assert.ok(Math.abs(atReport.clearanceMetres - 13_496) < 500);
  assert.equal(atReport.overlapping, false);
  const atMinimum = physicalPairSeparationAt(tree, 11, 12,
    Date.parse('2028-07-26T06:11:31Z'));
  assert.ok(atMinimum);
  assert.ok(Math.abs(atMinimum.centreMetres - 1_022_150) < 800);
  assert.ok(Math.abs(atMinimum.clearanceMetres + 17_560) < 800);
  assert.equal(atMinimum.overlapping, true);
});

test('on-demand local minimum estimates scanned moon encounter without fixed time grid', () => {
  const tree = buildHierarchy(SYSTEM);
  const minimum = localClosestApproachAfter(
    tree, 11, 12, EXPECTED_CONTACT_UTC);
  assert.ok(minimum);
  assert.ok(Math.abs(minimum.utcMs - Date.parse('2028-07-26T06:11:31Z')) < 120_000);
  assert.ok(minimum.clearanceMetres < -16_000);
  assert.ok(minimum.evaluations < 250);
  assert.equal(localClosestApproachAfter(tree, 11, 9999, EXPECTED_CONTACT_UTC), null);
  assert.equal(physicalPairSeparationAt(tree, 11, 11, EXPECTED_CONTACT_UTC), null);
});

test('observed moon synodic alignment cycle is approximately 846.34 days, not guaranteed collision cadence', () => {
  const tree = buildHierarchy(SYSTEM);
  const predicted = siblingSynodicDays(tree, 11, 12);
  assert.ok(predicted !== null);
  assert.ok(Math.abs(predicted - 846.342394) < 0.001);
  assert.equal(siblingSynodicDays(tree, 0, 11), null);
});

test('recurrence searches enumerate distinct circular contacts with actual exit times', async () => {
  const at = '2026-11-13T00:00:00Z';
  const start = Date.parse(at);
  const moon = (_id: number, periodSec: number, phase: number) => ({
    Parents: [{ Star: 0 }], Radius: 300_000, SemiMajorAxis: 10_000_000,
    Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0,
    AscendingNode: 0, OrbitalPeriod: periodSec, MeanAnomaly: phase, timestamp: at
  });
  const tree = buildHierarchy({ address: '31', name: 'Repeat contacts', bodies: [
    { id: 0, name: 'Host', kind: 'Star', scan: { StarType: 'G' } },
    { id: 1, name: 'Fast', kind: 'Planet', scan: moon(1, 10_000, 0) },
    { id: 2, name: 'Slow', kind: 'Planet', scan: moon(2, 20_000, 180) }
  ]});
  const report = await forecastPairRecurrences(tree, 1, 2, start, 1);
  assert.equal(report.complete, true,
    'circular entry/exit must stay complete at fractional-ms UTC boundaries; ' +
      JSON.stringify({
        count: report.episodes.length, truncated: report.truncated,
        evaluations: report.evaluations, first: report.episodes[0]
      }));
  assert.ok(report.episodes.length >= 4);
  assert.ok(report.episodes.length <= 5);
  assert.ok(Math.abs((report.synodicDays ?? 0) - 20_000 / 86_400) < 1e-9);
  for (const episode of report.episodes) {
    assert.equal(episode.provisional, false);
    assert.ok(episode.lastContactUtcMs !== null && episode.lastContactUtcMs > episode.firstContactUtcMs);
    const entrySeparation = physicalPairSeparationAt(
      tree, 1, 2, episode.firstContactUtcMs);
    assert.ok(entrySeparation);
    assert.ok(entrySeparation.clearanceMetres < 100,
      'entry is a true physical-sphere crossing within numerical tolerance');
  }
  for (const interval of report.observedIntervalsDays) {
    assert.ok(Math.abs(interval - 20_000 / 86_400) < 0.001);
  }
});

test('real surveyed eccentric moons provide bounded recurring overlap predictions after July 3314', async () => {
  const tree = buildHierarchy(SYSTEM);
  const start = Date.parse('2028-07-26T04:40:00Z');
  const report = await forecastPairRecurrences(tree, 11, 12, start, 3650);
  assert.ok(report.episodes.length >= 1,
    'at least the first observed 3314 encounter should be found');
  assert.ok(Math.abs(report.episodes[0].firstContactUtcMs - EXPECTED_CONTACT_UTC) < 5 * 60_000);
  assert.ok(report.episodes[0].lastContactUtcMs !== null);
  assert.ok(report.episodes[0].lastContactUtcMs > report.episodes[0].firstContactUtcMs);
  assert.ok(report.evaluations <= 300_000 + 48);
  assert.ok(report.episodes.length <= 24);
  // Even if more overlaps are found, they need not equal the mean synodic cycle.
  assert.ok(Math.abs((report.synodicDays ?? 0) - 846.342394) < 0.001);
});

test('recurrence requires complete known radii and phase, and rejects an invalid lookahead', async () => {
  const tree = buildHierarchy(SYSTEM);
  const now = Date.parse('2028-07-26T04:40:00Z');
  await assert.rejects(forecastPairRecurrences(tree, 11, 11, now, 7), RangeError);
  await assert.rejects(forecastPairRecurrences(tree, 11, 12, now, 18251), RangeError);
  await assert.rejects(forecastPairRecurrences(tree, 11, 999, now, 7), RangeError);
  await assert.rejects(forecastPairRecurrences(tree, 11, 0, now, 7), RangeError);
});

test('orbital alignments can recur without any modeled collisions', async () => {
  const at = '2026-11-13T00:00:00Z';
  const scan = (semiMajor: number, periodSec: number) => ({
    Parents: [{ Star: 0 }], Radius: 40_000,
    SemiMajorAxis: semiMajor, Eccentricity: 0,
    OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0,
    OrbitalPeriod: periodSec, MeanAnomaly: 0, timestamp: at
  });
  const tree = buildHierarchy({ address: '32', name: 'Safe alignment', bodies: [
    { id: 0, name: 'Host', kind: 'Star', scan: { StarType: 'G' } },
    { id: 1, name: 'Inner', kind: 'Planet', scan: scan(10_000_000, 10_000) },
    { id: 2, name: 'Outer', kind: 'Planet', scan: scan(12_000_000, 20_000) }
  ]});
  const report = await forecastPairRecurrences(tree, 1, 2, Date.parse(at), 7);
  assert.ok(report.synodicDays !== null && report.synodicDays > 0);
  assert.equal(report.complete, true);
  assert.equal(report.episodes.length, 0,
    'regular conjunction is not equivalent to overlapping physical radii');
});

test('recurrence includes overlap ongoing at the start and does not double-count the exit', async () => {
  const at = '2026-11-13T00:00:00Z';
  const scan = (periodSec: number) => ({
    Parents: [{ Star: 0 }], Radius: 300_000,
    SemiMajorAxis: 10_000_000, Eccentricity: 0,
    OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0,
    OrbitalPeriod: periodSec, MeanAnomaly: 0, timestamp: at
  });
  const tree = buildHierarchy({ address: '33', name: 'Already intersecting', bodies: [
    { id: 0, name: 'Host', kind: 'Star', scan: { StarType: 'G' } },
    { id: 1, name: 'Fast', kind: 'Planet', scan: scan(10_000) },
    { id: 2, name: 'Slow', kind: 'Planet', scan: scan(20_000) }
  ]});
  const report = await forecastPairRecurrences(tree, 1, 2, Date.parse(at), 1);
  assert.equal(report.complete, true,
    'repeated circular overlap boundaries must remain conclusive; ' +
      JSON.stringify({
        count: report.episodes.length, truncated: report.truncated,
        evaluations: report.evaluations, first: report.episodes[0]
      }));
  assert.equal(report.episodes.length, 5);
  assert.equal(report.episodes[0].ongoingAtStart, true);
  assert.equal(report.episodes[0].firstContactUtcMs, Date.parse(at));
  for (let index = 1; index < report.episodes.length; index++) {
    assert.ok(report.episodes[index].firstContactUtcMs >
      report.episodes[index - 1].lastContactUtcMs!,
      'distinct overlap episodes must not be duplicated at their exits');
  }
});

test('rapid repeated overlaps respect the episode cap and report incomplete coverage', async () => {
  const at = '2026-11-13T00:00:00Z';
  const scan = (periodSec: number) => ({
    Parents: [{ Star: 0 }], Radius: 300_000,
    SemiMajorAxis: 10_000_000, Eccentricity: 0,
    OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0,
    OrbitalPeriod: periodSec, MeanAnomaly: 180, timestamp: at
  });
  const tree = buildHierarchy({ address: '34', name: 'Dense overlaps', bodies: [
    { id: 0, name: 'Host', kind: 'Star', scan: { StarType: 'G' } },
    { id: 1, name: 'Fast', kind: 'Planet', scan: scan(10) },
    { id: 2, name: 'Slow', kind: 'Planet', scan: scan(20) }
  ]});
  const report = await forecastPairRecurrences(tree, 1, 2, Date.parse(at), 1);
  assert.equal(report.episodes.length, report.maxEpisodes);
  assert.equal(report.truncated, true);
  assert.equal(report.complete, false);
});

test('recurrence summary gives a modeled rate only after complete coverage', async () => {
  const at = '2026-11-13T00:00:00Z';
  const scan = (periodSec: number) => ({
    Parents: [{ Star: 0 }], Radius: 300_000,
    SemiMajorAxis: 10_000_000, Eccentricity: 0,
    OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0,
    OrbitalPeriod: periodSec, MeanAnomaly: 0, timestamp: at
  });
  const tree = buildHierarchy({ address: '35', name: 'Rate summary', bodies: [
    { id: 0, name: 'Host', kind: 'Star', scan: { StarType: 'G' } },
    { id: 1, name: 'Fast', kind: 'Planet', scan: scan(10_000) },
    { id: 2, name: 'Slow', kind: 'Planet', scan: scan(20_000) }
  ]});
  const report = await forecastPairRecurrences(tree, 1, 2, Date.parse(at), 1);
  const complete = summarizePairRecurrences(report);
  assert.equal(complete.coverageComplete, true,
    'summary can only be complete when every circular event was fully resolved; ' +
      JSON.stringify({
        complete: report.complete, truncated: report.truncated,
        count: report.episodes.length, first: report.episodes[0]
      }));
  assert.equal(complete.modeledOverlapCount, 5);
  assert.ok(Math.abs((complete.meanIntervalDays ?? 0) - 20_000 / 86_400) < 0.001);
  assert.equal(complete.modeledOverlapsPerYear, 5 * 365);
  assert.ok(Math.abs((complete.modeledYearsPerOverlap ?? 0) - 1 / (5 * 365)) < 1e-12);
  const partial = summarizePairRecurrences({
    ...report, complete: false, truncated: true
  });
  assert.equal(partial.coverageComplete, false);
  assert.equal(partial.modeledOverlapCount, 5);
  assert.equal(partial.modeledOverlapsPerYear, null);
  assert.equal(partial.modeledYearsPerOverlap, null);
  assert.equal(partial.meanIntervalDays, null);

  // Starting mid-overlap is a valid occurrence count, but it is not the
  // physical entry date. Do not bias average intervals with that partial gap.
  const shifted = summarizePairRecurrences({
    ...report,
    observedIntervalsDays: [10, 20, 20, 20]
  });
  assert.ok(Math.abs((shifted.meanIntervalDays ?? 0) - 20) < 1e-9);
});

test('conservative conjunction windows include observed moon overlap but skip most empty years', () => {
  const a = readOrbit(SYSTEM.bodies[2].scan).elements;
  const b = readOrbit(SYSTEM.bodies[3].scan).elements;
  assert.ok(a && b);
  const start = Date.parse('2026-11-13T00:00:00Z');
  const end = start + 50 * 365 * 86_400_000;
  const windows = conservativeContactWindows(
    a, b, 537_448.25 + 502_269.53125, start, end);
  assert.ok(windows !== null);
  assert.ok(windows.length >= 15 && windows.length < 40);
  const target = Date.parse('2028-07-26T06:11:31Z');
  assert.ok(windows.some(w => target >= w.startUtcMs && target <= w.endUtcMs),
    'a real physical overlap must never be pruned by conjunction bounds');
  const covered = windows.reduce((sum, w) => sum + (w.endUtcMs - w.startUtcMs), 0);
  assert.ok(covered < (end - start) / 8,
    'low-eccentricity coorbital moons should skip most of the 50-year span');
});

test('conservative conjunction pruning is honest about impossible and unprunable pairs', () => {
  const a = readOrbit(SYSTEM.bodies[2].scan).elements;
  const b = readOrbit(SYSTEM.bodies[3].scan).elements;
  assert.ok(a && b);
  const start = Date.parse('2026-11-13T00:00:00Z');
  const end = start + 365 * 86_400_000;
  assert.deepEqual(conservativeContactWindows(a, {
    ...b, semiMajorAxis: b.semiMajorAxis + 100_000_000
  }, 10_000, start, end), []);
  assert.equal(conservativeContactWindows({
    ...a, inclinationDeg: 180
  }, b, 1_039_718, start, end), null);
  assert.equal(conservativeContactWindows(a, b, 0, start, end), null);
});

test('ten-year surveyed-moon overlap frequency can finish with resolved timing', async () => {
  const tree = buildHierarchy(SYSTEM);
  const start = Date.parse('2026-11-13T00:00:00Z');
  const report = await forecastPairRecurrences(tree, 11, 12, start, 3650);
  assert.equal(report.complete, true, 'check precision/budget termination: ' +
    JSON.stringify({ count: report.episodes.length, evaluations: report.evaluations,
      reason: report.terminationReason, provisional: report.episodes.filter(e => e.provisional).length,
      first: report.episodes[0], last: report.episodes.at(-1) }));
  assert.equal(report.truncated, false);
  assert.equal(report.terminationReason, null);
  assert.ok(report.episodes.length >= 1, 'known 3314 event is included');
  const summary = summarizePairRecurrences(report);
  assert.equal(summary.coverageComplete, true);
  assert.ok(summary.modeledOverlapsPerYear !== null);
  assert.ok(report.evaluations < 300_000, 'the ten-year test should avoid global full-path scanning');
});

test('no predicted overlaps is a defensible result only for complete coverage', async () => {
  const at = '2026-11-13T00:00:00Z';
  const scan = (radius: number, period: number, semiMajor: number) => ({
    Parents: [{ Star: 0 }], Radius: radius, SemiMajorAxis: semiMajor,
    Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0,
    OrbitalPeriod: period, MeanAnomaly: 180, timestamp: at
  });
  const tree = buildHierarchy({ address: '36', name: 'Disjoint modeled worlds', bodies: [
    { id: 0, name: 'Host', kind: 'Star', scan: { StarType: 'G' } },
    { id: 1, name: 'A', kind: 'Planet', scan: scan(50_000, 10_000, 10_000_000) },
    { id: 2, name: 'B', kind: 'Planet', scan: scan(50_000, 20_000, 30_000_000) }
  ]});
  const complete = await forecastPairRecurrences(tree, 1, 2, Date.parse(at), 18250);
  const summary = summarizePairRecurrences(complete);
  assert.equal(complete.complete, true);
  assert.equal(complete.terminationReason, null);
  assert.equal(summary.coverageComplete, true);
  assert.equal(summary.modeledOverlapCount, 0);
  assert.equal(summary.modeledOverlapsPerYear, 0);
  assert.equal(summary.modeledYearsPerOverlap, null);
  assert.equal(summary.meanIntervalDays, null);
});

test('conservative conjunction windows work with reversed orbital phase drift', () => {
  const a = readOrbit(SYSTEM.bodies[2].scan).elements;
  const b = readOrbit(SYSTEM.bodies[3].scan).elements;
  assert.ok(a && b);
  const start = Date.parse('2026-11-13T00:00:00Z');
  const end = start + 25 * 365 * 86_400_000;
  const ab = conservativeContactWindows(a, b, 1_039_718, start, end);
  const ba = conservativeContactWindows(b, a, 1_039_718, start, end);
  assert.ok(ab && ba);
  assert.equal(ab.length, ba.length);
  for (let index = 0; index < ab.length; index++) {
    assert.ok(Math.abs(ab[index].startUtcMs - ba[index].startUtcMs) < 1);
    assert.ok(Math.abs(ab[index].endUtcMs - ba[index].endUtcMs) < 1);
  }
});

test('local relative-motion bound is conservative but much tighter than summed orbital speeds', () => {
  // Position x = 10 + t^2 metres over [0, 2 s]; acceleration = 2 m/s^2.
  const left = { x: 10, y: 0, z: 0, distanceM: 10 };
  const right = { x: 14, y: 0, z: 0, distanceM: 14 };
  const limit = conservativeSeparationChangeBoundM(left, right, 2, 100, 2);
  assert.ok(limit >= 4, 'bound must cover the maximum nearest-endpoint movement');
  assert.ok(limit < 5, 'local bound should be tighter than arbitrary 100 m/s cap');
  assert.equal(conservativeSeparationChangeBoundM(left, right, 0, 100, 2),
    Number.POSITIVE_INFINITY);
  assert.equal(conservativeSeparationChangeBoundM(left, right, 2, 100, -1),
    Number.POSITIVE_INFINITY);
});

test('local bound preserves true surveyed-moon contact throughout a sampled interval', () => {
  const tree = buildHierarchy(SYSTEM);
  const start = Date.parse('2028-07-26T04:55:00Z');
  const end = Date.parse('2028-07-26T05:15:00Z');
  const physical = (when: number) => {
    const at = positionsAt(tree, when, 'linear', 1);
    const a = at.get(11), b = at.get(12);
    assert.ok(a && b);
    const x = a.x - b.x, y = a.y - b.y, z = a.z - b.z;
    return { x, y, z, distanceM: Math.hypot(x, y, z) };
  };
  const a = readOrbit(SYSTEM.bodies[2].scan).elements;
  const b = readOrbit(SYSTEM.bodies[3].scan).elements;
  assert.ok(a && b);
  const acceleration = (orbit: NonNullable<typeof a>) =>
    (2 * Math.PI / orbit.periodSec) ** 2 * orbit.semiMajorAxis /
    (1 - orbit.eccentricity) ** 2;
  const left = physical(start), right = physical(end);
  const limit = conservativeSeparationChangeBoundM(left, right,
    (end - start) / 1000, 10_000, acceleration(a) + acceleration(b));
  const radii = 537_448.25 + 502_269.53125;
  assert.ok(Math.min(left.distanceM, right.distanceM) - limit <= radii,
    'the certified bound must never reject a known contact window');
  for (let i = 0; i <= 120; i++) {
    const sample = physical(start + i * (end - start) / 120);
    assert.ok(sample.distanceM >=
      Math.min(left.distanceM, right.distanceM) - limit - 0.01,
      'sampled true-metre separation must respect the local interval bound');
  }
});

test('next modeled collision jump chooses the first future *confirmed* contact only', () => {
  const start = Date.parse('2026-11-13T00:00:00Z');
  const a = start + 10_000, b = start + 30_000;
  const report = {
    startUtcMs: start, endUtcMs: start + 100_000, bodyAId: 1, bodyBId: 2,
    bodyA: 'A', bodyB: 'B', synodicDays: 5, observedIntervalsDays: [],
    evaluations: 20, complete: true, truncated: false, maxEpisodes: 48,
    terminationReason: null,
    episodes: [
      { firstContactUtcMs: b, lastContactUtcMs: b + 500,
        ongoingAtStart: false, provisional: false },
      { firstContactUtcMs: a, lastContactUtcMs: a + 500,
        ongoingAtStart: false, provisional: false }
    ]
  };
  assert.equal(nextConfirmedRecurringOverlap(report, start)?.firstContactUtcMs, a);
  assert.equal(nextConfirmedRecurringOverlap(report, a)?.firstContactUtcMs, b);
  assert.equal(nextConfirmedRecurringOverlap(report, b), null);
  assert.equal(nextConfirmedRecurringOverlap(report, start + 100_000), null);
  assert.equal(nextConfirmedRecurringOverlap({ ...report, complete: false }, start), null,
    'cannot claim NEXT event if earlier coverage is unresolved');
  assert.equal(nextConfirmedRecurringOverlap({
    ...report, episodes: [
      { firstContactUtcMs: a, lastContactUtcMs: a + 500,
        ongoingAtStart: false, provisional: true },
      { firstContactUtcMs: b, lastContactUtcMs: b + 500,
        ongoingAtStart: false, provisional: false }
    ]
  }, start), null,
    'a provisional entry makes NEXT unreliable even if a report incorrectly says complete');
});

test('forecast action controls share the active recurring contact instead of the original contact', () => {
  const first = Date.parse('2028-07-26T05:03:00Z');
  const second = first + 846 * 86_400_000;
  const original = {
    bodyAId: 11, bodyBId: 12, bodyA: 'Moon b', bodyB: 'Moon c',
    firstContactUtcMs: first, ongoingAtStart: true,
    partialCoverage: true, combinedRadiiM: 1_039_717
  };
  const active = { bodyAId: 11, bodyBId: 12, firstContactUtcMs: second };
  const selectedEvent = activeEncounterForPair(original, active);
  assert.equal(selectedEvent.firstContactUtcMs, second);
  assert.equal(selectedEvent.bodyAId, original.bodyAId);
  assert.equal(selectedEvent.bodyBId, original.bodyBId);
  assert.equal(selectedEvent.ongoingAtStart, false);
  assert.equal(selectedEvent.partialCoverage, false);
  assert.equal(original.firstContactUtcMs, first, 'original forecast must remain intact');
  assert.equal(activeEncounterForPair(original, null).firstContactUtcMs, first);
  assert.equal(activeEncounterForPair(original, { ...active, bodyBId: 13 })
    .firstContactUtcMs, first, 'another pair must not inherit the selected event');

  const report = {
    bodyAId: 11, bodyBId: 12
  } as Parameters<typeof nextContactCursor>[0];
  const duringReplay = second - 15 * 60_000;
  assert.equal(nextContactCursor(report, duringReplay, active), second,
    'NEXT must not repeat the same collision when REPLAY rewinds briefly');
  assert.equal(nextContactCursor(report, second + 60_000, active),
    second + 60_000, 'NEXT respects a later manually sought time');
  assert.equal(nextContactCursor(report, duringReplay, { ...active, bodyBId: 13 }),
    duringReplay);

  const third = second + 846 * 86_400_000;
  const completed = {
    startUtcMs: first - 1000, endUtcMs: third + 1000,
    bodyAId: 11, bodyBId: 12, bodyA: 'Moon b', bodyB: 'Moon c',
    synodicDays: 846, observedIntervalsDays: [],
    complete: true, truncated: false, maxEpisodes: 48,
    evaluations: 42, terminationReason: null,
    episodes: [first, second, third].map(firstContactUtcMs => ({
      firstContactUtcMs, lastContactUtcMs: firstContactUtcMs + 500,
      ongoingAtStart: false, provisional: false
    }))
  };
  const afterReplay = nextContactCursor(completed, duringReplay, active);
  assert.equal(nextConfirmedRecurringOverlap(completed, afterReplay)?.firstContactUtcMs, third,
    'NEXT after replay must choose the later encounter, not select the active one again');
});
