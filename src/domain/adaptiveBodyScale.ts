import { projectedRadiusPx } from './projectedBodySize.ts';

/** E2: strength is a display preference, not a physical size multiplier.
 * The five calibration anchors are radii in CSS pixels; interpolate between
 * them on a 0–100 integer slider. Moderate (25) reproduces accepted E1. */
export const DEFAULT_ADAPTIVE_STRENGTH = 50;
export const MODERATE_ADAPTIVE_STRENGTH = 25;
export const MIN_ADAPTIVE_STRENGTH = 0;
export const MAX_ADAPTIVE_STRENGTH = 100;

export interface AdaptiveScaleCalibration {
  onset: number;
  nominal: number;
  spacious: number;
}

const STRENGTH_ANCHORS: readonly AdaptiveScaleCalibration[] = [
  { onset: 12, nominal: 5, spacious: 7.5 },
  { onset: 14, nominal: 6, spacious: 9 },
  { onset: 24, nominal: 9, spacious: 15 },
  { onset: 32, nominal: 12, spacious: 20 },
  { onset: 44, nominal: 16, spacious: 28 }
];

export function normalizeAdaptiveStrength(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) &&
    value >= MIN_ADAPTIVE_STRENGTH && value <= MAX_ADAPTIVE_STRENGTH
    ? value : DEFAULT_ADAPTIVE_STRENGTH;
}

export function adaptiveScaleCalibration(strength: number): AdaptiveScaleCalibration {
  const position = normalizeAdaptiveStrength(strength) / 25;
  const index = Math.min(3, Math.floor(position));
  const fraction = position - index;
  const a = STRENGTH_ANCHORS[index], b = STRENGTH_ANCHORS[index + 1];
  return { onset: a.onset + (b.onset - a.onset) * fraction,
    nominal: a.nominal + (b.nominal - a.nominal) * fraction,
    spacious: a.spacious + (b.spacious - a.spacious) * fraction };
}

// Preserve the historical three-argument reference functions for E1 tests.
// Production explicitly supplies the current validated slider calibration.
const MODERATE_CALIBRATION = STRENGTH_ANCHORS[1];
export const MAX_ADAPTIVE_FACTOR = 4096;
export const MAX_ADAPTIVE_BODIES = 512;
const GAP_FRACTION = 0.9;

/** Equivalent centered projection at radial camera distance, independent of
 * viewing direction. p + nominal*(1-p/onset)^2 below onset; C1 with positive
 * slope at every strength because 2*nominal < onset at all calibration anchors. */
export function adaptiveRadiusFactor(radius: number, distance: number, focalPixels: number,
  calibration: AdaptiveScaleCalibration = MODERATE_CALIBRATION): number {
  if (!(distance > radius)) return 1;
  const p = projectedRadiusPx(radius, distance, focalPixels);
  if (!(p > 0 && p < calibration.onset)) return 1;
  const t = 1 - p / calibration.onset;
  return Math.min(MAX_ADAPTIVE_FACTOR, 1 + calibration.nominal * t * t / p);
}

/** Radial camera safety only: prevent adaptive growth around the observer.
 * Ordinary frustum clipping and depth occlusion belong to the renderer. */
export function adaptiveCameraLimit(extent: number, distance: number, near: number): number {
  if (!(extent > 0 && distance > 0 && near >= 0) ||
      !(Number.isFinite(extent) && Number.isFinite(distance) && Number.isFinite(near))) return 1;
  return Math.max(1, Math.min(MAX_ADAPTIVE_FACTOR,
    Math.min(distance - near, distance * 0.5) / extent));
}

export interface AdaptiveExtent {
  x: number;
  y: number;
  z: number;
  /** Baseline bounding sphere, including rendered atmosphere/rings. */
  extent: number;
  /** Requested uniform display enlargement; 1 means an obstacle only. */
  requested: number;
}

/** Simultaneous conservative clearance. Each pair shares at most 90% of
 * its additional free space proportional to requested growth. Use original
 * requests for all pairs, then take minima, so results are order-independent.
 * Existing baseline overlaps are preserved, never worsened. No position or
 * radius is mutated. Rings are conservatively bounded by their outer sphere.
 * Very large scenes fall back to baseline rather than unbounded pair work. */
