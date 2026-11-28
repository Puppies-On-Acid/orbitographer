import { finitePosition, offsetAtTime } from './kepler.ts';
import { positionsAt } from './hierarchy.ts';
import { illustrativeOffset, illustrativeOrbitFor, orbitalEvidence } from './schematicOrbits.ts';
import type { IllustrativeOrbit } from './schematicOrbits.ts';
import type { BodyTree, OrbitalElements, Vector3 } from './types.ts';

/**
 * Issue #88: geometry for lighting and occultation when the journal does not
 * tie every body to one absolute origin (pure; metres; no rendering).
 *
 * WHY. `positionsAt` positions a body only when it AND every ancestor up to
 * the single system anchor have complete orbital elements. One body without
 * an ascending node or phase (or an unscanned barycentre without an orbit)
 * therefore removes its whole subtree from the absolute solution. Irradiance
 * and shadows need only the RELATIVE displacement between two bodies, so
 * they can still be exact whenever the complete orbits that link the two
 * bodies are recorded: the (unknown) absolute translation of their common
 * frame cancels.
 *
 * MODEL. Every non-root body has one parent link, classified by evidence:
 *  - `recorded`  complete elements: the strict Kepler offset (the same
 *                `offsetAtTime` the absolute solver uses);
 *  - `estimated` the semi-major axis is recorded but the orientation or the
 *                phase is not: the ADR-0045 illustrative orbit (recorded size,
 *                shape and period; node/phase seeded from the exact decimal
 *                SystemAddress + BodyID; the same orbit the viewport draws);
 *  - `unknown`   no recorded semi-major axis (or an unscanned ancestor with no
 *                record at all): no physical scale exists, nothing is invented.
 * The displacement between two bodies sums the link offsets from each body up
 * to their lowest common ancestor (LCA) and subtracts. Links at and above the
 * LCA never enter, so a missing orbit above the pair cannot hurt it. Bodies
 * with no common ancestor (unrelated roots) are never related.
 *
 *  - every link `recorded`      -> basis `recorded` (exact; a physical result);
 *  - else, all links >= estimated and `estimates` enabled
 *                               -> basis `estimated` (Exploration only);
 *  - otherwise                  -> basis `unresolved` with the blocking reason.
 * When both bodies already have absolute positions the existing absolute
 * difference is used bit-for-bit, so resolved systems cannot change.
 *
 * Estimated displacements are labelled illustrative and are NEVER fed to
 * eclipses, forecasts, encounters or any scientific output: callers that do
 * not pass `estimates: true` can never receive one.
 */

export type LinkBasis = 'recorded' | 'estimated' | 'unknown';

export interface OrbitLink {
  id: number;
  parentId: number;
  basis: LinkBasis;
  elements: OrbitalElements | null;
  illustrative: IllustrativeOrbit | null;
  /** Why the link is not `recorded` (null when it is). */
  reason: string | null;
}

const FIELD_TEXT: Record<string, string> = {
  AscendingNode: 'ascending node', MeanAnomaly: 'orbital phase', OrbitalPeriod: 'orbital period',
  Eccentricity: 'eccentricity', OrbitalInclination: 'inclination', Periapsis: 'argument of periapsis',
  SemiMajorAxis: 'semi-major axis', MeanAnomalyTimestamp: 'phase observation time'
};
const ESTIMATE_FIELDS = ['AscendingNode', 'MeanAnomaly', 'OrbitalPeriod', 'Eccentricity', 'OrbitalInclination', 'Periapsis'];

const linkCache = new WeakMap<BodyTree, Map<number, OrbitLink | null>>();

/** The parent link of one body, or null for a parentless root / unknown body. */
export function orbitLink(tree: BodyTree, id: number): OrbitLink | null {
  let cache = linkCache.get(tree);
  if (!cache) { cache = new Map(); linkCache.set(tree, cache); }
  if (cache.has(id)) return cache.get(id) ?? null;
  const node = tree.nodes.get(id);
  let link: OrbitLink | null = null;
  if (node && node.parentId !== null && tree.nodes.has(node.parentId)) {
    const base = { id, parentId: node.parentId };
    if (node.orbit.elements) {
      link = { ...base, basis: 'recorded', elements: node.orbit.elements, illustrative: null, reason: null };
    } else if (node.orbit.numericalLimit) {
      link = { ...base, basis: 'unknown', elements: null, illustrative: null, reason: node.orbit.reason ?? 'invalid recorded orbital rates' };
    } else {
      const illustrative = node.inferred ? null : illustrativeOrbitFor(tree, id);
      if (illustrative) {
        const evidence = orbitalEvidence(node.scan);
        const absent = ESTIMATE_FIELDS.filter(key => evidence[key as keyof typeof evidence].status !== 'recorded').map(key => FIELD_TEXT[key]);
        link = { ...base, basis: 'estimated', elements: null, illustrative,
          reason: 'orbit of ' + node.name + ' lacks ' + absent.join(', ') };
      } else {
        link = { ...base, basis: 'unknown', elements: null, illustrative: null,
          reason: node.inferred
            ? node.name + ' was never scanned, so no orbit is recorded for it'
            : 'the semi-major axis of ' + node.name + ' is not recorded' };
      }
    }
  }
  cache.set(id, link);
  return link;
}

