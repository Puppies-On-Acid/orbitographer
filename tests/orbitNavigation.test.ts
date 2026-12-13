import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Quaternion } from 'three';
import {
  CAMERA_BACK, CAMERA_RIGHT, CAMERA_UP, DEFAULT_CAMERA_OFFSET, RESTRICTED_ELEVATION, defaultCameraOrientation,
  dragCamera, dragRadians, interpolateRestrictedCamera, restrictCamera, systemAxesInCamera, transportCamera
} from '../src/domain/orbitNavigation.ts';
import { referencePlaneNormal, rotateVector, systemOrientation, SOL_SYSTEM_ADDRESS, type Quat, type Vec3 } from '../src/domain/systemOrientation.ts';
import { installOrbitGestures } from '../src/rendering/orbitGestures.ts';

const FRAME_ADDRESSES = [SOL_SYSTEM_ADDRESS, '18446744073709551610', 'demo'];
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const length = (v: Vec3) => Math.hypot(v.x, v.y, v.z);
const scale = (v: Vec3, s: number): Vec3 => ({ x: v.x * s, y: v.y * s, z: v.z * s });
const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const sameVector = (a: Vec3, b: Vec3, tolerance = 1e-10) => assert.ok(distance(a, b) < tolerance, JSON.stringify({ a, b }));
const sameRotation = (a: Quat, b: Quat) => [CAMERA_RIGHT, CAMERA_UP, CAMERA_BACK].forEach(axis =>
  sameVector(rotateVector(a, axis), rotateVector(b, axis)));

test('free yaw and pitch obey the current screen axes, including fully inverted views', () => {
  for (const address of FRAME_ADDRESSES) {
    const frame = systemOrientation(address);
    const pole = referencePlaneNormal(frame);
    const upright = defaultCameraOrientation(frame.quaternion);
    const inverted = dragCamera(upright, pole, 'unrestricted', 0, Math.PI);
    assert.ok(dot(rotateVector(inverted, CAMERA_UP), pole) < 0);
    for (const view of [upright, inverted, dragCamera(inverted, pole, 'unrestricted', .91, .16)]) {
      const up = rotateVector(view, CAMERA_UP), right = rotateVector(view, CAMERA_RIGHT);
      const yaw = dragCamera(view, pole, 'unrestricted', Math.PI / 2, 0);
      sameVector(rotateVector(yaw, CAMERA_UP), up);
      sameVector(rotateVector(yaw, CAMERA_BACK), scale(right, -1));
      const pitch = dragCamera(view, pole, 'unrestricted', 0, Math.PI / 2);
      sameVector(rotateVector(pitch, CAMERA_RIGHT), right);
      sameVector(rotateVector(pitch, CAMERA_BACK), up);
    }
  }
});

test('exact poles and repeated full revolutions remain continuous and orthonormal', () => {
  let view = IDENTITY;
  const step = Math.PI / 180;
  let previousBack = CAMERA_BACK;
  for (let i = 0; i < 3600; i++) {
    view = dragCamera(view, CAMERA_BACK, 'unrestricted', 0, step);
    const back = rotateVector(view, CAMERA_BACK);
    const up = rotateVector(view, CAMERA_UP);
    assert.ok(Math.abs(dot(previousBack, back) - Math.cos(step)) < 1e-12);
    assert.ok(Math.abs(dot(back, up)) < 1e-12);
    assert.ok(Math.abs(length(back) - 1) < 1e-12);
    if (i === 179) sameVector(back, scale(CAMERA_BACK, -1));
    previousBack = back;
  }
  sameRotation(view, IDENTITY);
  for (let i = 0; i < 5000; i++) view = dragCamera(view, CAMERA_BACK, 'unrestricted', .003, -.009);
  assert.ok(Math.abs(Math.hypot(view.x, view.y, view.z, view.w) - 1) < 1e-12);
  assert.equal(dragCamera(view, CAMERA_BACK, 'unrestricted', NaN, 0), view);
  assert.equal(dragRadians(250, 500), Math.PI);
  assert.equal(dragRadians(10, 0), 0);
});

