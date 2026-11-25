import { barycentreRecord, relativePeriodSec, syntheticPairBodies, BINARY_DEMO_EPOCH } from '../domain/binaryDemo.ts';
import type { SyntheticPair } from '../domain/binaryDemo.ts';
import type { BodyRecord, SystemSnapshot } from '../domain/types.ts';

/**
 * DEV-only SYNTHETIC fixtures for the M3 P5 Stage B review route
 * (`?binary-review=1`) and tests. Each system is one resolved pair at the
 * root barycentre unless stated. Plausible illustrative values; NOT journal
 * data, never in the catalog, absent from dist.
 */
export interface BinaryReviewCase { key: string; label: string; description: string; system: SystemSnapshot; donorId: number; accretorId: number }

const root = (ids: readonly [number, number], stars: SyntheticPair['stars'], separation: SyntheticPair['separation'], extra: Partial<SyntheticPair> = {}): SyntheticPair =>
  ({ barycentreId: 0, above: [], ids, stars, separation, ...extra });

function pairSystem(index: number, label: string, pair: SyntheticPair, names: readonly [string, string]): SystemSnapshot {
  const address = String(9007199254800999n + BigInt(index) * 1000n);
  return { address, name: label + ' · BINARY REVIEW', bodies: [barycentreRecord(address, label, 0, []), ...syntheticPairBodies(address, label, pair, names)] };
}

const CASES: [string, string, string, SyntheticPair, readonly [string, string]][] = [
  ['rlof-bh', 'RLOF → black hole', 'B supergiant (18 M☉, 22 R☉) fills its lobe (f 1.04) and is MORE massive than its 9.3 M☉ black-hole companion: L1 stream, schematic disk, rim hotspot; lensing preserved.',
    root([1, 2], [{ code: 'B_BlueWhiteSuperGiant', mass: 18, radius: 22, temperature: 21000, luminosity: 'Ib', subclass: 1, rotation: 'sync' },
      { code: 'H', mass: 9.3, radius: 2953 * 9.3 / 695_700_000, temperature: null, luminosity: 'VII', subclass: 0, rotation: 1 }], { donor: 0, fill: 1.04 }, { meanAnomaly: 60 }), ['B supergiant', 'Black hole']],
  ['rlof-ns', 'RLOF → neutron star', 'K dwarf (0.7 M☉) at f 1.03 onto a 1.4 M☉ neutron star; rotation unrecorded (approximate). Smaller, bluer schematic disk with an inner gap.',
    root([1, 2], [{ code: 'K', mass: 0.7, radius: 0.75, temperature: 4400, subclass: 3, rotation: null },
      { code: 'N', mass: 1.4, radius: 1.7e-5, temperature: 6.2e6, luminosity: 'VII', subclass: 0, rotation: 0.004 }], { donor: 0, fill: 1.03 }, { meanAnomaly: 200 }), ['K dwarf', 'Neutron star']],
  ['rlof-wd', 'RLOF → white dwarf', 'Cataclysmic-variable-like: M dwarf (0.3 M☉) at f 1.02 onto a 0.82 M☉ DA white dwarf: cooler disk and prominent rim hotspot.',
    root([1, 2], [{ code: 'M', mass: 0.3, radius: 0.33, temperature: 3200, subclass: 4, rotation: 'sync' },
      { code: 'DA', mass: 0.82, radius: 0.012, temperature: 24000, luminosity: 'VII', subclass: 2, rotation: 3600 }], { donor: 0, fill: 1.02 }, { meanAnomaly: 140, inclination: 18 }), ['M dwarf', 'White dwarf']],
  ['rlof-star', 'RLOF → ordinary star', 'Algol-like: a 0.9 M☉ K subgiant-like donor (3.8 R☉, f 1.02) feeds a 3.6 M☉ B star; the ballistic stream strikes the star: direct-impact surface hotspot, NO disk.',
    root([1, 2], [{ code: 'K', mass: 0.9, radius: 3.8, temperature: 4600, luminosity: 'IV', subclass: 1, rotation: 'sync' },
      { code: 'B', mass: 3.6, radius: 2.8, temperature: 13000, subclass: 7, rotation: 90000 }], { donor: 0, fill: 1.02 }, { meanAnomaly: 300 }), ['K donor', 'B accretor']],
  ['wind-bh', 'Focused wind → black hole', 'O star (30 M☉, 14 R☉) at f 0.86 with a 15 M☉ black hole: focused-wind candidate (model-specific 0.8 band). Low-opacity wind and a FAINT schematic disk; wind rate unknown.',
    root([1, 2], [{ code: 'O', mass: 30, radius: 14, temperature: 38000, luminosity: 'III', subclass: 7, rotation: 'sync' },
      { code: 'H', mass: 15, radius: 2953 * 15 / 695_700_000, temperature: null, luminosity: 'VII', subclass: 0, rotation: 1 }], { donor: 0, fill: 0.86 }, { meanAnomaly: 20 }), ['O star', 'Black hole']],
  ['eccentric', 'Eccentric periastron candidate', 'Red giant (1.3 M☉, 60 R☉) and a DA white dwarf, e 0.35: f 1.06 at periastron but 0.69 at the mean separation. The stream ramps smoothly with model f(t) (illustrative, not a measured onset).',
    root([1, 2], [{ code: 'M_RedGiant', mass: 1.3, radius: 60, temperature: 3500, luminosity: 'III', subclass: 3, rotation: 9e7 },
      { code: 'DA', mass: 0.7, radius: 0.013, temperature: 18000, luminosity: 'VII', subclass: 3, rotation: 5000 }], { donor: 0, fill: 1.06 }, { eccentricity: 0.35, meanAnomaly: 350 }), ['Red giant', 'White dwarf']],
  ['quiet-bh', 'Quiet black-hole binary', 'Two black holes (10 and 7 M☉) at 0.3 AU: no non-compact donor, so nothing is drawn — lensing only, no disk or jet.',
    root([1, 2], [{ code: 'H', mass: 10, radius: 2953 * 10 / 695_700_000, temperature: null, luminosity: 'VII', subclass: 0, rotation: 1 },
      { code: 'H', mass: 7, radius: 2953 * 7 / 695_700_000, temperature: null, luminosity: 'VII', subclass: 0, rotation: 1 }], 0.3 * 149_597_870_700, { meanAnomaly: 90 }), ['Black hole A', 'Black hole B']],
  ['detached-wind', 'Detached, wind unknown', 'Red giant (1.6 M☉, 90 R☉) and a K dwarf at f 0.45: detached by the Roche criterion; the giant\'s class suggests a wind but no rate is recorded. Nothing drawn.',
    root([1, 2], [{ code: 'M_RedGiant', mass: 1.6, radius: 90, temperature: 3450, luminosity: 'III', subclass: 4, rotation: 4e7 },
      { code: 'K', mass: 0.8, radius: 0.8, temperature: 4800, subclass: 2, rotation: 200000 }], { donor: 0, fill: 0.45 }, { meanAnomaly: 120 }), ['Red giant', 'K dwarf']]
];

