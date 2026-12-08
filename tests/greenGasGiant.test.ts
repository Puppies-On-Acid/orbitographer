import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  GGG_PREDICTOR_VERSION, GGG_JOURNAL_QUANTUM, gggCracks, gggDensity, gggTemperatureCandidates, gggLadder, gggNudge, predictGreenGasGiant, predictGreenGasGiantFrom
} from '../src/domain/greenGasGiant.ts';
import { GGG_CATALOGUE_ENABLED, gggEvidence } from '../src/domain/gasGiantEvidence.ts';
import type { GasCatalogueMatch } from '../src/domain/types.ts';
import type { BodyRecord, GasObservation, RawScan } from '../src/domain/types.ts';

interface Case { label: string; planetClass: string; temperatureK: number; massEM: number | null; radiusM: number | null;
  expect: { status?: string; rung?: number; crackK?: number; nudge?: string; regime?: string; rung6ValueK?: number } }
const fixture = JSON.parse(readFileSync(new URL('./fixtures/ggg-reference-cases.json', import.meta.url), 'utf8')) as { cases: Case[] };
const scanOf = (c: Pick<Case, 'planetClass' | 'temperatureK' | 'massEM' | 'radiusM'>): RawScan => ({
  event: 'Scan', PlanetClass: c.planetClass, SurfaceTemperature: c.temperatureK,
  ...(c.massEM === null ? {} : { MassEM: c.massEM }), ...(c.radiusM === null ? {} : { Radius: c.radiusM })
});

test('shared reference fixture (published EDGGG presets + boundaries) matches; same file is checked in Rust', () => {
  assert.equal(GGG_PREDICTOR_VERSION, 'ggg-predictor-1');
  assert.ok(fixture.cases.length >= 30);
  for (const c of fixture.cases) {
    const p = predictGreenGasGiant(scanOf(c));
    if (c.expect.status) assert.equal(p.status, c.expect.status, c.label);
    if (c.expect.rung !== undefined) assert.deepEqual(p.hit, { rung: c.expect.rung, crackK: c.expect.crackK }, c.label);
    if (c.expect.nudge) assert.equal(p.nudge, c.expect.nudge, c.label);
    if (c.expect.regime) assert.equal(p.ladder?.regime, c.expect.regime, c.label);
    if (c.expect.rung6ValueK !== undefined) assert.equal(p.ladder?.rungs[6], c.expect.rung6ValueK, c.label);
  }
});

test('exact float32 equality only: the published 176.666641..176.666702 K range hits, the next float32 below misses', () => {
  const base = { planetClass: 'Gas giant with water based life', massEM: 408.532623, radiusM: 75062848 };
  for (const t of [176.666641, 176.666702]) assert.equal(predictGreenGasGiant(scanOf({ ...base, temperatureK: t })).status, 'predicted');
  const buffer = new Float32Array([176.666641]), bits = new Uint32Array(buffer.buffer);
  bits[0] -= 1;
  const miss = predictGreenGasGiant(scanOf({ ...base, temperatureK: buffer[0] }));
  assert.equal(miss.status, 'not-predicted');
  assert.equal(miss.hit, null);
  assert.ok(miss.ladder!.rungs.every(r => r !== 270));
  assert.ok(miss.nearCracks.some(n => n.crackK === 270), 'reported as near, never as green');
});

test('rungs are float32 values, non-decreasing in density, with the published ceilings and clamps', () => {
  const ladder = gggLadder('III', 670, 5000);
  assert.deepEqual(ladder.rungs, [670, 700, 730, 760, 790, 820, 850]);
  assert.equal(ladder.regime, 'step-clamped');
  for (const r of gggLadder('I', 133.998352, 1061.87).rungs) assert.equal(r, Math.fround(r));
  let previous = gggLadder('I', 120, 100).rungs;
  for (const rho of [300, 1000, 3000, 10000]) {
    const next = gggLadder('I', 120, rho).rungs;
    next.forEach((value, k) => assert.ok(value >= previous[k]));
    previous = next;
  }
  assert.equal(gggLadder('I', 74.9, 1e6).ceilingK, 100);
  assert.equal(gggLadder('I', 75, 1e6).ceilingK, 340);
  assert.equal(gggLadder('V', 1400, 1e6).ceilingK, 5000);
  assert.deepEqual(gggCracks('ammoniaLife'), [115, 250, 270, 370, 700, 900, 1400]);
  assert.deepEqual(gggCracks('waterLife'), [114, 210, 270, 370, 700, 900, 1400]);
});

