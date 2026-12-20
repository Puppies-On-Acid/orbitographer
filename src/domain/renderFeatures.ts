import type { MaterialSource, TextureQuality } from './textureQuality.ts';
import type { SkyQuality } from './galacticSky.ts';

/**
 * v0.5.6 View Settings overhaul: independent switches for optional or
 * expensive RENDERING features. Every switch is display-only: it never alters
 * orbital physics, positions, identifiers, Scan data, the journal cache,
 * scientific calculations or the inspector's recorded facts.
 *
 * Contract (tested): turning a feature OFF must remove its work, not hide its
 * result. Each flag is consumed where the work is created:
 *
 * - `craters`       Stage 4 impact craters/ejecta are left out of the
 *                   terrestrial RECIPE (High only; always absent at Standard), so the bake key changes and
 *                   the worker never rasterises them (a body with no other
 *                   overlay then needs no bake at all, only its 2K composite).
 * - `atmospheres`   journal-derived atmospheric scattering shells and lighting
 *                   (terrestrial, High), the gas-giant column layer and the
 *                   High cloud decks: at Standard the entire feature is
 *                   unavailable; no shell meshes or atmospheric programs
 *                   are created, and clouds are left out of the recipe so the
 *                   bake never generates a cloud map.
 * - `stellarPlasma` chromosphere/corona shells, prominence loops, neutron-star
 *                   jets and pulsar beams, and the Wolf-Rayet wind volume: no
 *                   meshes, materials or per-frame updates are created. The
 *                   baked photosphere itself is unchanged.
 * - `lensing`       black-hole background lensing: no lens pass and no lens
 *                   cube in the sky bake. The black-hole shadow radius (a
 *                   geometry fact) is unchanged.
 * - `belts`         asteroid-belt particle fields: no belt model, particle
 *                   buffers, lighting or per-frame Keplerian updates.
 * - `stellarTransients` Transient stellar phenomena: flares, prominence
 *                   eruptions, CMEs, superflares, magnetar bursts and surface mass
 *                   ejections are not DRAWN (their deterministic modeled schedule is
 *                   unchanged and still reconstructs exactly when switched back on).
 *                   Subordinate to the existing toggles and eligibility.
 * - `nebulae`       catalogued nebula volumes/interiors in the Galactic sky:
 *                   no nebula layers are built or baked, and the catalogue
 *                   worker only runs if the Nebulae panel asks for it (the
 *                   panel's scientific evaluation is unchanged).
 *
 * Saved between launches with the other View Settings (viewPreferences.ts),
 * never with journal or catalogue data.
 */
export interface RenderFeatures {
  readonly craters: boolean;
  readonly atmospheres: boolean;
  readonly stellarPlasma: boolean;
  readonly lensing: boolean;
  readonly belts: boolean;
  readonly nebulae: boolean;
  readonly stellarTransients: boolean;
}
export type RenderFeature = keyof RenderFeatures;

/** Every feature defaults ON: the default visuals are unchanged. */
export const DEFAULT_RENDER_FEATURES: RenderFeatures = Object.freeze({
  craters: true, atmospheres: true, stellarPlasma: true, lensing: true, belts: true, nebulae: true, stellarTransients: true
});

/**
 * What a scene actually draws for one material source and feature set.
 * Low (`minimal`) is a fixed, genuinely inexpensive body-rendering path: it
 * forces every advanced BODY effect off regardless of the switches.
 * Standard (`m3-standard`) shares High's enhanced base materials but forces
 * craters and atmospheres/clouds OFF before any baking or shader preparation.
 * Switch preferences are preserved for a later switch to High.
 * Belts and nebulae are not body surfaces and keep their own switches.
 */
export interface RenderPlan {
  readonly source: MaterialSource;
  /** Every body uses its lightweight SVG appearance (`lowQualityAppearance.ts`). */
  readonly minimal: boolean;
  readonly craters: boolean;
  readonly atmospheres: boolean;
  readonly clouds: boolean;
  readonly stellarPlasma: boolean;
  /** Illustrative stellar environments (young/evolved/O-star) and white-dwarf variability / pulsar beams. */
  readonly stellarIllustrations: boolean;
  readonly lensing: boolean;
  /** Mutual eclipse shadows (CPU occluder solve + shader term). */
  readonly eclipses: boolean;
  /** A ringed host's own ring shadow (separate program variant). */
  readonly ringShadows: boolean;
  /** Illustrative interacting-binary streams/disks (the inspector's screening stays). */
  readonly interactions: boolean;
  readonly belts: boolean;
  readonly nebulae: boolean;
  /** Draw transient stellar events (never changes their modeled schedule). */
  readonly stellarTransients: boolean;
}

