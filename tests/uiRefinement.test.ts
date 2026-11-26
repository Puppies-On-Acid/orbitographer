import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const app = read('../src/ui/App.tsx');
const settings = read('../src/ui/ViewSettings.tsx');
const css = read('../src/ui/style.css');

test('orrery toolbar is one View Settings popover covering every former control', () => {
  assert.match(app, /<ViewSettings distanceMode=\{distanceMode\}/);
  assert.doesNotMatch(app, /stellar-view-options|<PlanetDisplayView|<BrownDwarfView|m3-preview-toggle/);
  for (const key of ['distance', 'size', 'orbits', 'labels', 'texture-quality', 'planet-illumination',
    'brown-dwarfs', 'young-stars', 'evolved-stars', 'hot-compact-stars', 'interactions',
    'sky-mode', 'sky-quality', 'nebula-visibility', 'nebula-previews', 'nebulae']) {
    assert.match(settings, new RegExp('setting="' + key + '"'), key);
  }
  // v0.5.6 render-feature switches (rendered through the shared feature() helper).
  for (const [feature, key] of [['craters', 'craters'], ['atmospheres', 'atmospheres'], ['belts', 'belts'],
    ['stellarPlasma', 'stellar-plasma'], ['lensing', 'lensing']]) {
    assert.match(settings, new RegExp("\\{feature\\('" + feature + "', '" + key + "'\\)\\}"), feature);
  }
  assert.match(settings, /data-view-setting="orientation"/);
  assert.match(settings, /data-view-setting="preset"/);
  // v0.5.6: six categories, in this order.
  const groups = ['DISPLAY & SCALING', 'PLANETARY RENDERING', 'STELLAR RENDERING', 'GALACTIC ENVIRONMENT', 'NAVIGATION & OVERLAYS', 'PERFORMANCE'];
  const positions = groups.map(group => settings.search(new RegExp('<Group title="' + group + '"')));
  positions.forEach((position, index) => assert.ok(position >= 0, groups[index]));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'category order');
  // Multi-state modes are radio groups, binary options are switches.
  assert.match(settings, /role="radiogroup"/);
  assert.match(settings, /role="switch" aria-checked=\{checked\}/);
  // Keyboard: Escape closes and returns focus; the panel is a labelled dialog.
  assert.match(settings, /event\.key === 'Escape' && open/);
  assert.match(settings, /triggerRef\.current\?\.focus\(\)/);
  assert.match(settings, /aria-haspopup="dialog" aria-expanded=\{open\}/);
  assert.match(css, /\.view-settings-panel \{[^}]*overflow-y: auto/);
});

test('no viewport status overlay: scale state is read from the View Settings radios (M5 Package B)', () => {
  assert.doesNotMatch(app, /ORBITS VISIBLE|ORBITS HIDDEN/);
  assert.doesNotMatch(app, /LOG DISTANCE|REAL LINEAR DISTANCE|SIZES EXAGGERATED|PHYSICAL BODY RADII|CLICKABLE LABELS|PRIVATE M3 2K ART PREVIEW/);
  // The one scale caveat the strip carried is kept beside the setting it qualifies.
  assert.match(settings, /props\.distanceMode === 'logarithmic' && props\.bodySizeMode === 'real'\s*\? 'LOG distances and REAL body sizes use different scales\.'/);
});

test('removed text: heading, top-centre branding, body search and companion-app sentence', () => {
  assert.doesNotMatch(app, /THE SYSTEM IN MOTION|map-info-heading/);
  assert.match(settings, /Drag to orbit \{'\\u00b7'\} Right-drag to pan and release tracking \{'\\u00b7'\} Scroll to zoom/);
  assert.doesNotMatch(app, /EXPLORATION ATLAS|TECHNICAL PROTOTYPE|head-center/);
  assert.doesNotMatch(css, /\.head-center|\.prototype-label/);
  assert.doesNotMatch(app, /Search bodies|search-field/);
  assert.doesNotMatch(app, /No EDDiscovery or Observatory Core is required/);
  assert.match(read('../src/ui/DataConnection.tsx'), /reads Elite Dangerous journals and stores your exploration catalog on this PC/);
});

test('orrery canvas has no system-name heading overlay; Nebulae then View Settings stay top-right', () => {
  assert.doesNotMatch(app, /ORBITAL VISUALIZATION|nav-breadcrumb/);
  assert.doesNotMatch(app, /<h1>\{system\.name/);
  assert.doesNotMatch(css, /\.nav-breadcrumb|\.canvas-topbar h1|\.canvas-topbar \.slash|\.canvas-topbar > div:first-child/);
  // M5 Package B: the Nebulae opener sits immediately left of View Settings;
  // M5 Package E (ORR-086): the camera-only Fit System control precedes them.
  assert.match(app, /<div className="canvas-topbar">\s*<div className="workspace-view" role="group" aria-label="System view">[\s\S]*?>3D Orrery<\/button>[\s\S]*?>System Map<\/button>\s*<\/div>\s*<div className="scene-actions">\s*\{\/\*[^*]*\*\/\}\s*<button type="button" className="scene-mode fit-system-button"[\s\S]*?<\/button>\s*\{!isSystemMap && <button type="button" className="scene-mode reset-orientation-button"[\s\S]*?<\/button>\}\s*\{\/\*[^*]*\*\/\}\s*<NebulaPanel [^>]*?\/>\s*<ViewSettings /);
  assert.match(css, /\.canvas-topbar \{[^}]*justify-content: flex-end/);
});

test('system card reads STARS | PLANETS | MOONS from the shared category counts', () => {
  assert.match(app, /<strong>\{counts\.stars\}<\/strong><span>STARS<\/span>[\s\S]*<strong>\{counts\.planets\}<\/strong><span>PLANETS<\/span>[\s\S]*<strong>\{counts\.moons\}<\/strong><span>MOONS<\/span>/);
  assert.doesNotMatch(app, />WORLDS</);
  // M5 Package B (ORR-079): no visible BODIES & BELTS heading; accessible names stay.
  assert.doesNotMatch(app, /BODIES & BELTS|nav-list-heading/);
  assert.doesNotMatch(css, /\.nav-list-heading/);
  assert.match(app, /className="filter-row" role="group" aria-label="Body category filter"/);
  assert.match(app, /className="body-list" role="list" aria-label="Bodies and belts"/);
});

test('system catalog has a compact contents filter with clear and empty states', () => {
  const picker = read('../src/ui/SystemPicker.tsx');
  assert.match(picker, /className=\{'contents-filter-button'/);
  assert.match(picker, /aria-haspopup="dialog" aria-expanded=\{filterOpen\}/);
  assert.match(picker, /readSystemCatalogPrefix\(loadedCount,\s*offset => searchSystems\(search, offset, PAGE_SIZE, contents\), isCurrent/);
  assert.match(picker, /searchSystems\(search, offset, PAGE_SIZE, contents\)/);
  assert.match(picker, /Clear filter/);
  assert.match(picker, /Only scanned bodies are indexed; unscanned bodies are unknown\./);
  assert.match(picker, /const demos = filtering \? \[\] :/, 'synthetic demos are never journal matches');
  assert.match(read('../src/services/catalog.ts'), /invoke<SystemSearchPage>\('search_systems', \{ query, offset, limit, contents \}\)/);
});
