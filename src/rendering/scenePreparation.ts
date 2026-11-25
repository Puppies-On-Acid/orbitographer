import type * as THREE from 'three';

/**
 * M5 Package E performance correction: asynchronous program preparation.
 *
 * Equivalent to Three.js `renderer.compileAsync`, with two guards it lacks
 * (r181): its readiness poll throws inside a timer when a material is
 * disposed (or the renderer released) before compilation finishes, which
 * happens during rapid system switches and context loss, and the promise
 * then never settles.
 *
 * `renderer.compile` only SUBMITS compile/link work (Three defers status
 * queries to first use). With KHR_parallel_shader_compile the driver compiles
 * in the background and `program.isReady()` polls COMPLETION_STATUS_KHR
 * without blocking; without the extension Three reports programs ready at
 * once and the first draw links them (synchronous fallback).
 *
 * Contract: it RESOLVES (never rejects) once `cancelled()` returns true, so
 * callers re-check their own disposed state afterwards; it rejects only if
 * `renderer.compile` throws. Readiness is polled every 10 ms. A later shader
 * variant change (`material.needsUpdate`, new maps) needs another call: see
 * the `needsPrepare` pattern in OrreryScene and BodyPreview3D.
 */
export function prepareSceneAsync(renderer: THREE.WebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera,
  cancelled: () => boolean): Promise<void> {
  let pending: Set<THREE.Material>;
  try {
    pending = renderer.compile(scene, camera) as Set<THREE.Material>;
  } catch (error) {
    return Promise.reject(error);
  }
  return new Promise(resolve => {
    const poll = () => {
      if (cancelled()) { resolve(); return; }
      for (const material of pending) {
        const program = (renderer.properties.get(material) as { currentProgram?: { isReady(): boolean } }).currentProgram;
        if (!program || program.isReady()) pending.delete(material);
      }
      if (pending.size === 0) resolve(); else setTimeout(poll, 10);
    };
    poll();
  });
}
