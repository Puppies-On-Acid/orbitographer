/**
 * M5 Package B (ORR-080), extended in v0.5.6: the user-facing Texture Quality
 * contract, now three tiers (owner decision 2026-11-22).
 *
 * The tiers are NOT one asset sampled at three resolutions. They select
 * different material SOURCES (the renderer's `SurfaceViewMode`):
 *
 * - Low      -> `minimal` (new in v0.5.6): a fast, minimal-overhead orrery.
 *   Every star, planet and moon shows a lightweight, filter-free SVG
 *   appearance for its classification (`lowQualityAppearance.ts`), tinted per
 *   class. No procedural photosphere/gas bakes, no 2K maps or detail tiles,
 *   no craters or geology, no atmospheric scattering or clouds, no stellar
 *   plasma/winds/jets/environments, no black-hole lensing, no eclipse
 *   shadows, no ring shadows on hosts and no illustrative interaction
 *   overlays. Positions, orbits, time, selection, labels, physical
 *   multi-star lighting and journal data are unchanged.
 * - Standard -> `original`: exactly the former "Low" (unchanged since M3):
 *   original SVG materials for terrestrial worlds with the procedural star
 *   and gas-giant surfaces and stellar effects. The DEFAULT, so the default
 *   visuals are unchanged.
 * - High     -> `m3-preview`: the owner-approved enhanced terrestrial
 *   materials: 30 authored 2K composite maps, recorded-condition surfaces
 *   (with the processed detail tiles when installed), Stage 1-4 geology and
 *   craters, and journal-derived atmospheric scattering for terrestrial
 *   worlds. Available only when the hash-verified 2K manifest is installed
 *   (Fab Standard License, ADR-0018 amendment); otherwise Standard is used.
 *
 * The orrery and the inspector use the SAME effective quality (one
 * `surfaceRecipe` path). The requested quality is saved between launches with
 * the other View Settings (viewPreferences.ts), never with journal data,
 * like every other display store.
 */
/** Renderer material source; the same values as rendering's `SurfaceViewMode`. */
export type MaterialSource = 'minimal' | 'original' | 'm3-preview';

export type TextureQuality = 'low' | 'standard' | 'high';
export const TEXTURE_QUALITIES: readonly TextureQuality[] = ['low', 'standard', 'high'];
export const DEFAULT_TEXTURE_QUALITY: TextureQuality = 'standard';

/** Renderer material source for a requested quality. High falls back to Standard when its assets are absent. */
export function surfaceModeForQuality(requested: TextureQuality, highAvailable: boolean): MaterialSource {
  if (requested === 'low') return 'minimal';
  return requested === 'high' && highAvailable ? 'm3-preview' : 'original';
}

/** The quality actually shown (never claims High without verified assets). */
export function effectiveTextureQuality(requested: TextureQuality, highAvailable: boolean): TextureQuality {
  const source = surfaceModeForQuality(requested, highAvailable);
  return source === 'minimal' ? 'low' : source === 'm3-preview' ? 'high' : 'standard';
}

export const TEXTURE_QUALITY_TEXT = Object.freeze({
  low: 'Low: a fast, minimal orrery. Every star, planet and moon shows a lightweight SVG appearance for its class. No procedural or 2K surfaces, craters, atmospheres, clouds, stellar effects, lensing or eclipse shadows. Positions, orbits, lighting, labels and journal data are unchanged.',
  standard: 'Standard (default): original lightweight materials for terrestrial worlds; procedural star and gas-giant surfaces with their stellar effects. No 2K maps and no terrestrial atmospheric scattering.',
  high: 'High: approved enhanced terrestrial materials (2K composite maps, recorded-condition surfaces, geology, craters and detail tiles) and journal-derived atmospheric scattering on terrestrial worlds. Stars, gas giants, rings, belts and the sky are as in Standard.',
  unavailable: 'High-quality textures are not installed, so Standard is used.'
});

/** One honest status line for View Settings. */
export function textureQualityNote(effective: TextureQuality, highAvailable: boolean, detailLibrary: boolean): string {
  if (effective === 'low') return 'Lightweight SVG appearance for every body; advanced surface and stellar effects are not generated.';
  if (!highAvailable) return TEXTURE_QUALITY_TEXT.unavailable;
  if (effective === 'standard') return 'Terrestrial worlds use the original materials.';
  return 'Terrestrial worlds use the enhanced materials' + (detailLibrary ? '.' : '; detail tiles not installed, so Earth-like, water and ammonia worlds use procedural detail.');
}
