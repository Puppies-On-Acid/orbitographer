import { gasSpecArtVersion, gasSpecKey } from '../domain/gasAppearance.ts';
import type { GasRecipe } from '../domain/gasAppearance.ts';
import { BAKE_PRIORITY, noteResidencyCache, postAndAwait, scheduleBake } from './bakeScheduler.ts';
import type { BakeRequestOptions } from './stellarTextureCache.ts';
import { lookupPersistentMaterial, noteMaterialWorkerCompletion, queueMaterialWriteBack, terrainCacheEpoch, terrainResearch } from './terrestrialPersistence.ts';
import { sha256 } from './terrestrialPersistenceLayout.ts';

type Bake = { pixels: Uint8Array; milliseconds: number };
/** One map per distinct bake spec. Since gas-families-4 a spec is per body
 * (journal-driven scales + identity seed), so the orrery and the inspector
 * share a body's map, while different bodies rarely do. */
/** Issue #102: styled specs live in the gas-layers-3 namespace, Package B
 * layered specs (no style) in gas-layers-2, legacy specs keep gas-families-4;
 * old maps are never mistaken for new ones. */
export const gasTextureKey = (recipe: Pick<GasRecipe, 'bake'>) => gasSpecArtVersion(recipe.bake) + ':' + gasSpecKey(recipe.bake);

// Three completed maps / 24 MiB retained by this cache beyond the live maps
// below. Scheduling, deduplication and worker reuse: bakeScheduler.ts.
const MAX_CACHED = 3;
const cache = new Map<string, Bake>();
// Maps currently shown by a live texture (any view or a scene being retired),
// shared by key at no extra memory: the texture already holds the same
// buffer. A scene rebuild (e.g. Low <-> High) or an inspector selection then
// reuses every giant's map instead of re-baking beyond the 3-entry LRU.
const live = new Map<string, { bake: Bake; users: number }>();
const spawn = () => new Worker(new URL('./gasTexture.worker.ts', import.meta.url), { type: 'module' });
if (terrainResearch) Object.assign(globalThis, {
  __issue130GasPixels: async () => {
    const hashes: string[] = [];
    for (const [key, { bake }] of live) {
      hashes.push(await sha256(new TextEncoder().encode(key)) + ':' + await sha256(bake.pixels as Uint8Array<ArrayBuffer>));
    }
    return hashes.sort();
  },
});

function gasReply(family: 'gas' | 'gasPreview', data: unknown): Bake {
  const bake = data as Bake;
  noteMaterialWorkerCompletion(family, bake.milliseconds);
  return bake;
}

/** Register a live texture's use of a map (pair with `releaseGasBake`). */
export function retainGasBake(key: string, bake: Bake) {
  const entry = live.get(key);
  if (entry) entry.users++;
  else live.set(key, { bake, users: 1 });
}
export function releaseGasBake(key: string) {
  const entry = live.get(key);
  if (entry && --entry.users <= 0) live.delete(key);
}
/** Live map count (diagnostics/tests). */
export const liveGasBakes = () => live.size;

/** Quick preview size: 1/16 of the 2K work, same spherical pattern. */
export const GAS_PREVIEW_WIDTH = 512, GAS_PREVIEW_HEIGHT = 256;

/** True when the 2K map is immediately available (shown elsewhere or cached). */
export function hasGasBake(recipe: Pick<GasRecipe, 'bake'>): boolean {
  const key = gasTextureKey(recipe);
  return live.has(key) || cache.has(key);
}

/**
 * Progressive first visit: a 512x256 bake of the SAME map, shown until the
 * 2K bake replaces it. Callers request the 2K map only after the preview
 * resolves, so with one worker (unfocused, e.g. beside Elite) every giant
 * of a new system shows its own bands before any 2K bake starts. Previews
 * run ahead of full bakes of the same priority (`quick`), and the last
 * MAX_PREVIEWS stay cached (0.5 MiB each, 24 MiB) so a revisited system shows
 * every giant's own pattern at once while evicted 2K maps re-bake.
 */
