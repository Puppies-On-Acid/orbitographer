import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { ALL_M3_PREVIEW_VARIANTS, reviewMaterialPaths } from '../src/domain/m3Preview.ts';
import { configureDecodedBaseHardware, observeDecodedBaseRenderer, observedRendererCapacity } from '../src/rendering/terrestrialTextureCache.ts';
import {
  UPLOAD_BUDGET_BYTES, authoredEvictionPolicy, authoredIdleBudget, authoredMipPayload, collectResidencyReferences, createAuthoredEvictionProbe, createAuthoredIdleCache, createAuthoredUploadAudit, loadDecodedTexture, textureUploadBytes, uploadPacingStats, uploadTexturesWithinBudget, uploadsDrained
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
  assert.match(orrery, /gpuReady: \(\) => !gasGpuSubmissionPending\(\) && uploadsDrained\(renderer\)/);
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
  let listReleases = 0;
  Object.assign(renderer, { renderLists: { dispose: () => listReleases++ } });
  const retirement = createRetirement(renderer);
  const released: number[] = [];
  // Scene 0 starts compiling (program 0 linking) and is replaced before it finishes; so are scenes 1-4.
  await supersededPreparation(bundle);
  for (let scene = 0; scene < 5; scene++) retirement.retire(() => released.push(scene));
  assert.equal(retirement.pending().retained, RETAINED_SCENES, 'at most two retired scenes are kept');
  assert.equal(retirement.pending().deferred, 3, 'the overflow is deferred, not disposed');
  await waitMs(60);
  assert.deepEqual(released, [], 'nothing is released while program 0 is still linking');
  assert.equal(listReleases, 0);
  link(0);
  await waitMs(60);
  assert.deepEqual(released, [0, 1, 2], 'overflowed scenes released once the link finished, oldest first');
  retirement.releaseRetained(); // the current scene is ready; nothing is compiling now
  assert.deepEqual(released, [0, 1, 2, 3, 4], 'kept scenes released at once when nothing links');
  retirement.releaseRetained();
  await waitMs(40);
  assert.deepEqual(released, [0, 1, 2, 3, 4], 'exactly once');
  assert.equal(listReleases, released.length, 'only actual retirement discards transient CPU render lists');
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


test('Issue #128: authored mip payload estimate accounts for every mip and minimum BC7 block', () => {
  assert.deepEqual(authoredMipPayload(2048, 1024), { rgba8: 11184812, bc7: 2796240 });
  assert.deepEqual(authoredMipPayload(4, 4), { rgba8: 84, bc7: 48 });
  assert.deepEqual(authoredMipPayload(1, 1), { rgba8: 4, bc7: 16 });
  assert.deepEqual(authoredMipPayload(0, 1024), { rgba8: 0, bc7: 0 });
});

test('residency reference audit includes shared slots, explicit and compiled uniform structs, scene textures and hidden meshes', () => {
  const slot = new THREE.Texture(), explicit = new THREE.Texture(), compiled = new THREE.Texture();
  const background = new THREE.Texture(), environment = new THREE.Texture(), stale = new THREE.Texture();
  const unused = new THREE.Texture();
  const standard = new THREE.MeshStandardMaterial({ map: slot, normalMap: slot });
  const cyclic: Record<string, unknown> = { nested: [{ value: explicit }] };
  cyclic.self = cyclic;
  const shader = new THREE.ShaderMaterial({ uniforms: { detail: { value: cyclic } } });
  const scene = new THREE.Scene();
  scene.background = background; scene.environment = environment;
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), [standard, shader]);
  mesh.visible = false;
  scene.add(mesh, new THREE.Mesh(new THREE.BufferGeometry(), standard));
  let reads = 0;
  const refs = collectResidencyReferences(scene, material => {
    reads++;
    return material === standard ? { map: { value: stale }, custom: { value: [{ detail: compiled }] } } : undefined;
  });
  assert.deepEqual(refs.slots, new Set([slot]));
  assert.deepEqual(refs.shader, new Set([explicit]));
  assert.deepEqual(refs.compiled, new Set([stale, compiled]), 'stale built-in bindings conservatively count');
  assert.deepEqual(refs.sceneTextures, new Set([background, environment]));
  assert.equal(reads, 2, 'shared material inspected once');
  for (const set of Object.values(refs)) assert.equal(set.has(unused), false);
});

