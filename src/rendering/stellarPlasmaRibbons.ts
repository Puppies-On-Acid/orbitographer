import * as THREE from 'three';
import { MAX_ACTIVE_REGIONS } from '../domain/stellarActivitySchedule.ts';
import { REGION_VEC4 } from '../domain/stellarActivityRuntime.ts';
import type { StellarActivityRuntime } from '../domain/stellarActivityRuntime.ts';
import { activityDraw } from '../domain/stellarActivityProfile.ts';
import { PLASMA_GAINS } from '../domain/stellarAppearanceMode.ts';
import { ACTIVITY_EPOCH_MS, positiveMod, retention } from '../domain/stellarActivityTime.ts';

/**
 * Anchored filaments, prominences, confined/failed
 * eruptions and bounded CME fronts drawn from ONE shared instanced ribbon template.
 *
 * GPU-evaluated: the template holds only (u along, side) pairs; centerlines, widths,
 * travelling emission and the eruption rise/expansion are computed in the vertex shader from
 * per-instance strand recipes and the SAME region uniforms as the photosphere (shared
 * state: strands are anchored at the active-region footpoints). The instance buffer is
 * rebuilt only when the set of regions occupying the packet slots changes (window
 * boundaries / region birth and death), never per frame; per frame only a few uniforms move.
 *
 * Production refinements of the open P1 notes: per-strand anchor jitter inside the spot and
 * seeded spread jitter (the orderly shared-anchor bundle), and brighter, coverage-preserving
 * off-disc emission (dim off-disc filaments). Ribbons are at least ~1.2 px wide with alpha
 * scaled by true coverage, so sub-pixel strands do not shimmer.
 *
 * Optical model: a fixed display proxy (cool dark strands against the disc, warm emission off
 * the disc), NOT line radiative transfer. Depth-tested against the opaque photosphere, never
 * writes depth. No physical irradiance or luminosity change.
 */
// plasma-ribbon-3: thick, threaded, glowing prominences (2.2x wider,
// >= 1.4 px, internal threads, brightest at the base, additive glow off the disc) instead of wires.
// Fifth pass A1 (owner decision 2026-12-15 evening): the fourth pass's ~6x wider sheets were rejected;
// this is the pass-three version restored exactly (geometry, shading and compositing).
export const PLASMA_RIBBON_VERSION = 'plasma-ribbon-3';
export const RIBBON_SEGMENTS = 48;
export const STRANDS_PER_REGION_MAX = 10;
const MAX_INSTANCES = MAX_ACTIVE_REGIONS * STRANDS_PER_REGION_MAX;
/** Strand density-pattern periods (s): divisors of the 2 h block so phases are continuous. */
const STRAND_PERIODS = [720, 900, 1200, 1440, 1800, 2400];
/** Exact full-cycle mean of the travelling density recipe (P1 5F). */
export const STRAND_DENSITY_MEAN = 0.22 + 0.48 * 70 / 256 + 0.3 * 924 / 4096;

function template(): THREE.InstancedBufferGeometry {
  const geometry = new THREE.InstancedBufferGeometry();
  const n = RIBBON_SEGMENTS + 1;
  const u = new Float32Array(n * 2), side = new Float32Array(n * 2), position = new Float32Array(n * 2 * 3);
  for (let i = 0; i < n; i++) { u[2 * i] = u[2 * i + 1] = i / RIBBON_SEGMENTS; side[2 * i] = -1; side[2 * i + 1] = 1; }
  const index: number[] = [];
  for (let i = 0; i < RIBBON_SEGMENTS; i++) { const a = 2 * i; index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
  geometry.setIndex(index);
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('aU', new THREE.BufferAttribute(u, 1));
  geometry.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
  const slot = new THREE.InstancedBufferAttribute(new Float32Array(MAX_INSTANCES), 1);
  const shape = new THREE.InstancedBufferAttribute(new Float32Array(MAX_INSTANCES * 4), 4);
  const flow = new THREE.InstancedBufferAttribute(new Float32Array(MAX_INSTANCES * 4), 4);
  const anchor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_INSTANCES * 4), 4);
  for (const a of [slot, shape, flow, anchor]) a.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('iSlot', slot); geometry.setAttribute('iShape', shape);
  geometry.setAttribute('iFlow', flow); geometry.setAttribute('iAnchor', anchor);
  geometry.instanceCount = 0;
  // Unbounded procedural extent: never frustum-cull on the template's zero-size box.
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 12);
  return geometry;
}

