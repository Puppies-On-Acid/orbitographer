import * as THREE from 'three';

/**
 * M5 Package E performance correction: frame-budgeted texture uploads.
 *
 * Three.js uploads every texture whose data changed inside the next
 * `render()`. When a scene is built, a texture-quality switch lands, or
 * several worker bakes / authored maps arrive together, that is dozens of
 * `texSubImage2D` calls (measured: 112 calls, ~426 ms, in one Sol frame) in
 * a single main-thread task. Instead, before drawing, the orrery uploads
 * pending textures one at a time with `renderer.initTexture` until a time
 * budget is spent; while uploads remain it does not draw (the previous frame
 * stays on screen and the UI stays responsive) and continues next frame.
 * At least one texture is uploaded per call, so progress is guaranteed even
 * when a single 2K upload exceeds the budget.
 */
export const UPLOAD_BUDGET_MS = 12;

const MAP_KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'aoMap', 'bumpMap',
  'displacementMap', 'lightMap', 'specularMap'] as const;

type Versioned = { __version?: number };
/** Every uniform name Three's own material shaders define (refreshed by Three itself). */
const BUILT_IN_UNIFORMS = new Set(Object.values(THREE.ShaderLib).flatMap(shader => Object.keys(shader.uniforms)));

/** Textures referenced by the scene's materials whose current data is not on the GPU yet. */
export function pendingTextureUploads(renderer: THREE.WebGLRenderer, scene: THREE.Object3D): THREE.Texture[] {
  const out = new Set<THREE.Texture>();
  const consider = (value: unknown) => {
    const texture = value as THREE.Texture | null;
    if (!texture || !(texture as THREE.Texture).isTexture || (texture as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture) return;
    if ((texture as THREE.CubeTexture).isCubeTexture || (texture as THREE.Data3DTexture).isData3DTexture) return;
    if (texture.version === 0 || out.has(texture)) return;
    const uploaded = (renderer.properties.get(texture) as Versioned).__version;
    if (uploaded !== texture.version) out.add(texture);
  };
  scene.traverse(object => {
    const materials = (object as THREE.Mesh).material;
    if (!materials) return;
    for (const material of Array.isArray(materials) ? materials : [materials]) {
      for (const key of MAP_KEYS) consider((material as unknown as Record<string, unknown>)[key]);
      const uniforms = (material as THREE.ShaderMaterial).uniforms;
      if (uniforms) for (const uniform of Object.values(uniforms)) consider(uniform?.value);
      // Uniforms added inside onBeforeCompile (stellar, gas, ring, atmosphere
      // patches) live only on the compiled program's uniform object. Three's
      // own built-in names there are refreshed from the material only during
      // render (stale after a map swap), so only the custom names are read.
      const compiled = (renderer.properties.get(material) as { uniforms?: Record<string, { value?: unknown }> }).uniforms;
      if (compiled && compiled !== uniforms) {
        for (const name in compiled) if (!BUILT_IN_UNIFORMS.has(name)) consider(compiled[name]?.value);
      }
    }
  });
  return [...out];
}

/**
 * Upload pending textures until `budgetMs` is spent. Returns true when no
 * upload remains (safe to draw without a long upload stall). Call it AFTER
 * program preparation: textures held only in onBeforeCompile uniforms are
 * found through the compiled program. Cube, 3D and render-target textures
 * are not budgeted (rendered or uploaded by their owners).
 */
export function uploadTexturesWithinBudget(renderer: THREE.WebGLRenderer, scene: THREE.Object3D,
  budgetMs = UPLOAD_BUDGET_MS): boolean {
  const pending = pendingTextureUploads(renderer, scene);
  if (!pending.length) return true;
  const start = performance.now();
  let index = 0;
  do renderer.initTexture(pending[index++]);
  while (index < pending.length && performance.now() - start < budgetMs);
  return index >= pending.length;
}
