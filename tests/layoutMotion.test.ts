import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LAYOUT_EASE_MS, motionEase, blendPoint, blendHierarchyPositions,
  blendPathVertices, scaleContextChanged, cameraFlightDuration, cameraFlightPose, previousCameraFlightDuration, CAMERA_FLIGHT_MAX_MS,
  hasNewPositionedBody, overviewCameraDistance, scanOverviewFlightDuration
} from '../src/domain/layoutMotion.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import type { SystemDisplayScaleContext } from '../src/domain/visualScaleV2.ts';

test('350–500 ms bounded easing has stationary endpoints, no overshoot and a midpoint', () => {
  assert.ok(LAYOUT_EASE_MS >= 350 && LAYOUT_EASE_MS <= 500);
  assert.equal(motionEase(-10, LAYOUT_EASE_MS), 0);
  assert.equal(motionEase(0, LAYOUT_EASE_MS), 0);
  assert.equal(motionEase(LAYOUT_EASE_MS / 2, LAYOUT_EASE_MS), 0.5);
  assert.equal(motionEase(LAYOUT_EASE_MS, LAYOUT_EASE_MS), 1);
  assert.equal(motionEase(LAYOUT_EASE_MS * 2, LAYOUT_EASE_MS), 1);
  const samples = Array.from({ length: 30 }, (_, i) => motionEase(
    i / 29 * LAYOUT_EASE_MS, LAYOUT_EASE_MS
  ));
  assert.ok(samples.every((p, i) => p >= 0 && p <= 1 && (!i || p >= samples[i - 1])));
});

test('body coordinates and orbit vertices share exact same interpolation fraction', () => {
  const previous = { x: 2, y: -4, z: 1 };
  const next = { x: 18, y: 6, z: -7 };
  const out = new Float32Array(3);
  const a = new Float32Array([previous.x, previous.y, previous.z]);
  const b = new Float32Array([next.x, next.y, next.z]);
  for (const fraction of [0, .2, .5, .8, 1]) {
    const moved = blendPoint(previous, next, fraction);
    blendPathVertices(a, b, fraction, out);
    assert.ok(Math.abs(moved.x - out[0]) < 1e-6);
    assert.ok(Math.abs(moved.y - out[1]) < 1e-6);
    assert.ok(Math.abs(moved.z - out[2]) < 1e-6);
  }
  assert.deepEqual(blendPoint(null, next, .5), next);
  assert.throws(() => blendPathVertices(a, b, .5, new Float32Array(6)), RangeError);
});

test('no layout easing on unchanged family contexts even if refreshed snapshots differ', () => {
  const family = Object.freeze({
    hostId: 0, minimumMetres: 1, maximumMetres: 4, innerScene: 8,
    outerScene: 22, softness: 1, quality: 'observed' as const
  });
  const original: SystemDisplayScaleContext = { families: new Map([[0, family]]) };
  const copied: SystemDisplayScaleContext = { families: new Map([[0, { ...family }]]) };
  assert.equal(scaleContextChanged(original, copied), false);
  assert.equal(scaleContextChanged(original, { families: new Map([[0, {
    ...family, outerScene: 28
  }]]) }), true);
  assert.equal(scaleContextChanged(original, { families: new Map() }), true);
});

test('camera flies from an arbitrary view instead of teleporting, and can retarget', () => {
  const camera = { x: 250, y: 70, z: -80 };
  const target = { x: 30, y: 0, z: 10 };
  const body = { x: -90, y: 4, z: 25 };
  const approach = { x: 1, y: 0, z: 0 };
  const beginning = cameraFlightPose(camera, target, body, approach, 9, 0);
  assert.deepEqual(beginning.position, camera);
  assert.deepEqual(beginning.target, target);
  const middle = cameraFlightPose(camera, target, body, approach, 9, .5);
  assert.ok(middle.position.x < camera.x && middle.position.x > body.x + 9);
  const end = cameraFlightPose(camera, target, body, approach, 9, 1);
  assert.deepEqual(end.position, { x: -81, y: 4, z: 25 });
  assert.deepEqual(end.target, body);
  // A new click mid-flight starts from the displayed pose and stays continuous.
  const retarget = cameraFlightPose(middle.position, middle.target,
    { x: 450, y: -20, z: 12 }, approach, 9, 0);
  assert.deepEqual(retarget.position, middle.position);
  assert.deepEqual(retarget.target, middle.target);
  assert.ok(cameraFlightDuration(0) >= 1900);
  assert.ok(cameraFlightDuration(100_000) <= 4200);
  assert.ok(cameraFlightDuration(300) > cameraFlightDuration(30));
  assert.ok(cameraFlightDuration(30) > 855 + 168 * Math.log1p(30 / 12));
});

