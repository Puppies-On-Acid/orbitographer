import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_WORKSPACE_LAYOUT, PREVIEW_LIMITS, decodeWorkspaceLayout, encodeWorkspaceLayout, keyboardPreviewResize,
  resetWorkspaceLayout, resizePreview, setPanelOpen, toggleFocusMode
} from '../src/domain/workspaceLayout.ts';
import { coordinateSummary, SAGITTARIUS_A_STAR_POSITION } from '../src/domain/galacticCoordinates.ts';
import { decodeSettingsCategory } from '../src/domain/settingsModel.ts';

/** Final acceptance refinements UI-01..UI-07. */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../src/ui/style.css');
const app = read('../src/ui/App.tsx');

test('UI-01: wide inspectors place every preview caption beside the body; narrow ones stack', () => {
  const wide = css.slice(css.indexOf('@container inspector (min-width: 37.5rem) {\n  .body-hero {'));
  assert.match(wide, /\.body-hero > \.body-preview-frame \{ display: contents; \}/);
  assert.match(wide, /\.body-hero \.body-preview-host \{ grid-column: 1; grid-row: 1 \/ span 4;/);
  assert.match(wide, /\.body-hero-summary \{ grid-column: 2; grid-row: 1; \}/);
  assert.match(wide, /\.body-hero \.body-preview-meta \{ grid-column: 2; grid-row: 2;/);
  assert.match(wide, /\.body-hero \.body-preview-status \{ grid-column: 2; grid-row: 3;/);
  // The preview frame keeps its QA data attribute and chips in all builds.
  const preview = read('../src/rendering/BodyPreview3D.tsx');
  assert.match(preview, /<div className="body-preview-frame" data-physical-lighting=/);
  assert.match(preview, /<ul className="body-preview-status"/);
});

test('UI-02: preview height is validated, persisted, keyboard-resizable and part of Reset layout', () => {
  assert.equal(DEFAULT_WORKSPACE_LAYOUT.previewHeight, PREVIEW_LIMITS.default);
  // Layouts saved before UI-02 decode with the default height.
  const legacy = JSON.stringify({ version: 1, left: { width: 300, open: true }, right: { width: 400, open: true }, focusRestore: null });
  assert.equal(decodeWorkspaceLayout(legacy).previewHeight, PREVIEW_LIMITS.default);
  assert.equal(decodeWorkspaceLayout(encodeWorkspaceLayout(resizePreview(DEFAULT_WORKSPACE_LAYOUT, 333))).previewHeight, 333);
  assert.equal(decodeWorkspaceLayout(JSON.stringify({ version: 1, previewHeight: 99999 })).previewHeight, PREVIEW_LIMITS.max);
  assert.equal(resizePreview(DEFAULT_WORKSPACE_LAYOUT, 1).previewHeight, PREVIEW_LIMITS.min);
  assert.equal(keyboardPreviewResize(DEFAULT_WORKSPACE_LAYOUT, 'ArrowDown', false, 220)?.previewHeight, 236);
  assert.equal(keyboardPreviewResize(DEFAULT_WORKSPACE_LAYOUT, 'ArrowUp', true, 220)?.previewHeight, 156);
  assert.equal(keyboardPreviewResize(DEFAULT_WORKSPACE_LAYOUT, 'End', false, 220)?.previewHeight, PREVIEW_LIMITS.max);
  assert.equal(keyboardPreviewResize(DEFAULT_WORKSPACE_LAYOUT, 'ArrowLeft', false, 220), null);
  // Panel changes and focus mode keep it; Reset layout restores the default.
  const tall = resizePreview(DEFAULT_WORKSPACE_LAYOUT, 400);
  assert.equal(toggleFocusMode(toggleFocusMode(tall)).previewHeight, 400);
  assert.equal(setPanelOpen(tall, 'left', false).previewHeight, 400);
  assert.equal(resetWorkspaceLayout().previewHeight, PREVIEW_LIMITS.default);
  // A live drag only sets a CSS variable; the window keeps data reachable.
  assert.match(app, /onLive=\{height => workspaceRef\.current\?\.style\.setProperty\('--preview-height', height \+ 'px'\)\}/);
  assert.match(app, /const previewMax = Math\.max\(PREVIEW_LIMITS\.min, Math\.min\(PREVIEW_LIMITS\.max, workspace\.windowHeight - 380\)\);/);
  assert.match(css, /\.body-hero-art \{ position: relative; display: grid; place-items: center; height: var\(--preview-height, 220px\); \}/);
  // A tall, narrow preview pulls the viewpoint back; unchanged at aspect >= 1.
  const preview = read('../src/rendering/BodyPreview3D.tsx');
  assert.match(preview, /const narrowScale = \(\) => Math\.sin\(21 \* Math\.PI \/ 180\) \/ Math\.sin\(Math\.atan\(Math\.tan\(21 \* Math\.PI \/ 180\) \* Math\.min\(1, camera\.aspect\)\)\);/);
  const narrowScale = (aspect: number) => Math.sin(21 * Math.PI / 180) / Math.sin(Math.atan(Math.tan(21 * Math.PI / 180) * Math.min(1, aspect)));
  assert.equal(narrowScale(1), 1);
  assert.equal(narrowScale(1.8), 1);
  assert.ok(narrowScale(0.5) > 1.9 && narrowScale(0.5) < 2.1);
});

test('UI-03: overview dates use compact content-sized columns', () => {
  assert.match(css, /\.overview-dates \{\s*display: grid; grid-template-columns: minmax\(0, max-content\) minmax\(0, max-content\); justify-content: start;/);
  // Values keep whole words in a narrow explorer (no single-letter column).
  assert.match(css, /\.overview-dates dd \{[^}]*overflow-wrap: break-word;/);
  assert.match(css, /\.overview-dates > div \{ display: contents; \}/);
  assert.doesNotMatch(css, /\.overview-dates > div \{ display: flex; justify-content: space-between/);
  const overview = read('../src/ui/SystemOverview.tsx');
  assert.match(overview, /<dt data-tooltip="Earliest valid body Scan event/);
});

test('UI-04: the Settings panel keeps every stable hook, groups its controls by category and validates the saved category', () => {
  // The collapsible-group state of the old dialog is gone; only the last-open category is saved, fail-safe to View.
  assert.equal(decodeSettingsCategory(null), 'view');
  assert.equal(decodeSettingsCategory('bogus'), 'view');
  assert.equal(decodeSettingsCategory('graphics'), 'graphics');
  const settings = read('../src/ui/SettingsPanel.tsx');
  // Every former stable hook is still present ('preset' became 'overall-quality').
  for (const hook of ['distance', 'size', 'planet-illumination', 'recorded-data-only', 'orbits', 'labels', 'camera-rotation', 'overall-quality',
    'texture-quality', 'atmospheric-detail', 'brown-dwarfs', 'young-stars', 'evolved-stars', 'hot-compact-stars', 'interactions',
    'sky-mode', 'sky-quality', 'nebulae', 'nebula-visibility', 'nebula-previews', 'orientation']) {
    assert.match(settings, new RegExp('setting="' + hook + '"|data-view-setting="' + hook + '"'), hook);
  }
  // Dependents stay governed by their controllers (the old indented-beneath layout became explicit disabled rules).
  assert.match(settings, /<Segmented setting="atmospheric-detail"[\s\S]*?disabled=\{!featureApplies\('atmospheres', texture\) \|\| !features\.atmospheres\}/);
  assert.match(settings, /<Segmented setting="sky-quality"[\s\S]*?disabled=\{sky\.mode !== 'galactic'\}/);
  assert.match(settings, /<Segmented setting="nebula-visibility"[\s\S]*?disabled=\{sky\.mode !== 'galactic' \|\| !features\.nebulae\}/);
  // A fixed heading with a close control; the content scrolls on its own.
  assert.match(settings, /aria-label="Close settings"/);
  assert.match(css, /\.settings-head \{ display: flex;/);
  assert.match(css, /\.settings-content \{[^}]*overflow-y: auto/);
  // Descriptive scale labels keep the LOG/EXAG/REAL meaning in their tooltips.
  assert.match(settings, /label: 'Compressed', title: 'Logarithmically compressed \(LOG\)/);
  assert.match(settings, /label: 'Enlarged', title: 'Exaggerated \(EXAG\)/);
});

test('UI-05: badges open their exact record without inspecting or moving the camera', () => {
  const tree = read('../src/ui/BodyHierarchy.tsx');
  assert.match(tree, /onClick=\{event => \{ event\.stopPropagation\(\); onOpenRecord\(best\); \}\}/);
  assert.match(tree, /onClick=\{event => \{ event\.stopPropagation\(\); onOpenMenu\(node\.id, event\.currentTarget, event\.currentTarget\); \}\}/);
  assert.match(tree, /role="menu" aria-label="Galactic Records for this body"/);
  assert.match(app, /const openRecord = useCallback\(\(badge: BodyRecordBadge\) => \{[\s\S]*?setRecordsOpen\(true\);\s*\}, \[\]\);/);
  const openRecord = app.slice(app.indexOf('const openRecord'), app.indexOf('}, []);', app.indexOf('const openRecord')));
  assert.doesNotMatch(openRecord, /setSelectedId|setCameraRequest|setWarp|setSeek|switchSystem/, 'selection, camera and time untouched');
  const panel = read('../src/ui/HighlightsRecordsPanel.tsx');
  assert.match(panel, /setTab\('galaxy'\);\s*setMetric\(focus\.metric\);\s*setScope\('all'\);\s*setPlanetClass\(''\);\s*setReverse\(false\);/);
  const service = read('../src/services/catalog.ts');
  assert.match(service, /invoke<RecordPosition>\('get_record_position', \{ metric, scope, planetClass, ascending, systemAddress, bodyId \}\)/);
});

test('UI-06: approximate-geometry markers follow Orbit lines in the orrery', () => {
  const scene = read('../src/rendering/OrreryScene.tsx');
  assert.match(scene, /item\.group\.visible = !item\.geometryMarker \|\| orbitLinesRef\.current;/);
  assert.match(scene, /tracker\.set\(node\.id, \{ group, body, sourceRadiusMetres: null,\s*baselineRadius: body\.scale\.x,\s*isMoon: false, siblingMoons: 0, rings: \[\], belts: \[\], radiusFactor: 1, symbolic: true, geometryMarker: true \}\);/);
  assert.match(scene, /pickables\.filter\(object => !object\.userData\.geometryMarker\)/);
  // Orbit paths keep their existing rule; Recorded Data Only stays independent.
  assert.match(scene, /line\.visible = !!point && orbitLinesRef\.current;/);
});

test('UI-07: recorded StarPos and derived distances, honest when missing or conflicting', () => {
  const record = (x: number, y: number, z: number, conflictDetected = false) => ({
    address: '10477373803', galacticPosition: { x, y, z, sourceEvent: 'FSDJump', observedAt: '2026-11-30T10:00:00Z', journalFile: 'Journal.log', conflictDetected }
  });
  const sol = coordinateSummary(record(0, 0, 0));
  assert.equal(sol.status, 'recorded');
  if (sol.status === 'recorded') {
    assert.equal(sol.solLy, 0);
    assert.ok(Math.abs(sol.sagittariusLy - Math.hypot(SAGITTARIUS_A_STAR_POSITION.x, SAGITTARIUS_A_STAR_POSITION.y, SAGITTARIUS_A_STAR_POSITION.z)) < 1e-9);
  }
  const precise = coordinateSummary(record(-9530.5, -910.28125, 19808.125));
  assert.equal(precise.status === 'recorded' && precise.triplet, '-9530.5, -910.28125, 19808.125', 'full precision, X Y Z order');
  const conflict = coordinateSummary(record(1, 2, 3, true));
  assert.equal(conflict.status, 'conflicting');
  assert.ok(!('solLy' in conflict), 'no derived distance from conflicting positions');
  assert.deepEqual(coordinateSummary({ address: '1' }), { status: 'not-recorded' });
  assert.deepEqual(coordinateSummary({ address: '1', galacticPosition: { x: Number.NaN, y: 0, z: 0, sourceEvent: 'FSDJump', observedAt: '', journalFile: '', conflictDetected: false } }),
    { status: 'invalid-record' });
  const overview = read('../src/ui/SystemOverview.tsx');
  assert.match(overview, /<CopyButton text=\{system\.address\} label="Copy exact system address" \/>/);
  assert.match(overview, /<CopyButton text=\{summary\.triplet\} label="Copy full-precision StarPos X, Y, Z" \/>/);
  assert.match(overview, /StarPos \(recorded\)/);
  assert.match(overview, /Distances \(derived\)/);
});
