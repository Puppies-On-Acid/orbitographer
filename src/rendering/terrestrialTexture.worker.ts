import { decodePng } from '../domain/png.ts';
import { libraryTilePath } from '../domain/terrestrialLibrary.ts';
import { reviewMaterialPaths } from '../domain/m3Preview.ts';
import { bakeCloudDeck, bakeTerrestrial, boundTileCache, prepareTile } from '../domain/terrestrialSurface.ts';
import type { BaseMaps, DetailTile } from '../domain/terrestrialSurface.ts';
import type { TerrestrialRecipe } from '../domain/terrestrialRecipe.ts';

// One persistent serial authoring worker: decodes only the library tiles a
// recipe names, keeps at most MAX_DECODED_TILES of them (LRU, ≈ 22 MiB;
// pre-M6 Stage 3), bakes, and transfers the maps. No synthesis ever runs in
// a render loop.
type Request = { id: number; recipe: TerrestrialRecipe; tiles: string[] }
  | { id: number; cloud: import('../domain/atmosphericClouds.ts').CloudBakeRecipe };
const tiles = new Map<string, DetailTile | null>();

async function fetchPng(path: string) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + path);
  return decodePng(new Uint8Array(await response.arrayBuffer()));
}

async function tile(id: string): Promise<DetailTile | null> {
  if (tiles.has(id)) {
    // Refresh recency (Map insertion order is the LRU order).
    const cached = tiles.get(id)!;
    tiles.delete(id);
    tiles.set(id, cached);
  } else {
    try {
      const image = await fetchPng(libraryTilePath(id));
      if (image.channels !== 4) throw new Error('Library tile is not RGBA: ' + id);
      tiles.set(id, prepareTile(id, image.width, image.height, image.data));
    } catch (error) {
      // A missing tile degrades to procedural detail for that zone only.
      console.warn('Terrestrial library tile unavailable', id, error);
      tiles.set(id, null);
    }
  }
  return tiles.get(id) ?? null;
}

async function base(composite: string): Promise<BaseMaps> {
  const paths = reviewMaterialPaths(composite);
  const [albedo, normal, roughness] = await Promise.all([fetchPng(paths.albedo), fetchPng(paths.normal), fetchPng(paths.roughness)]);
  return {
    width: albedo.width, height: albedo.height,
    albedo: albedo.data, albedoChannels: albedo.channels,
    normal: normal.data, normalChannels: normal.channels,
    roughness: roughness.data, roughnessChannels: roughness.channels
  };
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const request = event.data;
  const { id } = request;
  try {
    const start = performance.now();
    if ('cloud' in request) {
      const cloud = bakeCloudDeck(request.cloud);
      self.postMessage({ id, ok: true, cloud, milliseconds: performance.now() - start }, { transfer: [cloud.data.buffer] });
      return;
    }
    const { recipe } = request;
    const available = new Map<string, DetailTile>();
    for (const name of request.tiles) {
      const loaded = await tile(name);
      if (loaded) available.set(name, loaded);
    }
    boundTileCache(tiles, new Set(request.tiles));
    const maps = recipe.mode === 'overlay' && recipe.composite ? await base(recipe.composite) : null;
    const bake = bakeTerrestrial(recipe, available, maps);
    const transfer: ArrayBuffer[] = [bake.albedo.buffer, bake.normal.buffer, bake.roughness.buffer] as ArrayBuffer[];
    self.postMessage({ id, ok: true, bake, milliseconds: performance.now() - start, tilesUsed: available.size, tilesCached: tiles.size }, { transfer });
  } catch (error) {
    self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
