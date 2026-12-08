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
  // Issue #162 (UI-04): six collapsible categories, in this order.
  const groups = ['View & scale', 'Navigation & overlays', 'Performance & quality', 'Planetary rendering', 'Stellar rendering', 'Galactic environment'];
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
  assert.match(settings, /props\.distanceMode === 'logarithmic' && props\.bodySizeMode === 'real'\s*\? 'Compressed distances and true body sizes use different scales\.'/);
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
  // Issue #162: compact overview line "2 stars · 12 planets · 18 moons" from the shared counts.
  const overview = read('../src/ui/SystemOverview.tsx');
  assert.match(app, /<SystemOverview system=\{system\} counts=\{counts\}/);
  assert.match(overview, /<strong>\{counts\.stars\}<\/strong> \{counts\.stars === 1 \? 'star' : 'stars'\}[\s\S]*<strong>\{counts\.planets\}<\/strong>[\s\S]*<strong>\{counts\.moons\}<\/strong>/);
  assert.doesNotMatch(app + overview, />WORLDS</);
  // M5 Package B (ORR-079): no visible BODIES & BELTS heading; accessible names stay.
  assert.doesNotMatch(app, /BODIES & BELTS|nav-list-heading/);
  assert.doesNotMatch(css, /\.nav-list-heading/);
  const hierarchy = read('../src/ui/BodyHierarchy.tsx');
  assert.doesNotMatch(hierarchy, /BODIES & BELTS|nav-list-heading/);
  assert.match(hierarchy, /className="filter-row segmented" role="group" aria-label="Body category filter"/);
  // Issue #162: the flat list became an ARIA tree with the same accessible name.
  assert.match(hierarchy, /className="body-list" role="tree" aria-label="Bodies and belts"/);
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
