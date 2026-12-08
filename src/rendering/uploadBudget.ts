import * as THREE from 'three';
import { ALL_M3_PREVIEW_VARIANTS, reviewMaterialPaths } from '../domain/m3Preview.ts';
import { observedRendererCapacity } from './terrestrialTextureCache.ts';
import { gasGpuSubmissionPending } from './gasGpuPrototype.ts';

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
  if (authoredPaths?.has(url)) {
    authoredTextures.add(texture);
    authoredSourcePaths.set(texture, url); // hardware may resolve after initial texture creation
  }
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

/** Issue #128: opt-in DEV-only active-scene residency sample. No extra GL
 * context, per-frame sampling, uploads, asset reads or scene traversal until
 * the owner explicitly requests a snapshot. Track only approved composites,
 * not generated maps, tiles, names or catalogue identities.
 */
const residencyProbe = !!import.meta.env?.DEV && import.meta.env?.VITE_ISSUE128_RESIDENCY_PROBE === '1';
/** #150 production policy: enabled independently of diagnostics. DEV can
 * explicitly opt out for a matched control run; production ignores overrides. */
export function authoredEvictionPolicy(dev: boolean, override: unknown): boolean {
  return !dev || override !== '0';
}
const authoredEvictionEnabled = authoredEvictionPolicy(!!import.meta.env?.DEV,
  import.meta.env?.DEV ? import.meta.env?.VITE_ISSUE150_EVICT_AUTHORED : undefined);
const authoredPaths = (authoredEvictionEnabled || residencyProbe)
  ? new Set(ALL_M3_PREVIEW_VARIANTS.flatMap(id => Object.values(reviewMaterialPaths(id)))) : null;
const authoredTextures = new WeakSet<THREE.Texture>();

// #150 Phase 4: opt-in diagnostics only. The measured authored-last
// experiment did not save uploads; retain the existing upload order.
const authoredUploadProbe = residencyProbe && import.meta.env?.VITE_ISSUE150_UPLOAD_PROBE === '1';
// Phase 5 feasibility only: trace approved immutable asset keys, not body
// identities or raw journals. No changes to allocation, ownership or disposal.
const authoredReuseTrace = authoredUploadProbe && import.meta.env?.VITE_ISSUE150_REUSE_TRACE === '1';
const authoredSourcePaths = new WeakMap<THREE.Texture, string>();
/** Capacity-based policy, not a measurement of available GPU memory.
 * Allow small reporting differences for nominal 8/12/16 GiB adapters and
 * 16 GiB RAM systems. Unknown, software and unmatched adapters fail closed. */
export function authoredIdleBudget(dev: boolean, eviction: boolean, value: unknown,
  capacity: { ram: number | null; dedicated: number | null } = { ram: null, dedicated: null }): number {
  if (!eviction) return 0;
  if (dev && value !== undefined) {
    return (value === '128' || value === '256' || value === '321' ? Number(value) : 0) * 2 ** 20;
  }
  const { ram, dedicated } = capacity;
  if (ram === null || dedicated === null || !Number.isSafeInteger(ram) || !Number.isSafeInteger(dedicated) ||
      ram < 15 * 2 ** 30 || dedicated < 7.5 * 2 ** 30) return 0;
  return (dedicated >= 15.5 * 2 ** 30 ? 321 : dedicated >= 11.5 * 2 ** 30 ? 256 : 128) * 2 ** 20;
}
const authoredBudgetOverride = import.meta.env?.DEV
  ? (import.meta.env?.VITE_ISSUE150_GPU_CACHE_MIB ?? (authoredReuseTrace ? '0' : undefined)) : undefined;
function selectedIdleBudget(renderer: THREE.WebGLRenderer): number {
  if (!authoredEvictionEnabled) return 0;
  return authoredIdleBudget(!!import.meta.env?.DEV, authoredEvictionEnabled, authoredBudgetOverride,
    observedRendererCapacity(renderer.getContext() as WebGL2RenderingContext));
}

