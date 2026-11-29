import * as THREE from 'three';
import { einsteinImpact, LENS_SHADER_CONSTANTS, lensExtent } from '../domain/blackHoleLens.ts';
import { SCENE_BACKGROUND, SCENE_STAR_COLOR, SCENE_STAR_OPACITY } from './backgroundStars.ts';
import { prepareSceneAsync } from './scenePreparation.ts';

export const BLACK_HOLE_LENS_VERSION = 'black-hole-lens-1';

/**
 * A one-time cube-map copy of a background star field. Stored as linear,
 * premultiplied star colour with alpha = coverage; the lens pass tone-maps and
 * composites it exactly like the scene's transparent star points so the lensed
 * region blends into the undistorted sky. Rendered once, never per frame.
 */
export interface LensSky {
  texture: THREE.CubeTexture; bytes: number; dispose(): void;
  /** 'linear-points' (default): premultiplied star colour + coverage, tone-mapped
   * by the lens like the scene's legacy points. 'display': an opaque cube of
   * the M3 P9 Galactic sky, already display-encoded (shown as is). */
  encoding?: 'linear-points' | 'display';
}

/**
 * Package B-R (BRA-B-001): the lens-cube programs are retained per renderer
 * and compiled asynchronously BEFORE the cube render (the inspector built this
 * cube during scene construction, linking both programs synchronously on
 * first use). The same material objects draw the cube, so the prepared
 * program is the drawn one; a render target is bound while compiling, as for
 * the cube draw. At most two programs per renderer.
 */
interface LensSkyKit {
  readonly bindTarget: THREE.WebGLRenderTarget;
  stars: THREE.ShaderMaterial | null;
  nebula: THREE.ShaderMaterial | null;
  nebulaGeometry: THREE.SphereGeometry | null;
  readonly ready: Set<string>;
  readonly pending: Map<string, Promise<void>>;
  disposed: boolean;
}
const lensKits = new WeakMap<THREE.WebGLRenderer, LensSkyKit>();
function lensKitFor(renderer: THREE.WebGLRenderer): LensSkyKit {
  let kit = lensKits.get(renderer);
  if (!kit || kit.disposed) {
    kit = { bindTarget: new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false }), stars: null, nebula: null, nebulaGeometry: null,
      ready: new Set(), pending: new Map(), disposed: false };
    lensKits.set(renderer, kit);
  }
  return kit;
}
function lensStarMaterial(kit: LensSkyKit): THREE.ShaderMaterial {
  kit.stars ??= new THREE.ShaderMaterial({
    uniforms: { starColor: { value: new THREE.Color(SCENE_STAR_COLOR) }, starAlpha: { value: SCENE_STAR_OPACITY } },
    vertexShader: `attribute float starWeight; varying float vStarWeight;
      void main() { vStarWeight = starWeight; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = starWeight > 3.0 ? 3.0 : starWeight > 1.5 ? 2.0 : 1.0; }`,
    fragmentShader: `uniform vec3 starColor; uniform float starAlpha; varying float vStarWeight;
      void main() { float a = vStarWeight > 1.5 ? 1.0 : starAlpha; gl_FragColor = vec4(starColor * a, a); }`,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    depthTest: false, depthWrite: false, toneMapped: false
  });
  return kit.stars;
}
const lensKeys = (options: { nebula?: boolean }) => options.nebula ? ['stars', 'nebula'] : ['stars'];
/** True when the lens-cube programs for `options` finished (or failed) asynchronous preparation. */
export function lensSkyProgramsReady(renderer: THREE.WebGLRenderer, options: { nebula?: boolean } = {}): boolean {
  const kit = lensKits.get(renderer);
  return !!kit && !kit.disposed && lensKeys(options).every(key => kit.ready.has(key));
}
/** Compile the lens-cube programs without blocking (never rejects; shared per variant). */
export function prepareLensSkyPrograms(renderer: THREE.WebGLRenderer, options: { nebula?: boolean } = {},
  cancelled: () => boolean = () => false): Promise<void> {
  const kit = lensKitFor(renderer);
  const waits: Promise<void>[] = [];
  for (const key of lensKeys(options)) {
    if (kit.ready.has(key)) continue;
    let pending = kit.pending.get(key);
    if (!pending) {
      const scene = new THREE.Scene();
      const probe = new THREE.BufferGeometry();
      if (key === 'stars') {
        probe.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
        probe.setAttribute('starWeight', new THREE.BufferAttribute(new Float32Array(1), 1));
        scene.add(new THREE.Points(probe, lensStarMaterial(kit)));
      } else {
        const { geometry, material } = lensNebula(kit);
        scene.add(new THREE.Mesh(geometry, material));
      }
      for (const child of scene.children) child.frustumCulled = false;
      const stop = () => kit.disposed || renderer.getContext().isContextLost();
      const previous = renderer.getRenderTarget();
      let started: Promise<void>;
      renderer.setRenderTarget(kit.bindTarget);
      try { started = prepareSceneAsync(renderer, scene, new THREE.PerspectiveCamera(), stop); }
      catch (error) { started = Promise.reject(error); }
      finally { renderer.setRenderTarget(previous); }
      pending = started.then(() => { if (!stop()) kit.ready.add(key); }, () => { if (!kit.disposed) kit.ready.add(key); })
        .finally(() => { kit.pending.delete(key); probe.dispose(); });
      kit.pending.set(key, pending);
    }
    waits.push(pending);
  }
  if (!waits.length) return Promise.resolve();
  return new Promise(resolve => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    void Promise.all(waits).then(finish, finish);
    const poll = () => { if (done) return; if (cancelled()) finish(); else setTimeout(poll, 25); };
    setTimeout(poll, 25);
  });
}
/** Release a renderer's lens-cube kit (safe to call twice). */
export function releaseLensSkyKit(renderer: THREE.WebGLRenderer) {
  const kit = lensKits.get(renderer);
  if (!kit) return;
  kit.disposed = true;
  lensKits.delete(renderer);
  kit.stars?.dispose(); kit.nebula?.dispose(); kit.nebulaGeometry?.dispose(); kit.bindTarget.dispose();
}

