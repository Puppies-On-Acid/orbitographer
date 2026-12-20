import { useSyncExternalStore } from 'react';
import type { StellarDetail } from '../domain/stellarAppearanceMode.ts';
import { DEFAULT_STELLAR_DETAIL } from '../domain/stellarAppearanceMode.ts';
import { getRenderFeatures } from './renderFeatureView.ts';

// Natural / Enhanced stellar detail. Display interpretation only:
// shared by the orrery and the inspector, never part of modeled activity state, event
// timing, eligibility or any physical quantity. Saved with the other View Settings.
let detail: StellarDetail = DEFAULT_STELLAR_DETAIL;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const getStellarDetail = () => detail;
export const useStellarDetail = () => useSyncExternalStore(subscribe, getStellarDetail, () => DEFAULT_STELLAR_DETAIL);
export function setStellarDetail(next: StellarDetail) {
  if (next === detail) return;
  detail = next;
  listeners.forEach(listener => listener());
}

/** Per-frame display inputs for stellar activity (one reused object; no per-frame allocation). */
const display = { enhanced: false, transients: true };
export function currentStellarDisplay(): { enhanced: boolean; transients: boolean } {
  display.enhanced = detail === 'enhanced';
  display.transients = getRenderFeatures().stellarTransients;
  return display;
}
