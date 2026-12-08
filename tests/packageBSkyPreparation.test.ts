import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  computeSkyInputs, galacticSkyRequest, primeSkyStars, skyInputsCached, skyStars, diffuseFloor, type GalacticSkyRequest
} from '../src/domain/galacticSky.ts';
import { galacticContextFor } from '../src/domain/galacticCoordinates.ts';
import {
  MAX_QUEUED_KEYS, MAX_WORKER_FAILURES, prepareSkyInputs, setSkyInputTimings, setSkyInputWorkerFactory, skyInputQueue, skyInputStats
} from '../src/rendering/skyInputs.ts';
import { galacticSkyCubeBytes, galacticSkyCubeType, galacticSkyProgramsReady, prepareGalacticSkyPrograms, releaseGalacticSkyKit, skyProgramStats } from '../src/rendering/galacticSky.ts';
import { lensSkyProgramsReady, prepareLensSkyPrograms, releaseLensSkyKit } from '../src/rendering/blackHoleLens.ts';
import { createSceneSky, type SkyReadiness } from '../src/rendering/sceneSky.ts';
import type { GalacticSky, SkyBakeLayer } from '../src/rendering/galacticSky.ts';
import type { LensSky } from '../src/rendering/blackHoleLens.ts';

// Package B-R Checkpoint 1 (BRA-B-001): Galactic sky preparation.

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
let positionSalt = 0;
/** A positional request at a position no other test uses (domain caches are module-level LRUs). */
function freshRequest(quality: 'basic' | 'enhanced' = 'basic'): GalacticSkyRequest {
  positionSalt++;
  const context = galacticContextFor({ address: String(100 + positionSalt), galacticPosition: {
    x: 1200.5 + positionSalt * 37.25, y: -40.125 + positionSalt, z: 22000.75 - positionSalt * 11.5,
    sourceEvent: 'FSDJump', observedAt: 't', journalFile: 'j', conflictDetected: false } });
  return galacticSkyRequest(context, quality);
}
const copyStars = (r: GalacticSkyRequest) => {
  const s = skyStars(r);
  return { directions: Float32Array.from(s.directions), colors: Float32Array.from(s.colors), sizes: Float32Array.from(s.sizes), depth: Float32Array.from(s.depth), count: s.count };
};
/** Push `r` out of the 4-entry star LRU and the 16-entry floor LRU. */
function evict(r: GalacticSkyRequest) {
  for (let i = 0; i < 4; i++) primeSkyStars('evict:' + positionSalt + ':' + i, { directions: new Float32Array(0), colors: new Float32Array(0), sizes: new Float32Array(0), depth: new Float32Array(0), count: 0 });
  for (let i = 0; i < 17; i++) diffuseFloor({ x: 9e3 + i, y: 1, z: 2 } as never);
  assert.equal(skyInputsCached(r), false);
}

/** In-process stand-in for the sky-input worker: same pure function, structured-cloned reply, asynchronous. */
class FakeSkyWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  posted = 0;
  readonly fail: boolean;
  readonly synthetic: boolean;
  /** `synthetic`: reply with placeholder arrays (no in-process computation filling the shared domain caches). */
  constructor(fail = false, synthetic = false) { this.fail = fail; this.synthetic = synthetic; }
  postMessage(message: { id: number; request: GalacticSkyRequest }) {
    this.posted++;
    setTimeout(() => {
      if (this.fail) { this.onerror?.(); return; }
      // Compute without touching the main-thread caches being tested: a deep copy of the request has the same key.
      const empty = { directions: new Float32Array(3), colors: new Float32Array(3), sizes: new Float32Array(1), depth: new Float32Array(1), count: 1 };
      const { stars, floor, key } = this.synthetic ? { stars: empty, floor: 0, key: message.request.key } : computeSkyInputs(structuredClone(message.request));
      this.onmessage?.({ data: structuredClone({ id: message.id, ok: true, key, stars, floor, milliseconds: 1 }) } as MessageEvent);
    }, 5);
  }
  terminate() {}
}

