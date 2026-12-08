import { useCallback, useEffect, useRef, useState } from 'react';
import {
  WORKSPACE_LAYOUT_KEY, decodeWorkspaceLayout, encodeWorkspaceLayout, effectiveLayout,
  type EffectiveLayout, type WorkspaceLayout
} from '../domain/workspaceLayout.ts';

/**
 * Issue #162: workspace layout persistence (WebView localStorage, like View
 * Settings; never the journal/catalog database). Writes are debounced so a
 * drag or repeated keyboard resize produces one write after it settles, and a
 * pending write is flushed when the window closes.
 */
const WRITE_DELAY_MS = 400;

function readStorage(): string | null {
  try { return globalThis.localStorage?.getItem(WORKSPACE_LAYOUT_KEY) ?? null; } catch { return null; }
}
function writeStorage(text: string): void {
  try { if (readStorage() !== text) globalThis.localStorage?.setItem(WORKSPACE_LAYOUT_KEY, text); } catch { /* storage unavailable: session-only layout */ }
}

/** Viewport size in CSS px, updated at most once per animation frame. */
function useWindowSize(): { width: number; height: number } {
  const [size, setSize] = useState(() => typeof window === 'undefined' ? { width: 1280, height: 800 } : { width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    let frame = 0;
    const update = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        setSize(current => current.width === window.innerWidth && current.height === window.innerHeight
          ? current : { width: window.innerWidth, height: window.innerHeight });
      });
    };
    window.addEventListener('resize', update);
    return () => { window.removeEventListener('resize', update); window.cancelAnimationFrame(frame); };
  }, []);
  return size;
}

export function useWorkspaceLayout(): {
  layout: WorkspaceLayout;
  effective: EffectiveLayout;
  windowWidth: number;
  windowHeight: number;
  update: (change: (layout: WorkspaceLayout) => WorkspaceLayout) => void;
} {
  const [layout, setLayout] = useState<WorkspaceLayout>(() => decodeWorkspaceLayout(readStorage()));
  const { width: windowWidth, height: windowHeight } = useWindowSize();
  const pending = useRef<string | null>(null);
  const timer = useRef(0);
  const update = useCallback((change: (layout: WorkspaceLayout) => WorkspaceLayout) => setLayout(change), []);

  useEffect(() => {
    pending.current = encodeWorkspaceLayout(layout);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (pending.current !== null) writeStorage(pending.current);
      pending.current = null;
    }, WRITE_DELAY_MS);
  }, [layout]);
  useEffect(() => {
    const flush = () => { if (pending.current !== null) { writeStorage(pending.current); pending.current = null; } };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => { flush(); window.removeEventListener('pagehide', flush); window.removeEventListener('beforeunload', flush); window.clearTimeout(timer.current); };
  }, []);
  return { layout, effective: effectiveLayout(layout, windowWidth), windowWidth, windowHeight, update };
}
