import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { pendingTextureUploads, uploadTexturesWithinBudget } from '../src/rendering/uploadBudget.ts';
import { ECLIPSE_FRAGMENT_LIBRARY, createEclipseUniforms, writeEclipseUniforms } from '../src/rendering/eclipseShader.ts';

/** Minimal renderer stand-in: Three's per-texture uploaded version and initTexture. */
function fakeRenderer(costMs = 0) {
  const props = new Map<object, { __version?: number }>();
  const uploads: THREE.Texture[] = [];
  return {
    uploads,
    properties: { get: (o: object) => { let p = props.get(o); if (!p) { p = {}; props.set(o, p); } return p; } },
    initTexture(texture: THREE.Texture) {
      const until = performance.now() + costMs; while (performance.now() < until) { /* simulated upload */ }
      props.get(texture)!.__version = texture.version; uploads.push(texture);
    }
  } as unknown as THREE.WebGLRenderer & { uploads: THREE.Texture[] };
}
function sceneWith(textures: THREE.Texture[]) {
  const scene = new THREE.Scene();
  for (const map of textures) scene.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ map })));
  return scene;
}
const data = () => { const t = new THREE.DataTexture(new Uint8Array(4), 1, 1); t.needsUpdate = true; return t; };

test('upload budget: only changed textures, at least one per frame, budget respected, then done', () => {
  const textures = Array.from({ length: 6 }, data);
  const notReady = new THREE.Texture(); // version 0: no data yet, never uploaded
  const scene = sceneWith([...textures, notReady]);
  const renderer = fakeRenderer(6);
  assert.equal(pendingTextureUploads(renderer, scene).length, 6);
  assert.equal(uploadTexturesWithinBudget(renderer, scene, 10), false, 'six 6 ms uploads exceed a 10 ms frame budget');
  assert.ok(renderer.uploads.length >= 1 && renderer.uploads.length <= 2);
  let frames = 1;
  while (!uploadTexturesWithinBudget(renderer, scene, 10)) frames++;
  assert.equal(renderer.uploads.length, 6);
  assert.ok(frames >= 2, 'spread over several frames (two 6 ms uploads per 10 ms budget)');
  assert.equal(uploadTexturesWithinBudget(renderer, scene, 10), true, 'nothing left: draw immediately');
  textures[2].needsUpdate = true; // new data (e.g. a bake arrived)
  assert.deepEqual(pendingTextureUploads(renderer, scene), [textures[2]]);
  // A single upload slower than the budget still progresses.
  const slow = fakeRenderer(25), one = sceneWith([data()]);
  assert.equal(uploadTexturesWithinBudget(slow, one, 5), true);
});

test('upload budget also covers textures added inside onBeforeCompile, never stale built-in uniforms', () => {
  const patched = data(), stale = data(), current = data();
  const material = new THREE.MeshStandardMaterial({ map: current });
  const scene = new THREE.Scene(); scene.add(new THREE.Mesh(new THREE.BufferGeometry(), material));
  const renderer = fakeRenderer();
  // What Three stores after compiling a patched program: its own uniforms
  // (map refreshed only during render, so possibly stale) plus custom ones.
  (renderer.properties.get(material) as Record<string, unknown>).uniforms = { map: { value: stale }, photosphere: { value: patched } };
  const pending = pendingTextureUploads(renderer, scene);
  assert.ok(pending.includes(patched), 'custom patched uniform texture is budgeted');
  assert.ok(pending.includes(current), 'material map is budgeted');
  assert.ok(!pending.includes(stale), 'stale built-in uniform value is ignored');
});

