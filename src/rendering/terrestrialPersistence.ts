import type { BakeRequestOptions } from './stellarTextureCache.ts';
import type { Assets, CacheReply, Endpoint, Lookup, Write } from './terrestrialPersistence.worker.ts';
import { TERRAIN_BYTES, TERRAIN_DIMENSIONS, TERRAIN_PLANE_BYTES, persistentBytes, terrainPlanes } from './terrestrialPersistenceLayout.ts';
import type { PersistentFamily, PersistentInput, TerrainPixels } from './terrestrialPersistenceLayout.ts';

// Issue #130 research bridge: DEV builds only. A production build ignores
// VITE_ISSUE130_TERRAIN, so the bridge is never bundled or selected there.
export const terrainResearch = typeof import.meta.env !== 'undefined' && !!import.meta.env.DEV &&
  import.meta.env.VITE_ISSUE130_TERRAIN === '1';
const PENDING_LOOKUPS = 128;
const PENDING_WRITES = 128;
const ACTIVE_READS = 2;
const CHUNK_BYTES = 2 * 1024 * 1024;
const WRITER_LIFETIME_BYTES = 64 * 1024 * 1024;
type Candidate = { pixels?: ArrayBuffer; key?: string; assets?: Assets };
type PixelOwner = TerrainPixels | { pixels: Uint8Array };
type Subscriber = { options: BakeRequestOptions; deliver: (candidate?: Candidate) => void };
type ReadJob = { input: PersistentInput; firstDraw?: AbortSignal; immediate: AbortController;
  subscribers: Set<Subscriber>; controller: AbortController };
const newStats = () => ({ lookups: 0, hits: 0, misses: 0, unavailable: 0, invalid: 0, droppedReads: 0,
  workerCompleted: 0, workerMs: 0, writes: 0, writeFailures: 0, droppedWrites: 0, fingerprintMismatches: 0 });
const counters = { terrestrial: newStats(), gas: newStats(), stellar: newStats(), gasPreview: newStats(), cloud: newStats() };
const queueStats = { peakReads: 0, peakPendingReads: 0, peakPendingWrites: 0, maxSnapshotMs: 0 };
let writerLifetimeBytes = WRITER_LIFETIME_BYTES;

function endpoint(value: Endpoint | null): Endpoint | null {
  return value && /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(value.endpoint) &&
    /^[a-f0-9]{64}$/.test(value.token) ? value : null;
}
let config: Endpoint | null | undefined = null;
let startup: Promise<void> | null = null;
type Bridge = { load: () => Promise<Endpoint | null>; suspend: (suspended: boolean) => Promise<unknown> };
let bridge: Bridge | undefined;

/** The app wires the native service before mounting either renderer. */
export function configureTerrestrialPersistence(service: Bridge) {
  if (bridge) return;
  bridge = service;
  void refreshMaterialCacheCapability();
}

export function refreshMaterialCacheCapability() {
  if (!bridge) return Promise.resolve();
  const service = bridge;
  const before = nativeMode ?? startup ?? Promise.resolve();
  config = undefined;
  invalidateMaterialOperations();
  const next = before.then(service.load).then(endpoint).catch(() => null).then(value => {
    if (startup === next) config = value;
  });
  startup = next;
  return next;
}

type Channel = { worker: Worker; replies: Map<number, (reply?: CacheReply) => void>; uploaded: number };
const channels: Partial<Record<'read' | 'write', Channel>> = {};
let id = 0;
function disconnect(kind: 'read' | 'write', channel = channels[kind]) {
  if (!channel || channels[kind] !== channel) return;
  delete channels[kind];
  channel.worker.terminate();
  for (const finish of channel.replies.values()) finish();
}

function connection(kind: 'read' | 'write') {
  const existing = channels[kind];
  if (existing) return existing;
  const worker = new Worker(new URL('./terrestrialPersistence.worker.ts', import.meta.url), { type: 'module' });
  const channel: Channel = { worker, replies: new Map(), uploaded: 0 };
  worker.onmessage = ({ data }: MessageEvent<CacheReply>) => channel.replies.get(data.id)?.(data);
  worker.onerror = worker.onmessageerror = () => disconnect(kind, channel);
  return channels[kind] = channel;
}

