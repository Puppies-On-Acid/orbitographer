/**
 * M3 P9 Phase C3: GLSL bake of catalogued nebula volumes as one SkyBakeLayer.
 *
 * Mirrors `domain/nebulaVolumes.ts` exactly (field, march, Enhanced mapping,
 * composite); change both together and bump NEBULA_VOLUME_RECIPE_VERSION.
 *
 * Two GPU steps, both during a sky bake only (never per frame):
 * 1. every planned volume is ray-marched from the observer into ONE transient
 *    half-float cube with additive blending (scaled emission RGB + effective
 *    background optical depth in A). Each volume draws only a sphere cap
 *    covering its bounding sphere (the full sphere when the observer is
 *    inside), so cost follows apparent size;
 * 2. a full-resolution composite adds that light to the sky below it through
 *    Phase B's display curve.
 * Background and black-hole lens therefore get identical nebula content and
 * per-frame cost and retained memory are unchanged. One program per step for
 * every family, quality and count (a single first-use compile each).
 */
import * as THREE from 'three';
import { SKY_MODEL, type SkyQuality } from '../domain/galacticSky.ts';
import { luminanceForSurfaceBrightness } from '../domain/nebulaEnvironment.ts';
import {
  NEBULA_VOLUME_RECIPE_VERSION, PLANETARY_SUPPORT, VOLUME_CUBE_SIZE, VOLUME_LUMINANCE_UNIT_MAG, VOLUME_MARCH,
  nebulaVolumeRecipe, supportQ, volumeFamilyIndex, volumeSteps, type PlannedVolume, type VolumeDraw, type VolumePlan
} from '../domain/nebulaVolumes.ts';
import { ENHANCED_VISIBILITY, type NebulaVisibility } from '../domain/planetaryNebulaInterior.ts';
import { NOISE_GLSL, type SkyBakeLayer } from './galacticSky.ts';

const f = (value: number) => {
  const text = Number(value).toPrecision(9);
  return /[.eE]/.test(text) ? text : text + '.0';
};
const E = ENHANCED_VISIBILITY;

