import { useSyncExternalStore } from 'react';
// M3 Priority 5 Stage B: `Stellar interactions: OFF | Physics-informed
// illustrative AUTO`. Ephemeral and default OFF pending owner visual review;
// never written to Scan data or the journal cache.
// AUTO draws only pairs the conservative screening marks illustrable.
// (Saved between launches only as a View Settings preference, ui/viewPreferenceStorage.ts.)
let auto = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useStellarInteractions = () => useSyncExternalStore(subscribe, () => auto, () => false);
export function setStellarInteractions(value: boolean) {
  if (auto === value) return;
  auto = value;
  listeners.forEach(listener => listener());
}
export function toggleStellarInteractions() { setStellarInteractions(!auto); }
