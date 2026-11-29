import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BAKE_PRIORITY, BAKE_RANK, bakeRequestOptions, bakeSchedulerStats, postAndAwait, scheduleBake, setBakeConcurrencyForTests
} from '../src/rendering/bakeScheduler.ts';
import {
  liveTerrestrialBakes, releaseTerrestrialBake, requestTerrestrialBake, retainTerrestrialBake, trimTerrestrialCache,
  type TerrestrialResult
} from '../src/rendering/terrestrialTextureCache.ts';
import type { TerrestrialRecipe } from '../src/domain/terrestrialRecipe.ts';

// Package B-R Checkpoint 3 (BRA-B-002): usefulness ordering, replaced-scene demotion and live-result sharing.

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  posted: { key: string }[] = [];
  stopped = false;
  constructor() { FakeWorker.instances.push(this); }
  postMessage(message: { key: string }) { this.posted.push(message); }
  terminate() { this.stopped = true; }
}
const spawn = () => new FakeWorker() as unknown as Worker;
const job = (key: string, priority = BAKE_PRIORITY.scene, rank?: number) => ({
  kind: 'stellar' as const, key: 'pbr:' + key, priority, rank, spawn, run: (worker: Worker) => postAndAwait<string>(worker, { key }, 'Test')
});
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
/** Keys in the order workers received them, from `since` on. */
const started = (since: number) => FakeWorker.instances.flatMap(w => w.posted).slice(since).map(m => m.key);
const finishAll = async () => {
  for (let round = 0; round < 20; round++) {
    const busy = FakeWorker.instances.filter(w => !w.stopped && w.onmessage && w.posted.length);
    if (!busy.length) break;
    for (const w of busy) { const handler = w.onmessage; w.onmessage = null; handler?.({ data: 'ok' }); }
    await tick();
  }
};

test('within the scene priority, the selected body runs first, then request order', async () => {
  setBakeConcurrencyForTests(1);
  try {
    const before = FakeWorker.instances.flatMap(w => w.posted).length;
    const blocker = scheduleBake(job('blocker'));
    const queued = ['b1', 'b2', 'b3'].map(key => scheduleBake(job(key)));
    const selected = scheduleBake(job('selected', BAKE_PRIORITY.scene, BAKE_RANK.selected));
    await finishAll();
    await Promise.all([blocker, ...queued, selected]);
    assert.deepEqual(started(before), ['blocker', 'selected', 'b1', 'b2', 'b3']);
  } finally { setBakeConcurrencyForTests(null); }
});

test('the inspector selecting a body promotes the orrery job for the same map to the front', async () => {
  setBakeConcurrencyForTests(1);
  try {
    const before = FakeWorker.instances.flatMap(w => w.posted).length;
    const blocker = scheduleBake(job('blocker2'));
    const scene = ['m1', 'm2', 'm3', 'm4'].map(key => scheduleBake(job(key))); // orrery: scene priority, normal rank
    // Inspector asks for m4 (inspector priority, selected rank): deduplicated into the orrery's job.
    const inspector = scheduleBake(job('m4', BAKE_PRIORITY.inspector, BAKE_RANK.selected));
    await finishAll();
    await Promise.all([blocker, ...scene, inspector]);
    assert.deepEqual(started(before), ['blocker2', 'm4', 'm1', 'm2', 'm3'], 'best priority and rank of all requesters');
  } finally { setBakeConcurrencyForTests(null); }
});

