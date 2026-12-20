import * as THREE from 'three';
import { OPAQUE_SPHERES_GLSL, opaqueSphereUniforms, prepareOpaqueSpheres, STELLAR_DITHER_GLSL } from './stellarGlow.ts';

// stellar-volume-13: no per-pixel jitter (it left a regular
// cross-hatch with no resolve pass); a CONTINUOUS step count (no contour bands where the integer
// count jumped); absorption only along rays that cover the star (never darker than the sky).
// stellar-volume-17 (ninth pass): the march ends at the first other displayed opaque body (shared opaque spheres).
export const VOLUME_VERSION = 'stellar-volume-17';
/** Upper bound on ray-march samples per pixel (GLSL loop bound). Only the
 * fine-grained winds use more than 28 (close views; see `volumeSteps`). */
export const VOLUME_MAX_STEPS = 36;
/** Wind kinds: smooth noise, mean-preserving anti-aliasing, more close-up steps. */
const WIND_KINDS: ReadonlySet<VolumeKind> = new Set(['wind', 'radiative-wind', 'o-wind']);

/**
 * Ray-march samples for a projected outer radius (px). Unchanged for dust and
 * atmospheres; the fine-grained winds get more samples when large on screen,
 * where their clumps would otherwise be undersampled (grain/"pixel stepping").
 */
export function volumeSteps(kind: VolumeKind, projectedPixels: number): number {
  const base = projectedPixels < 12 ? 8 : projectedPixels < 60 ? 16 : projectedPixels < 160 ? 24 : 30;
  return WIND_KINDS.has(kind) && projectedPixels >= 160 ? VOLUME_MAX_STEPS : base;
}

/**
 * Mean values of the wind clump/streak terms over the baked noise read with
 * the smooth sampler (Monte Carlo, 4e5 samples; see the M5 Package C review).
 * Unresolved features fade TOWARD these means, so averaging out sub-step or
 * sub-pixel structure keeps the wind's overall brightness.
 */
export const WIND_TERM_MEANS = Object.freeze({ wrClump: 0.769, wrFilament: 1.233, bClump: 0.475, bStreak: 1.096, oClump: 0.293, oStreak: 1.104 });
/**
 * O-wind brightness calibration (base-vs-branch A/B at fixed views): with the
 * grain removed the tone shoulder 1 - exp(-radiance) no longer loses mean
 * brightness to variance (Jensen), so the smoother wind came out ~11 % brighter.
 * With this factor the close and distant A/B views are within -2 % of the
 * owner-approved brightness. A display calibration, not a physical quantity.
 */
export const O_WIND_BRIGHTNESS_CALIBRATION = 0.78;

/** Density models; selected per program at compile time (VOL_KIND_F). */
export const VOLUME_KIND = {
  wind: 0, 'thin-dust': 1, 'detached-shell': 2, 'dusty-envelope': 3, 'dust-puffs': 4, 'ejecta-nebula': 5, 'dust-arcs': 6,
  'extended-atmosphere': 7, 'radiative-wind': 8, 'atmospheric-haze': 9,
  // Cool giants; the dust/no-dust variants share a density model (volClump).
  'sparse-outflow': 10, 'molecular-atmosphere': 11, 'molecular-dust': 11, 'supergiant-plumes': 12, 'plumes-dust': 12,
  'o-wind': 13,
  // Classical Be-like decretion disk (conditional, Hot & compact).
  'decretion-disk': 14
} as const;
export type VolumeKind = keyof typeof VOLUME_KIND;

export interface VolumeSpec {
  kind: VolumeKind;
  /** Bounding radius (local stellar radii) and inner radius of material. */
  outer: number;
  inner: number;
  seed: number;
  density: number;
  /** Emission strength (winds/nebulae); 0 for pure scattering dust. */
  emission: number;
  /** Extinction per unit density (dust absorbs strongly, winds barely). */
  extinction: number;
  clump: number;
  filament: number;
  turbulence: number;
  anisotropy: number;
  colorInner: number;
  colorOuter: number;
}

/**
 * Shared baked noise: a tileable 64^3 RGBA8 volume holding four independent
 * smooth value-noise fields (lattice period 32 units, two texels per lattice
 * cell, smoothstep-interpolated on the CPU, trilinear on the GPU). One fetch
 * replaces eight procedural hashes, which keeps the ray march affordable
 * alongside the game. Deterministic (integer hash), built once, never disposed.
 */
const NOISE_TEXELS = 64, NOISE_PERIOD = 32;
let sharedNoise: THREE.Data3DTexture | null = null;
export function volumeNoiseTexture() {
  if (sharedNoise) return sharedNoise;
  const P = NOISE_PERIOD, N = NOISE_TEXELS;
  const lattice = new Float32Array(P * P * P * 4);
  for (let i = 0; i < lattice.length; i++) {
    let h = Math.imul(i ^ 0x5bd1e995, 2654435761) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
    lattice[i] = ((h ^ (h >>> 13)) >>> 0) / 4294967296;
  }
  const at = (x: number, y: number, z: number, c: number) => lattice[((((z % P) * P + (y % P)) * P + (x % P)) << 2) + c];
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const data = new Uint8Array(N * N * N * 4);
  const scale = P / N;
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const fx = x * scale, fy = y * scale, fz = z * scale;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    const tx = smooth(fx - ix), ty = smooth(fy - iy), tz = smooth(fz - iz);
    for (let c = 0; c < 4; c++) {
      const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
      const v = lerp(
        lerp(lerp(at(ix, iy, iz, c), at(ix + 1, iy, iz, c), tx), lerp(at(ix, iy + 1, iz, c), at(ix + 1, iy + 1, iz, c), tx), ty),
        lerp(lerp(at(ix, iy, iz + 1, c), at(ix + 1, iy, iz + 1, c), tx), lerp(at(ix, iy + 1, iz + 1, c), at(ix + 1, iy + 1, iz + 1, c), tx), ty), tz);
      data[(((z * N + y) * N + x) << 2) + c] = Math.round(v * 255);
    }
  }
  const texture = new THREE.Data3DTexture(data, N, N, N);
  texture.format = THREE.RGBAFormat; texture.type = THREE.UnsignedByteType;
  texture.minFilter = THREE.LinearFilter; texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.unpackAlignment = 1; texture.generateMipmaps = false; texture.needsUpdate = true;
  sharedNoise = texture;
  return texture;
}

