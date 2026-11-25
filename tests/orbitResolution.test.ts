// Inherited incomplete-orbit warnings (pre-M6 Stage 4): why a body is (not)
// positioned, consistent with positionsAt, without inventing orbits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { buildBodyReport } from '../src/domain/bodyKnowledge.ts';
import { isUnresolved, orbitResolution, orbitResolutionText } from '../src/domain/orbitResolution.ts';
import type { BodyRecord, RawScan, SystemSnapshot } from '../src/domain/types.ts';

const T = '2026-11-22T12:00:00Z';
const full = (parents: RawScan['Parents'], axis: number): RawScan => ({ Parents: parents, SemiMajorAxis: axis, Eccentricity: 0.01, OrbitalInclination: 1,
  Periapsis: 10, AscendingNode: 20, OrbitalPeriod: 1e6, MeanAnomaly: 30, timestamp: T });
/** 2020-era Scan: geometry without AscendingNode/MeanAnomaly (journal fact, not invented). */
const legacy = (parents: RawScan['Parents'], axis: number): RawScan => ({ Parents: parents, SemiMajorAxis: axis, Eccentricity: 0.01, OrbitalInclination: 1,
  Periapsis: 10, OrbitalPeriod: 1e6, timestamp: T });
const body = (id: number, name: string, kind: BodyRecord['kind'], scan: RawScan): BodyRecord => ({ id, name, kind, scan: { BodyID: id, ...scan } });

/** Star 0 → planet 31 (legacy orbit) → moon 33 (full) → submoon 34 (full); planet 5 (full) → moon 6 (geometry only). */
function system(): SystemSnapshot {
  return { address: '9007199254799555', name: 'Resolve Test', bodies: [
    body(0, 'Resolve Test', 'Star', { StarType: 'K', Radius: 5e8, SurfaceTemperature: 4800 }),
    body(31, 'Resolve Test 5', 'Planet', legacy([{ Star: 0 }], 4e11)),
    body(33, 'Resolve Test 5 a', 'Planet', full([{ Planet: 31 }, { Star: 0 }], 4e8)),
    body(34, 'Resolve Test 5 a a', 'Planet', full([{ Planet: 33 }, { Planet: 31 }, { Star: 0 }], 2e7)),
    body(5, 'Resolve Test 2', 'Planet', full([{ Star: 0 }], 1e11)),
    body(6, 'Resolve Test 2 a', 'Planet', { ...legacy([{ Planet: 5 }, { Star: 0 }], 3e8), AscendingNode: 5 })
  ] };
}

test('own vs inherited incomplete orbits are distinguished and always agree with positionsAt', () => {
  const tree = buildHierarchy(system());
  const positions = positionsAt(tree, Date.parse(T), 'linear', 1);
  const r = (id: number) => orbitResolution(tree, id)!;
  assert.deepEqual(r(0), { kind: 'anchor' });
  assert.deepEqual(r(5), { kind: 'resolved' });
  assert.deepEqual(r(31), { kind: 'own', quality: 'unknown' });
  assert.equal(r(6).kind, 'own');
  assert.equal((r(6) as { quality: string }).quality, 'geometryOnly');
  const moon = r(33);
  assert.equal(moon.kind, 'inherited');
  assert.equal(moon.kind === 'inherited' && moon.ancestorId, 31);
  assert.equal(moon.kind === 'inherited' && moon.direct, true);
  const submoon = r(34);
  assert.equal(submoon.kind === 'inherited' && submoon.ancestorId, 31, 'nearest incomplete ancestor, not the parent');
  assert.equal(submoon.kind === 'inherited' && submoon.direct, false);
  for (const id of tree.nodes.keys()) assert.equal(isUnresolved(r(id)), positions.get(id) === null, 'agrees with positionsAt for body ' + id);
  // Never fabricates elements: the inherited body keeps its own recorded orbit, the ancestor stays incomplete.
  assert.ok(tree.nodes.get(33)!.orbit.elements);
  assert.equal(tree.nodes.get(31)!.orbit.elements, null);
});

test('warning text names the blocking ancestor and its kind of incompleteness', () => {
  const tree = buildHierarchy(system());
  assert.match(orbitResolutionText(orbitResolution(tree, 33))!, /its orbit is recorded, but its parent Resolve Test 5 has no usable orbital geometry/);
  assert.match(orbitResolutionText(orbitResolution(tree, 34))!, /its ancestor Resolve Test 5 has/);
  assert.match(orbitResolutionText(orbitResolution(tree, 6))!, /this body has orbit geometry without a recorded phase/);
  assert.equal(orbitResolutionText(orbitResolution(tree, 5)), null);
  // Inspector facts carry the inherited cause; the body's own orbit fact is unchanged.
  const report = buildBodyReport(tree.nodes.get(33)!, tree);
  const orbital = report.sections.find(s => s.title === 'ORBITAL MECHANICS')!;
  assert.ok(orbital.facts.some(f => f.label === 'Position' && /parent Resolve Test 5/.test(f.value)), JSON.stringify(orbital.facts));
});

test('two parentless stars: no system anchor, every body is unanchored or inherits it', () => {
  const snapshot: SystemSnapshot = { address: '9007199254799556', name: 'Twin', bodies: [
    body(1, 'Twin A', 'Star', { StarType: 'M' }), body(2, 'Twin B', 'Star', { StarType: 'M' }),
    body(3, 'Twin A 1', 'Planet', full([{ Star: 1 }], 1e10))
  ] };
  const tree = buildHierarchy(snapshot);
  const positions = positionsAt(tree, Date.parse(T), 'linear', 1);
  assert.equal(orbitResolution(tree, 1)!.kind, 'unanchored');
  const planet = orbitResolution(tree, 3)!;
  assert.equal(planet.kind === 'inherited' && planet.cause, 'unanchored-root');
  for (const id of tree.nodes.keys()) assert.equal(isUnresolved(orbitResolution(tree, id)), positions.get(id) === null);
});
