import type { StellarScanFacts } from './stellarScan.ts';

/** IAU 2015 nominal solar mass parameter GM_sun (m^3 s^-2) and exact c (m/s). */
export const GM_SUN = 1.3271244e20;
export const SPEED_OF_LIGHT = 299_792_458;
/** b_c / r_s = (3 sqrt 3 GM/c^2) / (2GM/c^2) for a non-rotating hole. */
export const CRITICAL_TO_SCHWARZSCHILD = 1.5 * Math.sqrt(3);
/** Weak-field deflection coefficients in units of the critical impact b_c:
 * 2 r_s / b and (15 pi / 16)(r_s / b)^2, with r_s = b_c / CRITICAL_TO_SCHWARZSCHILD. */
const WEAK_FIRST = 2 / CRITICAL_TO_SCHWARZSCHILD;
const WEAK_SECOND = (15 * Math.PI / 16) / CRITICAL_TO_SCHWARZSCHILD ** 2;
/** Bozza (2002) strong-deflection constant for Schwarzschild: log[216(7-4 sqrt3)] - pi. */
const STRONG_OFFSET = Math.log(216 * (7 - 4 * Math.sqrt(3))) - Math.PI;

export type BlackHoleLensBasis = 'schwarzschild-assumption' | 'unknown-mass-proxy';

/**
 * Display lens contract shared by the orrery and inspector. Derived radii are
 * CALCULATED from the journal StellarMass under a non-rotating Schwarzschild
 * MODEL ASSUMPTION (spin, charge and orientation are not recorded). The journal
 * `Radius` is preserved unchanged; it is never overwritten by these values.
 */
export interface BlackHoleLensModel {
  basis: BlackHoleLensBasis;
  massSolar: number | null;
  journalRadiusMetres: number | null;
  schwarzschildRadiusMetres: number | null;
  criticalImpactMetres: number | null;
  /** Display shadow radius / display body radius. 1 when the ratio is unknown. */
  shadowToDisplayRadius: number;
  lensing: boolean;
}

export function schwarzschildRadiusMetres(massSolar: number): number {
  return 2 * GM_SUN * massSolar / SPEED_OF_LIGHT ** 2;
}

export function blackHoleLensModel(facts: Pick<StellarScanFacts, 'massSolar' | 'radiusMetres'>): BlackHoleLensModel {
  const mass = facts.massSolar !== null && Number.isFinite(facts.massSolar) && facts.massSolar > 0 ? facts.massSolar : null;
  const radius = facts.radiusMetres;
  if (mass === null) {
    // No mass: no lens geometry is invented. The body is a labelled dark proxy.
    return { basis: 'unknown-mass-proxy', massSolar: null, journalRadiusMetres: radius,
      schwarzschildRadiusMetres: null, criticalImpactMetres: null, shadowToDisplayRadius: 1, lensing: false };
  }
  const rs = schwarzschildRadiusMetres(mass), critical = rs * CRITICAL_TO_SCHWARZSCHILD;
  // The shadow (critical impact radius) is drawn relative to the displayed body
  // so REAL size shows b_c when the journal radius is ~r_s. Bounded: a journal
  // radius that disagrees with the mass never produces an absurd silhouette.
  const ratio = radius !== null ? critical / radius : 1;
  return { basis: 'schwarzschild-assumption', massSolar: mass, journalRadiusMetres: radius,
    schwarzschildRadiusMetres: rs, criticalImpactMetres: critical,
    shadowToDisplayRadius: Number.isFinite(ratio) ? Math.min(4, Math.max(1, ratio)) : 1, lensing: true };
}

/**
 * Light deflection angle (radians) for impact parameter u = b / b_c > 1.
 * Max of the second-order weak-field series and the strong-deflection limit:
 * accurate far away, diverging logarithmically near the photon sphere. This
 * mirrors the GLSL in rendering/blackHoleLens.ts. NOT a full geodesic integrator.
 */
export function lensDeflection(u: number): number {
  if (!(u > 1)) return Infinity;
  const weak = WEAK_FIRST / u + WEAK_SECOND / (u * u);
  const strong = -Math.log(u - 1) + STRONG_OFFSET;
  return Math.max(weak, strong);
}

/** Einstein-ring impact parameter for a background at infinity, in the same
 * units as `shadowRadius` and `distance` (thin-lens weak-field estimate). */
export function einsteinImpact(shadowRadius: number, distance: number): number {
  if (!(shadowRadius > 0) || !(distance > 0)) return 0;
  return Math.sqrt(WEAK_FIRST * shadowRadius * distance);
}

/** Lens field radius used by the renderer: deflection is tapered to zero
 * inside this bound so the lensed background blends into the true starfield. */
export function lensExtent(shadowRadius: number, distance: number): number {
  return Math.max(10 * einsteinImpact(shadowRadius, distance), 4 * shadowRadius);
}

export const LENS_SHADER_CONSTANTS = { WEAK_FIRST, WEAK_SECOND, STRONG_OFFSET } as const;

export function formatLength(metres: number | null): string {
  if (metres === null || !Number.isFinite(metres)) return 'unknown';
  if (metres >= 1.495978707e11 * 0.01) return (metres / 1.495978707e11).toPrecision(4) + ' AU';
  if (metres >= 1e6) return (metres / 1000).toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' km';
  return (metres / 1000).toPrecision(4) + ' km';
}
