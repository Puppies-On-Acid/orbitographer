import { mulberry32Bits } from './seededRandom.ts';
/**
 * CPU REFERENCE of the procedural living-photosphere field (GLSL twin:
 * `src/rendering/stellarActivityShader.ts`; change both together and bump
 * SURFACE_FIELD_VERSION, which is part of the stellar program key).
 *
 * Port of the owner-accepted P1 V4 coherent cellular evolution (checkpoint 5B) and the 5C.1
 * photospheric morphology, generalized from the 512-cells-per-radius solar recipe to a
 * per-star cell scale and lifecycle dilation, with the open 5C.1 appearance notes addressed:
 *  - polygonal bright cell interiors -> rounder interior shaping (radial core falloff);
 *  - granulation visible inside umbrae -> convection suppressed under umbra/penumbra;
 *  - spoke-like regular penumbral filaments -> per-spot filament count and an irregular
 *    incommensurate modulation;
 *  - similar-looking bipoles -> leading/following asymmetry (compact leading spot, a more
 *    fragmented following polarity) from the schedule's per-region draws.
 * Display morphology only: no physical radiometry, temperature or measured field.
 */
// surface-field-3: domed granules (B5), soft spot outlines without penumbral
// hair (C1), stronger meso/supergranular layers at mid zoom (B4).
export const SURFACE_FIELD_VERSION = 'surface-field-3';
export const FIELD_BLOCK_MS = 7_200_000;
export const CELL_PERIODS = [360, 480, 600, 720, 900] as const;

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smooth01 = (x: number) => { x = clamp(x); return x * x * (3 - 2 * x); };
const smoothstep = (a: number, b: number, x: number) => smooth01((x - a) / (b - a));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const TAU = 2 * Math.PI;

/** Mulberry32 single step on a 32-bit seed (identical to the GLSL `actBits`). */
export const fieldBits = (seed: number): number => mulberry32Bits(seed >>> 0);
const rnd = (s: number) => fieldBits(s >>> 0) / 4294967296;

/** One evolving power-cell site (P1 V4): position and power weight. */
export function fieldSite(seed: number, i: number, j: number, k: number, block: number, seconds: number): [number, number, number, number] {
  const h = (Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791) ^ seed) >>> 0;
  const period = CELL_PERIODS[fieldBits(h ^ 0x1b873593) % 5];
  const offset = fieldBits(h ^ 0x85ebca6b) % period;
  const elapsed = seconds + offset;
  const cycle = Math.floor(elapsed / period);
  const age = (elapsed - cycle * period) / period;
  const gen = (Math.imul(block >>> 0, 7200 / period) + cycle) >>> 0;
  const prev = (h ^ Math.imul(gen, 0x9e3779b1)) >>> 0, next = (h ^ Math.imul((gen + 1) >>> 0, 0x9e3779b1)) >>> 0;
  const u = smooth01(age);
  const q = [i, j, k];
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const key = Math.imul(a + 1, 0x85ebca6b) >>> 0;
    const x = 2 * rnd(prev ^ key) - 1, y = 2 * rnd(next ^ key) - 1;
    out[a] = q[a] + 0.5 + 0.43 * (x + (y - x) * u);
  }
  out[3] = -0.45 + (0.5 + 0.13 * rnd(prev ^ 0xa511e9b3)) * 4 * u * (1 - u);
  return out;
}

export function fieldWarp(seed: number, p: readonly number[]): [number, number, number] {
  const phase = TAU * rnd(seed ^ 0x68bc21eb);
  const q: [number, number, number] = [p[0], p[1], p[2]];
  for (let a = 0; a < 3; a++) {
    const j = (a + 1) % 3, k = (a + 2) % 3;
    q[a] += 0.68 * Math.sin(0.46 * p[j] + 0.23 * p[k] + phase + a * 2.0943951023931953)
      + 0.29 * Math.sin(0.93 * p[k] - 0.37 * p[j] + phase * 0.7 + a * 1.37);
  }
  return q;
}

/**
 * Neutral reference subtracted from the granulation field (formerly 0.265). Third pass B5 widened the
 * granule ramp (twice: after the Phase 2 review rounder still), lowering the field mean by 0.763
 * (40k-sample estimate: 0.162 -> -0.601); the
 * reference moves by the same amount so the disc's mean brightness is unchanged. GLSL uses this value.
 */
export const GRANULE_REFERENCE = -0.498;

