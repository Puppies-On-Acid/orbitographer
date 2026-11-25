/**
 * M5 Package A: suppress the generic WebView2/browser context menu on
 * non-editable application surfaces (Tauri dev and packaged builds alike).
 *
 * Policy (documented in docs/development/m5-package-a-review.md):
 * - Text fields (text-like input, textarea, contenteditable; read-only ones too) keep the
 *   NATIVE menu, so cut/copy/paste/select-all/spelling stay available with the mouse.
 *   Keyboard editing and text selection are never affected anywhere.
 *   Buttons, selects, sliders and plain panel text get no generic menu (it
 *   offered only Back/Refresh/Print/Inspect-style browser actions).
 * - Any element (or ancestor) marked `data-native-context-menu` keeps it too,
 *   for future deliberate opt-ins.
 * - A handler that already called preventDefault() (a legitimate
 *   app-specific menu) is left alone: this listener runs in the bubble phase
 *   on window, after element handlers, and only suppresses the default.
 * - Only the `contextmenu` event is touched. Pointer down/move/up (right-drag
 *   pan and follow release), clicks, wheel, keyboard and touch are unaffected.
 */

/** Minimal element shape so the policy is testable without a DOM. */
export interface ContextTarget {
  tagName?: string;
  isContentEditable?: boolean;
  type?: string;
  readOnly?: boolean;
  disabled?: boolean;
  closest?: (selector: string) => unknown;
}

const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'reset', 'image', 'hidden']);

/** True when the native context menu is useful here (editable text or explicit opt-in). */
export function allowsNativeContextMenu(target: ContextTarget | null | undefined): boolean {
  if (!target) return false;
  if (typeof target.closest === 'function' && target.closest('[data-native-context-menu]')) return true;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? '').toLowerCase();
  if (tag === 'textarea') return !target.disabled;
  if (tag === 'input') return !target.disabled && !NON_TEXT_INPUTS.has((target.type ?? 'text').toLowerCase());
  return false;
}

/** Decide for one contextmenu event (already-prevented events are left alone). */
export function shouldSuppressContextMenu(target: ContextTarget | null | undefined, defaultPrevented: boolean): boolean {
  return !defaultPrevented && !allowsNativeContextMenu(target);
}

/** Install once at startup; returns a disposer. */
export function installContextMenuPolicy(win: Window = window): () => void {
  const listener = (event: MouseEvent) => {
    const target = event.target as ContextTarget | null;
    if (shouldSuppressContextMenu(target, event.defaultPrevented)) event.preventDefault();
  };
  win.addEventListener('contextmenu', listener);
  return () => win.removeEventListener('contextmenu', listener);
}
