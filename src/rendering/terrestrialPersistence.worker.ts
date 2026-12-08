import { persistentMaterialKey } from '../domain/persistentMaterialKey.ts';
import { hasCompleteM3PreviewManifest, M3_PREVIEW_ROOT, reviewMaterialPaths } from '../domain/m3Preview.ts';
import { hasCompleteTerrestrialLibrary, libraryTilePath, TERRESTRIAL_LIBRARY_ROOT } from '../domain/terrestrialLibrary.ts';
import { recipeMaterialIds } from '../domain/terrestrialRecipe.ts';
import { TERRAIN_DIMENSIONS, persistentBytes, sha256 } from './terrestrialPersistenceLayout.ts';
import type { PersistentFamily, PersistentInput } from './terrestrialPersistenceLayout.ts';

export type Endpoint = { endpoint: string; token: string; research?: true };
export type Assets = Record<string, string>;
export type Lookup = { kind: 'read'; id: number; input: PersistentInput; config: Endpoint; selected: boolean };
export type Write = { kind: 'write'; id: number; family: PersistentFamily; key: string; payload: ArrayBuffer; config: Endpoint };
export type CacheReply = {
  id: number; outcome: 'hit' | 'miss' | 'unavailable' | 'invalid' | 'written';
  key?: string; assets?: Assets; pixels?: ArrayBuffer; recycle?: ArrayBuffer;
};

// The deployed catalog is immutable for this WebView session. Cap both the
// fingerprint table and parallel work even if a future catalog grows.
const fingerprints = new Map<string, Promise<string>>();
const pending = new Map<number, AbortController>();
const digestPattern = /^[a-f0-9]{64}$/;
const WRITE_CHUNK_BYTES = 4 * 1024 * 1024;
let reads = 0, writing = false;
let expectedAssets: Promise<Map<string, string>> | undefined;

async function manifest(root: string, field: 'files' | 'materials', valid: (value: unknown) => boolean) {
  try {
    const response = await fetch(root + 'manifest.json', { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(2500) });
    const doc: unknown = response.ok ? await response.json() : null;
    if (!valid(doc)) return [];
    const rows = (doc as Record<string, unknown>)[field];
    if (!Array.isArray(rows) || rows.length > 64) return [];
    const pairs: [string, string][] = [];
    for (const row of rows) {
      if (typeof row?.filename !== 'string' || !/^[a-z0-9_]+\.png$/.test(row.filename)
          || typeof row.sha256 !== 'string' || !digestPattern.test(row.sha256)) return [];
      pairs.push([root + row.filename, row.sha256]);
    }
    return pairs;
  } catch { return []; }
}
async function fingerprint(path: string): Promise<string> {
  let job = fingerprints.get(path);
  if (!job) {
    if (fingerprints.size >= 128) throw new Error('Fingerprint limit');
    job = (async () => {
      const response = await fetch(path, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error('Missing terrain asset');
      return sha256(await response.arrayBuffer());
    })();
    fingerprints.set(path, job);
    void job.catch(() => fingerprints.delete(path));
  }
  return job;
}

async function terrainIdentity(recipe: Extract<PersistentInput, { family: 'terrestrial' }>['recipe'], signal: AbortSignal) {
  const assets: Assets = {};
  const tiles: Assets = {};
  const hints = await (expectedAssets ??= Promise.all([
    manifest(M3_PREVIEW_ROOT, 'files', hasCompleteM3PreviewManifest),
    manifest(TERRESTRIAL_LIBRARY_ROOT, 'materials', hasCompleteTerrestrialLibrary),
  ]).then(groups => new Map(groups.flat())));
  const resolve = async (path: string) => assets[path] = hints.get(path) ?? await fingerprint(path);
  for (const tile of recipeMaterialIds(recipe)) {
    signal.throwIfAborted();
    const path = libraryTilePath(tile);
    tiles[tile] = await resolve(path);
  }
  let base: [string, string, string] | null = null;
  if (recipe.mode === 'overlay' && recipe.composite) {
    const { albedo, normal, roughness } = reviewMaterialPaths(recipe.composite);
    base = [await resolve(albedo), await resolve(normal), await resolve(roughness)];
  }
  return { input: { family: 'terrestrial' as const, recipe, dimensions: TERRAIN_DIMENSIONS, base, tiles }, assets };
}

async function lookup(request: Lookup, signal: AbortSignal): Promise<CacheReply> {
  const { id, config, selected } = request;
  const identity = request.input.family === 'terrestrial' ? await terrainIdentity(request.input.recipe, signal)
    : { input: request.input, assets: undefined };
  const { input, assets } = identity;
  const expectedBytes = persistentBytes[input.family];
  const key = await persistentMaterialKey(input, { generationBackend: 'webview2-cpu-v1:' + navigator.userAgent });
  const response = await transfer(config, input.family, key, { [headers(config).priority]: selected ? 'selected' : 'scene' }, signal);
  if (response.status === 404) return { id, outcome: 'miss', key, assets };
  if (!response.ok) return { id, outcome: 'unavailable' };
  const digest = response.headers.get(headers(config).digest);
  if (!digest || !digestPattern.test(digest) || Number(response.headers.get('content-length')) !== expectedBytes) {
    await response.body?.cancel();
    return { id, outcome: 'invalid' };
  }
  const pixels = await response.arrayBuffer();
  signal.throwIfAborted();
  if (pixels.byteLength !== expectedBytes || await sha256(pixels) !== digest) return { id, outcome: 'invalid' };
  // The manifest only locates a candidate. A cache hit must still match
  // the actual resolved PNG bytes. A miss is attested by the bake worker.
  for (const [path, expected] of Object.entries(assets ?? {})) {
    signal.throwIfAborted();
    if (await fingerprint(path) !== expected) return { id, outcome: 'invalid' };
  }
  return { id, outcome: 'hit', pixels };
}

const shippingHeaders = { token: 'x-orbitographer-cache-key', priority: 'x-orbitographer-cache-priority',
  digest: 'x-orbitographer-cache-digest', id: 'x-orbitographer-cache-upload', offset: 'x-orbitographer-cache-offset' };
// DEV-only research headers; production builds ignore VITE_ISSUE130_TERRAIN.
const researchHeaders = typeof import.meta.env !== 'undefined' && !!import.meta.env.DEV &&
  import.meta.env.VITE_ISSUE130_TERRAIN === '1'
  ? { token: 'x-issue130-token', priority: 'x-issue130-priority',
      digest: 'x-issue130-decoded-sha256', id: 'x-issue130-upload-id', offset: 'x-issue130-chunk-offset' } : null;
const headers = (config: Endpoint) => config.research && researchHeaders ? researchHeaders : shippingHeaders;

function transfer(config: Endpoint, family: PersistentFamily, key: string, fields: Record<string, string>, signal: AbortSignal,
  payload?: Uint8Array<ArrayBuffer>) {
  return fetch(config.endpoint + (config.research && researchHeaders ? '/v1/' : '/materials/v1/') + family + '/' + key, {
    method: payload ? 'POST' : 'GET', body: payload,
    headers: { ...fields, [headers(config).token]: config.token },
    credentials: 'omit', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(payload ? 22000 : 12000)]),
  });
}

