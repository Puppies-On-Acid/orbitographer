/**
 * Pre-M6 Stage 3 — terrestrial geology (pure, worker-safe, no rendering).
 *
 * Two independent parts:
 *
 * 1. COMPOSITION VARIATION (owner decision Option A, Issue #40). The approved
 *    composite stays chosen by seed. Recorded `Composition` only shifts a
 *    body's albedo and roughness by a small, bounded factor, from where its
 *    defining fraction (metal for Rocky/HMC/Metal-Rich, ice for Icy/Rocky-Ice)
 *    sits WITHIN ITS CLASS. The class reference values below are a documented
 *    calibration table from the owner's journals (2026-11-22, newest Scan per
 *    body), not measurements of any body. Bodies near the class median, or
 *    without a recorded Composition, are exactly unchanged. Journal
 *    `Materials[]` is NOT used (game element abundances are not mineralogy).
 *
 * 2. GEOLOGICAL STRUCTURE. Deterministic provinces and feature geometry for
 *    the overlay bake (solidified lava-flow lobes, mafic plains, tephra
 *    mantles, vent fields, oxidised crust, ice-crust ridge/trough/fissure
 *    lineaments, smooth resurfaced ice). Every random draw comes from the exact decimal
 *    SystemAddress + BodyID through seededRandom.ts. Positions, shapes and
 *    extents are ILLUSTRATIVE: the journal records no vent locations, flow
 *    outlines, fracture networks or eruption activity.
 */
import { fnv1a32, mulberry32 } from './seededRandom.ts';

export const GEOLOGY_VERSION = 'terrestrial-geology-1';

// ---------------------------------------------------------------------------
// 1. Composition variation
// ---------------------------------------------------------------------------

export type CompositionClass = 'rocky' | 'hmc' | 'metalRich' | 'icy' | 'rockyIce';

/**
 * Class reference distribution of the defining fraction (owner journals,
 * 2026-11-22; unique bodies: Rocky 29,542, HMC 27,417, Metal-Rich 1,786,
 * Icy 23,386, Rocky-Ice 2,503). `spread` = P95 − P05, floored where the
 * class is degenerate (Metal-Rich: P05 = P95 = 1.0).
 */
export const COMPOSITION_REFERENCE: Readonly<Record<CompositionClass, { fraction: 'metal' | 'ice'; median: number; spread: number }>> = {
  rocky: { fraction: 'metal', median: 0.0896, spread: 0.0529 },
  hmc: { fraction: 'metal', median: 0.3294, spread: 0.0191 },
  metalRich: { fraction: 'metal', median: 1.0, spread: 0.2 },
  icy: { fraction: 'ice', median: 0.8192, spread: 0.3046 },
  rockyIce: { fraction: 'ice', median: 0.3571, spread: 0.3485 }
};
/** |deviation| below this (in half-spreads) is treated as the class reference: no change. */
export const COMPOSITION_DEADBAND = 0.25;
/** Maximum relative albedo / roughness shifts (illustrative, bounded). */
export const COMPOSITION_LIMITS = { metalDarken: 0.08, metalLighten: 0.05, metalSmooth: 0.05, iceBrighten: 0.06, iceDim: 0.05, iceSmooth: 0.04 } as const;

export interface CompositionVariation {
  /** Recorded defining fraction and its class reference. */
  fraction: 'metal' | 'ice';
  value: number;
  median: number;
  /** Signed deviation in half-spreads, clamped to [−1, 1]; 0 inside the dead band. */
  score: number;
  /** Linear albedo multiplier and roughness multiplier (1 = unchanged). */
  albedo: number;
  roughness: number;
}

/** Bounded variation for one body, or null when nothing changes. */
export function compositionVariation(planetClass: string, composition: { ice: number; rock: number; metal: number } | null): CompositionVariation | null {
  const reference = COMPOSITION_REFERENCE[planetClass as CompositionClass];
  if (!reference || !composition) return null;
  const value = composition[reference.fraction];
  const raw = Math.max(-1, Math.min(1, (value - reference.median) / (reference.spread / 2)));
  const magnitude = Math.max(0, (Math.abs(raw) - COMPOSITION_DEADBAND) / (1 - COMPOSITION_DEADBAND));
  if (magnitude === 0) return null;
  const score = Math.sign(raw) * magnitude;
  const L = COMPOSITION_LIMITS;
  const albedo = reference.fraction === 'metal'
    ? (score > 0 ? 1 - L.metalDarken * score : 1 - L.metalLighten * score)
    : (score > 0 ? 1 + L.iceBrighten * score : 1 + L.iceDim * score);
  const roughness = reference.fraction === 'metal' ? 1 - L.metalSmooth * Math.max(0, score) : 1 - L.iceSmooth * Math.max(0, score);
  return { fraction: reference.fraction, value, median: reference.median, score, albedo, roughness };
}

