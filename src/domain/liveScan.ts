import type { LiveBodyScan } from './types.ts';

/**
 * Issue #178 A: should a reported planet/moon Scan select that body now?
 *
 * The native import reports the latest eligible Scan read from appended
 * journal lines (never a replay or a re-read file). This decides whether it
 * is NEW player activity the user should see, and only then names the body:
 *
 * - `primed`: the session already completed one current import before this
 *   one started. The first import after launch (or after a data-connection
 *   change) catches up on history and never selects anything.
 * - `following`: the app is following the live Elite system (the user has not
 *   picked another system); a manually browsed system is never left.
 * - `currentAddress`: the system on screen after any automatic follow; a scan
 *   from another system never changes this one.
 * - `lastManualSelectionMs`: when the user last chose a body (inspect, focus,
 *   history). A Scan recorded before that choice is older than the user's
 *   intent and never overrides it. Elite writes journal timestamps in UTC
 *   from the same PC clock, in WHOLE seconds, so a choice counts as newer only
 *   in a later second (within the same second the order is unknown). A Scan
 *   without a readable timestamp is still eligible; the caller's manual-
 *   selection revision guard covers choices made during the refresh.
 * - `bodyIds`: that system's snapshot, re-read after the import. The native
 *   import commits the body before it reports the Scan, so it is normally
 *   present; if it is not, nothing is selected (a body is never invented).
 *
 * Exact identity only: the decimal SystemAddress text and the BodyID.
 */
export function liveScanSelection(input: {
  scan: LiveBodyScan | undefined;
  primed: boolean;
  following: boolean;
  currentAddress: string;
  bodyIds: ReadonlySet<number> | readonly number[];
  lastManualSelectionMs?: number | null;
}): number | null {
  const { scan, primed, following, currentAddress } = input;
  if (!scan || !primed || !following || scan.systemAddress !== currentAddress) return null;
  const scannedAt = Date.parse(scan.timestamp);
  if (Number.isFinite(scannedAt) && input.lastManualSelectionMs != null
    && Math.floor(input.lastManualSelectionMs / 1000) * 1000 > scannedAt) return null;
  if (!Number.isSafeInteger(scan.bodyId) || scan.bodyId < 0) return null;
  const ids = input.bodyIds;
  const present = Array.isArray(ids) ? ids.includes(scan.bodyId) : (ids as ReadonlySet<number>).has(scan.bodyId);
  return present ? scan.bodyId : null;
}

/** #199: only a committed discovery Scan, never a surface mapping, can fit. */
export function liveDiscoveryFit(input: Parameters<typeof liveScanSelection>[0]): number | null {
  return input.scan?.event === 'Scan' ? liveScanSelection(input) : null;
}
