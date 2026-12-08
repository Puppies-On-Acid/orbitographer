/**
 * M5 Package E performance correction: one bounded, adaptive scheduler for
 * the CPU texture bakes (stellar, gas giant, terrestrial) that the orrery and
 * the inspector request.
 *
 * Before: three independent serial queues (one job per kind at a time; the
 * stellar and gas queues spawned and terminated a Worker per job). A system
 * with many unseen materials then waited 4–19 s (measured) for its final art.
 *
 * Now:
 * - Up to `bakeConcurrency()` jobs run at once across all kinds: derived from
 *   navigator.hardwareConcurrency (1 below 8 logical processors, 2 at 8–15,
 *   3 at 16–31, 4 at 32+), deliberately conservative to leave CPU for Elite
 *   Dangerous; 1 while the window is hidden or unfocused.
 * - Per-kind persistent worker pools (workers are reused; idle workers are
 *   terminated after IDLE_MS). Terrestrial pools are smaller because each
 *   worker holds the ~23 MiB tile library.
 * - Priority: 0 = the orrery's current scene, 1 = the inspector, 2 =
 *   background. Equal priorities run in request order. Identical requests
 *   (same key) are deduplicated and share one job; a higher-priority
 *   duplicate promotes it.
 * - Cancellation: each request carries an AbortSignal, aborted when the
 *   requesting texture is disposed. A queued job whose every requester
 *   aborted is dropped without running. Note the orrery disposes a replaced
 *   scene only when it RETIRES it (after the next scene is ready), so that
 *   scene's queued jobs keep their priority until then. A running job always
 *   completes; requesters that aborted after it started still receive the
 *   shared result and must check their own disposed state.
 * - Results are transferred (zero-copy typed-array buffers) by the workers.
 * - Quick jobs (pre-M6 gas previews, ~1/16 of a full bake) run before full
 *   jobs of the SAME priority; they never overtake a higher priority.
 * - Package B-R (BRA-B-002): within a priority, jobs are ordered by `rank`
 *   (0 = the selected body, shown in the inspector and focused in the orrery;
 *   1 = everything else), then request order. A requester can also pass a
 *   `demote` signal: when it fires (the orrery scene that asked was replaced
 *   by a newer one), that requester only counts as background, so the
 *   replacement scene's queued work no longer waits behind it until the old
 *   scene is finally released. A job's priority and rank are the best of its
 *   remaining requesters. Issue #148 retains the four-job global limit and
 *   raises the terrestrial cap to three only at focused concurrency four.
 */
export type BakeKind = 'stellar' | 'gas' | 'terrestrial';
export type BakePriority = 0 | 1 | 2;
export const BAKE_PRIORITY = Object.freeze({ scene: 0 as BakePriority, inspector: 1 as BakePriority, background: 2 as BakePriority });
/** Package B-R ranks within a priority (lower runs first). */
export const BAKE_RANK = Object.freeze({ selected: 0, normal: 1 });

/** How a view asks for its bakes: priority, usefulness rank and an optional demotion signal. */
export interface BakePolicy { priority: BakePriority; rank?: number; demote?: AbortSignal }
/** Request options for one bake from a priority or a policy (the material helpers accept either). */
export function bakeRequestOptions(policy: BakePriority | BakePolicy, signal: AbortSignal) {
  return typeof policy === 'number' ? { priority: policy, signal }
    : { priority: policy.priority, rank: policy.rank, demote: policy.demote, signal };
}

const IDLE_MS = 30000;
// Issue #148: allow a third terrestrial worker only when the existing
// global policy permits four jobs (focused, >=32 logical processors).
// Leave a slot available to other material kinds; smaller machines and
// unfocused windows keep their previous limits. Explicit experimental
// caps remain DEV-only, selected at launch for matched A/B measurements.
export function experimentalTerrestrialCap(value: unknown): 2 | 3 | 4 {
  return value === '3' ? 3 : value === '4' ? 4 : 2;
}
export function productionTerrestrialCap(concurrency: number): 2 | 3 {
  return concurrency >= 4 ? 3 : 2;
}
export function terrestrialLimitFor(concurrency: number, cap: 2 | 3 | 4 = productionTerrestrialCap(concurrency)): number {
  return Math.min(concurrency, cap);
}
const experiment = !!import.meta.env?.DEV;
const experimentalCapValue = experiment ? import.meta.env?.VITE_ISSUE148_TERRESTRIAL_CAP : undefined;
const configuredTerrestrialCap = experimentalCapValue === undefined ? null : experimentalTerrestrialCap(experimentalCapValue);
let terrestrialCapOverride: 2 | 3 | 4 | null = null;
/** Test seam only; never bypasses the existing global concurrency policy. */
export function setTerrestrialCapForTests(value: 2 | 3 | 4 | null) { terrestrialCapOverride = value; }
function terrestrialCap(concurrency: number) {
  return terrestrialCapOverride ?? configuredTerrestrialCap ?? productionTerrestrialCap(concurrency);
}
const KIND_LIMIT: Readonly<Record<BakeKind, (concurrency: number) => number>> = {
  stellar: c => c,
  gas: c => c,
  terrestrial: c => terrestrialLimitFor(c, terrestrialCap(c))
};

