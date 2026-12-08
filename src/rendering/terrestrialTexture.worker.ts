import { decodePng } from '../domain/png.ts';
import { libraryTilePath } from '../domain/terrestrialLibrary.ts';
import { M3_PREVIEW_CATALOG, reviewMaterialPaths } from '../domain/m3Preview.ts';
import { bakeCloudDeck, bakeTerrestrial, boundTileCache, prepareTile, DecodedBaseCache } from '../domain/terrestrialSurface.ts';
import type { BaseMaps, DetailTile } from '../domain/terrestrialSurface.ts';
import type { TerrestrialRecipe } from '../domain/terrestrialRecipe.ts';
import { sha256 } from './terrestrialPersistenceLayout.ts';
import type { Assets } from './terrestrialPersistence.worker.ts';

// One persistent serial authoring worker: decodes only the library tiles a
// recipe names, keeps at most MAX_DECODED_TILES of them (LRU, ≈ 22 MiB;
// pre-M6 Stage 3), bakes, and transfers the maps. No synthesis ever runs in
// a render loop.
type Request = { id: number; recipe: TerrestrialRecipe; tiles: string[]; baseGeneration: number; currentBaseGeneration: number; baseBudgetBytes: number; attestAssets?: boolean }
  | { id: number; cloud: import('../domain/atmosphericClouds.ts').CloudBakeRecipe }
  | { clearBaseGeneration: number };
const tiles = new Map<string, DetailTile | null>();
const tileDigests = new WeakMap<DetailTile, string>();
const baseDigests = new WeakMap<BaseMaps, Assets>();
const experimental = !!import.meta.env?.DEV;
let baseBudget = 0;
let bases = new DecodedBaseCache(0);
let currentGeneration = 0;

async function fetchPng(path: string, onDecoded?: (milliseconds: number) => void, assets?: Assets) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + path);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const hash = assets ? sha256(bytes).catch(() => undefined) : undefined;
  const start = onDecoded ? performance.now() : 0;
  const decoded = await decodePng(bytes);
  onDecoded?.(performance.now() - start);
  if (assets) {
    const digest = await hash;
    if (digest) assets[path] = digest;
  }
  return decoded;
}

async function tile(id: string, observed?: Assets): Promise<DetailTile | null> {
  const path = libraryTilePath(id);
  const existing = tiles.get(id);
  // A renderer can opt in after these tiles were decoded without attestation.
  if (observed && existing && !tileDigests.has(existing)) tiles.delete(id);
  if (tiles.has(id)) {
    // Refresh recency (Map insertion order is the LRU order).
    const cached = tiles.get(id)!;
    tiles.delete(id);
    tiles.set(id, cached);
  } else {
    try {
      const digests = observed ? {} as Assets : undefined;
      const image = await fetchPng(path, undefined, digests);
      if (image.channels !== 4) throw new Error('Library tile is not RGBA: ' + id);
      const prepared = prepareTile(id, image.width, image.height, image.data);
      tiles.set(id, prepared);
      if (digests?.[path]) tileDigests.set(prepared, digests[path]);
    } catch (error) {
      // A missing tile degrades to procedural detail for that zone only.
      console.warn('Terrestrial library tile unavailable', id, error);
      tiles.set(id, null);
    }
  }
  const prepared = tiles.get(id) ?? null;
  const digest = prepared && observed ? tileDigests.get(prepared) : undefined;
  if (observed && digest) observed[path] = digest;
  return prepared;
}

