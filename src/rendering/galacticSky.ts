import * as THREE from 'three';
import {
  GALACTIC_DISPLAY_CONVENTION, GALACTIC_SKY_MODEL_VERSION, SKY_DERIVED, SKY_MODEL, SKY_QUALITY,
  diffuseFloor, observerGalactocentric, skyEnvironmentKey, skyStars,
  type GalacticSkyRequest, type SkyEnvironmentLayerDescriptor, type SkyQuality
} from '../domain/galacticSky.ts';
import type { LensSky } from './blackHoleLens.ts';
import { prepareSceneAsync } from './scenePreparation.ts';

/**
 * M3 Priority 9 Phase B renderer for the location-aware Milky Way.
 *
 * - The diffuse sky (disk, bulge, dust) is BAKED once per selected location
 *   and quality into a small cube texture by a GLSL mirror of the CPU
 *   reference in `domain/galacticSky.ts`. RGB = sRGB-encoded display colour,
 *   A = emission-weighted dust transmittance used to dim field stars.
 * - The background is a camera-centred sphere (view ROTATION only), so it
 *   follows camera rotation but never translates with the camera, the
 *   simulation clock, warp, LOG/REAL or EXAG/REAL. Cube directions ARE world
 *   directions under the fixed display convention (l0:+Z, l90:+X, N:+Y).
 * - Stars are crisp round points at the same fixed directions.
 * - `renderLensSky` composites the identical sphere + stars into the
 *   black-hole lens cube so lensed and unlensed sky agree spatially.
 * Nothing is regenerated per frame; per-frame cost is one cube lookup per
 * background pixel plus a few thousand points.
 */
export const GALACTIC_SKY_RENDER_VERSION = `galactic-sky-${GALACTIC_SKY_MODEL_VERSION}-precision1`;

/** Issue #106: preserve display RGB and transmittance through diffuse/composite bakes.
 * WebGL2 half-float color attachments require a supported color-buffer extension.
 * Keep the existing byte target on unsupported devices and for a blank sky. */
export function galacticSkyCubeType(needsPrecision: boolean, halfFloatRenderable: boolean) {
  return needsPrecision && halfFloatRenderable ? THREE.HalfFloatType : THREE.UnsignedByteType;
}

export function galacticSkyCubeBytes(size: number, type: ReturnType<typeof galacticSkyCubeType>) {
  return size * size * 6 * (type === THREE.HalfFloatType ? 8 : 4);
}

const f = (value: number) => {
  const text = Number(value).toPrecision(9);
  return /[.eE]/.test(text) ? text : text + '.0';
};

/**
 * Bit-identical GLSL mirror of `hash3`, `valueNoise` and `fbm` in
 * domain/galacticSky.ts, shared by every sky bake (Phase B galaxy, C2 nebula
 * interiors). The text is unchanged from Phase B, so the galaxy shader is too.
 */
export const NOISE_GLSL = `float hash3(ivec3 c) {
  uint h = (uint(c.x) * 0x8da6b343u) ^ (uint(c.y) * 0xd8163841u) ^ (uint(c.z) * 0xcb1ab31fu);
  h ^= h >> 16u; h *= 0x7feb352du; h ^= h >> 15u; h *= 0x846ca68bu; h ^= h >> 16u;
  return float(h) / 4294967296.0;
}
float valueNoise(vec3 p) {
  vec3 i = floor(p); vec3 fr = p - i; vec3 u = fr * fr * (3.0 - 2.0 * fr); ivec3 c = ivec3(i);
  float x00 = mix(hash3(c), hash3(c + ivec3(1, 0, 0)), u.x);
  float x10 = mix(hash3(c + ivec3(0, 1, 0)), hash3(c + ivec3(1, 1, 0)), u.x);
  float x01 = mix(hash3(c + ivec3(0, 0, 1)), hash3(c + ivec3(1, 0, 1)), u.x);
  float x11 = mix(hash3(c + ivec3(0, 1, 1)), hash3(c + ivec3(1, 1, 1)), u.x);
  return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}
float fbm(vec3 p, int octaves) {
  float value = 0.0, amplitude = 0.5, total = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= octaves) break;
    value += amplitude * valueNoise(p); total += amplitude;
    p = p * 2.03 + vec3(17.1, 9.3, 4.7); amplitude *= 0.5;
  }
  return value / total;
}
`;

/**
 * GLSL mirror of domain/galacticSky.ts (keep in lock-step).
 *
 * Phase D: the march length is the `steps` UNIFORM, not a constant. With a
 * constant bound the D3D11 shader compiler behind ANGLE fully unrolled the
 * march (every noise call inlined per step): the first-ever compile took
 * ~1.15 s on the main thread (RTX 4090). A uniform bound keeps one loop body
 * (~0.2 s); the arithmetic is unchanged.
 */
