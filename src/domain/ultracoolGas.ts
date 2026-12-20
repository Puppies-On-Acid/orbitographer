import type { GasBakeSpec } from './gasAppearance.ts';
import { gasIdentitySeed } from './gasAppearance.ts';
import { GAS_PROFILES } from './gasCatalog.ts';
import { mulberry32 } from './seededRandom.ts';
import type { UltracoolAtmosphere } from './ultracoolAtmosphere.ts';

/**
 * Ultracool atmospheres (L/T/Y and ultracool T Tauri
 * stars) rebuilt on the multilayer gas map pipeline: an INDEPENDENT ultracool recipe (own studies,
 * own salted seed; never a gas-giant reclassification) baked by the shared gas worker, cache and
 * preview path. Circulation: band count from the Rhines-scale estimate (recorded rotation, radius,
 * gravity; ultracoolAtmosphere.ts); storms by regime; patchiness peaks across the L/T transition.
 * The map is CLOUD STRUCTURE: its luminance is the deck thickness (thick high clouds cooler and
 * dimmer in emission; gaps show deeper, hotter layers) and its colour the chemistry-led albedo of
 * the reflected companion light. Everything is illustrative; nothing is measured.
 */
export const ULTRACOOL_GAS_VERSION = 'ultracool-gas-3';
const q = (x: number) => Math.round(x * 1000) / 1000;

export function ultracoolGasSpec(atmosphere: UltracoolAtmosphere, address: string, bodyId: number): GasBakeSpec | null {
  if (!/^\d+$/.test(address) || !Number.isSafeInteger(bodyId) || bodyId < 0) return null;
  const study = atmosphere.regimeClass === 'L' ? 'ultracoolL' : atmosphere.regimeClass === 'T' ? 'ultracoolT' : 'ultracoolY';
  // Own salted stream (never the gas-giant identity stream's draws).
  const seed = (gasIdentitySeed(address, bodyId) ^ 0x5bd1e995) >>> 0;
  const random = mulberry32(seed);
  const profile = GAS_PROFILES[study];
  const stormDraw = random(), contrastDraw = random();
  return {
    study, noiseSeed: seed,
    storms: Math.max(1, Math.round(profile.storms * (0.7 + 0.6 * stormDraw) * (0.6 + atmosphere.windows))),
    jets: q(atmosphere.bands / profile.jets), filaments: q(Math.sqrt(atmosphere.bands / profile.jets)),
    stormSize: q(1 / Math.sqrt(Math.max(atmosphere.bands / profile.jets, 0.25))),
    polarOnsetDeg: q(55 + 1.2 * atmosphere.bands),
    // L/T transition: patchier, higher-contrast cloud decks; Y smoother.
    contrast: q((0.75 + 0.5 * atmosphere.windows) * (0.9 + 0.2 * contrastDraw)),
    saturation: 1, lightness: 1, bloom: 0, bloomColor: null,
    // Sixth pass A1: one continuous polar flow field (summed smooth vortex warps of the zonal pattern;
    // bands narrow toward the pole), replacing the fifth pass's sign-switched vortex cores.
    polarStyle: 'flow'
  };
}
