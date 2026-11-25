/**
 * M3 P9 Phase C1: main-thread client for nebula evaluation.
 *
 * - Runs evaluation in a Web Worker; falls back to the SAME evaluator on the
 *   main thread (yielding first) if the worker cannot start or crashes.
 * - Latest-wins: at most one request in flight plus one queued. A newer
 *   request supersedes the queued one, and an in-flight result that has been
 *   superseded resolves `null`, so a rapid system switch can never deliver
 *   another system's environment. (An in-flight ERROR reply still rejects,
 *   even when superseded.) Every result carries its request id.
 * - A catalogue LOAD error (missing/invalid data) is reported, not retried on
 *   the fallback: the data is the problem, and the app fails closed.
 * - `dispose()` terminates the worker and settles every pending request.
 *
 * Vite-specific wiring (worker URL, asset URL) lives in `nebulaClientFactory.ts`
 * so this module stays testable in Node.
 */
import type { SkyQuality } from '../../domain/galacticSky.ts';
import type { NebulaEnvironment, NebulaObserver } from '../../domain/nebulaEnvironment.ts';
import type { NebulaEvaluateReply, NebulaEvaluateRequest, NebulaEvaluator, NebulaLoadTimings } from './nebulaEvaluator.ts';

/** The subset of `Worker` the client uses (lets tests inject a fake). */
export interface WorkerLike {
  postMessage(message: NebulaEvaluateRequest): void;
  terminate(): void;
  onmessage: ((event: { data: NebulaEvaluateReply }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessageerror?: ((event: unknown) => void) | null;
}

export interface NebulaClientResult {
  readonly requestId: number;
  readonly environment: NebulaEnvironment;
  readonly evaluateMs: number;
  readonly mode: 'worker' | 'fallback';
  /** Present on the result that loaded the catalogue in this backend. */
  readonly load: NebulaLoadTimings | null;
  /** Worker only: creation to first reply minus evaluation (spawn + module + catalogue load). */
  readonly workerStartupMs: number | null;
}

export interface NebulaClientStats {
  readonly mode: 'worker' | 'fallback' | 'idle';
  readonly requested: number;
  readonly dispatched: number;
  readonly superseded: number;
  readonly completed: number;
  readonly workerFailures: number;
  readonly disposed: boolean;
}

export interface NebulaEnvironmentClient {
  /** Resolves with the result, or `null` if superseded by a newer request or disposed. Rejects on data/evaluation errors. */
  request(observer: NebulaObserver, quality: SkyQuality): Promise<NebulaClientResult | null>;
  stats(): NebulaClientStats;
  dispose(): void;
}

export interface NebulaClientOptions {
  readonly catalogueUrl: string;
  /** Return null or throw to signal that no worker is available. */
  readonly createWorker: () => WorkerLike | null;
  /** Main-thread evaluator, created only if the worker path fails. */
  readonly createFallback: () => NebulaEvaluator;
  readonly forceFallback?: boolean;
  /** Yield before main-thread work (default: a macrotask). */
  readonly yieldToUi?: () => Promise<void>;
}

interface Pending {
  readonly id: number;
  readonly request: NebulaEvaluateRequest;
  readonly resolve: (result: NebulaClientResult | null) => void;
  readonly reject: (error: Error) => void;
}

export function createNebulaEnvironmentClient(options: NebulaClientOptions): NebulaEnvironmentClient {
  const yieldToUi = options.yieldToUi ?? (() => new Promise<void>(resolve => setTimeout(resolve, 0)));
  let worker: WorkerLike | null = null;
  let workerStarted = 0, workerFirstReply = true;
  let fallback: NebulaEvaluator | null = null;
  let useFallback = !!options.forceFallback;
  let nextId = 0, inFlight: Pending | null = null, queued: Pending | null = null, disposed = false;
  const counts = { requested: 0, dispatched: 0, superseded: 0, completed: 0, workerFailures: 0 };

  const supersede = (pending: Pending | null) => { if (pending) { counts.superseded++; pending.resolve(null); } };

  const killWorker = () => {
    if (!worker) return;
    worker.onmessage = null; worker.onerror = null;
    if (worker.onmessageerror !== undefined) worker.onmessageerror = null;
    worker.terminate(); worker = null;
  };

  const settle = (pending: Pending, reply: NebulaEvaluateReply, mode: 'worker' | 'fallback', startupMs: number | null) => {
    inFlight = null;
    if (reply.type === 'error') pending.reject(new Error(`Nebula ${reply.phase} failed: ${reply.message}`));
    else if (queued) supersede(pending); // a newer request exists: never deliver this one
    else {
      counts.completed++;
      pending.resolve({ requestId: pending.id, environment: reply.environment, evaluateMs: reply.evaluateMs, mode, load: reply.load, workerStartupMs: startupMs });
    }
    pump();
  };

  const onWorkerFailure = () => {
    counts.workerFailures++;
    killWorker();
    useFallback = true;
    // Re-run the interrupted request on the main-thread fallback.
    const interrupted = inFlight;
    inFlight = null;
    if (interrupted && !queued) queued = interrupted; else supersede(interrupted);
    pump();
  };

  const ensureWorker = (): WorkerLike | null => {
    if (worker || useFallback) return worker;
    try { worker = options.createWorker(); } catch { worker = null; }
    if (!worker) { counts.workerFailures++; useFallback = true; return null; }
    workerStarted = performance.now(); workerFirstReply = true;
    worker.onmessage = event => {
      const reply = event.data;
      if (!inFlight || reply.id !== inFlight.id) return; // stale or unknown: ignore
      const startup = workerFirstReply && reply.type === 'result' ? performance.now() - workerStarted - reply.evaluateMs : null;
      workerFirstReply = false;
      settle(inFlight, reply, 'worker', startup);
    };
    worker.onerror = () => onWorkerFailure();
    if (worker.onmessageerror !== undefined) worker.onmessageerror = () => onWorkerFailure();
    return worker;
  };

  const runFallback = async (pending: Pending) => {
    fallback ??= options.createFallback();
    await yieldToUi();
    if (disposed || inFlight !== pending) return;
    const reply = await fallback.handle(pending.request);
    if (disposed || inFlight !== pending) return;
    settle(pending, reply, 'fallback', null);
  };

  function pump() {
    if (disposed || inFlight || !queued) return;
    const pending = queued; queued = null; inFlight = pending; counts.dispatched++;
    const target = ensureWorker();
    if (target) target.postMessage(pending.request);
    else void runFallback(pending);
  }

  return {
    request(observer, quality) {
      if (disposed) return Promise.resolve(null);
      counts.requested++;
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        supersede(queued);
        queued = { id, resolve, reject, request: { type: 'evaluate', id, catalogueUrl: options.catalogueUrl, observer, quality } };
        pump();
      });
    },
    stats: () => ({ ...counts, mode: worker ? 'worker' : useFallback ? 'fallback' : 'idle', disposed }),
    dispose() {
      if (disposed) return;
      disposed = true;
      killWorker();
      supersede(queued); queued = null;
      supersede(inFlight); inFlight = null;
    }
  };
}
