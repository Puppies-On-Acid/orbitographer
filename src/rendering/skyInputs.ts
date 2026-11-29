import {
  computeSkyInputs, primeDiffuseFloor, primeSkyStars, skyInputsCached, type GalacticSkyRequest, type SkyStars
} from '../domain/galacticSky.ts';

/**
 * Package B-R (BRA-B-001): compute the Galactic sky's CPU inputs off the main
 * thread before the GPU bake.
 *
 * Before: `SceneSky.warm` ran the star population and diffuse floor in their
 * own main-thread task (measured 126 ms at an unseen position, startup trace).
 * Now one small persistent Web Worker runs the same pure domain function
 * (`computeSkyInputs`) and the main thread only stores the transferred result
 * in the domain caches, which the bake then reads exactly as before.
 *
 * Package B-R review (BR-F02), the queue and its recovery:
 * - Bounded: ONE worker with at most ONE request posted to it. Other distinct
 *   requests wait here, at most MAX_QUEUED_KEYS of them; the newest is posted
 *   next (rapid navigation must not wait behind obsolete positions). Identical
 *   keys share one entry. The worker is terminated after IDLE_MS without work.
 * - Cancellation: while anything waits, a timer sweep (CANCEL_SWEEP_MS) settles
 *   requesters whose `cancelled()` holds; a queued key nobody still wants is
 *   dropped before it is posted. A posted request runs to completion (it
 *   cannot be interrupted), but a reply nobody still wants is never stored in
 *   the caches (it would only evict a current entry from the 4-entry star LRU).
 * - Recovery: a posted request without a reply within REPLY_TIMEOUT_MS, a
 *   worker error, an unsuccessful reply or one without complete results
 *   (BR-F03) terminates the worker; that request falls back to the main
 *   thread and the next one starts a fresh worker. After
 *   MAX_WORKER_FAILURES consecutive failures the worker is no longer used.
 *   Late replies from a terminated worker or an expired request are ignored.
 * - Fallback: without Worker support, on failure, or when the queue overflows
 *   (the oldest waiting key), the inputs are computed on the main thread in
 *   their own macrotask (the original behaviour, 63-88 ms), so every
 *   requester settles and a sky is always produced. If that computation
 *   itself throws, its requesters still settle with nothing cached (reported
 *   once per attempt); the scene sky then commits at bake time as before.
 * The values are those of the shared pure function in every path.
 */
export const SKY_INPUT_IDLE_MS = 30000;
export const MAX_QUEUED_KEYS = 4;
export const MAX_WORKER_FAILURES = 2;
let REPLY_TIMEOUT_MS = 5000;
let CANCEL_SWEEP_MS = 50;

type Reply = { id: number; ok: boolean; key?: string; stars?: SkyStars; floor?: number | null; milliseconds?: number; error?: string };
interface Waiter { cancelled: () => boolean; resolve: () => void; settled: boolean }
interface Entry { request: GalacticSkyRequest; waiters: Waiter[]; local?: boolean }
interface Posted { key: string; id: number; timer: ReturnType<typeof setTimeout> }

/** QA counters (no behaviour). */
export const skyInputStats = {
  worker: 0, fallback: 0, cached: 0, discarded: 0, lastMs: 0, maxMs: 0, workerErrors: 0,
  timeouts: 0, dropped: 0, overflow: 0, lateReplies: 0, cancelledEarly: 0, peakQueued: 0, fallbackErrors: 0
};
if (import.meta.env?.DEV) (globalThis as { __skyInputs?: typeof skyInputStats }).__skyInputs = skyInputStats;

let factory: (() => Worker) | null = () => new Worker(new URL('./skyInputs.worker.ts', import.meta.url), { type: 'module' });
let worker: Worker | null = null, idleTimer: ReturnType<typeof setTimeout> | null = null, sweepTimer: ReturnType<typeof setTimeout> | null = null;
let nextId = 1, failures = 0, posted: Posted | null = null;
/** Every key with waiters (posted, queued or computing locally), oldest first. */
const entries = new Map<string, Entry>();
/** Keys waiting to be posted, oldest first. */
const queue: string[] = [];

