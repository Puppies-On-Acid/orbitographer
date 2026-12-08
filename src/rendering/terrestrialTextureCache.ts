import type { TerrestrialBake } from '../domain/terrestrialSurface.ts';
import type { CloudDeck } from '../domain/atmosphericClouds.ts';
import type { TerrestrialRecipe } from '../domain/terrestrialRecipe.ts';
import { decodedBaseBudget, productionDecodedBaseBudget, dedicatedRendererBytes, recipeMaterialIds } from '../domain/terrestrialRecipe.ts';
import { ByteBudgetLru } from '../domain/byteBudgetCache.ts';
import { BAKE_PRIORITY, clearDecodedWorkerBases, noteResidencyCache, postAndAwait, scheduleBake } from './bakeScheduler.ts';
import type { HardwareCapacity } from '../domain/types.ts';
import type { BakeRequestOptions } from './stellarTextureCache.ts';
import { attestTerrestrialAssets, lookupPersistentMaterial, noteMaterialWorkerCompletion, queueMaterialWriteBack,
  terrainCacheEpoch, terrainResearch } from './terrestrialPersistence.ts';
import { sha256, terrainPlanes, unpackTerrain } from './terrestrialPersistenceLayout.ts';
import type { TerrainPixels } from './terrestrialPersistenceLayout.ts';
import type { Assets } from './terrestrialPersistence.worker.ts';

export type TerrestrialResult = { bake: TerrainPixels; milliseconds: number; tilesUsed: number };
type BaseMetrics = { budgetBytes: number; requested: boolean; hit: boolean; retained: boolean;
  baseMs: number; decodeMs: number; synthesisMs: number; bytes: number; entries: number };
type Reply = { id: number; ok: boolean; bake?: TerrestrialBake; milliseconds?: number; tilesUsed?: number; error?: string; baseMetrics?: BaseMetrics; assets?: Assets };

// DEV-only, count/time/byte diagnostics per actual completed worker job,
// before deduped consumers run; never retain body identifiers or pixel data.
const experimental = !!import.meta.env?.DEV;
const overrideValue = experimental ? import.meta.env?.VITE_ISSUE149_BASE_CACHE_MIB : undefined;
const overrideBudget = overrideValue === undefined ? null : decodedBaseBudget(overrideValue);
let hardware: HardwareCapacity | null = null;
const renderers = new Map<'orrery' | 'preview', string | null>();
const rendererIdentities = new WeakMap<WebGL2RenderingContext, string | null>();
/** Reuse the existing one-time renderer observation and native hardware snapshot. */
export function observedRendererCapacity(gl: WebGL2RenderingContext) {
  return { ram: hardware?.installedRamBytes ?? null,
    dedicated: dedicatedRendererBytes(hardware, rendererIdentities.get(gl) ?? null) };
}
let baseBudgetBytes = overrideBudget ?? 0;
let baseGeneration = 0;
function clearDecodedBases() {
  baseGeneration++;
  clearDecodedWorkerBases(baseGeneration);
}
function updateBaseBudget() {
  const next = overrideBudget ?? productionDecodedBaseBudget(hardware, [...renderers.values()]);
  if (next !== baseBudgetBytes) {
    baseBudgetBytes = next;
    clearDecodedBases();
  }
}
/** Native hardware snapshot supplied by UI startup, never queried per bake. */
export function configureDecodedBaseHardware(value: HardwareCapacity | null): void {
  hardware = value;
  updateBaseBudget();
}
/** One query per actual renderer creation, no extra GL context or per-frame
 * query. An unavailable/unknown renderer fails closed. */
export function observeDecodedBaseRenderer(view: 'orrery' | 'preview', gl: WebGL2RenderingContext): void {
  let renderer: string | null = null;
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const value: unknown = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
    if (typeof value === 'string') renderer = value;
  } catch { /* hardware info not available */ }
  rendererIdentities.set(gl, renderer);
  renderers.set(view, renderer);
  updateBaseBudget();
}
const baseStats = { surfaceJobs: 0, requests: 0, hits: 0, misses: 0, retainedMisses: 0,
  baseMs: 0, decodeMs: 0, synthesisMs: 0, maxWorkerBytes: 0, maxWorkerEntries: 0, mismatches: 0 };
