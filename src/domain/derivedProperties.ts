import { gravityOf } from './atmosphereOptics.ts';
import { interpretAtmosphere, recognisedComposition } from './atmosphericInterpretation.ts';
import { normalizeEnvironment } from './environment.ts';
import { isGasClass } from './gasGiantPhysics.ts';
import { barycentreMembers, barycentricPartner, bodyMass, recordedMass } from './gravityZones.ts';
import type { MassFact } from './gravityZones.ts';
import { EARTH_FLUX_WM2 } from './habitableZones.ts';
import { offsetAtTime } from './kepler.ts';
import { isBlackHoleStarType } from './materialCatalog.ts';
import { formatPeriod } from './periodFormat.ts';
import {
  ATOMIC_MASS, BOLTZMANN, EARTH_RADIUS, GM_JUPITER, JUPITER_RADIUS, MOON_TIDE_ON_EARTH, REFERENCE, SOLAR_RADIUS,
  SPEED_OF_LIGHT, STANDARD_GRAVITY, STEFAN_BOLTZMANN
} from './physicalConstants.ts';
import { computeSystemIllumination, systemSources } from './stellarRadiometry.ts';
import { numberField, textField } from './types.ts';
import type { BodyNode, BodyTree, Vector3 } from './types.ts';
import { whiteDwarfClass } from './whiteDwarfs.ts';

/**
 * Derived planetary and stellar properties for the Body Inspector.
 *
 * Every value is computed from RECORDED journal fields (SI units: Radius and
 * SemiMajorAxis in metres, periods in seconds, SurfacePressure in pascals,
 * MassEM in Earth masses, StellarMass in solar masses) and the documented
 * constants in `physicalConstants.ts`. Values are physical and independent of
 * LOG/EXAG display scaling. Nothing here overwrites a journal value or fills
 * in a missing one: a quantity whose inputs are missing carries an
 * `unavailableReason` naming them instead of a value.
 *
 * Provenance: `derived` follows from recorded fields alone; `assumption`
 * also depends on a stated assumption (albedo 0, heat redistribution,
 * prograde coplanar motion, exobase = surface). Time basis separates static
 * values from values at the simulated time, orbit averages and orbit extremes.
 *
 * Significant figures: 4 for values derived from recorded fields, 2–3 with
 * "≈" for assumption-dependent values.
 */

export type DerivedProvenance = 'derived' | 'assumption';
export type DerivedBasis = 'static' | 'now' | 'orbit-averaged' | 'periapsis' | 'apoapsis';
export interface DerivedInput { field: string; value: string; source: string }
export interface DerivedQuantity {
  id: string;
  label: string;
  /** SI value; null when unavailable or when the row is a classification. */
  valueSi: number | null;
  unit: string;
  display: string;
  provenance: DerivedProvenance;
  basis: DerivedBasis;
  inputs: DerivedInput[];
  formula: string;
  applicability: string;
  /** Null when the value is available; otherwise which input is missing or why it does not apply. */
  unavailableReason: string | null;
  /** Optional one-line reading of the value (what it means). */
  note?: string;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const SUPERSCRIPT: Readonly<Record<string, string>> = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
/** `digits` significant figures; scientific notation (a×10ⁿ) outside 0.001–999,999. */
export function sig(value: number, digits = 4): string {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 1e6 || abs < 1e-3) {
    const [mantissa, exponent] = value.toExponential(digits - 1).split('e');
    const m = Number(mantissa).toLocaleString('en-US', { maximumSignificantDigits: digits });
    return m + '×10' + String(Number(exponent)).split('').map(c => SUPERSCRIPT[c] ?? c).join('');
  }
  return Number(value.toPrecision(digits)).toLocaleString('en-US', { maximumSignificantDigits: digits });
}
export function speedText(ms: number, digits = 4): string {
  return Math.abs(ms) < 1000 ? sig(ms, digits) + ' m/s' : sig(ms / 1000, digits) + ' km/s';
}
/** Angles: degrees above 0.1°, arcminutes above 1′, arcseconds below. */
export function angleText(rad: number, digits = 3): string {
  const deg = rad * 180 / Math.PI;
  if (deg >= 0.1) return sig(deg, digits) + '°';
  if (deg * 60 >= 1) return sig(deg * 60, digits) + '′';
  return sig(deg * 3600, digits) + '″';
}
const positive = (value: number | null): number | null => value !== null && value > 0 && Number.isFinite(value) ? value : null;
const recordedInput = (field: string, value: string): DerivedInput => ({ field, value, source: 'recorded' });

function q(fields: Omit<DerivedQuantity, 'unavailableReason' | 'valueSi'> & { valueSi?: number | null; unavailableReason?: string | null }): DerivedQuantity {
  return { valueSi: null, unavailableReason: null, ...fields };
}
function missing(fields: Omit<DerivedQuantity, 'unavailableReason' | 'valueSi' | 'display'>, reason: string): DerivedQuantity {
  return { ...fields, valueSi: null, display: 'not calculated', unavailableReason: reason };
}
/** "MassEM and Radius" from the names whose values are missing. */
function needs(entries: ReadonlyArray<readonly [string, unknown]>): string | null {
  const absent = entries.filter(([, value]) => value === null || value === undefined).map(([name]) => name);
  if (!absent.length) return null;
  return (absent.length === 1 ? absent[0] : absent.slice(0, -1).join(', ') + ' and ' + absent[absent.length - 1]) + ' not recorded';
}

// ---------------------------------------------------------------------------
// Pure formulas (exported for tests and other modules)
// ---------------------------------------------------------------------------

export const escapeVelocity = (gm: number, radiusM: number) => Math.sqrt(2 * gm / radiusM);
export const surfaceGravity = (gm: number, radiusM: number) => gm / (radiusM * radiusM);
export const breakupPeriod = (gm: number, radiusM: number) => 2 * Math.PI * Math.sqrt(radiusM ** 3 / gm);
/** Radial tidal (stretching) acceleration across a body of radius R from mass GM at distance d. */
export const tidalAcceleration = (gm: number, radiusM: number, distanceM: number) => 2 * gm * radiusM / distanceM ** 3;
/** Full angular diameter of a sphere of radius R seen from distance d (d > R). */
export const angularDiameter = (radiusM: number, distanceM: number) => 2 * Math.asin(radiusM / distanceM);
/** Equilibrium temperature of a sphere with Bond albedo A and redistribution factor f (4 full, 2 dayside). */
export const equilibriumTemperature = (fluxWm2: number, albedo: number, f: number) => (fluxWm2 * (1 - albedo) / (f * STEFAN_BOLTZMANN)) ** 0.25;
/** The Bond albedo that makes temperature T the equilibrium temperature for flux F and factor f. */
export const impliedAlbedo = (fluxWm2: number, temperatureK: number, f: number) => 1 - f * STEFAN_BOLTZMANN * temperatureK ** 4 / fluxWm2;
/** Schwarzschild compactness u = 2GM/(Rc^2). */
export const compactness = (gm: number, radiusM: number) => 2 * gm / (radiusM * SPEED_OF_LIGHT ** 2);
/** Gravitational redshift from a static surface, z = (1 - u)^(-1/2) - 1 (u < 1). */
export const gravitationalRedshift = (u: number) => 1 / Math.sqrt(1 - u) - 1;
/** Jeans escape parameter lambda = G M m / (k T R) for a molecule of molar mass M (g/mol). */
export const jeansParameter = (gm: number, molarMassGmol: number, temperatureK: number, radiusM: number) =>
  gm * molarMassGmol * ATOMIC_MASS / (BOLTZMANN * temperatureK * radiusM);
