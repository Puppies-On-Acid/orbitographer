import type { Vector3 } from './types.ts';

/**
 * Does a rendered opaque sphere lie between camera and target-body centre?
 * HTML labels bypass WebGL depth testing, so they require the same explicit
 * foreground visibility rule. Exclude the target's own sphere at the caller.
 * All positions and radii use scene units (REAL or LOG coordinates).
 */
export function sphereOccludesBody(
  camera: Vector3, target: Vector3, centre: Vector3, radius: number
): boolean {
  if (!Number.isFinite(radius) || radius <= 0) return false;
  const dx = target.x - camera.x, dy = target.y - camera.y,
    dz = target.z - camera.z;
  const lengthSq = dx * dx + dy * dy + dz * dz;
  if (!Number.isFinite(lengthSq) || lengthSq <= 0) return false;

  const rx = centre.x - camera.x, ry = centre.y - camera.y,
    rz = centre.z - camera.z;
  const projection = (rx * dx + ry * dy + rz * dz) / lengthSq;
  if (!Number.isFinite(projection) || projection <= 0) return false;

  const cx = rx - projection * dx;
  const cy = ry - projection * dy;
  const cz = rz - projection * dz;
  const perpendicularSq = cx * cx + cy * cy + cz * cz;
  const radiusSq = radius * radius;
  if (perpendicularSq >= radiusSq) return false;

  const entry = projection - Math.sqrt((radiusSq - perpendicularSq) / lengthSq);
  const exit = projection + Math.sqrt((radiusSq - perpendicularSq) / lengthSq);
  return entry < 1 && exit > 0;
}
