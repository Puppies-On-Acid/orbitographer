import * as THREE from 'three';
import { orbitalPlaneNormal } from '../domain/beltOrientation.ts';
import { spinAt } from '../domain/spin.ts';
import { numberField } from '../domain/types.ts';
import type { RawScan } from '../domain/types.ts';

// SphereGeometry's texture north is local +Y; Kepler orbits live in XY,
// with +Z as their reference normal. These are different coordinate frames.
const BODY_NORTH = new THREE.Vector3(0, 1, 0);
const LOCAL_TILT_AXIS = new THREE.Vector3(0, 0, 1);
const RING_TO_EQUATOR = new THREE.Quaternion()
  .setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);

export interface SceneSpinFrame {
  orbital: THREE.Quaternion;
  axis: THREE.Quaternion;
}

/** A static, scan-grounded spin frame. Inclination/node determine the orbital
 * normal; axial tilt is measured in radians from that normal. The journal
 * lacks the pole's azimuth, so the tilt direction is a fixed illustration,
 * never derived from the current direction to the parent star.
 * Missing orbital angles use the XY reference plane, not invented elements. */
export function sceneSpinFrame(scan: RawScan): SceneSpinFrame {
  const inclination = numberField(scan, 'OrbitalInclination');
  const ascendingNode = numberField(scan, 'AscendingNode');
  const normal = inclination !== null && ascendingNode !== null
    ? orbitalPlaneNormal(inclination, ascendingNode)
    : { x: 0, y: 0, z: 1 };
  const orbital = new THREE.Quaternion().setFromUnitVectors(
    BODY_NORTH, new THREE.Vector3(normal.x, normal.y, normal.z));
  const tilt = numberField(scan, 'AxialTilt') ?? 0;
  const axis = orbital.clone().multiply(
    new THREE.Quaternion().setFromAxisAngle(LOCAL_TILT_AXIS, tilt));
  return { orbital, axis };
}

/** Spin around the tilted BODY pole using the same UTC phase as the inspector.
 * The target is reused each frame; unknown RotationPeriod has zero motion. */
export function setSceneSpin(target: THREE.Quaternion, frame: SceneSpinFrame,
  scan: RawScan, simulatedUtcMs: number): THREE.Quaternion {
  const angle = spinAt(scan, simulatedUtcMs).angleRad;
  return target.setFromAxisAngle(BODY_NORTH, angle).premultiply(frame.axis);
}

/** Rotation from the orrery/physical frame into the 3D inspector's world
 * frame. The inspector draws the body as Rz(tilt) * Ry(spin) about the
 * origin while the orrery uses orbital * Rz(tilt) * Ry(spin), so the two
 * differ by exactly `orbital`: spin phase and tilt cancel. Applying this to
 * each physical light direction lights the SAME surface points in both views
 * at the same UTC (verified in tests/physicalLighting.test.ts). */
export function inspectorFromScene(frame: SceneSpinFrame): THREE.Quaternion {
  return frame.orbital.clone().invert();
}

/** A Three RingGeometry starts with +Z normal; its final normal must be the
 * same fixed spin axis as its host, independent of the surface spin phase. */
export function sceneRingQuaternion(frame: SceneSpinFrame): THREE.Quaternion {
  return frame.axis.clone().multiply(RING_TO_EQUATOR);
}
