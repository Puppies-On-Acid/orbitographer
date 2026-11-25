import { offsetAtE, offsetAtTime } from './kepler.ts';
import { isBlackHoleStarType } from './materialCatalog.ts';
import { whiteDwarfClass } from './whiteDwarfs.ts';
import { numberField, textField } from './types.ts';
import type { BodyNode, BodyTree, OrbitalGeometry, Vector3 } from './types.ts';

/**
 * M3 Priority 5 Stage B: interacting stellar binaries — conservative,
 * read-only SCREENING of possible companion mass transfer (pure, renderer
 * independent). See docs/development/m3-binary-mass-transfer-rendering-brief.md
 * Current physics is documented by the public architecture and tests.
 *
 * Units: metres, seconds, solar masses (journal `StellarMass`), kelvin.
 * Separations come from the journal Kepler elements in PHYSICAL metres —
 * never LOG-compressed display distances, EXAG radii or the camera.
 *
 * Model (Eggleton 1983, circular and synchronised binaries):
 *   q = M_donor / M_accretor
 *   k(q) = 0.49 q^(2/3) / (0.6 q^(2/3) + ln(1 + q^(1/3)))
 *   R_L = k(q) d   (volume-equivalent Roche-lobe radius, NOT the L1 distance)
 *   f = R_donor / R_L
 * f >= 1 is only a GEOMETRIC Roche-lobe-overflow candidate, never confirmed
 * gas transfer. Eccentric pairs are screened at periastron (approximate,
 * Sepinsky et al. 2007). The 0.8 near-filling band is a UI screening value
 * inspired by one line-driven-wind model (Hirai & Mandel 2021), not a
 * general physical threshold. Nothing here changes masses, radii, orbits,
 * journals or collision forecasts; missing values are never replaced.
 */

export const SOLAR_RADIUS_M = 695_700_000;
export const ASTRONOMICAL_UNIT_M = 149_597_870_700;
/** Lower edge of the near-filling UI candidate band (screening choice). */
export const NEAR_FILLING_FILL = 0.8;
/** At or below this relative eccentricity the circular Eggleton screen is
 * applied to the mean separation (screening choice; documented). */
export const CIRCULAR_ECCENTRICITY_MAX = 0.05;
/** |P_rot| / P_orb within [1/(1+tol), 1+tol] counts as approximately synchronised. */
export const SYNCHRONIZATION_TOLERANCE = 0.25;
/** A donor more than 50 % beyond its lobe (≈3.4× the lobe volume) is far
 * outside the narrow-L1-stream regime: reported as contact/unsupported. */
export const GROSS_OVERFILL = 1.5;
/** Above this eccentricity no Roche screening is attempted. */
export const EXTREME_ECCENTRICITY = 0.9;
/** Barycentric axes must satisfy a_A M_A = a_B M_B to within this relative
 * difference (|a_A M_A - a_B M_B| / max) or the recorded masses contradict
 * the orbit: screening is then withheld (unknown, never illustrated). */
export const AXIS_MASS_TOLERANCE = 0.15;
/** Bounded scene cost: at most this many pairs are ever illustrated. */
export const MAX_ILLUSTRATED_PAIRS = 8;

export type InteractionRegime =
  | 'unknown'
  | 'detached-roche-wind-unknown'
  | 'near-filling'
  | 'wind-focused-candidate'
  | 'roche-overflow-candidate'
  | 'eccentric-periastron-candidate'
  | 'contact-or-unsupported';
export type AccretorKind = 'black-hole' | 'neutron-star' | 'white-dwarf' | 'star';
export type PairHierarchy = 'barycentric-pair' | 'direct-orbit';
export type InteractionConfidence = 'none' | 'approximate' | 'screening';

export type ReasonCode =
  | 'mass-missing' | 'radius-missing' | 'phase-unknown' | 'orbit-geometry-missing'
  | 'relative-orbit-inconsistent' | 'barycentric-axes-mass-mismatch'
  | 'compact-donor-not-modelled' | 'no-stellar-donor' | 'eccentric-approximate'
  | 'rotation-unknown' | 'asynchronous-rotation' | 'synchronized-rotation'
  | 'wind-donor-class' | 'wind-rate-unrecorded' | 'filling-band-model-specific'
  | 'photospheric-overlap' | 'both-lobes-filled' | 'gross-overfill'
  | 'extreme-eccentricity' | 'periastron-screening' | 'partial-assessment'
  | 'stellar-accretor-direct-impact';
export interface Reason { code: ReasonCode; bodyId?: number }

export interface StellarSourceFacts {
  bodyId: number;
  name: string;
  /** Exact journal `StarType`; null if unrecorded. */
  starType: string | null;
  /** Journal `StellarMass` (solar masses) when finite and > 0. */
  massSolar: number | null;
  /** Journal `Radius` (m) when finite and > 0. */
  radiusM: number | null;
  temperatureK: number | null;
  /** Spectral luminosity CLASS (e.g. "Iab"), not a power. */
  luminosityClass: string | null;
  /** |RotationPeriod| in seconds; the sign convention never matters here. */
  rotationPeriodSec: number | null;
  kind: AccretorKind;
}

export interface StellarPair {
  hierarchy: PairHierarchy;
  /** Shared barycentre (barycentric pair) or the host star (direct orbit). */
  parentId: number;
  /** Lower body id first (barycentric); host star first (direct orbit). */
  bodyIds: readonly [number, number];
}
export interface ExcludedHierarchy {
  parentId: number;
  reason: 'multiple-stellar-children' | 'star-and-subsystem' | 'mixed-subsystems';
  starIds: number[];
}

