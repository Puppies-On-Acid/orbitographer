/**
 * Certified upper bound on how far a relative 3D position's scalar
 * separation can move from its nearer interval endpoint.
 *
 * The endpoint displacement / duration is mean relative vector velocity.
 * If the norm of relative acceleration never exceeds A, instantaneous
 * velocity differs from that mean by at most A*duration/2.
 *
 * The norm of the separation derivative is bounded by vector speed; use
 * whichever is tighter: this local estimate or the global Kepler rate bound.
 * A small metre-scale roundoff allowance prevents floating-point geometry
 * from rejecting a contact on a mathematical boundary.
 */
export interface RelativeSample {
  x: number;
  y: number;
  z: number;
  distanceM: number;
}

export function conservativeSeparationChangeBoundM(
  left: RelativeSample,
  right: RelativeSample,
  intervalSeconds: number,
  globalDistanceRateMps: number,
  maxRelativeAccelerationMps2: number
): number {
  if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0 ||
      !Number.isFinite(globalDistanceRateMps) || globalDistanceRateMps < 0 ||
      !Number.isFinite(maxRelativeAccelerationMps2) ||
      maxRelativeAccelerationMps2 < 0 ||
      ![left.x, left.y, left.z, right.x, right.y, right.z,
        left.distanceM, right.distanceM].every(Number.isFinite)) {
    return Number.POSITIVE_INFINITY;
  }
  const velocityMean = Math.hypot(
    right.x - left.x, right.y - left.y, right.z - left.z
  ) / intervalSeconds;
  const localRateBound = velocityMean +
    maxRelativeAccelerationMps2 * intervalSeconds / 2;
  const rateBound = Math.min(globalDistanceRateMps, localRateBound);
  // Any time is at most half an interval from one of its endpoints.
  const epsilonM = Math.max(0.001,
    Math.max(left.distanceM, right.distanceM) * 1e-11);
  return rateBound * intervalSeconds / 2 + epsilonM;
}
