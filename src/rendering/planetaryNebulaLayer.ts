/**
 * M3 P9 Phase C2: GLSL bake of a planetary-nebula interior as a SkyBakeLayer.
 *
 * Mirrors `domain/planetaryNebulaInterior.ts` exactly (field with its
 * noise-free early-out, march, and the Phase B display-contract composite);
 * change both together and bump PLANETARY_INTERIOR_RECIPE_VERSION.
 *
 * Two GPU steps, both during a sky bake only (never per frame):
 * 1. the field is marched from the central star into a small half-float cube
 *    (INTERIOR_CUBE_SIZE: linear raw emission RGB + dust transmittance A);
 * 2. a full-resolution sphere in the bake's composite pass samples that cube
 *    and the galaxy-only cube and writes the combined, display-encoded sky.
 * The normal background and the black-hole lens therefore get identical
 * nebula content, and per-frame cost is unchanged. Illustrative art: see the
 * domain module for what is and is not data.
 */
import * as THREE from 'three';
import { SKY_MODEL, type SkyQuality } from '../domain/galacticSky.ts';
import {
  ENHANCED_VISIBILITY, FIELD_SKIP_ENVELOPE, FILAMENT_MAX, INTERIOR_CUBE_SIZE, INTERIOR_MARCH, PLANETARY_INTERIOR_RECIPE_VERSION, familyIndex,
  interiorLuminanceScale, interiorSteps, planetaryInteriorRecipe, type NebulaVisibility, type PlanetaryInteriorRecipe
} from '../domain/planetaryNebulaInterior.ts';
/** A fixed placeholder identity for program prewarm only (never drawn, never a catalogue entry). */
const planetaryInteriorRecipeForPrewarm = () => planetaryInteriorRecipe({ name: 'prewarm', system: 'prewarm', type: 'planetary' });
import { luminanceForSurfaceBrightness } from '../domain/nebulaEnvironment.ts';
import { NOISE_GLSL, type SkyBakeLayer } from './galacticSky.ts';

const f = (value: number) => {
  const text = Number(value).toPrecision(9);
  return /[.eE]/.test(text) ? text : text + '.0';
};