test('authored eviction waits for replacement draw fence, keeps referenced/fallback and unapproved maps, releases one candidate per step', () => {
  const gpu = fakeGl();
  const props = new Map<object, { __version?: number; __webglTexture?: object; uniforms?: unknown }>();
  const renderer = { getContext: () => gpu.gl, properties: { has: (o: object) => props.has(o), get: (o: object) => props.get(o) } } as unknown as THREE.WebGLRenderer;
  const first = map(4, 4), second = map(4, 4), shared = map(4, 4), compiled = map(4, 4);
  const generated = map(4, 4), fallback = map(4, 4), neverUploaded = map(4, 4);
  const approved = new Set<THREE.Texture>([first, second, shared, compiled, fallback, neverUploaded]);
  const disposed: THREE.Texture[] = [];
  for (const texture of [first, second, shared, compiled, generated, fallback]) {
    props.set(texture, { __version: texture.version, __webglTexture: {} });
    texture.addEventListener('dispose', () => { props.delete(texture); disposed.push(texture); });
  }
  const scene = sceneWith([shared, fallback]);
  const material = new THREE.MeshBasicMaterial();
  scene.add(new THREE.Mesh(new THREE.BufferGeometry(), material));
  props.set(material, { uniforms: { custom: { value: compiled } } });
  const release = createAuthoredEvictionProbe(renderer, scene, true, texture => approved.has(texture));
  const originalImage = first.image;
  release.noteReplacement([first, first, second, shared, compiled, generated, neverUploaded]);
  assert.equal(release.pending(), 5, 'unique approved displaced candidates only');
  release.step();
  assert.deepEqual(disposed, [], 'no draw yet');
  release.afterDraw();
  release.step();
  assert.deepEqual(disposed, [], 'draw submission still pending');
  gpu.drain();
  release.step();
  assert.deepEqual(disposed, [first]);
  assert.equal(first.image, originalImage, 'decoded pixels retained');
  release.step();
  assert.deepEqual(disposed, [first, second]);
  while (release.pending()) release.step();
  assert.deepEqual(disposed, [first, second], 'shared slot, compiled uniform, nonuploaded and nonapproved candidates not released');
  assert.ok(props.has(fallback), 'failed overlay never nominated fallback');
  assert.ok(props.has(generated));
  // A new scene nomination needs a new draw; cancellation must never release.
  release.noteReplacement([shared]);
  release.afterDraw();
  release.cancel();
  gpu.drain(); release.step();
  assert.equal(release.pending(), 0);
  assert.equal(gpu.outstanding(), 0);
  assert.deepEqual(disposed, [first, second]);
});

test('authored eviction fails closed on context loss, missing approval and invalid draw fence', () => {
  const texture = map(4, 4);
  let disposed = 0;
  texture.addEventListener('dispose', () => { disposed++; });
  for (const mode of ['disabled', 'lost', 'invalid'] as const) {
    const gpu = fakeGl(), scene = new THREE.Scene();
    const renderer = { getContext: () => gpu.gl, properties: { has: () => true,
      get: () => ({ __version: texture.version, __webglTexture: {} }) } } as unknown as THREE.WebGLRenderer;
    const release = createAuthoredEvictionProbe(renderer, scene, mode !== 'disabled', () => true);
    release.noteReplacement([texture]);
    release.afterDraw();
    if (mode === 'lost') gpu.state.lost = true;
    if (mode === 'invalid') gpu.state.invalid = true;
    release.step();
    assert.equal(release.pending(), 0);
    assert.equal(disposed, 0, mode);
    release.cancel();
  }
});

test('Issue #150: authored GPU release is default-on, with an explicit DEV-only control override', () => {
  for (const flag of [undefined, '0', '1', 'invalid']) {
    assert.equal(authoredEvictionPolicy(false, flag), true, 'production cannot be disabled by a DEV flag');
    assert.equal(authoredEvictionPolicy(true, flag), flag !== '0');
  }
});

