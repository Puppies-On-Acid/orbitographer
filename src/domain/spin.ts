import { numberField } from './types.ts';
import type { RawScan } from './types.ts';

const TAU = 2 * Math.PI;
// Arbitrary consistent visual meridian reference; journals give no absolute
// spin phase, pole longitude, or surface-feature prime meridian at an epoch.
const REFERENCE_UTC_MS = Date.UTC(2014, 11, 16);

export interface SpinPose {
  angleRad: number;
  tiltRad: number | null;
  periodSec: number | null;
}

/**
 * RotationPeriod is in signed seconds (negative denotes retrograde);
 * AxialTilt is radians. Surface meridian alignment is illustrative only.
 * No missing rotation speed or tilt is inferred: without a usable period
 * `angleRad` is 0 and `periodSec` is null, so callers must check
 * `periodSec` before treating the angle as a rotation phase. The meridian
 * reference epoch is 2014-12-16T00:00Z (`Date.UTC` months are zero-based).
 */
export function spinAt(scan: RawScan, simulatedUtcMs: number): SpinPose {
  const rotation = numberField(scan, 'RotationPeriod');
  const periodSec = rotation !== null && rotation !== 0 ? rotation : null;
  const tiltRad = numberField(scan, 'AxialTilt');
  if (periodSec === null || !Number.isFinite(simulatedUtcMs)) {
    return { angleRad: 0, tiltRad, periodSec };
  }
  const elapsedSec = (simulatedUtcMs - REFERENCE_UTC_MS) / 1000;
  const phaseSec = elapsedSec % Math.abs(periodSec);
  const angleRad = ((TAU * phaseSec / periodSec) % TAU + TAU) % TAU;
  return { angleRad, tiltRad, periodSec };
}