/** Concurrent bake jobs for a machine with `logical` processors (pure, tested). */
export function concurrencyFor(logical: number | undefined, focused: boolean): number {
  if (!focused) return 1;
  const n = Number.isFinite(logical) && (logical ?? 0) > 0 ? Math.floor(logical!) : 4;
  return n >= 32 ? 4 : n >= 16 ? 3 : n >= 8 ? 2 : 1;
}

function focused(): boolean {
  if (typeof document === 'undefined') return true;
  return document.visibilityState !== 'hidden' && (typeof document.hasFocus !== 'function' || document.hasFocus());
}
export function bakeConcurrency(): number {
  return concurrencyFor(typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined, focused());
}

export interface BakeJob<T> {
  kind: BakeKind;
  key: string;
  priority: BakePriority;
  /** Run on a (reused) worker of this kind; resolve with the result message. */
  run: (worker: Worker) => Promise<T>;
  /** Worker factory for this kind. */
  spawn: () => Worker;
  /** Short preview job: ordered before full jobs of the same priority. */
  quick?: boolean;
  /** Package B-R: usefulness within the priority (BAKE_RANK; default normal). */
  rank?: number;
}

interface Requester { priority: BakePriority; rank: number; demoted: boolean; aborted: boolean }

interface Entry {
  job: BakeJob<unknown>;
  seq: number;
  priority: BakePriority;
  rank: number;
  requesters: Requester[];
  waiters: number;
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  started: boolean;
  enqueuedAt: number;
  startedAt: number;
}

const queue: Entry[] = [];
const byKey = new Map<string, Entry>();
const running = new Map<BakeKind, number>();
const busyWorkers = new Map<Worker, BakeKind>();
const idle = new Map<BakeKind, { worker: Worker; timer: ReturnType<typeof setTimeout> }[]>();
let active = 0, seq = 0;
const stats = { started: 0, completed: 0, cancelled: 0, failed: 0, maxActive: 0, spawned: 0, demoted: 0 };

// Timing counters are DEV-only, aggregate by kind, and contain no body IDs,
// recipe keys or catalogue data. Identical instrumentation for caps 2/3/4.
const makeKindMetrics = () => ({ started: 0, completed: 0, failed: 0, peakActive: 0, queueMs: 0, workerMs: 0 });
const kindMetrics = { stellar: makeKindMetrics(), gas: makeKindMetrics(), terrestrial: makeKindMetrics() };

// #150: cumulative, opt-in request-path counters. Misses include deduped
// requests; workerStarts counts actual job.run dispatches, not callers.
const cacheProbe = experiment && import.meta.env?.VITE_ISSUE128_RESIDENCY_PROBE === '1';
const makeCacheMetrics = () => ({ requests: 0, liveHits: 0, cacheHits: 0, misses: 0, workerStarts: 0, workerCompleted: 0, workerFailed: 0 });
const cacheMetrics = { terrestrial: makeCacheMetrics(), cloud: makeCacheMetrics(),
  gas: makeCacheMetrics(), gasPreview: makeCacheMetrics(), stellar: makeCacheMetrics() };
type CacheKind = keyof typeof cacheMetrics;
export function noteResidencyCache(kind: CacheKind, outcome: 'liveHits' | 'cacheHits' | 'misses') {
  if (!cacheProbe) return;
  cacheMetrics[kind].requests++;
  cacheMetrics[kind][outcome]++;
}
function cacheKind(job: BakeJob<unknown>): CacheKind | null {
  if (job.key.startsWith('cloud:')) return 'cloud';
  if (job.key.startsWith('gas-preview:')) return 'gasPreview';
  if (job.key.startsWith('terrestrial:')) return 'terrestrial';
  if (job.key.startsWith('gas:')) return 'gas';
  if (job.key.startsWith('stellar:')) return 'stellar';
  return null;
}
const cacheSnapshot = () => Object.fromEntries(Object.entries(cacheMetrics).map(([kind, metrics]) => [kind, { ...metrics }]));
if (cacheProbe) (globalThis as { __issue150CacheStats?: typeof cacheSnapshot }).__issue150CacheStats = cacheSnapshot;

