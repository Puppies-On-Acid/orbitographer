import type { TextureQuality } from './textureQuality.ts';
import type { RenderFeatures } from './renderFeatures.ts';
import { DEFAULT_RENDER_FEATURES } from './renderFeatures.ts';
import type { SkyQuality } from './galacticSky.ts';

/**
 * The Overall Quality selector (Low / Medium / High / Max).
 *
 * A tier is NOT a new setting and is never stored: it is a named combination
 * of three existing controls (Texture Quality, sky quality and the render
 * feature switches). The selector shows whichever tier the saved combination
 * equals, and "Custom" for anything else, so every saved value keeps working
 * and nothing migrates. Style (Natural/Enhanced) and the default-off
 * illustrative stellar layers are not part of a tier: Low already forces the
 * illustrative layers off through `renderPlan`, so selecting Low never rewrites
 * them.
 *
 * What each tier actually draws is decided by `renderPlan` from these values
 * (for example Standard texture quality never builds craters or atmospheres,
 * whatever the switches say), which is why Medium keeps every switch ON and
 * still "has no craters": that is exactly today's default.
 *
 * Pure and display-only. Tier budgets for other hardware belong to separate work.
 */
export const OVERALL_QUALITIES = ['low', 'medium', 'high', 'max'] as const;
export type OverallQuality = typeof OVERALL_QUALITIES[number];
export type OverallQualityChoice = OverallQuality | 'custom';

export interface QualityControls {
  readonly textureQuality: TextureQuality;
  readonly skyQuality: SkyQuality;
  readonly features: RenderFeatures;
}

const ALL_OFF: RenderFeatures = Object.freeze({
  craters: false, atmospheres: false, stellarPlasma: false, lensing: false, belts: false, nebulae: false, stellarTransients: false
});

/** Low = the former Lightweight preset; Medium = the former Default preset (and the install default). */
export const QUALITY_CONTROLS: Readonly<Record<OverallQuality, QualityControls>> = Object.freeze({
  low: Object.freeze({ textureQuality: 'low', skyQuality: 'basic', features: ALL_OFF }),
  medium: Object.freeze({ textureQuality: 'standard', skyQuality: 'enhanced', features: DEFAULT_RENDER_FEATURES }),
  // High turns on atmospheres and clouds (they apply at High texture quality) but not craters and ejecta.
  high: Object.freeze({ textureQuality: 'high', skyQuality: 'enhanced', features: Object.freeze({ ...DEFAULT_RENDER_FEATURES, craters: false }) }),
  max: Object.freeze({ textureQuality: 'high', skyQuality: 'enhanced', features: DEFAULT_RENDER_FEATURES })
});

export const QUALITY_LABELS: Readonly<Record<OverallQualityChoice, string>> = Object.freeze({
  low: 'Low', medium: 'Medium', high: 'High', max: 'Max', custom: 'Custom'
});

export const QUALITY_SUMMARIES: Readonly<Record<OverallQuality, string>> = Object.freeze({
  low: 'Simple flat pictures for bodies, basic sky; atmospheres, craters, stellar plasma, lensing, belts and nebulae off. For weaker PCs or running beside Elite Dangerous.',
  medium: 'Full surface art, enhanced sky, stellar plasma, lensing, belts and nebulae. No atmospheres or craters. The default.',
  high: 'Medium plus journal-derived atmospheres and clouds (High textures). Craters and ejecta stay off.',
  max: 'High plus impact craters and ejecta. The most detailed bodies and the highest cost.'
});

const sameFeatures = (a: RenderFeatures, b: RenderFeatures) =>
  (Object.keys(DEFAULT_RENDER_FEATURES) as (keyof RenderFeatures)[]).every(key => a[key] === b[key]);

/** The tier a saved combination equals, or 'custom'. Uses the REQUESTED texture quality (High may fall back at render time). */
export function overallQualityOf(controls: QualityControls): OverallQualityChoice {
  for (const tier of OVERALL_QUALITIES) {
    const wanted = QUALITY_CONTROLS[tier];
    if (wanted.textureQuality === controls.textureQuality && wanted.skyQuality === controls.skyQuality
      && sameFeatures(wanted.features, controls.features)) return tier;
  }
  return 'custom';
}

/** The control values a tier sets. */
export function controlsForQuality(tier: OverallQuality): QualityControls {
  return QUALITY_CONTROLS[tier];
}

/** High and Max need the verified High-quality (2K) material manifest. */
export function qualityNeedsHighTextures(tier: OverallQuality): boolean {
  return QUALITY_CONTROLS[tier].textureQuality === 'high';
}
