import { STELLAR_EFFECT_PROFILES } from './materialCatalog.ts';
import type { StellarRecipe } from './stellarAppearance.ts';

export const STELLAR_EFFECTS_VERSION = 'stellar-effects-2';
/** Absolute simulation time, no accumulated frame state or invented measured
 * activity period. At extreme warp the display settles rather than flickers.
 * Pause preserves the same value; seeking/revisiting a star is reproducible. */
export function stellarActivity(seed: number, utcMs: number, warp: number, cadence = 1) {
  const state = stellarActivityState(seed, utcMs, cadence), strength = stellarActivitySampling(warp);
  return { phase: state.phase, strength, pulse: state.pulse * strength };
}
/** The MODELED state (pure UTC; never depends on warp or view)... */
export function stellarActivityState(seed: number, utcMs: number, cadence = 1) {
  const hours = Number.isFinite(utcMs) ? (utcMs - Date.UTC(2014, 11, 16)) / 3600000 : 0;
  const period = (19 + (seed % 1103) / 79) * cadence;
  const phase = ((hours / period + seed / 4294967296) % 1 + 1) % 1 * Math.PI * 2;
  return { phase, pulse: Math.pow(Math.max(0, Math.sin(phase * 3 + 0.7)), 16) };
}
/** ...and the DISPLAY sampling weight: unresolved at extreme warp settles instead of flickering. */
export function stellarActivitySampling(warp: number) {
  return Math.max(0, Math.min(1, (100000 - Math.abs(warp)) / 90000));
}
/**
 * ILLUSTRATIVE nonradial brightness variation for the V-class white dwarfs
 * (DAV, DBV, DOV, DCV). Two schematic modes with seeded display cadences of a
 * few to tens of minutes (the order of magnitude of white-dwarf pulsators,
 * NOT an observed period, frequency or amplitude for any journal star) and a
 * total amplitude of a few percent. Absolute simulation time only: pause holds,
 * seek/reset is exact. It fades out by 1000x warp (where minutes become a
 * flicker) and is independent of the recorded rotation period.
 */
export function whiteDwarfPulsation(seed: number, utcMs: number, warp: number) {
  const seconds = Number.isFinite(utcMs) ? (utcMs - Date.UTC(2014, 11, 16)) / 1000 : 0;
  const first = 300 + (seed % 601), second = first * (1.31 + ((seed >>> 11) % 97) / 300);
  const cycle = (period: number, offset: number) => ((seconds / period + offset) % 1 + 1) % 1 * Math.PI * 2;
  const strength = Math.max(0, Math.min(1, (1000 - Math.abs(warp)) / 900));
  return { amplitude: 0.035 * strength, phase1: cycle(first, seed / 4294967296), phase2: cycle(second, ((seed >>> 7) % 1000) / 1000), firstSeconds: first, secondSeconds: second };
}
/** Projected radius thresholds are display LOD, unrelated to physical radius. */
export function stellarEffectLod(radiusPixels: number): 0 | 1 | 2 {
  if (!Number.isFinite(radiusPixels) || radiusPixels < 3) return 0;
  return radiusPixels < 18 ? 1 : 2;
}
export function stellarEffectRecipe(star: StellarRecipe) {
  return { ...STELLAR_EFFECT_PROFILES[star.family], family: star.family,
    seed: star.seed, illustrative: true as const };
}