/** Test seam: replace (or with null, disable) the worker factory; resets the failure count. */
export function setSkyInputWorkerFactory(next: (() => Worker) | null) {
  const abandoned = posted?.key;
  stopWorker();
  factory = next;
  failures = 0;
  if (abandoned !== undefined) computeLocally(abandoned); // never strand its requesters (settles at once if none is live)
  pump();
}
/** Test seam: shorter reply timeout / cancellation sweep. */
export function setSkyInputTimings(timings: { replyTimeoutMs?: number; cancelSweepMs?: number }) {
  REPLY_TIMEOUT_MS = timings.replyTimeoutMs ?? 5000;
  CANCEL_SWEEP_MS = timings.cancelSweepMs ?? 50;
}

function stopWorker() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (posted) { clearTimeout(posted.timer); posted = null; }
  worker?.terminate(); // its handlers ignore anything it might still deliver (late replies)
  worker = null;
}
function scheduleIdleStop() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { idleTimer = null; if (!posted && !queue.length) stopWorker(); }, SKY_INPUT_IDLE_MS);
  (idleTimer as { unref?: () => void }).unref?.();
}

const live = (entry: Entry) => entry.waiters.some(waiter => !waiter.settled && !waiter.cancelled());
function settleWaiter(waiter: Waiter) {
  if (waiter.settled) return;
  waiter.settled = true;
  waiter.resolve();
}
/** Settle every waiter of `key`; `store` primes the caches only if one of them still wants it. */
function settle(key: string, store: (() => void) | null) {
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  const index = queue.indexOf(key);
  if (index >= 0) queue.splice(index, 1);
  if (store && live(entry)) store();
  else if (store) skyInputStats.discarded++;
  for (const waiter of entry.waiters) settleWaiter(waiter);
}

/** Resolve cancelled requesters now; drop queued keys nobody wants. Runs on a timer only while something waits. */
function sweep() {
  sweepTimer = null;
  for (const [key, entry] of entries) {
    for (const waiter of entry.waiters) if (!waiter.settled && waiter.cancelled()) { skyInputStats.cancelledEarly++; settleWaiter(waiter); }
    if (!live(entry) && queue.includes(key)) { skyInputStats.dropped++; settle(key, null); }
  }
  if (entries.size) sweepTimer = setTimeout(sweep, CANCEL_SWEEP_MS);
}
function ensureSweep() {
  if (!sweepTimer && entries.size) sweepTimer = setTimeout(sweep, CANCEL_SWEEP_MS);
}

/** Main-thread fallback in a separate macrotask (same pure function as the worker). */
function computeLocally(key: string) {
  const entry = entries.get(key);
  if (!entry || entry.local) return;
  entry.local = true;
  const index = queue.indexOf(key);
  if (index >= 0) queue.splice(index, 1);
  setTimeout(() => {
    const current = entries.get(key);
    if (!current) return;
    if (!live(current)) { settle(key, null); return; }
    const started = performance.now();
    if (!tryComputeLocally(key, current.request)) return;
    const ms = performance.now() - started;
    skyInputStats.fallback++; skyInputStats.lastMs = ms; skyInputStats.maxMs = Math.max(skyInputStats.maxMs, ms);
    settle(key, () => {});
  }, 0);
}
/** Run the fallback computation; on an unexpected error settle its requesters with nothing cached (BR-F03) and return false. */
function tryComputeLocally(key: string, request: GalacticSkyRequest) {
  try {
    computeSkyInputs(request); // fills the domain caches directly
  } catch (error) {
    skyInputStats.fallbackErrors++;
    console.warn('Galactic sky inputs could not be computed; the sky is prepared at bake time instead.', error);
    settle(key, null);
    return false;
  }
  return true;
}

/** The posted request failed (error, bad reply or timeout): fresh worker for the next one, fallback for this one. */
function failPosted(key: string | undefined = posted?.key) {
  skyInputStats.workerErrors++;
  failures++;
  stopWorker();
  if (key !== undefined) computeLocally(key);
  pump();
}

