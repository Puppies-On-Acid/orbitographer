/**
 * App wiring for the nebula client (Vite-specific). The catalogue is ONE
 * bundled runtime asset (`?url`), fetched by the worker or, on fallback, by
 * the main thread: no second embedded copy exists in any JS chunk. Credit:
 * EDAstro, CMDR Orvidius and CMDR Marx.
 *
 * One shared client per app, reference-counted: the worker (and its loaded
 * catalogue/index) lives while any consumer holds it and is terminated when
 * the last one releases it.
 */
import catalogueAssetUrl from './edastro-nebulae.v1.json?url';
import { createNebulaEnvironmentClient, type NebulaEnvironmentClient, type WorkerLike } from './nebulaEnvironmentClient.ts';
import { createNebulaEvaluator, fetchCatalogueText } from './nebulaEvaluator.ts';

let shared: NebulaEnvironmentClient | null = null;
let holders = 0;

type QaFlags = { __orbitographerNebulaForceFallback?: boolean; __orbitographerNebulaBreakWorker?: boolean; __nebulaClientStats?: () => unknown };
const qa = globalThis as QaFlags;
/** DEV/QA only: force the main-thread path, or start a worker that fails on load (real `error` event). */
const forceFallback = () => import.meta.env.DEV && qa.__orbitographerNebulaForceFallback === true;
const breakWorker = () => import.meta.env.DEV && qa.__orbitographerNebulaBreakWorker === true;
if (import.meta.env.DEV) qa.__nebulaClientStats = () => shared?.stats() ?? null;

export function acquireNebulaClient(): NebulaEnvironmentClient {
  holders++;
  shared ??= createNebulaEnvironmentClient({
    // Absolute: a worker resolves relative URLs against its own script URL.
    catalogueUrl: new URL(catalogueAssetUrl, globalThis.location?.href).href,
    createWorker: () => (breakWorker()
      ? new Worker('data:text/javascript,throw new Error("QA: deliberately broken nebula worker")', { type: 'module' })
      : new Worker(new URL('./nebulaEnvironment.worker.ts', import.meta.url), { type: 'module' })) as unknown as WorkerLike,
    createFallback: () => createNebulaEvaluator(fetchCatalogueText),
    forceFallback: forceFallback()
  });
  return shared;
}

export function releaseNebulaClient(): void {
  holders = Math.max(0, holders - 1);
  if (holders === 0 && shared) { shared.dispose(); shared = null; }
}
