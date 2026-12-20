import type { BodyNode } from './types.ts';
import { isAsteroidBeltCluster } from './orbitingBands.ts';

/**
 * Remembered Body Inspector disclosure states.
 *
 * Preferences are kept per body CATEGORY and stable section ID, never per
 * body or per system, in the WebView's localStorage (ui adapter), never the
 * journal/catalog database. Both expanded and collapsed choices are stored;
 * a section that is absent on one body keeps its saved state for the next
 * body that has it. Sections never touched keep their existing default.
 *
 * Categories: stars; planets and moons (shared); barycentres; asteroid belt
 * clusters; and `other` for any other or unknown body kind (no guessed
 * classification). The Encounter forecast panel is system-wide, so it has its
 * own `system` scope that does not depend on the selected body.
 */
export const INSPECTOR_SECTIONS_KEY = 'orbitographer.inspectorSections';
const VERSION = 1;
export const INSPECTOR_SCOPES = ['star', 'planet', 'barycentre', 'belt', 'other', 'system'] as const;
export type InspectorScope = typeof INSPECTOR_SCOPES[number];
export type InspectorSections = Readonly<Partial<Record<InspectorScope, Readonly<Record<string, boolean>>>>>;
export const EMPTY_INSPECTOR_SECTIONS: InspectorSections = Object.freeze({});

/** Bounds against a corrupted or hostile stored value. */
const MAX_SECTIONS_PER_SCOPE = 64;
const SECTION_ID = /^[a-z][a-z0-9-]*(?::[A-Za-z0-9 &/,'()+.-]{1,60})?$/;

export function inspectorScope(body: BodyNode): Exclude<InspectorScope, 'system'> {
  if (isAsteroidBeltCluster(body)) return 'belt';
  switch (body.kind) {
    case 'Star': return 'star';
    case 'Planet': return 'planet';
    case 'Barycentre': return 'barycentre';
    default: return 'other';
  }
}

/** Stable section identifiers. Report sections and discovery groups use their
 * (stable, English) titles; fixed panels have fixed IDs. */
export const sectionId = {
  report: (title: string) => 'report:' + title,
  discovery: (group: string) => 'discovery:' + group,
  records: 'records', modelNotes: 'model-notes', interactions: 'interactions', gravity: 'gravity', habitableZone: 'habitable-zone',
  gggEvidence: 'ggg-evidence', rawJournal: 'raw-journal', encounters: 'encounters',
  /** Spansh community details (always shown open; ordered, never stored as a disclosure). */
  community: 'community'
} as const;

export function validSectionId(id: string): boolean {
  return id.length <= 80 && SECTION_ID.test(id);
}

/** The effective state: the saved choice, else the section's own default. */
export function sectionOpen(prefs: InspectorSections, scope: InspectorScope, id: string, defaultOpen: boolean): boolean {
  return prefs[scope]?.[id] ?? defaultOpen;
}

/** Record a user's choice. Returns the same object when nothing changes. */
export function withSection(prefs: InspectorSections, scope: InspectorScope, id: string, open: boolean): InspectorSections {
  if (!validSectionId(id) || prefs[scope]?.[id] === open) return prefs;
  const current = { ...(prefs[scope] ?? {}) };
  // At the bound, forget the oldest stored choice rather than refusing the new
  // one (a refused choice would leave the section unable to change; R178 L1).
  if (!(id in current)) {
    const keys = Object.keys(current);
    for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_SECTIONS_PER_SCOPE + 1))) delete current[stale];
  }
  return { ...prefs, [scope]: { ...current, [id]: open } };
}

/** Validate stored data field by field; malformed or older data is dropped
 * safely (unknown scopes, invalid IDs, non-boolean values). */
export function decodeInspectorSections(text: string | null): InspectorSections {
  if (!text) return EMPTY_INSPECTOR_SECTIONS;
  let data: unknown;
  try { data = JSON.parse(text); } catch { return EMPTY_INSPECTOR_SECTIONS; }
  if (!data || typeof data !== 'object' || (data as { version?: unknown }).version !== VERSION) return EMPTY_INSPECTOR_SECTIONS;
  const scopes = (data as { scopes?: unknown }).scopes;
  if (!scopes || typeof scopes !== 'object' || Array.isArray(scopes)) return EMPTY_INSPECTOR_SECTIONS;
  const result: Partial<Record<InspectorScope, Record<string, boolean>>> = {};
  for (const scope of INSPECTOR_SCOPES) {
    const entries = (scopes as Record<string, unknown>)[scope];
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
    const kept = Object.entries(entries as Record<string, unknown>)
      .filter(([id, open]) => validSectionId(id) && typeof open === 'boolean')
      .slice(0, MAX_SECTIONS_PER_SCOPE);
    if (kept.length) result[scope] = Object.fromEntries(kept) as Record<string, boolean>;
  }
  return result;
}

export function encodeInspectorSections(prefs: InspectorSections): string {
  return JSON.stringify({ version: VERSION, scopes: prefs });
}

/**
 * The order of the Body Inspector's
 * menus, chosen by dragging a menu's title bar or with Alt+Shift+Arrow keys.
 *
 * One saved order per body category (stars, planets and moons, barycentres,
 * belt clusters, other), never per body or per system, in the WebView's
 * localStorage beside the disclosure states. System-wide menus (Encounter
 * forecast) sit in every body's grid, so each category's order includes them.
 * The order is layout only: it never changes what a menu shows.
 *
 * A saved list may name menus the current body does not have (they keep their
 * place for the next body that has them). A menu that was never placed keeps
 * its default position after the menus that precede it by default.
 */