/** Exclusive idle ownership, never shared by two scenes. Transfer only after
 * the caller's existing Phase 3 draw/fence/reference/retirement gates.
 * A take removes the entry before the new scene becomes its sole owner.
 * No raw WebGL handles, background prewarming or active-scene budget claims. */
export function createAuthoredIdleCache(budgetBytes: number,
  current: (texture: THREE.Texture) => boolean) {
  type Entry = { texture: THREE.Texture; bytes: number; signature: string };
  const idle = new Map<string, Entry>();
  let idleBytes = 0, hits = 0, misses = 0, admissions = 0, evictions = 0, clears = 0, invalid = 0, failures = 0, savedUploadBytes = 0;
  let peakIdleBytes = 0;
  const remove = (key: string) => {
    const entry = idle.get(key);
    if (entry) { idle.delete(key); idleBytes -= entry.bytes; }
    return entry;
  };
  const dispose = (entry: Entry) => {
    try { entry.texture.dispose(); return true; }
    catch (error) { failures++; console.warn('Orbitographer: idle texture disposal failed.', error); return false; }
  };
  const take = (key: string, signature: (texture: THREE.Texture) => string, uploadBytes: number) => {
    const entry = remove(key);
    if (entry && !failures && current(entry.texture) && signature(entry.texture) === entry.signature) {
      hits++; savedUploadBytes += uploadBytes; return entry.texture;
    }
    if (entry) { invalid++; dispose(entry); }
    misses++; return null;
  };
  const admit = (key: string, texture: THREE.Texture, bytes: number, signature: string,
    transfer: () => boolean) => {
    if (failures || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > budgetBytes ||
        idle.has(key) || !current(texture)) return false;
    // Equal-sized approved maps need at most one eviction per admission.
    // Refuse rather than perform an unbounded batch of disposals.
    if (idleBytes + bytes > budgetBytes) {
      const oldest = idle.keys().next().value;
      const entry = oldest === undefined ? undefined : idle.get(oldest);
      if (!entry || idleBytes - entry.bytes + bytes > budgetBytes) return false;
      // Check/transfer the scene's exclusive lease before storing the map.
      if (!transfer()) return false;
      remove(oldest!); evictions++;
      if (!dispose(entry)) { dispose({ texture, bytes, signature }); return true; }
    } else if (!transfer()) return false;
    idle.set(key, { texture, bytes, signature }); idleBytes += bytes; admissions++;
    peakIdleBytes = Math.max(peakIdleBytes, idleBytes);
    return true;
  };
  const clear = () => {
    for (const key of [...idle.keys()]) {
      const entry = remove(key)!; clears++; dispose(entry);
    }
  };
  const sample = () => ({ budgetBytes, idleBytes, idleEntries: idle.size, peakIdleBytes, hits, misses,
    admissions, evictions, clears, invalid, failures, savedUploadBytes });
  return { take, admit, clear, sample };
}
type AuthoredIdleCache = ReturnType<typeof createAuthoredIdleCache>;
const authoredIdleCaches = new WeakMap<THREE.WebGLRenderer, AuthoredIdleCache>();
const retiredIdleRenderers = new WeakSet<THREE.WebGLRenderer>();
const failedIdleRenderers = new WeakSet<THREE.WebGLRenderer>();
function currentAuthoredAllocation(renderer: THREE.WebGLRenderer, texture: THREE.Texture): boolean {
  if (renderer.getContext().isContextLost()) return false;
  const properties = renderer.properties as unknown as { has(o: object): boolean; get(o: object): { __version?: number; __webglTexture?: unknown } };
  if (!properties.has(texture)) return false;
  const property = properties.get(texture);
  return !!property.__webglTexture && property.__version === texture.version;
}
function idleCacheFor(renderer: THREE.WebGLRenderer) {
  if (retiredIdleRenderers.has(renderer) || failedIdleRenderers.has(renderer)) return undefined;
  const budget = selectedIdleBudget(renderer);
  let cache = authoredIdleCaches.get(renderer);
  if (cache && cache.sample().budgetBytes !== budget) {
    cache.clear();
    if (cache.sample().failures) {
      failedIdleRenderers.add(renderer);
      return undefined; // preserve failure evidence, never refill this renderer
    }
    authoredIdleCaches.delete(renderer);
    cache = undefined;
  }
  if (!budget) return undefined;
  if (!cache) {
    cache = createAuthoredIdleCache(budget, texture => currentAuthoredAllocation(renderer, texture));
    authoredIdleCaches.set(renderer, cache);
  }
  return cache;
}
/** Only the orrery calls these helpers. Source identity is pinned for a launch;
 * validate actual sampler and transform configuration on admission and take. */