const composites = new Set<string>();
function recordBaseMetrics(m: BaseMetrics | undefined, composite: string | null, budget: number): void {
  if (!experimental) return;
  if (!m || m.budgetBytes !== budget || m.bytes > budget) { baseStats.mismatches++; return; }
  baseStats.surfaceJobs++;
  if (m.requested) {
    baseStats.requests++;
    if (composite) composites.add(composite);
    if (m.hit) baseStats.hits++; else { baseStats.misses++; if (m.retained) baseStats.retainedMisses++; }
    baseStats.baseMs += m.baseMs;
    baseStats.decodeMs += m.decodeMs;
  }
  baseStats.synthesisMs += m.synthesisMs;
  baseStats.maxWorkerBytes = Math.max(baseStats.maxWorkerBytes, m.bytes);
  baseStats.maxWorkerEntries = Math.max(baseStats.maxWorkerEntries, m.entries);
}
const decodedBaseStats = () => ({ budgetBytes: baseBudgetBytes, ...baseStats, distinctComposites: composites.size,
  override: overrideBudget !== null, installedRamBytes: hardware?.installedRamBytes ?? null,
  rendererDedicatedBytes: [...renderers.values()].map(renderer => dedicatedRendererBytes(hardware, renderer)),
  baseGeneration });
if (experimental) (globalThis as { __issue149BaseStats?: typeof decodedBaseStats }).__issue149BaseStats = decodedBaseStats;

// Completed bakes shared by the orrery and the inspector (separate WebGL
// contexts upload the same arrays). v0.5.6: a memory-budgeted LRU (bytes of
// the albedo/normal/roughness arrays, ~24 MiB per 2K bake, so about nine
// bakes) instead of four entries. Live textures reference the SAME arrays, so
// a cached bake that is also on screen costs no extra memory. Workers are
// reused (each keeps the bounded tile library); the adaptive concurrency
// policy is owned by bakeScheduler.ts (#148).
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
const workerAssets = new WeakMap<TerrainPixels, Assets>();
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
export function trimTerrestrialCache(bytes = 0) {
  if (bytes <= 0) { cache.clear(); clearDecodedBases(); } else cache.trim(bytes);
}
export function clearCloudCache() { cloudCache.clear(); }
export const cloudCacheUsage = () => ({ entries: cloudCache.size, bytes: cloudCache.bytes });
/** Diagnostics: cached entries and bytes. */
export const terrestrialCacheUsage = () => ({ entries: cache.size, bytes: cache.bytes });
let nextId = 1;
const spawn = () => new Worker(new URL('./terrestrialTexture.worker.ts', import.meta.url), { type: 'module' });

// Opt-in QA compares all three live CPU planes from generated and cached
// scenes. Hash one plane at a time once the measured scene has settled.
if (terrainResearch) Object.assign(globalThis, {
  __issue130TerrainPixels: async () => {
    const fingerprints: string[] = [];
    for (const [key, { result }] of live) {
      const planes = [await sha256(new TextEncoder().encode(key))];
      for (const plane of terrainPlanes(result.bake)) planes.push(await sha256(plane as Uint8Array<ArrayBuffer>));
      fingerprints.push(planes.join(':'));
    }
    return fingerprints.sort();
  },
});

