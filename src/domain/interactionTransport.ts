import { instantaneousInteraction, periastronEnvelope } from './binaryInteraction.ts';
import type { BinaryInteractionAssessment, InteractionVisualPlan } from './binaryInteraction.ts';
import type { BodyTree } from './types.ts';

/**
 * CAUSAL material transport for eligible interacting pairs.
 *
 * The former renderer scaled the whole stream by the instantaneous periastron envelope, so gas
 * appeared and vanished everywhere at once. Here a parcel at stream coordinate s (0 at L1, 1 at
 * impact / disk injection) was launched at the RETARDED time t - s * tau, with tau the ballistic
 * flight time of the screened path (flightOrbits x orbital period). The stream density at s is the
 * launch weight at that retarded time, so onset grows from L1 toward the accretor, and after
 * detachment the launched material keeps flowing and drains instead of disappearing. The disk
 * responds to ARRIVALS with a bounded exponential memory (illustrative viscous time, a few orbits).
 *
 * Everything is reconstructed from simulation UTC with a fixed number of samples (no history, no
 * integration, valid for seek/reverse/pause). Launch weights reuse the screened geometric model fill
 * (Eggleton with instantaneous separation; not rigorous for eccentric/asynchronous orbits — the
 * documented limitation stands). No mass-transfer rate, hydrodynamics or orbital change is implied.
 */
export const INTERACTION_TRANSPORT_VERSION = 'interaction-transport-1';
export const STREAM_HISTORY_SAMPLES = 16;
const DISK_MEMORY_SAMPLES = 48;
/** Illustrative disk viscous memory in orbits (never a measured viscosity). */
export const DISK_MEMORY_ORBITS = 3;

export interface CausalTransport {
  /** Launch weight at retarded times for stream coordinates s_i = i / (N - 1), i = 0..N-1. */
  stream: Float32Array;
  /** Disk response 0..1 (arrival-weighted, exponentially forgotten). */
  disk: number;
  /** Hotspot / impact brightness: material arriving now. */
  impact: number;
}

/**
 * Launch weight at an instant: 1 for steady (circular) overflow, the smooth fill envelope for
 * episodic (eccentric periastron) cases. Pure function of UTC.
 */
export function launchWeight(tree: BodyTree, assessment: BinaryInteractionAssessment, plan: InteractionVisualPlan, utcMs: number): number {
  if (!plan.episodic) return 1;
  return periastronEnvelope(instantaneousInteraction(tree, assessment, utcMs).fillNow);
}

/** Fill `out` (reused) with the causal stream/disk state at `utcMs`. */
export function causalTransport(tree: BodyTree, assessment: BinaryInteractionAssessment, plan: InteractionVisualPlan, utcMs: number,
  out: CausalTransport = { stream: new Float32Array(STREAM_HISTORY_SAMPLES), disk: 0, impact: 0 }): CausalTransport {
  if (!plan.episodic) { out.stream.fill(1); out.disk = 1; out.impact = 1; return out; }
  return causalTransportFrom(t => launchWeight(tree, assessment, plan, t), plan.periodSec * 1000, plan.stream.flightOrbits, utcMs, out);
}
/** Core of `causalTransport` over any pure launch-weight function of UTC (testable). */
export function causalTransportFrom(weightAt: (utcMs: number) => number, periodMs: number, flightOrbits: number, utcMs: number,
  out: CausalTransport = { stream: new Float32Array(STREAM_HISTORY_SAMPLES), disk: 0, impact: 0 }): CausalTransport {
  const period = periodMs;
  const tau = Math.max(flightOrbits, 1e-3) * period;
  for (let i = 0; i < STREAM_HISTORY_SAMPLES; i++) {
    const s = i / (STREAM_HISTORY_SAMPLES - 1);
    out.stream[i] = weightAt(utcMs - s * tau);
  }
  out.impact = out.stream[STREAM_HISTORY_SAMPLES - 1];
  // Disk: arrivals at the injection point, forgotten over the illustrative viscous time.
  const memory = DISK_MEMORY_ORBITS * period, span = 5 * memory, step = span / DISK_MEMORY_SAMPLES;
  let sum = 0, norm = 0;
  for (let j = 0; j < DISK_MEMORY_SAMPLES; j++) {
    const age = (j + 0.5) * step, w = Math.exp(-age / memory);
    sum += w * weightAt(utcMs - tau - age); norm += w;
  }
  out.disk = norm > 0 ? sum / norm : 0;
  return out;
}

/**
 * Colliding winds (ST-INT, ST-WR): momentum-balance stagnation point and shock-cone half-angle for two
 * winds with illustrative momentum fluxes (density x terminal velocity^2 proxies; never measured).
 * eta = (Mdot v)_2 / (Mdot v)_1; the stagnation point lies at d / (1 + sqrt(eta)) from star 1;
 * half-opening angle after Eichler & Usov (1993): theta ~ 2.1 (1 - eta^(2/5) / 4) eta^(1/3), eta <= 1.
 */
export function collidingWindGeometry(momentum1: number, momentum2: number): { eta: number; stagnationFromStar1: number; halfAngle: number; weakerIs2: boolean } | null {
  if (!(momentum1 > 0) || !(momentum2 > 0)) return null;
  const weakerIs2 = momentum2 <= momentum1;
  const eta = weakerIs2 ? momentum2 / momentum1 : momentum1 / momentum2;
  const fromStronger = 1 / (1 + Math.sqrt(eta));
  return { eta, stagnationFromStar1: weakerIs2 ? fromStronger : 1 - fromStronger, halfAngle: Math.min(Math.PI / 2, 2.1 * (1 - eta ** 0.4 / 4) * Math.cbrt(eta)), weakerIs2 };
}

/**
 * Binary-shaped spiral (WR colliding-wind dust "pinwheel", carbon-star companion spirals): material
 * emitted at time te moves radially at the wind speed along the direction the shock axis had at te,
 * so its position now is r = v (t - te) at the emission-time orbital angle — an Archimedean spiral
 * with arm spacing v x P (reference, not a measured wind speed). Fills `out` with up to `n` points
 * (x, y in the orbital plane, in metres, relative to the emitting star) and a dust weight.
 */
export function spiralPoints(utcMs: number, periodMs: number, phaseAt: (t: number) => number, windMs: number, turns: number, n: number,
  dustAt: (t: number) => number, out: Float32Array): number {
  let count = 0;
  for (let i = 0; i < n; i++) {
    const age = (i + 0.5) / n * turns * periodMs, te = utcMs - age;
    const angle = phaseAt(te), r = windMs * age, w = dustAt(te);
    out[count * 3] = r * Math.cos(angle); out[count * 3 + 1] = r * Math.sin(angle); out[count * 3 + 2] = w;
    count++;
  }
  return count;
}
