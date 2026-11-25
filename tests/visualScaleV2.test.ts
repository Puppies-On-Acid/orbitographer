import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { offsetAtE, offsetAtTime } from '../src/domain/kepler.ts';
import { bodyRadiusInScene, ringRadiiInScene } from '../src/domain/displayScale.ts';
import { beltDisplayMapping } from '../src/domain/asteroidBeltPlaceholder.ts';
import { buildSystemDisplayScaleContext, exaggeratedRadius, mapParentOffset } from '../src/domain/visualScaleV2.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const AU = 149_597_870_700;
const stamp = '2026-11-13T00:00:00Z';
function planet(id: number, axis: number, parent = 0): BodyRecord {
  return {
    id, name: 'Test ' + id, kind: 'Planet', scan: {
      Parents: [{ [parent === 0 ? 'Star' : 'Planet']: parent }],
      SemiMajorAxis: axis, Eccentricity: 0.2,
      OrbitalInclination: 23, Periapsis: 15, AscendingNode: 81,
      OrbitalPeriod: 200_000 + id * 100, MeanAnomaly: 40, timestamp: stamp,
      Radius: 5_000_000
    }
  };
}
const radii = [0.666, 0.852, 1.172, 1.523, 1.984, 2.489, 3.760, 4.669, 6.435];
const tree = buildHierarchy({
  name: 'Flyue illustrative geometry', address: '9007199254740999',
  bodies: [
    { id: 0, name: 'Star', kind: 'Star', scan: { Radius: 700_000_000 } },
    ...radii.map((axis, index) => planet(index + 1, axis * AU)),
    planet(10, 0.00267 * AU, 5)
  ]
});

function mappedRadius(host: number, metres: number, ctx: ReturnType<typeof buildSystemDisplayScaleContext>) {
  const out = mapParentOffset(host, { x: metres, y: 0, z: 0 }, ctx);
  return Math.hypot(out.x, out.y, out.z);
}

test('v2 reference planetary family widens the nominal orbit bands without ranking', () => {
  const ctx = buildSystemDisplayScaleContext(tree);
  const values = radii.map(axis => mappedRadius(0, axis * AU, ctx));
  assert.ok(Math.abs(values[0] - 8) < 1e-8);
  assert.ok(Math.abs(values[8] - 41.5) < 0.5);
  for (let i = 1; i < values.length; i++) assert.ok(values[i] > values[i - 1]);
  const moon = mappedRadius(5, 0.00267 * AU, ctx);
  assert.ok(moon >= 1 && moon <= 1.6, String(moon));
});

test('v2 projection is continuous, directional, finite and extrapolates eccentric apoapsis', () => {
  const ctx = buildSystemDisplayScaleContext(tree);
  assert.deepEqual(mapParentOffset(0, { x: 0, y: 0, z: 0 }, ctx), { x: 0, y: 0, z: 0 });
  const tiny = mappedRadius(0, 1, ctx);
  assert.ok(tiny > 0 && tiny < 1e-7);
  const huge = mappedRadius(0, 10_000 * AU, ctx);
  assert.ok(Number.isFinite(huge) && huge > 41);
  const vector = { x: 3 * AU, y: -4 * AU, z: 2 * AU };
  const shown = mapParentOffset(0, vector, ctx);
  assert.ok(Math.abs(shown.x / shown.y - vector.x / vector.y) < 1e-12);
  assert.ok(shown.z > 0);
  assert.throws(() => mapParentOffset(0, { x: Infinity, y: 0, z: 0 }, ctx), RangeError);
});

test('v2 hierarchy positions use exact same transform as sampled Kepler path', () => {
  const ctx = buildSystemDisplayScaleContext(tree);
  const utc = Date.parse(stamp) + 13_000;
  const projected = positionsAt(tree, utc, 'logarithmic', 1e9, ctx);
  for (const [hostId, bodyId] of [[0, 5], [5, 10]]) {
    const parent = projected.get(hostId);
    const body = projected.get(bodyId);
    assert.ok(parent && body);
    const node = tree.nodes.get(bodyId)!;
    const physical = offsetAtTime(node.orbit.elements!, utc);
    const expected = mapParentOffset(hostId, physical, ctx);
    assert.ok(Math.abs((body.x - parent.x) - expected.x) < 1e-9);
    assert.ok(Math.abs((body.y - parent.y) - expected.y) < 1e-9);
    assert.ok(Math.abs((body.z - parent.z) - expected.z) < 1e-9);
    const pathSample = offsetAtE(node.orbit.geometry!, Math.PI / 2);
    const mappedPath = mapParentOffset(hostId, pathSample, ctx);
    assert.ok(Number.isFinite(mappedPath.x + mappedPath.y + mappedPath.z));
  }
});

test('REAL positions are unchanged with and without display context', () => {
  const ctx = buildSystemDisplayScaleContext(tree);
  const utc = Date.parse(stamp);
  assert.deepEqual(
    [...positionsAt(tree, utc, 'linear', 1e9, ctx)],
    [...positionsAt(tree, utc, 'linear', 1e9)]
  );
});

test('EXAG measured radius keeps larger planets larger and uses no automatic moon penalty', () => {
  assert.equal(exaggeratedRadius(null, 'Planet'), null);
  assert.ok(exaggeratedRadius(7_000_000, 'Planet')! > exaggeratedRadius(4_000_000, 'Planet')!);
  assert.equal(exaggeratedRadius(3_000_000, 'Planet', 1), exaggeratedRadius(3_000_000, 'Planet', 3));
  assert.ok(exaggeratedRadius(3_000_000, 'Planet', 9)! < exaggeratedRadius(3_000_000, 'Planet', 1)!);
  assert.ok(exaggeratedRadius(696_000_000, 'Star')! > 3);
});

