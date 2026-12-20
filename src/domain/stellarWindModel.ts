import { activityDraw, GM_SUN, R_SUN_M } from './stellarActivityProfile.ts';
import type { StellarActivityProfile } from './stellarActivityProfile.ts';
import type { StellarFamily } from './materialCatalog.ts';

/**
 * Shared analytical outflow and
 * circumstellar-material contracts. Each recipe is ILLUSTRATIVE: no mass-loss rate, terminal
 * velocity, density, metallicity, chemistry or magnetic field is measured or inferred as a
 * fact. Velocities are order-of-magnitude scalings from RECORDED mass and radius where both
 * exist (escape velocity), else labelled class priors.
 *
 * Transport (AR-05): material at radius r was launched at the retarded time t - tau(r), with
 * tau the beta-law travel time. Rotating launch patterns (CIRs) therefore wind into spirals
 * while every parcel moves radially: the pattern rotates, the material does not corotate.
 * Density follows continuity rho ~ 1 / (r^2 v(r)) in the stationary spherical regime.
 *
 * Metallicity: an optional future input slot only (`metallicity: null`); never inferred.
 */
export const WIND_MODEL_VERSION = 'stellar-wind-1';
const KMS = 1000;
const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smoothstep = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export type WindKind = 'none' | 'hot' | 'wolf-rayet' | 'cool' | 'supergiant-intermediate';
export type DustChemistry = 'none' | 'oxygen-rich' | 'carbon' | 'mixed';

export interface WindProfile {
  kind: WindKind;
  /** Terminal and base velocity (km/s) and the beta exponent of the velocity law. */
  terminalKms: number;
  baseKms: number;
  beta: number;
  velocityBasis: 'derived' | 'illustrative';
  /** Normalized illustrative display density (0..1) and clumping. */
  density: number;
  clumping: number;
  /** Bi-stability side factor (0 = hot side, 1 = cool side; gradual over 21-25 kK). */
  bistability: number;
  /** Corotating interaction regions: count and azimuths (body frame); only with recorded rotation. */
  cirCount: number;
  cirAzimuths: readonly number[];
  /** Magnetic wind confinement (conditional): Alfven radius (R*) and magnetic obliquity. */
  confinement: { eligible: boolean; alfvenRadius: number; obliquity: number; centrifugal: boolean };
  /** Dust chemistry and condensation radius (R*) for cool winds; dust-free outcomes are valid. */
  dust: { chemistry: DustChemistry; condensationRadius: number; amount: number; detachedShell: number | null };
  /** Display outer extent (stellar radii) of the drawn wind. */
  extent: number;
  /** Future validated metallicity input slot; always null (never inferred). */
  metallicity: null;
  illustrative: true;
}

export interface DecretionDisk {
  eligible: boolean;
  reason: string;
  innerRadius: number;
  outerRadius: number;
  /** Radial density exponent and opening (H/r at the stellar surface, flaring as r^0.5). */
  densityIndex: number;
  opening: number;
  /** One-armed density-wave precession period (days), illustrative. */
  precessionDays: number;
  illustrative: true;
}

const NO_WIND: WindProfile = Object.freeze({
  kind: 'none', terminalKms: 0, baseKms: 0, beta: 1, velocityBasis: 'illustrative', density: 0, clumping: 0, bistability: 0,
  cirCount: 0, cirAzimuths: Object.freeze([]), confinement: Object.freeze({ eligible: false, alfvenRadius: 1, obliquity: 0, centrifugal: false }),
  dust: Object.freeze({ chemistry: 'none', condensationRadius: 0, amount: 0, detachedShell: null }), extent: 1, metallicity: null, illustrative: true
}) as WindProfile;

/** Surface escape velocity (km/s) from RECORDED mass and radius. */
export function escapeVelocityKms(massSolar: number, radiusSolar: number): number {
  return Math.sqrt(2 * GM_SUN * massSolar / (radiusSolar * R_SUN_M)) / KMS;
}
/** Beta-law velocity v(r) = v0 + (vinf - v0)(1 - 1/r)^beta (r in stellar radii, r >= 1). */
export function betaVelocity(r: number, v0: number, vinf: number, beta: number): number {
  return v0 + (vinf - v0) * Math.max(0, 1 - 1 / Math.max(1, r)) ** beta;
}
/**
 * Travel time (in units of R_star / vinf) from the surface to r. Exact for beta = 1 with a finite
 * base speed (v = vinf (1 - b/r), b = 1 - v0/vinf); used as the retarded-time approximation
 * for other beta (documented approximation, validated against quadrature in tests).
 */
