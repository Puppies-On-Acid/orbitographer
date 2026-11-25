import { offsetAtTime, readOrbit } from './kepler.ts';
import { displayOffset, type DistanceMode } from './displayScale.ts';
import { mapParentOffset, type SystemDisplayScaleContext } from './visualScaleV2.ts';
import type { BodyKind, BodyNode, BodyTree, SystemSnapshot, Vector3 } from './types.ts';
import { EMPTY } from './types.ts';

function normalizedParents(raw: unknown): { kind: BodyKind; id: number }[] {
  if (!Array.isArray(raw)) return [];
  const list: { kind: BodyKind; id: number }[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = Object.entries(entry)[0];
    if (!item || item[0] === 'Ring' || !Number.isSafeInteger(item[1])) continue;
    const kind: BodyKind = item[0] === 'Null' ? 'Barycentre'
      : item[0] === 'Star' ? 'Star'
      : item[0] === 'Planet' ? 'Planet' : 'Unknown';
    list.push({ kind, id: item[1] as number });
  }
  return list;
}

export function buildHierarchy(system: SystemSnapshot): BodyTree {
  const nodes = new Map<number, BodyNode>();
  for (const record of system.bodies) {
    nodes.set(record.id, {
      ...record, parentId: null, children: [], orbit: readOrbit(record.scan), inferred: false
    });
  }
  const parentLinks = new Map<number, number>();
  const parentsById = new Map<number, BodyKind>();
  for (const record of system.bodies) {
    const ancestors = normalizedParents(record.scan.Parents);
    let child = record.id;
    for (const ancestor of ancestors) {
      if (child !== ancestor.id && !parentLinks.has(child)) parentLinks.set(child, ancestor.id);
      if (!parentsById.has(ancestor.id)) parentsById.set(ancestor.id, ancestor.kind);
      child = ancestor.id;
    }
  }
  for (const [id, kind] of parentsById) {
    if (!nodes.has(id)) {
      nodes.set(id, {
        id, name: kind === 'Barycentre' ? 'Barycentre ' + id : 'Unscanned body ' + id,
        kind, scan: {}, parentId: null, children: [],
        orbit: readOrbit({}), inferred: true
      });
    }
  }
  for (const node of nodes.values()) {
    const candidate = parentLinks.get(node.id);
    node.parentId = candidate !== undefined && candidate !== node.id ? candidate : null;
  }
  // Preserve unresolved roots instead of pretending their unknown orbit places them at system origin.
  for (const node of nodes.values()) {
    if (node.parentId !== null) nodes.get(node.parentId)?.children.push(node.id);
  }
  return { name: system.name, address: system.address, nodes };
}

/**
 * Position of every body at simulated `utcMs` (Unix epoch milliseconds).
 *
 * - Units: `('linear', 1)` returns PHYSICAL metres; this is the only form
 *   physics (lighting, eclipses, encounters) may use. The default
 *   `'logarithmic'` (and `'linear'` with another metres-per-unit) returns
 *   DISPLAY scene units.
 * - Origin: the system anchor, which is body 0 when it is a parentless star
 *   or barycentre, otherwise the only parentless star. In a single-star
 *   system that is the star itself, not a barycentre.
 * - Null means the body's absolute position cannot be established: other
 *   parentless roots and their subtrees, bodies without full orbital
 *   elements (`geometryOnly`/`unknown`), and parent cycles. Never guessed.
 */
/**
 * The body every position is measured from: body 0 when it is a parentless
 * star or barycentre, else the only parentless star, else none. Shared by
 * `positionsAt` and `orbitResolution` so the incomplete-orbit warning always
 * agrees with what is drawn.
 */
export function systemAnchorId(tree: BodyTree): number | null {
  const rootZero = tree.nodes.get(0);
  const freeStars = [...tree.nodes.values()].filter(node => node.kind === 'Star' && node.parentId === null);
  return rootZero && rootZero.parentId === null && (rootZero.kind === 'Star' || rootZero.kind === 'Barycentre')
    ? 0 : freeStars.length === 1 ? freeStars[0].id : null;
}

export function positionsAt(
  tree: BodyTree, utcMs: number,
  mode: DistanceMode = 'logarithmic', linearMetresPerUnit = 1e9,
  scaleContext?: SystemDisplayScaleContext
): Map<number, Vector3 | null> {
  const cache = new Map<number, Vector3 | null>();
  const stack = new Set<number>();
  const anchorId = systemAnchorId(tree);
  function solve(id: number): Vector3 | null {
    if (cache.has(id)) return cache.get(id) ?? null;
    if (stack.has(id)) { cache.set(id, null); return null; }
    const node = tree.nodes.get(id);
    if (!node) return null;
    stack.add(id);
    let value: Vector3 | null = null;
    if (node.parentId === null) {
      if (node.id === anchorId) value = { ...EMPTY };
    } else {
      const parent = solve(node.parentId);
      if (parent && node.orbit.elements) {
        const offset = offsetAtTime(node.orbit.elements, utcMs);
        const delta = mode === 'logarithmic' && scaleContext
          ? mapParentOffset(node.parentId, offset, scaleContext)
          : displayOffset(offset, mode, linearMetresPerUnit);
        value = { x: parent.x + delta.x, y: parent.y + delta.y, z: parent.z + delta.z };
      }
    }
    stack.delete(id);
    cache.set(id, value);
    return value;
  }
  for (const id of tree.nodes.keys()) solve(id);
  return cache;
}