/** Recorded barycentric axes times recorded masses (m x Msun). */
export interface AxisMassCheck {
  bodyIds: readonly [number, number];
  /** a_A M_A and a_B M_B. */
  products: readonly [number, number];
  /** |a_A M_A - a_B M_B| / max(a_A M_A, a_B M_B). */
  relativeDifference: number;
  withinTolerance: boolean;
}

export interface RelativeOrbit {
  /** `mass-inconsistent`: one consistent two-body GEOMETRY, but the recorded
   * masses contradict its barycentric axes. Geometry is kept for
   * diagnostics only; no Roche screening or visual is derived from it. */
  status: 'consistent' | 'mass-inconsistent' | 'inconsistent' | 'missing';
  /** Relative (two-body) semi-major axis: a_A + a_B for a barycentric pair. */
  semiMajorAxisM: number | null;
  eccentricity: number | null;
  periastronM: number | null;
  apastronM: number | null;
  periodSec: number | null;
  /** Unit orbital angular-momentum direction in journal/scene axes. */
  normal: Vector3 | null;
  /** True when both instantaneous positions follow from journal phases. */
  phaseKnown: boolean;
  /** Barycentric pairs with both masses recorded; null otherwise. */
  axisMassCheck: AxisMassCheck | null;
  reasons: Reason[];
}

export interface DonorAssessment {
  donorId: number;
  accretorId: number;
  /** q = M_donor / M_accretor. */
  massRatio: number | null;
  /** Eggleton k(q) = R_L / d. */
  rocheFactor: number | null;
  /** Roche-lobe radius at the screening separation (m). */
  rocheLobeM: number | null;
  /** f at the mean relative separation (circular screen). */
  fillMean: number | null;
  /** f at periastron (approximate for eccentric pairs). */
  fillPeriastron: number | null;
  /** The f value the regime is based on. */
  fillScreening: number | null;
  screeningBasis: 'mean-separation' | 'periastron' | null;
  regime: InteractionRegime;
  /** Why a wind is plausible from the recorded class (no rate or speed). */
  windBasis: string | null;
  reasons: Reason[];
}

export interface StreamPath {
  /** Points in the normalised co-rotating binary frame: donor centre at the
   * origin, accretor centre at (1, 0, 0), orbital angular velocity along +z,
   * unit length = the relative separation. */
  points: Vector3[];
  /** Arc length fraction at each point (0 at the start, 1 at the end). */
  along: number[];
  end: 'stop-radius' | 'stream-periapsis' | 'time-limit';
  /** Ballistic flight time from L1 in orbital periods. */
  flightOrbits: number;
}

export interface InteractionVisualPlan {
  kind: 'rlof-stream' | 'periastron-stream' | 'focused-wind';
  donorId: number;
  accretorId: number;
  accretor: AccretorKind;
  /** mu = M_accretor / (M_donor + M_accretor). */
  accretorMassFraction: number;
  /** Inner Lagrange point distance from the donor centre / separation. */
  l1FromDonor: number;
  /** R_donor / separation at the screening separation. */
  donorRadiusFraction: number;
  /** R_accretor / separation, or null if the radius is unrecorded. */
  accretorRadiusFraction: number | null;
  /** Circularisation radius around the accretor / separation. */
  circularizationFraction: number;
  /** Schematic disk (outer radius from the accretor / separation). */
  disk: { outerFraction: number; innerFraction: number; strength: 'schematic' | 'faint' } | null;
  hotspot: 'disk-edge' | 'stellar-surface' | 'none';
  stream: StreamPath;
  donorTemperatureK: number | null;
  /** Relative orbital period (s) drives deterministic flow phase. */
  periodSec: number;
  /** Phase origin (UTC ms) for deterministic animation. */
  epochMs: number;
  /** Periastron streams brighten with the model fill f(t) (illustrative ramp). */
  episodic: boolean;
}

export interface BinaryInteractionAssessment {
  /** `${systemAddress}:${idA}-${idB}`; the address stays exact decimal text. */
  key: string;
  systemAddress: string;
  pair: StellarPair;
  sources: readonly [StellarSourceFacts, StellarSourceFacts];
  orbit: RelativeOrbit;
  orientations: DonorAssessment[];
  /** The orientation driving the pair regime (null when none assessed). */
  primary: DonorAssessment | null;
  regime: InteractionRegime;
  confidence: InteractionConfidence;
  reasons: Reason[];
  /** Present only for illustrable candidates with known phase. */
  visual: InteractionVisualPlan | null;
}

// ---------------------------------------------------------------------------
// Roche geometry
// ---------------------------------------------------------------------------

/** Eggleton (1983) volume-equivalent Roche-lobe radius / separation. Accurate
 * to ~1 % for all 0 < q < inf (circular, synchronised). */
export function eggletonRocheFactor(q: number): number {
  if (!(q > 0) || !Number.isFinite(q)) throw new RangeError('Mass ratio must be positive and finite');
  const q23 = Math.cbrt(q) ** 2;
  return 0.49 * q23 / (0.6 * q23 + Math.log1p(Math.cbrt(q)));
}

/** Inner Lagrange point (L1) for a circular synchronised binary, as the
 * fraction of the separation measured from the DONOR centre. Exact root of
 * the collinear restricted-three-body equation
 *   -(1-mu)/x^2 + mu/(1-x)^2 + (x - mu) = 0,  mu = M_a/(M_d+M_a),
 * which is strictly increasing on (0,1) and so has one root (bisection). */
