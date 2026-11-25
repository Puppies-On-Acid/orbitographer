/**
 * M5 Package A: free-orbit camera rotation (left-drag) around the system's
 * reference-plane pole. Pure vector maths, no Three.js.
 *
 * ## Why
 * Three.js OrbitControls turns around `camera.up` (+Y) and clamps the polar
 * angle at that axis. The orrery's orbital reference plane is local XY
 * (normal +Z), so +Y lay IN the orbital plane: vertical drags stopped hard at
 * an edge-on view, and horizontal drags spun the system about an in-plane
 * axis. With M5 per-system orientations the pole is arbitrary in the scene.
 *
 * ## Convention (turntable with continuous over-the-pole traversal)
 * - Horizontal drag turns the camera about the system pole `n` (a turntable),
 *   exactly like OrbitControls with `up = s n`.
 * - Vertical drag pitches about the camera's right axis, which always stays
 *   perpendicular to `n`: the view never acquires roll relative to the pole.
 * - There is NO hard stop at the pole. Continuing past it carries the camera
 *   over the top and flips the turntable sign `s`; the image is continuous
 *   (screen-up and position change smoothly) and horizontal drags keep the
 *   same on-screen sense. The camera is then "upside down" relative to the
 *   system's north; dragging back over the pole restores it. Nothing is
 *   auto-rolled, so the view never moves without user input.
 * - The pose stays at least POLE_EPSILON from the exact pole so the look-at
 *   basis is never degenerate.
 *
 * The camera's up vector for look-at is always `s * n`.
 */

export interface NavVec3 { x: number; y: number; z: number }
export interface OrbitPose {
  /** Camera position minus target. */
  offset: NavVec3;
  /** Turntable sign: the camera's look-at up vector is upSign * pole. */
  upSign: 1 | -1;
}

/** Minimum angular distance from the exact pole (radians). */
export const POLE_EPSILON = 1e-5;

const dot = (a: NavVec3, b: NavVec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const scale = (a: NavVec3, s: number): NavVec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const add = (a: NavVec3, b: NavVec3): NavVec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const length = (a: NavVec3) => Math.hypot(a.x, a.y, a.z);
const normalize = (a: NavVec3): NavVec3 => scale(a, 1 / length(a));
const cross = (a: NavVec3, b: NavVec3): NavVec3 =>
  ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/** Any unit vector perpendicular to `n`. */
function perpendicular(n: NavVec3): NavVec3 {
  const seed = Math.abs(n.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  return normalize(cross(n, seed));
}

/**
 * Apply one drag step. `yaw` and `pitch` are radians, with OrbitControls'
 * screen sense: positive yaw = pointer moved right, positive pitch = pointer
 * moved down (camera rises toward screen-up). `pole` must be a unit vector.
 */
export function orbitDrag(pose: OrbitPose, pole: NavVec3, yaw: number, pitch: number): OrbitPose {
  const radius = length(pose.offset);
  if (!(radius > 0) || !Number.isFinite(radius) || !Number.isFinite(yaw) || !Number.isFinite(pitch)) return pose;
  const n = normalize(pole);
  const unit = scale(pose.offset, 1 / radius);
  // Elevation alpha in (-pi/2, pi/2) and horizontal azimuth direction m.
  let alpha = Math.asin(Math.max(-1, Math.min(1, dot(unit, n))));
  const horizontal = add(unit, scale(n, -dot(unit, n)));
  let m = length(horizontal) > 1e-12 ? normalize(horizontal) : perpendicular(n);
  let upSign = pose.upSign;
  // Yaw: rotate m about (upSign * n) by -yaw (OrbitControls rotateLeft).
  const angle = -upSign * yaw;
  const side = cross(n, m);
  m = normalize(add(scale(m, Math.cos(angle)), scale(side, Math.sin(angle))));
  // Pitch toward screen-up (= upSign * n component): alpha grows by upSign*pitch.
  alpha += upSign * pitch;
  // Over the pole (possibly several times for a huge step): reflect.
  for (let guard = 0; guard < 8 && Math.abs(alpha) > Math.PI / 2; guard++) {
    alpha = alpha > 0 ? Math.PI - alpha : -Math.PI - alpha;
    m = scale(m, -1);
    upSign = upSign === 1 ? -1 : 1;
  }
  const limit = Math.PI / 2 - POLE_EPSILON;
  alpha = Math.max(-limit, Math.min(limit, alpha));
  const direction = add(scale(m, Math.cos(alpha)), scale(n, Math.sin(alpha)));
  return { offset: scale(direction, radius), upSign };
}

/** Screen-up direction of a look-at camera with up = upSign * pole. */
export function screenUp(pose: OrbitPose, pole: NavVec3): NavVec3 {
  const forward = normalize(scale(pose.offset, -1));
  const up = scale(normalize(pole), pose.upSign);
  return normalize(add(up, scale(forward, -dot(up, forward))));
}

/** Camera right axis (forward x up) of the look-at camera. */
export function screenRight(pose: OrbitPose, pole: NavVec3): NavVec3 {
  const forward = normalize(scale(pose.offset, -1));
  return normalize(cross(forward, screenUp(pose, pole)));
}

/**
 * Pick the turntable sign that matches an existing camera's screen-up, so a
 * pose inherited from elsewhere starts upright when it already is.
 */
export function upSignFor(cameraUp: NavVec3, pole: NavVec3): 1 | -1 {
  return dot(cameraUp, pole) < 0 ? -1 : 1;
}

/** Radians per pixel, matching OrbitControls (2 pi per viewport height). */
export function dragRadians(pixels: number, viewportHeightPx: number): number {
  return viewportHeightPx > 0 ? 2 * Math.PI * pixels / viewportHeightPx : 0;
}
