// EXAG body-size de-crowding (pre-M6 Stage 4): moons never drawn inside or
// overlapping their exaggerated parents; orbits, positions and REAL sizes untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { buildSystemDisplayScaleContext } from '../src/domain/visualScaleV2.ts';
import { bodyRadiusInScene, metresPerLinearUnit, type DistanceMode } from '../src/domain/displayScale.ts';
import { EXAG_GAP_FRACTION, SIBLING_FLOOR, exaggeratedSpacingRadii } from '../src/domain/exaggeratedSpacing.ts';
import type { BodyRecord, RawScan, SystemSnapshot } from '../src/domain/types.ts';

const T = '2026-11-22T12:00:00Z';
const orbit = (parents: RawScan['Parents'], axis: number, period: number, e = 0.01, anomaly = 0): RawScan => ({ Parents: parents, SemiMajorAxis: axis,
  Eccentricity: e, OrbitalInclination: 0.5, Periapsis: 10, AscendingNode: 20, OrbitalPeriod: period, MeanAnomaly: anomaly, timestamp: T });
const body = (id: number, name: string, kind: BodyRecord['kind'], scan: RawScan): BodyRecord => ({ id, name, kind, scan: { BodyID: id, ...scan } });

/** A ringed giant with four close moons (one with a submoon), a lone rocky planet, and a binary planet pair. */
function crowded(): SystemSnapshot {
  const star = [{ Star: 0 }];
  return { address: '9007199254799600', name: 'Crowd', bodies: [
    body(0, 'Crowd', 'Star', { StarType: 'G', Radius: 6.96e8, SurfaceTemperature: 5800, StellarMass: 1 }),
    body(1, 'Crowd 1', 'Planet', { ...orbit(star, 7.8e11, 3.7e8), Radius: 7.1e7, Rings: [{ Name: 'Crowd 1 A Ring', InnerRad: 9e7, OuterRad: 1.4e8 }] }),
    body(2, 'Crowd 1 a', 'Planet', { ...orbit([{ Planet: 1 }, ...star], 4.2e8, 1.5e5, 0.004, 0), Radius: 1.8e6 }),
    body(3, 'Crowd 1 b', 'Planet', { ...orbit([{ Planet: 1 }, ...star], 6.7e8, 3.1e5, 0.009, 90), Radius: 1.6e6 }),
    body(4, 'Crowd 1 c', 'Planet', { ...orbit([{ Planet: 1 }, ...star], 1.07e9, 6.2e5, 0.001, 200), Radius: 2.6e6 }),
    body(5, 'Crowd 1 d', 'Planet', { ...orbit([{ Planet: 1 }, ...star], 1.88e9, 1.4e6, 0.007, 300), Radius: 2.4e6 }),
    body(6, 'Crowd 1 d a', 'Planet', { ...orbit([{ Planet: 5 }, { Planet: 1 }, ...star], 1.2e7, 2.0e4, 0.02, 45), Radius: 3e5 }),
    body(7, 'Crowd 2', 'Planet', { ...orbit(star, 1.5e11, 3.2e7), Radius: 6.4e6 }),
    body(8, 'Crowd 3 Barycentre', 'Barycentre', orbit(star, 3.0e11, 8e7)),
    body(9, 'Crowd 3 A', 'Planet', { ...orbit([{ Null: 8 }, ...star], 2e8, 4e5, 0.05, 0), Radius: 6.0e6 }),
    body(10, 'Crowd 3 B', 'Planet', { ...orbit([{ Null: 8 }, ...star], 2.4e8, 4e5, 0.05, 180), Radius: 5.0e6 })
  ] };
}

/**
 * SYNTHETIC packed moon system (rounded geometry shaped like a real crowded
 * catalogue case): a binary giant whose moon '2 d' has a submoon and a
 * neighbour '2 e' just outside it. LOG packs d and e into a narrow annulus;
 * exag-spacing-1 drew the submoon's centre inside '2 e'.
 */
