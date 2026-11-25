import { useEffect, useRef, useState } from 'react';
import type { GalacticContext } from '../domain/galacticCoordinates.ts';
import type { SkyQuality } from '../domain/galacticSky.ts';
import { NEBULA_ENVIRONMENT_VERSION, type NebulaEnvironment } from '../domain/nebulaEnvironment.ts';
import type { NebulaLoadTimings } from '../data/nebulae/nebulaEvaluator.ts';
import type { NebulaEnvironmentClient } from '../data/nebulae/nebulaEnvironmentClient.ts';
import { acquireNebulaClient, releaseNebulaClient } from '../data/nebulae/nebulaClientFactory.ts';

export interface NebulaEnvironmentState {
  readonly status: 'disabled' | 'loading' | 'ready' | 'error';
  /** The system the result belongs to (never apply it to another system). */
  readonly address: string;
  readonly environment: NebulaEnvironment | null;
  readonly mode: 'worker' | 'fallback' | 'cache' | null;
  /** Request key (system, name, position, quality) this state answers. */
  readonly key: string;
  readonly requestId: number | null;
  readonly timings: {
    readonly evaluateMs: number;
    /** Catalogue load in the current backend (fetch, validate, index), once per backend lifetime. */
    readonly load: NebulaLoadTimings | null;
    /** Worker creation to first reply, excluding evaluation (spawn + module + catalogue load). */
    readonly workerStartupMs: number | null;
  } | null;
  readonly error: string | null;
}

/**
 * Results are deterministic per (system, name, position, quality), so a small
 * LRU lets a revisited system's FIRST sky bake already include its nebula
 * (no re-evaluation, no pop-in). Module scope: survives scene rebuilds.
 */
const environmentCache = new Map<string, NebulaEnvironment>();
const CACHE_SIZE = 12;
export function nebulaRequestKey(system: { address: string; name: string }, context: GalacticContext | null, quality: SkyQuality): string {
  const p = context?.status === 'known' ? `${context.position.x},${context.position.y},${context.position.z}` : 'unknown';
  return `v${NEBULA_ENVIRONMENT_VERSION}|${system.address}|${system.name}|${p}|${quality}`;
}
function remember(key: string, env: NebulaEnvironment) {
  environmentCache.delete(key); environmentCache.set(key, env);
  while (environmentCache.size > CACHE_SIZE) environmentCache.delete(environmentCache.keys().next().value as string);
}

/**
 * M3 P9 Phase C1/C2: membership/visibility for the selected system, evaluated in
 * a Web Worker (main-thread fallback if the worker fails). Once per (system,
 * position, quality); never per frame, warp or camera move. Results are
 * applied only if they answer the LATEST request for the CURRENT system.
 * Disabled consumers never start the worker or load the catalogue.
 */
export function useNebulaEnvironment(
  system: { address: string; name: string }, context: GalacticContext | null, quality: SkyQuality, enabled: boolean
): NebulaEnvironmentState {
  const key = nebulaRequestKey(system, context, quality);
  const idle = (status: NebulaEnvironmentState['status']): NebulaEnvironmentState =>
    ({ status, address: system.address, key, environment: null, mode: null, requestId: null, timings: null, error: null });
  const [state, setState] = useState<NebulaEnvironmentState>(() => idle(enabled ? 'loading' : 'disabled'));
  const clientRef = useRef<NebulaEnvironmentClient | null>(null);
  // First-load timings are kept so later results still show them in diagnostics.
  const loadRef = useRef<{ load: NebulaLoadTimings | null; workerStartupMs: number | null }>({ load: null, workerStartupMs: null });

  useEffect(() => {
    if (!enabled) return;
    clientRef.current = acquireNebulaClient();
    return () => { clientRef.current = null; loadRef.current = { load: null, workerStartupMs: null }; releaseNebulaClient(); };
  }, [enabled]);

  useEffect(() => {
    const client = clientRef.current;
    if (!enabled || !client) { setState(idle('disabled')); return; }
    const cached = environmentCache.get(key);
    if (cached) { remember(key, cached); setState({ ...idle('ready'), environment: cached, mode: 'cache' }); return; }
    let current = true;
    setState(idle('loading'));
    client.request({ name: system.name, context }, quality).then(result => {
      if (!current || !result) return; // superseded, stale or disposed
      if (result.load) loadRef.current = { load: result.load, workerStartupMs: result.workerStartupMs };
      // DEV QA: full result for native worker-vs-direct parity checks.
      if (import.meta.env.DEV) (globalThis as { __nebulaLastEnvironment?: unknown }).__nebulaLastEnvironment = result.environment;
      remember(key, result.environment);
      setState({ status: 'ready', address: system.address, key, environment: result.environment, mode: result.mode, requestId: result.requestId,
        error: null, timings: { evaluateMs: result.evaluateMs, ...loadRef.current } });
    }, error => {
      if (current) setState({ ...idle('error'), error: error instanceof Error ? error.message : String(error) });
    });
    return () => { current = false; };
    // `idle` only reads system.address, already a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  // Same render as a system change: serve a cached result immediately so the
  // new scene's first bake already includes it (the effect then confirms it).
  if (enabled && state.key !== key) {
    const cached = environmentCache.get(key);
    return cached ? { ...idle('ready'), environment: cached, mode: 'cache' } : idle('loading');
  }
  return state;
}
