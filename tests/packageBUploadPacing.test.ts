import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  UPLOAD_BUDGET_BYTES, loadDecodedTexture, textureUploadBytes, uploadPacingStats, uploadTexturesWithinBudget, uploadsDrained
} from '../src/rendering/uploadBudget.ts';

// Package B-R Checkpoint 2: texture uploads paced by GPU-process drain (fence) and bytes.

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** WebGL2 fence stand-in: a fence signals only when `drain()` is called (the GPU process caught up). */
function fakeGl() {
  const fences = new Set<object>();
  const state = { lost: false, flushes: 0, created: 0, invalid: false };
  const gl = {
    SYNC_GPU_COMMANDS_COMPLETE: 0x9117, SYNC_STATUS: 0x9114, SIGNALED: 0x9119, UNSIGNALED: 0x9118,
    fenceSync() { const f = { signalled: false }; fences.add(f); state.created++; return f; },
    getSyncParameter(f: { signalled: boolean }) { return state.invalid ? null : f.signalled ? 0x9119 : 0x9118; },
    deleteSync(f: object) { fences.delete(f); },
    flush() { state.flushes++; },
    isContextLost: () => state.lost
  };
  return { gl, state, drain: () => { for (const f of fences) (f as { signalled: boolean }).signalled = true; }, outstanding: () => fences.size };
}
function pacedRenderer() {
  const props = new Map<object, { __version?: number }>();
  const uploads: THREE.Texture[] = [];
  const fake = fakeGl();
  const renderer = {
    getContext: () => fake.gl,
    properties: { get: (o: object) => { let p = props.get(o); if (!p) { p = {}; props.set(o, p); } return p; } },
    initTexture(texture: THREE.Texture) { props.get(texture)!.__version = texture.version; uploads.push(texture); }
  } as unknown as THREE.WebGLRenderer;
  return { renderer, uploads, ...fake };
}
const map = (width: number, height: number) => {
  const t = new THREE.DataTexture(new Uint8Array(width * height * 4), width, height); t.needsUpdate = true; return t;
};
function sceneWith(textures: THREE.Texture[]) {
  const scene = new THREE.Scene();
  for (const texture of textures) scene.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ map: texture })));
  return scene;
}

test('a batch is submitted only after the previous batch drained in the GPU process', () => {
  const { renderer, uploads, drain, state } = pacedRenderer();
  const scene = sceneWith([map(2048, 1024), map(2048, 1024), map(2048, 1024)]); // one 2K terrestrial set, 24 MiB
  assert.equal(uploadTexturesWithinBudget(renderer, scene), false);
  assert.equal(uploads.length, 1, 'one 8 MiB map per batch (fits a drained transfer buffer)');
  assert.equal(state.flushes, 1, 'the batch and its fence are submitted');
  const deferred = uploadPacingStats.deferred;
  assert.equal(uploadsDrained(renderer), false);
  assert.equal(uploadTexturesWithinBudget(renderer, scene), false, 'GPU process still busy: defer, never block');
  assert.equal(uploads.length, 1);
  assert.equal(uploadPacingStats.deferred, deferred + 1);
  drain();
  assert.equal(uploadTexturesWithinBudget(renderer, scene), false);
  assert.equal(uploads.length, 2);
  drain();
  assert.equal(uploadTexturesWithinBudget(renderer, scene), true, 'last map submitted: safe to draw');
  assert.equal(uploads.length, 3);
  assert.equal(uploadTexturesWithinBudget(renderer, scene), true, 'nothing pending: no fence is needed to draw');
});

test('small textures share a batch up to the byte budget; a single texture always progresses', () => {
  const { renderer, uploads, drain } = pacedRenderer();
  const small = Array.from({ length: 10 }, () => map(512, 512)); // 1 MiB each
  const scene = sceneWith(small);
  uploadTexturesWithinBudget(renderer, scene, 1000);
  assert.equal(uploads.length, UPLOAD_BUDGET_BYTES / (512 * 512 * 4), 'eight 1 MiB maps fill one 8 MiB batch');
  drain();
  assert.equal(uploadTexturesWithinBudget(renderer, scene, 1000), true);
  assert.equal(uploads.length, 10);
  const huge = pacedRenderer(); // larger than the budget: still uploaded alone
  assert.equal(uploadTexturesWithinBudget(huge.renderer, sceneWith([map(4096, 1024)]), 1000), true);
  assert.equal(textureUploadBytes(map(4096, 1024)), 16 * 1024 * 1024);
});