export function clearanceFactors(bodies: readonly AdaptiveExtent[]): number[] {
  if (bodies.length > MAX_ADAPTIVE_BODIES) return bodies.map(() => 1);
  const valid = bodies.map(b => b.extent > 0 && Number.isFinite(b.x) && Number.isFinite(b.y) &&
    Number.isFinite(b.z) && Number.isFinite(b.extent) && Number.isFinite(b.requested));
  const requested = bodies.map((b, i) => valid[i] ? Math.max(1, Math.min(MAX_ADAPTIVE_FACTOR, b.requested, Number.MAX_VALUE / b.extent)) : 1);
  const factors = requested.slice();
  if (requested.every(f => f === 1)) return factors;
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i];
    if (!valid[i]) continue;
    for (let j = i + 1; j < bodies.length; j++) {
      if (requested[i] === 1 && requested[j] === 1) continue;
      const b = bodies[j];
      if (!valid[j]) continue;
      const growth = a.extent * (requested[i] - 1) + b.extent * (requested[j] - 1);
      if (!(growth > 0)) continue;
      const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
      const needed = a.extent + b.extent + growth / GAP_FRACTION;
      const distanceSquared = dx * dx + dy * dy + dz * dz;
      // Most pairs are distant; avoid a square root for unconstrained pairs.
      if (Number.isFinite(distanceSquared) && distanceSquared >= needed * needed) continue;
      const separation = Math.hypot(dx, dy, dz);
      if (!Number.isFinite(separation) || !Number.isFinite(growth)) {
        factors[i] = factors[j] = 1;
        continue;
      }
      const gap = Math.max(0, separation - a.extent - b.extent) * GAP_FRACTION;
      const fraction = Math.min(1, gap / growth);
      factors[i] = Math.min(factors[i], 1 + (requested[i] - 1) * fraction);
      factors[j] = Math.min(factors[j], 1 + (requested[j] - 1) * fraction);
    }
  }
  return factors;
}

/** Stronger distant assistance, same onset as nominal. At every strength
 * 1.5*spacious < onset, so p + spacious*(1-p/onset)^1.5 is monotone and C1. */
export function spaciousRadiusFactor(radius: number, distance: number, focalPixels: number,
  calibration: AdaptiveScaleCalibration = MODERATE_CALIBRATION): number {
  if (!(distance > radius)) return 1;
  const p = projectedRadiusPx(radius, distance, focalPixels);
  if (!(p > 0 && p < calibration.onset)) return 1;
  const t = 1 - p / calibration.onset;
  return Math.min(MAX_ADAPTIVE_FACTOR, 1 + calibration.spacious * t ** 1.5 / p);
}

export interface SpaciousExtent extends AdaptiveExtent {
  /** Maximum request, already limited by the radial camera safety guard. */
  maximum: number;
}

/** Preserve nominal clearance, then spend only residual original 90% world
 * gap budget. Occlusion, screen overlap and camera orientation are NOT size
 * constraints: a transit or conjunction retains ordinary depth ordering.
 * At most one extra bounded pair pass, skipped if no bonus is requested. */
export function spaciousClearanceFactors(bodies: readonly SpaciousExtent[]): number[] {
  const nominal = clearanceFactors(bodies);
  if (bodies.length > MAX_ADAPTIVE_BODIES) return nominal;
  const maxima = bodies.map((b, i) => {
    if (!(b.extent > 0 && Number.isFinite(b.extent) && Number.isFinite(b.maximum) &&
      Number.isFinite(b.requested) && Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z))) return nominal[i];
    return Math.max(nominal[i], Math.min(MAX_ADAPTIVE_FACTOR, b.maximum, Number.MAX_VALUE / b.extent));
  });
  const extras = maxima.map((m, i) => m - nominal[i]);
  if (extras.every(f => f === 0)) return nominal;
  const fractions = extras.map(() => 1);
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i];
    for (let j = i + 1; j < bodies.length; j++) {
      if (extras[i] === 0 && extras[j] === 0) continue;
      const b = bodies[j];
      const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
      const baseline = a.extent + b.extent;
      const used = a.extent * (nominal[i] - 1) + b.extent * (nominal[j] - 1);
      const growth = a.extent * extras[i] + b.extent * extras[j];
      const squared = dx * dx + dy * dy + dz * dz;
      const needed = baseline + (used + growth) / GAP_FRACTION;
      let limit = 1;
      if (!(Number.isFinite(squared) && Number.isFinite(needed) && growth > 0)) limit = 0;
      else if (squared < needed * needed) {
        const gap = Math.max(0, Math.sqrt(squared) - baseline) * GAP_FRACTION;
        limit = Math.min(1, Math.max(0, gap - used) / growth);
      }
      fractions[i] = Math.min(fractions[i], limit);
      fractions[j] = Math.min(fractions[j], limit);
    }
  }
  return nominal.map((f, i) => Math.min(maxima[i], f + extras[i] * fractions[i]));
}