function authoredIdleSignature(texture: THREE.Texture): string {
  const entry = authoredReuseEntry(texture, textureUploadBytes(texture));
  return entry ? JSON.stringify([entry.key, texture.mapping, texture.channel, texture.offset.toArray(),
    texture.repeat.toArray(), texture.center.toArray(), texture.rotation, texture.matrixAutoUpdate,
    texture.matrix.elements]) : '';
}
function expectedIdleSignature(path: string, dataMap: boolean, anisotropy: number): string {
  const texture = new THREE.Texture();
  texture.image = { width: 2048, height: 1024 };
  texture.colorSpace = dataMap ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = anisotropy;
  authoredSourcePaths.set(texture, path);
  return authoredIdleSignature(texture);
}
export function takeIdleAuthoredTexture(renderer: THREE.WebGLRenderer, path: string, dataMap: boolean) {
  if (!authoredPaths?.has(path)) return null;
  const cache = idleCacheFor(renderer);
  if (!cache) return null;
  const expected = expectedIdleSignature(path, dataMap, Math.min(4, renderer.capabilities.getMaxAnisotropy()));
  return cache.take(path, texture => {
    const actual = authoredIdleSignature(texture);
    return actual === expected ? actual : '';
  }, 8388608);
}
export function retainIdleAuthoredTexture(renderer: THREE.WebGLRenderer, texture: THREE.Texture,
  owned: Map<string, THREE.Texture>): boolean {
  const cache = idleCacheFor(renderer);
  if (!cache) return false;
  const path = authoredSourcePaths.get(texture);
  if (!path || owned.get(path) !== texture || !authoredPaths?.has(path)) return false;
  const entry = authoredReuseEntry(texture, textureUploadBytes(texture));
  const actual = authoredIdleSignature(texture);
  const expected = expectedIdleSignature(path, !path.endsWith('_albedo.png'), Math.min(4, renderer.capabilities.getMaxAnisotropy()));
  if (!entry || entry.mipBytes !== 11184812 || !actual || actual !== expected) return false;
  return cache.admit(path, texture, entry.mipBytes, actual, () => {
    if (owned.get(path) !== texture) return false;
    owned.delete(path); // retirement may now dispose ONLY the remaining scene-owned maps
    return true;
  });
}
export function clearIdleAuthoredTextures(renderer: THREE.WebGLRenderer, retire = false) {
  if (retire) retiredIdleRenderers.add(renderer);
  authoredIdleCaches.get(renderer)?.clear();
  if (retire) authoredIdleCaches.delete(renderer);
}
type ReuseTraceEntry = { key: string; uploadBytes: number; mipBytes: number };
type ReuseTraceIdentity = { context: number; scene: number };
const reuseContexts = new WeakMap<THREE.WebGLRenderer, ReuseTraceIdentity>();
let nextReuseContext = 0;
function nextReuseScene(renderer: THREE.WebGLRenderer): ReuseTraceIdentity {
  let identity = reuseContexts.get(renderer);
  if (!identity) { identity = { context: ++nextReuseContext, scene: 0 }; reuseContexts.set(renderer, identity); }
  identity.scene++;
  return { ...identity };
}
function authoredReuseEntry(texture: THREE.Texture, uploadBytes: number): ReuseTraceEntry | null {
  const path = authoredSourcePaths.get(texture);
  if (!path) return null;
  const image = texture.image as { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number } | null;
  const width = image?.naturalWidth ?? image?.width ?? 0, height = image?.naturalHeight ?? image?.height ?? 0;
  const mipBytes = authoredMipPayload(width, height).rgba8;
  if (!texture.generateMipmaps || !mipBytes || !Number.isSafeInteger(uploadBytes) || uploadBytes <= 0) return null;
  // Same app launch, pinned bundle source. Include the actual upload/sampler
  // configuration; no cross-context sharing or inference from path alone.
  const key = JSON.stringify([path, width, height, texture.colorSpace, texture.format, texture.type,
    texture.internalFormat, texture.wrapS, texture.wrapT, texture.magFilter, texture.minFilter,
    texture.anisotropy, texture.generateMipmaps, texture.flipY, texture.premultiplyAlpha, texture.unpackAlignment]);
  return { key, uploadBytes, mipBytes };
}

