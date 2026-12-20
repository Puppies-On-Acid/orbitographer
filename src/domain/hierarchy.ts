import { finitePosition, offsetAtTime, readOrbit } from './kepler.ts';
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

interface ParentEvidence {
  direct: Map<number, Set<number>>;
  indirect: Map<number, Set<number>>;
  kinds: Map<number, Set<BodyKind>>;
}

function add<K, V>(map: Map<K, Set<V>>, key: K, value: V) {
  let values = map.get(key);
  if (!values) { values = new Set(); map.set(key, values); }
  values.add(value);
}

function parentEvidence(records: readonly { id: number; scan: Record<string, unknown> }[]): ParentEvidence {
  const evidence: ParentEvidence = { direct: new Map(), indirect: new Map(), kinds: new Map() };
  for (const record of records) {
    const ancestors = normalizedParents(record.scan.Parents);
    let child = record.id;
    for (const [index, ancestor] of ancestors.entries()) {
      if (index === 0 || child !== ancestor.id)
        add(index === 0 ? evidence.direct : evidence.indirect, child, ancestor.id);
      add(evidence.kinds, ancestor.id, ancestor.kind);
      child = ancestor.id;
    }
  }
  return evidence;
}

/** The journal hierarchy: what counts, records, forecasts and interaction screening use. */
export function buildHierarchy(system: SystemSnapshot): BodyTree {
  return hierarchy(system, false);
}

/**
 * The drawn hierarchy, which also adds `system.communityBodies`
 * (known only from community data) as `communityOnly` nodes; identical to
 * `buildHierarchy` while there are none. Journal evidence always wins: a
 * community body never replaces a journal body, never takes an id whose
 * journal-referenced kind differs, and its `Parents` never re-parent a
 * journal body.
 */
export function buildDrawnHierarchy(system: SystemSnapshot): BodyTree {
  return hierarchy(system, true);
}

function hierarchy(system: SystemSnapshot, withCommunity: boolean): BodyTree {
  const nodes = new Map<number, BodyNode>();
  for (const record of system.bodies) {
    nodes.set(record.id, {
      ...record, parentId: null, children: [], orbit: readOrbit(record.scan), inferred: false
    });
  }
  const journal = parentEvidence(system.bodies);
  const communityRecords = withCommunity ? (system.communityBodies ?? []).filter(record =>
    !nodes.has(record.id) && (!journal.kinds.has(record.id) || journal.kinds.get(record.id)!.has(record.kind as BodyKind))) : [];
  for (const record of communityRecords) {
    nodes.set(record.id, {
      ...record, parentId: null, children: [], orbit: readOrbit(record.scan), inferred: false, communityOnly: true
    });
  }
  const community = parentEvidence(communityRecords);
  for (const [source, fromCommunity] of [[journal, false], [community, true]] as const) {
    for (const [id, evidence] of source.kinds) {
      if (nodes.has(id)) continue;
      const kind = evidence.size === 1 ? [...evidence][0] : 'Unknown';
      nodes.set(id, {
        id, name: kind === 'Barycentre' ? 'Barycentre ' + id : 'Unscanned body ' + id,
        kind, scan: {}, parentId: null, children: [],
        orbit: readOrbit({}), inferred: true, ...(fromCommunity ? { communityOnly: true as const } : {})
      });
    }
  }
  for (const node of nodes.values()) {
    // A body's own recorded Parents takes precedence over indirect paths.
    // Multiple equally authoritative parents and direct self-links stay unresolved.
    // Community evidence only places nodes the journal itself cannot.
    let evidence = journal.direct.get(node.id) ?? journal.indirect.get(node.id);
    if (!evidence && (node.communityOnly || node.inferred))
      evidence = community.direct.get(node.id) ?? community.indirect.get(node.id);
    if (evidence?.size === 1 && !evidence.has(node.id)) node.parentId = [...evidence][0];
    else if (evidence?.size) node.parentConflict = true;
  }
  // Preserve unresolved roots instead of pretending their unknown orbit places them at system origin.
  for (const node of nodes.values()) {
    if (node.parentId !== null) nodes.get(node.parentId)?.children.push(node.id);
  }
  return { name: system.name, address: system.address, nodes, ...(system.gasObservations ? { gasObservations: system.gasObservations } : {}),
    ...(system.gasCatalogue ? { gasCatalogue: system.gasCatalogue } : {}) };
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
  const freeStars = [...tree.nodes.values()].filter(node => node.kind === 'Star' && node.parentId === null && !node.parentConflict);
  return rootZero && !rootZero.parentConflict && rootZero.parentId === null && (rootZero.kind === 'Star' || rootZero.kind === 'Barycentre')
    ? 0 : freeStars.length === 1 ? freeStars[0].id : null;
}

export function positionsAt(
  tree: BodyTree, utcMs: number,
  mode: DistanceMode = 'logarithmic', linearMetresPerUnit = 1e9,
  scaleContext?: SystemDisplayScaleContext
): Map<number, Vector3 | null> {
  const cache = new Map<number, Vector3 | null>();
  if (!Number.isFinite(utcMs)) return new Map([...tree.nodes.keys()].map(id => [id, null]));
  const stack = new Set<number>();
  const anchorId = systemAnchorId(tree);
  function solve(id: number): Vector3 | null {
    if (cache.has(id)) return cache.get(id) ?? null;
    if (stack.has(id)) { cache.set(id, null); return null; }
    const node = tree.nodes.get(id);
    if (!node || node.parentConflict) { cache.set(id, null); return null; }
    stack.add(id);
    let value: Vector3 | null = null;
    if (node.parentId === null) {
      if (node.id === anchorId) value = { ...EMPTY };
    } else {
      const parent = solve(node.parentId);
      if (parent && node.orbit.elements) {
        const offset = offsetAtTime(node.orbit.elements, utcMs);
        const delta = !finitePosition(offset) ? null : mode === 'logarithmic' && scaleContext
          ? mapParentOffset(node.parentId, offset, scaleContext)
          : displayOffset(offset, mode, linearMetresPerUnit);
        if (delta) {
          const position = { x: parent.x + delta.x, y: parent.y + delta.y, z: parent.z + delta.z };
          if (finitePosition(position)) value = position;
        }
      }
    }
    stack.delete(id);
    cache.set(id, value);
    return value;
  }
  for (const id of tree.nodes.keys()) solve(id);
  return cache;
}