function bakeFragmentShader(octaves: number): string {
  const m = SKY_MODEL, d = SKY_DERIVED;
  return `
precision highp float; precision highp int;
layout(location = 0) out highp vec4 outColor;
uniform vec3 observerG;
uniform float skyFloor; // diffuseFloor(observer) from the CPU reference
uniform int steps; // SKY_QUALITY[quality].steps (uniform loop bound, see above)
varying vec3 vDir;
#define OCTAVES ${octaves}
${NOISE_GLSL}int wrapi(int i, int period) { return i - period * int(floor(float(i) / float(period))); }
float periodicNoise(vec3 p, int period) {
  vec3 i = floor(p); vec3 fr = p - i; vec3 u = fr * fr * (3.0 - 2.0 * fr); ivec3 c = ivec3(i);
  int x0 = wrapi(c.x, period), x1 = wrapi(c.x + 1, period);
  float x00 = mix(hash3(ivec3(x0, c.y, c.z)), hash3(ivec3(x1, c.y, c.z)), u.x);
  float x10 = mix(hash3(ivec3(x0, c.y + 1, c.z)), hash3(ivec3(x1, c.y + 1, c.z)), u.x);
  float x01 = mix(hash3(ivec3(x0, c.y, c.z + 1)), hash3(ivec3(x1, c.y, c.z + 1)), u.x);
  float x11 = mix(hash3(ivec3(x0, c.y + 1, c.z + 1)), hash3(ivec3(x1, c.y + 1, c.z + 1)), u.x);
  return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
}
float periodicFbm(vec3 p, int period, int octaves) {
  float value = 0.0, amplitude = 0.5, total = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= octaves) break;
    value += amplitude * periodicNoise(p, period); total += amplitude;
    p = vec3(p.x * 2.0, p.y * 2.0 + 9.3, p.z * 2.0 + 4.7); period *= 2; amplitude *= 0.5;
  }
  return value / total;
}
float sstep(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float sech2(float x) { float c = cosh(min(abs(x), 40.0)); return 1.0 / (c * c); }
vec3 arms(vec2 g) {
  float r = max(length(g), 1.0); float phi = atan(g.y, g.x);
  float base = ${f(d.armPhase0)} + log(r / ${f(d.armR0)}) / ${f(d.armK)};
  float major = 0.0, minor = 0.0, lane = 0.0;
  for (int j = 0; j < 4; j++) {
    float dd = phi - (base + float(j) * 1.5707963267948966);
    dd -= 6.283185307179586 * floor(dd / 6.283185307179586 + 0.5);
    float across = r * dd * ${f(Math.sin(m.armPitchDeg * Math.PI / 180))};
    float v = exp(-(across * across) / ${f(2 * m.armWidth * m.armWidth)});
    if (j == 0 || j == 2) major = max(major, v); else minor = max(minor, v);
    float inner = across + ${f(m.dustArmInnerOffset)};
    lane = max(lane, exp(-(inner * inner) / ${f(2 * m.dustArmWidth * m.dustArmWidth)}) * ((j == 0 || j == 2) ? 1.0 : 0.6));
  }
  return vec3(major, minor, lane);
}
vec2 spiral(vec2 g) {
  float r = max(length(g), 1.0);
  return vec2(atan(g.y, g.x) - log(r / ${f(d.armR0)}) / ${f(d.armK)}, log(r));
}
float starClouds(vec3 g, vec2 sp) {
  float spiralN = periodicFbm(vec3(sp.x * ${f(m.cloudCells / (2 * Math.PI))}, sp.y / ${f(m.cloudLnCell)} + 31.7, g.z / ${f(m.cloudHeight)} + 5.3), ${m.cloudCells}, 2);
  vec3 c = g * ${f(1 / m.isoCloudScale)};
  float iso = fbm(vec3(c.x + 11.3, c.y + 2.9, c.z + 6.1), 2);
  float n = iso + (spiralN - iso) * sstep(${f(m.spiralR0)}, ${f(m.spiralR1)}, length(g.xy));
  return ${f(m.cloudBase)} + ${f(m.cloudGain)} * sstep(${f(m.cloudLow)}, ${f(m.cloudHigh)}, n);
}
float diskEdge(float r) { return sstep(${f(m.diskEdge + m.diskEdgeWidth)}, ${f(m.diskEdge - m.diskEdgeWidth)}, r); }
vec2 emissivity(vec3 g, vec3 a, vec2 sp) {
  float r = length(g.xy); float edge = diskEdge(r);
  float thin = exp(-r / ${f(m.thinScaleLength)}) * ${f(d.thinNorm)} * sech2(g.z / ${f(m.thinScaleHeight)})
    * (1.0 + ${f(m.majorArmGain)} * a.x + ${f(m.minorArmGain)} * a.y) * starClouds(g, sp);
  float thick = ${f(m.thickWeight)} * exp(-r / ${f(m.thickScaleLength)}) * ${f(d.thickNorm)} * sech2(g.z / ${f(m.thickScaleHeight)});
  float bx = g.x * ${f(d.barCos)} + g.y * ${f(d.barSin)}, by = -g.x * ${f(d.barSin)} + g.y * ${f(d.barCos)};
  float bar = ${f(m.barWeight)} * exp(-length(vec3(bx / ${f(m.barA)}, by / ${f(m.barB)}, g.z / ${f(m.barC)})));
  float nucleus = ${f(m.nucleusWeight)} * exp(-length(g) / ${f(m.nucleusScale)});
  return vec2((thin + thick) * edge, bar + nucleus);
}
float dustDensity(vec3 g, vec3 a, vec2 sp) {
  float r = length(g.xy); float edge = diskEdge(r);
  float spiralN = periodicFbm(vec3(sp.x * ${f(m.dustLaneCells / (2 * Math.PI))}, sp.y / ${f(m.dustLaneLnCell)}, g.z / ${f(m.dustLaneHeight)}), ${m.dustLaneCells}, ${Math.max(2, octaves - 1)});
  float iso = fbm(g * ${f(1 / m.isoDustScale)}, ${Math.max(2, octaves - 1)});
  float n = iso + (spiralN - iso) * sstep(${f(m.spiralR0)}, ${f(m.spiralR1)}, r);
  vec3 b = g * ${f(1 / m.dustBreakScale)};
  float breaks = sstep(${f(m.dustBreakLow)}, ${f(m.dustBreakHigh)}, fbm(vec3(b.x + 3.1, b.y + 7.7, b.z * 2.5), 2));
  float lanes = ${f(m.dustLaneBase)} + ${f(m.dustLaneGain)} * sstep(${f(m.dustLaneLow)}, ${f(m.dustLaneHigh)}, n) * breaks;
  float hole = ${f(m.dustHoleMin)} + ${f(1 - m.dustHoleMin)} * sstep(${f(m.dustHoleR0)}, ${f(m.dustHoleR1)}, r);
  return ${f(m.dustTauPerLy)} * exp(-(r - ${f(d.sunR)}) / ${f(m.dustScaleLength)}) * sech2(g.z / ${f(m.dustScaleHeight)})
    * (1.0 + ${f(m.dustArmGain)} * a.z) * lanes * edge * hole;
}
vec3 displayCurve(vec3 c) {
  float full = dot(c, vec3(0.2126, 0.7152, 0.0722));
  if (!(full > 0.0)) return vec3(0.0);
  float lum = full - skyFloor;
  if (!(lum > 0.0)) return vec3(0.0);
  c *= lum / full;
  float x = clamp((log(lum) / 2.302585092994046 - ${f(m.displayLogBlack)}) / ${f(m.displayLogWhite - m.displayLogBlack)}, 0.0, 1.0);
  float shown = ${f(m.displayMax)} * pow(x, ${f(m.displayGamma)});
  if (!(shown > 0.0)) return vec3(0.0);
  return vec3(shown) + (c * (shown / lum) - vec3(shown)) * ${f(m.displaySaturation)};
}
vec3 srgbEncode(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
void main() {
  vec3 w = normalize(vDir);
  vec3 dir = vec3(w.z, w.x, w.y); // display -> IAU Galactic axes
  float ratio = pow(${f(m.marchEnd / m.marchStart)}, 1.0 / float(steps));
  float s0 = 0.0, s1 = ${f(m.marchStart)}, tau = 0.0, emitted = 0.0, transmitted = 0.0;
  vec3 light = vec3(0.0);
  const vec3 redden = vec3(${f(m.reddening[0])}, ${f(m.reddening[1])}, ${f(m.reddening[2])});
  const vec3 diskColor = vec3(${f(m.diskColor[0])}, ${f(m.diskColor[1])}, ${f(m.diskColor[2])});
  const vec3 bulgeColor = vec3(${f(m.bulgeColor[0])}, ${f(m.bulgeColor[1])}, ${f(m.bulgeColor[2])});
  for (int i = 0; i < steps; i++) {
    float ds = s1 - s0, s = 0.5 * (s0 + s1);
    vec3 g = observerG + dir * s;
    vec3 a = arms(g.xy);
    vec2 sp = spiral(g.xy);
    vec2 e = emissivity(g, a, sp);
    float dust = dustDensity(g, a, sp);
    vec3 t = exp(-(tau + 0.5 * dust * ds) * redden);
    float unresolved = sstep(${f(m.resolvedNear)}, ${f(m.resolvedFar)}, s);
    light += (e.x * ds * diskColor + e.y * ds * bulgeColor) * t * unresolved;
    emitted += (e.x + e.y) * ds; transmitted += (e.x + e.y) * ds * t.g;
    tau += dust * ds; s0 = s1; s1 *= ratio;
  }
  outColor = vec4(srgbEncode(displayCurve(light)), emitted > 0.0 ? transmitted / emitted : 1.0);
}`;
}

