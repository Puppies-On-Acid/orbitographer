/**
 * M5 Package C (ORR-085): ILLUSTRATIVE neutron-star emission animation.
 * Pure and deterministic; no Three.js, orbits, lighting or journal writes.
 *
 * Two physically different things are animated differently:
 *
 * 1. **Pulsar emission beams (radiation).** A rotating neutron star's beams
 *    point along its MAGNETIC axis, which is inclined to the spin axis and is
 *    carried round by the star's rotation (lighthouse model). The beam
 *    azimuth therefore advances with the recorded signed `RotationPeriod`,
 *    using exactly the photosphere's spin phase (`spinAt`). The journal does
 *    NOT record the magnetic obliquity, beam width, intensity, pulse phase or
 *    whether the star is an observable pulsar: obliquity, azimuth offset and
 *    width are deterministic illustrative values from the star's seed. With no
 *    valid period there is nothing to sweep, so no beam is drawn.
 *    At 30 fps a beam that turns more than a fraction of a revolution per
 *    displayed frame cannot be followed (wagon-wheel strobing), so the display
 *    smears each frame over the angle actually swept and, beyond that, shows
 *    the time-averaged hollow cone the beams trace.
 *
 * 2. **Material jets (outflow).** Collimated jets lie along the SPIN axis and
 *    do not swing round once per rotation; their knots and filaments move
 *    OUTWARD. Real jet speeds (~0.3-0.7 c) would cross the drawn jet in
 *    milliseconds, which no 30 fps display can resolve, so knots advance at an
 *    illustrative display cadence in SIMULATED seconds (paused stays paused,
 *    seeks are exact) and fine structure averages out at high warp.
 */
export const NEUTRON_EMISSION_VERSION = 'neutron-emission-1';

/** Display frame interval: the orrery's 30 fps cap. */
export const DISPLAY_FRAME_SECONDS = 1 / 30;
/** Rotations per displayed frame below which individual sweeps are drawn, and
 * above which only the time-averaged swept cone is shown (crossfade between). */
export const BEAM_RESOLVED_ROTATIONS_PER_FRAME = 0.08;
export const BEAM_AVERAGED_ROTATIONS_PER_FRAME = 0.3;
/** Simulated seconds for a knot to travel the drawn jet (display cadence, not a speed). */
export const JET_FLOW_SECONDS = 8;
/** Knots per drawn jet length (sets when fine structure would alias). */
export const JET_KNOTS_PER_LENGTH = 5;

const TAU = 2 * Math.PI;
const REFERENCE_UTC_MS = Date.UTC(2014, 11, 16);

export type PulsarBeamStatus = 'animated' | 'no-period';
export interface PulsarBeamModel {
  readonly status: PulsarBeamStatus;
  /** Signed recorded RotationPeriod (s), or null when absent/invalid. */
  readonly periodSec: number | null;
  /** ILLUSTRATIVE magnetic-axis inclination to the spin axis (rad), 25-60 deg. */
  readonly obliquityRad: number;
  /** ILLUSTRATIVE magnetic-axis azimuth relative to the surface meridian (rad). */
  readonly azimuthOffsetRad: number;
  /** ILLUSTRATIVE beam half-width (rad). */
  readonly halfWidthRad: number;
  /** Plain-language reason (always "illustrative"). */
  readonly note: string;
}