const MAX_PREVIEWS = 48;
const previews = new Map<string, Bake>();
export function requestGasPreview(recipe: Pick<GasRecipe, 'bake'>, options: BakeRequestOptions = {}): Promise<Bake> {
  const key = gasTextureKey(recipe), cached = previews.get(key);
  if (cached) { noteResidencyCache('gasPreview', 'cacheHits'); previews.delete(key); previews.set(key, cached); return Promise.resolve(cached); }
  noteResidencyCache('gasPreview', 'misses');
  return scheduleBake<Bake>({
    kind: 'gas', key: 'gas-preview:' + key, priority: options.priority ?? BAKE_PRIORITY.scene, rank: options.rank, spawn, quick: true,
    // The cache shares the read-only buffer with the textures that show it (as the 2K cache does).
    run: worker => postAndAwait<Bake>(worker, { spec: recipe.bake, width: GAS_PREVIEW_WIDTH, height: GAS_PREVIEW_HEIGHT },
      'Gas preview', 60000, data => gasReply('gasPreview', data))
  }, options.signal, options.demote).then(bake => {
    previews.set(key, bake);
    while (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!);
    return bake;
  });
}

/** GPU adoption: canonical CPU memory and persistent hits take precedence.
 * A GPU miss never writes approximate GPU pixels into the CPU namespace. */
export async function findCachedGasBake(recipe: Pick<GasRecipe, 'bake'>, options: BakeRequestOptions = {},
  firstDraw?: AbortSignal): Promise<Bake | null> {
  const key = gasTextureKey(recipe);
  const shared = live.get(key);
  if (shared) { noteResidencyCache('gas', 'liveHits'); return shared.bake; }
  const cached = cache.get(key);
  if (cached) { noteResidencyCache('gas', 'cacheHits'); cache.delete(key); cache.set(key,cached); return cached; }
  const epoch = terrainCacheEpoch();
  const lookup = lookupPersistentMaterial(key,{family:'gas',spec:recipe.bake},options,firstDraw);
  if (!lookup) return null;
  const candidate = await lookup;
  options.signal?.throwIfAborted();
  if (!candidate?.pixels || epoch !== terrainCacheEpoch()) return null;
  const bake = { pixels: new Uint8Array(candidate.pixels), milliseconds: 0 };
  cache.set(key,bake);
  while(cache.size>MAX_CACHED)cache.delete(cache.keys().next().value!);
  return bake;
}

export function requestGasBake(recipe: Pick<GasRecipe, 'bake'>, options: BakeRequestOptions = {},
  beforeGenerate?: () => Promise<unknown>, firstDraw?: AbortSignal): Promise<Bake> {
  const key = gasTextureKey(recipe), shared = live.get(key);
  if (shared) { noteResidencyCache('gas', 'liveHits'); return Promise.resolve(shared.bake); }
  const cached = cache.get(key);
  if (cached) { noteResidencyCache('gas', 'cacheHits'); cache.delete(key); cache.set(key, cached); return Promise.resolve(cached); }
  noteResidencyCache('gas', 'misses');
  const epoch = terrainCacheEpoch();
  const generate = () => scheduleBake<Bake>({
    kind: 'gas', key: 'gas:' + key, priority: options.priority ?? BAKE_PRIORITY.scene, rank: options.rank, spawn,
    run: worker => postAndAwait<Bake>(worker, { spec: recipe.bake }, 'Gas texture', 60000, data => gasReply('gas', data))
  }, options.signal, options.demote);
  const fallback = () => beforeGenerate ? beforeGenerate().then(() => {
    options.signal?.throwIfAborted();
    return live.get(key)?.bake ?? cache.get(key) ?? generate();
  }) : generate();
  const lookup = lookupPersistentMaterial(key, { family: 'gas', spec: recipe.bake }, options, firstDraw);
  const result = lookup ? lookup.then(async candidate => {
    options.signal?.throwIfAborted();
    if (candidate?.pixels && epoch === terrainCacheEpoch()) return { pixels: new Uint8Array(candidate.pixels), milliseconds: 0 };
    const bake = live.get(key)?.bake ?? cache.get(key) ?? await fallback();
    if (!options.signal?.aborted && !options.demote?.aborted) queueMaterialWriteBack('gas', bake, candidate, epoch);
    return bake;
  }) : fallback();
  return result.then(bake => {
    if (epoch !== terrainCacheEpoch()) return bake;
    cache.set(key, bake);
    while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
    return bake;
  });
}