export function innerLagrangeFromDonor(mu: number): number {
  if (!(mu > 0 && mu < 1)) throw new RangeError('Mass fraction must be in (0, 1)');
  let lo = 1e-12, hi = 1 - 1e-12;
  for (let i = 0; i < 200; i++) {
    const x = 0.5 * (lo + hi);
    const g = -(1 - mu) / (x * x) + mu / ((1 - x) * (1 - x)) + (x - mu);
    if (g > 0) hi = x; else lo = x;
  }
  return 0.5 * (lo + hi);
}

/** Circularisation radius around the accretor / separation: gas leaving L1
 * at rest in the rotating frame keeps h = Omega b1^2, so r_circ = b1^4/mu
 * (Frank, King & Raine: r_circ/a = (1+q)(b1/a)^4 with q = M_d/M_a). */
export function circularizationFraction(mu: number): number {
  const b1 = 1 - innerLagrangeFromDonor(mu);
  return b1 ** 4 / mu;
}

/** Schematic tidal truncation radius of a disk around the accretor /
 * separation: ~0.6/(1+q) (Paczynski 1977, 0.03 < q < 1), never beyond 80 %
 * of the accretor's own Roche lobe. Display guidance only, not a measurement. */
export function diskOuterFraction(q: number): number {
  return Math.min(0.6 / (1 + q), 0.8 * eggletonRocheFactor(1 / q));
}

/**
 * Ballistic gas path from L1 in the co-rotating frame (normalised units:
 * separation 1, G(M_d+M_a) = 1, Omega = 1). Classical Lubow & Shu (1975)
 * picture: gas leaving L1 with a small (sound-speed-like, ILLUSTRATIVE)
 * velocity falls toward the accretor and is deflected by the Coriolis force,
 * so it curves instead of running straight. RK4 integration; stops at
 * `stopRadius` from the accretor (disk rim or stellar surface), at the
 * stream's own closest approach, or after a time limit.
 */
export function rocheStreamPath(mu: number, stopRadius: number, samples = 48, startVelocity = 0.02): StreamPath {
  const xL1 = innerLagrangeFromDonor(mu);
  // State s = [x, y, vx, vy]; ds/dt = [vx, vy, a_x, a_y] with gravity of
  // both stars, centrifugal (x - mu, y) and Coriolis (2 vy, -2 vx).
  const derivative = (s: readonly number[]) => {
    const [x, y, vx, vy] = s;
    const r1 = Math.hypot(x, y), r2 = Math.hypot(x - 1, y);
    const a1 = (1 - mu) / (r1 * r1 * r1), a2 = mu / (r2 * r2 * r2);
    return [vx, vy, -a1 * x - a2 * (x - 1) + (x - mu) + 2 * vy, -a1 * y - a2 * y + y - 2 * vx];
  };
  const axpy = (s: readonly number[], k: readonly number[], h: number) => s.map((v, i) => v + h * k[i]);
  let state = [xL1 + 1e-4, 0, startVelocity, 0], t = 0;
  const xs = [xL1], ys = [0];
  let end: StreamPath['end'] = 'time-limit';
  let previous = Math.hypot(state[0] - 1, state[1]), approaching = false;
  for (let step = 0; step < 400_000 && t < 6; step++) {
    const r2 = Math.hypot(state[0] - 1, state[1]);
    if (r2 <= stopRadius) { end = 'stop-radius'; break; }
    if (approaching && r2 > previous) { end = 'stream-periapsis'; break; }
    approaching ||= r2 < previous;
    previous = r2;
    // Smaller steps resolve the steep potential near the accretor.
    const dt = 2e-4 * Math.min(1, Math.max(0.02, (r2 / 0.1) ** 1.5));
    const k1 = derivative(state), k2 = derivative(axpy(state, k1, dt / 2));
    const k3 = derivative(axpy(state, k2, dt / 2)), k4 = derivative(axpy(state, k3, dt));
    state = state.map((v, i) => v + dt / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
    t += dt;
    if (!state.every(Number.isFinite)) break;
    xs.push(state[0]); ys.push(state[1]);
  }
  // Resample uniformly by arc length.
  const lengths = [0];
  for (let i = 1; i < xs.length; i++) lengths.push(lengths[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]));
  const total = lengths[lengths.length - 1] || 1;
  const points: Vector3[] = [], along: number[] = [];
  let j = 0;
  for (let i = 0; i < samples; i++) {
    const target = total * i / (samples - 1);
    while (j < lengths.length - 2 && lengths[j + 1] < target) j++;
    const span = lengths[j + 1] - lengths[j] || 1, w = Math.min(1, Math.max(0, (target - lengths[j]) / span));
    points.push({ x: xs[j] + (xs[j + 1] - xs[j]) * w, y: ys[j] + (ys[j + 1] - ys[j]) * w, z: 0 });
    along.push(i / (samples - 1));
  }
  return { points, along, end, flightOrbits: t / (2 * Math.PI) };
}

/** Illustrative periastron brightening from the model fill f(t): a smooth
 * ramp over 0.97 <= f <= 1.03. NOT a measured onset, duration or rate. */
export function periastronEnvelope(fill: number | null): number {
  if (fill === null || !Number.isFinite(fill)) return 0;
  const t = Math.min(1, Math.max(0, (fill - 0.97) / 0.06));
  return t * t * (3 - 2 * t);
}

// ---------------------------------------------------------------------------
// Source facts and classification
// ---------------------------------------------------------------------------

