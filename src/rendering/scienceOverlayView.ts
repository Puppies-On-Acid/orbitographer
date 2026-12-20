import { useSyncExternalStore } from 'react';
import { DEFAULT_SCIENCE_OVERLAYS, type ScienceOverlays } from '../domain/viewPreferences.ts';

// Which scientific overlays the orrery draws (Overlays
// panel). All off by default; saved between launches only as a View
// Settings preference (ui/viewPreferenceStorage.ts), never in journal data.
let current: ScienceOverlays = DEFAULT_SCIENCE_OVERLAYS;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useScienceOverlays = () => useSyncExternalStore(subscribe, () => current, () => DEFAULT_SCIENCE_OVERLAYS);
export const scienceOverlays = () => current;
export function setScienceOverlays(next: Partial<ScienceOverlays>) {
  const merged = Object.freeze({ ...current, ...next });
  if ((Object.keys(merged) as (keyof ScienceOverlays)[]).every(k => merged[k] === current[k])) return;
  current = merged;
  listeners.forEach(listener => listener());
}
