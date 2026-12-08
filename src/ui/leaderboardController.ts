import type { RecordLeaderboard, RecordPosition } from '../domain/galacticRecords.ts';
import { LeaderboardStore, PagePlanner, RECORD_PAGE_SIZE, leaderboardKey } from '../domain/recordPages.ts';

/** The filter that defines one leaderboard population. */
export interface LeaderboardQuery {
  readonly metric: string;
  readonly scope: 'all' | 'planet' | 'moon' | 'star';
  readonly planetClass: string | null;
  readonly ascending: boolean;
}
/** One immutable request context: the population key and the exact
 * parameters it stands for always travel together. */
interface RequestContext { readonly query: LeaderboardQuery; readonly population: string }

export type PageFetch = (
  metric: string, scope: LeaderboardQuery['scope'], planetClass: string | null, ascending: boolean, offset: number, limit: number
) => Promise<RecordLeaderboard>;
export type PositionFetch = (
  metric: string, scope: LeaderboardQuery['scope'], planetClass: string | null, ascending: boolean,
  systemAddress: string, bodyId: number
) => Promise<RecordPosition>;
export type RecordTarget = { systemAddress: string; bodyId: number; nonce: number };
type TargetLookup = {
  target: RecordTarget;
  attempts: number;
  position: RecordPosition | null;
  refreshed: boolean;
  verifiedIndex: number | null;
  notice: string | null;
};
const MAX_POSITION_ATTEMPTS = 3;
export interface ControllerClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
const browserClock: ControllerClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => window.setTimeout(run, ms),
  clearTimeout: handle => window.clearTimeout(handle as number)
};

/**
 * Issue #162 (F04): owns one leaderboard's request lifecycle outside React.
 *
 * Every request is built from the CURRENT immutable `RequestContext`, read at
 * the moment the request starts: its population key and its metric, scope,
 * class and direction come from the same object. Completions only `accept`
 * into the population they were requested for, and they schedule follow-up
 * work by calling `pump()`, which again reads the current context. An
 * obsolete request (another population or an older epoch) frees its
 * concurrency slot when it settles, but never records failures, errors or
 * retries in the current population. The retry timer also pumps the current
 * context. Together with LeaderboardStore (one generation on screen) and
 * PagePlanner (two outstanding requests, bounded backoff) this keeps F01-F03.
 */
export class LeaderboardController {
  readonly store = new LeaderboardStore();
  readonly planner = new PagePlanner();
  private context: RequestContext | null = null;
  private wanted: number[] = [];
  private retryHandle: unknown = null;
  private disposed = false;
  private failure: { page: number; text: string } | null = null;
  private lookup: TargetLookup | null = null;
  private positionInFlight = false;
  private readonly fetch: PageFetch;
  private readonly clock: ControllerClock;
  private readonly changed: () => void;
  private readonly fetchPosition?: PositionFetch;

  constructor(fetch: PageFetch, changed: () => void, clock: ControllerClock = browserClock,
    fetchPosition?: PositionFetch) {
    this.fetch = fetch;
    this.changed = changed;
    this.clock = clock;
    this.fetchPosition = fetchPosition;
  }

  get error(): string | null {
    return this.failure && this.requestedPages().includes(this.failure.page) ? this.failure.text : null;
  }
  get population(): string { return this.context?.population ?? ''; }
  get query(): LeaderboardQuery | null { return this.context?.query ?? null; }
  get visiblePages(): readonly number[] { return this.wanted; }
  get targetResult(): Readonly<TargetLookup> | null { return this.lookup; }

  /** Switch population (idempotent). Returns true when it changed. */
  setQuery(query: LeaderboardQuery): boolean {
    const population = leaderboardKey(query);
    if (this.context?.population === population) return false;
    this.context = Object.freeze({ query: Object.freeze({ ...query }), population });
    this.store.setPopulation(population);
    this.wanted = [];
    this.lookup = null;
    this.resetFailures();
    return true;
  }
  /** The visible page set changed. */
  setWanted(pages: readonly number[]): void {
    this.wanted = [...pages];
    this.store.swapIfComplete(this.requestedPages());
    this.reconcilePosition();
    this.scheduleRetry();
    this.pump();
  }
  /** A newer catalog revision: re-read the visible pages (atomic swap). */
  refresh(): void {
    this.store.refresh();
    this.resetFailures();
    this.pump();
  }
  /** Manual Retry after automatic retries were exhausted. */
  retry(): void {
    this.store.reset();
    this.resetFailures();
    this.pump();
    this.changed();
  }
  dispose(): void {
    this.disposed = true;
    this.lookup = null;
    this.wanted = [];
    this.store.reset();
    this.resetFailures();
  }

  // Strict Mode can set up the same mounted view again after cleanup. Keep
  // unsettled native requests in the planner until their promises finish.
  resume(): void { this.disposed = false; }

  setTarget(target: RecordTarget | null): boolean {
    if (this.lookup?.target === target || (!this.lookup && !target)) return false;
    this.lookup = target ? { target, attempts: 0, position: null, refreshed: false, verifiedIndex: null, notice: null } : null;
    this.resolvePosition();
    return true;
  }
  /** Some visible page exhausted its automatic retries. */
  exhausted(): boolean {
    return !!this.context && this.planner.exhausted(this.context.population, this.store.missing(this.requestedPages()));
  }

