// Body Inspector sections remember expanded/collapsed per body category.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EMPTY_INSPECTOR_SECTIONS, decodeInspectorSections, encodeInspectorSections, inspectorScope, sectionId, sectionOpen,
  validSectionId, withSection, INSPECTOR_SECTIONS_KEY,
  EMPTY_INSPECTOR_ORDER, INSPECTOR_ORDER_KEY, arrangeSections, columnStarts, decodeInspectorOrder, encodeInspectorOrder, moveSection, withOrder
} from '../src/domain/inspectorDisclosure.ts';
import type { BodyNode } from '../src/domain/types.ts';

const node = (kind: BodyNode['kind'], name = 'X', extra: Partial<BodyNode> = {}) =>
  ({ id: 1, name, kind, parentId: null, scan: {}, children: [], ...extra }) as unknown as BodyNode;

test('Categories: stars, planets and moons shared, barycentres, belts, other (no guessing)', () => {
  assert.equal(inspectorScope(node('Star')), 'star');
  assert.equal(inspectorScope(node('Planet')), 'planet');
  assert.equal(inspectorScope(node('Barycentre')), 'barycentre');
  assert.equal(inspectorScope(node('Unknown', 'Deep A Belt Cluster 2')), 'belt');
  assert.equal(inspectorScope(node('Unknown', 'Foo')), 'other');
});

test('A saved choice wins over the default; untouched sections keep their default', () => {
  const orbital = sectionId.report('ORBITAL MECHANICS');
  let prefs = withSection(EMPTY_INSPECTOR_SECTIONS, 'planet', orbital, false);
  assert.equal(sectionOpen(prefs, 'planet', orbital, true), false, 'collapsed is remembered');
  assert.equal(sectionOpen(prefs, 'star', orbital, true), true, 'other categories are independent');
  assert.equal(sectionOpen(prefs, 'planet', sectionId.rawJournal, false), false, 'unconfigured keeps its default');
  prefs = withSection(prefs, 'planet', sectionId.rawJournal, true);
  assert.equal(sectionOpen(prefs, 'planet', sectionId.rawJournal, false), true, 'expanded is remembered too');
  assert.equal(withSection(prefs, 'planet', orbital, false), prefs, 'no change returns the same object');
});

test('Preferences survive a restart round trip and absent sections keep their state', () => {
  let prefs = withSection(EMPTY_INSPECTOR_SECTIONS, 'planet', sectionId.report('RINGS'), false);
  prefs = withSection(prefs, 'system', sectionId.encounters, true);
  const restored = decodeInspectorSections(encodeInspectorSections(prefs));
  assert.deepEqual(restored, prefs);
  // A body without rings never writes anything for RINGS; the choice is still there.
  assert.equal(sectionOpen(restored, 'planet', sectionId.report('RINGS'), true), false);
});

