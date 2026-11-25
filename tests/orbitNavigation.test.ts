import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { POLE_EPSILON, dragRadians, orbitDrag, screenRight, screenUp, upSignFor, type NavVec3, type OrbitPose } from '../src/domain/orbitNavigation.ts';
import { referencePlaneNormal, systemOrientation } from '../src/domain/systemOrientation.ts';

const dot = (a: NavVec3, b: NavVec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: NavVec3) => Math.hypot(a.x, a.y, a.z);
const dist = (a: NavVec3, b: NavVec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const finite = (v: NavVec3) => [v.x, v.y, v.z].every(Number.isFinite);
const elevation = (pose: OrbitPose, pole: NavVec3) => Math.asin(dot(pose.offset, pole) / len(pose.offset));

// Poles: scene +Z, an illustrative system and Sol (tilted 60 deg to Galactic north).
const POLES: NavVec3[] = [{ x: 0, y: 0, z: 1 }, referencePlaneNormal(systemOrientation('3932277478106')),
  referencePlaneNormal(systemOrientation('10477373803'))];
const start = (pole: NavVec3): OrbitPose => {
  // 30 deg above the plane along some horizontal direction.
  const seed = Math.abs(pole.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const h = { x: seed.x - dot(seed, pole) * pole.x, y: seed.y - dot(seed, pole) * pole.y, z: seed.z - dot(seed, pole) * pole.z };
  const l = len(h);
  const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
  return { offset: { x: 120 * (c * h.x / l + s * pole.x), y: 120 * (c * h.y / l + s * pole.y), z: 120 * (c * h.z / l + s * pole.z) }, upSign: 1 };
};

test('vertical drags never hit a hard stop: the camera passes continuously over both poles', () => {
  for (const pole of POLES) {
    let pose = start(pole);
    const step = dragRadians(8, 700); // 8 px per event in a 700 px viewport
    let previousUp = screenUp(pose, pole), previousOffset = pose.offset, flips = 0;
    const first = pose.offset;
    // A full 2 pi vertical loop of small pointer moves returns to the start.
    const steps = Math.round(2 * Math.PI / step);
    for (let i = 0; i < steps; i++) {
      const next = orbitDrag(pose, pole, 0, step);
      assert.ok(finite(next.offset), 'finite');
      assert.ok(Math.abs(len(next.offset) - 120) < 1e-9, 'radius preserved');
      // Continuity: position and screen-up both move by about one step.
      assert.ok(dist(next.offset, previousOffset) < 120 * step * 1.01 + 1e-6, 'position continuous at ' + i);
      const up = screenUp(next, pole);
      assert.ok(dist(up, previousUp) < step * 1.01 + 2e-5, 'screen-up continuous at ' + i);
      // No roll: the camera right axis stays perpendicular to the pole.
      assert.ok(Math.abs(dot(screenRight(next, pole), pole)) < 1e-9, 'no roll');
      if (next.upSign !== pose.upSign) flips++;
      previousUp = up; previousOffset = next.offset; pose = next;
    }
    assert.equal(flips, 2, 'crosses the north and the south pole once each');
    assert.ok(dist(pose.offset, first) < 120 * step, 'full loop returns near the start');
    assert.equal(pose.upSign, 1, 'upright again after a full loop');
  }
});

test('drag-down rises toward screen-up and horizontal drags keep their on-screen sense over the pole', () => {
  const pole = POLES[2];
  let pose = start(pole);
  const e0 = elevation(pose, pole);
  pose = orbitDrag(pose, pole, 0, 0.1);
  assert.ok(elevation(pose, pole) > e0, 'drag down raises the camera above the plane (OrbitControls sense)');
  // The scene turns WITH the pointer: dragging right moves a point in front of
  // the target (toward the camera) right on screen - upright AND upside down.
  for (const pitchOver of [0, 1.9]) {
    const p0 = orbitDrag(start(pole), pole, 0, pitchOver);
    if (pitchOver > 0) assert.equal(p0.upSign, -1, 'past the pole');
    const unit = { x: p0.offset.x / 120, y: p0.offset.y / 120, z: p0.offset.z / 120 };
    const marker = { x: unit.x * 30, y: unit.y * 30, z: unit.z * 30 };
    const screenX = (p: OrbitPose) => {
      const rel = { x: marker.x - p.offset.x, y: marker.y - p.offset.y, z: marker.z - p.offset.z };
      const forward = { x: -p.offset.x / 120, y: -p.offset.y / 120, z: -p.offset.z / 120 };
      return dot(rel, screenRight(p, pole)) / dot(rel, forward);
    };
    const before = screenX(p0), after = screenX(orbitDrag(p0, pole, 0.05, 0));
    assert.ok(Math.abs(before) < 1e-9, 'marker starts centred');
    assert.ok(after > 1e-3, `marker moves right with the pointer (pitchOver ${pitchOver}): ${after}`);
  }
});

test('yaw preserves elevation, steps are reversible and huge or degenerate inputs stay finite', () => {
  for (const pole of POLES) {
    const pose = start(pole);
    const yawed = orbitDrag(pose, pole, 1.234, 0);
    assert.ok(Math.abs(elevation(yawed, pole) - elevation(pose, pole)) < 1e-12);
    // Reversible: right then left, down then up (including across the pole).
    const back = orbitDrag(orbitDrag(pose, pole, 0.7, 0), pole, -0.7, 0);
    assert.ok(dist(back.offset, pose.offset) < 1e-9);
    const over = orbitDrag(pose, pole, 0, 1.6);
    assert.equal(over.upSign, -1);
    const returned = orbitDrag(over, pole, 0, -1.6);
    assert.ok(dist(returned.offset, pose.offset) < 1e-9 && returned.upSign === 1, 'reverses over the pole');
    // Never lands exactly on the pole.
    for (let k = 0; k < 2000; k++) {
      const p = orbitDrag(pose, pole, 0, Math.PI / 3 + (k - 1000) * 1e-8);
      assert.ok(Math.abs(Math.abs(elevation(p, pole)) - Math.PI / 2) >= POLE_EPSILON * 0.999);
      assert.ok(finite(screenUp(p, pole)) && finite(screenRight(p, pole)));
    }
    for (const big of [50, -73.2, 1e4]) assert.ok(finite(orbitDrag(pose, pole, big, big).offset));
    assert.deepEqual(orbitDrag(pose, pole, Number.NaN, 0), pose);
    assert.deepEqual(orbitDrag({ offset: { x: 0, y: 0, z: 0 }, upSign: 1 }, pole, 0.1, 0.1).offset, { x: 0, y: 0, z: 0 });
  }
  assert.equal(upSignFor({ x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 1 }), -1);
  assert.equal(upSignFor({ x: 0, y: 1, z: 0.01 }, { x: 0, y: 0, z: 1 }), 1);
  assert.ok(Math.abs(dragRadians(700, 700) - 2 * Math.PI) < 1e-12);
  assert.equal(dragRadians(10, 0), 0);
});

test('the orrery drives rotation through orbitNavigation around the system pole, keeping pan/zoom/flight', () => {
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  // OrbitControls keeps pan (right drag) and zoom (wheel) but no longer
  // rotates around its fixed +Y axis.
  assert.match(scene, /controls\.enableRotate = false/);
  assert.match(scene, /controls\.screenSpacePanning = true/);
  assert.match(scene, /orbitDrag\(/);
  assert.match(scene, /camera\.up\.copy\(/);
  // Pointer input still cancels flights immediately; wheel too.
  assert.match(scene, /cameraFlight = null; \/\/ Pointer input always takes over/);
  assert.match(scene, /addEventListener\('wheel', cancelFlightOnWheel/);
  // The local hierarchy hangs under ONE display-orientation group; the sky does not.
  assert.match(scene, /systemOrientation\(tree\.address\)/);
  assert.match(scene, /systemFrame\.add\(group\)/);
  assert.doesNotMatch(scene, /scene\.add\(group\)|scene\.add\(path\)/);
  // The upSign survives live-Scan rebuilds of the same system.
  assert.match(scene, /cameraUpSign/);
});
