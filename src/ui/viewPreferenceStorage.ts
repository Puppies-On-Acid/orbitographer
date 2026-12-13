import { useEffect, useMemo } from 'react';
import type { BodySizeMode, DistanceMode } from '../domain/displayScale.ts';
import type { TextureQuality } from '../domain/textureQuality.ts';
import {
  VIEW_PREFERENCES_KEY, decodeViewPreferences, encodeViewPreferences, type ViewPreferences
} from '../domain/viewPreferences.ts';
import { setAtmosphericDetail, useAtmosphericDetail } from '../rendering/atmosphericDetailView.ts';
import { setPlanetDisplayMode, usePlanetDisplayMode } from '../rendering/planetDisplayView.ts';
import { setBrownDwarfView, useBrownDwarfView } from '../rendering/brownDwarfView.ts';
import { setYoungStarEnvironment, useYoungStarEnvironment } from '../rendering/youngStarView.ts';
import { setEvolvedStarEnvironment, useEvolvedStarEnvironment } from '../rendering/evolvedStarView.ts';
import { setCompactStarEffects, useCompactStarEffects } from '../rendering/compactStarView.ts';
import { setStellarInteractions, useStellarInteractions } from '../rendering/stellarInteractionView.ts';
import { setSkyView, useSkyView } from '../rendering/skyView.ts';
import { setRenderFeatures, useRenderFeatures } from '../rendering/renderFeatureView.ts';

/**
 * v0.5.6 persistent View Settings: storage adapter (validation lives in
 * domain/viewPreferences.ts). Preferences use the WebView's per-origin
 * localStorage, never the journal/catalog database. Storage may be missing
 * or throw (private profile, quota): the app then simply uses defaults.
 */
let restored: ViewPreferences | null = null;

function readStorage(): string | null {
  try { return globalThis.localStorage?.getItem(VIEW_PREFERENCES_KEY) ?? null; } catch { return null; }
}

/** Load, validate and push the saved preferences into every display store.
 * Called once in main.tsx BEFORE the first render, so the first scene is
 * already built with the restored settings (no default-then-restore rebuild). */
export function restoreViewPreferences(): ViewPreferences {
  const preferences = decodeViewPreferences(readStorage());
  setPlanetDisplayMode(preferences.planetDisplayMode);
  setAtmosphericDetail(preferences.atmosphericDetail);
  setBrownDwarfView(preferences.brownDwarfEnhanced);
  setYoungStarEnvironment(preferences.youngStarEnvironment);
  setEvolvedStarEnvironment(preferences.evolvedStarEnvironment);
  setCompactStarEffects(preferences.compactStarEffects);
  setStellarInteractions(preferences.stellarInteractions);
  setSkyView({ mode: preferences.skyMode, quality: preferences.skyQuality,
    nebulaVisibility: preferences.nebulaVisibility, nebulaPreviews: preferences.nebulaPreviews });
  setRenderFeatures(preferences.features);
  restored = preferences;
  return preferences;
}

/** App-owned initial values (restored, or defaults when nothing was restored). */
export function initialViewPreferences(): ViewPreferences {
  return restored ?? decodeViewPreferences(null);
}

/** Save every View Settings value whenever any of them changes. */
export function useViewPreferencePersistence(app: {
  distanceMode: DistanceMode; bodySizeMode: BodySizeMode; adaptiveBodyScaling: boolean; adaptiveStrength: number; showOrbitLines: boolean; showBodyLabels: boolean; textureQuality: TextureQuality;
  showMapBodyLabels: boolean;
  recordBadgeMode: ViewPreferences['recordBadgeMode'];
  workspaceView: ViewPreferences['workspaceView']; cameraRotation: ViewPreferences['cameraRotation']; recordedDataOnly: boolean;
  autoInspectScans: boolean;
}) {
  const planetDisplayMode = usePlanetDisplayMode();
  const atmosphericDetail = useAtmosphericDetail();
  const brownDwarfEnhanced = useBrownDwarfView();
  const youngStarEnvironment = useYoungStarEnvironment();
  const evolvedStarEnvironment = useEvolvedStarEnvironment();
  const compactStarEffects = useCompactStarEffects();
  const stellarInteractions = useStellarInteractions();
  const sky = useSkyView();
  const features = useRenderFeatures();
  const text = useMemo(() => encodeViewPreferences({
    workspaceView: app.workspaceView, distanceMode: app.distanceMode, bodySizeMode: app.bodySizeMode, adaptiveBodyScaling: app.adaptiveBodyScaling, adaptiveStrength: app.adaptiveStrength, showOrbitLines: app.showOrbitLines, showBodyLabels: app.showBodyLabels, showMapBodyLabels: app.showMapBodyLabels,
    cameraRotation: app.cameraRotation, recordedDataOnly: app.recordedDataOnly, autoInspectScans: app.autoInspectScans, recordBadgeMode: app.recordBadgeMode,
    textureQuality: app.textureQuality, planetDisplayMode, atmosphericDetail, brownDwarfEnhanced, youngStarEnvironment, evolvedStarEnvironment,
    compactStarEffects, stellarInteractions, skyMode: sky.mode, skyQuality: sky.quality, nebulaVisibility: sky.nebulaVisibility,
    nebulaPreviews: sky.nebulaPreviews, features
  }), [app.workspaceView, app.distanceMode, app.bodySizeMode, app.adaptiveBodyScaling, app.adaptiveStrength, app.showOrbitLines, app.showBodyLabels, app.showMapBodyLabels, app.cameraRotation, app.recordedDataOnly, app.autoInspectScans, app.recordBadgeMode, app.textureQuality, planetDisplayMode, atmosphericDetail, brownDwarfEnhanced,
    youngStarEnvironment, evolvedStarEnvironment, compactStarEffects, stellarInteractions, sky, features]);
  useEffect(() => {
    try { if (readStorage() !== text) globalThis.localStorage?.setItem(VIEW_PREFERENCES_KEY, text); } catch { /* storage unavailable: keep defaults */ }
  }, [text]);
}
