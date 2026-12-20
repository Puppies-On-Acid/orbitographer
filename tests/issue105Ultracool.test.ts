import test from 'node:test';
import assert from 'node:assert/strict';
import { activityIdentity, stellarActivityProfile } from '../src/domain/stellarActivityProfile.ts';
import { compactDiskScreen, ultracoolAtmosphere, ultracoolRegimeClass } from '../src/domain/ultracoolAtmosphere.ts';
import { stellarScanFacts } from '../src/domain/stellarScan.ts';
import { stellarRecipe, brownDisplayEmission } from '../src/domain/stellarAppearance.ts';
import { StellarActivityRuntime } from '../src/domain/stellarActivityRuntime.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import type { StellarFamily } from '../src/domain/materialCatalog.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const ADDRESS = '900000000000000105', R_SUN = 695_700_000, R_J = 7.1492e7;
const prof = (f: StellarFamily, scan: Record<string, unknown>, id = 1) => stellarActivityProfile(f, stellarScanFacts({ StarType: f, ...scan }), activityIdentity(ADDRESS, id));

test('condensate eligibility follows temperature, never the code alone; water/ammonia clouds conditional', () => {
  const decks = (f: StellarFamily, T: number, id: number) => ultracoolAtmosphere(prof(f, { SurfaceTemperature: T }, id))!.decks;
  for (let id = 0; id < 40; id++) {
    assert.ok(decks('L', 1900, id).includes('iron-silicate'));
    assert.ok(!decks('L', 1900, id).includes('water-ice'));
    assert.ok(!decks('Y', 450, id).includes('water-ice'), 'warmer Y cases have no obligatory water ice');
    assert.ok(!decks('T', 900, id).includes('iron-silicate'), 'refractory decks have cleared/sunk by mid T');
  }
  let water = 0;
  for (let id = 0; id < 100; id++) if (decks('Y', 330, id).includes('water-ice')) water++;
  assert.ok(water > 30 && water < 90, 'cold-Y water clouds are a conditional subset: ' + water);
  assert.equal(ultracoolAtmosphere(prof('G', { SurfaceTemperature: 5700 })), null);
  assert.equal(ultracoolRegimeClass(1500), 'L'); assert.equal(ultracoolRegimeClass(800), 'T'); assert.equal(ultracoolRegimeClass(300), 'Y');
});

test('bands follow a Rhines-scale proxy from recorded rotation and radius; windows peak across the L/T transition', () => {
  const fast = ultracoolAtmosphere(prof('T', { SurfaceTemperature: 1250, Radius: R_J, StellarMass: 0.05, RotationPeriod: 2 * 3600 }))!;
  const slow = ultracoolAtmosphere(prof('T', { SurfaceTemperature: 1250, Radius: R_J, StellarMass: 0.05, RotationPeriod: 20 * 3600 }))!;
  assert.equal(fast.bandBasis, 'derived');
  assert.ok(fast.bands > slow.bands);
  assert.equal(ultracoolAtmosphere(prof('T', { SurfaceTemperature: 1250 }))!.bandBasis, 'illustrative');
  const transition = ultracoolAtmosphere(prof('T', { SurfaceTemperature: 1250 }, 7))!.windows;
  const late = ultracoolAtmosphere(prof('T', { SurfaceTemperature: 600 }, 7))!.windows;
  assert.ok(transition > late);
});

test('ST-TT-01: cold TTS keeps its classification, gets the ultracool regime, and is not made bright', () => {
  const body = (T: number): BodyRecord => ({ id: 5, name: 'tts', kind: 'Star', scan: { StarType: 'TTS', SurfaceTemperature: T } });
  const cold = stellarRecipe(body(1500), ADDRESS)!;
  assert.equal(cold.family, 'TTS');
  assert.equal(cold.brownDwarf, true);
  assert.equal(cold.displayEmission, brownDisplayEmission('L', 1500, false));
  assert.ok(cold.displayEmission < 0.25, 'cold TTS is not visibly bright merely because its class is stellar');
  const warm = stellarRecipe(body(4300), ADDRESS)!;
  assert.equal(warm.brownDwarf, false);
  const runtime = new StellarActivityRuntime('TTS', cold.facts, cold.identity);
  assert.equal(runtime.profile.regime, 'ultracool');
  assert.ok(runtime.atmosphere);
  runtime.update(Date.UTC(2026, 11, 13), { warp: 0, enhanced: false, transients: true, variabilityAllowed: true });
  assert.equal(runtime.retention[0], 0, 'no stellar granulation on a cool atmosphere');
  assert.equal(runtime.bandClock[3], 1);
});

test('ST-TT-01 compact disk screen: relative orbit, Hill truncation, conservative withholding', () => {
  const tree = (ttsMass: number | null, a: number, e: number, primaryMass: number | null) => buildHierarchy({ address: ADDRESS, name: 'hill', bodies: [
    { id: 0, name: 'primary', kind: 'Star', scan: { StarType: 'K', ...(primaryMass === null ? {} : { StellarMass: primaryMass }), Radius: 0.8 * R_SUN, BodyID: 0 } },
    { id: 1, name: 'tts', kind: 'Star', scan: { StarType: 'TTS', SurfaceTemperature: 1500, ...(ttsMass === null ? {} : { StellarMass: ttsMass }), Radius: 0.2 * R_SUN,
      SemiMajorAxis: a, Eccentricity: e, OrbitalInclination: 0, Periapsis: 0, OrbitalPeriod: 86400 * 300, AscendingNode: 0, MeanAnomaly: 0, Parents: [{ Star: 0 }], BodyID: 1 } }
  ] as BodyRecord[] });
  const screen = (t: ReturnType<typeof tree>) => compactDiskScreen(t, t.nodes.get(1)!);
  const wide = screen(tree(0.03, 1.5e11, 0.1, 1));
  if (wide.truncationMetres !== null) {
    const rel = 1.5e11 * 1.03 / 1, hill = rel * 0.9 * Math.cbrt(0.03 / 3);
    assert.ok(Math.abs(wide.truncationMetres - hill / 3) < 1);
    assert.equal(wide.eligible, true);
  }
  assert.equal(screen(tree(null, 1.5e11, 0.1, 1)).eligible, false, 'missing TTS mass');
  assert.equal(screen(tree(0.03, 1.5e11, 0.1, null)).eligible, false, 'missing companion mass');
  assert.equal(screen(tree(0.8, 1.5e11, 0.1, 1)).eligible, false, 'comparable masses');
  assert.equal(screen(tree(0.03, 2e9, 0.6, 1)).eligible, false, 'too close: no clearance');
});

test('occultation is display-only state of the runtime, zero by default', () => {
  const r = new StellarActivityRuntime('AeBe', stellarScanFacts({ StarType: 'AeBe', SurfaceTemperature: 9500 }), activityIdentity(ADDRESS, 9));
  assert.equal(r.occultation.value, 0);
  const before = JSON.stringify(Array.from(r.regions));
  r.occultation.value = 0.5;
  r.update(Date.UTC(2026, 11, 13), { warp: 0, enhanced: false, transients: true, variabilityAllowed: true });
  assert.equal(JSON.stringify(Array.from(r.regions)), before, 'occultation never feeds modeled state');
});
