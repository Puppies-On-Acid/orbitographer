import { systemAnchorId } from './hierarchy.ts';
import { classifyAppearance } from './appearance.ts';
import { isAsteroidBeltCluster, orbitingBands } from './orbitingBands.ts';
import { numberField, type BodyNode, type BodyTree } from './types.ts';
import { bodyDesignation } from './barycentreName.ts';

export type WorkspaceView = 'orrery' | 'system-map';
type Axis = 'right' | 'down' | 'stellar';

export interface SystemMapEntry {
  id: number;
  parentId: number | null;
  axis: Axis | null;
  x: number;
  y: number;
  incomplete: boolean;
  radius: number;
  extent: number;
  /** Left bracket rail and packing origin for the stellar branches. */
  stellarRail: { x: number; originY: number } | null;
  /** The packing origin on the row or column of this non-stellar bracket. */
  junction: { x: number; y: number } | null;
}

export interface SystemMapLayout {
  entries: ReadonlyMap<number, SystemMapEntry>;
  width: number;
  height: number;
  /** Tight extent of the placed bodies, labels, rails and brackets (display units). */
  bounds?: { minX: number; maxX: number; minY: number; maxY: number };
}

const FAMILY_GAP = 2.2;
const BRACKET_GAP = 1.55;

function systemMapRadius(node: BodyNode, planet: Branch | undefined): number {
  const radius = numberField(node.scan, 'Radius');
  const variation = (reference: number) => radius !== null && radius > 0
    ? Math.max(-1, Math.min(1, Math.log10(radius / reference))) : 0;
  if (node.inferred) return node.kind === 'Star' ? 1.5 : 0.7;
  if (node.kind === 'Star') return 6 + 0.6 * variation(7e8);
  if (node.kind !== 'Planet') return node.kind === 'Barycentre' ? 0.85 : 0.48;
  if (planet) return Math.max(0.22, Math.min(0.69 + 0.12 * variation(2e6), planet.entry.radius * 0.64));
  return classifyAppearance(node).family === 'gas'
    ? 2.5 + 0.3 * variation(6e7) : 1.32 + 0.23 * variation(6e6);
}

/** Marks a body known only from community data, as the body list does. */
export const SYSTEM_MAP_COMMUNITY_MARK = '◇ ';

/** The mark for a body label in either view; empty for a journal body. */
export function systemMapMark(node: BodyNode): string {
  return node.communityOnly ? SYSTEM_MAP_COMMUNITY_MARK : '';
}

/** The mark in words, for a body label's tooltip (`title`) and accessible name
 * (`spoken`, which the caller may follow with a further sentence). Both are
 * empty for a journal body. Kept here so the scene stays blind to provenance. */
export function systemMapSourceNote(node: BodyNode): { title: string; spoken: string } {
  return node.communityOnly
    ? { title: ' · known only from Spansh', spoken: '. Known only from Spansh' }
    : { title: '', spoken: '' };
}

/** The text drawn on the map. The packer reserves width from it, mark included. */
export function systemMapLabel(node: BodyNode, system: string, tree?: BodyTree): string {
  return systemMapMark(node) + systemMapName(node, system, tree);
}

/** The same label without its mark, for accessible names that say the source in words. */
export function systemMapName(node: BodyNode, system: string, tree?: BodyTree): string {
  if (node.inferred && node.kind === 'Star') return 'Unscanned star ' + node.id;
  // A barycentre is named after its members (same text the map lays out and draws).
  if (node.kind === 'Barycentre' && tree) return bodyDesignation(tree, node).short;
  if (node.kind === 'Barycentre' && node.name === 'Unknown body') return 'Barycentre ' + node.id;
  const prefix = system.replace(/ · DEMO$/, '') + ' ';
  return node.name.startsWith(prefix) ? node.name.slice(prefix.length) : node.name;
}

interface Branch {
  node: BodyNode;
  children: Branch[];
  stellarGroup: boolean;
  planetaryOrbit: boolean;
  planetaryBranch: boolean;
  planet: Branch | undefined;
  entry: SystemMapEntry;
  left: number;
  right: number;
  above: number;
  below: number;
  bracketOffset: number;
  bracketAnchor: number;
  stellarAnchor: number;
}

