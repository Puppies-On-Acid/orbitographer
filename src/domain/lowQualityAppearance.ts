import type { Appearance } from './appearance.ts';
import type { BodyRecord } from './types.ts';
import { textField } from './types.ts';
import type { PlanetClassKey } from './environment.ts';
import { stellarFamilyFor } from './stellarAppearance.ts';
import {
  BLACK_HOLE_FAMILIES, CARBON_FAMILIES, COOL_GIANT_FAMILIES, S_TYPE_FAMILIES, SUPERGIANT_FAMILIES,
  WHITE_DWARF_FAMILIES, WOLF_RAYET_FAMILIES, isBlackHoleStarType
} from './materialCatalog.ts';
import type { StellarFamily } from './materialCatalog.ts';

/**
 * v0.5.6 Texture Quality = Low: one lightweight, original SVG appearance for
 * EVERY supported celestial classification (and a distinct fallback for
 * unknown/unsupported ones).
 *
 * Design constraints (performance, not art direction):
 * - 12 small 512x256 equirectangular SVGs under /textures/low/, authored
 *   for Orbitographer with gradients and paths only: NO SVG filters
 *   (feTurbulence/feGaussianBlur/feDisplacementMap), which are the costly part
 *   of rasterising the older Standard SVGs on the main thread at upload.
 * - A shared, mostly neutral pattern per morphology, tinted per class by the
 *   material colour, so 12 files cover every class without per-body textures,
 *   bakes, workers or extra shader programs.
 * - Class tints are ILLUSTRATIVE identification colours (stellar tints come
 *   from the existing class palette in `appearance.ts`; gas-giant tints below
 *   are distinguishing choices, not measured colours or calibrated photometry).
 *
 * Recorded facts are never read for anything but the classification itself.
 */
export const LOW_QUALITY_VERSION = 'low-svg-1';
export const LOW_TEXTURE_ROOT = '/textures/low/';

export type LowPattern =
  | 'star-dwarf' | 'star-giant' | 'star-smooth' | 'star-brown-dwarf' | 'star-black-hole'
  | 'planet-rocky' | 'planet-metal' | 'planet-icy' | 'planet-ocean' | 'planet-earth' | 'planet-gas'
  | 'unknown';
export const LOW_PATTERNS: readonly LowPattern[] = [
  'star-dwarf', 'star-giant', 'star-smooth', 'star-brown-dwarf', 'star-black-hole',
  'planet-rocky', 'planet-metal', 'planet-icy', 'planet-ocean', 'planet-earth', 'planet-gas', 'unknown'
];
export const lowTexturePath = (pattern: LowPattern) => LOW_TEXTURE_ROOT + pattern + '.svg';

export interface LowQualityAppearance {
  /** Stable classification id, e.g. `star:K_OrangeGiant`, `planet:gas3`, `unknown-star`. */
  readonly id: string;
  readonly pattern: LowPattern;
  readonly texturePath: string;
  /** Material colour multiplied with the SVG (0xffffff keeps the SVG's own colours). */
  readonly tint: number;
  /** No supported classification matched: the hatched fallback is shown. */
  readonly fallback: boolean;
}

/** Morphology per exact stellar family (never reduced to its initial). */
export function lowStellarPattern(family: StellarFamily): LowPattern {
  if (BLACK_HOLE_FAMILIES.includes(family)) return 'star-black-hole';
  if (family === 'L' || family === 'T' || family === 'Y') return 'star-brown-dwarf';
  if (COOL_GIANT_FAMILIES.includes(family) || S_TYPE_FAMILIES.includes(family) || CARBON_FAMILIES.includes(family)
    || family === 'F_WhiteSuperGiant') return 'star-giant';
  if (family === 'O' || family === 'N' || WOLF_RAYET_FAMILIES.includes(family) || WHITE_DWARF_FAMILIES.includes(family)
    || SUPERGIANT_FAMILIES.includes(family)) return 'star-smooth';
  return 'star-dwarf'; // B/A/F/G/K/M dwarfs and the young TTS/AeBe stars.
}

/** Illustrative identification tints for the gas-giant classes (not measured colours). */
export const LOW_GAS_TINTS: Readonly<Record<string, number>> = Object.freeze({
  gas1: 0xdcc6a2, // Class I: pale ammonia-cloud tan
  gas2: 0xeeeae0, // Class II: bright water-cloud white
  gas3: 0x9db6d8, // Class III: cloudless blue
  gas4: 0xc98f62, // Class IV: alkali-metal amber-brown
  gas5: 0x857883, // Class V: dark silicate-cloud grey
  helium: 0xccd5de, heliumRich: 0xb6c7d9,
  waterGiant: 0x6f9fd8, waterGiantLife: 0x68aac4,
  waterLife: 0x9cc8a6, ammoniaLife: 0xc5b887
});

const PLANET_PATTERNS: Readonly<Record<PlanetClassKey, LowPattern>> = {
  rocky: 'planet-rocky', hmc: 'planet-metal', metalRich: 'planet-metal',
  icy: 'planet-icy', rockyIce: 'planet-icy',
  water: 'planet-ocean', ammonia: 'planet-ocean', earth: 'planet-earth',
  gas1: 'planet-gas', gas2: 'planet-gas', gas3: 'planet-gas', gas4: 'planet-gas', gas5: 'planet-gas',
  helium: 'planet-gas', heliumRich: 'planet-gas', waterGiant: 'planet-gas', waterGiantLife: 'planet-gas',
  waterLife: 'planet-gas', ammoniaLife: 'planet-gas'
};

const make = (id: string, pattern: LowPattern, tint: number, fallback = false): LowQualityAppearance =>
  Object.freeze({ id, pattern, texturePath: lowTexturePath(pattern), tint, fallback });

/** Unknown/unsupported classifications: a hatched, clearly distinguishable neutral. */
export const LOW_UNKNOWN_STAR_TINT = 0xd9cbb8;
export const LOW_UNKNOWN_PLANET_TINT = 0x9aa3ad;

/** The Low-quality appearance of one star or planet (moons are planets). */
export function lowQualityAppearance(body: BodyRecord, appearance: Appearance): LowQualityAppearance {
  if (body.kind === 'Star') {
    const starType = textField(body.scan, 'StarType');
    if (isBlackHoleStarType(starType)) return make('star:' + (starType!.trim().toUpperCase() === 'H' ? 'H' : 'SupermassiveBlackHole'), 'star-black-hole', 0xffffff);
    const family = stellarFamilyFor(starType);
    if (family === null) return make('unknown-star', 'unknown', LOW_UNKNOWN_STAR_TINT, true);
    const pattern = lowStellarPattern(family);
    // Black holes keep the SVG's own near-black; every other star is tinted
    // by its class colour (the same class palette as Standard's fallback).
    return make('star:' + family, pattern, pattern === 'star-black-hole' ? 0xffffff : appearance.color);
  }
  const planetClass = appearance.environment?.environment.planetClass ?? null;
  if (body.kind !== 'Planet' || planetClass === null) return make('unknown-planet', 'unknown', LOW_UNKNOWN_PLANET_TINT, true);
  const pattern = PLANET_PATTERNS[planetClass];
  const tint = pattern === 'planet-earth' ? 0xffffff
    : pattern === 'planet-gas' ? LOW_GAS_TINTS[planetClass] ?? appearance.color
    : appearance.color;
  return make('planet:' + planetClass, pattern, tint);
}
