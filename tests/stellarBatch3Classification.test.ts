import test from 'node:test';
import assert from 'node:assert/strict';
import { unusualStellarClass, S_TYPE_CODES, CARBON_CODES, WOLF_RAYET_CODES } from '../src/domain/unusualStellarFamilies.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { stellarScanFacts } from '../src/domain/stellarScan.ts';
import { bodyClassLabel } from '../src/domain/bodyKnowledge.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const star = (StarType: unknown, scan: Record<string, unknown> = {}): BodyRecord => ({ id: 1, name: 'Synthetic', kind: 'Star', scan: { StarType, ...scan } });

test('all thirteen batch-3 journal literals map exactly to their family', () => {
  assert.deepEqual([...S_TYPE_CODES], ['MS', 'S']);
  assert.deepEqual([...CARBON_CODES], ['CS', 'C', 'CN', 'CJ', 'CH', 'CHd']);
  assert.deepEqual([...WOLF_RAYET_CODES], ['W', 'WN', 'WNC', 'WC', 'WO']);
  for (const code of S_TYPE_CODES) assert.deepEqual(unusualStellarClass(code), { group: 'S-type', code });
  for (const code of CARBON_CODES) assert.deepEqual(unusualStellarClass(code), { group: 'Carbon', code });
  for (const code of WOLF_RAYET_CODES) assert.deepEqual(unusualStellarClass(code), { group: 'Wolf-Rayet', code });
});

test('precedence: whole literal wins; WC is Wolf–Rayet, MS is not M, CHd is not CH, WNC is not WN', () => {
  assert.equal(unusualStellarClass('WC')?.group, 'Wolf-Rayet');
  assert.equal(unusualStellarClass('C')?.group, 'Carbon');
  assert.equal(unusualStellarClass('WNC')?.code, 'WNC');
  assert.equal(unusualStellarClass('WN')?.code, 'WN');
  assert.equal(unusualStellarClass('CHd')?.code, 'CHd');
  assert.equal(unusualStellarClass('chd')?.code, 'CHd', 'case is not part of the type');
  assert.equal(unusualStellarClass('CH')?.code, 'CH');
  assert.equal(unusualStellarClass(' MS ')?.code, 'MS');
  assert.equal(unusualStellarClass('MS')?.group, 'S-type');
  // Near misses and unsupported literals are never guessed.
  for (const near of ['SC', 'M', 'MSS', 'WR', 'WCC', 'CHD2', 'CN1', 'Carbon', 'W_', 'CJS', 'T', 'TTS', 'H', '', 'C N']) {
    assert.equal(unusualStellarClass(near), null, near);
  }
  for (const missing of [undefined, null, 7, {}]) assert.equal(unusualStellarClass(missing as never), null);
});

test('appearance classifier: exact family colours, no M/C/W first-letter fallback', () => {
  const m = classifyAppearance(star('M')), ms = classifyAppearance(star('MS'));
  assert.notEqual(ms.color, m.color); assert.equal(ms.preset, 'MS');
  assert.notEqual(classifyAppearance(star('WC')).color, classifyAppearance(star('C')).color);
  for (const code of [...S_TYPE_CODES, ...CARBON_CODES, ...WOLF_RAYET_CODES]) {
    const a = classifyAppearance(star(code));
    assert.equal(a.family, 'star'); assert.equal(a.preset, code); assert.equal(a.approximate, true);
  }
  const wolfRayet = classifyAppearance(star('WO')).color, carbon = classifyAppearance(star('CN')).color;
  assert.ok((wolfRayet & 0xff) > (wolfRayet >> 16) - 20, 'WR swatch is blue-white');
  assert.ok((carbon >> 16) > (carbon & 0xff) * 2, 'carbon swatch is red/copper');
  // Previously accepted families are unchanged.
  assert.equal(classifyAppearance(star('M')).color, 0xff7048);
  assert.equal(classifyAppearance(star('G')).color, 0xffd58a);
  assert.equal(classifyAppearance(star('TTS')).preset, 'TTS');
});

test('missing data stays unknown: no invented MK designation, temperature, radius or mass', () => {
  for (const code of [...S_TYPE_CODES, ...CARBON_CODES, ...WOLF_RAYET_CODES]) {
    const source = star(code, { Subclass: 3, Luminosity: 'III' });
    const before = structuredClone(source);
    const facts = stellarScanFacts(source.scan);
    assert.equal(facts.starType, code); assert.equal(facts.subclass, 3); assert.equal(facts.luminosityClass, 'III');
    assert.equal(facts.spectralDesignation, null, code + ' never becomes an MK code');
    assert.equal(facts.temperatureK, null); assert.equal(facts.radiusMetres, null); assert.equal(facts.massSolar, null);
    assert.deepEqual(source, before);
  }
  const tree = buildHierarchy({ address: '42', name: 'x', bodies: [star('WNC'), { ...star('CHd'), id: 2 }, { ...star('MS'), id: 3 }] });
  assert.equal(bodyClassLabel(tree.nodes.get(1)!, tree.nodes), 'Wolf-Rayet Star (WNC)');
  assert.equal(bodyClassLabel(tree.nodes.get(2)!, tree.nodes), 'Carbon Star (CHd)');
  assert.equal(bodyClassLabel(tree.nodes.get(3)!, tree.nodes), 'S-type Star (MS)');
});
