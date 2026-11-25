import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BAKE_PRIORITY, BakeCancelled, bakeSchedulerStats, concurrencyFor, postAndAwait, scheduleBake, setBakeConcurrencyForTests
} from '../src/rendering/bakeScheduler.ts';
import type { BakeKind } from '../src/rendering/bakeScheduler.ts';

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  posted: unknown[] = [];
  stopped = false;
  constructor() { FakeWorker.instances.push(this); }
  postMessage(message: unknown) { this.posted.push(message); }
  terminate() { this.stopped = true; }
  reply(data: unknown = 'done') { this.onmessage!({ data }); }
}
const spawn = () => new FakeWorker() as unknown as Worker;
const job = (key: string, priority = BAKE_PRIORITY.scene, kind: BakeKind = 'stellar') => ({
  kind, key, priority, spawn, run: (worker: Worker) => postAndAwait<string>(worker, { key }, 'Test')
});
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
/** The live worker whose latest job is `key`. */
const workerFor = (key: string) => FakeWorker.instances.find(w => !w.stopped && (w.posted.at(-1) as { key?: string } | undefined)?.key === key)!;
const ran = (key: string) => FakeWorker.instances.some(w => w.posted.some(m => (m as { key?: string }).key === key));

test('concurrency adapts to logical processors and focus, conservatively', () => {
  assert.equal(concurrencyFor(32, true), 4);
  assert.equal(concurrencyFor(16, true), 3);
  assert.equal(concurrencyFor(8, true), 2);
  assert.equal(concurrencyFor(4, true), 1);
  assert.equal(concurrencyFor(undefined, true), 1, 'unknown hardware: safe default');
  assert.equal(concurrencyFor(32, false), 1, 'hidden or unfocused window: one background job');
});

test('bounded parallel jobs, priority order, deduplication with promotion, worker reuse', async () => {
  setBakeConcurrencyForTests(2);
  try {
    const order: string[] = [];
    const run = (key: string, priority = BAKE_PRIORITY.scene) => scheduleBake(job(key, priority)).then(v => { order.push(key); return v; });
    const a = run('a'), b = run('b');
    const c = run('c', BAKE_PRIORITY.background), d = run('d', BAKE_PRIORITY.inspector);
    assert.equal(FakeWorker.instances.length, 2, 'two concurrent workers, no more');
    const dup = scheduleBake(job('c', BAKE_PRIORITY.scene)); // promotes c above d
    FakeWorker.instances[0].reply('A'); await a; await tick();
    assert.equal(FakeWorker.instances.length, 2, 'the finished worker is reused');
    assert.deepEqual(FakeWorker.instances[0].posted.at(-1), { key: 'c' }, 'promoted duplicate runs before the inspector job');
    FakeWorker.instances[1].reply('B'); await b; await tick();
    FakeWorker.instances[0].reply('C'); FakeWorker.instances[1].reply('D');
    assert.equal(await c, 'C'); assert.equal(await dup, 'C'); await d;
    assert.deepEqual(order, ['a', 'b', 'c', 'd']);
    assert.ok(bakeSchedulerStats().maxActive <= 2);
  } finally { setBakeConcurrencyForTests(null); }
});

test('a queued job is dropped when every requester aborts; running jobs complete; failures retire the worker', async () => {
  setBakeConcurrencyForTests(1);
  try {
    const running = scheduleBake(job('r'));
    const scene = new AbortController(), inspector = new AbortController();
    const queued = scheduleBake(job('q'), scene.signal), joined = scheduleBake(job('q', BAKE_PRIORITY.inspector), inspector.signal);
    scene.abort();
    inspector.abort();
    await assert.rejects(queued, BakeCancelled);
    await assert.rejects(joined, BakeCancelled);
    const worker = workerFor('r');
    worker.reply('R'); assert.equal(await running, 'R');
    assert.equal(ran('q'), false, 'the cancelled job never ran');
    // Partial abort keeps the job for the remaining requester.
    const keep = new AbortController();
    const shared = scheduleBake(job('s'), keep.signal), other = scheduleBake(job('s'));
    keep.abort(); await tick();
    worker.reply('S'); assert.equal(await other, 'S'); assert.equal(await shared, 'S');
    const failing = scheduleBake(job('f'));
    worker.onerror!();
    await assert.rejects(failing, /failed/);
    assert.equal(worker.stopped, true, 'a failed worker is terminated, never reused');
    const next = scheduleBake(job('n'));
    const fresh = workerFor('n');
    assert.notEqual(fresh, worker);
    fresh.reply('N'); assert.equal(await next, 'N');
  } finally { setBakeConcurrencyForTests(null); }
});

test('quick (preview) jobs run before full jobs of the same priority, never above a higher priority', async () => {
  setBakeConcurrencyForTests(1);
  try {
    const order: string[] = [];
    const go = (key: string, priority = BAKE_PRIORITY.scene, quick = false) =>
      scheduleBake({ ...job(key, priority, 'gas'), quick }).then(v => { order.push(key); return v; });
    const running = go('first'); // starts immediately
    const full = go('full-1'), inspectorQuick = go('inspector-quick', BAKE_PRIORITY.inspector, true);
    const quickA = go('quick-a', BAKE_PRIORITY.scene, true), quickB = go('quick-b', BAKE_PRIORITY.scene, true);
    for (const key of ['first', 'quick-a', 'quick-b', 'full-1', 'inspector-quick']) {
      await tick(); workerFor(key).reply(key);
    }
    await Promise.all([running, full, inspectorQuick, quickA, quickB]);
    assert.deepEqual(order, ['first', 'quick-a', 'quick-b', 'full-1', 'inspector-quick']);
  } finally { setBakeConcurrencyForTests(null); }
});