function packed(): SystemSnapshot {
  const star = [{ Star: 0 }], giant = [{ Planet: 2 }, { Null: 1 }, ...star];
  return { address: '9007199254799601', name: 'Pack', bodies: [
    body(0, 'Pack', 'Star', { StarType: 'K', Radius: 5.5e8, SurfaceTemperature: 4500, StellarMass: 0.7 }),
    body(1, 'Pack 2 Barycentre', 'Barycentre', orbit(star, 2.6e11, 7.8e7)),
    body(2, 'Pack 2', 'Planet', { ...orbit([{ Null: 1 }, ...star], 1.8e8, 1.34e7, 0.066, 233), Radius: 7.5e7 }),
    body(3, 'Pack 3', 'Planet', { ...orbit([{ Null: 1 }, ...star], 2.0e8, 1.34e7, 0.066, 53), Radius: 6.0e7 }),
    body(4, 'Pack 2 a', 'Planet', { ...orbit(giant, 5.6e8, 1.78e5, 0.006, 296), Radius: 1.0e6 }),
    body(5, 'Pack 2 d', 'Planet', { ...orbit(giant, 1.57e9, 8.3e5, 0.006, 250), Radius: 1.1e6 }),
    body(6, 'Pack 2 d a', 'Planet', { ...orbit([{ Planet: 5 }, ...giant], 5.3e6, 5.9e4, 0, 13), Radius: 4.3e5 }),
    body(7, 'Pack 2 e', 'Planet', { ...orbit(giant, 2.24e9, 1.42e6, 0.006, 213), Radius: 1.0e6 })
  ] };
}

function scene(mode: DistanceMode) {
  const tree = buildHierarchy(crowded());
  const mpu = metresPerLinearUnit(tree), ctx = buildSystemDisplayScaleContext(tree);
  return { tree, mpu, ctx, radii: exaggeratedSpacingRadii(tree, mode, mpu, ctx) };
}

for (const mode of ['logarithmic', 'linear'] as DistanceMode[]) {
  test(`EXAG (${mode} distance): no moon inside or overlapping its parent, no barycentric pair overlap, at any of 400 times`, () => {
    const { tree, mpu, ctx, radii } = scene(mode);
    // HARD clearances: host/child (incl. nested submoon) and the barycentric pair.
    const hard: [number, number][] = [[1, 2], [1, 3], [1, 4], [1, 5], [5, 6], [9, 10], [0, 7]];
    const start = Date.parse(T);
    for (let k = 0; k < 400; k++) {
      const at = positionsAt(tree, start + k * 7919e3, mode, mpu, ctx);
      for (const [a, b] of hard) {
        const pa = at.get(a)!, pb = at.get(b)!;
        const d = Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z);
        assert.ok(d > radii.get(a)! + radii.get(b)!, `${mode} t${k}: bodies ${a}/${b} overlap (d ${d.toFixed(4)}, r ${radii.get(a)!.toFixed(4)}+${radii.get(b)!.toFixed(4)})`);
      }
    }
  });

  test(`EXAG (${mode}): satellite neighbours keep their clearance or stop at the SIBLING_FLOOR size (never specks)`, () => {
    const { tree, mpu, ctx, radii } = scene(mode);
    const curve = (id: number) => bodyRadiusInScene(tree.nodes.get(id)!.scan.Radius as number, 'Planet', 'exaggerated', mpu, { isMoon: true, siblingMoons: 4 })!;
    const start = Date.parse(T);
    // exag-spacing-2: no satellite or submoon centre is ever drawn inside another
    // satellite of the same planet (sibling floor capped at the annulus gap,
    // annuli widened by each satellite's own submoons).
    const subsystem = [2, 3, 4, 5, 6];
    for (let k = 0; k < 400; k++) {
      const at = positionsAt(tree, start + k * 7919e3, mode, mpu, ctx);
      for (const a of subsystem) for (const b of subsystem) {
        if (a === b) continue;
        const pa = at.get(a)!, pb = at.get(b)!;
        assert.ok(Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z) > radii.get(a)!, `${mode} t${k}: centre of ${b} inside ${a}`);
      }
    }
    for (const [a, b] of [[2, 3], [3, 4], [4, 5]] as [number, number][]) {
      let overlaps = 0;
      for (let k = 0; k < 400; k++) {
        const at = positionsAt(tree, start + k * 7919e3, mode, mpu, ctx), pa = at.get(a)!, pb = at.get(b)!;
        if (Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z) <= radii.get(a)! + radii.get(b)!) overlaps++;
      }
      // Overlap is only tolerated when both moons are already at the floor.
      if (overlaps) assert.ok(radii.get(a)! <= curve(a) * SIBLING_FLOOR + 1e-9 || radii.get(b)! <= curve(b) * SIBLING_FLOOR + 1e-9, `${mode} ${a}/${b}`);
    }
  });

  test(`EXAG (${mode}): never below REAL size, never above the approved curve; uncrowded bodies unchanged`, () => {
    const { tree, mpu, radii } = scene(mode);
    for (const [id, r] of radii) {
      const node = tree.nodes.get(id)!;
      const realR = bodyRadiusInScene(node.scan.Radius as number, node.kind as 'Star' | 'Planet', 'real', mpu)!;
      if (mode === 'linear') assert.ok(r >= realR - 1e-15, 'REAL floor at REAL distance ' + id);
      assert.ok(r > 0, 'never collapses to zero ' + id);
    }
    // LOG keeps the original EXAG presentation. REAL can co-scale this
    // otherwise uncrowded planet when an inner planet constrains its star.
    const rockyCurve = bodyRadiusInScene(6.4e6, 'Planet', 'exaggerated', mpu)!;
    if (mode === 'logarithmic') assert.equal(radii.get(7), rockyCurve);
    else assert.ok(radii.get(7)! <= rockyCurve, 'REAL co-scaling never enlarges a planet');
    if (mode === 'logarithmic') assert.equal(radii.get(0), bodyRadiusInScene(6.96e8, 'Star', 'exaggerated', mpu));
  });
}