async function base(composite: string, validate: boolean, onDecoded?: (milliseconds: number) => void, attest?: boolean): Promise<BaseMaps> {
  const paths = reviewMaterialPaths(composite);
  const assets = attest ? {} as Assets : undefined;
  const [albedo, normal, roughness] = await Promise.all([
    fetchPng(paths.albedo, onDecoded, assets), fetchPng(paths.normal, onDecoded, assets), fetchPng(paths.roughness, onDecoded, assets)]);
  if (validate && (normal.width !== albedo.width || normal.height !== albedo.height || roughness.width !== albedo.width || roughness.height !== albedo.height)) {
    throw new Error('Composite map dimensions differ: ' + composite);
  }
  const maps = {
    width: albedo.width, height: albedo.height,
    albedo: albedo.data, albedoChannels: albedo.channels,
    normal: normal.data, normalChannels: normal.channels,
    roughness: roughness.data, roughnessChannels: roughness.channels
  };
  if (assets) baseDigests.set(maps, assets);
  return maps;
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const request = event.data;
  // No reply: the scheduler's current job still owns its reply handler.
  if ('clearBaseGeneration' in request) {
    currentGeneration = Math.max(currentGeneration, request.clearBaseGeneration);
    bases.advance(currentGeneration);
    return;
  }
  const { id } = request;
  try {
    const start = performance.now();
    if ('cloud' in request) {
      const cloud = bakeCloudDeck(request.cloud);
      self.postMessage({ id, ok: true, cloud, milliseconds: performance.now() - start }, { transfer: [cloud.data.buffer] });
      return;
    }
    const { recipe } = request;
    currentGeneration = Math.max(currentGeneration, request.currentBaseGeneration);
    // Only the main-thread policy selects a budget. Production accepts 0/48;
    // DEV additionally accepts the 24 MiB benchmark case.
    const requestedBudget = request.baseBudgetBytes === 48 * 2 ** 20 ||
      (experimental && request.baseBudgetBytes === 24 * 2 ** 20) ? request.baseBudgetBytes : 0;
    if (requestedBudget !== baseBudget) {
      baseBudget = requestedBudget;
      bases = new DecodedBaseCache(baseBudget);
    }
    bases.advance(currentGeneration);
    const available = new Map<string, DetailTile>();
    const assets = request.attestAssets ? {} as Assets : undefined;
    for (const name of request.tiles) {
      const loaded = await tile(name, assets);
      if (loaded) available.set(name, loaded);
    }
    boundTileCache(tiles, new Set(request.tiles));
    const baseStart = experimental ? performance.now() : 0;
    const generation = request.baseGeneration;
    bases.advance(currentGeneration);
    // Approved catalog+material IDs identify immutable, build-pinned assets.
    // No body IDs, output buffers, cross-worker sharing or disk persistence.
    let decodeMs = 0;
    const input = recipe.mode === 'overlay' && recipe.composite
      ? experimental || baseBudget > 0
        ? await bases.load(M3_PREVIEW_CATALOG + ':' + recipe.composite + (request.attestAssets ? ':attested' : ''),
          generation, () => base(recipe.composite!, true, experimental ? ms => { decodeMs += ms; } : undefined, request.attestAssets))
        : { maps: await base(recipe.composite, false, undefined, request.attestAssets), hit: false, retained: false }
      : null;
    if (assets && input) Object.assign(assets, baseDigests.get(input.maps));
    const baseMs = experimental ? performance.now() - baseStart : 0;
    const synthesisStart = experimental ? performance.now() : 0;
    const bake = bakeTerrestrial(recipe, available, input?.maps ?? null);
    const baseMetrics = experimental ? {
      budgetBytes: baseBudget, requested: input !== null, hit: input?.hit ?? false,
      retained: input?.retained ?? false, baseMs: input ? baseMs : 0, decodeMs,
      synthesisMs: performance.now() - synthesisStart, bytes: bases.bytes, entries: bases.entries
    } : undefined;
    const transfer: ArrayBuffer[] = [bake.albedo.buffer, bake.normal.buffer, bake.roughness.buffer] as ArrayBuffer[];
    self.postMessage({ id, ok: true, bake, milliseconds: performance.now() - start, tilesUsed: available.size, tilesCached: tiles.size, baseMetrics, assets }, { transfer });
  } catch (error) {
    self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