test('sky inputs: the worker result is stored exactly and the main thread does no sky computation', async () => {
  const request = freshRequest();
  const expected = { stars: copyStars(request), floor: diffuseFloor(request.observer!) };
  evict(request);
  const workers: FakeSkyWorker[] = [];
  setSkyInputWorkerFactory(() => { const w = new FakeSkyWorker(); workers.push(w); return w as unknown as Worker; });
  try {
    const before = { ...skyInputStats };
    const pending = prepareSkyInputs(request, () => false);
    assert.equal(skyInputsCached(request), false, 'nothing computed synchronously');
    await pending;
    assert.equal(skyInputsCached(request), true);
    assert.equal(skyInputStats.worker, before.worker + 1);
    assert.equal(skyInputStats.fallback, before.fallback, 'no main-thread fallback');
    const stars = skyStars(request); // served from the primed cache
    assert.deepEqual(stars.directions, expected.stars.directions);
    assert.deepEqual(stars.colors, expected.stars.colors);
    assert.deepEqual(stars.sizes, expected.stars.sizes);
    assert.deepEqual(stars.depth, expected.stars.depth);
    assert.equal(diffuseFloor(request.observer!), expected.floor);
    // Cached now: no new message.
    await prepareSkyInputs(request, () => false);
    assert.equal(workers.reduce((n, w) => n + w.posted, 0), 1);
  } finally { setSkyInputWorkerFactory(null); }
});

test('sky inputs: identical requests share one job; a reply nobody wants is not stored', async () => {
  const request = freshRequest();
  evict(request);
  const worker = new FakeSkyWorker(false, true);
  setSkyInputWorkerFactory(() => worker as unknown as Worker);
  try {
    let cancelled = false;
    const a = prepareSkyInputs(request, () => cancelled), b = prepareSkyInputs(request, () => cancelled);
    cancelled = true; // both requesters superseded before the reply
    const discarded = skyInputStats.discarded;
    await Promise.all([a, b]); // settled promptly (cancellation sweep), possibly before the reply
    await tick(30); // the reply arrives
    assert.equal(worker.posted, 1, 'deduplicated by request key');
    assert.equal(skyInputStats.discarded, discarded + 1);
    assert.equal(skyInputsCached(request), false, 'a superseded reply does not evict current entries');
  } finally { setSkyInputWorkerFactory(null); }
});

test('sky inputs: without a worker (or when it fails) the same values are computed in a separate task', async () => {
  const request = freshRequest();
  const expected = copyStars(request);
  evict(request);
  setSkyInputWorkerFactory(null);
  const fallback = skyInputStats.fallback;
  const pending = prepareSkyInputs(request, () => false);
  assert.equal(skyInputsCached(request), false, 'deferred to a macrotask, not inline');
  await pending;
  assert.equal(skyInputStats.fallback, fallback + 1);
  assert.deepEqual(skyStars(request).directions, expected.directions);
  // Worker error: everything waiting falls back.
  const other = freshRequest();
  setSkyInputWorkerFactory(() => new FakeSkyWorker(true) as unknown as Worker);
  try {
    const errors = skyInputStats.workerErrors;
    await prepareSkyInputs(other, () => false);
    assert.equal(skyInputStats.workerErrors, errors + 1);
    assert.equal(skyInputsCached(other), true);
  } finally { setSkyInputWorkerFactory(null); }
});

test('the sky-input worker runs the shared pure function and imports nothing but the domain', () => {
  const worker = read('../src/rendering/skyInputs.worker.ts');
  assert.match(worker, /import \{ computeSkyInputs, type GalacticSkyRequest \} from '\.\.\/domain\/galacticSky\.ts';/);
  assert.equal((worker.match(/^import /gm) ?? []).length, 1);
  assert.match(worker, /computeSkyInputs\(request\)/);
});

/** Renderer stand-in: Three's compile/program readiness, render-target binding and context state. */
function fakeRenderer(readyAfterPolls = 2) {
  const properties = new Map<object, { currentProgram?: { isReady(): boolean } }>();
  const log = { compiles: 0, boundDuringCompile: [] as (object | null)[], target: null as object | null };
  let lost = false;
  const renderer = {
    getRenderTarget: () => log.target,
    setRenderTarget: (t: object | null) => { log.target = t; },
    getContext: () => ({ isContextLost: () => lost }),
    compile(scene: THREE.Scene) {
      log.compiles++; log.boundDuringCompile.push(log.target);
      const materials = new Set<THREE.Material>();
      scene.traverse(o => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m) materials.add(m); });
      for (const m of materials) { let polls = readyAfterPolls; properties.set(m, { currentProgram: { isReady: () => --polls <= 0 } }); }
      return materials;
    },
    properties: { get: (m: object) => properties.get(m) ?? {} }
  };
  return { renderer: renderer as unknown as THREE.WebGLRenderer, log, loseContext: () => { lost = true; } };
}

