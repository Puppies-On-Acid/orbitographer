import { eggletonRocheFactor } from './binaryInteraction.ts';
import { positionsAt } from './hierarchy.ts';
import { offsetAtE } from './kepler.ts';
import { GM_EARTH, GM_SUN, GRAVITATIONAL_CONSTANT } from './physicalConstants.ts';
import { numberField } from './types.ts';
import type { BodyNode, BodyTree, OrbitalGeometry, Vector3 } from './types.ts';

/**
 * Gravitational influence and approximate stability criteria
 * (pure, renderer-independent; never changes an orbit).
 *
 * Units: metres, seconds, kilograms, m^3 s^-2 (GM). Every quantity is
 * computed from PHYSICAL journal values (SemiMajorAxis in metres,
 * OrbitalPeriod in seconds, Radius in metres, StellarMass in solar masses,
 * MassEM in Earth masses), never from LOG/EXAG display geometry.
 *
 * Mass provenance, in order of preference:
 *   recorded   StellarMass (stars) or MassEM (planets and moons);
 *   summed     a barycentre's two resolved members, each recorded or summed;
 *   kepler     G(M + m) = 4 pi^2 a^3 / P^2 from one recorded orbit about the
 *              host (a test-particle orbit, never a barycentric member's
 *              own axis, which measures the partner's mass instead).
 * A recorded or summed host mass is cross-checked against Kepler where an
 * orbit allows it; a disagreement above KEPLER_MASS_TOLERANCE is reported,
 * never silently corrected. Missing masses are never defaulted.
 *
 * Every criterion here is an analytic APPROXIMATION with stated validity:
 * Hill spheres assume a small mass ratio, Roche limits a stated density and
 * rheology, Roche lobes (Eggleton 1983) a circular synchronised binary,
 * Lagrange points the circular restricted three-body problem. None of them
 * guarantees long-term stability in a multi-body or eccentric system.
 */

/** Nominal GM values and G live in `physicalConstants.ts`; re-exported here for existing callers. */
export { GM_EARTH, GM_SUN, GRAVITATIONAL_CONSTANT } from './physicalConstants.ts';
/** Recorded vs Kepler-derived host mass: relative disagreement tolerated. */
export const KEPLER_MASS_TOLERANCE = 0.15;
/** Two barycentre members are a resolved pair only if their periods agree this well. */
export const PAIR_PERIOD_TOLERANCE = 0.005;
/** Barycentric axes must satisfy a_A M_A = a_B M_B to this relative tolerance. */
export const PAIR_AXIS_MASS_TOLERANCE = 0.15;
/** Lagrange points are flagged approximate above this eccentricity. */
export const CIRCULAR_ECCENTRICITY_LIMIT = 0.05;
/** Routh (1875) limit: L4/L5 are linearly stable only for mu below this. */
export const ROUTH_MASS_FRACTION = (1 - Math.sqrt(23 / 27)) / 2;
/** Hill-sphere reasoning assumes m << M; above this mass ratio it is flagged. */
export const HILL_MASS_RATIO_LIMIT = 0.01;

/** Roche-limit coefficients d = k R_host (rho_host / rho_sat)^(1/3). */
export const ROCHE_RIGID = 1.26;  // rigid sphere held by self-gravity only (Roche; Murray & Dermott)
export const ROCHE_FLUID = 2.44;  // incompressible, synchronously rotating fluid (Roche 1849, Chandrasekhar 1969: 2.455)
/** Reference satellite bulk densities (kg/m^3), labelled reference values, never body data. */
export const REFERENCE_DENSITIES = Object.freeze([
  { label: 'Icy', densityKgM3: 1000 },
  { label: 'Rocky', densityKgM3: 3000 },
  { label: 'Iron-rich', densityKgM3: 7800 }
] as const);

const TAU = 2 * Math.PI;

export type MassSource = 'recorded' | 'summed' | 'kepler';
export interface MassFact {
  /** G times mass, m^3 s^-2. */
  gm: number;
  kg: number;
  source: MassSource;
  /** Field or derivation in words, for the inspector. */
  basis: string;
}

const positive = (value: number | null): number | null => value !== null && value > 0 && Number.isFinite(value) ? value : null;
const fact = (gm: number, source: MassSource, basis: string): MassFact => ({ gm, kg: gm / GRAVITATIONAL_CONSTANT, source, basis });

/** Recorded mass of a star or planet; null for barycentres and missing data. */
export function recordedMass(node: BodyNode): MassFact | null {
  if (node.kind === 'Star') {
    const m = positive(numberField(node.scan, 'StellarMass'));
    return m === null ? null : fact(m * GM_SUN, 'recorded', 'StellarMass ' + m + ' M☉');
  }
  if (node.kind === 'Planet') {
    const m = positive(numberField(node.scan, 'MassEM'));
    return m === null ? null : fact(m * GM_EARTH, 'recorded', 'MassEM ' + m + ' M⊕');
  }
  return null;
}

