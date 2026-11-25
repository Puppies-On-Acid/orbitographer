import test from 'node:test';
import assert from 'node:assert/strict';
import { hotSupergiantClass, HOT_SUPERGIANT_CODES } from '../src/domain/hotSupergiants.ts';
import { unusualStellarClass } from '../src/domain/unusualStellarFamilies.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { stellarScanFacts } from '../src/domain/stellarScan.ts';
import { bodyClassLabel } from '../src/domain/bodyKnowledge.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const star = (StarType: unknown, scan: Record<string, unknown> = {}, id = 1): BodyRecord => ({ id, name: 'Synthetic', kind: 'Star', scan: { StarType, ...scan } });

test('the three A/B/F supergiant journal literals map exactly', () => {
  assert.deepEqual([...HOT_SUPERGIANT_CODES], ['A_BlueWhiteSuperGiant', 'B_BlueWhiteSuperGiant', 'F_WhiteSuperGiant']);
  assert.deepEqual(hotSupergiantClass('A_BlueWhiteSuperGiant'), { code: 'A_BlueWhiteSuperGiant', spectral: 'A', name: 'A blue-white supergiant' });
  assert.equal(hotSupergiantClass('B_BlueWhiteSuperGiant')?.spectral, 'B');
  assert.equal(hotSupergiantClass('F_WhiteSuperGiant')?.spectral, 'F');
  assert.equal(hotSupergiantClass(' a_bluewhitesupergiant ')?.code, 'A_BlueWhiteSuperGiant', 'case/whitespace are not part of the type');
});

test('no first-letter fallback and no near-miss guessing', () => {
  for (const near of ['A', 'B', 'F', 'AeBe', 'A_BlueWhiteGiant', 'A_WhiteSuperGiant', 'F_BlueWhiteSuperGiant', 'B_WhiteSuperGiant',
    'B_SuperGiant', 'A_BlueWhiteSuperGiants', 'A BlueWhiteSuperGiant', 'K_OrangeGiant', 'M_RedSuperGiant', 'M_RedGiant', 'W', 'WN', '', 'Supergiant']) {
    assert.equal(hotSupergiantClass(near), null, near);
  }
  for (const missing of [undefined, null, 7, {}]) assert.equal(hotSupergiantClass(missing as never), null);
  // The supergiants are not batch-3 families either.
  for (const code of HOT_SUPERGIANT_CODES) assert.equal(unusualStellarClass(code), null);
});

test('appearance classifier: own swatch and preset, never the ordinary A/B/F initial', () => {
  for (const code of HOT_SUPERGIANT_CODES) {
    const a = classifyAppearance(star(code));
    assert.equal(a.family, 'star'); assert.equal(a.preset, code); assert.equal(a.approximate, true);
    assert.notEqual(a.color, classifyAppearance(star(code[0])).color, code + ' is not an ordinary ' + code[0]);
  }
  const b = classifyAppearance(star('B_BlueWhiteSuperGiant')).color, f = classifyAppearance(star('F_WhiteSuperGiant')).color;
  assert.ok((b & 0xff) > (b >> 16), 'B supergiant swatch is blue-white');
  assert.ok((f >> 16) > (f & 0xff), 'F supergiant swatch is warm ivory');
  // Previously accepted families are unchanged.
  assert.equal(classifyAppearance(star('A')).color, 0xdce7ff);
  assert.equal(classifyAppearance(star('B')).color, 0xb1caff);
  assert.equal(classifyAppearance(star('F')).color, 0xfff2d8);
  assert.equal(classifyAppearance(star('AeBe')).preset, 'AeBe');
  assert.equal(classifyAppearance(star('WN')).preset, 'WN');
});

test('journal facts are preserved exactly; missing values stay unknown; no MK code invented', () => {
  for (const code of HOT_SUPERGIANT_CODES) {
    const source = star(code, { Subclass: 2, Luminosity: 'Ia', SurfaceTemperature: 8500, Radius: 1.4e11, StellarMass: 19.5, RotationPeriod: -3.1e6, AxialTilt: 0.4 });
    const before = structuredClone(source);
    const facts = stellarScanFacts(source.scan);
    assert.equal(facts.starType, code); assert.equal(facts.subclass, 2); assert.equal(facts.luminosityClass, 'Ia');
    assert.equal(facts.temperatureK, 8500); assert.equal(facts.radiusMetres, 1.4e11); assert.equal(facts.massSolar, 19.5);
    assert.equal(facts.rotationPeriodSec, -3.1e6, 'signed (retrograde) rotation preserved');
    assert.equal(facts.spectralDesignation, null, code + ' never becomes an MK code');
    assert.deepEqual(source, before, 'scan untouched');
    const bare = stellarScanFacts(star(code).scan);
    assert.equal(bare.temperatureK, null); assert.equal(bare.radiusMetres, null); assert.equal(bare.massSolar, null);
    assert.equal(bare.subclass, null); assert.equal(bare.luminosityClass, null); assert.equal(bare.rotationPeriodSec, null);
    assert.equal(bare.bolometricLuminositySolar, null);
  }
  const tree = buildHierarchy({ address: '18446744073709551615', name: 'x', bodies: [star('A_BlueWhiteSuperGiant'), star('B_BlueWhiteSuperGiant', {}, 2), star('F_WhiteSuperGiant', {}, 3)] });
  assert.equal(tree.address, '18446744073709551615', 'exact 64-bit address text');
  assert.equal(bodyClassLabel(tree.nodes.get(1)!, tree.nodes), 'A-Class Blue-White Supergiant');
  assert.equal(bodyClassLabel(tree.nodes.get(2)!, tree.nodes), 'B-Class Blue-White Supergiant');
  assert.equal(bodyClassLabel(tree.nodes.get(3)!, tree.nodes), 'F-Class White Supergiant');
});
