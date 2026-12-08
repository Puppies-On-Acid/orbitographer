import { isBlackHoleStarType } from './materialCatalog.ts';
import { numberField, textField } from './types.ts';
import type { LightingGeometry } from './illuminationGeometry.ts';
import type { BodyTree, Vector3 } from './types.ts';

/**
 * M5 Package E (ORR-089): mutual eclipses between planets, moons and stars.
 * Pure, renderer-independent CPU reference; the GLSL in
 * `src/rendering/eclipseShader.ts` mirrors `eclipseVisibleFraction` exactly
 * (bump ECLIPSE_MODEL_VERSION together).
 *
 * Inputs are ONLY physical: the orbital solver's metre positions at one
 * simulated UTC (`positionsAt(tree, utcMs, 'linear', 1)`) and journal
 * `Radius` values (m). LOG distances, EXAG radii, the display orientation,
 * camera and exposure never enter the geometry. Geometry is expressed
 * relative to the RECEIVER centre in units of the receiver's recorded radius
 * (so a fragment's unit direction from its displayed centre maps to the same
 * physical surface point in every scale mode).
 *
 * Model (documented choices):
 * - Every luminous star is an independent, uniformly bright disc (no limb
 *   darkening) of angular radius a = asin(R_star / d) seen from the surface
 *   point; every occluder (planet, moon, or another star in front) is an
 *   opaque sphere of its recorded radius, angular radius b = asin(R / d).
 *   Atmospheres of occluders (refraction, reddened umbrae) and rings as
 *   occluders of OTHER bodies are not modelled; a ringed host's own rings
 *   keep their existing ring-shadow model.
 * - Covered fraction of one source by one occluder: exact circle-circle
 *   overlap of the two angular discs in the small-angle plane around the
 *   source centre (exact angular radii and separation; the occluder's edge
 *   curvature error is O(a^2) relative and negligible for stellar discs).
 *   This produces the umbra (fully covered), penumbra (partial), and annular
 *   (b < a, occluder inside the disc) cases continuously.
 * - Several occluders over one source: union WITHOUT double counting. The
 *   analytic areas are summed and their mutual overlap is subtracted, the
 *   overlap being measured on a fixed deterministic Vogel pattern of the
 *   source disc with soft (cell-width) membership: exact (zero correction)
 *   whenever the occluders do not overlap each other on that source; bounded
 *   by max(A_i) <= union <= min(1, sum A_i) always.
 * - Each source is attenuated independently: blocking one star never dims
 *   another. Irradiance, colour and display gain are not touched here; the
 *   renderer multiplies each source's already-computed display colour by its
 *   own visible fraction, so exposure never compensates an eclipse.
 * - Missing/invalid radius or unresolved position: the body casts no shadow
 *   and receives none (no fabricated geometry). Black holes are excluded as
 *   occluders (lensing is not modelled for eclipses).
 */
export const ECLIPSE_MODEL_VERSION = 'eclipse-1';
/** Occluder uniform slots per receiver (ranked by angular size if exceeded). */
export const ECLIPSE_MAX_OCCLUDERS = 8;
/** Samples of the source disc used only for the overlap correction. */
export const ECLIPSE_UNION_SAMPLES = 48;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** Fixed equal-area (Vogel) pattern on the unit source disc, shared with GLSL. */
export const ECLIPSE_PATTERN: readonly (readonly [number, number])[] = Object.freeze(
  Array.from({ length: ECLIPSE_UNION_SAMPLES }, (_, k) => {
    const r = Math.sqrt((k + 0.5) / ECLIPSE_UNION_SAMPLES), phi = k * GOLDEN_ANGLE;
    return Object.freeze([r * Math.cos(phi), r * Math.sin(phi)] as const);
  }));
/** Soft membership width (unit-disc units): the side of a square with one sample cell's area, sqrt(pi / N). */
export const ECLIPSE_SAMPLE_SPACING = Math.sqrt(Math.PI / ECLIPSE_UNION_SAMPLES);

export interface EclipseBody {
  id: number;
  kind: 'Star' | 'Planet';
  /** Physical position (m) relative to the system anchor (`positionsAt`) at the shared UTC. */
  position: Vector3;
  /** Recorded journal Radius (m). */
  radiusM: number;
}

/** Bodies able to cast (and planets/moons to receive) eclipses at one UTC:
 * stars and planets with a finite positive recorded Radius and a resolved
 * physical position. Ascending BodyID (deterministic). */