// ---------------------------------------------------------------------------
// Resolved two-body pairs
// ---------------------------------------------------------------------------

export type PairKind = 'direct' | 'barycentric';
export interface TwoBodyPair {
  kind: PairKind;
  /** Primary (heavier, or the host of a direct orbit) and secondary. */
  primaryId: number;
  secondaryId: number;
  /** The barycentre for barycentric pairs, the host for direct ones. */
  parentId: number;
}

function periodOf(node: BodyNode): number | null {
  return node.orbit.elements?.periodSec ?? positive(numberField(node.scan, 'OrbitalPeriod'));
}

/**
 * The two members of a barycentre, if exactly one couple of its children
 * shares a period (a two-body pair moves with one period about its
 * barycentre). Circumbinary bodies orbiting the same barycentre have other
 * periods and are not members. Ambiguous or missing data gives null.
 */
export function barycentreMembers(tree: BodyTree, barycentreId: number): readonly [number, number] | null {
  const node = tree.nodes.get(barycentreId);
  if (!node || node.kind !== 'Barycentre') return null;
  const children = node.children.map(id => tree.nodes.get(id)).filter((c): c is BodyNode => !!c && !c.parentConflict)
    .sort((a, b) => a.id - b.id);
  const couples: [number, number][] = [];
  for (let i = 0; i < children.length; i++) {
    const pi = periodOf(children[i]);
    if (pi === null) continue;
    for (let j = i + 1; j < children.length; j++) {
      const pj = periodOf(children[j]);
      if (pj !== null && Math.abs(pi - pj) <= PAIR_PERIOD_TOLERANCE * Math.max(pi, pj)) couples.push([children[i].id, children[j].id]);
    }
  }
  return couples.length === 1 ? couples[0] : null;
}

/** The barycentric partner of a body, or null when it is not a resolved member. */
export function barycentricPartner(tree: BodyTree, id: number): number | null {
  const node = tree.nodes.get(id);
  if (!node || node.parentId === null) return null;
  const members = barycentreMembers(tree, node.parentId);
  if (!members) return null;
  return members[0] === id ? members[1] : members[1] === id ? members[0] : null;
}

/**
 * Mass of any body: recorded for stars and planets; for a barycentre, the
 * sum of its two resolved members (recursively). Null when any part is
 * missing. Kepler-derived masses are a separate fallback (`hostMass`).
 */
export function bodyMass(tree: BodyTree, id: number, depth = 0): MassFact | null {
  const node = tree.nodes.get(id);
  if (!node || depth > 16) return null;
  if (node.kind !== 'Barycentre') return recordedMass(node);
  const members = barycentreMembers(tree, id);
  if (!members) return null;
  const a = bodyMass(tree, members[0], depth + 1), b = bodyMass(tree, members[1], depth + 1);
  if (!a || !b) return null;
  return fact(a.gm + b.gm, 'summed', 'Sum of ' + (tree.nodes.get(members[0])?.name ?? members[0]) + ' and ' + (tree.nodes.get(members[1])?.name ?? members[1]));
}

/** G(M + m) from one recorded orbit (a^3 / P^2 form), or null. */
export function keplerTotalGm(node: BodyNode): number | null {
  const a = node.orbit.geometry?.semiMajorAxis ?? null;
  const p = periodOf(node);
  if (a === null || p === null || !(a > 0)) return null;
  const gm = TAU * TAU * a * a * a / (p * p);
  return Number.isFinite(gm) && gm > 0 ? gm : null;
}

export interface HostMass {
  hostId: number;
  /** The mass used: recorded/summed when available, else Kepler-derived. */
  mass: MassFact | null;
  /** Host GM implied by the satellite's own orbit (satellite mass removed when recorded). */
  keplerGm: number | null;
  /** |recorded - Kepler| / max, when both exist. */
  keplerDifference: number | null;
  keplerConsistent: boolean | null;
  reasons: string[];
}

/**
 * Mass of the body that `satelliteId` orbits. A barycentric member's own
 * orbit does not measure its barycentre's mass, so Kepler is not used for
 * members (their partner is the relevant mass: see `twoBodyPairs`).
 */