export function accretorKind(starType: string | null): AccretorKind {
  if (isBlackHoleStarType(starType)) return 'black-hole';
  if (starType === 'N') return 'neutron-star';
  if (whiteDwarfClass(starType)) return 'white-dwarf';
  return 'star';
}

const positive = (value: number | null) => value !== null && value > 0 ? value : null;

export function stellarSourceFacts(node: BodyNode): StellarSourceFacts {
  const starType = textField(node.scan, 'StarType');
  const rotation = numberField(node.scan, 'RotationPeriod');
  return {
    bodyId: node.id, name: node.name, starType,
    massSolar: positive(numberField(node.scan, 'StellarMass')),
    radiusM: positive(numberField(node.scan, 'Radius')),
    temperatureK: positive(numberField(node.scan, 'SurfaceTemperature')),
    luminosityClass: textField(node.scan, 'Luminosity'),
    rotationPeriodSec: rotation !== null && rotation !== 0 ? Math.abs(rotation) : null,
    kind: accretorKind(starType)
  };
}

const WIND_CLASSES: Readonly<Record<string, string>> = {
  O: 'O star: line-driven hot-star wind',
  B: 'B star: line-driven hot-star wind',
  W: 'Wolf-Rayet: dense wind', WN: 'Wolf-Rayet: dense wind', WNC: 'Wolf-Rayet: dense wind',
  WC: 'Wolf-Rayet: dense wind', WO: 'Wolf-Rayet: dense wind',
  A_BlueWhiteSuperGiant: 'supergiant wind', B_BlueWhiteSuperGiant: 'supergiant wind',
  F_WhiteSuperGiant: 'supergiant wind', M_RedSuperGiant: 'red-supergiant slow wind',
  K_OrangeGiant: 'cool-giant slow wind', M_RedGiant: 'cool-giant slow wind',
  MS: 'AGB-type slow dusty wind', S: 'AGB-type slow dusty wind', CS: 'AGB-type slow dusty wind',
  C: 'carbon-star slow dusty wind', CN: 'carbon-star slow dusty wind', CJ: 'carbon-star slow dusty wind',
  CH: 'carbon-star slow wind', CHd: 'carbon-star slow wind'
};

/** Wind PLAUSIBILITY from the recorded class only. The journal records no
 * mass-loss rate, wind speed or density; null = no specific wind basis. */
export function windDonorBasis(starType: string | null, luminosityClass: string | null): string | null {
  if (starType && WIND_CLASSES[starType]) return WIND_CLASSES[starType];
  if (luminosityClass && /^(0|Ia|Iab|Ib|I|II)/.test(luminosityClass)) return 'luminosity class ' + luminosityClass + ': bright giant/supergiant wind';
  return null;
}

// ---------------------------------------------------------------------------
// Pair discovery (explicitly resolved hierarchy only)
// ---------------------------------------------------------------------------

/**
 * Pairs are ONLY (a) a barycentre with exactly two stellar children and no
 * child barycentre, or (b) a star directly orbiting a host star. A star
 * beside a sub-binary, three or more stars on one barycentre, and unrelated
 * stars that merely look close (LOG/EXAG) are never paired.
 */
export function findResolvedStellarPairs(tree: BodyTree): { pairs: StellarPair[]; excluded: ExcludedHierarchy[] } {
  const pairs: StellarPair[] = [], excluded: ExcludedHierarchy[] = [];
  const ids = [...tree.nodes.keys()].sort((a, b) => a - b);
  for (const id of ids) {
    const node = tree.nodes.get(id)!;
    const children = node.children.map(child => tree.nodes.get(child)).filter((c): c is BodyNode => !!c);
    const stars = children.filter(child => child.kind === 'Star').map(child => child.id).sort((a, b) => a - b);
    if (node.kind === 'Barycentre') {
      const subsystems = children.filter(child => child.kind === 'Barycentre').length;
      if (stars.length === 2 && subsystems === 0) pairs.push({ hierarchy: 'barycentric-pair', parentId: id, bodyIds: [stars[0], stars[1]] });
      else if (stars.length >= 3) excluded.push({ parentId: id, reason: 'multiple-stellar-children', starIds: stars });
      else if (stars.length === 1 && subsystems > 0) excluded.push({ parentId: id, reason: 'star-and-subsystem', starIds: stars });
      else if (stars.length === 2) excluded.push({ parentId: id, reason: 'mixed-subsystems', starIds: stars });
    } else if (node.kind === 'Star') {
      for (const star of stars) pairs.push({ hierarchy: 'direct-orbit', parentId: id, bodyIds: [id, star] });
    }
  }
  return { pairs, excluded };
}

// ---------------------------------------------------------------------------
// Relative orbit (physical metres)
// ---------------------------------------------------------------------------

const angleGap = (a: number, b: number) => { const d = Math.abs(((a - b) % 360 + 540) % 360 - 180); return d; };

function orbitNormal(geometry: OrbitalGeometry): Vector3 {
  // Direction of motion follows increasing anomaly (offsetAtTime).
  const p = offsetAtE(geometry, 0), q = offsetAtE(geometry, Math.PI / 2);
  const n = { x: p.y * q.z - p.z * q.y, y: p.z * q.x - p.x * q.z, z: p.x * q.y - p.y * q.x };
  const l = Math.hypot(n.x, n.y, n.z);
  return { x: n.x / l, y: n.y / l, z: n.z / l };
}

