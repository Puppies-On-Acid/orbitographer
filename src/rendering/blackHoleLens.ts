import * as THREE from 'three';
import { einsteinImpact, LENS_SHADER_CONSTANTS, lensExtent, SCHWARZSCHILD_DEFLECTION, SCHWARZSCHILD_DEFLECTION_MANIFEST } from '../domain/blackHoleLens.ts';
import { SCENE_BACKGROUND, SCENE_STAR_COLOR, SCENE_STAR_OPACITY } from './backgroundStars.ts';
import { prepareSceneAsync } from './scenePreparation.ts';

// black-hole-lens-4: the bodies around a hole are lensed from a sharp
// camera-centred view of the strong-lensing zone (up to 1024 px, mipmapped) instead of a low-resolution
// cube seen from the hole, only the bodies behind the hole in that zone are drawn through it, and a neutron
// star's self-luminous disc gets no shadow.
export const BLACK_HOLE_LENS_VERSION = 'black-hole-lens-4';
/** Seventh pass B1: the lensed-body view never exceeds this many texels on a side. */
export const LENS_BODY_MAP_MAX = 1024;
/**
 * Seventh pass B1: side of the lensed-body view for a zone spanning `zonePixels` across on screen: about one
 * texel per screen pixel (images near the Einstein ring are compressed radially, never magnified beyond the
 * screen's own sampling), a power of two between `minimum` and LENS_BODY_MAP_MAX.
 */
export function lensBodyMapSize(zonePixels: number, minimum: number): number {
  let n = minimum;
  while (n < zonePixels && n < LENS_BODY_MAP_MAX) n *= 2;
  return Math.min(Math.max(n, minimum), LENS_BODY_MAP_MAX);
}

/** One body near a lens, world frame: centre, displayed radius and the reach of its rings (0 without). */
export interface LensBodyInput { x: number; y: number; z: number; radius: number; ringReach: number; belts: boolean }
/** Seventh pass B1: which bodies a lens shows only through its lensed images (see OrreryScene). */
export interface LensZoneSelection {
  /** Body-pass radius (scene units at the hole's distance); 0 = no body pass. */
  zone: number;
  /** Indices of the bodies drawn ONLY through the lens (centre behind the hole, wholly inside the zone). */
  taken: number[];
  /** Distance beyond the hole of the most strongly lensed taken body (0 = none). */
  source: number;
  /** Eighth pass B1: tangential magnification of each taken body's brighter image (parallel to `taken`, >= 1). */
  magnification: number[];
}
/** Eighth pass B1: upper bound of the magnification used for level of detail (a body right behind the hole). */
export const LENS_DETAIL_MAX = 16;
/**
 * Eighth pass B1: how much the brighter (outer) lensed image of a body is stretched along the ring, for level of
 * detail only. Thin-lens point source at angular offset beta (here never less than the body's own radius, which
 * bounds it for a body right behind the hole): image at theta = (beta + sqrt(beta^2 + 4 thetaE^2)) / 2, tangential
 * magnification theta / beta. All in scene units at the hole's distance; 1 far from the hole, at most LENS_DETAIL_MAX.
 */
export function lensImageMagnification(offset: number, radius: number, einstein: number): number {
  const beta = Math.max(offset, radius, 1e-12);
  if (!(einstein > 0)) return 1;
  const m = 0.5 + Math.sqrt(0.25 + (einstein / beta) ** 2);
  return Math.min(Math.max(m, 1), LENS_DETAIL_MAX);
}
/**
 * Seventh pass B1: classify bodies around a lens by their REAL centre depth along the camera-hole direction
 * (never by the depth buffer, which adaptive or exaggerated sizes would mislead). A body whose centre lies
 * beyond the hole is behind; one that straddles the hole's depth follows its centre (beyond = lensed only, in
 * front = drawn normally on top). Behind bodies touching the strong-lensing zone (1.6 Einstein radii, where
 * the arcs form, at least 2 shadow radii) are taken, and the zone grows until it wholly contains each taken
 * body (atmosphere margin 1.3 radii, rings) and its primary image (shifted outward by about einstein^2 /
 * offset), capped at 85 % of the lens extent. Bodies hosting asteroid belts are never taken.
 */
