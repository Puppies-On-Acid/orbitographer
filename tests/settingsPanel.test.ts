/**
 * The unified Settings panel: Overall Quality tiers, search, reset
 * scope, the saved last category, the temporary docked width, the opener and
 * the Spansh guarantees. Pure parts are tested directly; the React shell is
 * pinned by reading its source, like the other UI tests.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  OVERALL_QUALITIES, QUALITY_CONTROLS, controlsForQuality, overallQualityOf, qualityNeedsHighTextures
} from '../src/domain/overallQuality.ts';
import {
  CATEGORY_TITLES, RESETTABLE_CATEGORIES, RESET_FIELDS, SETTINGS_CATEGORIES, SETTINGS_CATEGORY_KEY, SETTING_ENTRIES,
  decodeSettingsCategory, isResettable, resetValues, searchSettings
} from '../src/domain/settingsModel.ts';
import { DEFAULT_VIEW_PREFERENCES, decodeViewPreferences, encodeViewPreferences } from '../src/domain/viewPreferences.ts';
import { DEFAULT_RENDER_FEATURES } from '../src/domain/renderFeatures.ts';
import {
  DEFAULT_WORKSPACE_LAYOUT, SETTINGS_PANEL_MIN_WIDTH, effectiveLayout, layoutWithSettings, setPanelOpen
} from '../src/domain/workspaceLayout.ts';
import { COMMUNITY_NETWORK_DISCLOSURE } from '../src/domain/communityData.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const panel = read('../src/ui/SettingsPanel.tsx');
const app = read('../src/ui/App.tsx');
const masthead = read('../src/ui/Masthead.tsx');
const css = read('../src/ui/style.css');

// ---------------------------------------------------------------- Overall Quality

test('Medium is exactly today\'s defaults, so a new install shows Medium', () => {
  assert.equal(overallQualityOf({
    textureQuality: DEFAULT_VIEW_PREFERENCES.textureQuality, skyQuality: DEFAULT_VIEW_PREFERENCES.skyQuality, features: DEFAULT_VIEW_PREFERENCES.features
  }), 'medium');
  assert.equal(QUALITY_CONTROLS.medium.textureQuality, 'standard');
  assert.deepEqual({ ...QUALITY_CONTROLS.medium.features }, { ...DEFAULT_RENDER_FEATURES });
});

test('every tier maps to its controls and back; the four tiers are distinct', () => {
  for (const tier of OVERALL_QUALITIES) assert.equal(overallQualityOf(controlsForQuality(tier)), tier, tier);
  const keys = new Set(OVERALL_QUALITIES.map(tier => JSON.stringify(controlsForQuality(tier))));
  assert.equal(keys.size, 4);
  // Low = the former Lightweight preset; High adds atmospheres but not craters; Max adds craters.
  const low = controlsForQuality('low');
  assert.equal(low.textureQuality, 'low');
  assert.equal(low.skyQuality, 'basic');
  assert.ok(Object.values(low.features).every(on => on === false));
  const high = controlsForQuality('high');
  assert.equal(high.textureQuality, 'high');
  assert.equal(high.features.craters, false);
  assert.equal(high.features.atmospheres, true);
  const max = controlsForQuality('max');
  assert.equal(max.textureQuality, 'high');
  assert.deepEqual({ ...max.features }, { ...DEFAULT_RENDER_FEATURES });
  assert.equal(high.skyQuality, 'enhanced');
  assert.equal(max.skyQuality, 'enhanced');
  assert.ok(qualityNeedsHighTextures('high') && qualityNeedsHighTextures('max'));
  assert.ok(!qualityNeedsHighTextures('low') && !qualityNeedsHighTextures('medium'));
});

test('any single change to a tier shows the matching tier or Custom; a saved matching combination shows the tier', () => {
  const same = (tier: typeof OVERALL_QUALITIES[number], c: ReturnType<typeof controlsForQuality>) => overallQualityOf(c) === tier;
  for (const tier of OVERALL_QUALITIES) {
    const base = controlsForQuality(tier);
    const changes = [
      ...(Object.keys(DEFAULT_RENDER_FEATURES) as (keyof typeof DEFAULT_RENDER_FEATURES)[])
        .map(key => ({ ...base, features: { ...base.features, [key]: !base.features[key] } })),
      { ...base, skyQuality: base.skyQuality === 'basic' ? 'enhanced' as const : 'basic' as const },
      { ...base, textureQuality: base.textureQuality === 'standard' ? 'low' as const : 'standard' as const }
    ];
    for (const changed of changes) {
      // Tiers are disjoint, so a changed combination shows at most one other tier, otherwise Custom.
      const matching = OVERALL_QUALITIES.filter(other => same(other, changed));
      assert.ok(matching.length <= 1);
      assert.equal(overallQualityOf(changed), matching[0] ?? 'custom');
      assert.notEqual(overallQualityOf(changed), tier, 'a changed control no longer shows ' + tier);
    }
  }
  // Concrete cases the owner will meet.
  const medium = controlsForQuality('medium');
  assert.equal(overallQualityOf({ ...medium, features: { ...medium.features, belts: false } }), 'custom');
  assert.equal(overallQualityOf({ ...medium, skyQuality: 'basic' }), 'custom');
  assert.equal(overallQualityOf({ ...medium, textureQuality: 'high' }), 'max', 'High textures with every switch on is Max');
  const high = controlsForQuality('high');
  assert.equal(overallQualityOf({ ...high, features: { ...high.features, craters: true } }), 'max');
  assert.equal(overallQualityOf({ ...high, features: { ...high.features, atmospheres: false } }), 'custom');
  // The saved preferences round-trip through the unchanged v1 storage: no tier is stored, so nothing migrates.
  for (const tier of OVERALL_QUALITIES) {
    const controls = controlsForQuality(tier);
    const saved = decodeViewPreferences(encodeViewPreferences({ ...DEFAULT_VIEW_PREFERENCES, ...controls, features: controls.features }));
    assert.equal(overallQualityOf({ textureQuality: saved.textureQuality, skyQuality: saved.skyQuality, features: saved.features }), tier);
  }
  assert.doesNotMatch(encodeViewPreferences(DEFAULT_VIEW_PREFERENCES), /overallQuality|"tier"/);
});

test('the selector replaces the preset buttons and keeps the individual controls beneath it', () => {
  assert.match(panel, /<Segmented setting="overall-quality"/);
  assert.doesNotMatch(panel, /VIEW_PRESETS|data-preset-apply|view-presets/);
  const order = ['overall-quality', 'texture-quality', 'sky-quality'].map(id => panel.indexOf('setting="' + id + '"'));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(panel, /applyQuality = \(tier: OverallQuality\) => \{[\s\S]*?props\.onTextureQuality\(controls\.textureQuality\);[\s\S]*?setRenderFeatures\(controls\.features\);[\s\S]*?setSkyView\(\{ quality: controls\.skyQuality \}\);/);
  // Custom is shown, never selectable; High and Max need the verified High-quality manifest.
  assert.match(panel, /value: 'custom' as OverallQualityChoice[\s\S]*?disabled: true/);
  assert.match(panel, /disabled: qualityNeedsHighTextures\(tier\) && !props\.highQualityAvailable/);
  // Tiers never touch the illustrative stellar layers (Low already forces them off through renderPlan).
  assert.doesNotMatch(panel.slice(panel.indexOf('const applyQuality'), panel.indexOf('const quality:')), /toggle(Young|Evolved|Compact|Stellar)/);
});

// ---------------------------------------------------------------- Graphics cost notes

test('every Graphics control ends its tooltip with a performance-cost note', () => {
  const graphics = SETTING_ENTRIES.filter(entry => entry.category === 'graphics');
  assert.ok(graphics.length >= 20);
  for (const entry of graphics) {
    assert.match(entry.cost ?? '', /^(Performance cost: .+\.|No performance cost \(display choice only\)\.)$/, entry.id);
  }
  for (const entry of SETTING_ENTRIES.filter(candidate => candidate.category !== 'graphics')) assert.equal(entry.cost, undefined, entry.id);
  // The cost is appended to control-level, option-level and switch tooltips.
  assert.match(panel, /const withCost = \(text: string, cost\?: string\) => cost \? text \+ ' ' \+ cost : text;/);
  assert.match(panel, /title=\{withCost\(option\.title, entry\?\.cost\)\}/);
  assert.match(panel, /title=\{withCost\(title, entryOf\(setting\)\?\.cost\)\}/);
});

test('the search index lists exactly the controls the panel renders', () => {
  const hooks = new Set([...panel.matchAll(/(?:setting|data-view-setting)="([a-z-]+)"/g)].map(match => match[1]));
  for (const match of panel.matchAll(/feature\('[A-Za-z]+', '([a-z-]+)'\)/g)) hooks.add(match[1]);
  const special = new Set(['journal-folder', 'database-folder', 'camera-help', 'about-app', 'about-credits']);
  for (const entry of SETTING_ENTRIES) {
    assert.ok(hooks.has(entry.id) || special.has(entry.id), 'no control for ' + entry.id);
  }
  const ids = SETTING_ENTRIES.map(entry => entry.id);
  assert.equal(new Set(ids).size, ids.length, 'unique ids');
  for (const category of SETTINGS_CATEGORIES) assert.ok(SETTING_ENTRIES.some(entry => entry.category === category), category);
});

// ---------------------------------------------------------------- search

test('search matches names and tooltip text across categories, names first', () => {
  assert.deepEqual(searchSettings(''), []);
  assert.deepEqual(searchSettings('   '), []);
  assert.deepEqual(searchSettings('zzzzqqq'), []);
  const crater = searchSettings('crater');
  assert.equal(crater[0]!.id, 'craters', 'a name match ranks first');
  assert.ok(crater.every(entry => /crater/i.test(entry.label + entry.tip + (entry.keywords ?? '') + (entry.cost ?? ''))));
  // Tooltip text only: "Roche" is in no setting's name.
  assert.ok(searchSettings('roche').some(entry => entry.id === 'interactions'));
  // Every word must match; case and diacritics are ignored.
  assert.ok(searchSettings('SPANSH internet').some(entry => entry.id === 'community-data'));
  assert.deepEqual(searchSettings('spansh zzzz'), []);
  // Results can come from several categories.
  assert.ok(new Set(searchSettings('illustrative').map(entry => entry.category)).size >= 2);
  assert.equal(searchSettings('journal folder')[0]!.category, 'data');
  assert.equal(searchSettings('version')[0]!.category, 'about');
  // Selecting a result switches category, scrolls to and focuses the control.
  assert.match(panel, /const pick = \(entry: SettingEntry\) => \{\s*setQuery\(''\);\s*choose\(entry\.category\);\s*setPendingFocus\(entry\.id\);/);
  assert.match(panel, /holder\.scrollIntoView\?\.\(\{ block: 'center' \}\);\s*target\.focus\(\);/);
});

// ---------------------------------------------------------------- reset

test('reset scope covers display preferences only, never data, Spansh, overlays or the layout', () => {
  const all = Object.keys(resetValues('all')).sort();
  const owned = RESETTABLE_CATEGORIES.flatMap(category => RESET_FIELDS[category]);
  assert.equal(new Set(owned).size, owned.length, 'no preference belongs to two categories');
  assert.deepEqual(all, [...owned].sort());
  // Everything except the 3D Orrery / System Map choice and the Overlays is reset by Reset all.
  const expected = (Object.keys(DEFAULT_VIEW_PREFERENCES) as (keyof typeof DEFAULT_VIEW_PREFERENCES)[])
    .filter(key => key !== 'workspaceView' && key !== 'overlays').sort();
  assert.deepEqual(all, expected);
  for (const category of RESETTABLE_CATEGORIES) {
    for (const [key, value] of Object.entries(resetValues(category))) {
      assert.deepEqual(value, (DEFAULT_VIEW_PREFERENCES as unknown as Record<string, unknown>)[key], category + '/' + key);
    }
  }
  assert.ok(!('overlays' in resetValues('all')) && !('workspaceView' in resetValues('all')));
  assert.ok(isResettable('graphics') && !isResettable('data') && !isResettable('community') && !isResettable('about'));
  // Source: the reset path names no folder, cache, Spansh or layout API.
  const apply = panel.slice(panel.indexOf('const applyReset'), panel.indexOf('const viewCategory'));
  assert.doesNotMatch(apply, /communityData|saveDataConnection|materialCache|workspace|WORKSPACE|overlay|clearCommunity|resetInspectorLayout/i);
  const reset = app.slice(app.indexOf('function resetPreferences'), app.indexOf('const leftMax'));
  assert.doesNotMatch(reset, /communityData|saveDataConnection|materialCache|workspace\.|setConnection|setScienceOverlays|setWorkspaceView/);
  // Confirmation first; Data & storage, Community data and About offer no category reset and say why.
  assert.match(panel, /onClick=\{\(\) => setConfirm\('category'\)\}/);
  assert.match(panel, /onClick=\{\(\) => setConfirm\('all'\)\}/);
  assert.match(panel, /Not reset here: these are folders and stored data, never display defaults\./);
  assert.match(panel, /Journal and catalogue folders, the material cache, Spansh data and its switch, overlays, your workspace layout and the inspector layout are not changed\./);
});

test('a reset applies the defaults to the shared display stores and leaves the other stores alone', async () => {
  const { applyStoreViewPreferences } = await import('../src/ui/viewPreferenceStorage.ts');
  const { getSkyView, setSkyView } = await import('../src/rendering/skyView.ts');
  const { getAtmosphericDetail, setAtmosphericDetail } = await import('../src/rendering/atmosphericDetailView.ts');
  const { getStellarDetail, setStellarDetail } = await import('../src/rendering/stellarDetailView.ts');
  const { getRenderFeatures, setRenderFeatures } = await import('../src/rendering/renderFeatureView.ts');
  setSkyView({ mode: 'classic', quality: 'basic', nebulaVisibility: 'enhanced', nebulaPreviews: 'established' });
  setAtmosphericDetail('natural');
  setStellarDetail(DEFAULT_VIEW_PREFERENCES.stellarDetail === 'natural' ? 'enhanced' : 'natural');
  setRenderFeatures({ ...DEFAULT_RENDER_FEATURES, belts: false, lensing: false });
  // The View category does not reach the Graphics stores.
  applyStoreViewPreferences(resetValues('view'));
  assert.equal(getSkyView().mode, 'classic');
  assert.equal(getAtmosphericDetail(), 'natural');
  applyStoreViewPreferences(resetValues('graphics'));
  assert.deepEqual({ ...getSkyView() }, { mode: 'galactic', quality: 'enhanced', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative' });
  assert.equal(getAtmosphericDetail(), DEFAULT_VIEW_PREFERENCES.atmosphericDetail);
  assert.equal(getStellarDetail(), DEFAULT_VIEW_PREFERENCES.stellarDetail);
  assert.deepEqual({ ...getRenderFeatures() }, { ...DEFAULT_RENDER_FEATURES });
});

// ---------------------------------------------------------------- saved category

test('only the last-open category is new saved state; it is validated and fail-safe to View', async () => {
  assert.equal(SETTINGS_CATEGORY_KEY, 'orbitographer.settingsCategory');
  for (const category of SETTINGS_CATEGORIES) assert.equal(decodeSettingsCategory(category), category);
  for (const bad of [null, undefined, '', 'Graphics', 'graphics ', '{"a":1}', 'preset', '__proto__', 'constructor']) {
    assert.equal(decodeSettingsCategory(bad as string | null), 'view', String(bad));
  }
  const store = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => { store.delete(key); }
  } });
  try {
    const { readSettingsCategory, writeSettingsCategory } = await import('../src/ui/viewPreferenceStorage.ts');
    assert.equal(readSettingsCategory(), 'view');
    writeSettingsCategory('graphics');
    assert.equal(store.get(SETTINGS_CATEGORY_KEY), 'graphics');
    assert.equal(readSettingsCategory(), 'graphics');
    store.set(SETTINGS_CATEGORY_KEY, 'nonsense');
    assert.equal(readSettingsCategory(), 'view');
    assert.equal([...store.keys()].filter(key => key.startsWith('orbitographer.viewPreferences')).length, 0, 'viewPreferences untouched');
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original); else Reflect.deleteProperty(globalThis, 'localStorage');
  }
  // viewPreferences v1 and its parser are unchanged: still no category in it.
  assert.doesNotMatch(read('../src/domain/viewPreferences.ts'), /settingsCategory|overallQuality/);
  assert.match(read('../src/ui/installerPreferences.ts'), /GROUPS_KEY, SETTINGS_CATEGORY_KEY, INSPECTOR_SECTIONS_KEY/);
});

// ---------------------------------------------------------------- docked panel

test('the docked width is temporary: at least 380 px, never saved, and a collapsed inspector comes back collapsed', () => {
  assert.equal(SETTINGS_PANEL_MIN_WIDTH, 380);
  const open = DEFAULT_WORKSPACE_LAYOUT;
  const shown = layoutWithSettings(open);
  assert.equal(shown.right.open, true);
  assert.equal(shown.right.width, 380, 'default 360 px inspector grows to the 380 px minimum');
  assert.equal(open.right.width, 360, 'the input layout is not modified');
  const wide = { ...open, right: { open: true, width: 520 } };
  assert.equal(layoutWithSettings(wide).right.width, 520, 'a wider inspector keeps its width');
  const collapsed = setPanelOpen(open, 'right', false);
  assert.equal(collapsed.right.open, false);
  const withSettings = layoutWithSettings(collapsed);
  assert.equal(withSettings.right.open, true, 'Settings opens a collapsed right panel');
  assert.equal(collapsed.right.open, false, 'and the saved layout still says collapsed, so closing collapses it again');
  assert.equal(effectiveLayout(withSettings, 1600).rightOpen, true);
  // The viewport keeps its MIN_VIEWPORT rule at narrow windows.
  const narrow = effectiveLayout(layoutWithSettings(open), 900);
  assert.ok(narrow.left + narrow.right <= 900);
  // App: only the EFFECTIVE layout changes; no layout update or resize is issued for Settings.
  assert.match(app, /const effective = settingsOpen \? effectiveLayout\(layoutWithSettings\(layout, textScale\), workspace\.windowWidth\) : workspace\.effective;/);
  const open_close = app.slice(app.indexOf('const closeSettings'), app.indexOf('const leftMax'));
  assert.doesNotMatch(open_close, /workspace\.update|setPanel\(/);
  assert.match(app, /\{effective\.rightOpen && !settingsOpen && <PanelResizer side="right"/, 'no resize while docked, so the width is never saved');
});

test('opening Settings keeps the inspector mounted and hidden, so closing restores it as it was', () => {
  // The inspector content is hidden with the collapsed-panel technique, never unmounted.
  assert.match(css, /\.inspector\.settings-open > \.panel-content\.inspector-content \{[^}]*content-visibility: hidden[^}]*visibility: hidden/);
  assert.match(app, /<div className="panel-content inspector-content" inert=\{!effective\.rightOpen \|\| settingsOpen\}>/);
  assert.doesNotMatch(app, /settingsOpen \? null : <div className="panel-content/);
  assert.match(app, /\{settingsOpen && <div className="panel-content settings-host">/, 'the panel mounts only while open');
  assert.match(app, /suspended=\{!effective\.rightOpen \|\| settingsOpen\}/, 'the hidden inspector preview pauses');
  assert.match(app, /aria-label=\{settingsOpen \? 'Settings' : 'Body inspector'\}/);
  // Layout commands give the slot back first.
  assert.match(app, /onToggleRight: \(\) => \{ if \(settingsOpen\) closeSettings\(\); else setPanel\('right', !layout\.right\.open\); \}/);
  assert.match(app, /onFocusMode: \(\) => \{ if \(settingsOpen\) closeSettings\(\); workspace\.update\(toggleFocusMode\); \}/);
});

test('the Settings button is the last control of the top bar and the old entry points are gone', () => {
  assert.match(masthead, /aria-label="Settings"/);
  assert.match(masthead, /data-tooltip="Settings"/);
  assert.ok(masthead.indexOf('className="head-status"') < masthead.indexOf('settings-button'), 'far right');
  assert.ok(masthead.indexOf('<WorkspaceMenu') < masthead.indexOf('settings-button'));
  assert.doesNotMatch(masthead, /Journal & Database Connection|onSettings/);
  assert.doesNotMatch(app, /<ViewSettings|DataConnectionDialog|View settings/);
  // Overlays, Nebulae, the 3D Orrery / System Map switch, the layout menu and Refresh stay where they were.
  assert.match(app, /<OverlaysPanel /);
  assert.match(app, /<NebulaPanel /);
  assert.match(app, />3D Orrery<\/button>/);
  assert.match(masthead, /aria-label="Workspace layout"/);
  assert.match(masthead, /aria-label="Refresh journals"/);
});

test('Esc closes and returns focus to the Settings button; the strip is a tablist with arrow keys', () => {
  assert.match(panel, /const onKeyDown = \(event: React\.KeyboardEvent\) => \{\s*if \(event\.key !== 'Escape'\) return;\s*event\.preventDefault\(\);\s*if \(confirm\) setConfirm\(null\);\s*else if \(query\) setQuery\(''\);\s*else close\(\);/);
  assert.match(app, /const closeSettings = \(\) => \{\s*if \(connectionBusy\.current\) return;\s*setSettingsOpen\(false\);\s*settingsButton\.current\?\.focus\(\);/);
  assert.match(app, /onClose=\{closeSettings\}/);
  assert.match(panel, /role="tablist" aria-orientation="vertical"/);
  assert.match(panel, /role="tab"[\s\S]*?aria-selected=\{category === id\}[\s\S]*?tabIndex=\{category === id \? 0 : -1\}/);
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) assert.match(panel, new RegExp("'" + key + "'"));
  // DOM order for Tab: strip, then search, then the controls, then the footer.
  assert.ok(panel.indexOf('className="settings-strip"') < panel.indexOf('className="settings-search"'));
  assert.ok(panel.indexOf('className="settings-search"') < panel.indexOf('className="settings-content"'));
  assert.ok(panel.indexOf('className="settings-content"') < panel.indexOf('className="settings-foot"'));
  // Every category tab has an accessible name.
  assert.match(panel, /aria-label=\{CATEGORY_TITLES\[id\]\}/);
  assert.deepEqual(SETTINGS_CATEGORIES.map(id => CATEGORY_TITLES[id]),
    ['View', 'Camera', 'Exploration', 'Graphics', 'Data & storage', 'Community data (Spansh)', 'About']);
  // The panel is not mounted while closed (no cost), and a connection change blocks closing and navigating away.
  assert.match(panel, /const close = \(\) => \{ if \(!busy\) props\.onClose\(\); \};/);
  assert.match(panel, /disabled=\{busy && category !== id\}/);
});

test('the connection form is shared, not forked, and startup recovery still uses it', () => {
  const connection = read('../src/ui/DataConnection.tsx');
  assert.match(connection, /export function ConnectionForm\(/);
  assert.match(connection, /<ConnectionForm key=\{`recovery-\$\{recoveryMode\}`\}/);
  assert.match(connection, /<ConnectionForm connection=\{connection\} onSaved=\{setConnection\} onClose=\{exitDataSetup\} \/>/);
  assert.match(panel, /<ConnectionForm connection=\{props\.connection\} onSaved=\{props\.onConnectionSaved\}/);
  assert.match(app, /function connectionBusyChanged\(busy: boolean\) \{\s*connectionBusy\.current = busy;\s*catalogPublisher\.setBusy\(busy\);/);
  assert.match(app, /function connectionSaved\(next: DataConnection\) \{\s*setConnection\(next\);\s*setSettingsOpen\(false\);/);
});

// ---------------------------------------------------------------- Spansh

test('Spansh stays opt-in: switch only from the native status, disclosure verbatim, own category', () => {
  assert.equal(createHash('sha256').update(COMMUNITY_NETWORK_DISCLOSURE).digest('hex'),
    '703c0d75e06ea12c25198a41956d9b9aa6930334875ab76cc1378fa52f2f0cba', 'the disclosure text is unchanged');
  assert.match(panel, /data-community-disclosure>\{COMMUNITY_NETWORK_DISCLOSURE\}/);
  // The switch shows the native status and sends only the user's choice; nothing in the panel turns it on.
  assert.match(panel, /<Switch setting="community-data"[^>]*checked=\{status\.enabled\}/);
  assert.match(panel, /onChange=\{enabled => void update\(\{ enabled \}\)\}/);
  assert.doesNotMatch(panel, /enabled: true|\{ enabled: !?true \}/);
  assert.match(panel, /Off · journal data only, no internet/);
  assert.match(panel, /const communityCategory = isDesktop\(\)\s*\? <CommunityDataSettings/);
  assert.equal(CATEGORY_TITLES.community, 'Community data (Spansh)');
  // It loads its status when its category is shown (mounted only then), not at launch.
  assert.match(panel, /function CommunityDataSettings\(\{ onChanged \}/);
  assert.doesNotMatch(app, /CommunityDataSettings/);
  // Search and reset can reach it by name only; reset never does.
  assert.ok(searchSettings('spansh').some(entry => entry.id === 'community-data'));
  assert.ok(!Object.keys(resetValues('all')).some(key => /community|spansh/i.test(key)));
});

test('About: version, links, credits and a hidden Help-center placeholder', () => {
  assert.match(panel, /Version \{APP_VERSION\}/);
  for (const text of ['https://github.com/Puppies-On-Acid/orbitographer', 'https://discord.gg/S6X4GTDMJr', 'orbitographer@gmail.com']) {
    assert.ok(panel.includes(text), text);
  }
  for (const credit of ['EDAstro, CMDR Orvidius and CMDR Marx', 'COMMUNITY_CREDIT', 'Fab Standard License', 'not affiliated with, endorsed by, or sponsored by Frontier Developments']) {
    assert.ok(panel.includes(credit), credit);
  }
  assert.match(panel, /<div data-help-center-slot hidden><\/div>/);
});

test('About links open through one fixed-name command; Copy remains', () => {
  // The page sends only the three names; no address is built or passed for opening.
  assert.match(panel, /name: 'repository'[^}]*openLabel: 'Open the public repository'/);
  assert.match(panel, /name: 'discord'[^}]*openLabel: 'Open the Discord invite'/);
  assert.match(panel, /name: 'email'[^}]*openLabel: 'Write an email to Orbitographer'/);
  assert.match(panel, /openProjectLink\(link\.name\)/);
  assert.doesNotMatch(panel, /window\.open|location\.href|mailto:/);
  assert.match(panel, /aria-label=\{'Copy ' \+ link\.label \+ ' address'\}/);
  assert.match(panel, /Couldn't open your browser; the address is copied\./);
  assert.doesNotMatch(panel, /no external-link opener/);
  const service = read('../src/services/catalog.ts');
  assert.match(service, /export type ProjectLink = 'repository' \| 'discord' \| 'email';/);
  assert.match(service, /invoke<void>\('open_project_link', \{ link \}\)/);
  // Native side: fixed names, no shell, no new capability.
  const main = read('../src-tauri/src/main.rs');
  assert.match(main, /std::process::Command::new\(launcher\)\s*\.arg\(target\)/);
  assert.match(main, /let launcher = "explorer\.exe";/);
  assert.match(main, /let launcher = "xdg-open";/);
  assert.doesNotMatch(main, /"cmd"|cmd\.exe|powershell/i);
  assert.doesNotMatch(read('../src-tauri/capabilities/default.json'), /"(?:opener|shell):/);
});

test('masthead Settings button: gear + word, sharing the Spansh pill styles', () => {
  const masthead = read('../src/ui/Masthead.tsx');
  const css = read('../src/ui/style.css');
  assert.match(masthead, /className="settings-button" aria-label="Settings"/);
  assert.match(masthead, /aria-expanded=\{settings\.open\} aria-controls="settingsPanel"/);
  assert.match(masthead, /settings-button-glyph" aria-hidden="true"><SettingsIcon \/><\/span><span className="settings-button-label">Settings<\/span>/);
  // One shared rule set: the base, hover/expanded and glyph rules list both buttons; no copied values.
  assert.match(css, /\.spansh-search-button, \.settings-button \{\s*display: inline-flex;/);
  assert.match(css, /\.settings-button:hover, \.settings-button\[aria-expanded="true"\] \{/);
  assert.match(css, /\.spansh-search-glyph, \.settings-button-glyph \{ color: var\(--ob-accent\)/);
  assert.doesNotMatch(css, /\.settings-button \{ width: 30px/);
  // Below about 920 px the label hides so the picker row fits at the 880 px minimum with Spansh on; the accessible name stays.
  assert.match(css, /@media \(max-width: 919px\) \{ \.settings-button-label \{ display: none; \} \}/);
  // The same cut-off at proportionally wider windows for Large (x1.15) and Extra large (x1.3) text.
  assert.match(css, /@media \(max-width: 1056px\) \{ :root\[data-text-size="large"\] \.settings-button-label \{ display: none; \} \}/);
  assert.match(css, /@media \(max-width: 1194px\) \{ :root\[data-text-size="extra-large"\] \.settings-button-label \{ display: none; \} \}/);
  // Owner review 2026-12-17: category names beside the icons in a wide panel, a larger category heading, and full-width folder fields.
  const panel = read('../src/ui/SettingsPanel.tsx');
  assert.match(panel, /<SettingsCategoryIcon category=\{id\} \/>\s*<span className="settings-tab-label" aria-hidden="true">\{CATEGORY_TITLES\[id\]\}<\/span>/);
  assert.match(panel, /aria-label=\{CATEGORY_TITLES\[id\]\}/, 'the tab keeps its accessible name');
  assert.match(css, /\.settings-tab-label \{ display: none; \}\n@container settings \(min-width: 37\.5rem\) \{/, 'labels from 600 px at Normal (rem follows the text size)');
  // The settings host must out-rank `.inspector .panel-content`, which names every inspector panel container `inspector`.
  assert.match(css, /\.inspector \.panel-content\.settings-host \{ container: settings \/ inline-size; \}/);
  assert.doesNotMatch(css, /^\.settings-host \{ container:/m);
  assert.match(css, /\.settings-category-title \{[^}]*font-size: var\(--ob-text-xl\)/);
  assert.match(read('../src/ui/DataConnection.tsx'), /'settings-modal connection-panel' : 'connection-form'/);
  assert.match(css, /\.connection-form \.connection-field input \{ flex: 1 1 auto; width: 100%;/);
});

test('Interface text size is a View setting, searchable and reset with View', () => {
  const entry = SETTING_ENTRIES.find(item => item.id === 'interface-text-size');
  assert.ok(entry);
  assert.equal(entry.category, 'view');
  assert.ok(!entry.cost, 'not a Graphics control: no performance note');
  assert.ok(RESET_FIELDS.view.includes('interfaceTextSize'));
  // The docked panel's minimum width grows with the text (380 px at Normal).
  assert.equal(layoutWithSettings(DEFAULT_WORKSPACE_LAYOUT).right.width, 380);
  assert.equal(layoutWithSettings(DEFAULT_WORKSPACE_LAYOUT, 1.15).right.width, 437);
  assert.equal(layoutWithSettings(DEFAULT_WORKSPACE_LAYOUT, 1.3).right.width, 494);
  assert.equal(layoutWithSettings(DEFAULT_WORKSPACE_LAYOUT, Number.NaN).right.width, 380);
  assert.match(app, /effectiveLayout\(layoutWithSettings\(layout, textScale\), workspace\.windowWidth\)/);
  for (const query of ['font', 'text size', 'larger', 'smaller']) {
    assert.ok(searchSettings(query).some(item => item.id === 'interface-text-size'), query);
  }
});
