import type { BodyRecord, RawScan, SystemSnapshot } from '../domain/types.ts';

/**
 * DEV-only SYNTHETIC fixtures for the M3 Priority 8 asteroid-belt review
 * (`?belt-review=1`). NOT journal observations: never in the SQLite
 * catalogue or the system picker. Identities are above 2^53 (decimal text).
 *  - Asteroid Test Pair: a Sun-like G star with a narrow metallic A belt and
 *    a very wide rocky B belt (shaped like real paired journal records), a
 *    ringed gas giant (regression control) and planets bracketing the belts.
 *  - Asteroid Test Binary: a K dwarf with an icy belt and a metal-rich belt,
 *    lit by its own star and an F companion (independent colour/direction).
 *  - Asteroid Test Dim: a Y brown dwarf (negligible visible light) with a
 *    rocky belt, an unrecognised-class belt without mass and a malformed
 *    record (not drawn), for Exploration vs Physical and missing-data checks;
 *    its StellarMass is deliberately NOT recorded, so its belts stay stationary.
 * Every value is a plausible journal-style number; nothing here is observed.
 */
const RSUN = 695_700_000, AU = 149_597_870_700, GM_SUN = 1.32712440018e20;
const EPOCH = '2026-11-19T00:00:00Z';
export const BELT_REVIEW_ADDRESS = { pair: '9007199254799801', binary: '9007199254799802', dim: '9007199254799803' } as const;
const period = (axis: number, solarMasses: number) => 2 * Math.PI * Math.sqrt(axis ** 3 / (GM_SUN * solarMasses));

type Orbit = { parents: Record<string, number>[]; axis: number; host: number; m?: number; e?: number; i?: number; node?: number; w?: number; p?: number };
const orbital = (o: Orbit): RawScan => ({ Parents: o.parents, SemiMajorAxis: o.axis, OrbitalPeriod: o.p ?? period(o.axis, o.host),
  Eccentricity: o.e ?? 0.03, OrbitalInclination: o.i ?? 2, Periapsis: o.w ?? 30, AscendingNode: o.node ?? 40, MeanAnomaly: o.m ?? 0, timestamp: EPOCH });
const star = (id: number, name: string, type: string, radii: number, temperature: number, mass: number, o: Orbit | null, extra: RawScan = {}): BodyRecord => ({
  id, name, kind: 'Star', scan: { BodyID: id, StarType: type, Subclass: 4, Luminosity: 'V', Radius: radii * RSUN,
    SurfaceTemperature: temperature, StellarMass: mass, RotationPeriod: 2.2e6, AxialTilt: 0.1, ...(o ? orbital(o) : {}), ...extra } });
const world = (id: number, name: string, o: Orbit, scan: RawScan): BodyRecord => ({
  id, name, kind: 'Planet', scan: { BodyID: id, RotationPeriod: 40000 + id * 1500, AxialTilt: 0.3, TidalLock: false,
    Atmosphere: '', AtmosphereType: 'None', Landable: true, ...orbital(o), ...scan } });
const cluster = (id: number, name: string, parents: Record<string, number>[]): BodyRecord => ({
  id, name, kind: 'Unknown', scan: { BodyID: id, ScanType: 'AutoScan', Parents: parents, timestamp: EPOCH } });
const belt = (name: string, ringClass: string | undefined, inner: number | undefined, outer: number | undefined, mass: number | undefined): RawScan => {
  const record: RawScan = { Name: name };
  if (ringClass !== undefined) record.RingClass = ringClass;
  if (mass !== undefined) record.MassMT = mass;
  if (inner !== undefined) record.InnerRad = inner;
  if (outer !== undefined) record.OuterRad = outer;
  return record;
};
const ROCKY = (radius: number, temperature: number): RawScan => ({ PlanetClass: 'Rocky body', Radius: radius, SurfaceTemperature: temperature, SurfaceGravity: 3 });

export function beltReviewPair(): SystemSnapshot {
  const p = 'Asteroid Test Pair', s = [{ Star: 1 }];
  const at = (axisAu: number, m: number, extra: Partial<Orbit> = {}): Orbit => ({ parents: s, axis: axisAu * AU, host: 1, m, ...extra });
  return { address: BELT_REVIEW_ADDRESS.pair, name: p + ' · SYNTHETIC', bodies: [
    star(1, p + ' A', 'G', 1, 5772, 1, null, { Rings: [
      belt(p + ' A A Belt', 'eRingClass_Metalic', 1.0965e9, 2.44e9, 9.7528e13),
      belt(p + ' A B Belt', 'eRingClass_Rocky', 8.7414e9, 3.4738e11, 3.829e15)] }),
    world(10, p + ' A 1', at(0.035, 30, { i: 3 }), ROCKY(1.9e6, 900)),
    world(11, p + ' A 2', at(0.9, 140, { i: 5 }), { PlanetClass: 'High metal content body', Radius: 5.1e6, SurfaceTemperature: 300, SurfaceGravity: 8 }),
    world(12, p + ' A 3', at(3.6, 250, { i: 1 }), { PlanetClass: 'Class I gas giant', Radius: 6.1e7, SurfaceTemperature: 110, Landable: false, MassEM: 220,
      Rings: [{ Name: p + ' A 3 A Ring', RingClass: 'eRingClass_Icy', InnerRad: 8.2e7, OuterRad: 1.5e8, MassMT: 9e10 }] }),
    world(13, p + ' A 4', at(7.2, 330, { i: 4 }), { PlanetClass: 'Icy body', Radius: 3.2e6, SurfaceTemperature: 70 }),
    cluster(20, p + ' A A Belt Cluster 1', [{ Ring: 2 }, { Star: 1 }]),
    cluster(21, p + ' A B Belt Cluster 4', [{ Ring: 3 }, { Star: 1 }])
  ] };
}