test('bake programs: compiled asynchronously with a render target bound, shared, retained and released', async () => {
  const { renderer, log } = fakeRenderer();
  const needs = { quality: 'enhanced' as const, layers: true, lens: true };
  assert.equal(galacticSkyProgramsReady(renderer, needs), false);
  assert.equal(galacticSkyProgramsReady(renderer, { quality: null, layers: false, lens: false }), true, 'non-positional, no layers: nothing to compile');
  const a = prepareGalacticSkyPrograms(renderer, needs), b = prepareGalacticSkyPrograms(renderer, needs);
  assert.equal(log.compiles, 3, 'one submission per variant (galaxy bake, layer copy, lens), shared by both callers');
  assert.ok(log.boundDuringCompile.every(target => target !== null), 'compiled with a render target bound (the cube draw evaluates programs that way)');
  assert.equal(log.target, null, 'previous render target restored');
  assert.equal(galacticSkyProgramsReady(renderer, needs), false, 'not ready until the driver reports completion');
  await Promise.all([a, b]);
  assert.equal(galacticSkyProgramsReady(renderer, needs), true);
  await prepareGalacticSkyPrograms(renderer, needs);
  assert.equal(log.compiles, 3, 'retained: no recompilation for the next bake');
  assert.equal(galacticSkyProgramsReady(renderer, { quality: 'basic', layers: false, lens: false }), false, 'Basic uses its own program');
  releaseGalacticSkyKit(renderer);
  assert.equal(galacticSkyProgramsReady(renderer, needs), false, 'released with the renderer');
  releaseGalacticSkyKit(renderer); // idempotent
});

test('bake programs: context loss and caller cancellation stop waiting without marking anything ready', async () => {
  const { renderer, loseContext } = fakeRenderer(1e9);
  const prepares = skyProgramStats.prepares;
  let cancel = false;
  const waiting = prepareGalacticSkyPrograms(renderer, { quality: 'basic', layers: false, lens: false }, () => cancel);
  setTimeout(() => { cancel = true; }, 30);
  await waiting; // the requester stops waiting
  assert.equal(skyProgramStats.prepares, prepares + 1);
  loseContext();
  await new Promise(r => setTimeout(r, 40));
  assert.equal(galacticSkyProgramsReady(renderer, { quality: 'basic', layers: false, lens: false }), false);
  releaseGalacticSkyKit(renderer);
});

test('lens-cube programs (inspector studio and Classic) are prepared asynchronously before the cube render', async () => {
  const { renderer, log } = fakeRenderer();
  assert.equal(lensSkyProgramsReady(renderer, { nebula: true }), false);
  await prepareLensSkyPrograms(renderer, { nebula: true });
  assert.equal(log.compiles, 2, 'star points and the studio band');
  assert.ok(log.boundDuringCompile.every(target => target !== null));
  assert.equal(lensSkyProgramsReady(renderer, { nebula: true }), true);
  assert.equal(lensSkyProgramsReady(renderer, { nebula: false }), true);
  releaseLensSkyKit(renderer);
  assert.equal(lensSkyProgramsReady(renderer), false);
});

/** SceneSky with fake GPU factories and a controllable readiness gate. */
function skyHarness() {
  const log: string[] = [];
  let gate = false, prepares = 0;
  const readiness: SkyReadiness = {
    inputsReady: () => gate, programsReady: () => gate,
    prepareInputs: () => Promise.resolve(),
    preparePrograms: () => { prepares++; return new Promise(r => setTimeout(() => { gate = true; r(); }, 10)); }
  };
  const galactic = (_r: THREE.WebGLRenderer, request: GalacticSkyRequest, layers: readonly SkyBakeLayer[] = []): GalacticSky => {
    const id = request.quality + (layers.length ? '+' + layers.map(l => l.descriptor.cacheKey).join(',') : '');
    log.push('bake ' + id);
    return { group: new THREE.Group(), cube: new THREE.CubeTexture(), stats: { key: id, positional: false } as GalacticSky['stats'],
      renderLensSky: () => ({ texture: new THREE.CubeTexture(), bytes: 1, encoding: 'display', dispose: () => log.push('lens disposed') }) as LensSky,
      dispose: () => log.push('dispose ' + id) };
  };
  const context = galacticContextFor({ address: '1', galacticPosition:
    { x: 3886.78125, y: -660.6875, z: 33718.8125, sourceEvent: 'FSDJump', observedAt: 't', journalFile: 'j', conflictDetected: false } });
  const sky = createSceneSky({} as THREE.WebGLRenderer, new THREE.Scene(), context, { lensWanted: true, factories: { galactic, readiness } });
  return { sky, log, close: () => { gate = false; }, prepares: () => prepares };
}
const view = (quality: 'basic' | 'enhanced') => ({ mode: 'galactic', quality, nebulaVisibility: 'natural', nebulaPreviews: 'illustrative' } as const);
const layer = (cacheKey: string): SkyBakeLayer => ({
  descriptor: { id: 'nebula-diagnostic', kind: 'diagnostic', cacheKey, confidence: 'illustrative' },
  build: () => ({ object: new THREE.Group(), dispose: () => {} })
});

