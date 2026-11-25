import { useSyncExternalStore } from 'react';
// One ephemeral display choice shared by the orrery and inspector; default OFF
// so a young star always renders as a star alone unless the owner opts in.
// Never written to Scan data or the journal cache.
// (Saved between launches only as a View Settings preference, ui/viewPreferenceStorage.ts.)
let environment = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useYoungStarEnvironment = () => useSyncExternalStore(subscribe, () => environment, () => false);
export function toggleYoungStarEnvironment() { environment = !environment; listeners.forEach(listener => listener()); }
/** Set directly (v0.5.6 persistent View Settings restore); no-op when unchanged. */
export function setYoungStarEnvironment(next: boolean) { if (next !== environment) toggleYoungStarEnvironment(); }