const bakeVertexShader = `varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/**
 * A Phase C contribution composited into the same baked cube, so background
 * and lens stay identical. Ownership (C1): the sky calls `build()` for ONE
 * bake and disposes the instance immediately after it, so a layer source can
 * be reused by any number of rebuilds and never holds GPU memory between
 * them. `descriptor.cacheKey` must change whenever the appearance changes.
 */
export interface SkyBakeLayer {
  readonly descriptor: SkyEnvironmentLayerDescriptor;
  /**
   * C3: a full-sphere layer that REPLACES the sky with its own composite of
   * `context.base`. Each composite layer gets its own pass, in array order,
   * whose `base` is the previous pass's result (farther content first, e.g.
   * catalogued nebula volumes, then a planetary-nebula interior around the
   * observer). Non-composite layers (diagnostics) draw over the final pass.
   */
  readonly composite?: boolean;
  /**
   * Phase D: the layer draws with the nebula bake programs that
   * `prewarmNebulaPrograms` compiles in the background. While their
   * first-ever compile is still running in this page session, the scene sky
   * bakes without the layer and adds it once the programs are ready, instead
   * of blocking the main thread on the compile (~0.5 s each, RTX 4090).
   */
  readonly requiresPrewarm?: boolean;
  build(context: SkyBakeContext): SkyBakeLayerInstance;
}
/**
 * What a layer may read while baking (C2): layers draw in later passes over
 * an exact copy of the galaxy-only cube, which they may also sample (e.g. to
 * composite through Phase B's display curve). With several composite layers
 * (C3) each pass reads the previous pass's result. Layers drawn in order of
 * `renderOrder`; a full-sphere layer with NoBlending replaces the copy.
 */
export interface SkyBakeContext {
  /** For layers that pre-render their own (transient) targets before the composite. */
  readonly renderer: THREE.WebGLRenderer;
  readonly base: THREE.CubeTexture;
  readonly quality: GalacticSkyRequest['quality'];
  readonly cubeSize: number;
}
export interface SkyBakeLayerInstance {
  /** Drawn into the composite pass, centred on the observer (radius < 5). */
  readonly object: THREE.Object3D;
  dispose(): void;
}

export interface GalacticSkyStats {
  readonly key: string; readonly positional: boolean; readonly quality: string; readonly reason: string;
  readonly bakeMs: number; readonly starGenerationMs: number; readonly stars: number;
  /** Composite-pass time for Phase C layers (0 without layers), included in bakeMs. */
  readonly layerMs: number;
  readonly cubeSize: number; readonly cubeBytes: number; readonly starBytes: number;
  readonly convention: string; readonly layers: readonly string[];
}

export interface GalacticSky {
  /** Camera-centred background (sphere + stars). Add to the orrery scene. */
  readonly group: THREE.Group;
  readonly cube: THREE.CubeTexture;
  readonly stats: GalacticSkyStats;
  /** Display-encoded lens cube of the identical sky (caller disposes it). */
  renderLensSky(size: number): LensSky;
  dispose(): void;
}

const skyVertexShader = `varying vec3 vDir;
  void main() {
    vDir = position;
    // View ROTATION only: the sky is infinitely far and camera-centred.
    vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
    // Mid-range depth keeps it inside every depth convention (incl. reversed-Z);
    // depth testing and writing are disabled for the sky.
    gl_Position = vec4(p.xy, 0.5 * p.w, p.w);
  }`;
const skyFragmentShader = `layout(location = 0) out highp vec4 outColor;
  uniform samplerCube skyCube; uniform float outputDither; varying vec3 vDir;
  void main() {
    vec3 rgb = texture(skyCube, normalize(vDir)).rgb;
    // Stable, sub-code-value display-space dither: no time or camera seed.
    // Apply only to the displayed background, not the lens cube or dust alpha.
    float n = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
    rgb = clamp(rgb + vec3((n - 0.5) * outputDither / 255.0), 0.0, 1.0);
    outColor = vec4(rgb, 1.0);
  }`;
const starVertexShader = `uniform samplerCube skyCube; uniform float sizeScale, starGain; uniform vec2 viewportSize;
  attribute vec3 starColor; attribute float starSize, starDepth;
  varying vec3 vColor;
  void main() {
    vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
    // Integer point sizes centred on the pixel grid: with MSAA, a 1-px point at
    // a sub-pixel position covers only some samples and its light is split
    // over up to four pixels (v1 lost ~3/4 of faint stars that way).
    float size = max(1.0, floor(starSize * sizeScale + 0.5));
    vec2 pixel = (p.xy / p.w * 0.5 + 0.5) * viewportSize;
    pixel = mod(size, 2.0) > 0.5 ? floor(pixel) + 0.5 : floor(pixel + 0.5);
    gl_Position = vec4(((pixel / viewportSize) * 2.0 - 1.0) * p.w, 0.5 * p.w, p.w);
    // Dust dims distant field stars fully, nearby bright stars only slightly.
    float t = textureLod(skyCube, position, 0.0).a;
    // A small floor keeps the darkest lanes from erasing every field star.
    float extinction = starDepth > 0.5 ? mix(0.12, 1.0, t) : pow(t, 0.15);
    vColor = starColor * extinction * starGain;
    gl_PointSize = size;
  }`;
const starFragmentShader = `layout(location = 0) out highp vec4 outColor;
  varying vec3 vColor;
  void main() {
    vec2 c = gl_PointCoord * 2.0 - 1.0; float r2 = dot(c, c);
    if (r2 > 1.0) discard;
    // Soft round core; values are display-referred (dark background).
    outColor = vec4(pow(vColor * exp(-2.6 * r2), vec3(1.0 / 2.2)), 1.0);
  }`;

function skyMaterial(cube: THREE.CubeTexture | null, outputDither = 1): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, uniforms: { skyCube: { value: cube }, outputDither: { value: outputDither } },
    vertexShader: skyVertexShader, fragmentShader: skyFragmentShader,
    side: THREE.BackSide, depthTest: false, depthWrite: false, toneMapped: false
  });
  material.customProgramCacheKey = () => GALACTIC_SKY_RENDER_VERSION + ':sky';
  return material;
}
function starMaterial(cube: THREE.CubeTexture | null, sizeScale: number): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, uniforms: { skyCube: { value: cube }, sizeScale: { value: sizeScale }, starGain: { value: 1 },
      viewportSize: { value: new THREE.Vector2(1, 1) } },
    vertexShader: starVertexShader, fragmentShader: starFragmentShader,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    depthTest: false, depthWrite: false, toneMapped: false
  });
  material.customProgramCacheKey = () => GALACTIC_SKY_RENDER_VERSION + ':stars';
  return material;
}

/** Star points whose pixel-snapping uses the CURRENT viewport (screen or cube face). */
function starPoints(geometry: THREE.BufferGeometry, material: THREE.ShaderMaterial): THREE.Points {
  const points = new THREE.Points(geometry, material);
  const viewport = new THREE.Vector4();
  points.onBeforeRender = renderer => {
    renderer.getCurrentViewport(viewport);
    (material.uniforms.viewportSize.value as THREE.Vector2).set(Math.max(1, viewport.z), Math.max(1, viewport.w));
  };
  points.frustumCulled = false;
  return points;
}

// ---------------------------------------------------------------------------
// Package B-R (BRA-B-001): prepared, retained bake programs.
//
// The audit traced 386.6 ms (Standard) and 173.7 ms (High) of main-thread
// waiting in `GetProgramiv` inside the Galactic sky cube draw: the bake
// created a NEW ShaderMaterial for every bake and disposed it right after, so
// each bake linked its program synchronously on first use (Three's
// `getUniforms`), outside the asynchronous preparation that ordinary scene
// materials and the nebula prewarm get (ADR-0037, ADR-0032).
//
// Now each renderer keeps ONE small kit: the galaxy bake material per quality
// (2 programs at most), the layer copy material and the two lens-cube
// materials. Their programs are compiled with `prepareSceneAsync`
// (KHR_parallel_shader_compile; never Three r181 `compileAsync`) with a render
// target bound, exactly as the cube draw evaluates them, and the SAME
// material objects are then used by the draw, so the prepared program is the
// one drawn (Three's program cache key includes only "a render target is
// bound" for these materials). Retaining the materials keeps the programs
// alive across bakes (the old code re-linked on every location change).
// Bounded: at most five programs per renderer, created on first need only.
// Without the extension Three reports programs ready immediately and the
// first bake links synchronously (the previous behaviour, measured
// separately as the fallback).
// ---------------------------------------------------------------------------

/** Which bake programs a sky needs: null quality = non-positional (no galaxy pass). */
export interface GalacticSkyProgramNeeds { readonly quality: SkyQuality | null; readonly layers: boolean; readonly lens: boolean }

interface SkyBakeKit {
  readonly renderer: THREE.WebGLRenderer;
  /** 1x1 target bound while compiling: program parameters see "render target bound", like the cube draw. */
  readonly bindTarget: THREE.WebGLRenderTarget;
  readonly sphere: THREE.SphereGeometry;
  readonly bake: Map<number, THREE.ShaderMaterial>;
  copy: THREE.ShaderMaterial | null;
  lensSky: THREE.ShaderMaterial | null;
  lensStar: THREE.ShaderMaterial | null;
  readonly ready: Set<string>;
  readonly pending: Map<string, Promise<void>>;
  disposed: boolean;
}
const kits = new WeakMap<THREE.WebGLRenderer, SkyBakeKit>();
/** QA counters (no behaviour): kit preparations started/ready, and bakes that found a program not yet prepared. */
export const skyProgramStats = { prepares: 0, prepared: 0, unpreparedBakes: 0, failed: 0 };
if (import.meta.env?.DEV) (globalThis as { __skyPrograms?: typeof skyProgramStats }).__skyPrograms = skyProgramStats;

function kitFor(renderer: THREE.WebGLRenderer): SkyBakeKit {
  let kit = kits.get(renderer);
  if (!kit || kit.disposed) {
    kit = { renderer, bindTarget: new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false }), sphere: new THREE.SphereGeometry(5, 64, 32),
      bake: new Map(), copy: null, lensSky: null, lensStar: null, ready: new Set(), pending: new Map(), disposed: false };
    kits.set(renderer, kit);
  }
  return kit;
}
function bakeMaterial(kit: SkyBakeKit, octaves: number): THREE.ShaderMaterial {
  let material = kit.bake.get(octaves);
  if (!material) {
    material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms: { observerG: { value: new THREE.Vector3() }, skyFloor: { value: 0 }, steps: { value: 1 } },
      vertexShader: bakeVertexShader, fragmentShader: bakeFragmentShader(octaves),
      side: THREE.BackSide, depthTest: false, depthWrite: false, toneMapped: false
    });
    kit.bake.set(octaves, material);
  }
  return material;
}
function copyMaterialFor(kit: SkyBakeKit): THREE.ShaderMaterial {
  kit.copy ??= new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, uniforms: { baseCube: { value: null } },
    vertexShader: bakeVertexShader,
    fragmentShader: 'layout(location = 0) out highp vec4 outColor; uniform samplerCube baseCube; varying vec3 vDir;'
      + ' void main() { outColor = texture(baseCube, normalize(vDir)); }',
    side: THREE.BackSide, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false
  });
  return kit.copy;
}
function lensMaterials(kit: SkyBakeKit): { sky: THREE.ShaderMaterial; star: THREE.ShaderMaterial } {
  // Placeholder cube until a bake binds its own; the uniform value never affects the program.
  kit.lensSky ??= skyMaterial(null, 0); // no screen-space dither baked into a direction-space cube
  kit.lensStar ??= starMaterial(null, 0.75);
  return { sky: kit.lensSky, star: kit.lensStar };
}
function variantKeys(needs: GalacticSkyProgramNeeds): string[] {
  const keys: string[] = [];
  if (needs.quality) keys.push('bake:' + SKY_QUALITY[needs.quality].octaves);
  if (needs.layers) keys.push('copy');
  if (needs.lens) keys.push('lens');
  return keys;
}
/** Objects drawing exactly the kit materials for one variant (prepared with a target bound). */
function variantObjects(kit: SkyBakeKit, key: string): THREE.Object3D[] {
  if (key === 'copy') return [new THREE.Mesh(kit.sphere, copyMaterialFor(kit))];
  if (key === 'lens') {
    const { sky, star } = lensMaterials(kit);
    const points = new THREE.BufferGeometry();
    points.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
    points.setAttribute('starColor', new THREE.BufferAttribute(new Float32Array(3), 3));
    points.setAttribute('starSize', new THREE.BufferAttribute(new Float32Array(1), 1));
    points.setAttribute('starDepth', new THREE.BufferAttribute(new Float32Array(1), 1));
    return [new THREE.Mesh(kit.sphere, sky), new THREE.Points(points, star)];
  }
  return [new THREE.Mesh(kit.sphere, bakeMaterial(kit, Number(key.slice(5))))];
}

/** True when every program `needs` names has finished (or failed) asynchronous preparation on this renderer. */
export function galacticSkyProgramsReady(renderer: THREE.WebGLRenderer, needs: GalacticSkyProgramNeeds): boolean {
  const kit = kits.get(renderer);
  if (!kit || kit.disposed) return variantKeys(needs).length === 0;
  return variantKeys(needs).every(key => kit.ready.has(key));
}

/**
 * Compile the bake programs `needs` names without blocking the main thread.
 * Resolves (never rejects) when they are ready, failed (the bake then links
 * synchronously, as before), the kit was released, the context was lost, or
 * `cancelled()` holds. Concurrent callers share one preparation per variant.
 */
export function prepareGalacticSkyPrograms(renderer: THREE.WebGLRenderer, needs: GalacticSkyProgramNeeds,
  cancelled: () => boolean = () => false): Promise<void> {
  const keys = variantKeys(needs);
  if (!keys.length) return Promise.resolve();
  const kit = kitFor(renderer);
  const waits: Promise<void>[] = [];
  for (const key of keys) {
    if (kit.ready.has(key)) continue;
    let pending = kit.pending.get(key);
    if (!pending) {
      skyProgramStats.prepares++;
      const scene = new THREE.Scene();
      const objects = variantObjects(kit, key);
      for (const object of objects) { object.frustumCulled = false; scene.add(object); }
      const previous = renderer.getRenderTarget();
      const stop = () => kit.disposed || renderer.getContext().isContextLost();
      let started: Promise<void>;
      // Program parameters are evaluated synchronously against the bound target.
      renderer.setRenderTarget(kit.bindTarget);
      try {
        started = prepareSceneAsync(renderer, scene, new THREE.PerspectiveCamera(), stop);
      } catch (error) {
        started = Promise.reject(error);
      } finally {
        renderer.setRenderTarget(previous);
      }
      pending = started.then(() => {
        if (!stop()) { kit.ready.add(key); skyProgramStats.prepared++; }
      }, () => { skyProgramStats.failed++; if (!kit.disposed) kit.ready.add(key); }).finally(() => {
        kit.pending.delete(key);
        // Only the throwaway point geometry is owned here; kit materials and the sphere stay.
        for (const object of objects) if ((object as THREE.Points).isPoints) (object as THREE.Points).geometry.dispose();
      });
      kit.pending.set(key, pending);
    }
    waits.push(pending);
  }
  if (!waits.length) return Promise.resolve();
  // Requesters stop waiting when THEY are cancelled; the shared compile continues for the next request.
  return new Promise(resolve => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    void Promise.all(waits).then(finish, finish);
    const poll = () => { if (done) return; if (cancelled()) finish(); else setTimeout(poll, 25); };
    setTimeout(poll, 25);
  });
}

/** Release a renderer's bake kit (its programs go with the materials). Safe to call twice. */
export function releaseGalacticSkyKit(renderer: THREE.WebGLRenderer) {
  const kit = kits.get(renderer);
  if (!kit) return;
  kit.disposed = true;
  kits.delete(renderer);
  for (const material of kit.bake.values()) material.dispose();
  kit.copy?.dispose(); kit.lensSky?.dispose(); kit.lensStar?.dispose();
  kit.sphere.dispose(); kit.bindTarget.dispose();
}

/** Bake (or clear, for non-positional skies) the diffuse cube on the GPU. */
function bakeCube(renderer: THREE.WebGLRenderer, request: GalacticSkyRequest, layers: readonly SkyBakeLayer[]) {
  const q = SKY_QUALITY[request.quality];
  const size = request.positional ? q.cubeSize : 16;
  const kit = kitFor(renderer);
  const needs: GalacticSkyProgramNeeds = { quality: request.positional && request.observer ? request.quality : null, layers: layers.length > 0, lens: false };
  if (!galacticSkyProgramsReady(renderer, needs)) skyProgramStats.unpreparedBakes++;
  // RGB remains display-encoded; this is a storage-precision change, not a
  // color-space, exposure or physical sky-model change. Use one format for
  // every composite pass so an intermediate byte cube cannot reintroduce bands.
  const type = galacticSkyCubeType(request.positional || layers.length > 0,
    renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'));
  const target = new THREE.WebGLCubeRenderTarget(size, {
    type, generateMipmaps: false, depthBuffer: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter
  });
  target.texture.colorSpace = THREE.NoColorSpace;
  const scene = new THREE.Scene();
  if (request.positional && request.observer) {
    // The retained kit material (prepared program), with this location's uniforms.
    const material = bakeMaterial(kit, q.octaves);
    const o = observerGalactocentric(request.observer);
    material.uniforms.observerG.value.set(o.x, o.y, o.z);
    material.uniforms.skyFloor.value = diffuseFloor(request.observer);
    material.uniforms.steps.value = q.steps;
    scene.add(new THREE.Mesh(kit.sphere, material));
  }
  const clear = new THREE.Color(), alpha = renderer.getClearAlpha();
  renderer.getClearColor(clear);
  // Non-positional: black diffuse sky with full transmittance (A = 1).
  renderer.setClearColor(0x000000, 1);
  const started = performance.now();
  let layerMs = 0;
  // Package B-R: no glFinish (a forced GPU completion on the main thread).
  // `bakeMs`/`layerMs` are now CPU submission times; GL command order still
  // guarantees the cube is complete before anything samples it.
  if (!layers.length) {
    new THREE.CubeCamera(0.1, 100, target).update(renderer, scene);
  } else {
    // Pass 1: galaxy only. Then one pass per composite layer (each reading the
    // previous result); the last pass also draws the overlay layers and writes
    // the final cube. Extra cubes exist only during the bake (transient memory).
    const transientCube = () => {
      const rt = new THREE.WebGLCubeRenderTarget(size, {
        type, generateMipmaps: false, depthBuffer: false,
        minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter
      });
      rt.texture.colorSpace = THREE.NoColorSpace;
      return rt;
    };
    let base = transientCube();
    new THREE.CubeCamera(0.1, 100, base).update(renderer, scene);
    const layerStart = performance.now();
    // The retained, prepared kit copy program (same shader as before).
    const copyMaterial = copyMaterialFor(kit);
    const copy = new THREE.Mesh(kit.sphere, copyMaterial);
    copy.renderOrder = -100;
    const composites = layers.filter(layer => layer.composite);
    const overlays = layers.filter(layer => !layer.composite);
    const passes: SkyBakeLayer[][] = composites.length > 1
      ? [...composites.slice(0, -1).map(layer => [layer]), [composites[composites.length - 1], ...overlays]]
      : [layers.slice()];
    passes.forEach((passLayers, i) => {
      const last = i === passes.length - 1;
      const out = last ? target : transientCube();
      copyMaterial.uniforms.baseCube.value = base.texture;
      const composite = new THREE.Scene();
      composite.add(copy);
      const instances = passLayers.map(layer => layer.build({ renderer, base: base.texture, quality: request.quality, cubeSize: size }));
      for (const instance of instances) composite.add(instance.object);
      new THREE.CubeCamera(0.1, 100, out).update(renderer, composite);
      // Layer GPU objects live for this pass only: the result is in the cube.
      // (Deleting GL objects that queued commands still use is safe in GL.)
      for (const instance of instances) { composite.remove(instance.object); instance.dispose(); }
      composite.remove(copy);
      base.dispose();
      if (!last) base = out as THREE.WebGLCubeRenderTarget;
    });
    layerMs = performance.now() - layerStart;
    // The kit keeps the material; drop its reference to this bake's (disposed) cube.
    copyMaterial.uniforms.baseCube.value = null;
  }
  const bakeMs = performance.now() - started;
  renderer.setClearColor(clear, alpha);
  return { target, size, bakeMs, layerMs };
}

/**
 * Build the Galactic sky for one request. The caller adds `group` to the
 * scene and must call `dispose()` (GPU cube, geometry, materials).
 */
export function createGalacticSky(
  renderer: THREE.WebGLRenderer, request: GalacticSkyRequest, layers: readonly SkyBakeLayer[] = []
): GalacticSky {
  const { target, size, bakeMs, layerMs } = bakeCube(renderer, request, layers);
  const startedStars = performance.now();
  const stars = skyStars(request);
  const starGenerationMs = performance.now() - startedStars;
  const pixelRatio = renderer.getPixelRatio();

  const group = new THREE.Group();
  group.name = 'galactic-sky';
  const sphere = new THREE.SphereGeometry(1, 48, 24);
  const sky = new THREE.Mesh(sphere, skyMaterial(target.texture, request.positional || layers.length > 0 ? 1 : 0));
  sky.frustumCulled = false;
  sky.renderOrder = -20;
  const starGeometry = new THREE.BufferGeometry();
  starGeometry.setAttribute('position', new THREE.BufferAttribute(stars.directions, 3));
  starGeometry.setAttribute('starColor', new THREE.BufferAttribute(stars.colors, 3));
  starGeometry.setAttribute('starSize', new THREE.BufferAttribute(stars.sizes, 1));
  starGeometry.setAttribute('starDepth', new THREE.BufferAttribute(stars.depth, 1));
  const points = starPoints(starGeometry, starMaterial(target.texture, pixelRatio));
  points.frustumCulled = false;
  points.renderOrder = -19;
  group.add(sky, points);
  const starBytes = stars.count * (3 + 3 + 1 + 1) * 4;
  const stats: GalacticSkyStats = {
    key: skyEnvironmentKey(request, layers.map(layer => layer.descriptor)), positional: request.positional,
    quality: request.quality, reason: request.reason, bakeMs, layerMs, starGenerationMs, stars: stars.count,
    cubeSize: size, cubeBytes: galacticSkyCubeBytes(size, target.texture.type === THREE.HalfFloatType ? THREE.HalfFloatType : THREE.UnsignedByteType), starBytes,
    convention: GALACTIC_DISPLAY_CONVENTION, layers: layers.map(layer => layer.descriptor.id)
  };
  return {
    group, cube: target.texture, stats,
    renderLensSky(lensSize: number): LensSky {
      const lensTarget = new THREE.WebGLCubeRenderTarget(lensSize, {
        type: THREE.UnsignedByteType, generateMipmaps: true, depthBuffer: false,
        minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter
      });
      lensTarget.texture.colorSpace = THREE.NoColorSpace;
      const scene = new THREE.Scene();
      // Same sphere and stars; star sizes in cube texels (a lens-cube texel
      // spans ~2.5 screen pixels at 1024, so keep points at 1-2 texels).
      // Package B-R: the renderer kit's retained, prepared lens programs
      // (same shaders and sizeScale 0.75 as before), bound to THIS cube.
      const kit = kitFor(renderer);
      if (!galacticSkyProgramsReady(renderer, { quality: null, layers: false, lens: true })) skyProgramStats.unpreparedBakes++;
      const lens = lensMaterials(kit);
      lens.sky.uniforms.skyCube.value = target.texture;
      lens.star.uniforms.skyCube.value = target.texture;
      scene.add(new THREE.Mesh(sphere, lens.sky), starPoints(starGeometry, lens.star));
      const camera = new THREE.CubeCamera(0.1, 100, lensTarget);
      const clear = new THREE.Color(), alpha = renderer.getClearAlpha();
      renderer.getClearColor(clear);
      renderer.setClearColor(0x000000, 1);
      camera.update(renderer, scene);
      renderer.setClearColor(clear, alpha);
      // The kit keeps the materials; release this sky's cube reference.
      lens.sky.uniforms.skyCube.value = null;
      lens.star.uniforms.skyCube.value = null;
      return { texture: lensTarget.texture, bytes: Math.round(lensSize * lensSize * 6 * 4 * 4 / 3),
        encoding: 'display', dispose: () => lensTarget.dispose() };
    },
    dispose() {
      sphere.dispose(); starGeometry.dispose();
      (sky.material as THREE.Material).dispose(); (points.material as THREE.Material).dispose();
      target.dispose();
    }
  };
}
