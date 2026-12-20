import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import {
  EMPTY_INSPECTOR_ORDER, EMPTY_INSPECTOR_SECTIONS, INSPECTOR_ORDER_KEY, INSPECTOR_SECTIONS_KEY,
  arrangeSections, columnStarts, decodeInspectorOrder, decodeInspectorSections, encodeInspectorOrder, encodeInspectorSections,
  moveSection, sectionOpen, validSectionId, withOrder, withSection,
  type InspectorOrder, type InspectorOrderScope, type InspectorScope, type InspectorSections
} from '../domain/inspectorDisclosure.ts';

/**
 * WebView localStorage adapter for remembered Body Inspector
 * disclosure states (validation lives in domain/inspectorDisclosure.ts).
 * Adds the remembered menu ORDER and its drag/keyboard controller.
 * Storage may be missing or throw (private profile, quota); the inspector
 * then keeps its defaults for the session.
 */
function readStorage(key: string): string | null {
  try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
}
function writeStorage(key: string, text: string) {
  try { globalThis.localStorage?.setItem(key, text); } catch { /* session only */ }
}

/** "Reset inspector layout" (Settings → View) clears the order AND the open/closed states. */
const resetListeners = new Set<() => void>();
function onLayoutReset(listener: () => void): () => void {
  resetListeners.add(listener);
  return () => { resetListeners.delete(listener); };
}
export function resetInspectorLayout(): void {
  try {
    globalThis.localStorage?.removeItem(INSPECTOR_ORDER_KEY);
    globalThis.localStorage?.removeItem(INSPECTOR_SECTIONS_KEY);
  } catch { /* the in-memory reset below still applies */ }
  for (const listener of [...resetListeners]) listener();
}

export interface InspectorDisclosure {
  open: boolean;
  onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => void;
  /** The menu's stable id, read by the reorder controller. */
  'data-section-id': string;
}

/**
 * `disclosure(scope, id, defaultOpen)` gives a native <details> its `open`
 * state, `onToggle` and its section id. A choice is stored only when it
 * DIFFERS from the effective state: React applying a stored state to a reused
 * <details> (a new body selected) also fires `toggle`, and that must not turn
 * defaults into stored preferences.
 */
export function useInspectorSections() {
  const [prefs, setPrefs] = useState<InspectorSections>(() => decodeInspectorSections(readStorage(INSPECTOR_SECTIONS_KEY)));
  // Persist after a change is committed, never inside a state updater (React
  // may run updaters twice; review R178 L1). The restored value is not rewritten.
  const loaded = useRef(prefs);
  useEffect(() => { if (prefs !== loaded.current) writeStorage(INSPECTOR_SECTIONS_KEY, encodeInspectorSections(prefs)); }, [prefs]);
  useEffect(() => onLayoutReset(() => setPrefs(EMPTY_INSPECTOR_SECTIONS)), []);
  const disclosure = useCallback((scope: InspectorScope, id: string, defaultOpen: boolean): InspectorDisclosure => {
    const open = sectionOpen(prefs, scope, id, defaultOpen);
    return {
      open,
      onToggle: event => {
        const next = event.currentTarget.open;
        if (next === open) return;
        setPrefs(current => sectionOpen(current, scope, id, defaultOpen) === next ? current : withSection(current, scope, id, next));
      },
      'data-section-id': id
    };
  }, [prefs]);
  return disclosure;
}

function useInspectorOrder() {
  const [order, setOrder] = useState<InspectorOrder>(() => decodeInspectorOrder(readStorage(INSPECTOR_ORDER_KEY)));
  const loaded = useRef(order);
  useEffect(() => { if (order !== loaded.current) writeStorage(INSPECTOR_ORDER_KEY, encodeInspectorOrder(order)); }, [order]);
  useEffect(() => onLayoutReset(() => setOrder(EMPTY_INSPECTOR_ORDER)), []);
  return [order, setOrder] as const;
}