function volumeShader(): string {
  return `
precision highp float; precision highp int;
layout(location = 0) out highp vec4 outColor;
varying vec3 vDir;
uniform vec3 center, axU, axV, axW, semi, noiseOffset, colP, colS, colC, coreOff;
uniform float boundR, inner, edgeAmp, supportQ, noiseScale, cloudGain, filamentGain, maskLo, maskHi, coreGain, coreRadius, molDust, dustGain, streak, illumR;
uniform vec4 bowl, lane, blobs[4], plShell, plGains, knots[3], globs[3], slabX, cavity;
uniform vec3 knotGain, waistBend;
uniform float coreDetail;
uniform float globGain;
uniform float plRadius, emission, dustScale, tauFront, behindF, weight, peak, saturation;
uniform int family, blobCount, plShape, enhanced, steps;
#define MAX_STEPS ${Math.max(...Object.values(VOLUME_MARCH.steps))}
${NOISE_GLSL}
float sq(float x) { return x * x; }
float sstep(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// (primary, secondary, core, dust): mirrors planetaryField
vec4 planetaryField(vec3 p) {
  vec3 pu = p / plRadius;
  float r = length(pu);
  if (r >= ${f(PLANETARY_SUPPORT)} || r < 1e-6) return vec4(0.0);
  float z = dot(pu, axW), mu = z / r, rho = sqrt(max(0.0, r * r - z * z));
  float a = plShell.x, wd = plShell.y;
  float outerB, innerB, halo;
  if (plShape == 1) {
    float t = abs(z) / plGains.z;
    float lobe = t < 1.0 ? plGains.w * 2.2 * sqrt(t) * pow(1.0 - t, 0.7) : 0.0;
    float waist = sstep(0.12, 0.38, abs(mu));
    outerB = t < 1.0 ? exp(-sq((rho - lobe) / wd)) / (0.35 + t) * sstep(0.06, 0.22, t) * waist : 0.0;
    innerB = 0.84 * exp(-sq((r - a * 0.38) / (wd * 0.6))) * waist;
    halo = plGains.y * 0.6 * exp(-max(0.0, r - plGains.z) / 0.35);
  } else {
    float radius = a * (1.0 + plShell.z * mu * mu);
    float dil = sq(a / radius);
    outerB = exp(-sq((r - radius) / wd)) * dil;
    innerB = plGains.x * exp(-sq((r - radius * plShell.w) / (wd * 0.7))) * dil;
    halo = r > radius ? plGains.y * exp(-(r - radius) / 0.35) : 0.0;
  }
  float fade = 1.0 - sstep(${f(PLANETARY_SUPPORT * 0.8)}, ${f(PLANETARY_SUPPORT)}, r);
  if ((outerB + innerB + halo) * fade < 1e-5) return vec4(0.0);
  float patchv = 0.35 + 0.65 * sstep(0.3, 0.7, fbm(pu * noiseScale + noiseOffset, 2));
  return vec4(outerB * patchv * fade, halo * fade, innerB * patchv * fade, 0.0);
}
// mirrors volumeField
vec4 field(vec3 p) {
  if (family == 4) return planetaryField(p);
  float lu = dot(p, axU), lv = dot(p, axV), lw = dot(p, axW);
  vec3 nn = vec3(lu, lv, lw) / semi;
  float q = length(nn);
  if (q >= supportQ) return vec4(0.0);
  vec3 n = p * noiseScale + noiseOffset;
  float edge = fbm(n, 3);
  float env;
  if (family == 3) {
    float b = 0.0;
    for (int k = 0; k < 4; k++) {
      if (k >= blobCount) break;
      vec3 db = nn - blobs[k].xyz;
      b += exp(-dot(db, db) / sq(blobs[k].w));
    }
    env = sstep(0.25, 0.9, b + 0.4 * (edge - 0.5)) * (1.0 - sstep(1.0, supportQ, q));
  } else {
    float qn = q * (1.0 + edgeAmp * (edge - 0.5));
    env = 1.0 - sstep(inner, 1.0, qn);
  }
  if (env <= 0.0) return vec4(0.0);
  vec3 w = vec3(valueNoise(n * 0.7 + vec3(3.1, 7.7, 1.3)), valueNoise(n * 0.7 + vec3(11.9, 2.3, 5.1)), valueNoise(n * 0.7 + vec3(6.7, 13.3, 9.7))) - 0.5;
  vec3 m = n + 1.6 * w;
  if (family == 1) { float along = dot(m, axW) * (1.0 - 1.0 / streak); m -= axW * along; }
  float cloud = fbm(m, 3);
  float mask = sstep(maskLo, maskHi, fbm(n * 0.45 + vec3(71.3, 19.7, 43.1), 3));
  float cav = cavity.w > 0.0 ? sstep(0.55 * cavity.w, cavity.w, length(vec3(lu, lv, lw) - cavity.xyz)) : 1.0;
  float body = env * mask * sq(sstep(0.3, 0.85, cloud)) * cav;
  if (family == 2) return vec4(0.0, 0.0, 0.0, dustGain * env * (0.05 + 0.95 * mask) * (0.5 + 0.5 * sstep(0.3, 0.8, cloud)));
  float ridge = 1.0 - abs(2.0 * fbm(m * 2.1 + vec3(19.1, 4.3, 8.8), 2) - 1.0);
  float fil = env * mask * pow(ridge, 7.0) * cav;
  if (family == 1) {
    float illum = 1.0 / (1.0 + dot(p, p) / sq(illumR));
    return vec4(cloudGain * body * illum, filamentGain * fil * sqrt(body) * illum, 0.0, dustGain * body);
  }
  vec3 pc = p - (axU * coreOff.x + axV * coreOff.y + axW * coreOff.z);
  float kc = max(0.0, 1.0 - dot(pc, pc) / sq(coreRadius) * (0.6 + 0.8 * edge));
  float patchy = (0.1 + 0.9 * sstep(0.35, 0.8, cloud)) * (0.25 + 0.75 * ridge * ridge * ridge);
  float detail = coreDetail > 0.0 ? 0.25 + 0.75 * sstep(0.35, 0.7, fbm(n * coreDetail + vec3(13.7, 29.3, 3.9), 2)) : 1.0;
  float core = coreGain * kc * kc * kc * patchy * detail;
  if (waistBend.x > 0.0) core *= 1.0 - waistBend.x * exp(-sq((lv - coreOff.y) / waistBend.y));
  vec3 lp = vec3(lu, lv, lw);
  float knot = 0.0;
  for (int k = 0; k < 3; k++) {
    if (knots[k].w <= 0.0) continue;
    vec3 dk = lp - knots[k].xyz;
    float kk = max(0.0, 1.0 - dot(dk, dk) / sq(knots[k].w) * (0.6 + 0.8 * edge));
    knot += knotGain[k] * kk * kk * kk * patchy;
  }
  float dust = 0.0, front = 0.0;
  if (bowl.x > 0.0) {
    float z = dot(pc, axW), rho2 = max(0.0, dot(pc, pc) - z * z);
    float dz = z - (-bowl.y + bowl.z * rho2);
    float fall = exp(-rho2 / sq(0.35 * semi.x));
    front = bowl.x * exp(-sq(dz / bowl.w)) * fall * sstep(0.35, 0.8, cloud) * mask * detail;
    dust += molDust * sstep(0.0, 2.0 * bowl.w, -dz) * exp(-rho2 / sq(0.6 * semi.x)) * env * (0.4 + 0.6 * mask);
  }
  if (lane.x > 0.0) dust += lane.x * env * pow(1.0 - abs(2.0 * fbm(n * lane.y + vec3(41.3, 7.9, 23.1), 2) - 1.0), 5.0);
  if (lane.z > 0.0) {
    float dv = lv - slabX.y;
    float du = lu - slabX.x - waistBend.z * dv * dv / semi.y, dw = lw - slabX.z;
    dust += lane.z * env * exp(-sq(du / lane.w) - sq(dw / slabX.w)) * (0.4 + 0.6 * valueNoise(n * 1.3 + vec3(5.5)));
  }
  for (int k = 0; k < 3; k++) {
    if (globs[k].w <= 0.0) continue;
    vec3 dg = lp - globs[k].xyz;
    dust += globGain * exp(-dot(dg, dg) / sq(globs[k].w));
  }
  if (family == 3) {
    float rim = 4.0 * env * (1.0 - env);
    dust += dustGain * env * sstep(0.55, 0.8, cloud);
    return vec4(cloudGain * body, filamentGain * fil * (0.3 + rim), core, dust);
  }
  return vec4(cloudGain * body + 0.35 * filamentGain * fil + front + knot, filamentGain * fil, core, dust);
}
// mirrors marchVolumeLocal + volumePixel
void main() {
  vec3 d = normalize(vDir);
  vec3 origin = -center;
  float tc = -dot(origin, d);
  vec3 cx = cross(origin, d);
  float h2 = boundR * boundR - dot(cx, cx);
  if (h2 <= 0.0) { outColor = vec4(0.0); return; }
  float h = sqrt(h2), t0 = max(0.0, tc - h), t1 = tc + h;
  if (t1 <= 0.0) { outColor = vec4(0.0); return; }
  float ds = (t1 - t0) / float(steps);
  float tau = 0.0; vec3 col = vec3(0.0);
  for (int i = 0; i < MAX_STEPS; i++) {
    if (i >= steps) break;
    vec4 fs = field(origin + d * (t0 + (float(i) + 0.5) * ds));
    col += exp(-tau) * ds * (fs.x * colP + fs.y * colS + fs.z * colC);
    tau += fs.w * dustScale * ds;
  }
  vec3 rgb = col * (emission * exp(-tauFront) * weight);
  float L = lum(rgb);
  if (L > 0.0) {
    float Ln = L, sat = saturation;
    if (enhanced == 1) {
      if (peak > 0.0) {
        float x = min(${f(E.maxRelative)}, L / peak);
        float lifted = x > ${f(E.floor)} ? peak * ${f(E.gain)} * pow((x - ${f(E.floor)}) / ${f(1 - E.floor)}, ${f(E.power)}) : 0.0;
        Ln = max(L, lifted);
      }
      sat = ${f(E.saturation)};
    }
    rgb = Ln * (vec3(1.0) + (rgb / L - vec3(1.0)) * sat);
  }
  if (enhanced == 1) tau *= ${f(E.dustPower)};
  float tauEff = -log(max(1e-6, (1.0 - behindF) + behindF * exp(-tau))) * weight;
  outColor = vec4(rgb, tauEff);
}`;
}