/** `[id, parent, ..., root]`, or null when the Parents chain loops. */
function ancestry(tree: BodyTree, id: number): number[] | null {
  const chain: number[] = [];
  const seen = new Set<number>();
  for (let next: number | null = id; next !== null; next = tree.nodes.get(next)?.parentId ?? null) {
    if (seen.has(next)) return null;
    if (tree.nodes.get(next)?.parentConflict) return null;
    seen.add(next);
    chain.push(next);
  }
  return chain;
}

/** Highest ancestor reachable from `id` through `recorded` links alone: the
 * root of the body's exact frame (the absolute anchor for resolved bodies). */
export function recordedFrameRoot(tree: BodyTree, id: number): number {
  let current = id;
  const seen = new Set<number>([id]);
  for (;;) {
    const link = orbitLink(tree, current);
    if (!link || link.basis !== 'recorded' || seen.has(link.parentId)) return current;
    seen.add(link.parentId);
    current = link.parentId;
  }
}

export type PairBasis = 'recorded' | 'estimated' | 'unresolved';
export type PairBlock = 'unrelated' | 'cycle' | 'unknown-link' | 'estimates-off' | null;

export interface PairGeometry {
  basis: PairBasis;
  /** Metres from `fromId`'s centre to `toId`'s centre, in the shared local
   * orbital frame; null when unresolved. */
  vector: Vector3 | null;
  /** Links whose offsets are illustrative (basis `estimated`), ascending id. */
  estimatedLinkIds: readonly number[];
  block: PairBlock;
  /** One-sentence explanation of an estimate or of what blocks the pair. */
  reason: string | null;
}

const ORIGIN: Vector3 = Object.freeze({ x: 0, y: 0, z: 0 });

export interface LightingGeometryOptions {
  /** Allow `estimated` links (Exploration, never Recorded Data Only). Default false. */
  estimates?: boolean;
  /** Absolute physical solution for the SAME UTC (`positionsAt(tree, utc, 'linear', 1)`). */
  physical?: ReadonlyMap<number, Vector3 | null>;
}

/**
 * Displacements between bodies at one simulated UTC. Build one per frame and
 * share it across targets: link offsets and pair results are cached.
 */
export class LightingGeometry {
  readonly tree: BodyTree;
  readonly utcMs: number;
  readonly estimates: boolean;
  readonly physical: ReadonlyMap<number, Vector3 | null>;
  private readonly offsets = new Map<number, Vector3>();
  private readonly pairs = new Map<string, PairGeometry>();
  private readonly frames = new Map<number, ReadonlyMap<number, Vector3>>();

  constructor(tree: BodyTree, utcMs: number, options: LightingGeometryOptions = {}) {
    this.tree = tree;
    this.utcMs = utcMs;
    this.estimates = options.estimates === true;
    this.physical = options.physical ?? positionsAt(tree, utcMs, 'linear', 1);
  }

  /** Offset of a body from its parent (metres) along its classified link. */
  private offsetOf(link: OrbitLink): Vector3 {
    let offset = this.offsets.get(link.id);
    if (!offset) {
      offset = link.elements ? offsetAtTime(link.elements, this.utcMs) : illustrativeOffset(link.illustrative!, this.utcMs);
      this.offsets.set(link.id, offset);
    }
    return offset;
  }

  /** `fromId` -> `toId` displacement (see the module notes for the tiers). */
  displacement(fromId: number, toId: number): PairGeometry {
    const key = fromId + '>' + toId;
    const cached = this.pairs.get(key);
    if (cached) return cached;
    const result = this.solve(fromId, toId);
    this.pairs.set(key, result);
    return result;
  }