test('context loss and invalid sync objects never strand uploads', () => {
  const a = pacedRenderer();
  const scene = sceneWith([map(2048, 1024), map(2048, 1024)]);
  uploadTexturesWithinBudget(a.renderer, scene);
  a.state.lost = true;
  assert.equal(uploadsDrained(a.renderer), true, 'a lost context has nothing to wait for (the renderer is replaced)');
  const b = pacedRenderer();
  uploadTexturesWithinBudget(b.renderer, scene);
  b.state.invalid = true; // getSyncParameter -> null
  assert.equal(uploadsDrained(b.renderer), true);
  assert.equal(b.outstanding(), 0, 'the stale fence is deleted');
  // Renderers without fences (test doubles, WebGL1) keep the time/byte budget only.
  const plain = { properties: { get: () => ({}) }, initTexture() {} } as unknown as THREE.WebGLRenderer;
  assert.equal(uploadTexturesWithinBudget(plain, sceneWith([map(4, 4)])), true);
});

test('authored images are decoded before their texture is marked for upload', async () => {
  const original = THREE.ImageLoader.prototype.load;
  let resolveDecode!: () => void;
  const image = { width: 2048, height: 1024, decode: () => new Promise<void>(r => { resolveDecode = r; }) };
  THREE.ImageLoader.prototype.load = function (_url: string, onLoad?: (i: HTMLImageElement) => void) {
    queueMicrotask(() => onLoad?.(image as unknown as HTMLImageElement));
    return image as unknown as HTMLImageElement;
  };
  try {
    let loaded = 0;
    const texture = loadDecodedTexture('/textures/m3-preview/x_2k_albedo.png', () => { loaded++; });
    await new Promise(r => setTimeout(r, 5));
    assert.equal(texture.version, 0, 'image fetched but still decoding: not pending upload');
    assert.equal(loaded, 0);
    resolveDecode();
    await new Promise(r => setTimeout(r, 5));
    assert.equal(texture.image, image);
    assert.equal(texture.version, 1, 'marked for upload after decode');
    assert.equal(loaded, 1);
  } finally { THREE.ImageLoader.prototype.load = original; }
});