/**
 * The relative two-body orbit. A barycentric child's SemiMajorAxis is its
 * own orbit about the barycentre, NOT the pair separation: only when both
 * components share e, period, plane and phase with periapses 180 deg apart
 * is a_rel = a_A + a_B (and r_p = a_rel (1 - e)) used.
 */
export function relativeOrbit(tree: BodyTree, pair: StellarPair): RelativeOrbit {
  const [a, b] = pair.bodyIds.map(id => tree.nodes.get(id)!);
  const reasons: Reason[] = [];
  const missing = (r: Reason[]): RelativeOrbit => ({ status: 'missing', semiMajorAxisM: null, eccentricity: null, periastronM: null,
    apastronM: null, periodSec: null, normal: null, phaseKnown: false, axisMassCheck: null, reasons: r });
  if (pair.hierarchy === 'direct-orbit') {
    const g = b.orbit.geometry;
    if (!g) return missing([{ code: 'orbit-geometry-missing', bodyId: b.id }]);
    const phaseKnown = b.orbit.elements !== null;
    if (!phaseKnown) reasons.push({ code: 'phase-unknown', bodyId: b.id });
    return { status: 'consistent', semiMajorAxisM: g.semiMajorAxis, eccentricity: g.eccentricity,
      periastronM: g.semiMajorAxis * (1 - g.eccentricity), apastronM: g.semiMajorAxis * (1 + g.eccentricity),
      periodSec: b.orbit.elements?.periodSec ?? null, normal: orbitNormal(g), phaseKnown, axisMassCheck: null, reasons };
  }
  const ga = a.orbit.geometry, gb = b.orbit.geometry;
  if (!ga || !gb) return missing([...(!ga ? [{ code: 'orbit-geometry-missing' as const, bodyId: a.id }] : []),
    ...(!gb ? [{ code: 'orbit-geometry-missing' as const, bodyId: b.id }] : [])]);
  const ea = a.orbit.elements, eb = b.orbit.elements;
  const phaseKnown = ea !== null && eb !== null;
  if (!ea) reasons.push({ code: 'phase-unknown', bodyId: a.id });
  if (!eb) reasons.push({ code: 'phase-unknown', bodyId: b.id });
  let consistent = Math.abs(ga.eccentricity - gb.eccentricity) <= 0.02 &&
    angleGap(ga.inclinationDeg, gb.inclinationDeg) <= 1 && angleGap(ga.ascendingNodeDeg, gb.ascendingNodeDeg) <= 1;
  if (ea && eb) {
    // Convention-independent worldline test: a true two-body pair stays
    // exactly opposite through the barycentre with a constant distance
    // ratio (periapsis +180 deg with equal phase, or equal periapsis with
    // phase +180 deg on a circular orbit, both pass; anything else fails).
    consistent &&= Math.abs(ea.periodSec - eb.periodSec) <= 0.005 * Math.max(ea.periodSec, eb.periodSec);
    let ratio: number | null = null;
    for (let i = 0; consistent && i < 24; i++) {
      const t = ea.epochMs + ea.periodSec * 1000 * i / 24;
      const pa = offsetAtTime(ea, t), pb = offsetAtTime(eb, t);
      const la = Math.hypot(pa.x, pa.y, pa.z), lb = Math.hypot(pb.x, pb.y, pb.z);
      const cos = (pa.x * pb.x + pa.y * pb.y + pa.z * pb.z) / (la * lb);
      ratio ??= la / lb;
      consistent &&= cos <= -Math.cos(2 * Math.PI / 180) && Math.abs(la / lb - ratio) <= 0.02 * ratio;
    }
  } else {
    // Without both phases only the geometry can be compared: periapses
    // 180 deg apart, or (near-)circular orbits where periapsis is undefined.
    consistent &&= angleGap(ga.periapsisDeg + 180, gb.periapsisDeg) <= 1 || Math.max(ga.eccentricity, gb.eccentricity) <= 0.01;
  }
  if (!consistent) {
    return { status: 'inconsistent', semiMajorAxisM: null, eccentricity: null, periastronM: null, apastronM: null,
      periodSec: null, normal: orbitNormal(ga), phaseKnown, axisMassCheck: null, reasons: [...reasons, { code: 'relative-orbit-inconsistent' }] };
  }
  const massA = positive(numberField(a.scan, 'StellarMass')), massB = positive(numberField(b.scan, 'StellarMass'));
  let axisMassCheck: AxisMassCheck | null = null;
  if (massA !== null && massB !== null) {
    // Barycentric axes must satisfy a_A M_A = a_B M_B for the recorded masses.
    const lhs = ga.semiMajorAxis * massA, rhs = gb.semiMajorAxis * massB;
    const relativeDifference = Math.abs(lhs - rhs) / Math.max(lhs, rhs);
    axisMassCheck = { bodyIds: [a.id, b.id], products: [lhs, rhs], relativeDifference, withinTolerance: relativeDifference <= AXIS_MASS_TOLERANCE };
    if (!axisMassCheck.withinTolerance) reasons.push({ code: 'barycentric-axes-mass-mismatch' });
  }
  const aRel = ga.semiMajorAxis + gb.semiMajorAxis, e = 0.5 * (ga.eccentricity + gb.eccentricity);
  return { status: axisMassCheck && !axisMassCheck.withinTolerance ? 'mass-inconsistent' : 'consistent', semiMajorAxisM: aRel, eccentricity: e, periastronM: aRel * (1 - e), apastronM: aRel * (1 + e),
    periodSec: ea && eb ? 0.5 * (ea.periodSec + eb.periodSec) : ea?.periodSec ?? eb?.periodSec ?? null,
    normal: orbitNormal(ga), phaseKnown, axisMassCheck, reasons };
}

