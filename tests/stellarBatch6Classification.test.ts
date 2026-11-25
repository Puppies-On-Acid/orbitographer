import test from 'node:test';
import assert from 'node:assert/strict';
import { whiteDwarfClass, WHITE_DWARF_CODES, WHITE_DWARF_APPEARANCE_COLOR } from '../src/domain/whiteDwarfs.ts';
import { unusualStellarClass } from '../src/domain/unusualStellarFamilies.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { stellarScanFacts } from '../src/domain/stellarScan.ts';
import { bodyClassLabel } from '../src/domain/bodyKnowledge.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const star = (StarType: unknown, scan: Record<string, unknown> = {}, id = 1): BodyRecord => ({ id, name: 'Synthetic', kind: 'Star', scan: { StarType, ...scan } });

test('exactly the fifteen Elite white-dwarf literals map, with their spectral interpretation', () => {
  assert.deepEqual([...WHITE_DWARF_CODES], ['D', 'DA', 'DAB', 'DAO', 'DAZ', 'DAV', 'DB', 'DBZ', 'DBV', 'DO', 'DOV', 'DQ', 'DC', 'DCV', 'DX']);
  for (const code of WHITE_DWARF_CODES) assert.equal(whiteDwarfClass(code)?.code, code);
  assert.equal(whiteDwarfClass(' dav ')?.code, 'DAV', 'case/whitespace are not part of the type');
  const atmosphere = Object.fromEntries(WHITE_DWARF_CODES.map(c => [c, whiteDwarfClass(c)!.atmosphere]));
  assert.deepEqual(atmosphere, { D: 'unspecified', DA: 'hydrogen', DAB: 'hydrogen-helium', DAO: 'hydrogen-ionized-helium', DAZ: 'hydrogen', DAV: 'hydrogen',
    DB: 'helium', DBZ: 'helium', DBV: 'helium', DO: 'ionized-helium', DOV: 'ionized-helium', DQ: 'carbon', DC: 'featureless', DCV: 'featureless', DX: 'uncertain' });
  assert.deepEqual(WHITE_DWARF_CODES.filter(c => whiteDwarfClass(c)!.variable), ['DAV', 'DBV', 'DOV', 'DCV']);
  assert.deepEqual(WHITE_DWARF_CODES.filter(c => whiteDwarfClass(c)!.metals), ['DAZ', 'DBZ']);
});

test('no collapse, no first-letter fallback and no astronomical-but-unlisted codes', () => {
  for (const near of ['O', 'WO', 'DZ', 'DBA', 'DQV', 'DAH', 'DAP', 'DA1', 'DA 1', 'DAVV', 'D_A', 'DD', 'C', 'X', 'N', 'H', '', 'WhiteDwarf']) {
    assert.equal(whiteDwarfClass(near), null, near);
  }
  for (const missing of [undefined, null, 7, {}]) assert.equal(whiteDwarfClass(missing as never), null);
  // DO/DOV are not ordinary O, DQ is not a Carbon giant, and no subtype becomes plain D.
  for (const code of WHITE_DWARF_CODES) {
    assert.equal(unusualStellarClass(code), null, code + ' is not a batch-3 family');
    assert.equal(classifyAppearance(star(code)).preset, code, code + ' keeps its own preset');
  }
  assert.equal(classifyAppearance(star('O')).preset, 'O');
  assert.notEqual(classifyAppearance(star('DO')).preset, classifyAppearance(star('O')).preset);
  assert.equal(classifyAppearance(star('WO')).preset, 'WO');
  assert.equal(classifyAppearance(star('DQ')).color, WHITE_DWARF_APPEARANCE_COLOR);
  assert.notEqual(classifyAppearance(star('DQ')).color, classifyAppearance(star('C')).color);
  // The ordinary O swatch and the accepted families are unchanged.
  assert.equal(classifyAppearance(star('O')).color, 0xa6c8ff);
  assert.equal(classifyAppearance(star('B')).color, 0xb1caff);
  assert.equal(classifyAppearance(star('N')).preset, 'N');
});

test('journal facts are preserved exactly; missing values stay unknown; no MK code invented for white dwarfs', () => {
  for (const code of [...WHITE_DWARF_CODES, 'O']) {
    const source = star(code, { Subclass: 4, Luminosity: code === 'O' ? 'Ia' : 'VII', SurfaceTemperature: 123456, Radius: 3.1e6, StellarMass: 1.31, RotationPeriod: -620.5, AxialTilt: -0.7, AbsoluteMagnitude: 11.2 });
    const before = structuredClone(source);
    const facts = stellarScanFacts(source.scan);
    assert.equal(facts.starType, code); assert.equal(facts.subclass, 4);
    assert.equal(facts.temperatureK, 123456, 'extreme temperature preserved'); assert.equal(facts.radiusMetres, 3.1e6, 'tiny radius preserved');
    assert.equal(facts.massSolar, 1.31); assert.equal(facts.rotationPeriodSec, -620.5, 'signed (retrograde) rotation preserved');
    assert.deepEqual(source, before, 'scan untouched');
    if (code !== 'O') assert.equal(facts.spectralDesignation, null, code + ' never becomes an MK code');
    const bare = stellarScanFacts(star(code).scan);
    assert.equal(bare.temperatureK, null); assert.equal(bare.radiusMetres, null); assert.equal(bare.massSolar, null);
    assert.equal(bare.rotationPeriodSec, null); assert.equal(bare.bolometricLuminositySolar, null);
  }
  const tree = buildHierarchy({ address: '18446744073709551615', name: 'x', bodies: [star('DOV'), star('O', {}, 2), star('DQ', {}, 3)] });
  assert.equal(tree.address, '18446744073709551615', 'exact 64-bit address text');
  assert.equal(bodyClassLabel(tree.nodes.get(1)!, tree.nodes), 'White Dwarf (DOV)');
  assert.equal(bodyClassLabel(tree.nodes.get(2)!, tree.nodes), 'O-Class Star');
  assert.equal(bodyClassLabel(tree.nodes.get(3)!, tree.nodes), 'White Dwarf (DQ)');
});
