import * as THREE from 'three';

export const VOLUME_VERSION = 'stellar-volume-8';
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
  const base = projectedPixels < 12 ? 8 : projectedPixels < 60 ? 14 : projectedPixels < 160 ? 20 : 28;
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

/** Density models; uniform branch inside one shader. */
export const VOLUME_KIND = {
  wind: 0, 'thin-dust': 1, 'detached-shell': 2, 'dusty-envelope': 3, 'dust-puffs': 4, 'ejecta-nebula': 5, 'dust-arcs': 6,
  'extended-atmosphere': 7, 'radiative-wind': 8, 'atmospheric-haze': 9,
  // Cool giants; the dust/no-dust variants share a density model (volClump).
  'sparse-outflow': 10, 'molecular-atmosphere': 11, 'molecular-dust': 11, 'supergiant-plumes': 12, 'plumes-dust': 12,
  'o-wind': 13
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
    volAniso: { value: spec.anisotropy }, volLimit: { value: 1e6 }, volVeil: { value: 1 }, volCameraFade: { value: 1 }, volEmission: { value: spec.emission },
    volSmooth: { value: WIND_KINDS.has(spec.kind) ? 1 : 0 }, volPixels: { value: 100 },
    volExtinction: { value: spec.extinction }, volCamera: { value: new THREE.Vector3(0, 0, 10) },
    volAxis: { value: new THREE.Vector3(0, 1, 0) }, volSide: { value: new THREE.Vector3(1, 0, 0) },
    volColorA: { value: new THREE.Color(spec.colorInner) }, volColorB: { value: new THREE.Color(spec.colorOuter) },
    volNoiseTex: { value: volumeNoiseTexture() }
  };
  const material = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthTest: true, depthWrite: false,
    side: THREE.FrontSide, toneMapped: false, blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 volLocal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvolLocal = position;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 volLocal;
      uniform float volKind, volOuter, volInner, volStar, volSteps, volDensity, volSeed, volCycle, volClump, volFilament, volTurb, volAniso,
        volLimit, volVeil, volCameraFade, volEmission, volExtinction, volSmooth, volPixels;
      uniform vec3 volCamera, volAxis, volSide, volColorA, volColorB;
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
      // Cheap gates run first so empty space skips the expensive clumps.
      float volDensityAt(vec3 p, float r, vec3 dir) {
        float rho = 0.0;
        float axial = dot(dir, volAxis);
        vec4 fields = volDirFields(dir);
        if (volKind < 0.5) {
          // Wolf–Rayet wind: rho ~ r^-2 from the pseudo-photosphere, broken
          // into seeded directional plumes, drifting clumps and radial
          // streaks; continuous in radius (no shells).
          float start = smoothstep(volStar * 0.99, volStar * 1.06, r);
          // edge0 < edge1 always (smoothstep is undefined otherwise; D3D drew wedges).
          float fade = 1.0 - smoothstep(volStar * 1.2, max(volEdge(fields.y, 0.45), volStar * 1.7), r);
          float pl = mix(1.0, 0.2 + fields.x * 1.6, volAniso) * (1.0 + 0.3 * volAniso * (axial * axial * 1.5 - 0.5));
          if (start * fade * pl < 0.02) return 0.0;
          float freq = 2.0 + volClump * 3.0;
          float clumps = volDrift(p, dir, freq, 0.0);
          // Unresolved clumps/filaments fade to their mean (no grain, same brightness).
          float cl = mix(1.0, mix(${WIND_TERM_MEANS.wrClump.toFixed(3)}, smoothstep(0.3, 0.8, clumps) * 2.0, volResolve(1.0 / freq, r)), volClump);
          float fil = 1.0 - abs(volN(dir * 11.0 + volSeed + r * 0.35) * 2.0 - 1.0);
          float fl = mix(1.0, mix(${WIND_TERM_MEANS.wrFilament.toFixed(3)}, 0.2 + fil * fil * 1.8, volResolve(r / 11.0, r)), volFilament);
          rho = start * fade * pl * cl * fl / (r * r);
        } else if (volKind < 4.5) {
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
          if (volKind > 1.5 && volKind < 2.5) rise = 1.0;
          if (rise * fall * sec < 0.02) return 0.0;
          float clumps = volDrift(q, dir, 1.3 + volClump * 1.6, 0.0);
          if (volKind < 1.5) {
            // Thin dust: a few sparse, uneven wisps thinning outward.
            rho = rise * fall * smoothstep(0.55, 0.85, clumps) * sec * pow(lo / rq, 1.5);
          } else if (volKind < 2.5) {
            // Detached shell: one rippled, broken band of arcs and wisps
            // (variable radius and width), plus a faint interior trickle.
            float mid = mix(volInner, volOuter, 0.45) * (0.85 + 0.3 * fields.w);
            float width = (volOuter - volInner) * (0.06 + 0.2 * fields.x);
            float band = exp(-pow((rq - mid) / width, 2.0));
            rho = band * smoothstep(0.4, 0.76, clumps) * sec + smoothstep(lo * 0.85, lo * 1.3, rq) * fall * 0.02 * (lo * lo) / (rq * rq);
          } else if (volKind < 3.5) {
            // Dusty envelope: centrally condensed, clumpy soot with gaps.
            rho = rise * fall * (0.06 + smoothstep(0.4, 0.78, clumps) * 1.8) * sec * (lo * lo) / (rq * rq);
          } else {
            // Dust puffs: isolated clouds near the star, mostly clear between.
            rho = rise * fall * smoothstep(0.56, 0.74, volDrift(q * 1.25, dir, 1.6, 7.0)) * sec * 1.6;
          }
          // Soft wisps (low-frequency ridges), not fine worm-like texture.
          rho *= 1.0 + volFilament * (smoothstep(0.55, 0.95, 1.0 - abs(volNoise(q * 1.7 + volSeed) * 2.0 - 1.0)) - 0.4);
        } else if (volKind < 5.5) {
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
        } else if (volKind < 6.5) {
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
        } else if (volKind < 7.5) {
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
        } else if (volKind < 8.5) {
          // B-supergiant radiatively driven wind (illustrative): continuity
          // rho ~ 1/(r^2 v) with a softened beta-law velocity, broken into
          // many small, sparse clumps drifting outward plus faint radial
          // streaks. Thinner and finer than a Wolf–Rayet wind; no shells or
          // spirals.
          float start = smoothstep(volStar * 0.995, volStar * 1.08, r);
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
        } else if (volKind < 9.5) {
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
        } else if (volKind < 10.5) {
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
        } else if (volKind < 11.5) {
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
        } else if (volKind < 12.5) {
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
        } else {
          // O-star radiation-driven wind (illustrative): continuity with a
          // beta-law velocity, broken into very fine, sparse clumps flowing
          // outward with faint radial streaks and a mild large-scale
          // directional variation. Mostly transparent; thinner and finer than
          // the Wolf-Rayet wind, without the B-supergiant wind's soft clumps.
          float start = smoothstep(volStar * 0.995, volStar * 1.05, r);
          float fade = 1.0 - smoothstep(volStar * 1.25, max(volEdge(fields.y, 0.72), volStar * 1.8), r);
          if (start * fade < 0.02) return 0.0;
          float v = 0.15 + 0.85 * max(0.0, 1.0 - volStar / r);
          float freq = 7.0 + volClump * 5.0;
          float clumps = volDrift(p, dir, freq, 5.0);
          // Very fine clumps: undersampled by the march at a distance or as a
          // whole-screen close-up; they fade to their mean instead of grain.
          float cl = mix(1.0, mix(${WIND_TERM_MEANS.oClump.toFixed(3)}, smoothstep(0.5, 0.88, clumps) * 2.8, volResolve(1.0 / freq, r)), volClump);
          float streak = 1.0 - abs(volN(dir * 17.0 + volSeed + r * 0.15) * 2.0 - 1.0);
          float fl = mix(1.0, mix(${WIND_TERM_MEANS.oStreak.toFixed(3)}, 0.3 + streak * streak * 1.4, volResolve(r / 17.0, r)), volFilament);
          float pl = mix(1.0, 0.6 + fields.x * 0.8, volAniso);
          rho = start * fade * cl * fl * pl * (volStar * volStar) / (r * r * v) * 0.3 * ${O_WIND_BRIGHTNESS_CALIBRATION.toFixed(3)};
        }
        return rho;
      }`)
      .replace('#include <opaque_fragment>', `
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
        if (t1 <= t0) discard;
        // Steps scale with the chord through the volume: short edge rays
        // and rays that hit the star early cost proportionally less.
        float steps = max(4.0, ceil(volSteps * (t1 - t0) / (2.0 * volOuter)));
        float dt = (t1 - t0) / steps;
        volDtNow = dt;
        // Interleaved-gradient jitter hides step banding (deterministic per pixel).
        float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        vec3 radiance = vec3(0.0);
        float transmit = 1.0;
        for (int i = 0; i < ${VOLUME_MAX_STEPS}; i++) {
          if (float(i) >= steps || transmit < 0.02) break;
          vec3 p = rayO + rayD * (t0 + (float(i) + jitter) * dt);
          float r = length(p);
          vec3 dir = p / max(r, 1e-4);
          float rho = volDensityAt(p, r, dir) * volDensity * (1.0 - smoothstep(volLimit * 0.85, volLimit, r));
          if (rho <= 1e-4) continue;
          float rt = clamp((r - volStar) / max(volOuter - volStar, 1e-3), 0.0, 1.0);
          vec3 tint = mix(volColorA, volColorB, rt);
          // Emission (wind/nebula) ~ rho; dust scatters starlight ~ 1/r^1.2
          // with a mild forward-scattering phase (Henyey–Greenstein g=0.35),
          // so dust between star and viewer glows warmer at the limb.
          float cosTheta = dot(dir, -rayD);
          float phase = 0.8775 / pow(1.1225 - 0.7 * cosTheta, 1.5);
          float glow = volEmission * rho + (1.0 - volEmission) * rho * 0.9 * phase / pow(max(r / volStar, 1.0), 1.2);
          float absorb = 1.0 - exp(-volExtinction * rho * dt);
          radiance += transmit * tint * glow * dt;
          transmit *= 1.0 - absorb;
        }
        float alpha = (1.0 - transmit) * volVeil * volCameraFade;
        // Soft shoulder keeps intense emission from clipping to a flat white rim.
        outgoingLight = (vec3(1.0) - exp(-radiance)) * volVeil * volCameraFade;
        diffuseColor.a = alpha;
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => VOLUME_VERSION;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 3;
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
      const side = inside ? THREE.BackSide : THREE.FrontSide;
      if (material.side !== side) { material.side = side; material.needsUpdate = true; }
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
    : kind === 'o-wind' ? 0.4 : 60;
}
