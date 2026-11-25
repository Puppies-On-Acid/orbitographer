import { stellarTextureKey } from '../domain/stellarAppearance.ts';
import type { StellarRecipe } from '../domain/stellarAppearance.ts';
import { BAKE_PRIORITY, postAndAwait, scheduleBake } from './bakeScheduler.ts';
import type { BakePriority } from './bakeScheduler.ts';

type Bake = { pixels: Uint8Array; milliseconds: number };
export interface BakeRequestOptions { priority?: BakePriority; signal?: AbortSignal }

// Completed photosphere maps shared by the orrery and the inspector (the
// bounded, prioritised, deduplicated worker scheduling lives in
// bakeScheduler.ts; workers are reused). At most three retained here.
const MAX_CACHED = 3;
const cache = new Map<string, Bake>();
const spawn = () => new Worker(new URL('./stellarTexture.worker.ts', import.meta.url), { type: 'module' });

export function requestStellarBake(recipe: StellarRecipe, options: BakeRequestOptions = {}): Promise<Bake> {
  const key = stellarTextureKey(recipe), cached = cache.get(key);
  if (cached) { cache.delete(key); cache.set(key, cached); return Promise.resolve(cached); }
  return scheduleBake<Bake>({
    kind: 'stellar', key: 'stellar:' + key, priority: options.priority ?? BAKE_PRIORITY.scene, spawn,
    run: worker => postAndAwait<Bake>(worker, { family: recipe.family, variant: recipe.variant }, 'Stellar texture')
  }, options.signal).then(bake => {
    cache.set(key, bake);
    while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
    return bake;
  });
}
