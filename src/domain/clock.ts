/**
 * Simulated-time helpers. Times are Unix epoch MILLISECONDS of simulated UTC;
 * warp is simulated seconds per real second (0 = paused).
 */

/** FIT ORBIT 30s: the WARP MULTIPLIER (periodSec / 30) that plays one orbit in
 * ~30 real seconds; null for a missing or non-positive period. */
export function fitPeriodToThirtySeconds(periodSec: number | null | undefined): number | null {
  if (periodSec === null || periodSec === undefined || !Number.isFinite(periodSec) || periodSec <= 0) return null;
  return periodSec / 30;
}
/** Advance simulated UTC by `realElapsedMs * warp` (both in milliseconds). */
export function advanceClock(simUtcMs: number, realElapsedMs: number, warp: number): number {
  if (!Number.isFinite(simUtcMs) || !Number.isFinite(realElapsedMs) ||
      !Number.isFinite(warp) || warp < 0) throw new RangeError('Invalid simulation time or rate');
  return simUtcMs + realElapsedMs * warp;
}
export const WARP_STEPS = [0, 1, 10, 100, 1000, 10000, 100000, 1000000];
export function formatWarp(warp: number): string {
  if (warp === 0) return 'Paused';
  if (warp >= 1000000) return (warp / 1000000).toLocaleString('en-US', { maximumFractionDigits: 2 }) + 'M×';
  return warp.toLocaleString('en-US', { maximumFractionDigits: 1 }) + '×';
}