export function eclipseBodies(tree: BodyTree, physical: ReadonlyMap<number, Vector3 | null>): EclipseBody[] {
  const out: EclipseBody[] = [];
  for (const node of tree.nodes.values()) {
    if (node.kind !== 'Star' && node.kind !== 'Planet') continue;
    if (node.kind === 'Star' && isBlackHoleStarType(textField(node.scan, 'StarType'))) continue;
    const radius = numberField(node.scan, 'Radius');
    const position = physical.get(node.id) ?? null;
    if (radius === null || !(radius > 0) || !Number.isFinite(radius) || !position) continue;
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) continue;
    out.push({ id: node.id, kind: node.kind, position, radiusM: radius });
  }
  return out.sort((a, b) => a.id - b.id);
}

/**
 * Issue #88: occluder bodies for one receiver. An anchored receiver uses the
 * absolute solution exactly as before; a receiver in an unanchored frame uses
 * the positions of its EXACT frame (complete orbits only, frame root at the
 * origin), so shadows stay exact where the geometry is recorded. Bodies tied
 * to the receiver only through illustrative (estimated) links are never
 * included: an eclipse is never fabricated from a seeded phase.
 * Positions are physical metres; only receiver-relative differences are used.
 */
export function eclipseBodiesFor(tree: BodyTree, geometry: LightingGeometry, receiverId: number): EclipseBody[] {
  return eclipseBodies(tree, geometry.recordedFramePositions(receiverId));
}

/** A vector from the receiver centre (receiver radii, physical frame) and a radius (receiver radii). */
export interface EclipseSphere { id: number; x: number; y: number; z: number; radius: number }

export interface EclipseGeometry {
  version: typeof ECLIPSE_MODEL_VERSION;
  receiverId: number;
  receiverRadiusM: number;
  /** Per display-light slot: the slot's single star, or null (merged slot / no data). */
  sources: (EclipseSphere | null)[];
  /** At most ECLIPSE_MAX_OCCLUDERS, ascending BodyID. */
  occluders: EclipseSphere[];
  /** Per slot: bit k set when occluder k may cover part of that source somewhere on the receiver bound. */
  masks: number[];
  /** Candidate occluders beyond the slot budget (smallest angular size dropped; disclosed). */
  dropped: number;
  /** Additional compression if even the local spherical column would meet a solid. */
  atmosphereScale?: number;
}

const sub = (a: Vector3, b: Vector3, scale: number) => ({ x: (a.x - b.x) / scale, y: (a.y - b.y) / scale, z: (a.z - b.z) / scale });
const len = (v: { x: number; y: number; z: number }) => Math.hypot(v.x, v.y, v.z);
const asinClamp = (x: number) => Math.asin(Math.min(1, Math.max(0, x)));

/** Largest centred sphere clear of every resolved solid, including bodies
 * behind the light sources and outside the limited eclipse slots. */
function clearAtmosphereScale(receiver: EclipseBody, bodies: readonly EclipseBody[], atmosphereBound: number): number {
  const radius = receiver.radiusM, nominal = radius * atmosphereBound;
  let limit = nominal;
  // Small margin for float32 positions and rotation in the shader.
  const margin = 16 * 2 ** -23 * radius;
  for (const other of bodies) {
    if (other.id === receiver.id) continue;
    const x = other.position.x - receiver.position.x;
    const y = other.position.y - receiver.position.y;
    const z = other.position.z - receiver.position.z;
    const distance2 = x * x + y * y + z * z;
    if (distance2 < (limit + other.radiusM + margin) ** 2) {
      limit = Math.max(radius, Math.sqrt(distance2) - other.radiusM - margin);
    }
    if (limit === radius) return 0;
  }
  return (limit - radius) / (nominal - radius);
}

/**
 * Conservative test: can occluder O cover any part of source S as seen from
 * ANY point within `bound` (receiver radii) of the receiver centre? Moving
 * the viewpoint by <= bound turns each direction by <= asin(bound / d) and
 * enlarges each angular radius to at most asin(R / (d - bound)).
 */