export function hostMass(tree: BodyTree, satelliteId: number): HostMass | null {
  const sat = tree.nodes.get(satelliteId);
  if (!sat || sat.parentId === null) return null;
  const hostId = sat.parentId;
  const reasons: string[] = [];
  const direct = bodyMass(tree, hostId);
  let keplerGm: number | null = null;
  if (barycentricPartner(tree, satelliteId) !== null) {
    reasons.push('Barycentric member: its own orbit measures the partner, not the barycentre');
  } else {
    const total = keplerTotalGm(sat);
    if (total !== null) {
      const own = recordedMass(sat);
      keplerGm = own ? total - own.gm : total;
      if (!(keplerGm > 0)) { keplerGm = null; reasons.push('Recorded satellite mass exceeds the Kepler total; orbit and mass disagree'); }
      else if (!own && sat.kind !== 'Barycentre') reasons.push('Satellite mass not recorded: Kepler mass includes it');
    } else reasons.push('No recorded SemiMajorAxis and OrbitalPeriod for a Kepler check');
  }
  let keplerDifference: number | null = null, keplerConsistent: boolean | null = null;
  if (direct && keplerGm !== null) {
    keplerDifference = Math.abs(direct.gm - keplerGm) / Math.max(direct.gm, keplerGm);
    keplerConsistent = keplerDifference <= KEPLER_MASS_TOLERANCE;
    if (!keplerConsistent) reasons.push('Recorded host mass and the orbit disagree by ' + Math.round(keplerDifference * 100) + ' %');
  }
  const mass = direct ?? (keplerGm !== null ? fact(keplerGm, 'kepler', 'Kepler: a³/P² of ' + sat.name) : null);
  if (!mass) reasons.push('Host mass unknown');
  return { hostId, mass, keplerGm, keplerDifference, keplerConsistent, reasons };
}

// ---------------------------------------------------------------------------
// Hill sphere and satellite-stability guides
// ---------------------------------------------------------------------------

/** Hill radius a (m / 3M)^(1/3) (Hill 1878; small m/M). */
export function hillRadius(semiMajorAxisM: number, gmBody: number, gmHost: number): number {
  return semiMajorAxisM * Math.cbrt(gmBody / (3 * gmHost));
}

/**
 * Critical satellite semi-major axis from Domingos, Winter & Yokoyama
 * (2006, MNRAS 373, 1227), numerical fits for the elliptic restricted
 * three-body problem with the CIRCULAR-form Hill radius:
 *   prograde   0.4895 r_H (1 - 1.0305 e_p - 0.2738 e_s)
 *   retrograde 0.9309 r_H (1 - 1.0764 e_p - 0.9812 e_s)
 * A GUIDE for test-particle satellites, not a stability guarantee.
 */
export function domingosCriticalAxis(hillCircularM: number, planetEccentricity: number, satelliteEccentricity: number, retrograde: boolean): number {
  const f = retrograde ? 0.9309 * (1 - 1.0764 * planetEccentricity - 0.9812 * satelliteEccentricity)
    : 0.4895 * (1 - 1.0305 * planetEccentricity - 0.2738 * satelliteEccentricity);
  return Math.max(0, f * hillCircularM);
}

export type SatelliteZone = 'inside-guide' | 'beyond-guide' | 'outside-hill' | 'unknown';
export interface SatelliteCheck {
  bodyId: number;
  semiMajorAxisM: number | null;
  apoapsisM: number | null;
  /** Recorded inclination above 90 deg: retrograde relative to the parent's reference plane. */
  retrograde: boolean | null;
  criticalAxisM: number | null;
  zone: SatelliteZone;
}

export type HillStatus = 'ok' | 'approximate' | 'unavailable';
export interface HillSphere {
  bodyId: number;
  hostId: number | null;
  status: HillStatus;
  bodyMass: MassFact | null;
  host: HostMass | null;
  massRatio: number | null;
  semiMajorAxisM: number | null;
  eccentricity: number | null;
  /** a (m/3M)^(1/3). */
  circularM: number | null;
  /** a (1 - e) (m/3M)^(1/3): conservative, at periapsis (Hamilton & Burns 1992). */
  periapsisM: number | null;
  /** Domingos et al. guides for a circular satellite. */
  progradeGuideM: number | null;
  retrogradeGuideM: number | null;
  satellites: SatelliteCheck[];
  reasons: string[];
}