async function writeMaterial(job: Write, signal: AbortSignal): Promise<CacheReply> {
  const bytes = persistentBytes[job.family];
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(22000)]);
  const reply = { id: job.id, outcome: 'unavailable' } satisfies CacheReply;
  const names = headers(job.config);
  for (let offset = 0; offset < bytes; offset += WRITE_CHUNK_BYTES) {
    const length = Math.min(WRITE_CHUNK_BYTES, bytes - offset);
    const response = await transfer(job.config, job.family, job.key, {
      'content-type': 'application/octet-stream',
      [names.id]: String(job.id), [names.offset]: String(offset),
    }, deadline, new Uint8Array(job.payload, offset, length));
    if (offset + length === bytes) {
      if (response.status === 200 && digestPattern.test(await response.text())) return { ...reply, outcome: 'written' };
      await response.body?.cancel();
      return reply;
    }
    const accepted = response.status === 202;
    await response.body?.cancel();
    if (!accepted) return reply;
  }
  return reply;
}

self.onmessage = async ({ data }: MessageEvent<Lookup | Write | { cancel: number }>) => {
  if ('cancel' in data) { pending.get(data.cancel)?.abort(); return; }
  const read = data.kind === 'read';
  if (read ? reads >= 2 : writing) {
    const recycle = data.kind === 'write' ? data.payload : undefined;
    self.postMessage({ id: data.id, outcome: 'unavailable', recycle } satisfies CacheReply, recycle ? { transfer: [recycle] } : undefined);
    return;
  }
  if (read) reads++; else writing = true;
  const controller = new AbortController();
  pending.set(data.id, controller);
  let reply: CacheReply;
  try {
    if (data.kind === 'read') {
      reply = await lookup(data, controller.signal);
    } else {
      reply = await writeMaterial(data, controller.signal);
    }
  } catch {
    reply = { id: data.id, outcome: 'unavailable' };
  } finally {
    pending.delete(data.id);
    if (read) reads--; else writing = false;
  }
  if (data.kind === 'write') reply.recycle = data.payload;
  const transferBuffer = reply.pixels ?? reply.recycle;
  self.postMessage(reply, transferBuffer ? { transfer: [transferBuffer] } : undefined);
};