/** DEV/QA counters (no behaviour). */
export function bakeSchedulerStats() {
  const concurrency = effectiveBakeConcurrency();
  const perKind = Object.fromEntries((['stellar', 'gas', 'terrestrial'] as const).map(kind =>
    [kind, { ...kindMetrics[kind], active: running.get(kind) ?? 0, idle: idle.get(kind)?.length ?? 0 }]));
  return { ...stats, active, queued: queue.length, concurrency, terrestrialCap: terrestrialCap(concurrency),
    effectiveTerrestrialLimit: KIND_LIMIT.terrestrial(concurrency), perKind };
}
// A read-only, count/elapsed-time probe, not a runtime settings control.
if (experiment) (globalThis as { __issue148BakeStats?: typeof bakeSchedulerStats }).__issue148BakeStats = bakeSchedulerStats;

function takeWorker(job: BakeJob<unknown>): Worker {
  const list = idle.get(job.kind);
  const reused = list?.pop();
  if (reused) { clearTimeout(reused.timer); return reused.worker; }
  stats.spawned++;
  return job.spawn();
}
function releaseWorker(kind: BakeKind, worker: Worker, healthy: boolean) {
  if (!healthy) { worker.terminate(); return; }
  const list = idle.get(kind) ?? [];
  const entry = { worker, timer: setTimeout(() => {
    const index = list.indexOf(entry);
    if (index >= 0) list.splice(index, 1);
    worker.terminate();
  }, IDLE_MS) };
  // Never keep a (test/Node) process alive just for an idle worker.
  (entry.timer as { unref?: () => void }).unref?.();
  list.push(entry);
  idle.set(kind, list);
}

/** Out-of-band, one-way control (no reply). Only the terrestrial worker
 * implements this protocol; never interfere with the active job's reply.
 */
export function clearDecodedWorkerBases(generation: number): void {
  const message = { clearBaseGeneration: generation };
  for (const entry of idle.get('terrestrial') ?? []) entry.worker.postMessage(message);
  for (const [worker, kind] of busyWorkers) if (kind === 'terrestrial') worker.postMessage(message);
}

function pump() {
  const limit = effectiveBakeConcurrency();
  queue.sort((a, b) => a.priority - b.priority || Number(!!b.job.quick) - Number(!!a.job.quick) || a.rank - b.rank || a.seq - b.seq);
  for (let i = 0; i < queue.length && active < limit;) {
    const entry = queue[i];
    const kind = entry.job.kind;
    if ((running.get(kind) ?? 0) >= KIND_LIMIT[kind](limit)) { i++; continue; }
    queue.splice(i, 1);
    start(entry);
  }
}

function start(entry: Entry) {
  const { job } = entry;
  entry.started = true;
  active++; stats.started++; stats.maxActive = Math.max(stats.maxActive, active);
  running.set(job.kind, (running.get(job.kind) ?? 0) + 1);
  if (experiment) {
    entry.startedAt = performance.now();
    const m = kindMetrics[job.kind];
    m.started++;
    m.queueMs += entry.startedAt - entry.enqueuedAt;
    m.peakActive = Math.max(m.peakActive, running.get(job.kind) ?? 0);
  }
  let worker: Worker;
  try { worker = takeWorker(job); } catch (error) { finish(entry, null, false, error instanceof Error ? error : new Error(String(error))); return; }
  busyWorkers.set(worker, job.kind);
  if (cacheProbe) { const kind = cacheKind(job); if (kind) cacheMetrics[kind].workerStarts++; }
  job.run(worker).then(
    value => finish(entry, worker, true, null, value),
    error => finish(entry, worker, false, error instanceof Error ? error : new Error(String(error))));
}

function finish(entry: Entry, worker: Worker | null, ok: boolean, error: Error | null, value?: unknown) {
  active--;
  running.set(entry.job.kind, (running.get(entry.job.kind) ?? 1) - 1);
  byKey.delete(entry.job.key);
  if (experiment) {
    const m = kindMetrics[entry.job.kind];
    if (ok) m.completed++; else m.failed++;
    m.workerMs += performance.now() - entry.startedAt;
  }
  if (worker) {
    if (cacheProbe) { const kind = cacheKind(entry.job); if (kind) cacheMetrics[kind][ok ? 'workerCompleted' : 'workerFailed']++; }
    busyWorkers.delete(worker);
    releaseWorker(entry.job.kind, worker, ok);
  }
  if (ok) { stats.completed++; entry.resolve(value); } else { stats.failed++; entry.reject(error ?? new Error('Bake failed')); }
  pump();
}

