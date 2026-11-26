import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BELT_SIZES, beltParticles, beltSystemModel } from '../src/domain/asteroidBelts.ts';
import { BELT_SPRITE, beltClearance, beltDisplayMapping, beltSpriteRadius } from '../src/domain/asteroidBeltPlaceholder.ts';
import type { BeltDisplayMapping } from '../src/domain/asteroidBeltPlaceholder.ts';
import { bodyRadiusInScene, metresPerLinearUnit } from '../src/domain/displayScale.ts';
import type { BodySizeMode, DistanceMode } from '../src/domain/displayScale.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { overviewCameraDistance } from '../src/domain/layoutMotion.ts';
import { buildSystemDisplayScaleContext, mapParentOffset } from '../src/domain/visualScaleV2.ts';
import type { RawScan, SystemSnapshot } from '../src/domain/types.ts';
import { BELT_SPRITE_PX, BELT_VERTEX_SHADER, beltSpritePixels, createBeltBoundsGeometry, createBeltView } from '../src/rendering/asteroidBeltView.ts';

/**
 * Regression (owner report 2026-11-19, REAL distance / REAL size): a wide,
 * distant outer belt drew enormous asteroid sprites while the inner belt's
 * were small, because the sprite radius was 0.0006 x the belt's OWN
 * displayed outer radius. SYNTHETIC fixture shaped like the reported real
 * system (rounded values; not a journal observation): a K star with a narrow
 * inner metal-rich belt (1.05e9-2.35e9 m) and a very wide outer metallic belt
 * (4.66e9-2.985e11 m, Ro/Ri = 64).
 */
const AU = 149_597_870_700, EPOCH = '2026-11-19T00:00:00Z';
const orbit = (axis: number): RawScan => ({ Parents: [{ Star: 1 }], SemiMajorAxis: axis, OrbitalPeriod: 3e7, Eccentricity: 0.02,
  OrbitalInclination: 1, AscendingNode: 20, Periapsis: 0, MeanAnomaly: 0, timestamp: EPOCH });
const SYSTEM: SystemSnapshot = { address: '9007199254799901', name: 'Scale Test · SYNTHETIC', bodies: [
  { id: 1, name: 'Scale Test A', kind: 'Star', scan: { StarType: 'K', Radius: 6.09e8, SurfaceTemperature: 4500, StellarMass: 0.92, Rings: [
    { Name: 'Scale Test A A Belt', RingClass: 'eRingClass_MetalRich', InnerRad: 1.05e9, OuterRad: 2.35e9, MassMT: 1.38e14 },
    { Name: 'Scale Test A B Belt', RingClass: 'eRingClass_Metalic', InnerRad: 4.66e9, OuterRad: 2.985e11, MassMT: 8.04e14 }] } },
  { id: 2, name: 'Scale Test A 1', kind: 'Planet', scan: { PlanetClass: 'Rocky body', Radius: 2e6, ...orbit(3.2e9) } },
  { id: 3, name: 'Scale Test A 2', kind: 'Planet', scan: { PlanetClass: 'Class I gas giant', Radius: 6e7, ...orbit(2.6 * AU) } },
  { id: 4, name: 'Scale Test A 3', kind: 'Planet', scan: { PlanetClass: 'Icy body', Radius: 3e6, ...orbit(8 * AU) } }
] };
const tree = buildHierarchy(SYSTEM);
const host = tree.nodes.get(1)!;
const model = beltSystemModel(host.scan, 'Star', SYSTEM.address, 1)!;
const [narrowInner, wideOuter] = model.belts;
const mpu = metresPerLinearUnit(tree);
const ctx = buildSystemDisplayScaleContext(tree);
const MODES: [DistanceMode, BodySizeMode][] = [['logarithmic', 'exaggerated'], ['logarithmic', 'real'], ['linear', 'exaggerated'], ['linear', 'real']];
const label = ([d, s]: [DistanceMode, BodySizeMode]) => (d === 'logarithmic' ? 'LOG' : 'REAL') + '/' + (s === 'exaggerated' ? 'EXAG' : 'REAL');