export function betaTravelTime(r: number, v0Fraction: number): number {
  const b = 1 - clamp(v0Fraction, 1e-4, 0.999);
  const rr = Math.max(1, r);
  return (rr - 1) + b * Math.log((rr - b) / (1 - b));
}
/** Normalized continuity density rho(r) ~ 1 / (r^2 v(r)), equal to 1 at the base. */
export function continuityDensity(r: number, v0: number, vinf: number, beta: number): number {
  return v0 / (Math.max(1, r) ** 2 * betaVelocity(r, v0, vinf, beta));
}

export function windProfile(p: StellarActivityProfile): WindProfile {
  const f: StellarFamily = p.family, T = p.derived.temperatureK, id = p.identity;
  const d = (key: string) => activityDraw(id, 'wind', key);
  const M = p.derived.massSolar, R = p.derived.radiusSolar;
  const vesc = M !== null && R !== null ? escapeVelocityKms(M, R) : null;
  const rot = p.derived.rotationDays;
  const hot = f === 'O' || f === 'B' || f === 'A_BlueWhiteSuperGiant' || f === 'B_BlueWhiteSuperGiant' || f === 'F_WhiteSuperGiant';
  if (hot) {
    // B dwarfs: absent / extremely faint late-B winds through developed early-B outflows.
    const strength = f === 'O' ? 1 : f === 'B' ? smoothstep(15000, 28000, T) : f === 'F_WhiteSuperGiant' ? 0.35 : 0.75;
    if (strength < 0.02) return NO_WIND;
    // Bi-stability: gradual (21-25 kK), no imposed mass-loss jump (only the speed ratio changes).
    const bistability = 1 - smoothstep(21000, 25000, T);
    const ratio = mix(2.6, 1.3, bistability);
    const prior = f === 'O' ? 2200 : f === 'B' ? 1100 : f === 'B_BlueWhiteSuperGiant' ? 900 : f === 'A_BlueWhiteSuperGiant' ? 250 : 120;
    const terminalKms = vesc !== null ? ratio * vesc : prior;
    const beta = f === 'O' || f === 'B' ? mix(0.8, 1.05, d('beta')) : f === 'A_BlueWhiteSuperGiant' ? mix(2, 3, d('beta')) : mix(1, 2.2, d('beta'));
    const cirEligible = rot !== null && d('cir') < (f === 'O' ? 0.6 : 0.45);
    const cirCount = cirEligible ? 1 + Math.floor(d('cir-count') * 3) : 0;
    const magnetic = (f === 'O' || f === 'B') && id !== null && d('confined') < 0.07;
    const alfvenRadius = magnetic ? mix(1.6, 4.5, d('alfven')) : 1;
    // Centrifugal magnetosphere when the Kepler corotation radius lies inside R_A (needs rotation + mass + radius).
    let centrifugal = false;
    if (magnetic && rot !== null && M !== null && R !== null) {
      const omega = 2 * Math.PI / Math.abs(rot * 86400);
      const rk = Math.cbrt(GM_SUN * M / (omega * omega)) / (R * R_SUN_M);
      centrifugal = rk < alfvenRadius;
    }
    return {
      kind: f === 'F_WhiteSuperGiant' ? 'supergiant-intermediate' : 'hot', terminalKms, baseKms: 0.01 * terminalKms, beta,
      velocityBasis: vesc !== null ? 'derived' : 'illustrative', density: strength * mix(0.7, 1.3, d('density')),
      clumping: mix(0.4, 0.9, d('clumping')), bistability, cirCount,
      cirAzimuths: Array.from({ length: cirCount }, (_, i) => 2 * Math.PI * (d('cir-az' + i) + i / Math.max(1, cirCount))),
      confinement: { eligible: magnetic, alfvenRadius, obliquity: magnetic ? d('obliquity') * Math.PI / 2 : 0, centrifugal },
      dust: { chemistry: 'none', condensationRadius: 0, amount: 0, detachedShell: null },
      extent: f === 'O' ? 3.4 : f === 'B' ? 2.6 : 3.2, metallicity: null, illustrative: true
    };
  }
  if (f === 'W' || f === 'WN' || f === 'WNC' || f === 'WC' || f === 'WO') {
    const prior = { W: 1800, WN: 1600, WNC: 2000, WC: 2400, WO: 4000 }[f];
    return {
      kind: 'wolf-rayet', terminalKms: vesc !== null ? clamp(2.4 * vesc, 700, 6000) : prior, baseKms: 0.02 * prior,
      beta: mix(1, 2, d('beta')), velocityBasis: vesc !== null ? 'derived' : 'illustrative', density: mix(0.8, 1.2, d('density')),
      clumping: mix(0.5, 0.95, d('clumping')), bistability: 0,
      cirCount: rot !== null && d('cir') < 0.35 ? 1 + Math.floor(d('cir-count') * 2) : 0,
      cirAzimuths: [2 * Math.PI * d('cir-az0'), 2 * Math.PI * d('cir-az1')],
      confinement: { eligible: false, alfvenRadius: 1, obliquity: 0, centrifugal: false },
      dust: { chemistry: 'none', condensationRadius: 0, amount: 0, detachedShell: null },
      extent: 2.6, metallicity: null, illustrative: true
    };
  }
  const coolGiant = f === 'K_OrangeGiant' || f === 'M_RedGiant' || f === 'M_RedSuperGiant' || f === 'MS' || f === 'S'
    || f === 'C' || f === 'CN' || f === 'CJ' || f === 'CH' || f === 'CHd' || f === 'CS';
  if (coolGiant) {
    const carbon = f === 'C' || f === 'CN' || f === 'CJ' || f === 'CH' || f === 'CHd' || f === 'CS';
    const chemistry: DustChemistry = carbon ? (f === 'CS' ? 'mixed' : 'carbon') : f === 'S' ? 'mixed' : f === 'K_OrangeGiant' ? 'none' : 'oxygen-rich';
    // Dust only where cool enough and drawn; dust-free and weak-outflow outcomes are valid.
    const odds = f === 'K_OrangeGiant' ? 0 : f === 'CH' ? 0.15 : f === 'CHd' ? 0.25 : f === 'M_RedSuperGiant' ? 0.45 : carbon ? 0.7 : f === 'S' || f === 'MS' ? 0.35 : 0.5;
    const dusty = T < 3800 && d('dust') < odds;
    // Radiative-equilibrium condensation radius r_c = (1/2)(T*/T_c)^(5/2) R* (reference only).
    const condensationK = carbon ? 1300 : 1400;
    const rc = clamp(0.5 * (T / condensationK) ** 2.5, 1.5, 12);
    const shell = carbon && dusty && d('detached') < 0.18 ? mix(4, 6.5, d('shell-radius')) : null;
    return {
      kind: 'cool', terminalKms: mix(5, 30, d('terminal')), baseKms: 2, beta: mix(0.5, 1.5, d('beta')), velocityBasis: 'illustrative',
      density: f === 'K_OrangeGiant' ? mix(0.1, 0.3, d('density')) : mix(0.4, 1, d('density')), clumping: mix(0.5, 0.9, d('clumping')),
      bistability: 0, cirCount: 0, cirAzimuths: [], confinement: { eligible: false, alfvenRadius: 1, obliquity: 0, centrifugal: false },
      dust: { chemistry: dusty ? chemistry : 'none', condensationRadius: rc, amount: dusty ? mix(0.4, 1, d('dust-amount')) : 0, detachedShell: shell },
      extent: shell ? 7 : dusty ? 6.5 : 2.4, metallicity: null, illustrative: true
    };
  }
  return NO_WIND;
}