export const INSPECTOR_ORDER_KEY = 'orbitographer.inspectorOrder';
const ORDER_VERSION = 1;
export type InspectorOrderScope = Exclude<InspectorScope, 'system'>;
export const INSPECTOR_ORDER_SCOPES: readonly InspectorOrderScope[] = INSPECTOR_SCOPES.filter(
  (scope): scope is InspectorOrderScope => scope !== 'system');
export type InspectorOrder = Readonly<Partial<Record<InspectorOrderScope, readonly string[]>>>;
export const EMPTY_INSPECTOR_ORDER: InspectorOrder = Object.freeze({});

/** Insert each id of `reference` that `into` lacks right after the last of the
 * ids that precede it in `reference` (at the start when none is placed), so a
 * menu that defaults after others never jumps ahead of them. */
function insertMissing(into: string[], reference: readonly string[]): string[] {
  const result = [...into];
  const placed = new Set(result);
  for (let index = 0; index < reference.length; index += 1) {
    const id = reference[index]!;
    if (placed.has(id)) continue;
    let at = 0;
    for (let before = 0; before < index; before += 1) at = Math.max(at, result.indexOf(reference[before]!) + 1);
    result.splice(at, 0, id);
    placed.add(id);
  }
  return result;
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

/**
 * The displayed order of the menus present now (`present` in default order):
 * saved menus in their saved order, unplaced menus next to their default
 * predecessor. Saved ids that are not present are skipped.
 */
export function arrangeSections(saved: readonly string[] | undefined, present: readonly string[]): string[] {
  const shown = unique(present);
  const visible = new Set(shown);
  return insertMissing(unique(saved ?? []).filter(id => visible.has(id)), shown);
}

/** Move one menu to `toIndex` of an arranged list (clamped). Returns the same
 * array when nothing changes. */
export function moveSection(arranged: readonly string[], id: string, toIndex: number): readonly string[] {
  const from = arranged.indexOf(id);
  if (from < 0) return arranged;
  const rest = arranged.filter(item => item !== id);
  const to = Math.max(0, Math.min(rest.length, Math.round(toIndex)));
  if (to === from) return arranged;
  rest.splice(to, 0, id);
  return rest;
}

/**
 * Save a new visible order for one category. Saved menus that are not shown
 * now keep their place relative to their saved neighbours; at the bound the
 * hidden menus furthest down are forgotten first, never a shown one.
 */
export function withOrder(order: InspectorOrder, scope: InspectorOrderScope, visible: readonly string[]): InspectorOrder {
  const shown = unique(visible).filter(validSectionId);
  let merged = insertMissing(shown, unique(order[scope] ?? []).filter(validSectionId));
  if (merged.length > MAX_SECTIONS_PER_SCOPE) {
    const keep = new Set(shown);
    let spare = MAX_SECTIONS_PER_SCOPE - keep.size;
    merged = merged.filter(id => keep.has(id) || spare-- > 0).slice(0, MAX_SECTIONS_PER_SCOPE);
  }
  const current = order[scope];
  if (current && current.length === merged.length && current.every((id, index) => id === merged[index])) return order;
  return { ...order, [scope]: Object.freeze(merged) };
}

/** Validate a stored order field by field: unknown categories, invalid or
 * repeated ids and anything beyond the bound are dropped. */
export function decodeInspectorOrder(text: string | null): InspectorOrder {
  if (!text) return EMPTY_INSPECTOR_ORDER;
  let data: unknown;
  try { data = JSON.parse(text); } catch { return EMPTY_INSPECTOR_ORDER; }
  if (!data || typeof data !== 'object' || (data as { version?: unknown }).version !== ORDER_VERSION) return EMPTY_INSPECTOR_ORDER;
  const scopes = (data as { scopes?: unknown }).scopes;
  if (!scopes || typeof scopes !== 'object' || Array.isArray(scopes)) return EMPTY_INSPECTOR_ORDER;
  const result: Partial<Record<InspectorOrderScope, readonly string[]>> = {};
  for (const scope of INSPECTOR_ORDER_SCOPES) {
    const list = (scopes as Record<string, unknown>)[scope];
    if (!Array.isArray(list)) continue;
    const kept = unique(list.filter((id): id is string => typeof id === 'string' && validSectionId(id))).slice(0, MAX_SECTIONS_PER_SCOPE);
    if (kept.length) result[scope] = Object.freeze(kept);
  }
  return result;
}

export function encodeInspectorOrder(order: InspectorOrder): string {
  return JSON.stringify({ version: ORDER_VERSION, scopes: order });
}

/**
 * Owner review 2026-12-19: menus read top to bottom, then left to right, and
 * each column holds a FIXED share of the menus (11 menus in 4 columns: 3, 3,
 * 3, 2), so opening or closing a menu only lengthens its own column and never
 * moves a menu to another column (automatic balancing did, on up to half of
 * the clicks). Returns the visual indices that start a new column.
 */
export function columnStarts(count: number, columns: number): number[] {
  const n = Math.max(0, Math.floor(count));
  const c = Math.max(1, Math.floor(columns) || 1);
  if (n === 0 || c === 1) return [];
  const per = Math.ceil(n / c);
  const starts: number[] = [];
  for (let index = per; index < n; index += per) starts.push(index);
  return starts;
}