  private solve(fromId: number, toId: number): PairGeometry {
    const none = { vector: null, estimatedLinkIds: [] as number[] };
    const a = this.physical.get(fromId) ?? null, b = this.physical.get(toId) ?? null;
    // Both absolute: exactly the arithmetic of the original solver.
    if (a && b) {
      const vector = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
      if (finitePosition(vector)) return { basis: 'recorded', vector, estimatedLinkIds: [], block: null, reason: null };
    }
    const up = ancestry(this.tree, fromId), down = ancestry(this.tree, toId);
    if (!up || !down) return { ...none, basis: 'unresolved', block: 'cycle', reason: 'the recorded Parents chain loops or has conflicting links' };
    const at = new Map(up.map((id, index) => [id, index] as const));
    let fromTop = -1, toTop = -1;
    for (let j = 0; j < down.length; j++) {
      const i = at.get(down[j]);
      if (i !== undefined) { fromTop = i; toTop = j; break; }
    }
    if (fromTop < 0) return { ...none, basis: 'unresolved', block: 'unrelated', reason: 'the two bodies share no recorded ancestor' };
    const sum = (chain: number[], top: number) => {
      const total = { x: 0, y: 0, z: 0 };
      for (let k = 0; k < top; k++) {
        const link = orbitLink(this.tree, chain[k])!;
        const o = this.offsetOf(link);
        total.x += o.x; total.y += o.y; total.z += o.z;
      }
      return total;
    };
    const links: OrbitLink[] = [];
    for (let k = 0; k < fromTop; k++) links.push(orbitLink(this.tree, up[k])!);
    for (let k = 0; k < toTop; k++) links.push(orbitLink(this.tree, down[k])!);
    const unknown = links.find(link => link.basis === 'unknown');
    if (unknown) return { ...none, basis: 'unresolved', block: 'unknown-link', reason: unknown.reason };
    const estimated = links.filter(link => link.basis === 'estimated');
    if (estimated.length && !this.estimates) {
      return { ...none, basis: 'unresolved', block: 'estimates-off', reason: estimated[0].reason };
    }
    if (!Number.isFinite(this.utcMs))
      return { ...none, basis: 'unresolved', block: 'unknown-link', reason: 'invalid simulation time' };
    const from = sum(up, fromTop), to = sum(down, toTop);
    const vector = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
    if (!finitePosition(vector))
      return { ...none, basis: 'unresolved', block: 'unknown-link', reason: 'invalid orbital displacement' };
    return {
      basis: estimated.length ? 'estimated' : 'recorded',
      vector,
      estimatedLinkIds: estimated.map(link => link.id).sort((x, y) => x - y),
      block: null, reason: estimated.length ? estimated.map(link => link.reason).join('; ') : null
    };
  }

  /**
   * Positions (metres, relative to the frame root) of every body that shares
   * `id`'s EXACT frame. For anchored bodies this is the absolute solution
   * itself; otherwise the frame root sits at the origin. Occultation geometry
   * needs only these, so shadows stay exact inside an unanchored frame.
   */
  recordedFramePositions(id: number): ReadonlyMap<number, Vector3 | null> {
    if (this.physical.get(id)) return this.physical;
    const root = recordedFrameRoot(this.tree, id);
    let frame = this.frames.get(root);
    if (!frame) {
      const out = new Map<number, Vector3>([[root, ORIGIN]]);
      const place = (current: number): Vector3 | null => {
        const known = out.get(current);
        if (known) return known;
        const link = orbitLink(this.tree, current);
        if (!link || link.basis !== 'recorded') return null;
        const parent = place(link.parentId);
        if (!parent) return null;
        const o = this.offsetOf(link);
        const value = { x: parent.x + o.x, y: parent.y + o.y, z: parent.z + o.z };
        out.set(current, value);
        return value;
      };
      for (const other of this.tree.nodes.keys()) if (recordedFrameRoot(this.tree, other) === root) place(other);
      frame = out;
      this.frames.set(root, frame);
    }
    return frame;
  }
}

/** A geometry for one UTC; solves the absolute positions unless supplied. */
export function lightingGeometryAt(tree: BodyTree, utcMs: number, options: LightingGeometryOptions = {}): LightingGeometry {
  return new LightingGeometry(tree, utcMs, options);
}

/** Longest period among the links a lighting pass may use (seconds, 0 if none). */
export function lightingSpanSec(tree: BodyTree, estimates: boolean): number {
  let span = 0;
  for (const id of tree.nodes.keys()) {
    const period = tree.nodes.get(id)?.orbit.elements?.periodSec
      ?? (estimates ? orbitLink(tree, id)?.illustrative?.periodSec : null) ?? null;
    if (period !== null && Number.isFinite(period) && period > span) span = period;
  }
  return span;
}
