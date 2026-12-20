import type { BodySizeMode, DistanceMode } from './displayScale.ts';
import { DEFAULT_ADAPTIVE_STRENGTH, normalizeAdaptiveStrength } from './adaptiveBodyScale.ts';
import type { TextureQuality } from './textureQuality.ts';
import { DEFAULT_TEXTURE_QUALITY, TEXTURE_QUALITIES } from './textureQuality.ts';
import type { RenderFeatures } from './renderFeatures.ts';
import { DEFAULT_RENDER_FEATURES } from './renderFeatures.ts';
import type { SkyMode, SkyQuality } from './galacticSky.ts';
import type { NebulaVisibility } from './planetaryNebulaInterior.ts';
import type { NebulaPreviewMode } from './nebulaVolumes.ts';
import { DEFAULT_ATMOSPHERIC_DETAIL } from './atmosphericClouds.ts';
import type { AtmosphericDetail } from './atmosphericClouds.ts';
import type { CameraRotationMode } from './orbitNavigation.ts';
import { DEFAULT_STELLAR_DETAIL, STELLAR_DETAILS } from './stellarAppearanceMode.ts';
import type { StellarDetail } from './stellarAppearanceMode.ts';

/**
 * v0.5.6 persistent View Settings: every View Settings choice, saved between
 * launches. Presets are not stored separately: a preset IS a combination of
 * these values (View Settings derives Default / Lightweight / Custom from
 * them), so custom combinations and presets both round-trip exactly.
 *
 * Display preferences only: never journal data, Scan facts, the catalogue or
 * physics. Storage lives outside the journal/catalog SQLite (the WebView's
 * per-origin localStorage, `ui/viewPreferenceStorage.ts`).
 *
 * Validation is fail-safe per field: a missing, unknown or mistyped value
 * falls back to its default and never rejects the other fields. A different
 * schema version or malformed JSON restores the defaults.
 */
import type { WorkspaceView } from './systemMap.ts';
import { RECORD_BADGE_MODES, type RecordBadgeMode } from './galacticRecords.ts';

export const VIEW_PREFERENCES_VERSION = 1;
export const VIEW_PREFERENCES_KEY = 'orbitographer.viewPreferences';

/** Opt-in scientific overlays (Overlays panel), all off by default. */
export interface ScienceOverlays {
  readonly hill: boolean;
  readonly roche: boolean;
  readonly lobes: boolean;
  readonly lagrange: boolean;
  readonly habitableZone: boolean;
}
export const DEFAULT_SCIENCE_OVERLAYS: ScienceOverlays = Object.freeze({ hill: false, roche: false, lobes: false, lagrange: false, habitableZone: false });

/**
 * Interface text size (Settings > View). One scale on every text
 * token and every text-holding height (`ui/theme/tokens.css`), so components
 * follow without per-component sizes. Interface chrome only: never a
 * scientific value, the 3D scene's geometry or the System Map layout.
 */
export const INTERFACE_TEXT_SIZES = ['small', 'normal', 'large', 'extra-large'] as const;
export type InterfaceTextSize = typeof INTERFACE_TEXT_SIZES[number];
export const DEFAULT_INTERFACE_TEXT_SIZE: InterfaceTextSize = 'normal';
/**
 * Must equal `--ob-text-scale` for each `data-text-size` in tokens.css (tested).
 * Small is not a scale: it restores the 0.7.0–0.8.x text sizes and heights
 * exactly (token overrides in tokens.css) and keeps Normal's layout widths, so
 * its layout scale is 1.
 */
export const INTERFACE_TEXT_SCALE: Readonly<Record<InterfaceTextSize, number>> = Object.freeze({ small: 1, normal: 1, large: 1.15, 'extra-large': 1.3 });

export interface ViewPreferences {
  readonly workspaceView: WorkspaceView;
  readonly distanceMode: DistanceMode;
  readonly bodySizeMode: BodySizeMode;
  readonly adaptiveBodyScaling: boolean;
  readonly adaptiveStrength: number;
  readonly showOrbitLines: boolean;
  readonly recordedDataOnly: boolean;
  /** Select newly scanned or mapped planets/moons for the inspector (independent of discovery framing). */
  readonly autoInspectScans: boolean;
  readonly recordBadgeMode: RecordBadgeMode;
  readonly showBodyLabels: boolean;
  readonly showMapBodyLabels: boolean;
  /** Interface text size; a missing or unknown stored value is Normal. */
  readonly interfaceTextSize: InterfaceTextSize;
  readonly cameraRotation: CameraRotationMode;
  /** Requested quality (High may still fall back to Standard without verified assets). */
  readonly textureQuality: TextureQuality;
  readonly planetDisplayMode: 'exploration' | 'physical';
  readonly atmosphericDetail: AtmosphericDetail;
  readonly brownDwarfEnhanced: boolean;
  /** Natural / Enhanced stellar detail (display interpretation only). */
  readonly stellarDetail: StellarDetail;
  readonly youngStarEnvironment: boolean;
  readonly evolvedStarEnvironment: boolean;
  readonly compactStarEffects: boolean;
  readonly stellarInteractions: boolean;
  readonly skyMode: SkyMode;
  readonly skyQuality: SkyQuality;
  readonly nebulaVisibility: NebulaVisibility;
  readonly nebulaPreviews: NebulaPreviewMode;
  readonly features: RenderFeatures;
  readonly overlays: ScienceOverlays;
}

