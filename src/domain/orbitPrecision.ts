import type { OrbitalGeometry } from './types.ts';

/**
 * For equally spaced eccentric anomalies, the unprojected ellipse's maximum
 * deviation from each straight chord is bounded by:
 *     a * (1 - cos(pi / segmentCount)).
 * This is an absolute metre-space bound, before LOG/REAL projection.
 */
export function orbitChordErrorBoundMetres(semiMajorAxis: number, segments: number): number {
  if (!Number.isFinite(semiMajorAxis) || semiMajorAxis <= 0 ||
      !Number.isSafeInteger(segments) || segments < 3) {
    throw new RangeError('Invalid orbit size or segment count');
  }
  return semiMajorAxis * (1 - Math.cos(Math.PI / segments));
}

/**
 * Normal orbit paths are far more faithful than the old fixed 192-segment
 * polygon; the selected path gets fine physical-scale detail.
 *
 * This changes line tessellation only, NEVER orbital positions/epochs or
 * gravitational/encounter calculations. Caps bound WebGL memory and cost;
 * actual error may exceed the target for very large orbits.
 */
export function orbitPathSegments(
  geometry: OrbitalGeometry,
  bodyRadiusMetres: number | null,
  detailed: boolean
): number {
  const a = geometry.semiMajorAxis;
  if (!Number.isFinite(a) || a <= 0 ||
      !Number.isFinite(geometry.eccentricity) ||
      geometry.eccentricity < 0 || geometry.eccentricity >= 1) {
    throw new RangeError('Invalid orbital geometry');
  }
  const minSegments = detailed ? 512 : 256;
  const maxSegments = detailed ? 4096 : 2048;
  const knownRadius = bodyRadiusMetres !== null &&
    Number.isFinite(bodyRadiusMetres) && bodyRadiusMetres > 0
    ? bodyRadiusMetres : null;
  const toleranceMetres = detailed
    ? knownRadius === null ? a * 0.00002 :
      Math.max(25, Math.min(100, knownRadius * 0.0002))
    : knownRadius === null ? a * 0.00002 :
      Math.max(1000, knownRadius * 0.004);
  const requested = Math.ceil(Math.PI * Math.sqrt(a / (2 * toleranceMetres)));
  let samples = minSegments;
  while (samples < requested && samples < maxSegments) samples *= 2;
  return Math.min(samples, maxSegments);
}
