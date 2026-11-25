import type { BodyNode, BodyTree, Vector3 } from './types.ts';

/**
 * Immutable, snapshot-scoped display projection. Radii and orbital elements
 * remain physical metres everywhere outside this visual-only module.
 */
export interface FamilyScale {
  readonly hostId: number;
  readonly minimumMetres: number;
  readonly maximumMetres: number;
  readonly innerScene: number;
  readonly outerScene: number;
  readonly softness: number | null;
  readonly quality: 'observed' | 'bounded-subtree' | 'stellar-hierarchy';
}
export interface SystemDisplayScaleContext {
  readonly families: ReadonlyMap<number, Readonly<FamilyScale>>;
}

function familyDistance(family: FamilyScale, metres: number): number {
  if (!Number.isFinite(metres) || metres < 0) throw new RangeError('Invalid physical radius');
  if (metres === 0) return 0;
  const u = metres / family.minimumMetres;
  if (family.softness === null) return family.innerScene * u;
  const q = family.maximumMetres / family.minimumMetres;
  return family.outerScene * Math.asinh(u / family.softness) /
    Math.asinh(q / family.softness);
}

/** A positive softness exists only between the logarithmic and linear anchor ratios. */
function solveSoftness(q: number, inner: number, outer: number): number | null {
  if (q <= 1 + 1e-10 || outer >= inner * q * (1 - 1e-12)) return null;
  const target = inner / outer;
  let low = -40;
  let high = 40;
  for (let index = 0; index < 100; index++) {
    const mid = (low + high) / 2;
    const softness = Math.exp(mid);
    const ratio = Math.asinh(1 / softness) / Math.asinh(q / softness);
    // Ratio rises from 1/q toward 1 as softness decreases.
    if (ratio > target) low = mid;
    else high = mid;
  }
  return Math.exp((low + high) / 2);
}

function createFamily(
  hostId: number, min: number, max: number, inner: number, outer: number,
  quality: FamilyScale['quality']
): FamilyScale {
  const q = max / min;
  const softness = solveSoftness(q, inner, outer);
  return Object.freeze({
    hostId, minimumMetres: min, maximumMetres: max,
    innerScene: inner, outerScene: outer, softness, quality
  });
}

function validAxis(node: BodyNode | undefined): number | null {
  const axis = node?.orbit.geometry?.semiMajorAxis;
  return typeof axis === 'number' && Number.isFinite(axis) && axis > 0 ? axis : null;
}

/**
 * Build once per accepted hierarchy snapshot, never per animation frame.
 *
 * Barycentric stellar orbits are NOT moon systems: their EXAG spheres require
 * enough scene separation to remain legible. Keep stellar nesting subordinate
 * at deeper barycentres, then bound planetary subfamilies by the available
 * neighbouring stellar branches. All offsets still follow measured Kepler
 * geometry; no body is assigned an arbitrary screen-space slot.
 */