/** Cellular brightness field in [-1, 1] (bright interiors, dark lanes). */
export function fieldCellular(seed: number, p: readonly number[], block: number, seconds: number, lane = 0): number {
  const q = fieldWarp(seed, p);
  const b = [Math.floor(q[0]), Math.floor(q[1]), Math.floor(q[2])];
  let first = 3.1, second = 3.1;
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) {
    const c = [b[0] + i, b[1] + j, b[2] + k];
    let lb = -0.18;
    for (let a = 0; a < 3; a++) { const dd = Math.max(0, c[a] + 0.07 - q[a], q[a] - c[a] - 0.93); lb += dd * dd; }
    if (lb > second + 0.0001) continue;
    const s = fieldSite(seed, c[0], c[1], c[2], block, seconds);
    const dx = s[0] - q[0], dy = s[1] - q[1], dz = s[2] - q[2];
    const dist = dx * dx + dy * dy + dz * dz - s[3];
    if (dist < first) { second = first; first = dist; } else if (dist < second) second = dist;
  }
  const modulation = 0.5 + 0.5 * Math.sin(0.20 * q[0] + 0.31 * q[1] - 0.27 * q[2] + TAU * rnd(seed ^ 0x4f1bbcdc));
  // `lane` widens the dark lanes (pixel footprint + regime softness), never narrows them.
  // Third pass B5: a WIDE ramp from the lane to the centre and a stronger radial dome, so granules
  // are bright, slightly domed centres dimming toward rounded edges; the lanes are where that dimming
  // ends, not drawn lines or flat Voronoi plateaus.
  const interior = smooth01((second - first) / (1.1 + 0.2 * modulation + lane));
  const core = Math.exp(-0.9 * Math.max(0, first + 0.45));
  return clamp(-0.86 + interior * (0.8 + 1.0 * core + 0.17 * modulation), -1, 1);
}

/**
 * Evolving granulation at a BODY-frame unit direction. `shear` is the bounded oscillating
 * differential term (radians), `cells` the cells-per-radius scale.
 */
export function granulationField(seed: number, block: number, seconds: number, shear: number, cells: number, d: readonly number[]): number {
  const a = -shear * d[1] * d[1], c = Math.cos(a), s = Math.sin(a);
  return fieldCellular(seed, [cells * (c * d[0] + s * d[2]), cells * d[1], cells * (-s * d[0] + c * d[2])], block, seconds);
}

/** One region record as packed for the GPU (see stellarActivitySchedule.writeRegionRecord). */
export interface FieldRegion {
  center: readonly number[]; width: number; footA: readonly number[]; strength: number; footB: readonly number[]; flare: number;
  /** Leading/following asymmetry and per-region shape seed (packed in the 4th vec4). */
  asymmetry: number; shapeSeed: number;
}
const fract = (v: number) => v - Math.floor(v);
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: readonly number[]) => { const n = Math.hypot(a[0], a[1], a[2]); return [a[0] / n, a[1] / n, a[2] / n]; };

/**
 * 5C.1 spot / penumbra / facula / flare-ribbon morphology around each footpoint, with the
 * production refinements described above. Returns [umbra, penumbra, facula, flare,
 * suppression]. `detail` is the resolution weight for spot-scale structure (0..1).
 */