function mappings(distanceMode: DistanceMode, sizeMode: BodySizeMode): BeltDisplayMapping[] {
  const family = (m: number) => mapParentOffset(1, { x: m, y: 0, z: 0 }, ctx).x;
  const hostDisplay = bodyRadiusInScene(host.scan.Radius as number, 'Star', sizeMode, mpu) ?? 0;
  const first = Math.min(...host.children.map(id => tree.nodes.get(id)!.orbit.geometry!).map(g => family(g.semiMajorAxis * (1 - g.eccentricity))));
  const clearance = distanceMode === 'logarithmic' && sizeMode === 'exaggerated' ? beltClearance(hostDisplay, model.belts.map(b => family(b.innerM)), first) : null;
  return model.belts.map(b => beltDisplayMapping(b.innerM, b.outerM, { hostKind: 'Star', distanceMode, sizeMode, hostDisplayRadius: hostDisplay,
    metresPerUnit: mpu, hostRadiusM: host.scan.Radius as number, familyRadius: family, clearance })!);
}
const VIEWPORT = 1000, RATIO = 1;
function camera(distance: number, elevationDeg = 30, target = new THREE.Vector3()) {
  const c = new THREE.PerspectiveCamera(48, 16 / 9, 1e-6, 1e9);
  const e = elevationDeg * Math.PI / 180;
  c.position.set(target.x + distance * Math.cos(e), target.y, target.z + distance * Math.sin(e));
  c.lookAt(target); c.updateMatrixWorld(); c.updateProjectionMatrix();
  return c;
}
/** Device-pixel sprite sizes of size class s at sampled positions of one belt. */
function belt(mapping: BeltDisplayMapping, cam: THREE.PerspectiveCamera, spriteRadius: number, sizeClass: number) {
  const out: { depth: number; px: number; drawnPx: number; alpha: number }[] = [];
  for (const q of [0, 0.5, 1]) for (let k = 0; k < 8; k++) {
    const r = Math.sqrt(mapping.inner ** 2 + q * (mapping.outer ** 2 - mapping.inner ** 2)), a = k * Math.PI / 4;
    const p = new THREE.Vector3(r * Math.cos(a), r * Math.sin(a), 0).applyMatrix4(cam.matrixWorldInverse);
    if (p.z >= 0) continue; // behind the camera
    out.push({ depth: -p.z, ...beltSpritePixels(spriteRadius, sizeClass, -p.z, cam.projectionMatrix.elements[5], VIEWPORT, RATIO) });
  }
  return out;
}
const OLD_SCALE = 0.0006; // pre-fix radius per class x the belt's displayed outer radius

test('sprite radius depends only on the SIZE mode: identical for narrow/wide and inner/outer belts', () => {
  assert.equal(beltSpriteRadius('exaggerated', mpu), BELT_SPRITE.exaggeratedUnits);
  assert.equal(beltSpriteRadius('real', mpu), BELT_SPRITE.realMetres / mpu);
  assert.equal(beltSpriteRadius('real', 0), 0);
  for (const mode of MODES) {
    const [a, b] = mappings(...mode);
    const viewA = createBeltView(narrowInner, beltParticles(narrowInner), 1024, createBeltBoundsGeometry(), { x: 0, y: 0, z: 1 });
    const viewB = createBeltView(wideOuter, beltParticles(wideOuter), 1024, createBeltBoundsGeometry(), { x: 0, y: 0, z: 1 });
    viewA.setDisplay(a, beltSpriteRadius(mode[1], mpu));
    viewB.setDisplay(b, beltSpriteRadius(mode[1], mpu));
    const scale = (v: typeof viewA) => (v.points.material as THREE.ShaderMaterial).uniforms.beltSpriteScale.value;
    assert.equal(scale(viewA), scale(viewB), label(mode));
    // The pre-fix rule would have differed by the ratio of displayed outer radii.
    assert.ok(b.outer / a.outer > 4, label(mode) + ' fixture belts differ greatly in displayed radius');
    viewA.dispose(); viewB.dispose();
  }
  // Largest EXAG class stays below the smallest exaggerated planet radius.
  assert.ok(BELT_SPRITE.exaggeratedUnits * BELT_SIZES.sMax < 0.12);
  assert.ok(BELT_VERTEX_SHADER.includes('float worldRadius = beltSpriteScale * look.x * ( 1.0 + 0.35 * beltHighlight );'));
  assert.ok(BELT_VERTEX_SHADER.includes('float viewScale = isOrthographic ? length( modelMatrix[0].xyz ) : 1.0 / max( -mv.z, 1e-20 );'));
  assert.ok(BELT_VERTEX_SHADER.includes('float px = worldRadius * projectionMatrix[ 1 ][ 1 ] * beltViewportHeight * viewScale;'));
});