function send(request: Lookup | Write, signal: AbortSignal): Promise<CacheReply | undefined> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(undefined); return; }
    let channel: Channel;
    try { channel = connection(request.kind); } catch { resolve(undefined); return; }
    const { worker, replies } = channel;
    const stop = () => {
      try { worker.postMessage({ cancel: request.id }); } catch { disconnect(request.kind, channel); }
      // A writer returns its transferred staging buffer even after abort.
      // The watchdog tears down an unresponsive worker and releases its slot.
      if (request.kind === 'read') finish();
    };
    const timer = setTimeout(request.kind === 'read' ? stop : () => disconnect('write', channel),
      request.kind === 'read' ? 15000 : 24000);
    const finish = (reply?: CacheReply) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      replies.delete(request.id);
      resolve(reply);
    };
    replies.set(request.id, finish);
    signal.addEventListener('abort', stop, { once: true });
    try { worker.postMessage(request, request.kind === 'write' ? [request.payload] : []); } catch { finish(); }
  });
}

const readJobs = new Map<string, ReadJob>();
const waiting = new Map<string, ReadJob>();
const writes = new Map<string, { family: PersistentFamily; owner: WeakRef<PixelOwner> }>();
let activeReads = 0;
let activeWrite: { controller: AbortController; key: string } | null = null;
let staging: ArrayBuffer | null = null;
let suspended = false;
let epoch = 0;
let nativeMode: Promise<void> | null = null;
export const terrainCacheEpoch = () => epoch;
export const canLookUpMaterials = () => config !== null && !suspended;
export const attestTerrestrialAssets = () => !!config && !suspended;
export function noteMaterialWorkerCompletion(family: keyof typeof counters, milliseconds: number) {
  if (!terrainResearch) return;
  counters[family].workerCompleted++;
  counters[family].workerMs += milliseconds;
}

export function setTerrestrialPersistenceSuspended(value: boolean) {
  if (!bridge || value === suspended) return;
  suspended = value;
  if (startup) {
    const next = (nativeMode ?? startup).then(async () => {
      try { await bridge?.suspend(value); }
      catch { config = null; }
    });
    nativeMode = next;
    void next.then(() => { if (nativeMode === next) nativeMode = null; });
  }
  if (value) invalidateMaterialOperations();
}

function invalidateMaterialOperations() {
  epoch++;
  for (const job of readJobs.values()) job.controller.abort();
  for (const [key, job] of waiting) settle(key, job);
  activeWrite?.controller.abort();
  disconnect('read');
  disconnect('write');
  staging = null;
  for (const { family } of writes.values()) counters[family].droppedWrites++;
  writes.clear();
}

function settle(key: string, job: ReadJob, candidate?: Candidate) {
  if (readJobs.get(key) === job) readJobs.delete(key);
  if (waiting.get(key) === job) waiting.delete(key);
  for (const subscriber of job.subscribers) subscriber.deliver(candidate);
}

function priority(job: ReadJob): number {
  let best = Infinity;
  for (const { options } of job.subscribers) {
    if (!options.demote?.aborted) best = Math.min(best, (options.priority ?? 0) * 2 + (options.rank === 0 ? 0 : 1));
  }
  return best;
}

/** A hit can reach the upload queue once the new scene has drawn. Hold at
 * most the active read slots, so a fast warm stream cannot postpone that draw. */
function waitForScene(job: ReadJob): Promise<void> | undefined {
  if (!job.firstDraw || job.firstDraw.aborted || job.controller.signal.aborted) return;
  const release = AbortSignal.any([job.firstDraw, job.immediate.signal, job.controller.signal, AbortSignal.timeout(4000)]);
  if (release.aborted) return;
  return new Promise(resolve => {
    const done = () => {
      release.removeEventListener('abort', done);
      resolve();
    };
    release.addEventListener('abort', done, { once: true });
  });
}