// ---------------------------------------------------------------------------
// 2. Geological structure
// ---------------------------------------------------------------------------

/** A great-circle cap on the unit sphere: centre direction and angular radius (radians). */
export interface Province { x: number; y: number; z: number; radius: number }

/** Ice-tectonic style, from the RECORDED volcanism mechanism. */
export type LineamentStyle = 'cryomagma' | 'geysers';

/**
 * How an overlay layer's mask is shaped in the bake (terrestrialSurface.ts).
 * Absent = the original noise patches (Stage 1 and earlier layers). The
 * structured geometry (flow lobes, lineaments) is generated in the bake from
 * the compact parameters here, so the bake key stays small.
 */
export type LayerPattern =
  /** Overlapping solidified flow lobes from vents in each province (`lavaFlowLobes`). */
  | { type: 'lavaFlows'; seed: number; provinces: Province[]; metallic: boolean }
  /** Low-lying mafic plains with embayed, irregular margins out to `extent` province radii. */
  | { type: 'maficPlains'; provinces: Province[]; extent: number }
  /** A diffuse mantle thinning outward from each vent to `extent` province radii. */
  | { type: 'mantle'; provinces: Province[]; extent: number }
  /** Small clustered deposits confined to each province. */
  | { type: 'ventField'; provinces: Province[] }
  /** Low-frequency regional patches (frequency of the field). */
  | { type: 'regional'; frequency: number }
  /**
   * Ice-crust lineaments (`iceLineaments`): one network per body, read as its
   * raised ('ridge') or incised ('trough') channel by two overlay layers.
   */
  | { type: 'lineaments'; seed: number; style: LineamentStyle; regions: Province[]; plains: Province[]; channel: 'ridge' | 'trough' }
  /** Smooth, slightly lowered resurfaced plains inside each province. */
  | { type: 'smoothPlains'; provinces: Province[] };

/** Deterministic per-body geology stream from the exact decimal identity. */
export function geologySeed(systemAddress: string, bodyId: number): number {
  if (!/^\d+$/.test(systemAddress) || !Number.isSafeInteger(bodyId)) throw new RangeError('Geology identity requires a decimal address and safe integer BodyID');
  return fnv1a32(GEOLOGY_VERSION + ':' + systemAddress + ':' + bodyId);
}
/** Independent random stream for one named feature of one body. */
export function featureRandom(seed: number, feature: string): () => number {
  return mulberry32(fnv1a32(seed + ':' + feature));
}

const round = (v: number) => Math.round(v * 1e6) / 1e6;
function randomDirection(next: () => number, maxAbsLatitude = Math.PI / 2): { x: number; y: number; z: number } {
  // Uniform on the sphere, optionally away from the poles (the UV tangent
  // frame of the shader degenerates there; see terrestrialSurface.ts).
  const s = Math.sin(maxAbsLatitude);
  const y = (next() * 2 - 1) * s, lon = next() * Math.PI * 2, r = Math.sqrt(1 - y * y);
  return { x: round(r * Math.cos(lon)), y: round(y), z: round(r * Math.sin(lon)) };
}

/** `count` provinces with angular radii in [minDeg, maxDeg], kept off the poles. */
export function provinces(seed: number, feature: string, count: number, minDeg: number, maxDeg: number): Province[] {
  const next = featureRandom(seed, feature);
  return Array.from({ length: count }, () => {
    const p = randomDirection(next, 70 * Math.PI / 180);
    return { ...p, radius: round((minDeg + next() * (maxDeg - minDeg)) * Math.PI / 180) };
  });
}
/** Area fraction of the sphere covered by caps (upper bound, overlaps counted twice). */
export function provinceArea(list: readonly Province[]): number {
  return list.reduce((sum, p) => sum + (1 - Math.cos(p.radius)) / 2, 0);
}

