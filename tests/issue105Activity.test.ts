import test from 'node:test';
import assert from 'node:assert/strict';
import { activityDraw, activityIdentity, deriveStellarQuantities, rotationActivity, stellarActivityProfile, stellarRegime, STELLAR_ACTIVITY_VERSION } from '../src/domain/stellarActivityProfile.ts';
import { ActivitySchedule, ACTIVITY_WINDOW_MS, MAX_ACTIVE_REGIONS, flareEnvelope, flareEnvelopeArea, flareIntensity, flareMean, powerLawAmplitude, regionSpecs, regionState, scheduleLookback, writeRegionRecord, REGION_RECORD } from '../src/domain/stellarActivitySchedule.ts';
import { ACTIVITY_EPOCH_MS, blockClock, cycleFraction, retention, positiveMod } from '../src/domain/stellarActivityTime.ts';
import { MAX_SIMULATION_UTC_MS, MIN_SIMULATION_UTC_MS } from '../src/domain/eliteTime.ts';
import { StellarActivityRuntime } from '../src/domain/stellarActivityRuntime.ts';
import { fieldBits, fieldCellular, granulationField, regionFeatures, photosphereModulation, APPEARANCE_GAINS } from '../src/domain/stellarSurfaceField.ts';
import { legendre, modeRetention, pulsationBrightness, variabilityProfile, gravityDarkening, peculiarPatches, dynamicalPeriodDays } from '../src/domain/stellarVariability.ts';
import { betaTravelTime, betaVelocity, continuityDensity, decretionDisk, escapeVelocityKms, windProfile } from '../src/domain/stellarWindModel.ts';
import { stellarScanFacts } from '../src/domain/stellarScan.ts';
import { mulberry32, mulberry32Bits } from '../src/domain/seededRandom.ts';
import { STELLAR_RENDERED_FAMILIES, STELLAR_MATERIAL_VERSION } from '../src/domain/materialCatalog.ts';
import type { StellarFamily } from '../src/domain/materialCatalog.ts';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';

const ADDRESS = '18446744073709551615';
const R_SUN = 695_700_000;
const facts = (scan: Record<string, unknown>) => stellarScanFacts(scan);
const G = (id = 7, extra: Record<string, unknown> = {}) => stellarActivityProfile('G', facts({ StarType: 'G', SurfaceTemperature: 5700, StellarMass: 0.95, Radius: 0.95 * R_SUN, RotationPeriod: 2.5 * 86400, ...extra }), activityIdentity(ADDRESS, id));
const M = (id = 9) => stellarActivityProfile('M', facts({ StarType: 'M', SurfaceTemperature: 3000, StellarMass: 0.18, Radius: 0.21 * R_SUN, RotationPeriod: 0.8 * 86400 }), activityIdentity(ADDRESS, id));

test('exact identities: decimal u64 SystemAddress + safe BodyID only; activity namespace independent of base material version', () => {
  assert.equal(activityIdentity(ADDRESS, 0), ADDRESS + ':0');
  assert.equal(activityIdentity('18446744073709551616', 1), null);
  assert.equal(activityIdentity('01', 1), null);
  assert.equal(activityIdentity('123', -1), null);
  assert.equal(activityIdentity('123', 1.5), null);
  assert.equal(activityIdentity(null, 1), null);
  assert.equal(STELLAR_ACTIVITY_VERSION, 'stellar-activity-1');
  assert.ok(!STELLAR_MATERIAL_VERSION.includes('activity'));
  // Named substreams: one Mulberry32 step on fnv1a32(identity|namespace|stream|key).
  assert.equal(activityDraw(null, 'magnetic', 'x'), 0.5);
  assert.notEqual(activityDraw('1:2', 'magnetic', 'x'), activityDraw('1:2', 'convection', 'x'));
  assert.equal(mulberry32Bits(12345) / 4294967296, mulberry32(12345)());
  assert.equal(fieldBits(12345), mulberry32Bits(12345));
});

test('recipe carries the exact identity; base material seed and bake key unchanged by the activity layer', () => {
  const body = { id: 4, name: 'x', kind: 'Star' as const, scan: { StarType: 'G', SurfaceTemperature: 5700 } };
  const recipe = stellarRecipe(body, '9007199254754999')!;
  assert.equal(recipe.identity, '9007199254754999:4');
  assert.equal(stellarRecipe(body, 'not-a-number')!.identity, null);
});

test('profiles are pure: same inputs -> same profile; missing identity -> neutral quiet profile', () => {
  assert.deepEqual(G(), G());
  const neutral = stellarActivityProfile('G', facts({ StarType: 'G', SurfaceTemperature: 5700 }), null);
  assert.equal(neutral.magnetic.activity, 0);
  assert.deepEqual(regionSpecs(neutral, 0), []);
});