export function regionFeatures(d: readonly number[], regions: readonly FieldRegion[], detail: number, penumbraDrawn = true): [number, number, number, number, number] {
  let umbra = 0, penumbra = 0, facula = 0, flare = 0, suppression = 0;
  for (const r of regions) {
    suppression = Math.max(suppression, r.strength * Math.exp(-Math.max(0, 1 - dot(d, r.center)) / (r.width * r.width)));
    // Fifth pass A3 (GLSL: actFeatures): the plage around the whole group carries the facular network.
    facula = Math.max(facula, FACULA_PLAGE_LEVEL * r.strength * Math.exp(-Math.max(0, 1 - dot(d, r.center)) / (r.width * r.width * FACULA_PLAGE_SPREAD)));
    for (let j = 0; j < 2; j++) {
      const f = j === 0 ? r.footA : r.footB, other = j === 0 ? r.footB : r.footA;
      if (dot(d, f) <= 0) continue;
      // Leading (B) polarity: compact, strong; following (A): larger and fragmented.
      const lead = j === 1;
      const size = lead ? 0.85 : 1.15 + 0.35 * (1 - r.asymmetry);
      const weight = lead ? 1 : r.asymmetry;
      const w = r.width * size;
      const tangent = norm(other.map((v, i) => v - f[i] * dot(other, f)));
      const side = cross(f, tangent);
      // Item 4 (owner review): each footpoint has its OWN seeded shape (harmonics, amplitudes,
      // elongation axis), so leading and following spots are never near-identical pairs.
      const spotSeed = fract(r.shapeSeed * (j === 0 ? 7.31 : 13.17) + 0.37 * j);
      const psi = spotSeed * 3.14159265, elong = 1 + 0.35 * fract(spotSeed * 2.9);
      const x0 = dot(d, tangent) / w, y0 = dot(d, side) / w;
      const x = (x0 * Math.cos(psi) + y0 * Math.sin(psi)) / elong, y = -x0 * Math.sin(psi) + y0 * Math.cos(psi);
      const radius = Math.hypot(x, y), theta = radius > 1e-8 ? Math.atan2(y, x) : 0;
      const s1 = spotSeed * 6.2831853 + j * 2.1;
      // Third pass C1 (owner review): soft natural outlines from LOW-order irregularity (no
      // star-shaped 4-6-lobe cut-outs), no radial filament "hair", no regular pore/knot grids;
      // integer harmonics only (continuous across the atan branch cut). The penumbra is a short
      // narrow smooth band, F/G/K only (penumbraDrawn). Edge softness here: spotStyle z = 0.
      const k1 = 2 + Math.floor(spotSeed * 2), k2 = 3;
      const a1 = 0.05 + 0.06 * fract(spotSeed * 3.3), a2 = 0.02 + 0.03 * fract(spotSeed * 9.1);
      const irregular = 1 + a1 * Math.sin(k1 * theta + s1) + a2 * Math.cos(k2 * theta + 1.1 + s1);
      const rad = radius / irregular;
      const coreBase = 1 - smoothstep(0.07, 0.15, rad);
      const core = coreBase;
      const outer = 1 - smoothstep(0.17, 0.24, rad);
      const pen = Math.max(0, outer - coreBase) * 0.65 * (penumbraDrawn ? 1 : 0);
      const ring = smoothstep(0.2, 0.32, rad) * (1 - smoothstep(0.45, 0.9, rad));
      const knots = 0.75 + 0.25 * Math.sin(3 * theta + s1);
      const dx = (x - 0.035 - 0.42 * y * y - 0.012 * detail * Math.sin(23 * y)) / 0.031, dy = y / 0.22;
      const ribbon = Math.exp(-(dx * dx + dy * dy)) * mix(1, 0.4 + 0.6 * (0.5 + 0.5 * Math.cos(31 * y + 1.2 * Math.sin(17 * y))), detail);
      umbra = Math.max(umbra, r.strength * weight * core);
      penumbra = Math.max(penumbra, r.strength * weight * pen);
      facula = Math.max(facula, FACULA_RING_LEVEL * r.strength * ring * knots);
      flare = Math.max(flare, r.flare * ribbon);
    }
  }
  return [umbra, penumbra, facula, flare, suppression];
}

/**
 * Fifth pass A3 (owner): faculae are bright, slightly whiter, patchy and filamentary networks in the
 * plage around spot groups and active regions; nearly invisible at disc centre and brightening
 * toward the limb to roughly 10 % above their surroundings near the edge (white-light facular
 * contrast rises toward the limb, e.g. Ortiz et al. 2002); their number follows the active regions
 * (activity class). Fainter on M dwarfs. Display only.
 */
export const FACULA_PLAGE_LEVEL = 0.8;
/** Plage e-folding radius = sqrt(2 x spread) region widths (~2.4 w: well around the whole group;
 * 0.9 w hugged the spots). */
export const FACULA_PLAGE_SPREAD = 3.0;
/** The earlier smooth ring around each spot, kept at half weight under the network. */
export const FACULA_RING_LEVEL = 0.5;
/** Network (supergranular lanes) and patch scales, in cycles per stellar radius. */
export const FACULA_NETWORK_SCALE = 24;
export const FACULA_PATCH_SCALE = 7;
/** Mean of each network octave once unresolved (below ~2 px per lane; measured mean of the ridges). */
export const FACULA_NETWORK_MEAN = 0.2;
/** Displayed contrast at unit facula weight and pattern. The pattern (0.45 + 0.55 patch) x (0.3 +
 * 1.4 network) averages ~0.6 (lanes up to ~1.2) and a plage core weighs ~0.15 in Natural (measured, G1 2026-12-19), so the
 * plage reads ~10 % above its surroundings near the limb (mu ~ 0.15), ~3 % at mu 0.6 and < 0.5 % at
 * disc centre. Capped at FACULA_MAX_CONTRAST (Enhanced). */
export const FACULA_DISPLAY_CONTRAST = 1.5;
export const FACULA_MAX_CONTRAST = 0.25;
export const FACULA_M_DWARF_LEVEL = 0.4;

