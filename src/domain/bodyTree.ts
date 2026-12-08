import { bodyCategory, type BodyListFilter } from './bodyList.ts';
import type { BodyNode, BodyTree } from './types.ts';

/**
 * Issue #162: the explorer's collapsible orbital hierarchy (pure).
 *
 * Structure comes ONLY from the modelled hierarchy (`buildHierarchy`, i.e.
 * recorded journal `Parents`). Listed rows are the same bodies as the former
 * flat list (`listedBodies`): inferred placeholders (barycentres or unscanned
 * bodies known only from another body's Parents) are not rows. A listed body
 * is nested under its nearest LISTED ancestor; when that link passes through
 * an inferred unscanned body (not a barycentre) the row reports it (`via`) so
 * the tree never implies a direct orbit that was not recorded. Bodies with no
 * resolved parent, conflicting parents or a cyclic Parents chain are roots,
 * keeping their existing incomplete-data marks. Nothing is invented.
 *
 * Category filters (Stars / Planets / Moons) show every matching body plus the
 * ancestors that lead to it as dimmed context rows. Collapsed branches are
 * ignored while filtering (matches are never hidden) and are restored
 * unchanged when the filter returns to All.
 */
export interface TreeRow {
  node: BodyNode;
  depth: number;
  /** Listed ancestor this row is nested under (null for roots). */
  parentRowId: number | null;
  /** Listed descendants exist (the row can be expanded / collapsed). */
  hasChildren: boolean;
  expanded: boolean;
  /** Shown only to locate a filter match; does not itself match the filter. */
  context: boolean;
  /** Inferred unscanned body between this row and its listed parent. */
  via: BodyNode | null;
}

/** Listed parent and the first inferred non-barycentre body on the way. */
function listedParent(tree: BodyTree, node: BodyNode): { parent: BodyNode | null; via: BodyNode | null } {
  const seen = new Set<number>([node.id]);
  let via: BodyNode | null = null;
  let cursor = node.parentId === null ? undefined : tree.nodes.get(node.parentId);
  while (cursor && !seen.has(cursor.id)) {
    if (!cursor.inferred) return { parent: cursor, via };
    if (!via && cursor.kind !== 'Barycentre') via = cursor;
    seen.add(cursor.id);
    cursor = cursor.parentId === null ? undefined : tree.nodes.get(cursor.parentId);
  }
  // No listed ancestor, or a cyclic chain: the body is a root.
  return { parent: null, via };
}

export interface BodyHierarchy {
  roots: number[];
  children: Map<number, number[]>;
  parent: Map<number, number | null>;
  via: Map<number, BodyNode | null>;
}

/** Listed-body hierarchy in the tree's own (journal/catalog) order. */
export function listedHierarchy(tree: BodyTree): BodyHierarchy {
  const roots: number[] = [];
  const children = new Map<number, number[]>();
  const parent = new Map<number, number | null>();
  const via = new Map<number, BodyNode | null>();
  for (const node of tree.nodes.values()) {
    if (node.inferred) continue;
    const link = listedParent(tree, node);
    let parentId = link.parent?.id ?? null;
    // Guard: a listed-parent loop (A under B under A) must not hide both.
    if (parentId !== null) {
      const chain = new Set<number>([node.id]);
      let cursor: number | null = parentId;
      while (cursor !== null && !chain.has(cursor)) {
        chain.add(cursor);
        const next = tree.nodes.get(cursor);
        cursor = next ? listedParent(tree, next).parent?.id ?? null : null;
      }
      if (cursor !== null) parentId = null;
    }
    parent.set(node.id, parentId);
    via.set(node.id, link.via);
    if (parentId === null) roots.push(node.id);
    else {
      const list = children.get(parentId) ?? [];
      list.push(node.id);
      children.set(parentId, list);
    }
  }
  return { roots, children, parent, via };
}

