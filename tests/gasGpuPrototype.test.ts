import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { GAS_STUDIES } from '../src/domain/gasCatalog.ts';
import { gasNoiseHash, legacyGasSpec } from '../src/domain/gasAppearance.ts';
import { GasGpuPrototype, gasGpuSubmissionPending, createGasBakeCamera, applyGasGpuInputs, gasGpuInputs, gasGpuMipBytes, gasGpuOrCpu, gasGpuStripes, GAS_GPU_STRIPE_PIXELS,
  GAS_GPU_MAX_LIVE_BYTES, GAS_GPU_PRIOR_ERROR_LABEL, GAS_GPU_PRIOR_ERROR_READS } from '../src/rendering/gasGpuPrototype.ts';
import type { GasGpuMap } from '../src/rendering/gasGpuPrototype.ts';

test('GPU gas recipe retains unsigned seeds, all family modes and CPU-derived storm geometry', () => {
  const modes = new Set<number>();
  for (const study of GAS_STUDIES) {
    const spec = { ...legacyGasSpec(study, 1), noiseSeed: 0xffffffff };
    const u = gasGpuInputs(spec, 512, 256);
    assert.equal(u.seed.value, 0xffffffff);
    assert.equal(u.stormCount.value, spec.storms);
    assert.equal(u.storms.value.length, 64);
    assert.equal(u.storms.value[0].x, gasNoiseHash(0, 71, 0, spec.noiseSeed) * 2 * Math.PI);
    assert.equal(u.storms.value[0].y, (gasNoiseHash(0, 93, 0, spec.noiseSeed) - 0.5) * 2.05);
    assert.equal(u.polarOnset.value, -1);
    modes.add(u.mode.value);
  }
  assert.equal(modes.size, 8);
  const spec = legacyGasSpec('rose', 0);
  assert.throws(() => gasGpuInputs({ ...spec, noiseSeed: -1 }, 512, 256), RangeError);
  assert.throws(() => gasGpuInputs({ ...spec, storms: 65 }, 512, 256), RangeError);
  assert.throws(() => gasGpuInputs(spec, 4096, 2048), RangeError);
});

test('stripes cover every row once and stay within the pixel budget; mip bytes are bounded', () => {
  for (const [w, h] of [[512,256],[2048,1024],[731,419],[2,2]]) {
    const rows = gasGpuStripes(w,h);
    let end = 0;
    for (const stripe of rows) {
      assert.equal(stripe.y, end);
      assert.ok(stripe.height * w <= GAS_GPU_STRIPE_PIXELS);
      end += stripe.height;
    }
    assert.equal(end,h);
  }
  assert.equal(gasGpuStripes(2048,1024).length,32);
  assert.equal(gasGpuStripes(512,256).length,2);
  assert.equal(gasGpuMipBytes(2048,1024), 11184812);
  assert.ok(2 * gasGpuMipBytes(2048,1024) <= GAS_GPU_MAX_LIVE_BYTES);
  assert.ok(3 * gasGpuMipBytes(2048,1024) > GAS_GPU_MAX_LIVE_BYTES);
});

test('GPU failure uses caller CPU fallback; cancellation never starts fallback', async () => {
  const failed = () => Promise.reject(new Error('GPU unavailable'));
  let cpuCalls = 0;
  const cpu = async () => ++cpuCalls;
  assert.deepEqual(await gasGpuOrCpu(failed, cpu), { backend: 'cpu', map: 1, reason: 'Error: GPU unavailable' });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(gasGpuOrCpu(failed, cpu, controller.signal), { name:'AbortError' });
  assert.equal(cpuCalls,1);
  let disposed = 0;
  const late = new AbortController();
  await assert.rejects(gasGpuOrCpu(async () => {
    late.abort();
    return { dispose: () => { disposed++; } } as GasGpuMap;
  }, cpu, late.signal), { name:'AbortError' });
  assert.equal(disposed,1);
  assert.equal(cpuCalls,1);
});

