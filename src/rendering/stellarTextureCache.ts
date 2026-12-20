import { stellarTextureKey } from '../domain/stellarAppearance.ts';
import type { StellarRecipe } from '../domain/stellarAppearance.ts';
import { BAKE_PRIORITY, noteResidencyCache, postAndAwait, scheduleBake } from './bakeScheduler.ts';
import type { BakePriority } from './bakeScheduler.ts';
import { lookupPersistentMaterial, noteMaterialWorkerCompletion, queueMaterialWriteBack, terrainCacheEpoch, terrainResearch } from './terrestrialPersistence.ts';
import { sha256 } from './terrestrialPersistenceLayout.ts';

type Bake = { pixels: Uint8Array; milliseconds: number };
/** Package B-R: `rank` orders jobs within a priority; `demote` turns this request into background interest. */
export interface BakeRequestOptions { priority?: BakePriority; signal?: AbortSignal; rank?: number; demote?: AbortSignal }

// Completed photosphere maps shared by the orrery and the inspector (the
// bounded, prioritised, deduplicated worker scheduling lives in
// bakeScheduler.ts; workers are reused). At most three retained here.
const MAX_CACHED = 3;
const cache = new Map<string, Bake>();
const live = new Map<string, { bake: Bake; users: number }>();
const spawn = () => new Worker(new URL('./stellarTexture.worker.ts', import.meta.url), { type: 'module' });
export function retainStellarBake(key: string, bake: Bake) {
  const record = live.get(key);
  if (record) record.users++;
  else live.set(key, { bake, users: 1 });
}

export function releaseStellarBake(key: string) {
  const record = live.get(key);
  if (record && --record.users === 0) live.delete(key);
}

if (terrainResearch) Object.assign(globalThis, {
  __issue130StellarPixels: async () => {
    const hashes: string[] = [];
    for (const [key, { bake }] of live) {
      hashes.push(await sha256(new TextEncoder().encode(key)) + ':' + await sha256(bake.pixels as Uint8Array<ArrayBuffer>));
    }
    return hashes.sort();
  },
});

export function requestStellarBake(recipe: StellarRecipe, options: BakeRequestOptions = {}, firstDraw?: AbortSignal): Promise<Bake> {
  const key = stellarTextureKey(recipe);
  const shared = live.get(key);
  if (shared) { noteResidencyCache('stellar', 'liveHits'); return Promise.resolve(shared.bake); }
  const cached = cache.get(key);
  if (cached) { noteResidencyCache('stellar', 'cacheHits'); cache.delete(key); cache.set(key, cached); return Promise.resolve(cached); }
  noteResidencyCache('stellar', 'misses');
  const epoch = terrainCacheEpoch();
  const generate = () => scheduleBake<Bake>({
    kind: 'stellar', key: 'stellar:' + key, priority: options.priority ?? BAKE_PRIORITY.scene, rank: options.rank, spawn,
    run: worker => postAndAwait<Bake>(worker, { family: recipe.bakeFamily ?? recipe.family, variant: recipe.variant }, 'Stellar texture', 60000, data => {
      const bake = data as Bake;
      noteMaterialWorkerCompletion('stellar', bake.milliseconds);
      return bake;
    })
  }, options.signal, options.demote);
  const lookup = lookupPersistentMaterial(key, { family: 'stellar', stellarFamily: recipe.bakeFamily ?? recipe.family, variant: recipe.variant },
    options, firstDraw);
  const result = lookup ? lookup.then(async candidate => {
    options.signal?.throwIfAborted();
    if (candidate?.pixels && epoch === terrainCacheEpoch()) return { pixels: new Uint8Array(candidate.pixels), milliseconds: 0 };
    const bake = live.get(key)?.bake ?? cache.get(key) ?? await generate();
    if (!options.signal?.aborted && !options.demote?.aborted) queueMaterialWriteBack('stellar', bake, candidate, epoch);
    return bake;
  }) : generate();
  return result.then(bake => {
    if (epoch !== terrainCacheEpoch()) return bake;
    cache.set(key, bake);
    while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
    return bake;
  });
}