export function lensZoneSelection(camera: { x: number; y: number; z: number }, hole: { x: number; y: number; z: number },
  extent: number, einstein: number, shadow: number, bodies: readonly LensBodyInput[]): LensZoneSelection {
  const ax = hole.x - camera.x, ay = hole.y - camera.y, az = hole.z - camera.z, distance = Math.hypot(ax, ay, az);
  if (!(extent > 0) || !(distance > 0)) return { zone: 0, taken: [], source: 0, magnification: [] };
  const nx = ax / distance, ny = ay / distance, nz = az / distance;
  const behind: { index: number; offset: number; reach: number; depth: number; radius: number }[] = [];
  bodies.forEach((b, index) => {
    const vx = b.x - camera.x, vy = b.y - camera.y, vz = b.z - camera.z;
    const along = vx * nx + vy * ny + vz * nz;
    if (!(along > distance)) return;
    // Offset from the axis and displayed reach, projected to the hole's distance.
    const offset = Math.hypot(vx - nx * along, vy - ny * along, vz - nz * along) * distance / along;
    const reach = Math.max(b.radius * 1.3, b.ringReach) * distance / along;
    if (offset - reach > extent || b.belts) return;
    behind.push({ index, offset, reach, depth: along - distance, radius: b.radius * distance / along });
  });
  let zone = Math.min(Math.max(1.6 * einstein, 2 * shadow), 0.85 * extent);
  const taken = new Set<number>();
  for (let pass = 0, grew = true; grew && pass < 8; pass++) {
    grew = false;
    for (const b of behind) {
      if (taken.has(b.index) || b.offset - b.reach >= 1.15 * zone) continue;
      taken.add(b.index);
      const need = Math.min(b.offset + b.reach + einstein * einstein / Math.max(b.offset, einstein), 0.85 * extent);
      if (need > zone) { zone = need; grew = true; }
    }
  }
  // Reference distance: the taken body lensed most strongly (smallest offset in units of its own Einstein
  // radius, which shrinks as sqrt(L / (D + L)) for a body L beyond the hole).
  let best = Infinity, source = 0;
  for (const b of behind) {
    if (!taken.has(b.index)) continue;
    const strength = b.offset / Math.max(einstein * Math.sqrt(b.depth / (distance + b.depth)), 1e-12);
    if (strength < best) { best = strength; source = b.depth; }
  }
  const order = [...taken].sort((a, b) => a - b);
  const magnification = order.map(index => { const b = behind.find(x => x.index === index)!;
    return lensImageMagnification(b.offset, b.radius, einstein * Math.sqrt(b.depth / (distance + b.depth))); });
  return { zone, taken: order, source, magnification };
}

/**
 * Why the Option C body view (a cube before the seventh pass) is flagged `isXRRenderTarget` (three r181):
 * WebGLRenderer chooses a
 * program's tone mapping and output colour space from the CURRENT render target. For an ordinary
 * target it forces NoToneMapping + linear output, i.e. a different program variant for every
 * material drawn into the cube (each a first-use compile, the stall the ADR-0037 path exists to
 * prevent) and linear storage the lens would have to tone-map again. For a target flagged
 * `isXRRenderTarget === true` three uses the screen's tone mapping and the target texture's
 * colour space (sRGB here), so the cube reuses the screen's already-prepared programs and holds
 * display-encoded values the lens composites directly. The flag changes nothing else for a
 * non-XR renderer (renderer.xr is disabled). `tests/issue105Lens.test.ts` pins the three source
 * lines this relies on and fails if an upgrade changes them.
 */
