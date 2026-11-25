import test from 'node:test';
import assert from 'node:assert/strict';
import { beltPlaneDescription, beltPlaneForHost, orbitalPlaneNormal } from '../src/domain/beltOrientation.ts';
import { offsetAtE } from '../src/domain/kepler.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { DEMO_SYSTEM } from '../src/domain/demo.ts';
import type { BodyRecord, Vector3 } from '../src/domain/types.ts';

const EPSILON = 1e-10;

function close(actual: number, expected: number, message = '') {
  assert.ok(Math.abs(actual - expected) < EPSILON,
    message + ': expected ' + expected + ', got ' + actual);
}
function dot(a: Vector3, b: Vector3) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
function normalized(a: Vector3): Vector3 {
  const length = Math.hypot(a.x, a.y, a.z);
  return { x: a.x / length, y: a.y / length, z: a.z / length };
}
function cross(a: Vector3, b: Vector3): Vector3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x
  };
}
function planet(id: number, starId: number, inclination: number | null,
  ascendingNode: number | null): BodyRecord {
  return {
    id, name: 'Test ' + id, kind: 'Planet',
    scan: {
      Parents: [{ Star: starId }],
      ...(inclination !== null ? { OrbitalInclination: inclination } : {}),
      ...(ascendingNode !== null ? { AscendingNode: ascendingNode } : {})
    }
  };
}

test('belt orbital normal uses the same world frame as existing Keplerian paths', () => {
  const flat = orbitalPlaneNormal(0, 157);
  close(flat.x, 0);
  close(flat.y, 0);
  close(flat.z, 1);

  const polar = orbitalPlaneNormal(90, 0);
  close(polar.x, 0);
  close(polar.y, -1);
  close(polar.z, 0);
  // Reversed ascending-node sign must also affect the belt plane normal.
  const nodal = orbitalPlaneNormal(90, 90);
  close(nodal.x, -1);
  close(nodal.y, 0);
  close(nodal.z, 0);

  const geometry = {
    semiMajorAxis: 1e9, eccentricity: 0.35,
    inclinationDeg: 31, ascendingNodeDeg: 47, periapsisDeg: 65
  };
  const first = offsetAtE(geometry, 0);
  const second = offsetAtE(geometry, Math.PI / 2);
  const pathNormal = normalized(cross(first, second));
  const expected = orbitalPlaneNormal(geometry.inclinationDeg, geometry.ascendingNodeDeg);
  close(dot(pathNormal, expected), 1, 'placeholder normal must match path normal');
  close(dot(expected, normalized(first)), 0, 'plane normal orthogonal to path point 1');
  close(dot(expected, normalized(second)), 0, 'plane normal orthogonal to path point 2');
});