/**
 * M5 Package C (ORR-082): C2-smooth read of the baked noise. The texture holds
 * only two texels per lattice cell, so plain trilinear filtering is piecewise
 * LINEAR between texels; high-frequency, contrast-sharpened reads (|2n-1|,
 * squared streaks, narrow smoothsteps) then show creases on the texel grid,
 * i.e. the blocky "pixel stepping" seen close to bright winds. Remapping the
 * fractional texel coordinate through a quintic before the single hardware
 * fetch makes the interpolation smooth for the same cost (one fetch).
 * Same value range and statistics as `volNoise` at texel centres.
 */
export const GLSL_SMOOTH_NOISE_FN = `
  float volNoiseS(vec3 x) {
    vec3 u = x * ${(NOISE_TEXELS / NOISE_PERIOD).toFixed(6)} - 0.5;
    vec3 i = floor(u), f = u - i;
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    return textureLod(volNoiseTex, (i + f + 0.5) * ${(1 / NOISE_TEXELS).toFixed(6)}, 0.0).r;
  }`;
/** Standalone declaration for materials outside the ray march (jets, streams, disks). */
export const GLSL_SMOOTH_NOISE = `
  uniform highp sampler3D volNoiseTex;
  ${GLSL_SMOOTH_NOISE_FN}`;

const GLSL_NOISE = `
  // Explicit LOD: fetches sit in divergent control flow, where implicit
  // derivatives are undefined (D3D/ANGLE showed hard sector artefacts).
  uniform highp sampler3D volNoiseTex;
  ${GLSL_SMOOTH_NOISE_FN}
  float volNoise(vec3 x) { return textureLod(volNoiseTex, x * ${(1 / NOISE_PERIOD).toFixed(6)}, 0.0).r; }
  float volFbm(vec3 p) { return volNoise(p) * 0.55 + volNoise(p * 2.07 + 5.3) * 0.3 + volNoise(p * 4.31 + 9.1) * 0.15; }
  float volFbm2(vec3 p) { return volNoise(p) * 0.65 + volNoise(p * 2.07 + 5.3) * 0.35; }
  vec3 volWarp(vec3 p) { return textureLod(volNoiseTex, p * ${(1 / NOISE_PERIOD).toFixed(6)}, 0.0).gba - 0.5; }`;

/**
 * A single bounded, ray-marched illustrative volume. The density is a
 * continuous 3D field (domain-warped turbulence, clumps, filaments, gaps and
 * directional asymmetry), integrated front-to-back with premultiplied
 * compositing; rays stop at the opaque photosphere, so material behind the
 * star is hidden and material in front dims or brightens it. No nested shells,
 * no fixed-radius layers. Depth-tested against the scene, never writes depth.
 * Drift uses a bounded two-phase crossfade on absolute UTC (repeatable).
 */