/** A usable reply: successful, for `key`, with a complete star population and, for a positional request, its floor. */
function completeReply(reply: Reply, key: string, request: GalacticSkyRequest | undefined): reply is Reply & { stars: SkyStars } {
  const stars = reply.stars;
  if (!reply.ok || !stars || (reply.key !== undefined && reply.key !== key)) return false;
  const count = stars.count;
  const sized = (array: unknown, length: number) => array instanceof Float32Array && array.length === length;
  if (!Number.isInteger(count) || count < 0 || !sized(stars.directions, 3 * count) || !sized(stars.colors, 3 * count)
    || !sized(stars.sizes, count) || !sized(stars.depth, count)) return false;
  return !request?.observer || (typeof reply.floor === 'number' && Number.isFinite(reply.floor));
}

function ensureWorker(): Worker | null {
  if (worker) { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } return worker; }
  if (!factory || failures >= MAX_WORKER_FAILURES) return null;
  let created: Worker;
  try { created = factory(); } catch { return null; } // the default factory throws where Worker is unavailable
  worker = created;
  created.onmessage = (event: MessageEvent<Reply>) => {
    const reply = event.data;
    if (created !== worker || !posted || reply.id !== posted.id) { skyInputStats.lateReplies++; return; }
    const { key } = posted;
    const request = entries.get(key)?.request;
    // BR-F03: an unsuccessful or incomplete reply fails THIS request, so its identity is passed on explicitly
    // (failPosted terminates the worker and clears the posted state and its timer).
    if (!completeReply(reply, key, request)) { failPosted(key); return; }
    clearTimeout(posted.timer);
    posted = null;
    failures = 0;
    const ms = reply.milliseconds ?? 0;
    skyInputStats.worker++; skyInputStats.lastMs = ms; skyInputStats.maxMs = Math.max(skyInputStats.maxMs, ms);
    settle(key, () => {
      primeSkyStars(key, reply.stars!);
      if (request?.observer && reply.floor !== null && reply.floor !== undefined) primeDiffuseFloor(request.observer, reply.floor);
    });
    pump();
  };
  created.onerror = () => { if (created === worker) failPosted(); };
  return created;
}

/** Post the newest still-wanted queued key if nothing is posted. */
function pump() {
  if (posted) return;
  while (queue.length) {
    const key = queue.pop()!; // newest first
    const entry = entries.get(key);
    if (!entry) continue;
    if (!live(entry)) { skyInputStats.dropped++; settle(key, null); continue; }
    const target = ensureWorker();
    if (!target) { computeLocally(key); for (const rest of [...queue]) computeLocally(rest); return; }
    const id = nextId++;
    posted = { key, id, timer: setTimeout(() => { if (posted?.id === id) { skyInputStats.timeouts++; failPosted(); } }, REPLY_TIMEOUT_MS) };
    try { target.postMessage({ id, request: entry.request }); } catch { failPosted(); }
    return;
  }
  if (!entries.size || [...entries.values()].every(entry => entry.local)) scheduleIdleStop();
}

/**
 * Resolve once `skyStars(request)` and (positional) `diffuseFloor` are cached,
 * or promptly once `cancelled()` holds. Never rejects.
 */
export function prepareSkyInputs(request: GalacticSkyRequest, cancelled: () => boolean): Promise<void> {
  if (skyInputsCached(request)) { skyInputStats.cached++; return Promise.resolve(); }
  return new Promise(resolve => {
    const waiter: Waiter = { cancelled, resolve, settled: false };
    const existing = entries.get(request.key);
    if (existing) {
      existing.waiters.push(waiter);
      const index = queue.indexOf(request.key);
      if (index >= 0) { queue.splice(index, 1); queue.push(request.key); } // wanted again: newest
      ensureSweep();
      return;
    }
    entries.set(request.key, { request, waiters: [waiter] });
    queue.push(request.key);
    // Bounded: beyond MAX_QUEUED_KEYS the oldest waiting key is computed on the main thread.
    while (queue.length > MAX_QUEUED_KEYS) { skyInputStats.overflow++; computeLocally(queue[0]); }
    skyInputStats.peakQueued = Math.max(skyInputStats.peakQueued, queue.length);
    ensureSweep();
    pump();
  });
}

/** QA/accounting: requests waiting here and whether one is posted. */
export function skyInputQueue() {
  return { queued: queue.length, posted: posted !== null, entries: entries.size, worker: worker !== null, failures };
}
