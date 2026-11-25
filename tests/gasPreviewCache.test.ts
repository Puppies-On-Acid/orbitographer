import test from 'node:test';
import assert from 'node:assert/strict';
import { legacyGasSpec } from '../src/domain/gasAppearance.ts';
import { setBakeConcurrencyForTests } from '../src/rendering/bakeScheduler.ts';

test('gas previews: quick jobs, cached for revisits, separate from the 2K cache', async () => {
  const original = globalThis.Worker;
  class FakeWorker {
    static instances: FakeWorker[] = [];
    onmessage: ((event: { data: { pixels: Uint8Array; milliseconds: number } }) => void) | null = null;
    onerror: (() => void) | null = null;
    posts: unknown[] = [];
    constructor() { FakeWorker.instances.push(this); }
    postMessage(message: unknown) { this.posts.push(message); }
    terminate() {}
  }
  globalThis.Worker = FakeWorker as unknown as typeof Worker;
  setBakeConcurrencyForTests(1);
  const { requestGasPreview, hasGasBake, GAS_PREVIEW_WIDTH, GAS_PREVIEW_HEIGHT } = await import('../src/rendering/gasTextureCache.ts');
  const recipe = { bake: { ...legacyGasSpec('olive', 1), noiseSeed: 9191 } };
  const posts = () => FakeWorker.instances.reduce((s, w) => s + w.posts.length, 0);
  try {
    const first = requestGasPreview(recipe);
    await new Promise(resolve => setTimeout(resolve, 0));
    const worker = FakeWorker.instances.at(-1)!;
    assert.deepEqual((worker.posts.at(-1) as { width: number; height: number }).width, GAS_PREVIEW_WIDTH);
    assert.deepEqual((worker.posts.at(-1) as { width: number; height: number }).height, GAS_PREVIEW_HEIGHT);
    worker.onmessage!({ data: { pixels: new Uint8Array(4), milliseconds: 1 } });
    await first;
    const before = posts();
    assert.equal(await requestGasPreview(recipe), await first, 'revisit: cached preview, no job');
    assert.equal(posts(), before);
    assert.equal(hasGasBake(recipe), false, 'a preview is not a 2K map');
  } finally { globalThis.Worker = original; setBakeConcurrencyForTests(null); }
});
