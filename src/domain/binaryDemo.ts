import { eggletonRocheFactor, SOLAR_RADIUS_M } from './binaryInteraction.ts';
import type { BodyRecord, RawScan, SystemSnapshot } from './types.ts';

/**
 * SYNTHETIC interacting-binary builders (M3 Priority 5 Stage B). Plausible
 * illustrative values, never journal observations or catalog entries. Pair
 * separations are derived from a requested Eggleton fill so each case lands
 * on a known screening regime; component orbits are a true two-body pair
 * (shared period, plane and phase, periapses 180 deg apart, a_A M_A = a_B M_B).
 */
const SOLAR_GM = 1.32712440018e20;
export const BINARY_DEMO_EPOCH = '2026-11-18T12:00:00Z';

export interface SyntheticStar {
  code: string;
  /** Solar masses; null omits StellarMass (missing-data cases). */
  mass: number | null;
  /** Solar radii; null omits Radius. */
  radius: number | null;
  temperature?: number | null;
  luminosity?: string;
  subclass?: number;
  /** 'sync' = rotation period equal to the orbital period; null omits it. */
  rotation?: 'sync' | number | null;
}
export interface SyntheticPair {
  /** Barycentre id holding the pair (its own record is added by the caller). */
  barycentreId: number;
  /** Parent chain ABOVE the barycentre, nearest first (e.g. [{ Null: 0 }]). */
  above: Record<string, number>[];
  ids: readonly [number, number];
  stars: readonly [SyntheticStar, SyntheticStar];
  /** Relative separation (m) or a fill target for stars[donor]. */
  separation: number | { donor: 0 | 1; fill: number };
  eccentricity?: number;
  inclination?: number;
  ascendingNode?: number;
  periapsis?: number;
  /** null omits MeanAnomaly (orbit geometry only, no phase). */
  meanAnomaly?: number | null;
}

/** Relative separation (m) giving fill `f` for the donor: circular pairs use
 * the mean separation, eccentric pairs the periastron (as the screen does). */
export function separationForFill(donor: SyntheticStar, accretor: SyntheticStar, fill: number, eccentricity = 0): number {
  const q = donor.mass! / accretor.mass!;
  const periastron = donor.radius! * SOLAR_RADIUS_M / (eggletonRocheFactor(q) * fill);
  return eccentricity > 0.05 ? periastron / (1 - eccentricity) : periastron;
}

export function relativePeriodSec(separationM: number, totalMassSolar: number): number {
  return 2 * Math.PI * Math.sqrt(separationM ** 3 / (SOLAR_GM * totalMassSolar));
}

function starScan(star: SyntheticStar, period: number): RawScan {
  const scan: RawScan = { StarType: star.code, Subclass: star.subclass ?? 3, Luminosity: star.luminosity ?? 'V', Age_MY: 900, AxialTilt: 0.1 };
  if (star.mass !== null) scan.StellarMass = star.mass;
  if (star.radius !== null) scan.Radius = star.radius * SOLAR_RADIUS_M;
  if (star.temperature !== null && star.temperature !== undefined) scan.SurfaceTemperature = star.temperature;
  if (star.rotation === 'sync') scan.RotationPeriod = period;
  else if (typeof star.rotation === 'number') scan.RotationPeriod = star.rotation;
  return scan;
}

/** The two star records of one resolved barycentric pair. */
export function syntheticPairBodies(address: string, label: string, pair: SyntheticPair, names: readonly [string, string]): BodyRecord[] {
  const [a, b] = pair.stars;
  const e = pair.eccentricity ?? 0;
  const separation = typeof pair.separation === 'number' ? pair.separation
    : separationForFill(pair.stars[pair.separation.donor], pair.stars[1 - pair.separation.donor], pair.separation.fill, e);
  // Missing masses still need a period: use a nominal 1 Msun total for the
  // ORBIT ONLY; the mass field itself stays absent (never inferred).
  const total = (a.mass ?? 1) + (b.mass ?? 1);
  const period = relativePeriodSec(separation, total);
  const shares = [(b.mass ?? 1) / total, (a.mass ?? 1) / total];
  const periapsis = pair.periapsis ?? 40;
  return [0, 1].map(i => {
    const star = pair.stars[i];
    const scan: RawScan = {
      timestamp: BINARY_DEMO_EPOCH, BodyID: pair.ids[i], StarSystem: label, SystemAddress: address,
      Parents: [{ Null: pair.barycentreId }, ...pair.above],
      SemiMajorAxis: separation * shares[i], Eccentricity: e, OrbitalInclination: pair.inclination ?? 6,
      AscendingNode: pair.ascendingNode ?? 25, Periapsis: (periapsis + 180 * i) % 360, OrbitalPeriod: period,
      ...starScan(star, period)
    };
    if (pair.meanAnomaly !== null) scan.MeanAnomaly = pair.meanAnomaly ?? 70;
    return { id: pair.ids[i], name: label + ' ' + names[i], kind: 'Star' as const, scan };
  });
}

