import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { activityIdentity, stellarActivityProfile } from '../src/domain/stellarActivityProfile.ts';
import { bentEmissionCos, magnetarState, neutronProfile } from '../src/domain/neutronProfiles.ts';
import type { NeutronProfileKind } from '../src/domain/neutronProfiles.ts';
import { sgrAStarSupplyScreen, whiteDwarfAtmosphere, whiteDwarfDebrisScreen } from '../src/domain/compactObjectScreens.ts';
import { lensDeflection } from '../src/domain/blackHoleLens.ts';
import { SCHWARZSCHILD_DEFLECTION, SCHWARZSCHILD_DEFLECTION_MANIFEST } from '../src/domain/schwarzschildDeflectionTable.ts';
import { stellarScanFacts } from '../src/domain/stellarScan.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { StellarActivityRuntime } from '../src/domain/stellarActivityRuntime.ts';
import { createStellarEffects } from '../src/rendering/stellarEffects.ts';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { WHITE_DWARF_FAMILIES } from '../src/domain/materialCatalog.ts';
import type { StellarFamily } from '../src/domain/materialCatalog.ts';
import type { BodyRecord } from '../src/domain/types.ts';
import * as THREE from 'three';

const ADDRESS = '900000000000000105';
const ns = (id: number, scan: Record<string, unknown> = {}) => {
  const facts = stellarScanFacts({ StarType: 'N', StellarMass: 1.4, Radius: 12000, SurfaceTemperature: 9e5, ...scan });
  const p = stellarActivityProfile('N', facts, activityIdentity(ADDRESS, id));
  return neutronProfile(p, facts.rotationPeriodSec, facts.radiusMetres);
};

test('ST-N-01: four reproducible profiles weighted by |period|; no classification from period alone; Age_MY unused', () => {
  const kinds = (P: number | null) => {
    const c: Record<NeutronProfileKind, number> = { quiescent: 0, 'pulsar-like': 0, 'magnetar-like': 0, combined: 0 };
    for (let id = 0; id < 400; id++) c[ns(id, P === null ? {} : { RotationPeriod: P }).kind]++;
    return c;
  };
  const ms = kinds(0.003), slow = kinds(6), missing = kinds(null);
  assert.ok(ms['pulsar-like'] + ms.combined > 300, 'millisecond spin tends toward pulsar-like');
  assert.ok(slow['magnetar-like'] + slow.combined > ms['magnetar-like'] + ms.combined, 'slow spin permits more magnetar-like');
  assert.ok(Object.values(slow).every(v => v > 0), 'all four profiles occur at 6 s (overlap, no hard thresholds)');
  assert.ok(missing.quiescent > 250, 'missing period is conservative');
  assert.deepEqual(ns(7, { RotationPeriod: 2 }), ns(7, { RotationPeriod: 2 }));
  assert.deepEqual(ns(7, { RotationPeriod: 2, Age_MY: 10 }), ns(7, { RotationPeriod: 2, Age_MY: 9000 }), 'Age_MY never weights the profile');
  for (let id = 0; id < 200; id++) {
    const p = ns(id, { RotationPeriod: 4 });
    if (p.jets) assert.ok(p.kind === 'pulsar-like' || p.kind === 'combined');
    if (p.magnetar) assert.ok(p.kind === 'magnetar-like' || p.kind === 'combined');
    assert.equal(p.beams, p.kind === 'pulsar-like' || p.kind === 'combined');
  }
});

test('relativistic surface optics: Beloborodov mapping, valid domain only, derived apparent radius and redshift', () => {
  const p = ns(1, { RotationPeriod: 0.5 });
  const u = 2 * 1.3271244e20 * 1.4 / (299792458 ** 2 * 12000);
  assert.ok(Math.abs(p.optics.compactness! - u) < 1e-12 && p.optics.valid);
  assert.ok(Math.abs(p.optics.apparentRadiusRatio! - 1 / Math.sqrt(1 - u)) < 1e-12);
  assert.equal(bentEmissionCos(1, u), 1, 'disc centre unchanged');
  assert.ok(bentEmissionCos(0, u) < 0, 'the limb shows emission from behind the geometric horizon');
  const invalid = ns(1, { RotationPeriod: 0.5, Radius: 3000 });
  assert.equal(invalid.optics.valid, false, 'outside the approximation domain: no bending drawn');
  assert.equal(ns(2, { StellarMass: undefined }).optics.compactness, null);
  assert.ok(Math.abs(ns(3, { RotationPeriod: 0.0016 }).lightCylinderMetres! - 299792458 * 0.0016 / (2 * Math.PI)) < 1e-6);
});

