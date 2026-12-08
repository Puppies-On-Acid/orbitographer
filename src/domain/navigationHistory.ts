/**
 * Issue #162: Back / Forward navigation history (pure, bounded).
 *
 * Model
 * - An entry is a DELIBERATE place: an exact system (decimal-TEXT
 *   SystemAddress, never a JS number), the body selected there, and how the
 *   camera was asked to treat it (`focus` = fly to and follow; `inspect` =
 *   inspector only; `overview` = whole-system fit, e.g. a system-level record).
 * - Recorded: choosing a system (search, record holder, Go to Current System)
 *   and choosing a body (list, scene, inspector preview, highlights).
 * - Never recorded: camera motion, simulation time, journal refreshes of the
 *   displayed system, View Settings or the 3D/Map view switch (a view switch is
 *   a presentation preference; history restores places, not views).
 * - Automatic journal following keeps ONE moving `journal` entry at the tip:
 *   each followed jump replaces it instead of pushing, so a long session never
 *   floods the stack. Go to Current System pushes a fresh `journal` entry.
 *   Going Back is a deliberate choice and (as before) suspends following.
 * - A new deliberate navigation after going Back discards the forward branch.
 * - The simulation clock is not part of history and is never changed by it.
 */
export type HistoryCamera = 'focus' | 'inspect' | 'overview';
export type HistorySource = 'user' | 'journal';
export interface HistoryEntry {
  address: string;
  systemName: string;
  bodyId: number | null;
  /** Display name captured when recorded (tooltips only; identity is bodyId). */
  bodyName: string | null;
  camera: HistoryCamera;
  source: HistorySource;
}
export interface NavigationHistory {
  entries: readonly HistoryEntry[];
  /** Index of the entry currently shown; -1 when empty. */
  index: number;
}

export const HISTORY_LIMIT = 100;
export const EMPTY_HISTORY: NavigationHistory = Object.freeze({ entries: Object.freeze([]) as readonly HistoryEntry[], index: -1 });

export function samePlace(a: HistoryEntry | undefined, b: HistoryEntry): boolean {
  return !!a && a.address === b.address && a.bodyId === b.bodyId;
}

/** A deliberate navigation: truncates the forward branch, then appends.
 * Re-selecting the current place updates it in place (no duplicate entry). */
export function pushEntry(history: NavigationHistory, entry: HistoryEntry, limit = HISTORY_LIMIT): NavigationHistory {
  const current = history.entries[history.index];
  if (samePlace(current, entry)) return replaceCurrent(history, entry);
  const kept = history.entries.slice(0, history.index + 1);
  kept.push(entry);
  const overflow = Math.max(0, kept.length - limit);
  const entries = overflow ? kept.slice(overflow) : kept;
  return { entries, index: entries.length - 1 };
}

/** Update the current entry (e.g. a body chosen inside a just-opened system,
 * or a refresh that had to replace a vanished body). */
export function replaceCurrent(history: NavigationHistory, entry: HistoryEntry): NavigationHistory {
  if (history.index < 0) return { entries: [entry], index: 0 };
  const entries = history.entries.slice();
  entries[history.index] = entry;
  return { entries, index: history.index };
}

/** Automatic journal following: replace the moving tip, never push. When the
 * current entry is a deliberate one, a single journal entry is appended. */
export function followJournal(history: NavigationHistory, entry: Omit<HistoryEntry, 'source'>, limit = HISTORY_LIMIT): NavigationHistory {
  const journal: HistoryEntry = { ...entry, source: 'journal' };
  const current = history.entries[history.index];
  if (current?.source === 'journal' && history.index === history.entries.length - 1) return replaceCurrent(history, journal);
  return pushEntry(history, journal, limit);
}

export function canGoBack(history: NavigationHistory): boolean {
  return history.index > 0;
}
export function canGoForward(history: NavigationHistory): boolean {
  return history.index >= 0 && history.index < history.entries.length - 1;
}

/** Move by `delta` (-1 Back, +1 Forward); null when that is not possible. */
export function stepHistory(history: NavigationHistory, delta: -1 | 1): { history: NavigationHistory; entry: HistoryEntry } | null {
  const index = history.index + delta;
  const entry = history.entries[index];
  if (!entry) return null;
  return { history: { entries: history.entries, index }, entry };
}

/** Drop an entry that can no longer be opened (system missing from the
 * catalog). `landOn` (an index before removal) is the entry still on screen,
 * normally where a failed Back/Forward started; the pointer returns there. */
export function removeEntry(history: NavigationHistory, index: number, landOn = history.index): NavigationHistory {
  if (index < 0 || index >= history.entries.length) return history;
  const entries = history.entries.filter((_, i) => i !== index);
  const target = landOn === index ? index - 1 : landOn > index ? landOn - 1 : landOn;
  return { entries, index: entries.length ? Math.max(0, Math.min(entries.length - 1, target)) : -1 };
}

/** Accessible description of an entry for Back/Forward tooltips. */
export function describeEntry(entry: HistoryEntry): string {
  const system = entry.systemName || 'system ' + entry.address;
  if (entry.bodyId === null) return system + (entry.camera === 'overview' ? ' (system overview)' : '');
  return (entry.bodyName ?? 'body ' + entry.bodyId) + ' in ' + system;
}
