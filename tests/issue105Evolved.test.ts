import test from 'node:test';
import assert from 'node:assert/strict';
import { activityIdentity, stellarActivityProfile } from '../src/domain/stellarActivityProfile.ts';
import { derivedLuminosity, ejectionAt, ejectionRecipe, ejectionSpecs, ejectionsAt, EJECTION_WINDOW_MS, MAX_EJECTIONS } from '../src/domain/stellarEvolvedEvents.ts';
import { variabilityProfile } from '../src/domain/stellarVariability.ts';
import { windProfile } from '../src/domain/stellarWindModel.ts';
import { StellarActivityRuntime } from '../src/domain/stellarActivityRuntime.ts';
import { stellarScanFacts } from '../src/domain/stellarScan.ts';
import { MAX_SIMULATION_UTC_MS, MIN_SIMULATION_UTC_MS } from '../src/domain/eliteTime.ts';
import type { StellarFamily } from '../src/domain/materialCatalog.ts';

const ADDRESS = '900000000000000105', R_SUN = 695_700_000;
const p = (f: StellarFamily, scan: Record<string, unknown>, id: number) => stellarActivityProfile(f, stellarScanFacts({ StarType: f, ...scan }), activityIdentity(ADDRESS, id));
const rsg = (id: number) => p('M_RedSuperGiant', { SurfaceTemperature: 3500, StellarMass: 15, Radius: 800 * R_SUN }, id);

test('ejection eligibility is strict: recorded R and T for YHG/LBV screens, a seeded subset only, never other families', () => {
  assert.equal(derivedLuminosity(p('F_WhiteSuperGiant', { StellarMass: 30 }, 1)), null);
  for (let id = 0; id < 50; id++) {
    assert.equal(ejectionRecipe(p('F_WhiteSuperGiant', { SurfaceTemperature: 6500, Radius: 50 * R_SUN }, id)).eligible, false, 'ordinary F supergiants are not hypergiant-like');
    assert.equal(ejectionRecipe(p('F_WhiteSuperGiant', { StellarMass: 30, Radius: 700 * R_SUN }, id)).eligible, false, 'no recorded temperature');
    assert.equal(ejectionRecipe(p('B_BlueWhiteSuperGiant', { SurfaceTemperature: 20000, Radius: 20 * R_SUN }, id)).eligible, false);
    for (const f of ['G', 'M_RedGiant', 'K_OrangeGiant', 'C', 'WN', 'O'] as StellarFamily[]) assert.equal(ejectionRecipe(p(f, { SurfaceTemperature: 3500 }, id)).eligible, false, f);
  }
  let yhg = 0, lbv = 0, sme = 0;
  for (let id = 0; id < 200; id++) {
    if (ejectionRecipe(p('F_WhiteSuperGiant', { SurfaceTemperature: 6500, Radius: 700 * R_SUN }, id)).kind === 'yhg') yhg++;
    if (ejectionRecipe(p('B_BlueWhiteSuperGiant', { SurfaceTemperature: 20000, Radius: 90 * R_SUN }, id)).kind === 'lbv') lbv++;
    if (ejectionRecipe(rsg(id)).kind === 'sme') sme++;
  }
  assert.ok(yhg > 20 && yhg < 120 && lbv > 5 && lbv < 60 && sme > 80 && sme < 160, `seeded subsets ${yhg}/${lbv}/${sme}`);
});