test('magnetar-like bursts: deterministic, observer-independent, exposure-averaged, transients setting is display only', () => {
  let found: { id: number; t: number } | null = null;
  for (let id = 0; id < 400 && !found; id++) {
    const prof = ns(id, { RotationPeriod: 6 });
    if (!prof.magnetar) continue;
    const p = stellarActivityProfile('N', stellarScanFacts({ StarType: 'N', StellarMass: 1.4, Radius: 12000, RotationPeriod: 6 }), activityIdentity(ADDRESS, id));
    // The exact exposure average finds an hour containing a burst; then a fine scan inside it.
    for (let h = 0; h < 24 * 400 && !found; h += 1) {
      const t = Date.UTC(2026, 0, 1) + h * 3600000;
      if (magnetarState(p, prof, t, 3600000).burst <= 0) continue;
      for (let s = -1800; s < 1800 && !found; s += 0.05) if (magnetarState(p, prof, t + s * 1000, 0).burst > 0) found = { id, t: t + s * 1000 };
    }
  }
  assert.ok(found, 'some magnetar-like star bursts in a year');
  const facts = stellarScanFacts({ StarType: 'N', StellarMass: 1.4, Radius: 12000, RotationPeriod: 6 });
  const p = stellarActivityProfile('N', facts, activityIdentity(ADDRESS, found!.id)), prof = neutronProfile(p, 6, 12000);
  const a = magnetarState(p, prof, found!.t, 0), b = magnetarState(p, prof, found!.t, 0);
  assert.deepEqual(a, b);
  const averaged = magnetarState(p, prof, found!.t, 3.6e6).burst;
  assert.ok(averaged < a.burst, 'a sub-second burst averages down over an hour-long exposure (no flashing)');
  const r = new StellarActivityRuntime('N', facts, activityIdentity(ADDRESS, found!.id));
  r.update(found!.t, { warp: 0, enhanced: false, transients: false, variabilityAllowed: true });
  assert.equal(r.magnetar.burst, 0);
  r.update(found!.t + 1, { warp: 0, enhanced: false, transients: true, variabilityAllowed: true });
});

test('effects: production (runtime) gating removes unconditional neutron jets and beams for ineligible profiles; WDs never get jets', () => {
  for (let id = 0; id < 60; id++) {
    const body: BodyRecord = { id, name: 'n', kind: 'Star', scan: { StarType: 'N', StellarMass: 1.4, Radius: 12000, RotationPeriod: 20 } };
    const recipe = stellarRecipe(body, ADDRESS, false, false, false, true)!;
    const runtime = new StellarActivityRuntime('N', recipe.facts, recipe.identity);
    const fx = createStellarEffects(recipe, { plasma: true, activity: runtime });
    let jets = 0, beams = 0;
    fx.group.traverse(o => { if (o.name === 'pulsar-beams') beams++; if (o instanceof THREE.Mesh && (o.material as THREE.Material).customProgramCacheKey?.().includes('neutron-jet')) jets++; });
    if (!runtime.neutron!.jets) assert.equal(jets, 0, 'ineligible: no material jets');
    if (!runtime.neutron!.beams) assert.equal(beams, 0, 'not pulsar-like: no beams');
    fx.dispose();
  }
  for (const code of WHITE_DWARF_FAMILIES) {
    const recipe = stellarRecipe({ id: 3, name: 'wd', kind: 'Star', scan: { StarType: code, SurfaceTemperature: 12000 } }, ADDRESS, true, true, true, true)!;
    const fx = createStellarEffects(recipe, { plasma: true, activity: new StellarActivityRuntime(recipe.family, recipe.facts, recipe.identity) });
    let jets = 0; fx.group.traverse(o => { if (o instanceof THREE.Mesh && (o.material as THREE.Material).customProgramCacheKey?.().includes('jet')) jets++; });
    assert.equal(jets, 0, code + ': never jets or cones'); fx.dispose();
  }
});

