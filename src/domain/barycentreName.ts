import type { BodyNode, BodyTree } from './types.ts';
import { isAsteroidBeltCluster } from './orbitingBands.ts';

/** "Col 285 Sector AB-C d1 A" in system "Col 285 Sector AB-C d1" -> "A". */
export function systemRelativeName(full: string, systemName: string): string {
  const prefix = systemName.replace(/ · DEMO$/, '') + ' ';
  return full.startsWith(prefix) ? full.slice(prefix.length) : full;
}

export interface BodyDesignation {
  /** Concise display text (hierarchy, inspector heading, labels, history). */
  short: string;
  /** Full text for tooltips and accessible names. */
  full: string;
  /** Barycentres only: the named components, in hierarchy order. */
  components: number[];
  /** Barycentres only: fewer than two components are known. */
  missingMembers: boolean;
}

const MAX_LISTED = 4;
const MAX_DEPTH = 8;

/**
 * Issue #178 C: a body's display designation. Journal names and 64-bit
 * identities are never changed; this is display text only.
 *
 * A barycentre (recorded `ScanBaryCentre`, stored as "Unknown body", or
 * inferred from `Parents`) is named after its COMPONENTS: the direct
 * children that are stars or nested barycentres, or, when it has none, its
 * planets (planet pairs, planet/moon pairs). Other children, such as a
 * circumbinary planet "AB 1", orbit the pair; they are listed in the full
 * text as "orbited by", not as components. Nested barycentres appear in
 * parentheses: "(A + B) + C Barycentre". Fewer than two known components
 * are disclosed ("A + ? Barycentre", or the neutral "Barycentre N"), never
 * invented. Belt clusters are never components.
 */
export function bodyDesignation(tree: BodyTree, node: BodyNode): BodyDesignation {
  if (node.kind !== 'Barycentre') {
    return { short: systemRelativeName(node.name, tree.name), full: node.name, components: [], missingMembers: false };
  }
  return barycentre(tree, node, 0);
}

function children(tree: BodyTree, node: BodyNode): BodyNode[] {
  return node.children.map(id => tree.nodes.get(id)).filter((child): child is BodyNode => !!child && child.id !== node.id);
}

/** Does this barycentre (recursively) hold a star? Cycle-safe. */
function holdsStar(tree: BodyTree, node: BodyNode, seen: Set<number>): boolean {
  if (seen.has(node.id) || seen.size > 64) return false;
  seen.add(node.id);
  return children(tree, node).some(child => child.kind === 'Star'
    || (child.kind === 'Barycentre' && holdsStar(tree, child, seen)));
}

function componentsOf(tree: BodyTree, node: BodyNode): { components: BodyNode[]; orbiting: BodyNode[] } {
  const all = children(tree, node).filter(child => !isAsteroidBeltCluster(child));
  // A nested barycentre is a component only when it holds a star; a pair of
  // circumbinary planets orbits the stellar pair (review R178 M5).
  const major = all.filter(child => child.kind === 'Star'
    || (child.kind === 'Barycentre' && holdsStar(tree, child, new Set([node.id]))));
  const components = major.length ? major : all.filter(child => child.kind === 'Planet' || child.kind === 'Barycentre');
  return { components, orbiting: all.filter(child => !components.includes(child)) };
}

function barycentre(tree: BodyTree, node: BodyNode, depth: number, path: ReadonlySet<number> = new Set()): BodyDesignation {
  const cyclic = path.has(node.id);
  const { components, orbiting } = depth > MAX_DEPTH || cyclic ? { components: [], orbiting: [] } : componentsOf(tree, node);
  const nextPath = new Set(path).add(node.id);
  const nested = new Map<number, BodyDesignation>();
  const designationOf = (child: BodyNode) => {
    let value = nested.get(child.id);
    if (!value) { value = barycentre(tree, child, depth + 1, nextPath); nested.set(child.id, value); }
    return value;
  };
  const label = (child: BodyNode) => child.kind === 'Barycentre'
    ? '(' + core(designationOf(child)) + ')' : systemRelativeName(child.name, tree.name);
  const fullName = (child: BodyNode) => child.kind === 'Barycentre' ? designationOf(child).full : child.name;
  const labels = components.map(label);
  const listed = labels.length > MAX_LISTED
    ? labels.slice(0, MAX_LISTED - 1).join(' + ') + ' + ' + (labels.length - MAX_LISTED + 1) + ' more'
    : labels.join(' + ');
  const missingMembers = components.length < 2;
  const short = components.length >= 2 ? listed + ' Barycentre'
    : components.length === 1 ? listed + ' + ? Barycentre'
    : 'Barycentre ' + node.id;
  const full = (components.length ? 'Barycentre of ' + components.map(fullName).join(' and ') : 'Barycentre ' + node.id)
    + (missingMembers ? ' (its other members are not in the scanned journal data)' : '')
    + (orbiting.length ? '; orbited by ' + orbiting.map(child => child.kind === 'Barycentre'
      ? designationOf(child).short : systemRelativeName(child.name, tree.name)).join(', ') : '');
  return { short, full, components: components.map(child => child.id), missingMembers };
}

/** "A + B" from "A + B Barycentre" (nested display). */
function core(designation: BodyDesignation): string {
  return designation.short.replace(/ \+ \? Barycentre$/, ' + ?').replace(/ Barycentre$/, '');
}