export function hillSphere(tree: BodyTree, bodyId: number): HillSphere {
  const node = tree.nodes.get(bodyId);
  const empty = (reasons: string[]): HillSphere => ({ bodyId, hostId: node?.parentId ?? null, status: 'unavailable', bodyMass: null, host: null,
    massRatio: null, semiMajorAxisM: null, eccentricity: null, circularM: null, periapsisM: null,
    progradeGuideM: null, retrogradeGuideM: null, satellites: [], reasons });
  if (!node) return empty(['Body not in this system']);
  if (node.parentId === null) return empty(['System root: no host to compare against']);
  if (barycentricPartner(tree, bodyId) !== null) return empty(['Member of a two-body pair: see Roche lobes and Lagrange points']);
  const geometry = node.orbit.geometry;
  if (!geometry) return empty(['Orbit geometry not recorded']);
  const own = bodyMass(tree, bodyId);
  const host = hostMass(tree, bodyId);
  if (!own) return { ...empty(['Body mass unknown']), host, semiMajorAxisM: geometry.semiMajorAxis, eccentricity: geometry.eccentricity };
  if (!host?.mass) return { ...empty(host?.reasons ?? ['Host mass unknown']), bodyMass: own, host, semiMajorAxisM: geometry.semiMajorAxis, eccentricity: geometry.eccentricity };
  const reasons = [...host.reasons];
  const ratio = own.gm / host.mass.gm;
  let status: HillStatus = 'ok';
  if (ratio > HILL_MASS_RATIO_LIMIT) { status = 'approximate'; reasons.push('Mass ratio ' + ratio.toPrecision(2) + ': Hill approximation assumes a much lighter body'); }
  if (host.keplerConsistent === false || host.mass.source === 'kepler') status = 'approximate';
  const e = geometry.eccentricity;
  const circular = hillRadius(geometry.semiMajorAxis, own.gm, host.mass.gm);
  const progradeGuideM = domingosCriticalAxis(circular, e, 0, false);
  const retrogradeGuideM = domingosCriticalAxis(circular, e, 0, true);
  const satellites: SatelliteCheck[] = node.children.map(id => tree.nodes.get(id)).filter((c): c is BodyNode => !!c)
    .sort((a, b) => a.id - b.id).map(child => {
      const g = child.orbit.geometry;
      if (!g) return { bodyId: child.id, semiMajorAxisM: null, apoapsisM: null, retrograde: null, criticalAxisM: null, zone: 'unknown' as const };
      const retrograde = g.inclinationDeg > 90;
      const critical = domingosCriticalAxis(circular, e, g.eccentricity, retrograde);
      const apo = g.semiMajorAxis * (1 + g.eccentricity);
      const zone: SatelliteZone = apo > circular * (1 - e) ? 'outside-hill' : g.semiMajorAxis > critical ? 'beyond-guide' : 'inside-guide';
      return { bodyId: child.id, semiMajorAxisM: g.semiMajorAxis, apoapsisM: apo, retrograde, criticalAxisM: critical, zone };
    });
  return { bodyId, hostId: node.parentId, status, bodyMass: own, host, massRatio: ratio, semiMajorAxisM: geometry.semiMajorAxis,
    eccentricity: e, circularM: circular, periapsisM: circular * (1 - e), progradeGuideM, retrogradeGuideM, satellites, reasons };
}

// ---------------------------------------------------------------------------
// Roche limits
// ---------------------------------------------------------------------------

/** Bulk density (kg/m^3) from a mass and a recorded Radius, or null. */
export function bulkDensity(mass: MassFact | null, radiusM: number | null): number | null {
  if (!mass || radiusM === null || !(radiusM > 0)) return null;
  const rho = mass.kg / (4 / 3 * Math.PI * radiusM ** 3);
  return Number.isFinite(rho) && rho > 0 ? rho : null;
}

/** d = k R_host (rho_host / rho_satellite)^(1/3). */
export function rocheLimit(coefficient: number, hostRadiusM: number, hostDensity: number, satelliteDensity: number): number {
  return coefficient * hostRadiusM * Math.cbrt(hostDensity / satelliteDensity);
}

export type RocheZone = 'inside-rigid' | 'inside-fluid' | 'outside' | 'unknown';
export interface RocheSatellite {
  bodyId: number;
  densityKgM3: number | null;
  rigidM: number | null;
  fluidM: number | null;
  periapsisM: number | null;
  zone: RocheZone;
}
export interface RocheLimits {
  hostId: number;
  status: 'ok' | 'unavailable';
  hostRadiusM: number | null;
  hostDensityKgM3: number | null;
  /** Limits for labelled reference satellite densities. */
  reference: { label: string; densityKgM3: number; rigidM: number; fluidM: number }[];
  satellites: RocheSatellite[];
  reasons: string[];
}

/**
 * Tidal-disruption distances around a host with recorded mass and Radius.
 * Rigid (1.26) and fluid (2.44) bracket real bodies, whose strength and
 * shape lie between; a limit below the host's surface means the satellite
 * would reach the surface before disruption.
 */