/** Number of provinces from the RECORDED intensity word (illustrative counts). */
export function provinceCount(intensity: 'minor' | 'unspecified' | 'major', seed: number, feature: string): number {
  const next = featureRandom(seed, feature + ':count');
  const [lo, hi] = intensity === 'minor' ? [1, 2] : intensity === 'major' ? [3, 5] : [2, 3];
  return lo + Math.floor(next() * (hi - lo + 1));
}

// ---------------------------------------------------------------------------
// 3. Feature geometry generators (pure; rasterised in terrestrialSurface.ts)
// ---------------------------------------------------------------------------

type V3 = [number, number, number];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** Approximately standard-normal draw (Irwin–Hall of four uniforms). */
const normal = (next: () => number) => (next() + next() + next() + next() - 2) * Math.sqrt(3);

/** Orthonormal tangent frame (e1, e2) at a province centre; deterministic from the centre alone. */
export function provinceFrame(p: { x: number; y: number; z: number }): { c: V3; e1: V3; e2: V3 } {
  const c = unit([p.x, p.y, p.z]);
  const e1 = unit(cross(Math.abs(c[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], c));
  return { c, e1, e2: cross(c, e1) };
}

/**
 * One solidified lava-flow lobe, in its province's gnomonic tangent plane
 * (radians at the centre). The centreline starts at (ox, oy), runs along the
 * unit vector (dx, dy) and bends sideways by bend·s²/2; it is `length` long
 * with base half-width `width`. Later lobes (higher `age`) overlie earlier ones.
 */
export interface FlowLobe {
  province: number;
  ox: number; oy: number; dx: number; dy: number;
  bend: number; length: number; width: number;
  /** Relative flow thickness (relief of its front). */
  thickness: number;
  /** Emplacement order within its province: 0 oldest … 1 youngest. */
  age: number;
  /** Share of the flow obscured by later mantling (0 = fresh; older plains lobes are partly mantled). */
  mantle: number;
  /** Angle mixing the two margin-noise fields, so each lobe has its own outline. */
  phase: number;
}

/**
 * Illustrative flow field for RECORDED rocky/silicate/metallic magma.
 * Each province gets one regional downflow direction (Elite records no
 * topography, so the slope is drawn, not measured). First an older
 * generation of broad, partly mantled lobes spread across the mafic plains
 * (the plains are older flood lavas), then young lobes from 2–4 vents on an
 * eruptive fissure upslope of the centre: most run downslope, some break out
 * near an earlier lobe's front, so lobes overlap, chain and stack.
 * Metallic magma makes fewer, longer, broader sheet-like lobes.
 */
export function lavaFlowLobes(seed: number, list: readonly Province[], metallic: boolean): FlowLobe[] {
  const next = featureRandom(seed, 'lavaFlowLobes');
  const lobes: FlowLobe[] = [];
  list.forEach((p, index) => {
    const R = p.radius;
    const slope = next() * Math.PI * 2;
    // Vents along an eruptive fissure across the slope, upslope of the centre.
    const sx = Math.cos(slope), sy = Math.sin(slope);
    const vents = Array.from({ length: 2 + Math.floor(next() * 3) }, () => {
      const along = (next() * 2 - 1) * R * 0.45, up = -R * (0.2 + next() * 0.16);
      return [sx * up - sy * along, sy * up + sx * along];
    });
    const n = metallic ? 5 + Math.floor(next() * 4) : 13 + Math.floor(next() * 6);
    const own: FlowLobe[] = [];
    // Older plains lobes (low relief, partly mantled), spread over the province.
    const old = metallic ? 3 + Math.floor(next() * 3) : 6 + Math.floor(next() * 4);
    const older: FlowLobe[] = [];
    for (let k = 0; k < old; k++) {
      const a = next() * Math.PI * 2, r = R * 0.85 * Math.sqrt(next()), heading = slope + normal(next) * 0.3;
      older.push({
        province: index, ox: round(r * Math.cos(a)), oy: round(r * Math.sin(a)), dx: round(Math.cos(heading)), dy: round(Math.sin(heading)),
        bend: round(normal(next) * 0.5 / R), length: round(R * (0.6 + next() * 0.6)), width: round(R * (0.14 + next() * 0.1)),
        thickness: round(0.3 + next() * 0.2), age: round(0.3 * k / Math.max(1, old - 1)), mantle: round(0.45 + next() * 0.2), phase: round(next() * Math.PI * 2)
      });
    }
    for (let k = 0; k < n; k++) {
      let ox: number, oy: number, heading: number;
      if (own.length && next() < 0.45) {
        // Breakout near an earlier lobe's front, continuing downslope: lobes chain into a compound flow field.
        const parent = own[Math.floor(next() * own.length)];
        const s = parent.length * (0.55 + next() * 0.4), bendOffset = 0.5 * parent.bend * s * s;
        ox = parent.ox + parent.dx * s - parent.dy * bendOffset;
        oy = parent.oy + parent.dy * s + parent.dx * bendOffset;
        heading = Math.atan2(parent.dy, parent.dx) + (next() < 0.5 ? -1 : 1) * (0.08 + next() * 0.25);
      } else {
        const vent = vents[Math.floor(next() * vents.length)];
        ox = vent[0] + normal(next) * R * 0.03;
        oy = vent[1] + normal(next) * R * 0.03;
        heading = slope + normal(next) * 0.18;
      }
      own.push({
        province: index, ox: round(ox), oy: round(oy), dx: round(Math.cos(heading)), dy: round(Math.sin(heading)),
        bend: round(normal(next) * 0.5 / R),
        length: round(R * (metallic ? 0.85 + next() * 0.6 : 0.6 + next() * 0.6)),
        width: round(R * (metallic ? 0.16 + next() * 0.1 : 0.12 + next() * 0.08)),
        thickness: round(0.55 + next() * 0.45),
        age: round(0.35 + 0.65 * (n > 1 ? k / (n - 1) : 1)), mantle: 0,
        phase: round(next() * Math.PI * 2)
      });
    }
    lobes.push(...older, ...own);
  });
  return lobes;
}

/** Lineament segment kinds (cross-section profiles in the bake). */
export const LINEAMENT_KIND = { ridge: 0, doubleRidge: 1, trough: 2, fissure: 3 } as const;
/** Values per segment in `Lineaments.data`: ax ay az bx by bz, half-width at a/b, height at a/b, kind. */
export const LINEAMENT_STRIDE = 11;
export interface Lineaments { data: Float64Array; count: number }

/**
 * Illustrative ice-crust lineament network for RECORDED volatile volcanism on
 * an ice-rich crust. Elite records no tectonic map; everything here is drawn
 * from the exact identity seed, including the body's own morphology
 * (curviness, branching, cycloid and double-ridge shares, gap rate), so
 * different bodies look different.
 *
 * - Each region has its own stress orientation and spread; lineaments steer
 *   weakly toward it while random-walking, so regions differ and nothing
 *   repeats globally. Lengths are heavy-tailed; width and height vary along
 *   each line; discontinuities break lines into segments; lines branch.
 * - CRYOMAGMA: branching single/double ridges (some cycloidal chains, as on
 *   Europa), cross-cutting troughs, a few long global lineaments, and burial
 *   under the smooth resurfaced plains.
 * - GEYSERS: a few long, unequally spaced, curving fissures with raised flanks
 *   and hooked ends (an Enceladus-like set) cutting older, degraded ridges,
 *   plus troughs. No plains.
 */
export function iceLineaments(seed: number, style: LineamentStyle, regions: readonly Province[], plains: readonly Province[]): Lineaments {
  const next = featureRandom(seed, 'iceLineaments:' + style);
  const cryo = style === 'cryomagma';
  // Per-body morphology (illustrative).
  const curviness = 0.025 + next() * 0.07;
  const cycloidShare = cryo ? next() * 0.45 : 0;
  const branchRate = cryo ? 0.012 + next() * 0.035 : 0.005 + next() * 0.012;
  const doubleShare = cryo ? 0.25 + next() * 0.55 : 0;
  const gapRate = 0.015 + next() * 0.045;
  const STEP = (0.55 + next() * 0.2) * Math.PI / 180;
  const out: number[] = [];
  const centres = regions.map(r => provinceFrame(r));
  const plainCentres = plains.map(p => ({ c: unit([p.x, p.y, p.z]), radius: p.radius }));

  /** Burial under smooth resurfaced plains (0 = buried) at point q. */
  const exposed = (q: V3) => {
    let w = 1;
    for (const p of plainCentres) w = Math.min(w, smooth(0.8, 1.05, Math.acos(Math.max(-1, Math.min(1, dot(q, p.c)))) / p.radius));
    return w;
  };
  /** Angular distance (in region radii) from region `index`, or 0 for global lines. */
  const regionDistance = (q: V3, index: number) => index < 0 ? 0 : Math.acos(Math.max(-1, Math.min(1, dot(q, centres[index].c)))) / regions[index].radius;

  interface Walk { start: V3; tangent: V3; length: number; kind: number; width: number; height: number; region: number;
    steer: V3 | null; depth: number; cycloid: boolean; hook: number }

  const walk = (w: Walk) => {
    let p = w.start, t = w.tangent, along = 0, width = w.width, height = w.height, gap = 0;
    let weight = exposed(p), arc = 0, arcLength = (4 + next() * 5) * Math.PI / 180;
    const curl = (next() < 0.5 ? -1 : 1) * (0.6 + next() * 0.8) / arcLength;
    const branches: Walk[] = [];
    while (along < w.length) {
      let turn = normal(next) * curviness * (w.kind === LINEAMENT_KIND.trough ? 1.4 : 1);
      if (w.steer) {
        // Weak pull toward the regional orientation (axial: either sense).
        let s = unit(sub(w.steer, scale(p, dot(w.steer, p))));
        if (dot(s, t) < 0) s = scale(s, -1);
        turn += 0.05 * Math.atan2(dot(cross(t, s), p), dot(t, s));
      }
      if (w.cycloid) {
        turn += curl * STEP;
        arc += STEP;
        if (arc > arcLength) { turn += Math.sign(curl) * (0.6 + next() * 0.5); arc = 0; arcLength = (4 + next() * 5) * Math.PI / 180; }
      }
      if (w.hook && along > w.length * 0.78) turn += w.hook * 0.06;
      t = rotate(t, p, turn);
      const q = unit([p[0] + t[0] * STEP, p[1] + t[1] * STEP, p[2] + t[2] * STEP]);
      t = unit(sub(t, scale(q, dot(t, q))));
      const nextWidth = clamp(width * Math.exp(normal(next) * 0.07), w.width * 0.55, w.width * 1.6);
      const nextHeight = clamp(height * Math.exp(normal(next) * 0.1), w.height * 0.4, w.height * 1.3);
      if (gap > 0) gap--; else if (next() < gapRate) gap = 1 + Math.floor(next() * 4);
      const nextWeight = gap > 0 ? 0 : exposed(q);
      if (weight > 0 || nextWeight > 0) out.push(p[0], p[1], p[2], q[0], q[1], q[2], width, nextWidth, height * weight, nextHeight * nextWeight, w.kind);
      if (w.depth < 2 && next() < branchRate) {
        branches.push({ ...w, start: q, tangent: rotate(t, q, (next() < 0.5 ? -1 : 1) * (0.45 + next() * 0.7)),
          length: (w.length - along) * (0.2 + next() * 0.35), width: w.width * 0.6, height: w.height * 0.65,
          depth: w.depth + 1, cycloid: false, hook: 0, kind: w.kind === LINEAMENT_KIND.doubleRidge ? LINEAMENT_KIND.ridge : w.kind });
      }
      p = q; width = nextWidth; height = nextHeight; weight = nextWeight; along += STEP;
      // Lines fade out beyond their region.
      const outside = regionDistance(p, w.region);
      if (outside > 1 && next() < 0.15 * smooth(1, 1.4, outside)) break;
    }
    for (const b of branches) walk(b);
  };

  /** A line through `start`, walked both ways (fraction `split` forward). */
  const line = (base: Omit<Walk, 'length'>, length: number) => {
    const split = 0.3 + next() * 0.4;
    walk({ ...base, length: length * split });
    walk({ ...base, tangent: scale(base.tangent, -1), length: length * (1 - split), hook: -base.hook });
  };
  const logUniform = (lo: number, hi: number) => lo * Math.exp(next() * Math.log(hi / lo));
  const deg = Math.PI / 180;

  regions.forEach((region, index) => {
    const { c, e1, e2 } = centres[index];
    const R = region.radius, area = (R / (32 * deg)) ** 2;
    const orientation = next() * Math.PI;
    const spread = 0.12 + next() * 0.5;
    const regional: V3 = add(scale(e1, Math.cos(orientation)), scale(e2, Math.sin(orientation)));
    const across: V3 = add(scale(e1, -Math.sin(orientation)), scale(e2, Math.cos(orientation)));
    /** Uniform point in the cap and an initial heading near `axis` (±spread). */
    const startIn = (radiusFactor: number) => {
      const a = next() * Math.PI * 2, r = R * radiusFactor * Math.sqrt(next());
      return unit(add(scale(c, Math.cos(r)), scale(add(scale(e1, Math.cos(a)), scale(e2, Math.sin(a))), Math.sin(r))));
    };
    const heading = (q: V3, axis: V3, sd: number) => rotate(unit(sub(axis, scale(q, dot(axis, q)))), q, normal(next) * sd);
    if (cryo) {
      const ridges = Math.round((22 + next() * 18) * area);
      for (let k = 0; k < ridges; k++) {
        const start = startIn(1);
        const kind = next() < doubleShare ? LINEAMENT_KIND.doubleRidge : LINEAMENT_KIND.ridge;
        line({ start, tangent: heading(start, regional, spread), kind, width: 0.008 * Math.exp(next() * 0.9), height: 0.5 + next() * 0.5,
          region: index, steer: regional, depth: 0, cycloid: next() < cycloidShare, hook: 0 }, logUniform(7 * deg, 42 * deg));
      }
    } else {
      // An unequally spaced set of long fissures across the region's centre.
      const fissures = 3 + Math.floor(next() * 3);
      let offset = -R * (0.25 + next() * 0.2);
      for (let k = 0; k < fissures; k++) {
        const start = unit(add(c, add(scale(across, offset), scale(regional, normal(next) * R * 0.12))));
        line({ start, tangent: heading(start, regional, 0.2), kind: LINEAMENT_KIND.fissure, width: 0.011 + next() * 0.006, height: 0.75 + next() * 0.25,
          region: index, steer: null, depth: 0, cycloid: false, hook: (next() < 0.5 ? -1 : 1) }, R * (0.9 + next() * 0.8));
        offset += R * (0.12 + next() * 0.22);
      }
      // Older, degraded ridges in other orientations, cut by the fissures.
      const old = 3 + Math.floor(next() * 4);
      for (let k = 0; k < old; k++) {
        const start = startIn(1.1);
        line({ start, tangent: heading(start, regional, 1.2), kind: LINEAMENT_KIND.ridge, width: 0.005 + next() * 0.003, height: 0.22 + next() * 0.18,
          region: index, steer: null, depth: 1, cycloid: false, hook: 0 }, logUniform(8 * deg, 30 * deg));
      }
    }
    // Troughs: shorter, narrower, mostly across the regional orientation.
    const troughs = Math.round((cryo ? 28 : 12) * (1 + next()) * area);
    for (let k = 0; k < troughs; k++) {
      const start = startIn(1.05);
      const axis = next() < 0.6 ? across : regional;
      line({ start, tangent: heading(start, axis, next() < 0.25 ? 1.5 : spread), kind: LINEAMENT_KIND.trough, width: 0.0025 + next() * 0.003,
        height: 0.4 + next() * 0.4, region: index, steer: null, depth: 1, cycloid: false, hook: 0 }, logUniform(2.5 * deg, 12 * deg));
    }
  });
  // A few long, faint global lineaments (cryomagma) so regions are not isolated islands.
  if (cryo) {
    const global = 6 + Math.floor(next() * 7);
    for (let k = 0; k < global; k++) {
      const z = next() * 2 - 1, a = next() * Math.PI * 2, r = Math.sqrt(1 - z * z);
      const start: V3 = [r * Math.cos(a), z, r * Math.sin(a)];
      const tangent = provinceFrame({ x: start[0], y: start[1], z: start[2] });
      line({ start, tangent: rotate(tangent.e1, start, next() * Math.PI), kind: next() < doubleShare ? LINEAMENT_KIND.doubleRidge : LINEAMENT_KIND.ridge,
        width: 0.008 + next() * 0.006, height: 0.35 + next() * 0.25, region: -1, steer: null, depth: 1, cycloid: false, hook: 0 }, logUniform(35 * deg, 80 * deg));
    }
  }
  return { data: Float64Array.from(out), count: out.length / LINEAMENT_STRIDE };
}

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
/** Rotate tangent `t` about the surface normal `p` by `angle` (radians). */
function rotate(t: V3, p: V3, angle: number): V3 {
  const c = Math.cos(angle), s = Math.sin(angle), pt = cross(p, t);
  return unit([t[0] * c + pt[0] * s, t[1] * c + pt[1] * s, t[2] * c + pt[2] * s]);
}