/** Ancestors (nearest first) of a listed body within the listed hierarchy. */
export function listedAncestors(hierarchy: BodyHierarchy, id: number): number[] {
  const out: number[] = [];
  const seen = new Set<number>([id]);
  let cursor = hierarchy.parent.get(id) ?? null;
  while (cursor !== null && !seen.has(cursor)) {
    out.push(cursor);
    seen.add(cursor);
    cursor = hierarchy.parent.get(cursor) ?? null;
  }
  return out;
}

/** Visible rows in depth-first order for the current filter and collapse state. */
export function bodyTreeRows(
  tree: BodyTree, filter: BodyListFilter, collapsed: ReadonlySet<number>, hierarchy = listedHierarchy(tree)
): TreeRow[] {
  const matches = filter === 'all' ? null : new Set(
    [...tree.nodes.values()].filter(node => !node.inferred && bodyCategory(node, tree.nodes) === ({ stars: 'star', planets: 'planet', moons: 'moon' } as const)[filter]).map(node => node.id));
  // While filtering: keep matches and the ancestors that lead to them.
  let keep: Set<number> | null = null;
  if (matches) {
    keep = new Set(matches);
    for (const id of matches) for (const ancestor of listedAncestors(hierarchy, id)) keep.add(ancestor);
  }
  const rows: TreeRow[] = [];
  const visit = (id: number, depth: number, parentRowId: number | null) => {
    const node = tree.nodes.get(id);
    if (!node || (keep && !keep.has(id))) return;
    const kids = (hierarchy.children.get(id) ?? []).filter(child => !keep || keep.has(child));
    const expanded = keep ? true : !collapsed.has(id);
    rows.push({
      node, depth, parentRowId, hasChildren: kids.length > 0, expanded,
      context: !!matches && !matches.has(id), via: hierarchy.via.get(id) ?? null
    });
    if (expanded) for (const child of kids) visit(child, depth + 1, id);
  };
  for (const root of hierarchy.roots) visit(root, 0, null);
  return rows;
}

/** Collapse ids to clear so `id` becomes visible (its collapsed ancestors). */
export function revealPath(hierarchy: BodyHierarchy, collapsed: ReadonlySet<number>, id: number): Set<number> | null {
  const blocked = listedAncestors(hierarchy, id).filter(ancestor => collapsed.has(ancestor));
  if (!blocked.length) return null;
  const next = new Set(collapsed);
  for (const ancestor of blocked) next.delete(ancestor);
  return next;
}

/**
 * Session memory of collapsed branches per exact SystemAddress, bounded LRU
 * so browsing thousands of systems never accumulates state. Default (absent)
 * is fully expanded; only explicit collapses are remembered.
 */
export class ExpansionMemory {
  private readonly systems = new Map<string, ReadonlySet<number>>();
  private readonly limit: number;
  constructor(limit = 64) { this.limit = limit; }
  get(address: string): ReadonlySet<number> {
    const value = this.systems.get(address);
    if (!value) return EMPTY_SET;
    this.systems.delete(address);
    this.systems.set(address, value);
    return value;
  }
  set(address: string, collapsed: ReadonlySet<number>): void {
    this.systems.delete(address);
    if (collapsed.size === 0) return;
    this.systems.set(address, collapsed);
    while (this.systems.size > this.limit) {
      const oldest = this.systems.keys().next().value;
      if (oldest === undefined) break;
      this.systems.delete(oldest);
    }
  }
  get size(): number { return this.systems.size; }
}
const EMPTY_SET: ReadonlySet<number> = new Set<number>();

/** Next row index for tree keyboard navigation (ARIA tree pattern). */
export function treeKeyTarget(rows: readonly TreeRow[], index: number, key: string): number | null {
  if (!rows.length) return null;
  switch (key) {
    case 'ArrowDown': return Math.min(rows.length - 1, index + 1);
    case 'ArrowUp': return Math.max(0, index - 1);
    case 'Home': return 0;
    case 'End': return rows.length - 1;
    case 'PageDown': return Math.min(rows.length - 1, index + 10);
    case 'PageUp': return Math.max(0, index - 10);
    default: return null;
  }
}