test('compact EXAG worlds preserve physical-size ordering without dwarfing their host star', () => {
  const earth = exaggeratedRadius(6_000_000, 'Planet')!;
  const jupiter = exaggeratedRadius(69_911_000, 'Planet')!;
  const superJupiter = exaggeratedRadius(100_000_000, 'Planet')!;
  const solarStar = exaggeratedRadius(696_000_000, 'Star')!;
  assert.equal(earth, 0.42);
  assert.ok(jupiter > earth && jupiter < 1.5);
  assert.equal(superJupiter, 1.6);
  assert.ok(solarStar > 2 * jupiter, 'EXAG gas giant must no longer rival a Sun-sized star');
  assert.equal(solarStar, 3.15, 'stellar size curve must remain unchanged');
  const radii = [100_000, 1_000_000, 3_000_000, 6_000_000,
    12_000_000, 35_000_000, 69_911_000, 100_000_000];
  const sizes = radii.map(radius => exaggeratedRadius(radius, 'Planet')!);
  for (let i = 1; i < sizes.length; i++) {
    assert.ok(sizes[i] > sizes[i - 1], 'measured planet radius order must remain visible');
  }
  assert.equal(sizes[0], 0.12, 'tiny bodies remain selectable without giant locator spheres');
});

test('only EXAG world size changed; REAL ratios, unknown data and orbit rings stay honest', () => {
  const linearMetresPerUnit = 1_000_000_000;
  assert.equal(bodyRadiusInScene(69_911_000, 'Planet', 'real', linearMetresPerUnit),
    69_911_000 / linearMetresPerUnit);
  assert.equal(bodyRadiusInScene(696_000_000, 'Star', 'real', linearMetresPerUnit),
    696_000_000 / linearMetresPerUnit);
  assert.equal(bodyRadiusInScene(null, 'Planet', 'real', linearMetresPerUnit), null);
  assert.equal(bodyRadiusInScene(null, 'Planet', 'exaggerated', linearMetresPerUnit), 0.24);
  assert.equal(bodyRadiusInScene(null, 'Star', 'exaggerated', linearMetresPerUnit), 1.15);
  const physical = 69_911_000;
  const radius = bodyRadiusInScene(physical, 'Planet', 'exaggerated', linearMetresPerUnit)!;
  const ring = ringRadiiInScene(physical * 1.5, physical * 2.0, radius,
    'exaggerated', linearMetresPerUnit, physical)!;
  assert.ok(Math.abs(ring.inner - radius * Math.pow(1.5, 0.6)) < 1e-12);
  assert.ok(Math.abs(ring.outer - radius * Math.pow(2, 0.6)) < 1e-12);
  assert.deepEqual(ringRadiiInScene(physical * 1.5, physical * 2,
    radius, 'real', linearMetresPerUnit, physical), {
    inner: physical * 1.5 / linearMetresPerUnit,
    outer: physical * 2 / linearMetresPerUnit
  });
});

test('single orbit and missing-host fallback stay finite without invented nodes', () => {
  const single = buildHierarchy({ address: '1', name: 'single', bodies: [
    { id: 0, name: 'star', kind: 'Star', scan: {} }, planet(1, 2 * AU)
  ] });
  const context = buildSystemDisplayScaleContext(single);
  // Scene units pass through floating-point normalization; the nominal
  // one-orbit anchor and its half-radius are accurate within roundoff.
  assert.ok(Math.abs(mappedRadius(0, 2 * AU, context) - 8) < 1e-10);
  assert.ok(Math.abs(mappedRadius(0, AU, context) - 4) < 1e-10);
  assert.ok(mappedRadius(999, AU, context) > 0);
  assert.equal(context.families.size, 1);
});

test('EXAG ring bounds preserve measured ratios; REAL ring dimensions stay unchanged', () => {
  const radius = 6_000_000;
  const visibleRadius = 0.6;
  const ring = ringRadiiInScene(9_000_000, 12_000_000, visibleRadius,
    'exaggerated', 1e9, radius)!;
  assert.ok(Math.abs(ring.inner - 0.6 * Math.pow(1.5, 0.6)) < 1e-12);
  assert.ok(ring.outer > ring.inner);
  const real = ringRadiiInScene(9_000_000, 12_000_000, visibleRadius,
    'real', 1e9, radius)!;
  assert.deepEqual(real, { inner: 0.009, outer: 0.012 });
});

test('stellar schematic belts share the host radial map without touching physical bounds', () => {
  const context = buildSystemDisplayScaleContext(tree);
  const map = (metres: number) => mappedRadius(0, metres, context);
  const base = { hostKind: 'Star' as const, hostDisplayRadius: 3.4, metresPerUnit: 1e9, hostRadiusM: 7e8, familyRadius: map };
  const belt = beltDisplayMapping(1 * AU, 2 * AU, { ...base, distanceMode: 'logarithmic', sizeMode: 'exaggerated' })!;
  assert.ok(Math.abs(belt.inner - map(AU)) < 1e-9);
  assert.ok(Math.abs(belt.outer - map(2 * AU)) < 1e-9);
  assert.equal(belt.basis, 'host-family');
  const physical = beltDisplayMapping(1 * AU, 2 * AU, { ...base, distanceMode: 'logarithmic', sizeMode: 'real' })!;
  assert.ok(Math.abs(physical.inner - AU / 1e9) < 1e-12);
});
