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
  // + beta (velocity-law acceleration: larger = slower acceleration, denser
  // inner wind), edge (outer softness) and extinction (only the dusty WC wind absorbs noticeably;
  // non-dusty winds never draw dark clumps against the sky). Filaments are restrained: no spiky rays.
  W: { density: 0.85, clump: 0.55, filament: 0.04, turbulence: 0.5, aniso: 0.12, beta: 1.0, edge: 0.5, extinction: 0.35 },
  WN: { density: 1.0, clump: 0.85, filament: 0.03, turbulence: 0.4, aniso: 0.1, beta: 1.3, edge: 0.45, extinction: 0.4 },
  WNC: { density: 0.9, clump: 0.65, filament: 0.05, turbulence: 0.65, aniso: 0.14, beta: 1.2, edge: 0.5, extinction: 0.45 },
  WC: { density: 0.8, clump: 0.45, filament: 0.07, turbulence: 0.95, aniso: 0.18, beta: 1.6, edge: 0.6, extinction: 1.0 },
  WO: { density: 0.5, clump: 0.3, filament: 0.03, turbulence: 0.3, aniso: 0.08, beta: 0.8, edge: 0.35, extinction: 0.3 }
} as const;
export type WolfRayetWindFamily = keyof typeof WOLF_RAYET_WIND_STYLE;

/** One ray-marched wind volume around the pseudo-photosphere. */
export function createWolfRayetWind(recipe: Pick<StellarRecipe, 'family' | 'seed' | 'color'>, accent: number) {
  const style = WOLF_RAYET_WIND_STYLE[recipe.family as WolfRayetWindFamily];
  const volume = createVolume({
    kind: 'wind', outer: WOLF_RAYET_WIND_EXTENT, inner: 1, seed: recipe.seed,
    density: style.density * 0.15, emission: 1, extinction: style.extinction,
    clump: style.clump, filament: style.filament, turbulence: style.turbulence, anisotropy: style.aniso,
    // Inner wind takes the temperature-led stellar colour; outer a restrained accent.
    colorInner: recipe.color, colorOuter: accent
  });
  // Item 16: per-code velocity law and edge softness (volDisk is otherwise unused by the wind kind).
  volume.uniforms.volDisk.value.set(style.beta, style.edge, 0, 0);
  return volume;
}
