import { useCallback, useEffect, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import {
  INSPECTOR_SECTIONS_KEY, decodeInspectorSections, encodeInspectorSections, sectionOpen, withSection,
  type InspectorScope, type InspectorSections
} from '../domain/inspectorDisclosure.ts';

/**
 * Issue #178 B: WebView localStorage adapter for remembered Body Inspector
 * disclosure states (validation lives in domain/inspectorDisclosure.ts).
 * Storage may be missing or throw (private profile, quota); the inspector
 * then keeps its defaults for the session.
 */
function readStorage(): string | null {
  try { return globalThis.localStorage?.getItem(INSPECTOR_SECTIONS_KEY) ?? null; } catch { return null; }
}
function writeStorage(prefs: InspectorSections) {
  try { globalThis.localStorage?.setItem(INSPECTOR_SECTIONS_KEY, encodeInspectorSections(prefs)); } catch { /* session only */ }
}

export interface InspectorDisclosure {
  open: boolean;
  onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => void;
}

/**
 * `disclosure(scope, id, defaultOpen)` gives a native <details> its `open`
 * state and `onToggle`. A choice is stored only when it DIFFERS from the
 * effective state: React applying a stored state to a reused <details> (a
 * new body selected) also fires `toggle`, and that must not turn defaults
 * into stored preferences.
 */
export function useInspectorSections() {
  const [prefs, setPrefs] = useState<InspectorSections>(() => decodeInspectorSections(readStorage()));
  // Persist after a change is committed, never inside a state updater (React
  // may run updaters twice; review R178 L1). The restored value is not rewritten.
  const loaded = useRef(prefs);
  useEffect(() => { if (prefs !== loaded.current) writeStorage(prefs); }, [prefs]);
  const disclosure = useCallback((scope: InspectorScope, id: string, defaultOpen: boolean): InspectorDisclosure => {
    const open = sectionOpen(prefs, scope, id, defaultOpen);
    return {
      open,
      onToggle: event => {
        const next = event.currentTarget.open;
        if (next === open) return;
        setPrefs(current => sectionOpen(current, scope, id, defaultOpen) === next ? current : withSection(current, scope, id, next));
      }
    };
  }, [prefs]);
  return disclosure;
}