export function createVolume(spec: VolumeSpec) {
  const geometry = new THREE.SphereGeometry(spec.outer, 48, 32);
  const uniforms = {
    volKind: { value: VOLUME_KIND[spec.kind] }, volOuter: { value: spec.outer }, volInner: { value: spec.inner },
    volStar: { value: 1 }, volSteps: { value: 24 }, volDensity: { value: spec.density }, volSeed: { value: (spec.seed % 997) / 13.7 },
    volCycle: { value: 0 }, volClump: { value: spec.clump }, volFilament: { value: spec.filament }, volTurb: { value: spec.turbulence },
    volAniso: { value: spec.anisotropy }, volLimit: { value: 1e6 }, volVeil: { value: 1 }, volCameraFade: { value: 1 }, volInsideView: { value: 0 }, volEmission: { value: spec.emission },
    volSmooth: { value: WIND_KINDS.has(spec.kind) ? 1 : 0 }, volPixels: { value: 100 },
    volExtinction: { value: spec.extinction }, volCamera: { value: new THREE.Vector3(0, 0, 10) },
    volAxis: { value: new THREE.Vector3(0, 1, 0) }, volSide: { value: new THREE.Vector3(1, 0, 0) },
    volColorA: { value: new THREE.Color(spec.colorInner) }, volColorB: { value: new THREE.Color(spec.colorOuter) },
    volNoiseTex: { value: volumeNoiseTexture() },
    // Retarded-time clump advection, CIR spirals and
    // magnetic confinement. All zero = the accepted M5 O-wind behaviour.
    volFlow: { value: new THREE.Vector4(0, 0, 0, 0) },   // flow time mod period (R/vinf units), v0 fraction, enabled, clump time scale
    volCir: { value: new THREE.Vector4(0, 0, 0, 0.35) }, // count, spin phase (rad), spin per tau unit (rad), arm width
    volCirAz: { value: new THREE.Vector4(0, 0, 0, 0) },
    volConfine: { value: new THREE.Vector4(0, 0, 0, 0) }, // Alfven radius (R*), obliquity, magnetic phase, enabled
    volDisk: { value: new THREE.Vector4(3, 0.04, 8, 0) },  // density index, opening, outer radius, one-armed phase
    // Up to two ejection blobs (direction, radius
    // above the photosphere) + (size, density, dust fraction, active), Mira-like outward shocks
    // (phase, amplitude, wavenumber, enabled), and a one-sample radial dust self-shadow switch.
    volEject: { value: [new THREE.Vector4(), new THREE.Vector4()] },
    volEjectShape: { value: [new THREE.Vector4(), new THREE.Vector4()] },
    volPulse: { value: new THREE.Vector4(0, 0, 6, 0) },
    volShadow: { value: spec.kind === 'thin-dust' || spec.kind === 'detached-shell' || spec.kind === 'dusty-envelope' || spec.kind === 'dust-puffs' ? 1 : 0 },
    // Ninth pass: the shared displayed opaque bodies (the march ends at the first one; stellarGlow.ts).
    ...opaqueSphereUniforms
  };
  const material = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthTest: true, depthWrite: false,
    side: THREE.DoubleSide, toneMapped: false, blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    // Fourth pass A4: dithered after tone mapping and sRGB encoding (STELLAR_DITHER_GLSL).
    shader.fragmentShader = shader.fragmentShader.replace('#include <dithering_fragment>', 'gl_FragColor.rgb = stellarDither(gl_FragColor.rgb);');
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 volLocal, volView, volSelfView;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvolLocal = position; volView = (modelViewMatrix * vec4(position, 1.0)).xyz; volSelfView = (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      ${STELLAR_DITHER_GLSL}
      ${OPAQUE_SPHERES_GLSL}
      varying vec3 volLocal, volView, volSelfView;
      uniform float volKind, volOuter, volInner, volStar, volSteps, volDensity, volSeed, volCycle, volClump, volFilament, volTurb, volAniso,
        volLimit, volVeil, volCameraFade, volEmission, volExtinction, volSmooth, volPixels, volInsideView;
      uniform vec3 volCamera, volAxis, volSide, volColorA, volColorB;
      uniform vec4 volFlow, volCir, volCirAz, volConfine, volDisk, volPulse;
      uniform vec4 volEject[2], volEjectShape[2];
      uniform float volShadow;
      ${GLSL_NOISE}
      // Ray step of the current pixel (local units), set before the march.
      float volDtNow = 0.1;
      // Wind kinds read noise C2-smoothly (no texel-grid creases).
      float volN(vec3 x) { return volSmooth > 0.5 ? volNoiseS(x) : volNoise(x); }
      float volFbm2Any(vec3 p) { return volN(p) * 0.65 + volN(p * 2.07 + 5.3) * 0.35; }
      // 1 = feature resolved; 0 = smaller than the ray step or ~1 px on screen.
      float volResolve(float featureSize, float r) {
        float steps = smoothstep(0.6, 1.6, featureSize / max(volDtNow, 1e-5));
        float pixels = smoothstep(1.0, 3.0, featureSize * volPixels / max(volOuter, 1e-5));
        return min(steps, pixels);
      }
      // Outflow drift: two phases displaced radially, crossfaded (bounded).
      float volDrift(vec3 p, vec3 dir, float freq, float offset) {
        vec3 w = volWarp(p * 1.1 + volSeed) * volTurb * 2.2;
        float a = volFbm2Any((p - dir * volCycle * 0.9) * freq + w + volSeed + offset);
        float b = volFbm2Any((p - dir * fract(volCycle + 0.5) * 0.9) * freq + w + volSeed + offset + 31.0);
        return mix(a, b, abs(volCycle - 0.5) * 2.0);
      }
      // Four independent low-frequency direction fields from ONE fetch:
      // x plumes, y ragged outer edge, z open/filled sectors, w rim radius.
      vec4 volDirFields(vec3 dir) { return smoothstep(0.22, 0.78, textureLod(volNoiseTex, (dir * 2.1 + volSeed) * ${(1 / NOISE_PERIOD).toFixed(6)}, 0.0)); }
      // Ragged outer boundary: the fade radius varies with direction, so the
      // silhouette never reads as a circle.
      float volEdge(float field, float lo) { return volOuter * (lo + (0.97 - lo) * field); }
      // Ejection blobs: dense, asymmetric, expanding; dust boosts their opacity (obscuration
      // depends on the line of sight because the march integrates through them).
      float volEjecta(vec3 p) {
        float rho = 0.0;
        for (int k = 0; k < 2; k++) {
          vec4 e = volEject[k], s = volEjectShape[k];
          if (s.w < 0.5) continue;
          vec3 c = e.xyz * volStar * (1.0 + e.w);
          vec3 q = p - c;
          float d2 = dot(q, q) / (s.x * s.x * volStar * volStar);
          if (d2 > 9.0) continue;
          float lumpy = 0.6 + 0.8 * volN(p * 2.3 + float(k) * 7.0 + volSeed);
          rho += s.y * exp(-d2) * lumpy * (1.0 + 3.0 * s.z);
        }
        return rho;
      }
      // Cheap gates run first so empty space skips the expensive clumps.
      float volDensityAt(vec3 p, float r, vec3 dir) {
        float rho = 0.0;
        float axial = dot(dir, volAxis);
        vec4 fields = volDirFields(dir);
        if (VOL_KIND_F < 0.5) {
          // Wolf–Rayet wind: rho ~ r^-2 from the pseudo-photosphere, broken
          // into seeded directional plumes, drifting clumps and radial
          // streaks; continuous in radius (no shells).
          // Issue #105 item 16: no hard sphere. The wind starts AT the pseudo-photosphere and its
          // density follows continuity rho ~ 1 / (r^2 v(r)) with a beta velocity law (volDisk.x), so
          // it is brightest next to the star and thins outward; per-code outer softness (volDisk.y).
          float start = smoothstep(volStar * 0.985, volStar * 1.005, r);
          float accel = max(pow(max(1.0 - 0.985 * volStar / r, 0.0), max(volDisk.x, 0.5)), 0.06);
          // edge0 < edge1 always (smoothstep is undefined otherwise; D3D drew wedges).
          float fade = 1.0 - smoothstep(volStar * (1.1 + 0.2 * (1.0 - volDisk.y)), max(volEdge(fields.y, 0.45), volStar * (1.6 + volDisk.y)), r);
          float pl = mix(1.0, 0.2 + fields.x * 1.6, volAniso) * (1.0 + 0.3 * volAniso * (axial * axial * 1.5 - 0.5));
          if (start * fade * pl < 0.02) return 0.0;
          float freq = 2.0 + volClump * 3.0;
          float clumps = volDrift(p, dir, freq, 0.0);
          if (volFlow.z > 0.5) {
            // Issue #105: Wolf-Rayet clumps labelled by launch time (retarded-time transport).
            float x = r / volStar, b = 1.0 - volFlow.y;
            float tau = (x - 1.0) + b * log(max((x - b) / (1.0 - b), 1e-4));
            clumps = volFbm2Any(dir * freq * 1.6 + vec3(0.0, (volFlow.x - tau) * volFlow.w, 0.0) + volSeed);
            if (volCir.x > 0.5) {
              float az = atan(dot(dir, cross(volAxis, volSide)), dot(dir, volSide));
              float dd = az - (volCirAz.x + volCir.y - volCir.z * tau);
              dd = dd - 6.2831853 * floor(dd / 6.2831853 + 0.5);
              clumps *= 1.0 + 0.8 * exp(-dd * dd / (volCir.w * volCir.w));
            }
          }
          // Unresolved clumps/filaments fade to their mean (no grain, same brightness).
          float cl = mix(1.0, mix(${WIND_TERM_MEANS.wrClump.toFixed(3)}, smoothstep(0.3, 0.8, clumps) * 2.0, volResolve(1.0 / freq, r)), volClump);
          float fil = 1.0 - abs(volN(dir * 11.0 + volSeed + r * 0.35) * 2.0 - 1.0);
          float fl = mix(1.0, mix(${WIND_TERM_MEANS.wrFilament.toFixed(3)}, 0.2 + fil * fil * 1.8, volResolve(r / 11.0, r)), volFilament);
          rho = start * fade * pl * cl * fl / (r * r * accel) * 0.35;
        } else if (VOL_KIND_F < 4.5) {
          // Circumstellar dust (illustrative). Every radial profile is taken
          // on a domain-warped radius, so no boundary is ever a sphere.
          float lo = max(volInner, volStar * 1.1);
          if (r < lo * 0.6) return 0.0;
          vec3 q = p + volWarp(p * 0.55 + volSeed) * volTurb * 1.6;
          float rq = length(q);
          float edge = volEdge(fields.y, 0.55);
          float rise = smoothstep(lo * 0.85, lo * 1.3, rq);
          float fall = 1.0 - smoothstep(edge * 0.5, edge, rq);
          // Large-scale directional asymmetry: some sectors nearly empty.
          float sec = mix(1.0 - volAniso, 1.0 + volAniso * 0.4, fields.z);
          if (VOL_KIND_F > 1.5 && VOL_KIND_F < 2.5) rise = 1.0;
          if (rise * fall * sec < 0.02) return 0.0;
          float clumps = volDrift(q, dir, 1.3 + volClump * 1.6, 0.0);
          if (VOL_KIND_F < 1.5) {
            // Thin dust: a few sparse, uneven wisps thinning outward.
            rho = rise * fall * smoothstep(0.55, 0.85, clumps) * sec * pow(lo / rq, 1.5);
          } else if (VOL_KIND_F < 2.5) {
            // Detached shell: one rippled, broken band of arcs and wisps
            // (variable radius and width), plus a faint interior trickle.
            float mid = mix(volInner, volOuter, 0.45) * (0.85 + 0.3 * fields.w);
            float width = (volOuter - volInner) * (0.06 + 0.2 * fields.x);
            float band = exp(-pow((rq - mid) / width, 2.0));
            rho = band * smoothstep(0.4, 0.76, clumps) * sec + smoothstep(lo * 0.85, lo * 1.3, rq) * fall * 0.02 * (lo * lo) / (rq * rq);
          } else if (VOL_KIND_F < 3.5) {
            // Dusty envelope: centrally condensed, clumpy soot with gaps.
            rho = rise * fall * (0.06 + smoothstep(0.4, 0.78, clumps) * 1.8) * sec * (lo * lo) / (rq * rq);
          } else {
            // Dust puffs: isolated clouds near the star, mostly clear between.
            rho = rise * fall * smoothstep(0.56, 0.74, volDrift(q * 1.25, dir, 1.6, 7.0)) * sec * 1.6;
          }
          // Soft wisps (low-frequency ridges), not fine worm-like texture.
          rho *= 1.0 + volFilament * (smoothstep(0.55, 0.95, 1.0 - abs(volNoise(q * 1.7 + volSeed) * 2.0 - 1.0)) - 0.4);
        } else if (VOL_KIND_F < 5.5) {
          // Wolf–Rayet ejecta nebula (illustrative, compressed): a thick,
          // torn, filamentary emission region — ridged knots and strands on
          // a strongly warped radius, lopsided by direction, open in places.
          float lo = max(volInner, volStar * 1.3);
          if (r < lo * 0.5) return 0.0;
          vec3 q = p + volWarp(p * 0.32 + volSeed) * volTurb * 3.2;
          float rq = length(q);
          float edge = volEdge(fields.y, 0.6);
          float mid = mix(lo, edge, 0.62 + 0.3 * (fields.w - 0.5));
          // Hollow-ish: material concentrates toward a torn outer rim.
          float band = smoothstep(lo, mid, rq) * smoothstep(lo, mid, rq) * (1.0 - smoothstep(mid, edge, rq));
          if (band < 0.01) return 0.0;
          float ridge = 1.0 - abs(volFbm(q * 0.75 + volSeed + vec3(0.0, 0.0, volCycle * 0.4)) * 2.0 - 1.0);
          float strands = pow(ridge, 4.0 + volFilament * 6.0);
          float knots = smoothstep(0.55, 0.85, volDrift(q * 0.6, dir, 1.0, 13.0));
          // Torn coverage: whole directions are open, so the rim never closes.
          float sector = smoothstep(0.3, 0.7, fields.z);
          // Seeded lopsided bias: one flank brighter and fuller (crescent-like).
          vec3 lean = normalize(vec3(sin(volSeed * 3.1), cos(volSeed * 1.7) * 0.6, cos(volSeed * 2.3)));
          float side = 0.3 + 0.7 * smoothstep(-0.7, 0.8, dot(dir, lean));
          rho = band * (strands * 2.0 + knots * volClump * 0.6) * mix(1.0 - volAniso, 1.0, sector) * side;
        } else if (VOL_KIND_F < 6.5) {
          // WC dust arcs (illustrative; no companion recorded or inferred):
          // two partial, clumpy arcs near the recorded equatorial plane whose
          // radius, thickness and height wander with angle — never full rings.
          float lo = max(volInner, volStar * 1.3);
          if (r < lo * 0.6 || abs(p.y) > (volOuter - lo) * 0.35) return 0.0;
          vec3 q = p + volWarp(p * 0.5 + volSeed) * volTurb * 1.4;
          float rc = length(q.xz), phi = atan(q.z, q.x);
          float edge = volEdge(fields.y, 0.7);
          for (int k = 0; k < 2; k++) {
            float fk = float(k);
            float start = volSeed * 2.1 + fk * 2.2;
            float span = 0.5 + 0.5 * cos(phi - start);
            float arcWindow = smoothstep(0.55 + fk * 0.1, 0.92, span);
            float radius = mix(lo, edge, 0.25 + fk * 0.5) * (1.0 + 0.15 * sin(phi * 1.5 + start));
            float width = (edge - lo) * (0.05 + 0.06 * volNoise(vec3(phi * 2.0, fk, volSeed)));
            float height = (edge - lo) * 0.08 * (1.0 + volNoise(vec3(phi * 3.0, fk + 4.0, volSeed)));
            float arc = exp(-pow((rc - radius) / width, 2.0) - pow((q.y - 0.3 * height * sin(phi + start)) / height, 2.0));
            rho += arc * arcWindow * (0.25 + smoothstep(0.35, 0.75, volDrift(q * 1.4, dir, 1.6, fk * 5.0)) * 1.3);
          }
          rho *= 1.0 - smoothstep(edge * 0.85, edge, length(p));
        } else if (VOL_KIND_F < 7.5) {
          // A-supergiant extended atmosphere (illustrative): density falls
          // exponentially with height above the photosphere (schematic scale
          // height), modulated by a few broad, slowly drifting low-contrast
          // variations and a ragged outer edge. No clumps, shells or rims.
          float h = max(volOuter - volStar, 1e-3);
          float x = (r - volStar) / h;
          if (x < 0.0) return 0.0;
          float edge = (volEdge(fields.y, 0.6) - volStar) / h;
          float fade = 1.0 - smoothstep(edge * 0.55, edge, x);
          if (fade < 0.01) return 0.0;
          float broad = volDrift(p * 0.7, dir, 0.8, 0.0);
          rho = smoothstep(0.0, 0.06, x) * exp(-x * 3.5) * fade * (0.65 + 0.7 * broad) * mix(1.0, 0.7 + 0.6 * fields.x, volAniso);
        } else if (VOL_KIND_F < 8.5) {
          // B-supergiant radiatively driven wind (illustrative): continuity
          // rho ~ 1/(r^2 v) with a softened beta-law velocity, broken into
          // many small, sparse clumps drifting outward plus faint radial
          // streaks. Thinner and finer than a Wolf–Rayet wind; no shells or
          // spirals.
          // Fourth pass A3: the wind is densest AT its base (continuity), so its projection falls off
          // monotonically from the limb. The former 1.0-1.08 R density ramp put the densest gas above
          // the photosphere and projected a bright ring just outside the limb (a "bullseye").
          float start = smoothstep(volStar * 0.995, volStar * 1.012, r);
          float fade = 1.0 - smoothstep(volStar * 1.3, max(volEdge(fields.y, 0.78), volStar * 1.8), r);
          if (start * fade < 0.02) return 0.0;
          float v = 0.2 + 0.8 * max(0.0, 1.0 - volStar / r);
          float freq = 4.5 + volClump * 4.0;
          float clumps = volDrift(p, dir, freq, 0.0);
          float cl = mix(1.0, mix(${WIND_TERM_MEANS.bClump.toFixed(3)}, smoothstep(0.42, 0.85, clumps) * 2.4, volResolve(1.0 / freq, r)), volClump);
          float streak = 1.0 - abs(volN(dir * 13.0 + volSeed + r * 0.2) * 2.0 - 1.0);
          float fl = mix(1.0, mix(${WIND_TERM_MEANS.bStreak.toFixed(3)}, 0.35 + streak * streak * 1.3, volResolve(r / 13.0, r)), volFilament);
          float pl = mix(1.0, 0.55 + fields.x * 0.9, volAniso);
          rho = start * fade * cl * fl * pl * (volStar * volStar) / (r * r * v) * 0.3;
        } else if (VOL_KIND_F < 9.5) {
          // F-supergiant (illustrative): weak warm haze with a short scale
          // height, plus a few sparse, faint outflow wisps in some
          // directions only.
          float h = max(volOuter - volStar, 1e-3);
          float x = (r - volStar) / h;
          if (x < 0.0) return 0.0;
          vec3 q = p + volWarp(p * 0.8 + volSeed) * volTurb;
          float haze = smoothstep(0.0, 0.05, x) * exp(-x * 5.0) * (0.75 + 0.5 * volFbm2(q * 1.3 + volSeed));
          float wisps = smoothstep(0.62, 0.9, volDrift(q, dir, 1.8, 3.0)) * smoothstep(0.55, 0.85, fields.x)
            * smoothstep(0.03, 0.18, x) * exp(-x * 1.8);
          rho = (haze + wisps * volFilament * 1.4) * (1.0 - smoothstep(0.7, 1.0, x));
        } else if (VOL_KIND_F < 10.5) {
          // K-giant sparse outflow (illustrative): a few faint, diffuse
          // streamers leaving the chromosphere in some directions only, with a
          // soft start (the chromosphere itself is the photosphere's faint
          // edge, so there is no bright shell here). No dust.
          float hgt = r / volStar - 1.0;
          if (hgt < 0.0) return 0.0;
          float sectors = smoothstep(0.35, 0.85, fields.x);
          if (sectors < 0.02) return 0.0;
          float flow = volDrift(p, dir, 1.7, 0.0);
          float streak = 1.0 - abs(volNoise(dir * 9.0 + volSeed) * 2.0 - 1.0);
          float edge = volEdge(fields.y, 0.6);
          rho = smoothstep(0.02, 0.25, hgt) * exp(-hgt * 1.6) * sectors * smoothstep(0.45, 0.85, flow) * mix(1.0, streak * streak * 1.6, volFilament)
            * (1.0 - smoothstep(edge * 0.7, edge, r));
        } else if (VOL_KIND_F < 11.5) {
          // M-giant extended molecular atmosphere (illustrative): a low,
          // patchy oxygen-rich layer with a short scale height and a ragged
          // top, plus (dust variant only, volClump > 0) subdued, irregular
          // AGB-like dust puffs further out in some sectors. Never a shell.
          float hgt = r / volStar - 1.0;
          if (hgt < 0.0) return 0.0;
          vec3 q = p + volWarp(p * 0.7 + volSeed) * volTurb;
          float top = 0.7 + 0.5 * fields.y;
          float mol = smoothstep(0.0, 0.05, hgt) * exp(-hgt * 2.6) * (0.45 + 1.1 * volFbm2(q * 1.3 + volSeed)) * (1.0 - smoothstep(top * 0.6, top, hgt));
          float dust = 0.0;
          if (volClump > 0.0) {
            float edge = volEdge(fields.y, 0.6) / volStar - 1.0;
            float band = smoothstep(0.3, 0.7, hgt) * (1.0 - smoothstep(edge * 0.6, edge, hgt));
            float puffs = smoothstep(0.52, 0.82, volDrift(q, dir, 1.3, 7.0));
            dust = band * puffs * mix(0.1, 1.0, fields.z) * volClump * 1.6 / (1.0 + hgt);
          }
          rho = mol + dust;
        } else if (VOL_KIND_F < 12.5) {
          // Red-supergiant plumes (illustrative): an extended, strongly
          // asymmetric atmosphere whose height varies with direction (a few
          // large plumes reaching far out, low elsewhere), clumpy and slowly
          // evolving; the dust variant (volClump > 0) adds occasional clumps
          // further out in a few sectors. No eruption is assumed.
          float hgt = r / volStar - 1.0;
          if (hgt < 0.0) return 0.0;
          vec3 q = p + volWarp(p * 0.6 + volSeed) * volTurb * 1.4;
          float lobe = smoothstep(0.3, 0.95, fields.x);
          float reach = 0.08 + 1.25 * lobe * (0.6 + 0.4 * fields.w);
          float top = volOuter / volStar - 1.0;
          float atm = smoothstep(0.0, 0.04, hgt) * exp(-hgt / reach * 2.0) * (0.35 + 1.1 * volDrift(q, dir, 1.1, 0.0))
            * (1.0 - smoothstep(top * 0.7, top, hgt));
          float dust = 0.0;
          if (volClump > 0.0) {
            float band = smoothstep(0.5, 1.0, hgt) * (1.0 - smoothstep(top * 0.65, top, hgt));
            float clumps = smoothstep(0.58, 0.86, volDrift(q, dir, 2.0, 11.0));
            dust = band * clumps * smoothstep(0.3, 0.8, fields.z) * volClump * 1.8 / (1.0 + hgt);
          }
          rho = atm + dust;
        } else if (VOL_KIND_F > 13.5) {
          // Issue #105 decretion disk (illustrative, conditional): thin flaring equatorial gas
          // disk, rho ~ r^-n exp(-z^2 / 2H^2), H/r = h0 (r/R)^0.5, Keplerian differential
          // rotation drawn as a bounded two-phase sheared texture (no unbounded shear), and a
          // slowly precessing one-armed density wave. Outward-drifting, distinct from accretion.
          float z = dot(p, volAxis);
          vec3 inPlane = p - volAxis * z;
          float rc = length(inPlane);
          if (rc < volStar * 1.01 || rc > volDisk.z) return 0.0;
          float h = volDisk.y * rc * sqrt(rc / volStar);
          float vertical = exp(-0.5 * z * z / (h * h));
          if (vertical < 0.01) return 0.0;
          float phi = atan(dot(inPlane, cross(volAxis, volSide)), dot(inPlane, volSide));
          float kep = pow(volStar / rc, 1.5);
          float sa = phi - kep * volCycle * 6.2831853, sb = phi - kep * fract(volCycle + 0.5) * 6.2831853;
          float ta = volN(vec3(cos(sa) * rc * 2.0, sin(sa) * rc * 2.0, z * 6.0) + volSeed);
          float tb = volN(vec3(cos(sb) * rc * 2.0, sin(sb) * rc * 2.0, z * 6.0) + volSeed + 17.0);
          float tex = mix(ta, tb, abs(volCycle - 0.5) * 2.0);
          float arm = 1.0 + 0.35 * cos(phi - volDisk.w);
          float outer = 1.0 - smoothstep(volDisk.z * 0.7, volDisk.z, rc);
          rho = pow(volStar / rc, volDisk.x) * vertical * outer * arm * (0.7 + 0.6 * tex) * 4.0;
        } else {
          // O-star radiation-driven wind (illustrative): continuity with a
          // beta-law velocity, broken into very fine, sparse clumps flowing
          // outward with faint radial streaks and a mild large-scale
          // directional variation. Mostly transparent; thinner and finer than
          // the Wolf-Rayet wind, without the B-supergiant wind's soft clumps.
          // Fourth pass A3: densest at the base (no ring above the limb), as for the B wind.
          float start = smoothstep(volStar * 0.995, volStar * 1.012, r);
          float fade = 1.0 - smoothstep(volStar * 1.25, max(volEdge(fields.y, 0.72), volStar * 1.8), r);
          if (start * fade < 0.02) return 0.0;
          float v = 0.15 + 0.85 * max(0.0, 1.0 - volStar / r);
          float freq = 7.0 + volClump * 5.0;
          float clumps = volDrift(p, dir, freq, 5.0);
          float cir = 1.0, confine = 1.0;
          if (volFlow.z > 0.5) {
            // Issue #105: a parcel at r left the surface at the retarded time t - tau(r)
            // (exact beta = 1 travel time, R/vinf units). Clumps are labelled by launch
            // time, so they travel outward at the local wind speed with no history.
            float x = r / volStar, b = 1.0 - volFlow.y;
            float tau = (x - 1.0) + b * log(max((x - b) / (1.0 - b), 1e-4));
            float launch = volFlow.x - tau;
            clumps = volFbm2Any(dir * freq + vec3(launch * volFlow.w, 0.0, 0.0) + volSeed + 5.0);
            // CIRs: the launch pattern rotates with the star; each parcel keeps its azimuth,
            // so the enhancement winds into a spiral. Material never corotates rigidly.
            if (volCir.x > 0.5) {
              float az = atan(dot(dir, cross(volAxis, volSide)), dot(dir, volSide));
              float lat = 1.0 - abs(dot(dir, volAxis));
              float arms = 0.0;
              for (int k = 0; k < 4; k++) {
                if (float(k) >= volCir.x) break;
                float d = az - (volCirAz[k] + volCir.y - volCir.z * tau);
                d = d - 6.2831853 * floor(d / 6.2831853 + 0.5);
                arms += exp(-d * d / (volCir.w * volCir.w));
              }
              cir = 1.0 + 1.6 * arms * lat * lat;
            }
            // Magnetic confinement: closed loops channel material toward the magnetic
            // equator inside the Alfven radius (dynamical/centrifugal magnetosphere proxy).
            if (volConfine.w > 0.5) {
              float ca = cos(volConfine.z), sa = sin(volConfine.z);
              vec3 tiltAxis = normalize(volAxis * cos(volConfine.y) + (volSide * ca + cross(volAxis, volSide) * sa) * sin(volConfine.y));
              float mz = dot(dir, tiltAxis);
              float inside = 1.0 - smoothstep(volConfine.x * 0.8, volConfine.x * 1.1, x);
              confine = mix(1.0, (0.25 + 3.5 * exp(-mz * mz / 0.03)), inside);
            }
          }
          // Very fine clumps: undersampled by the march at a distance or as a
          // whole-screen close-up; they fade to their mean instead of grain.
          float cl = mix(1.0, mix(${WIND_TERM_MEANS.oClump.toFixed(3)}, smoothstep(0.5, 0.88, clumps) * 2.8, volResolve(1.0 / freq, r)), volClump);
          float streak = 1.0 - abs(volN(dir * 17.0 + volSeed + r * 0.15) * 2.0 - 1.0);
          float fl = mix(1.0, mix(${WIND_TERM_MEANS.oStreak.toFixed(3)}, 0.3 + streak * streak * 1.4, volResolve(r / 17.0, r)), volFilament);
          float pl = mix(1.0, 0.6 + fields.x * 0.8, volAniso);
          rho = start * fade * cl * fl * pl * cir * confine * (volStar * volStar) / (r * r * v) * 0.3 * ${O_WIND_BRIGHTNESS_CALIBRATION.toFixed(3)};
        }
        // Mira-like pulsation shocks travel outward through attached atmospheres.
        if (volPulse.w > 0.5) rho *= 1.0 + volPulse.y * max(0.0, sin(6.2831853 * volPulse.x - (r / volStar - 1.0) * volPulse.z));
        return rho + volEjecta(p);
      }`)
      .replace('#include <opaque_fragment>', `
        // Issue #105 item 2: ONE program for outside and inside views (DoubleSide). Outside, only
        // front faces march; inside, only back faces (formerly a FrontSide/BackSide material
        // switch, a new program variant compiled on first zoom into a volume).
        // Fifth pass B5: choose the face by GEOMETRY (entry vs exit point of the camera ray), not
        // gl_FrontFacing: three.js draws a double-sided transparent mesh's back faces in a separate pass
        // with the winding flipped, so gl_FrontFacing was true in both passes and every fragment was
        // discarded once the camera was inside (dust cocoons and winds vanished when zooming in).
        bool volEntryFace = dot(volLocal - volCamera, volLocal) < 0.0;
        if (volEntryFace == (volInsideView > 0.5)) discard;
        // M5 Package C: march from the ENTRY point on the bounding sphere (the
        // rasterised surface point), not from the camera. In REAL distance +
        // REAL size the camera can be ~1e3-1e7 local units away and float32
        // |O|^2 - R^2 cancellation then ragged/erased the silhouette. Inside
        // the volume the camera itself is the (small) origin.
        vec3 rayD = normalize(volLocal - volCamera);
        vec3 rayO = dot(volCamera, volCamera) < volOuter * volOuter ? volCamera : volLocal;
        float bb = dot(rayO, rayD), cOut = dot(rayO, rayO) - volOuter * volOuter, disc = bb * bb - cOut;
        if (disc <= 0.0) discard;
        float sq = sqrt(disc), t0 = max(-bb - sq, 0.0), t1 = -bb + sq;
        // Stop at the opaque photosphere (radius volStar in local units).
        float cStar = dot(rayO, rayO) - volStar * volStar, dStar = bb * bb - cStar;
        if (dStar > 0.0) { float ts = -bb - sqrt(dStar); if (ts > 0.0) t1 = min(t1, ts); }
        // Ninth pass: and at the first OTHER displayed body (shared opaque spheres, view space, from the same origin;
        // the own star is skipped). A companion inside the bound got this volume's light from behind it added on top.
        float volOcc = opaqueSphereHit(dot(volCamera, volCamera) < volOuter * volOuter ? vec3(0.0) : volView, normalize(volView), volSelfView)
          * length(volLocal - volCamera) / max(length(volView), 1e-30);
        bool volOccluded = volOcc < t1;
        t1 = min(t1, volOcc);
        if (t1 <= t0) discard;
        // Steps scale with the chord through the volume: short edge rays
        // and rays that hit the star early cost proportionally less.
        // Third pass A2: a real-valued step count, so dt and the sample positions vary
        // continuously across the image (an integer count made contour rings, which the former
        // per-pixel jitter dithered into a regular cross-hatch). Midpoint samples, no jitter; the
        // last sample covers the fractional remainder.
        float stepsF = max(4.0, volSteps * (t1 - t0) / (2.0 * volOuter));
        float dt = (t1 - t0) / stepsF;
        volDtNow = dt;
        #ifdef VOL_ANGLE_MARCH
          // Fifth pass B1 (B-supergiant and O winds, rho ~ 1/(r^2 v)): march in the ANGLE seen from the
          // star centre, t = tc + bE tan(theta). For a 1/r^2 wind the integrand rho dt/dtheta is then
          // nearly constant, so a few samples integrate the line of sight almost exactly and the steep
          // base can no longer alias into concentric rings at far zoom (where 8-16 samples spread over
          // the whole chord gave the "bullseye"). A floor of 12 samples, never fewer at far zoom.
          float tc = -bb;
          float bE = max(length(rayO + rayD * tc), 0.3 * volStar);
          float th0 = atan((t0 - tc) / bE), th1 = atan((t1 - tc) / bE);
          stepsF = max(12.0, volSteps * (th1 - th0) / 3.14159265);
          float dth = (th1 - th0) / stepsF;
        #endif
        vec3 radiance = vec3(0.0);
        float transmit = 1.0;
        for (int i = 0; i < ${VOLUME_MAX_STEPS + 1}; i++) {
          float fi = float(i);
          if (fi >= stepsF || transmit < 0.02) break;
          float w = min(1.0, stepsF - fi);
          #ifdef VOL_ANGLE_MARCH
            float th = th0 + (fi + 0.5 * w) * dth;
            float cth = cos(th);
            dt = bE * dth / (cth * cth);
            volDtNow = dt;
            vec3 p = rayO + rayD * (tc + bE * tan(th));
          #else
            vec3 p = rayO + rayD * (t0 + (fi + 0.5 * w) * dt);
          #endif
          float r = length(p);
          vec3 dir = p / max(r, 1e-4);
          // Third pass F1: the room limit is a SOFT fade over the outer 45 % of the room above the
          // photosphere (was the last 15 % of the limit: a hard ring at a tight 1.1 R room).
          float rho = volDensityAt(p, r, dir) * volDensity * (1.0 - smoothstep(volStar + 0.55 * max(volLimit - volStar, 0.0), volLimit, r));
          if (rho <= 1e-4) continue;
          float rt = clamp((r - volStar) / max(volOuter - volStar, 1e-3), 0.0, 1.0);
          vec3 tint = mix(volColorA, volColorB, rt);
          // Emission (wind/nebula) ~ rho; dust scatters starlight ~ 1/r^1.2
          // with a mild forward-scattering phase (Henyey–Greenstein g=0.35),
          // so dust between star and viewer glows warmer at the limb.
          // Dust envelopes: one radial self-shadow sample toward the star, so starlight
          // escapes through real low-density gaps (soft internal shadows, not drawn rays).
          float shadow = 1.0;
          if (volShadow > 0.5 && volEmission < 0.5) {
            vec3 pm = dir * mix(volStar * 1.05, r, 0.5);
            shadow = exp(-volExtinction * volDensityAt(pm, length(pm), dir) * volDensity * max(r - volStar, 0.0) * 0.5);
          }
          float cosTheta = dot(dir, -rayD);
          float phase = 0.8775 / pow(1.1225 - 0.7 * cosTheta, 1.5);
          float glow = volEmission * rho + (1.0 - volEmission) * rho * 0.9 * phase * shadow / pow(max(r / volStar, 1.0), 1.2);
          float absorb = 1.0 - exp(-volExtinction * rho * dt * w);
          radiance += transmit * tint * glow * dt * w;
          transmit *= 1.0 - absorb;
        }
        // Third pass A1: the volume absorbs only along rays that cover the star disc (a soft 3 %
        // edge inside the limb): elsewhere it only adds light, so a dust envelope or wind is never
        // darker than the sky or the star's glow behind it (no dark outline just outside the limb).
        float missR = length(rayO - rayD * bb);
        // Fifth pass B4: the optical depth over the disc is the chord's times mu of the line of sight's
        // photosphere point, i.e. about the RADIAL column: an even, slight dimming across the disc that
        // falls to zero smoothly only at the limb (the chord's finite length there). The former cut-off
        // at 0.35-0.8 R left the outer disc unabsorbed: a bright annulus a few pixels inside the limb
        // (the carbon star's "second edge"); a mu^2 weight over-brightened the outer disc.
        float volMu = sqrt(max(0.0, 1.0 - (missR * missR) / (volStar * volStar)));
        // Ninth pass: a ray that ends on another body in front never reaches this star: no absorption of its disc.
        float alpha = volOccluded ? 0.0 : (1.0 - pow(max(transmit, 1e-6), volMu)) * volVeil * volCameraFade;
        // Soft shoulder keeps intense emission from clipping to a flat white rim.
        outgoingLight = (vec3(1.0) - exp(-radiance)) * volVeil * volCameraFade;
        diffuseColor.a = alpha;
        #include <opaque_fragment>`);
  };
  // The density model is selected at COMPILE time (VOL_KIND_F), so each kind's
  // program contains only its own branch. One shared program with every kind's code took 9-15 s
  // to link under ANGLE/D3D11 (0.8.1: 1.8 s), the first-zoom freeze; per-kind programs compile
  // only for kinds a scene actually uses.
  const withDefines = material as THREE.MeshBasicMaterial & { defines?: Record<string, string> };
  withDefines.defines = { ...(withDefines.defines ?? {}), VOL_KIND_F: VOLUME_KIND[spec.kind].toFixed(1) };
  // Fifth pass B1: angle-parameterised march for the 1/r^2 line-driven winds.
  if (spec.kind === 'radiative-wind' || spec.kind === 'o-wind') withDefines.defines.VOL_ANGLE_MARCH = '1';
  material.customProgramCacheKey = () => VOLUME_VERSION + ':' + VOLUME_KIND[spec.kind];
  // Ray-marched from the main camera's uniforms, so excluded from black-hole scene cubes.
  material.userData.noLens = true;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 3;
  mesh.onBeforeRender = (_renderer, scene, camera) => prepareOpaqueSpheres(scene, camera);
  const cameraLocal = new THREE.Vector3(), meshScale = new THREE.Vector3();
  return {
    mesh, geometry, material, uniforms,
    /** Per frame: camera in local space (inside → back faces), photosphere
     * radius in local units, step LOD from projected size, drift phase. */
    update(camera: THREE.Camera, starWorldRadius: number, projectedPixels: number, utcMs: number, motion = 1) {
      mesh.updateWorldMatrix(true, false);
      camera.getWorldPosition(cameraLocal); mesh.worldToLocal(cameraLocal);
      uniforms.volCamera.value.copy(cameraLocal);
      const inside = cameraLocal.length() < spec.outer * 1.001;
      // Attached supergiant layers fade out as the camera enters them, so a
      // nearby focus (e.g. a barycentre) is never veiled by a full-screen haze.
      // Other kinds keep their accepted inside-the-volume rendering.
      uniforms.volCameraFade.value = CAMERA_FADE_KINDS.has(spec.kind)
        ? Math.max(0, Math.min(1, (cameraLocal.length() / spec.outer - 0.7) / 0.3)) : 1;
      uniforms.volInsideView.value = inside ? 1 : 0;
      // Fifth pass B5: from inside, the only faces are the exit faces, which lie BEHIND the star for
      // rays toward it; depth-tested, those rays drew nothing, so dust between camera and star never
      // dimmed it. The march itself stops at the photosphere, and environments stay inside every
      // child orbit (no planet inside the drawn volume), so depth testing is off only while inside.
      material.depthTest = !inside;
      mesh.getWorldScale(meshScale);
      uniforms.volStar.value = starWorldRadius / Math.max(meshScale.x, 1e-12);
      uniforms.volSteps.value = volumeSteps(spec.kind, projectedPixels);
      uniforms.volPixels.value = Number.isFinite(projectedPixels) ? projectedPixels : 0;
      const days = Number.isFinite(utcMs) ? (utcMs - Date.UTC(2014, 11, 16)) / 86400000 : 0;
      // Fast wind flow settles to a fixed phase at extreme warp (no flicker).
      uniforms.volCycle.value = motion > 0.5 ? ((days / volumeDriftDays(spec.kind) + spec.seed / 4294967296) % 1 + 1) % 1 : 0;
    },
    dispose() { geometry.dispose(); material.dispose(); }
  };
}