export const LENS_CUBE_SCREEN_PROGRAMS = 'xr-flagged-cube-target-r181';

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
const TABLE = SCHWARZSCHILD_DEFLECTION_MANIFEST;
let tableTexture: THREE.DataTexture | null = null;
/** Shared Float32 deflection table texture (640 x 1, nearest; interpolated with texelFetch). */
function deflectionTexture(): THREE.DataTexture {
  if (tableTexture) return tableTexture;
  tableTexture = new THREE.DataTexture(new Float32Array(SCHWARZSCHILD_DEFLECTION), TABLE.samples, 1, THREE.RedFormat, THREE.FloatType);
  tableTexture.minFilter = tableTexture.magFilter = THREE.NearestFilter; tableTexture.generateMipmaps = false; tableTexture.needsUpdate = true;
  return tableTexture;
}
const vertexShader = `
  uniform vec4 lensRect; uniform float lensFarZ; uniform mat4 lensProjectionInverse; uniform mat4 lensCameraWorld;
  uniform vec4 lensCenterClip; uniform float lensBodyMode;
  varying vec3 lensRay;
  #include <common>
  #include <logdepthbuf_pars_vertex>
  void main() {
    vec2 ndc = mix(lensRect.xy, lensRect.zw, position.xy);
    vec4 view = lensProjectionInverse * vec4(ndc, 0.5, 1.0);
    // Unnormalized rays interpolate exactly across a perspective quad.
    lensRay = mat3(lensCameraWorld) * (view.xyz / view.w);
    // Far plane: with LessEqual (GreaterEqual when reversed) this pass only
    // touches pixels no scene geometry has written, i.e. empty background.
    gl_Position = vec4(ndc, lensFarZ, 1.0);
    // Issue #105 Option C: at the hole's own depth, so bodies BEHIND it are replaced by their lensed
    // images while foreground bodies (depth-tested in front) stay unlensed.
    if (lensBodyMode > 0.5) gl_Position = vec4(ndc * lensCenterClip.w, lensCenterClip.z, lensCenterClip.w);
    #include <logdepthbuf_vertex>
  }`;
