import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { estimateEclipseCoverage, formatDiscoveryMeasurement } from '../src/domain/discoveryEvidence.ts';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { bodyDiscoveries, indexedDiscoveries, systemHighlights } from '../src/domain/systemHighlights.ts';
import { contentsQuery } from '../src/domain/catalogContents.ts';
import type { SystemSnapshot } from '../src/domain/types.ts';

test('Contents exposes same-body without changing the previous modes', () => {
  const ids = ['trait:landable', 'discovery:cold'];
  assert.deepEqual(contentsQuery(ids, 'sameBody', { cold: 30 }), {
    groups: [['landable:true'], ['discovery:cold']], matchAll: true, sameBody: true, discoveryThresholds: { cold: 30 }
  });
  assert.equal(contentsQuery(ids, 'all')?.sameBody, undefined);
  assert.equal(contentsQuery(ids, 'any')?.matchAll, false);
});

test('one highlight represents each identified pair per facet, and all member inspectors retain evidence', () => {
  const system: SystemSnapshot = {
    address: '18446744073709551560', name: 'Synthetic pair',
    bodies: [1, 2, 3].map(id => ({ id, name: 'World ' + id, kind: 'Planet', scan: { event: 'Scan' } }))
  };
  const hits = indexedDiscoveries(system, [
    { bodyId: 1, bodyName: 'World 1', facet: 'discovery:rel_trojan', evidence: [{ pair: [1, 2] }, { pair: [1, 3] }] },
    { bodyId: 2, bodyName: 'World 2', facet: 'discovery:rel_trojan', evidence: [{ pair: [1, 2] }] },
    { bodyId: 3, bodyName: 'World 3', facet: 'discovery:rel_trojan', evidence: [{ pair: [1, 3] }] }
  ]);
  const highlights = systemHighlights(system, hits);
  assert.deepEqual(highlights.map(item => item.bodyName), ['World 1 + World 2', 'World 1 + World 3']);
  assert.equal(bodyDiscoveries(hits, 1).length, 2);
  assert.deepEqual(bodyDiscoveries(hits, 2)[0].evidence?.pair, [1, 2]);
  assert.deepEqual(bodyDiscoveries(hits, 3)[0].evidence?.pair, [1, 3]);
});

test('renderer ephemerides corroborate the synthetic native eclipse at its exact Unix epoch', () => {
  const address = '18446744073709551562';
  const scans = readFileSync(new URL('./fixtures/discovery-modeled-positive.jsonl', import.meta.url), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line.replace(/"SystemAddress":(\d+)/, '"SystemAddress":"$1"')))
    .filter(scan => scan.SystemAddress === address && scan.event === 'Scan');
  const system: SystemSnapshot = { address, name: 'Synthetic Eclipse Sample', bodies: scans.map(scan => ({
    id: scan.BodyID, name: scan.BodyName, kind: scan.StarType ? 'Star' : 'Planet', scan
  })) };
  const position = positionsAt(buildHierarchy(system), 1796349600123, 'linear', 1);
  const [far, near, observer] = [position.get(0)!, position.get(1)!, position.get(2)!];
  assert.ok(far && near && observer);
  assert.ok(Math.abs(far.x - observer.x + 1e9) < 1);
  assert.ok(Math.abs(near.x - observer.x + 6e8) < 1);
  assert.ok(Math.hypot(near.y - observer.y, near.z - observer.z) < 1);
  const overlap = {
    sourceId: 0, occluderId: 1,
    sourceRadiusRad: Math.asin(0.1), occluderRadiusRad: Math.asin(4 / 60), separationRad: 0
  };
  assert.ok(Math.abs(estimateEclipseCoverage(overlap) - (overlap.occluderRadiusRad / overlap.sourceRadiusRad) ** 2) < 1e-12);
  assert.equal(estimateEclipseCoverage({ ...overlap, separationRad: 0.2 }), 0);
  assert.equal(estimateEclipseCoverage({ ...overlap, occluderRadiusRad: 0.2 }), 1);
  assert.equal(formatDiscoveryMeasurement(2000, 'km'), '2,000 km');
  assert.equal(formatDiscoveryMeasurement(0.5, '×'), '0.5×');
});
