import type { TerrestrialBake } from '../domain/terrestrialSurface.ts';
import type { CloudDeck } from '../domain/atmosphericClouds.ts';
import type { TerrestrialRecipe } from '../domain/terrestrialRecipe.ts';
import { recipeMaterialIds } from '../domain/terrestrialRecipe.ts';
import { ByteBudgetLru } from '../domain/byteBudgetCache.ts';
import { BAKE_PRIORITY, postAndAwait, scheduleBake } from './bakeScheduler.ts';
import type { BakeRequestOptions } from './stellarTextureCache.ts';

export type TerrestrialResult = { bake: TerrestrialBake; milliseconds: number; tilesUsed: number };
type Reply = { id: number; ok: boolean; bake?: TerrestrialBake; milliseconds?: number; tilesUsed?: number; error?: string };

// Completed bakes shared by the orrery and the inspector (separate WebGL
// contexts upload the same arrays). v0.5.6: a memory-budgeted LRU (bytes of
// the albedo/normal/roughness arrays, ~24 MiB per 2K bake, so about nine
// bakes) instead of four entries. Live textures reference the SAME arrays, so
// a cached bake that is also on screen costs no extra memory. Workers are
// reused (each keeps the ~23 MiB tile library) and limited to two
// concurrently by bakeScheduler.ts.
export const CLOUD_CACHE_BUDGET_BYTES = 32 * 1024 * 1024;
export const TERRESTRIAL_CACHE_BUDGET_BYTES = 256 * 1024 * 1024 - CLOUD_CACHE_BUDGET_BYTES;
/** Bytes a completed bake keeps alive (its pixel arrays). */
export const terrestrialBakeBytes = (result: TerrestrialResult) =>
  result.bake.albedo.byteLength + result.bake.normal.byteLength + result.bake.roughness.byteLength;
const cache = new ByteBudgetLru<string, TerrestrialResult>(TERRESTRIAL_CACHE_BUDGET_BYTES, terrestrialBakeBytes);
// Package B-R (BRA-B-002): results currently shown by a live texture set (any
// view, including a scene being retired), shared by key at no extra memory:
// those textures already hold the same arrays. Mirrors the gas registry
// (gasTextureCache.ts). Before, a key evicted from the byte-budgeted LRU was
// re-baked even while identical arrays were on screen, e.g. when a journal
// update rebuilt a large system's scene or the inspector selected a body
// whose surface the orrery was already showing. Low still clears `cache`; a
// live entry disappears as soon as its last texture set is disposed.
const live = new Map<string, { result: TerrestrialResult; users: number }>();
/** Register a live texture set's use of a result (pair with `releaseTerrestrialBake`). */
export function retainTerrestrialBake(key: string, result: TerrestrialResult) {
  const entry = live.get(key);
  if (entry) entry.users++;
  else live.set(key, { result, users: 1 });
}
export function releaseTerrestrialBake(key: string) {
  const entry = live.get(key);
  if (entry && --entry.users <= 0) live.delete(key);
}
/** Live result count (diagnostics/tests). */
export const liveTerrestrialBakes = () => live.size;
export type CloudResult = { width: number; height: number; data: Uint8Array; milliseconds: number };
const cloudCache = new ByteBudgetLru<string, CloudResult>(CLOUD_CACHE_BUDGET_BYTES, result => result.data.byteLength);
/** Drop cached bakes down to `bytes` (Low / Lightweight: 0, nothing to reuse soon).
 * A full clear also invalidates bakes still in flight: they still resolve for
 * their requesters, but never refill the cache. */
export function trimTerrestrialCache(bytes = 0) { if (bytes <= 0) cache.clear(); else cache.trim(bytes); }
export function clearCloudCache() { cloudCache.clear(); }
export const cloudCacheUsage = () => ({ entries: cloudCache.size, bytes: cloudCache.bytes });
/** Diagnostics: cached entries and bytes. */
export const terrestrialCacheUsage = () => ({ entries: cache.size, bytes: cache.bytes });
let nextId = 1;
const spawn = () => new Worker(new URL('./terrestrialTexture.worker.ts', import.meta.url), { type: 'module' });

/** Shared worker pool and cancellation policy, independently keyed pixel arrays. */
export function requestCloudBake(deck: CloudDeck, options: BakeRequestOptions = {}): Promise<CloudResult> {
  const cached = cloudCache.get(deck.key);
  if (cached) return Promise.resolve(cached);
  const generation = cloudCache.generation;
  return scheduleBake<CloudResult>({
    kind: 'terrestrial', key: 'cloud:' + deck.key, priority: options.priority ?? BAKE_PRIORITY.scene, rank: options.rank, spawn,
    run: worker => {
      const id = nextId++;
      return postAndAwait<CloudResult>(worker, { id, cloud: deck.bake }, 'Atmospheric cloud texture', 120000, data => {
        const reply = data as { id: number; ok: boolean; cloud?: Omit<CloudResult, 'milliseconds'>; milliseconds?: number; error?: string };
        if (reply.id !== id || !reply.ok || !reply.cloud) throw new Error(reply.error ?? 'Cloud bake failed');
        return { ...reply.cloud, milliseconds: reply.milliseconds ?? 0 };
      });
    }
  }, options.signal, options.demote).then(result => {
    cloudCache.setIfCurrent(generation, deck.key, result);
    return result;
  });
}

/** Deduplicated, scheduled, cached bake request (identical keys bake once). */
export function requestTerrestrialBake(recipe: TerrestrialRecipe, options: BakeRequestOptions = {}): Promise<TerrestrialResult> {
  const key = recipe.surfaceKey ?? recipe.key;
  const shared = live.get(key);
  if (shared) return Promise.resolve(shared.result);
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);
  // Captured at request time: a later clear (High -> Low) makes this stale.
  const generation = cache.generation;
  return scheduleBake<TerrestrialResult>({
    kind: 'terrestrial', key: 'terrestrial:' + key, priority: options.priority ?? BAKE_PRIORITY.scene, rank: options.rank, spawn,
    run: worker => {
      const id = nextId++;
      return postAndAwait<TerrestrialResult>(worker, { id, recipe: { ...recipe, clouds: null }, tiles: recipeMaterialIds(recipe) }, 'Terrestrial texture', 120000, data => {
        const reply = data as Reply;
        if (reply.id !== id || !reply.ok || !reply.bake) throw new Error(reply.error ?? 'Terrestrial bake failed');
        return { bake: reply.bake, milliseconds: reply.milliseconds ?? 0, tilesUsed: reply.tilesUsed ?? 0 };
      });
    }
  }, options.signal, options.demote).then(result => {
    cache.setIfCurrent(generation, key, result);
    return result;
  });
}