test('nudge windows are inclusive exactly as published', () => {
  assert.equal(gggNudge('II', 250), 'always');
  assert.equal(gggNudge('II', Math.fround(250.00002)), 'maybe');
  assert.equal(gggNudge('II', 280), 'none');
  assert.equal(gggNudge('V', 1000), 'always');
  assert.equal(gggNudge('I', 80), 'none');
  assert.equal(gggNudge('I', 100), 'always');
  assert.equal(gggNudge('I', Math.fround(100.00001)), 'maybe');
  assert.equal(gggNudge('waterLife', 122.3), 'none');
});

test('units: journal metres and MassEM with the published Earth-mass constant; six-decimal journal rounding', () => {
  assert.ok(Math.abs(gggDensity(220.366837, 66635716) - 1061.8668) < 1e-3);
  assert.equal(GGG_JOURNAL_QUANTUM, 1e-6);
  assert.deepEqual(gggTemperatureCandidates(130.000015), [Math.fround(130.000015)]);
  assert.ok(gggTemperatureCandidates(5).length > 1, 'below ~16 K several float32 values print the same');
  for (const t of gggTemperatureCandidates(5)) assert.ok(Math.abs(t - 5) <= GGG_JOURNAL_QUANTUM / 2);
});

test('missing, malformed and unsupported inputs are never negatives', () => {
  for (const scan of [{ PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: Number.NaN, MassEM: 1, Radius: 1 },
    { PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: '130', MassEM: 1, Radius: 1 },
    { PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 130, MassEM: 0, Radius: 1 },
    { PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 130, MassEM: 1, Radius: Infinity }])
    assert.equal(predictGreenGasGiant({ event: 'Scan', ...scan } as RawScan).status, 'missing-input');
  for (const cls of ['helium', 'heliumRich', 'waterGiant', 'waterGiantLife', 'icy'] as const)
    assert.equal(predictGreenGasGiantFrom(cls, 158, 389, 7e7).status, 'unsupported-class');
});

const body = (scan: RawScan, id = 5, name = 'Test 5'): BodyRecord => ({ id, name, kind: 'Planet', scan: { event: 'Scan', BodyID: id, ...scan } });
const observation = (kind: GasObservation['observation'], extra: Partial<GasObservation> = {}): GasObservation => ({
  bodyId: 5, bodyName: 'Test 5', observation: kind, note: null, createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z',
  identityConflict: false, ...extra
});
const m17 = scanOf({ planetClass: 'Sudarsky class I gas giant', temperatureK: 133.998352, massEM: 220.366837, radiusM: 66635716 });
const ordinary = scanOf({ planetClass: 'Sudarsky class I gas giant', temperatureK: 141.3, massEM: 317.8, radiusM: 69911000 });

test('evidence: predictions are never confirmations; observations are exact-body, retractable and conflicts are explicit', () => {
  assert.equal(GGG_CATALOGUE_ENABLED, true, 'EDGGG permission granted 2026-12-05');
  const predicted = gggEvidence(body(m17));
  assert.equal(predicted.verdict, 'predicted');
  assert.equal(predicted.renderGreen, true);
  assert.equal(gggEvidence(body(ordinary)).verdict, 'not-predicted');
  assert.equal(gggEvidence(body(ordinary), observation('green')).verdict, 'confirmed');
  assert.equal(gggEvidence(body(m17), observation('notGreen')).verdict, 'conflict');
  assert.equal(gggEvidence(body(m17), observation('notGreen')).renderGreen, false);
  const moved = gggEvidence(body(ordinary), observation('green', { identityConflict: true }));
  assert.equal(moved.verdict, 'conflict');
  assert.equal(moved.renderGreen, false);
  assert.equal(gggEvidence(body(ordinary, 6), observation('green')).observation, null, 'another body\'s observation never applies');
  assert.equal(gggEvidence(body(ordinary), null, entry('confirmed', 6)).verdict, 'not-predicted', 'another body’s catalogue entry never applies');
  const rocky = gggEvidence({ id: 5, name: 'Rock', kind: 'Planet', scan: { event: 'Scan', PlanetClass: 'Rocky body' } }, observation('green'));
  assert.equal(rocky.verdict, 'not-a-giant');
  assert.equal(rocky.renderGreen, false);
});