test('a replaced scene stops competing: its queued jobs drop to background, shared jobs keep their best requester', async () => {
  setBakeConcurrencyForTests(1);
  try {
    const before = FakeWorker.instances.flatMap(w => w.posted).length;
    const demoted0 = bakeSchedulerStats().demoted;
    const oldScene = new AbortController(), oldDemote = new AbortController();
    const blocker = scheduleBake(job('blocker3'));
    const old = ['o1', 'o2', 'shared'].map(key => scheduleBake(job(key), oldScene.signal, oldDemote.signal));
    oldDemote.abort(); // cleanup of the replaced scene (it is released only later)
    const next = ['n1', 'shared'].map(key => scheduleBake(job(key)));
    await finishAll();
    await Promise.all([blocker, ...next, ...old.map(p => p.catch(() => 'cancelled'))]);
    assert.deepEqual(started(before), ['blocker3', 'shared', 'n1', 'o1', 'o2'],
      'the new scene runs first (its shared map keeps scene priority); old work waits as background until released');
    assert.equal(bakeSchedulerStats().demoted, demoted0 + 3);
  } finally { setBakeConcurrencyForTests(null); }
});

test('bake policies pass rank and demotion through the material helpers', () => {
  const signal = new AbortController().signal, demote = new AbortController().signal;
  assert.deepEqual(bakeRequestOptions(BAKE_PRIORITY.inspector, signal), { priority: BAKE_PRIORITY.inspector, signal });
  assert.deepEqual(bakeRequestOptions({ priority: BAKE_PRIORITY.scene, rank: BAKE_RANK.selected, demote }, signal),
    { priority: BAKE_PRIORITY.scene, rank: BAKE_RANK.selected, demote, signal });
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const file of ['stellarTextureCache.ts', 'gasTextureCache.ts', 'terrestrialTextureCache.ts']) {
    const source = read('../src/rendering/' + file);
    assert.equal((source.match(/options\.signal, options\.demote\)/g) ?? []).length, (source.match(/scheduleBake</g) ?? []).length, file);
    assert.equal((source.match(/rank: options\.rank/g) ?? []).length, (source.match(/scheduleBake</g) ?? []).length, file);
  }
  const orrery = read('../src/rendering/OrreryScene.tsx');
  assert.match(orrery, /disposed = true;\s*bakeDemotion\.abort\(\);/);
  assert.equal((orrery.match(/bakePolicy\((node\.id|id)\)/g) ?? []).length, 4, 'terrestrial, stellar, gas and cloud requests');
});

test('a terrestrial result shown by a live texture set is shared instead of re-baked, even after eviction or a Low clear', async () => {
  const recipe = { key: 'pbr-live-test', surfaceKey: 'pbr-live-test' } as unknown as TerrestrialRecipe;
  const result = { bake: { albedo: new Uint8Array(4), normal: new Uint8Array(4), roughness: new Uint8Array(4), width: 1, height: 1 },
    milliseconds: 1, tilesUsed: 0 } as unknown as TerrestrialResult;
  const live0 = liveTerrestrialBakes();
  retainTerrestrialBake('pbr-live-test', result);
  retainTerrestrialBake('pbr-live-test', result); // orrery and inspector
  trimTerrestrialCache(0); // Low: the byte-budgeted cache is emptied
  const queued = bakeSchedulerStats().queued, startedJobs = bakeSchedulerStats().started;
  assert.equal(await requestTerrestrialBake(recipe), result, 'served from the live set (same arrays)');
  assert.equal(bakeSchedulerStats().queued, queued);
  assert.equal(bakeSchedulerStats().started, startedJobs, 'no worker job');
  releaseTerrestrialBake('pbr-live-test');
  assert.equal(liveTerrestrialBakes(), live0 + 1, 'still shown by one texture set');
  releaseTerrestrialBake('pbr-live-test');
  assert.equal(liveTerrestrialBakes(), live0, 'released with its last texture set (no retained memory)');
});

test('terrestrial texture sets register and release their live result', () => {
  const source = readFileSync(new URL('../src/rendering/terrestrialMaterial.ts', import.meta.url), 'utf8');
  assert.match(source, /fill\(roughnessMap, bake\.roughness, bake\.width, bake\.height\);\s*\/\/[^\n]*\n\s*retainTerrestrialBake\(liveKey, result\);/);
  assert.match(source, /if \(retained\) \{ retained = false; releaseTerrestrialBake\(liveKey\); \}/);
});