function fieldShader(): string {
  return `
precision highp float; precision highp int;
layout(location = 0) out highp vec4 outColor;
varying vec3 vDir;
uniform vec3 axis, noiseOffset, innerColor, outerColor, haloColor;
uniform vec3 jetAxes[3], jetPerps[3];
uniform float jetCurl;
uniform float shellRadius, ellipticity, shellWidth, innerRatio, innerGain, haloGain, ringPeriod;
uniform float patchScale, patchThreshold, filamentScale, filamentGain, knotScale, knotGain, knotDust, knotTail, knotSwirl, knotDensity;
uniform float lobeLength, lobeWidth, torusRadius, torusDust, jetGain, shellDust;
// One program for every family, jet count and quality (a single first-use
// compile): family/jets/steps are uniforms, not preprocessor variants.
uniform int family, jetCount, steps;
#define MAX_STEPS ${Math.max(...Object.values(INTERIOR_MARCH.steps))}
${NOISE_GLSL}
float sq(float x) { return x * x; }
float sstep(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float shellProfile(float r, float radius, float width) { return exp(-sq((r - radius) / width)); }
// Cometary knot in the cell containing p (mirrors cometKnot): (head, tail).
vec2 cometKnot(vec3 p) {
  ivec3 i = ivec3(floor(p * knotScale)), o = ivec3(floor(noiseOffset));
  if (hash3(i + o) > knotDensity) return vec2(0.0);
  vec3 c = (vec3(i) + 0.5 + 0.34 * (vec3(hash3(i + o + ivec3(101, 0, 0)), hash3(i + o + ivec3(0, 101, 0)), hash3(i + o + ivec3(0, 0, 101))) - 0.5)) / knotScale;
  vec3 rh = normalize(c);
  vec3 cr = cross(axis, rh);
  vec3 tang = dot(cr, cr) > 0.0 ? normalize(cr) : vec3(0.0);
  vec3 dir = normalize(rh + tang * knotSwirl);
  vec3 d = p - c;
  float u = dot(d, dir), d2 = dot(d, d), perp2 = max(0.0, d2 - u * u);
  float hr = 0.07 / knotScale, len = knotTail / knotScale;
  float head = exp(-d2 / (hr * hr));
  float tw = (0.05 + 0.08 * clamp(u / len, 0.0, 1.0)) / knotScale;
  float tail = u > 0.0 && u < len ? exp(-perp2 / (tw * tw)) * (1.0 - u / len) : 0.0;
  return vec2(head, tail);
}
// Mirrors filamentField: warped, two-scale, variable-width, fragmented strands.
float filamentField(vec3 p) {
  vec3 q = vec3(p.x * filamentScale + noiseOffset.y, p.y * filamentScale + noiseOffset.z, p.z * filamentScale + noiseOffset.x);
  vec3 w = vec3(fbm(q * 0.31 + vec3(13.7, 2.1, 7.9), 2), fbm(q * 0.31 + vec3(41.3, 19.4, 3.3), 2), fbm(q * 0.31 + vec3(77.1, 5.6, 29.8), 2)) - 0.5;
  vec3 a = q + 1.7 * w;
  float r1 = max(0.0, 1.0 - abs(fbm(a, 2) - 0.5) * 4.2);
  float sharp = 5.0 + 9.0 * valueNoise(a * 0.23 + vec3(5.5, 1.7, 9.1));
  float frag = sstep(0.32, 0.62, valueNoise(a * 0.47 + vec3(91.7, 23.9, 61.3)));
  float r2 = pow(1.0 - abs(2.0 * valueNoise(a * 1.9 + vec3(33.3, 8.8, 17.4)) - 1.0), 14.0);
  return frag * (pow(r1, sharp) + 0.25 * r2 * (0.2 + 0.8 * r1 * r1));
}
// (inner, outer, masked halo, dust): mirrors interiorField
vec4 field(vec3 p) {
  float r = length(p);
  if (r < 1e-6) return vec4(0.0);
  float z = dot(p, axis), mu = z / r, rho = sqrt(max(0.0, r * r - z * z));
  float a = shellRadius, w = shellWidth;
  float outerBody = 0.0, innerBody = 0.0, halo = 0.0, exactDust = 0.0, noisyDust = 0.0, knotEnv = 0.0, knotDustEnv = 0.0, jetEnv = 0.0;
  if (family == 2) {
  float t = abs(z) / lobeLength;
  float lobe = t < 1.0 ? lobeWidth * 2.2 * sqrt(t) * pow(1.0 - t, 0.7) : 0.0;
  float waist = sstep(0.12, 0.38, abs(mu));
  float wall = t < 1.0 ? shellProfile(rho, lobe, w) / (0.35 + t) * sstep(0.06, 0.22, t) : 0.0;
  float core = 1.4 * shellProfile(r, a * 0.38, w * 0.6) * sq(1.0 / (1.0 + 0.6 * mu * mu));
  outerBody = wall * waist; innerBody = 0.6 * core * waist;
  halo = haloGain * 0.6 * exp(-max(0.0, r - lobeLength) / 0.35) * (r > 0.5 * lobeLength ? 1.0 : 0.0);
  exactDust = torusDust * exp(-sq((rho - torusRadius) / 0.1)) * exp(-sq(z / 0.08));
  } else {
  float radius = a * (1.0 + ellipticity * mu * mu);
  float dilution = sq(a / radius);
  outerBody = shellProfile(r, radius, w) * dilution;
  innerBody = innerGain * shellProfile(r, radius * innerRatio, w * 0.7) * dilution;
  halo = r > radius ? haloGain * exp(-(r - radius) / 0.35) * (0.55 + 0.45 * cos(6.283185307179586 * (r - radius) / ringPeriod)) : 0.0;
  noisyDust = shellDust * shellProfile(r, radius * 1.05, w * 1.3);
  if (family == 1) {
  knotEnv = knotGain * shellProfile(r, radius * 0.97, w * 1.6);
  knotDustEnv = knotDust * shellProfile(r, radius, w * 2.0);
  }
  if (family == 3) for (int k = 0; k < 3; k++) {
    if (k >= jetCount) break;
    vec3 dj = jetAxes[k] * cos(jetCurl * r) + jetPerps[k] * sin(jetCurl * r);
    float off = min(length(p - dj * r), length(p + dj * r));
    float along = sstep(0.12, 0.3, r) * sstep(1.75, 1.3, r);
    jetEnv += jetGain * exp(-sq(off / (0.007 + 0.018 * r))) * along;
    jetEnv += jetGain * 0.9 * exp(-sq(off / 0.035) - sq((r - 1.45) / 0.09));
  }
  }
  if ((outerBody + innerBody) * (0.12 + ${f(FILAMENT_MAX)} * filamentGain) + halo + knotEnv + noisyDust + knotDustEnv + jetEnv < ${f(FIELD_SKIP_ENVELOPE)}) {
    return vec4(0.0, 0.0, 0.0, exactDust);
  }
  vec3 o = noiseOffset;
  float mask = sstep(patchThreshold - 0.045, patchThreshold + 0.045, fbm(p * patchScale + o, 3));
  float innerMask = innerBody > 0.0 ? sstep(patchThreshold - 0.03, patchThreshold + 0.09, fbm(p * patchScale + o + vec3(37.1, 11.9, 23.3), 3)) : 0.0;
  float filament = filamentField(p);
  float dust = exactDust, knots = 0.0, jets = 0.0;
  if (jetEnv > 0.0) jets = jetEnv * (0.3 + 0.7 * sstep(0.3, 0.75, valueNoise(vec3(p.x * 6.0 + o.y * 1.3, p.y * 6.0 + o.z * 1.3, p.z * 6.0 + o.x * 1.3))));
  if (noisyDust > 0.0) dust += noisyDust * sstep(0.5, 0.75, valueNoise(vec3(p.x * 5.0 + o.z, p.y * 5.0 + o.x, p.z * 5.0 + o.y)));
  if (knotEnv > 0.0) { vec2 k = cometKnot(p); knots = knotEnv * (2.2 * k.x + 1.2 * k.y); dust += knotDustEnv * 0.25 * k.y; }
  float fil = 0.12 + filamentGain * filament;
  return vec4(innerBody * (0.02 + 0.98 * innerMask) * fil + jets, outerBody * (0.02 + 0.98 * mask) * fil + knots, halo * mask, dust);
}
void main() {
  vec3 d = normalize(vDir);
  float ds = ${f(INTERIOR_MARCH.extent)} / float(steps);
  float tau = 0.0; vec3 col = vec3(0.0);
  for (int i = 0; i < MAX_STEPS; i++) {
    if (i >= steps) break;
    vec4 fs = field(d * ((float(i) + 0.5) * ds));
    float att = exp(-tau) * ds;
    col += att * (fs.x * innerColor + fs.y * outerColor + fs.z * haloColor);
    tau += fs.w * ds;
  }
  outColor = vec4(col, exp(-tau));
}`;
}