/** Kepler speed from the recorded a and P alone: v = n a sqrt(2a/r - 1) (vis-viva with GM = n^2 a^3). */
export const keplerSpeedAt = (semiMajorAxisM: number, periodSec: number, radiusM: number) =>
  (2 * Math.PI / periodSec) * semiMajorAxisM * Math.sqrt(Math.max(0, 2 * semiMajorAxisM / radiusM - 1));

/** Jeans screening bands (thresholds on lambda = v_esc^2 / v0^2). */
export const JEANS_HELD = 36;      // v_esc >= 6 v0: retained over billions of years
export const JEANS_RAPID = 3;      // below: hydrodynamic (blow-off) regime
export function jeansBand(lambda: number): string {
  return lambda >= JEANS_HELD ? 'held for billions of years' : lambda >= JEANS_RAPID ? 'slow thermal escape' : 'rapid (hydrodynamic) escape';
}
/** Recorded SurfaceGravity vs GM/R^2: relative difference above which a check row is shown. */
export const GRAVITY_CHECK_TOLERANCE = 0.01;
/** Solar day: rotation and orbit rates closer than this fraction count as locked to the star. */
export const LOCKED_RATE_FRACTION = 1e-3;
/** Thin-shell atmosphere mass is flagged approximate above this H/R. */
export const THIN_SHELL_LIMIT = 0.05;

// ---------------------------------------------------------------------------
// Body facts
// ---------------------------------------------------------------------------

interface BodyFacts { mass: MassFact | null; radiusM: number | null; massInput: DerivedInput | null; radiusInput: DerivedInput | null }
function bodyFacts(node: BodyNode): BodyFacts {
  const mass = recordedMass(node);
  const radiusM = positive(numberField(node.scan, 'Radius'));
  const massField = node.kind === 'Star' ? 'StellarMass' : 'MassEM';
  const massValue = numberField(node.scan, massField);
  return {
    mass, radiusM,
    massInput: mass && massValue !== null ? recordedInput(massField, sig(massValue, 6) + (node.kind === 'Star' ? ' M☉' : ' M⊕')) : null,
    radiusInput: radiusM !== null ? recordedInput('Radius', sig(radiusM / 1000, 6) + ' km') : null
  };
}
const inputsOf = (...items: Array<DerivedInput | null>) => items.filter((item): item is DerivedInput => item !== null);
function isBlackHole(node: BodyNode): boolean {
  return node.kind === 'Star' && isBlackHoleStarType(textField(node.scan, 'StarType'));
}
function isCompactStar(node: BodyNode): boolean {
  const type = textField(node.scan, 'StarType');
  return node.kind === 'Star' && (type?.trim().toUpperCase() === 'N' || whiteDwarfClass(type) !== null);
}
function isGasGiant(node: BodyNode): boolean {
  return node.kind === 'Planet' && isGasClass(normalizeEnvironment(node.scan).planetClass);
}

// ---------------------------------------------------------------------------
// Static values (shown beside their inputs in Physical / Orbital)
// ---------------------------------------------------------------------------

export interface StaticDerived {
  /** Unit conversions appended to the recorded Radius / MassEM rows; null when not applicable. */
  radiusUnits: string | null;
  massUnits: string | null;
  physical: DerivedQuantity[];
  spin: DerivedQuantity[];
  orbit: DerivedQuantity[];
}

