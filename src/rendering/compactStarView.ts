import { useSyncExternalStore } from 'react';
// Ephemeral, default-OFF display choice for the batch-6 illustrative effects:
// the O-star radiation-driven wind and the schematic brightness variation of
// the V-class white dwarfs (DAV, DBV, DOV, DCV). Shared by orrery and
// inspector; never written to Scan data or the journal cache.
// (Saved between launches only as a View Settings preference, ui/viewPreferenceStorage.ts.)
let effects = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useCompactStarEffects = () => useSyncExternalStore(subscribe, () => effects, () => false);
export function toggleCompactStarEffects() { effects = !effects; listeners.forEach(listener => listener()); }
/** Set directly (v0.5.6 persistent View Settings restore); no-op when unchanged. */
export function setCompactStarEffects(next: boolean) { if (next !== effects) toggleCompactStarEffects(); }
