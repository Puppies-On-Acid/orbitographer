import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DISCOVERY_THRESHOLDS, readDiscoveryPreferences, saveDiscoveryPreferences, validDiscoveryThreshold
} from '../src/domain/discoveryPreferences.ts';
import { DISCOVERY_CRITERIA } from '../src/domain/discoveryCriteria.ts';
import { contentsQuery } from '../src/domain/catalogContents.ts';

test('all discovery thresholds have unique keys and valid units and bounds', () => {
  assert.equal(DISCOVERY_CRITERIA.length, 37);
  assert.equal(new Set(DISCOVERY_THRESHOLDS.map(row => row.key)).size, DISCOVERY_THRESHOLDS.length);
  const known = new Set(DISCOVERY_CRITERIA.map(row => row.id));
  for (const row of DISCOVERY_THRESHOLDS) {
    assert.ok(known.has(row.facet), row.key);
    assert.ok(row.scale > 0 && Number.isFinite(row.scale));
    assert.ok(validDiscoveryThreshold(row.key, row.min));
    assert.ok(validDiscoveryThreshold(row.key, row.max));
    assert.ok(validDiscoveryThreshold(row.key, row.defaultValue));
    assert.ok(!validDiscoveryThreshold(row.key, row.min - 1));
    assert.ok(!validDiscoveryThreshold(row.key, row.max + 1));
    assert.ok(!validDiscoveryThreshold(row.key, String(row.defaultValue)));
    assert.ok(!validDiscoveryThreshold(row.key, NaN));
  }
});

test('discovery preferences persist overrides, recover individual invalid values and restore defaults', () => {
  let raw: string | null = null;
  const storage = { getItem: () => raw, setItem: (_: string, value: string) => { raw = value; } };
  assert.deepEqual(readDiscoveryPreferences(storage), {});
  assert.deepEqual(saveDiscoveryPreferences(storage, { cold: 35, largeLandable: 15000, unknown: 1 }), { cold: 35 });
  assert.deepEqual(readDiscoveryPreferences(storage), { cold: 35 });
  raw = '{"version":1,"values":{"tiny":450,"cold":"35","largeLandable":0,"unknown":1}}';
  assert.deepEqual(readDiscoveryPreferences(storage), { tiny: 450 });
  for (const malformed of ['{', 'null', '{"version":0,"values":{"cold":35}}', '{"version":1,"values":[]}']) {
    raw = malformed;
    assert.deepEqual(readDiscoveryPreferences(storage), {});
  }
  saveDiscoveryPreferences(storage, { cold: 35 });
  saveDiscoveryPreferences(storage, {});
  assert.deepEqual(readDiscoveryPreferences(storage), {});
});

test('Contents only passes criteria relevant to its active native facets', () => {
  const custom = { cold: 35, hotAxis: 0.2, hotTemperature: 1500 };
  assert.equal(contentsQuery([], 'all', custom), null);
  assert.deepEqual(contentsQuery(['discovery:rel_hot_jupiter', 'discovery:rel_guardian_site'], 'any', custom), {
    groups: [['discovery:rel_hot_jupiter'], ['discovery:rel_guardian_site']], matchAll: false,
    discoveryThresholds: { hotAxis: 0.2, hotTemperature: 1500 }
  });
  assert.deepEqual(contentsQuery(['discovery:tiny'], 'all', custom), {
    groups: [['discovery:tiny']], matchAll: true
  });
});