export function buildSystemDisplayScaleContext(tree: BodyTree): SystemDisplayScaleContext {
  const families = new Map<number, FamilyScale>();
  const children = (host: BodyNode) => host.children
    .map(id => tree.nodes.get(id))
    .filter((child): child is BodyNode => !!child && validAxis(child) !== null);

  // A barycentre can contain another barycentre before reaching its stars.
  // Cache the lineage classification; cycles are invalid, not fabricated.
  const stellarMemo = new Map<number, boolean>();
  const visiting = new Set<number>();
  const hasStellarDescendant = (id: number): boolean => {
    const cached = stellarMemo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return false;
    const node = tree.nodes.get(id);
    if (!node) return false;
    visiting.add(id);
    const contains = node.kind === 'Star' ||
      node.children.some(childId => hasStellarDescendant(childId));
    visiting.delete(id);
    stellarMemo.set(id, contains);
    return contains;
  };

  // Depth counts containing stellar barycentres, not planetary/moon levels.
  const stellarDepth = (host: BodyNode): number => {
    const seen = new Set<number>([host.id]);
    let ancestorId = host.parentId;
    let depth = 0;
    while (ancestorId !== null && !seen.has(ancestorId)) {
      seen.add(ancestorId);
      const ancestor = tree.nodes.get(ancestorId);
      if (!ancestor) break;
      if (ancestor.kind === 'Barycentre' && hasStellarDescendant(ancestor.id)) depth++;
      ancestorId = ancestor.parentId;
    }
    return depth;
  };

  // Allocate stellar families before planetary families so the latter can be
  // contained relative to the known sibling-star barycentric paths.
  for (const host of tree.nodes.values()) {
    const offspring = children(host);
    if (!offspring.some(child => hasStellarDescendant(child.id))) continue;
    const axes = offspring.map(child => validAxis(child)!);
    const min = Math.min(...axes);
    const max = Math.max(...axes);
    const q = max / min;
    const depth = stellarDepth(host);
    const extraDepth = Math.max(0, depth - 2);
    const inner = depth === 0 ? 18 : depth === 1 ? 12 : Math.max(6, 8 - extraDepth);
    const ceiling = depth === 0 ? 58 : depth === 1 ? 26 : Math.max(10, 16 - 2 * extraDepth);
    const gain = depth === 0 ? 48 : depth === 1 ? 30 : Math.max(12, 20 - 3 * extraDepth);
    // Near-equal orbits cannot be forced into arbitrarily separated radial
    // slots. The  inner*q  bound retains their true radial ordering.
    const outer = Math.min(ceiling, inner + gain * Math.log10(q), inner * q);
    families.set(host.id, createFamily(host.id, min, max, inner, outer, 'stellar-hierarchy'));
  }

  // A single-star family keeps the approved 8..44 scene-unit reference.
  // For a star in a wider stellar hierarchy, its planets cannot consume an
  // independent 44-unit bubble around an only ~20-unit companion separation.
  for (const host of tree.nodes.values()) {
    if (host.kind !== 'Star' || families.has(host.id)) continue;
    const offspring = children(host);
    if (!offspring.some(child => child.kind === 'Planet')) continue;
    const axes = offspring.map(child => validAxis(child)!);
    const min = Math.min(...axes);
    const max = Math.max(...axes);
    const q = max / min;
    let outer = Math.min(44, 8 + 34 * Math.log10(q), 8 * q);

    if (host.parentId !== null) {
      const parent = tree.nodes.get(host.parentId);
      const containing = families.get(host.parentId);
      const hostAxis = validAxis(host);
      if (parent && containing && hostAxis !== null &&
          containing.quality === 'stellar-hierarchy') {
        const nominalHost = familyDistance(containing, hostAxis);
        const companionShells = parent.children
          .filter(id => id !== host.id && hasStellarDescendant(id))
          .map(id => validAxis(tree.nodes.get(id)))
          .filter((axis): axis is number => axis !== null)
          .map(axis => familyDistance(containing, axis));
        if (companionShells.length) {
          // A barycentric pair's nominal shells often lie on opposite rays.
          // This is a scene-layout allowance, NOT a guaranteed separation
          // (inclinations/eccentricities can bring the orbits closer).
          const nearestPairShell = Math.min(...companionShells.map(other => nominalHost + other));
          outer = Math.min(outer, Math.max(8, 0.35 * nearestPairShell));
        }
      }
    }
    const inner = q > 1 ? Math.min(8, outer * Math.max(0.55, 1 / q)) : outer;
    families.set(host.id, createFamily(host.id, min, max, inner, outer, 'observed'));
  }

  // Planetary satellites, co-orbital planet pairs and non-stellar hosts retain
  // the tighter original local budget. Their phases/geometry are untouched.
  for (const host of tree.nodes.values()) {
    if (families.has(host.id)) continue;
    const offspring = children(host);
    if (!offspring.length) continue;
    const axes = offspring.map(child => validAxis(child)!);
    const min = Math.min(...axes);
    const max = Math.max(...axes);
    const q = max / min;
    let outer = 3;
    if (host.parentId !== null) {
      const siblings = tree.nodes.get(host.parentId)?.children ?? [];
      const hostAxis = validAxis(host);
      const containing = families.get(host.parentId);
      if (hostAxis !== null && containing) {
        const nominal = familyDistance(containing, hostAxis);
        const gaps = siblings
          .filter(id => id !== host.id)
          .map(id => validAxis(tree.nodes.get(id)))
          .filter((axis): axis is number => axis !== null)
          .map(axis => Math.abs(familyDistance(containing, axis) - nominal))
          .filter(gap => gap > 0);
        const nearest = gaps.length ? Math.min(...gaps) : 6;
        outer = Math.min(3, 0.35 * nearest);
      }
    }
    const inner = q > 1 ? outer * Math.max(0.55, 1 / q) : outer;
    families.set(host.id, createFamily(host.id, min, max, inner, outer, 'bounded-subtree'));
  }
  return Object.freeze({ families });
}

/** Map the same parent-relative physical vector used by Kepler and orbit paths. */
export function mapParentOffset(
  hostId: number | null, offsetMetres: Vector3,
  context: SystemDisplayScaleContext
): Vector3 {
  const length = Math.hypot(offsetMetres.x, offsetMetres.y, offsetMetres.z);
  if (!Number.isFinite(length)) throw new RangeError('Nonfinite orbital offset');
  if (length === 0) return { x: 0, y: 0, z: 0 };
  const family = hostId === null ? undefined : context.families.get(hostId);
  if (!family) {
    // Explicit legacy display fallback for incomplete/unresolved host families.
    // This is schematic; it never substitutes a physical orbital measurement.
    const near = -1.7 * Math.expm1(-length / 1e8);
    const far = 8 * Math.log1p(length / 1e9) / Math.LN10;
    const ratio = (near + far) / length;
    return { x: offsetMetres.x * ratio, y: offsetMetres.y * ratio, z: offsetMetres.z * ratio };
  }
  const mapped = familyDistance(family, length);
  const factor = mapped / length;
  return { x: offsetMetres.x * factor, y: offsetMetres.y * factor, z: offsetMetres.z * factor };
}

/** Physical radius to illustrative scene radius; missing data remain missing. */
export function exaggeratedRadius(
  radiusMetres: number | null, kind: 'Star' | 'Planet', siblingMoons = 1
): number | null {
  if (radiusMetres === null || !Number.isFinite(radiusMetres) || radiusMetres <= 0) return null;
  if (kind === 'Star') {
    return Math.max(1.4, Math.min(4.6, 3.15 * Math.pow(radiusMetres / 696_000_000, 0.45)));
  }
  // Planetary EXAG radii are a schematic visibility curve, not physical
  // sizes. The previous 0.60^0.60 curve made gas giants look almost stellar
  // in the LOG overview. A gentler square-root curve keeps relative measured
  // radii legible while giving stars and orbit paths more visual breathing room.
  const base = Math.max(0.12, Math.min(1.6, 0.42 * Math.sqrt(radiusMetres / 6_000_000)));
  return base * Math.max(0.8, 1 - 0.035 * Math.max(0, siblingMoons - 3));
}
