import { useSyncExternalStore } from 'react';
import { TERRESTRIAL_LIBRARY_ROOT, hasCompleteTerrestrialLibrary } from '../domain/terrestrialLibrary.ts';

// Whether the hash-verified local Quixel detail library is installed. One
// ephemeral app-wide value read by both renderers (orrery and inspector), so
// they always build identical terrestrial recipes. Never persisted.
let available = false;
let probed = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useTerrestrialLibrary = () => useSyncExternalStore(subscribe, () => available, () => false);

function set(value: boolean) {
  if (value === available) return;
  available = value;
  listeners.forEach(listener => listener());
}

/** Check the local install manifest once (absent library = procedural detail). */
export function probeTerrestrialLibrary(): void {
  if (probed) return;
  probed = true;
  fetch(TERRESTRIAL_LIBRARY_ROOT + 'manifest.json', { cache: 'no-store' })
    .then(response => response.ok ? response.json() as Promise<unknown> : null)
    .then(value => set(hasCompleteTerrestrialLibrary(value)))
    .catch(() => set(false));
}