test('retained GPU material refreshes every recipe and size uniform without replacing cached bindings', () => {
  const material = new THREE.RawShaderMaterial();
  try {
    const a = gasGpuInputs(legacyGasSpec('rose', 1), 512, 256);
    const b = gasGpuInputs({ ...legacyGasSpec('olive', 2), noiseSeed: 0xffffffff,
      polarOnsetDeg: 62, bloom: .8, bloomColor: [82,108,70],
      contrast: 1.12, saturation: 1.08, lightness: .93 }, 2048, 1024);
    const dictionary = material.uniforms;
    applyGasGpuInputs(material, a);
    const wrappers = Object.fromEntries(Object.entries(dictionary));
    const initialVersion = material.version;
    for (const inputs of [b, a]) {
      material.uniformsNeedUpdate = false;
      applyGasGpuInputs(material, inputs);
      assert.equal(material.uniforms, dictionary);
      assert.deepEqual(Object.keys(dictionary).sort(), Object.keys(inputs).sort());
      for (const [key, input] of Object.entries(inputs)) {
        assert.equal(dictionary[key], wrappers[key], key + ' wrapper replaced');
        assert.equal(dictionary[key].value, input.value, key + ' value stale');
      }
      assert.equal(material.uniformsNeedUpdate, true);
      assert.equal(material.version, initialVersion, 'recipe change must not invalidate shader');
    }
  } finally { material.dispose(); }
});

test('fullscreen gas bake camera supports valid, repeatable Three projection updates', () => {
  const camera = createGasBakeCamera();
  assert.ok(camera.isOrthographicCamera);
  assert.ok(camera.near > 0 && camera.far > camera.near);
  const initial = camera.projectionMatrix.clone();
  // reversedDepth is a renderer-managed read-only property. Actual reverse-Z
  // and logarithmic depth rendering are exercised in the native fixture.
  for (const zoom of [1, 2, 1]) {
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
    assert.ok(camera.projectionMatrix.elements.every(Number.isFinite));
    assert.ok(camera.projectionMatrixInverse.elements.every(Number.isFinite));
    const identity = camera.projectionMatrix.clone().multiply(camera.projectionMatrixInverse);
    assert.ok(identity.elements.every((x,i)=>Math.abs(x-(i%5===0?1:0))<1e-12));
    assert.equal(camera.projectionMatrix.elements[0], initial.elements[0] * zoom);
  }
  assert.ok(camera.projectionMatrix.equals(initial));
});

/** A minimal WebGL2/Three renderer double: every program is ready at once,
 * every fence is signalled, and draws/compiles are only recorded. */
function fakeRenderer(calls: string[], control = { ready: true, signalled: true }) {
  const gl = {
    NO_ERROR: 0, LINK_STATUS: 1, SYNC_GPU_COMMANDS_COMPLETE: 2, SYNC_STATUS: 3, SIGNALED: 4, ALREADY_SIGNALED: 5,
    CONDITION_SATISFIED: 6, WAIT_FAILED: 7,
    isContextLost: () => false, getExtension: (name: string) => name === 'KHR_parallel_shader_compile' ? {} : null,
    fenceSync: () => ({}), getSyncParameter: () => control.signalled ? 4 : 0, clientWaitSync: () => 5, deleteSync() {}, flush() {},
    getError: () => 0, getProgramParameter: () => true
  };
  const program = { program: {}, isReady: () => control.ready };
  const programs: unknown[] = [];
  return {
    getContext: () => gl, capabilities: { getMaxAnisotropy: () => 1 }, info: { programs },
    autoClear: true, getRenderTarget: () => null, setRenderTarget() {}, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    properties: { get: () => ({ currentProgram: program }) },
    compile(scene: THREE.Object3D) {
      calls.push('compile');
      programs.push(program); // a NEW program: the preparation fences and waits for page-wide drain
      const pending = new Set<THREE.Material>();
      scene.traverse(object => { const material = (object as THREE.Mesh).material; if (material) pending.add(material as THREE.Material); });
      return pending;
    },
    render() { calls.push('render'); }
  } as unknown as THREE.WebGLRenderer;
}