function compositeShader(): string {
  const m = SKY_MODEL;
  return `
precision highp float;
layout(location = 0) out highp vec4 outColor;
varying vec3 vDir;
uniform samplerCube baseCube, nebulaCube;
uniform float lumScale, saturation, peakL;
uniform int enhanced;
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
  vec4 nebula = textureLod(nebulaCube, d, 0.0);
  vec3 col = nebula.rgb; float tr = nebula.a;
  float natural = lumScale * lum(col);
  float Ln = natural, sat = saturation;
  if (enhanced == 1) {
    float x = min(${f(ENHANCED_VISIBILITY.maxRelative)}, natural / peakL);
    float lifted = x > ${f(ENHANCED_VISIBILITY.floor)} ? peakL * ${f(ENHANCED_VISIBILITY.gain)} * pow((x - ${f(ENHANCED_VISIBILITY.floor)}) / ${f(1 - ENHANCED_VISIBILITY.floor)}, ${f(ENHANCED_VISIBILITY.power)}) : 0.0;
    Ln = max(natural, lifted);
    tr = pow(tr, ${f(ENHANCED_VISIBILITY.dustPower)});
    sat = ${f(ENHANCED_VISIBILITY.saturation)};
  }
  // Galaxy luminance above the floor, by inverting Phase B's display curve (black -> 0).
  vec4 base = textureLod(baseCube, d, 0.0);
  vec3 D = srgbDecode(base.rgb);
  float S = lum(D);
  float Lg = S > 0.0 ? pow(10.0, ${f(m.displayLogBlack)} + pow(min(1.0, S / ${f(m.displayMax)}), ${f(1 / m.displayGamma)}) * ${f(m.displayLogWhite - m.displayLogBlack)}) : 0.0;
  float Lgt = Lg * tr, L = Lgt + Ln, outL = shown(L);
  vec3 rgb = vec3(0.0);
  if (L > 0.0 && outL > 0.0) {
    vec3 bg = S > 0.0 ? D / S : vec3(1.0);
    vec3 neb = natural > 0.0 ? vec3(1.0) + (lumScale * col / natural - vec3(1.0)) * sat : vec3(1.0);
    rgb = srgbEncode(max(vec3(0.0), outL * (bg * Lgt + neb * Ln) / L));
  }
  outColor = vec4(rgb, base.a * tr);
}`;
}