export const BINARY_REVIEW_CASES: readonly BinaryReviewCase[] = CASES.map(([key, label, description, pair, names], index) =>
  ({ key, label, description, system: pairSystem(index, label, pair, names), donorId: pair.ids[0], accretorId: pair.ids[1] }));

/** Hierarchical triple: star A beside sub-binary B-C. Only B-C may be paired. */
export function binaryReviewTriple(): SystemSnapshot {
  const address = '9007199254899999', label = 'Triple review';
  const inner: SyntheticPair = { barycentreId: 1, above: [{ Null: 0 }], ids: [2, 3], separation: { donor: 0, fill: 1.02 },
    stars: [{ code: 'K', mass: 0.8, radius: 1.6, temperature: 4700, luminosity: 'IV', rotation: 'sync' }, { code: 'M', mass: 0.4, radius: 0.4, temperature: 3400, rotation: 80000 }], meanAnomaly: 10 };
  const outer = 3e11, innerMass = 1.2, starMass = 1.0, total = innerMass + starMass, period = relativePeriodSec(outer, total);
  const orbit = (share: number, periapsis: number) => ({ SemiMajorAxis: outer * share, Eccentricity: 0.01, OrbitalInclination: 4, AscendingNode: 15, Periapsis: periapsis, OrbitalPeriod: period, MeanAnomaly: 5 });
  const starA: BodyRecord = { id: 4, name: label + ' A', kind: 'Star', scan: { timestamp: BINARY_DEMO_EPOCH, BodyID: 4, StarType: 'G', Subclass: 2, Luminosity: 'V',
    StellarMass: starMass, Radius: 1.0 * 695_700_000, SurfaceTemperature: 5800, RotationPeriod: 2.2e6, Parents: [{ Null: 0 }], ...orbit(innerMass / total, 200) } };
  return { address, name: label + ' · BINARY REVIEW', bodies: [barycentreRecord(address, label, 0, []), barycentreRecord(address, label, 1, [{ Null: 0 }], orbit(starMass / total, 20)),
    starA, ...syntheticPairBodies(address, label, inner, ['K donor', 'M accretor'])] };
}

/** The rlof-bh pair with the black hole's recorded StellarMass contradicting
 * the barycentric axes by 16 % (a_A M_A != a_B M_B): screening must be
 * withheld and nothing drawn, even with AUTO. Separate address. */
export function binaryReviewMassMismatch(): SystemSnapshot {
  const source = BINARY_REVIEW_CASES.find(c => c.key === 'rlof-bh')!.system;
  const address = '9007199254898999';
  const bodies = source.bodies.map(b => ({ ...b, name: b.name.replace('RLOF → black hole', 'Mass mismatch'),
    scan: { ...b.scan, SystemAddress: address, StarSystem: 'Mass mismatch', ...(b.id === 2 ? { StellarMass: (b.scan.StellarMass as number) / 0.84 } : {}) } }));
  return { address, name: 'Mass mismatch · BINARY REVIEW', bodies };
}