function pumpReads() {
  while (config && !suspended && activeReads < ACTIVE_READS && waiting.size) {
    let next: [string, ReadJob] | undefined;
    let best = Infinity;
    for (const item of waiting) {
      const rank = priority(item[1]);
      if (rank < best) { best = rank; next = item; }
    }
    if (!next) return;
    const [key, job] = next;
    const stats = counters[job.input.family];
    waiting.delete(key);
    activeReads++;
    stats.lookups++;
    queueStats.peakReads = Math.max(queueStats.peakReads, activeReads);
    void send({ kind: 'read', id: ++id, input: job.input, config, selected: best % 2 === 0 }, job.controller.signal)
      .then(async reply => {
        if (job.controller.signal.aborted) return settle(key, job);
        if (reply?.outcome === 'hit' && reply.pixels?.byteLength === persistentBytes[job.input.family]) {
          await waitForScene(job);
          if (job.controller.signal.aborted) return settle(key, job);
          stats.hits++;
          settle(key, job, { pixels: reply.pixels });
        } else if (reply?.outcome === 'miss' && reply.key) {
          stats.misses++;
          settle(key, job, { key: reply.key, assets: reply.assets });
        } else {
          if (reply?.outcome === 'invalid') stats.invalid++; else stats.unavailable++;
          settle(key, job);
        }
      }).catch(() => {
        stats.invalid++;
        settle(key, job);
      }).finally(() => {
        activeReads--;
        pumpReads();
      });
  }
}

function enqueueLookup(key: string, input: PersistentInput, options: BakeRequestOptions, firstDraw?: AbortSignal): Promise<Candidate | undefined> {
  if (!config || suspended || options.demote?.aborted || options.signal?.aborted) return Promise.resolve(undefined);
  let job = readJobs.get(key);
  if (!job || job.controller.signal.aborted) {
    if (waiting.size >= PENDING_LOOKUPS) { counters[input.family].droppedReads++; return Promise.resolve(undefined); }
    job = { input, firstDraw, immediate: new AbortController(), subscribers: new Set(), controller: new AbortController() };
    readJobs.set(key, job);
    waiting.set(key, job);
    queueStats.peakPendingReads = Math.max(queueStats.peakPendingReads, waiting.size);
  }
  const current = job;
  if (!firstDraw) current.immediate.abort();
  return new Promise(resolve => {
    const withdraw = () => {
      subscriber.deliver();
      if (current.subscribers.size) return;
      current.controller.abort();
      settle(key, current);
      pumpReads();
    };
    const subscriber = { options, deliver: (candidate?: Candidate) => {
      options.signal?.removeEventListener('abort', withdraw);
      options.demote?.removeEventListener('abort', withdraw);
      current.subscribers.delete(subscriber);
      resolve(candidate);
    } };
    current.subscribers.add(subscriber);
    options.signal?.addEventListener('abort', withdraw, { once: true });
    options.demote?.addEventListener('abort', withdraw, { once: true });
    pumpReads();
  });
}

/** A disabled session returns synchronously to the existing bake scheduler. */
export function lookupPersistentMaterial(key: string, input: PersistentInput, options: BakeRequestOptions, firstDraw?: AbortSignal) {
  if (!canLookUpMaterials()) return null;
  const scoped = input.family + ':' + key;
  if (nativeMode) return nativeMode.then(() => enqueueLookup(scoped, input, options, firstDraw));
  return config ? enqueueLookup(scoped, input, options, firstDraw) : startup?.then(() => enqueueLookup(scoped, input, options, firstDraw)) ?? null;
}