test('Malformed, older or hostile stored data is dropped safely', () => {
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

test('Every inspector disclosure group uses the remembered state; reset covers the key', () => {
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  for (const id of ['sectionId.records', 'sectionId.modelNotes', 'sectionId.interactions', 'sectionId.gggEvidence',
    'sectionId.rawJournal', 'sectionId.discovery(group)', 'sectionId.report(section.title)'])
    assert.ok(app.includes('disclosure(scope, ' + id), id);
  assert.ok(app.includes("disclosure('system', sectionId.encounters, false)"), 'encounters are system-wide');
  // No inspector <details> keeps a hard-coded open state.
  assert.doesNotMatch(app, /<details key=\{group\} className="inspector-group span-full" open>/);
  const storage = readFileSync(new URL('../src/ui/inspectorSectionStorage.ts', import.meta.url), 'utf8');
  assert.match(storage, /if \(next === open\) return;/, 'a programmatic toggle never stores a default');
  assert.match(storage, /useEffect\(\(\) => \{ if \(prefs !== loaded\.current\) writeStorage\(INSPECTOR_SECTIONS_KEY, encodeInspectorSections\(prefs\)\); \}, \[prefs\]\);/);
  assert.doesNotMatch(storage, /setPrefs\([\s\S]{0,200}writeStorage/, 'no storage write inside a state updater');
  const reset = readFileSync(new URL('../src/ui/installerPreferences.ts', import.meta.url), 'utf8');
  assert.match(reset, /INSPECTOR_SECTIONS_KEY, INSPECTOR_ORDER_KEY\]\) localStorage\.removeItem\(key\)/);
  assert.equal(INSPECTOR_SECTIONS_KEY, 'orbitographer.inspectorSections');
});

// ---------------------------------------------------------------- Menu order

test('Default order without a saved list; saved menus first in saved order, unplaced ones after their default predecessors', () => {
  const present = ['records', 'model-notes', 'encounters', 'report:PHYSICAL CHARACTERISTICS', 'report:ORBITAL MECHANICS', 'raw-journal'];
  assert.deepEqual(arrangeSections(undefined, present), present);
  // Saved: orbital first, then physical. Everything else keeps its place after its default predecessor.
  const arranged = arrangeSections(['report:ORBITAL MECHANICS', 'report:PHYSICAL CHARACTERISTICS'], present);
  assert.deepEqual(arranged, ['records', 'model-notes', 'encounters', 'report:ORBITAL MECHANICS', 'report:PHYSICAL CHARACTERISTICS', 'raw-journal']);
  // A saved menu the current body lacks is skipped; repeated ids (interaction panels) count once.
  assert.deepEqual(arrangeSections(['report:RINGS', 'raw-journal'], ['records', 'interactions', 'interactions', 'raw-journal']),
    ['records', 'interactions', 'raw-journal']);
  // An unplaced menu whose default predecessors are all unplaced goes first.
  assert.deepEqual(arrangeSections(['raw-journal'], ['records', 'raw-journal']), ['records', 'raw-journal']);
  assert.deepEqual(arrangeSections(['raw-journal', 'records'], ['records', 'gravity', 'raw-journal']), ['raw-journal', 'records', 'gravity']);
});

test('moveSection moves one menu, clamps, and returns the same array when nothing changes', () => {
  const ids = ['a', 'b', 'c', 'd'];
  assert.deepEqual(moveSection(ids, 'a', 2), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveSection(ids, 'd', 0), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveSection(ids, 'b', 99), ['a', 'c', 'd', 'b']);
  assert.deepEqual(moveSection(ids, 'c', -5), ['c', 'a', 'b', 'd']);
  assert.equal(moveSection(ids, 'b', 1), ids);
  assert.equal(moveSection(ids, 'missing', 0), ids);
});

test('One order per body category; hidden saved menus keep their place; round trip', () => {
  let order = withOrder(EMPTY_INSPECTOR_ORDER, 'planet', ['report:ORBITAL MECHANICS', 'report:RINGS', 'records']);
  order = withOrder(order, 'star', ['records', 'encounters']);
  assert.deepEqual(order.planet, ['report:ORBITAL MECHANICS', 'report:RINGS', 'records']);
  assert.deepEqual(order.star, ['records', 'encounters'], 'categories are independent');
  // A ringless planet moves records first: RINGS (not shown) stays right after ORBITAL MECHANICS.
  order = withOrder(order, 'planet', ['records', 'report:ORBITAL MECHANICS']);
  assert.deepEqual(order.planet, ['records', 'report:ORBITAL MECHANICS', 'report:RINGS']);
  assert.equal(withOrder(order, 'planet', ['records', 'report:ORBITAL MECHANICS', 'report:RINGS']), order, 'no change, same object');
  const restored = decodeInspectorOrder(encodeInspectorOrder(order));
  assert.deepEqual(restored, order);
  assert.equal(INSPECTOR_ORDER_KEY, 'orbitographer.inspectorOrder');
});

test('Stored order is validated field by field and bounded; shown menus are never dropped', () => {
  assert.deepEqual(decodeInspectorOrder(null), EMPTY_INSPECTOR_ORDER);
  assert.deepEqual(decodeInspectorOrder('{'), EMPTY_INSPECTOR_ORDER);
  assert.deepEqual(decodeInspectorOrder(JSON.stringify({ version: 2, scopes: { planet: ['records'] } })), EMPTY_INSPECTOR_ORDER);
  const decoded = decodeInspectorOrder(JSON.stringify({ version: 1, scopes: {
    planet: ['records', 7, 'records', 'Bad Id', 'report:ORBITAL MECHANICS'], system: ['encounters'], moon: ['records'], star: 'records'
  } }));
  assert.deepEqual(decoded, { planet: ['records', 'report:ORBITAL MECHANICS'] }, 'no system order, no unknown scope, no repeats or invalid ids');
  const many = Array.from({ length: 80 }, (_, index) => 'discovery:G' + index);
  assert.equal(decodeInspectorOrder(JSON.stringify({ version: 1, scopes: { star: many } })).star!.length, 64);
  // Saving at the bound forgets hidden menus from the end, never one that is shown.
  const full = withOrder(EMPTY_INSPECTOR_ORDER, 'star', many.slice(0, 64));
  const next = withOrder(full, 'star', ['raw-journal', 'discovery:G63']);
  assert.equal(next.star!.length, 64);
  assert.ok(next.star!.includes('raw-journal') && next.star!.includes('discovery:G63'));
});

test('Every inspector menu carries its section id; the controller, reset and Settings row are wired', () => {
  const storage = readFileSync(new URL('../src/ui/inspectorSectionStorage.ts', import.meta.url), 'utf8');
  assert.match(storage, /'data-section-id': id/, 'disclosure() tags the <details> it is spread on');
  assert.match(storage, /removeItem\(INSPECTOR_ORDER_KEY\);\s*globalThis\.localStorage\?\.removeItem\(INSPECTOR_SECTIONS_KEY\)/, 'reset clears order AND open/closed');
  assert.match(storage, /DRAG_THRESHOLD_PX = 6/, 'a short press still opens or closes the menu');
  // Owner review 2026-12-19: the same horizontal drop line in every column count, never a vertical bar.
  assert.match(storage, /const bar = \{ left: target\.left - g\.left, width: target\.width, height: 3, top: edge - g\.top - 1\.5 \};/);
  assert.doesNotMatch(storage, /width: 3\b/);
  const model = readFileSync(new URL('../src/ui/BodyModelDetails.tsx', import.meta.url), 'utf8');
  assert.match(model, /data-section-id=\{disclosure\?\.\['data-section-id'\]\}/);
  const community = readFileSync(new URL('../src/ui/CommunityDataView.tsx', import.meta.url), 'utf8');
  assert.equal(community.match(/data-section-id=\{sectionId\.community\}/g)?.length, 2);
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /const reorder = useInspectorReorder\(scope\);/);
  assert.match(app, /<div className="inspector-columns">\s*<div className="inspector-stack" ref=\{reorder\.gridRef\}>/);
  // Owner review 2026-12-19: menus read top to bottom, then left to right (multi-column over one flex stack).
  const css = readFileSync(new URL('../src/ui/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.inspector-columns \{ column-count: 1; column-gap: var\(--ob-space-4\); \}/);
  assert.match(css, /\.inspector-stack \{ display: flex; flex-direction: column; gap: var\(--ob-space-4\); \}/);
  assert.match(css, /\.inspector-stack > \*, \.inspector-stack > \.inspector-flow > \* \{ break-inside: avoid; \}/);
  assert.match(app, /role="status" aria-live="polite" data-inspector-reorder-status/);
  const panel = readFileSync(new URL('../src/ui/SettingsPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /data-view-setting="inspector-layout"/);
  assert.match(panel, /resetInspectorLayout\(\); setConfirm\(false\)/, 'reset only after confirmation');
});

test('Each column holds a fixed share of the menus, top to bottom then left to right', () => {
  assert.deepEqual(columnStarts(11, 4), [3, 6, 9], '3, 3, 3, 2');
  assert.deepEqual(columnStarts(11, 3), [4, 8], '4, 4, 3');
  assert.deepEqual(columnStarts(10, 2), [5]);
  assert.deepEqual(columnStarts(3, 4), [1, 2], 'fewer menus than columns: one per column');
  assert.deepEqual(columnStarts(11, 1), []);
  assert.deepEqual(columnStarts(0, 4), []);
  assert.deepEqual(columnStarts(5, Number.NaN), []);
  const storage = readFileSync(new URL('../src/ui/inspectorSectionStorage.ts', import.meta.url), 'utf8');
  assert.match(storage, /el\.style\.breakBefore = next/, 'forced column breaks, never automatic balancing alone');
  assert.match(storage, /new ResizeObserver/, 're-split when the column count changes');
});
