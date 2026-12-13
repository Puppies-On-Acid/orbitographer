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

export interface ViewPreferences {
  readonly workspaceView: WorkspaceView;
  readonly distanceMode: DistanceMode;
  readonly bodySizeMode: BodySizeMode;
  readonly adaptiveBodyScaling: boolean;
  readonly adaptiveStrength: number;
  readonly showOrbitLines: boolean;
  readonly recordedDataOnly: boolean;
  /** Issue #178: select newly scanned or mapped planets/moons for the inspector (independent of discovery framing). */
  readonly autoInspectScans: boolean;
  readonly recordBadgeMode: RecordBadgeMode;
  readonly showBodyLabels: boolean;
  readonly showMapBodyLabels: boolean;
  readonly cameraRotation: CameraRotationMode;
  /** Requested quality (High may still fall back to Standard without verified assets). */
  readonly textureQuality: TextureQuality;
  readonly planetDisplayMode: 'exploration' | 'physical';
  readonly atmosphericDetail: AtmosphericDetail;
  readonly brownDwarfEnhanced: boolean;
  readonly youngStarEnvironment: boolean;
  readonly evolvedStarEnvironment: boolean;
  readonly compactStarEffects: boolean;
  readonly stellarInteractions: boolean;
  readonly skyMode: SkyMode;
  readonly skyQuality: SkyQuality;
  readonly nebulaVisibility: NebulaVisibility;
  readonly nebulaPreviews: NebulaPreviewMode;
  readonly features: RenderFeatures;
}

/** The application defaults (identical to every store's own default). */
export const DEFAULT_VIEW_PREFERENCES: ViewPreferences = Object.freeze({
  workspaceView: 'orrery', distanceMode: 'logarithmic', bodySizeMode: 'exaggerated', adaptiveBodyScaling: false, adaptiveStrength: DEFAULT_ADAPTIVE_STRENGTH, showOrbitLines: true, showBodyLabels: false, showMapBodyLabels: true, recordedDataOnly: false, autoInspectScans: true, cameraRotation: 'unrestricted',
  recordBadgeMode: 'notable',
  textureQuality: DEFAULT_TEXTURE_QUALITY, planetDisplayMode: 'exploration', atmosphericDetail: DEFAULT_ATMOSPHERIC_DETAIL,
  brownDwarfEnhanced: false, youngStarEnvironment: false, evolvedStarEnvironment: false, compactStarEffects: false, stellarInteractions: false,
  skyMode: 'galactic', skyQuality: 'enhanced', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative',
  features: DEFAULT_RENDER_FEATURES
});

const ENUMS: { readonly [K in keyof ViewPreferences]?: readonly string[] } = {
  workspaceView: ['orrery', 'system-map'], cameraRotation: ['unrestricted', 'restricted'],
  recordBadgeMode: RECORD_BADGE_MODES,
  distanceMode: ['logarithmic', 'linear'], bodySizeMode: ['exaggerated', 'real'], textureQuality: TEXTURE_QUALITIES,
  planetDisplayMode: ['exploration', 'physical'], atmosphericDetail: ['natural', 'enhanced'], skyMode: ['galactic', 'classic', 'off'], skyQuality: ['basic', 'enhanced'],
  nebulaVisibility: ['natural', 'enhanced'], nebulaPreviews: ['illustrative', 'established']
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