export function beltReviewBinary(): SystemSnapshot {
  const p = 'Asteroid Test Binary', b: Record<string, number>[] = [{ Null: 0 }];
  const k: Record<string, number>[] = [{ Star: 1 }, { Null: 0 }];
  const at = (axisAu: number, m: number, extra: Partial<Orbit> = {}): Orbit => ({ parents: k, axis: axisAu * AU, host: 0.7, m, ...extra });
  // Barycentric pair: one shared period, axes inversely proportional to mass, opposite periapses.
  const pair = period(13.8 * AU, 2.0);
  return { address: BELT_REVIEW_ADDRESS.binary, name: p + ' · SYNTHETIC', bodies: [
    { id: 0, name: p + ' Barycentre', kind: 'Barycentre', scan: { BodyID: 0 } },
    star(1, p + ' A', 'K', 0.72, 4400, 0.7, { parents: b, axis: 9 * AU, host: 2.0, p: pair, m: 10, e: 0.05, i: 4, w: 30 }, { Rings: [
      belt(p + ' A A Belt', 'eRingClass_Icy', 0.35 * AU, 0.8 * AU, 2.6e14),
      belt(p + ' A B Belt', 'eRingClass_MetalRich', 1.25 * AU, 1.7 * AU, 8.5e14)] }),
    star(2, p + ' B', 'F', 1.3, 6600, 1.3, { parents: b, axis: 4.8 * AU, host: 2.0, p: pair, m: 10, e: 0.05, i: 4, w: 210 }),
    world(10, p + ' A 1', at(0.2, 60, { i: 2 }), ROCKY(2.4e6, 420)),
    world(11, p + ' A 2', at(1.0, 200, { i: 3 }), { PlanetClass: 'Water world', Radius: 5.9e6, SurfaceTemperature: 260, Landable: false }),
    world(12, p + ' A 3', at(2.2, 300, { i: 1 }), { PlanetClass: 'Icy body', Radius: 2.1e6, SurfaceTemperature: 110 }),
    cluster(20, p + ' A A Belt Cluster 2', [{ Ring: 3 }, { Star: 1 }, { Null: 0 }]),
    cluster(21, p + ' A B Belt Cluster 1', [{ Ring: 4 }, { Star: 1 }, { Null: 0 }])
  ] };
}

export function beltReviewDim(): SystemSnapshot {
  const p = 'Asteroid Test Dim', s = [{ Star: 1 }];
  const at = (axisAu: number, m: number, extra: Partial<Orbit> = {}): Orbit => ({ parents: s, axis: axisAu * AU, host: 0.03, m, ...extra });
  return { address: BELT_REVIEW_ADDRESS.dim, name: p + ' · SYNTHETIC', bodies: [
    star(1, p + ' A', 'Y', 0.1, 420, 0.03, null, { Luminosity: 'V', StellarMass: undefined, Rings: [
      belt(p + ' A A Belt', 'eRingClass_Rocky', 2.5e9, 7e9, 3.1e13),
      belt(p + ' A B Belt', 'eRingClass_Glassy', 1.6e10, 2.6e10, undefined),
      belt(p + ' A C Belt', 'eRingClass_Icy', undefined, 4e10, 1e12)] }),
    world(10, p + ' A 1', at(0.008, 20), ROCKY(1.2e6, 90)),
    world(11, p + ' A 2', at(0.07, 140), { PlanetClass: 'Icy body', Radius: 2.6e6, SurfaceTemperature: 40 }),
    world(12, p + ' A 3', at(0.32, 260, { i: 6 }), { PlanetClass: 'Rocky ice body', Radius: 3.4e6, SurfaceTemperature: 30 }),
    cluster(20, p + ' A A Belt Cluster 1', [{ Ring: 2 }, { Star: 1 }])
  ] };
}

export type BeltReviewSystem = 'pair' | 'binary' | 'dim';
export const BELT_REVIEW_SYSTEMS: Record<BeltReviewSystem, () => SystemSnapshot> = { pair: beltReviewPair, binary: beltReviewBinary, dim: beltReviewDim };
/** Per system: the belt host and its belt-cluster entries, for the review views. */
export const BELT_REVIEW_FOCUS: Record<BeltReviewSystem, { host: number; clusters: number[]; label: string }> = {
  pair: { host: 1, clusters: [20, 21], label: 'G star: narrow metallic A belt + very wide rocky B belt; ringed giant control' },
  binary: { host: 1, clusters: [20, 21], label: 'K dwarf: icy A + metal-rich B belts, lit by its own star and an F companion' },
  dim: { host: 1, clusters: [20], label: 'Y dwarf: rocky belt, unrecognised class without mass, malformed record (not drawn)' }
};