type AuthoredUploadRecord = { bytes: number; referenced: boolean; observedDraw: boolean };
/** Conservative draw-reference accounting, not a GPU sampling trace. A map
 * referenced by even a hidden material counts as potentially used. */
export function createAuthoredUploadAudit(startedAt = performance.now(), traceIdentity?: ReuseTraceIdentity) {
  const records = new Map<THREE.Texture, AuthoredUploadRecord>();
  let calls = 0, bytes = 0, firstDrawMs: number | null = null;
  let repeatedCalls = 0, repeatedBytes = 0;
  const awaiting = new Set<THREE.Texture>();
  const traceEntries = new Map<THREE.Texture, ReuseTraceEntry>();
  const released: string[] = [];
  const noteUpload = (texture: THREE.Texture, size: number) => {
    calls++; bytes += size;
    if (records.has(texture)) { repeatedCalls++; repeatedBytes += size; return; }
    records.set(texture, { bytes: size, referenced: false, observedDraw: false });
    awaiting.add(texture);
    if (traceIdentity) {
      const entry = authoredReuseEntry(texture, size);
      if (entry) traceEntries.set(texture, entry);
    }
  };
  const noteRelease = (texture: THREE.Texture) => {
    if (!traceIdentity) return;
    const entry = traceEntries.get(texture);
    if (entry) released.push(entry.key);
  };
  const reuseTrace = () => traceIdentity ? { ...traceIdentity, entries: [...traceEntries.values()], released: [...released] } : undefined;
  const noteDraw = (references: () => ReturnType<typeof collectResidencyReferences>, now = performance.now()) => {
    if (firstDrawMs === null) firstDrawMs = now - startedAt;
    // Classify only at the first main-scene draw after the first recorded
    // upload. Never infer future non-use or perform repeated idle scans.
    if (!awaiting.size) return;
    const sets = Object.values(references());
    for (const texture of awaiting) {
      const record = records.get(texture)!;
      record.observedDraw = true;
      record.referenced = sets.some(set => set.has(texture));
    }
    awaiting.clear();
  };
  const sample = () => {
    let nextDrawReferenced = 0, nextDrawReferencedBytes = 0, nextDrawUnreferenced = 0, nextDrawUnreferencedBytes = 0;
    let awaitingDraw = 0, awaitingDrawBytes = 0;
    for (const record of records.values()) {
      if (record.referenced) { nextDrawReferenced++; nextDrawReferencedBytes += record.bytes; }
      else if (record.observedDraw) { nextDrawUnreferenced++; nextDrawUnreferencedBytes += record.bytes; }
      else { awaitingDraw++; awaitingDrawBytes += record.bytes; }
    }
    return { calls, bytes, uniqueUploaded: records.size, nextDrawReferenced, nextDrawReferencedBytes,
      nextDrawUnreferenced, nextDrawUnreferencedBytes, awaitingDraw, awaitingDrawBytes,
      repeatedCalls, repeatedBytes, firstDrawMs };
  };
  return { noteUpload, noteDraw, sample, noteRelease, reuseTrace };
}
type AuthoredUploadAudit = ReturnType<typeof createAuthoredUploadAudit>;
const uploadAudits = new WeakMap<THREE.Object3D, AuthoredUploadAudit>();

