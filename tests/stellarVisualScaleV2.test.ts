import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { exaggeratedRadius, buildSystemDisplayScaleContext, mapParentOffset } from '../src/domain/visualScaleV2.ts';
import { offsetAtTime } from '../src/domain/kepler.ts';
import type { BodyKind, BodyRecord, BodyTree, Vector3 } from '../src/domain/types.ts';

const AU = 149_597_870_700;
const TIME = '2026-11-14T00:00:00Z';

/**
 * Synthetic, anonymized hierarchical fixtures model the *scale ranges* seen
 * in multi-star journal screenshots. No raw Elite Dangerous journal data or
 * private SystemAddress is checked in. Opposite periapsides model binary
 * components on opposing rays without assigning any visual coordinates.
 */
function orbiting(
  id: number, kind: BodyKind, parentId: number, parentKind: 'Null' | 'Star' | 'Planet',
  axisAU: number, periapsis: number, radiusMetres?: number, eccentricity = 0
): BodyRecord {
  return {
    id, name: 'Synthetic body ' + id, kind, scan: {
      Parents: [{ [parentKind]: parentId }],
      SemiMajorAxis: axisAU * AU, Eccentricity: eccentricity,
      OrbitalInclination: 0, Periapsis: periapsis, AscendingNode: 0,
      OrbitalPeriod: 500_000, MeanAnomaly: 0, timestamp: TIME,
      ...(radiusMetres === undefined ? {} : { Radius: radiusMetres })
    }
  };
}

function makeTree(bodies: BodyRecord[]): BodyTree {
  return buildHierarchy({ name: 'Synthetic stellar-scale regression', address: '1', bodies });
}
function length(v: Vector3) { return Math.hypot(v.x, v.y, v.z); }
function gap(a: Vector3, b: Vector3) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
function visible(tree: BodyTree) {
  const context = buildSystemDisplayScaleContext(tree);
  const at = positionsAt(tree, Date.parse(TIME), 'logarithmic', 1e9, context);
  return { context, at };
}
function actualPoint(at: Map<number, Vector3 | null>, id: number): Vector3 {
  const point = at.get(id);
  assert.ok(point, 'missing synthetic body ' + id);
  return point;
}

test('wide binary: stellar barycentre expands while the planet-rich companion has a bounded family', () => {
  // About 24/46 AU barycentric star orbits, 0.7..8.5 AU planets.
  const tree = makeTree([
    orbiting(1, 'Star', 0, 'Null', 23.98, 0, 968_000_000),
    orbiting(2, 'Star', 0, 'Null', 46.33, 180, 635_000_000),
    ...[0.72, 1.03, 1.38, 1.93, 3.45, 4.77, 5.83, 8.50]
      .map((axis, index) => orbiting(3 + index, 'Planet', 2, 'Star', axis, 25, 5_000_000))
  ]);
  const { context, at } = visible(tree);
  const binary = context.families.get(0)!;
  const planets = context.families.get(2)!;
  assert.equal(binary.quality, 'stellar-hierarchy');
  assert.ok(binary.innerScene >= 16 && binary.outerScene > binary.innerScene);
  assert.ok(planets.outerScene < 20 && planets.outerScene > planets.innerScene);
  const distance = gap(actualPoint(at, 1), actualPoint(at, 2));
  const sizeSum = exaggeratedRadius(968_000_000, 'Star')! +
    exaggeratedRadius(635_000_000, 'Star')!;
  assert.ok(distance > sizeSum * 3, 'binary EXAG spheres must remain distinguishable');
  assert.ok(planets.outerScene < 0.5 * distance, 'planetary subfamily consumes too much binary space');
});

test('moderately wide binary: circumstellar planets and a planet-only barycentre remain distinct', () => {
  const tree = makeTree([
    orbiting(1, 'Star', 0, 'Null', 6.35, 0, 729_000_000, 0.41),
    orbiting(2, 'Star', 0, 'Null', 15.83, 180, 387_000_000, 0.41),
    orbiting(3, 'Barycentre', 1, 'Star', 0.385, 20),
    orbiting(4, 'Planet', 3, 'Null', 0.000114, 0, 1_319_000),
    orbiting(5, 'Planet', 3, 'Null', 0.000139, 180, 1_246_000),
    orbiting(6, 'Planet', 1, 'Star', 0.515, 0, 1_860_000),
    orbiting(7, 'Planet', 1, 'Star', 1.229, 45, 2_349_000),
    orbiting(8, 'Planet', 0, 'Null', 38.0, 0, 8_627_000)
  ]);
  const { context, at } = visible(tree);
  assert.equal(context.families.get(0)?.quality, 'stellar-hierarchy');
  assert.equal(context.families.get(3)?.quality, 'bounded-subtree');
  assert.ok(context.families.get(1)!.outerScene < context.families.get(0)!.outerScene);
  assert.ok(gap(actualPoint(at, 1), actualPoint(at, 2)) > 20);
  assert.ok(actualPoint(at, 4) && actualPoint(at, 5));
  for (const id of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const location = actualPoint(at, id);
    assert.ok(Number.isFinite(location.x + location.y + location.z));
  }
});