test('ejection lifecycle: deterministic, bounded count, continuous through rise/expansion/dispersal, dust only when capable', () => {
  let found = null as ReturnType<typeof ejectionSpecs>[number] | null, profile = rsg(0);
  for (let id = 0; id < 400 && !found; id++) {
    const pr = rsg(id), r = ejectionRecipe(pr);
    for (let w = 0; w < 200 && !found; w++) { const s = ejectionSpecs(pr, r, w); if (s.length && s[0].dusty) { found = s[0]; profile = pr; } }
  }
  assert.ok(found, 'a dusty SME exists in some window');
  const e = found!;
  const ends = [e.start, e.start + e.rise, e.start + e.rise + e.expansion, e.start + e.rise + e.expansion + e.dispersal];
  for (const t of ends.slice(1, 3)) {
    const a = ejectionAt(e, t - 1)!, b = ejectionAt(e, t + 1)!;
    assert.ok(Math.abs(a.radius - b.radius) < 0.01 && Math.abs(a.density - b.density) < 0.01, 'continuous at phase boundaries');
  }
  assert.equal(ejectionAt(e, e.start - 1), null);
  assert.equal(ejectionAt(e, ends[3] + 1), null);
  assert.equal(ejectionAt(e, e.start + 1)!.dust, 0, 'no dust while lifting');
  assert.ok(ejectionAt(e, e.start + e.rise + e.expansion * 0.9)!.dust > 0.5, 'condensation during expansion');
  const r = ejectionRecipe(profile);
  for (const t of [MIN_SIMULATION_UTC_MS, MAX_SIMULATION_UTC_MS, e.start + e.rise + 5]) {
    const now = ejectionsAt(profile, r, t);
    assert.ok(now.length <= MAX_EJECTIONS);
    assert.deepEqual(ejectionsAt(profile, r, t).map(x => x.spec.id), now.map(x => x.spec.id));
  }
  assert.equal(EJECTION_WINDOW_MS, Math.round(365.25 * 86400000));
});

test('red supergiant asymmetry is core structure (never gated); Mira/SR/Cepheid variability stays conditional', () => {
  const pr = rsg(3);
  const v = variabilityProfile(pr);
  assert.equal(v.structure.length, 2);
  assert.ok(v.structure.every(m => m.periodMs > 365 * 86400000 && m.amplitude > 0));
  const runtime = new StellarActivityRuntime('M_RedSuperGiant', stellarScanFacts({ StarType: 'M_RedSuperGiant', SurfaceTemperature: 3500, StellarMass: 15, Radius: 800 * R_SUN }), activityIdentity(ADDRESS, 3));
  runtime.update(Date.UTC(2026, 11, 13), { warp: 0, enhanced: false, transients: true, variabilityAllowed: false });
  assert.equal(runtime.modeCount, 2, 'structure modes only when the Evolved toggle is off');
  runtime.update(Date.UTC(2026, 11, 14), { warp: 0, enhanced: false, transients: true, variabilityAllowed: true });
  assert.equal(runtime.modeCount, 2 + v.modes.length);
  assert.equal(variabilityProfile(p('G', { SurfaceTemperature: 5700 }, 3)).structure.length, 0);
  const ceph = Array.from({ length: 80 }, (_, id) => variabilityProfile(p('F_WhiteSuperGiant', { SurfaceTemperature: 6000, StellarMass: 6, Radius: 50 * R_SUN }, id))).find(x => x.kind === 'cepheid')!;
  assert.equal(ceph.periodBasis, 'derived');
  assert.ok(Math.abs(ceph.modes[0].periodMs / 86400000 - 0.04 / Math.sqrt(6 / 50 ** 3)) < 1e-9, 'Q-relation period from recorded M, R');
});

test('cool winds: carbon vs oxygen-rich dust chemistry, condensation radius, dust-free outcomes valid; WR per-code winds', () => {
  const chem = new Set<string>();
  for (let id = 0; id < 60; id++) chem.add(windProfile(p('C', { SurfaceTemperature: 2900 }, id)).dust.chemistry);
  assert.ok(chem.has('carbon') && chem.has('none'));
  for (let id = 0; id < 30; id++) {
    const m = windProfile(p('M_RedGiant', { SurfaceTemperature: 3200 }, id)).dust.chemistry;
    assert.ok(m === 'oxygen-rich' || m === 'none');
    assert.equal(windProfile(p('K_OrangeGiant', { SurfaceTemperature: 4500 }, id)).dust.chemistry, 'none');
  }
  const w = windProfile(p('C', { SurfaceTemperature: 2600 }, 1)).dust.condensationRadius;
  assert.ok(Math.abs(w - Math.min(12, Math.max(1.5, 0.5 * (2600 / 1300) ** 2.5))) < 1e-12);
  for (const code of ['W', 'WN', 'WNC', 'WC', 'WO'] as StellarFamily[]) {
    const wind = windProfile(p(code, { SurfaceTemperature: 60000 }, 2));
    assert.equal(wind.kind, 'wolf-rayet');
    assert.equal(wind.cirCount, 0, code + ': no CIRs without recorded rotation');
    assert.equal(wind.metallicity, null);
  }
});
