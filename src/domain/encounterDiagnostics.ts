import { isSupportedSimulationTime } from './eliteTime.ts';
import { positionsAt } from './hierarchy.ts';
import { numberField } from './types.ts';
import type { BodyTree } from './types.ts';

export interface PhysicalPairSeparation {
  utcMs: number;
  centreMetres: number;
  combinedRadiiMetres: number;
  /** Positive: surface gap; negative: modeled overlap depth. */
  clearanceMetres: number;
  overlapping: boolean;
}
export interface LocalClosestApproach extends PhysicalPairSeparation {
  searchWindowHours: number;
  evaluations: number;
}

/**
 * True physical XYZ in metres, independent of LOG distance, EXAG size,
 * screen projection and GPU depth-buffer precision.
 */
export function physicalPairSeparationAt(
  tree: BodyTree, bodyAId: number, bodyBId: number, utcMs: number
): PhysicalPairSeparation | null {
  if (bodyAId === bodyBId || !isSupportedSimulationTime(utcMs)) return null;
  const a = tree.nodes.get(bodyAId);
  const b = tree.nodes.get(bodyBId);
  if (!a || !b || a.inferred || b.inferred || a.communityOnly || b.communityOnly ||
      (a.kind !== 'Star' && a.kind !== 'Planet') ||
      (b.kind !== 'Star' && b.kind !== 'Planet')) return null;
  const radiusA = numberField(a.scan, 'Radius');
  const radiusB = numberField(b.scan, 'Radius');
  if (radiusA === null || radiusA <= 0 || radiusB === null || radiusB <= 0) return null;
  const pos = positionsAt(tree, utcMs, 'linear', 1);
  const positionA = pos.get(bodyAId);
  const positionB = pos.get(bodyBId);
  if (!positionA || !positionB) return null;
  const centreMetres = Math.hypot(
    positionA.x - positionB.x, positionA.y - positionB.y, positionA.z - positionB.z);
  if (!Number.isFinite(centreMetres)) return null;
  const combinedRadiiMetres = radiusA + radiusB;
  const clearanceMetres = centreMetres - combinedRadiiMetres;
  return { utcMs, centreMetres, combinedRadiiMetres,
    clearanceMetres, overlapping: clearanceMetres <= 0 };
}

/**
 * Refine a candidate contact to a LOCAL nearest centre approach after
 * first contact. The scan is limited to at most 24h or 1/4 of the shorter
 * recorded period; it does not claim a global N-body minimum.
 * Executed only on explicit user action, never every animation frame.
 */
export function localClosestApproachAfter(
  tree: BodyTree, bodyAId: number, bodyBId: number, contactUtcMs: number
): LocalClosestApproach | null {
  const a = tree.nodes.get(bodyAId);
  const b = tree.nodes.get(bodyBId);
  if (!a || !b) return null;
  const periods = [a.orbit.elements?.periodSec, b.orbit.elements?.periodSec]
    .filter((p): p is number => p !== undefined && Number.isFinite(p) && p > 0);
  const shortest = periods.length ? Math.min(...periods) : 4 * 86_400;
  const windowMs = Math.min(24 * 3_600_000, Math.max(300_000, shortest * 250));
  if (!isSupportedSimulationTime(contactUtcMs) || !isSupportedSimulationTime(contactUtcMs + windowMs)) return null;
  const samples = 144;
  const valueAt = (utcMs: number): number =>
    physicalPairSeparationAt(tree, bodyAId, bodyBId, utcMs)?.centreMetres ??
    Number.POSITIVE_INFINITY;

  let bestIndex = 0;
  let bestDistance = valueAt(contactUtcMs);
  if (!Number.isFinite(bestDistance)) return null;
  let evaluations = 1;
  for (let i = 1; i <= samples; i++) {
    const distance = valueAt(contactUtcMs + i * windowMs / samples);
    evaluations++;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }
  const leftIndex = Math.max(0, bestIndex - 1);
  const rightIndex = Math.min(samples, bestIndex + 1);
  let left = contactUtcMs + leftIndex * windowMs / samples;
  let right = contactUtcMs + rightIndex * windowMs / samples;
  const phi = (Math.sqrt(5) - 1) / 2;
  let x = right - (right - left) * phi;
  let y = left + (right - left) * phi;
  let dx = valueAt(x);
  let dy = valueAt(y);
  evaluations += 2;
  while (right - left > 1 && evaluations < samples + 64) {
    if (dx < dy) {
      right = y; y = x; dy = dx;
      x = right - (right - left) * phi; dx = valueAt(x);
    } else {
      left = x; x = y; dx = dy;
      y = left + (right - left) * phi; dy = valueAt(y);
    }
    evaluations++;
  }
  const bestTime = dx < dy ? x : y;
  const result = physicalPairSeparationAt(tree, bodyAId, bodyBId, bestTime);
  return result ? { ...result, searchWindowHours: windowMs / 3_600_000, evaluations } : null;
}