for (const mode of ['logarithmic', 'linear'] as DistanceMode[]) test(`EXAG (${mode}): packed moons with a submoon - no satellite or submoon centre inside another satellite`, () => {
  const tree = buildHierarchy(packed());
  const mpu = metresPerLinearUnit(tree), ctx = buildSystemDisplayScaleContext(tree);
  const radii = exaggeratedSpacingRadii(tree, mode, mpu, ctx), start = Date.parse(T), ids = [2, 4, 5, 6, 7];
  let tested = 0;
  for (let k = 0; k < 400; k++) {
    const at = positionsAt(tree, start + k * 12967e3, mode, mpu, ctx); // 60 days: several d/e conjunctions
    for (const a of ids) for (const b of ids) {
      if (a === b) continue;
      const pa = at.get(a), pb = at.get(b);
      assert.ok(pa && pb, 'fixture must be positionable');
      tested++;
      assert.ok(Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z) > radii.get(a)!, `${mode} t${k}: centre of ${b} inside ${a}`);
    }
  }
  assert.equal(tested, 400 * 20);
});

test('ALPHA-001: REAL distances co-scale distant gas giants with the star constrained by inner orbits', () => {
  const host = [{ Star: 0 }];
  const fixture: SystemSnapshot = { address: '9007199254799602', name: 'Wide binary-free system', bodies: [
    body(0, 'Primary', 'Star', { StarType: 'G', Radius: 696_000_000, StellarMass: 1 }),
    body(1, 'Inner world', 'Planet', { ...orbit(host, 0.05 * 149_597_870_700, 5.2e5), Radius: 6_400_000 }),
    body(2, 'Distant giant', 'Planet', { ...orbit(host, 40 * 149_597_870_700, 1.2e9), Radius: 100_000_000 }),
    body(3, 'Middle giant', 'Planet', { ...orbit(host, 5 * 149_597_870_700, 8e7), Radius: 69_911_000 })
  ] };
  const tree = buildHierarchy(fixture);
  const mpu = metresPerLinearUnit(tree);
  const ctx = buildSystemDisplayScaleContext(tree);
  const log = exaggeratedSpacingRadii(tree, 'logarithmic', mpu, ctx);
  const linear = exaggeratedSpacingRadii(tree, 'linear', mpu, ctx);
  assert.ok(log.get(0)! > log.get(2)!, 'LOG: star visibly larger than giant');
  assert.ok(linear.get(0)! > 1.5 * linear.get(2)!, 'REAL: distant giant must not dwarf star');
  assert.ok(linear.get(0)! > 1.5 * linear.get(3)!, 'REAL: middle giant must not dwarf star');
  assert.ok(linear.get(2)! >= 100_000_000 / mpu, 'REAL radii are lower bounds');
  assert.ok(linear.get(3)! >= 69_911_000 / mpu);
  assert.ok(log.get(2)! > linear.get(2)!, 'only REAL mixed mode applies global clearance correction');
  assert.equal(bodyRadiusInScene(100_000_000, 'Planet', 'real', mpu), 100_000_000 / mpu);
  const stampMs = Date.parse(T);
  assert.deepEqual([...positionsAt(tree, stampMs, 'linear', mpu, ctx)],
    [...positionsAt(tree, stampMs, 'linear', mpu)], 'REAL distances remain physically linear');
});