test('derived physics: gravity, Wright 2011 turnover, Rossby saturation, critical rotation', () => {
  const sun = deriveStellarQuantities('G', facts({ StarType: 'G', SurfaceTemperature: 5772, StellarMass: 1, Radius: R_SUN, RotationPeriod: 25.4 * 86400 }));
  assert.ok(Math.abs(sun.loggCgs! - 4.438) < 0.002);
  assert.ok(Math.abs(sun.turnoverDays! - 10 ** 1.16) < 1e-9);
  assert.equal(sun.turnoverBasis, 'derived');
  assert.equal(rotationActivity(0.05), rotationActivity(0.13), 'saturated below Ro = 0.13');
  assert.ok(rotationActivity(2) < rotationActivity(0.5));
  assert.ok(sun.criticalRotation! > 0 && sun.criticalRotation! < 0.05);
  const missing = deriveStellarQuantities('K', facts({ StarType: 'K' }));
  assert.equal(missing.temperatureBasis, 'assumed-class');
  assert.equal(missing.loggCgs, null);
  assert.equal(missing.rotationDays, null);
});

test('regimes follow exact journal literals; ST-TT-01 ultracool TTS keeps its classification', () => {
  const regime = (f: StellarFamily, T: number | null = null) => stellarRegime(f, deriveStellarQuantities(f, facts({ StarType: f, ...(T ? { SurfaceTemperature: T } : {}) })));
  assert.equal(regime('G'), 'convective');
  assert.equal(regime('A'), 'radiative');
  assert.equal(regime('O'), 'radiative');
  assert.equal(regime('M_RedSuperGiant'), 'evolved-cool');
  assert.equal(regime('B_BlueWhiteSuperGiant'), 'evolved-hot');
  assert.equal(regime('WC'), 'wind');
  assert.equal(regime('DAV'), 'degenerate');
  assert.equal(regime('L'), 'ultracool');
  assert.equal(regime('N'), 'neutron');
  assert.equal(regime('H'), 'lens');
  assert.equal(regime('SupermassiveBlackHole'), 'lens');
  assert.equal(regime('TTS', 4200), 'convective');
  assert.equal(regime('TTS', 1500), 'ultracool');
  assert.equal(regime('TTS'), 'convective', 'unknown temperature never becomes ultracool');
  for (const family of STELLAR_RENDERED_FAMILIES) assert.ok(regime(family));
});

test('magnetic eligibility: radiative/compact/ultracool families have no solar-type regions', () => {
  for (const f of ['B', 'O', 'DA', 'N', 'L', 'T', 'Y', 'H', 'WN', 'M_RedGiant'] as StellarFamily[]) {
    const p = stellarActivityProfile(f, facts({ StarType: f }), activityIdentity(ADDRESS, 3));
    for (let w = -3; w < 3; w++) assert.deepEqual(regionSpecs(p, w), [], f + ' window ' + w);
  }
  // Hot F stars lose most solar-like magnetism across the Kraft break.
  const cool = stellarActivityProfile('F', facts({ StarType: 'F', SurfaceTemperature: 6000, StellarMass: 1.1, Radius: 1.1 * R_SUN, RotationPeriod: 3 * 86400 }), activityIdentity(ADDRESS, 5));
  const hot = stellarActivityProfile('F', facts({ StarType: 'F', SurfaceTemperature: 7000, StellarMass: 1.1, Radius: 1.1 * R_SUN, RotationPeriod: 3 * 86400 }), activityIdentity(ADDRESS, 5));
  assert.ok(hot.magnetic.activity < cool.magnetic.activity * 0.3);
  // Fully convective M dwarfs: dipolar or multipolar topology, confined eruptions favoured.
  assert.ok(['dipolar', 'multipolar'].includes(M().magnetic.topology));
  assert.ok(M().magnetic.cmeEscape < G().magnetic.cmeEscape);
});