export function mayOcclude(s: EclipseSphere, o: EclipseSphere, bound: number): boolean {
  const dS = len(s), dO = len(o);
  if (!(dS > bound + s.radius)) return false; // receiver bound touches the star: no shading model
  if (dO - o.radius <= bound) return true;   // occluder meets the receiver bound: always evaluated per point
  if (dO - o.radius - bound >= dS + s.radius + bound) return false; // entirely beyond the star
  const cross = Math.hypot(s.y * o.z - s.z * o.y, s.z * o.x - s.x * o.z, s.x * o.y - s.y * o.x);
  const theta = Math.atan2(cross, s.x * o.x + s.y * o.y + s.z * o.z);
  const slack = asinClamp(bound / dS) + asinClamp(bound / dO);
  const aMax = asinClamp(s.radius / (dS - bound)), bMax = asinClamp(o.radius / (dO - bound));
  return theta - slack < aMax + bMax + 1e-12;
}

/**
 * Eclipse geometry for one receiver and its display-light slots
 * (`slots[i]` = source BodyIDs of light slot i, exactly as in the display
 * light set). `bound` is the surface/ring extent in receiver radii.
 * `atmosphereBound` is the optional local optical volume. It can be
 * compressed to the physical solid-body clearance independently of rings.
 * Returns null when the receiver is not a planet/moon or has no usable radius/position.
 */
export function eclipseGeometry(receiverId: number, slots: readonly (readonly number[])[], bodies: readonly EclipseBody[],
  bound = 1, atmosphereBound = 1): EclipseGeometry | null {
  const receiver = bodies.find(b => b.id === receiverId);
  if (!receiver || receiver.kind !== 'Planet') return null;
  const scale = receiver.radiusM, origin = receiver.position;
  const sphere = (b: EclipseBody): EclipseSphere => ({ id: b.id, ...sub(b.position, origin, scale), radius: b.radiusM / scale });
  const byId = new Map(bodies.map(b => [b.id, b]));
  const sources = slots.map(ids => {
    if (ids.length !== 1) return null;
    const star = byId.get(ids[0]);
    return star && star.kind === 'Star' ? sphere(star) : null;
  });
  const nominalAtmosphereRadius = atmosphereBound * scale;
  const hasAtmosphere = Number.isFinite(nominalAtmosphereRadius) && nominalAtmosphereRadius > scale;
  const atmosphereScale = hasAtmosphere ? clearAtmosphereScale(receiver, bodies, atmosphereBound) : 1;
  const atmosphereReach = hasAtmosphere ? 1 + (atmosphereBound - 1) * atmosphereScale : 1;
  const reach = Math.max(1, Number.isFinite(bound) ? bound : 1, atmosphereReach);
  // Candidate occluders: anything (except the receiver) that may cover any source.
  const candidates: { sphere: EclipseSphere; size: number }[] = [];
  for (const body of bodies) {
    if (body.id === receiverId) continue;
    const o = sphere(body);
    if (!sources.some(s => s && s.id !== o.id && mayOcclude(s, o, reach))) continue;
    candidates.push({ sphere: o, size: asinClamp(o.radius / Math.max(len(o) - reach, o.radius)) });
  }
  candidates.sort((a, b) => b.size - a.size || a.sphere.id - b.sphere.id);
  const occluders = candidates.slice(0, ECLIPSE_MAX_OCCLUDERS).map(c => c.sphere).sort((a, b) => a.id - b.id);
  const masks = sources.map(s => {
    let mask = 0;
    if (s) occluders.forEach((o, k) => { if (o.id !== s.id && mayOcclude(s, o, reach)) mask |= 1 << k; });
    return mask;
  });
  return { version: ECLIPSE_MODEL_VERSION, receiverId, receiverRadiusM: scale, sources, occluders, masks,
    dropped: Math.max(0, candidates.length - ECLIPSE_MAX_OCCLUDERS),
    ...(atmosphereScale < 1 ? { atmosphereScale } : {}) };
}

// ---------------------------------------------------------------------------
// Disc overlap (units of the SOURCE angular radius: source = unit disc)
// ---------------------------------------------------------------------------

/** Area of a circular segment of radius r and height h (0 <= h <= 2r),
 * cancellation-free for thin segments (series for small central angles). */
export function segmentArea(r: number, h: number): number {
  const x = Math.min(1, Math.max(0, h / (2 * r)));
  const t = 4 * Math.asin(Math.sqrt(x));
  const t2 = t * t;
  const f = t < 0.1 ? t * t2 * (1 - t2 / 20) / 6 : t - Math.sin(t);
  return 0.5 * r * r * f;
}

