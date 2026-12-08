import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createGasTexture } from '../src/rendering/gasMaterial.ts';
import { legacyGasSpec } from '../src/domain/gasAppearance.ts';
import type { GasRecipe } from '../src/domain/gasAppearance.ts';
import { liveGasBakes, requestGasBake } from '../src/rendering/gasTextureCache.ts';

test('async maps retain filtering and cannot update a disposed view', async () => {
  const original = globalThis.Worker;
  class FakeWorker {
    static instance: FakeWorker;
    onmessage!: (event: { data: { pixels: Uint8Array; milliseconds: number } }) => void;
    onerror!: () => void;
    constructor() { FakeWorker.instance = this; }
    postMessage() {}
    terminate() {}
  }
  globalThis.Worker = FakeWorker as unknown as typeof Worker;
  let ready = 0, stale = 0;
  const recipe = { study: 'rose' as const, seed: 0, reference: 'GG3v7', bake: { ...legacyGasSpec('rose', 0), noiseSeed: 424242 } } as unknown as GasRecipe;
  try {
    const live = createGasTexture(recipe, () => ready++, 16);
    const gone = createGasTexture(recipe, () => stale++, 4);
    assert.deepEqual(gone.image.data, new Uint8Array([166, 142, 135, 255]), 'family mid-tone placeholder');
    gone.dispose();
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    // First visit: the 512x256 preview of the same map arrives first...
    FakeWorker.instance.onmessage({ data: { pixels: new Uint8Array(512 * 256 * 4), milliseconds: 1 } });
    await tick(); await tick();
    assert.equal(ready, 1); assert.equal(stale, 0);
    assert.equal(live.image.width, 512); assert.equal(live.userData.gasPreview, true);
    assert.equal(live.userData.gasState, 'generating', 'a preview is not final art (bakesPending stays honest)');
    // ...then the 2K bake, requested only after the preview, replaces it.
    FakeWorker.instance.onmessage({ data: { pixels: new Uint8Array(2048 * 1024 * 4), milliseconds: 1 } });
    await tick(); await tick();
    assert.equal(ready, 2); assert.equal(stale, 0);
    assert.equal(live.userData.gasPreview, false);
    assert.equal(live.image.width, 2048); assert.equal(live.image.height, 1024);
    assert.equal(gone.image.width, 1);
    assert.equal(live.anisotropy, 8); assert.equal(gone.anisotropy, 4);
    assert.equal(live.magFilter, THREE.LinearFilter);
    assert.equal(live.minFilter, THREE.LinearMipmapLinearFilter);
    assert.equal(live.generateMipmaps, true);
    assert.equal(live.colorSpace, THREE.SRGBColorSpace);
    assert.equal(live.userData.gasState, 'ready');
    assert.equal(gone.image.data, null, 'a disposed texture relinquishes its pixel reference');
    // A shown map is shared by key with other views / the next scene: no new job.
    assert.equal(liveGasBakes(), 1);
    let posted = 0; FakeWorker.instance.postMessage = () => { posted++; };
    const shared = await requestGasBake(recipe);
    assert.equal(shared.pixels, live.image.data);
    assert.equal(posted, 0);
    live.dispose();
    assert.equal(liveGasBakes(), 0, 'released on dispose');
    assert.equal(shared.pixels.byteLength, 2048 * 1024 * 4, 'other owners retain the original buffer');
  } finally { globalThis.Worker = original; }
});