test('R6: every evidence verdict; only confirmed and predicted render green', () => {
  const cases: [RawScan, GasObservation | null, string][] = [
    [scanOf({ planetClass: 'Sudarsky class I gas giant', temperatureK: 120.72538, massEM: 83.17791, radiusM: 57642944 }), null, 'candidate'],
    [scanOf({ planetClass: 'Sudarsky class II gas giant', temperatureK: 166.724182, massEM: 95.072899, radiusM: 52542176 }), null, 'unpredictable'],
    [ordinary, observation('notGreen'), 'observed-not-green'],
    [scanOf({ planetClass: 'Helium gas giant', temperatureK: 158, massEM: 389, radiusM: 7e7 }), null, 'unsupported'],
    [{ PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 130 }, null, 'missing-data'],
    [m17, null, 'predicted'], [ordinary, observation('green'), 'confirmed'], [m17, observation('notGreen'), 'conflict']
  ];
  for (const [scan, own, verdict] of cases) {
    const e = gggEvidence(body(scan), own);
    assert.equal(e.verdict, verdict);
    assert.equal(e.renderGreen, verdict === 'confirmed' || verdict === 'predicted', verdict);
  }
});

test('R6: tiny or degenerate inputs fail closed instead of producing NaN ladders', () => {
  const tinyMass = predictGreenGasGiantFrom('gas2', 300, 4e-7, 7e7);
  assert.ok(['missing-input', 'not-predicted', 'precision-edge'].includes(tinyMass.status));
  assert.ok(!tinyMass.ladder || tinyMass.ladder.rungs.every(Number.isFinite));
  for (const t of gggTemperatureCandidates(3e-7)) assert.ok(t > 0);
  const tinyT = predictGreenGasGiantFrom('gas1', 3e-7, 300, 7e7);
  assert.notEqual(tinyT.status, 'predicted');
});

const entry = (status: GasCatalogueMatch['status'], bodyId = 5): GasCatalogueMatch => ({ bodyId, number: 1, system: 'Shaulai DL-P d5-274',
  body: '7', page: 'https://ed-ggg.github.io/edggg/planets/ggg1/', status, notes: status === 'confirmed' ? ['planet class matches'] : ['recorded StarPos is 9.0 ly from the catalogue position'],
  attribution: 'Confirmed Green Gas Giant catalogue data: EDGGG (https://ed-ggg.github.io/edggg/)' });

test('catalogue evidence stays distinct: catalogued, randomized regimes, conflicts and wrong bodies', () => {
  const catalogued = gggEvidence(body(ordinary), null, entry('confirmed'));
  assert.equal(catalogued.verdict, 'catalogued');
  assert.equal(catalogued.renderGreen, true);
  assert.ok(catalogued.notes.some(n => n.includes('may be incomplete')), 'model disagreement disclosed');
  const nudged = scanOf({ planetClass: 'Sudarsky class II gas giant', temperatureK: 166.724182, massEM: 95.072899, radiusM: 52542176 });
  const randomized = gggEvidence(body(nudged), null, entry('confirmed'));
  assert.equal(randomized.verdict, 'catalogued', 'confirmed GGGs in randomized regimes are supported');
  assert.equal(randomized.prediction.status, 'unpredictable');
  assert.equal(randomized.renderGreen, true);
  const mismatch = gggEvidence(body(ordinary), null, entry('conflict'));
  assert.equal(mismatch.verdict, 'conflict');
  assert.equal(mismatch.renderGreen, false, 'a non-matching catalogue entry is never a confirmation');
  assert.equal(gggEvidence(body(m17), null, entry('conflict')).renderGreen, true, 'nor does it suppress a deterministic prediction');
  const disputed = gggEvidence(body(ordinary), observation('notGreen'), entry('confirmed'));
  assert.equal(disputed.verdict, 'conflict');
  assert.equal(disputed.renderGreen, false);
  assert.equal(gggEvidence(body(ordinary), observation('green'), entry('confirmed')).verdict, 'confirmed', 'your observation stays your own');
  const unverified = gggEvidence(body(ordinary), null, entry('unverified'));
  assert.equal(unverified.verdict, 'not-predicted', 'an uncorroborated name match is shown but not counted');
  assert.equal(unverified.renderGreen, false);
  assert.ok(unverified.notes.some(n => n.includes('no StarPos is recorded')));
});
