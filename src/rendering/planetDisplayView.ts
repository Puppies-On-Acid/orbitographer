import { useSyncExternalStore } from 'react';
import type { PlanetDisplayMode } from './planetVisibility.ts';

// Session preference, shared across both renderers and system changes.
// Never written to journal/physical data. Exploration is the app default.
// (Saved between launches only as a View Settings preference, ui/viewPreferenceStorage.ts.)
let mode: PlanetDisplayMode = 'exploration';
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const getPlanetDisplayMode = () => mode;
export const usePlanetDisplayMode = () => useSyncExternalStore(subscribe, getPlanetDisplayMode, () => 'exploration' as const);
export function setPlanetDisplayMode(next: PlanetDisplayMode) {
  if (next === mode) return;
  mode = next;
  listeners.forEach(listener => listener());
}
