import type { BodyTree, Vector3 } from './types.ts';
import type { SystemDisplayScaleContext } from './visualScaleV2.ts';

export const LAYOUT_EASE_MS = 420;

/** Clamped smoothstep: zero velocity at both ends, independent of the orbit clock. */
export function motionEase(elapsedMs: number, durationMs: number): number {
  if (!(durationMs > 0)) return 1;
  const t = Math.max(0, Math.min(1, elapsedMs / durationMs));
  return t * t * (3 - 2 * t);
}

export function blendPoint(
  previous: Vector3 | null | undefined, next: Vector3, amount: number
): Vector3 {
  if (!previous) return next; // New or previously unlocated bodies appear at their known position.
  const t = Math.max(0, Math.min(1, amount));
  return {
    x: previous.x + (next.x - previous.x) * t,
    y: previous.y + (next.y - previous.y) * t,
    z: previous.z + (next.z - previous.z) * t
  };
}

/** No animation for a sparse rescan that leaves every projected family identical. */
export function scaleContextChanged(
  previous: SystemDisplayScaleContext, next: SystemDisplayScaleContext
): boolean {
  if (previous.families.size !== next.families.size) return true;
  for (const [id, oldFamily] of previous.families) {
    const newer = next.families.get(id);
    if (!newer) return true;
    for (const key of ['minimumMetres', 'maximumMetres', 'innerScene',
      'outerScene', 'softness'] as const) {
      const a = oldFamily[key];
      const b = newer[key];
      if (a === null || b === null) {
        if (a !== b) return true;
      } else if (Math.abs(a - b) > 1e-10 * Math.max(1, Math.abs(a), Math.abs(b))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Blend absolute positions for existing bodies; new moons/planets inherit the
 * *blended parent* plus their newly observed local orbital offset. This keeps
 * newly scanned bodies on their paths while existing ancestor shells ease.
 * Null geometry stays unknown rather than being placed at the origin.
 */
export function blendHierarchyPositions(
  tree: BodyTree, previous: ReadonlyMap<number, Vector3 | null>,
  next: ReadonlyMap<number, Vector3 | null>, fraction: number
): Map<number, Vector3 | null> {
  const result = new Map<number, Vector3 | null>();
  const visiting = new Set<number>();
  const solve = (id: number): Vector3 | null => {
    if (result.has(id)) return result.get(id) ?? null;
    if (visiting.has(id)) return null;
    visiting.add(id);
    const node = tree.nodes.get(id);
    const finalPoint = next.get(id) ?? null;
    let position: Vector3 | null = null;
    if (node && finalPoint) {
      const previousPoint = previous.get(id);
      if (previousPoint) {
        position = blendPoint(previousPoint, finalPoint, fraction);
      } else if (node.parentId !== null) {
        const parentAtFinal = next.get(node.parentId);
        const parentAtBlend = solve(node.parentId);
        if (parentAtFinal && parentAtBlend) {
          position = {
            x: parentAtBlend.x + finalPoint.x - parentAtFinal.x,
            y: parentAtBlend.y + finalPoint.y - parentAtFinal.y,
            z: parentAtBlend.z + finalPoint.z - parentAtFinal.z
          };
        }
      } else {
        position = finalPoint;
      }
    }
    visiting.delete(id);
    result.set(id, position);
    return position;
  };
  for (const id of tree.nodes.keys()) solve(id);
  return result;
}

/** Update an existing Float32Array without per-frame geometry allocations. */
export function blendPathVertices(
  previous: Float32Array, next: Float32Array, amount: number, into: Float32Array
): void {
  if (previous.length !== next.length || next.length !== into.length) {
    throw new RangeError('Orbit path samples must have identical point counts');
  }
  const t = Math.max(0, Math.min(1, amount));
  for (let i = 0; i < next.length; i++) {
    into[i] = previous[i] + (next[i] - previous[i]) * t;
  }
}

/**
 * Retain the previously approved flight-time curve as the baseline.
 * The automatic post-scan system overview uses this curve unchanged.
 */
function baselineCameraFlightDuration(travelSceneUnits: number): number {
  if (!Number.isFinite(travelSceneUnits)) return 1250;
  return Math.min(1620, Math.max(850, 855 + 168 * Math.log1p(
    Math.max(0, travelSceneUnits) / 12
  )));
}

/** v0.3.6 selected-body flight time (1.5x the baseline curve), kept as the reference. */
export function previousCameraFlightDuration(travelSceneUnits: number): number {
  return baselineCameraFlightDuration(travelSceneUnits) * 1.5;
}

/** Upper bound for a selected-body fly-to (whole-system crossings). */
export const CAMERA_FLIGHT_MAX_MS = 4200;

/**
 * Selected-body fly-to (v0.5.6 owner request): the camera moves about 50%
 * slower, i.e. roughly DOUBLE the v0.3.6 duration for comparable travel.
 * Two judgement limits keep the ends reasonable:
 * - a near-in-place re-target (travel of a few scene units) is relieved by
 *   up to 25 % (about 1.9 s instead of 2.6 s at zero travel), fading out
 *   exponentially so ordinary flights get the full doubling;
 * - very long flights are capped at CAMERA_FLIGHT_MAX_MS (reached at about
 *   300 scene units) instead of the doubled 4.86 s.
 * Easing (motionEase), targeting and interruption are unchanged; the scan
 * overview and Fit System flights keep their approved timing.
 */
export function cameraFlightDuration(travelSceneUnits: number): number {
  const doubled = 2 * previousCameraFlightDuration(travelSceneUnits);
  const relief = Number.isFinite(travelSceneUnits)
    ? 1 - 0.25 * Math.exp(-Math.max(0, travelSceneUnits) / 3) : 1;
  return Math.min(CAMERA_FLIGHT_MAX_MS, doubled * relief);
}

/** Keep the owner's already-approved automatic scan overview timing intact. */
export function scanOverviewFlightDuration(travelSceneUnits: number): number {
  return Math.min(1350, Math.max(900,
    baselineCameraFlightDuration(travelSceneUnits)));
}

/** Fit a spherical system envelope into both vertical and horizontal FOVs. */
export function overviewCameraDistance(
  reach: number, verticalFovDegrees: number, viewportAspect: number
): number {
  const halfAngle = Math.max(1e-8, Math.tan(verticalFovDegrees * Math.PI / 360));
  const aspect = Number.isFinite(viewportAspect) && viewportAspect > 0
    ? viewportAspect : 1;
  const safeReach = Number.isFinite(reach) && reach > 0 ? reach : 10;
  return Math.max(35, safeReach * 1.15 / (halfAngle * Math.min(1, aspect)));
}

/**
 * Start anywhere: translate the view toward the body while preserving the
 * original camera-to-body approach direction. The moving body's current
 * display position is supplied at every frame; orbital UTC is not modified.
 */
export function cameraFlightPose(
  cameraFrom: Vector3, targetFrom: Vector3, movingBody: Vector3,
  approachDirection: Vector3, standoff: number, amount: number
): { position: Vector3; target: Vector3 } {
  const t = Math.max(0, Math.min(1, amount));
  if (t === 0) return { position: cameraFrom, target: targetFrom };
  const target = blendPoint(targetFrom, movingBody, t);
  const toPosition = {
    x: movingBody.x + approachDirection.x * standoff,
    y: movingBody.y + approachDirection.y * standoff,
    z: movingBody.z + approachDirection.z * standoff
  };
  if (t === 1) return { position: toPosition, target: movingBody };

  const fromOffset = {
    x: cameraFrom.x - targetFrom.x,
    y: cameraFrom.y - targetFrom.y,
    z: cameraFrom.z - targetFrom.z
  };
  const startRadius = Math.max(1e-12, Math.hypot(
    fromOffset.x, fromOffset.y, fromOffset.z));
  const endRadius = Math.max(1e-12, standoff);
  const startDir = {
    x: fromOffset.x / startRadius,
    y: fromOffset.y / startRadius,
    z: fromOffset.z / startRadius
  };
  const endLength = Math.hypot(
    approachDirection.x, approachDirection.y, approachDirection.z) || 1;
  const endDir = {
    x: approachDirection.x / endLength,
    y: approachDirection.y / endLength,
    z: approachDirection.z / endLength
  };
  const dot = Math.max(-1, Math.min(1, startDir.x * endDir.x +
    startDir.y * endDir.y + startDir.z * endDir.z));
  let direction: Vector3;
  if (dot < -0.99999) {
    // Opposing view directions cannot be linearly blended: the camera would
    // pass through its look-at point. Use a deterministic half-turn instead.
    const axis = Math.abs(startDir.x) < 0.8
      ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    const cross = {
      x: startDir.y * axis.z - startDir.z * axis.y,
      y: startDir.z * axis.x - startDir.x * axis.z,
      z: startDir.x * axis.y - startDir.y * axis.x
    };
    const length = Math.hypot(cross.x, cross.y, cross.z);
    const sin = Math.sin(Math.PI * t) / length;
    const cos = Math.cos(Math.PI * t);
    direction = {
      x: startDir.x * cos + cross.x * sin,
      y: startDir.y * cos + cross.y * sin,
      z: startDir.z * cos + cross.z * sin
    };
  } else if (dot > 0.99999) {
    direction = startDir;
  } else {
    const angle = Math.acos(dot);
    const divisor = Math.sin(angle);
    const left = Math.sin((1 - t) * angle) / divisor;
    const right = Math.sin(t * angle) / divisor;
    direction = {
      x: startDir.x * left + endDir.x * right,
      y: startDir.y * left + endDir.y * right,
      z: startDir.z * left + endDir.z * right
    };
  }
  // Geometric distance interpolation is a smooth dolly across many orders
  // of magnitude, including the tiny radii in physically scaled REAL mode.
  const radius = Math.exp(
    Math.log(startRadius) * (1 - t) + Math.log(endRadius) * t);
  return {
    position: {
      x: target.x + direction.x * radius,
      y: target.y + direction.y * radius,
      z: target.z + direction.z * radius
    },
    target
  };
}

/** A displayed point or conservative spherical extent, in scene units. */
export interface OverviewPoint extends Vector3 { extent: number }

/** Padded perspective-frustum fit in an orthonormal camera basis.
 * Sphere support for each frustum plane is r * sqrt(1 + slope²).
 * Every sampled line vertex is enclosed, hence so are connecting segments.
 */
export function fitProjectedOverview(
  points: readonly OverviewPoint[], right: Vector3, up: Vector3, back: Vector3,
  verticalFovDegrees: number, aspect: number
): { target: Vector3; distance: number; occupancy: number } | null {
  if (!(aspect > 0) || !Number.isFinite(aspect) ||
      !(verticalFovDegrees > 0 && verticalFovDegrees < 179)) return null;
  const ty = Math.tan(verticalFovDegrees * Math.PI / 360) * 0.88;
  const tx = ty * aspect;
  if (!(tx > 0 && ty > 0) || !Number.isFinite(tx)) return null;
  const sx = Math.hypot(1, 1 / tx), sy = Math.hypot(1, 1 / ty);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let xp = -Infinity, xn = -Infinity, yp = -Infinity, yn = -Infinity;
  for (const p of points) {
    const r = p.extent;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z) ||
        !Number.isFinite(r) || r < 0) continue;
    const x = p.x * right.x + p.y * right.y + p.z * right.z;
    const y = p.x * up.x + p.y * up.y + p.z * up.z;
    const z = p.x * back.x + p.y * back.y + p.z * back.z;
    minX = Math.min(minX, x - r); maxX = Math.max(maxX, x + r);
    minY = Math.min(minY, y - r); maxY = Math.max(maxY, y + r);
    minZ = Math.min(minZ, z - r); maxZ = Math.max(maxZ, z + r);
    xp = Math.max(xp, z + x / tx + r * sx);
    xn = Math.max(xn, z - x / tx + r * sx);
    yp = Math.max(yp, z + y / ty + r * sy);
    yn = Math.max(yn, z - y / ty + r * sy);
  }
  if (!Number.isFinite(maxZ)) return null;
  const cx = minX + (maxX - minX) / 2, cy = minY + (maxY - minY) / 2, cz = minZ + (maxZ - minZ) / 2;
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  const distance = Math.max(1e-6, maxZ - cz + Math.max(1e-8, span * 0.01),
    xp - cz - cx / tx, xn - cz + cx / tx, yp - cz - cy / ty, yn - cz + cy / ty);
  if (!Number.isFinite(distance)) return null;
  return {
    target: { x: right.x * cx + up.x * cy + back.x * cz,
      y: right.y * cx + up.y * cy + back.y * cz, z: right.z * cx + up.z * cy + back.z * cz },
    distance,
    occupancy: Math.min(1, (maxX - minX) / (2 * distance * tx)) *
      Math.min(1, (maxY - minY) / (2 * distance * ty))
  };
}