/** Called after the existing main-scene draw; no production scene traversal. */
export function noteAuthoredUploadDraw(renderer: THREE.WebGLRenderer, scene: THREE.Object3D) {
  if (!authoredUploadProbe) return;
  const audit = uploadAudits.get(scene);
  if (!audit) return;
  const properties = renderer.properties as unknown as {
    has(object: object): boolean; get(object: object): { uniforms?: unknown };
  };
  audit.noteDraw(() => collectResidencyReferences(scene, material =>
    properties.has(material) ? properties.get(material).uniforms : undefined));
}
type ResidencyView = 'orrery' | 'preview';
type ResidencySample = {
  loaded: number; uploaded: number; referencedUploaded: number;
  rgba8MipBytes: number; bc7MipBytes: number;
  referencedRgba8MipBytes: number; referencedBc7MipBytes: number;
  bptcSupported: boolean; contextLost: boolean;
  slotReferencedUploaded: number; shaderReferencedUploaded: number;
  compiledReferencedUploaded: number; sceneReferencedUploaded: number;
  unreferencedUploaded: number; unreferencedRgba8MipBytes: number;
  retirement: { retained: number; deferred: number } | null;
  authoredUploads?: ReturnType<AuthoredUploadAudit['sample']> & { order: 'existing' };
  authoredReuseTrace?: ReturnType<AuthoredUploadAudit['reuseTrace']>;
  authoredIdleCache?: ReturnType<AuthoredIdleCache['sample']>;
  authoredIdlePolicy?: { mode: 'auto' | 'override'; ram: number | null; dedicated: number | null; selectedBudgetBytes: number };
};
const residencyViews = new Map<ResidencyView, () => ResidencySample>();

/** Estimated payload, not driver allocation. BC7 rounds each mip to 4x4 blocks. */
export function authoredMipPayload(width: number, height: number): { rgba8: number; bc7: number } {
  let rgba8 = 0, bc7 = 0;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return { rgba8, bc7 };
  for (let w = width, h = height;; w = Math.max(1, Math.floor(w / 2)), h = Math.max(1, Math.floor(h / 2))) {
    rgba8 += w * h * 4;
    bc7 += Math.ceil(w / 4) * Math.ceil(h / 4) * 16;
    if (w === 1 && h === 1) break;
  }
  return { rgba8, bc7 };
}

/**
 * #150 read-only reference audit. Include direct texture-valued material
 * properties, explicit and compiled uniforms (including potentially stale
 * built-in uniforms), arrays/plain uniform structs, and scene textures.
 * This deliberately overcounts rather than treating stale bindings as safe
 * to release. It is not an ownership ledger or proof of safe eviction.
 */
export function collectResidencyReferences(scene: THREE.Object3D,
  compiledUniforms: (material: THREE.Material) => unknown) {
  const slots = new Set<THREE.Texture>(), shader = new Set<THREE.Texture>();
  const compiled = new Set<THREE.Texture>(), sceneTextures = new Set<THREE.Texture>();
  const direct = (value: unknown, target: Set<THREE.Texture>) => {
    if (value && (value as THREE.Texture).isTexture === true) target.add(value as THREE.Texture);
  };
  const walk = (root: unknown, target: Set<THREE.Texture>, visited: Set<object>) => {
    if (!root || typeof root !== 'object') return;
    if ((root as THREE.Texture).isTexture === true) { target.add(root as THREE.Texture); return; }
    if (visited.has(root)) return;
    visited.add(root);
    const prototype = Object.getPrototypeOf(root);
    if (Array.isArray(root) || prototype === Object.prototype || prototype === null) {
      for (const value of Object.values(root)) walk(value, target, visited);
    }
  };
  const seenMaterials = new Set<THREE.Material>();
  const seenShader = new Set<object>(), seenCompiled = new Set<object>();
  scene.traverse(object => {
    if ((object as THREE.Scene).isScene) {
      const view = object as THREE.Scene;
      direct(view.background, sceneTextures);
      direct(view.environment, sceneTextures);
    }
    const material = (object as THREE.Mesh).material;
    if (!material) return;
    for (const item of Array.isArray(material) ? material : [material]) {
      if (!item || seenMaterials.has(item)) continue;
      seenMaterials.add(item);
      for (const value of Object.values(item)) direct(value, slots);
      walk((item as THREE.ShaderMaterial).uniforms, shader, seenShader);
      walk(compiledUniforms(item), compiled, seenCompiled);
    }
  });
  return { slots, shader, compiled, sceneTextures };
}