const VERTEX = `#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aU; attribute float aSide; attribute float iSlot;
attribute vec4 iShape; attribute vec4 iFlow; attribute vec4 iAnchor;
uniform vec4 actRegions[${MAX_ACTIVE_REGIONS * REGION_VEC4}];
uniform int actRegionCount;
uniform float ribbonSeconds;
uniform vec4 ribbonGain;     // filament opacity, off-disc emission exponent, filament retention, flare retention
uniform vec3 ribbonCamera;   // camera position in the star's local frame
uniform float ribbonPixels;  // viewport pixels per local unit at unit depth
varying float vEmission; varying float vSide; varying float vOnDisc; varying float vCoverage; varying float vThread;
const float RIB_PI = 3.141592653589793, RIB_TAU = 6.283185307179586;
vec3 strandPoint(vec3 fa, vec3 fb, float width, float height, float erupt, float u) {
  float h = sin(RIB_PI * u);
  float t = u + iShape.y * u * (1.0 - u);
  vec3 n = normalize(cross(fa, fb) + vec3(1e-6, 0.0, 0.0));
  float side = width * h * (iShape.z + iShape.w * sin(RIB_TAU * (2.0 * u + iFlow.x)));
  vec3 dir = normalize(mix(fa, fb, t) + n * side);
  float lift = height * iShape.x * h * (0.93 + 0.07 * sin(RIB_TAU * (u + iFlow.x)));
  lift += erupt * pow(max(h, 0.0), 0.7) * (0.6 + 0.4 * iShape.x);
  return dir * (1.0 + lift);
}
void main() {
  int s = int(iSlot + 0.5);
  vEmission = 0.0; vSide = aSide; vOnDisc = 0.0; vCoverage = 1.0;
  if (s >= actRegionCount) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 cw = actRegions[s * ${REGION_VEC4}], fa4 = actRegions[s * ${REGION_VEC4} + 1], fb4 = actRegions[s * ${REGION_VEC4} + 2];
  vec4 ev = actRegions[s * ${REGION_VEC4} + 3];
  float erupt = ev.y, eruptEmission = ev.z;
  if (fa4.w <= 0.0 && eruptEmission <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  // Per-strand anchor jitter inside the spot (not one shared point).
  vec3 t1a = normalize(cross(fa4.xyz, vec3(0.0, 1.0, 0.0)) + vec3(0.0, 0.0, 1e-6)), t2a = cross(fa4.xyz, t1a);
  vec3 t1b = normalize(cross(fb4.xyz, vec3(0.0, 1.0, 0.0)) + vec3(0.0, 0.0, 1e-6)), t2b = cross(fb4.xyz, t1b);
  vec3 fa = normalize(fa4.xyz + cw.w * 0.12 * (iAnchor.x * t1a + iAnchor.y * t2a));
  vec3 fb = normalize(fb4.xyz + cw.w * 0.12 * (iAnchor.z * t1b + iAnchor.w * t2b));
  float u = aU, du = 1.0 / ${RIBBON_SEGMENTS}.0;
  vec3 p = strandPoint(fa, fb, cw.w, ev.x, erupt, u);
  vec3 q = strandPoint(fa, fb, cw.w, ev.x, erupt, clamp(u + (u < 0.5 ? du : -du), 0.0, 1.0));
  vec3 tangent = normalize((u < 0.5 ? q - p : p - q) + vec3(1e-7));
  // Travelling density (P1 5D), blended to its exact cycle mean when unresolved at warp (5F).
  float phase = fract(ribbonSeconds / iFlow.z + iFlow.x);
  float a = 0.5 + 0.5 * cos(RIB_TAU * (2.0 * u - iFlow.w * phase));
  float b = 0.5 + 0.5 * cos(RIB_TAU * (3.0 * u + iFlow.w * phase + iFlow.x));
  float instant = 0.22 + 0.48 * pow(a, 4.0) + 0.30 * pow(b, 6.0);
  float density = mix(${STRAND_DENSITY_MEAN.toFixed(9)}, instant, ribbonGain.z);
  float envelope = smoothstep(0.0, 0.045, u) * smoothstep(0.0, 0.045, 1.0 - u);
  // Item 6 (owner review): fewer, BROADER strands whose width and brightness vary along their length.
  float width = 2.2 * iFlow.y * cw.w * (0.48 + 0.52 * sin(RIB_PI * u)) * (0.7 + 0.3 * sin(RIB_TAU * (1.3 * u + iFlow.x)) * sin(RIB_TAU * (0.7 * u + 0.37))) * (0.8 + 0.2 * density);
  width *= (1.0 + 1.5 * erupt) * 2.2;
  float strength = max(fa4.w, eruptEmission);
  float emission = strength * iShape.x * (0.13 + 0.63 * density + 0.24 * fb4.w * ribbonGain.w) * envelope;
  if (eruptEmission > 0.0) emission *= mix(1.0, eruptEmission, step(0.05, erupt));
  // Emission fades with height above the photosphere (denser, brighter low legs).
  emission *= exp(-max(length(p) - 1.0, 0.0) * 7.0) * (0.75 + 0.25 * sin(RIB_TAU * (0.9 * u + iFlow.x * 1.7)));
  vThread = iFlow.x * 37.0 + u * 3.0;
  vEmission = clamp(emission, 0.0, 1.0);
  // Camera-facing offset in the local frame, at least ~1.2 px wide (coverage-preserving alpha).
  vec3 toCamera = ribbonCamera - p;
  float dist = max(length(toCamera), 1e-6);
  vec3 offsetDir = normalize(cross(tangent, toCamera / dist) + vec3(1e-7));
  float pixelsPerUnit = ribbonPixels * length(modelMatrix[0].xyz) / max(-(modelViewMatrix * vec4(p, 1.0)).z, 1e-6);
  float minWidth = 1.4 / max(pixelsPerUnit, 1e-6);
  float drawn = max(width, minWidth);
  vCoverage = width / drawn;
  vec3 world = p + offsetDir * drawn * aSide;
  // On the disc when the sight line meets the unit photosphere behind the strand.
  vec3 ray = (p - ribbonCamera) / dist;
  float bq = dot(ribbonCamera, ray), cq = dot(ribbonCamera, ribbonCamera) - 1.0, disc = bq * bq - cq;
  if (disc > 0.0) { float tNear = -bq - sqrt(disc); vOnDisc = tNear > dist ? 1.0 : 0.0; }
  gl_Position = projectionMatrix * modelViewMatrix * vec4(world, 1.0);
  #include <logdepthbuf_vertex>
}`;

