import { useSyncExternalStore } from 'react';
// One ephemeral display choice for both renderers; never written to Scan data.
// (Saved between launches only as a View Settings preference, ui/viewPreferenceStorage.ts.)
let enhanced = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useBrownDwarfView = () => useSyncExternalStore(subscribe, () => enhanced, () => false);
export function toggleBrownDwarfView() { enhanced = !enhanced; listeners.forEach(listener => listener()); }
/** Set directly (v0.5.6 persistent View Settings restore); no-op when unchanged. */
export function setBrownDwarfView(next: boolean) { if (next !== enhanced) toggleBrownDwarfView(); }