interface GridItem { el: HTMLElement; id: string | null }
/** The stack's real items: `inspector-flow` wrappers (display: contents) are looked through. */
function gridItems(grid: HTMLElement): GridItem[] {
  const items: GridItem[] = [];
  const visit = (parent: Element) => {
    for (const child of Array.from(parent.children)) {
      if (!(child instanceof HTMLElement) || child.hasAttribute('data-drop-indicator')) continue;
      if (child.classList.contains('inspector-flow')) { visit(child); continue; }
      const id = child.dataset.sectionId;
      items.push({ el: child, id: id && validSectionId(id) ? id : null });
    }
  };
  visit(grid);
  return items;
}
const presentIds = (items: readonly GridItem[]) => items.flatMap(item => item.id ? [item.id] : []);
/** Notes and messages that are not menus stay after every menu, in document order. */
const UNPLACED_ORDER = 100_000;
const KEY_SHORTCUTS = 'Alt+Shift+ArrowUp Alt+Shift+ArrowDown Alt+Shift+Home Alt+Shift+End';

/** The column count the container queries chose for `.inspector-columns`. */
function columnCount(stack: HTMLElement): number {
  const box = stack.closest<HTMLElement>('.inspector-columns');
  return box ? Number.parseInt(getComputedStyle(box).columnCount, 10) || 1 : 1;
}

/** CSS `order` for every cell and a forced column break before each column's
 * first menu (layout only; nothing is re-rendered). Repeated menus of one id
 * (several interaction panels) stay together in document order. */
function applyOrder(items: readonly GridItem[], arranged: readonly string[], columns: number) {
  const rank = new Map(arranged.map((id, index) => [id, index] as const));
  const seen = new Map<string, number>();
  const placed: { el: HTMLElement; value: number; dom: number }[] = [];
  for (const [dom, item] of items.entries()) {
    let value = UNPLACED_ORDER;
    if (item.id !== null && rank.has(item.id)) {
      const repeat = seen.get(item.id) ?? 0;
      seen.set(item.id, repeat + 1);
      value = rank.get(item.id)! * 100 + Math.min(repeat, 99);
      const summary = item.el.querySelector(':scope > summary');
      if (summary && summary.getAttribute('aria-keyshortcuts') !== KEY_SHORTCUTS) summary.setAttribute('aria-keyshortcuts', KEY_SHORTCUTS);
    }
    if (item.el.style.order !== String(value)) item.el.style.order = String(value);
    placed.push({ el: item.el, value, dom });
  }
  placed.sort((a, b) => a.value - b.value || a.dom - b.dom);
  const starts = new Set(columnStarts(placed.length, columns));
  for (const [index, { el }] of placed.entries()) {
    const next = starts.has(index) ? 'column' : '';
    if (el.style.breakBefore !== next) el.style.breakBefore = next;
  }
}

/** A menu's spoken name: its title without the count beside it. */
function menuLabel(el: HTMLElement): string {
  const summary = el.querySelector(':scope > summary');
  if (!summary) return 'Menu';
  const copy = summary.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.inspector-count').forEach(count => count.remove());
  return copy.textContent?.replace(/\s+/g, ' ').trim() || 'Menu';
}

export interface DropIndicator { left: number; top: number; width: number; height: number }

/** Pointer movement (CSS px) before a press on a title bar becomes a drag; below it, a click opens or closes the menu. */
export const DRAG_THRESHOLD_PX = 6;
const EDGE_SCROLL_PX = 40;
const EDGE_SCROLL_STEP = 16;

/**
 * Reorder the inspector's menus by dragging a title bar (mouse,
 * pen or touch) or with Alt+Shift+Arrow / Home / End on a focused title bar.
 * The order is saved per body category (`scope`). Returns a callback ref for
 * the grid, the drop indicator to draw and the text for a polite live region.
 *
 * Known limitation: CSS `order` changes the visual order only, so Tab still
 * moves through the menus in their default order.
 */
