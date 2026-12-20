import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import {
  bodyCommunityRows, communityFieldLabel, communitySummary, formatCommunityValue, formatStorage, missingInfoLines, utcDay
} from '../src/domain/communityData.ts';
import type { BodyKind, BodyRecord, SystemCommunity, SystemSnapshot } from '../src/domain/types.ts';
import { buildDrawnHierarchy, buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import {
  COMMUNITY_NETWORK_DISCLOSURE, communityFetchLine, communitySearchLine, searchResultDistanceLy, shouldAutoFetch, snapshotHasBody
} from '../src/domain/communityData.ts';
import { systemBodyCounts } from '../src/domain/bodyList.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

const base: SystemCommunity = {
  provider: 'spansh', status: 'stored', retrievedAt: '2026-12-15T10:00:00Z', sourceUpdatedAt: '2026-12-09T22:50:33Z',
  filledFields: 3, conflicts: 1, communityOnlyBodies: 2, identityConflicts: [], missingInfo: true,
  missing: { bodyCountUnknown: false, parentsMissing: 0, unscannedBodies: 0, fields: [] }
};

test('Values are shown faithfully in journal units, never filled or converted', () => {
  assert.equal(formatCommunityValue(149597870700), '1.4960e+11');
  assert.equal(formatCommunityValue(0.0023), '0.0023');
  assert.equal(formatCommunityValue(''), 'none', 'the journal empty string means none');
  assert.equal(formatCommunityValue(null), 'not recorded');
  assert.equal(formatCommunityValue(true), 'yes');
  assert.equal(formatCommunityValue([{ Name: 'CarbonDioxide', Percent: 80 }, { Name: 'Nitrogen', Percent: 20 }]),
    'CarbonDioxide 80%, Nitrogen 20%');
  assert.equal(formatCommunityValue([{ Star: 0 }]), 'Star 0');
  assert.equal(formatCommunityValue({ Ice: 0, Rock: 0.7, Metal: 0.3 }), 'Ice 0, Rock 0.7, Metal 0.3');
  assert.equal(communityFieldLabel('SurfaceGravity'), 'Surface gravity (m/s²)');
  assert.equal(communityFieldLabel('SomethingNew'), 'SomethingNew');
});

test('Summaries state the source, date and what was not drawn', () => {
  assert.equal(communitySummary(base),
    'Spansh data from 2026-12-15: 3 fields filled · 1 kept from your journal where Spansh differs · 2 bodies known only to Spansh, marked ◇ (hidden in Recorded Data Only).');
  assert.match(communitySummary({ ...base, status: 'none', retrievedAt: null }), /No Spansh data stored for this system; your journal record is incomplete/);
  assert.match(communitySummary({ ...base, status: 'none', missingInfo: false }), /nothing Spansh could add/);
  assert.equal(communitySummary({ ...base, status: 'notFound' }), 'Spansh has no record of this system (checked 2026-12-15).');
  assert.equal(utcDay(null), 'unknown');
  assert.equal(formatStorage(47_000), '45.9 KiB');
});

test('Missing-info reasons are one line per kind, however large the system', () => {
  // Shape of Graea Hypue TJ-Q d5-19 (2021 journals) after the false positives were removed.
  const lines = missingInfoLines({ ...base, status: 'none', missing: {
    bodyCountUnknown: false, bodiesMissing: { recorded: 47, known: 46 }, parentsMissing: 8, unscannedBodies: 1,
    fields: [{ field: 'MeanAnomaly', bodies: 59 }, { field: 'AscendingNode', bodies: 59 }]
  } });
  assert.deepEqual(lines, [
    'FSS found 47 stars and planets; 46 are in your journals',
    'Mean anomaly missing on 59 bodies',
    'Ascending node missing on 59 bodies',
    '8 parent bodies or barycentres have no journal record',
    '1 body known only from signals, never scanned'
  ]);
  assert.deepEqual(missingInfoLines({ ...base, missing: { ...base.missing, bodyCountUnknown: true } }),
    ['No FSS body count in your journals, so completeness cannot be checked']);
  assert.ok(lines.every(line => !/@|\bbody \d/.test(line)), 'no internal keys or body ids');
  const css = read('../src/ui/style.css');
  assert.match(css, /\.system-overview \{[^}]*max-height: 55%;[^}]*overflow-y: auto;/, 'the overview scrolls instead of pushing the body list out');
});