/**
 * Fraction of the unit source disc covered by a disc of radius `b` whose
 * centre is `c` away; `cb` = c - b computed directly from the angles (keeps
 * precision when b >> 1, e.g. a giant planet hiding a tiny star).
 */
export function discCoveredFraction(b: number, c: number, cb = c - b): number {
  if (!(b > 0)) return 0;
  if (c >= 1 + b) return 0;
  if (cb <= -1) return 1;        // total: the source lies wholly inside the occluder
  if (c <= 1 - b) return b * b;  // annular / internal: occluder wholly inside the source
  // Radical-line distances from each centre; segment heights on each side.
  const d1 = (cb * (c + b) + 1) / (2 * c);
  return Math.min(1, Math.max(0, (segmentArea(1, 1 - d1) + segmentArea(b, d1 - cb)) / Math.PI));
}

export type EclipseKind = 'partial' | 'total' | 'annular';

/** Classification of a single occluder over a source (unit-disc units). */
export function eclipseKind(b: number, c: number, cb = c - b): EclipseKind | null {
  if (discCoveredFraction(b, c, cb) <= 0) return null;
  if (cb <= -1) return 'total';
  if (b < 1 && c <= 1 - b) return 'annular';
  return 'partial';
}

interface Covering { b: number; c: number; u: Vector3; area: number }

/**
 * Visible fraction (0..1) of light slot `slot`'s source from receiver point
 * `p` (receiver radii, same frame as the geometry). Exactly the GLSL
 * `eclipseVisible` algorithm (double precision here).
 */
export function eclipseVisibleFraction(g: EclipseGeometry, slot: number, p: Vector3): number {
  const mask = g.masks[slot] ?? 0, src = g.sources[slot];
  if (!mask || !src) return 1;
  const toS = { x: src.x - p.x, y: src.y - p.y, z: src.z - p.z };
  const dS = len(toS);
  if (!(dS > src.radius)) return 1;
  const uS = { x: toS.x / dS, y: toS.y / dS, z: toS.z / dS };
  const a = Math.asin(src.radius / dS);
  const covering: Covering[] = [];
  for (let k = 0; k < g.occluders.length; k++) {
    if (!(mask & (1 << k))) continue;
    const o = g.occluders[k];
    const toO = { x: o.x - p.x, y: o.y - p.y, z: o.z - p.z };
    const dO = len(toO);
    if (dO <= o.radius) return 0; // the point lies inside an opaque body
    if (dO >= dS) continue;       // behind the source
    const uO = { x: toO.x / dO, y: toO.y / dO, z: toO.z / dO };
    const bAng = Math.asin(o.radius / dO);
    const cAng = 2 * Math.asin(Math.min(1, 0.5 * Math.hypot(uO.x - uS.x, uO.y - uS.y, uO.z - uS.z)));
    const area = discCoveredFraction(bAng / a, cAng / a, (cAng - bAng) / a);
    if (area > 0) covering.push({ b: bAng / a, c: cAng / a, u: uO, area });
  }
  return 1 - unionCovered(covering, uS);
}