export function useInspectorReorder(scope: InspectorOrderScope) {
  const [order, setOrder] = useInspectorOrder();
  const [grid, setGrid] = useState<HTMLElement | null>(null);
  const [indicator, setIndicator] = useState<DropIndicator | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const latest = useRef({ scope, order });
  latest.current = { scope, order };

  const arrangedNow = useCallback((target: HTMLElement) => {
    const items = gridItems(target);
    return { items, ids: arrangeSections(latest.current.order[latest.current.scope], presentIds(items)) };
  }, []);

  // Apply when the order or the body category changes, and whenever menus are
  // added, removed or moved in the DOM (a child component can render a menu
  // later without App re-rendering). Observer callbacks run before paint.
  const apply = useCallback((target: HTMLElement) => {
    const { items, ids } = arrangedNow(target);
    applyOrder(items, ids, columnCount(target));
  }, [arrangedNow]);
  useLayoutEffect(() => { if (grid) apply(grid); }, [grid, order, scope, apply]);
  useEffect(() => {
    if (!grid) return;
    const observer = new MutationObserver(mutations => {
      if (!mutations.some(mutation => mutation.target === grid || (mutation.target as Element).classList?.contains('inspector-flow'))) return;
      apply(grid);
    });
    observer.observe(grid, { childList: true, subtree: true });
    // The column count follows the pane width (container queries): re-split when it changes.
    const box = grid.closest('.inspector-columns');
    let columns = columnCount(grid);
    const resize = new ResizeObserver(() => {
      const next = columnCount(grid);
      if (next !== columns) { columns = next; apply(grid); }
    });
    if (box) resize.observe(box);
    return () => { observer.disconnect(); resize.disconnect(); };
  }, [grid, apply]);

  useEffect(() => {
    if (!grid) return;
    const scroller = grid.closest<HTMLElement>('.inspector-scroll');
    let press: { id: string; el: HTMLElement; summary: HTMLElement; x: number; y: number; pointerId: number } | null = null;
    let dragging = false;
    let target: number | null = null;
    // After Escape cancels a drag, the release that follows must not toggle the menu either.
    let swallowRelease: number | null = null;

    const save = (el: HTMLElement, ids: readonly string[], next: readonly string[]) => {
      if (next === ids) return;
      const id = el.dataset.sectionId!;
      setOrder(current => withOrder(current, latest.current.scope, next));
      setAnnouncement(`${menuLabel(el)} moved to position ${next.indexOf(id) + 1} of ${next.length}.`);
    };
    // A drag must not also open or close the menu: swallow the click that follows the release.
    const swallowClick = () => {
      const stop = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
      window.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
    };
    const finish = (commit: boolean) => {
      if (press && dragging) {
        press.el.removeAttribute('data-dragging');
        document.documentElement.classList.remove('is-dragging-menu');
        try { press.summary.releasePointerCapture(press.pointerId); } catch { /* already released */ }
        if (commit && target !== null) {
          const { ids } = arrangedNow(grid);
          save(press.el, ids, moveSection(ids, press.id, target));
        }
      }
      press = null;
      dragging = false;
      target = null;
      setIndicator(null);
    };

    /** The insertion index among the other menus, and where to draw the indicator. */
    const dropAt = (x: number, y: number): { index: number; bar: DropIndicator } | null => {
      if (!press) return null;
      const own = press.el.getBoundingClientRect();
      if (x >= own.left && x <= own.right && y >= own.top && y <= own.bottom) return null;
      const { items, ids } = arrangedNow(grid);
      let best: { id: string; rect: DOMRect } | null = null;
      let bestDistance = Infinity;
      for (const item of items) {
        if (item.id === null || item.id === press.id) continue;
        const rect = item.el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
        const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) { bestDistance = distance; best = { id: item.id, rect }; }
      }
      if (!best) return null;
      // Owner review 2026-12-19: one indicator for every column count, a horizontal line on the edge of the
      // menu under the pointer: above it (upper half) = the dragged menu goes before this one; below it
      // (lower half) = it goes right after it. Menus read top to bottom, then left to right, so "after"
      // is the space below the menu (or the top of the next column).
      const { rect } = best;
      const before = y < rect.top + rect.height / 2;
      const rest = ids.filter(id => id !== press!.id);
      const index = rest.indexOf(best.id) + (before ? 0 : 1);
      const group = items.filter(item => item.id === best!.id).map(item => item.el.getBoundingClientRect());
      const target = (before ? group[0] : group.at(-1)) ?? rect;
      const gap = (parseFloat(getComputedStyle(grid).rowGap) || 0) / 2;
      // The stack is split across columns; the indicator is placed in the unsplit .inspector-grid around it.
      const g = (grid.closest('.inspector-grid') ?? grid).getBoundingClientRect();
      const edge = before ? target.top - gap : target.bottom + gap;
      const bar = { left: target.left - g.left, width: target.width, height: 3, top: edge - g.top - 1.5 };
      return { index, bar };
    };

    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || press) return;
      const origin = event.target as Element;
      const summary = origin.closest?.('summary');
      const control = origin.closest?.('button, a, input, select, textarea');
      if (!summary || (control && summary.contains(control))) return;
      const el = summary.parentElement;
      if (!(el instanceof HTMLElement) || !(summary instanceof HTMLElement)) return;
      const item = gridItems(grid).find(candidate => candidate.el === el);
      if (!item?.id) return;
      press = { id: item.id, el, summary, x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    };
    const onMove = (event: PointerEvent) => {
      if (!press || event.pointerId !== press.pointerId) return;
      if (!dragging) {
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_THRESHOLD_PX) return;
        dragging = true;
        try { press.summary.setPointerCapture(press.pointerId); } catch { /* window listeners still follow */ }
        press.el.setAttribute('data-dragging', '');
        document.documentElement.classList.add('is-dragging-menu');
        window.getSelection()?.removeAllRanges();
      }
      event.preventDefault();
      if (scroller) {
        const edge = scroller.getBoundingClientRect();
        if (event.clientY < edge.top + EDGE_SCROLL_PX) scroller.scrollTop -= EDGE_SCROLL_STEP;
        else if (event.clientY > edge.bottom - EDGE_SCROLL_PX) scroller.scrollTop += EDGE_SCROLL_STEP;
      }
      const drop = dropAt(event.clientX, event.clientY);
      target = drop?.index ?? null;
      setIndicator(drop?.bar ?? null);
    };
    const onUp = (event: PointerEvent) => {
      if (swallowRelease === event.pointerId) { swallowRelease = null; swallowClick(); return; }
      if (!press || event.pointerId !== press.pointerId) return;
      if (dragging) { finish(true); swallowClick(); } else press = null;
    };
    const onCancel = (event: PointerEvent) => { if (press && event.pointerId === press.pointerId) finish(false); };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !dragging || !press) return;
      event.preventDefault();
      event.stopPropagation();
      swallowRelease = press.pointerId;
      finish(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
      const step = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1
        : event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1
          : event.key === 'Home' ? -Infinity : event.key === 'End' ? Infinity : 0;
      if (step === 0) return;
      const summary = (event.target as Element).closest?.('summary');
      const el = summary?.parentElement;
      if (!(el instanceof HTMLElement) || !(summary instanceof HTMLElement)) return;
      const { items, ids } = arrangedNow(grid);
      const id = items.find(candidate => candidate.el === el)?.id;
      if (!id) return;
      event.preventDefault();
      const from = ids.indexOf(id);
      const to = step === -Infinity ? 0 : step === Infinity ? ids.length - 1 : from + step;
      const next = moveSection(ids, id, to);
      if (next === ids) {
        setAnnouncement(`${menuLabel(el)} is already ${from === 0 ? 'first' : 'last'} (position ${from + 1} of ${ids.length}).`);
        return;
      }
      save(el, ids, next);
      requestAnimationFrame(() => summary.scrollIntoView({ block: 'nearest' }));
    };

    grid.addEventListener('pointerdown', onDown);
    grid.addEventListener('keydown', onKey);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onEscape, true);
    return () => {
      finish(false);
      grid.removeEventListener('pointerdown', onDown);
      grid.removeEventListener('keydown', onKey);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onEscape, true);
    };
  }, [grid, arrangedNow, setOrder]);

  return { gridRef: setGrid, indicator, announcement };
}