/** Classical Be-like decretion disk (conditional; B dwarfs, eligible rapid rotators only). */
export function decretionDisk(p: StellarActivityProfile): DecretionDisk {
  const none = (reason: string): DecretionDisk => ({ eligible: false, reason, innerRadius: 1, outerRadius: 1, densityIndex: 3, opening: 0.04, precessionDays: 0, illustrative: true });
  if (p.family !== 'B') return none('not a B dwarf');
  const w = p.derived.criticalRotation;
  if (w === null) return none('rotation, mass or radius not recorded');
  if (w < 0.6) return none('recorded rotation below the illustrative Be threshold');
  if (p.derived.temperatureK > 30000 || p.derived.temperatureK < 10500) return none('outside the illustrative Be temperature range');
  const d = (k: string) => activityDraw(p.identity, 'be-disk', k);
  // Rapid rotation alone does not make a Be star: a seeded subset only.
  if (d('exists') >= 0.45) return none('rapid rotator without an illustrative disk episode');
  return { eligible: true, reason: 'illustrative decretion disk (not a detected Be classification)', innerRadius: 1.02,
    outerRadius: mix(5, 12, d('outer')), densityIndex: mix(2.4, 3.4, d('index')), opening: mix(0.03, 0.06, d('opening')),
    precessionDays: mix(1.5, 8, d('precession')) * 365.25, illustrative: true };
}
