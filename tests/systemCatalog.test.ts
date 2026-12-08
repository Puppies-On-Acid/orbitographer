import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  appendSystemPage, bookmarkSystemScroll, nearCatalogPageEnd, readSystemCatalogPrefix
} from '../src/domain/systemCatalog.ts';
import type { SystemSearchPage } from '../src/domain/types.ts';

test('catalog infinite scrolling appends without duplicating 64-bit addresses', () => {
  const first: SystemSearchPage = {
    total: 3, nextOffset: 2,
    items: [
      { address: '18446744073709551610', name: 'Ancient Reach', bodyCount: 3, updatedAt: '2026-01' },
      { address: '9007199254740993', name: 'Old Reach', bodyCount: 8, updatedAt: '2025-01' }
    ]
  };
  const second: SystemSearchPage = {
    total: 3, nextOffset: null,
    items: [
      first.items[1],
      { address: '1234', name: 'Another Reach', bodyCount: 1, updatedAt: '2024-01' }
    ]
  };
  const combined = appendSystemPage(first, second);
  assert.deepEqual(combined.items.map(row => row.address),
    ['18446744073709551610', '9007199254740993', '1234']);
  assert.equal(combined.nextOffset, null);
  assert.equal(combined.total, 3);
  assert.equal(first.items.length, 2);
});

test('catalog loads another page only when scrolling near the bottom', () => {
  assert.equal(nearCatalogPageEnd(100, 300, 1000, true), false);
  assert.equal(nearCatalogPageEnd(610, 300, 1000, true), true);
  assert.equal(nearCatalogPageEnd(900, 300, 1000, false), false);
});

test('opening and closing during indexing cannot suppress the committed refresh', async () => {
  const picker = readFileSync(new URL('../src/ui/SystemPicker.tsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  const refreshEffect = picker.match(/useLayoutEffect\(\(\) => \{\s*const sequence = \+\+sequenceRef\.current;([\s\S]*?)\}, \[desktop, search, contentsKey, catalogRevision, retryKey\]\);/);
  assert.ok(refreshEffect, 'the request observes commits and criteria independently of picker visibility');
  assert.doesNotMatch(refreshEffect[1], /\bopen(?:Ref)?\b|preserveBrowsing/);
  assert.match(refreshEffect[1], /readSystemCatalogPrefix\(loadedCount,/);
  assert.match(picker, /scrollRef\.current\.scrollTop = savedScrollTopRef\.current;\s*\}\s*\}, \[open, page\]\);/);
  // Issue #176: this used to match `await refreshCatalog() ... processedEvents > 0
  // ... setCatalogRevision`, which still matched after a staleness `return false`
  // was inserted between the import and the publication (the recurrence). The
  // behaviour is now tested in tests/catalogRefresh.test.ts and natively
  // (scripts/issue-176); this only pins that App's refresh uses that helper.
  assert.match(app, /importAndPublish\(refreshCatalog, currentConnection, catalogPublisher\.publish\)/);
  assert.match(app, /createCatalogPublisher\(\(\) => setCatalogRevision\(revision => revision \+ 1\)\)/);
  assert.match(app, /connectionBusy\.current = busy;\s*catalogPublisher\.setBusy\(busy\);/);
  assert.doesNotMatch(app, /await refreshCatalog\(\)/, 'every journal import goes through importAndPublish');

  const imported: SystemSearchPage = {
    items: [{ address: '18446744073709551610', name: 'New Reach', bodyCount: 1, updatedAt: '2026-11' }],
    total: 1, nextOffset: null
  };
  const fetchPage = async (offset: number) => {
    assert.equal(offset, 0);
    return imported;
  };
  assert.deepEqual(await readSystemCatalogPrefix(0, fetchPage, () => true), imported);
});

test('outside clicks cannot erase the hidden system picker scroll bookmark', () => {
  // Selecting an older system or outside-clicking while open bookmarks its page.
  const saved = bookmarkSystemScroll(true, 0, 1532);
  assert.equal(saved, 1532);

  // The browser may set scrollTop=0 when CSS hides the result list. Additional
  // clicks elsewhere in the app must not overwrite the last visible location.
  assert.equal(bookmarkSystemScroll(false, saved, 0), saved);
  assert.equal(bookmarkSystemScroll(false, saved, null), saved);
  assert.equal(bookmarkSystemScroll(false, saved, 99), saved);

  // Reopening, scrolling further and closing still updates the bookmark.
  assert.equal(bookmarkSystemScroll(true, saved, 1987), 1987);
  assert.equal(bookmarkSystemScroll(true, saved, Number.NaN), saved);

  // A newly typed query is intentionally reset by the picker to page zero.
  assert.equal(bookmarkSystemScroll(true, saved, 0), 0);
});

test('refresh re-reads the loaded prefix in the new order and continues at the new offset', async () => {
  const addresses = ['18446744073709551610', '9007199254740993', '9007199254740992', '1234', '1235'];
  const items = addresses.map(address => ({ address, name: address, bodyCount: 1, updatedAt: '2026-11' }));
  const offsets: number[] = [];
  const page = await readSystemCatalogPrefix(4, async offset => {
    offsets.push(offset);
    return { items: items.slice(offset, offset + 2), total: items.length, nextOffset: offset + 2 };
  }, () => true);
  assert.deepEqual(offsets, [0, 2]);
  assert.deepEqual(page, { items: items.slice(0, 4), total: 5, nextOffset: 4 });
});

test('a superseded refresh stops fetching pages and returns no stale results', async () => {
  const offsets: number[] = [];
  let current = true;
  const pending = readSystemCatalogPrefix(120, async offset => {
    offsets.push(offset);
    return { items: [], total: 150, nextOffset: 60 };
  }, () => current);
  current = false;
  assert.equal(await pending, null);
  assert.deepEqual(offsets, [0]);
});