export function rocheLimits(tree: BodyTree, hostId: number): RocheLimits {
  const host = tree.nodes.get(hostId);
  const reasons: string[] = [];
  const radius = host ? positive(numberField(host.scan, 'Radius')) : null;
  const rho = host ? bulkDensity(bodyMass(tree, hostId), radius) : null;
  if (!host || host.kind === 'Barycentre') reasons.push('A barycentre has no surface or density');
  else if (radius === null) reasons.push('Host Radius not recorded');
  else if (rho === null) reasons.push('Host mass not recorded');
  if (!host || radius === null || rho === null) return { hostId, status: 'unavailable', hostRadiusM: radius, hostDensityKgM3: rho, reference: [], satellites: [], reasons };
  const reference = REFERENCE_DENSITIES.map(ref => ({ label: ref.label, densityKgM3: ref.densityKgM3,
    rigidM: rocheLimit(ROCHE_RIGID, radius, rho, ref.densityKgM3), fluidM: rocheLimit(ROCHE_FLUID, radius, rho, ref.densityKgM3) }));
  const satellites = host.children.map(id => tree.nodes.get(id)).filter((c): c is BodyNode => !!c && c.kind !== 'Barycentre')
    .sort((a, b) => a.id - b.id).map((child): RocheSatellite => {
      const density = bulkDensity(recordedMass(child), positive(numberField(child.scan, 'Radius')));
      const g = child.orbit.geometry;
      const peri = g ? g.semiMajorAxis * (1 - g.eccentricity) : null;
      if (density === null) return { bodyId: child.id, densityKgM3: null, rigidM: null, fluidM: null, periapsisM: peri, zone: 'unknown' };
      const rigid = rocheLimit(ROCHE_RIGID, radius, rho, density), fluid = rocheLimit(ROCHE_FLUID, radius, rho, density);
      const zone: RocheZone = peri === null ? 'unknown' : peri < rigid ? 'inside-rigid' : peri < fluid ? 'inside-fluid' : 'outside';
      return { bodyId: child.id, densityKgM3: density, rigidM: rigid, fluidM: fluid, periapsisM: peri, zone };
    });
  return { hostId, status: 'ok', hostRadiusM: radius, hostDensityKgM3: rho, reference, satellites, reasons };
}

// ---------------------------------------------------------------------------
// Two-body pairs: Roche lobes and Lagrange points
// ---------------------------------------------------------------------------

/** Every resolved pair: direct orbits (child about a star or planet) and barycentre members. */
export function twoBodyPairs(tree: BodyTree): TwoBodyPair[] {
  const pairs: TwoBodyPair[] = [];
  for (const id of [...tree.nodes.keys()].sort((a, b) => a - b)) {
    const node = tree.nodes.get(id)!;
    if (node.kind === 'Barycentre') {
      const members = barycentreMembers(tree, id);
      if (members) pairs.push({ kind: 'barycentric', parentId: id, primaryId: members[0], secondaryId: members[1] });
    } else {
      for (const child of node.children) {
        const c = tree.nodes.get(child);
        if (c && !c.parentConflict) pairs.push({ kind: 'direct', parentId: id, primaryId: id, secondaryId: child });
      }
    }
  }
  return pairs;
}

/** Collinear-point equation of the CR3BP in the rotating frame (separation 1,
 * primary at -mu, secondary at 1 - mu): dOmega/dx at y = 0. */
function collinear(x: number, mu: number): number {
  const d1 = x + mu, d2 = x - 1 + mu;
  return x - (1 - mu) * d1 / Math.abs(d1) ** 3 - mu * d2 / Math.abs(d2) ** 3;
}
function bisect(lo: number, hi: number, mu: number): number {
  let flo = collinear(lo, mu);
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi), f = collinear(mid, mu);
    if (f === 0) return mid;
    if ((f > 0) === (flo > 0)) { lo = mid; flo = f; } else hi = mid;
  }
  return 0.5 * (lo + hi);
}

export interface LagrangeFrame {
  /** Secondary mass fraction M2 / (M1 + M2), 0 < mu <= 0.5. */
  mu: number;
  /** Rotating-frame coordinates in units of the separation, barycentre at origin. */
  points: { L1: [number, number]; L2: [number, number]; L3: [number, number]; L4: [number, number]; L5: [number, number] };
  /** Routh: L4/L5 linearly stable for mu < 0.0385. */
  trojanStable: boolean;
}

/** L1-L5 of the circular restricted three-body problem (exact roots). */
export function lagrangeFrame(mu: number): LagrangeFrame {
  if (!(mu > 0 && mu <= 0.5)) throw new RangeError('Mass fraction must be in (0, 0.5]');
  const eps = 1e-12;
  const l1 = bisect(-mu + eps, 1 - mu - eps, mu);
  const l2 = bisect(1 - mu + eps, 2, mu);
  const l3 = bisect(-2, -mu - eps, mu);
  const h = Math.sqrt(3) / 2;
  return { mu, points: { L1: [l1, 0], L2: [l2, 0], L3: [l3, 0], L4: [0.5 - mu, h], L5: [0.5 - mu, -h] }, trojanStable: mu < ROUTH_MASS_FRACTION };
}

