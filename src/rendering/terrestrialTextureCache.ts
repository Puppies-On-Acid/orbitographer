import type { TerrestrialBake } from '../domain/terrestrialSurface.ts';
import type { TerrestrialRecipe } from '../domain/terrestrialRecipe.ts';
import { recipeMaterialIds } from '../domain/terrestrialRecipe.ts';
import { ByteBudgetLru } from '../domain/byteBudgetCache.ts';
import { BAKE_PRIORITY, postAndAwait, scheduleBake } from './bakeScheduler.ts';
import type { BakeRequestOptions } from './stellarTextureCache.ts';

export type TerrestrialResult = { bake: TerrestrialBake; milliseconds: number; tilesUsed: number };
type Reply = { id: number; ok: boolean; bake?: TerrestrialBake; milliseconds?: number; tilesUsed?: number; error?: string };

// Completed bakes shared by the orrery and the inspector (separate WebGL
// contexts upload the same arrays). v0.5.6: a memory-budgeted LRU (bytes of
// the albedo/normal/roughness/cloud arrays, ~26 MiB per 2K bake, so about ten
// bakes) instead of four entries. Live textures reference the SAME arrays, so
// a cached bake that is also on screen costs no extra memory. Workers are
// reused (each keeps the ~23 MiB tile library) and limited to two
// concurrently by bakeScheduler.ts.
export const TERRESTRIAL_CACHE_BUDGET_BYTES = 256 * 1024 * 1024;
/** Bytes a completed bake keeps alive (its pixel arrays). */
export const terrestrialBakeBytes = (result: TerrestrialResult) =>
  result.bake.albedo.byteLength + result.bake.normal.byteLength + result.bake.roughness.byteLength + (result.bake.cloud?.byteLength ?? 0);
const cache = new ByteBudgetLru<string, TerrestrialResult>(TERRESTRIAL_CACHE_BUDGET_BYTES, terrestrialBakeBytes);
/** Drop cached bakes down to `bytes` (Low / Lightweight: 0, nothing to reuse soon).
 * A full clear also invalidates bakes still in flight: they still resolve for
 * their requesters, but never refill the cache. */
export function trimTerrestrialCache(bytes = 0) { if (bytes <= 0) cache.clear(); else cache.trim(bytes); }
/** Diagnostics: cached entries and bytes. */
export const terrestrialCacheUsage = () => ({ entries: cache.size, bytes: cache.bytes });
let nextId = 1;
const spawn = () => new Worker(new URL('./terrestrialTexture.worker.ts', import.meta.url), { type: 'module' });

/** Deduplicated, scheduled, cached bake request (identical keys bake once). */
export function requestTerrestrialBake(recipe: TerrestrialRecipe, options: BakeRequestOptions = {}): Promise<TerrestrialResult> {
  const cached = cache.get(recipe.key);
  if (cached) return Promise.resolve(cached);
  // Captured at request time: a later clear (High -> Low) makes this stale.
  const generation = cache.generation;
  return scheduleBake<TerrestrialResult>({
    kind: 'terrestrial', key: 'terrestrial:' + recipe.key, priority: options.priority ?? BAKE_PRIORITY.scene, spawn,
    run: worker => {
      const id = nextId++;
      return postAndAwait<TerrestrialResult>(worker, { id, recipe, tiles: recipeMaterialIds(recipe) }, 'Terrestrial texture', 120000, data => {
        const reply = data as Reply;
        if (reply.id !== id || !reply.ok || !reply.bake) throw new Error(reply.error ?? 'Terrestrial bake failed');
        return { bake: reply.bake, milliseconds: reply.milliseconds ?? 0, tilesUsed: reply.tilesUsed ?? 0 };
      });
    }
  }, options.signal).then(result => {
    cache.setIfCurrent(generation, recipe.key, result);
    return result;
  });
}