const FRAGMENT = `
uniform vec4 ribbonGain;
varying float vEmission; varying float vSide; varying float vOnDisc; varying float vCoverage; varying float vThread;
#include <logdepthbuf_pars_fragment>
void main() {
  #include <logdepthbuf_fragment>
  // Soft-edged strand (no hard rim): Gaussian across the width.
  float s = abs(vSide);
  float profile = exp(-3.2 * s * s) * (1.0 - smoothstep(0.8, 1.0, s));
  // Threaded: a few fine strands across the width (stable per strand, smooth along it).
  profile *= 0.62 + 0.38 * (0.5 + 0.5 * cos(vSide * 8.5 + vThread)) * (0.6 + 0.4 * cos(vSide * 15.0 - vThread * 1.7));
  float e = clamp(vEmission, 0.0, 1.0);
  float shown = vOnDisc > 0.5 ? e : 1.0 - pow(1.0 - e, ribbonGain.y);
  float hot = smoothstep(0.18, 0.73, shown);
  vec3 color = vOnDisc > 0.5 ? vec3(0.23 + 0.77 * hot, 0.12 + 0.62 * hot, 0.10 + 0.38 * hot) : vec3(1.0, 0.30 + 0.38 * hot, 0.16 + 0.27 * hot);
  float alpha = clamp(shown * profile * (vOnDisc > 0.5 ? 0.45 * ribbonGain.x : 0.95), 0.0, 1.0) * vCoverage;
  if (alpha < 0.002) discard;
  // Off the disc the plasma glows (mostly additive); on the disc it stays a dimming filament.
  gl_FragColor = vec4(color * alpha * (vOnDisc > 0.5 ? 1.0 : 2.2), vOnDisc > 0.5 ? alpha : alpha * 0.15);
}`;