test('scene sky: nothing is baked until preparation is ready; the old sky stays until the new one exists', async () => {
  const { sky, log, close } = skyHarness();
  const committed = sky.commitWhenReady(() => view('basic'), () => false);
  assert.deepEqual(log, [], 'no synchronous bake');
  assert.equal(await committed, true);
  assert.deepEqual(log, ['bake basic']);
  close(); // the next variant needs preparation again
  assert.equal(await sky.commitWhenReady(() => view('enhanced'), () => false), true);
  assert.deepEqual(log, ['bake basic', 'bake enhanced', 'dispose basic'], 'replacement built before the old sky (and its display programs) is released');
  sky.dispose();
});

test('scene sky: a superseded request never commits; the latest view and layers are committed', async () => {
  const { sky, log } = skyHarness();
  let generation = 1;
  const first = sky.commitWhenReady(() => view('basic'), () => generation !== 1);
  generation = 2; // a newer request arrived
  const second = sky.commitWhenReady(() => view('enhanced'), () => generation !== 2);
  sky.setLayers([layer('late')], false); // stored, not applied
  assert.deepEqual(await Promise.all([first, second]), [false, true]);
  assert.deepEqual(log, ['bake enhanced+late'], 'one bake, with the layers that arrived while preparing');
  assert.equal(sky.setLayers([layer('late')], false), false, 'unchanged layers would not rebuild');
  assert.equal(sky.setLayers([layer('newer')], false), true, 'a changed layer would rebuild (not applied yet)');
  assert.equal(log.length, 1);
  sky.dispose();
  assert.equal(await sky.commitWhenReady(() => view('basic'), () => false), false, 'disposed: nothing commits');
});