/** Shared worker pool and cancellation policy, independently keyed pixel arrays. */
export function requestCloudBake(deck: CloudDeck, options: BakeRequestOptions = {}): Promise<CloudResult> {
  const cached = cloudCache.get(deck.key);
  if (cached) { noteResidencyCache('cloud', 'cacheHits'); return Promise.resolve(cached); }
  noteResidencyCache('cloud', 'misses');
  const generation = cloudCache.generation;
  return scheduleBake<CloudResult>({
    kind: 'terrestrial', key: 'cloud:' + deck.key, priority: options.priority ?? BAKE_PRIORITY.scene, rank: options.rank, spawn,
    run: worker => {
      const id = nextId++;
      return postAndAwait<CloudResult>(worker, { id, cloud: deck.bake }, 'Atmospheric cloud texture', 120000, data => {
        const reply = data as { id: number; ok: boolean; cloud?: Omit<CloudResult, 'milliseconds'>; milliseconds?: number; error?: string };
        if (reply.id !== id || !reply.ok || !reply.cloud) throw new Error(reply.error ?? 'Cloud bake failed');
        noteMaterialWorkerCompletion('cloud', reply.milliseconds ?? 0);
        return { ...reply.cloud, milliseconds: reply.milliseconds ?? 0 };
      });
    }
  }, options.signal, options.demote).then(result => {
    cloudCache.setIfCurrent(generation, deck.key, result);
    return result;
  });
}

/** Deduplicated, scheduled, cached bake request (identical keys bake once). */
export function requestTerrestrialBake(recipe: TerrestrialRecipe, options: BakeRequestOptions = {}, firstDraw?: AbortSignal): Promise<TerrestrialResult> {
  const key = recipe.surfaceKey ?? recipe.key;
  const shared = live.get(key);
  if (shared) { noteResidencyCache('terrestrial', 'liveHits'); return Promise.resolve(shared.result); }
  const cached = cache.get(key);
  if (cached) { noteResidencyCache('terrestrial', 'cacheHits'); return Promise.resolve(cached); }
  noteResidencyCache('terrestrial', 'misses');
  // Captured at request time: a later clear (High -> Low) makes this stale.
  const generation = cache.generation;
  const requestedBaseGeneration = baseGeneration;
  const epoch = terrainCacheEpoch();
  const generate = () => scheduleBake<TerrestrialResult>({
    kind: 'terrestrial', key: 'terrestrial:' + key, priority: options.priority ?? BAKE_PRIORITY.scene, rank: options.rank, spawn,
    run: worker => {
      const id = nextId++;
      const budget = baseBudgetBytes;
      return postAndAwait<TerrestrialResult>(worker, { id, recipe: { ...recipe, clouds: null }, tiles: recipeMaterialIds(recipe),
        attestAssets: attestTerrestrialAssets(),
        baseGeneration: requestedBaseGeneration, currentBaseGeneration: baseGeneration, baseBudgetBytes: budget }, 'Terrestrial texture', 120000, data => {
        const reply = data as Reply;
        if (reply.id !== id || !reply.ok || !reply.bake) throw new Error(reply.error ?? 'Terrestrial bake failed');
        recordBaseMetrics(reply.baseMetrics, recipe.composite, budget);
        noteMaterialWorkerCompletion('terrestrial', reply.milliseconds ?? 0);
        if (reply.assets) workerAssets.set(reply.bake, reply.assets);
        return { bake: reply.bake, milliseconds: reply.milliseconds ?? 0, tilesUsed: reply.tilesUsed ?? 0 };
      });
    }
  }, options.signal, options.demote);
  const lookup = lookupPersistentMaterial(key, { family: 'terrestrial', recipe }, options, firstDraw);
  const result = lookup ? lookup.then(async candidate => {
    options.signal?.throwIfAborted();
    if (candidate?.pixels && terrainCacheEpoch() === epoch) {
      return { bake: unpackTerrain(candidate.pixels), milliseconds: 0, tilesUsed: 0 };
    }
    const result = live.get(key)?.result ?? cache.get(key) ?? await generate();
    if (!options.signal?.aborted && !options.demote?.aborted) {
      queueMaterialWriteBack('terrestrial', result.bake, candidate, epoch, workerAssets.get(result.bake));
    }
    return result;
  }) : generate();
  return result.then(result => {
    cache.setIfCurrent(generation, key, result);
    return result;
  });
}
