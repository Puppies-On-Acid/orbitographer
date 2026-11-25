import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { prewarmNebulaPrograms } from '../src/rendering/nebulaPrewarm.ts';

/** Renderer stand-in: compile() submits programs that never finish until
 * `finish()`; a disposed material loses its properties (as in Three r181). */
function fakeRenderer() {
  const props = new Map<object, { currentProgram?: { isReady(): boolean } }>();
  let done = false;
  const renderer = {
    getRenderTarget: () => null, setRenderTarget: () => {},
    compile(scene: THREE.Scene) {
      const materials = new Set<THREE.Material>();
      scene.traverse(o => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m) materials.add(m); });
      for (const m of materials) {
        props.set(m, { currentProgram: { isReady: () => done } });
        m.addEventListener('dispose', () => props.delete(m));
      }
      return materials;
    },
    properties: { get: (m: object) => props.get(m) ?? {} },
    finish: () => { done = true; }
  };
  return renderer as unknown as THREE.WebGLRenderer & { finish(): void };
}

test('M5 Package F: a nebula prewarm disposed mid-compile settles with -1 and never throws', async () => {
  const renderer = fakeRenderer();
  const warm = prewarmNebulaPrograms(renderer);
  assert.equal(warm.ready(), false);
  warm.dispose(); // scene sky retired on a rapid system switch
  assert.equal(await warm.done, -1);
  // A new renderer's prewarm compiles normally and reports its time.
  const next = fakeRenderer();
  const second = prewarmNebulaPrograms(next);
  setTimeout(() => next.finish(), 30);
  assert.ok((await second.done) >= 0);
  assert.equal(second.ready(), true);
  second.dispose();
});

test('no source uses Three r181 compileAsync (unsafe on mid-compile disposal; ADR-0037)', () => {
  for (const path of ['../src/rendering/nebulaPrewarm.ts', '../src/rendering/OrreryScene.tsx', '../src/rendering/BodyPreview3D.tsx']) {
    const code = readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.doesNotMatch(code, /\.compileAsync\(/, path);
  }
});