test('schedule: deterministic windows, stable IDs, no duplicates across window boundaries, seek/reverse/pause invariance', () => {
  const p = G();
  const a = new ActivitySchedule(p), b = new ActivitySchedule(p);
  const t0 = Date.UTC(2026, 11, 13);
  const ids = new Set<string>();
  for (let w = -40; w < 40; w++) for (const s of regionSpecs(p, w)) { assert.ok(!ids.has(s.id)); ids.add(s.id); }
  assert.ok(ids.size > 20, 'an active G star has regions');
  // Forward, reverse and arbitrary seek give identical states (no accumulated history).
  const times = Array.from({ length: 200 }, (_, i) => t0 + i * 7.3 * 3600000);
  const forward = times.map(t => JSON.stringify(a.stateAt(t).map(r => [r.spec.id, r.strength, r.flare])));
  const reverse = [...times].reverse().map(t => JSON.stringify(b.stateAt(t).map(r => [r.spec.id, r.strength, r.flare]))).reverse();
  assert.deepEqual(forward, reverse);
  assert.deepEqual(new ActivitySchedule(p).stateAt(times[123]).map(r => r.spec.id), a.stateAt(times[123]).map(r => r.spec.id));
  // Window boundary: a region alive across the boundary is reported once with continuous strength.
  const boundary = ACTIVITY_EPOCH_MS + 300 * ACTIVITY_WINDOW_MS;
  const before = a.stateAt(boundary - 1), after = a.stateAt(boundary);
  for (const r of before) {
    const twin = after.find(x => x.spec.id === r.spec.id);
    if (twin) assert.ok(Math.abs(twin.strength - r.strength) < 1e-6);
  }
  assert.ok(a.stateAt(t0).length <= MAX_ACTIVE_REGIONS);
  assert.ok(scheduleLookback(p) >= 2);
});

test('schedule and fields at calendar extremes and negative epochs stay finite and deterministic', () => {
  const p = M();
  const s = new ActivitySchedule(p);
  for (const t of [MIN_SIMULATION_UTC_MS, MIN_SIMULATION_UTC_MS + 1, Date.UTC(1, 0, 1), ACTIVITY_EPOCH_MS - 1, MAX_SIMULATION_UTC_MS - 1, MAX_SIMULATION_UTC_MS]) {
    const states = s.stateAt(t);
    for (const r of states) for (const v of [...r.center, ...r.footA, ...r.footB, r.width, r.strength, r.flare]) assert.ok(Number.isFinite(v));
    assert.deepEqual(new ActivitySchedule(p).stateAt(t).map(r => r.spec.id), states.map(r => r.spec.id));
    const c = blockClock(t, 7_200_000);
    assert.ok(c.seconds >= 0 && c.seconds < 7200 && Number.isInteger(c.block));
  }
  assert.equal(positiveMod(-1, 10), 9);
  assert.equal(cycleFraction(ACTIVITY_EPOCH_MS - 1, 4), 0.75);
});

test('signed and sub-millisecond rotation: retrograde reverses, sub-ms periods stay finite and wrapped', () => {
  const t = Date.UTC(2026, 0, 1, 0, 0, 0, 123);
  assert.ok(Math.abs(cycleFraction(t, 1000) + cycleFraction(t, -1000) - 1) < 1e-12 || cycleFraction(t, 1000) === 0);
  for (const P of [0.7, 1.396, 0.0016, -0.0033]) {
    const f = cycleFraction(MAX_SIMULATION_UTC_MS, P);
    assert.ok(f >= 0 && f < 1);
  }
  assert.equal(cycleFraction(t, 0), 0);
  assert.equal(cycleFraction(t, Number.NaN), 0);
});

test('flare envelope: analytic area matches quadrature, mean is order-independent, power-law amplitudes', () => {
  let q = 0; const n = 200000;
  for (let i = 0; i < n; i++) q += flareEnvelope((i + 0.5) / n) / n;
  assert.ok(Math.abs(q - flareEnvelopeArea(0, 1)) < 1e-6);
  const f = { id: 'f', start: 1000, duration: 3600000, amplitude: 0.8, secondOffset: 0.4, secondAmplitude: 0.5, exceptional: false };
  assert.equal(flareMean(f, 1000 + 600000, 1000 + 1200000), flareMean(f, 1000 + 1200000, 1000 + 600000));
  let qm = 0; const a = 1000 + 300000, b = 1000 + 2700000;
  for (let i = 0; i < n; i++) qm += flareIntensity(f, a + (b - a) * (i + 0.5) / n) / n;
  assert.ok(Math.abs(qm - flareMean(f, a, b)) < 1e-5);
  assert.equal(flareMean(f, a, a), flareIntensity(f, a));
  const amps = Array.from({ length: 1000 }, (_, i) => powerLawAmplitude((i + 0.5) / 1000, 2));
  assert.ok(amps.every(x => x >= 0.15 - 1e-12 && x <= 1 + 1e-12));
  assert.ok(amps.filter(x => x < 0.3).length > amps.filter(x => x > 0.6).length * 3, 'minor events more common than major');
});