export function staticDerived(node: BodyNode): StaticDerived {
  const out: StaticDerived = { radiusUnits: null, massUnits: null, physical: [], spin: [], orbit: [] };
  if (node.kind !== 'Star' && node.kind !== 'Planet') return out;
  const blackHole = isBlackHole(node);
  const facts = bodyFacts(node);
  const { mass, radiusM } = facts;
  const massRadius = inputsOf(facts.massInput, facts.radiusInput);
  const massName = node.kind === 'Star' ? 'StellarMass' : 'MassEM';
  const lacking = needs([[massName, mass], ['Radius', radiusM]]);

  if (radiusM !== null && !blackHole) {
    out.radiusUnits = node.kind === 'Star' ? sig(radiusM / SOLAR_RADIUS) + ' R☉'
      : isGasGiant(node) ? sig(radiusM / JUPITER_RADIUS) + ' R_J' : sig(radiusM / EARTH_RADIUS) + ' R⊕';
  }
  if (mass && isGasGiant(node)) out.massUnits = sig(mass.gm / GM_JUPITER) + ' M_J';
  if (blackHole) {
    // Surface quantities are not defined for an event horizon; the orbit rows below still apply.
    out.orbit = orbitSpeeds(node);
    return out;
  }

  // Bulk density.
  const densityBase = { id: 'density', label: 'Bulk density', unit: 'kg/m³', provenance: 'derived' as const, basis: 'static' as const,
    inputs: massRadius, formula: 'ρ = M / (4/3 π R³)', applicability: 'Mean density of a sphere of the recorded mass and radius.' };
  if (mass && radiusM !== null) {
    const rho = mass.kg / (4 / 3 * Math.PI * radiusM ** 3);
    out.physical.push(q({ ...densityBase, valueSi: rho, display: sig(rho) + ' kg/m³' }));
  } else out.physical.push(missing(densityBase, lacking!));

  // Surface gravity: derived for stars; for planets the recorded SurfaceGravity is the row and a check appears only on disagreement.
  if (node.kind === 'Star') {
    const base = { id: 'surface-gravity', label: 'Surface gravity', unit: 'm/s²', provenance: 'derived' as const, basis: 'static' as const,
      inputs: massRadius, formula: 'g = GM / R²; log g in cgs units (cm/s²)', applicability: 'Newtonian gravity at the recorded radius; no rotation.' };
    if (mass && radiusM !== null) {
      const g = surfaceGravity(mass.gm, radiusM);
      out.physical.push(q({ ...base, valueSi: g, display: sig(g) + ' m/s² (' + sig(g / STANDARD_GRAVITY) + ' g) · log g ' + Math.log10(g * 100).toFixed(3) }));
    } else out.physical.push(missing(base, lacking!));
  } else if (mass && radiusM !== null) {
    const recorded = positive(numberField(node.scan, 'SurfaceGravity'));
    const g = surfaceGravity(mass.gm, radiusM);
    if (recorded !== null && Math.abs(recorded - g) / recorded > GRAVITY_CHECK_TOLERANCE) {
      out.physical.push(q({ id: 'gravity-check', label: 'Surface gravity check', unit: 'm/s²', valueSi: g, provenance: 'derived', basis: 'static',
        inputs: [...massRadius, recordedInput('SurfaceGravity', sig(recorded, 6) + ' m/s²')], formula: 'g = GM / R² compared with the recorded SurfaceGravity',
        applicability: 'Shown only when the two differ by more than ' + GRAVITY_CHECK_TOLERANCE * 100 + ' %.',
        display: 'GM/R² gives ' + sig(g) + ' m/s², ' + sig(100 * (g - recorded) / recorded, 2) + ' % from the recorded value' }));
    }
  }

  // Escape velocity.
  const escBase = { id: 'escape-velocity', label: 'Escape velocity', unit: 'm/s', provenance: 'derived' as const, basis: 'static' as const,
    inputs: massRadius, formula: 'v_esc = √(2GM / R)', applicability: 'From the surface, ignoring rotation and atmosphere.' };
  if (mass && radiusM !== null) {
    const v = escapeVelocity(mass.gm, radiusM);
    out.physical.push(q({ ...escBase, valueSi: v, display: speedText(v) + (v > 0.01 * SPEED_OF_LIGHT ? ' (' + sig(v / SPEED_OF_LIGHT, 3) + ' c)' : '') }));
  } else out.physical.push(missing(escBase, lacking!));

  // Gravitational redshift: white dwarfs and neutron stars.
  if (isCompactStar(node)) {
    const base = { id: 'redshift', label: 'Gravitational redshift', unit: '', provenance: 'derived' as const, basis: 'static' as const, inputs: massRadius,
      formula: 'u = 2GM / (Rc²); z = 1/√(1 − u) − 1; velocity equivalent cz',
      applicability: 'Light leaving the surface of a static, non-rotating star (Schwarzschild).' };
    if (mass && radiusM !== null) {
      const u = compactness(mass.gm, radiusM);
      if (u >= 1) out.physical.push(missing(base, 'Not defined: the recorded radius is inside the Schwarzschild radius (u = ' + sig(u, 3) + ')'));
      else {
        const z = gravitationalRedshift(u);
        out.physical.push(q({ ...base, valueSi: z, display: 'z = ' + sig(z) + ' (' + sig(z * SPEED_OF_LIGHT / 1000) + ' km/s)',
          note: u >= 8 / 9 ? 'Beyond the Buchdahl limit (u ≥ 8/9): no static star can be this compact.' : undefined }));
      }
    } else out.physical.push(missing(base, lacking!));
  }

  // Spin.
  const rotation = numberField(node.scan, 'RotationPeriod');
  const period = rotation !== null && rotation !== 0 && Number.isFinite(rotation) ? Math.abs(rotation) : null;
  if (rotation !== null || radiusM !== null) {
    const rotationInput = period !== null ? recordedInput('RotationPeriod', formatPeriod(rotation!) + (rotation! < 0 ? ' (retrograde)' : '')) : null;
    const eqBase = { id: 'equatorial-speed', label: 'Equatorial rotation speed', unit: 'm/s', provenance: 'derived' as const, basis: 'static' as const,
      inputs: inputsOf(facts.radiusInput, rotationInput), formula: 'v = 2πR / P_rot', applicability: 'Sidereal rotation at the equator of a sphere.' };
    if (radiusM !== null && period !== null) {
      const v = 2 * Math.PI * radiusM / period;
      out.spin.push(q({ ...eqBase, valueSi: v, display: speedText(v) + (v > 0.01 * SPEED_OF_LIGHT ? ' (' + sig(v / SPEED_OF_LIGHT, 3) + ' c)' : '') }));
    } else out.spin.push(missing(eqBase, needs([['Radius', radiusM], ['RotationPeriod', period]])!));
    const brBase = { id: 'breakup', label: 'Breakup period', unit: 's', provenance: 'derived' as const, basis: 'static' as const,
      inputs: inputsOf(facts.massInput, facts.radiusInput, rotationInput), formula: 'P_crit = 2π √(R³ / GM); spin rate P_crit / P_rot; centrifugal ÷ gravity at the equator = (P_crit / P_rot)²',
      applicability: 'Point-mass sphere (Newtonian). Rotational flattening, which lowers the true limit, is not modelled' + (node.kind === 'Star' && textField(node.scan, 'StarType')?.toUpperCase() === 'N' ? '; a neutron star\'s relativistic limit differs.' : '.') };
    if (mass && radiusM !== null && period !== null) {
      const pc = breakupPeriod(mass.gm, radiusM);
      const rate = pc / period;
      out.spin.push(q({ ...brBase, valueSi: pc, display: formatPeriod(pc) + ' · spin at ' + sig(rate * 100) + ' % of breakup rate',
        note: rate >= 1 ? 'Faster than breakup for a sphere of this mass and radius.' : 'Centrifugal ÷ gravity at the equator: ' + sig(rate * rate * 100, 3) + ' %.' }));
    } else out.spin.push(missing(brBase, needs([[massName, mass], ['Radius', radiusM], ['RotationPeriod', period]])!));
  }

  out.orbit = orbitSpeeds(node);
  return out;
}

