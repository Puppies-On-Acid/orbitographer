import type { BodyRecordBadge, RecordHolder } from './galacticRecords.ts';
import type { InterfaceTextSize } from './viewPreferences.ts';

/**
 * Galactic Records leaderboard paging, list virtualization and
 * top-ten badge presentation (pure).
 *
 * The leaderboard is a random-access list over the COMPLETE qualifying
 * population: the native side returns bounded, competition-ranked pages, and
 * the view keeps only a few pages in memory and only the visible rows in the
 * DOM. Every page carries the record generation of the native read snapshot
 * it came from; visible rows always come from one generation
 * (LeaderboardStore) and requests are bounded (PagePlanner).
 */
export const RECORD_PAGE_SIZE = 100;
/** Fixed row height (CSS px) at the Normal interface text size; must match `--ob-record-row-height` in tokens.css. */
export const RECORD_ROW_HEIGHT = 48;
/** Whole-pixel row height per Interface text size; must match the `data-text-size` overrides in tokens.css (tested). */
export function recordRowHeight(size: InterfaceTextSize): number {
  return size === 'extra-large' ? 62 : size === 'large' ? 56 : size === 'small' ? 46 : RECORD_ROW_HEIGHT;
}
export const RECORD_OVERSCAN = 6;
/** Pages kept per leaderboard (bounded memory, ~1,200 rows). */
export const MAX_CACHED_PAGES = 12;
/** Browsers cap element heights; above this the scrollbar is proportional. */
export const MAX_SCROLL_HEIGHT = 4_000_000;

export interface VirtualWindow {
  /** First and one-past-last row indexes to render. */
  start: number;
  end: number;
  /** Height of the scrollable content (CSS px). */
  contentHeight: number;
  /** Top of row `start` inside the content (CSS px). */
  firstTop: number;
}

/**
 * Rows to render for a scroll position. Lists taller than MAX_SCROLL_HEIGHT
 * map the scrollbar proportionally onto the whole population, so every row
 * stays reachable without an element height browsers would clamp.
 */
export function virtualWindow(
  scrollTop: number, viewportHeight: number, total: number,
  rowHeight = RECORD_ROW_HEIGHT, overscan = RECORD_OVERSCAN, maxHeight = MAX_SCROLL_HEIGHT
): VirtualWindow {
  const count = Math.max(0, Math.floor(total));
  const viewport = Math.max(0, viewportHeight);
  const natural = count * rowHeight;
  const contentHeight = Math.min(natural, maxHeight);
  const scrollable = Math.max(0, contentHeight - viewport);
  const top = Math.min(Math.max(0, scrollTop), scrollable);
  // Position within the full (unclamped) list that the viewport top shows.
  const virtualTop = natural <= maxHeight || scrollable === 0 ? top : top * ((natural - viewport) / scrollable);
  const first = Math.min(count, Math.floor(virtualTop / rowHeight));
  const visible = Math.ceil(viewport / rowHeight) + 1;
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, first + visible + overscan);
  const firstTop = top + (start * rowHeight - virtualTop);
  return { start, end, contentHeight, firstTop };
}