// #150 counters and global snapshot remain opt-in DEV diagnostics only.
const authoredEvictionStats = { enabled: authoredEvictionEnabled, candidates: 0, pending: 0,
  released: 0, estimatedRgba8Bytes: 0, retainedReferenced: 0, notUploaded: 0,
  fenceUnavailable: 0, failed: 0, cancelled: 0 };
if (residencyProbe) (globalThis as { __issue150Eviction?: () => typeof authoredEvictionStats }).__issue150Eviction =
  () => ({ ...authoredEvictionStats });

/**
 * Scene-owned release policy: only approved maps displaced by a successful
 * terrestrial overlay are candidates. The caller must wait for all surface
 * bakes to settle, complete a non-map scene draw and ensure compile/upload
 * drain and retirement safety before calling step. One candidate per frame.
 * Retain the Texture object and decoded image; dispose only its Three GPU
 * allocation. No context sharing, raw GL deletion, or cache policy changes.
 * A detected reference (including stale compiled bindings) vetoes release.
 * A failed bake never nominates its fallback maps.
 */
export function createAuthoredEvictionProbe(renderer: THREE.WebGLRenderer, scene: THREE.Object3D,
  enabled = authoredEvictionEnabled, isApproved = (texture: THREE.Texture) => authoredTextures.has(texture),
  retain?: (texture: THREE.Texture) => boolean) {
  const candidates = new Set<THREE.Texture>();
  let fence: WebGLSync | null = null, fenceStartedAt = 0, armed = false, cancelled = false;
  const remove = (texture: THREE.Texture) => {
    if (candidates.delete(texture) && residencyProbe) authoredEvictionStats.pending--;
  };
  const clear = () => {
    if (residencyProbe) {
      authoredEvictionStats.cancelled += candidates.size;
      authoredEvictionStats.pending -= candidates.size;
    }
    candidates.clear();
    armed = false;
  };
  const dropFence = () => {
    if (!fence) return;
    const old = fence;
    fence = null;
    fenceStartedAt = 0;
    try {
      const gl = gl2Of(renderer);
      if (gl && !gl.isContextLost()) gl.deleteSync(old);
    } catch (error) {
      // A failed fence cleanup must never strand scene teardown.
      console.warn('Orbitographer: authored texture release fence cleanup failed.', error);
    }
  };
  const noteReplacement = (maps: Iterable<THREE.Texture | null | undefined>) => {
    if (!enabled || cancelled) return;
    for (const texture of maps) {
      if (!texture || !isApproved(texture) || candidates.has(texture)) continue;
      candidates.add(texture);
      if (residencyProbe) { authoredEvictionStats.candidates++; authoredEvictionStats.pending++; }
    }
    // If another replacement occurred, require a fresh draw before release.
    if (candidates.size) { armed = false; dropFence(); }
  };
  const afterDraw = () => {
    if (!enabled || cancelled || !candidates.size || fence || armed) return;
    const gl = gl2Of(renderer);
    if (!gl || gl.isContextLost()) { clear(); return; }
    try {
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!fence) { if (residencyProbe) authoredEvictionStats.fenceUnavailable++; clear(); return; }
      fenceStartedAt = performance.now();
      gl.flush();
    } catch (error) {
      dropFence();
      if (residencyProbe) authoredEvictionStats.fenceUnavailable++;
      clear();
      console.warn('Orbitographer: authored texture release fence unavailable.', error);
    }
  };
  const step = () => {
    if (!enabled || cancelled || !candidates.size) return;
    const gl = gl2Of(renderer);
    if (!gl || gl.isContextLost()) { dropFence(); clear(); return; }
    if (!armed) {
      if (!fence) return;
      let status: unknown;
      try { status = gl.getSyncParameter(fence, gl.SYNC_STATUS); }
      catch (error) {
        dropFence();
        if (residencyProbe) authoredEvictionStats.fenceUnavailable++;
        clear();
        console.warn('Orbitographer: authored texture release fence polling failed.', error);
        return;
      }
      // Bound polling; if the GPU is slow or the fence is invalid, retain
      // the texture until ordinary scene retirement rather than force release.
      if (status == null || (status !== gl.SIGNALED && performance.now() - fenceStartedAt > 2000)) {
        dropFence();
        if (residencyProbe) authoredEvictionStats.fenceUnavailable++;
        clear();
        return;
      }
      if (status !== gl.SIGNALED) return;
      dropFence(); armed = true;
    }
    const texture = candidates.values().next().value;
    if (!texture) return;
    remove(texture);
    const properties = renderer.properties as unknown as {
      has(object: object): boolean;
      get(object: object): { __version?: number; __webglTexture?: unknown; uniforms?: unknown };
    };
    const property = properties.has(texture) ? properties.get(texture) : undefined;
    if (!property?.__webglTexture || property.__version !== texture.version) {
      if (residencyProbe) authoredEvictionStats.notUploaded++;
      return;
    }
    const refs = collectResidencyReferences(scene, material =>
      properties.has(material) ? properties.get(material).uniforms : undefined);
    if (Object.values(refs).some(set => set.has(texture))) {
      if (residencyProbe) authoredEvictionStats.retainedReferenced++;
      return;
    }
    const image = texture.image as { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number } | null;
    const width = image?.naturalWidth ?? image?.width ?? 0, height = image?.naturalHeight ?? image?.height ?? 0;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
      if (residencyProbe) authoredEvictionStats.notUploaded++;
      return;
    }
    try {
      if (retain?.(texture)) return; // experimental exclusive idle transfer, not a release
      texture.dispose();
      // Three removes the texture property synchronously on dispose. This is
      // renderer bookkeeping, NOT proof of physical driver VRAM reclamation.
      if (residencyProbe) {
        if (properties.has(texture)) authoredEvictionStats.failed++;
        else {
          authoredEvictionStats.released++;
          authoredEvictionStats.estimatedRgba8Bytes += authoredMipPayload(width, height).rgba8;
          if (authoredReuseTrace) uploadAudits.get(scene)?.noteRelease(texture);
        }
      }
    } catch (error) {
      if (residencyProbe) authoredEvictionStats.failed++;
      console.warn('Orbitographer: authored texture release failed.', error);
    }
  };
  return { noteReplacement, afterDraw, step, pending: () => candidates.size,
    canStep: () => candidates.size > 0 && (fence !== null || armed),
    cancel() { if (!enabled || cancelled) return; cancelled = true; dropFence(); clear(); } };
}

