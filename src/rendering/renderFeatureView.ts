import { useSyncExternalStore } from 'react';
import { DEFAULT_RENDER_FEATURES, type RenderFeature, type RenderFeatures } from '../domain/renderFeatures.ts';

// v0.5.6: independent rendering-feature switches (see domain/renderFeatures.ts
// for what each one removes). Shared by the orrery and the inspector. Like the
// other display stores this is a view preference (saved only by
// ui/viewPreferenceStorage.ts, outside the journal/catalog database),
// never written to journal data or the catalog.
let features: RenderFeatures = DEFAULT_RENDER_FEATURES;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const getRenderFeatures = () => features;
export const useRenderFeatures = () => useSyncExternalStore(subscribe, getRenderFeatures, () => DEFAULT_RENDER_FEATURES);
export function setRenderFeatures(next: Partial<RenderFeatures>) {
  const merged = { ...features, ...next };
  if ((Object.keys(merged) as RenderFeature[]).every(key => merged[key] === features[key])) return;
  features = Object.freeze(merged);
  listeners.forEach(listener => listener());
}
export const setRenderFeature = (feature: RenderFeature, enabled: boolean) => setRenderFeatures({ [feature]: enabled });