test('eclipse GLSL: uniform-bounded outer loops (no D3D11 unroll), constant inner loops; count written from geometry', () => {
  // Outer light loop and occluder collection: uniform bounds (no 8x8x48 unroll).
  assert.match(ECLIPSE_FRAGMENT_LIBRARY, /for \( int k = 0; k < eclipseOccluderCount; k \+\+ \)/);
  assert.doesNotMatch(ECLIPSE_FRAGMENT_LIBRARY, /for \( int i = 0; i < PHYSICAL_LIGHT_MAX; i \+\+ \) \{?\s*eclipseVis\[ i \] = i < physicalLightCount/);
  // Sample loop and inner occluder loops: constant bounds (runtime parity).
  assert.match(ECLIPSE_FRAGMENT_LIBRARY, /for \( int k = 0; k < ECLIPSE_SAMPLES; k \+\+ \)/);
  assert.equal((ECLIPSE_FRAGMENT_LIBRARY.match(/for \( int j = 0; j < ECLIPSE_MAX; j \+\+ \) \{\s*if \( j >= n \) break;/g) ?? []).length, 2);
  assert.match(ECLIPSE_FRAGMENT_LIBRARY, /for \( int i = 0; i < physicalLightCount; i \+\+ \) eclipseVis\[ i \] = eclipseVisible\( i, pView \);/);
  const u = createEclipseUniforms();
  writeEclipseUniforms(u, { version: 'eclipse-1', receiverId: 1, receiverRadiusM: 1, sources: [{ id: 2, x: 1e4, y: 0, z: 0, radius: 50 }],
    occluders: [{ id: 3, x: 30, y: 0, z: 0, radius: 1 }, { id: 4, x: 40, y: 1, z: 0, radius: 1 }], masks: [3], dropped: 0 }, null, 1);
  assert.equal(u.eclipseOccluderCount.value, 2);
  writeEclipseUniforms(u, null, null, 1);
  assert.equal(u.eclipseOccluderCount.value, 0, 'no geometry: zero-iteration loops');
});

test('prepareSceneAsync waits for parallel compiles, tolerates disposed materials and cancellation', async () => {
  const { prepareSceneAsync } = await import('../src/rendering/scenePreparation.ts');
  const a = new THREE.MeshBasicMaterial(), b = new THREE.MeshBasicMaterial(), c = new THREE.MeshBasicMaterial();
  let readyAfter = 3;
  const props = new Map<object, { currentProgram?: { isReady(): boolean } }>([
    [a, { currentProgram: { isReady: () => --readyAfter <= 0 } }],
    [b, { currentProgram: { isReady: () => true } }],
    [c, {}] // disposed meanwhile: no program -> never blocks or throws
  ]);
  const renderer = { compile: () => new Set([a, b, c]), properties: { get: (m: object) => props.get(m) ?? {} } } as unknown as THREE.WebGLRenderer;
  const start = performance.now();
  await prepareSceneAsync(renderer, new THREE.Scene(), new THREE.PerspectiveCamera(), () => false);
  assert.ok(readyAfter <= 0, 'resolved only after the pending program reported ready');
  assert.ok(performance.now() - start < 1000);
  // Cancelled (scene replaced / context lost): resolves without waiting forever.
  const never = { compile: () => new Set([a]), properties: { get: () => ({ currentProgram: { isReady: () => false } }) } } as unknown as THREE.WebGLRenderer;
  let cancel = false; setTimeout(() => { cancel = true; }, 30);
  await prepareSceneAsync(never, new THREE.Scene(), new THREE.PerspectiveCamera(), () => cancel);
  // A compile error rejects (callers then draw directly).
  const broken = { compile: () => { throw new Error('boom'); } } as unknown as THREE.WebGLRenderer;
  await assert.rejects(prepareSceneAsync(broken, new THREE.Scene(), new THREE.PerspectiveCamera(), () => false), /boom/);
});

test('scene construction defers the Galactic sky to separate tasks; both viewers budget uploads', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const orrery = read('../src/rendering/OrreryScene.tsx'), preview = read('../src/rendering/BodyPreview3D.tsx');
  // No synchronous sky bake inside the scene-construction task.
  assert.doesNotMatch(orrery, /builtSkyAddressRef\.current = tree\.address;\s*sceneSky\.apply\(/);
  // Package B-R: CPU inputs (sky-input worker) and bake programs (async) are
  // prepared first; the bake and scene preparation follow in a later task.
  assert.match(orrery, /skyTimer = window\.setTimeout\(\(\) => \{\s*if \(disposed\) return;\s*void sceneSky\.commitWhenReady\(\(\) => skyViewRef\.current, skyCancelled\)\.then\(\(\) => \{\s*if \(disposed\) return;\s*applySky\(\);/);
  assert.match(orrery, /clearTimeout\(skyTimer\)/);
  assert.match(orrery, /uploadTexturesWithinBudget\(renderer, scene\)/);
  // Issue #162: a collapsed inspector also pauses drawing (renderer kept).
  assert.match(preview, /ready && !suspendedRef\.current && renderVisibility\.visible\(\) && uploadTexturesWithinBudget\(renderer, scene\)/);
});