/** Active scene only: retired scenes, driver padding, GPU allocations and
 * OS/private memory are not represented. Read renderer's existing property
 * cache; has() avoids creating records for unloaded maps. No retained refs
 * after the current scene's cleanup.
 */
export function registerAuthoredResidencyProbe(view: ResidencyView, renderer: THREE.WebGLRenderer,
  scene: THREE.Object3D, textures: () => Iterable<THREE.Texture | null | undefined>,
  retirementPending: () => { retained: number; deferred: number } | null = () => null): () => void {
  if (!residencyProbe) return () => {};
  const audit = authoredUploadProbe ? createAuthoredUploadAudit(performance.now(), authoredReuseTrace ? nextReuseScene(renderer) : undefined) : null;
  if (audit) uploadAudits.set(scene, audit);
  const sample = (): ResidencySample => {
    const result: ResidencySample = { loaded: 0, uploaded: 0, referencedUploaded: 0, rgba8MipBytes: 0, bc7MipBytes: 0,
      referencedRgba8MipBytes: 0, referencedBc7MipBytes: 0,
      slotReferencedUploaded: 0, shaderReferencedUploaded: 0, compiledReferencedUploaded: 0, sceneReferencedUploaded: 0,
      unreferencedUploaded: 0, unreferencedRgba8MipBytes: 0, retirement: retirementPending(),
      bptcSupported: renderer.extensions.has('EXT_texture_compression_bptc'), contextLost: renderer.getContext().isContextLost() };
    if (audit) result.authoredUploads = { ...audit.sample(), order: 'existing' };
    if (authoredReuseTrace && audit && !selectedIdleBudget(renderer)) result.authoredReuseTrace = audit.reuseTrace();
    if (view === 'orrery' && authoredUploadProbe) result.authoredIdleCache = authoredIdleCaches.get(renderer)?.sample() ?? {
      budgetBytes: selectedIdleBudget(renderer), idleBytes: 0, idleEntries: 0, peakIdleBytes: 0, hits: 0, misses: 0,
      admissions: 0, evictions: 0, clears: 0, invalid: 0, failures: 0, savedUploadBytes: 0 };
    if (view === 'orrery' && authoredUploadProbe) result.authoredIdlePolicy = {
      mode: authoredBudgetOverride === undefined ? 'auto' : 'override',
      ...observedRendererCapacity(renderer.getContext() as WebGL2RenderingContext),
      selectedBudgetBytes: selectedIdleBudget(renderer)
    };
    if (result.contextLost) return result;
    // Inspect existing records only. Include stale built-in uniform values
    // as conservative evidence of a held reference; never create records.
    const properties = renderer.properties as unknown as {
      has(object: object): boolean;
      get(object: object): { __version?: number; __webglTexture?: unknown; uniforms?: unknown };
    };
    const references = collectResidencyReferences(scene, material =>
      properties.has(material) ? properties.get(material).uniforms : undefined);
    for (const texture of new Set(textures())) {
      if (!texture || !authoredTextures.has(texture) || texture.version === 0) continue;
      result.loaded++;
      if (!properties.has(texture)) continue;
      const property = properties.get(texture);
      if (!property.__webglTexture || property.__version !== texture.version) continue;
      const image = texture.image as { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number } | null;
      const w = image?.naturalWidth ?? image?.width ?? 0, h = image?.naturalHeight ?? image?.height ?? 0;
      const payload = authoredMipPayload(w, h);
      if (!payload.rgba8) continue;
      result.uploaded++;
      result.rgba8MipBytes += payload.rgba8;
      result.bc7MipBytes += payload.bc7;
      const slot = references.slots.has(texture), shader = references.shader.has(texture);
      const compiled = references.compiled.has(texture), sceneRef = references.sceneTextures.has(texture);
      if (slot) result.slotReferencedUploaded++;
      if (shader) result.shaderReferencedUploaded++;
      if (compiled) result.compiledReferencedUploaded++;
      if (sceneRef) result.sceneReferencedUploaded++;
      if (slot || shader || compiled || sceneRef) {
        result.referencedUploaded++;
        result.referencedRgba8MipBytes += payload.rgba8;
        result.referencedBc7MipBytes += payload.bc7;
      } else {
        result.unreferencedUploaded++;
        result.unreferencedRgba8MipBytes += payload.rgba8;
      }
    }
    return result;
  };
  residencyViews.set(view, sample);
  return () => {
    if (residencyViews.get(view) === sample) residencyViews.delete(view);
    if (audit && uploadAudits.get(scene) === audit) uploadAudits.delete(scene);
  };
}
if (residencyProbe) {
  (globalThis as { __issue128Residency?: () => unknown }).__issue128Residency = () =>
    Object.fromEntries([...residencyViews].map(([view, sample]) => [view, sample()]));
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
  const audit = authoredUploadProbe ? uploadAudits.get(scene) : undefined;
  if (gasGpuSubmissionPending() || !uploadsDrained(renderer)) { uploadPacingStats.deferred++; return false; }
  const start = performance.now();
  let index = 0, bytes = 0;
  do {
    const texture = pending[index++];
    const callStart = performance.now();
    renderer.initTexture(texture);
    uploadPacingStats.maxCallMs = Math.max(uploadPacingStats.maxCallMs, performance.now() - callStart);
    const size = textureUploadBytes(texture);
    bytes += size;
    if (audit && authoredTextures.has(texture)) {
      const property = renderer.properties.get(texture) as { __version?: number; __webglTexture?: unknown };
      if (property.__webglTexture && property.__version === texture.version) audit.noteUpload(texture, size);
    }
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
