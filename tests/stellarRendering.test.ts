import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { configureStellarMaterial, createStellarTexture } from '../src/rendering/stellarMaterial.ts';
import { requestStellarBake } from '../src/rendering/stellarTextureCache.ts';
import { setBakeConcurrencyForTests } from '../src/rendering/bakeScheduler.ts';
const recipe = (family = 'G', id = 1) => stellarRecipe({ id, name: 'test', kind: 'Star', scan: { StarType: family } }, '42')!;

test('scene and inspector stellar shaders share emission, limb law and depth behavior', () => {
  const basic = new THREE.MeshBasicMaterial(), standard = new THREE.MeshStandardMaterial();
  for (const material of [basic, standard]) {
    const update = configureStellarMaterial(material, recipe());
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib[material === basic ? 'basic' : 'standard'].vertexShader,
      fragmentShader: THREE.ShaderLib[material === basic ? 'basic' : 'standard'].fragmentShader } as THREE.WebGLProgramParametersWithUniforms;
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    // The living photosphere's reduced UTC clock replaces the former phase flicker.
    const clock = () => Array.from((shader.uniforms as Record<string, { value: Float32Array }>).actClock.value);
    update(1700000000000, 1);
    const phase = clock();
    update(1700003600000, 1); assert.notDeepEqual(clock(), phase);
    update(1700000000000, 0); assert.deepEqual(clock(), phase);
    // Hue-preserving shoulder (stellarShoulder) replaces the per-channel 1 - exp(-x).
    assert.ok(shader.fragmentShader.includes('outgoingLight = vec3(1.0) - (vec3(1.0) - stellarEmitted) * (vec3(1.0) - ultracoolReflected)'));
    assert.ok(shader.fragmentShader.includes('#include <logdepthbuf_fragment>'));
    assert.equal(material.toneMapped, false);
    assert.equal(material.transparent, false); assert.equal(material.depthTest, true); assert.equal(material.depthWrite, true);
    assert.equal(shader.uniforms.stellarEmission.value, recipe().displayEmission);
    material.dispose();
  }
  assert.equal(basic.customProgramCacheKey(), standard.customProgramCacheKey());
  assert.equal(basic.color.getHex(), standard.color.getHex());
});
test('stellar bakes: deduplicated views, reused worker, bounded retention, recovery, no late texture updates', async () => {
  const original = globalThis.Worker;
  class FakeWorker {
    static instances: FakeWorker[] = [];
    onmessage!: (event: { data: { pixels: Uint8Array; milliseconds: number } }) => void;
    onerror!: () => void;
    posts = 0;
    stopped = false;
    constructor() { FakeWorker.instances.push(this); }
    postMessage() { this.posts++; }
    terminate() { this.stopped = true; }
    complete() { this.onmessage({ data: { pixels: new Uint8Array(2048 * 1024 * 4), milliseconds: 1 } }); }
  }
  globalThis.Worker = FakeWorker as unknown as typeof Worker;
  setBakeConcurrencyForTests(1);
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const posts = () => FakeWorker.instances.reduce((n, w) => n + w.posts, 0);
  try {
    let ready = 0, stale = 0;
    const live = createStellarTexture(recipe(), () => ready++, 16);
    const gone = createStellarTexture(recipe(), () => stale++, 4);
    gone.dispose(); // withdraws only its own interest: the shared job stays for `live`
    const a = requestStellarBake(recipe());
    const b = requestStellarBake(recipe('K'));
    assert.equal(FakeWorker.instances.length, 1);
    assert.equal(posts(), 1, 'one job for every view of the same map');
    FakeWorker.instances[0].complete(); await a; await tick();
    assert.equal(ready, 1); assert.equal(stale, 0);
    assert.equal(live.image.width, 2048); assert.equal(live.image.height, 1024); assert.equal(gone.image.width, 1);
    assert.equal(live.minFilter, THREE.LinearMipmapLinearFilter); assert.equal(live.generateMipmaps, true);
    // Fourth pass B4: the device maximum (16 here), no longer capped at 8.
    assert.equal(live.anisotropy, 16); assert.equal(live.colorSpace, THREE.NoColorSpace);
    assert.equal(FakeWorker.instances.length, 1, 'the worker is reused');
    FakeWorker.instances[0].complete(); await b;
    for (const family of ['M', 'A']) { const p = requestStellarBake(recipe(family)); await tick(); FakeWorker.instances.at(-1)!.complete(); await p; }
    const evicted = requestStellarBake(recipe());
    assert.equal(posts(), 5, 'the oldest map was evicted and is baked again');
    FakeWorker.instances.at(-1)!.onerror(); await assert.rejects(evicted, /failed/);
    const retry = requestStellarBake(recipe()); FakeWorker.instances.at(-1)!.complete(); await retry;
    const before = posts();
    await requestStellarBake(recipe()); assert.equal(posts(), before, 'cache hit');
    live.dispose();
    const core = createStellarTexture(recipe('N'), () => {}, 16);
    assert.equal(core.image.width, 1); assert.equal(posts(), before, 'neutron cores need no bake'); core.dispose();
  } finally { globalThis.Worker = original; setBakeConcurrencyForTests(null); }
});