test('runtime packet: allocation-free record writer equals regionState; unchanged inputs skip work; modes/transients are display-only', () => {
  const recipe = { family: 'G' as const, facts: facts({ StarType: 'G', SurfaceTemperature: 5700, StellarMass: 0.95, Radius: 0.95 * R_SUN, RotationPeriod: 2.5 * 86400 }), identity: activityIdentity(ADDRESS, 7) };
  const runtime = new StellarActivityRuntime(recipe.family, recipe.facts, recipe.identity);
  const t = Date.UTC(2026, 11, 13, 6);
  const base = { warp: 0, enhanced: false, transients: true, variabilityAllowed: true };
  assert.equal(runtime.update(t, base), true);
  assert.equal(runtime.update(t, base), false, 'unchanged UTC and inputs: no work');
  const natural = Array.from(runtime.regions.slice(0, runtime.regionCount * 20));
  runtime.update(t, { ...base, enhanced: true });
  assert.deepEqual(Array.from(runtime.regions.slice(0, runtime.regionCount * 20)), natural, 'Natural/Enhanced share state');
  for (const s of runtime.schedule.activeSpecs(t)) {
    const out = new Float64Array(REGION_RECORD);
    const ok = writeRegionRecord(runtime.profile, s, t, out, 0);
    const st = regionState(runtime.profile, s, t);
    assert.equal(ok, st !== null);
    if (st) assert.deepEqual([out[0], out[1], out[2], out[7]], [...st.center, st.strength]);
  }
  runtime.update(t, { ...base, transients: false });
  for (let i = 0; i < runtime.regionCount; i++) { assert.equal(runtime.regions[i * 20 + 11], 0); assert.equal(runtime.regions[i * 20 + 14], 0); }
});

test('CPU reference fields: bounded, continuous across the stencil, deterministic; spots suppress granulation', () => {
  const seed = 0x1234567;
  for (let i = 0; i < 200; i++) {
    const d = [Math.sin(i) * Math.cos(i * 0.7), Math.cos(i), Math.sin(i) * Math.sin(i * 0.7)];
    const n = Math.hypot(...d);
    const v = granulationField(seed, 5, 1234.5, 0.01, 512, d.map(x => x / n));
    assert.ok(v >= -1 && v <= 1);
    assert.equal(v, granulationField(seed, 5, 1234.5, 0.01, 512, d.map(x => x / n)));
  }
  // Continuity: tiny steps produce tiny changes (no stencil-boundary jumps).
  let worst = 0;
  for (let i = 0; i < 2000; i++) {
    const p = [i * 0.0037, 1.3, 2.9];
    worst = Math.max(worst, Math.abs(fieldCellular(seed, p, 3, 100) - fieldCellular(seed, [p[0] + 1e-5, p[1], p[2]], 3, 100)));
  }
  assert.ok(worst < 0.01, 'field continuous: ' + worst);
  const region = { center: [1, 0, 0], width: 0.1, footA: [0.995, 0, -0.0998], strength: 1, footB: [0.995, 0, 0.0998], flare: 0, asymmetry: 0.8, shapeSeed: 0.3 };
  const inSpot = regionFeatures([0.995, 0, 0.0998], [region], 1);
  assert.ok(inSpot[0] > 0.5, 'umbra at the leading footpoint');
  const quiet = photosphereModulation(0.9, [0, 0, 0, 0, 0], 1, 1, 1, APPEARANCE_GAINS.natural);
  const spotted = photosphereModulation(0.9, inSpot, 1, 1, 1, APPEARANCE_GAINS.natural);
  assert.ok(spotted[0] < quiet[0] * 0.3);
  // No granulation contrast inside an umbra.
  const g1 = photosphereModulation(0.9, inSpot, 1, 1, 1, APPEARANCE_GAINS.natural)[0];
  const g2 = photosphereModulation(-0.9, inSpot, 1, 1, 1, APPEARANCE_GAINS.natural)[0];
  assert.ok(Math.abs(g1 - g2) < 0.01);
  // Penumbra uses the unfragmented core: zero at the spot centre (no undefined-angle texture).
  assert.equal(regionFeatures([0.995, 0, -0.0998], [region], 1)[1] < 0.02, true);
});

