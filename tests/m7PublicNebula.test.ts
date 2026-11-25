import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { catalogueFromRuntime, NEBULA_CATALOGUE_CREDIT } from '../src/domain/nebulaCatalogue.ts';

const raw = readFileSync(new URL('../src/data/nebulae/edastro-nebulae.v1.json', import.meta.url));
const parsed = JSON.parse(raw.toString('utf8'));

test('complete public runtime nebula catalogue is exact, local and fully credited', () => {
  const catalogue = catalogueFromRuntime(parsed);
  assert.equal(parsed.format, 'orbitographer-nebula-catalogue');
  assert.equal(parsed.formatVersion, 1);
  assert.equal(parsed.rows.length, 5875);
  assert.equal(parsed.credit, NEBULA_CATALOGUE_CREDIT);
  assert.equal(catalogue.entries.length, 5875);
  assert.deepEqual(parsed.counts, { real: 182, procgen: 166, planetary: 5527 });
  assert.equal(parsed.source.sha256, '862b9447a86fc6f3550bd4d752dfad45feaf1c1e8e8e6f0ced4e4b6aa42938e3');
  assert.equal(createHash('sha1').update('blob '+raw.length+'\0').update(raw).digest('hex'),
    'b7cb4c303576d612d9d05f5053cdf5d2003779af');
});

test('nebula runtime rejects tampering and incomplete catalogue snapshots', () => {
  const a = JSON.parse(JSON.stringify(parsed));
  a.rows.pop();
  assert.throws(() => catalogueFromRuntime(a));
  const b = JSON.parse(JSON.stringify(parsed));
  // The domain validator computes type totals from actual rows; it does not
  // trust or consume the redundant document-level count summary. The public
  // asset boundary separately checks that summary and pins exact JSON bytes.
  b.rows[0][5] = 'real';
  assert.throws(() => catalogueFromRuntime(b), /count/);
  const c = JSON.parse(JSON.stringify(parsed));
  c.credit = '';
  assert.throws(() => catalogueFromRuntime(c));
});
