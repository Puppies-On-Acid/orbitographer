import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { orbitalPlaneNormal } from '../src/domain/beltOrientation.ts';
import { sceneSpinFrame, setSceneSpin, sceneRingQuaternion } from '../src/rendering/bodySpin.ts';

const epoch = Date.UTC(2014, 11, 16);
const north = new THREE.Vector3(0, 1, 0);
const east = new THREE.Vector3(1, 0, 0);
const z = new THREE.Vector3(0, 0, 1);
const nearly = (actual: number, expected: number, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
const sameVector = (actual: THREE.Vector3, expected: THREE.Vector3) =>
  assert.ok(actual.distanceTo(expected) < 1e-9, `${actual.toArray()} != ${expected.toArray()}`);

test('scene XY orbital plane rotates the Three sphere north pole from +Y to +Z', () => {
  const scan = { RotationPeriod: 120 };
  const frame = sceneSpinFrame(scan);
  const target = new THREE.Quaternion();
  setSceneSpin(target, frame, scan, epoch);
  sameVector(north.clone().applyQuaternion(target), z);
  setSceneSpin(target, frame, scan, epoch + 30000);
  sameVector(north.clone().applyQuaternion(target), z);
  assert.ok(east.clone().applyQuaternion(target).distanceTo(
    east.clone().applyQuaternion(frame.axis)) > 1);
});

test('inclined orbit and journal axial tilt preserve a fixed pole at every phase', () => {
  const scan = { OrbitalInclination: 35, AscendingNode: -120,
    AxialTilt: Math.PI / 9, RotationPeriod: 400 };
  const frame = sceneSpinFrame(scan);
  const normal = orbitalPlaneNormal(35, -120);
  const orbitalNorth = new THREE.Vector3(normal.x, normal.y, normal.z);
  const pole = north.clone().applyQuaternion(frame.axis);
  nearly(pole.dot(orbitalNorth), Math.cos(scan.AxialTilt));
  const q0 = setSceneSpin(new THREE.Quaternion(), frame, scan, epoch);
  const q1 = setSceneSpin(new THREE.Quaternion(), frame, scan, epoch + 100000);
  sameVector(north.clone().applyQuaternion(q0), pole);
  sameVector(north.clone().applyQuaternion(q1), pole);
  assert.ok(east.clone().applyQuaternion(q0).distanceTo(east.clone().applyQuaternion(q1)) > 1);
  assert.deepEqual(scan, { OrbitalInclination: 35, AscendingNode: -120,
    AxialTilt: Math.PI / 9, RotationPeriod: 400 });
});

test('signed periods rotate in opposite directions; absent spin remains stationary', () => {
  const frame = sceneSpinFrame({});
  const f = setSceneSpin(new THREE.Quaternion(), frame, { RotationPeriod: 120 }, epoch + 30000);
  const r = setSceneSpin(new THREE.Quaternion(), frame, { RotationPeriod: -120 }, epoch + 30000);
  nearly(east.clone().applyQuaternion(f).dot(east.clone().applyQuaternion(r)), -1);
  const absent = new THREE.Quaternion();
  setSceneSpin(absent, frame, {}, epoch);
  const initial = absent.clone();
  setSceneSpin(absent, frame, {}, epoch + 123456789);
  // angleTo() can report an epsilon-sized angle for identical floating-point
  // quaternions; here the stronger contract is exact, time-independent pose.
  assert.deepEqual(absent.toArray(), initial.toArray());
  sameVector(north.clone().applyQuaternion(absent), z);
});

test('ring equator normal matches host pole even with inclination, tilt and spin', () => {
  const scan = { OrbitalInclination: 52, AscendingNode: 61,
    AxialTilt: 0.33, RotationPeriod: 360 };
  const frame = sceneSpinFrame(scan);
  const ringNormal = z.clone().applyQuaternion(sceneRingQuaternion(frame));
  for (const delta of [0, 90000, 270000]) {
    const surface = setSceneSpin(new THREE.Quaternion(), frame, scan, epoch + delta);
    sameVector(ringNormal, north.clone().applyQuaternion(surface));
  }
  const missingNode = sceneSpinFrame({ OrbitalInclination: 40 });
  sameVector(north.clone().applyQuaternion(missingNode.orbital), z);
});