test('Inspector rows show filled values from the composed scan and both sides of a disagreement', () => {
  const rows = bodyCommunityRows(
    { filled: ['ReserveLevel', '@name'], conflicts: [{ key: 'MassEM', journal: 0.4, community: 0.5 }] },
    { ReserveLevel: 'PristineResources', MassEM: 0.4 }, 'Sys 17 barycentre', 'Barycentre');
  assert.deepEqual(rows.filled.map(r => [r.label, r.value]), [['Reserve level', 'PristineResources'], ['Name', 'Sys 17 barycentre']]);
  assert.deepEqual(rows.conflicts[0], { key: 'MassEM', label: 'Mass (Earth masses)', journal: '0.4', community: '0.5' });
});

test('Import sends raw file text; the webview never parses community JSON', () => {
  const settings = read('../src/ui/SettingsPanel.tsx');
  assert.match(settings, /importCommunityData\(await file\.text\(\)\)/);
  const block = settings.split('function CommunityDataSettings')[1].split('\nfunction ')[0];
  assert.doesNotMatch(block, /JSON\.parse/);
  assert.match(settings, /setting="community-data"/);
  assert.match(settings, /Off · journal data only, no internet/, 'P3: off states that nothing connects');
});

test('Community values reach the inspector and overview only through labelled views', () => {
  const app = read('../src/ui/App.tsx');
  assert.match(app, /<BodyCommunityDetails body=\{selected\} \/>/);
  assert.match(app, /onCommunityDataChanged=\{reloadForCommunityData\}/);
  assert.match(read('../src/ui/SystemOverview.tsx'), /<SystemCommunitySummary system=\{system\} fetch=\{communityFetch\} \/>/);
  const view = read('../src/ui/CommunityDataView.tsx');
  assert.match(view, /Never counted in your records/);
  assert.match(view, /your journal value is used/);
});

// Bodies known only from community data.
const orbit = (parents: object[], extra: object = {}) => ({
  Parents: parents, SemiMajorAxis: 1.0e10, Eccentricity: 0.01, OrbitalInclination: 1, Periapsis: 10,
  AscendingNode: 20, OrbitalPeriod: 1.0e6, MeanAnomaly: 30, MeanAnomalyTimestamp: '2026-12-01T00:00:00Z', ...extra
});
const journalBody = (id: number, name: string, kind: BodyKind, scan: object): BodyRecord =>
  ({ id, name, kind, scan: { event: 'Scan', ...scan } });
const spanshBody = (id: number, name: string, kind: BodyKind, scan: object): BodyRecord =>
  ({ id, name, kind, scan: { ...scan }, community: { filled: ['@name', '@kind'], conflicts: [], communityOnly: true } });

function p2bSystem(): SystemSnapshot {
  return {
    address: '9370295291', name: 'Sys',
    bodies: [
      journalBody(0, 'Sys A', 'Star', { StarType: 'K', Radius: 5e8 }),
      // Orbits barycentre 4, which the journal never recorded.
      journalBody(5, 'Sys 1', 'Planet', orbit([{ Null: 4 }, { Star: 0 }], { PlanetClass: 'Icy body' })),
      journalBody(6, 'Sys 2', 'Planet', orbit([{ Null: 4 }, { Star: 0 }], { PlanetClass: 'Rocky body' }))
    ],
    communityBodies: [
      spanshBody(4, 'Sys 1-2 barycentre', 'Barycentre', orbit([{ Star: 0 }])),
      spanshBody(9, 'Sys 3', 'Planet', orbit([{ Star: 0 }], { PlanetClass: 'Water world' })),
      // Journal wins: same id as a journal body, and a journal-referenced id of another kind.
      spanshBody(5, 'Other 5', 'Planet', orbit([{ Star: 7 }])),
      spanshBody(4, 'Sys 4', 'Planet', orbit([{ Star: 0 }]))
    ]
  };
}