const fragmentShader = `
  uniform samplerCube lensSky; uniform vec3 lensCenterDir; uniform vec3 lensBackground;
  uniform sampler2D lensBodies; uniform mat4 lensBodyView; uniform float lensBodyMode; uniform sampler2D lensTable; uniform float lensSourceDistance, lensSelfLuminous;
  #include <logdepthbuf_pars_fragment>
  uniform float lensDistance, lensShadow, lensExtent, lensExposure, lensFullscreen, lensSkyRotation, lensStrength, lensDisplaySky, lensZone;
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
    // Issue #105: exact Schwarzschild deflection from the committed Float64 table (x = ln(u - 1)),
    // Bozza strong limit below and the weak-field series above the table (domain/blackHoleLens.ts).
    float x = log(max(u - 1.0, 1e-30));
    if (x <= ${TABLE.xMin.toFixed(1)}) return -x + (${STRONG_OFFSET.toFixed(8)});
    if (x >= ${TABLE.xMax.toFixed(1)}) return ${WEAK_FIRST.toFixed(8)} / u + ${WEAK_SECOND.toFixed(8)} / (u * u);
    float f = (x - (${TABLE.xMin.toFixed(1)})) / ${(TABLE.xMax - TABLE.xMin).toFixed(1)} * ${(TABLE.samples - 1).toFixed(1)};
    int i = int(min(floor(f), ${(TABLE.samples - 2).toFixed(1)}));
    float w = f - float(i);
    return mix(texelFetch(lensTable, ivec2(i, 0), 0).r, texelFetch(lensTable, ivec2(i + 1, 0), 0).r, w);
  }
  void main() {
    #include <logdepthbuf_fragment>
    vec3 d = normalize(lensRay);
    float ahead = dot(d, lensCenterDir);
    vec3 c = cross(d, lensCenterDir);
    float sinA = length(c);
    // Closest approach of the backward-traced ray (the camera itself if the ray leaves the hole).
    float b = ahead > 0.0 ? lensDistance * sinA : lensDistance;
    if (lensFullscreen < 0.5 && b > lensExtent) discard;
    float alpha = lensFullscreen > 0.5 ? 1.0 : 1.0 - smoothstep(0.85 * lensExtent, lensExtent, b);
    // Seventh pass B1: the body pass covers only the strong-lensing zone (opaque inside, soft 15 % edge); the
    // sky pass below it already shows the lensed sky everywhere in the extent.
    if (lensZone > 0.0) { if (b > 1.15 * lensZone) discard; alpha = min(alpha, 1.0 - smoothstep(lensZone, 1.15 * lensZone, b)); }
    // Seventh pass C1: a neutron star's disc is self-luminous (drawn by its own mesh): no shadow is painted.
    if (lensSelfLuminous > 0.5 && lensStrength > 0.0 && ahead > 0.0 && b <= lensShadow) discard;
    bool inShadow = lensStrength > 0.0 && ahead > 0.0 && b <= lensShadow;
    float bend = 0.0;
    if (lensStrength > 0.0) bend = lensDeflect(max(b / lensShadow, 1.00001)) * lensStrength
      * (1.0 - smoothstep(0.55 * lensExtent, 0.85 * lensExtent, b));
    vec3 toward = sinA > 1e-9 ? normalize(cross(c, d)) : vec3(0.0);
    vec3 sky = d * cos(bend) + toward * sin(bend);
    float cr = cos(lensSkyRotation), sr = sin(lensSkyRotation);
    sky = vec3(cr * sky.x + sr * sky.z, sky.y, -sr * sky.x + cr * sky.z);
    vec4 s = textureCube(lensSky, sky);
    vec3 background;
    // M3 P9 Galactic sky: the cube already holds the displayed background.
    if (lensDisplaySky > 0.5) background = s.rgb;
    else {
      float cover = clamp(s.a, 0.0, 1.0);
      vec3 star = lensSRGB(lensACES(s.rgb / max(s.a, 1e-4)));
      // Composite in display space, as the scene's 0.7-opacity points blend.
      background = mix(lensBackground, star, cover);
    }
    // Issue #105 Option C, seventh pass B1: the bodies behind the hole in the strong-lensing zone, from a
    // display-encoded view rendered at the CAMERA (rotation-only view-projection lensBodyView). A ray that
    // passes the hole at its closest approach (camera + d x ahead x distance) and leaves along the bent
    // direction reaches depth L beyond the hole at camera + d ahead D + bent L; the view is sampled in that
    // direction. Unbent, that is the ray itself for any L, so every body keeps its exact direct position; L
    // (the reference body's distance beyond the hole) only scales the bending, as D_ls / D_s does in the
    // thin-lens equation. Primary and secondary images follow from the exact deflection of each pixel.
    if (lensBodyMode > 0.5) {
      vec3 bent = d * cos(bend) + toward * sin(bend);
      vec3 lookup = lensSourceDistance > 0.0 && ahead > 0.0 ? d * (ahead * lensDistance) + bent * lensSourceDistance : bent;
      vec4 clip = lensBodyView * vec4(lookup, 0.0);
      vec2 uv = clip.xy / max(clip.w, 1e-6) * 0.5 + 0.5;
      float inside = clip.w > 0.0 && all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0))) ? 1.0 : 0.0;
      // Premultiplied: opaque bodies replace the sky, additive glows add, empty texels (alpha 0,
      // black) leave the validated sky lens untouched. Sampled in uniform control flow (mipmaps).
      vec4 body = texture2D(lensBodies, uv) * inside;
      background = background * (1.0 - clamp(body.a, 0.0, 1.0)) + body.rgb;
    }
    gl_FragColor = inShadow ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(background, alpha);
  }`;

const srgbBytes = (hex: number) => new THREE.Vector3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);

