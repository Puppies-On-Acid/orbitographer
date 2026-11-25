/**
 * Only a meaningful right-button pan releases camera tracking.
 * A right-click without movement and left-button rotation preserve tracking.
 */
export function isManualPanDrag(
  startButton: number, pressedButtons: number, deltaX: number, deltaY: number
): boolean {
  return startButton === 2 && (pressedButtons & 2) !== 0 &&
    Math.hypot(deltaX, deltaY) > 5;
}

/**
 * OrbitControls normally moves the camera proportional to zoom distance.
 * Near a physical moon this becomes almost imperceptible. Keep at least
 * the selected body's normal framing distance for pan sensitivity, while
 * leaving world coordinates, zoom, and orbit tracking unchanged.
 */
export function panSpeedForCloseView(
  cameraDistance: number, framingDistance: number
): number {
  if (!Number.isFinite(cameraDistance) || cameraDistance <= 0 ||
      !Number.isFinite(framingDistance) || framingDistance <= 0) return 1;
  return Math.max(1, Math.min(8, framingDistance / cameraDistance));
}

/**
 * Pointer events now bubble through the shared 3D host, including name
 * buttons. Only a click that STARTED on the canvas may raycast a body;
 * clicking a projected HTML label has its own selection handler.
 */
export function isSceneBodyPick(
  beganOnCanvas: boolean, startButton: number, endButton: number,
  deltaX: number, deltaY: number
): boolean {
  return beganOnCanvas && startButton === 0 && endButton === 0 &&
    Math.hypot(deltaX, deltaY) <= 6;
}

/** Pointer travel (CSS px) within which a press on a body label is a click, not a drag. */
export const LABEL_CLICK_TOLERANCE_PX = 6;

/**
 * M5 Package B (ORR-036): which body a pointer gesture on a viewport label
 * activates (select + fly to + follow), or null.
 *
 * The press must START on a label with the primary button and end with the
 * primary button within the click tolerance; anything longer is a camera
 * drag (rotation starting over a label is allowed). The body is the label
 * pressed at pointer-down, so a moving or re-laid-out label cannot change
 * the identity between press and release. This deliberately does not use
 * the DOM `click` event: OrbitControls captures the pointer on the shared
 * host, which retargets the click away from the label button. It also has
 * no memory of earlier gestures (the pre-M5B defect: a stale "dragged" flag
 * from the previous canvas drag swallowed every later label click).
 */
export function labelActivation(
  pressedLabelId: number | null, startButton: number, endButton: number,
  deltaX: number, deltaY: number
): number | null {
  if (pressedLabelId === null || !Number.isSafeInteger(pressedLabelId)) return null;
  if (startButton !== 0 || endButton !== 0) return null;
  return Math.hypot(deltaX, deltaY) <= LABEL_CLICK_TOLERANCE_PX ? pressedLabelId : null;
}

/**
 * A right-button camera gesture needs a redraw while paused, including after
 * the follow-release pointer bookmark has been cleared. PointerEvent.buttons
 * is a bitmask; button 2 is represented by bit 2 (value 2).
 */
export function isRightPanHeld(pressedButtons: number): boolean {
  return (pressedButtons & 2) !== 0;
}

/** Screen-space pick tolerance (CSS px) for bodies drawn smaller than this. */
export const TINY_BODY_PICK_PIXELS = 10;

/**
 * Selection help for bodies that are only a few pixels across (white dwarfs
 * and neutron stars at REAL size, small moons): when the click ray misses
 * every mesh, choose the nearest body whose projected disc is smaller than
 * the tolerance and whose centre lies within tolerance + its own radius.
 * Geometry is never enlarged; larger bodies keep exact mesh picking.
 */
export function nearestTinyBodyPick(
  candidates: readonly { id: number; x: number; y: number; radiusPx: number }[],
  clickX: number, clickY: number, tolerancePx = TINY_BODY_PICK_PIXELS
): number | null {
  let best: number | null = null, bestDistance = Infinity;
  for (const c of candidates) {
    if (!Number.isFinite(c.x) || !Number.isFinite(c.y) || !(c.radiusPx >= 0) || c.radiusPx >= tolerancePx) continue;
    const distance = Math.hypot(c.x - clickX, c.y - clickY);
    if (distance <= tolerancePx + c.radiusPx && distance < bestDistance) { best = c.id; bestDistance = distance; }
  }
  return best;
}
