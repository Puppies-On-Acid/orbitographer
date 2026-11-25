import test from 'node:test';
import assert from 'node:assert/strict';
import { coolGiantClass, COOL_GIANT_CODES } from '../src/domain/coolGiants.ts';
import { hotSupergiantClass } from '../src/domain/hotSupergiants.ts';
import { unusualStellarClass } from '../src/domain/unusualStellarFamilies.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { stellarScanFacts } from '../src/domain/stellarScan.ts';
import { bodyClassLabel } from '../src/domain/bodyKnowledge.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const star = (StarType: unknown, scan: Record<string, unknown> = {}, id = 1): BodyRecord => ({ id, name: 'Synthetic', kind: 'Star', scan: { StarType, ...scan } });

test('the three K/M giant journal literals map exactly', () => {
  assert.deepEqual([...COOL_GIANT_CODES], ['K_OrangeGiant', 'M_RedGiant', 'M_RedSuperGiant']);
  assert.deepEqual(coolGiantClass('K_OrangeGiant'), { code: 'K_OrangeGiant', spectral: 'K', size: 'giant', name: 'K orange giant' });
  assert.deepEqual(coolGiantClass('M_RedGiant'), { code: 'M_RedGiant', spectral: 'M', size: 'giant', name: 'M red giant' });
  assert.deepEqual(coolGiantClass('M_RedSuperGiant'), { code: 'M_RedSuperGiant', spectral: 'M', size: 'supergiant', name: 'M red supergiant' });
  assert.equal(coolGiantClass(' m_redsupergiant ')?.code, 'M_RedSuperGiant', 'case/whitespace are not part of the type');
});

test('no first-letter fallback, no giant/supergiant collapse and no near-miss guessing', () => {
  for (const near of ['K', 'M', 'MS', 'S', 'C', 'CN', 'K_OrangeSuperGiant', 'K_RedGiant', 'M_Giant', 'M_RedGiants', 'M_RedSupergiants',
    'M RedGiant', 'M_SuperGiant', 'RedGiant', 'A_BlueWhiteSuperGiant', 'F_WhiteSuperGiant', '', 'Giant']) {
    assert.equal(coolGiantClass(near), null, near);
  }
  for (const missing of [undefined, null, 7, {}]) assert.equal(coolGiantClass(missing as never), null);
  assert.notEqual(coolGiantClass('M_RedGiant')?.code, coolGiantClass('M_RedSuperGiant')?.code, 'giant and supergiant stay distinct');
  // Not batch-3 S/Carbon families and not batch-4 supergiants either.
  for (const code of COOL_GIANT_CODES) { assert.equal(unusualStellarClass(code), null); assert.equal(hotSupergiantClass(code), null); }
});

test('appearance classifier: own swatch and preset, never the K/M dwarf initial', () => {
  for (const code of COOL_GIANT_CODES) {
    const a = classifyAppearance(star(code));
    assert.equal(a.family, 'star'); assert.equal(a.preset, code); assert.equal(a.approximate, true);
    assert.notEqual(a.color, classifyAppearance(star(code[0])).color, code + ' is not an ordinary ' + code[0]);
  }
  assert.notEqual(classifyAppearance(star('M_RedGiant')).color, classifyAppearance(star('M_RedSuperGiant')).color);
  // Previously accepted families are unchanged.
  assert.equal(classifyAppearance(star('K')).color, 0xffae64);
  assert.equal(classifyAppearance(star('M')).color, 0xff7048);
  assert.equal(classifyAppearance(star('MS')).preset, 'MS');
  assert.equal(classifyAppearance(star('F_WhiteSuperGiant')).preset, 'F_WhiteSuperGiant');
});

test('journal facts are preserved exactly; missing values stay unknown; no MK code invented', () => {
  for (const code of COOL_GIANT_CODES) {
    const source = star(code, { Subclass: 3, Luminosity: 'Iab', SurfaceTemperature: 3600, Radius: 4.9e11, StellarMass: 16.2, RotationPeriod: -9.1e7, AxialTilt: -0.3 });
    const before = structuredClone(source);
    const facts = stellarScanFacts(source.scan);
    assert.equal(facts.starType, code); assert.equal(facts.subclass, 3); assert.equal(facts.luminosityClass, 'Iab');
    assert.equal(facts.temperatureK, 3600); assert.equal(facts.radiusMetres, 4.9e11); assert.equal(facts.massSolar, 16.2);
    assert.equal(facts.rotationPeriodSec, -9.1e7, 'signed (retrograde) rotation preserved');
    assert.equal(facts.spectralDesignation, null, code + ' never becomes an MK code');
    assert.deepEqual(source, before, 'scan untouched');
    const bare = stellarScanFacts(star(code).scan);
    assert.equal(bare.temperatureK, null); assert.equal(bare.radiusMetres, null); assert.equal(bare.massSolar, null);
    assert.equal(bare.subclass, null); assert.equal(bare.luminosityClass, null); assert.equal(bare.rotationPeriodSec, null);
    assert.equal(bare.bolometricLuminositySolar, null);
  }
  const tree = buildHierarchy({ address: '18446744073709551615', name: 'x', bodies: [star('K_OrangeGiant'), star('M_RedGiant', {}, 2), star('M_RedSuperGiant', {}, 3)] });
  assert.equal(tree.address, '18446744073709551615', 'exact 64-bit address text');
  assert.equal(bodyClassLabel(tree.nodes.get(1)!, tree.nodes), 'K-Class Orange Giant');
  assert.equal(bodyClassLabel(tree.nodes.get(2)!, tree.nodes), 'M-Class Red Giant');
  assert.equal(bodyClassLabel(tree.nodes.get(3)!, tree.nodes), 'M-Class Red Supergiant');
});
