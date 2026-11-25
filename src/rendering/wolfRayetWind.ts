import { createVolume } from './volumetric.ts';
import type { StellarRecipe } from '../domain/stellarAppearance.ts';

/** Outer wind display extent in stellar radii: not a measured wind radius,
 * mass-loss rate or terminal velocity. */
export const WOLF_RAYET_WIND_EXTENT = 2.6;

/**
 * Per-subtype wind structure (illustrative, informed by the WN/WC/WO
 * literature, not measured): WN denser and clumpier; WC more turbulent and
 * filamentary; WO thinner and smoother (hottest, fastest); WNC between WN and
 * WC; W a conservative generic wind. Differences are in structure, opacity
 * and turbulence — colour stays temperature-led with restrained accents.
 */
/** Subtype wind character (illustrative, not measured): WN dense and
 * clumpy, WNC transitional, WC turbulent and filamentary with strong plumes,
 * WO tenuous, fast and smooth. `aniso` weights seeded directional plumes. */
export const WOLF_RAYET_WIND_STYLE = {
  W: { density: 0.85, clump: 0.55, filament: 0.4, turbulence: 0.5, aniso: 0.5 },
  WN: { density: 1.0, clump: 0.85, filament: 0.25, turbulence: 0.4, aniso: 0.45 },
  WNC: { density: 0.9, clump: 0.65, filament: 0.5, turbulence: 0.65, aniso: 0.55 },
  WC: { density: 0.8, clump: 0.45, filament: 0.8, turbulence: 0.95, aniso: 0.7 },
  WO: { density: 0.5, clump: 0.3, filament: 0.45, turbulence: 0.3, aniso: 0.35 }
} as const;
export type WolfRayetWindFamily = keyof typeof WOLF_RAYET_WIND_STYLE;

/** One ray-marched wind volume around the pseudo-photosphere. */
export function createWolfRayetWind(recipe: Pick<StellarRecipe, 'family' | 'seed' | 'color'>, accent: number) {
  const style = WOLF_RAYET_WIND_STYLE[recipe.family as WolfRayetWindFamily];
  return createVolume({
    kind: 'wind', outer: WOLF_RAYET_WIND_EXTENT, inner: 1, seed: recipe.seed,
    density: style.density * 0.15, emission: 1, extinction: 1.5,
    clump: style.clump, filament: style.filament, turbulence: style.turbulence, anisotropy: style.aniso,
    // Inner wind takes the temperature-led stellar colour; outer a restrained accent.
    colorInner: recipe.color, colorOuter: accent
  });
}
