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
 * - `scan` (Issue #178): an automatic selection of a newly scanned planet or
 *   moon. The body is selected and the inspector updated, but the camera
 *   pose, any follow and any flight are left exactly as they are; unlike
 *   `inspect`, an existing follow of another body is NOT released.
 *
 * Each request carries a revision so repeating the same intent on the same
 * body (e.g. re-focusing after a manual pan) is still delivered.
 */
export type CameraIntent = 'focus' | 'inspect' | 'scan';
export interface CameraRequest { intent: CameraIntent; revision: number }

export const INITIAL_CAMERA_REQUEST: CameraRequest = { intent: 'focus', revision: 0 };
export function nextCameraRequest(previous: CameraRequest, intent: CameraIntent): CameraRequest {
  return { intent, revision: previous.revision + 1 };
}

/** The selection actually delivered to the active scene, not just rendered props. */
export interface SceneSelection {
  address: string;
  id: number | null;
  revision: number;
}

/** Only explicit requests may start a flight. Ordinary system changes start
 * at overview; implicit selection changes within a system inspect in place. */
export function sceneSelectionIntent(
  previous: SceneSelection, next: SceneSelection, intent: CameraIntent
): CameraIntent | null {
  if (next.revision !== previous.revision) return intent;
  return next.address === previous.address && next.id !== previous.id ? 'inspect' : null;
}


export interface SceneCommandRequest extends SceneSelection {
  intent: CameraIntent;
  fitRevision: number;
  resetRevision: number;
  seek: { utcMs: number; revision: number } | null;
}

interface SceneCommandActions {
  select(id: number | null): void;
  inspect(id: number | null): void;
  /** Issue #178: selection only; camera, follow and flight untouched. */
  observe(id: number | null): void;
  fitSystem(): void;
  resetNow(): void;
  seekTime(utcMs: number): void;
}

type PendingCameraCommand =
  | { kind: 'fit' }
  | { kind: CameraIntent; id: number | null };

type PendingClockCommand =
  | { kind: 'reset' }
  | { kind: 'seek'; utcMs: number };

/** Observe requests independently of scene readiness. Keep only the latest
 * command of each kind and never carry pending work into another system. */
export class SceneCommandQueue {
  private camera: PendingCameraCommand[] = [];
  private clock: PendingClockCommand | null = null;

  private observed: SceneCommandRequest;

  constructor(observed: SceneCommandRequest) {
    this.observed = observed;
  }

  observe(next: SceneCommandRequest): void {
    const previous = this.observed;

    if (next.address !== previous.address) {
      this.camera = [];
      this.clock = null;
    }

    if (next.resetRevision !== previous.resetRevision) {
      this.clock = { kind: 'reset' };
    }

    if (next.seek && next.seek.revision !== previous.seek?.revision) {
      this.clock = { kind: 'seek', utcMs: next.seek.utcMs };
    }

    if (next.fitRevision !== previous.fitRevision) {
      this.camera = this.camera.filter(command => command.kind !== 'fit');
      this.camera.push({ kind: 'fit' });
    }

    const intent = sceneSelectionIntent(previous, next, next.intent);
    if (intent) {
      this.camera = this.camera.filter(command => command.kind === 'fit');
      this.camera.push({ kind: intent, id: next.id });
    }

    this.observed = next;
  }

  deliver(address: string, actions: SceneCommandActions | null): void {
    if (!actions || address !== this.observed.address) return;

    // Establish the requested simulation epoch before framing a body.
    const clock = this.clock;
    this.clock = null;

    if (clock?.kind === 'reset') actions.resetNow();
    else if (clock?.kind === 'seek') actions.seekTime(clock.utcMs);

    for (const command of this.camera.splice(0)) {
      if (command.kind === 'fit') actions.fitSystem();
      else if (command.kind === 'inspect') actions.inspect(command.id);
      else if (command.kind === 'scan') actions.observe(command.id);
      else actions.select(command.id);
    }
  }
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