test('The journal tree never sees community bodies; the drawn tree adds them marked', () => {
  const system = p2bSystem();
  const journal = buildHierarchy(system);
  assert.equal(journal.nodes.get(9), undefined);
  assert.equal(journal.nodes.get(4)?.inferred, true, 'barycentre 4 stays an unscanned reference');
  assert.equal(positionsAt(journal, Date.parse('2026-12-02T00:00:00Z'), 'linear', 1).get(5), null,
    'without community data the planet under barycentre 4 cannot be placed');

  const drawn = buildDrawnHierarchy(system);
  const bary = drawn.nodes.get(4)!;
  assert.deepEqual([bary.name, bary.kind, bary.inferred, bary.communityOnly], ['Sys 1-2 barycentre', 'Barycentre', false, true]);
  assert.equal(bary.parentId, 0);
  assert.equal(drawn.nodes.get(9)?.communityOnly, true);
  assert.equal(drawn.nodes.get(9)?.parentId, 0);
  const at = positionsAt(drawn, Date.parse('2026-12-02T00:00:00Z'), 'linear', 1);
  assert.ok(at.get(5) && at.get(9), 'the community barycentre orbit places journal planets; community planets are placed');
  assert.deepEqual(systemBodyCounts(drawn), systemBodyCounts(journal), 'counts never include community bodies, whichever tree');
});

test('Journal evidence always wins over community bodies', () => {
  const drawn = buildDrawnHierarchy(p2bSystem());
  const five = drawn.nodes.get(5)!;
  assert.deepEqual([five.name, five.communityOnly, five.parentId], ['Sys 1', undefined, 4], 'a journal body is never replaced or re-parented');
  assert.equal(drawn.nodes.get(4)?.kind, 'Barycentre', 'a community body of another kind never takes a journal-referenced id');
  assert.equal(drawn.nodes.get(7), undefined, 'evidence from an ignored community body adds nothing');
  assert.equal([...drawn.nodes.values()].filter(node => node.communityOnly).length, 2);
  const plain = { ...p2bSystem(), communityBodies: undefined };
  assert.deepEqual([...buildDrawnHierarchy(plain).nodes.keys()].sort(), [...buildHierarchy(plain).nodes.keys()].sort(),
    'identical to the journal tree without community bodies');
});

