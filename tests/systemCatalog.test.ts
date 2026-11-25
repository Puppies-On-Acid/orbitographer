import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendSystemPage, bookmarkSystemScroll, nearCatalogPageEnd, shouldRefreshCatalogSnapshot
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

test('opening and closing a bookmarked dropdown does not invalidate its loaded pages', () => {
  assert.equal(shouldRefreshCatalogSnapshot(true, true), false);
  assert.equal(shouldRefreshCatalogSnapshot(false, true), false);
  assert.equal(shouldRefreshCatalogSnapshot(true, false), false);
  assert.equal(shouldRefreshCatalogSnapshot(false, false), true);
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

test('saved browsing position keeps pages stable on background journal refresh', () => {
  assert.equal(shouldRefreshCatalogSnapshot(false, true), false);
  assert.equal(shouldRefreshCatalogSnapshot(true, true), false);
  assert.equal(shouldRefreshCatalogSnapshot(false, false), true);
});