test('new moon stays attached to easing parent rather than teleporting to its final center', () => {
  const tree = buildHierarchy({
    name: 'Synthetic scan update', address: '18446744073709551610',
    bodies: [
      { id: 0, name: 'star', kind: 'Star', scan: {} },
      { id: 1, name: 'planet', kind: 'Planet',
        scan: { Parents: [{ Star: 0 }] } },
      { id: 2, name: 'new moon', kind: 'Planet',
        scan: { Parents: [{ Planet: 1 }] } }
    ]
  });
  const previous = new Map([[0, { x: 0, y: 0, z: 0 }],
    [1, { x: 10, y: 0, z: 0 }]]);
  const next = new Map([[0, { x: 0, y: 0, z: 0 }],
    [1, { x: 30, y: 0, z: 0 }],
    [2, { x: 33, y: 2, z: 0 }]]);
  const middle = blendHierarchyPositions(tree, previous, next, .5);
  assert.deepEqual(middle.get(1), { x: 20, y: 0, z: 0 });
  assert.deepEqual(middle.get(2), { x: 23, y: 2, z: 0 });
  assert.deepEqual(blendHierarchyPositions(tree, previous, next, 0).get(2),
    { x: 13, y: 2, z: 0 });
  assert.deepEqual(blendHierarchyPositions(tree, previous, next, 1).get(2),
    { x: 33, y: 2, z: 0 });
});

test('unknown new orbital location remains unknown throughout the transition', () => {
  const tree = buildHierarchy({
    name: 'Sparse', address: '1', bodies: [
      { id: 0, name: 'star', kind: 'Star', scan: {} },
      { id: 1, name: 'unresolved', kind: 'Planet',
        scan: { Parents: [{ Star: 0 }] } }
    ]
  });
  const previous = new Map([[0, { x: 0, y: 0, z: 0 }]]);
  const next = new Map([[0, { x: 0, y: 0, z: 0 }],
    [1, null]]);
  assert.equal(blendHierarchyPositions(tree, previous, next, .5).get(1), null);
});

test('camera does not cross its look-at point when traveling from the opposite side', () => {
  const center = { x: 0, y: 0, z: 0 };
  const camera = { x: 10, y: 0, z: 0 };
  const opposite = { x: -1, y: 0, z: 0 };
  for (let i = 0; i <= 20; i++) {
    const frame = cameraFlightPose(camera, center, center, opposite, 10, i / 20);
    const gap = Math.hypot(
      frame.position.x - frame.target.x,
      frame.position.y - frame.target.y,
      frame.position.z - frame.target.z
    );
    assert.ok(Math.abs(gap - 10) < 1e-9, 'camera must keep a nonzero stand-off');
  }
});

test('geometric dolly handles many orders of magnitude in REAL body-size mode', () => {
  const camera = { x: 0, y: 0, z: 1000 };
  const origin = { x: 0, y: 0, z: 0 };
  const toward = { x: 0, y: 0, z: 1 };
  const endDistance = 0.00001;
  const halfway = cameraFlightPose(camera, origin, origin, toward, endDistance, 0.5);
  const radius = Math.hypot(halfway.position.x, halfway.position.y, halfway.position.z);
  assert.ok(Math.abs(radius - Math.sqrt(1000 * endDistance)) < 1e-10);
});