export interface PlasmaRibbons {
  mesh: THREE.Mesh;
  geometry: THREE.InstancedBufferGeometry;
  material: THREE.ShaderMaterial;
  /** Per-frame uniforms only; rebuilds instances when the runtime's region set changed. */
  update(utcMs: number, warp: number, enhanced: boolean, transients: boolean, camera: THREE.Camera, viewportHeight: number): void;
  dispose(): void;
}

/** Ribbon renderer bound to one star's activity runtime (shares its region uniform array). */
export function createPlasmaRibbons(runtime: StellarActivityRuntime): PlasmaRibbons | null {
  const m = runtime.profile.magnetic;
  if (m.strands <= 0 || runtime.profile.identity === null) return null;
  const strands = Math.min(STRANDS_PER_REGION_MAX, m.strands);
  const geometry = template();
  const uniforms = {
    actRegions: { value: runtime.regions }, actRegionCount: { value: 0 }, ribbonSeconds: { value: 0 },
    ribbonGain: { value: new THREE.Vector4(PLASMA_GAINS.natural.filamentOpacity, 1.3, 1, 1) },
    ribbonCamera: { value: new THREE.Vector3(0, 0, 10) }, ribbonPixels: { value: 500 }
  };
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true,
    depthTest: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor, side: THREE.DoubleSide, toneMapped: false });
  material.customProgramCacheKey = () => PLASMA_RIBBON_VERSION;
  material.userData.noLens = true; // camera-facing widths use the main camera
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  let builtRevision = -1;
  const inverse = new THREE.Matrix4(), local = new THREE.Vector3();
  const rebuild = () => {
    const slot = geometry.getAttribute('iSlot') as THREE.InstancedBufferAttribute;
    const shape = geometry.getAttribute('iShape') as THREE.InstancedBufferAttribute;
    const flow = geometry.getAttribute('iFlow') as THREE.InstancedBufferAttribute;
    const anchor = geometry.getAttribute('iAnchor') as THREE.InstancedBufferAttribute;
    let n = 0;
    for (let s = 0; s < MAX_ACTIVE_REGIONS; s++) {
      const id = runtime.slotIds[s];
      if (id === null) continue;
      for (let k = 0; k < strands; k++) {
        const d = (key: string) => activityDraw(id, 'strand-' + k, key);
        slot.array[n] = s;
        (shape.array as Float32Array).set([0.55 + 0.45 * d('height'), (d('lean') - 0.5) * 0.42,
          (k / Math.max(1, strands - 1) - 0.5) * 0.58 + (d('spread') - 0.5) * 0.18, 0.025 + 0.065 * d('wave')], n * 4);
        (flow.array as Float32Array).set([d('phase'), 0.006 + 0.014 * d('width'),
          STRAND_PERIODS[Math.floor(d('period') * STRAND_PERIODS.length) % STRAND_PERIODS.length], d('direction') < 0.5 ? -1 : 1], n * 4);
        (anchor.array as Float32Array).set([d('a1') * 2 - 1, d('a2') * 2 - 1, d('b1') * 2 - 1, d('b2') * 2 - 1], n * 4);
        n++;
      }
    }
    for (const a of [slot, shape, flow, anchor]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; }
    geometry.instanceCount = n;
    builtRevision = runtime.setRevision;
  };
  return {
    mesh, geometry, material,
    update(utcMs, warp, enhanced, transients, camera, viewportHeight) {
      if (runtime.setRevision !== builtRevision) rebuild();
      uniforms.actRegionCount.value = runtime.regionCount;
      uniforms.ribbonSeconds.value = positiveMod(utcMs - ACTIVITY_EPOCH_MS, 7_200_000) / 1000;
      const gains = enhanced ? PLASMA_GAINS.enhanced : PLASMA_GAINS.natural;
      const exposure = Math.abs(warp) * 1000 / 30;
      uniforms.ribbonGain.value.set(gains.filamentOpacity, enhanced ? 2.4 : 1.3, retention(exposure, 720000), transients ? runtime.retention[2] : 0);
      mesh.updateWorldMatrix(true, false);
      inverse.copy(mesh.matrixWorld).invert();
      camera.getWorldPosition(local).applyMatrix4(inverse);
      uniforms.ribbonCamera.value.copy(local);
      const proj = (camera as THREE.PerspectiveCamera).projectionMatrix.elements[5];
      uniforms.ribbonPixels.value = viewportHeight * proj / 2;
    },
    dispose() { geometry.dispose(); material.dispose(); }
  };
}