test('white dwarfs: all 15 codes mapped; featureless fallback for unknown temperature; conditional magnetism; screens', () => {
  const wd = (code: StellarFamily, T: number | null, id = 1) => whiteDwarfAtmosphere(stellarActivityProfile(code, stellarScanFacts({ StarType: code, ...(T ? { SurfaceTemperature: T } : {}) }), activityIdentity(ADDRESS, id)));
  for (const code of WHITE_DWARF_FAMILIES) assert.ok(wd(code, 15000), code);
  assert.equal(wd('G', 5700), null);
  assert.deepEqual(wd('DQ', null)!.tint, [1, 1, 1], 'unknown temperature: featureless row, no invented chemistry');
  assert.ok(wd('DQ', 6000)!.tint[1] < 1, 'cool DQ Swan-band proxy');
  assert.equal(wd('DA', 20000)!.convective, false); assert.equal(wd('DA', 9000)!.convective, true);
  let magnetic = 0;
  for (let id = 0; id < 200; id++) if (wd('DA', 15000, id)!.magnetic) magnetic++;
  assert.ok(magnetic > 10 && magnetic < 55, 'magnetic inhomogeneity is a conditional minority: ' + magnetic);
  assert.equal(whiteDwarfDebrisScreen('DA', 8.7e6, 12000).eligible, false);
  const daz = whiteDwarfDebrisScreen('DAZ', 8.7e6, 12000);
  assert.equal(daz.rendered, false, 'debris disks are screened, never rendered');
  assert.equal(whiteDwarfDebrisScreen('DBZ', null, 12000).eligible, false);
});

test('Sgr A*: weak hot flow only with resolved wind donors; otherwise supply unknown and withheld', () => {
  const tree = (withDonor: boolean) => buildHierarchy({ address: ADDRESS, name: 'sgr', bodies: [
    { id: 0, name: 'Sgr A*', kind: 'Star', scan: { StarType: 'SupermassiveBlackHole', StellarMass: 516594, BodyID: 0 } },
    ...(withDonor ? [{ id: 1, name: 'S-star', kind: 'Star', scan: { StarType: 'B', StellarMass: 10, Radius: 5 * 6.957e8, SurfaceTemperature: 22000,
      SemiMajorAxis: 1.5e14, Eccentricity: 0.88, OrbitalInclination: 0, Periapsis: 0, OrbitalPeriod: 5e8, AscendingNode: 0, MeanAnomaly: 0, Parents: [{ Star: 0 }], BodyID: 1 } }] : [])
  ] as BodyRecord[] });
  const empty = tree(false);
  const none = sgrAStarSupplyScreen(empty, empty.nodes.get(0)!);
  assert.equal(none.eligible, false); assert.match(none.reason, /unknown/);
  const withDonor = tree(true);
  assert.equal(sgrAStarSupplyScreen(withDonor, withDonor.nodes.get(0)!).values.massSolar, 516594, 'recorded Elite mass, never a substitute');
});

test('lens table: manifest checksum, independent quadrature spot checks, asymptotes, monotone decrease', () => {
  const values = Array.from(SCHWARZSCHILD_DEFLECTION);
  assert.equal(createHash('sha256').update(JSON.stringify(values)).digest('hex'), SCHWARZSCHILD_DEFLECTION_MANIFEST.checksum);
  for (let i = 1; i < values.length; i++) assert.ok(values[i] < values[i - 1], 'deflection decreases with impact parameter');
  // Independent midpoint quadrature in r (different method than the generator).
  const exact = (bOverBc: number) => {
    const b = bOverBc * 3 * Math.sqrt(3);
    let r0 = b; for (let k = 0; k < 200; k++) r0 = b * Math.sqrt(1 - 2 / r0);
    const u0 = 1 / r0, n = 400000; let sum = 0;
    for (let i = 0; i < n; i++) { const th = (i + 0.5) / n * Math.PI / 2, u = u0 * Math.sin(th);
      sum += u0 * Math.cos(th) / Math.sqrt(1 / (b * b) - u * u * (1 - 2 * u)) * (Math.PI / 2 / n); }
    return 2 * sum - Math.PI;
  };
  for (const u of [1.5, 3, 20]) assert.ok(Math.abs(lensDeflection(u) - exact(u)) < 2e-4, `u=${u}: ${lensDeflection(u)} vs ${exact(u)}`);
  assert.ok(Math.abs(lensDeflection(1e6) - 4 / (1e6 * 3 * Math.sqrt(3))) < 1e-9);
  assert.ok(lensDeflection(1 + 1e-9) > 15);
});
