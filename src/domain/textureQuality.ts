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
 * - Standard -> `m3-standard`: the SAME enhanced base terrestrial materials
 *   and colours as High, with crater/ejecta and Atmospheres & Clouds work
 *   omitted. Star/gas surfaces, other enabled effects and Low stay unchanged.
 * - High     -> `m3-preview`: the same approved 2K composites and recorded-
 *   condition geology, optionally including craters and atmospheric effects.
 *   Both enhanced tiers require the verified asset manifest; without it,
 *   Standard uses the original-material fallback and High shows Standard.
 *   No missing textures or journal measurements are invented.
 *
 * The orrery and the inspector use the SAME effective quality (one
 * `surfaceRecipe` path). The requested quality is saved between launches with
 * the other View Settings (viewPreferences.ts), never with journal data,
 * like every other display store.
 */
/** Renderer material source; the same values as rendering's `SurfaceViewMode`. */
export type MaterialSource = 'minimal' | 'original' | 'm3-standard' | 'm3-preview';

export type TextureQuality = 'low' | 'standard' | 'high';
export const TEXTURE_QUALITIES: readonly TextureQuality[] = ['low', 'standard', 'high'];
export const DEFAULT_TEXTURE_QUALITY: TextureQuality = 'standard';

/** Both non-Low tiers share the verified enhanced source; missing assets retain the original fallback. */
export function surfaceModeForQuality(requested: TextureQuality, highAvailable: boolean): MaterialSource {
  if (requested === 'low') return 'minimal';
  if (!highAvailable) return 'original';
  return requested === 'high' ? 'm3-preview' : 'm3-standard';
}

/** The quality actually shown (never claims High without verified assets). */
export function effectiveTextureQuality(requested: TextureQuality, highAvailable: boolean): TextureQuality {
  const source = surfaceModeForQuality(requested, highAvailable);
  return source === 'minimal' ? 'low' : source === 'm3-preview' ? 'high' : 'standard';
}

export const TEXTURE_QUALITY_TEXT = Object.freeze({
  low: 'Low: a fast, minimal orrery. Every star, planet and moon shows a lightweight SVG appearance for its class. No procedural or 2K surfaces, craters, atmospheres, clouds, stellar effects, lensing or eclipse shadows. Positions, orbits, lighting, labels and journal data are unchanged.',
  standard: 'Standard (default): the same enhanced 2K terrestrial base materials, colouring and geology as High, without impact craters/ejecta or Atmospheres & Clouds. All other available rendering features remain independent. Requires the verified enhanced assets.',
  high: 'High: the same enhanced terrestrial surfaces as Standard, with optional craters/ejecta and Atmospheres & Clouds, including recorded-condition atmospheric scattering. Stars, rings, belts and the sky use the same base rendering.',
  unavailable: 'Enhanced 2K textures are not installed or verified. Original terrestrial materials are used; High falls back to Standard.'
});

/** One honest status line for View Settings. */
export function textureQualityNote(effective: TextureQuality, highAvailable: boolean, detailLibrary: boolean): string {
  if (effective === 'low') return 'Lightweight SVG appearance for every body; advanced surface and stellar effects are not generated.';
  if (!highAvailable) return TEXTURE_QUALITY_TEXT.unavailable;
  if (effective === 'standard') return 'Enhanced terrestrial surfaces without crater/ejecta or atmosphere/cloud generation.';
  return 'Terrestrial worlds use the enhanced materials' + (detailLibrary ? '.' : '; detail tiles not installed, so Earth-like, water and ammonia worlds use procedural detail.');
}