/** Pack display rectangles while preserving the journal's hierarchy and exact IDs. */
export function buildSystemMap(tree: BodyTree): SystemMapLayout {
  const branches = new Map<number, Branch>();
  const roots: Branch[] = [];
  const byId = [...tree.nodes.values()].filter(node => !isAsteroidBeltCluster(node)).map(node => node.id).sort((a, b) => a - b);
  const visibleIds = new Set(byId);
  const prefix = tree.name.replace(/ · DEMO$/, '') + ' ';
  const orbitNumbers = new Map<number, number>();
  for (const node of tree.nodes.values()) {
    if ((node.kind !== 'Planet' && node.kind !== 'Star') || !node.name.startsWith(prefix)) continue;
    // Elite uses a number after the system name and optional star/group
    // letters for worlds, with optional lowercase satellite suffixes.
    const designation = /^(?:[A-Z]+ )?([1-9]\d*)(?: [a-z]+)*$/.exec(node.name.slice(prefix.length));
    const number = Number(designation?.[1]);
    if (Number.isSafeInteger(number)) orbitNumbers.set(node.id, number);
  }
  const axis = (id: number) => {
    const value = numberField(tree.nodes.get(id)!.scan, 'SemiMajorAxis');
    return value !== null && value > 0 ? value : Infinity;
  };
  const order = (a: number, b: number) => axis(a) - axis(b) || a - b;
  function orderChildren(ids: number[]): number[] {
    const sorted = ids.sort(order);
    const missing = sorted.filter(id => orbitNumbers.has(id) && axis(id) === Infinity)
      .sort((a, b) => orbitNumbers.get(a)! - orbitNumbers.get(b)! || a - b);
    if (!missing.length) return sorted;
    // Insert numbered entries without a measurement before the next higher
    // numbered sibling while keeping the relative order of measured orbits.
    const ordered: number[] = [];
    let next = 0;
    for (const id of sorted) {
      const number = orbitNumbers.get(id);
      if (number !== undefined && axis(id) === Infinity) continue;
      const limit = number ?? (axis(id) === Infinity ? Infinity : 0);
      while (next < missing.length && orbitNumbers.get(missing[next])! < limit) ordered.push(missing[next++]);
      ordered.push(id);
    }
    return ordered.concat(missing.slice(next));
  }
  const anchor = systemAnchorId(tree);
  const first = byId.filter(id => !visibleIds.has(tree.nodes.get(id)!.parentId ?? NaN)).sort(order);

  // Claim each child once. A malformed cycle starts a new diagram branch
  // at a deterministic ID without modifying any recorded Parents links.
  for (const root of [...first, ...byId]) {
    if (branches.has(root)) continue;
    const stack: { id: number; parent?: Branch }[] = [{ id: root }];
    while (stack.length) {
      const { id, parent } = stack.pop()!;
      if (branches.has(id)) continue;
      const node = tree.nodes.get(id)!;
      const withinPlanetaryBranch = parent?.planetaryBranch ?? false;
      const planetaryOrbit = node.kind === 'Planet' ||
        (node.kind === 'Star' && (withinPlanetaryBranch || orbitNumbers.has(id)));
      const stellarGroup = node.kind === 'Star' && !planetaryOrbit &&
        (!parent || parent.node.kind === 'Star' || parent.node.kind === 'Barycentre');
      const planet = parent?.node.kind === 'Planet' ? parent : parent?.planet;
      const radius = systemMapRadius(node, planet);
      const { rings, asteroidBelts } = orbitingBands(node.scan);
      const extent = rings.length || asteroidBelts.length ? 2.2 * radius : radius;
      const labelWidth = Math.min(9, Math.max(3.4, systemMapLabel(node, tree.name, tree).length * 0.24 + 1.7));
      const entry: SystemMapEntry = {
        id, parentId: parent?.node.id ?? null, axis: null, x: 0, y: 0,
        incomplete: node.inferred || (parent ? parent.entry.incomplete || !node.orbit.elements : id !== anchor),
        radius, extent, stellarRail: null, junction: null
      };
      const branch: Branch = {
        node, entry, children: [], stellarGroup, planetaryOrbit, planet,
        planetaryBranch: withinPlanetaryBranch || planetaryOrbit,
        left: Math.max(labelWidth, extent + 0.8), right: Math.max(labelWidth, extent + 0.4),
        above: extent + 0.4, below: extent + 2.5, bracketOffset: 0, bracketAnchor: 0, stellarAnchor: 0
      };
      branches.set(id, branch);
      if (parent) parent.children.push(branch);
      else roots.push(branch);
      const children = orderChildren(node.children.filter(child => visibleIds.has(child) && tree.nodes.get(child)?.parentId === id));
      for (let i = children.length - 1; i >= 0; i--) stack.push({ id: children[i], parent: branch });
    }
  }

  // Stellar groups remain separate from the numbered orbital
  // sequence. Elsewhere, the first numbered member can order an unmeasured
  // barycentre without assigning an orbit or consuming a numbered slot.
  const ordered = [...branches.values()];
  for (let i = ordered.length - 1; i >= 0; i--) {
    const branch = ordered[i];
    if (branch.node.kind !== 'Barycentre') continue;
    branch.stellarGroup = branch.children.some(child => child.stellarGroup);
    if (branch.stellarGroup) continue;
    branch.entry.radius = branch.entry.extent = 0.36;
    const number = branch.children.reduce((earliest, child) =>
      Math.min(earliest, orbitNumbers.get(child.node.id) ?? Infinity), Infinity);
    if (number < Infinity) orbitNumbers.set(branch.node.id, number);
  }
  for (const branch of ordered) {
    if (branch.children.some(child => child.node.kind === 'Barycentre' &&
      orbitNumbers.has(child.node.id) && axis(child.node.id) === Infinity)) {
      branch.children = orderChildren(branch.children.map(child => child.node.id)).map(id => branches.get(id)!);
    }
    // Barycentres do not consume a planetary generation.
    const next = branch.planetaryOrbit ? (branch.entry.axis === 'down' ? 'right' : 'down')
      : branch.stellarGroup || branch.entry.axis !== 'down' ? 'right' : 'down';
    for (const child of branch.children) {
      child.entry.axis = child.stellarGroup ? 'stellar' : next;
    }
  }

  // Lay out subtree rectangles bottom-up. Stellar groups reserve their
  // complete width before their host's own row of planets is placed.
  for (let i = ordered.length - 1; i >= 0; i--) {
    const branch = ordered[i];
    const isBarycentre = branch.node.kind === 'Barycentre';
    const offsetGroup = isBarycentre && !branch.stellarGroup;
    const markerLeft = offsetGroup && branch.entry.axis === 'down';
    const members = branch.children.filter(child => child.entry.axis === 'stellar');
    let right = offsetGroup && !markerLeft ? 0 : branch.right;
    if (members.length) {
      const memberLeft = members.reduce((left, child) => Math.max(left, child.left), 0);
      const railX = isBarycentre ? 0 : right + FAMILY_GAP / 2;
      const x = railX + BRACKET_GAP + memberLeft;
      branch.entry.stellarRail = { x: railX, originY: 0 };
      for (const child of members) {
        child.entry.x = x;
        child.entry.y = -(branch.below + FAMILY_GAP + child.above);
        branch.below = -child.entry.y + child.below;
        right = Math.max(right, x + child.right);
      }
      if (isBarycentre) {
        // The gap below the first member's entire branch leaves a clear
        // route to this group's own row of shared planets.
        const first = members[0];
        branch.stellarAnchor = first.entry.y - first.below - FAMILY_GAP / 2;
        branch.below = Math.max(branch.below, -branch.stellarAnchor + branch.entry.radius);
      }
    }
    const row = branch.children.filter(child => child.entry.axis === 'right');
    for (const [index, child] of row.entries()) {
      child.entry.x = right + FAMILY_GAP + child.left;
      child.entry.y = branch.stellarAnchor;
      right = child.entry.x + child.right;
      branch.above = Math.max(branch.above, child.entry.y + child.above);
      branch.below = Math.max(branch.below, child.below - child.entry.y);
      if (offsetGroup && index === 0 && row.length > 1) branch.bracketAnchor = right + FAMILY_GAP / 2;
    }
    branch.right = Math.max(branch.right, right);
    let bottom = markerLeft ? 0 : branch.below;
    const column = branch.children.filter(child => child.entry.axis === 'down');
    for (const [index, child] of column.entries()) {
      child.entry.y = -(bottom + FAMILY_GAP + child.above);
      bottom = -child.entry.y + child.below;
      branch.left = Math.max(branch.left, child.left);
      branch.right = Math.max(branch.right, child.right);
      if (offsetGroup && index === 0 && column.length > 1) branch.bracketAnchor = -bottom - FAMILY_GAP / 2;
    }
    branch.below = Math.max(branch.below, bottom);
    if (offsetGroup) {
      // Bracket clearance depends on direct member discs or brackets.
      // Descendant rectangles affect packing only, never the tier height.
      const members = markerLeft ? column : row;
      branch.bracketOffset = members.reduce((size, child) =>
        Math.max(size, child.bracketOffset || child.entry.radius), branch.entry.radius) + BRACKET_GAP;
      const clearance = branch.bracketOffset + branch.entry.radius;
      if (markerLeft) branch.left = Math.max(branch.left, clearance);
      else branch.above = Math.max(branch.above, clearance);
    }
  }

  let left = 0, right = 0, height = 0;
  for (const root of roots) {
    root.entry.y = -(height + root.above);
    height += root.above + root.below + FAMILY_GAP;
    left = Math.max(left, root.left);
    right = Math.max(right, root.right);
  }
  height = Math.max(0, height - FAMILY_GAP);
  const entries = new Map<number, SystemMapEntry>();
  for (const { entry, bracketOffset, bracketAnchor, stellarAnchor } of ordered) {
    const parent = entry.parentId === null ? undefined : entries.get(entry.parentId);
    entry.x += parent?.junction?.x ?? parent?.x ?? (left - right) / 2;
    entry.y += parent?.junction?.y ?? parent?.stellarRail?.originY ?? parent?.y ?? height / 2;
    if (entry.stellarRail) {
      entry.stellarRail.x += entry.x;
      entry.stellarRail.originY = entry.y;
      entry.y += stellarAnchor;
    }
    if (bracketOffset) {
      entry.junction = { x: entry.x, y: entry.y };
      if (entry.axis === 'down') {
        entry.x -= bracketOffset;
        entry.y += bracketAnchor;
      } else {
        entry.x += bracketAnchor;
        entry.y += bracketOffset;
      }
    }
    entries.set(entry.id, entry);
  }
  // Tight occupied extent, using the same per-body reach the packer reserved
  // (label width, artwork extent, label row below) but none of the slack
  // between sibling rectangles. It never exceeds the packed rectangle.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const include = (x: number, y: number, l = 0, r = 0, below = 0, above = 0) => {
    minX = Math.min(minX, x - l); maxX = Math.max(maxX, x + r);
    minY = Math.min(minY, y - below); maxY = Math.max(maxY, y + above);
  };
  for (const { node, entry } of ordered) {
    const labelWidth = Math.min(9, Math.max(3.4, systemMapLabel(node, tree.name, tree).length * 0.24 + 1.7));
    include(entry.x, entry.y, Math.max(labelWidth, entry.extent + 0.8), Math.max(labelWidth, entry.extent + 0.4),
      entry.extent + 2.5, entry.extent + 0.4);
    if (entry.junction) include(entry.junction.x, entry.junction.y);
    if (entry.stellarRail) include(entry.stellarRail.x, entry.stellarRail.originY);
  }
  const bounds = Number.isFinite(minX) ? { minX, maxX, minY, maxY } : undefined;
  return { entries, width: left + right + 4, height: height + 4, ...(bounds ? { bounds } : {}) };
}

export interface SystemMapPose { x: number; y: number; height: number }

/** Whole-system orthographic fit. Uses the tight occupied bounds (never larger than
 * the packed rectangle) with the established padding: 25 % vertical, which keeps
 * overhead links and the last label clear of viewport controls, and 12 % horizontal,
 * plus the packer's 4-unit margin. The pose is centred on those bounds. */
export function fitSystemMap(layout: SystemMapLayout, aspect: number): SystemMapPose {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? Math.max(0.1, aspect) : 1;
  const b = layout.bounds;
  if (!b || !(b.maxX >= b.minX) || !(b.maxY >= b.minY)) {
    return { x: 0, y: 0, height: Math.max(18, layout.height / 0.8, layout.width / safeAspect * 1.12) };
  }
  const width = Math.min(layout.width, b.maxX - b.minX + 4), height = Math.min(layout.height, b.maxY - b.minY + 4);
  return {
    x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2,
    height: Math.max(18, height / 0.8, width / safeAspect * 1.12)
  };
}