test('variability: eligibility screens, sinc exposure attenuation, Legendre reference, gravity darkening, Ap patches', () => {
  const p = (f: StellarFamily, scan: Record<string, unknown>, id: number) => stellarActivityProfile(f, facts({ StarType: f, ...scan }), activityIdentity(ADDRESS, id));
  for (let id = 0; id < 40; id++) {
    assert.equal(variabilityProfile(p('G', { SurfaceTemperature: 5700 }, id)).kind, 'none', 'G dwarfs do not pulsate visibly');
    assert.equal(variabilityProfile(p('DA', { SurfaceTemperature: 12000 }, id)).kind, 'none', 'DA is not DAV');
    assert.equal(variabilityProfile(p('DAV', { SurfaceTemperature: 11800 }, id)).kind, 'wd-dav');
  }
  const kinds = new Set(Array.from({ length: 60 }, (_, id) => variabilityProfile(p('F', { SurfaceTemperature: 7400 }, id)).kind));
  assert.ok(kinds.has('none') && (kinds.has('delta-scuti') || kinds.has('hybrid')), 'stable and pulsating individuals both occur');
  assert.equal(modeRetention(1000, 0), 1);
  assert.ok(modeRetention(1000, 1e7) < 1e-3);
  assert.ok(Math.abs(legendre(2, 0, 0.3) - 0.5 * (3 * 0.09 - 1)) < 1e-15);
  assert.ok(Math.abs(pulsationBrightness([{ l: 0, m: 0, amplitude: 0.1 }], [0], [1, 0, 0]) - 0.1) < 1e-12);
  assert.ok(Math.abs(dynamicalPeriodDays(1, 1) - 0.04) < 1e-12);
  const fast = p('A_BlueWhiteSuperGiant', { SurfaceTemperature: 9000, StellarMass: 15, Radius: 60 * R_SUN, RotationPeriod: 6 * 86400 }, 1);
  assert.equal(gravityDarkening(fast).eligible, fast.derived.criticalRotation! > 0.3);
  assert.equal(gravityDarkening(p('A_BlueWhiteSuperGiant', { SurfaceTemperature: 9000 }, 1)).eligible, false, 'needs recorded P, M, R');
  let ap = 0;
  for (let id = 0; id < 200; id++) if (peculiarPatches(p('A', { SurfaceTemperature: 9000 }, id)).eligible) ap++;
  assert.ok(ap > 5 && ap < 45, 'Ap-like morphology is a conditional minority: ' + ap);
  assert.equal(peculiarPatches(p('G', { SurfaceTemperature: 5700 }, 3)).eligible, false);
});

test('winds: beta law, continuity, exact beta=1 travel time, bi-stability, CIRs need recorded rotation, Be disks conditional', () => {
  assert.equal(betaVelocity(1, 20, 2000, 1), 20);
  assert.ok(Math.abs(betaVelocity(1e9, 20, 2000, 1) - 2000) < 1e-3);
  assert.ok(continuityDensity(3, 20, 2000, 1) < continuityDensity(1.5, 20, 2000, 1));
  // Exact travel time for beta = 1 against midpoint quadrature (units R / vinf).
  const v0 = 0.01; let q = 0; const n = 400000;
  for (let i = 0; i < n; i++) { const r = 1 + 4 * (i + 0.5) / n; q += 4 / n / (1 - (1 - v0) / r); }
  assert.ok(Math.abs(q - betaTravelTime(5, v0)) < 1e-6);
  assert.ok(Math.abs(escapeVelocityKms(1, 1) - 617.7) < 0.5);
  const o = (scan: Record<string, unknown>, id: number) => windProfile(stellarActivityProfile('O', facts({ StarType: 'O', ...scan }), activityIdentity(ADDRESS, id)));
  for (let id = 0; id < 20; id++) assert.equal(o({ SurfaceTemperature: 38000 }, id).cirCount, 0, 'no CIRs without a recorded rotation period');
  const hot = windProfile(stellarActivityProfile('B_BlueWhiteSuperGiant', facts({ StarType: 'B_BlueWhiteSuperGiant', SurfaceTemperature: 27000, StellarMass: 20, Radius: 30 * R_SUN }), activityIdentity(ADDRESS, 1)));
  const cool = windProfile(stellarActivityProfile('B_BlueWhiteSuperGiant', facts({ StarType: 'B_BlueWhiteSuperGiant', SurfaceTemperature: 18000, StellarMass: 20, Radius: 30 * R_SUN }), activityIdentity(ADDRESS, 1)));
  assert.ok(cool.terminalKms < hot.terminalKms, 'cooler side of the bi-stability jump is slower');
  assert.equal(hot.metallicity, null);
  assert.equal(decretionDisk(stellarActivityProfile('B', facts({ StarType: 'B', SurfaceTemperature: 20000 }), activityIdentity(ADDRESS, 1))).eligible, false, 'never from type alone');
  assert.equal(decretionDisk(stellarActivityProfile('A', facts({ StarType: 'A' }), activityIdentity(ADDRESS, 1))).eligible, false);
  assert.ok(retention(0, 1000) === 1 && retention(1e9, 1000) === 0);
});