export function createLensSky(renderer: THREE.WebGLRenderer, positions: Float32Array,
  weights: Float32Array | null, size: number, options: { nebula?: boolean } = {}): LensSky {
  const target = new THREE.WebGLCubeRenderTarget(size, {
    type: THREE.UnsignedByteType, generateMipmaps: true, depthBuffer: false,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter
  });
  target.texture.colorSpace = THREE.NoColorSpace;
  const kit = lensKitFor(renderer);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('starWeight', new THREE.BufferAttribute(weights ?? new Float32Array(positions.length / 3).fill(1), 1));
  const material = lensStarMaterial(kit);
  const scene = new THREE.Scene();
  const points = new THREE.Points(geometry, material);
  points.renderOrder = 1;
  scene.add(points);
  // Inspector studio sky only: a faint ORIGINAL procedural band (not an
  // observed Milky Way) whose continuous structure makes lens warping legible.
  const band = options.nebula ? lensNebula(kit) : null;
  if (band) scene.add(new THREE.Mesh(band.geometry, band.material));
  const camera = new THREE.CubeCamera(1, 3000, target);
  const clear = new THREE.Color(), alpha = renderer.getClearAlpha();
  renderer.getClearColor(clear);
  renderer.setClearColor(0x000000, 0);
  camera.update(renderer, scene);
  renderer.setClearColor(clear, alpha);
  // The kit keeps its materials and band geometry (their programs stay compiled).
  geometry.dispose();
  return { texture: target.texture, bytes: Math.round(size * size * 6 * 4 * 4 / 3), dispose: () => target.dispose() };
}

/** The inspector's original procedural band (kit-retained; shader unchanged). */
function lensNebula(kit: LensSkyKit): { geometry: THREE.SphereGeometry; material: THREE.ShaderMaterial } {
  kit.nebulaGeometry ??= new THREE.SphereGeometry(1500, 64, 32);
  kit.nebula ??= new THREE.ShaderMaterial({
    vertexShader: `varying vec3 vSkyDir; void main() { vSkyDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec3 vSkyDir;
      float skyHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float skyNoise(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(skyHash(i), skyHash(i + vec3(1,0,0)), f.x), mix(skyHash(i + vec3(0,1,0)), skyHash(i + vec3(1,1,0)), f.x), f.y),
          mix(mix(skyHash(i + vec3(0,0,1)), skyHash(i + vec3(1,0,1)), f.x), mix(skyHash(i + vec3(0,1,1)), skyHash(i + vec3(1,1,1)), f.x), f.y), f.z); }
      float skyFbm(vec3 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * skyNoise(p); p *= 2.03; a *= 0.5; } return v; }
      void main() {
        vec3 d = normalize(vSkyDir);
        float lat = dot(d, normalize(vec3(0.3, 1.0, 0.45)));
        float clouds = skyFbm(d * 3.2), fine = skyFbm(d * 9.0 + 3.1);
        float dust = smoothstep(0.48, 0.68, skyFbm(d * 5.5 + 11.0)) * exp(-lat * lat / 0.006);
        float a = exp(-lat * lat / 0.03) * (0.3 + 0.7 * clouds) * (0.55 + 0.45 * fine) * (1.0 - 0.85 * dust) * 0.42 + 0.035 * clouds * clouds;
        a = clamp(a, 0.0, 0.45);
        vec3 tint = mix(vec3(0.28, 0.36, 0.72), vec3(0.9, 0.66, 0.46), smoothstep(0.45, 0.75, clouds));
        gl_FragColor = vec4(tint * a, a);
      }`,
    side: THREE.BackSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    depthTest: false, depthWrite: false, toneMapped: false
  });
  return { geometry: kit.nebulaGeometry, material: kit.nebula };
}

