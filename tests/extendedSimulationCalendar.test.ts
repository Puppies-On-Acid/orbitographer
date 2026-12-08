import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceSimulationClock, fitPeriodToThirtySeconds } from '../src/domain/clock.ts';
import {
  eliteTimeInput, formatEliteUtc, isSupportedSimulationTime, parseEliteTimeInput,
  MAX_SIMULATION_UTC_MS, MIN_SIMULATION_UTC_MS
} from '../src/domain/eliteTime.ts';
import { offsetAtTime } from '../src/domain/kepler.ts';
import { spinAt } from '../src/domain/spin.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { DEMO_SYSTEM } from '../src/domain/demo.ts';
import { forecastPairRecurrences, forecastPotentialOverlaps } from '../src/domain/encounters.ts';

test('Elite year rollover preserves physical UTC and the full clock interval', () => {
  const before = parseEliteTimeInput('9999-12-31T23:59:59')!;
  const after = parseEliteTimeInput('10000-01-01T00:00:00')!;
  assert.equal(before, Date.UTC(8713, 11, 31, 23, 59, 59));
  assert.equal(after, Date.UTC(8714, 0, 1));
  assert.deepEqual(advanceSimulationClock(before, 1000, 1), { utcMs: after, reachedLimit: false });
  assert.equal(formatEliteUtc(after), '10000-01-01 00:00:00 UTC (Elite)');
  assert.equal(eliteTimeInput(after), '10000-01-01T00:00:00');
  assert.equal(parseEliteTimeInput(eliteTimeInput(before)), before);
  assert.equal(parseEliteTimeInput(eliteTimeInput(after)), after);
  assert.equal(parseEliteTimeInput('10000-01-01 00:00'), after);
});

test('expanded Elite years retain the actual UTC leap-day convention and reject invalid input', () => {
  assert.equal(parseEliteTimeInput('10000-02-29T00:00:00'), null);
  assert.equal(parseEliteTimeInput('10002-02-29T00:00:00'), Date.UTC(8716, 1, 29));
  for (const invalid of ['100000-01-01T00:00:00', '01000-01-01T00:00:00',
    '10000-13-01T00:00:00', '10000-04-31T00:00:00', '10000-01-01T24:00:00',
    '10000-01-01T00:00:60', '10000-01-01T00:00:00Z', '-1000-01-01T00:00:00']) {
    assert.equal(parseEliteTimeInput(invalid), null, invalid);
  }
  const ordinary = Date.UTC(2026, 11, 4, 17, 0, 0);
  assert.equal(eliteTimeInput(ordinary), '3312-12-04T17:00:00');
  assert.equal(parseEliteTimeInput(eliteTimeInput(ordinary)), ordinary);
});

test('supported endpoints remain finite, round-trip at seconds and stop playback explicitly', () => {
  assert.equal(eliteTimeInput(MIN_SIMULATION_UTC_MS), '0000-01-01T00:00:00');
  assert.equal(parseEliteTimeInput(eliteTimeInput(MIN_SIMULATION_UTC_MS)), MIN_SIMULATION_UTC_MS);
  assert.equal(eliteTimeInput(MAX_SIMULATION_UTC_MS), '99999-12-31T23:59:59');
  assert.equal(parseEliteTimeInput(eliteTimeInput(MAX_SIMULATION_UTC_MS)), MAX_SIMULATION_UTC_MS - 999);
  assert.ok(Math.abs(MAX_SIMULATION_UTC_MS) < 2 ** 52);
  assert.equal(isSupportedSimulationTime(MAX_SIMULATION_UTC_MS + 1), false);
  assert.equal(isSupportedSimulationTime(MIN_SIMULATION_UTC_MS - 1), false);
  assert.equal(isSupportedSimulationTime(Infinity), false);
  assert.equal(eliteTimeInput(MAX_SIMULATION_UTC_MS + 1), '');
  assert.equal(formatEliteUtc(MIN_SIMULATION_UTC_MS - 1), 'Time out of supported range');
  assert.deepEqual(advanceSimulationClock(MAX_SIMULATION_UTC_MS - 10, 20, 1),
    { utcMs: MAX_SIMULATION_UTC_MS, reachedLimit: true });
  assert.deepEqual(advanceSimulationClock(MAX_SIMULATION_UTC_MS, 20, 0),
    { utcMs: MAX_SIMULATION_UTC_MS, reachedLimit: false });
  assert.deepEqual(advanceSimulationClock(MAX_SIMULATION_UTC_MS, 0, 1),
    { utcMs: MAX_SIMULATION_UTC_MS, reachedLimit: true });
  assert.deepEqual(advanceSimulationClock(MAX_SIMULATION_UTC_MS - 10, 1e308, 1e308),
    { utcMs: MAX_SIMULATION_UTC_MS, reachedLimit: true });
  assert.throws(() => advanceSimulationClock(MAX_SIMULATION_UTC_MS + 1, 0, 1), RangeError);
});

test('long-period paired orbital phases repeat across expanded Elite years and backward seeks', () => {
  const epochMs = Date.UTC(2026, 0, 1);
  const periodSec = 10_000 * 365 * 86_400;
  const speed = fitPeriodToThirtySeconds(periodSec)!;
  const oneOrbit = advanceSimulationClock(epochMs, 30_000, speed);
  assert.equal(oneOrbit.utcMs, epochMs + periodSec * 1000);
  assert.equal(oneOrbit.reachedLimit, false);
  assert.ok(Number(eliteTimeInput(oneOrbit.utcMs).split('-')[0]) > 9999);
  for (const meanAnomalyDeg of [37, 217]) {
    const elements = { semiMajorAxis: 1e15, eccentricity: 0.3, inclinationDeg: 21,
      periapsisDeg: 11, ascendingNodeDeg: 13, periodSec, meanAnomalyDeg, epochMs };
    const initial = offsetAtTime(elements, epochMs);
    const future = offsetAtTime(elements, oneOrbit.utcMs);
    const backward = offsetAtTime(elements, oneOrbit.utcMs - periodSec * 1000);
    assert.deepEqual(future, initial);
    assert.deepEqual(backward, initial);
    const quarter = offsetAtTime(elements, oneOrbit.utcMs + periodSec * 250);
    const firstQuarter = offsetAtTime(elements, epochMs + periodSec * 250);
    assert.deepEqual(quarter, firstQuarter);
  }
  const rotation = { RotationPeriod: 86_400 };
  const at = parseEliteTimeInput('10000-01-01T00:00:00')!;
  assert.equal(spinAt(rotation, at).angleRad, spinAt(rotation, at + 86_400_000).angleRad);
});

test('forecasts reject a horizon beyond the declared calendar instead of silently shortening it', async () => {
  const tree = buildHierarchy(DEMO_SYSTEM);
  await assert.rejects(forecastPotentialOverlaps(tree, MAX_SIMULATION_UTC_MS - 1000, 1), /supported Elite calendar/);
  await assert.rejects(forecastPotentialOverlaps(tree, MIN_SIMULATION_UTC_MS - 1, 1), /supported Elite calendar/);
  await assert.rejects(forecastPairRecurrences(tree, 1, 2, MAX_SIMULATION_UTC_MS - 1000, 1), /supported Elite calendar/);
});
