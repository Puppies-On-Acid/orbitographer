import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { metresPerLinearUnit } from '../src/domain/displayScale.ts';
import { buildSchematicLayout, displayPositionsAt, orbitalEvidence, schematicProvenance } from '../src/domain/schematicOrbits.ts';
import { buildSystemDisplayScaleContext } from '../src/domain/visualScaleV2.ts';
import { buildBodyReport } from '../src/domain/bodyKnowledge.ts';
import { computeSystemIllumination } from '../src/domain/stellarRadiometry.ts';
import { eclipseBodies } from '../src/domain/eclipses.ts';
import { physicalPairSeparationAt } from '../src/domain/encounterDiagnostics.ts';
import { body, fullOrbit, historicalSystem, HISTORICAL_EPOCH, mixedSystem } from './fixtures/historicalOrbits.ts';

const utc = Date.parse(HISTORICAL_EPOCH);

test('historical six-planet hierarchy keeps its measurements and uses only symbolic missing ancestors', () => {
  const snapshot = historicalSystem();
  const original = structuredClone(snapshot);
  const tree = buildHierarchy(snapshot);
  const layout = buildSchematicLayout(tree)!;
  assert.deepEqual([...layout.anchors].sort((a, b) => a - b), [0, 2, 16, 19]);
  assert.deepEqual([17, 18, 20, 21, 22, 23].map(id => layout.entries.get(id)?.parentId), [16, 16, 19, 19, 2, 2]);
  const planet = layout.entries.get(17)!;
  assert.equal(planet.geometry?.semiMajorAxis, 1e10);
  assert.equal(planet.geometry?.eccentricity, 0.08);
  assert.equal(planet.geometry?.inclinationDeg, 5);
  assert.equal(planet.geometry?.periapsisDeg, 23);
  assert.equal(planet.periodSec, 86400);
  assert.equal(layout.entries.get(16)?.geometry, null);
  assert.equal(layout.entries.get(2)?.geometry, null);
  for (const id of [2, 16, 19]) assert.deepEqual(tree.nodes.get(id)?.scan, {});
  assert.match(schematicProvenance(planet), /starting phase is illustrative.*Ascending node missing.*Unscanned barycentre 16/);
  const facts = buildBodyReport(tree.nodes.get(17)!, tree).sections.flatMap(section => section.facts);
  assert.ok(facts.some(f => f.label === 'Semi-major axis'));
  assert.ok(facts.some(f => f.label === 'Orbital period'));
  assert.deepEqual(snapshot, original);
  assert.ok(layout.linearMetresPerUnit > 1e8);
  const scale = buildSystemDisplayScaleContext(tree);
  for (const mode of ['linear', 'logarithmic'] as const) {
    const projected = displayPositionsAt(tree, utc, mode, layout.linearMetresPerUnit, scale, layout);
    for (const record of snapshot.bodies) {
      const point = projected.get(record.id);
      assert.ok(point && [point.x, point.y, point.z].every(Number.isFinite));
      assert.equal(positionsAt(tree, utc, 'linear', 1).get(record.id), null);
      assert.equal(displayPositionsAt(tree, utc, mode, layout.linearMetresPerUnit, scale).get(record.id), null);
    }
  }
});

test('partial scans are validated field by field without date gates or overwriting the phase epoch', () => {
  const evidence = orbitalEvidence({
    SemiMajorAxis: 0, Eccentricity: 1, OrbitalInclination: 0, Periapsis: '23',
    OrbitalPeriod: -2, MeanAnomaly: 0, timestamp: '2023-01-13T00:00:00Z', MeanAnomalyTimestamp: HISTORICAL_EPOCH
  });
  assert.deepEqual(evidence, {
    SemiMajorAxis: { status: 'invalid' }, Eccentricity: { status: 'invalid' },
    OrbitalInclination: { status: 'recorded', value: 0 }, Periapsis: { status: 'invalid' },
    AscendingNode: { status: 'missing' }, OrbitalPeriod: { status: 'invalid' },
    MeanAnomaly: { status: 'recorded', value: 0 }, MeanAnomalyTimestamp: { status: 'recorded', value: utc }
  });
  const snapshot = mixedSystem();
  snapshot.bodies[2].scan.timestamp = '2023-10-01T00:00:00Z';
  const tree = buildHierarchy(snapshot);
  assert.ok(buildSchematicLayout(tree)?.entries.has(2), 'post-2021 incomplete');
  assert.ok(tree.nodes.get(1)?.orbit.elements, 'pre-September complete');
});

