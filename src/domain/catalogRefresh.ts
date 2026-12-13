import type { ImportReport } from './types.ts';

/**
 * Issue #176: did a journal import COMMIT changes that the system picker and
 * other catalogue views must re-read? New events, a re-read journal file, a
 * discovery-index rebuild, or any committed versioned import migration
 * (which can change records while reading no new events). Unchanged polling returns
 * false, so it never triggers a new query.
 */
export function importChangedCatalog(report: ImportReport | null): boolean {
  return !!report && (report.processedEvents > 0 || (report.restartedJournalFiles ?? 0) > 0
    || report.discoveryIndexRebuilt || report.catalogMigrationChanged || report.coordinateBackfill !== undefined);
}

/**
 * Issue #176 (review R176 F1): publish catalogue changes, but never while a
 * data-connection change is in progress. The native storage then refuses
 * every catalogue query, so a revision published in that window would leave
 * the picker in its error state, and the post-change import may report
 * nothing new. A publication during the change is held and released once
 * when the change ends (saved, failed or cancelled).
 */
export function createCatalogPublisher(bump: () => void) {
  let busy = false, pending = false;
  return {
    publish(): void {
      if (busy) pending = true;
      else bump();
    },
    setBusy(next: boolean): void {
      busy = next;
      if (!busy && pending) { pending = false; bump(); }
    }
  };
}

/**
 * Run one journal import and publish its committed catalogue changes.
 *
 * The import commits to SQLite whether or not its caller is still current.
 * A caller can become stale while the import runs (a connection change, or
 * React StrictMode replaying the app's mount effects in development). Its
 * navigation follow-up must then be skipped, but the committed rows still
 * exist, and the NEXT import reports zero new events for them. So the
 * change is published BEFORE the staleness check; otherwise views that query
 * on a catalogue revision (the unfiltered system picker) keep their
 * pre-import result until an unrelated query change (#176).
 *
 * Returns the report only when the caller is still current; `null` when it
 * became stale (the change has still been published).
 */
export async function importAndPublish(
  refreshCatalog: () => Promise<ImportReport | null>,
  isCurrent: () => boolean,
  publishCatalogChange: () => void
): Promise<{ current: true; report: ImportReport | null } | { current: false }> {
  const report = await refreshCatalog();
  if (importChangedCatalog(report)) publishCatalogChange();
  return isCurrent() ? { current: true, report } : { current: false };
}