test('each stellar belt derives its plane from direct planets of the SAME host only', () => {
  const tree = buildHierarchy(DEMO_SYSTEM);
  const plane = beltPlaneForHost(tree, 2);
  assert.equal(plane.basis, 'planetary-mean');
  assert.equal(plane.planetCount, 2);
  const b1 = tree.nodes.get(9)!;
  const b2 = tree.nodes.get(10)!;
  assert.equal(b1.parentId, 2);
  assert.equal(b2.parentId, 2);
  // Demo orbit(a, period, e, inc, peri, node, ...): 14/19 are the
  // periapsis arguments, NOT the 58/67 degree ascending nodes.
  assert.equal(b1.scan.AscendingNode, 58);
  assert.equal(b2.scan.AscendingNode, 67);
  const a = orbitalPlaneNormal(
    b1.scan.OrbitalInclination as number, b1.scan.AscendingNode as number);
  const b = orbitalPlaneNormal(
    b2.scan.OrbitalInclination as number, b2.scan.AscendingNode as number);
  const expected = normalized({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
  close(dot(plane.normal, expected), 1, 'mean must use ascending nodes, not periapsis');
  assert.ok(dot(plane.normal, { x: 0, y: 0, z: 1 }) > 0.8);
  assert.match(beltPlaneDescription(plane), /Estimated from 2 planet orbits/);

  const otherStar = beltPlaneForHost(tree, 1);
  assert.equal(otherStar.basis, 'planetary-mean');
  assert.equal(otherStar.planetCount, 4);
  assert.notDeepEqual(otherStar.normal, plane.normal);
});

test('circular averaging handles ascending-node wraparound and partial Scan fields', () => {
  const tree = buildHierarchy({
    address: '77', name: 'Wraparound',
    bodies: [
      { id: 0, name: 'Host', kind: 'Star', scan: { StarType: 'G' } },
      planet(1, 0, 20, 359),
      planet(2, 0, 20, 1),
      planet(3, 0, 40, null), // missing node must not be interpreted as zero
      { id: 4, name: 'Moon', kind: 'Planet',
        scan: { Parents: [{ Planet: 1 }, { Star: 0 }],
          OrbitalInclination: 90, AscendingNode: 90 } }
    ]
  });
  const inferred = beltPlaneForHost(tree, 0);
  assert.equal(inferred.basis, 'planetary-mean');
  assert.equal(inferred.planetCount, 2);
  const expected = orbitalPlaneNormal(20, 0);
  const alignment = Math.max(-1, Math.min(1, dot(inferred.normal, expected)));
  // The mean of two 20-degree planes at nodes 359/1 degrees is *close*
  // to the plane at node zero, not algebraically identical: averaging
  // unit normals changes the mean inclination slightly.
  assert.ok(Math.acos(alignment) < 0.01 * Math.PI / 180,
    'wrapped ascending nodes should agree within 0.01 degree');
  close(inferred.normal.x, 0, 'symmetric nodes cancel the x component');
  close(Math.hypot(inferred.normal.x, inferred.normal.y, inferred.normal.z), 1);
});

test('retrograde and prograde orbits in the same geometric plane do not cancel', () => {
  const tree = buildHierarchy({
    address: '88', name: 'Mixed sense',
    bodies: [
      { id: 0, name: 'Host', kind: 'Star', scan: { StarType: 'K' } },
      planet(1, 0, 0, 0),
      planet(2, 0, 180, 0)
    ]
  });
  const inferred = beltPlaneForHost(tree, 0);
  assert.equal(inferred.basis, 'planetary-mean');
  assert.equal(inferred.planetCount, 2);
  close(Math.abs(inferred.normal.z), 1);
  close(Math.hypot(inferred.normal.x, inferred.normal.y), 0);
});

test('missing planetary orientation uses host plane then honest reference fallback', () => {
  const tree = buildHierarchy({
    address: '89', name: 'Partially scanned',
    bodies: [
      { id: 0, name: 'Barycentre', kind: 'Barycentre', scan: {} },
      { id: 1, name: 'Host', kind: 'Star',
        scan: { Parents: [{ Null: 0 }], StarType: 'M',
          OrbitalInclination: 12, AscendingNode: 23 } },
      planet(2, 1, 80, null), // only one of two required angular elements
      { id: 3, name: 'Other host', kind: 'Star', scan: { StarType: 'G' } }
    ]
  });
  const hostPlane = beltPlaneForHost(tree, 1);
  assert.equal(hostPlane.basis, 'host-orbit');
  assert.equal(hostPlane.planetCount, 0);
  close(dot(hostPlane.normal, orbitalPlaneNormal(12, 23)), 1);

  const fallback = beltPlaneForHost(tree, 3);
  assert.equal(fallback.basis, 'reference-plane');
  assert.deepEqual(fallback.normal, { x: 0, y: 0, z: 1 });
  assert.match(beltPlaneDescription(fallback), /no usable orbital orientation/);
  assert.deepEqual(beltPlaneForHost(tree, 999).normal, { x: 0, y: 0, z: 1 });
});

test('explicit belt angles, if ever reported, outrank neighboring planets', () => {
  const tree = buildHierarchy(DEMO_SYSTEM);
  const band = { Name: 'Asterion Reach B A Belt',
    OrbitalInclination: 45, AscendingNode: 70 };
  const plane = beltPlaneForHost(tree, 2, band);
  assert.equal(plane.basis, 'journal');
  assert.equal(plane.planetCount, 0);
  close(dot(plane.normal, orbitalPlaneNormal(45, 70)), 1);
  assert.match(beltPlaneDescription(plane), /Direct orbital angles/);
});
