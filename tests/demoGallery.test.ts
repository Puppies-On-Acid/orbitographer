import test from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_SYSTEMS, demoByAddress } from '../src/domain/demoGallery.ts';
import { STELLAR_RENDERED_FAMILIES } from '../src/domain/materialCatalog.ts';
import { DEFENSIVE_ONLY_PLANET_CLASSES, normalizeEnvironment, type PlanetClassKey } from '../src/domain/environment.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';

const PLANET_CLASSES: readonly PlanetClassKey[] = [
  'ammonia', 'earth', 'hmc', 'icy', 'metalRich', 'rocky', 'rockyIce',
  'water', 'gas1', 'gas2', 'gas3', 'gas4', 'gas5', 'ammoniaLife',
  'waterLife', 'waterGiant', 'helium', 'heliumRich'
];

test('sixteen discoverable synthetic systems cover all 49 rendered stellar literals', () => {
  // M5 Package D added Umbral Harbor and Hollow Cinder (ultracool lighting);
  // M5 Package E added Syzygy Veil (mutual eclipses); pre-M6 added Banded Choir (gas giants).
  assert.equal(DEMO_SYSTEMS.length, 16);
  const stellarTypes = new Set(DEMO_SYSTEMS.flatMap(s =>
    s.bodies.filter(b => b.kind === 'Star').map(b => String(b.scan.StarType))));
  assert.deepEqual([...stellarTypes].sort(), [...STELLAR_RENDERED_FAMILIES].sort());
  assert.ok(stellarTypes.has('WC') && stellarTypes.has('C') && stellarTypes.has('T') && stellarTypes.has('TTS'));
  assert.equal(stellarTypes.size, 49);
  for (const code of ['O', 'D', 'DA', 'DAB', 'DAO', 'DAZ', 'DAV', 'DB', 'DBZ', 'DBV', 'DO', 'DOV', 'DQ', 'DC', 'DCV', 'DX']) assert.ok(stellarTypes.has(code), code + ' in a batch-6 demo');
  for (const giant of ['K_OrangeGiant', 'M_RedGiant', 'M_RedSuperGiant']) assert.ok(stellarTypes.has(giant), giant + ' in Vermilion Reach');
  for (const supergiant of ['A_BlueWhiteSuperGiant', 'B_BlueWhiteSuperGiant', 'F_WhiteSuperGiant']) assert.ok(stellarTypes.has(supergiant));
});

test('synthetic gallery covers all eighteen observed planetary classes and no defensive-only class', () => {
  const samples = DEMO_SYSTEMS.flatMap(s => s.bodies.filter(b => b.kind === 'Planet'));
  const classes = new Set(samples.map(b => normalizeEnvironment(b.scan).planetClass));
  for (const kind of PLANET_CLASSES) assert.ok(classes.has(kind), 'missing demo planet class ' + kind);
  for (const kind of DEFENSIVE_ONLY_PLANET_CLASSES) assert.ok(!classes.has(kind), 'defensive-only class in a demo: ' + kind);
  assert.ok(samples.some(b => b.scan.Landable === true));
  assert.ok(samples.some(b => b.scan.Landable === false));
  assert.ok(samples.some(b => b.scan.TidalLock === true));
  assert.ok(samples.some(b => b.scan.TerraformState === 'Terraformable'));
  assert.ok(DEMO_SYSTEMS.some(s => s.bodies.some(b => b.kind === 'Unknown')), 'belt/unknown stress coverage');
  assert.ok(DEMO_SYSTEMS.some(s => s.bodies.some(b => Array.isArray(b.scan.Rings))), 'ring/belt coverage');
  assert.ok(DEMO_SYSTEMS.some(s => s.bodies.some(b => Array.isArray(b.scan.Parents) &&
    b.scan.Parents.some((parent: Record<string, number>) => Object.hasOwn(parent, 'Planet')))), 'moon coverage');
});

test('demo identities are unique decimal text and remain isolated from journal data', () => {
  const addresses = DEMO_SYSTEMS.map(s => s.address);
  assert.equal(new Set(addresses).size, addresses.length);
  for (const system of DEMO_SYSTEMS) {
    assert.match(system.address, /^\d{16}$/);
    assert.ok(BigInt(system.address) > BigInt(Number.MAX_SAFE_INTEGER));
    assert.match(system.name, / · DEMO$/);
    assert.equal(demoByAddress(system.address), system);
    const ids = system.bodies.map(b => b.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(system.bodies.length <= 25, 'bounded per-scene demo complexity');
    assert.equal(buildHierarchy(system).nodes.size, system.bodies.length);
  }
  assert.equal(demoByAddress('18446744073709551615'), undefined);
  assert.equal(demoByAddress('9007199254742998'), undefined);
});