/** Deterministic 0..1 values from the star's seed (no wall clock, no Math.random). */
function seeded(seed: number, salt: number): number {
  let h = Math.imul((seed >>> 0) ^ Math.imul(salt, 0x9e3779b1), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** A recorded period usable for a sweep: finite and non-zero (sign = sense). */
export function validRotationPeriod(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value !== 0 ? value : null;
}

export function pulsarBeamModel(rotationPeriodSec: unknown, seed: number): PulsarBeamModel {
  const periodSec = validRotationPeriod(rotationPeriodSec);
  const obliquityRad = (25 + 35 * seeded(seed, 1)) * Math.PI / 180;
  const azimuthOffsetRad = seeded(seed, 2) * TAU;
  const halfWidthRad = 7 * Math.PI / 180;
  return {
    status: periodSec === null ? 'no-period' : 'animated', periodSec, obliquityRad, azimuthOffsetRad, halfWidthRad,
    note: periodSec === null
      ? 'Rotation period not recorded (or invalid): no beam sweep can be drawn.'
      : 'Illustrative beam: sweeps at the recorded RotationPeriod; magnetic inclination, width and brightness are not journal-measured.'
  };
}

export interface PulsarBeamFrame {
  /** Beam (magnetic-axis) azimuth about the spin axis, rad, in [0, 2pi). */
  readonly azimuthRad: number;
  /** Revolutions completed per displayed frame at this warp (>= 0). */
  readonly rotationsPerFrame: number;
  /** Angle swept during one displayed frame (rad, <= 2pi): the motion smear. */
  readonly smearRad: number;
  /** 0 = individual sweeps shown, 1 = only the time-averaged swept cone. */
  readonly averaged: number;
  /** Direction the azimuth advances on screen time: sign(period) x sign(warp); 0 when paused. */
  readonly sense: -1 | 0 | 1;
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Beam state for one displayed frame. `spinAngleRad` must be the SAME
 * photosphere phase (`spinAt(...).angleRad`, plus any inspector meridian), so
 * the magnetic axis is carried with the star's surface. Paused (warp 0) keeps
 * an exact, sharp beam; the smear and averaging depend only on the warp.
 */
export function pulsarBeamFrame(model: PulsarBeamModel, spinAngleRad: number, warp: number, frameSeconds = DISPLAY_FRAME_SECONDS): PulsarBeamFrame {
  if (model.status !== 'animated' || model.periodSec === null) return { azimuthRad: model.azimuthOffsetRad, rotationsPerFrame: 0, smearRad: 0, averaged: 0, sense: 0 };
  const rotationsPerFrame = Number.isFinite(warp) ? Math.abs(warp) * frameSeconds / Math.abs(model.periodSec) : Infinity;
  const azimuth = Number.isFinite(spinAngleRad) ? spinAngleRad + model.azimuthOffsetRad : model.azimuthOffsetRad;
  return {
    azimuthRad: ((azimuth % TAU) + TAU) % TAU,
    rotationsPerFrame,
    smearRad: Math.min(TAU, TAU * rotationsPerFrame),
    averaged: smoothstep(BEAM_RESOLVED_ROTATIONS_PER_FRAME, BEAM_AVERAGED_ROTATIONS_PER_FRAME, rotationsPerFrame),
    sense: !warp || !Number.isFinite(warp) ? 0 : (Math.sign(model.periodSec) * Math.sign(warp)) as -1 | 1
  };
}

/** Shader noise units per drawn jet length along the flow. The baked noise
 * repeats every 32 units, so the advection phase wraps after exactly
 * 32 / JET_NOISE_FREQUENCY jet lengths: the wrap is invisible (no crossfade). */
export const JET_NOISE_FREQUENCY = 5;
export const JET_FLOW_WRAP_LENGTHS = 32 / JET_NOISE_FREQUENCY;

export interface JetFlowFrame {
  /** Outward advection in drawn-jet lengths, in [0, JET_FLOW_WRAP_LENGTHS). */
  readonly flow: number;
  /** 1 = knots and filaments drawn sharply; 0 = time-averaged smooth jet. */
  readonly detail: number;
}

/**
 * Outward knot advection for a material jet on SIMULATED time (exact under
 * pause, seek and reset). `detail` fades fine structure once knots would move
 * more than ~1/3 of their spacing per displayed frame (aliasing).
 */
export function jetFlowFrame(utcMs: number, warp: number, seed: number, frameSeconds = DISPLAY_FRAME_SECONDS): JetFlowFrame {
  const wrap = JET_FLOW_WRAP_LENGTHS;
  const offset = seeded(seed, 3) * wrap;
  const seconds = Number.isFinite(utcMs) ? (utcMs - REFERENCE_UTC_MS) / 1000 : 0;
  const flow = ((seconds / JET_FLOW_SECONDS + offset) % wrap + wrap) % wrap;
  // Knot spacings travelled per displayed frame.
  const spacingsPerFrame = Number.isFinite(warp) ? Math.abs(warp) * frameSeconds / JET_FLOW_SECONDS * JET_KNOTS_PER_LENGTH : Infinity;
  return { flow, detail: 1 - smoothstep(0.15, 0.4, spacingsPerFrame) };
}
