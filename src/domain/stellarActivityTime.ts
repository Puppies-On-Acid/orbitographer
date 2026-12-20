import { MAX_SIMULATION_UTC_MS, MIN_SIMULATION_UTC_MS, isSupportedSimulationTime } from './eliteTime.ts';

/**
 * Simulation-UTC time helpers for illustrative stellar activity.
 *
 * Simulation UTC is the ONLY clock. Nothing here reads wall time, frame counters or
 * accumulated history: every value is a pure function of an absolute UTC instant, so pause
 * freezes, and seek / reverse / Reset to Now reconstruct the same state analytically.
 *
 * Precision. Supported UTC instants are below 2^52 ms, so `utcMs - ACTIVITY_EPOCH_MS` is
 * exact for integer milliseconds and the IEEE remainder (`%`) is exact, which makes the
 * reduced phase continuous and deterministic over the whole extended calendar (years
 * -1286 .. 98713 UTC). Phases are reduced here in float64 BEFORE they become float32 GPU
 * uniforms; the GPU only ever sees values in [0, 2 pi) or bounded local seconds.
 */
export const ACTIVITY_EPOCH_MS = Date.UTC(2014, 11, 16);
export const TAU = 2 * Math.PI;
/** Nominal frame interval of the 30 fps cap; display sampling only (never state). */
export const NOMINAL_FRAME_MS = 1000 / 30;

export const isActivityTime = isSupportedSimulationTime;
export { MIN_SIMULATION_UTC_MS, MAX_SIMULATION_UTC_MS };

/** Positive remainder in [0, m). */
export function positiveMod(x: number, m: number): number {
  const r = x % m;
  return r < 0 ? r + m : r === 0 ? 0 : r;
}

/** Clamp a possibly unsupported instant into the supported calendar (NaN -> epoch). */
export function clampActivityTime(utcMs: number): number {
  if (!Number.isFinite(utcMs)) return ACTIVITY_EPOCH_MS;
  return Math.min(MAX_SIMULATION_UTC_MS, Math.max(MIN_SIMULATION_UTC_MS, utcMs));
}

/**
 * Fraction of a cycle in [0, 1) at `utcMs` for a period in milliseconds. A negative
 * (retrograde) period runs the phase backwards; |period| below 1e-6 ms or non-finite gives 0
 * (no invented motion). Works for sub-millisecond neutron-star periods: the remainder is exact
 * for the representable inputs, so the result is deterministic even when the instantaneous
 * phase is far below the frame sampling rate (that case is handled by temporal averaging).
 */
export function cycleFraction(utcMs: number, periodMs: number, offset = 0): number {
  if (!Number.isFinite(periodMs) || Math.abs(periodMs) < 1e-6 || !Number.isFinite(utcMs)) return positiveMod(offset, 1);
  const p = Math.abs(periodMs);
  const f = positiveMod(utcMs - ACTIVITY_EPOCH_MS, p) / p;
  return positiveMod((periodMs < 0 ? -f : f) + offset, 1);
}

/** Wrapped phase angle in [0, 2 pi) suitable for a float32 uniform. */
export function phaseAngle(utcMs: number, periodMs: number, offset = 0): number {
  return cycleFraction(utcMs, periodMs, offset) * TAU;
}

/** Signed index of the fixed-length window that contains `utcMs` (windows start at the epoch). */
export function windowIndex(utcMs: number, windowMs: number): number {
  return Math.floor((utcMs - ACTIVITY_EPOCH_MS) / windowMs);
}
export function windowStart(index: number, windowMs: number): number {
  return ACTIVITY_EPOCH_MS + index * windowMs;
}

/**
 * Two-level clock for GPU fields that need sub-period resolution over the whole calendar:
 * an integer block index (mod 2^32) and float local seconds inside the block. Used by the
 * evolving granulation field (block = 2 h, every cell period divides it exactly).
 */
export function blockClock(utcMs: number, blockMs: number): { block: number; seconds: number } {
  const elapsed = utcMs - ACTIVITY_EPOCH_MS;
  return { block: Math.floor(elapsed / blockMs) >>> 0, seconds: positiveMod(elapsed, blockMs) / 1000 };
}

/** Exposure interval represented by one displayed frame at a warp factor (display sampling only). */
export function frameExposureMs(warp: number): number {
  return Number.isFinite(warp) ? Math.abs(warp) * NOMINAL_FRAME_MS : 0;
}

/**
 * 5F retention: the fraction of a time-varying structure that stays visible when one frame
 * integrates `exposureMs` of simulated time and the structure changes on `timescaleMs`.
 * 1 when well resolved, fading smoothly to 0 between 1/8 and 1/2 of the timescale. Display
 * sampling only; it never changes the modeled state or event timing.
 */
export function retention(exposureMs: number, timescaleMs: number): number {
  if (!(timescaleMs > 0) || !Number.isFinite(exposureMs)) return 0;
  const x = Math.max(0, Math.min(1, (exposureMs / timescaleMs - 0.125) / 0.375));
  return 1 - x * x * (3 - 2 * x);
}