test('trinary: an inner binary and the distant tertiary receive separate nested stellar families', () => {
  const tree = makeTree([
    orbiting(1, 'Barycentre', 0, 'Null', 5.55, 0),
    orbiting(2, 'Star', 1, 'Null', 0.0599, 0, 925_000_000),
    orbiting(3, 'Star', 1, 'Null', 0.1218, 180, 519_000_000),
    orbiting(4, 'Star', 0, 'Null', 19.27, 180, 463_000_000),
    orbiting(5, 'Planet', 4, 'Star', 1.079, 15, 23_100_000)
  ]);
  const { context, at } = visible(tree);
  const outer = context.families.get(0)!;
  const inner = context.families.get(1)!;
  assert.equal(outer.quality, 'stellar-hierarchy');
  assert.equal(inner.quality, 'stellar-hierarchy');
  assert.ok(inner.outerScene < outer.outerScene);
  const closeBinary = gap(actualPoint(at, 2), actualPoint(at, 3));
  const diameters = exaggeratedRadius(925_000_000, 'Star')! +
    exaggeratedRadius(519_000_000, 'Star')!;
  assert.ok(closeBinary > diameters * 2);
  assert.ok(gap(actualPoint(at, 1), actualPoint(at, 4)) > closeBinary);
  assert.deepEqual(
    [...positionsAt(tree, Date.parse(TIME), 'linear', 1e9, context)],
    [...positionsAt(tree, Date.parse(TIME), 'linear', 1e9)]
  );
});

test('compact planet-bearing binary still gives both stars room in LOG', () => {
  const tree = makeTree([
    orbiting(1, 'Star', 0, 'Null', 2.866, 0, 981_000_000, 0.244),
    orbiting(2, 'Star', 0, 'Null', 8.481, 180, 534_000_000, 0.244),
    orbiting(3, 'Planet', 2, 'Star', 0.168, 0, 8_600_000),
    orbiting(4, 'Planet', 2, 'Star', 0.301, 75, 8_740_000)
  ]);
  const { context, at } = visible(tree);
  assert.ok(gap(actualPoint(at, 1), actualPoint(at, 2)) > 20);
  assert.ok(context.families.get(2)!.outerScene < context.families.get(0)!.outerScene);
  const starOrbit = tree.nodes.get(2)!.orbit.elements!;
  const physical = offsetAtTime(starOrbit, Date.parse(TIME));
  const expected = mapParentOffset(0, physical, context);
  const parent = actualPoint(at, 0);
  const body = actualPoint(at, 2);
  assert.ok(gap({ x: body.x - parent.x, y: body.y - parent.y, z: body.z - parent.z }, expected) < 1e-9);
});

test('deep stellar hierarchy narrows each nested barycentric budget without changing coordinates', () => {
  // One distant star and two inner pairs nested beneath a common barycentre.
  const tree = makeTree([
    orbiting(1, 'Barycentre', 0, 'Null', 29.6, 0),
    orbiting(2, 'Barycentre', 1, 'Null', 0.326, 0),
    orbiting(5, 'Barycentre', 1, 'Null', 0.677, 180),
    orbiting(3, 'Star', 2, 'Null', 0.0214, 0, 876_000_000),
    orbiting(4, 'Star', 2, 'Null', 0.0377, 180, 579_000_000),
    orbiting(6, 'Star', 5, 'Null', 0.0269, 0, 531_000_000),
    orbiting(7, 'Star', 5, 'Null', 0.0551, 180, 364_000_000),
    orbiting(8, 'Star', 0, 'Null', 190.24, 180, 451_000_000)
  ]);
  const { context, at } = visible(tree);
  assert.ok(context.families.get(0)!.outerScene > context.families.get(1)!.outerScene);
  assert.ok(context.families.get(1)!.outerScene > context.families.get(2)!.outerScene);
  assert.ok(context.families.get(1)!.outerScene > context.families.get(5)!.outerScene);
  for (const id of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const point = actualPoint(at, id);
    assert.ok(Number.isFinite(length(point)));
  }
});

test('near-equal stellar semimajor axes do not acquire a fabricated radial rank gap', () => {
  const tree = makeTree([
    orbiting(1, 'Star', 0, 'Null', 1, 0, 700_000_000),
    orbiting(2, 'Star', 0, 'Null', 1.0001, 180, 700_000_000)
  ]);
  const context = buildSystemDisplayScaleContext(tree);
  const f = (r: number) => length(mapParentOffset(0, { x: r * AU, y: 0, z: 0 }, context));
  assert.ok(f(1.0001) > f(1));
  assert.ok(f(1.0001) - f(1) < 0.01, 'near-equal radii must not be slotted apart');
});
