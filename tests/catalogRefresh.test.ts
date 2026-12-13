// Issue #176: the unfiltered system picker must show imported systems after
// the first journal import, without typing, a filter, a retry or a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCatalogPublisher, importAndPublish, importChangedCatalog } from '../src/domain/catalogRefresh.ts';
import type { ImportReport } from '../src/domain/types.ts';

const report = (processedEvents: number, extra: Partial<ImportReport> = {}): ImportReport => ({
  journalDirectory: 'synthetic', processedEvents, bodyUpdates: processedEvents, systemCount: 17,
  discoveryIndexRebuilt: false, ...extra
});

/** A catalogue whose journals hold `events` unread lines; each import consumes
 * whatever is still unread (imports are serialized natively by the refresh gate). */
function journalCatalogue(events: number) {
  let unread = events;
  return async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
    const processed = unread;
    unread = 0;
    return report(processed);
  };
}

test('#176: an import that became stale still publishes its committed catalogue change (StrictMode replay)', async () => {
  // The native reproduction: the first refresh starts at connection revision 0
  // and imports every event; React StrictMode replays the app's mount effects,
  // whose cleanup advances the connection revision; the second refresh then
  // finds nothing new. Before the fix the first report was discarded with its
  // change, so the picker kept its pre-import, demo-only first page.
  const catalogue = journalCatalogue(146);
  let connection = 0;
  const publications: number[] = [];
  const refresh = () => {
    const started = connection;
    return importAndPublish(catalogue, () => started === connection, () => publications.push(started));
  };
  const first = refresh();
  connection++; // StrictMode effect cleanup during the import
  const second = refresh();
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a, { current: false }, 'the stale refresh skips its navigation follow-up');
  assert.equal(b.current, true);
  assert.equal(b.current && b.report?.processedEvents, 0);
  assert.deepEqual(publications, [0], 'exactly one catalogue publication, from the import that committed the rows');
});

test('#176: unchanged polling never publishes (no unnecessary picker query)', async () => {
  const publications: string[] = [];
  const catalogue = journalCatalogue(0);
  for (let i = 0; i < 3; i++) {
    const result = await importAndPublish(catalogue, () => true, () => publications.push('poll ' + i));
    assert.equal(result.current, true);
  }
  assert.deepEqual(publications, []);
});

test('#176: every committed change kind publishes; a missing report does not', () => {
  assert.equal(importChangedCatalog(report(1)), true);
  assert.equal(importChangedCatalog(report(0, { restartedJournalFiles: 1 })), true);
  assert.equal(importChangedCatalog(report(0, { discoveryIndexRebuilt: true })), true);
  assert.equal(importChangedCatalog(report(0, { catalogMigrationChanged: true })), true);
  assert.equal(importChangedCatalog(report(0, { catalogMigrationChanged: false })), false);
  // The one-time coordinate backfill can insert systems with no new events (R176 F3).
  assert.equal(importChangedCatalog(report(0, { coordinateBackfill: { filesScanned: 1, bytesScanned: 10, travelEvents: 1,
    validPositions: 1, invalidPositions: 0, missingPositions: 0, elapsedMs: 1 } })), true);
  assert.equal(importChangedCatalog(report(0, { skippedJournalRecords: 4, deferredJournalFiles: 1 })), false);
  assert.equal(importChangedCatalog(null), false);
});

test('#176: a current refresh returns its report after publishing once', async () => {
  const publications: number[] = [];
  const result = await importAndPublish(journalCatalogue(12), () => true, () => publications.push(1));
  assert.equal(result.current, true);
  assert.equal(result.current && result.report?.processedEvents, 12);
  assert.deepEqual(publications, [1]);
});

test('#176 (R176 F1): a change committed during a data-connection change is published once, after it ends', async () => {
  // The importing refresh straddles Save: storage refuses catalogue queries
  // while the change is in progress, so the picker must not re-query then.
  let revision = 0;
  const publisher = createCatalogPublisher(() => revision++);
  let connection = 0;
  const catalogue = journalCatalogue(50);
  const started = connection;
  const pending = importAndPublish(catalogue, () => started === connection, publisher.publish);
  publisher.setBusy(true);  // Save pressed: connection change in progress
  connection++;
  const result = await pending;
  assert.deepEqual(result, { current: false });
  assert.equal(revision, 0, 'no query while storage refuses catalogue reads');
  publisher.setBusy(false); // change finished
  assert.equal(revision, 1, 'the committed rows are published exactly once afterwards');
  publisher.setBusy(true);
  publisher.setBusy(false);
  assert.equal(revision, 1, 'an idle busy toggle (e.g. Browse) publishes nothing');
  publisher.publish();
  assert.equal(revision, 2, 'outside a change, publication is immediate');
});