function compositeShader(): string {
  const m = SKY_MODEL;
  return `
precision highp float;
layout(location = 0) out highp vec4 outColor;
varying vec3 vDir;
uniform samplerCube baseCube, volumeCube;
uniform float unit;
vec3 srgbDecode(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
vec3 srgbEncode(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float shown(float L) {
  if (!(L > 0.0)) return 0.0;
  float x = clamp((log(L) / 2.302585092994046 - ${f(m.displayLogBlack)}) / ${f(m.displayLogWhite - m.displayLogBlack)}, 0.0, 1.0);
  return ${f(m.displayMax)} * pow(x, ${f(m.displayGamma)});
}
void main() {
  vec3 d = normalize(vDir);
  vec4 v = textureLod(volumeCube, d, 0.0);
  float T = exp(-v.a);
  float Ln = unit * lum(v.rgb);
  vec4 base = textureLod(baseCube, d, 0.0);
  vec3 D = srgbDecode(base.rgb);
  float S = lum(D);
  float Lg = S > 0.0 ? pow(10.0, ${f(m.displayLogBlack)} + pow(min(1.0, S / ${f(m.displayMax)}), ${f(1 / m.displayGamma)}) * ${f(m.displayLogWhite - m.displayLogBlack)}) : 0.0;
  float Lgt = Lg * T, L = Lgt + Ln, outL = shown(L);
  vec3 rgb = vec3(0.0);
  if (L > 0.0 && outL > 0.0) {
    vec3 bg = S > 0.0 ? D / S : vec3(1.0);
    vec3 neb = Ln > 0.0 ? unit * v.rgb / Ln : vec3(1.0);
    rgb = srgbEncode(max(vec3(0.0), outL * (bg * Lgt + neb * Ln) / L));
  }
  outColor = vec4(rgb, base.a * T);
}`;
}

