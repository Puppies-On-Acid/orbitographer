import { useSyncExternalStore } from 'react';
// Ephemeral, default-OFF display choice for S-type/Carbon/Wolf–Rayet,
// A/B/F supergiant and K/M giant illustrative environments, shared by orrery and inspector.
// Never written to Scan data or the journal cache.
// (Saved between launches only as a View Settings preference, ui/viewPreferenceStorage.ts.)
let environment = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useEvolvedStarEnvironment = () => useSyncExternalStore(subscribe, () => environment, () => false);
export function toggleEvolvedStarEnvironment() { environment = !environment; listeners.forEach(listener => listener()); }
/** Set directly (v0.5.6 persistent View Settings restore); no-op when unchanged. */
export function setEvolvedStarEnvironment(next: boolean) { if (next !== environment) toggleEvolvedStarEnvironment(); }
