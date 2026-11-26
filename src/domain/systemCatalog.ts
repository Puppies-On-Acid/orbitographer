import type { SystemSearchPage } from './types.ts';

/** Append one SQLite page by exact string address; never coerce IDs to numbers. */
export function appendSystemPage(
  current: SystemSearchPage, next: SystemSearchPage
): SystemSearchPage {
  const known = new Set(current.items.map(system => system.address));
  return {
    items: [...current.items, ...next.items.filter(system => !known.has(system.address))],
    total: next.total,
    nextOffset: next.nextOffset
  };
}

/** Leave a small prefetch margin so scrolling feels continuous. */
export function nearCatalogPageEnd(
  scrollTop: number, clientHeight: number, scrollHeight: number, hasNextPage: boolean
): boolean {
  return hasNextPage && scrollTop + clientHeight >= scrollHeight - 90;
}

/** Re-read the loaded prefix so later pages continue from the new catalog's order. */
export async function readSystemCatalogPrefix(
  loadedCount: number,
  fetchPage: (offset: number) => Promise<SystemSearchPage>,
  isCurrent: () => boolean
): Promise<SystemSearchPage | null> {
  let page = await fetchPage(0);
  while (isCurrent()) {
    const offset = page.nextOffset;
    if (offset === null || offset >= loadedCount) return page;
    page = appendSystemPage(page, await fetchPage(offset));
  }
  return null;
}

/**
 * Only an actually open dropdown can replace its saved scroll bookmark.
 * Hidden scroll containers may report zero when another control is clicked;
 * that is not a user request to return to the top of the catalog.
 */
export function bookmarkSystemScroll(
  wasOpen: boolean, previousTop: number, visibleTop: number | null
): number {
  if (!wasOpen || visibleTop === null || !Number.isFinite(visibleTop)) return previousTop;
  return Math.max(0, visibleTop);
}
