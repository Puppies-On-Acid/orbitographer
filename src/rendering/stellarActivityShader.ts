import { MAX_ACTIVE_REGIONS } from '../domain/stellarActivitySchedule.ts';
import { MAX_MODES } from '../domain/stellarVariability.ts';
import { REGION_VEC4 } from '../domain/stellarActivityRuntime.ts';
import { COARSE_LAW, ENHANCED_COARSE_GAIN, FACULA_DISPLAY_CONTRAST, FACULA_M_DWARF_LEVEL, FACULA_MAX_CONTRAST, FACULA_NETWORK_MEAN, FACULA_NETWORK_SCALE, FACULA_PATCH_SCALE, FACULA_PLAGE_LEVEL, FACULA_PLAGE_SPREAD, FACULA_RING_LEVEL, GRANULE_AMPLITUDE, GRANULE_FADE, GRANULE_MEAN_OFFSET, GRANULE_REFERENCE, GRANULE_STD, HOT_SOFT_CONTRAST, HOT_SOFT_FADE, HOT_SOFT_PAIRS, MULTISCALE_CONTRAST, MULTISCALE_FADE, MULTISCALE_PAIRS, NATURAL_COARSE_GAIN, MESO_AMPLITUDE, MESO_RATIO, SOFT_RMS, SUPER_AMPLITUDE, SUPER_RATIO, SURFACE_FIELD_VERSION } from '../domain/stellarSurfaceField.ts';
import { MULBERRY32_INCREMENT } from '../domain/seededRandom.ts';

/**
 * Shared GLSL chunks of the living-photosphere family. CPU reference:
 * `src/domain/stellarSurfaceField.ts` (bit-matching hash/site arithmetic; parity is checked
 * by the DEV readback page `?activity-parity`). Change both together and bump
 * SURFACE_FIELD_VERSION (part of the program key).
 *
 * Regimes are COMPILE-TIME defines (one program per regime variant, not per star):
 *   ACT_CELLS    evolving cellular granulation / broad radiative patterns
 *   ACT_REGIONS  active regions: spots, penumbrae, faculae, flare ribbons
 *   ACT_MODES    spherical-harmonic pulsation brightness field
 *   ACT_PATCHES  Ap-like persistent abundance patches
 * Loop bounds follow PERFORMANCE_STANDARD.md: the stencil's outer loop and the region / mode
 * loops are UNIFORM-bounded (no ANGLE/D3D11 unrolling of heavy bodies); small inner loops are
 * constant-bounded.
 */
export const ACTIVITY_SHADER_VERSION = SURFACE_FIELD_VERSION + ':act-4';

export type ActivityVariant = 'convective' | 'radiative' | 'evolved' | 'degenerate' | 'ultracool' | 'neutron' | 'none';
/**
 * Item 3 (owner review): convective and evolved-cool surfaces carry ONE live convection system
 * (fine cells + mesogranular + supergranular soft layers; the baked map is low-passed, see
 * ACT_LOWPASS_BAKE); hot radiative surfaces carry a soft diffuse field with travelling waves and
 * no lanes (ACT_SOFT).
 */
export function activityDefines(variant: ActivityVariant): Record<string, string> {
  switch (variant) {
    case 'convective': return { ACT_CELLS: '1', ACT_COARSE: '1', ACT_REGIONS: '1', ACT_MODES: '1', ACT_LOWPASS_BAKE: '1' };
    case 'radiative': return { ACT_SOFT: '1', ACT_MODES: '1', ACT_PATCHES: '1', ACT_LOWPASS_BAKE: '1' };
    case 'evolved': return { ACT_CELLS: '1', ACT_COARSE: '1', ACT_PLUMES: '1', ACT_MODES: '1', ACT_LOWPASS_BAKE: '1' };
    case 'degenerate': return { ACT_CELLS: '1', ACT_MODES: '1', ACT_PATCHES: '1', ACT_TINT: '1' };
    case 'ultracool': return { ACT_BANDS: '1' };
    case 'neutron': return { ACT_NEUTRON: '1' };
    default: return {};
  }
}