test('Issue #150: a throwing fence poll leaves authored texture intact and clears pending work', () => {
  const texture = map(4, 4), gpu = fakeGl();
  let disposed = 0;
  texture.addEventListener('dispose', () => { disposed++; });
  const gl = { ...gpu.gl, getSyncParameter: () => { throw new Error('test fence failure'); } };
  const renderer = { getContext: () => gl, properties: { has: () => true,
    get: () => ({ __version: texture.version, __webglTexture: {} }) } } as unknown as THREE.WebGLRenderer;
  const release = createAuthoredEvictionProbe(renderer, new THREE.Scene(), true, () => true);
  const warn = console.warn;
  try {
    console.warn = () => {};
    release.noteReplacement([texture]);
    release.afterDraw();
    release.step();
    assert.equal(release.pending(), 0);
    assert.equal(gpu.outstanding(), 0);
    assert.equal(disposed, 0);
    release.cancel();
  } finally { console.warn = warn; }
});

test('Issue #150: default release recognizes approved loaded composites without the DEV probe', () => {
  const original = THREE.ImageLoader.prototype.load;
  const image = { width: 4, height: 4 } as HTMLImageElement;
  THREE.ImageLoader.prototype.load = function (_url: string, onLoad?: (image: HTMLImageElement) => void) {
    onLoad?.(image);
    return image;
  };
  try {
    const url = Object.values(reviewMaterialPaths(ALL_M3_PREVIEW_VARIANTS[0]))[0];
    const approved = loadDecodedTexture(url);
    const other = loadDecodedTexture('/textures/unapproved.png');
    const gpu = fakeGl();
    const props = new Map<object, { __version: number; __webglTexture: object }>();
    const renderer = { getContext: () => gpu.gl, properties: { has: (o: object) => props.has(o), get: (o: object) => props.get(o) } } as unknown as THREE.WebGLRenderer;
    for (const texture of [approved, other]) {
      props.set(texture, { __version: texture.version, __webglTexture: {} });
      texture.addEventListener('dispose', () => { props.delete(texture); });
    }
    const release = createAuthoredEvictionProbe(renderer, new THREE.Scene());
    release.noteReplacement([approved, other]);
    assert.equal(release.pending(), 1);
    release.afterDraw();
    gpu.drain();
    release.step();
    assert.equal(props.has(approved), false);
    assert.equal(props.has(other), true);
    assert.equal(approved.image, image);
    release.cancel();
  } finally { THREE.ImageLoader.prototype.load = original; }
});

test('Issue #150 phase 4: next-draw accounting separates referenced, superseded candidates and pending uploads without idle scans', () => {
  const used = map(4, 4), superseded = map(4, 4), later = map(4, 4);
  const audit = createAuthoredUploadAudit(100);
  const scene = sceneWith([used]);
  scene.children[0].visible = false; // conservative: hidden material counts
  let scans = 0;
  const references = () => { scans++; return collectResidencyReferences(scene, () => undefined); };
  audit.noteUpload(used, 64); audit.noteUpload(superseded, 64);
  assert.equal(audit.sample().awaitingDraw, 2);
  audit.noteDraw(references, 110);
  assert.deepEqual(audit.sample(), { calls: 2, bytes: 128, uniqueUploaded: 2,
    nextDrawReferenced: 1, nextDrawReferencedBytes: 64, nextDrawUnreferenced: 1, nextDrawUnreferencedBytes: 64,
    awaitingDraw: 0, awaitingDrawBytes: 0, repeatedCalls: 0, repeatedBytes: 0, firstDrawMs: 10 });
  audit.noteDraw(references, 120);
  assert.equal(scans, 1, 'do not traverse idle draws');
  audit.noteUpload(used, 64); audit.noteUpload(later, 64);
  assert.equal(audit.sample().repeatedCalls, 1);
  assert.equal(audit.sample().repeatedBytes, 64);
  assert.equal(audit.sample().awaitingDraw, 1);
  scene.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ map: later })));
  audit.noteDraw(references, 130);
  assert.equal(audit.sample().nextDrawReferenced, 2);
  assert.equal(audit.sample().nextDrawUnreferenced, 1);
  assert.equal(audit.sample().firstDrawMs, 10);
  assert.equal(scans, 2);
});