export function renderPlan(source: MaterialSource, features: RenderFeatures = DEFAULT_RENDER_FEATURES): RenderPlan {
  const minimal = source === 'minimal';
  return Object.freeze({
    source, minimal,
    // Standard uses the High base art, but never builds expensive crater or
    // atmosphere/cloud work; the saved switches still apply when High is chosen.
    craters: source === 'm3-preview' && features.craters,
    atmospheres: !minimal && source === 'm3-preview' && features.atmospheres,
    clouds: source === 'm3-preview' && features.atmospheres,
    stellarPlasma: !minimal && features.stellarPlasma,
    stellarIllustrations: !minimal,
    lensing: !minimal && features.lensing,
    eclipses: !minimal,
    ringShadows: !minimal,
    interactions: !minimal,
    belts: features.belts,
    nebulae: features.nebulae,
    stellarTransients: !minimal && features.stellarTransients
  });
}

/** Whether a switch has any effect at the current Texture Quality (for the UI). */
export function featureApplies(feature: RenderFeature, quality: TextureQuality): boolean {
  if (feature === 'belts' || feature === 'nebulae') return true;
  if (feature === 'craters' || feature === 'atmospheres') return quality === 'high';
  return quality !== 'low';
}

/** Short, honest reason shown when a switch has no effect at this quality. */
export function featureInactiveNote(feature: RenderFeature, quality: TextureQuality): string | null {
  if (featureApplies(feature, quality)) return null;
  if (quality === 'low') return 'Not drawn at Low texture quality.';
  if (feature === 'craters') return 'Craters are generated only at High texture quality; your switch setting is saved.';
  if (feature === 'atmospheres') return 'Atmospheres and clouds are generated only at High texture quality; your switch setting is saved.';
  return null;
}

export const RENDER_FEATURE_TEXT: Readonly<Record<RenderFeature, { label: string; on: string; off: string; title: string }>> = Object.freeze({
  craters: {
    label: 'Impact craters', on: 'Craters and ejecta', off: 'Off (not generated)',
    title: 'High quality only. Physically scaled, illustrative impact craters, rays and ejecta on Rocky, High metal content, Metal-rich, Icy and Rocky-ice worlds. Off skips crater generation in the surface bake (faster first visits); recorded radius and gravity are unchanged.'
  },
  atmospheres: {
    label: 'Atmospheres & clouds', on: 'Scattering and cloud decks', off: 'Off (not generated)',
    title: 'High quality only. Journal-derived atmospheric scattering on terrestrial worlds and cloud decks, and the gas-giant upper-atmosphere layer. Standard and Low generate none of this work; recorded atmosphere data stays in the inspector.'
  },
  stellarPlasma: {
    label: 'Stellar plasma', on: 'Coronae, prominences, jets, winds', off: 'Off (photosphere only)',
    title: 'Illustrative chromosphere and corona shells, prominence loops, neutron-star jets and pulsar beams, and Wolf–Rayet winds. Off creates none of their geometry or per-frame animation; the star surface is unchanged.'
  },
  lensing: {
    label: 'Black-hole lensing', on: 'Background deflection', off: 'Off',
    title: 'Gravitational lensing of the background sky around black holes with a recorded mass. Off skips the lens pass and its sky copy; the black-hole shadow size is unchanged.'
  },
  belts: {
    label: 'Asteroid belts', on: 'Particle fields', off: 'Hidden (not generated)',
    title: 'Illustrative particle fields inside recorded belt radii. Off creates no particles and no per-frame motion; recorded belt data stays in the inspector.'
  },
  stellarTransients: {
    label: 'Transient stellar phenomena', on: 'Flares, eruptions and bursts', off: 'Off (not drawn)',
    title: 'Illustrative flares, prominence eruptions, coronal mass ejections and other short-lived stellar events on eligible stars. Events follow a deterministic illustrative schedule from simulation time; they are not observed, forecast or measured, and they never change luminosity, lighting, temperatures or habitability. Off hides them without changing anything else.'
  },
  nebulae: {
    label: 'Nebulae', on: 'Catalogued nebulae in the sky', off: 'Off (not generated)',
    title: 'Catalogued nebula volumes and planetary-nebula interiors in the Galactic sky. Off builds and bakes no nebula layers; the Nebulae panel can still evaluate the catalogue on request.'
  }
});

/**
 * A simple performance preset: the settings that cost the most CPU/GPU work.
 * `lightweight` keeps everything navigational (orbits, labels, belts' recorded
 * radii in the inspector, physical lighting) and drops body and sky detail.
 */
export interface ViewPreset {
  readonly textureQuality: TextureQuality;
  readonly features: RenderFeatures;
  readonly skyQuality: SkyQuality;
  /** Default-OFF illustrative stellar layers (young/evolved/hot-compact/interactions). */
  readonly illustrativeStellar: boolean;
}
export const VIEW_PRESETS: Readonly<Record<'default' | 'lightweight', ViewPreset>> = Object.freeze({
  default: Object.freeze({ textureQuality: 'standard', features: DEFAULT_RENDER_FEATURES, skyQuality: 'enhanced', illustrativeStellar: false }),
  lightweight: Object.freeze({
    textureQuality: 'low',
    features: Object.freeze({ craters: false, atmospheres: false, stellarPlasma: false, lensing: false, belts: false, nebulae: false, stellarTransients: false }),
    skyQuality: 'basic', illustrativeStellar: false
  })
});