/** Rotating-frame effective potential (normalised; G(M1+M2) = 1, a = 1, Omega = 1):
 * U = -(x^2 + y^2)/2 - (1 - mu)/r1 - mu/r2. Equal-U contours are zero-velocity curves. */
export function effectivePotential(x: number, y: number, mu: number): number {
  const r1 = Math.hypot(x + mu, y), r2 = Math.hypot(x - 1 + mu, y);
  return -0.5 * (x * x + y * y) - (1 - mu) / r1 - mu / r2;
}

export type PairStatus = 'ok' | 'approximate' | 'mass-inconsistent' | 'unavailable';
export interface PairInfluence {
  pair: TwoBodyPair;
  status: PairStatus;
  primaryMass: MassFact | null;
  secondaryMass: MassFact | null;
  /** Relative (two-body) semi-major axis in metres. */
  separationM: number | null;
  eccentricity: number | null;
  /** Eggleton volume-equivalent Roche-lobe radii (m) at the mean separation. */
  primaryLobeM: number | null;
  secondaryLobeM: number | null;
  lagrange: LagrangeFrame | null;
  reasons: string[];
}

export function pairInfluence(tree: BodyTree, pair: TwoBodyPair): PairInfluence {
  const p = tree.nodes.get(pair.primaryId), s = tree.nodes.get(pair.secondaryId);
  const reasons: string[] = [];
  const base = { pair, primaryMass: null, secondaryMass: null, separationM: null, eccentricity: null, primaryLobeM: null, secondaryLobeM: null, lagrange: null };
  if (!p || !s) return { ...base, status: 'unavailable', reasons: ['Body not in this system'] };
  const mp = bodyMass(tree, p.id), ms = bodyMass(tree, s.id);
  if (!mp) reasons.push(p.name + ': mass unknown');
  if (!ms) reasons.push(s.name + ': mass unknown');
  let separation: number | null = null, e: number | null = null, inconsistent = false;
  if (pair.kind === 'direct') {
    const g = s.orbit.geometry;
    if (g) { separation = g.semiMajorAxis; e = g.eccentricity; } else reasons.push(s.name + ': orbit geometry not recorded');
  } else {
    const ga = p.orbit.geometry, gb = s.orbit.geometry;
    if (ga && gb) {
      separation = ga.semiMajorAxis + gb.semiMajorAxis;
      e = 0.5 * (ga.eccentricity + gb.eccentricity);
      if (mp && ms) {
        const lhs = ga.semiMajorAxis * mp.gm, rhs = gb.semiMajorAxis * ms.gm;
        if (Math.abs(lhs - rhs) / Math.max(lhs, rhs) > PAIR_AXIS_MASS_TOLERANCE) {
          inconsistent = true;
          reasons.push('Recorded masses contradict the barycentric axes (a₁M₁ ≠ a₂M₂)');
        }
      }
    } else reasons.push('Member orbit geometry not recorded');
  }
  if (!mp || !ms || separation === null || e === null) return { ...base, primaryMass: mp, secondaryMass: ms, separationM: separation, eccentricity: e, status: 'unavailable', reasons };
  if (inconsistent) return { ...base, primaryMass: mp, secondaryMass: ms, separationM: separation, eccentricity: e, status: 'mass-inconsistent', reasons };
  const q = ms.gm / mp.gm;
  const mu = Math.min(ms.gm, mp.gm) / (mp.gm + ms.gm);
  const status: PairStatus = e > CIRCULAR_ECCENTRICITY_LIMIT ? 'approximate' : 'ok';
  if (status === 'approximate') reasons.push('Eccentricity ' + e.toFixed(3) + ': lobes and Lagrange points pulsate with the separation');
  return { pair, status, primaryMass: mp, secondaryMass: ms, separationM: separation, eccentricity: e,
    primaryLobeM: separation * eggletonRocheFactor(1 / q), secondaryLobeM: separation * eggletonRocheFactor(q),
    lagrange: mu > 0 ? lagrangeFrame(mu) : null, reasons };
}

export type LagrangeName = 'L1' | 'L2' | 'L3' | 'L4' | 'L5';
export const LAGRANGE_NAMES: readonly LagrangeName[] = ['L1', 'L2', 'L3', 'L4', 'L5'];