test('both viewers use the paced uploads and pre-decoded authored maps; the orrery uploads between draws', () => {
  const orrery = read('../src/rendering/OrreryScene.tsx'), preview = read('../src/rendering/BodyPreview3D.tsx');
  for (const source of [orrery, preview]) {
    assert.doesNotMatch(source, /TextureLoader/, 'no load-then-decode-at-upload path');
    assert.match(source, /loadDecodedTexture\(/);
  }
  assert.match(orrery, /if \(wantsDraw && \(drawDue \|\| uploadsPending\)\) uploadsPending = !uploadTexturesWithinBudget\(renderer, scene\);/);
  assert.match(orrery, /if \(drawDue && !uploadsPending\) \{/);
  assert.match(orrery, /gpuReady: \(\) => uploadsDrained\(renderer\)/);
  const budget = read('../src/rendering/uploadBudget.ts');
  assert.doesNotMatch(budget, /clientWaitSync|\.finish\(\)|while \(!/, 'no synchronous waits, forced completion or busy polling');
});

test('preparation resolves only after every compile submission on the page left the GPU process', async () => {
  const { prepareSceneAsync, compileSubmissionsDrained, preparationStats } = await import('../src/rendering/scenePreparation.ts');
  const material = new THREE.MeshBasicMaterial(), other = new THREE.MeshBasicMaterial();
  const ready = { current: false };
  const make = (target: THREE.Material, fake: ReturnType<typeof fakeGl>) => ({
    getContext: () => fake.gl,
    compile: () => new Set([target]),
    properties: { get: () => ({ currentProgram: { isReady: () => ready.current } }) }
  }) as unknown as THREE.WebGLRenderer;
  const orreryGpu = fakeGl(), inspectorGpu = fakeGl();
  // The orrery submits its compile first; the inspector prepares while it is still in the GPU process.
  const orrery = prepareSceneAsync(make(material, orreryGpu), new THREE.Scene(), new THREE.PerspectiveCamera(), () => false);
  let inspectorDone = false;
  const inspector = prepareSceneAsync(make(other, inspectorGpu), new THREE.Scene(), new THREE.PerspectiveCamera(), () => false).then(() => { inspectorDone = true; });
  assert.equal(orreryGpu.state.created + inspectorGpu.state.created, 2, 'one fence per compile submission');
  ready.current = true; // programs report COMPLETION_STATUS
  await new Promise(r => setTimeout(r, 40));
  inspectorGpu.drain(); // the inspector's own submission is processed...
  await new Promise(r => setTimeout(r, 40));
  assert.equal(inspectorDone, false, '...but the orrery submission still blocks the GPU main thread: no first-use queries yet');
  assert.equal(compileSubmissionsDrained(), false);
  orreryGpu.drain();
  await Promise.all([orrery, inspector]);
  assert.equal(compileSubmissionsDrained(), true);
  assert.ok(preparationStats.waitedForOthers >= 1);
  // A lost context never strands a preparation.
  const lostGpu = fakeGl();
  const pendingLost = prepareSceneAsync(make(material, lostGpu), new THREE.Scene(), new THREE.PerspectiveCamera(), () => false);
  lostGpu.state.lost = true;
  await pendingLost;
  assert.equal(compileSubmissionsDrained(), true);
});

test('scene construction issues no synchronous GL parameter query (queried once per renderer)', () => {
  const orrery = read('../src/rendering/OrreryScene.tsx');
  assert.equal((orrery.match(/\.getParameter\(/g) ?? []).length, 1, 'only inside maxPointSizeOf');
  assert.match(orrery, /function maxPointSizeOf\(renderer: THREE\.WebGLRenderer\): number \{\s*let limit = pointSizeLimits\.get\(renderer\);\s*if \(limit === undefined\) \{/);
  assert.match(orrery, /const maxPointSize = maxPointSizeOf\(renderer\);/);
  assert.match(orrery, /retirement: createRetirement\(renderer\) \};\s*maxPointSizeOf\(renderer\);/);
  // Production rendering modules do not query GL state synchronously (renderDiagnostics is DEV-only).
  for (const file of ['BodyPreview3D.tsx', 'galacticSky.ts', 'sceneSky.ts', 'blackHoleLens.ts', 'uploadBudget.ts']) {
    assert.doesNotMatch(read('../src/rendering/' + file), /\.getParameter\(/, file);
  }
});

test('a preparation that creates no program does not wait for other submissions; a new program does', async () => {
  const { prepareSceneAsync, compileSubmissionsDrained, preparationStats } = await import('../src/rendering/scenePreparation.ts');
  const busy = fakeGl(), mine = fakeGl();
  const programs: object[] = [];
  const renderer = (gl: ReturnType<typeof fakeGl>, creates: boolean) => ({
    getContext: () => gl.gl, info: { programs },
    compile: () => { if (creates) programs.push({}); return new Set([new THREE.MeshBasicMaterial()]); },
    properties: { get: () => ({ currentProgram: { isReady: () => true } }) }
  }) as unknown as THREE.WebGLRenderer;
  // Another context's compile submission is still in the GPU process.
  void prepareSceneAsync(renderer(busy, true), new THREE.Scene(), new THREE.PerspectiveCamera(), () => false);
  assert.equal(compileSubmissionsDrained(), false);
  const cached = preparationStats.cachedOnly;
  const t = performance.now();
  await prepareSceneAsync(renderer(mine, false), new THREE.Scene(), new THREE.PerspectiveCamera(), () => false);
  assert.ok(performance.now() - t < 100, 'existing programs: no first-use queries, no wait');
  assert.equal(preparationStats.cachedOnly, cached + 1);
  assert.equal(mine.state.created, 0, 'no fence for a compile that created nothing');
  let done = false;
  const fresh = prepareSceneAsync(renderer(mine, true), new THREE.Scene(), new THREE.PerspectiveCamera(), () => false).then(() => { done = true; });
  await new Promise(r => setTimeout(r, 40));
  assert.equal(done, false, 'a new program waits for the busy submission');
  busy.drain(); mine.drain();
  await fresh;
});

// Package B-R review (BR-F01): one compilation-aware retirement lifecycle for both viewers.

/** A renderer whose programs link until told otherwise; `compile` submits one new program per call. */
function linkingRenderer() {
  const gpu = fakeGl();
  const programs: Array<{ linked: boolean; program?: unknown; isReady(): boolean }> = [];
  const info = { programs: [] as object[] };
  const renderer = {
    getContext: () => gpu.gl, info,
    compile: () => {
      const program = { linked: false, program: {}, isReady() { return this.linked; } };
      programs.push(program); info.programs.push(program);
      const material = new THREE.MeshBasicMaterial();
      (material as unknown as { __program: unknown }).__program = program;
      return new Set([material]);
    },
    properties: { get: (material: { __program?: unknown }) => ({ currentProgram: material.__program }) }
  } as unknown as THREE.WebGLRenderer;
  return { renderer, gpu, programs, link: (i: number) => { programs[i].linked = true; } };
}
const waitMs = (ms: number) => new Promise(r => setTimeout(r, ms));
/** Submit one preparation (one new program) and cancel it at once, as a rapidly superseded scene does.
 * The fence of the submission is drained (the GPU process processed it); the program keeps linking. */
async function supersededPreparation(bundle: ReturnType<typeof linkingRenderer>) {
  const { prepareSceneAsync } = await import('../src/rendering/scenePreparation.ts');
  await prepareSceneAsync(bundle.renderer, new THREE.Scene(), new THREE.PerspectiveCamera(), () => true);
  bundle.gpu.drain();
}

test('retirement: rapid supersession and overflow never delete a program mid-link; each release runs once', async () => {
  const { createRetirement, RETAINED_SCENES, retirementStats } = await import('../src/rendering/scenePreparation.ts');
  const bundle = linkingRenderer(); const { renderer, link } = bundle;
  const retirement = createRetirement(renderer);
  const released: number[] = [];
  // Scene 0 starts compiling (program 0 linking) and is replaced before it finishes; so are scenes 1-4.
  await supersededPreparation(bundle);
  for (let scene = 0; scene < 5; scene++) retirement.retire(() => released.push(scene));
  assert.equal(retirement.pending().retained, RETAINED_SCENES, 'at most two retired scenes are kept');
  assert.equal(retirement.pending().deferred, 3, 'the overflow is deferred, not disposed');
  await waitMs(60);
  assert.deepEqual(released, [], 'nothing is released while program 0 is still linking');
  link(0);
  await waitMs(60);
  assert.deepEqual(released, [0, 1, 2], 'overflowed scenes released once the link finished, oldest first');
  retirement.releaseRetained(); // the current scene is ready; nothing is compiling now
  assert.deepEqual(released, [0, 1, 2, 3, 4], 'kept scenes released at once when nothing links');
  retirement.releaseRetained();
  await waitMs(40);
  assert.deepEqual(released, [0, 1, 2, 3, 4], 'exactly once');
  assert.ok(retirementStats.peakDeferred >= 3);
});

test('retirement: an entry waits only for programs linking when it was deferred, not for later compiles', async () => {
  const { createRetirement } = await import('../src/rendering/scenePreparation.ts');
  const bundle = linkingRenderer(); const { renderer, link } = bundle;
  const retirement = createRetirement(renderer);
  let released = 0;
  await supersededPreparation(bundle); // program 0
  retirement.retire(() => released++);
  retirement.releaseRetained(); // deferred: waits for program 0
  await supersededPreparation(bundle); // program 1 starts afterwards
  link(0);
  await waitMs(60);
  assert.equal(released, 1, 'released although program 1 still links (bounded, no starvation)');
});

test('retirement: the two-second cap releases an entry whose program never reports completion', async () => {
  const { createRetirement, SUBMISSION_WAIT_CAP_MS, retirementStats } = await import('../src/rendering/scenePreparation.ts');
  const bundle = linkingRenderer(); const { renderer } = bundle;
  const retirement = createRetirement(renderer);
  let released = 0;
  await supersededPreparation(bundle);
  retirement.retire(() => released++);
  retirement.releaseRetained();
  const capped = retirementStats.capped;
  await waitMs(SUBMISSION_WAIT_CAP_MS - 300);
  assert.equal(released, 0);
  await waitMs(500);
  assert.equal(released, 1, 'bounded: released at the cap');
  assert.equal(retirementStats.capped, capped + 1, 'counted (the documented consequence of the cap)');
});

test('retirement: a program Three already destroyed counts as settled (never queried after deletion)', async () => {
  const { createRetirement } = await import('../src/rendering/scenePreparation.ts');
  const bundle = linkingRenderer(); const { renderer, programs } = bundle;
  const retirement = createRetirement(renderer);
  await supersededPreparation(bundle);
  programs[0].isReady = () => { throw new Error('queried a deleted program'); };
  programs[0].program = undefined; // WebGLProgram.destroy()
  let released = 0;
  retirement.retire(() => released++);
  retirement.releaseRetained();
  assert.equal(released, 1);
});

test('retirement: teardown with a live context settles pending releases once, then the context; after context loss at once', async () => {
  const { createRetirement, prepareSceneAsync, compileSubmissionsDrained } = await import('../src/rendering/scenePreparation.ts');
  {
    const bundle = linkingRenderer(); const { renderer, link } = bundle;
    const retirement = createRetirement(renderer);
    const order: string[] = [];
    await supersededPreparation(bundle);
    retirement.retire(() => order.push('scene A'));
    retirement.retire(() => order.push('scene B'));
    retirement.teardown(() => order.push('context released'));
    retirement.teardown(() => order.push('second teardown'));
    retirement.retire(() => order.push('late scene')); // a cleanup racing the teardown
    await waitMs(60);
    assert.deepEqual(order, [], 'no deletion while a program links, even at teardown');
    link(0);
    await waitMs(60);
    assert.deepEqual(order, ['scene A', 'scene B', 'late scene', 'context released'], 'every release exactly once, then the context');
    const log: string[] = order;
    retirement.retire(() => log.push('after teardown'));
    assert.equal(log.at(-1), 'after teardown', 'after teardown a release runs at once');
  }
  {
    const bundle = linkingRenderer(); const { renderer, gpu } = bundle;
    const retirement = createRetirement(renderer);
    const order: string[] = [];
    // A real compile submission (fence) of this renderer is still outstanding.
    void prepareSceneAsync(renderer, new THREE.Scene(), new THREE.PerspectiveCamera(), () => gpu.state.lost);
    assert.equal(compileSubmissionsDrained(), false);
    retirement.retire(() => order.push('scene'));
    gpu.state.lost = true; // context loss
    retirement.teardown(() => order.push('context released'));
    assert.deepEqual(order, ['scene', 'context released'], 'context lost: deletions cannot block, settled at once');
    assert.equal(compileSubmissionsDrained(), true, 'its fences are dropped');
  }
});

test('retirement: context loss while releases are deferred settles them on the next poll', async () => {
  const { createRetirement } = await import('../src/rendering/scenePreparation.ts');
  const bundle = linkingRenderer(); const { renderer, gpu } = bundle;
  const retirement = createRetirement(renderer);
  let released = 0;
  await supersededPreparation(bundle);
  retirement.retire(() => released++);
  retirement.releaseRetained();
  gpu.state.lost = true;
  await waitMs(40);
  assert.equal(released, 1);
});

test('both viewers retire every replaced scene through the shared lifecycle (no direct disposer call)', () => {
  const orrery = read('../src/rendering/OrreryScene.tsx'), preview = read('../src/rendering/BodyPreview3D.tsx');
  for (const [name, source] of [['orrery', orrery], ['inspector', preview]] as const) {
    assert.doesNotMatch(source, /retired\.shift\(\)|retired\.splice\(0\)|for \(const retire of/, name + ': no retirement path bypasses createRetirement');
    assert.match(source, /retirement: createRetirement\(renderer\)/, name);
    assert.match(source, /surface\.retirement\.retire\(retire\)/, name + ': scene cleanup');
    assert.match(source, /surface\.retirement\.releaseRetained\(\)/, name + ': next scene ready');
    assert.match(source, /surface\.retirement\.teardown\(\(\) => \{/, name + ': surface release');
  }
  assert.doesNotMatch(read('../src/rendering/scenePreparation.ts'), /clientWaitSync|\.finish\(\)|\bwhile \(!/, 'no synchronous waits or busy polling');
});