/** Physical vector from body A to body B (m) at one UTC, or null when a
 * phase is unknown. Independent of LOG/EXAG display and the camera. */
export function relativeVectorAt(tree: BodyTree, pair: StellarPair, utcMs: number): Vector3 | null {
  const [a, b] = pair.bodyIds.map(id => tree.nodes.get(id)!);
  if (!Number.isFinite(utcMs)) return null;
  if (pair.hierarchy === 'direct-orbit') return b.orbit.elements ? offsetAtTime(b.orbit.elements, utcMs) : null;
  if (!a.orbit.elements || !b.orbit.elements) return null;
  const pa = offsetAtTime(a.orbit.elements, utcMs), pb = offsetAtTime(b.orbit.elements, utcMs);
  return { x: pb.x - pa.x, y: pb.y - pa.y, z: pb.z - pa.z };
}

// ---------------------------------------------------------------------------
// Assessment
// ---------------------------------------------------------------------------

const SIGNIFICANCE: Readonly<Record<InteractionRegime, number>> = {
  'unknown': 0, 'detached-roche-wind-unknown': 1, 'near-filling': 2, 'wind-focused-candidate': 3,
  'eccentric-periastron-candidate': 4, 'roche-overflow-candidate': 5, 'contact-or-unsupported': 6
};

function assessDonor(donor: StellarSourceFacts, accretor: StellarSourceFacts, orbit: RelativeOrbit): DonorAssessment {
  const reasons: Reason[] = [];
  const base = { donorId: donor.bodyId, accretorId: accretor.bodyId, massRatio: null, rocheFactor: null, rocheLobeM: null,
    fillMean: null, fillPeriastron: null, fillScreening: null, screeningBasis: null, windBasis: null } as const;
  if (donor.kind !== 'star') return { ...base, regime: 'unknown', reasons: [{ code: 'compact-donor-not-modelled', bodyId: donor.bodyId }] };
  const windBasis = windDonorBasis(donor.starType, donor.luminosityClass);
  if (donor.massSolar === null) reasons.push({ code: 'mass-missing', bodyId: donor.bodyId });
  if (accretor.massSolar === null) reasons.push({ code: 'mass-missing', bodyId: accretor.bodyId });
  if (donor.radiusM === null) reasons.push({ code: 'radius-missing', bodyId: donor.bodyId });
  // Masses that contradict the barycentric axes make q (and so R_L) untrustworthy.
  if (orbit.status === 'mass-inconsistent') reasons.push({ code: 'barycentric-axes-mass-mismatch' });
  if (reasons.length || orbit.status !== 'consistent' || orbit.semiMajorAxisM === null || orbit.eccentricity === null) {
    return { ...base, windBasis, regime: 'unknown', reasons };
  }
  const q = donor.massSolar! / accretor.massSolar!;
  const k = eggletonRocheFactor(q);
  const fillMean = donor.radiusM! / (k * orbit.semiMajorAxisM);
  const fillPeriastron = donor.radiusM! / (k * orbit.periastronM!);
  const eccentric = orbit.eccentricity > CIRCULAR_ECCENTRICITY_MAX;
  const fill = eccentric ? fillPeriastron : fillMean;
  const separation = eccentric ? orbit.periastronM! : orbit.semiMajorAxisM;
  if (eccentric) reasons.push({ code: 'periastron-screening' }, { code: 'eccentric-approximate' });
  if (donor.rotationPeriodSec === null || orbit.periodSec === null) reasons.push({ code: 'rotation-unknown', bodyId: donor.bodyId });
  else {
    const ratio = donor.rotationPeriodSec / orbit.periodSec;
    reasons.push(ratio <= 1 + SYNCHRONIZATION_TOLERANCE && ratio >= 1 / (1 + SYNCHRONIZATION_TOLERANCE)
      ? { code: 'synchronized-rotation', bodyId: donor.bodyId } : { code: 'asynchronous-rotation', bodyId: donor.bodyId });
  }
  let regime: InteractionRegime;
  if (fill >= 1) regime = eccentric ? 'eccentric-periastron-candidate' : 'roche-overflow-candidate';
  else if (fill >= NEAR_FILLING_FILL) regime = windBasis ? 'wind-focused-candidate' : 'near-filling';
  else regime = 'detached-roche-wind-unknown';
  if (windBasis) reasons.push({ code: 'wind-donor-class', bodyId: donor.bodyId }, { code: 'wind-rate-unrecorded', bodyId: donor.bodyId });
  if (regime === 'wind-focused-candidate' || regime === 'near-filling') reasons.push({ code: 'filling-band-model-specific' });
  return { donorId: donor.bodyId, accretorId: accretor.bodyId, massRatio: q, rocheFactor: k, rocheLobeM: k * separation,
    fillMean, fillPeriastron, fillScreening: fill, screeningBasis: eccentric ? 'periastron' : 'mean-separation',
    regime, windBasis, reasons };
}

/** Static (UTC-independent) screening of one resolved pair. The regime uses
 * the mean relative separation (circular) or periastron (eccentric), so it
 * never flickers as time runs; instantaneous values are diagnostics only. */
