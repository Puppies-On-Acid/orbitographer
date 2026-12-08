/**
 * Why a body has (or lacks) a resolvable position (pure; no rendering).
 *
 * `positionsAt` positions a body only when it has full orbital elements AND
 * its parent is positioned, recursively up to the single system anchor
 * (`systemAnchorId`). This module explains the outcome without computing any
 * position and without inventing orbital elements:
 *
 * - `anchor`     the system reference body (origin of every position);
 * - `resolved`   the body and every ancestor have full elements;
 * - `own`        the body's OWN recorded orbit is incomplete
 *                (`geometryOnly` or `unknown`);
 * - `inherited`  the body's own orbit is complete, but the NEAREST ancestor
 *                whose orbit is incomplete (or a parentless ancestor that is
 *                not the system anchor) leaves it unpositioned;
 * - `unanchored` a parentless body that is not the system anchor (several
 *                parentless stars, or no root star/barycentre).
 *
 * It mirrors `positionsAt` structurally (positions do not depend on time),
 * which the tests verify against `positionsAt` for every node.
 */
import { systemAnchorId } from './hierarchy.ts';
import type { BodyNode, BodyTree, OrbitalQuality } from './types.ts';
import { bodyDesignation } from './barycentreName.ts';

/** Issue #178 C: a barycentre ancestor is named after its members, not "Unknown body". */
function ancestorLabel(tree: BodyTree, parent: BodyNode): string {
  return parent.kind === 'Barycentre' ? bodyDesignation(tree, parent).short : parent.name;
}

export type OrbitResolution =
  | { kind: 'anchor' }
  | { kind: 'resolved' }
  | { kind: 'own'; quality: OrbitalQuality }
  | { kind: 'inherited'; ancestorId: number; ancestorName: string; ancestorKind: BodyNode['kind']; ancestorQuality: OrbitalQuality;
      /** The blocking body is the direct parent (else a higher ancestor). */
      direct: boolean;
      /** The blocking body was never scanned (inferred from a Parents array): no orbit is recorded at all. */
      unscanned: boolean;
      cause: 'ancestor-orbit' | 'unanchored-root' }
  | { kind: 'unanchored' }
  | { kind: 'parent-conflict' | 'numerical-limit'; bodyName: string };

export function orbitResolution(tree: BodyTree, id: number, anchorId: number | null = systemAnchorId(tree)): OrbitResolution | null {
  const node = tree.nodes.get(id);
  if (!node) return null;
  if (node.parentConflict) return { kind: 'parent-conflict', bodyName: node.name };
  if (node.parentId === null) return node.id === anchorId ? { kind: 'anchor' } : { kind: 'unanchored' };
  if (node.orbit.numericalLimit) return { kind: 'numerical-limit', bodyName: node.name };
  if (!node.orbit.elements) return { kind: 'own', quality: node.orbit.quality };
  const seen = new Set<number>([node.id]);
  for (let parentId: number | null = node.parentId; parentId !== null;) {
    const parent = tree.nodes.get(parentId);
    if (!parent || seen.has(parentId)) return { kind: 'unanchored' };
    seen.add(parentId);
    if (parent.parentConflict) return { kind: 'parent-conflict', bodyName: parent.name };
    if (parent.parentId === null) {
      return parent.id === anchorId ? { kind: 'resolved' }
        : { kind: 'inherited', ancestorId: parent.id, ancestorName: ancestorLabel(tree, parent), ancestorKind: parent.kind, ancestorQuality: parent.orbit.quality, direct: parent.id === node.parentId, unscanned: parent.inferred, cause: 'unanchored-root' };
    }
    if (parent.orbit.numericalLimit) return { kind: 'numerical-limit', bodyName: parent.name };
    if (!parent.orbit.elements) {
      return { kind: 'inherited', ancestorId: parent.id, ancestorName: ancestorLabel(tree, parent), ancestorKind: parent.kind, ancestorQuality: parent.orbit.quality, direct: parent.id === node.parentId, unscanned: parent.inferred, cause: 'ancestor-orbit' };
    }
    parentId = parent.parentId;
  }
  return { kind: 'unanchored' };
}

/** True when the body has no resolvable position (any reason). */
export function isUnresolved(resolution: OrbitResolution | null): boolean {
  return resolution !== null && resolution.kind !== 'anchor' && resolution.kind !== 'resolved';
}

const QUALITY_TEXT: Record<OrbitalQuality, string> = {
  full: 'complete orbital data',
  geometryOnly: 'orbit geometry without a recorded phase',
  unknown: 'no usable orbital geometry'
};

/**
 * One-line, user-facing explanation (body list tooltip, inspector, notices).
 * `label` shortens body names (e.g. without the system prefix).
 */
export function orbitResolutionText(resolution: OrbitResolution | null, label: (name: string) => string = name => name): string | null {
  if (!resolution) return null;
  switch (resolution.kind) {
    case 'anchor': return null;
    case 'resolved': return null;
    case 'own': return 'Position unknown: this body has ' + QUALITY_TEXT[resolution.quality] + ' in the journal.';
    case 'inherited':
      return resolution.cause === 'unanchored-root'
        ? 'Position unknown: its orbit is recorded, but ' + label(resolution.ancestorName) + ' is not tied to the system reference.'
        : 'Position unknown: its orbit is recorded, but its ' + (resolution.direct ? 'parent ' : 'ancestor ') + (resolution.ancestorKind === 'Barycentre' ? 'barycentre ' : '') +
          label(resolution.ancestorName) + (resolution.unscanned && resolution.ancestorKind !== 'Barycentre'
            ? ' was never scanned, so no orbit is recorded for it.' : ' has ' + QUALITY_TEXT[resolution.ancestorQuality] + '.');
    case 'numerical-limit': return 'Position unknown: recorded orbital rates for ' + label(resolution.bodyName) + ' exceed finite numerical limits.';
    case 'parent-conflict': return 'Position unknown: conflicting recorded parents for ' + label(resolution.bodyName) + '.';
    case 'unanchored': return 'Position unknown: this body is not tied to the system reference.';
  }
}