/** CPU reference of the displayed facular brightening (GLSL: actFacE), for a facula weight already
 * multiplied by the mode gain and the network/patch pattern (0..1). */
export function facularDisplayContrast(mu: number, facula: number, fgk = true): number {
  const m = clamp(mu);
  return Math.min(FACULA_MAX_CONTRAST, FACULA_DISPLAY_CONTRAST * clamp(facula) * Math.pow(1 - m, 1.5) * smoothstep(0, 0.05, m)) * (fgk ? 1 : FACULA_M_DWARF_LEVEL);
}

/** Natural / Enhanced display gains (5E, generalized): contrast, penumbra, facula, flare. */
export const APPEARANCE_GAINS = Object.freeze({
  // Item 3: Natural is clearly restrained (nearly smooth disc with subtle mottling at full disc).
  natural: Object.freeze([0.5, 0.85, 0.55, 0.3] as const),
  enhanced: Object.freeze([1.18, 1.1, 1.6, 1.45] as const)
});

/**
 * Multiplicative photosphere modulation (and additive flare emission) applied on top of the
 * accepted family shading. Returns [brightness multiplier, spot-tint G, spot-tint B, flare].
 * `raw` = granulation field, `detail` = projected-cell resolution weight (0..1),
 * `contrast` = family granular contrast scale, gains = APPEARANCE_GAINS[mode].
 */
export function photosphereModulation(raw: number, feat: readonly number[], mu: number, detail: number, contrast: number,
  gains: readonly number[], spotDetail = 1, spotRatio: readonly number[] = [0.16, 0.11, 0.06, 1]): [number, number, number, number] {
  const m = clamp(mu);
  const [umbra, penumbra0, facula0, flare0, suppression] = feat;
  const penumbra = clamp(penumbra0 * gains[1]), facula = clamp(facula0 * gains[2]), flare = clamp(flare0 * gains[3], 0, 3);
  // Granulation fully suppressed in umbrae and mostly in penumbrae (no cells inside spots).
  const quietness = (1 - 0.85 * suppression) * (1 - clamp(umbra * 1.6)) * (1 - 0.7 * clamp(penumbra * 1.4));
  const c = (raw - GRANULE_REFERENCE) * gains[0] * detail * quietness * contrast;
  const granule = 0.2 * c + 0.045 * c * Math.abs(c);
  // Third pass C1 (GLSL: actSpotFactor): spots darken by the per-band Planck ratio at T - dT
  // (spotRatio rgb, starspots.ts) and the penumbra by ratio^0.33, drawn only where spotRatio[3] = 1.
  const covU = 1 - Math.exp(-4.2 * umbra * spotDetail), covP = (1 - Math.exp(-2.8 * penumbra * spotDetail));
  const factor = [0, 1, 2].map(c => mix(1, spotRatio[c], covU) * mix(1, Math.pow(spotRatio[c], 0.33), covP));
  // Fifth pass A3: faculae are applied AS DISPLAYED (facularDisplayContrast), not in this radiance gain.
  void facula;
  const gain = Math.max(0.03, 1 + granule / 0.79);
  const emission = 1 - Math.exp(-3 * flare * (0.55 + 0.45 * m));
  // [brightness in R, G/R, B/R, flare] (the tint is relative to the red band).
  return [gain * factor[0], factor[1] / factor[0], factor[2] / factor[0], emission];
}

/**
 * Projected-size LOD of the photosphere structure.
 * Fine granulation fades in over 4-12 px per cell (was 2-7 px) and its lanes widen with the pixel
 * footprint; a mesogranular layer (~6 granules) takes over as the fine cells fade and a
 * supergranular layer (~30 granules) carries the restrained full-disc mottling. Pure; mirrored by
 * ACTIVITY_FRAGMENT. Returns the layer weights and the lane widening (cell units).
 */