const vertexShader = `varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/** Cache key: recipe identity + version + quality (the layer's appearance depends on nothing else). */
export function planetaryInteriorCacheKey(recipe: PlanetaryInteriorRecipe, quality: SkyQuality, visibility: NebulaVisibility = 'natural'): string {
  return `pni${PLANETARY_INTERIOR_RECIPE_VERSION}:${quality}:${visibility}:${recipe.seed.toString(16)}:${recipe.family}:${recipe.name}`;
}

/** Counters and the last nebula-pass timing for native QA. */
export const planetaryInteriorCounters = { builds: 0, disposes: 0, lastFieldMs: 0 };
if (import.meta.env?.DEV) (globalThis as { __planetaryInteriorCounters?: typeof planetaryInteriorCounters }).__planetaryInteriorCounters = planetaryInteriorCounters;

function fieldUniforms(recipe: PlanetaryInteriorRecipe) {
  const v = (p: { x: number; y: number; z: number }) => new THREE.Vector3(p.x, p.y, p.z);
  const c = (rgb: readonly number[]) => new THREE.Vector3(rgb[0], rgb[1], rgb[2]);
  return {
    axis: { value: v(recipe.axis) }, noiseOffset: { value: v(recipe.noiseOffset) },
    innerColor: { value: c(recipe.palette.inner) }, outerColor: { value: c(recipe.palette.outer) }, haloColor: { value: c(recipe.palette.halo) },
    jetAxes: { value: [0, 1, 2].map(i => recipe.jetAxes[i] ? v(recipe.jetAxes[i]) : new THREE.Vector3(0, 1, 0)) },
    jetPerps: { value: [0, 1, 2].map(i => recipe.jetPerps[i] ? v(recipe.jetPerps[i]) : new THREE.Vector3(1, 0, 0)) },
    jetCurl: { value: recipe.jetCurl },
    shellRadius: { value: recipe.shellRadius }, ellipticity: { value: recipe.ellipticity }, shellWidth: { value: recipe.shellWidth },
    innerRatio: { value: recipe.innerRatio }, innerGain: { value: recipe.innerGain }, haloGain: { value: recipe.haloGain },
    ringPeriod: { value: recipe.ringPeriod }, patchScale: { value: recipe.patchScale }, patchThreshold: { value: recipe.patchThreshold },
    filamentScale: { value: recipe.filamentScale }, filamentGain: { value: recipe.filamentGain }, knotScale: { value: recipe.knotScale },
    knotGain: { value: recipe.knotGain }, knotDust: { value: recipe.knotDust }, knotTail: { value: recipe.knotTail },
    knotSwirl: { value: recipe.knotSwirl }, knotDensity: { value: recipe.knotDensity }, lobeLength: { value: recipe.lobeLength },
    lobeWidth: { value: recipe.lobeWidth }, torusRadius: { value: recipe.torusRadius }, torusDust: { value: recipe.torusDust },
    jetGain: { value: recipe.jetGain }, shellDust: { value: recipe.shellDust },
    family: { value: familyIndex(recipe.family) }, jetCount: { value: recipe.jetAxes.length }
  };
}

/** The field material (bake and C3 program prewarm share it, so their program cache keys match). */
function fieldMaterial(recipe: PlanetaryInteriorRecipe, quality: SkyQuality): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, uniforms: { ...fieldUniforms(recipe), steps: { value: interiorSteps(quality) } }, vertexShader,
    fragmentShader: fieldShader(),
    side: THREE.BackSide, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false
  });
  material.customProgramCacheKey = () => `pni-field${PLANETARY_INTERIOR_RECIPE_VERSION}`;
  return material;
}
function compositeMaterial(base: THREE.Texture | null, nebula: THREE.Texture | null, lumScale: number, saturation: number, peakL: number, enhanced: boolean): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { baseCube: { value: base }, nebulaCube: { value: nebula }, lumScale: { value: lumScale }, saturation: { value: saturation },
      peakL: { value: peakL }, enhanced: { value: enhanced ? 1 : 0 } },
    vertexShader, fragmentShader: compositeShader(),
    side: THREE.BackSide, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false
  });
  material.customProgramCacheKey = () => `pni-composite${PLANETARY_INTERIOR_RECIPE_VERSION}`;
  return material;
}
/** C3 prewarm: the two C2 programs with placeholder uniform values (values never affect a program). */
export function planetaryInteriorPrewarmMaterials(): THREE.ShaderMaterial[] {
  const recipe = planetaryInteriorRecipeForPrewarm();
  return [fieldMaterial(recipe, 'enhanced'), compositeMaterial(null, null, 1, recipe.saturation, 1, false)];
}

/** Render the raw nebula field into a transient half-float cube (exported for native parity QA). */
export function renderInteriorField(renderer: THREE.WebGLRenderer, recipe: PlanetaryInteriorRecipe, quality: SkyQuality) {
  const size = INTERIOR_CUBE_SIZE[quality];
  const target = new THREE.WebGLCubeRenderTarget(size, {
    type: THREE.HalfFloatType, generateMipmaps: false, depthBuffer: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter
  });
  target.texture.colorSpace = THREE.NoColorSpace;
  const material = fieldMaterial(recipe, quality);
  const geometry = new THREE.SphereGeometry(4, 64, 32);
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  const clear = new THREE.Color(), alpha = renderer.getClearAlpha();
  renderer.getClearColor(clear);
  renderer.setClearColor(0x000000, 1);
  const started = performance.now();
  new THREE.CubeCamera(0.1, 100, target).update(renderer, scene);
  (renderer.getContext() as WebGL2RenderingContext).finish();
  const ms = performance.now() - started;
  renderer.setClearColor(clear, alpha);
  geometry.dispose(); material.dispose();
  return { target, ms, size };
}

export function createPlanetaryInteriorLayer(recipe: PlanetaryInteriorRecipe, quality: SkyQuality, visibility: NebulaVisibility = 'natural'): SkyBakeLayer {
  const lumScale = interiorLuminanceScale(recipe, quality);
  const peakL = luminanceForSurfaceBrightness(recipe.peakMag);
  return {
    descriptor: { id: 'planetary-interior', kind: 'nebula-interior', cacheKey: planetaryInteriorCacheKey(recipe, quality, visibility), confidence: 'illustrative' },
    // C3: its own composite pass, after (over) any catalogued nebula volumes.
    composite: true,
    // Phase D: field + composite programs come from the background prewarm.
    requiresPrewarm: true,
    build({ renderer, base }) {
      planetaryInteriorCounters.builds++;
      const nebula = renderInteriorField(renderer, recipe, quality);
      planetaryInteriorCounters.lastFieldMs = nebula.ms;
      const material = compositeMaterial(base, nebula.target.texture, lumScale, recipe.saturation, peakL, visibility === 'enhanced');
      const geometry = new THREE.SphereGeometry(4, 64, 32);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = 0; // after the galaxy copy (-100), before diagnostics (10)
      mesh.frustumCulled = false;
      return { object: mesh, dispose() {
        planetaryInteriorCounters.disposes++; geometry.dispose(); material.dispose(); nebula.target.dispose();
      } };
    }
  };
}