test('overview refit triggers on newly scanned positioned bodies, not repeat journal polls', () => {
  const first = buildHierarchy({ name: 'Example', address: '18446744073709551610',
    bodies: [
      { id: 0, name: 'Example', kind: 'Star', scan: {} },
      { id: 1, name: 'Example 1', kind: 'Planet',
        scan: { Parents: [{ Star: 0 }] } }
    ] });
  const repeated = buildHierarchy({ name: 'Example', address: '18446744073709551610',
    bodies: [
      { id: 0, name: 'Example', kind: 'Star', scan: {} },
      { id: 1, name: 'Example 1', kind: 'Planet',
        scan: { Parents: [{ Star: 0 }], WasMapped: true } }
    ] });
  const expanded = buildHierarchy({ name: 'Example', address: '18446744073709551610',
    bodies: [
      { id: 0, name: 'Example', kind: 'Star', scan: {} },
      { id: 1, name: 'Example 1', kind: 'Planet',
        scan: { Parents: [{ Star: 0 }] } },
      { id: 2, name: 'Example 2', kind: 'Planet',
        scan: { Parents: [{ Star: 0 }] } }
    ] });
  const before = new Map([[0, { x: 0, y: 0, z: 0 }],
    [1, { x: 10, y: 0, z: 0 }]]);
  const after = new Map([...before, [2, { x: 200, y: 0, z: 0 }]] as
    [number, {x:number;y:number;z:number}][]);
  assert.equal(hasNewPositionedBody(first, repeated, before), false);
  assert.equal(hasNewPositionedBody(first, expanded, after), true);
  assert.equal(hasNewPositionedBody(first, expanded,
    new Map([...before, [2, null]] as [number, {x:number;y:number;z:number}|null][])), false);
});

test('overview camera range is wider for a narrow viewport and never clips a spherical envelope', () => {
  const fov = 48;
  const reach = 60;
  const wide = overviewCameraDistance(reach, fov, 2);
  const narrow = overviewCameraDistance(reach, fov, .65);
  assert.ok(narrow > wide);
  const projected = reach / wide / Math.tan(fov * Math.PI / 360);
  assert.ok(projected < 1);
  const projectedHoriz = reach / narrow / Math.tan(fov * Math.PI / 360) / .65;
  assert.ok(projectedHoriz < 1);
  assert.ok(overviewCameraDistance(0, fov, 0) >= 35);
});

test('v0.5.6 selected-body flights move about 50% slower; scan overview unchanged', () => {
  const originalDuration = (travel: number) => Number.isFinite(travel)
    ? Math.min(1620, Math.max(850,
      855 + 168 * Math.log1p(Math.max(0, travel) / 12)))
    : 1250;
  for (const travel of [0, 4, 25, 150, 500, 100_000, Number.NaN]) {
    const before = originalDuration(travel);
    assert.ok(Math.abs(previousCameraFlightDuration(travel) - before * 1.5) < 1e-9,
      'the v0.3.6 reference curve is preserved');
    assert.equal(scanOverviewFlightDuration(travel),
      Math.min(1350, Math.max(900, before)),
      'already-approved new-scan overview speed must not change');
  }
  // Ordinary flights (tens to a few hundred scene units): about double v0.3.6.
  for (const travel of [15, 25, 60, 150, 280]) {
    const ratio = cameraFlightDuration(travel) / previousCameraFlightDuration(travel);
    assert.ok(ratio > 1.9 && ratio <= 2 + 1e-9, 'travel ' + travel + ' ratio ' + ratio);
  }
  // Ends: near-in-place re-targets are relieved, very long flights capped.
  assert.ok(Math.abs(cameraFlightDuration(0) - 1923.75) < 1e-9);
  assert.equal(cameraFlightDuration(100_000), CAMERA_FLIGHT_MAX_MS);
  assert.equal(cameraFlightDuration(Number.NaN), 3750);
  // Still monotone in travel distance (no faster flight for a longer trip).
  let previous = 0;
  for (let travel = 0; travel <= 2000; travel += 0.5) {
    const duration = cameraFlightDuration(travel);
    assert.ok(duration >= previous - 1e-9, 'monotone at ' + travel);
    previous = duration;
  }
});
