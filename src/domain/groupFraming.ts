import type { BodyTree } from './types.ts';
import { isAsteroidBeltCluster } from './orbitingBands.ts';

/**
 * Issue #178 C: every body that orbits a barycentre, nested members
 * included (a nested barycentre contributes its own bodies). Barycentres
 * themselves and belt clusters are not framed objects. Hierarchy order.
 */
export function barycentreMemberBodies(tree: BodyTree, barycentreId: number): number[] {
  const out: number[] = [];
  const seen = new Set<number>([barycentreId]);
  const visit = (id: number) => {
    for (const childId of tree.nodes.get(id)?.children ?? []) {
      if (seen.has(childId)) continue;
      seen.add(childId);
      const child = tree.nodes.get(childId);
      if (!child) continue;
      if (child.kind !== 'Barycentre' && !isAsteroidBeltCluster(child)) out.push(childId);
      visit(childId);
    }
  };
  visit(barycentreId);
  return out;
}

export interface FramedPoint { x: number; y: number; z: number; extent: number }

/**
 * The smallest sphere (about the bounding-box centre) holding every point's
 * DISPLAYED extent (radius, rings). Null without points: nothing is framed
 * and no position is invented.
 */
export function groupFrame(points: readonly FramedPoint[]): { centre: { x: number; y: number; z: number }; reach: number } | null {
  const valid = points.filter(p => [p.x, p.y, p.z].every(Number.isFinite) && Number.isFinite(p.extent) && p.extent >= 0);
  if (!valid.length) return null;
  const axis = (key: 'x' | 'y' | 'z') => (Math.min(...valid.map(p => p[key])) + Math.max(...valid.map(p => p[key]))) / 2;
  const centre = { x: axis('x'), y: axis('y'), z: axis('z') };
  const reach = Math.max(...valid.map(p => Math.hypot(p.x - centre.x, p.y - centre.y, p.z - centre.z) + p.extent));
  return { centre, reach };
}

/** Camera distance that fits `reach` with padding, for any group size (no
 * whole-system minimum: a planet/moon pair at true size stays close). */
export function groupCameraDistance(reach: number, verticalFovDegrees: number, viewportAspect: number, padding = 1.3): number {
  const halfAngle = Math.max(1e-8, Math.tan(verticalFovDegrees * Math.PI / 360));
  const aspect = Number.isFinite(viewportAspect) && viewportAspect > 0 ? viewportAspect : 1;
  const safeReach = Number.isFinite(reach) && reach > 0 ? reach : 1e-6;
  return safeReach * padding / (halfAngle * Math.min(1, aspect));
}