test('schematic timings repeat the recorded period and missing periods or shape stay static', () => {
  const snapshot = mixedSystem();
  snapshot.bodies[3].scan.OrbitalPeriod = null;
  snapshot.bodies.push(body(4, 'Unknown shape', 'Planet', { Parents: [{ Star: 0 }], OrbitalPeriod: 90 }));
  const tree = buildHierarchy(snapshot);
  const scale = buildSystemDisplayScaleContext(tree);
  const layout = buildSchematicLayout(tree)!;
  const at = (ms: number) => displayPositionsAt(tree, utc + ms, 'linear', metresPerLinearUnit(tree), scale, layout);
  const phase0 = at(0), quarter = at(86400e3 / 4), period = at(86400e3);
  assert.deepEqual(phase0.get(2), period.get(2));
  assert.notDeepEqual(phase0.get(2), quarter.get(2));
  const local = (positions: ReturnType<typeof at>) => {
    const moon = positions.get(3)!, planet = positions.get(2)!;
    return [moon.x - planet.x, moon.y - planet.y, moon.z - planet.z];
  };
  assert.ok(local(phase0).every((v, i) => Math.abs(v - local(quarter)[i]) < 1e-10));
  assert.deepEqual(phase0.get(4), quarter.get(4));
  assert.equal(layout.entries.get(4)?.geometry, null);
  assert.match(schematicProvenance(layout.entries.get(3)!), /Static orbit illustration/);
  assert.match(schematicProvenance(layout.entries.get(4)!), /Symbolic placement/);
});

test('mixed systems leave measured positions intact, and completing a scan upgrades existing IDs', () => {
  const snapshot = mixedSystem();
  const oldTree = buildHierarchy(snapshot);
  const layout = buildSchematicLayout(oldTree)!;
  assert.deepEqual([...layout.entries.keys()], [2, 3]);
  const context = buildSystemDisplayScaleContext(oldTree);
  const scale = metresPerLinearUnit(oldTree);
  assert.equal(layout.linearMetresPerUnit, 0);
  const physical = positionsAt(oldTree, utc, 'linear', 1);
  assert.ok(computeSystemIllumination(oldTree, utc, 1, physical).totalBolometricWm2 > 0);
  assert.equal(computeSystemIllumination(oldTree, utc, 2, physical).status, 'unknown');
  assert.deepEqual(eclipseBodies(oldTree, physical).map(b => b.id), [0, 1]);
  assert.equal(physicalPairSeparationAt(oldTree, 1, 2, utc), null);
  for (const mode of ['linear', 'logarithmic'] as const) {
    const strict = positionsAt(oldTree, utc, mode, scale, context);
    const display = displayPositionsAt(oldTree, utc, mode, scale, context, layout);
    assert.deepEqual(display.get(1), strict.get(1));
    assert.ok(display.get(3));
    assert.equal(strict.get(3), null);
  }
  const alternateAddress = buildHierarchy({ ...snapshot, address: '9007199254740992' });
  assert.notEqual(buildSchematicLayout(alternateAddress)?.entries.get(2)?.meanAnomalyDeg, layout.entries.get(2)?.meanAnomalyDeg);
  assert.deepEqual(buildSchematicLayout(buildHierarchy({ ...snapshot, bodies: [...snapshot.bodies].reverse() })), layout);
  const completed = buildHierarchy({ ...snapshot,
    bodies: snapshot.bodies.map(r => r.id === 2 ? { ...r, scan: { ...r.scan, MeanAnomaly: 65, AscendingNode: 32, timestamp: '2026-11-25T12:00:00Z' } } : r)
  });
  assert.equal(completed.address, '9007199254740993');
  assert.equal(completed.nodes.get(2)?.name, oldTree.nodes.get(2)?.name);
  assert.equal(buildSchematicLayout(completed), undefined);
  assert.ok(positionsAt(completed, utc, 'linear', 1).get(3));
  const beltCluster = body(7, 'Synthetic Mixed A Belt Cluster 1', 'Unknown', { Parents: [{ Star: 0 }] });
  assert.equal(buildSchematicLayout(buildHierarchy({ ...snapshot,
    bodies: [...completed.nodes.values(), beltCluster] })), undefined);
});

test('unanchored roots and cyclic Parents get finite display placements while strict positions stay unresolved', () => {
  const tree = buildHierarchy({
    name: 'No anchor', address: '18446744073709551615',
    bodies: [
      body(2, 'First', 'Star', { StarType: 'G' }),
      body(4, 'Second', 'Star', { StarType: 'M' }),
      body(5, 'Cycle A', 'Planet', fullOrbit([{ Planet: 6 }], 1e9)),
      body(6, 'Cycle B', 'Planet', fullOrbit([{ Planet: 5 }], 1e9))
    ]
  });
  const layout = buildSchematicLayout(tree)!;
  assert.equal(layout.entries.get(5)?.cycle, true);
  const display = displayPositionsAt(tree, utc, 'logarithmic', 1e9, buildSystemDisplayScaleContext(tree), layout);
  assert.equal([...positionsAt(tree, utc, 'linear', 1).values()].every(p => p === null), true);
  assert.equal([...display.values()].every(p => p && Number.isFinite(Math.hypot(p.x, p.y, p.z))), true);
  assert.notDeepEqual(display.get(2), display.get(4));
});
