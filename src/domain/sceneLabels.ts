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
  centered?: boolean;
}

export interface SceneLabelPlacement extends SceneLabelCandidate {
  side: 'left' | 'right' | 'center';
}

export const MAX_VISIBLE_SCENE_LABELS = 80;

/** Label text size (CSS px) the original estimate was tuned for. */
export const SCENE_LABEL_REFERENCE_FONT_PX = 10;

function estimatedWidth(name: string, fontPx: number): number {
  // Approximate the CSS badge width for overlap removal. CSS handles the
  // final ellipsis; this estimate does not affect any celestial geometry.
  // Text and the 18.5em cap scale with the label's font size
  // (interface text size); the dot, gap and padding (22 px) do not.
  const k = fontPx / SCENE_LABEL_REFERENCE_FONT_PX;
  return Math.min(185 * k, Math.max(48 * k, name.length * 6.5 * k + 22));
}

export interface SceneLabelBounds { left: number; right: number; top: number; bottom: number }
function intersects(a: SceneLabelBounds, b: SceneLabelBounds): boolean {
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
  maximum = MAX_VISIBLE_SCENE_LABELS, bodies: readonly SceneLabelBounds[] = [],
  /** Computed label font size (CSS px); the label box estimate scales with it. */
  fontPx = SCENE_LABEL_REFERENCE_FONT_PX
): SceneLabelPlacement[] {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 ||
      !Number.isSafeInteger(maximum) || maximum < 1) return [];
  if (!Number.isFinite(fontPx) || fontPx <= 0) fontPx = SCENE_LABEL_REFERENCE_FONT_PX;
  const halfHeight = 12 * fontPx / SCENE_LABEL_REFERENCE_FONT_PX;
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
  // Index visible body emblems by screen row. Dense overview labels can be
  // tested against nearby emblems without traversing the entire map.
  const bands = new Map<number, SceneLabelBounds[]>();
  const band = (y: number) => Math.floor(y / 24);
  for (const body of bodies) {
    if (body.bottom < 0 || body.top > height) continue;
    for (let row = band(Math.max(0, body.top)); row <= band(Math.min(height, body.bottom)); row++) {
      const group = bands.get(row) ?? [];
      group.push(body);
      bands.set(row, group);
    }
  }
  const occupied: SceneLabelBounds[] = [];
  const result: SceneLabelPlacement[] = [];
  for (const candidate of valid) {
    if (result.length >= maximum) break;
    const labelWidth = estimatedWidth(candidate.name, fontPx);
    const fitsCentered = candidate.centered && candidate.x >= labelWidth / 2 + 4 && candidate.x <= width - labelWidth / 2 - 4;
    const side: SceneLabelPlacement['side'] = fitsCentered ? 'center'
      : candidate.x + labelWidth > width - 10 ? 'left' : 'right';
    const bounds: SceneLabelBounds = {
      left: side === 'center' ? candidate.x - labelWidth / 2 : side === 'left' ? candidate.x - labelWidth + 4 : candidate.x - 4,
      right: side === 'center' ? candidate.x + labelWidth / 2 : side === 'left' ? candidate.x + 4 : candidate.x + labelWidth - 4,
      top: candidate.y - halfHeight, bottom: candidate.y + halfHeight
    };
    if (occupied.some(used => intersects(bounds, used))) continue;
    let overlapsBody = false;
    for (let row = band(bounds.top); row <= band(bounds.bottom) && !overlapsBody; row++) {
      overlapsBody = bands.get(row)?.some(body => intersects(bounds, body)) ?? false;
    }
    if (overlapsBody) continue;
    occupied.push(bounds);
    result.push({ ...candidate, side });
  }
  return result;
}