/** Mean, periapsis and apoapsis speeds from recorded a, e and P alone (no mass), relative to the parent. */
function orbitSpeeds(node: BodyNode): DerivedQuantity[] {
  const a = positive(numberField(node.scan, 'SemiMajorAxis'));
  const p = positive(numberField(node.scan, 'OrbitalPeriod'));
  const eRaw = numberField(node.scan, 'Eccentricity');
  if (a === null && p === null) return [];
  const e = eRaw !== null && eRaw >= 0 && eRaw < 1 ? eRaw : null;
  const inputs = inputsOf(a !== null ? recordedInput('SemiMajorAxis', sig(a / 1000, 6) + ' km') : null,
    p !== null ? recordedInput('OrbitalPeriod', formatPeriod(p)) : null, e !== null ? recordedInput('Eccentricity', String(e)) : null);
  const relative = 'Relative to the parent (a body or a barycentre); valid for barycentric members because no mass is used.';
  const mean = { id: 'orbit-speed-mean', label: 'Mean orbital speed', unit: 'm/s', provenance: 'derived' as const, basis: 'static' as const, inputs,
    formula: 'n·a = 2πa / P (the speed of a circular orbit of the same size)', applicability: relative };
  const rows: DerivedQuantity[] = [];
  if (a === null || p === null) return [missing(mean, needs([['SemiMajorAxis', a], ['OrbitalPeriod', p]])!)];
  const na = 2 * Math.PI * a / p;
  rows.push(q({ ...mean, valueSi: na, display: speedText(na) }));
  const peri = { id: 'orbit-speed-periapsis', label: 'Speed at periapsis', unit: 'm/s', provenance: 'derived' as const, basis: 'periapsis' as const, inputs,
    formula: 'n·a·√((1 + e) / (1 − e))', applicability: relative };
  const apo = { id: 'orbit-speed-apoapsis', label: 'Speed at apoapsis', unit: 'm/s', provenance: 'derived' as const, basis: 'apoapsis' as const, inputs,
    formula: 'n·a·√((1 − e) / (1 + e))', applicability: relative };
  if (e === null) {
    const reason = eRaw === null ? 'Eccentricity not recorded' : 'Recorded Eccentricity outside 0 ≤ e < 1';
    rows.push(missing(peri, reason), missing(apo, reason));
  } else {
    const vp = na * Math.sqrt((1 + e) / (1 - e)), va = na * Math.sqrt((1 - e) / (1 + e));
    rows.push(q({ ...peri, valueSi: vp, display: speedText(vp) }), q({ ...apo, valueSi: va, display: speedText(va) }));
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Light and temperature
// ---------------------------------------------------------------------------

export interface FluxEstimate {
  valueWm2: number | null;
  /** exact: every star counted; lower: some light is missing, so the true value is higher. */
  bound: 'exact' | 'lower';
  method: string;
  reason: string | null;
}

/** Bolometric starlight at the simulated time from every star with recorded radius, temperature and geometry. */
export function starlightNow(tree: BodyTree, bodyId: number, utcMs: number, positions?: ReadonlyMap<number, Vector3 | null>): FluxEstimate {
  const illumination = computeSystemIllumination(tree, utcMs, bodyId, positions);
  if (illumination.status === 'unknown' || illumination.contributing === 0) {
    const allDark = illumination.contributions.length > 0 && illumination.contributions.every(c => c.status === 'black-hole');
    return allDark ? { valueWm2: 0, bound: 'exact', method: 'recorded geometry', reason: null }
      : { valueWm2: null, bound: 'exact', method: 'recorded geometry', reason: illumination.reason ?? 'No star with recorded light and geometry' };
  }
  return { valueWm2: illumination.totalBolometricWm2, bound: illumination.status === 'known' ? 'exact' : 'lower', method: 'recorded geometry',
    reason: illumination.status === 'partial' ? illumination.unavailable + ' star(s) without recorded light or geometry: more light is possible' : null };
}

/** Samples for the sampled orbit average (only computed while the menu is open). */
export const ORBIT_MEAN_SAMPLES = 240;
const ORBIT_MEAN_MAX_SPAN_SEC = 100 * 365.25 * 86_400;

/**
 * Starlight averaged over the orbit.
 * - The body orbits the system's only luminous star directly: exact,
 *   L / (4π a² √(1 − e²)) with the recorded a and e.
 * - Otherwise the physical ephemeris is sampled over the longest recorded
 *   period with phase in the body's chain (bounded), averaging every star's
 *   light; any sample with missing light makes the result a lower bound.
 * - Without phases, the parent star alone gives a lower bound.
 */
export function orbitMeanStarlight(tree: BodyTree, bodyId: number, startUtcMs: number, samples = ORBIT_MEAN_SAMPLES): FluxEstimate {
  const node = tree.nodes.get(bodyId);
  if (!node || node.kind !== 'Planet') return { valueWm2: null, bound: 'exact', method: '—', reason: 'Planets and moons only' };
  const sources = systemSources(tree);
  const others = sources.filter(s => s.kind !== 'black-hole');
  const host = node.parentId === null ? undefined : sources.find(s => s.id === node.parentId);
  const g = node.orbit.geometry;
  const analytic = host && host.kind === 'luminous' && g
    ? host.luminosityW! / (4 * Math.PI * g.semiMajorAxis ** 2 * Math.sqrt(1 - g.eccentricity ** 2)) : null;
  if (analytic !== null && others.length === 1) {
    return { valueWm2: analytic, bound: 'exact', method: 'L / (4π a² √(1 − e²)) from ' + host!.name, reason: null };
  }
  let span = 0;
  for (let id: number | null = bodyId, guard = 0; id !== null && guard < 32; guard++) {
    const n = tree.nodes.get(id);
    if (!n) break;
    const p = n.orbit.elements?.periodSec;
    if (p && p > span) span = p;
    id = n.parentId;
  }
  span = Math.min(span, ORBIT_MEAN_MAX_SPAN_SEC);
  if (span > 0) {
    let sum = 0, resolved = 0, lower = false;
    for (let i = 0; i < samples; i++) {
      const s = starlightNow(tree, bodyId, startUtcMs + span * 1000 * (i + 0.5) / samples);
      if (s.valueWm2 === null) continue;
      sum += s.valueWm2; resolved++;
      if (s.bound === 'lower') lower = true;
    }
    if (resolved === samples) {
      return { valueWm2: sum / samples, bound: lower ? 'lower' : 'exact', method: 'mean of ' + samples + ' samples over ' + formatPeriod(span),
        reason: lower ? 'Some starlight is not recorded: more light is possible' : null };
    }
  }
  if (analytic !== null) {
    return { valueWm2: analytic, bound: 'lower', method: 'parent star ' + host!.name + ' only',
      reason: (others.length - 1) + ' other star(s) not included: more light is possible' };
  }
  return { valueWm2: null, bound: 'exact', method: '—', reason: span > 0 ? 'Starlight could not be resolved along the orbit' : 'Orbit phase not recorded and the parent is not a star with recorded light' };
}

function fluxText(f: FluxEstimate): string {
  return (f.bound === 'lower' ? '≥ ' : '') + sig(f.valueWm2!) + ' W/m² (' + sig(f.valueWm2! / EARTH_FLUX_WM2, 3) + ' × Earth)';
}

/** Starlight now, orbit average, equilibrium temperature, ΔT and implied albedo for a planet or moon. */
export function lightAndTemperature(node: BodyNode, now: FluxEstimate, mean: FluxEstimate | null): DerivedQuantity[] {
  if (node.kind !== 'Planet') return [];
  const rows: DerivedQuantity[] = [];
  const nowBase = { id: 'starlight-now', label: 'Starlight now', unit: 'W/m²', provenance: 'derived' as const, basis: 'now' as const, inputs: [],
    formula: 'Σ σT⁴ (R/d)² over every star (bolometric); × Earth relative to ' + sig(EARTH_FLUX_WM2) + ' W/m²',
    applicability: 'Recorded stellar Radius and SurfaceTemperature and recorded geometry at the simulated time; illustrative positions are never used.' };
  rows.push(now.valueWm2 === null ? missing(nowBase, now.reason ?? 'unknown') : q({ ...nowBase, valueSi: now.valueWm2, display: fluxText(now), note: now.reason ?? undefined }));
  const meanBase = { id: 'starlight-mean', label: 'Starlight, orbit average', unit: 'W/m²', provenance: 'derived' as const, basis: 'orbit-averaged' as const, inputs: [],
    formula: 'L / (4π a² √(1 − e²)) for a single star; otherwise the mean over sampled positions', applicability: 'Time average over the orbit.' };
  if (!mean) return rows;
  if (mean.valueWm2 === null) { rows.push(missing(meanBase, mean.reason ?? 'unknown')); return rows; }
  rows.push(q({ ...meanBase, valueSi: mean.valueWm2, display: fluxText(mean), note: mean.method + (mean.reason ? '. ' + mean.reason : '') }));

  const T = positive(numberField(node.scan, 'SurfaceTemperature'));
  const lower = mean.bound === 'lower';
  const teqBase = { id: 'equilibrium-temperature', label: 'Equilibrium temperature', unit: 'K', provenance: 'assumption' as const, basis: 'orbit-averaged' as const,
    inputs: [], formula: 'T_eq = [⟨F⟩ (1 − A) / (f σ)]^¼ with A = 0; f = 4 (heat spread over the whole body) to f = 2 (dayside only)',
    applicability: 'A black sphere in radiative balance. Elite records no albedo, so A = 0 gives the warmest equilibrium; greenhouse warming and internal or tidal heat are not included.' };
  if (!(mean.valueWm2 > 0)) { rows.push(missing(teqBase, 'No starlight reaches this body')); return rows; }
  const t4 = equilibriumTemperature(mean.valueWm2, 0, 4), t2 = equilibriumTemperature(mean.valueWm2, 0, 2);
  rows.push(q({ ...teqBase, valueSi: t4, display: (lower ? '≥ ' : '≈ ') + sig(t4, 3) + ' – ' + sig(t2, 3) + ' K' }));
  if (T !== null) {
    const dT = T - t4;
    rows.push(q({ id: 'temperature-gap', label: 'Recorded vs equilibrium', unit: 'K', valueSi: dT, provenance: 'assumption', basis: 'orbit-averaged',
      inputs: [recordedInput('SurfaceTemperature', sig(T, 6) + ' K')], formula: 'ΔT = SurfaceTemperature − T_eq(f = 4, A = 0)',
      applicability: 'Compares Elite\'s recorded temperature with a black sphere that spreads its heat evenly.',
      display: (lower ? '≤ ' : '≈ ') + (dT >= 0 ? '+' : '−') + sig(Math.abs(dT), 3) + ' K',
      note: dT > 0 ? 'Warmer than a black sphere with full heat redistribution; possible causes include greenhouse warming and internal or tidal heat. Any real albedo would widen the gap.'
        : 'Cooler than a black sphere with full heat redistribution; a reflective surface (albedo above 0) or a cold night side can explain it.' }));
  }
  // Implied albedo: airless bodies with exact starlight only.
  const science = interpretAtmosphere(node.scan);
  const albedoBase = { id: 'implied-albedo', label: 'Implied albedo', unit: '', provenance: 'assumption' as const, basis: 'orbit-averaged' as const, inputs: [],
    formula: 'A = 1 − f σ T⁴ / ⟨F⟩ for f = 4 to f = 2',
    applicability: 'Airless bodies: the albedo that would make the recorded temperature an equilibrium temperature. It bundles the heat-spreading assumption and any internal heat, so it is not a measured albedo.' };
  if (science.eligibility === 'airless') {
    if (T === null) rows.push(missing(albedoBase, 'SurfaceTemperature not recorded'));
    else if (lower) rows.push(missing(albedoBase, 'Starlight is only a lower bound (a star\'s light or position is not recorded)'));
    else {
      const a4 = impliedAlbedo(mean.valueWm2, T, 4), a2 = impliedAlbedo(mean.valueWm2, T, 2);
      const inRange = (a: number) => a >= 0 && a <= 1;
      const note = inRange(a4) && inRange(a2) ? 'Starlight alone can explain the recorded temperature.'
        : a4 < 0 && a2 < 0 ? 'Warmer than starlight alone can make it (more heat than starlight).'
          : 'Depends on how heat spreads across the body.';
      rows.push(q({ ...albedoBase, inputs: [recordedInput('SurfaceTemperature', sig(T, 6) + ' K')], valueSi: a4,
        display: '≈ ' + sig(a4, 2) + ' to ' + sig(a2, 2), note }));
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Atmosphere
// ---------------------------------------------------------------------------

export function atmosphereQuantities(node: BodyNode): DerivedQuantity[] {
  if (node.kind !== 'Planet') return [];
  const pressure = positive(numberField(node.scan, 'SurfacePressure'));
  if (pressure === null) return [];
  const rows: DerivedQuantity[] = [];
  const T = positive(numberField(node.scan, 'SurfaceTemperature'));
  const g = gravityOf(node.scan);
  const radiusM = positive(numberField(node.scan, 'Radius'));
  const mass = recordedMass(node);
  const composition = recognisedComposition(node.scan);
  const mu = composition.meanMolarMassGmol;
  const pInput = recordedInput('SurfacePressure', sig(pressure, 6) + ' Pa');
  const gInput = g.value !== null ? { field: 'SurfaceGravity', value: sig(g.value, 6) + ' m/s²', source: g.source ?? 'recorded' } : null;
  const compositionInput = composition.gases.length ? recordedInput('AtmosphereComposition', composition.gases.map(x => x.label + ' ' + sig(x.percent, 3) + ' %').join(', ')) : null;
  const compReason = composition.gases.length === 0 ? 'AtmosphereComposition not recorded'
    : 'Recognised gases make up less than 90 % of the recorded composition';

  const muBase = { id: 'molar-mass', label: 'Mean molecular mass', unit: 'g/mol', provenance: 'derived' as const, basis: 'static' as const,
    inputs: inputsOf(compositionInput), formula: 'μ = Σ xᵢ Mᵢ over the recognised gases, normalised',
    applicability: 'Recorded percentages treated as mole fractions (the journal does not state the basis).' };
  rows.push(mu === null ? missing(muBase, compReason) : q({ ...muBase, valueSi: mu, display: sig(mu) + ' g/mol' }));

  const science = interpretAtmosphere(node.scan);
  const hBase = { id: 'scale-height', label: 'Scale height', unit: 'm', provenance: 'assumption' as const, basis: 'static' as const,
    inputs: inputsOf(T !== null ? recordedInput('SurfaceTemperature', sig(T, 6) + ' K') : null, gInput, compositionInput),
    formula: 'H = R T / (μ g)', applicability: 'Isothermal atmosphere at the recorded surface temperature.' };
  const H = science.scaleHeightM;
  rows.push(H !== null ? q({ ...hBase, valueSi: H, display: '≈ ' + sig(H / 1000, 3) + ' km' })
    : missing(hBase, mu === null ? compReason : needs([['SurfaceTemperature', T], ['SurfaceGravity', g.value], ['Radius', radiusM]]) ?? 'Outside the hydrostatic model'));

  const colBase = { id: 'column-mass', label: 'Column mass', unit: 'kg/m²', provenance: 'derived' as const, basis: 'static' as const,
    inputs: inputsOf(pInput, gInput), formula: 'σ = P / g; × Earth relative to ' + sig(REFERENCE.earthColumnKgM2) + ' kg/m²',
    applicability: 'Hydrostatic weight of the air above each square metre.' };
  if (g.value === null) rows.push(missing(colBase, 'SurfaceGravity not recorded (and MassEM or Radius missing)'));
  else {
    const col = pressure / g.value;
    rows.push(q({ ...colBase, valueSi: col, display: sig(col) + ' kg/m² (' + sig(col / REFERENCE.earthColumnKgM2, 3) + ' × Earth)' }));
    const totalBase = { id: 'atmosphere-mass', label: 'Atmosphere mass', unit: 'kg', provenance: 'derived' as const, basis: 'static' as const,
      inputs: inputsOf(pInput, gInput, radiusM !== null ? recordedInput('Radius', sig(radiusM / 1000, 6) + ' km') : null), formula: 'M_atm ≈ 4π R² P / g',
      applicability: 'Thin shell over a sphere' + (H !== null && radiusM !== null && H / radiusM > THIN_SHELL_LIMIT ? '; approximate here because the scale height exceeds 5 % of the radius.' : '.') };
    if (radiusM === null) rows.push(missing(totalBase, 'Radius not recorded'));
    else {
      const total = 4 * Math.PI * radiusM ** 2 * col;
      const earth = 4 * Math.PI * REFERENCE.earthMeanRadiusM ** 2 * REFERENCE.earthColumnKgM2;
      rows.push(q({ ...totalBase, valueSi: total, display: (H !== null && H / radiusM > THIN_SHELL_LIMIT ? '≈ ' : '') + sig(total) + ' kg (' + sig(total / earth, 3) + ' × Earth)' }));
    }
  }

  // Gas retention (Jeans parameter) per recognised gas.
  const lacking = needs([['MassEM', mass], ['Radius', radiusM], ['SurfaceTemperature', T]]);
  for (const gas of composition.gases) {
    const base = { id: 'jeans:' + gas.gas, label: gas.label + ' retention', unit: '', provenance: 'assumption' as const, basis: 'static' as const,
      inputs: inputsOf(compositionInput, T !== null ? recordedInput('SurfaceTemperature', sig(T, 6) + ' K') : null),
      formula: 'λ = G M m / (k T R) = v_esc² / v₀², v₀ = √(2kT/m); held λ ≥ ' + JEANS_HELD + ', slow ' + JEANS_RAPID + '–' + JEANS_HELD + ', rapid < ' + JEANS_RAPID,
      applicability: 'Screening only: the surface temperature and radius stand in for the exobase, which is hotter and higher, so the real λ is smaller and this screen is optimistic. Non-thermal escape is ignored. It never overrides Elite\'s recorded atmosphere.' };
    if (lacking || !mass || radiusM === null || T === null) { rows.push(missing(base, lacking ?? 'unknown')); continue; }
    const lambda = jeansParameter(mass.gm, gas.molarMassGmol, T, radiusM);
    rows.push(q({ ...base, valueSi: lambda, display: 'λ ≈ ' + sig(lambda, 3) + ' · ' + jeansBand(lambda) }));
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Tides
// ---------------------------------------------------------------------------

const distance = (a: Vector3, b: Vector3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
function tideText(a: number, g: number | null): string {
  return sig(a, 3) + ' m/s²' + (g ? ' (' + sig(a / g, 2) + ' of surface gravity, ' + sig(a / MOON_TIDE_ON_EARTH, 2) + ' × the Moon on Earth)' : '');
}

interface TideHost { id: number; name: string; mass: MassFact; periDistanceM: number | null; apoDistanceM: number | null; exclude: number[]; basis: string }
function tideHost(tree: BodyTree, node: BodyNode): TideHost | null {
  if (node.parentId === null) return null;
  const parent = tree.nodes.get(node.parentId);
  if (!parent) return null;
  const g = node.orbit.geometry;
  if (parent.kind === 'Barycentre') {
    const partnerId = barycentricPartner(tree, node.id);
    const partner = partnerId === null ? null : tree.nodes.get(partnerId) ?? null;
    if (partner) {
      const m = recordedMass(partner);
      const pg = partner.orbit.geometry;
      if (!m) return null;
      const s = g && pg ? g.semiMajorAxis + pg.semiMajorAxis : null;
      const e = g && pg ? 0.5 * (g.eccentricity + pg.eccentricity) : null;
      return { id: partner.id, name: partner.name, mass: m, periDistanceM: s !== null ? s * (1 - e!) : null, apoDistanceM: s !== null ? s * (1 + e!) : null,
        exclude: [partner.id], basis: 'barycentric partner; separation a₁ + a₂' };
    }
    const m = bodyMass(tree, parent.id);
    if (!m) return null;
    return { id: parent.id, name: parent.name, mass: m, periDistanceM: g ? g.semiMajorAxis * (1 - g.eccentricity) : null,
      apoDistanceM: g ? g.semiMajorAxis * (1 + g.eccentricity) : null, exclude: [parent.id, ...(barycentreMembers(tree, parent.id) ?? [])],
      basis: 'point mass at the barycentre (' + m.basis + ')' };
  }
  const m = recordedMass(parent);
  if (!m) return null;
  return { id: parent.id, name: parent.name, mass: m, periDistanceM: g ? g.semiMajorAxis * (1 - g.eccentricity) : null,
    apoDistanceM: g ? g.semiMajorAxis * (1 + g.eccentricity) : null, exclude: [parent.id], basis: 'parent body' };
}

/** Tidal stretching from the host (now, periapsis, apoapsis) and the two strongest other sources now. */
export function tidalQuantities(tree: BodyTree, bodyId: number, positions: ReadonlyMap<number, Vector3 | null>): DerivedQuantity[] {
  const node = tree.nodes.get(bodyId);
  if (!node || (node.kind !== 'Planet' && node.kind !== 'Star') || isBlackHole(node)) return [];
  const radiusM = positive(numberField(node.scan, 'Radius'));
  const own = recordedMass(node);
  const g = node.kind === 'Planet' ? gravityOf(node.scan).value : own && radiusM !== null ? surfaceGravity(own.gm, radiusM) : null;
  const formula = 'a = 2 G M R / d³ (difference between the pull at the near surface and at the centre, to first order)';
  const applicability = 'Point-mass source; R is this body\'s recorded radius and d the centre-to-centre distance. Tidal heating is not estimated.';
  const radiusInput = radiusM !== null ? recordedInput('Radius', sig(radiusM / 1000, 6) + ' km') : null;
  const rows: DerivedQuantity[] = [];
  const host = tideHost(tree, node);
  const here = positions.get(bodyId) ?? null;
  if (radiusM === null) {
    if (host) rows.push(missing({ id: 'tide-host', label: 'From ' + host.name, unit: 'm/s²', provenance: 'derived', basis: 'now', inputs: [], formula, applicability }, 'Radius not recorded'));
    return rows;
  }
  if (host) {
    const inputs = inputsOf(radiusInput, { field: host.name + ' mass', value: host.mass.basis, source: host.mass.source });
    const base = { id: 'tide-host', label: 'From ' + host.name + ' now', unit: 'm/s²', provenance: 'derived' as const, basis: 'now' as const, inputs, formula, applicability: applicability + ' Host: ' + host.basis + '.' };
    const hostPos = positions.get(host.id) ?? null;
    if (here && hostPos) {
      const a = tidalAcceleration(host.mass.gm, radiusM, distance(here, hostPos));
      rows.push(q({ ...base, valueSi: a, display: tideText(a, g) }));
    } else rows.push(missing(base, 'Position at the simulated time not recorded (orbit phase missing)'));
    if (host.periDistanceM !== null && host.apoDistanceM !== null && host.periDistanceM > 0) {
      const ap = tidalAcceleration(host.mass.gm, radiusM, host.periDistanceM), aa = tidalAcceleration(host.mass.gm, radiusM, host.apoDistanceM);
      rows.push(q({ id: 'tide-host-extremes', label: '  at periapsis / apoapsis', unit: 'm/s²', valueSi: ap, provenance: 'derived', basis: 'periapsis', inputs,
        formula, applicability: applicability + ' Distances a(1 ± e) from the recorded orbit.', display: sig(ap, 3) + ' / ' + sig(aa, 3) + ' m/s²' }));
    }
  }
  if (here) {
    const exclude = new Set([bodyId, ...(host?.exclude ?? [])]);
    const others: { id: number; a: number; mass: MassFact }[] = [];
    for (const other of tree.nodes.values()) {
      if (exclude.has(other.id) || other.kind === 'Barycentre') continue;
      const m = recordedMass(other);
      const p = positions.get(other.id) ?? null;
      if (!m || !p) continue;
      const d = distance(here, p);
      if (!(d > 0)) continue;
      others.push({ id: other.id, a: tidalAcceleration(m.gm, radiusM, d), mass: m });
    }
    others.sort((x, y) => y.a - x.a);
    for (const other of others.slice(0, 2)) {
      const name = tree.nodes.get(other.id)!.name;
      rows.push(q({ id: 'tide:' + other.id, label: 'From ' + name + ' now', unit: 'm/s²', valueSi: other.a, provenance: 'derived', basis: 'now',
        inputs: inputsOf(radiusInput, { field: name + ' mass', value: other.mass.basis, source: other.mass.source }), formula, applicability, display: tideText(other.a, g) }));
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Day and sky
// ---------------------------------------------------------------------------

/** Length of a day relative to the nearest star (assumes prograde, coplanar motion). */
export function solarDay(tree: BodyTree, bodyId: number): DerivedQuantity | null {
  const node = tree.nodes.get(bodyId);
  if (!node || node.kind !== 'Planet') return null;
  const base = { id: 'solar-day', label: 'Solar day', unit: 's', provenance: 'assumption' as const, basis: 'static' as const, inputs: [] as DerivedInput[],
    formula: 'P_sol = 2π / |ω_rot − ω_orb|, ω_rot = 2π / P_rot (signed), ω_orb = ±2π / P_orb of the orbit that carries the star across the sky',
    applicability: 'Relative to the nearest star. Assumes rotation and orbit are prograde and coplanar (an orbit is retrograde when its recorded inclination exceeds 90°; Elite inclinations are relative to the parent\'s reference plane).' };
  const rotation = numberField(node.scan, 'RotationPeriod');
  if (rotation === null || rotation === 0 || !Number.isFinite(rotation)) return missing(base, 'RotationPeriod not recorded');
  // Walk up to the star: a moon's sky is carried by its planet's orbit.
  let carrier: BodyNode = node, star: BodyNode | null = null;
  for (let guard = 0; guard < 32 && carrier.parentId !== null; guard++) {
    const parent = tree.nodes.get(carrier.parentId);
    if (!parent) break;
    if (parent.kind === 'Star') { star = parent; break; }
    if (parent.kind === 'Barycentre') {
      const members = barycentreMembers(tree, parent.id);
      const stellar = members?.some(id => tree.nodes.get(id)?.kind === 'Star')
        || parent.children.filter(id => tree.nodes.get(id)?.kind === 'Star').length >= 2;
      if (stellar) return missing(base, 'Two suns: this body orbits a pair of stars');
      if (positive(numberField(parent.scan, 'OrbitalPeriod')) === null) return missing(base, 'Orbits a barycentre without its own recorded orbit');
      carrier = parent;
      continue;
    }
    if (parent.kind !== 'Planet') break;
    carrier = parent;
  }
  if (!star) return missing(base, 'No star found above this body');
  const pOrb = positive(numberField(carrier.scan, 'OrbitalPeriod'));
  if (pOrb === null) return missing(base, (carrier === node ? '' : carrier.name + ': ') + 'OrbitalPeriod not recorded');
  const inclination = numberField(carrier.scan, 'OrbitalInclination');
  const sense = inclination !== null && Math.abs(inclination) > 90 ? -1 : 1;
  const wRot = 2 * Math.PI / rotation, wOrb = sense * 2 * Math.PI / pOrb;
  const inputs = [recordedInput('RotationPeriod', formatPeriod(rotation) + (rotation < 0 ? ' (retrograde)' : '')),
    recordedInput((carrier === node ? '' : carrier.name + ' ') + 'OrbitalPeriod', formatPeriod(pOrb) + (sense < 0 ? ' (retrograde)' : ''))];
  const others = systemSources(tree).filter(s => s.id !== star!.id && s.kind !== 'black-hole').length;
  const extra = others ? ' Other stars (' + others + ') rise on their own schedules.' : '';
  const delta = wRot - wOrb;
  if (Math.abs(delta) < LOCKED_RATE_FRACTION * Math.abs(wOrb)) {
    return q({ ...base, inputs, valueSi: Infinity, display: '≈ never: always faces ' + star.name, note: 'Rotation matches the orbit around ' + star.name + '.' + extra });
  }
  const p = 2 * Math.PI / Math.abs(delta);
  return q({ ...base, inputs, valueSi: p, display: '≈ ' + formatPeriod(p) + ' (' + star.name + ')',
    note: (delta < 0 ? star.name + ' rises in the west (the orbit outpaces the rotation).' : '') + extra || undefined });
}

/** Orbital speed at the simulated time from recorded a, P and phase. */
export function orbitalSpeedNow(node: BodyNode, utcMs: number): DerivedQuantity | null {
  if (node.parentId === null) return null;
  const base = { id: 'orbit-speed-now', label: 'Orbital speed now', unit: 'm/s', provenance: 'derived' as const, basis: 'now' as const, inputs: [] as DerivedInput[],
    formula: 'v = n a √(2a / r − 1), r from the recorded orbit at the simulated time',
    // Same caveat text as the other orbital speeds, so the list states it once (owner review, follow-up).
    applicability: 'Relative to the parent (a body or a barycentre); valid for barycentric members because no mass is used.' };
  const el = node.orbit.elements;
  if (!el) return node.orbit.geometry ? missing(base, 'Orbit phase not recorded') : null;
  const o = offsetAtTime(el, utcMs);
  const r = Math.hypot(o.x, o.y, o.z);
  if (!(r > 0)) return missing(base, 'Degenerate orbit position');
  const v = keplerSpeedAt(el.semiMajorAxis, el.periodSec, r);
  return q({ ...base, valueSi: v, display: speedText(v) });
}

/** Angular diameters seen from this body's centre: every star, the three largest other bodies, and the parent at periapsis/apoapsis. */
export function skyFromBody(tree: BodyTree, bodyId: number, positions: ReadonlyMap<number, Vector3 | null>): DerivedQuantity[] {
  const node = tree.nodes.get(bodyId);
  if (!node || (node.kind !== 'Planet' && node.kind !== 'Star')) return [];
  const here = positions.get(bodyId) ?? null;
  const formula = 'θ = 2 asin(R / d), seen from this body\'s centre; × the Sun seen from Earth (' + sig(REFERENCE.sunFromEarthDeg, 3) + '°)';
  const applicability = 'Recorded radii and recorded geometry at the simulated time; bodies without a recorded position are not listed, and illustrative positions are never used.';
  const rows: DerivedQuantity[] = [];
  const entry = (other: BodyNode, theta: number) => q({ id: 'sky:' + other.id, label: other.name, unit: 'rad', valueSi: theta, provenance: 'derived', basis: 'now',
    inputs: [recordedInput(other.name + ' Radius', sig(positive(numberField(other.scan, 'Radius'))! / 1000, 6) + ' km')], formula, applicability,
    display: angleText(theta) + ' (' + sig(theta * 180 / Math.PI / REFERENCE.sunFromEarthDeg, 2) + ' × Sun from Earth)' });
  if (!here) {
    rows.push(missing({ id: 'sky-now', label: 'Other bodies now', unit: 'rad', provenance: 'derived', basis: 'now', inputs: [], formula, applicability },
      'This body\'s position at the simulated time is not recorded (orbit phase missing for it or for a parent)'));
  } else {
    const stars: DerivedQuantity[] = [], bodies: DerivedQuantity[] = [];
    for (const other of tree.nodes.values()) {
      if (other.id === bodyId || (other.kind !== 'Star' && other.kind !== 'Planet') || isBlackHole(other)) continue;
      const R = positive(numberField(other.scan, 'Radius'));
      const p = positions.get(other.id) ?? null;
      if (R === null || !p) continue;
      const d = distance(here, p);
      if (!(d > R)) continue;
      (other.kind === 'Star' ? stars : bodies).push(entry(other, angularDiameter(R, d)));
    }
    stars.sort((a, b) => b.valueSi! - a.valueSi!);
    bodies.sort((a, b) => b.valueSi! - a.valueSi!);
    rows.push(...stars, ...bodies.slice(0, 3));
  }
  // Parent at the orbit extremes (direct parent with a recorded radius).
  const parent = node.parentId === null ? null : tree.nodes.get(node.parentId) ?? null;
  const g = node.orbit.geometry;
  const Rp = parent ? positive(numberField(parent.scan, 'Radius')) : null;
  if (parent && g && Rp !== null && (parent.kind === 'Star' || parent.kind === 'Planet') && !isBlackHole(parent)) {
    const dp = g.semiMajorAxis * (1 - g.eccentricity), da = g.semiMajorAxis * (1 + g.eccentricity);
    if (dp > Rp) {
      const tp = angularDiameter(Rp, dp), ta = angularDiameter(Rp, da);
      rows.push(q({ id: 'sky-parent-extremes', label: parent.name + ' at periapsis / apoapsis', unit: 'rad', valueSi: tp, provenance: 'derived', basis: 'periapsis',
        inputs: [recordedInput(parent.name + ' Radius', sig(Rp / 1000, 6) + ' km')], formula, applicability: 'Distances a(1 ± e) from the recorded orbit.',
        display: angleText(tp) + ' / ' + angleText(ta) }));
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Placement in the inspector (owner decision 2026-12-17 23:20: each value goes
// to the category it fits; only the sky needed a category of its own)
// ---------------------------------------------------------------------------

/** Atmosphere rows that belong beside Surface pressure (the rest go with the composition). */
export const ENVIRONMENT_ATMOSPHERE_IDS: ReadonlySet<string> = new Set(['scale-height', 'column-mass', 'atmosphere-mass']);

export interface TimedDerived {
  /** Environment & surface: starlight, equilibrium temperature, ΔT, implied albedo. */
  environment: DerivedQuantity[];
  /** Orbital mechanics: orbital speed now. */
  orbital: DerivedQuantity[];
  /** Sky from this body: angular diameters. */
  sky: DerivedQuantity[];
}

/**
 * Values that depend on the simulated time (and the expensive orbit
 * average), computed only for the sections the caller has open.
 * `positions` must be `positionsAt(tree, utcMs, 'linear', 1)` for the same UTC.
 */
export function timedDerived(tree: BodyTree, bodyId: number, utcMs: number, options: {
  positions: ReadonlyMap<number, Vector3 | null> | null; mean: FluxEstimate | null; environment: boolean; sky: boolean;
}): TimedDerived {
  const node = tree.nodes.get(bodyId);
  const empty: TimedDerived = { environment: [], orbital: [], sky: [] };
  if (!node || (node.kind !== 'Star' && node.kind !== 'Planet')) return empty;
  const speed = orbitalSpeedNow(node, utcMs);
  return {
    environment: options.environment && options.positions && node.kind === 'Planet'
      ? lightAndTemperature(node, starlightNow(tree, bodyId, utcMs, options.positions), options.mean) : [],
    orbital: speed ? [speed] : [],
    sky: options.sky && options.positions ? skyFromBody(tree, bodyId, options.positions) : []
  };
}

// ---------------------------------------------------------------------------
// "How these are calculated" list: say shared text once
// ---------------------------------------------------------------------------

/** One entry of a section's "How these are calculated" list, after merging rows that share text. */
export interface DerivedExplanation {
  key: string;
  labels: string[];
  assumption: boolean;
  /** One formula for every label, or one per label. */
  formulas: { label: string | null; text: string }[];
  /** One inputs text for every label, or one per label; empty when there are no inputs. */
  inputs: { label: string | null; text: string }[];
  applicability: string;
  unavailableReason: string | null;
  note: string | null;
}

const inputsText = (row: DerivedQuantity) =>
  row.inputs.map(i => i.field + ' ' + i.value + (i.source === 'recorded' ? '' : ' (' + i.source + ')')).join('; ');

/**
 * Owner review (follow-up): the list stated the same formula, inputs and caveat once per
 * row (for example the angular size of every body in Sky from this body, or the three orbital speeds).
 * Rows that differ only in their inputs share one formula and caveat; rows that differ only in their
 * formula share one inputs list and caveat. Order follows each entry's first row; nothing is dropped.
 */
export function mergeDerivedExplanations(rows: readonly DerivedQuantity[]): DerivedExplanation[] {
  type Entry = DerivedExplanation & { first: number };
  const tail = (row: DerivedQuantity) => [row.provenance === 'assumption', row.applicability, row.unavailableReason ?? '', row.note ?? ''].join('\u0001');
  // Pass 1: same formula and caveat; inputs listed per label when they differ.
  const byFormula = new Map<string, { rows: DerivedQuantity[]; first: number }>();
  rows.forEach((row, index) => {
    const key = row.formula + '\u0002' + tail(row);
    const group = byFormula.get(key);
    if (group) group.rows.push(row); else byFormula.set(key, { rows: [row], first: index });
  });
  const pass1: Entry[] = [...byFormula.entries()].map(([key, { rows: group, first }]) => {
    const texts = group.map(inputsText);
    const same = texts.every(text => text === texts[0]);
    return {
      key, first, labels: group.map(row => row.label), assumption: group[0].provenance === 'assumption',
      formulas: [{ label: null, text: group[0].formula }],
      inputs: texts[0] === '' && same ? [] : same ? [{ label: null, text: texts[0] }] : group.map((row, i) => ({ label: texts[i].startsWith(row.label) ? null : row.label, text: texts[i] || 'none' })),
      applicability: group[0].applicability, unavailableReason: group[0].unavailableReason, note: group[0].note ?? null
    };
  });
  // Pass 2: entries with one formula each and the same caveat (for example the orbital speeds):
  // one entry, formulas per label, and each distinct inputs text once with the labels that use it.
  const byCaveat = new Map<string, Entry>();
  const result: Entry[] = [];
  const labelled = (entry: Entry) => entry.inputs.length === 1 && entry.inputs[0].label === null
    ? [{ label: entry.labels.join(', '), text: entry.inputs[0].text }] : entry.inputs;
  const withoutInputs = new Set<Entry>();
  for (const entry of pass1) {
    if (entry.inputs.length === 0) withoutInputs.add(entry);
    const key = entry.formulas.length === 1 && entry.inputs.length <= 1
      ? [entry.assumption, entry.applicability, entry.unavailableReason ?? '', entry.note ?? ''].join('\u0001') : null;
    const target = key !== null ? byCaveat.get(key) : undefined;
    if (target) {
      if (target.formulas.length === 1 && target.formulas[0].label === null) target.formulas = [{ label: target.labels.join(', '), text: target.formulas[0].text }];
      target.formulas.push({ label: entry.labels.join(', '), text: entry.formulas[0].text });
      const inputs = [...labelled(target)];
      for (const item of labelled(entry)) {
        const same = inputs.find(existing => existing.text === item.text);
        if (same) same.label = same.label + ', ' + item.label; else inputs.push(item);
      }
      // One inputs text shared by every label needs no labels (not when some formula has no inputs).
      if (entry.inputs.length === 0) withoutInputs.add(target);
      target.inputs = inputs.length === 1 && !withoutInputs.has(target) ? [{ label: null, text: inputs[0].text }] : inputs;
      target.labels.push(...entry.labels);
      target.key += '+' + entry.key;
      continue;
    }
    if (key !== null) byCaveat.set(key, entry);
    result.push(entry);
  }
  return result.sort((a, b) => a.first - b.first).map(({ first: _first, ...entry }) => entry);
}