export class BakeCancelled extends Error {
  constructor() { super('Bake request cancelled'); this.name = 'BakeCancelled'; }
}

/** Best priority and rank over the requesters still interested (demoted ones count as background). */
function refresh(entry: Entry) {
  let priority: BakePriority = BAKE_PRIORITY.background, rank = Infinity;
  for (const requester of entry.requesters) {
    if (requester.aborted) continue;
    const p = requester.demoted ? BAKE_PRIORITY.background : requester.priority;
    if (p < priority) priority = p;
    if (!requester.demoted && requester.rank < rank) rank = requester.rank;
  }
  entry.priority = priority;
  entry.rank = rank === Infinity ? BAKE_RANK.normal : rank;
}

/**
 * Schedule (or join) a bake. `signal` aborts THIS requester's interest; the
 * queued job is dropped only when no requester remains. A requester that
 * aborts before the job starts is rejected with `BakeCancelled`. A duplicate
 * request with a higher priority (or better rank) promotes the job; other
 * requesters never lower it. `demote` (Package B-R) turns THIS requester into
 * background interest without withdrawing it.
 */
export function scheduleBake<T>(job: BakeJob<T>, signal?: AbortSignal, demote?: AbortSignal): Promise<T> {
  let entry = byKey.get(job.key);
  if (!entry) {
    let resolve!: (value: unknown) => void, reject!: (error: Error) => void;
    const promise = new Promise<unknown>((res, rej) => { resolve = res; reject = rej; });
    // Keep an unobserved rejection (every requester aborted) from surfacing.
    promise.catch(() => {});
    entry = { job: job as BakeJob<unknown>, seq: seq++, priority: job.priority, rank: job.rank ?? BAKE_RANK.normal, requesters: [],
      waiters: 0, promise, resolve, reject, started: false,
      enqueuedAt: experiment ? performance.now() : 0, startedAt: 0 };
    byKey.set(job.key, entry);
    queue.push(entry);
  }
  entry.waiters++;
  const current = entry;
  const requester: Requester = { priority: job.priority, rank: job.rank ?? BAKE_RANK.normal, demoted: !!demote?.aborted, aborted: false };
  current.requesters.push(requester);
  refresh(current);
  if (demote && !demote.aborted) {
    demote.addEventListener('abort', () => {
      if (requester.aborted || current.started) return;
      requester.demoted = true; stats.demoted++;
      refresh(current);
    }, { once: true });
  }
  if (signal) {
    const abort = () => {
      current.waiters--;
      requester.aborted = true;
      if (current.waiters <= 0 && !current.started) {
        const index = queue.indexOf(current);
        if (index >= 0) queue.splice(index, 1);
        byKey.delete(current.job.key);
        stats.cancelled++;
        current.reject(new BakeCancelled());
      } else if (!current.started) refresh(current);
    };
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  }
  pump();
  return current.promise as Promise<T>;
}

// Re-evaluate concurrency when focus/visibility changes (more jobs may start).
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const repump = () => pump();
  document.addEventListener('visibilitychange', repump);
  window.addEventListener('focus', repump);
}

/** Post one job to a (reused) worker and await its single reply. The worker
 * scripts answer every message with exactly one result, so one job per worker
 * at a time needs no correlation beyond the optional `accept` check. It
 * REPLACES `worker.onmessage`/`onerror`; on timeout, worker error or a throwing
 * `accept`, the scheduler terminates that worker instead of reusing it. */
export function postAndAwait<T>(worker: Worker, message: unknown, label: string, timeoutMs = 60000,
  accept: (data: unknown) => T = data => data as T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label + ' worker timed out')), timeoutMs);
    // A watchdog must never keep a (test/Node) process alive: a worker that
    // never replies otherwise held every test file open for the full timeout
    // (Issue #83: 60 s). Browsers return a number, so this is a no-op there.
    (timer as { unref?: () => void }).unref?.();
    worker.onmessage = (event: MessageEvent) => {
      clearTimeout(timer);
      try { resolve(accept(event.data)); } catch (error) { reject(error instanceof Error ? error : new Error(String(error))); }
    };
    worker.onerror = () => { clearTimeout(timer); reject(new Error(label + ' worker failed')); };
    worker.postMessage(message);
  });
}

let concurrencyOverride: number | null = null;
/** Test seam only: force the concurrency limit (null restores the adaptive value). */
export function setBakeConcurrencyForTests(value: number | null) { concurrencyOverride = value; }
export function effectiveBakeConcurrency(): number { return concurrencyOverride ?? bakeConcurrency(); }