/** The application defaults (identical to every store's own default). */
export const DEFAULT_VIEW_PREFERENCES: ViewPreferences = Object.freeze({
  workspaceView: 'orrery', distanceMode: 'logarithmic', bodySizeMode: 'exaggerated', adaptiveBodyScaling: false, adaptiveStrength: DEFAULT_ADAPTIVE_STRENGTH, showOrbitLines: true, showBodyLabels: false, showMapBodyLabels: true, interfaceTextSize: DEFAULT_INTERFACE_TEXT_SIZE, recordedDataOnly: false, autoInspectScans: true, cameraRotation: 'unrestricted',
  recordBadgeMode: 'notable',
  textureQuality: DEFAULT_TEXTURE_QUALITY, planetDisplayMode: 'exploration', atmosphericDetail: DEFAULT_ATMOSPHERIC_DETAIL,
  brownDwarfEnhanced: false, stellarDetail: DEFAULT_STELLAR_DETAIL, youngStarEnvironment: false, evolvedStarEnvironment: false, compactStarEffects: false, stellarInteractions: false,
  skyMode: 'galactic', skyQuality: 'enhanced', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative',
  features: DEFAULT_RENDER_FEATURES, overlays: DEFAULT_SCIENCE_OVERLAYS
});

const ENUMS: { readonly [K in keyof ViewPreferences]?: readonly string[] } = {
  workspaceView: ['orrery', 'system-map'], interfaceTextSize: INTERFACE_TEXT_SIZES, cameraRotation: ['unrestricted', 'restricted'],
  recordBadgeMode: RECORD_BADGE_MODES,
  distanceMode: ['logarithmic', 'linear'], bodySizeMode: ['exaggerated', 'real'], textureQuality: TEXTURE_QUALITIES,
  planetDisplayMode: ['exploration', 'physical'], atmosphericDetail: ['natural', 'enhanced'], skyMode: ['galactic', 'classic', 'off'], skyQuality: ['basic', 'enhanced'],
  nebulaVisibility: ['natural', 'enhanced'], nebulaPreviews: ['illustrative', 'established'], stellarDetail: STELLAR_DETAILS
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Validate an untrusted stored object field by field. */
export function parseViewPreferences(raw: unknown): ViewPreferences {
  if (!isRecord(raw) || raw.version !== VIEW_PREFERENCES_VERSION || !isRecord(raw.preferences)) return DEFAULT_VIEW_PREFERENCES;
  const stored = raw.preferences;
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(DEFAULT_VIEW_PREFERENCES) as (keyof ViewPreferences)[]) {
    const fallback = DEFAULT_VIEW_PREFERENCES[key];
    const value = stored[key];
    if (key === 'features') {
      const features = isRecord(value) ? value : {};
      result.features = Object.freeze(Object.fromEntries((Object.keys(DEFAULT_RENDER_FEATURES) as (keyof RenderFeatures)[])
        .map(name => [name, typeof features[name] === 'boolean' ? features[name] : DEFAULT_RENDER_FEATURES[name]])));
    } else if (key === 'overlays') {
      const overlays = isRecord(value) ? value : {};
      result.overlays = Object.freeze(Object.fromEntries((Object.keys(DEFAULT_SCIENCE_OVERLAYS) as (keyof ScienceOverlays)[])
        .map(name => [name, typeof overlays[name] === 'boolean' ? overlays[name] : DEFAULT_SCIENCE_OVERLAYS[name]])));
    } else if (key === 'adaptiveStrength') result[key] = normalizeAdaptiveStrength(value);
    else if (ENUMS[key]) result[key] = typeof value === 'string' && ENUMS[key]!.includes(value) ? value : fallback;
    else result[key] = typeof value === typeof fallback ? value : fallback;
  }
  return Object.freeze(result) as unknown as ViewPreferences;
}

/** Parse the stored JSON text (null, empty or malformed -> defaults). */
export function decodeViewPreferences(text: string | null | undefined): ViewPreferences {
  if (!text) return DEFAULT_VIEW_PREFERENCES;
  try { return parseViewPreferences(JSON.parse(text)); } catch { return DEFAULT_VIEW_PREFERENCES; }
}

export function encodeViewPreferences(preferences: ViewPreferences): string {
  return JSON.stringify({ version: VIEW_PREFERENCES_VERSION, preferences });
}