export interface BlackHoleLens {
  mesh: THREE.Mesh;
  update(camera: THREE.PerspectiveCamera, center: THREE.Vector3, shadowRadius: number, viewportHeight: number,
    exposure: number, options?: { skyRotation?: number; strength?: number }): boolean;
  /** Swap the background source (background-mode change) without rebuilding. */
  setSky(sky: LensSky): void;
  /**
   * Render the bodies to be lensed (`include`, else every object under
   * `root`, the local system frame; the galactic sky, background stars, orbit lines, sprites, points and
   * camera-dependent volumes/ribbons are always excluded) into a display-encoded view from the CAMERA,
   * aimed at the hole and covering the strong-lensing zone (setZone), with transparent alpha everywhere
   * else; the body pass lenses it at the hole's depth over the sky pass. Uses the screen's own programs (see
   * `LENS_CUBE_SCREEN_PROGRAMS`), so no extra shader variants are compiled. Throttled: re-rendered only when
   * the camera, the zone or an included body moved by more than a quarter texel. Returns false (sky only)
   * when there is nothing to lens.
   */
  captureBodies(renderer: THREE.WebGLRenderer, scene: THREE.Scene, root: THREE.Object3D, camera: THREE.PerspectiveCamera,
    include?: readonly { object: THREE.Object3D; position: THREE.Vector3; radius: number; detail?: number }[]): boolean;
  /** Views rendered by the last captureBodies call (0 = reused; QA/perf diagnostics). */
  readonly lastCaptureFaces: number;
  /** Projected Einstein radius (px) from the last update (0 when hidden). */
  readonly einsteinPixels: number;
  /** Lens extent (scene units at the hole's distance) and camera-hole distance from the last update. */
  readonly extent: number;
  readonly distance: number;
  /** Current lensed-body view size (texels on a side; 0 without one). */
  readonly bodyMapSize: number;
  /** Einstein impact parameter (scene units at the hole) and drawn shadow radius from the last update. */
  readonly einsteinImpact: number;
  readonly shadowRadius: number;
  /** Seventh pass B1: distance beyond the hole of the reference lensed body (0 = far away). */
  setSourceDistance(distance: number): void;
  /** Seventh pass B1: radius (scene units at the hole) of the body pass, the strong-lensing zone. Eighth pass B1:
   * `magnification`, the largest image stretch of the taken bodies, sizes the lensed view (within its cap). */
  setZone(radius: number, camera: THREE.PerspectiveCamera, magnification?: number): void;
  dispose(): void;
}

/** Screen-bounded background lens for ONE black hole. Only background sky is
 * deflected; opaque bodies, rings, orbit lines, labels and selection cues are
 * drawn normally on top or in front (they are not ray traced). */