test('Issue #150 phase 6: adaptive idle cache respects nominal capacity tiers and explicit DEV controls', () => {
  const GiB = 2 ** 30, MiB = 2 ** 20;
  const capacity = (ram: number | null, dedicated: number | null) => ({
    ram: ram === null ? null : ram * GiB, dedicated: dedicated === null ? null : dedicated * GiB
  });
  for (const dev of [false, true]) {
    for (const [ram, dedicated, expected] of [
      [null, 16, 0], [16, null, 0], [8, 24, 0], [14.99, 24, 0], [16, 6, 0],
      [16, 7.49, 0], [15, 7.5, 128], [16, 8, 128], [16, 11, 128],
      [16, 11.5, 256], [16, 12, 256], [16, 15, 256],
      [16, 15.5, 321], [16, 16, 321], [128, 23.5, 321]
    ] as const) {
      assert.equal(authoredIdleBudget(dev, true, undefined, capacity(ram, dedicated)), expected * MiB);
    }
    assert.equal(authoredIdleBudget(dev, true, undefined, { ram: NaN, dedicated: 16 * GiB }), 0);
    assert.equal(authoredIdleBudget(dev, true, undefined, { ram: 16 * GiB, dedicated: Infinity }), 0);
    assert.equal(authoredIdleBudget(dev, false, '321', capacity(128, 24)), 0);
  }
  for (const value of ['0', '32', '128', '256', '321', '999', 128]) {
    const expected = typeof value === 'string' && ['128', '256', '321'].includes(value) ? Number(value) * MiB : 0;
    assert.equal(authoredIdleBudget(true, true, value), expected);
    assert.equal(authoredIdleBudget(false, true, value, capacity(16, 8)), 128 * MiB);
  }
});

test('Issue #150 phase 6: late native capacity and exact renderer identity qualify independently', () => {
  let queries = 0;
  const gl = (identity: string) => ({
    getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 37446 }),
    getParameter: () => { queries++; return identity; }
  }) as unknown as WebGL2RenderingContext;
  const nvidia = gl('ANGLE (NVIDIA, NVIDIA GeForce Test (0x1234) Direct3D11 vs_5_0 ps_5_0, D3D11)');
  const intel = gl('ANGLE (Intel, Intel Test (0x5678) Direct3D11 vs_5_0 ps_5_0, D3D11)');
  const unobserved = gl('ANGLE (NVIDIA, NVIDIA GeForce Test (0x1234) Direct3D11 vs_5_0 ps_5_0, D3D11)');
  const GiB = 2 ** 30, MiB = 2 ** 20;
  try {
    configureDecodedBaseHardware(null);
    observeDecodedBaseRenderer('orrery', nvidia);
    observeDecodedBaseRenderer('preview', intel);
    assert.equal(authoredIdleBudget(false, true, undefined, observedRendererCapacity(nvidia)), 0);
    configureDecodedBaseHardware({ installedRamBytes: 16 * GiB, adapters: [
      { vendorId: 0x10de, deviceId: 0x1234, dedicatedVideoBytes: 8 * GiB },
      { vendorId: 0x8086, deviceId: 0x5678, dedicatedVideoBytes: 128 * MiB }
    ] });
    assert.equal(authoredIdleBudget(false, true, undefined, observedRendererCapacity(nvidia)), 128 * MiB);
    assert.equal(authoredIdleBudget(false, true, undefined, observedRendererCapacity(intel)), 0);
    assert.equal(authoredIdleBudget(false, true, undefined, observedRendererCapacity(unobserved)), 0);
    assert.equal(queries, 2, 'capacity lookups must not query GL again');
  } finally {
    configureDecodedBaseHardware(null);
  }
});