const { WEAK_FIRST, WEAK_SECOND, STRONG_OFFSET } = LENS_SHADER_CONSTANTS;
const vertexShader = `
  uniform vec4 lensRect; uniform float lensFarZ; uniform mat4 lensProjectionInverse; uniform mat4 lensCameraWorld;
  varying vec3 lensRay;
  void main() {
    vec2 ndc = mix(lensRect.xy, lensRect.zw, position.xy);
    vec4 view = lensProjectionInverse * vec4(ndc, 0.5, 1.0);
    // Unnormalized rays interpolate exactly across a perspective quad.
    lensRay = mat3(lensCameraWorld) * (view.xyz / view.w);
    // Far plane: with LessEqual (GreaterEqual when reversed) this pass only
    // touches pixels no scene geometry has written, i.e. empty background.
    gl_Position = vec4(ndc, lensFarZ, 1.0);
  }`;
const fragmentShader = `
  uniform samplerCube lensSky; uniform vec3 lensCenterDir; uniform vec3 lensBackground;
  uniform float lensDistance, lensShadow, lensExtent, lensExposure, lensFullscreen, lensSkyRotation, lensStrength, lensDisplaySky;
  varying vec3 lensRay;
  vec3 lensRRT(vec3 v) { vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
  vec3 lensACES(vec3 color) {
    // Same fitted ACES curve as the renderer applies to the scene's star points.
    const mat3 inputMat = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
    const mat3 outputMat = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
    return clamp(outputMat * lensRRT(inputMat * (color * lensExposure / 0.6)), 0.0, 1.0);
  }
  vec3 lensSRGB(vec3 c) { return mix(c * 12.92, pow(max(c, vec3(0.0)), vec3(0.41666)) * 1.055 - 0.055, step(vec3(0.0031308), c)); }
  float lensDeflect(float u) {
    // Max(second-order weak field, Bozza strong-deflection limit); see domain/blackHoleLens.ts.
    float weak = ${WEAK_FIRST.toFixed(8)} / u + ${WEAK_SECOND.toFixed(8)} / (u * u);
    float strong = -log(max(u - 1.0, 1e-6)) + (${STRONG_OFFSET.toFixed(8)});
    return max(weak, strong);
  }
  void main() {
    vec3 d = normalize(lensRay);
    float ahead = dot(d, lensCenterDir);
    vec3 c = cross(d, lensCenterDir);
    float sinA = length(c);
    // Closest approach of the backward-traced ray (the camera itself if the ray leaves the hole).
    float b = ahead > 0.0 ? lensDistance * sinA : lensDistance;
    if (lensFullscreen < 0.5 && b > lensExtent) discard;
    float alpha = lensFullscreen > 0.5 ? 1.0 : 1.0 - smoothstep(0.85 * lensExtent, lensExtent, b);
    if (lensStrength > 0.0 && ahead > 0.0 && b <= lensShadow) { gl_FragColor = vec4(lensBackground * 0.0, 1.0); return; }
    float bend = 0.0;
    if (lensStrength > 0.0) bend = lensDeflect(max(b / lensShadow, 1.00001)) * lensStrength
      * (1.0 - smoothstep(0.55 * lensExtent, 0.85 * lensExtent, b));
    vec3 toward = sinA > 1e-9 ? normalize(cross(c, d)) : vec3(0.0);
    vec3 sky = d * cos(bend) + toward * sin(bend);
    float cr = cos(lensSkyRotation), sr = sin(lensSkyRotation);
    sky = vec3(cr * sky.x + sr * sky.z, sky.y, -sr * sky.x + cr * sky.z);
    vec4 s = textureCube(lensSky, sky);
    // M3 P9 Galactic sky: the cube already holds the displayed background.
    if (lensDisplaySky > 0.5) { gl_FragColor = vec4(s.rgb, alpha); return; }
    float cover = clamp(s.a, 0.0, 1.0);
    vec3 star = lensSRGB(lensACES(s.rgb / max(s.a, 1e-4)));
    // Composite in display space, as the scene's 0.7-opacity points blend.
    gl_FragColor = vec4(mix(lensBackground, star, cover), alpha);
  }`;

const srgbBytes = (hex: number) => new THREE.Vector3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);

export interface BlackHoleLens {
  mesh: THREE.Mesh;
  update(camera: THREE.PerspectiveCamera, center: THREE.Vector3, shadowRadius: number, viewportHeight: number,
    exposure: number, options?: { skyRotation?: number; strength?: number }): boolean;
  /** Swap the background source (background-mode change) without rebuilding. */
  setSky(sky: LensSky): void;
  dispose(): void;
}