export function assessBinaryPair(tree: BodyTree, pair: StellarPair): BinaryInteractionAssessment {
  const [na, nb] = pair.bodyIds.map(id => tree.nodes.get(id)!);
  const sources = [stellarSourceFacts(na), stellarSourceFacts(nb)] as const;
  const orbit = relativeOrbit(tree, pair);
  const orientations = [assessDonor(sources[0], sources[1], orbit), assessDonor(sources[1], sources[0], orbit)];
  const reasons: Reason[] = [...orbit.reasons];
  const key = tree.address + ':' + pair.bodyIds[0] + '-' + pair.bodyIds[1];
  const eligible = orientations.filter(o => !o.reasons.some(r => r.code === 'compact-donor-not-modelled'));
  let regime: InteractionRegime = 'unknown';
  let primary: DonorAssessment | null = null;
  const result = (r: InteractionRegime, p: DonorAssessment | null, confidence: InteractionConfidence, visual: InteractionVisualPlan | null = null): BinaryInteractionAssessment =>
    ({ key, systemAddress: tree.address, pair, sources, orbit, orientations, primary: p, regime: r, confidence, reasons, visual });
  // Data integrity first: recorded masses contradicting the orbit withhold
  // ALL screening (no contact, candidate or visual is derived).
  if (orbit.status === 'mass-inconsistent') return result('unknown', null, 'none');
  if (eligible.length === 0) {
    reasons.push({ code: 'no-stellar-donor' });
    return result('contact-or-unsupported', null, 'none');
  }
  if (orbit.eccentricity !== null && orbit.eccentricity > EXTREME_ECCENTRICITY) {
    reasons.push({ code: 'extreme-eccentricity' });
    return result('contact-or-unsupported', null, 'none');
  }
  // Contact / overlap / gross overfill: no narrow-stream model applies.
  const [ra, rb] = [sources[0].radiusM, sources[1].radiusM];
  if (ra !== null && rb !== null && orbit.periastronM !== null && orbit.periastronM <= ra + rb) reasons.push({ code: 'photospheric-overlap' });
  const filled = eligible.filter(o => o.fillScreening !== null && o.fillScreening >= 1);
  if (filled.length >= 2) reasons.push({ code: 'both-lobes-filled' });
  if (eligible.some(o => o.fillScreening !== null && o.fillScreening >= GROSS_OVERFILL)) reasons.push({ code: 'gross-overfill' });
  if (reasons.some(r => r.code === 'photospheric-overlap' || r.code === 'both-lobes-filled' || r.code === 'gross-overfill')) {
    primary = [...eligible].sort((x, y) => (y.fillScreening ?? 0) - (x.fillScreening ?? 0))[0];
    return result('contact-or-unsupported', primary, 'none');
  }
  for (const o of eligible) {
    if (!primary || SIGNIFICANCE[o.regime] > SIGNIFICANCE[primary.regime] ||
        (o.regime === primary.regime && (o.fillScreening ?? 0) > (primary.fillScreening ?? 0))) primary = o;
  }
  regime = primary!.regime;
  // A partially assessed pair is not called detached: the unassessed donor
  // could be the one filling its lobe.
  if (regime !== 'unknown' && SIGNIFICANCE[regime] < SIGNIFICANCE['near-filling'] && eligible.some(o => o.regime === 'unknown')) {
    reasons.push({ code: 'partial-assessment' });
    regime = 'unknown';
  }
  for (const o of eligible) for (const r of o.reasons) if (r.code === 'mass-missing' || r.code === 'radius-missing') reasons.push(r);
  if (regime === 'unknown') return result('unknown', primary, 'none');
  const approximate = primary!.reasons.some(r => r.code === 'eccentric-approximate' || r.code === 'asynchronous-rotation' || r.code === 'rotation-unknown');
  const confidence: InteractionConfidence = approximate ? 'approximate' : 'screening';
  return result(regime, primary, confidence, visualPlan(primary!, sources, orbit, tree, pair));
}

function visualPlan(primary: DonorAssessment, sources: readonly [StellarSourceFacts, StellarSourceFacts], orbit: RelativeOrbit,
  tree: BodyTree, pair: StellarPair): InteractionVisualPlan | null {
  const kind = primary.regime === 'roche-overflow-candidate' ? 'rlof-stream'
    : primary.regime === 'eccentric-periastron-candidate' ? 'periastron-stream'
    : primary.regime === 'wind-focused-candidate' ? 'focused-wind' : null;
  // No phase: positions unknown, so never a phase-synchronised visual.
  if (!kind || !orbit.phaseKnown || orbit.periodSec === null || orbit.semiMajorAxisM === null) return null;
  const donor = sources.find(s => s.bodyId === primary.donorId)!, accretor = sources.find(s => s.bodyId === primary.accretorId)!;
  const q = primary.massRatio!, mu = 1 / (1 + q);
  const separation = kind === 'periastron-stream' ? orbit.periastronM! : orbit.semiMajorAxisM;
  const compact = accretor.kind !== 'star';
  // Wind capture onto an ordinary star is not illustrated with a disk.
  const outer = diskOuterFraction(q);
  const accretorRadiusFraction = accretor.radiusM !== null ? accretor.radiusM / separation : null;
  const disk = compact ? { outerFraction: outer, innerFraction: accretorRadiusFraction ?? 0, strength: kind === 'focused-wind' ? 'faint' as const : 'schematic' as const } : null;
  const stop = compact ? outer : accretorRadiusFraction ?? 0;
  // M5 Package C: 192 arc-length samples of the SAME integration (was 64) so
  // the display spline does not concentrate curvature at sparse knots.
  const stream = rocheStreamPath(mu, stop, 192);
  const hotspot = compact ? (kind === 'focused-wind' ? 'none' : 'disk-edge')
    : stream.end === 'stop-radius' ? 'stellar-surface' : 'none';
  const anchor = tree.nodes.get(pair.bodyIds[1])?.orbit.elements ?? tree.nodes.get(pair.bodyIds[0])?.orbit.elements;
  return {
    kind, donorId: donor.bodyId, accretorId: accretor.bodyId, accretor: accretor.kind, accretorMassFraction: mu,
    l1FromDonor: innerLagrangeFromDonor(mu), donorRadiusFraction: donor.radiusM! / separation, accretorRadiusFraction,
    circularizationFraction: circularizationFraction(mu), disk, hotspot, stream,
    donorTemperatureK: donor.temperatureK, periodSec: orbit.periodSec, epochMs: anchor?.epochMs ?? 0,
    episodic: kind === 'periastron-stream'
  };
}