export const MESO_RATIO = 10, SUPER_RATIO = 40;
/** Display gains on the soft layers only: Natural restrained, Enhanced reveals more of the same structure. */
// Third pass B4: the meso/supergranular structure reads at mid zoom (was 0.6 / 2: a blur).
// (After the Phase 2 review: the soft layers pass through the x0.2 granule law, the x0.5 Natural gain and the
// family contrast, so a 4.2 gain still left the M6 close-up at ~2 levels std; measured, not guessed.)
export const NATURAL_COARSE_GAIN = 4, ENHANCED_COARSE_GAIN = 6;
/** Third pass B4: coefficient of the soft layers in the brightness law (the fine granules keep 0.2). */
export const COARSE_LAW = 1.0;
/** Peak half-amplitudes of the meso- and supergranular soft layers (field units, before display gains). */
// Third pass B4: 0.3/0.2 -> 0.4/0.28, so the soft convection reads at mid and close zoom.
export const MESO_AMPLITUDE = 0.4, SUPER_AMPLITUDE = 0.28;
/**
 * ONE nested multi-scale photosphere field for
 * convective stars (GLSL in stellarActivityShader.ts; change both together). Octave pairs (each a
 * two-octave soft noise covering `scale` and `scale / 2.11` granule sizes) from full-disc mottling
 * down to the mesogranular scale, the physical granule cells (amplitude GRANULE_AMPLITUDE) and a
 * sub-granular pair. A part fades out only when it shrinks below MULTISCALE_FADE pixels; the visible
 * parts are renormalised to a constant RMS contrast (MULTISCALE_CONTRAST), floored at one unit so a
 * barely resolved disc stays smooth. Granule scale stays physical; Enhanced only raises contrast.
 */
export const MULTISCALE_PAIRS: readonly { readonly scale: number; readonly amplitude: number; readonly drift: number }[] = [
  { scale: 128, amplitude: 0.5, drift: 0.15 }, { scale: 26, amplitude: 0.5, drift: 0.3 }, { scale: 5.5, amplitude: 0.6, drift: 0.6 },
  // Fills the gap between the 5.5 pair and resolved granules (owner: no zoom level looks blurry).
  { scale: 2.4, amplitude: 0.5, drift: 0.9 },
  { scale: 0.45, amplitude: 0.4, drift: 1.2 }
];
/** Granules carry most of the contrast once resolved (physically ~15 % vs ~1 % for meso/super). */
export const GRANULE_AMPLITUDE = 3.0;
/** Pixel span over which resolved granules emerge in the multi-scale field. */
export const GRANULE_FADE: readonly [number, number] = [3, 8];
/** Pixel span (of the larger octave of a pair) over which a part fades in. */
export const MULTISCALE_FADE: readonly [number, number] = [2, 5];
/** RMS relative brightness contrast of the whole field (Natural few percent; Enhanced ~2x). */
export const MULTISCALE_CONTRAST = Object.freeze({ natural: 0.08, enhanced: 0.15 });
/** Measured normalisation (fourth pass, 40,000 samples): soft pair RMS about 0.5, granule field
 * mean offset and standard deviation about GRANULE_REFERENCE. */
export const SOFT_RMS = 0.135, GRANULE_MEAN_OFFSET = -0.104, GRANULE_STD = 0.316;
/** Fourth pass C5: finer soft octave pairs (cycles per stellar radius) on hot radiative surfaces and their
 * constant, subtle display contrast (GLSL in stellarActivityShader.ts, ACT_SOFT). */
export const HOT_SOFT_PAIRS: readonly number[] = [20, 70, 240, 800];
// Fifth pass B2 (owner: the hypergiant's fine detail faded too early on zoom-out and coarser blotches
// took over while the star still filled the view): the hot pairs keep their detail until a cycle spans
// ~1.5-3.5 px (convective dwarfs keep MULTISCALE_FADE) and read a little stronger, so the fine layers
// carry the look across the handover (measured RMS stays ~2 % from 1.5 to 20 radii).
export const HOT_SOFT_CONTRAST = Object.freeze({ natural: 0.055, enhanced: 0.1 });
export const HOT_SOFT_FADE: readonly [number, number] = [1.5, 3.5];
/** Visible weights of the parts at a granule size of `cellPx` projected pixels (pairs, then granules). */
export function multiScaleWeights(cellPx: number): { pairs: number[]; granule: number; norm: number } {
  const pairs = MULTISCALE_PAIRS.map(p => smoothstep(MULTISCALE_FADE[0], MULTISCALE_FADE[1], cellPx * p.scale) * p.amplitude);
  const granule = smoothstep(GRANULE_FADE[0], GRANULE_FADE[1], cellPx) * GRANULE_AMPLITUDE;
  const norm = Math.max(Math.sqrt(pairs.reduce((a, w) => a + w * w, 0) + granule * granule), 1);
  return { pairs, granule, norm };
}
export function photosphereLod(cellPx: number, laneSoftness = 0): { fine: number; meso: number; super: number; lane: number } {
  const fine = smoothstep(4, 12, cellPx);
  const meso = (1 - fine) * smoothstep(2, 6, cellPx * MESO_RATIO);
  const sup = smoothstep(2, 6, cellPx * SUPER_RATIO) * (1 - 0.6 * fine);
  return { fine, meso, super: sup, lane: laneSoftness + Math.min(Math.max(0.8 / Math.max(cellPx, 1e-6), 0), 0.5) };
}