const vertexShader = `varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/** Counters and the last volume-pass timing for native QA. */
export const nebulaVolumeCounters = { builds: 0, disposes: 0, lastVolumeMs: 0, lastVolumes: 0 };
if (import.meta.env?.DEV) (globalThis as { __nebulaVolumeCounters?: typeof nebulaVolumeCounters }).__nebulaVolumeCounters = nebulaVolumeCounters;

function volumeUniforms(draw: VolumeDraw, quality: SkyQuality, visibility: NebulaVisibility) {
  const r = draw.recipe, s = r.shape, pl = s.planetary;
  const v3 = (p: { x: number; y: number; z: number }) => new THREE.Vector3(p.x, p.y, p.z);
  const a3 = (a: readonly number[]) => new THREE.Vector3(a[0], a[1], a[2]);
  return {
    center: { value: v3(draw.center) }, axU: { value: v3(r.u) }, axV: { value: v3(r.v) }, axW: { value: v3(r.w) },
    semi: { value: a3(s.semiAxes) }, noiseOffset: { value: v3(r.noiseOffset) },
    colP: { value: a3(r.palette.primary) }, colS: { value: a3(r.palette.secondary) }, colC: { value: a3(r.palette.core) },
    coreOff: { value: a3(s.coreOffset) },
    boundR: { value: r.boundRadius }, inner: { value: s.inner }, edgeAmp: { value: s.edgeNoise }, supportQ: { value: supportQ(s) }, noiseScale: { value: s.noiseScale },
    cloudGain: { value: s.cloudGain }, filamentGain: { value: s.filamentGain }, maskLo: { value: s.maskLo }, maskHi: { value: s.maskHi },
    coreGain: { value: s.coreGain }, coreRadius: { value: s.coreRadius },
    molDust: { value: s.molDust }, dustGain: { value: s.dustGain }, streak: { value: s.streak }, illumR: { value: s.illumRadius },
    bowl: { value: new THREE.Vector4(s.bowlGain, s.bowlDepth, s.bowlCurv, s.bowlWidth) },
    lane: { value: new THREE.Vector4(s.laneGain, s.laneScale, s.slabGain, s.slabWidth) },
    blobs: { value: [0, 1, 2, 3].map(i => s.blobs[i] ? new THREE.Vector4(...s.blobs[i]) : new THREE.Vector4(0, 0, 0, 1)) },
    blobCount: { value: s.blobs.length },
    knots: { value: [0, 1, 2].map(i => s.knots[i] ? new THREE.Vector4(s.knots[i][0], s.knots[i][1], s.knots[i][2], s.knots[i][3]) : new THREE.Vector4(0, 0, 0, 0)) },
    knotGain: { value: new THREE.Vector3(...[0, 1, 2].map(i => s.knots[i]?.[4] ?? 0)) },
    globs: { value: [0, 1, 2].map(i => s.globules[i] ? new THREE.Vector4(...s.globules[i]) : new THREE.Vector4(0, 0, 0, 0)) },
    globGain: { value: s.globuleGain }, cavity: { value: new THREE.Vector4(...s.cavity) },
    slabX: { value: new THREE.Vector4(s.slabOffset[0], s.slabOffset[1], s.slabOffset[2], s.slabDepth) },
    waistBend: { value: new THREE.Vector3(s.coreWaist[0], s.coreWaist[1], s.slabBend) }, coreDetail: { value: s.coreDetail },
    plRadius: { value: pl.radius }, plShape: { value: pl.shape },
    plShell: { value: new THREE.Vector4(pl.shellRadius, pl.shellWidth, pl.ellipticity, pl.innerRatio) },
    plGains: { value: new THREE.Vector4(pl.innerGain, pl.haloGain, pl.lobeLength, pl.lobeWidth) },
    emission: { value: draw.scale.emission }, dustScale: { value: draw.scale.dust }, tauFront: { value: draw.tauFront },
    behindF: { value: draw.behindFraction }, weight: { value: draw.weight }, peak: { value: draw.scale.peak },
    saturation: { value: r.saturation }, family: { value: volumeFamilyIndex(r.family) },
    enhanced: { value: visibility === 'enhanced' ? 1 : 0 }, steps: { value: volumeSteps(quality) }
  };
}

/**
 * Geometry covering one volume as seen from the observer: the full sphere when
 * inside its bounding sphere, otherwise a cap around its direction with a
 * small margin (cost follows apparent size).
 */
function coverGeometry(draw: VolumeDraw, cubeSize: number): THREE.BufferGeometry {
  const c = draw.center, d = Math.hypot(c.x, c.y, c.z), R = draw.recipe.boundRadius;
  if (d <= R * 1.02) return new THREE.SphereGeometry(4, 48, 24);
  const margin = 3 * (Math.PI / 2) / cubeSize;
  const alpha = Math.min(Math.PI, Math.asin(Math.min(1, R / d)) + margin);
  const geometry = new THREE.SphereGeometry(4, 48, 16, 0, Math.PI * 2, 0, alpha);
  geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(c.x / d, c.y / d, c.z / d)));
  return geometry;
}

function volumeMaterial(draw: VolumeDraw, quality: SkyQuality, visibility: NebulaVisibility, fragmentShader = volumeShader()): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, uniforms: volumeUniforms(draw, quality, visibility), vertexShader, fragmentShader,
    side: THREE.DoubleSide, depthTest: false, depthWrite: false, toneMapped: false,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    blendEquationAlpha: THREE.AddEquation, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor
  });
  material.customProgramCacheKey = () => `nv-volume${NEBULA_VOLUME_RECIPE_VERSION}`;
  return material;
}
function volumeCompositeMaterial(base: THREE.Texture | null, volumes: THREE.Texture | null, unit: number): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { baseCube: { value: base }, volumeCube: { value: volumes }, unit: { value: unit } },
    vertexShader, fragmentShader: compositeShader(),
    side: THREE.BackSide, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false
  });
  material.customProgramCacheKey = () => `nv-composite${NEBULA_VOLUME_RECIPE_VERSION}`;
  return material;
}
/** Prewarm: the two C3 programs with placeholder uniform values (values never affect a program). */
export function nebulaVolumePrewarmMaterials(): THREE.ShaderMaterial[] {
  const recipe = nebulaVolumeRecipe({ name: 'Orion Nebula', system: 'prewarm', type: 'real', position: { x: 0, y: 0, z: 1000 } });
  if (!recipe) return [];
  const draw: VolumeDraw = { recipe, scale: { emission: 0, dust: 1, peak: 0, achievedMean: 0 }, center: { x: 0, y: 0, z: 1000 }, tauFront: 0, behindFraction: 1, weight: 0 };
  return [volumeMaterial(draw, 'enhanced', 'natural'), volumeCompositeMaterial(null, null, 1)];
}

/** Ray-march every planned volume into a transient half-float cube (exported for native parity QA). */
export function renderVolumeAccumulation(renderer: THREE.WebGLRenderer, volumes: readonly PlannedVolume[], quality: SkyQuality, visibility: NebulaVisibility) {
  const size = VOLUME_CUBE_SIZE[quality];
  const target = new THREE.WebGLCubeRenderTarget(size, {
    type: THREE.HalfFloatType, generateMipmaps: false, depthBuffer: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter
  });
  target.texture.colorSpace = THREE.NoColorSpace;
  const scene = new THREE.Scene();
  const owned: { dispose(): void }[] = [];
  const fragmentShader = volumeShader();
  for (const draw of volumes) {
    const material = volumeMaterial(draw, quality, visibility, fragmentShader);
    const geometry = coverGeometry(draw, size);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    scene.add(mesh);
    owned.push(geometry, material);
  }
  const clear = new THREE.Color(), alpha = renderer.getClearAlpha();
  renderer.getClearColor(clear);
  renderer.setClearColor(0x000000, 0);
  const started = performance.now();
  new THREE.CubeCamera(0.1, 100, target).update(renderer, scene);
  (renderer.getContext() as WebGL2RenderingContext).finish();
  const ms = performance.now() - started;
  renderer.setClearColor(clear, alpha);
  owned.forEach(item => item.dispose());
  return { target, ms, size };
}

export function nebulaVolumeCacheKey(plan: VolumePlan, quality: SkyQuality, visibility: NebulaVisibility): string {
  return `${plan.key}|${quality}|${visibility}`;
}

/** The C3 layer: null when nothing is planned (no rebuild, no pass). */
export function createNebulaVolumeLayer(plan: VolumePlan, quality: SkyQuality, visibility: NebulaVisibility = 'natural'): SkyBakeLayer | null {
  if (!plan.volumes.length) return null;
  const unit = luminanceForSurfaceBrightness(VOLUME_LUMINANCE_UNIT_MAG);
  return {
    descriptor: { id: 'nebula-volumes', kind: 'nebula-exterior', cacheKey: nebulaVolumeCacheKey(plan, quality, visibility), confidence: 'illustrative' },
    composite: true,
    // Phase D: volume + composite programs come from the background prewarm.
    requiresPrewarm: true,
    build({ renderer, base }) {
      nebulaVolumeCounters.builds++;
      const acc = renderVolumeAccumulation(renderer, plan.volumes, quality, visibility);
      nebulaVolumeCounters.lastVolumeMs = acc.ms;
      nebulaVolumeCounters.lastVolumes = plan.volumes.length;
      const material = volumeCompositeMaterial(base, acc.target.texture, unit);
      const geometry = new THREE.SphereGeometry(4, 64, 32);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = 0;
      mesh.frustumCulled = false;
      return { object: mesh, dispose() {
        nebulaVolumeCounters.disposes++; geometry.dispose(); material.dispose(); acc.target.dispose();
      } };
    }
  };
}
