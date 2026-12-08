import type { BodyNode } from './types.ts';
import { isAsteroidBeltCluster } from './orbitingBands.ts';

/**
 * Issue #178 B: remembered Body Inspector disclosure states.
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
  records: 'records', modelNotes: 'model-notes', interactions: 'interactions',
  gggEvidence: 'ggg-evidence', rawJournal: 'raw-journal', encounters: 'encounters'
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