test('A selected community body survives a refresh; claims stay on the journal tree', () => {
  const system = p2bSystem();
  assert.equal(snapshotHasBody(system, 9), true);
  assert.equal(snapshotHasBody(system, 5), true);
  assert.equal(snapshotHasBody(system, 77), false);
  assert.equal(snapshotHasBody(system, null), false);
  const app = read('../src/ui/App.tsx');
  for (const claim of ['systemBodyCounts(journalTree)', 'screenSystemInteractions(journalTree)',
    'forecastPotentialOverlaps(\n        journalTree', 'forecastPairRecurrences(\n        journalTree',
    'localClosestApproachAfter(\n        journalTree', 'physicalPairSeparationAt(\n      journalTree'])
    assert.ok(app.includes(claim), claim);
  assert.match(app, /recordedDataOnly \|\| !system\.communityBodies\?\.length \? journalTree : buildDrawnHierarchy\(system\)/,
    'Recorded Data Only shows journal data only');
  assert.match(read('../src/ui/BodyHierarchy.tsx'), /data-community-only=\{node\.communityOnly/, 'list rows are marked');
  assert.match(read('../src/ui/CommunityDataView.tsx'), /never counted as scanned or discovered/, 'the inspector says what it is');
});

// Live requests.
test('An incomplete system without a stored answer asks Spansh automatically, nothing else does', () => {
  const system = (community?: Partial<SystemCommunity>): SystemSnapshot =>
    ({ address: '1', name: 'Sys', bodies: [], ...(community ? { community: { ...base, ...community } } : {}) });
  assert.equal(shouldAutoFetch(system()), false, 'off: the native side attaches no community data');
  assert.equal(shouldAutoFetch(system({ status: 'none', missingInfo: true })), true);
  assert.equal(shouldAutoFetch(system({ status: 'none', missingInfo: false })), false, 'complete journal record');
  assert.equal(shouldAutoFetch(system({ status: 'stored', missingInfo: true })), false, 'never re-requested on revisit');
  assert.equal(shouldAutoFetch(system({ status: 'notFound', missingInfo: true })), false, 'a stored "not found" counts as an answer');
  assert.equal(communityFetchLine({ kind: 'idle' }), null);
  assert.match(communityFetchLine({ kind: 'fetching' })!, /Asking Spansh/);
  assert.match(communityFetchLine({ kind: 'waiting' })!, /request limits/);
  assert.equal(communityFetchLine({ kind: 'failed', message: 'Could not connect to Spansh.' }), 'Spansh request failed: Could not connect to Spansh.');
});

test('The settings say exactly what is sent, and off means no internet', () => {
  assert.match(COMMUNITY_NETWORK_DISCLOSURE, /only the system's address/);
  assert.match(COMMUNITY_NETWORK_DISCLOSURE, /IP address/);
  assert.match(COMMUNITY_NETWORK_DISCLOSURE, /Nothing from your journals, and no commander name, is ever sent/);
  assert.match(COMMUNITY_NETWORK_DISCLOSURE, /Off: Orbitographer never connects to the internet/);
  assert.match(COMMUNITY_NETWORK_DISCLOSURE, /one request per second and ten per minute/);
  const settings = read('../src/ui/SettingsPanel.tsx');
  assert.match(settings, /data-community-disclosure>\{COMMUNITY_NETWORK_DISCLOSURE\}/);
  assert.doesNotMatch(settings, /nothing is downloaded/, 'the P2 wording is gone');
});

test('The webview never talks to the network; live.rs holds the only Spansh URL', () => {
  const conf = JSON.parse(read('../src-tauri/tauri.conf.json'));
  for (const csp of [conf.app.security.csp, conf.app.security.devCsp]) assert.doesNotMatch(csp, /spansh|https:/, 'CSP unchanged');
  const sources = (dir: string): string[] => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })
    .flatMap(entry => entry.isDirectory() ? sources(`${dir}${entry.name}/`) : [`${dir}${entry.name}`]);
  const web = sources('../src/').filter(file => /\.(ts|tsx)$/.test(file));
  assert.ok(web.length > 100);
  // Credit and help text may name the site; no web source holds an API URL or requests anything itself.
  for (const file of web) assert.doesNotMatch(read(file), /https?:\/\/[^'"\s]*spansh|\bfetch\(\s*['"`]https?:/, file);
  const native = sources('../src-tauri/src/').filter(file => file.endsWith('.rs') && read(file).includes('spansh.co.uk/api'));
  assert.deepEqual(native, ['../src-tauri/src/external_data/live.rs']);
  const reqwestUsers = sources('../src-tauri/src/').filter(file => file.endsWith('.rs') && /\breqwest::/.test(read(file)));
  assert.deepEqual(reqwestUsers, ['../src-tauri/src/external_data/live.rs'], 'one HTTP client module');
  const view = read('../src/ui/CommunityDataView.tsx');
  assert.match(view, /fetchCommunityData\(address, refresh\)/);
  assert.match(view, /shouldAutoFetch\(system\)/);
});

// Spansh search and unvisited systems.
test('A community-only system says it is not in your journals', () => {
  const only = { ...base, status: 'stored' as const, retrievedAt: '2026-12-16T05:00:00Z', communityOnlySystem: true, communityOnlyBodies: 39, missingInfo: false };
  assert.equal(communitySummary(only), 'Not in your journals: everything in this system comes from Spansh (39 bodies, data from 2026-12-16).');
  assert.match(communitySummary({ ...only, communityOnlyBodies: 0 }), /position but no bodies/);
  assert.equal(shouldAutoFetch({ address: '1', name: 'S', bodies: [], community: only }), false, 'opening it never triggers a fetch');
  const overview = read('../src/ui/SystemOverview.tsx');
  assert.match(overview, /communityOnly \? '◇ Spansh community data · not in your journals'/);
  assert.match(overview, /\{!communityOnly && <p className="overview-counts"/, 'journal counts are not shown');
  assert.match(overview, /\{!communityOnly && <dl className="overview-dates"/, 'journal dates are not shown');
  assert.match(overview, /fromSpansh \? 'Position \(from Spansh\)' : 'StarPos \(recorded\)'/, 'a Spansh position is never called a StarPos');
});

test('Search lines and distances never guess', () => {
  const found = (count: number, n: number) => ({ outcome: 'found' as const, count,
    results: Array.from({ length: n }, (_, i) => ({ address: String(i), name: 'S' + i, x: 0, y: 0, z: 0, inCatalogue: false, stored: false })) });
  assert.equal(communitySearchLine(null, true), 'Searching Spansh…');
  assert.equal(communitySearchLine(null, false), null);
  assert.equal(communitySearchLine(found(0, 0), false), 'Spansh found no matching systems.');
  assert.equal(communitySearchLine(found(3, 3), false), null);
  assert.equal(communitySearchLine(found(42, 10), false), '10 of 42 matches shown; refine the name to narrow them.');
  assert.match(communitySearchLine(found(10000, 10), false)!, /10 of 10,000\+/);
  assert.match(communitySearchLine({ outcome: 'rateLimited', count: 0, results: [], retryAfterMs: 400 }, false)!, /request limits/);
  assert.equal(communitySearchLine({ outcome: 'invalid', count: 0, results: [], message: 'Type at least two characters to search Spansh.' }, false),
    'Type at least two characters to search Spansh.');
  const position = { sourceEvent: 'FSDJump', observedAt: '2026-01-01T00:00:00Z', journalFile: 'J.log', conflictDetected: false };
  assert.equal(searchResultDistanceLy({ address: '1', galacticPosition: { x: 0, y: 0, z: 0, ...position } }, { x: 3, y: 4, z: 0 }), 5);
  assert.equal(searchResultDistanceLy({ address: '1', galacticPosition: null }, { x: 3, y: 4, z: 0 }), null, 'no position, no distance');
  assert.equal(searchResultDistanceLy({ address: '1', galacticPosition: { x: 0, y: 0, z: 0, ...position } }, { x: Number.NaN, y: 0, z: 0 }), null);
});

test('Search is a separate panel, only while on, and sends text only on Search', () => {
  assert.match(COMMUNITY_NETWORK_DISCLOSURE, /sends the text you type, only when you press Search/);
  const masthead = read('../src/ui/Masthead.tsx');
  assert.match(masthead, /actions=\{desktop && spansh \? <SpanshSearch viewing=\{spansh\.viewing\} onOpen=\{spansh\.onOpen\}\/> : undefined\}/,
    'the button sits in the picker row, after the contents filter');
  assert.match(read('../src/ui/SystemPicker.tsx'), /<\/button>\n    <\/div>\n    \{actions\}/);
  const css = read('../src/ui/style.css');
  assert.match(css, /\.spansh-search-button(?:, \.settings-button)? \{[^}]*height: var\(--ob-control\);[^}]*border: 1px solid var\(--ob-border\);[^}]*background: var\(--ob-panel-sunken\);/,
    'styled like the contents filter beside it');
  assert.doesNotMatch(read('../src/ui/CommunityDataView.tsx'), /className="tool-button spansh-search-button"/);
  const app = read('../src/ui/App.tsx');
  assert.match(app, /spansh=\{communityEnabled \? \{ viewing: system, onOpen: address => void openSystem\(address\) \} : undefined\}/);
  const view = read('../src/ui/CommunityDataView.tsx');
  const panel = view.split('export function SpanshSearch')[1].split('\nexport function ')[0];
  assert.match(panel, /onSubmit=\{event => \{ event\.preventDefault\(\); void submit\(\); \}\}/);
  assert.equal((panel.match(/searchCommunitySystems\(/g) ?? []).length, 1, 'one search call, from submit');
  assert.doesNotMatch(panel.split('const submit')[0], /searchCommunitySystems/, 'never from typing');
  assert.match(panel, /result\.inCatalogue \|\| result\.stored/, 'journal or stored results open without a request');
  const picker = read('../src/ui/SystemPicker.tsx');
  assert.match(picker, /storedCommunitySystems\(search\)/);
  assert.match(picker, /if \(!desktop \|\| !search \|\| filtering\) \{ setStored\(\[\]\); return; \}/);
  assert.match(picker, /Stored from Spansh · not in your journals/);
  assert.doesNotMatch(picker, /searchCommunitySystems/, 'the picker never asks Spansh');
});

test('The user can choose where community data is stored, as for the catalogue and material cache', () => {
  const settings = read('../src/ui/SettingsPanel.tsx');
  assert.match(settings, /communityDataLocation\('choose'\)/);
  assert.match(settings, /\{status\.customLocation && <button[^>]*>?[\s\S]{0,240}communityDataLocation\('default'\)/);
  assert.match(settings, /data-community-location>\{status\.location\}/);
  const main = read('../src-tauri/src/main.rs');
  assert.match(main, /async fn community_data_location\(/);
  assert.match(main, /pick_folder_dialog\(app, "Choose a folder for community data \(Spansh\)", current\)/);
  const service = read('../src-tauri/src/external_data/service.rs');
  assert.match(service, /persist_noclobber\(to\)/, 'never overwrites a file');
  assert.match(service, /PRAGMA integrity_check/, 'the copy is verified');
  assert.match(service, /merge_from\(&from\)/, 'an existing store is merged, not silently adopted');
});