/** Page numbers covering rows [start, end). */
export function pagesFor(start: number, end: number, pageSize = RECORD_PAGE_SIZE): number[] {
  if (end <= start) return [];
  const first = Math.floor(start / pageSize), last = Math.floor((end - 1) / pageSize);
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

/** Identity of one leaderboard population (category, scope, class, direction). */
export function leaderboardKey(parts: {
  metric: string; scope: string; planetClass: string | null; ascending: boolean;
}): string {
  return JSON.stringify([parts.metric, parts.scope, parts.planetClass ?? '', parts.ascending]);
}

/** One native page response: the record generation of its read snapshot. */
export interface PageResponse { generation: number; total: number; entries: readonly RecordHolder[] }
export type AcceptOutcome = 'stored' | 'swapped' | 'stale' | 'older';

interface Snapshot {
  generation: number | null;
  total: number | null;
  pages: Map<number, readonly RecordHolder[]>;
  /** Responses to requests started before this epoch are never accepted. */
  epoch: number;
}
const emptySnapshot = (epoch: number): Snapshot => ({ generation: null, total: null, pages: new Map(), epoch });

/**
 * The visible leaderboard comes from exactly ONE record
 * generation. Rows are only ever read from `shown`; pages of a newer database
 * state are collected in `pending` and replace `shown` atomically once every
 * wanted (visible) page is present, so old and new rankings are never mixed.
 *
 * - `refresh()` (a new catalog revision) starts a pending snapshot under a new
 *   request epoch; responses to requests started earlier cannot fill it.
 * - A response with a NEWER generation than `shown` also starts a pending
 *   snapshot (the database moved on without a revision notice yet).
 * - Responses for another population, an older epoch or an older generation
 *   are ignored ('stale' / 'older'); missing pages are simply requested again.
 * - Memory is bounded: each snapshot keeps at most `limit` pages (visible
 *   pages are never evicted).
 */
export class LeaderboardStore {
  private population = '';
  private epoch = 0;
  private shown: Snapshot = emptySnapshot(0);
  private pending: Snapshot | null = null;
  private readonly limit: number;
  constructor(limit = MAX_CACHED_PAGES) { this.limit = limit; }

  get key(): string { return this.population; }
  get currentEpoch(): number { return this.epoch; }
  get refreshing(): boolean { return this.pending !== null; }
  get generation(): number | null { return this.shown.generation; }

  /** A different population (filter change) clears everything. */
  setPopulation(population: string): boolean {
    if (population === this.population) return false;
    this.population = population;
    this.reset();
    return true;
  }
  /** Drop all pages (manual retry or a new population). */
  reset(): void {
    this.epoch++;
    this.shown = emptySnapshot(this.epoch);
    this.pending = null;
  }
  /** A newer catalog revision: re-read the visible pages into a pending snapshot. */
  refresh(): void {
    this.epoch++;
    if (this.shown.pages.size === 0) this.shown = emptySnapshot(this.epoch);
    else this.pending = emptySnapshot(this.epoch);
  }

  /** Total of the population as shown (null before the first page). */
  total(): number | null { return this.shown.total; }
  /** A visible row, only ever from the shown generation. */
  row(index: number, pageSize = RECORD_PAGE_SIZE): RecordHolder | undefined {
    return this.shown.pages.get(Math.floor(index / pageSize))?.[index % pageSize];
  }
  /** Pages that still need a request for the current target snapshot. */
  missing(wanted: readonly number[]): number[] {
    const target = this.pending ?? this.shown;
    return wanted.filter(page => !target.pages.has(page));
  }

  accept(population: string, epoch: number, page: number, response: PageResponse, wanted: readonly number[]): AcceptOutcome {
    if (population !== this.population) return 'stale';
    const g = response.generation;
    if (this.pending) {
      if (epoch < this.pending.epoch) return 'stale';
      if (this.shown.generation !== null && g < this.shown.generation) return 'older';
      if (this.pending.generation === null) this.pending.generation = g;
      else if (g < this.pending.generation) return 'older';
      else if (g > this.pending.generation) this.pending = { ...emptySnapshot(this.pending.epoch), generation: g };
      this.store(this.pending, page, response, wanted);
      return this.swapIfComplete(wanted) ? 'swapped' : 'stored';
    }
    const shown = this.shown;
    if (epoch < shown.epoch) return 'stale';
    if (shown.generation === null || (shown.pages.size === 0 && g !== shown.generation)) shown.generation = g;
    else if (g < shown.generation) return 'older';
    else if (g > shown.generation) {
      // The database moved on: collect the new generation without touching
      // the rows on screen.
      this.pending = { ...emptySnapshot(this.epoch), generation: g };
      this.store(this.pending, page, response, wanted);
      return this.swapIfComplete(wanted) ? 'swapped' : 'stored';
    }
    this.store(shown, page, response, wanted);
    return 'stored';
  }

  private store(target: Snapshot, page: number, response: PageResponse, wanted: readonly number[]): void {
    target.total = response.total;
    target.pages.delete(page);
    target.pages.set(page, response.entries);
    const keep = new Set(wanted);
    for (const candidate of target.pages.keys()) {
      if (target.pages.size <= this.limit) break;
      if (!keep.has(candidate) && candidate !== page) target.pages.delete(candidate);
    }
  }
  swapIfComplete(wanted: readonly number[]): boolean {
    const pending = this.pending;
    if (!pending || !wanted.every(page => pending.pages.has(page))) return false;
    this.shown = pending;
    this.pending = null;
    return true;
  }
}

/** Automatic retry delays after a failed page request; then manual Retry. */
export const RETRY_DELAYS_MS: readonly number[] = [400, 1200, 3000];
export const MAX_CONCURRENT_PAGES = 2;

/**
 * Page request scheduling. At most `maxConcurrent`
 * requests are outstanding at any time, counted until each request actually
 * settles (a filter or revision change never forgets one that is still
 * running). Only pages that the CURRENT population still needs are planned.
 * A failed page is retried after 400 ms, 1.2 s and 3 s, then left for a
 * manual Retry, so a persistent failure never produces unbounded work.
 */
export class PagePlanner {
  private inflight = new Map<number, { population: string; epoch: number; page: number }>();
  private failures = new Map<string, { count: number; retryAt: number }>();
  private nextToken = 1;
  private readonly maxConcurrent: number;
  private readonly delays: readonly number[];
  constructor(maxConcurrent = MAX_CONCURRENT_PAGES, delays = RETRY_DELAYS_MS) {
    this.maxConcurrent = maxConcurrent;
    this.delays = delays;
  }
  get active(): number { return this.inflight.size; }

  /** Pages to request now, within the remaining capacity. */
  plan(population: string, epoch: number, missing: readonly number[], now: number): number[] {
    const out: number[] = [];
    let capacity = this.maxConcurrent - this.inflight.size;
    for (const page of missing) {
      if (capacity <= 0) break;
      const running = [...this.inflight.values()].some(r => r.population === population && r.epoch === epoch && r.page === page);
      const failure = this.failures.get(population + '#' + page);
      if (running || (failure && (failure.count > this.delays.length || failure.retryAt > now))) continue;
      out.push(page);
      capacity--;
    }
    return out;
  }
  start(population: string, epoch: number, page: number): number {
    const token = this.nextToken++;
    this.inflight.set(token, { population, epoch, page });
    return token;
  }
  /** Settle a request (success clears its failure history). `record` is
   * false for an obsolete request (another population or an older epoch):
   * its slot is freed, but its outcome never touches current retry state. */
  finish(token: number, ok: boolean, now: number, record = true): void {
    const request = this.inflight.get(token);
    this.inflight.delete(token);
    if (!request || !record) return;
    const key = request.population + '#' + request.page;
    if (ok) { this.failures.delete(key); return; }
    const count = (this.failures.get(key)?.count ?? 0) + 1;
    this.failures.set(key, { count, retryAt: now + (this.delays[count - 1] ?? Infinity) });
  }
  /** Some wanted page exhausted its automatic retries (show manual Retry). */
  exhausted(population: string, pages: readonly number[]): boolean {
    return pages.some(page => (this.failures.get(population + '#' + page)?.count ?? 0) > this.delays.length);
  }
  /** Earliest pending automatic retry for these pages, if any. */
  nextRetryAt(population: string, pages: readonly number[], now: number): number | null {
    let next: number | null = null;
    for (const page of pages) {
      const failure = this.failures.get(population + '#' + page);
      if (failure && failure.count <= this.delays.length && failure.retryAt > now) next = next === null ? failure.retryAt : Math.min(next, failure.retryAt);
    }
    return next;
  }
  /** Manual Retry or a new population: forget failures (never in-flight requests). */
  resetFailures(): void { this.failures.clear(); }
}

/** Display text for a competition rank: "#3", or "#3=" when shared. */
export function rankLabel(rank: number, tied: boolean): string {
  return '#' + rank + (tied ? '=' : '');
}

/** Spoken rank for assistive technology (never colour alone). */
export function rankDescription(rank: number, tied: boolean): string {
  return (tied ? 'Tied rank ' : 'Rank ') + rank;
}

export type BadgeTier = 'gold' | 'silver' | 'bronze' | 'top-ten';
/** Gold/silver/bronze for competition ranks 1-3, neutral for 4-10. */
export function badgeTier(rank: number): BadgeTier | null {
  if (!Number.isInteger(rank) || rank < 1 || rank > 10) return null;
  return rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? 'bronze' : 'top-ten';
}

/** The single badge a hierarchy row shows: its best (lowest) rank, untied
 * before tied, then a stable metric order. The rest are counted ("+n"). */
export function primaryBadge(badges: readonly BodyRecordBadge[]): BodyRecordBadge | null {
  let best: BodyRecordBadge | null = null;
  for (const badge of badges) {
    if (!best || badge.rank < best.rank || (badge.rank === best.rank && (
      (!badge.tied && best.tied) || (badge.tied === best.tied && badge.metric < best.metric)))) best = badge;
  }
  return best;
}

/** Badges ordered for the inspector: best rank first, then metric. */
export function sortBadges(badges: readonly BodyRecordBadge[]): BodyRecordBadge[] {
  return [...badges].sort((a, b) => a.rank - b.rank || Number(a.tied) - Number(b.tied) || a.metric.localeCompare(b.metric));
}
