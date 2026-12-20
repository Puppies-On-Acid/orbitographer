import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { BodySizeMode, DistanceMode } from '../domain/displayScale.ts';
import type { TextureQuality } from '../domain/textureQuality.ts';
import {
  DEFAULT_INTERFACE_TEXT_SIZE, VIEW_PREFERENCES_KEY, decodeViewPreferences, encodeViewPreferences,
  type InterfaceTextSize, type ViewPreferences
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
import { setScienceOverlays, useScienceOverlays } from '../rendering/scienceOverlayView.ts';
import { setStellarDetail, useStellarDetail } from '../rendering/stellarDetailView.ts';
import { SETTINGS_CATEGORY_KEY, decodeSettingsCategory, type SettingsCategory } from '../domain/settingsModel.ts';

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

/**
 * Interface text size store. The size is applied as the root
 * element's `data-text-size` attribute, which tokens.css turns into
 * `--ob-text-scale` (every text token and text-holding height follows it).
 * Normal removes the attribute, so a page that never restores preferences
 * (DEV review routes, the browser demo before restore) is Normal.
 */
let textSize: InterfaceTextSize = DEFAULT_INTERFACE_TEXT_SIZE;
const textSizeListeners = new Set<() => void>();
const subscribeTextSize = (listener: () => void) => { textSizeListeners.add(listener); return () => { textSizeListeners.delete(listener); }; };
export const getInterfaceTextSize = () => textSize;
export const useInterfaceTextSize = () => useSyncExternalStore(subscribeTextSize, getInterfaceTextSize, () => DEFAULT_INTERFACE_TEXT_SIZE);
export function applyInterfaceTextSize(next: InterfaceTextSize): void {
  const root = globalThis.document?.documentElement;
  if (root) {
    if (next === DEFAULT_INTERFACE_TEXT_SIZE) root.removeAttribute('data-text-size');
    else root.setAttribute('data-text-size', next);
  }
  if (next === textSize) return;
  textSize = next;
  textSizeListeners.forEach(listener => listener());
}

/**
 * Push the display-store preferences present in `values` into their shared
 * stores (the app-owned ones, such as distance and sizes, are React state in
 * App and not handled here). Used by the restore at launch and by the
 * Settings panel's resets; absent keys are left alone.
 */
export function applyStoreViewPreferences(values: Partial<ViewPreferences>): void {
  if (values.interfaceTextSize !== undefined) applyInterfaceTextSize(values.interfaceTextSize);
  if (values.planetDisplayMode !== undefined) setPlanetDisplayMode(values.planetDisplayMode);
  if (values.atmosphericDetail !== undefined) setAtmosphericDetail(values.atmosphericDetail);
  if (values.brownDwarfEnhanced !== undefined) setBrownDwarfView(values.brownDwarfEnhanced);
  if (values.stellarDetail !== undefined) setStellarDetail(values.stellarDetail);
  if (values.youngStarEnvironment !== undefined) setYoungStarEnvironment(values.youngStarEnvironment);
  if (values.evolvedStarEnvironment !== undefined) setEvolvedStarEnvironment(values.evolvedStarEnvironment);
  if (values.compactStarEffects !== undefined) setCompactStarEffects(values.compactStarEffects);
  if (values.stellarInteractions !== undefined) setStellarInteractions(values.stellarInteractions);
  const sky = {
    ...(values.skyMode !== undefined && { mode: values.skyMode }),
    ...(values.skyQuality !== undefined && { quality: values.skyQuality }),
    ...(values.nebulaVisibility !== undefined && { nebulaVisibility: values.nebulaVisibility }),
    ...(values.nebulaPreviews !== undefined && { nebulaPreviews: values.nebulaPreviews })
  };
  if (Object.keys(sky).length > 0) setSkyView(sky);
  if (values.features !== undefined) setRenderFeatures(values.features);
  if (values.overlays !== undefined) setScienceOverlays(values.overlays);
}

/** Load, validate and push the saved preferences into every display store.
 * Called once in main.tsx BEFORE the first render, so the first scene is
 * already built with the restored settings (no default-then-restore rebuild). */
export function restoreViewPreferences(): ViewPreferences {
  const preferences = decodeViewPreferences(readStorage());
  applyStoreViewPreferences(preferences);
  restored = preferences;
  return preferences;
}

/** The last-open Settings category (its own key; unknown values fall back to View). */
export function readSettingsCategory(): SettingsCategory {
  try { return decodeSettingsCategory(globalThis.localStorage?.getItem(SETTINGS_CATEGORY_KEY)); } catch { return decodeSettingsCategory(null); }
}
export function writeSettingsCategory(category: SettingsCategory): void {
  try { globalThis.localStorage?.setItem(SETTINGS_CATEGORY_KEY, category); } catch { /* session-only */ }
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
  const stellarDetail = useStellarDetail();
  const youngStarEnvironment = useYoungStarEnvironment();
  const evolvedStarEnvironment = useEvolvedStarEnvironment();
  const compactStarEffects = useCompactStarEffects();
  const stellarInteractions = useStellarInteractions();
  const sky = useSkyView();
  const features = useRenderFeatures();
  const overlays = useScienceOverlays();
  const interfaceTextSize = useInterfaceTextSize();
  const text = useMemo(() => encodeViewPreferences({
    workspaceView: app.workspaceView, distanceMode: app.distanceMode, bodySizeMode: app.bodySizeMode, adaptiveBodyScaling: app.adaptiveBodyScaling, adaptiveStrength: app.adaptiveStrength, showOrbitLines: app.showOrbitLines, showBodyLabels: app.showBodyLabels, showMapBodyLabels: app.showMapBodyLabels,
    interfaceTextSize, cameraRotation: app.cameraRotation, recordedDataOnly: app.recordedDataOnly, autoInspectScans: app.autoInspectScans, recordBadgeMode: app.recordBadgeMode,
    textureQuality: app.textureQuality, planetDisplayMode, atmosphericDetail, brownDwarfEnhanced, stellarDetail, youngStarEnvironment, evolvedStarEnvironment,
    compactStarEffects, stellarInteractions, skyMode: sky.mode, skyQuality: sky.quality, nebulaVisibility: sky.nebulaVisibility,
    nebulaPreviews: sky.nebulaPreviews, features, overlays
  }), [app.workspaceView, app.distanceMode, app.bodySizeMode, app.adaptiveBodyScaling, app.adaptiveStrength, app.showOrbitLines, app.showBodyLabels, app.showMapBodyLabels, app.cameraRotation, app.recordedDataOnly, app.autoInspectScans, app.recordBadgeMode, app.textureQuality, planetDisplayMode, atmosphericDetail, brownDwarfEnhanced,
    stellarDetail, youngStarEnvironment, evolvedStarEnvironment, compactStarEffects, stellarInteractions, sky, features, overlays, interfaceTextSize]);
  useEffect(() => {
    try { if (readStorage() !== text) globalThis.localStorage?.setItem(VIEW_PREFERENCES_KEY, text); } catch { /* storage unavailable: keep defaults */ }
  }, [text]);
}