test('whole-system view, all four modes: no enormous sprites, belts stay visible at the screen floor', () => {
  for (const mode of MODES) {
    const maps = mappings(...mode);
    const reach = Math.max(...maps.map(m => m.outer));
    const cam = camera(overviewCameraDistance(reach, 48, 16 / 9));
    for (const [index, m] of maps.entries()) for (const sizeClass of [1, BELT_SIZES.sMax]) {
      const samples = belt(m, cam, beltSpriteRadius(mode[1], mpu), sizeClass);
      const largest = Math.max(...samples.map(s => s.drawnPx));
      // 'Enormous' = beyond a few pixels; planets are >= 0.12-unit radius (tens of px here).
      assert.ok(largest <= 8 * RATIO, label(mode) + ' belt ' + index + ' class ' + sizeClass + ': ' + largest.toFixed(2) + ' px');
      assert.ok(samples.every(s => s.alpha >= 0.5 && s.drawnPx >= BELT_SPRITE_PX.min * RATIO), 'visible floor ' + label(mode));
    }
  }
});

test('REAL/REAL close-up on the inner belt (owner screenshot configuration): outer-belt particles are no longer enormous', () => {
  const [a, b] = mappings('linear', 'real');
  const cam = camera(3 * a.outer, 25); // the belt-cluster focus distance for the inner belt
  const fixed = beltSpriteRadius('real', mpu);
  const outerNew = belt(b, cam, fixed, BELT_SIZES.sMax), innerNew = belt(a, cam, fixed, BELT_SIZES.sMax);
  const outerOld = belt(b, cam, OLD_SCALE * b.outer, BELT_SIZES.sMax);
  const oldLargest = Math.max(...outerOld.map(s => s.px));
  assert.ok(oldLargest > BELT_SPRITE_PX.fadeStart, 'pre-fix rule reproduced the giant outer sprites: ' + oldLargest.toFixed(0) + ' px');
  // After the fix: 150 km asteroids are unresolved at REAL scale; the screen floor keeps them visible.
  assert.ok(Math.max(...outerNew.map(s => s.drawnPx)) <= 2 * BELT_SPRITE_PX.min, 'outer belt ' + Math.max(...outerNew.map(s => s.drawnPx)));
  assert.ok(Math.max(...innerNew.map(s => s.drawnPx)) <= 2 * BELT_SPRITE_PX.min);
  assert.ok([...outerNew, ...innerNew].every(s => s.alpha > 0.5));
});

test('perspective: same size class, same world size in every belt; nearer particles larger, farther smaller', () => {
  for (const mode of [['logarithmic', 'exaggerated'], ['linear', 'exaggerated']] as [DistanceMode, BodySizeMode][]) {
    const [a, b] = mappings(...mode);
    const spriteRadius = beltSpriteRadius(mode[1], mpu);
    const cam = camera(1.15 * a.outer, 12); // close to the inner belt
    const samples = [...belt(a, cam, spriteRadius, 3), ...belt(b, cam, spriteRadius, 3)];
    // Raw size is exactly inverse to depth (no per-belt factor).
    for (const s of samples) assert.ok(Math.abs(s.px * s.depth - samples[0].px * samples[0].depth) < 1e-9 * samples[0].px * samples[0].depth);
    const nearest = samples.reduce((x, y) => (y.depth < x.depth ? y : x)), farthest = samples.reduce((x, y) => (y.depth > x.depth ? y : x));
    assert.ok(nearest.px > farthest.px, label(mode));
    // Close-up: resolved sprites near the camera, unresolved floor far away.
    assert.ok(nearest.drawnPx > 2 * BELT_SPRITE_PX.min, label(mode) + ' near ' + nearest.drawnPx.toFixed(1));
    assert.ok(farthest.drawnPx <= 3 * BELT_SPRITE_PX.min * RATIO, label(mode) + ' far ' + farthest.drawnPx.toFixed(2));
    // Very near sprites fade out instead of becoming screen-filling blobs.
    assert.ok(samples.every(x => x.px < BELT_SPRITE_PX.fadeEnd * RATIO || x.alpha === 0));
  }
});

test('narrow vs wide belts at the same distance from the camera draw identical sprites (from each view uniform)', () => {
  for (const mode of MODES) {
    const [a, b] = mappings(...mode);
    const views = [[narrowInner, a], [wideOuter, b]].map(([resolved, mapping]) => {
      const view = createBeltView(resolved as typeof narrowInner, beltParticles(resolved as typeof narrowInner), 1024, createBeltBoundsGeometry(), { x: 0, y: 0, z: 1 });
      view.setDisplay(mapping as BeltDisplayMapping, beltSpriteRadius(mode[1], mpu));
      return view;
    });
    const radius = (v: typeof views[number]) => (v.points.material as THREE.ShaderMaterial).uniforms.beltSpriteScale.value as number;
    for (const depth of [0.05, 1, 30]) {
      assert.deepEqual(beltSpritePixels(radius(views[0]), 4, depth, 2.246, VIEWPORT, RATIO), beltSpritePixels(radius(views[1]), 4, depth, 2.246, VIEWPORT, RATIO), label(mode));
    }
    for (const view of views) view.dispose();
  }
});
