import { isMoonBody } from './bodyKnowledge.ts';
import type { BodyNode, BodyTree } from './types.ts';

/**
 * Sidebar body-list categories and the system summary counts.
 *
 * A Planet-kind Scan body whose nearest non-barycentre ancestor is a planet is
 * a MOON; otherwise it is a PLANET. Stars are Star-kind Scan bodies. Belt
 * clusters, barycentres and other unclassified entries are neither, but stay
 * visible under "All". Inferred hierarchy placeholders are never listed.
 */
export type BodyListFilter = 'all' | 'stars' | 'planets' | 'moons';
export type BodyCategory = 'star' | 'planet' | 'moon' | 'other';
export const BODY_LIST_FILTERS: readonly { id: BodyListFilter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'stars', label: 'Stars' },
  { id: 'planets', label: 'Planets' }, { id: 'moons', label: 'Moons' }
];

export function bodyCategory(node: BodyNode, nodes: Map<number, BodyNode>): BodyCategory {
  if (node.kind === 'Star') return 'star';
  if (node.kind === 'Planet') return isMoonBody(node, nodes) ? 'moon' : 'planet';
  return 'other';
}

const FILTER_CATEGORY: Record<Exclude<BodyListFilter, 'all'>, BodyCategory> = {
  stars: 'star', planets: 'planet', moons: 'moon'
};
export function listedBodies(tree: BodyTree, filter: BodyListFilter): BodyNode[] {
  return [...tree.nodes.values()]
    .filter(node => !node.inferred)
    .filter(node => filter === 'all' || bodyCategory(node, tree.nodes) === FILTER_CATEGORY[filter]);
}

export interface SystemBodyCounts { stars: number; planets: number; moons: number }
export function systemBodyCounts(tree: BodyTree): SystemBodyCounts {
  const counts: SystemBodyCounts = { stars: 0, planets: 0, moons: 0 };
  for (const node of tree.nodes.values()) {
    // Counts are journal-only, whichever tree is passed.
    if (node.inferred || node.communityOnly) continue;
    const category = bodyCategory(node, tree.nodes);
    if (category === 'star') counts.stars++;
    else if (category === 'planet') counts.planets++;
    else if (category === 'moon') counts.moons++;
  }
  return counts;
}
