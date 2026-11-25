import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStellarJournalLine, stellarJournalIntake, stellarScanFacts } from '../src/domain/stellarScan.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { buildBodyReport } from '../src/domain/bodyKnowledge.ts';

const m7Scan = {
  event: 'Scan', timestamp: '2026-11-16T20:17:18Z', ScanType: 'AutoScan',
  StarSystem: 'Eidaik ZZ-W d2-5', BodyName: 'Eidaik ZZ-W d2-5 B',
  SystemAddress: '182192115099', BodyID: 4, StarType: 'M', Subclass: 7,
  Luminosity: 'Va', StellarMass: 0.246094, Radius: 294772448,
  AbsoluteMagnitude: 10.494858, Age_MY: 3238, SurfaceTemperature: 2409,
  RotationPeriod: 165275.407228, AxialTilt: 0
};

test('M7Va Scan is preserved as an exact journal-sourced designation', () => {
  const got = stellarJournalIntake(m7Scan)!;
  assert.equal(got.systemAddress, '182192115099');
  assert.equal(got.bodyId, 4);
  assert.equal(got.scanType, 'AutoScan');
  assert.equal(got.facts.spectralDesignation, 'M7Va');
  assert.equal(got.facts.starType, 'M');
  assert.equal(got.facts.subclass, 7);
  assert.equal(got.facts.luminosityClass, 'Va');
  assert.equal(got.facts.massSolar, 0.246094);
  assert.equal(got.facts.radiusMetres, 294772448);
  assert.equal(got.facts.temperatureK, 2409);
  assert.equal(got.facts.absoluteMagnitude, 10.494858);
  assert.equal(got.facts.ageMyr, 3238);
  assert.equal(got.facts.rotationPeriodSec, 165275.407228);
  assert.ok(got.facts.bolometricLuminositySolar! > 0.005);
  assert.ok(got.facts.bolometricLuminositySolar! < 0.006);
});

test('raw journal parser preserves unsigned 64-bit SystemAddress exactly', () => {
  const got = parseStellarJournalLine('{"event":"Scan","StarType":"G","Subclass":2,"Luminosity":"V","SystemAddress":18446744073709551610,"BodyID":7}')!;
  assert.equal(got.systemAddress, '18446744073709551610');
  assert.equal(got.facts.spectralDesignation, 'G2V');
  assert.equal(stellarJournalIntake({ ...m7Scan, SystemAddress: 9007199254740992 })?.systemAddress, null);
  assert.equal(stellarJournalIntake({ ...m7Scan, SystemAddress: '18446744073709551616' })?.systemAddress, null);
});

test('missing or invalid spectral evidence never creates a made-up MK designation', () => {
  assert.equal(stellarScanFacts({ StarType: 'M', Luminosity: 'Va' }).spectralDesignation, null);
  assert.equal(stellarScanFacts({ StarType: 'M', Subclass: 1.5, Luminosity: 'Va' }).spectralDesignation, null);
  assert.equal(stellarScanFacts({ StarType: 'N', Subclass: 7, Luminosity: 'Va' }).spectralDesignation, null);
  assert.equal(stellarScanFacts({ StarType: 'DA', Subclass: 2, Luminosity: 'V' }).spectralDesignation, null);
  assert.equal(stellarScanFacts({ StarType: 'K_OrangeGiant', Subclass: 2, Luminosity: 'III' }).spectralDesignation, null);
  assert.equal(stellarScanFacts({ StarType: 'M', Subclass: 7, Radius: 0, SurfaceTemperature: 2409 }).bolometricLuminositySolar, null);
  assert.equal(stellarScanFacts({ StarType: 'M', Subclass: 7, Radius: 294772448 }).bolometricLuminositySolar, null);
});

test('intake rejects non-scan/non-star events and retains honest unknown fields', () => {
  assert.equal(stellarJournalIntake({ event: 'Scan', PlanetClass: 'Rocky body' }), null);
  assert.equal(stellarJournalIntake({ event: 'ScanBaryCentre', StarType: 'M' }), null);
  assert.equal(stellarJournalIntake(null), null);
  const partial = stellarJournalIntake({ event: 'Scan', StarType: 'M', BodyName: 'Unknown' })!;
  assert.equal(partial.systemAddress, null);
  assert.equal(partial.bodyId, null);
  assert.equal(partial.facts.spectralDesignation, null);
  assert.equal(partial.facts.bolometricLuminositySolar, null);
  assert.throws(() => parseStellarJournalLine('{bad json'));
});

test('existing inspector exposes combined stellar designation and derived luminosity', () => {
  const tree = buildHierarchy({ address: '182192115099', name: 'Eidaik ZZ-W d2-5', bodies: [
    { id: 4, name: 'Eidaik ZZ-W d2-5 B', kind: 'Star', scan: m7Scan }
  ] });
  const facts = buildBodyReport(tree.nodes.get(4)!, tree).sections
    .find(section => section.title === 'PHYSICAL CHARACTERISTICS')!.facts;
  assert.equal(facts.find(fact => fact.label === 'Spectral designation (journal)')?.value, 'M7Va');
  assert.ok(facts.some(fact => fact.label === 'Bolometric luminosity (derived)' &&
    fact.value.includes('solar luminosities')));
});