/** Screen-bounded background lens for ONE black hole. Only background sky is
 * deflected; opaque bodies, rings, orbit lines, labels and selection cues are
 * drawn normally on top or in front (they are not ray traced). */
export function createBlackHoleLens(sky: LensSky, options: { fullscreen: boolean; reversedDepth: boolean; background?: number }): BlackHoleLens {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const uniforms = {
    lensSky: { value: sky.texture }, lensRect: { value: new THREE.Vector4(-1, -1, 1, 1) },
    lensFarZ: { value: options.reversedDepth ? 0 : 1 },
    lensProjectionInverse: { value: new THREE.Matrix4() }, lensCameraWorld: { value: new THREE.Matrix4() },
    lensCenterDir: { value: new THREE.Vector3(0, 0, -1) }, lensBackground: { value: srgbBytes(options.background ?? SCENE_BACKGROUND) },
    lensDistance: { value: 1 }, lensShadow: { value: 0 }, lensExtent: { value: 1 }, lensExposure: { value: 1 },
    lensFullscreen: { value: options.fullscreen ? 1 : 0 }, lensSkyRotation: { value: 0 }, lensStrength: { value: 1 },
    lensDisplaySky: { value: sky.encoding === 'display' ? 1 : 0 }
  };
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader,
    transparent: true, depthTest: true, depthWrite: false, depthFunc: THREE.LessEqualDepth, toneMapped: false });
  material.customProgramCacheKey = () => BLACK_HOLE_LENS_VERSION;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  // Transparent pass: after every opaque body, after the starfield (-2), before
  // orbit lines, rings, coronae and other transparent layers (0+).
  mesh.renderOrder = -1;
  mesh.visible = false;
  const relative = new THREE.Vector3(), cameraPosition = new THREE.Vector3(), view = new THREE.Vector3();
  return {
    mesh,
    update(camera, center, shadowRadius, viewportHeight, exposure, extra = {}) {
      camera.updateMatrixWorld();
      cameraPosition.setFromMatrixPosition(camera.matrixWorld);
      relative.copy(center).sub(cameraPosition);
      const distance = relative.length();
      const strength = extra.strength ?? 1;
      if (!(shadowRadius > 0) || !(distance > 0) || !Number.isFinite(distance)) { mesh.visible = false; return false; }
      const extent = lensExtent(shadowRadius, distance);
      const focal = viewportHeight / 2 / Math.tan(camera.fov * Math.PI / 360);
      // Below ~1/3 px the deflection is invisible; skip the pass entirely.
      if (!options.fullscreen && einsteinImpact(shadowRadius, distance) / distance * focal < 0.35) { mesh.visible = false; return false; }
      const rect = uniforms.lensRect.value;
      if (options.fullscreen) rect.set(-1, -1, 1, 1);
      else {
        view.copy(center).applyMatrix4(camera.matrixWorldInverse);
        const depth = -view.z, p = camera.projectionMatrix.elements;
        if (depth - extent <= camera.near) {
          if (depth < 0 && distance > extent) { mesh.visible = false; return false; }
          rect.set(-1, -1, 1, 1);
        } else {
          // Conservative box bound of the lens sphere's perspective projection.
          const bound = (offset: number, scale: number) => [
            scale * (offset - extent) / (offset - extent <= 0 ? depth - extent : depth + extent),
            scale * (offset + extent) / (offset + extent >= 0 ? depth - extent : depth + extent)];
          const [x0, x1] = bound(view.x, p[0]), [y0, y1] = bound(view.y, p[5]);
          if (x0 >= 1 || x1 <= -1 || y0 >= 1 || y1 <= -1) { mesh.visible = false; return false; }
          rect.set(Math.max(-1, x0), Math.max(-1, y0), Math.min(1, x1), Math.min(1, y1));
        }
      }
      uniforms.lensProjectionInverse.value.copy(camera.projectionMatrixInverse);
      uniforms.lensCameraWorld.value.copy(camera.matrixWorld);
      uniforms.lensCenterDir.value.copy(relative).divideScalar(distance);
      uniforms.lensDistance.value = distance; uniforms.lensShadow.value = shadowRadius;
      uniforms.lensExtent.value = extent; uniforms.lensExposure.value = exposure;
      uniforms.lensSkyRotation.value = extra.skyRotation ?? 0; uniforms.lensStrength.value = strength;
      mesh.visible = true;
      return true;
    },
    setSky(next) {
      uniforms.lensSky.value = next.texture;
      uniforms.lensDisplaySky.value = next.encoding === 'display' ? 1 : 0;
    },
    dispose() { geometry.dispose(); material.dispose(); }
  };
}