export function createBlackHoleLens(sky: LensSky, options: { fullscreen: boolean; reversedDepth: boolean; background?: number; bodyCube?: number; selfLuminous?: boolean }): BlackHoleLens {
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
    lensDisplaySky: { value: sky.encoding === 'display' ? 1 : 0 },
    lensBodies: { value: null as THREE.Texture | null }, lensBodyView: { value: new THREE.Matrix4() }, lensBodyMode: { value: 0 }, lensTable: { value: deflectionTexture() },
    lensCenterClip: { value: new THREE.Vector4(0, 0, 0, 1) },
    lensSourceDistance: { value: 0 }, lensSelfLuminous: { value: options.selfLuminous ? 1 : 0 }, lensZone: { value: 0 }
  };
  // Seventh pass B1: the body pass shares every uniform with the sky pass except its mode, zone and rect
  // (same program: no extra shader variant).
  const bodyUniforms = { ...uniforms, lensBodyMode: { value: 1 }, lensZone: { value: 0 }, lensRect: { value: new THREE.Vector4(-1, -1, 1, 1) } };
  const minimumMap = options.bodyCube ?? 0;
  let mapSize = 0;
  // Seventh pass B1: mipmapped, so stretched or compressed images are filtered, never hard blocks.
  // Eighth pass B1: and anisotropic, so images stretched along the ring keep their detail across it (the
  // mipmap level follows the smaller footprint instead of the larger).
  const makeBodyTarget = (size: number, anisotropy: number) => {
    const target = new THREE.WebGLRenderTarget(size, size, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy });
    target.texture.colorSpace = THREE.SRGBColorSpace;
    // Screen-identical programs and display-encoded storage: see LENS_CUBE_SCREEN_PROGRAMS.
    (target as unknown as { isXRRenderTarget: boolean }).isXRRenderTarget = true;
    uniforms.lensBodies.value = target.texture;
    return target;
  };
  let bodyTarget: THREE.WebGLRenderTarget | null = null;
  const bodyCamera = new THREE.PerspectiveCamera(30, 1, 0.01, 1e6);
  let lensExtentNow = 0, lensDistanceNow = 0, einsteinNow = 0, shadowNow = 0, focalNow = 1, detailNow = 1;
  const hidden: THREE.Object3D[] = [];
  const clearColor = new THREE.Color();
  let einsteinPixels = 0, lastFaces = 0;
  // Capture throttling: camera pose, zone and included bodies at the last capture.
  let snapshot = new Float64Array(64), snapshotLength = -1;
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader,
    transparent: true, depthTest: true, depthWrite: false, depthFunc: THREE.LessEqualDepth, toneMapped: false });
  material.customProgramCacheKey = () => BLACK_HOLE_LENS_VERSION;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  // Transparent pass: after every opaque body, after the starfield (-2), before
  // orbit lines, rings, coronae and other transparent layers (0+).
  mesh.renderOrder = -1;
  mesh.visible = false;
  // Seventh pass B1: the body pass, drawn right after the sky pass at the hole's depth over the strong zone
  // only (a child, so it is hidden with the lens and during the cube capture).
  const bodyMaterial = new THREE.ShaderMaterial({ uniforms: bodyUniforms, vertexShader, fragmentShader: material.fragmentShader,
    transparent: true, depthTest: true, depthWrite: false, depthFunc: THREE.LessEqualDepth, toneMapped: false });
  bodyMaterial.customProgramCacheKey = () => BLACK_HOLE_LENS_VERSION;
  const bodyMesh = new THREE.Mesh(geometry, bodyMaterial);
  bodyMesh.frustumCulled = false; bodyMesh.renderOrder = -0.5; bodyMesh.visible = false;
  mesh.add(bodyMesh);
  // Conservative screen rectangle of a sphere of `radius` around the hole (null when off screen).
  const sphereRect = (camera: THREE.PerspectiveCamera, center: THREE.Vector3, radius: number, distance: number, rect: THREE.Vector4): boolean => {
    view.copy(center).applyMatrix4(camera.matrixWorldInverse);
    const depth = -view.z, p = camera.projectionMatrix.elements;
    if (depth - radius <= camera.near) {
      if (depth < 0 && distance > radius) return false;
      rect.set(-1, -1, 1, 1); return true;
    }
    const bound = (offset: number, scale: number) => [
      scale * (offset - radius) / (offset - radius <= 0 ? depth - radius : depth + radius),
      scale * (offset + radius) / (offset + radius >= 0 ? depth - radius : depth + radius)];
    const [x0, x1] = bound(view.x, p[0]), [y0, y1] = bound(view.y, p[5]);
    if (x0 >= 1 || x1 <= -1 || y0 >= 1 || y1 <= -1) return false;
    rect.set(Math.max(-1, x0), Math.max(-1, y0), Math.min(1, x1), Math.min(1, y1));
    return true;
  };
  const centerNow = new THREE.Vector3();
  const relative = new THREE.Vector3(), cameraPosition = new THREE.Vector3(), view = new THREE.Vector3();
  return {
    mesh,
    update(camera, center, shadowRadius, viewportHeight, exposure, extra = {}) {
      camera.updateMatrixWorld();
      cameraPosition.setFromMatrixPosition(camera.matrixWorld);
      relative.copy(center).sub(cameraPosition);
      const distance = relative.length();
      const strength = extra.strength ?? 1;
      bodyMesh.visible = false; einsteinPixels = 0; lensExtentNow = 0; lensDistanceNow = 0; einsteinNow = 0; shadowNow = 0;
      if (!(shadowRadius > 0) || !(distance > 0) || !Number.isFinite(distance)) { mesh.visible = false; return false; }
      const extent = lensExtent(shadowRadius, distance);
      const focal = viewportHeight / 2 / Math.tan(camera.fov * Math.PI / 360);
      // Below ~1/3 px the deflection is invisible; skip the pass entirely.
      einsteinPixels = einsteinImpact(shadowRadius, distance) / distance * focal;
      lensExtentNow = extent; lensDistanceNow = distance; shadowNow = shadowRadius; focalNow = focal;
      einsteinNow = einsteinImpact(shadowRadius, distance); centerNow.copy(center);
      if (!options.fullscreen && einsteinPixels < 0.35) { mesh.visible = false; return false; }
      const rect = uniforms.lensRect.value;
      if (options.fullscreen) rect.set(-1, -1, 1, 1);
      // Conservative box bound of the lens sphere's perspective projection.
      else if (!sphereRect(camera, center, extent, distance, rect)) { mesh.visible = false; return false; }
      uniforms.lensProjectionInverse.value.copy(camera.projectionMatrixInverse);
      uniforms.lensCameraWorld.value.copy(camera.matrixWorld);
      uniforms.lensCenterDir.value.copy(relative).divideScalar(distance);
      uniforms.lensDistance.value = distance; uniforms.lensShadow.value = shadowRadius;
      uniforms.lensExtent.value = extent; uniforms.lensExposure.value = exposure;
      uniforms.lensSkyRotation.value = extra.skyRotation ?? 0; uniforms.lensStrength.value = strength;
      // Clip-space centre for the depth-aware body pass (behind the camera: sky-only).
      uniforms.lensCenterClip.value.set(center.x, center.y, center.z, 1).applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
      mesh.visible = true;
      return true;
    },
    get einsteinPixels() { return einsteinPixels; },
    get lastCaptureFaces() { return lastFaces; },
    get extent() { return mesh.visible ? lensExtentNow : 0; },
    get distance() { return mesh.visible ? lensDistanceNow : 0; },
    get bodyMapSize() { return bodyTarget ? mapSize : 0; },
    get einsteinImpact() { return mesh.visible ? einsteinNow : 0; },
    get shadowRadius() { return mesh.visible ? shadowNow : 0; },
    setSourceDistance(distance) { uniforms.lensSourceDistance.value = distance > 0 && Number.isFinite(distance) ? distance : 0; },
    setZone(radius, camera, magnification = 1) {
      detailNow = Number.isFinite(magnification) ? Math.min(Math.max(magnification, 1), LENS_DETAIL_MAX) : 1;
      const zone = Math.min(Math.max(radius, 0), lensExtentNow);
      bodyUniforms.lensZone.value = zone;
      if (!(zone > 0) || !sphereRect(camera, centerNow, 1.15 * zone, lensDistanceNow, bodyUniforms.lensRect.value)) bodyUniforms.lensZone.value = 0;
    },
    captureBodies(renderer, scene, root, camera, include) {
      lastFaces = 0;
      const zone = bodyUniforms.lensZone.value;
      if (minimumMap <= 0 || !mesh.visible || uniforms.lensCenterClip.value.w <= 0 || !(zone > 0) || (include && !include.length)) { bodyMesh.visible = false; return false; }
      // A view from the camera, aimed at the hole, just covering the zone (and its soft edge).
      const half = Math.min(Math.atan(1.15 * 1.05 * zone / lensDistanceNow), 1.3);
      // Size: about one texel per screen pixel across the zone (grows at once, shrinks only below a quarter).
      // Eighth pass B1: DEVICE pixels (was CSS pixels: 1/DPR too coarse on scaled displays), times the stretch of
      // the most magnified taken image, within the LENS_BODY_MAP_MAX cap.
      const wanted = lensBodyMapSize(2 * Math.tan(half) * focalNow * renderer.getPixelRatio() * detailNow, minimumMap);
      if (!bodyTarget || wanted > mapSize || wanted * 4 <= mapSize) {
        bodyTarget?.dispose();
        mapSize = wanted; bodyTarget = makeBodyTarget(mapSize, renderer.capabilities.getMaxAnisotropy()); snapshotLength = -1;
      }
      const target = bodyTarget;
      // Motion screen: camera pose, zone and every included body, to a quarter texel.
      const tol = 0.25 * 2 * half / mapSize;
      camera.updateMatrixWorld();
      const e = camera.matrixWorld.elements;
      let k = 0, moved = false;
      const record = (value: number, slack: number) => {
        if (k >= snapshot.length) { const grown = new Float64Array(snapshot.length * 2); grown.set(snapshot); snapshot = grown; }
        if (k >= snapshotLength || Math.abs(snapshot[k] - value) > slack) moved = true;
        snapshot[k++] = value;
      };
      record(zone, tol * lensDistanceNow); record(mapSize, 0);
      for (const i of [0, 1, 2, 4, 5, 6, 8, 9, 10]) record(e[i], tol);
      for (const i of [12, 13, 14]) record(e[i], tol * lensDistanceNow);
      for (const b of include ?? []) {
        const dist = Math.hypot(b.position.x - e[12], b.position.y - e[13], b.position.z - e[14]);
        record(b.position.x, tol * dist); record(b.position.y, tol * dist); record(b.position.z, tol * dist); record(b.radius, tol * dist);
        // Eighth pass B1: a change of the body's mesh level (detail) is a new image too.
        record(b.detail ?? 0, 0);
      }
      if (k !== snapshotLength || !include) moved = true;
      snapshotLength = k;
      if (moved) {
        // Only the included bodies (else the whole system frame) are drawn: every other scene child
        // (galactic sky, background stars, nebula layers, lens passes) is hidden, and inside them orbit
        // lines, sprites, points and camera-dependent volumes/ribbons are hidden too.
        hidden.length = 0;
        const keep = include ? new Set(include.map(b => b.object)) : null;
        for (const child of scene.children) if (child !== root && child.visible) hidden.push(child);
        if (keep) for (const child of root.children) if (!keep.has(child) && child.visible) hidden.push(child);
        if (mesh.visible) hidden.push(mesh);
        root.traverseVisible(object => {
          const o = object as THREE.Object3D & { isLine?: boolean; isSprite?: boolean; isPoints?: boolean };
          if (o.isLine || o.isSprite || o.isPoints || o.userData.noLens
            || (o instanceof THREE.Mesh && (o.material as THREE.Material).userData?.noLens)) hidden.push(o);
        });
        for (const o of hidden) o.visible = false;
        const background = scene.background;
        scene.background = null;
        renderer.getClearColor(clearColor);
        const clearAlpha = renderer.getClearAlpha(), autoClear = renderer.autoClear;
        renderer.setClearColor(0x000000, 0); renderer.autoClear = true;
        bodyCamera.position.setFromMatrixPosition(camera.matrixWorld);
        bodyCamera.up.set(e[4], e[5], e[6]);
        bodyCamera.lookAt(centerNow);
        bodyCamera.fov = 2 * half * 180 / Math.PI; bodyCamera.aspect = 1;
        bodyCamera.near = camera.near; bodyCamera.far = camera.far;
        bodyCamera.updateProjectionMatrix(); bodyCamera.updateMatrixWorld(true);
        const previousTarget = renderer.getRenderTarget(), previousFace = renderer.getActiveCubeFace(), previousLevel = renderer.getActiveMipmapLevel();
        renderer.setRenderTarget(target);
        renderer.render(scene, bodyCamera);
        renderer.setRenderTarget(previousTarget, previousFace, previousLevel);
        lastFaces = 1;
        renderer.setClearColor(clearColor, clearAlpha); renderer.autoClear = autoClear;
        scene.background = background;
        for (const o of hidden) o.visible = true;
        // Direction -> clip of the view (w = 0: the view's translation drops out).
        uniforms.lensBodyView.value.multiplyMatrices(bodyCamera.projectionMatrix, bodyCamera.matrixWorldInverse);
      }
      bodyMesh.visible = true;
      return true;
    },
    setSky(next) {
      uniforms.lensSky.value = next.texture;
      uniforms.lensDisplaySky.value = next.encoding === 'display' ? 1 : 0;
    },
    dispose() { geometry.dispose(); material.dispose(); bodyMaterial.dispose(); bodyTarget?.dispose(); }
  };
}