export const ACTIVITY_DECLARATIONS = `
uniform uint actSeed;
uniform uint actBlock;
uniform vec4 actClock;      // seconds in 2 h block, bounded shear, cells per radius, enabled
uniform vec4 actRetention;  // granulation, magnetic, flare, colour coupling (display sampling)
uniform vec4 actMode;       // Natural / Enhanced gains: contrast, penumbra, facula, flare
uniform vec4 actShape;      // granular contrast, spot scale, gravity darkening, regime (0 conv, 1 other)
uniform int actStencil;     // outer stencil half-width (uniform-bounded loop)
uniform vec4 actRegions[${MAX_ACTIVE_REGIONS * REGION_VEC4}];
uniform int actRegionCount;
uniform vec4 actModes[${MAX_MODES}];
uniform int actModeCount;
uniform vec4 actPatches[4];
uniform vec4 actPatchContrast;
uniform int actPatchCount;
uniform float actOcclusion;  // display-only UX Ori-like line-of-sight dimming
uniform vec4 actFamilyTint;  // white-dwarf family opacity tint (rgb) and limb-coefficient delta
uniform vec4 actSpotStyle;   // item 10: (unused x, y), edge softness, F shock strength
uniform vec4 actSpotRatio;   // third pass C1: umbral intensity ratio per band (rgb), penumbra drawn (w)
varying vec3 actLocal;
const float ACT_TAU = 6.283185307179586;
// Item 3: lane widening (cell units): regime softness + pixel footprint. 0 = the parity reference.
float actLane = 0.0;
uint actBits(uint seed) {
  uint t = seed + ${MULBERRY32_INCREMENT}u;
  t = (t ^ (t >> 15u)) * (t | 1u);
  t ^= t + (t ^ (t >> 7u)) * (t | 61u);
  return t ^ (t >> 14u);
}
float actRnd(uint seed) { return float(actBits(seed)) * (1.0 / 4294967296.0); }
#ifdef ACT_CELLS
vec4 actSite(uint seed, ivec3 q, uint block, float seconds) {
  uint h = uint(q.x) * 73856093u ^ uint(q.y) * 19349663u ^ uint(q.z) * 83492791u ^ seed;
  uint pick = actBits(h ^ 0x1b873593u) % 5u;
  int period = pick == 0u ? 360 : pick == 1u ? 480 : pick == 2u ? 600 : pick == 3u ? 720 : 900;
  float offset = float(actBits(h ^ 0x85ebca6bu) % uint(period));
  float elapsed = seconds + offset;
  uint cycle = uint(floor(elapsed / float(period)));
  float age = (elapsed - float(cycle) * float(period)) / float(period);
  uint gen = block * uint(7200 / period) + cycle;
  uint previous = h ^ (gen * 0x9e3779b1u), next = h ^ ((gen + 1u) * 0x9e3779b1u);
  float u = smoothstep(0.0, 1.0, age);
  vec3 p = vec3(q) + 0.5;
  for (int a = 0; a < 3; a++) {
    uint key = uint(a + 1) * 0x85ebca6bu;
    float x = 2.0 * actRnd(previous ^ key) - 1.0, y = 2.0 * actRnd(next ^ key) - 1.0;
    p[a] += 0.43 * (x + (y - x) * u);
  }
  return vec4(p, -0.45 + (0.50 + 0.13 * actRnd(previous ^ 0xa511e9b3u)) * 4.0 * u * (1.0 - u));
}
vec3 actWarp(uint seed, vec3 p) {
  float phase = ACT_TAU * actRnd(seed ^ 0x68bc21ebu);
  vec3 q = p;
  for (int a = 0; a < 3; a++) {
    int j = (a + 1) - 3 * ((a + 1) / 3), k = (a + 2) - 3 * ((a + 2) / 3);
    q[a] += 0.68 * sin(0.46 * p[j] + 0.23 * p[k] + phase + float(a) * 2.0943951023931953)
      + 0.29 * sin(0.93 * p[k] - 0.37 * p[j] + phase * 0.7 + float(a) * 1.37);
  }
  return q;
}
float actCellular(uint seed, vec3 p, uint block, float seconds) {
  vec3 q = actWarp(seed, p);
  ivec3 b = ivec3(floor(q));
  float first = 3.1, second = 3.1;
  for (int i = -actStencil; i <= actStencil; i++) {
    // Fourth pass (performance): all three loops follow the stencil uniform. Display uses 1 (27 cells:
    // jittered sites stay inside their cells, so the nearest and second-nearest sites lie in the 3^3
    // neighbourhood); the GPU parity harness keeps 2 (125 cells) against the CPU mirror.
    for (int j = -actStencil; j <= actStencil; j++) for (int k = -actStencil; k <= actStencil; k++) {
      ivec3 cell = b + ivec3(i, j, k);
      vec3 lo = vec3(cell) + 0.07, hi = vec3(cell) + 0.93;
      vec3 delta = max(vec3(0.0), max(lo - q, q - hi));
      if (dot(delta, delta) - 0.18 > second + 0.0001) continue;
      vec4 s = actSite(seed, cell, block, seconds);
      vec3 diff = s.xyz - q;
      float d = dot(diff, diff) - s.w;
      if (d < first) { second = first; first = d; } else if (d < second) { second = d; }
    }
  }
  float modulation = 0.5 + 0.5 * sin(0.20 * q.x + 0.31 * q.y - 0.27 * q.z + ACT_TAU * actRnd(seed ^ 0x4f1bbcdcu));
  // Third pass B5 (CPU: fieldCellular): wide lane-to-centre ramp plus a radial dome (no flat tiles).
  float interior = smoothstep(0.0, 1.0, (second - first) / (1.1 + 0.2 * modulation + actLane));
  float core = exp(-0.9 * max(0.0, first + 0.45));
  return clamp(-0.86 + interior * (0.8 + 1.0 * core + 0.17 * modulation), -1.0, 1.0);
}
float actGranulation(vec3 d) {
  float a = -actClock.y * d.y * d.y, c = cos(a), s = sin(a);
  return actCellular(actSeed, actClock.z * vec3(c * d.x + s * d.z, d.y, -s * d.x + c * d.z), actBlock, actClock.x);
}
#endif
#ifdef ACT_REGIONS
// [umbra, penumbra, facula, flare] ; suppression returned separately.
vec4 actFeatures(vec3 d, float detail, out float suppression) {
  vec4 result = vec4(0.0);
  suppression = 0.0;
  for (int i = 0; i < actRegionCount; i++) {
    vec4 cw = actRegions[i * ${REGION_VEC4}], fa = actRegions[i * ${REGION_VEC4} + 1], fb = actRegions[i * ${REGION_VEC4} + 2];
    vec4 sh = actRegions[i * ${REGION_VEC4} + 4];
    suppression = max(suppression, fa.w * exp(-max(0.0, 1.0 - dot(d, cw.xyz)) / (cw.w * cw.w)));
    // Fifth pass A3 (CPU: regionFeatures): the plage around the whole spot group, which carries the
    // facular network (pattern and limb law applied in the shading below).
    result.z = max(result.z, ${FACULA_PLAGE_LEVEL.toFixed(2)} * fa.w * exp(-max(0.0, 1.0 - dot(d, cw.xyz)) / (cw.w * cw.w * ${FACULA_PLAGE_SPREAD.toFixed(2)})));
    for (int j = 0; j < 2; j++) {
      vec3 f = j == 0 ? fa.xyz : fb.xyz, other = j == 0 ? fb.xyz : fa.xyz;
      if (dot(d, f) <= 0.0) continue;
      bool lead = j == 1;
      float size = lead ? 0.85 : 1.15 + 0.35 * (1.0 - sh.x);
      float weight = lead ? 1.0 : sh.x;
      float w = cw.w * size;
      vec3 tangent = normalize(other - f * dot(other, f)), side = cross(f, tangent);
      // Item 4: each footpoint has its own seeded shape (CPU reference: regionFeatures).
      float spotSeed = fract(sh.y * (j == 0 ? 7.31 : 13.17) + 0.37 * float(j));
      float psi = spotSeed * 3.14159265, elong = 1.0 + 0.35 * fract(spotSeed * 2.9);
      float x0 = dot(d, tangent) / w, y0 = dot(d, side) / w;
      float x = (x0 * cos(psi) + y0 * sin(psi)) / elong, y = -x0 * sin(psi) + y0 * cos(psi);
      float radius = length(vec2(x, y)), theta = radius > 1e-8 ? atan(y, x) : 0.0;
      float s1 = spotSeed * 6.2831853 + float(j) * 2.1;
      // Third pass C1 (CPU: regionFeatures): soft natural outlines from LOW-order irregularity (no
      // star-shaped 4-6-lobe cut-outs), no radial filament "hair", no regular pore/knot grids. The
      // penumbra is a short narrow smooth band, drawn only where actSpotRatio.w = 1 (F/G/K).
      float k1 = 2.0 + floor(spotSeed * 2.0), k2 = 3.0;
      float a1 = 0.05 + 0.06 * fract(spotSeed * 3.3), a2 = 0.02 + 0.03 * fract(spotSeed * 9.1);
      float irregular = 1.0 + a1 * sin(k1 * theta + s1) + a2 * cos(k2 * theta + 1.1 + s1);
      float rad = radius / irregular;
      float soft = actSpotStyle.z;
      float coreBase = 1.0 - smoothstep(0.07 - 0.02 * soft, 0.15 + 0.1 * soft, rad);
      float core = coreBase;
      float outer = 1.0 - smoothstep(0.17, 0.24, rad);
      float pen = max(0.0, outer - coreBase) * 0.65 * actSpotRatio.w;
      float ring = smoothstep(0.2, 0.32, rad) * (1.0 - smoothstep(0.45, 0.9, rad));
      float knots = 0.75 + 0.25 * sin(3.0 * theta + s1);
      float dx = (x - 0.035 - 0.42 * y * y - 0.012 * detail * sin(23.0 * y)) / 0.031, dy = y / 0.22;
      float ribbon = exp(-(dx * dx + dy * dy)) * mix(1.0, 0.4 + 0.6 * (0.5 + 0.5 * cos(31.0 * y + 1.2 * sin(17.0 * y))), detail);
      result = max(result, vec4(fa.w * weight * core, fa.w * weight * pen, ${FACULA_RING_LEVEL.toFixed(2)} * fa.w * ring * knots, fb.w * ribbon));
    }
  }
  return result;
}
#endif
#if defined(ACT_BANDS) || defined(ACT_COARSE) || defined(ACT_SOFT)
float actValue(vec3 p) {
  vec3 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f);
  uvec3 c = uvec3(ivec3(i));
  float n000 = actRnd(c.x * 73856093u ^ c.y * 19349663u ^ c.z * 83492791u ^ actSeed);
  float n100 = actRnd((c.x + 1u) * 73856093u ^ c.y * 19349663u ^ c.z * 83492791u ^ actSeed);
  float n010 = actRnd(c.x * 73856093u ^ (c.y + 1u) * 19349663u ^ c.z * 83492791u ^ actSeed);
  float n110 = actRnd((c.x + 1u) * 73856093u ^ (c.y + 1u) * 19349663u ^ c.z * 83492791u ^ actSeed);
  float n001 = actRnd(c.x * 73856093u ^ c.y * 19349663u ^ (c.z + 1u) * 83492791u ^ actSeed);
  float n101 = actRnd((c.x + 1u) * 73856093u ^ c.y * 19349663u ^ (c.z + 1u) * 83492791u ^ actSeed);
  float n011 = actRnd(c.x * 73856093u ^ (c.y + 1u) * 19349663u ^ (c.z + 1u) * 83492791u ^ actSeed);
  float n111 = actRnd((c.x + 1u) * 73856093u ^ (c.y + 1u) * 19349663u ^ (c.z + 1u) * 83492791u ^ actSeed);
  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y), mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}
vec3 actBlockOffset(uint k) { return vec3(actRnd(k ^ 0x27d4eb2du), actRnd(k ^ 0x165667b1u), actRnd(k ^ 0x9e3779b9u)) * 37.0; }
// Item 3: a slowly evolving soft field, continuous across 2 h blocks (crossfaded layers).
float actSoft(vec3 q, float drift, float salt) {
  float u = actClock.x / 7200.0;
  vec3 oa = actBlockOffset(actBlock) + salt, ob = actBlockOffset(actBlock + 1u) + salt;
  float a = 0.62 * actValue(q + vec3(0.0, 0.0, u * drift) + oa) + 0.38 * actValue(q * 2.11 + vec3(u * drift, 0.0, 0.0) + oa + 3.7);
  float b = 0.62 * actValue(q + vec3(0.0, 0.0, (u - 1.0) * drift) + ob) + 0.38 * actValue(q * 2.11 + vec3((u - 1.0) * drift, 0.0, 0.0) + ob + 3.7);
  return mix(a, b, smoothstep(0.0, 1.0, u));
}
#endif
#ifdef ACT_BANDS
uniform vec4 actBands;     // band count, band contrast, cloud-window fraction, window emission gain
uniform vec4 actBandClock; // crossfade phase, zonal shear, cloud cells per radius, enabled
// Cheap evolving cloud field (measured: the cellular stencil cost ~1.2 ms for three L/T/Y discs):
// trilinear hashed value noise, two octaves, drifting slowly on simulation time.
float actCloudLayer(vec3 q) { return 0.65 * actValue(q) + 0.35 * actValue(q * 2.13 + 7.1); }
float actClouds(vec3 d) {
  // Continuous across block seams: layer b of block k equals layer a of block k + 1 at the seam.
  float u = actClock.x / 7200.0;
  vec3 q = d * actBandClock.z;
  float a = actCloudLayer(q + vec3(0.0, 0.0, u * 3.0) + actBlockOffset(actBlock));
  float b = actCloudLayer(q + vec3(0.0, 0.0, (u - 1.0) * 3.0) + actBlockOffset(actBlock + 1u));
  return mix(a, b, smoothstep(0.0, 1.0, u));
}
// Alternating zonal jets with a bounded two-phase sheared drift (no unbounded shear).
float actBandField(vec3 d) {
  float lat = asin(clamp(d.y, -1.0, 1.0)), lon = atan(d.z, d.x);
  float jets = cos(lat * actBands.x);
  float ua = actBandClock.x, ub = fract(ua + 0.5);
  float la = lon - actBandClock.y * jets * ua * ACT_TAU, lb = lon - actBandClock.y * jets * ub * ACT_TAU;
  float wa = sin(lat * actBands.x * 2.0 + 0.35 * sin(2.0 * la + lat * 3.0) + 0.15 * sin(5.0 * la - lat * 7.0));
  float wb = sin(lat * actBands.x * 2.0 + 0.35 * sin(2.0 * lb + lat * 3.0) + 0.15 * sin(5.0 * lb - lat * 7.0));
  return mix(wa, wb, abs(ua - 0.5) * 2.0);
}
#endif
#ifdef ACT_NEUTRON
uniform vec4 actNeutron;   // compactness u (0 = no bending drawn), hotspot contrast, enabled, burst/flare
uniform vec4 actSpots[2];  // hotspot cap directions (body frame) and angular radii
uniform vec4 actNeutronSpin; // x: spin sweep over one displayed frame (rad; fifth pass F4)
varying vec3 actViewLocal; // direction to the camera in the body frame
// Beloborodov (2002) light bending: a mesh fragment at apparent angle alpha shows the surface point
// at emission angle psi with 1 - cos(alpha) = (1 - cos(psi))(1 - u), so caps behind the limb appear.
float actHotspots(vec3 d, vec3 v) {
  float ca = clamp(dot(d, v), 0.0, 1.0);
  vec3 dir = d;
  if (actNeutron.x > 0.0) {
    float cp = 1.0 - (1.0 - ca) / (1.0 - actNeutron.x);
    vec3 t = d - ca * v;
    float tl = length(t);
    if (tl > 1e-5) dir = cp * v + sqrt(max(0.0, 1.0 - cp * cp)) * (t / tl);
  }
  // Fifth pass F4: average over the spin sweep of one displayed frame (about the body's spin axis, +Y):
  // a fast rotator's caps smear into bands at their latitudes; zero sweep = the caps themselves.
  float h = 0.0;
  for (int k = 0; k < 8; k++) {
    float a = actNeutronSpin.x * ((float(k) + 0.5) / 8.0 - 0.5), ca2 = cos(a), sa2 = sin(a);
    for (int i = 0; i < 2; i++) {
      vec3 c = actSpots[i].xyz;
      c = vec3(ca2 * c.x + sa2 * c.z, c.y, -sa2 * c.x + ca2 * c.z);
      h += exp(-max(0.0, 1.0 - dot(dir, c)) / (actSpots[i].w * actSpots[i].w * 0.5)) / 8.0;
    }
  }
  return h;
}
#endif
#ifdef ACT_MODES
float actLegendre(int l, int m, float x) {
  int a = m < 0 ? -m : m;
  float s = sqrt(max(0.0, 1.0 - x * x));
  if (l == 0) return 1.0;
  if (l == 1) return a == 0 ? x : s;
  if (l == 2) return a == 0 ? 0.5 * (3.0 * x * x - 1.0) : a == 1 ? 3.0 * x * s / 1.5 : s * s;
  return a == 0 ? 0.5 * (5.0 * x * x * x - 3.0 * x) : a == 1 ? 1.5 * (5.0 * x * x - 1.0) * s / 2.7 : a == 2 ? 15.0 * x * s * s / 5.8 : s * s * s;
}
float actPulsation(vec3 d) {
  float b = 0.0, lon = atan(d.z, d.x);
  for (int i = 0; i < actModeCount; i++) {
    vec4 m = actModes[i];
    b += m.z * actLegendre(int(m.x), int(m.y), d.y) * cos(m.y * lon - m.w);
  }
  return b;
}
#endif
`;

