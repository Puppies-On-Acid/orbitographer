/** Lightweight, deterministic layout for named body markers in the 3D viewport.
 * Coordinates are pixels projected from known orrery positions, not made-up
 * marker orbits. The prioritization only affects visibility of crowded labels.
 */
export interface SceneLabelCandidate {
  id: number;
  name: string;
  x: number;
  y: number;
  depth: number;
  selected: boolean;
  star: boolean;
}

export interface SceneLabelPlacement extends SceneLabelCandidate {
  side: 'left' | 'right';
}

export const MAX_VISIBLE_SCENE_LABELS = 80;

function estimatedWidth(name: string): number {
  // Approximate the CSS badge width for overlap removal. CSS handles the
  // final ellipsis; this estimate does not affect any celestial geometry.
  return Math.min(185, Math.max(48, name.length * 6.5 + 22));
}

interface Rect { left: number; right: number; top: number; bottom: number }
function intersects(a: Rect, b: Rect): boolean {
  return a.left < b.right && b.left < a.right &&
    a.top < b.bottom && b.top < a.bottom;
}

/**
 * Prefer the selected body, then nearer stars/worlds. Drop overlapping
 * badges rather than hiding real bodies or moving marker anchors.
 * The left-facing badge near the right edge stays within the viewport.
 */
export function layoutSceneLabels(
  candidates: readonly SceneLabelCandidate[], width: number, height: number,
  maximum = MAX_VISIBLE_SCENE_LABELS
): SceneLabelPlacement[] {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 ||
      !Number.isSafeInteger(maximum) || maximum < 1) return [];
  const valid = candidates.filter(candidate =>
    Number.isSafeInteger(candidate.id) && candidate.name.trim().length > 0 &&
    Number.isFinite(candidate.x) && Number.isFinite(candidate.y) &&
    Number.isFinite(candidate.depth) &&
    candidate.x >= 12 && candidate.x <= width - 12 &&
    candidate.y >= 15 && candidate.y <= height - 15
  );
  valid.sort((a, b) => Number(b.selected) - Number(a.selected) ||
    Number(b.star) - Number(a.star) ||
    a.depth - b.depth || a.id - b.id);
  const occupied: Rect[] = [];
  const result: SceneLabelPlacement[] = [];
  for (const candidate of valid) {
    if (result.length >= maximum) break;
    const labelWidth = estimatedWidth(candidate.name);
    const side: SceneLabelPlacement['side'] =
      candidate.x + labelWidth > width - 10 ? 'left' : 'right';
    const bounds: Rect = {
      left: side === 'left' ? candidate.x - labelWidth + 4 : candidate.x - 4,
      right: side === 'left' ? candidate.x + 4 : candidate.x + labelWidth - 4,
      top: candidate.y - 12, bottom: candidate.y + 12
    };
    if (occupied.some(used => intersects(bounds, used))) continue;
    occupied.push(bounds);
    result.push({ ...candidate, side });
  }
  return result;
}
