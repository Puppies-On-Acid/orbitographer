import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BAKE_PRIORITY, BakeCancelled, bakeSchedulerStats, clearDecodedWorkerBases, concurrencyFor, postAndAwait, scheduleBake, setBakeConcurrencyForTests, experimentalTerrestrialCap, productionTerrestrialCap, terrestrialLimitFor, setTerrestrialCapForTests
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


test('Issue #148: experimental cap is opt-in, bounded by the global focus/hardware policy', () => {
  for (const invalid of [undefined, null, '', '2', '0', '5', '3.5', 4, ' 4 ']) {
    assert.equal(experimentalTerrestrialCap(invalid), 2);
  }
  assert.equal(experimentalTerrestrialCap('3'), 3);
  assert.equal(experimentalTerrestrialCap('4'), 4);
  for (const cap of [2, 3, 4] as const) {
    assert.equal(terrestrialLimitFor(concurrencyFor(32, false), cap), 1);
    assert.equal(terrestrialLimitFor(concurrencyFor(4, true), cap), 1);
    assert.equal(terrestrialLimitFor(concurrencyFor(8, true), cap), 2);
    assert.equal(terrestrialLimitFor(concurrencyFor(16, true), cap), Math.min(3, cap));
    assert.equal(terrestrialLimitFor(concurrencyFor(32, true), cap), cap);
  }
  assert.equal(terrestrialLimitFor(4, 2), 2);
  assert.equal(terrestrialLimitFor(4), 3);
});

test('Issue #148: cap 2/3/4 limits actual dispatch, shares global slots and preserves selected-body rank', async () => {
  setBakeConcurrencyForTests(4);
  try {
    for (const cap of [2, 3, 4] as const) {
      setTerrestrialCapForTests(cap);
      const keys = Array.from({ length: 5 }, (_, i) => 'cap-' + cap + '-terrain-' + i);
      const jobs = keys.map(key => scheduleBake(job(key, BAKE_PRIORITY.scene, 'terrestrial')));
      assert.equal(bakeSchedulerStats().perKind.terrestrial.active, cap);
      assert.equal(bakeSchedulerStats().queued, 5 - cap);
      const gasKey = 'cap-' + cap + '-selected-gas';
      const gas = scheduleBake({ ...job(gasKey, BAKE_PRIORITY.scene, 'gas'), rank: 0 });
      assert.equal(bakeSchedulerStats().active, Math.min(4, cap + 1));
      assert.equal(ran(gasKey), cap < 4);
      // At cap 4 a running bake is not preempted; the selected gas job
      // takes the first free slot rather than a normal queued terrain job.
      workerFor(keys[0]).reply('first');
      await jobs[0];
      assert.ok(ran(gasKey));
      workerFor(gasKey).reply('gas'); await gas;
      for (let i = 1; i < keys.length; i++) {
        assert.ok(workerFor(keys[i]), 'queued work progresses');
        workerFor(keys[i]).reply('terrain'); await jobs[i];
        assert.ok(bakeSchedulerStats().active <= 4);
        assert.ok(bakeSchedulerStats().perKind.terrestrial.active <= cap);
      }
      assert.equal(bakeSchedulerStats().active, 0);
      assert.equal(bakeSchedulerStats().queued, 0);
    }
  } finally {
    setTerrestrialCapForTests(null);
    setBakeConcurrencyForTests(null);
  }
});


test('Issue #148: production policy reserves a fourth slot and leaves smaller and unfocused systems unchanged', () => {
  for (const [threads, focus, expected] of [
    [undefined, true, 1], [4, true, 1], [7, true, 1], [8, true, 2],
    [15, true, 2], [16, true, 2], [31, true, 2], [32, true, 3],
    [64, true, 3], [32, false, 1], [64, false, 1]
  ] as const) {
    const global = concurrencyFor(threads, focus);
    assert.equal(terrestrialLimitFor(global), expected);
    assert.equal(productionTerrestrialCap(global), global === 4 ? 3 : 2);
  }
});

test('Issue #148: default dispatch holds the fourth slot open for other kinds', async () => {
  setBakeConcurrencyForTests(4);
  setTerrestrialCapForTests(null);
  try {
    const keys = ['prod-terrain-a', 'prod-terrain-b', 'prod-terrain-c', 'prod-terrain-d'];
    const jobs = keys.map(key => scheduleBake(job(key, BAKE_PRIORITY.scene, 'terrestrial')));
    assert.equal(bakeSchedulerStats().perKind.terrestrial.active, 3);
    assert.equal(ran(keys[3]), false);
    const gas = scheduleBake(job('prod-gas', BAKE_PRIORITY.scene, 'gas'));
    assert.equal(bakeSchedulerStats().active, 4);
    assert.ok(ran('prod-gas'));
    workerFor('prod-gas').reply(); await gas;
    assert.equal(ran(keys[3]), false);
    for (let i = 0; i < keys.length; i++) {
      workerFor(keys[i]).reply(); await jobs[i];
    }
    assert.equal(bakeSchedulerStats().active, 0);
    assert.equal(bakeSchedulerStats().queued, 0);
  } finally { setBakeConcurrencyForTests(null); }
});

test('Issue #149: Low clear reaches idle and busy terrestrial workers without replacing their reply handlers or touching gas jobs', async () => {
  setBakeConcurrencyForTests(3);
  try {
    const idleJob = scheduleBake(job('clear-idle', BAKE_PRIORITY.scene, 'terrestrial'));
    const busyJob = scheduleBake(job('clear-busy', BAKE_PRIORITY.scene, 'terrestrial'));
    const gasJob = scheduleBake(job('clear-gas', BAKE_PRIORITY.scene, 'gas'));
    const idleWorker = workerFor('clear-idle'), busyWorker = workerFor('clear-busy'), gasWorker = workerFor('clear-gas');
    const reply = busyWorker.onmessage;
    idleWorker.reply('idle'); await idleJob;
    clearDecodedWorkerBases(42);
    assert.deepEqual(idleWorker.posted.at(-1), { clearBaseGeneration: 42 });
    assert.deepEqual(busyWorker.posted.at(-1), { clearBaseGeneration: 42 });
    assert.equal(busyWorker.onmessage, reply);
    assert.deepEqual(gasWorker.posted.at(-1), { key: 'clear-gas' });
    busyWorker.reply('busy'); gasWorker.reply('gas');
    assert.equal(await busyJob, 'busy'); assert.equal(await gasJob, 'gas');
    assert.equal(bakeSchedulerStats().active, 0);
  } finally { setBakeConcurrencyForTests(null); }
});
