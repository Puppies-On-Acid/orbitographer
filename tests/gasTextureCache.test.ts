import test from 'node:test';
import assert from 'node:assert/strict';
import { requestGasBake } from '../src/rendering/gasTextureCache.ts';
import { legacyGasSpec } from '../src/domain/gasAppearance.ts';
import { setBakeConcurrencyForTests } from '../src/rendering/bakeScheduler.ts';

test('gas bakes: deduplicated across views, scheduled on a reused worker, evicted, recover from failure', async () => {
  const original = globalThis.Worker;
  class FakeWorker {
    static instances: FakeWorker[] = [];
    onmessage: ((event: { data: { pixels: Uint8Array; milliseconds: number } }) => void) | null = null;
    onerror: (() => void) | null = null;
    posts = 0;
    stopped = false;
    constructor() { FakeWorker.instances.push(this); }
    postMessage() { this.posts++; }
    terminate() { this.stopped = true; }
    complete() { this.onmessage!({ data: { pixels: new Uint8Array([1, 2, 3, 255]), milliseconds: 1 } }); }
  }
  globalThis.Worker = FakeWorker as unknown as typeof Worker;
  setBakeConcurrencyForTests(1);
  const recipe = (seed: number, study: 'rose' | 'maroon' = 'rose') => ({ bake: { ...legacyGasSpec(study, 0), noiseSeed: seed } });
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const posts = () => FakeWorker.instances.reduce((s, w) => s + w.posts, 0);
  try {
    const a = requestGasBake(recipe(0)), duplicate = requestGasBake(recipe(0));
    const b = requestGasBake(recipe(1));
    assert.equal(FakeWorker.instances.length, 1);
    assert.equal(posts(), 1, 'the duplicate shares the first job');
    FakeWorker.instances[0].complete(); assert.deepEqual(await a, await duplicate); await tick();
    assert.equal(FakeWorker.instances.length, 1, 'the worker is reused for the next job');
    assert.equal(posts(), 2);
    FakeWorker.instances[0].complete(); await b;
    for (const r of [recipe(2), recipe(0, 'maroon')]) {
      const p = requestGasBake(r); await tick(); FakeWorker.instances.at(-1)!.complete(); await p;
    }
    const old = requestGasBake(recipe(0));
    assert.equal(posts(), 5, 'oldest of four maps must be evicted and baked again');
    FakeWorker.instances.at(-1)!.onerror!();
    await assert.rejects(old, /failed/);
    assert.equal(FakeWorker.instances.at(-1)!.stopped, true, 'a failed worker is retired');
    const retry = requestGasBake(recipe(0));
    assert.equal(FakeWorker.instances.length, 2, 'a fresh worker replaces it');
    FakeWorker.instances.at(-1)!.complete(); await retry;
    const before = posts();
    await requestGasBake(recipe(0));
    assert.equal(posts(), before, 'cache hits must not start a job');
  } finally { globalThis.Worker = original; setBakeConcurrencyForTests(null); }
});
