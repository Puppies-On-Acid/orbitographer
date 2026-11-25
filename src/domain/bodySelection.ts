/**
 * Body selection versus camera focus (owner contract, 2026-11-19).
 *
 * - `inspect`: select the body and update the inspector immediately. The
 *   camera does not move, zoom, centre or start following. If the camera was
 *   following (or flying to) a DIFFERENT body, that follow is released in
 *   place, leaving the current camera pose untouched.
 * - `focus`: select the body and run the established smooth fly-to, then
 *   centre on and follow it (sidebar double-click, the Focus action/F key,
 *   clicking the inspector preview, picking in the 3D scene, encounter jumps).
 *
 * Each request carries a revision so repeating the same intent on the same
 * body (e.g. re-focusing after a manual pan) is still delivered.
 */
export type CameraIntent = 'focus' | 'inspect';
export interface CameraRequest { intent: CameraIntent; revision: number }

export const INITIAL_CAMERA_REQUEST: CameraRequest = { intent: 'focus', revision: 0 };
export function nextCameraRequest(previous: CameraRequest, intent: CameraIntent): CameraRequest {
  return { intent, revision: previous.revision + 1 };
}

/** Follow target after inspecting `inspectedHostId` (belt clusters pass their host). */
export function followAfterInspect(trackedId: number | null, inspectedHostId: number | null): number | null {
  return trackedId !== null && trackedId === inspectedHostId ? trackedId : null;
}
/** An in-flight fly-to towards another body stops where it is; a system
 * overview flight (null body) is not a follow and is left alone. */
export function inspectCancelsFlight(flightBodyId: number | null, inspectedHostId: number | null): boolean {
  return flightBodyId !== null && flightBodyId !== inspectedHostId;
}

/** Pointer travel (CSS px) beyond which a press on the inspector preview is a drag, not a click. */
export const PREVIEW_CLICK_TOLERANCE_PX = 6;
export function isPreviewFocusClick(
  press: { x: number; y: number } | null, release: { x: number; y: number }, keyboard: boolean
): boolean {
  if (keyboard) return true; // Enter/Space activation has no pointer travel.
  if (!press) return true;
  return Math.hypot(release.x - press.x, release.y - press.y) <= PREVIEW_CLICK_TOLERANCE_PX;
}

/** Keyboard alternative to double-click on a focused body-list row. */
export function isFocusShortcut(event: { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean }): boolean {
  return (event.key === 'f' || event.key === 'F') && !event.ctrlKey && !event.altKey && !event.metaKey;
}