test('restricted mode preserves compatible poses, recovers inverted poses and limits both elevations', () => {
  const fromPole = restrictCamera(IDENTITY, CAMERA_BACK);
  assert.ok(Math.abs(rotateVector(fromPole, CAMERA_BACK).z - Math.sin(RESTRICTED_ELEVATION)) < 1e-12);
  assert.ok(rotateVector(fromPole, CAMERA_UP).z > 0);
  for (const address of FRAME_ADDRESSES) {
    const frame = systemOrientation(address);
    const pole = referencePlaneNormal(frame);
    const standard = defaultCameraOrientation(frame.quaternion);
    assert.equal(restrictCamera(standard, pole), standard);
    const inverted = dragCamera(standard, pole, 'unrestricted', 0, Math.PI);
    const recovered = restrictCamera(inverted, pole);
    sameVector(rotateVector(inverted, CAMERA_BACK), rotateVector(recovered, CAMERA_BACK));
    assert.ok(dot(rotateVector(recovered, CAMERA_UP), pole) > 0);
    const start = new Quaternion().copy(inverted);
    const end = new Quaternion().copy(recovered);
    const middle = new Quaternion().slerpQuaternions(start, end, .5);
    assert.ok(Math.abs(start.angleTo(middle) - middle.angleTo(end)) < 1e-10);
    for (const sign of [-1, 1]) {
      const limit = dragCamera(recovered, pole, 'restricted', .6, sign * 10);
      assert.ok(Math.abs(dot(rotateVector(limit, CAMERA_BACK), pole) - sign * Math.sin(RESTRICTED_ELEVATION)) < 1e-12);
      assert.ok(dot(rotateVector(limit, CAMERA_UP), pole) > 0);
      const otherAzimuth = dragCamera(limit, pole, 'restricted', Math.PI, 0);
      for (let t = 0; t <= 1; t += .05) {
        const q = interpolateRestrictedCamera(otherAzimuth, standard, pole, t);
        assert.ok(Math.abs(dot(rotateVector(q, CAMERA_BACK), pole)) <= Math.sin(RESTRICTED_ELEVATION) + 1e-12);
        assert.ok(dot(rotateVector(q, CAMERA_UP), pole) > 0);
      }
      sameRotation(interpolateRestrictedCamera(otherAzimuth, standard, pole, 1), standard);
    }
  }
});

test('system reset and axes use the same local frame for Sol, illustrative and unknown systems', () => {
  const axes = [CAMERA_RIGHT, CAMERA_UP, CAMERA_BACK];
  const standard = scale(DEFAULT_CAMERA_OFFSET, 1 / length(DEFAULT_CAMERA_OFFSET));
  for (const address of FRAME_ADDRESSES) {
    const frame = systemOrientation(address);
    const q = defaultCameraOrientation(frame.quaternion);
    sameVector(rotateVector(q, CAMERA_BACK), rotateVector(frame.quaternion, standard));
    assert.ok(dot(rotateVector(q, CAMERA_UP), referencePlaneNormal(frame)) > 0);
    systemAxesInCamera(frame.quaternion, q).forEach((axis, i) => {
      sameVector(rotateVector(q, axis), rotateVector(frame.quaternion, axes[i]));
    });
    const inverted = dragCamera(q, referencePlaneNormal(frame), 'unrestricted', .7, Math.PI);
    const nearOpposite = scale(rotateVector(inverted, CAMERA_BACK), -1);
    sameVector(rotateVector(transportCamera(inverted, nearOpposite), CAMERA_BACK), nearOpposite);
    sameRotation(transportCamera(inverted, rotateVector(inverted, CAMERA_BACK)), inverted);
  }
  assert.equal(systemOrientation(FRAME_ADDRESSES[0]).kind, 'sol-j2000-ecliptic');
  assert.equal(systemOrientation(FRAME_ADDRESSES[1]).kind, 'illustrative');
});