/** Unit normal of a recorded orbit's plane (r(E=0) x r(E=pi/2)), or null. */
export function orbitPlaneNormal(geometry: OrbitalGeometry): Vector3 | null {
  const a = offsetAtE(geometry, 0), b = offsetAtE(geometry, Math.PI / 2);
  const n = { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
  const l = Math.hypot(n.x, n.y, n.z);
  return l > 0 && Number.isFinite(l) ? { x: n.x / l, y: n.y / l, z: n.z / l } : null;
}

/**
 * The instantaneous rotating frame of a pair: origin at the barycentre,
 * x from the heavier to the lighter body, z along the orbital normal (from
 * the lighter body's recorded orbit plane), scaled by the instantaneous
 * separation (exact for circular orbits; pulsating otherwise).
 */
export interface PairFrame {
  heavyId: number;
  lightId: number;
  mu: number;
  /** Physical positions (m), `positionsAt(..., 'linear', 1)` frame. */
  origin: Vector3;
  xAxis: Vector3;
  yAxis: Vector3;
  separationM: number;
}

export function pairFrameAt(tree: BodyTree, influence: PairInfluence, positions: ReadonlyMap<number, Vector3 | null>): PairFrame | null {
  if (!influence.lagrange || !influence.primaryMass || !influence.secondaryMass) return null;
  const heavyId = influence.primaryMass.gm >= influence.secondaryMass.gm ? influence.pair.primaryId : influence.pair.secondaryId;
  const lightId = heavyId === influence.pair.primaryId ? influence.pair.secondaryId : influence.pair.primaryId;
  const geometry = tree.nodes.get(influence.pair.secondaryId)?.orbit.geometry;
  const h = positions.get(heavyId), l = positions.get(lightId);
  if (!geometry || !h || !l) return null;
  const n = orbitPlaneNormal(geometry);
  const r = { x: l.x - h.x, y: l.y - h.y, z: l.z - h.z };
  const d = Math.hypot(r.x, r.y, r.z);
  if (!n || !(d > 0)) return null;
  const xh = { x: r.x / d, y: r.y / d, z: r.z / d };
  const yh = { x: n.y * xh.z - n.z * xh.y, y: n.z * xh.x - n.x * xh.z, z: n.x * xh.y - n.y * xh.x };
  const yl = Math.hypot(yh.x, yh.y, yh.z);
  if (!(yl > 0)) return null;
  const mu = influence.lagrange.mu;
  return { heavyId, lightId, mu, separationM: d, xAxis: xh, yAxis: { x: yh.x / yl, y: yh.y / yl, z: yh.z / yl },
    origin: { x: h.x + xh.x * mu * d, y: h.y + xh.y * mu * d, z: h.z + xh.z * mu * d } };
}

/** Rotating-frame (x, y) in separations -> physical position (m). */
export function framePoint(frame: PairFrame, x: number, y: number): Vector3 {
  const { origin: o, xAxis: a, yAxis: b, separationM: d } = frame;
  return { x: o.x + (a.x * x + b.x * y) * d, y: o.y + (a.y * x + b.y * y) * d, z: o.z + (a.z * x + b.z * y) * d };
}

export interface LagrangePositions {
  /** Physical positions (m) in the `positionsAt(..., 'linear', 1)` frame. */
  points: Record<LagrangeName, Vector3>;
  /** Instantaneous separation used to scale the (pulsating) rotating frame. */
  separationM: number;
}

/** Lagrange points at one UTC for a pair whose members both have recorded phase. */
export function lagrangePositionsAt(tree: BodyTree, influence: PairInfluence, utcMs: number): LagrangePositions | null {
  const frame = pairFrameAt(tree, influence, positionsAt(tree, utcMs, 'linear', 1));
  if (!frame) return null;
  const p = influence.lagrange!.points;
  return { separationM: frame.separationM, points: {
    L1: framePoint(frame, ...p.L1), L2: framePoint(frame, ...p.L2), L3: framePoint(frame, ...p.L3),
    L4: framePoint(frame, ...p.L4), L5: framePoint(frame, ...p.L5) } };
}

/**
 * Zero-velocity curves of the CR3BP: contour segments of the effective
 * potential at the L1, L2 and L3 levels (marching squares on a uniform grid
 * over |x|, |y| <= extent separations; every such curve lies within 1.7
 * separations for 0 < mu <= 0.5). `lobes` is the inner figure-eight of the
 * L1 level (the two Roche lobes, touching at L1); the L1 level's outer oval
 * is left out. L2 and L3 curves are drawn whole. Segments are
 * [x0, y0, x1, y1] in separations, rotating frame.
 */
export interface PotentialContours { lobes: number[]; L2: number[]; L3: number[] }
export function zeroVelocityContours(mu: number, grid = 200, extent = 2): PotentialContours {
  const frame = lagrangeFrame(mu);
  const step = 2 * extent / grid, n = grid + 1;
  const field = new Float64Array(n * n);
  for (let j = 0; j < n; j++) {
    const y = -extent + j * step, y2 = y * y;
    for (let i = 0; i < n; i++) {
      const x = -extent + i * step, a = x + mu, b = x - 1 + mu;
      // effectivePotential, inlined (sqrt instead of hypot) for the grid.
      const v = -0.5 * (x * x + y2) - (1 - mu) / Math.sqrt(a * a + y2) - mu / Math.sqrt(b * b + y2);
      field[j * n + i] = Number.isFinite(v) ? v : -1e9;
    }
  }
  const contour = (level: number): number[] => {
    const out: number[] = [];
    // Corner order 0 (x0,y0), 1 (x1,y0), 2 (x1,y1), 3 (x0,y1); edges 0 bottom, 1 right, 2 top, 3 left.
    const px = [0, 0, 0, 0], py = [0, 0, 0, 0];
    for (let j = 0; j < grid; j++) {
      const y0 = -extent + j * step;
      for (let i = 0; i < grid; i++) {
        const v0 = field[j * n + i], v1 = field[j * n + i + 1], v2 = field[(j + 1) * n + i + 1], v3 = field[(j + 1) * n + i];
        const above = (v0 > level ? 1 : 0) + (v1 > level ? 2 : 0) + (v2 > level ? 4 : 0) + (v3 > level ? 8 : 0);
        if (above === 0 || above === 15) continue;
        const x0 = -extent + i * step;
        let count = 0;
        if ((v0 > level) !== (v1 > level)) { px[count] = x0 + (level - v0) / (v1 - v0) * step; py[count++] = y0; }
        if ((v1 > level) !== (v2 > level)) { px[count] = x0 + step; py[count++] = y0 + (level - v1) / (v2 - v1) * step; }
        if ((v2 > level) !== (v3 > level)) { px[count] = x0 + (1 - (level - v2) / (v3 - v2)) * step; py[count++] = y0 + step; }
        if ((v3 > level) !== (v0 > level)) { px[count] = x0; py[count++] = y0 + (1 - (level - v3) / (v0 - v3)) * step; }
        // Ambiguous saddles (four crossings) join in edge order; adequate at this resolution.
        for (let k = 0; k + 1 < count; k += 2) out.push(px[k], py[k], px[k + 1], py[k + 1]);
      }
    }
    return out;
  };
  const at = (name: 'L1' | 'L2' | 'L3') => effectivePotential(frame.points[name][0], frame.points[name][1], mu);
  const l1 = contour(at('L1')), lobes: number[] = [];
  const inner = (x: number, y: number) => x >= frame.points.L3[0] && x <= frame.points.L2[0] && Math.abs(y) < 0.75;
  for (let i = 0; i < l1.length; i += 4) if (inner(l1[i], l1[i + 1]) && inner(l1[i + 2], l1[i + 3])) lobes.push(l1[i], l1[i + 1], l1[i + 2], l1[i + 3]);
  return { lobes, L2: contour(at('L2')), L3: contour(at('L3')) };
}

// ---------------------------------------------------------------------------
// Gravitational acceleration at a point
// ---------------------------------------------------------------------------

export interface FieldSample {
  /** Vector sum of G M / r^2 toward each source, m/s^2 (inertial, not rotating). */
  acceleration: Vector3;
  magnitude: number;
  /** Bodies with a recorded mass and a known position that were summed. */
  sources: number;
  /** Bodies with a mass but no position, or a position but no mass (not summed). */
  missing: number;
  /** The body with the largest individual pull, or null. */
  dominantId: number | null;
}

/**
 * Newtonian acceleration from every star and planet with a recorded mass and
 * a physical position (`positionsAt(..., 'linear', 1)`). Barycentres are
 * points, not masses, and are skipped; the result is a lower bound whenever
 * `missing` > 0. Positions inside a body's radius are reported as-is.
 */
export function accelerationAt(tree: BodyTree, positions: ReadonlyMap<number, Vector3 | null>, point: Vector3, excludeId: number | null = null): FieldSample {
  let ax = 0, ay = 0, az = 0, sources = 0, missing = 0, dominantId: number | null = null, dominant = 0;
  for (const id of [...tree.nodes.keys()].sort((a, b) => a - b)) {
    const node = tree.nodes.get(id)!;
    if (node.kind === 'Barycentre' || id === excludeId) continue;
    const mass = recordedMass(node), pos = positions.get(id) ?? null;
    if (!mass && !pos) continue;
    if (!mass || !pos) { missing++; continue; }
    const dx = pos.x - point.x, dy = pos.y - point.y, dz = pos.z - point.z;
    const r2 = dx * dx + dy * dy + dz * dz;
    if (!(r2 > 0)) continue;
    const k = mass.gm / (r2 * Math.sqrt(r2));
    ax += k * dx; ay += k * dy; az += k * dz;
    if (mass.gm / r2 > dominant) { dominant = mass.gm / r2; dominantId = id; }
    sources++;
  }
  return { acceleration: { x: ax, y: ay, z: az }, magnitude: Math.hypot(ax, ay, az), sources, missing, dominantId };
}
