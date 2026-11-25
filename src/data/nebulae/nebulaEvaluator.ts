/**
 * M3 P9 Phase C1: catalogue-dependent nebula evaluation, independent of where
 * it runs. The Web Worker (`nebulaEnvironment.worker.ts`) and the main-thread
 * fallback both use THIS module, so their results are identical by
 * construction (same code, same inputs, structured-clone transport).
 *
 * The catalogue (credit: EDAstro, CMDR Orvidius and CMDR Marx) is fetched
 * from the single bundled runtime asset URL, validated fail-closed and
 * indexed ONCE per evaluator lifetime; the index is reused for every request.
 */
import { buildNebulaIndex, catalogueFromRuntime, type NebulaIndex } from '../../domain/nebulaCatalogue.ts';
import { evaluateNebulaEnvironment, type NebulaEnvironment, type NebulaObserver } from '../../domain/nebulaEnvironment.ts';
import type { SkyQuality } from '../../domain/galacticSky.ts';

export interface NebulaLoadTimings {
  /** Fetching the runtime JSON text. */
  readonly fetchMs: number;
  /** JSON.parse + fail-closed validation. */
  readonly validateMs: number;
  readonly indexMs: number;
  readonly characters: number;
}
export interface NebulaEvaluateRequest {
  readonly type: 'evaluate';
  readonly id: number;
  readonly catalogueUrl: string;
  readonly observer: NebulaObserver;
  readonly quality: SkyQuality;
}
export type NebulaEvaluateReply =
  | { readonly type: 'result'; readonly id: number; readonly environment: NebulaEnvironment; readonly evaluateMs: number;
      /** Present only on the request that loaded the catalogue. */
      readonly load: NebulaLoadTimings | null }
  | { readonly type: 'error'; readonly id: number; readonly phase: 'load' | 'evaluate'; readonly message: string };

export interface NebulaEvaluator {
  handle(request: NebulaEvaluateRequest): Promise<NebulaEvaluateReply>;
  /** Timings of the (single) catalogue load, once it has happened. */
  loadTimings(): NebulaLoadTimings | null;
}

export function createNebulaEvaluator(loadText: (url: string) => Promise<string>): NebulaEvaluator {
  let loaded: Promise<{ index: NebulaIndex; timings: NebulaLoadTimings }> | null = null;
  let loadedUrl = '';
  let timings: NebulaLoadTimings | null = null;
  const ensure = (url: string) => {
    if (loaded && loadedUrl === url) return loaded;
    loadedUrl = url;
    loaded = (async () => {
      const t0 = performance.now();
      const text = await loadText(url);
      const t1 = performance.now();
      const catalogue = catalogueFromRuntime(JSON.parse(text) as unknown);
      const t2 = performance.now();
      const index = buildNebulaIndex(catalogue);
      const t3 = performance.now();
      timings = { fetchMs: t1 - t0, validateMs: t2 - t1, indexMs: t3 - t2, characters: text.length };
      return { index, timings };
    })();
    // A failed load is not cached: the next request may retry (still fail-closed).
    loaded.catch(() => { if (loadedUrl === url) { loaded = null; loadedUrl = ''; } });
    return loaded;
  };
  return {
    loadTimings: () => timings,
    async handle(request) {
      let firstLoad = false;
      let index: NebulaIndex;
      try {
        firstLoad = timings === null;
        index = (await ensure(request.catalogueUrl)).index;
      } catch (error) {
        return { type: 'error', id: request.id, phase: 'load', message: error instanceof Error ? error.message : String(error) };
      }
      try {
        const started = performance.now();
        const environment = evaluateNebulaEnvironment(index, request.observer, { quality: request.quality });
        return { type: 'result', id: request.id, environment, evaluateMs: performance.now() - started,
          load: firstLoad ? timings : null };
      } catch (error) {
        return { type: 'error', id: request.id, phase: 'evaluate', message: error instanceof Error ? error.message : String(error) };
      }
    }
  };
}

/** Fetch the runtime JSON text (works in the worker, the main thread and Tauri's asset protocol). */
export async function fetchCatalogueText(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Nebula catalogue unavailable (${response.status})`);
  return response.text();
}
