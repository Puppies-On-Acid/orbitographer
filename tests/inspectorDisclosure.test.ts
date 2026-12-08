// Issue #178 B: Body Inspector sections remember expanded/collapsed per body category.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EMPTY_INSPECTOR_SECTIONS, decodeInspectorSections, encodeInspectorSections, inspectorScope, sectionId, sectionOpen,
  validSectionId, withSection, INSPECTOR_SECTIONS_KEY
} from '../src/domain/inspectorDisclosure.ts';
import type { BodyNode } from '../src/domain/types.ts';

const node = (kind: BodyNode['kind'], name = 'X', extra: Partial<BodyNode> = {}) =>
  ({ id: 1, name, kind, parentId: null, scan: {}, children: [], ...extra }) as unknown as BodyNode;

test('#178 B: categories: stars, planets and moons shared, barycentres, belts, other (no guessing)', () => {
  assert.equal(inspectorScope(node('Star')), 'star');
  assert.equal(inspectorScope(node('Planet')), 'planet');
  assert.equal(inspectorScope(node('Barycentre')), 'barycentre');
  assert.equal(inspectorScope(node('Unknown', 'Deep A Belt Cluster 2')), 'belt');
  assert.equal(inspectorScope(node('Unknown', 'Foo')), 'other');
});

test('#178 B: a saved choice wins over the default; untouched sections keep their default', () => {
  const orbital = sectionId.report('ORBITAL MECHANICS');
  let prefs = withSection(EMPTY_INSPECTOR_SECTIONS, 'planet', orbital, false);
  assert.equal(sectionOpen(prefs, 'planet', orbital, true), false, 'collapsed is remembered');
  assert.equal(sectionOpen(prefs, 'star', orbital, true), true, 'other categories are independent');
  assert.equal(sectionOpen(prefs, 'planet', sectionId.rawJournal, false), false, 'unconfigured keeps its default');
  prefs = withSection(prefs, 'planet', sectionId.rawJournal, true);
  assert.equal(sectionOpen(prefs, 'planet', sectionId.rawJournal, false), true, 'expanded is remembered too');
  assert.equal(withSection(prefs, 'planet', orbital, false), prefs, 'no change returns the same object');
});

test('#178 B: preferences survive a restart round trip and absent sections keep their state', () => {
  let prefs = withSection(EMPTY_INSPECTOR_SECTIONS, 'planet', sectionId.report('RINGS'), false);
  prefs = withSection(prefs, 'system', sectionId.encounters, true);
  const restored = decodeInspectorSections(encodeInspectorSections(prefs));
  assert.deepEqual(restored, prefs);
  // A body without rings never writes anything for RINGS; the choice is still there.
  assert.equal(sectionOpen(restored, 'planet', sectionId.report('RINGS'), true), false);
});

test('#178 B: malformed, older or hostile stored data is dropped safely', () => {
  for (const text of [null, '', 'not json', '[]', '{"version":0,"scopes":{}}', '{"version":1,"scopes":[]}'])
    assert.deepEqual(decodeInspectorSections(text), {});
  const decoded = decodeInspectorSections(JSON.stringify({ version: 1, scopes: {
    planet: { 'report:ORBITAL MECHANICS': false, 'bad id <script>': true, 'records': 'yes' },
    galaxy: { records: true }, star: [] } }));
  assert.deepEqual(decoded, { planet: { 'report:ORBITAL MECHANICS': false } });
  const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => ['discovery:G' + i, true]));
  assert.equal(Object.keys(decodeInspectorSections(JSON.stringify({ version: 1, scopes: { planet: many } })).planet!).length, 64);
  assert.equal(validSectionId('x'.repeat(81)), false);
  // At the bound a new choice evicts the oldest instead of being refused.
  let full = EMPTY_INSPECTOR_SECTIONS;
  for (let i = 0; i < 64; i++) full = withSection(full, 'planet', 'discovery:G' + i, true);
  const next = withSection(full, 'planet', sectionId.rawJournal, true);
  assert.equal(Object.keys(next.planet!).length, 64);
  assert.equal(sectionOpen(next, 'planet', sectionId.rawJournal, false), true);
  assert.equal(next.planet!['discovery:G0'], undefined, 'the oldest choice was forgotten');
});

test('#178 B: every inspector disclosure group uses the remembered state; reset covers the key', () => {
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  for (const id of ['sectionId.records', 'sectionId.modelNotes', 'sectionId.interactions', 'sectionId.gggEvidence',
    'sectionId.rawJournal', 'sectionId.discovery(group)', 'sectionId.report(section.title)'])
    assert.ok(app.includes('disclosure(scope, ' + id), id);
  assert.ok(app.includes("disclosure('system', sectionId.encounters, false)"), 'encounters are system-wide');
  // No inspector <details> keeps a hard-coded open state.
  assert.doesNotMatch(app, /<details key=\{group\} className="inspector-group span-full" open>/);
  const storage = readFileSync(new URL('../src/ui/inspectorSectionStorage.ts', import.meta.url), 'utf8');
  assert.match(storage, /if \(next === open\) return;/, 'a programmatic toggle never stores a default');
  assert.match(storage, /useEffect\(\(\) => \{ if \(prefs !== loaded\.current\) writeStorage\(prefs\); \}, \[prefs\]\);/);
  assert.doesNotMatch(storage, /setPrefs\([\s\S]{0,200}writeStorage/, 'no storage write inside a state updater');
  const reset = readFileSync(new URL('../src/ui/installerPreferences.ts', import.meta.url), 'utf8');
  assert.match(reset, /INSPECTOR_SECTIONS_KEY\]\) localStorage\.removeItem\(key\)/);
  assert.equal(INSPECTOR_SECTIONS_KEY, 'orbitographer.inspectorSections');
});
