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
 * Package B-R (BRA-B-002 upload stall, BRA-B-001): bytes of texture data one
 * renderer submits per GPU-drain period.
 *
 * Evidence (owner RTX 4090, WebView2 158): with the GPU process caught up, a
 * whole 2048x1024 RGBA `texSubImage2D` (8 MiB) returns in ~0.5 ms; the
 * audit's 858 ms task was the same kind of call spending 838.7 ms in
 * `CommandBufferProxyImpl::WaitForToken` while the GPU-process main thread sat
 * in one 838 ms flush with ANGLE shader-compile workers busy. The renderer only
 * waits when earlier data it submitted is still unconsumed, so the elapsed-time
 * budget alone (checked BETWEEN indivisible calls, each ~0.5 ms when idle)
 * let many megabytes through until one call blocked.
 *
 * So uploads are paced by the GPU process, not by elapsed time alone:
 * - a batch is submitted only when the renderer's previous batch has drained
 *   (a WebGL2 fence polled with the non-blocking `getSyncParameter`); a
 *   stalled GPU process therefore defers uploads instead of blocking the
 *   main thread, and the previous frame stays on screen meanwhile;
 * - at most UPLOAD_BUDGET_BYTES per batch (always at least one texture), an
 *   amount that fits the drained transfer buffer even if the GPU process
 *   stalls right after submission (see the Package B-R record, Checkpoint 2);
 * - the time budget still bounds CPU-side work (e.g. image conversion).
 * Uploads stay whole Three.js `initTexture` calls (no partial textures, no
 * Three.js internals); nothing waits synchronously, forces GPU completion or
 * busy-polls. This cannot make an arbitrary driver call non-blocking.
 */
export const UPLOAD_BUDGET_BYTES = 8 * 1024 * 1024;

interface UploadPacer { fence: WebGLSync | null }
const pacers = new WeakMap<THREE.WebGLRenderer, UploadPacer>();
/** QA counters (no behaviour): batches, deferrals while the GPU process was busy, bytes and slowest call. */
export const uploadPacingStats = { batches: 0, deferred: 0, textures: 0, bytes: 0, maxBatchBytes: 0, maxBatchMs: 0, maxCallMs: 0 };
if (import.meta.env?.DEV) (globalThis as { __uploadPacing?: typeof uploadPacingStats }).__uploadPacing = uploadPacingStats;

type Gl2 = Pick<WebGL2RenderingContext, 'fenceSync' | 'getSyncParameter' | 'deleteSync' | 'flush' | 'isContextLost' | 'SYNC_GPU_COMMANDS_COMPLETE' | 'SYNC_STATUS' | 'SIGNALED'>;
function gl2Of(renderer: THREE.WebGLRenderer): Gl2 | null {
  const gl = typeof renderer.getContext === 'function' ? renderer.getContext() as unknown as Partial<Gl2> : null;
  return gl && typeof gl.fenceSync === 'function' ? gl as Gl2 : null;
}

/**
 * Package B-R: `THREE.TextureLoader.load` with the image DECODED before the
 * texture is marked for upload. TextureLoader marks it on the `load` event,
 * before decoding, so Chromium decoded the PNG synchronously inside the
 * budgeted `texImage2D` (13.3 ms in the audit's 858 ms task).
 * `HTMLImageElement.decode()` decodes off the main thread; the upload then
 * reads the same element through the same Three.js path (identical pixels,
 * flipY, colour space and filtering). A decode failure falls back to the
 * previous behaviour (marked anyway; the browser decodes at upload).
 */
export function loadDecodedTexture(url: string, onLoad?: (texture: THREE.Texture) => void,
  onError?: (error: unknown) => void): THREE.Texture {
  const texture = new THREE.Texture();
  new THREE.ImageLoader().load(url, image => {
    const finish = () => {
      texture.image = image;
      texture.needsUpdate = true;
      onLoad?.(texture);
    };
    const decode = (image as HTMLImageElement).decode;
    if (typeof decode === 'function') decode.call(image).then(finish, finish);
    else finish();
  }, undefined, onError);
  return texture;
}

/** Bytes a texture's level-0 upload transfers (decoded RGBA for images). */
export function textureUploadBytes(texture: THREE.Texture): number {
  const image = texture.image as { data?: ArrayBufferView; width?: number; height?: number; videoWidth?: number; videoHeight?: number } | null;
  if (!image) return 0;
  if (image.data && typeof image.data.byteLength === 'number') return image.data.byteLength;
  return (image.width ?? image.videoWidth ?? 0) * (image.height ?? image.videoHeight ?? 0) * 4;
}

/**
 * True when the GPU process has consumed every upload batch this renderer
 * submitted (or none is outstanding). Non-blocking. Also used to start a sky
 * bake only after pending uploads drained (sky and material GPU work are
 * coordinated per renderer).
 */
export function uploadsDrained(renderer: THREE.WebGLRenderer): boolean {
  const pacer = pacers.get(renderer);
  if (!pacer?.fence) return true;
  const gl = gl2Of(renderer);
  if (!gl || gl.isContextLost()) { pacer.fence = null; return true; }
  const status = gl.getSyncParameter(pacer.fence, gl.SYNC_STATUS);
  // null: the sync object is no longer valid (e.g. context restored); nothing to wait for.
  if (status === gl.SIGNALED || status === null) { gl.deleteSync(pacer.fence); pacer.fence = null; return true; }
  return false;
}

/**
 * Upload pending textures, at most `budgetBytes` (at least one texture) and
 * `budgetMs`, and only once the previous batch drained. Returns true when no
 * upload remains (safe to draw without a long upload stall). Call it AFTER
 * program preparation: textures held only in onBeforeCompile uniforms are
 * found through the compiled program. Cube, 3D and render-target textures
 * are not budgeted (rendered or uploaded by their owners).
 */
export function uploadTexturesWithinBudget(renderer: THREE.WebGLRenderer, scene: THREE.Object3D,
  budgetMs = UPLOAD_BUDGET_MS, budgetBytes = UPLOAD_BUDGET_BYTES): boolean {
  const pending = pendingTextureUploads(renderer, scene);
  if (!pending.length) return true;
  if (!uploadsDrained(renderer)) { uploadPacingStats.deferred++; return false; }
  const start = performance.now();
  let index = 0, bytes = 0;
  do {
    const texture = pending[index++];
    const callStart = performance.now();
    renderer.initTexture(texture);
    uploadPacingStats.maxCallMs = Math.max(uploadPacingStats.maxCallMs, performance.now() - callStart);
    bytes += textureUploadBytes(texture);
  } while (index < pending.length && bytes + textureUploadBytes(pending[index]) <= budgetBytes
    && performance.now() - start < budgetMs);
  const gl = gl2Of(renderer);
  if (gl && !gl.isContextLost()) {
    let pacer = pacers.get(renderer);
    if (!pacer) { pacer = { fence: null }; pacers.set(renderer, pacer); }
    pacer.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush(); // submit now so the fence can signal by the next frame
  }
  uploadPacingStats.batches++; uploadPacingStats.textures += index; uploadPacingStats.bytes += bytes;
  uploadPacingStats.maxBatchBytes = Math.max(uploadPacingStats.maxBatchBytes, bytes);
  uploadPacingStats.maxBatchMs = Math.max(uploadPacingStats.maxBatchMs, performance.now() - start);
  return index >= pending.length;
}
