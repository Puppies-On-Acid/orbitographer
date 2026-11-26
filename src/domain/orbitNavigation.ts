import { conjugate, quaternionFromMatrix, rotateVector, type Quat, type Vec3 } from './systemOrientation.ts';

export type CameraRotationMode = 'unrestricted' | 'restricted';
export const RESTRICTED_ELEVATION = 85 * Math.PI / 180;
export const DEFAULT_CAMERA_OFFSET: Vec3 = { x: 38, y: 47, z: 104 };
export const CAMERA_RIGHT: Vec3 = { x: 1, y: 0, z: 0 };
export const CAMERA_UP: Vec3 = { x: 0, y: 1, z: 0 };
export const CAMERA_BACK: Vec3 = { x: 0, y: 0, z: 1 };

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const scale = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const cross = (a: Vec3, b: Vec3): Vec3 =>
  ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const length = (v: Vec3) => Math.hypot(v.x, v.y, v.z);
const unit = (v: Vec3) => scale(v, 1 / length(v));
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const axisAngle = (axis: Vec3, angle: number): Quat => ({
  ...scale(axis, Math.sin(angle / 2)), w: Math.cos(angle / 2)
});

function normalized(q: Quat): Quat {
  const n = Math.hypot(q.x, q.y, q.z, q.w);
  return { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n };
}

function compose(a: Quat, b: Quat): Quat {
  return normalized({
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
  });
}

/** A camera frame maps local +X/+Y/+Z to screen-right/up/back in world space. */
function uprightCamera(back: Vec3, pole: Vec3): Quat {
  const right = unit(cross(pole, back));
  const up = cross(back, right);
  return quaternionFromMatrix([
    [right.x, up.x, back.x], [right.y, up.y, back.y], [right.z, up.z, back.z]
  ]);
}

export function defaultCameraOrientation(systemFrame: Quat): Quat {
  return compose(systemFrame, uprightCamera(unit(DEFAULT_CAMERA_OFFSET), CAMERA_BACK));
}

function restrictedDrag(q: Quat, pole: Vec3, yaw: number, pitch: number): Quat {
  const back = rotateVector(q, CAMERA_BACK);
  const elevation = clamp(Math.asin(clamp(dot(back, pole), -1, 1)) + pitch,
    -RESTRICTED_ELEVATION, RESTRICTED_ELEVATION);
  // At the exact pole, the current screen-right still fixes an azimuth.
  const tangent = add(back, scale(pole, -dot(back, pole)));
  const horizontal = length(tangent) > 1e-10 ? unit(tangent)
    : unit(cross(rotateVector(q, CAMERA_RIGHT), pole));
  const turned = rotateVector(axisAngle(pole, -yaw), horizontal);
  return uprightCamera(unit(add(scale(turned, Math.cos(elevation)), scale(pole, Math.sin(elevation)))), pole);
}

/** Drag right yaws about screen-up. Drag down pitches back toward screen-up. */
export function dragCamera(q: Quat, pole: Vec3, mode: CameraRotationMode, yaw: number, pitch: number): Quat {
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch) || (yaw === 0 && pitch === 0)) return q;
  return mode === 'restricted' ? restrictedDrag(q, pole, yaw, pitch) :
    compose(compose(q, axisAngle(CAMERA_UP, -yaw)), axisAngle(CAMERA_RIGHT, -pitch));
}

/** Return the existing rotation when it already satisfies the restricted frame. */
export function restrictCamera(q: Quat, pole: Vec3): Quat {
  const upright = restrictedDrag(q, pole, 0, 0);
  const alignment = q.x * upright.x + q.y * upright.y + q.z * upright.z + q.w * upright.w;
  return 1 - Math.abs(alignment) < 1e-14 ? q : upright;
}

/** Travel between upright poses without leaving the permitted elevation band. */
export function interpolateRestrictedCamera(from: Quat, to: Quat, pole: Vec3, amount: number): Quat {
  const a = rotateVector(from, CAMERA_BACK), b = rotateVector(to, CAMERA_BACK);
  const aPole = dot(a, pole), bPole = dot(b, pole);
  const aPlanar = add(a, scale(pole, -aPole));
  const bPlanar = add(b, scale(pole, -bPole));
  const yaw = Math.atan2(dot(pole, cross(aPlanar, bPlanar)), dot(aPlanar, bPlanar));
  const pitch = Math.asin(clamp(bPole, -1, 1)) - Math.asin(clamp(aPole, -1, 1));
  return restrictedDrag(from, pole, -yaw * amount, pitch * amount);
}

/** Parallel-transport the screen basis as a flight moves the view direction. */
export function transportCamera(q: Quat, offset: Vec3): Quat {
  const radius = length(offset);
  if (!(radius > 0) || !Number.isFinite(radius)) return q;
  const back = rotateVector(q, CAMERA_BACK);
  const to = scale(offset, 1 / radius);
  const alignment = dot(back, to);
  if (alignment < -1 + 1e-12) {
    const flipped = compose(q, axisAngle(CAMERA_RIGHT, Math.PI));
    const from = rotateVector(flipped, CAMERA_BACK);
    return compose(normalized({ ...cross(from, to), w: 1 + dot(from, to) }), flipped);
  }
  return compose(normalized({ ...cross(back, to), w: 1 + alignment }), q);
}

/** The actual system axes in camera coordinates, with +z toward the viewer. */
export function systemAxesInCamera(systemFrame: Quat, camera: Quat): readonly [Vec3, Vec3, Vec3] {
  const relative = compose(conjugate(camera), systemFrame);
  return [rotateVector(relative, CAMERA_RIGHT), rotateVector(relative, CAMERA_UP), rotateVector(relative, CAMERA_BACK)];
}

/** Radians per pixel, matching the original orbit sensitivity. */
export function dragRadians(pixels: number, viewportHeightPx: number): number {
  return viewportHeightPx > 0 ? 2 * Math.PI * pixels / viewportHeightPx : 0;
}