test('Issue #150 phase 5: idle cache transfers exclusive ownership and evicts only idle maps within budget', () => {
  const a = map(4, 4), b = map(4, 4), c = map(4, 4);
  const owned = new Map([['a', a], ['b', b], ['c', c]]);
  const disposed = new Map<THREE.Texture, number>();
  for (const t of [a, b, c]) t.addEventListener('dispose', () => disposed.set(t, (disposed.get(t) ?? 0) + 1));
  const cache = createAuthoredIdleCache(20, () => true);
  const admit = (key: string, t: THREE.Texture) => cache.admit(key, t, 10, key, () => owned.get(key) === t && owned.delete(key));
  assert.equal(admit('a', a), true);
  assert.equal(admit('b', b), true);
  assert.equal(owned.has('a'), false);
  assert.equal(cache.take('a', () => 'a', 8), a);
  assert.equal(cache.take('a', () => 'a', 8), null, 'no second live lease');
  assert.equal(cache.sample().idleBytes, 10);
  assert.equal(admit('c', c), true);
  assert.equal(cache.sample().idleBytes, 20);
  const next = new Map([['a', a]]);
  assert.equal(cache.admit('a', a, 10, 'a', () => next.delete('a')), true);
  assert.equal(disposed.get(b), 1);
  assert.equal(disposed.get(a), undefined);
  assert.equal(cache.sample().peakIdleBytes, 20);
  assert.equal(cache.sample().savedUploadBytes, 8);
  // The old scene no longer owns any transferred texture.
  for (const t of owned.values()) t.dispose();
  assert.equal(disposed.get(a), undefined);
  cache.clear(); cache.clear();
  assert.equal(cache.sample().idleBytes, 0);
  assert.equal(disposed.get(a), 1);
  assert.equal(disposed.get(c), 1);
  assert.equal(cache.sample().evictions, 1);
});

test('Issue #150 phase 5: invalid allocations, incompatible signatures, duplicate keys and oversize admissions fail closed', () => {
  const a = map(4, 4), b = map(4, 4);
  let current = true, transfers = 0, disposed = 0;
  a.addEventListener('dispose', () => { disposed++; });
  const cache = createAuthoredIdleCache(10, () => current);
  const transfer = () => { transfers++; return true; };
  assert.equal(cache.admit('a', a, 11, 'canonical', transfer), false);
  assert.equal(cache.admit('a', a, 10, 'canonical', () => false), false);
  assert.equal(cache.admit('a', a, 10, 'canonical', transfer), true);
  assert.equal(cache.admit('a', b, 10, 'canonical', transfer), false);
  assert.equal(transfers, 1);
  assert.equal(cache.take('a', () => 'different', 8), null);
  assert.equal(disposed, 1);
  assert.equal(cache.admit('a', a, 10, 'canonical', transfer), true);
  current = false;
  assert.equal(cache.take('a', () => 'canonical', 8), null);
  assert.equal(disposed, 2);
  assert.equal(cache.admit('b', b, 10, 'canonical', transfer), false);
  assert.equal(cache.sample().idleBytes, 0);
  assert.equal(cache.sample().invalid, 2);
  assert.equal(cache.sample().hits, 0);
});

test('Issue #150 phase 5: exclusive transfer is offered only after the replacement draw fence and reference veto', () => {
  const free = map(4, 4), fallback = map(4, 4), gpu = fakeGl();
  const renderer = { getContext: () => gpu.gl, properties: { has: () => true,
    get: (o: object) => ({ __version: (o as THREE.Texture).version, __webglTexture: {} }) } } as unknown as THREE.WebGLRenderer;
  const scene = sceneWith([fallback]);
  const transfers: THREE.Texture[] = [];
  const release = createAuthoredEvictionProbe(renderer, scene, true, () => true, t => { transfers.push(t); return true; });
  release.noteReplacement([free, fallback]);
  release.step(); assert.deepEqual(transfers, []);
  release.afterDraw(); release.step(); assert.deepEqual(transfers, []);
  gpu.drain(); release.step(); release.step();
  assert.deepEqual(transfers, [free]);
  assert.equal(release.pending(), 0);
  release.cancel();
});

test('Issue #150 phase 5: orrery idle ownership is cleared on Low and renderer loss/teardown, inspector does not borrow', () => {
  const orrery = read('../src/rendering/OrreryScene.tsx'), preview = read('../src/rendering/BodyPreview3D.tsx');
  assert.match(orrery, /if \(plan\.minimal\) clearIdleAuthoredTextures\(renderer\);/);
  assert.match(orrery, /clearIdleAuthoredTextures\(renderer, true\);\s*releaseGalacticSkyKit/);
  assert.match(orrery, /clearIdleAuthoredTextures\(renderer, true\);\s*console\.warn\('Orbitographer: WebGL orrery context lost/);
  assert.match(orrery, /textures\.set\(path, reused\)/);
  assert.doesNotMatch(preview, /takeIdleAuthoredTexture|retainIdleAuthoredTexture/);
});