/** A barycentre record placed in a two-body orbit with a sibling. */
export function barycentreRecord(address: string, label: string, id: number, above: Record<string, number>[], orbit?: RawScan): BodyRecord {
  return { id, name: label + ' Barycentre ' + id, kind: 'Barycentre',
    scan: orbit ? { timestamp: BINARY_DEMO_EPOCH, BodyID: id, StarSystem: label, SystemAddress: address, Parents: above, ...orbit } : {} };
}

// ---------------------------------------------------------------------------
// Tidal Lantern · DEMO (picker showcase)
// ---------------------------------------------------------------------------

/** B supergiant filling its lobe onto a stellar black hole (massive donor
 * feeding a LESS massive compact accretor). Plausible values, not Cyg X-1. */
export const LANTERN_BH_PAIR: SyntheticPair = {
  barycentreId: 1, above: [{ Null: 0 }], ids: [2, 3], separation: { donor: 0, fill: 1.04 },
  stars: [
    { code: 'B_BlueWhiteSuperGiant', mass: 18, radius: 22, temperature: 21000, luminosity: 'Ib', subclass: 1, rotation: 'sync' },
    { code: 'H', mass: 9.3, radius: 2953 * 9.3 / SOLAR_RADIUS_M, temperature: null, luminosity: 'VII', subclass: 0, rotation: 1 }
  ], meanAnomaly: 60
};
/** Cataclysmic-variable-like pair: an M dwarf donor feeding a DA white dwarf. */
export const LANTERN_CV_PAIR: SyntheticPair = {
  barycentreId: 4, above: [{ Null: 0 }], ids: [5, 6], separation: { donor: 0, fill: 1.02 },
  stars: [
    { code: 'M', mass: 0.3, radius: 0.33, temperature: 3200, subclass: 4, rotation: 'sync' },
    { code: 'DA', mass: 0.82, radius: 0.012, temperature: 24000, luminosity: 'VII', subclass: 2, rotation: 3600 }
  ], meanAnomaly: 140, periapsis: 110, inclination: 18
};
const LANTERN_ADDRESS = '9007199254751999';
const LANTERN_LABEL = 'Tidal Lantern';
/** Wide outer orbit of the two sub-binaries (m) and its mass split. */
const LANTERN_OUTER = 6e11;

export function tidalLanternDemo(): SystemSnapshot {
  const massBH = 18 + 9.3, massCV = 0.3 + 0.82, total = massBH + massCV;
  const period = relativePeriodSec(LANTERN_OUTER, total);
  const outer = (share: number, periapsis: number): RawScan => ({
    SemiMajorAxis: LANTERN_OUTER * share, Eccentricity: 0.02, OrbitalInclination: 3, AscendingNode: 10,
    Periapsis: periapsis, OrbitalPeriod: period, MeanAnomaly: 30
  });
  const bodies: BodyRecord[] = [
    barycentreRecord(LANTERN_ADDRESS, LANTERN_LABEL, 0, []),
    barycentreRecord(LANTERN_ADDRESS, LANTERN_LABEL, 1, [{ Null: 0 }], outer(massCV / total, 20)),
    barycentreRecord(LANTERN_ADDRESS, LANTERN_LABEL, 4, [{ Null: 0 }], outer(massBH / total, 200)),
    ...syntheticPairBodies(LANTERN_ADDRESS, LANTERN_LABEL, LANTERN_BH_PAIR, ['B supergiant', 'Black hole']),
    ...syntheticPairBodies(LANTERN_ADDRESS, LANTERN_LABEL, LANTERN_CV_PAIR, ['M dwarf', 'White dwarf'])
  ];
  // One circumbinary world orbiting the whole system (lighting context).
  bodies.push({ id: 7, name: LANTERN_LABEL + ' World 1', kind: 'Planet', scan: {
    timestamp: BINARY_DEMO_EPOCH, BodyID: 7, StarSystem: LANTERN_LABEL, SystemAddress: LANTERN_ADDRESS,
    PlanetClass: 'Rocky body', Radius: 3.1e6, SurfaceTemperature: 260, Landable: true, Atmosphere: 'No atmosphere', AtmosphereType: 'No atmosphere',
    MassEM: 0.4, RotationPeriod: 90000, Parents: [{ Null: 0 }], SemiMajorAxis: LANTERN_OUTER * 4,
    OrbitalPeriod: relativePeriodSec(LANTERN_OUTER * 4, total), Eccentricity: 0.04, OrbitalInclination: 5, AscendingNode: 30, Periapsis: 80, MeanAnomaly: 250
  } });
  return { address: LANTERN_ADDRESS, name: LANTERN_LABEL + ' · DEMO', bodies };
}