export interface SystemInteractionScreen {
  address: string;
  assessments: BinaryInteractionAssessment[];
  excluded: ExcludedHierarchy[];
  /** Illustrable plans, most significant first, capped at MAX_ILLUSTRATED_PAIRS. */
  illustrated: BinaryInteractionAssessment[];
}

/** Screen every resolved stellar pair in a system (pure; does not mutate the tree). */
export function screenSystemInteractions(tree: BodyTree): SystemInteractionScreen {
  const { pairs, excluded } = findResolvedStellarPairs(tree);
  const assessments = pairs.map(pair => assessBinaryPair(tree, pair));
  const illustrated = assessments.filter(a => a.visual)
    .sort((x, y) => SIGNIFICANCE[y.regime] - SIGNIFICANCE[x.regime] || (y.primary?.fillScreening ?? 0) - (x.primary?.fillScreening ?? 0))
    .slice(0, MAX_ILLUSTRATED_PAIRS);
  return { address: tree.address, assessments, excluded, illustrated };
}

export interface InstantaneousInteraction {
  utcMs: number;
  separationM: number | null;
  /** Model fill of the primary donor at the instantaneous separation
   * (Eggleton with instantaneous d: NOT rigorous for eccentric orbits). */
  fillNow: number | null;
  rocheLobeNowM: number | null;
}

export function instantaneousInteraction(tree: BodyTree, assessment: BinaryInteractionAssessment, utcMs: number): InstantaneousInteraction {
  const v = assessment.orbit.phaseKnown ? relativeVectorAt(tree, assessment.pair, utcMs) : null;
  const separationM = v ? Math.hypot(v.x, v.y, v.z) : null;
  const p = assessment.primary;
  const donor = p ? assessment.sources.find(s => s.bodyId === p.donorId) : null;
  const lobe = p?.rocheFactor != null && separationM ? p.rocheFactor * separationM : null;
  return { utcMs, separationM, rocheLobeNowM: lobe, fillNow: lobe && donor?.radiusM ? donor.radiusM / lobe : null };
}

/** Assessments involving one body (inspector). */
export function interactionsForBody(screen: SystemInteractionScreen, bodyId: number): BinaryInteractionAssessment[] {
  return screen.assessments.filter(a => a.pair.bodyIds.includes(bodyId));
}

// ---------------------------------------------------------------------------
// Inspector wording
// ---------------------------------------------------------------------------

export const REGIME_LABEL: Readonly<Record<InteractionRegime, string>> = {
  'unknown': 'Unknown — cannot assess',
  'detached-roche-wind-unknown': 'Detached by Roche criterion; wind transfer unknown',
  'near-filling': 'Near filling (model band 0.8–1)',
  'wind-focused-candidate': 'Focused-wind candidate',
  'roche-overflow-candidate': 'Geometric Roche-overflow candidate',
  'eccentric-periastron-candidate': 'Approximate periastron-interaction candidate',
  'contact-or-unsupported': 'Contact or unsupported model'
};

export const REASON_TEXT: Readonly<Record<ReasonCode, string>> = {
  'mass-missing': 'StellarMass not recorded',
  'radius-missing': 'Radius not recorded',
  'phase-unknown': 'orbital phase unknown — no instantaneous position',
  'orbit-geometry-missing': 'orbital geometry not recorded',
  'relative-orbit-inconsistent': 'component orbits do not form one consistent two-body orbit',
  'barycentric-axes-mass-mismatch': 'barycentric axes disagree with the recorded masses by >15 % (a_A·M_A ≠ a_B·M_B): screening withheld',
  'compact-donor-not-modelled': 'compact object is not treated as a donor',
  'no-stellar-donor': 'no non-compact donor: nothing to transfer (quiet)',
  'eccentric-approximate': 'eccentric orbit: Eggleton is approximate here',
  'rotation-unknown': 'rotation period unknown: synchronisation unverified',
  'asynchronous-rotation': 'rotation not synchronised with the orbit (approximate)',
  'synchronized-rotation': 'rotation approximately synchronised',
  'wind-donor-class': 'recorded class suggests a wind',
  'wind-rate-unrecorded': 'wind rate, speed and density are not recorded',
  'filling-band-model-specific': '0.8 band follows one wind model; not a general threshold',
  'photospheric-overlap': 'photospheres overlap at periastron',
  'both-lobes-filled': 'both stars fill their lobes',
  'gross-overfill': 'donor exceeds its lobe by more than 50 %',
  'extreme-eccentricity': 'eccentricity too extreme for Roche screening',
  'periastron-screening': 'screened at periastron r_p = a(1 − e)',
  'partial-assessment': 'one donor direction could not be assessed',
  'stellar-accretor-direct-impact': 'ordinary-star accretor: direct-impact stream, no disk'
};