  /** Start every request the current context needs and capacity allows. */
  pump(): void {
    const context = this.context;
    if (this.disposed || !context) return;
    const epoch = this.store.currentEpoch;
    for (const page of this.planner.plan(context.population, epoch, this.store.missing(this.requestedPages()), this.clock.now())) {
      this.request(context, epoch, page);
    }
  }

  private request(context: RequestContext, epoch: number, page: number): void {
    const token = this.planner.start(context.population, epoch, page);
    const { metric, scope, planetClass, ascending } = context.query;
    const current = () => !this.disposed && this.context === context && this.store.currentEpoch === epoch;
    void this.fetch(metric, scope, planetClass, ascending, page * RECORD_PAGE_SIZE, RECORD_PAGE_SIZE)
      .then(result => {
        const outcome = current() ? this.store.accept(context.population, epoch, page,
          { generation: result.generation, total: result.qualifyingBodies, entries: result.entries }, this.requestedPages()) : 'stale';
        // An older database generation than the one shown counts as a failed
        // (bounded) attempt for the current population only.
        this.planner.finish(token, outcome !== 'older', this.clock.now(), current());
        if ((outcome === 'stored' || outcome === 'swapped') && this.failure?.page === page) this.failure = null;
      }, cause => {
        const relevant = current() && this.requestedPages().includes(page);
        this.planner.finish(token, false, this.clock.now(), relevant);
        if (relevant) this.failure = { page, text: String(cause) };
      })
      .finally(() => {
        if (this.disposed) return;
        this.reconcilePosition();
        this.scheduleRetry();
        this.pump();
        this.changed();
      });
  }

  private requestedPages(): readonly number[] {
    const index = this.lookup?.position?.index;
    if (index == null || this.lookup?.verifiedIndex != null || this.lookup?.notice) return this.wanted;
    const page = Math.floor(index / RECORD_PAGE_SIZE);
    return this.wanted.includes(page) ? this.wanted : [...this.wanted, page];
  }

  private resolvePosition(): void {
    const lookup = this.lookup;
    const context = this.context;
    if (this.disposed || this.positionInFlight || !lookup || !context || !this.fetchPosition || lookup.position || lookup.notice) return;
    if (lookup.attempts >= MAX_POSITION_ATTEMPTS) {
      lookup.notice = 'Rankings changed while locating this body. Open its badge again to try the latest rankings.';
      return;
    }
    this.positionInFlight = true;
    lookup.attempts++;
    const { metric, scope, planetClass, ascending } = context.query;
    const { systemAddress, bodyId } = lookup.target;
    const epoch = this.store.currentEpoch;
    const current = () => !this.disposed && this.lookup === lookup && this.context === context;
    void this.fetchPosition(metric, scope, planetClass, ascending, systemAddress, bodyId).then(position => {
      if (!current()) return;
      lookup.position = position;
      this.reconcilePosition();
    }, cause => {
      if (current() && this.store.currentEpoch === epoch) {
        lookup.notice = 'Could not locate this record: ' + String(cause);
      }
    }).finally(() => {
      this.positionInFlight = false;
      if (this.disposed) return;
      this.resolvePosition();
      this.scheduleRetry();
      this.pump();
      this.changed();
    });
  }

  private reconcilePosition(): void {
    const lookup = this.lookup;
    const position = lookup?.position;
    const generation = this.store.generation;
    if (!lookup || !position || generation === null || this.store.refreshing) return;
    if (generation < position.generation) {
      if (!lookup.refreshed) {
        lookup.refreshed = true;
        this.refresh();
      }
      return;
    }
    if (generation === position.generation) {
      if (position.index === null) {
        lookup.notice = 'This record has changed since the badge was shown: the body is no longer in this leaderboard.';
        return;
      }
      const row = this.store.row(position.index);
      if (!row && position.index < (this.store.total() ?? 0)) return;
      if (row?.systemAddress === lookup.target.systemAddress && row.bodyId === lookup.target.bodyId) {
        lookup.verifiedIndex = position.index;
        return;
      }
    }
    lookup.position = null;
    lookup.refreshed = false;
    lookup.verifiedIndex = null;
    lookup.notice = null;
    this.resolvePosition();
  }

  private scheduleRetry(): void {
    this.cancelRetry();
    const context = this.context;
    if (this.disposed || !context) return;
    const now = this.clock.now();
    const at = this.planner.nextRetryAt(context.population, this.store.missing(this.requestedPages()), now);
    // The timer pumps whatever context is current when it fires.
    if (at !== null) this.retryHandle = this.clock.setTimeout(() => { this.retryHandle = null; this.pump(); }, Math.max(0, at - now));
  }

  private resetFailures(): void {
    this.planner.resetFailures();
    this.failure = null;
    this.cancelRetry();
  }
  private cancelRetry(): void {
    if (this.retryHandle !== null) this.clock.clearTimeout(this.retryHandle);
    this.retryHandle = null;
  }
}
