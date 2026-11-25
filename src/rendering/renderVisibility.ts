import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

/** WebView2 on Windows may keep document.hidden=false while minimized. Keep
 * native visibility separate from materials; consumers retain their existing
 * hidden-window playback policy without rewriting the simulation UTC. */
export function createVisibilityGate(hidden: () => boolean, minimized: () => Promise<boolean>, changed: () => void) {
  let nativeHidden = false, alive = true, checking = false;
  const visible = () => !hidden() && !nativeHidden;
  const refresh = async () => {
    if (!alive || checking) return;
    checking = true;
    try {
      const value = await minimized();
      if (alive && nativeHidden !== value) { nativeHidden = value; changed(); }
    } catch {
      // Browser-only/denied bridge retains document visibility, never hangs
      // rendering waiting for a desktop permission that might be unavailable.
    } finally { checking = false; }
  };
  return { visible, refresh, dispose: () => { alive = false; } };
}

// One bridge subscription per window, shared by orrery and every preview.
const observers = new Set<() => void>();
let active: ReturnType<typeof createVisibilityGate> | null = null;
let release: (() => void) | null = null;
export function observeRenderVisibility(changed: () => void) {
  observers.add(changed);
  if (!active) {
    const native = isTauri();
    const notify = () => { for (const observer of observers) observer(); };
    const gate = createVisibilityGate(() => document.hidden,
      () => native ? getCurrentWindow().isMinimized() : Promise.resolve(false), notify);
    active = gate;
    const sync = () => { notify(); void gate.refresh(); };
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    // Focus/blur can precede the OS minimize transition. A single slow poll
    // while unfocused also covers taskbar restores without DOM focus events.
    const timer = native ? window.setInterval(() => {
      if (!document.hasFocus() || !gate.visible()) void gate.refresh();
    }, 1000) : null;
    void gate.refresh();
    release = () => {
      gate.dispose();
      if (timer !== null) window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
    };
  }
  return {
    visible: () => active?.visible() ?? !document.hidden,
    dispose: () => {
      observers.delete(changed);
      if (!observers.size) { release?.(); release = null; active = null; }
    }
  };
}
