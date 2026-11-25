/**
 * M3 P9 Phase C3: compile the nebula bake programs (C2 planetary interior:
 * field + composite; C3 volumes: volume + composite) in the background, once
 * per renderer, as soon as a positional Galactic sky exists.
 *
 * A first-ever compile of these programs costs ~450-550 ms EACH on the main
 * thread when a bake needs them (C2 measured 420-500 ms). `prepareSceneAsync`
 * uses KHR_parallel_shader_compile where available, so the driver links them
 * off the main thread; the materials are kept alive (never drawn) so three.js
 * keeps the programs, and the first nebula bake reuses them. Nothing here
 * changes what is drawn. Programs are keyed by shader source + parameters:
 * the prewarm materials come from the same builders as the bake materials,
 * and compile with a render target bound (bakes render into targets).
 *
 * Phase D: `ready()` tells the scene sky whether a bake may use these
 * programs without a main-thread compile stall. It is true once ANY prewarm
 * in this page session has finished (Chromium's program cache then serves
 * every later renderer's link in a few ms), when this renderer's prewarm has
 * settled (a failure falls back to the old synchronous compile), or when the
 * prewarm is disabled. Before that, nebula layers wait for `done`.
 *
 * M5 Package F: compiled with the guarded `prepareSceneAsync` (ADR-0037), not
 * Three r181's `compileAsync`. With persistent renderers a prewarm can be
 * disposed mid-compile (the scene sky is retired on a rapid system switch);
 * `compileAsync` then threw an uncaught TypeError inside a timer and `done`
 * never settled (reproduced natively). A disposed prewarm now settles `done`
 * with -1 and never marks the session warm.
 */
import * as THREE from 'three';
import { prepareSceneAsync } from './scenePreparation.ts';
import { nebulaVolumePrewarmMaterials } from './nebulaVolumeLayer.ts';
import { planetaryInteriorPrewarmMaterials } from './planetaryNebulaLayer.ts';

export interface NebulaPrewarm { readonly done: Promise<number>; ready(): boolean; dispose(): void }

/** Counters for native QA (milliseconds until the driver reported all programs ready). */
export const nebulaPrewarmState = { started: 0, readyMs: -1, programs: 0, skipped: false };
if (import.meta.env?.DEV) (globalThis as { __nebulaPrewarm?: typeof nebulaPrewarmState }).__nebulaPrewarm = nebulaPrewarmState;

const warmed = new WeakMap<THREE.WebGLRenderer, NebulaPrewarm>();
/** True once a prewarm finished in this page session (programs are in Chromium's program cache). */
let sessionWarm = false;

export function prewarmNebulaPrograms(renderer: THREE.WebGLRenderer): NebulaPrewarm {
  const existing = warmed.get(renderer);
  if (existing) return existing;
  // QA seam: lets native checks measure the un-prewarmed first-bake cost.
  if ((globalThis as { __disableNebulaPrewarm?: boolean }).__disableNebulaPrewarm) {
    nebulaPrewarmState.skipped = true;
    const none: NebulaPrewarm = { done: Promise.resolve(-1), ready: () => true, dispose() {} };
    warmed.set(renderer, none);
    return none;
  }
  const materials = [...nebulaVolumePrewarmMaterials(), ...planetaryInteriorPrewarmMaterials()];
  const geometry = new THREE.PlaneGeometry(1, 1);
  const scene = new THREE.Scene();
  for (const material of materials) { const mesh = new THREE.Mesh(geometry, material); mesh.frustumCulled = false; scene.add(mesh); }
  const camera = new THREE.PerspectiveCamera();
  const target = new THREE.WebGLRenderTarget(4, 4);
  const previous = renderer.getRenderTarget();
  const started = performance.now();
  nebulaPrewarmState.started++;
  nebulaPrewarmState.programs = materials.length;
  // Program parameters are evaluated synchronously against the bound target.
  renderer.setRenderTarget(target);
  let done: Promise<number>;
  let settled = false, disposed = false;
  try {
    done = prepareSceneAsync(renderer, scene, camera, () => disposed).then(() => {
      settled = true;
      if (disposed) return -1; // cancelled: programs not known to be ready
      const ms = performance.now() - started;
      nebulaPrewarmState.readyMs = ms;
      sessionWarm = true;
      return ms;
    }, () => { settled = true; return -1; });
  } finally {
    renderer.setRenderTarget(previous);
  }
  const handle: NebulaPrewarm = {
    done,
    ready: () => sessionWarm || settled,
    dispose() { disposed = true; geometry.dispose(); materials.forEach(m => m.dispose()); target.dispose(); warmed.delete(renderer); }
  };
  warmed.set(renderer, handle);
  return handle;
}