test('pointer routing retains rotate, pan, pinch, pointer-cancel and click semantics', () => {
  const host = new EventTarget() as HTMLElement;
  Object.defineProperty(host, 'ownerDocument', { value: new EventTarget() });
  const calls: string[] = [];
  host.hasPointerCapture = () => false;
  const cleanup = installOrbitGestures(host, {
    begin: () => calls.push('begin'), move: () => calls.push('move'), pick: () => calls.push('pick'),
    cancelPick: () => calls.push('cancel'), rotate: (x, y) => calls.push(`rotate ${x} ${y}`),
    pan: (x, y) => calls.push(`pan ${x} ${y}`), dolly: f => calls.push(`dolly ${f}`),
    interruptFlight: () => calls.push('interrupt')
  });
  const pointer = (type: string, x: number, y: number, button = 0, pointerId = 1, pointerType = 'mouse') =>
    host.dispatchEvent(Object.assign(new Event('pointer' + type), { pointerId, pointerType, button, clientX: x, clientY: y }));
  pointer('down', 0, 0);
  pointer('up', 0, 0);
  assert.deepEqual(calls.splice(0), ['interrupt', 'begin', 'pick']);
  pointer('down', 0, 0);
  pointer('move', 2, 3);
  pointer('cancel', 2, 3);
  assert.deepEqual(calls.splice(0), ['interrupt', 'begin', 'move', 'rotate 2 3', 'cancel']);
  pointer('down', 0, 0, 2);
  pointer('move', 4, 5, 2);
  pointer('cancel', 4, 5, 2);
  assert.ok(calls.splice(0).includes('pan 4 5'));
  pointer('down', 0, 0, 0, 1, 'touch');
  pointer('down', 10, 0, 0, 2, 'touch');
  pointer('move', 20, 0, 0, 2, 'touch');
  pointer('up', 20, 0, 0, 2, 'touch');
  pointer('up', 0, 0, 0, 1, 'touch');
  assert.deepEqual(calls.splice(0), ['interrupt', 'begin', 'cancel', 'dolly 0.5', 'pan 5 0', 'cancel', 'cancel']);
  const wheel = Object.assign(new Event('wheel', { cancelable: true }), { deltaY: 100, deltaMode: 0 });
  assert.equal(host.dispatchEvent(wheel), false);
  assert.deepEqual(calls.splice(0), ['interrupt', `dolly ${1 / .95}`]);
  cleanup();
  pointer('down', 0, 0);
  host.dispatchEvent(new Event('wheel'));
  assert.deepEqual(calls, []);
});

test('orientation reset cancels only spatial flight and leaves the follow and target path intact', () => {
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  // #199: explicit orientation reset also leaves managed overview mode, so a
  // subsequent resize cannot restart an automatic fit over the chosen pose.
  assert.match(scene, /resetOrientation: \(\) => \{\s*cameraFlight = null;\s*overviewManaged = false;\s*orientTo\(standardOrientation, 'reset'\);\s*\}/);
  assert.match(scene, /followSelection && cameraFlight === null && trackedId !== null/);
  assert.match(scene, /camera\.position\.add\(shift\);\s*navigation\.target\.add\(shift\);/);
  assert.match(scene, /systemOrientation\(tree\.address\)/);
  assert.match(scene, /systemFrame\.add\(group\)/);
  assert.match(scene, /cameraQuaternion: camera\.quaternion\.clone\(\)/);
  assert.match(scene, /orientationMotion = null;\s*resumeCameraFlight\(\)/);
  assert.match(scene, /cameraFlight\.elapsedMs = 0;\s*cameraFlight\.fromPosition\.copy\(camera\.position\);\s*cameraFlight\.fromTarget\.copy\(navigation\.target\);/);
  assert.match(scene, /const stopModelWork = \(\) => \{[^}]*gizmo\.dispose\(\);/);
  assert.match(scene, /return \(\) => \{\s*stopModelWork\(\);[\s\S]*?removeOrbitGestures\(\);/);
  const gizmo = readFileSync(new URL('../src/rendering/orientationGizmo.ts', import.meta.url), 'utf8');
  assert.match(gizmo, /window\.clearTimeout\(timeout\);\s*element\.remove\(\)/);
});