const yieldSnapshot = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const sourcePlanes = (pixels: PixelOwner) => 'pixels' in pixels ? [pixels.pixels] : terrainPlanes(pixels);
async function snapshot(pixels: PixelOwner, payload: ArrayBuffer, signal: AbortSignal) {
  const stagingView = new Uint8Array(payload);
  let offset = 0;
  for (const plane of sourcePlanes(pixels)) {
    for (let start = 0; start < plane.byteLength; start += CHUNK_BYTES) {
      await yieldSnapshot();
      signal.throwIfAborted();
      const begin = performance.now();
      // Only the staging buffer changes ownership when sent to the I/O
      // worker. The original arrays remain attached for their renderers.
      const chunk = plane.subarray(start, start + CHUNK_BYTES);
      stagingView.set(chunk, offset);
      offset += chunk.byteLength;
      queueStats.maxSnapshotMs = Math.max(queueStats.maxSnapshotMs, performance.now() - begin);
    }
  }
}

async function pumpWrites() {
  if (!config || suspended || activeWrite) return;
  for (const [key, job] of writes) {
    writes.delete(key);
    const stats = counters[job.family];
    const pixels = job.owner.deref();
    if (!pixels) { stats.droppedWrites++; continue; }
    const controller = new AbortController();
    activeWrite = { controller, key };
    const requestEpoch = epoch;
    let recycle: ArrayBuffer | null = null;
    try {
      const payload = staging ?? new ArrayBuffer(TERRAIN_BYTES);
      staging = null;
      recycle = payload;
      await snapshot(pixels, payload, controller.signal);
      const reply = await send({ kind: 'write', id: ++id, key, family: job.family, payload, config }, controller.signal);
      recycle = reply?.recycle ?? payload;
      const writer = channels.write;
      if (writer) {
        writer.uploaded += persistentBytes[job.family];
        // The receiver returned the reusable staging buffer. End the Fetch
        // context periodically to release request bodies and browser-side state.
        if (writer.uploaded >= writerLifetimeBytes) disconnect('write', writer);
      }
      if (reply?.outcome === 'written') stats.writes++;
      else if (!controller.signal.aborted) stats.writeFailures++;
    } catch {
      if (!controller.signal.aborted) stats.writeFailures++;
    } finally {
      if (controller.signal.aborted) stats.droppedWrites++;
      if (epoch === requestEpoch && recycle?.byteLength === TERRAIN_BYTES) staging = recycle;
      activeWrite = null;
    }
    void pumpWrites();
    return;
  }
}

export function queueMaterialWriteBack(family: PersistentFamily, pixels: PixelOwner, candidate: Candidate | undefined,
  requestEpoch: number, observed?: Assets) {
  if (!config || !candidate?.key || suspended || epoch !== requestEpoch) return;
  const stats = counters[family];
  if (family === 'terrestrial' && (!candidate.assets || !observed ||
      Object.entries(candidate.assets).some(([path, digest]) => observed[path] !== digest))) {
    stats.fingerprintMismatches++;
    return;
  }
  const { key } = candidate;
  if (family === 'terrestrial' ? !('albedo' in pixels) || pixels.width !== TERRAIN_DIMENSIONS.width ||
      pixels.height !== TERRAIN_DIMENSIONS.height : !('pixels' in pixels)) return;
  if (sourcePlanes(pixels).some(plane => plane.byteLength !== (family === 'terrestrial' ? TERRAIN_PLANE_BYTES : persistentBytes[family])) ||
      writes.has(key) || activeWrite?.key === key) return;
  if (writes.size >= PENDING_WRITES) { stats.droppedWrites++; return; }
  writes.set(key, { family, owner: new WeakRef(pixels) });
  queueStats.peakPendingWrites = Math.max(queueStats.peakPendingWrites, writes.size);
  void pumpWrites();
}

if (terrainResearch) Object.assign(globalThis, {
  __issue130TerrainStats: () => ({ ...counters.terrestrial, ...queueStats, families: counters, enabled: !!config, suspended, epoch, activeReads,
    pendingReads: waiting.size, activeWrite: !!activeWrite, pendingWrites: writes.size }),
  __issue130RefreshMaterialCapability: refreshMaterialCacheCapability,
  __issue130KeepWriterForControl: () => { writerLifetimeBytes = Infinity; },
});