const CAMERA_FADE_KINDS: ReadonlySet<VolumeKind> = new Set(['extended-atmosphere', 'radiative-wind', 'atmospheric-haze',
  'sparse-outflow', 'molecular-atmosphere', 'molecular-dust', 'supergiant-plumes', 'plumes-dust', 'o-wind']);

/** Drift cycle length: winds flow quickly (hours), dust drifts over months.
 * Supergiant layers: radiative wind half a day, extended atmosphere about a
 * week, F haze about three weeks. Display cadence, not measured speeds. */
export function volumeDriftDays(kind: VolumeKind) {
  return kind === 'wind' ? 0.25 : kind === 'radiative-wind' ? 0.5 : kind === 'extended-atmosphere' ? 6 : kind === 'atmospheric-haze' ? 20
    // Cool giants: K outflow ~10 days; M-giant molecular layer ~a month;
    // red-supergiant plumes ~a season. Display cadence, not measured speeds.
    : kind === 'sparse-outflow' ? 10 : kind === 'molecular-atmosphere' || kind === 'molecular-dust' ? 30
    : kind === 'supergiant-plumes' || kind === 'plumes-dust' ? 90
    // O wind: fast line-driven flow (hours); settles at extreme warp.
    : kind === 'o-wind' ? 0.4 : kind === 'decretion-disk' ? 2 : 60;
}