test('production sources: no synchronous GPU waits or per-bake programs in the sky; inspector lens deferred', () => {
  const galactic = read('../src/rendering/galacticSky.ts');
  assert.doesNotMatch(galactic, /gl\.finish\(\)/, 'no forced GPU completion');
  const bake = galactic.slice(galactic.indexOf('function bakeCube'), galactic.indexOf('export function createGalacticSky'));
  assert.doesNotMatch(bake, /new THREE\.ShaderMaterial/, 'bake passes draw the retained, prepared kit materials');
  const lensFn = galactic.slice(galactic.indexOf('renderLensSky(lensSize'), galactic.indexOf('dispose() {', galactic.indexOf('renderLensSky(lensSize')));
  assert.doesNotMatch(lensFn, /skyMaterial\(|starMaterial\(/, 'lens cube draws the kit programs');
  const preview = read('../src/rendering/BodyPreview3D.tsx');
  assert.equal((preview.match(/createLensSky\(/g) ?? []).length, 1);
  assert.match(preview, /const buildLens = \(\) => \{\s*if \(!previewField \|\| lens\) return;\s*lensSky = createLensSky\(/);
  assert.match(preview, /prepareLensSkyPrograms\(renderer, \{ nebula: true \}, cancelled\)\.then\(\(\) => \{\s*if \(cancelled\(\)\) return;\s*buildLens\(\);\s*needsPrepare = true;/);
  const orrery = read('../src/rendering/OrreryScene.tsx');
  assert.match(orrery, /setSky: \(\) => \{ commitSky\(\); \}/);
  assert.match(orrery, /sceneSky\.setLayers\(layers, false\);\s*commitSky\(\);/);
  assert.match(orrery, /if \(rebuilt\) \{ refreshLenses\(\); needsPrepare = true; \}/);
  assert.match(orrery, /releaseGalacticSkyKit\(renderer\);\s*releaseLensSkyKit\(renderer\);\s*void releaseLiveGasRenderer\(renderer\)\.finally\(\(\) => releaseWebGLRenderer\(renderer\)\);/);
});

// Package B-R review (BR-F02): bounded queue, prompt cancellation, watchdog and recovery.

/** Worker stand-in replying only when told to (`reply`), or never (silent). */
class ManualSkyWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  messages: Array<{ id: number; request: GalacticSkyRequest }> = [];
  terminated = false;
  postMessage(message: { id: number; request: GalacticSkyRequest }) { this.messages.push(message); }
  /** Reply to the `index`-th message with marker arrays (count 7), so no in-process computation fills the
   * shared domain caches; a primed cache entry is then recognisable (`skyStars(r).count === MARK`). */
  reply(index = this.messages.length - 1) {
    const message = this.messages[index];
    const stars = { directions: new Float32Array(3 * MARK), colors: new Float32Array(3 * MARK), sizes: new Float32Array(MARK), depth: new Float32Array(MARK), count: MARK };
    this.onmessage?.({ data: structuredClone({ id: message.id, ok: true, key: message.request.key, stars, floor: 0.25, milliseconds: 1 }) } as MessageEvent);
  }
  /** Reply to the `index`-th message with arbitrary content (failure replies, incomplete results). */
  send(index: number, data: Record<string, unknown>) {
    this.onmessage?.({ data: structuredClone({ id: this.messages[index].id, ...data }) } as MessageEvent);
  }
  terminate() { this.terminated = true; }
}
/** Marker star arrays of `count` stars, optionally with one array cut short. */
const markerStars = (count = MARK, short = false) => ({ directions: new Float32Array(3 * count - (short ? 1 : 0)),
  colors: new Float32Array(3 * count), sizes: new Float32Array(count), depth: new Float32Array(count), count });
/** Bounded wait: fails the test instead of hanging when `promise` never settles. */
async function within<T>(promise: Promise<T>, label: string, ms = 1000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('never settled: ' + label)), ms); });
  try { return await Promise.race([promise, expired]); } finally { clearTimeout(timer); }
}
const MARK = 7;
const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
function manualWorkers() {
  const workers: ManualSkyWorker[] = [];
  setSkyInputWorkerFactory(() => { const w = new ManualSkyWorker(); workers.push(w); return w as unknown as Worker; });
  setSkyInputTimings({ replyTimeoutMs: 150, cancelSweepMs: 10 });
  return { workers, posted: () => workers.reduce((n, w) => n + w.messages.length, 0),
    restore: () => { setSkyInputWorkerFactory(null); setSkyInputTimings({}); } };
}

test('sky inputs: rapid distinct requests post one at a time, newest first; obsolete positions are never computed', async () => {
  const requests = Array.from({ length: 5 }, () => freshRequest());
  for (const r of requests) evict(r);
  const { workers, posted, restore } = manualWorkers();
  try {
    let generation = 0;
    const settled: number[] = [];
    // Five systems in quick succession; each new one supersedes the previous requester.
    const promises = requests.map((r, i) => { generation = i; return prepareSkyInputs(r, () => generation !== i).then(() => settled.push(i)); });
    assert.equal(posted(), 1, 'only one request is posted to the single worker');
    assert.equal(skyInputQueue().queued, 4, 'the rest wait here (bounded)');
    await tick(40);
    assert.deepEqual(settled.sort(), [0, 1, 2, 3], 'superseded requesters settle promptly, before any reply');
    workers[0].reply(0); // the first (obsolete) position finishes
    assert.equal(skyInputsCached(requests[0]), false, 'an abandoned reply never primes the caches');
    assert.equal(posted(), 2);
    assert.equal(workers[0].messages[1].request.key, requests[4].key, 'the newest position is posted next; obsolete queued ones are dropped');
    workers[0].reply(1);
    await Promise.all(promises);
    assert.equal(skyInputsCached(requests[4]), true);
    for (const r of requests.slice(1, 4)) assert.equal(skyInputsCached(r), false, 'dropped positions were never computed');
    assert.equal(skyInputQueue().entries, 0);
  } finally { restore(); }
});

test('sky inputs: a shared request settles a cancelled requester at once and still serves the live one', async () => {
  const request = freshRequest();
  evict(request);
  const { workers, restore } = manualWorkers();
  try {
    let inspectorGone = false, inspectorDone = false, orreryDone = false;
    const inspector = prepareSkyInputs(request, () => inspectorGone).then(() => { inspectorDone = true; });
    const orrery = prepareSkyInputs(request, () => false).then(() => { orreryDone = true; });
    assert.equal(workers[0].messages.length, 1, 'identical keys share one job');
    inspectorGone = true;
    await tick(40);
    assert.equal(inspectorDone, true, 'the cancelled requester settled without waiting for the reply');
    assert.equal(orreryDone, false);
    workers[0].reply();
    await Promise.all([inspector, orrery]);
    assert.equal(skyInputsCached(request), true, 'the live requester gets the shared result');
    assert.equal(skyStars(request).count, MARK, 'stored exactly as the worker returned it');
  } finally { restore(); }
});

test('sky inputs: a silent worker is terminated after the reply timeout; the request falls back and a fresh worker serves the next', async () => {
  const silent = freshRequest(), next = freshRequest();
  const expected = copyStars(silent);
  evict(silent); evict(next);
  const { workers, restore } = manualWorkers();
  try {
    const timeouts = skyInputStats.timeouts, fallback = skyInputStats.fallback;
    await prepareSkyInputs(silent, () => false); // no reply ever comes
    assert.equal(skyInputStats.timeouts, timeouts + 1);
    assert.equal(workers[0].terminated, true, 'the nonresponding worker was terminated');
    assert.equal(skyInputStats.fallback, fallback + 1, 'computed on the main thread instead (same function)');
    assert.deepEqual(skyStars(silent).directions, expected.directions);
    // A late reply from the terminated worker is ignored.
    const late = skyInputStats.lateReplies;
    workers[0].reply(0);
    assert.equal(skyInputStats.lateReplies, late + 1);
    // Recovery: the next request starts a fresh worker.
    const pending = prepareSkyInputs(next, () => false);
    assert.equal(workers.length, 2);
    workers[1].reply();
    await pending;
    assert.equal(skyInputsCached(next), true);
    assert.equal(skyInputQueue().failures, 0, 'a successful reply resets the failure count');
  } finally { restore(); }
});

test('sky inputs: repeated worker failure falls back for good; late replies for abandoned work never prime caches', async () => {
  const a = freshRequest(), b = freshRequest(), c = freshRequest(), d = freshRequest();
  for (const r of [a, b, c, d]) evict(r);
  const { workers, restore } = manualWorkers();
  try {
    await prepareSkyInputs(a, () => false); // timeout 1
    await prepareSkyInputs(b, () => false); // timeout 2: worker no longer used
    assert.equal(skyInputQueue().failures, MAX_WORKER_FAILURES);
    const created = workers.length;
    await prepareSkyInputs(c, () => false);
    assert.equal(workers.length, created, 'no further worker after repeated failure');
    assert.equal(skyInputsCached(c), true, 'main-thread fallback still produces the sky');
    for (const w of workers) for (let i = 0; i < w.messages.length; i++) w.reply(i); // stale replies arrive
    assert.equal(skyInputsCached(d), false);
  } finally { restore(); }
  // Abandoned generation: the requester gives up before the reply; the late reply is discarded.
  const abandoned = freshRequest();
  evict(abandoned);
  const manual = manualWorkers();
  try {
    let gone = false;
    const p = prepareSkyInputs(abandoned, () => gone);
    gone = true;
    await p;
    const discarded = skyInputStats.discarded;
    manual.workers[0].reply();
    assert.equal(skyInputStats.discarded, discarded + 1);
    assert.equal(skyInputsCached(abandoned), false);
  } finally { manual.restore(); }
});

test('sky inputs: overflow beyond the queue bound settles through the fallback (never stranded)', async () => {
  const requests = Array.from({ length: MAX_QUEUED_KEYS + 2 }, () => freshRequest());
  for (const r of requests) evict(r);
  const { workers, restore } = manualWorkers();
  try {
    const overflow = skyInputStats.overflow;
    const promises = requests.map(r => prepareSkyInputs(r, () => false));
    assert.ok(skyInputQueue().queued <= MAX_QUEUED_KEYS);
    assert.equal(skyInputStats.overflow, overflow + 1, 'the oldest waiting key went to the main-thread fallback');
    let done = false;
    const all = Promise.all(promises).then(() => { done = true; });
    for (let replied = 0; !done && replied < 20; replied++) {
      await tick(5);
      const w = workers[workers.length - 1];
      if (skyInputQueue().posted) w.reply();
    }
    await all;
    assert.equal(done, true, 'every requester settled');
    assert.equal(skyInputQueue().entries, 0, 'nothing left waiting');
  } finally { restore(); }
});

// Package B-R final review (BR-F03): an explicit unsuccessful or incomplete worker reply, and a failing
// main-thread fallback, must still settle every requester.

test('sky inputs: an explicit unsuccessful worker reply falls back, settles shared requesters and lets queued work continue', async () => {
  const a = freshRequest(), b = freshRequest();
  const expectedA = copyStars(a);
  evict(a); evict(b);
  const { workers, restore } = manualWorkers();
  try {
    const errors = skyInputStats.workerErrors, fallback = skyInputStats.fallback;
    let gone = false;
    const done: string[] = [];
    const cancelledA = prepareSkyInputs(a, () => gone).then(() => done.push('a-cancelled'));
    const liveA = Promise.all([prepareSkyInputs(a, () => false), prepareSkyInputs(a, () => false)]).then(() => done.push('a-live'));
    const liveB = prepareSkyInputs(b, () => false).then(() => done.push('b'));
    assert.equal(workers[0].messages.length, 1, 'a is posted, b waits');
    gone = true;
    await within(cancelledA, 'cancelled requester');
    workers[0].send(0, { ok: false, error: 'computation failed' }); // what skyInputs.worker.ts posts when it throws
    assert.equal(workers[0].terminated, true, 'the failed worker is terminated');
    assert.equal(skyInputStats.workerErrors, errors + 1);
    assert.equal(skyInputQueue().failures, 1);
    assert.equal(workers.length, 2, 'the queued request continues on a fresh worker');
    assert.equal(workers[1].messages[0].request.key, b.key);
    await within(liveA, 'live requesters of the failed request');
    assert.equal(skyInputStats.fallback, fallback + 1, 'the failed request was computed on the main thread');
    assert.deepEqual(skyStars(a).directions, expectedA.directions, 'both live requesters share the exact fallback result');
    const late = skyInputStats.lateReplies;
    workers[0].reply(0); // a late success from the terminated worker
    assert.equal(skyInputStats.lateReplies, late + 1);
    assert.notEqual(skyStars(a).count, MARK, 'a late reply never replaces the cached result');
    workers[1].reply();
    await within(liveB, 'queued request');
    assert.equal(skyStars(b).count, MARK);
    assert.deepEqual(done, ['a-cancelled', 'a-live', 'b']);
    assert.deepEqual(skyInputQueue(), { queued: 0, posted: false, entries: 0, worker: true, failures: 0 }, 'nothing stranded; success resets the count');
  } finally { restore(); }
});

test('sky inputs: replies missing required result data fall back; repeated failures stop worker use', async () => {
  const [r1, r2, r3, r4, r5] = Array.from({ length: 5 }, () => freshRequest());
  const expected = [r1, r3, r4, r5].map(copyStars);
  for (const r of [r1, r2, r3, r4, r5]) evict(r);
  const { workers, restore } = manualWorkers();
  try {
    const p1 = prepareSkyInputs(r1, () => false);
    workers[0].send(0, { ok: true, key: r1.key, floor: 0.25 }); // no stars
    await within(p1, 'reply without stars');
    assert.deepEqual(skyStars(r1).directions, expected[0].directions, 'fallback, not a partial result');
    assert.equal(skyInputQueue().failures, 1);
    const p2 = prepareSkyInputs(r2, () => false);
    workers[1].reply();
    await within(p2, 'complete reply');
    assert.equal(skyInputQueue().failures, 0, 'a complete reply resets the count');
    const p3 = prepareSkyInputs(r3, () => false);
    workers[1].send(1, { ok: true, key: r3.key, stars: markerStars(MARK, true), floor: 0.25 }); // an array cut short
    await within(p3, 'reply with an inconsistent star array');
    assert.deepEqual(skyStars(r3).directions, expected[1].directions);
    const p4 = prepareSkyInputs(r4, () => false);
    workers[2].send(0, { ok: true, key: r4.key, stars: markerStars() }); // positional request without its floor
    await within(p4, 'positional reply without a floor');
    assert.deepEqual(skyStars(r4).directions, expected[2].directions);
    assert.equal(skyInputsCached(r4), true, 'the fallback also cached the diffuse floor');
    assert.equal(skyInputQueue().failures, MAX_WORKER_FAILURES);
    assert.ok(workers.every(w => w.terminated), 'every failed worker was terminated');
    const p5 = prepareSkyInputs(r5, () => false);
    await within(p5, 'after repeated failure');
    assert.equal(workers.length, 3, 'no further worker after repeated failure');
    assert.deepEqual(skyStars(r5).directions, expected[3].directions);
    assert.deepEqual(skyInputQueue(), { queued: 0, posted: false, entries: 0, worker: false, failures: MAX_WORKER_FAILURES });
  } finally { restore(); }
});

test('sky inputs: an unexpected failure of the main-thread fallback settles its requesters', async () => {
  const bad = { ...freshRequest(), quality: 'unsupported' } as unknown as GalacticSkyRequest; // skyStars throws
  const good = freshRequest();
  evict(good);
  setSkyInputWorkerFactory(null);
  const warn = console.warn;
  const warnings: unknown[] = [];
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    const failed = skyInputStats.fallbackErrors;
    await within(Promise.all([prepareSkyInputs(bad, () => false), prepareSkyInputs(bad, () => false)]), 'failing fallback');
    assert.equal(skyInputStats.fallbackErrors, failed + 1);
    assert.equal(warnings.length, 1, 'reported once');
    assert.equal(skyInputsCached(bad), false, 'nothing was cached for the failed request');
    assert.equal(skyInputQueue().entries, 0, 'nothing stranded');
    await within(prepareSkyInputs(good, () => false), 'next request');
    assert.equal(skyInputsCached(good), true, 'later requests are unaffected');
  } finally { console.warn = warn; }
});

test('scene sky: a retired scene starts no further sky work and reports nothing', async () => {
  const { sky, log, close } = skyHarness();
  assert.equal(await sky.commitWhenReady(() => view('basic'), () => false), true);
  close();
  const pending = sky.commitWhenReady(() => view('enhanced'), () => false);
  sky.retire(); // the orrery replaced this scene
  assert.equal(await pending, false, 'a pending commit is abandoned');
  assert.equal(sky.apply(view('enhanced')), false, 'no bake on a retired scene');
  assert.deepEqual(log, ['bake basic'], 'its current sky stays until dispose; nothing new baked');
  sky.dispose();
  assert.ok(log.includes('dispose basic'), 'dispose still releases its GPU objects');
  const orrery = read('../src/rendering/OrreryScene.tsx');
  assert.match(orrery, /skyGeneration\+\+;\s*sceneSky\.retire\(\);/, 'the orrery retires its sky when the scene is replaced');
});


test('Issue #106: diffuse cube precision has a byte fallback and accounts for storage', () => {
  assert.equal(galacticSkyCubeType(true, true), THREE.HalfFloatType);
  assert.equal(galacticSkyCubeType(true, false), THREE.UnsignedByteType);
  assert.equal(galacticSkyCubeType(false, true), THREE.UnsignedByteType);
  assert.equal(galacticSkyCubeBytes(256, THREE.UnsignedByteType), 1572864);
  assert.equal(galacticSkyCubeBytes(256, THREE.HalfFloatType), 3145728);
  assert.equal(galacticSkyCubeBytes(512, THREE.UnsignedByteType), 6291456);
  assert.equal(galacticSkyCubeBytes(512, THREE.HalfFloatType), 12582912);
});

test('Issue #106: diffuse and intermediate cubes share a format; dither is display-only', () => {
  const sky = read('../src/rendering/galacticSky.ts');
  assert.match(sky, /renderer\.extensions\.has\('EXT_color_buffer_float'\)/);
  assert.equal((sky.match(/type, generateMipmaps: false, depthBuffer: false/g) ?? []).length, 2);
  assert.match(sky, /skyMaterial\(null, 0\)/, 'lens bake must not capture screen-space noise');
  assert.match(sky, /floor\(gl_FragCoord\.xy\)/);
  assert.match(sky, /\(n - 0\.5\) \* outputDither \/ 255\.0/);
  assert.match(sky, /textureLod\(skyCube, position, 0\.0\)\.a/, 'star extinction remains sourced from dust alpha');
});