/**
 * Fragment body: modulates the family radiance `stellarRadiance` already computed by the
 * accepted shading branch. `fields`/`buriedHeat` are the baked map channels.
 */
export const ACTIVITY_FRAGMENT = `
  if (actClock.w > 0.5) {
    vec3 actD = normalize(actLocal);
    // Projected size of one cell in pixels from screen-space derivatives (foreshortening included).
    // Fourth pass C1/E1: the true angle per pixel (the larger screen derivative). length(fwidth())
    // summed |dx|+|dy| per component, overestimating the footprint 1.4-2x: a 10 px granule was treated
    // as 5-7 px and faded almost to nothing by the 4-12 px fade (measured granule-only std 1.3 levels).
    float actAngle = max(max(length(dFdx(actD)), length(dFdy(actD))), 1e-6);
    float actGain = 1.0, actFlare = 0.0;
    vec3 actTint = vec3(1.0);
    float actCoarse = 0.0;
    #ifdef ACT_CELLS
      // Item 3 (CPU mirror: photosphereLod): fine cells fade over 4-12 px; lanes widen with the
      // pixel footprint; meso- and supergranular soft layers take over as the fine cells fade.
      float actCellPx = 1.0 / (actClock.z * actAngle);
      float actDetail = smoothstep(4.0, 12.0, actCellPx) * actRetention.x;
      actLane = actShape.w + clamp(0.8 / actCellPx, 0.0, 0.5);
      #ifdef ACT_PLUMES
        // Evolved cool envelopes (item 3): a few large, soft-edged convective plumes with nested
        // mid-scale and fine turbulence (no Voronoi lanes, no "cracked plate"); slow evolution.
        vec3 actPq = actD * actClock.z;
        float actPlume = 0.55 * actSoft(actPq, 0.25, 1.0) + 0.3 * actSoft(actPq * 2.7, 0.5, 2.0) + 0.15 * actSoft(actPq * 7.3, 1.0, 3.0);
        float actRaw = ${GRANULE_REFERENCE.toFixed(3)} + (actPlume - 0.5) * 2.2;
        actDetail = smoothstep(2.0, 6.0, actCellPx) * actRetention.x;
      #else
        #ifdef ACT_REGIONS
          // Fourth pass C1: granules emerge over 3-8 px (the 4-12 px fade made the 1.5 R step soft and
          // the closest step pop; footprint-widened lanes keep 3 px cells from aliasing).
          float actGranW = smoothstep(${GRANULE_FADE[0].toFixed(1)}, ${GRANULE_FADE[1].toFixed(1)}, actCellPx) * actRetention.x;
          float actRaw = actGranW > 0.001 ? actGranulation(actD) : ${GRANULE_REFERENCE.toFixed(3)};
          // Fourth pass C1 (CPU mirror: multiScaleWeights in stellarSurfaceField.ts): ONE nested
          // multi-scale field. Octave pairs at ${MULTISCALE_PAIRS.map(p => p.scale).join(' / ')} granule sizes, the physical
          // granule cells and a sub-granular pair; each part fades OUT only when it becomes smaller
          // than a few pixels (never when zooming in), so a blotch seen at medium zoom stays put and
          // gains structure inside it. The visible parts are renormalised to a constant RMS
          // contrast (with a floor of one unit, so a barely resolved disc stays smooth).
          vec3 actMq = actD * actClock.z;
          float actMsum = 0.0, actMnorm = 0.0;
          ${MULTISCALE_PAIRS.map((p, i) => `{
            float w = smoothstep(${MULTISCALE_FADE[0].toFixed(1)}, ${MULTISCALE_FADE[1].toFixed(1)}, actCellPx * ${p.scale.toFixed(2)}) * ${p.amplitude.toFixed(2)};
            if (w > 0.001) actMsum += w * (actSoft(actMq / ${p.scale.toFixed(2)}, ${p.drift.toFixed(2)}, ${(41 + 7 * i).toFixed(1)}) - 0.5) / ${SOFT_RMS.toFixed(3)};
            actMnorm += w * w;
          }`).join('\n          ')}
          {
            float w = actGranW * ${GRANULE_AMPLITUDE.toFixed(2)};
            if (w > 0.001) actMsum += w * (actRaw - ${(GRANULE_REFERENCE + GRANULE_MEAN_OFFSET).toFixed(3)}) / ${GRANULE_STD.toFixed(3)};
            actMnorm += w * w;
          }
          float actMfield = actMsum / max(sqrt(actMnorm), 1.0);
        #else
          float actRaw = actDetail > 0.001 ? actGranulation(actD) : ${GRANULE_REFERENCE.toFixed(3)};
        #endif
      #endif
      // Fourth pass C1: convective stars (ACT_REGIONS) use the multi-scale field above instead.
      #if defined(ACT_COARSE) && !defined(ACT_REGIONS)
        float actMesoW = (1.0 - smoothstep(4.0, 12.0, actCellPx)) * smoothstep(2.0, 6.0, actCellPx * ${MESO_RATIO.toFixed(1)});
        float actSuperW = smoothstep(2.0, 6.0, actCellPx * ${SUPER_RATIO.toFixed(1)}) * (1.0 - 0.6 * smoothstep(4.0, 12.0, actCellPx));
        if (actMesoW + actSuperW > 0.001) {
          vec3 actQ = actD * actClock.z;
          actCoarse = actMesoW * (actSoft(actQ / ${MESO_RATIO.toFixed(1)}, 0.6, 0.0) - 0.5) * ${(2 * MESO_AMPLITUDE).toFixed(3)}
            + actSuperW * (actSoft(actQ / ${SUPER_RATIO.toFixed(1)}, 0.15, 17.0) - 0.5) * ${(2 * SUPER_AMPLITUDE).toFixed(3)};
          actCoarse *= actMode.x > 0.8 ? ${ENHANCED_COARSE_GAIN.toFixed(2)} : ${NATURAL_COARSE_GAIN.toFixed(2)};
        }
      #endif
    #elif defined(ACT_SOFT)
      // Hot radiative envelopes: a soft diffuse field with slow travelling waves; no lanes.
      // One wave period per 2 h block keeps the phase continuous across blocks.
      float actDetail = 0.0, actRaw = ${GRANULE_REFERENCE.toFixed(3)};
      float actLon = atan(actD.z, actD.x), actLat = asin(clamp(actD.y, -1.0, 1.0));
      float actWave = sin(4.0 * actLon + 3.0 * actLat - ACT_TAU * actClock.x / 7200.0) * sin(2.0 * actLon - 1.7 * actLat + 0.9);
      actCoarse = 0.35 * ((actSoft(actD * 6.0, 0.25, 5.0) - 0.5) * 1.2 + 0.35 * actWave);
      // Fourth pass C5 (owner: a hot supergiant at its closest zoom was a flat wall): finer soft octave
      // pairs that appear only once resolved (a pair fades in over 3-8 px), renormalised to a constant
      // subtle contrast and applied as displayed (after the shoulder; actDisplayGain). Not on
      // Wolf-Rayet photospheres (their visible surface is the opaque wind: no texture, D4).
      #ifndef STELLAR_WIND_EDGE
      {
        float actHsum = 0.0, actHnorm = 0.0;
        ${HOT_SOFT_PAIRS.map((f, i) => `{
          float w = smoothstep(${HOT_SOFT_FADE[0].toFixed(1)}, ${HOT_SOFT_FADE[1].toFixed(1)}, 1.0 / (${f.toFixed(1)} * actAngle));
          if (w > 0.001) actHsum += w * (actSoft(actD * ${f.toFixed(1)}, 0.4, ${(61 + 5 * i).toFixed(1)}) - 0.5) / ${SOFT_RMS.toFixed(3)};
          actHnorm += w * w;
        }`).join('\n        ')}
        float actHot = actHsum / max(sqrt(actHnorm), 1.0) * (actMode.x > 0.8 ? ${HOT_SOFT_CONTRAST.enhanced.toFixed(3)} : ${HOT_SOFT_CONTRAST.natural.toFixed(3)});
        actDisplayGain = vec3(max(0.5, 1.0 + actHot)) * pow(vec3(max(1.0 + actHot, 0.5)), stellarTempSlope - 1.0);
      }
      #endif
    #else
      float actDetail = 0.0, actRaw = ${GRANULE_REFERENCE.toFixed(3)};
    #endif
    // Fourth pass B2: the per-pixel true-sphere mu (STELLAR_TRUE_SPHERE in stellarMaterial.ts).
    float actMu = stellarMuTrue;
    #ifdef ACT_REGIONS
      float actSuppression = 0.0;
      float actSpotDetail = smoothstep(8.0, 35.0, 0.03 / actAngle);
      vec4 actFeat = actRegionCount > 0 ? actFeatures(actD, actSpotDetail, actSuppression) : vec4(0.0);
      actFeat *= vec4(actShape.y, actShape.y, 1.0, 1.0) * vec4(actRetention.y, actRetention.y, actRetention.y, 1.0);
      float actPen = clamp(actFeat.y * actMode.y, 0.0, 1.0), actFac = clamp(actFeat.z * actMode.z, 0.0, 1.0);
      float actFl = clamp(actFeat.w * actMode.w, 0.0, 3.0);
      float actQuiet = (1.0 - 0.85 * actSuppression * actRetention.y) * (1.0 - clamp(actFeat.x * 1.6, 0.0, 1.0)) * (1.0 - 0.7 * clamp(actPen * 1.4, 0.0, 1.0));
      // Third pass B4: the meso/supergranular soft layers act directly (x0.6), not through the fine
      // granule law's x0.2 compression, so convection structure reads at mid and close zoom.
      // Fourth pass C1/C2: a constant RMS brightness contrast of a few percent AS DISPLAYED (Natural;
      // Enhanced raises only the contrast), scaled by the family contrast and suppressed in active
      // regions. It is applied after the display shoulder (actDisplayGain, see stellarMaterial.ts):
      // the discs sit on the shoulder, where a radiance contrast shows ~3x smaller (measured).
      float actGran = 0.0;
      // No family factor: the field is already a few percent as displayed, and the M6's fine cells must
      // stay visible at its closest zoom (owner, C1; the M family factor 0.55 left them flat).
      float actConv = actMfield * (actMode.x > 0.8 ? ${MULTISCALE_CONTRAST.enhanced.toFixed(3)} : ${MULTISCALE_CONTRAST.natural.toFixed(3)}) * actQuiet;
      actDisplayGain = max(0.5, 1.0 + actConv) * pow(vec3(max(1.0 + actConv, 0.5)), stellarTempSlope - 1.0);
      // Third pass C1: spots darken by the Planck ratio at T - dT (redder AND darker), the penumbra
      // at about T - 0.4 dT (ratio^0.33 per band); faculae (C2) brighten toward the limb.
      float actCovU = 1.0 - exp(-4.2 * actFeat.x), actCovP = 1.0 - exp(-2.8 * actPen);
      vec3 actSpotFactor = mix(vec3(1.0), actSpotRatio.rgb, actCovU) * mix(vec3(1.0), pow(actSpotRatio.rgb, vec3(0.33)), actCovP);
      // Fifth pass A3 (CPU: facularDisplayContrast): faculae as a bright, slightly whiter, patchy and
      // filamentary network in the plage around active regions, nearly invisible at disc centre and
      // brightening toward the limb, applied AS DISPLAYED (after the shoulder, like convection: before
      // it, the fourth pass's facular gain showed ~3x weaker and was not visible). Fainter on M dwarfs.
      actGain = max(0.03, 1.0 + actGran);
      #if defined(ACT_BANDS) || defined(ACT_COARSE) || defined(ACT_SOFT)
      if (actFac > 0.003) {
        // Two octaves of narrow ridges (network lanes) so the plage reads as filaments, not a smooth wash;
        // each fades to its mean once its lanes fall below ~2 px.
        // Lanes = level set around the noise median (the smooth value noise has an RMS of ~0.135, so a
        // ridge on |2n - 1| covered most of the area and read as a smooth wash).
        float actNet1 = 1.0 - smoothstep(0.0, 0.085, abs(actSoft(actD * ${FACULA_NETWORK_SCALE.toFixed(1)}, 0.1, 81.0) - 0.5));
        float actNet2 = 1.0 - smoothstep(0.0, 0.085, abs(actSoft(actD * ${(FACULA_NETWORK_SCALE * 2.2).toFixed(1)}, 0.1, 83.0) - 0.5));
        actNet1 = mix(${FACULA_NETWORK_MEAN.toFixed(2)}, actNet1, smoothstep(2.0, 5.0, 1.0 / (${(FACULA_NETWORK_SCALE * 2.11).toFixed(2)} * actAngle)));
        actNet2 = mix(${FACULA_NETWORK_MEAN.toFixed(2)}, actNet2, smoothstep(2.0, 5.0, 1.0 / (${(FACULA_NETWORK_SCALE * 2.2 * 2.11).toFixed(2)} * actAngle)));
        // Broken into fragments (no continuous contour lines): faculae are clumps and short filaments.
        float actNet = max(actNet1, 0.75 * actNet2) * mix(0.25, 1.0, smoothstep(0.35, 0.65, actSoft(actD * ${(FACULA_NETWORK_SCALE * 1.7).toFixed(1)}, 0.1, 85.0)));
        float actPatch = smoothstep(0.35, 0.7, actSoft(actD * ${FACULA_PATCH_SCALE.toFixed(1)}, 0.05, 87.0));
        float actFacF = actFac * (0.25 + 0.75 * actPatch) * (0.4 + 1.3 * actNet) * (1.0 - clamp(actFeat.x * 1.6, 0.0, 1.0)) * (1.0 - clamp(actPen * 1.4, 0.0, 1.0));
        float actFacE = min(${FACULA_MAX_CONTRAST.toFixed(3)}, ${FACULA_DISPLAY_CONTRAST.toFixed(3)} * actFacF * pow(1.0 - actMu, 1.5) * smoothstep(0.0, 0.05, actMu)) * (actSpotRatio.w > 0.5 ? 1.0 : ${FACULA_M_DWARF_LEVEL.toFixed(2)});
        actDisplayGain *= vec3(1.0 + 0.92 * actFacE, 1.0 + actFacE, 1.0 + 1.12 * actFacE);
      }
      #endif
      if (actSpotStyle.w > 0.0) {
        // Item 4 (ST-F): subtle shock-like disturbances, faint brightening fronts expanding from seeded
        // sites (one per coarse surface cell and 20-minute slot; slot length divides the 2 h block).
        vec3 actShockQ = actD * 2.5;
        ivec3 actShockCell = ivec3(floor(actShockQ));
        float actSlot = floor(actClock.x / 1200.0), actAge = fract(actClock.x / 1200.0);
        uint actShockKey = uint(actShockCell.x + 64) * 73856093u ^ uint(actShockCell.y + 64) * 19349663u ^ uint(actShockCell.z + 64) * 83492791u
          ^ actSeed ^ (actBlock * 6u + uint(actSlot)) * 0x9e3779b1u;
        vec3 actShockSite = normalize(vec3(actShockCell) + vec3(actRnd(actShockKey), actRnd(actShockKey ^ 0x68bc21ebu), actRnd(actShockKey ^ 0x02e5be93u)));
        float actFront = acos(clamp(dot(actD, actShockSite), -1.0, 1.0)) - 0.25 * actAge;
        float actShock = exp(-actFront * actFront / 0.0004) * (1.0 - actAge) * step(0.6, actRnd(actShockKey ^ 0x1b873593u));
        actGain *= 1.0 + actSpotStyle.w * actShock * actDetail * (actMode.x > 0.8 ? 0.08 : 0.03) * actRetention.x;
      }
      actTint = actSpotFactor;
      actFlare = 1.0 - exp(-3.0 * actFl * (0.55 + 0.45 * actMu));
    #else
      float actC = (actRaw - ${GRANULE_REFERENCE.toFixed(3)}) * actDetail * actMode.x * actShape.x;
      float actCc = actCoarse * actMode.x * actShape.x;
      actGain = 1.0 + (0.2 * actC + 0.045 * actC * abs(actC) + ${COARSE_LAW.toFixed(2)} * actCc) / 0.79;
    #endif
    #ifdef ACT_MODES
      float actPulse = actModeCount > 0 ? actPulsation(actD) : 0.0;
      #ifdef ACT_TINT
        // Item 17: Enhanced boosts the white-dwarf mode pattern's spatial contrast (labelled illustrative).
        actPulse *= actMode.x > 0.8 ? 1.6 : 1.0;
      #endif
      actGain *= 1.0 + actPulse;
      // Radial pulsators are hotter (bluer) near maximum: a bounded display tint.
      actTint *= vec3(1.0 - 0.6 * actRetention.w * actPulse, 1.0, 1.0 + 0.8 * actRetention.w * actPulse);
    #endif
    #ifdef ACT_PATCHES
      for (int i = 0; i < actPatchCount; i++) {
        vec4 pp = actPatches[i];
        actGain *= 1.0 + actPatchContrast[i] * exp(-max(0.0, 1.0 - dot(actD, pp.xyz)) / (pp.w * pp.w * 0.5));
      }
    #endif
    #ifdef ACT_BANDS
      // Item 9: once the #102-pipeline cloud map is present it is the ONE cloud system.
      if (actBandClock.w > 0.5 && ultracoolMapReady < 0.5) {
        // Ultracool atmosphere: zonal bands and patchy cloud windows into deeper, warmer layers
        // (intrinsic emission only; reflected companion light is added separately below).
        float actBand = actBandField(actD);
        float actCloud = actClouds(actD);
        float actWin = smoothstep(1.0 - actBands.z, 1.0 - actBands.z + 0.18, actCloud);
        actGain *= (1.0 + actBands.y * actBand * actMode.x) * (1.0 + actBands.w * actWin * actMode.x);
      }
    #endif
    #ifdef ACT_NEUTRON
      // Compact thermal surface with asymmetric hotspots (NICER-inspired, not a measured map) and a
      // restrained burst brightening; display radiance only.
      // Item 19: bursts are short LOCALIZED brightenings at the magnetic field region (the hotspot caps).
      actGain *= 1.0 + actHotspots(actD, normalize(actViewLocal)) * (actNeutron.y + 2.0 * actNeutron.w);
    #endif
    #ifdef ACT_TINT
      actTint *= actFamilyTint.rgb * (1.0 - actFamilyTint.w * 0.7 * (1.0 - actMu));
    #endif
    // Display-only gravity darkening for families without the M5 dwarf branch.
    actGain *= 1.0 - actShape.z * (1.0 - actD.y * actD.y);
    // Third pass A5: the brightness variation is a temperature variation (per-band Planck slope).
    // Fourth pass C2 (owner): the PHYSICAL slope (x1; the third pass's x1.6 made blue and brown
    // patches): a dimmer patch is slightly warmer, a brighter one slightly whiter, nothing more.
    stellarRadiance *= actGain * actTint * (1.0 - actOcclusion) * pow(vec3(max(actGain, 1e-3)), stellarTempSlope - 1.0);
    stellarRadiance += actFlare * vec3(1.0, 0.99, 0.96) * 2.4 * max(stellarEmission, 0.6);
  }
`;
