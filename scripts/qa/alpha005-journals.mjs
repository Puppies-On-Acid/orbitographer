import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { historicalSystem, mixedSystem, HISTORICAL_EPOCH } from '../../tests/fixtures/historicalOrbits.ts';

const newDirectory = process.argv[2];
if (!newDirectory) throw new Error('Provide a new directory for disposable ALPHA-005 test data.');
const root = resolve(newDirectory);
mkdirSync(root);
const journals = join(root, 'journals');
mkdirSync(journals);

function journalLine(event, address) {
  // Match journal syntax while preserving the exact 64-bit decimal literal.
  return JSON.stringify({ timestamp: HISTORICAL_EPOCH, ...event, SystemAddress: 'UINT64_ADDRESS' })
    .replace('"UINT64_ADDRESS"', address);
}

const historical = historicalSystem();
const mixed = mixedSystem();
const rows = [JSON.stringify({ timestamp: HISTORICAL_EPOCH, event: 'Fileheader', part: 1, gameversion: '3.7' })];
for (const system of [historical, mixed]) {
  rows.push(journalLine({ event: 'Location', StarSystem: system.name, Body: system.name + ' A', BodyID: 1 }, system.address));
  for (const record of system.bodies) rows.push(journalLine({
    ...record.scan, event: 'Scan', BodyName: record.name, StarSystem: system.name
  }, system.address));
}
writeFileSync(join(journals, 'Journal.210118120000.01.log'), rows.join('\n') + '\n', { flag: 'wx' });

const upgraded = mixed.bodies[2];
writeFileSync(join(root, 'later-scan.jsonl'), journalLine({
  ...upgraded.scan, timestamp: '2026-11-25T12:00:00Z', event: 'Scan',
  BodyName: upgraded.name, StarSystem: mixed.name, AscendingNode: 32, MeanAnomaly: 65
}, mixed.address) + '\n', { flag: 'wx' });