test('The one-time bake program preparation waits for its own gate, never for a stripe (frame) permit', async () => {
  const waitFor = async (condition: () => boolean) => {
    for (let i = 0; i < 200 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 0));
  };
  // A live view: no frame permit yet (the scene is still preparing), but
  // compile submissions are drained. The program compiles; nothing is drawn.
  const calls: string[] = [];
  const kit = new GasGpuPrototype(fakeRenderer(calls));
  const abort = new AbortController();
  const bake = kit.bake(legacyGasSpec('rose', 0), 512, 256, abort.signal, () => false, () => true);
  await waitFor(() => calls.includes('compile'));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(calls, ['compile'], 'prepared without a frame permit, and no stripe drawn');
  abort.abort();
  await assert.rejects(bake, { name: 'AbortError' });
  await kit.dispose();

  // Callers that pass only the stripe gate (the native fixture) keep the
  // original order: nothing, not even preparation, before that gate opens.
  const strict: string[] = [];
  const legacy = new GasGpuPrototype(fakeRenderer(strict));
  const stop = new AbortController();
  const waiting = legacy.bake(legacyGasSpec('rose', 0), 512, 256, stop.signal, () => false);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(strict, []);
  stop.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  await legacy.dispose();

  // Once prepared, the stripe gate alone decides; stripes then draw.
  const open: string[] = [];
  const ready = new GasGpuPrototype(fakeRenderer(open));
  const map = await ready.bake(legacyGasSpec('rose', 0), 512, 256, undefined, () => true, () => true);
  assert.deepEqual(open, ['compile', 'render', 'render']);
  map.dispose();
  await ready.dispose();
});

test('Uploads are held only while the compile submission is processed; an abort ends the wait', async () => {
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 400 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(condition());
  };
  // The compile submission is still in the GPU process: uploads stay held.
  const control = { ready: false, signalled: false };
  const calls: string[] = [];
  const kit = new GasGpuPrototype(fakeRenderer(calls, control));
  const abort = new AbortController();
  const bake = kit.bake(legacyGasSpec('rose', 0), 512, 256, abort.signal, () => false, () => true);
  await until(() => calls.includes('compile'));
  assert.equal(gasGpuSubmissionPending(), true, 'held while the submission is unprocessed');
  // Submission processed (fence signalled), link still running off the main thread:
  // uploads (and so a new scene's first draw) are no longer held by the bake.
  control.signalled = true;
  await until(() => !gasGpuSubmissionPending());
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(calls, ['compile']);
  // An abort (scene replaced, Low) ends the wait while the program still links.
  const started = performance.now();
  abort.abort();
  await assert.rejects(bake, { name: 'AbortError' });
  assert.ok(performance.now() - started < 500, 'abort settles promptly');
  await kit.dispose();
});

/** The fake context's sticky error flags: `pending` is read and cleared by
 * getError; `onDraw` adds what a draw call raises. */
function errorRenderer(pending: number[], onDraw: number[] = []) {
  const renderer = fakeRenderer([]);
  const gl = renderer.getContext();
  let reads = 0;
  gl.getError = () => { reads++; return pending.shift() ?? 0; };
  renderer.render = () => { pending.push(...onDraw.splice(0)); };
  return { renderer, reads: () => reads };
}

test('a GL error left by earlier drawing is logged and cleared, not blamed on the bake', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const pending = [1281, 1282];
  const kit = new GasGpuPrototype(errorRenderer(pending).renderer);
  let cpuCalls = 0;
  const result = await gasGpuOrCpu(() => kit.bake(legacyGasSpec('rose', 0), 512, 256), async () => ++cpuCalls);
  assert.equal(result.backend, 'gpu');
  assert.equal(cpuCalls, 0);
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [[GAS_GPU_PRIOR_ERROR_LABEL + ': 1281, 1282']]);
  if (result.backend === 'gpu') result.map.dispose();
  await kit.dispose();
});

test('a GL error raised while the bake draws still disables the GPU bake', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  for (const stale of [[], [1282]]) {
    const kit = new GasGpuPrototype(errorRenderer([...stale], [1281]).renderer);
    const result = await gasGpuOrCpu(() => kit.bake(legacyGasSpec('rose', 0), 512, 256), async () => 'cpu');
    assert.equal(result.backend, 'cpu');
    assert.match(result.backend === 'cpu' ? result.reason : '', /GPU gas GL validation: .*GL error 1281/);
    await kit.dispose();
  }
  assert.equal(warn.mock.callCount(), 1, 'only the stale error is reported as earlier');
});

test('clearing earlier GL errors is bounded even if the context never stops reporting one', async t => {
  t.mock.method(console, 'warn', () => {});
  const context = errorRenderer(Array<number>(100).fill(1281));
  const kit = new GasGpuPrototype(context.renderer);
  await assert.rejects(kit.bake(legacyGasSpec('rose', 0), 512, 256), /GL error 1281/);
  assert.equal(context.reads(), GAS_GPU_PRIOR_ERROR_READS + 1);
  await kit.dispose();
});