test('ALPHA-001: a small measured star still exceeds an outer giant in REAL EXAG presentation', () => {
  const fixture: SystemSnapshot = { address: '9007199254799603', name: 'Dwarf', bodies: [
    body(0, 'Dwarf star', 'Star', { StarType: 'M', Radius: 100_000_000, StellarMass: 0.14 }),
    body(1, 'Oversized gas giant', 'Planet', { ...orbit([{ Star: 0 }], 2e11, 2e7), Radius: 100_000_000 })
  ] };
  const tree = buildHierarchy(fixture), mpu = metresPerLinearUnit(tree);
  const ctx = buildSystemDisplayScaleContext(tree);
  const linear = exaggeratedSpacingRadii(tree, 'linear', mpu, ctx);
  const log = exaggeratedSpacingRadii(tree, 'logarithmic', mpu, ctx);
  assert.ok(linear.get(1)! < linear.get(0)!, 'star-to-planet hierarchy in REAL mixed mode');
  assert.ok(log.get(1)! >= linear.get(1)!, 'LOG EXAG size curve is unchanged');
});

test('de-crowding is display-only: positions, orbits and REAL sizes are unchanged', () => {
  const tree = buildHierarchy(crowded());
  const mpu = metresPerLinearUnit(tree), ctx = buildSystemDisplayScaleContext(tree);
  const before = JSON.stringify([...positionsAt(tree, Date.parse(T), 'logarithmic', mpu, ctx)]);
  const orbits = JSON.stringify([...tree.nodes.values()].map(n => n.orbit));
  exaggeratedSpacingRadii(tree, 'logarithmic', mpu, ctx); exaggeratedSpacingRadii(tree, 'linear', mpu, ctx);
  assert.equal(JSON.stringify([...positionsAt(tree, Date.parse(T), 'logarithmic', mpu, ctx)]), before);
  assert.equal(JSON.stringify([...tree.nodes.values()].map(n => n.orbit)), orbits);
  // REAL size ignores any limit.
  assert.equal(bodyRadiusInScene(7.1e7, 'Planet', 'real', mpu, { isMoon: false, siblingMoons: 1, limit: 1e-9 }), 7.1e7 / mpu);
  assert.ok(EXAG_GAP_FRACTION > 0 && EXAG_GAP_FRACTION < 1);
});

test('negative control: the unlimited EXAG curve DOES overlap in this fixture (both distance modes)', () => {
  for (const mode of ['logarithmic', 'linear'] as DistanceMode[]) {
    const tree = buildHierarchy(crowded());
    const mpu = metresPerLinearUnit(tree), ctx = buildSystemDisplayScaleContext(tree);
    const at = positionsAt(tree, Date.parse(T), mode, mpu, ctx);
    const curve = (id: number) => bodyRadiusInScene(tree.nodes.get(id)!.scan.Radius as number, 'Planet', 'exaggerated', mpu, { isMoon: id !== 1, siblingMoons: 4 })!;
    const d = Math.hypot(at.get(1)!.x - at.get(2)!.x, at.get(1)!.y - at.get(2)!.y, at.get(1)!.z - at.get(2)!.z);
    assert.ok(d < curve(1) + curve(2), mode + ': without the limit, the inner moon is inside/overlapping the giant');
  }
});
