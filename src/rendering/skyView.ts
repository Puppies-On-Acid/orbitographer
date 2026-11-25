import { useSyncExternalStore } from 'react';
import type { SkyMode, SkyQuality } from '../domain/galacticSky.ts';
import type { NebulaVisibility } from '../domain/planetaryNebulaInterior.ts';
import type { NebulaPreviewMode } from '../domain/nebulaVolumes.ts';

// M3 Priority 9 Phase B: orrery background mode and Galactic sky quality.
// Galactic is the default; Classic keeps the original 2,200-point field on
// black; Off draws no decorative sky. Like the other display stores this is
// a view preference (saved only by ui/viewPreferenceStorage.ts), never written to journal
// data or the catalog. Changing it never rebuilds the WebGL scene.
// C2: planetary-nebula interior visibility. Natural (default) keeps Phase B's
// display contract; Enhanced is an opt-in presentation aid for interiors only.
// C3: catalogued nebula previews. `illustrative` (default) also draws clearly
// labelled previews of objects whose visibility is predicted or unknown;
// `established` draws only reviewed interiors, boundaries and visible exteriors.
export interface SkyView {
  readonly mode: SkyMode; readonly quality: SkyQuality; readonly nebulaVisibility: NebulaVisibility; readonly nebulaPreviews: NebulaPreviewMode;
}
export const DEFAULT_SKY_VIEW: SkyView = Object.freeze({ mode: 'galactic', quality: 'enhanced', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative' });
let view: SkyView = DEFAULT_SKY_VIEW;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useSkyView = () => useSyncExternalStore(subscribe, () => view, () => DEFAULT_SKY_VIEW);
export function getSkyView(): SkyView { return view; }
export function setSkyView(next: Partial<SkyView>) {
  const merged: SkyView = { mode: next.mode ?? view.mode, quality: next.quality ?? view.quality,
    nebulaVisibility: next.nebulaVisibility ?? view.nebulaVisibility, nebulaPreviews: next.nebulaPreviews ?? view.nebulaPreviews };
  if (merged.mode === view.mode && merged.quality === view.quality && merged.nebulaVisibility === view.nebulaVisibility
    && merged.nebulaPreviews === view.nebulaPreviews) return;
  view = Object.freeze(merged);
  listeners.forEach(listener => listener());
}