/** Union of several covered areas on the unit source disc (see module notes). */
function unionCovered(covering: readonly Covering[], uS: Vector3): number {
  if (!covering.length) return 0;
  let sum = 0, max = 0;
  for (const c of covering) { sum += c.area; max = Math.max(max, c.area); }
  if (covering.length === 1 || max >= 1) return Math.min(1, max >= 1 ? 1 : sum);
  // Tangent-plane basis aligned with the first covering occluder (continuous
  // over the surface and in time; no dependence on the display frame).
  const dot = (v: Vector3, w: Vector3) => v.x * w.x + v.y * w.y + v.z * w.z;
  const tangent = (u: Vector3) => { const k = dot(uS, u); return { x: u.x - uS.x * k, y: u.y - uS.y * k, z: u.z - uS.z * k }; };
  let t1 = tangent(covering[0].u);
  if (len(t1) <= 1e-9) {
    const axis = Math.abs(uS.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    t1 = { x: uS.y * axis.z - uS.z * axis.y, y: uS.z * axis.x - uS.x * axis.z, z: uS.x * axis.y - uS.y * axis.x };
  }
  const l1 = len(t1);
  t1 = { x: t1.x / l1, y: t1.y / l1, z: t1.z / l1 };
  const t2 = { x: uS.y * t1.z - uS.z * t1.y, y: uS.z * t1.x - uS.x * t1.z, z: uS.x * t1.y - uS.y * t1.x };
  const centres = covering.map(c => {
    const w = tangent(c.u);
    const e = [dot(w, t1), dot(w, t2)], l = Math.hypot(e[0], e[1]);
    return l > 0 ? [e[0] / l * c.c, e[1] / l * c.c] : [c.c, 0];
  });
  let total = 0, union = 0;
  for (const [sx, sy] of ECLIPSE_PATTERN) {
    let best = 0;
    covering.forEach((c, j) => {
      const m = Math.min(1, Math.max(0, (c.b - Math.hypot(sx - centres[j][0], sy - centres[j][1])) / ECLIPSE_SAMPLE_SPACING + 0.5));
      total += m; best = Math.max(best, m);
    });
    union += best;
  }
  const correction = (total - union) / ECLIPSE_UNION_SAMPLES;
  return Math.min(Math.min(1, sum), Math.max(max, sum - correction));
}

// ---------------------------------------------------------------------------
// Diagnostics (DEV dataset / inspector note): the deepest point of each shadow
// ---------------------------------------------------------------------------

export interface EclipseEvent {
  sourceId: number;
  occluderId: number;
  kind: EclipseKind;
  /** Fraction of the source disc hidden at the receiver point nearest the
   * shadow axis (all occluders of that source combined). */
  magnitude: number;
  /** False when that point is on the receiver's night side for this source. */
  dayside: boolean;
}

/** Current eclipses on one receiver: for each (source, occluder) pair, the
 * receiver point nearest the source-occluder shadow axis. Visual diagnostics
 * of the present instant only; not a forecast. */
export function eclipseEvents(g: EclipseGeometry | null): EclipseEvent[] {
  if (!g) return [];
  const events: EclipseEvent[] = [];
  g.sources.forEach((s, slot) => {
    if (!s) return;
    g.occluders.forEach((o, k) => {
      if (!(g.masks[slot] & (1 << k))) return;
      // Axis from the source centre through the occluder centre.
      const ux = o.x - s.x, uy = o.y - s.y, uz = o.z - s.z, l = Math.hypot(ux, uy, uz);
      if (!(l > 0)) return;
      const u = { x: ux / l, y: uy / l, z: uz / l };
      const t = -(s.x * u.x + s.y * u.y + s.z * u.z);
      const near = { x: s.x + t * u.x, y: s.y + t * u.y, z: s.z + t * u.z };
      const miss = len(near);
      let p: Vector3;
      if (miss < 1) {
        const back = Math.sqrt(1 - miss * miss);
        p = { x: near.x - back * u.x, y: near.y - back * u.y, z: near.z - back * u.z };
      } else p = { x: near.x / miss, y: near.y / miss, z: near.z / miss };
      const visible = eclipseVisibleFraction(g, slot, p);
      if (visible >= 1) return;
      const toS = { x: s.x - p.x, y: s.y - p.y, z: s.z - p.z }, toO = { x: o.x - p.x, y: o.y - p.y, z: o.z - p.z };
      const dS = len(toS), dO = len(toO);
      const a = Math.asin(Math.min(1, s.radius / dS)), bAng = Math.asin(Math.min(1, o.radius / dO));
      const cAng = 2 * Math.asin(Math.min(1, 0.5 * Math.hypot(toO.x / dO - toS.x / dS, toO.y / dO - toS.y / dS, toO.z / dO - toS.z / dS)));
      const kind = eclipseKind(bAng / a, cAng / a, (cAng - bAng) / a);
      if (!kind) return;
      events.push({ sourceId: s.id, occluderId: o.id, kind, magnitude: 1 - visible,
        dayside: p.x * toS.x + p.y * toS.y + p.z * toS.z > 0 });
    });
  });
  return events;
}

/** Rigid rotation of eclipse geometry into another frame (display orientation
 * or inspector frame). Distances, radii and masks are unchanged. */
export function rotateEclipseGeometry(g: EclipseGeometry | null, rotate: (v: Vector3) => Vector3): EclipseGeometry | null {
  if (!g) return g;
  const turn = <T extends EclipseSphere | null>(s: T): T => {
    if (!s) return s;
    const v = rotate({ x: s.x, y: s.y, z: s.z });
    return { ...s, x: v.x, y: v.y, z: v.z };
  };
  return { ...g, sources: g.sources.map(turn), occluders: g.occluders.map(turn) };
}
