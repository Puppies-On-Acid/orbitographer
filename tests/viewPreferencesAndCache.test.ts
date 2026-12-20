// v0.5.6 follow-up: persistent View Settings (validation, round-trip, restore
// before first render) and the memory-budgeted terrestrial bake cache.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_VIEW_PREFERENCES, VIEW_PREFERENCES_KEY, VIEW_PREFERENCES_VERSION, decodeViewPreferences, encodeViewPreferences,
  parseViewPreferences, type ViewPreferences
} from '../src/domain/viewPreferences.ts';
import { DEFAULT_RENDER_FEATURES, VIEW_PRESETS } from '../src/domain/renderFeatures.ts';
import { DEFAULT_SKY_VIEW } from '../src/rendering/skyView.ts';
import { DEFAULT_TEXTURE_QUALITY } from '../src/domain/textureQuality.ts';
import { ByteBudgetLru } from '../src/domain/byteBudgetCache.ts';
import { RECORD_BADGE_MODES } from '../src/domain/galacticRecords.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const MiB = 1024 * 1024;

// ---------------------------------------------------------------- preferences
test('defaults match every store default (first launch looks exactly as before)', () => {
  const d = DEFAULT_VIEW_PREFERENCES;
  assert.equal(d.textureQuality, DEFAULT_TEXTURE_QUALITY);
  assert.deepEqual({ mode: d.skyMode, quality: d.skyQuality, nebulaVisibility: d.nebulaVisibility, nebulaPreviews: d.nebulaPreviews }, { ...DEFAULT_SKY_VIEW });
  assert.deepEqual(d.features, DEFAULT_RENDER_FEATURES);
  assert.equal(d.distanceMode, 'logarithmic'); assert.equal(d.bodySizeMode, 'exaggerated');
  assert.equal(d.showOrbitLines, true); assert.equal(d.showBodyLabels, false); assert.equal(d.planetDisplayMode, 'exploration');
  assert.equal(d.cameraRotation, 'unrestricted');
  assert.equal(d.recordedDataOnly, false);
  assert.equal(d.autoInspectScans, true, 'automatic inspection is on by default');
  assert.equal(d.workspaceView, 'orrery');
  assert.equal(d.showMapBodyLabels, true);
  for (const key of ['brownDwarfEnhanced', 'youngStarEnvironment', 'evolvedStarEnvironment', 'compactStarEffects', 'stellarInteractions'] as const) assert.equal(d[key], false, key);
  // App and stores still use the same literals.
  const app = read('../src/ui/App.tsx');
  assert.match(app, /useState<DistanceMode>\(\(\) => initialViewPreferences\(\)\.distanceMode\)/);
});

test('a custom combination and both presets round-trip exactly', () => {
  const custom: ViewPreferences = { ...DEFAULT_VIEW_PREFERENCES, distanceMode: 'linear', bodySizeMode: 'real', showOrbitLines: false, showBodyLabels: true, showMapBodyLabels: false, cameraRotation: 'restricted', recordedDataOnly: true, autoInspectScans: false, workspaceView: 'system-map',
    textureQuality: 'high', planetDisplayMode: 'physical', atmosphericDetail: 'natural', brownDwarfEnhanced: true, youngStarEnvironment: true, evolvedStarEnvironment: true,
    compactStarEffects: true, stellarInteractions: true, skyMode: 'classic', skyQuality: 'basic', nebulaVisibility: 'enhanced', nebulaPreviews: 'established',
    features: { craters: false, atmospheres: true, stellarPlasma: false, lensing: true, belts: false, nebulae: true, stellarTransients: false }, stellarDetail: 'enhanced' };
  assert.deepEqual(decodeViewPreferences(encodeViewPreferences(custom)), custom);
  for (const preset of Object.values(VIEW_PRESETS)) {
    const prefs: ViewPreferences = { ...DEFAULT_VIEW_PREFERENCES, textureQuality: preset.textureQuality, skyQuality: preset.skyQuality, features: preset.features };
    assert.deepEqual(decodeViewPreferences(encodeViewPreferences(prefs)), prefs);
  }
  assert.match(encodeViewPreferences(custom), new RegExp('^\\{"version":' + VIEW_PREFERENCES_VERSION + ','));
});

test('validation is fail-safe per field; bad documents restore the defaults', () => {
  for (const text of [null, '', 'not json', '[]', '42', '{"version":2,"preferences":{}}', '{"preferences":{"textureQuality":"low"}}', '{"version":1,"preferences":[]}']) {
    assert.deepEqual(decodeViewPreferences(text), DEFAULT_VIEW_PREFERENCES, String(text));
  }
  const mixed = parseViewPreferences({ version: 1, preferences: {
    textureQuality: 'ultra', distanceMode: 'linear', showOrbitLines: 'yes', showBodyLabels: true, skyMode: 'off', skyQuality: 7,
    features: { craters: false, lensing: 'no', unknown: true }, extra: 'ignored', planetDisplayMode: 'physical'
  } });
  assert.equal(mixed.textureQuality, DEFAULT_VIEW_PREFERENCES.textureQuality, 'unknown enum -> default');
  assert.equal(mixed.distanceMode, 'linear');
  assert.equal(mixed.showOrbitLines, true, 'mistyped -> default');
  assert.equal(mixed.cameraRotation, 'unrestricted', 'existing preferences without the field remain valid');
  assert.equal(parseViewPreferences({ version: 1, preferences: { cameraRotation: 'invalid' } }).cameraRotation, 'unrestricted');
  assert.equal(mixed.showBodyLabels, true);
  assert.equal(mixed.showMapBodyLabels, true, 'existing preferences default to visible map labels');
  assert.equal(parseViewPreferences({ version: 1, preferences: { showMapBodyLabels: 'off' } }).showMapBodyLabels, true);
  assert.equal(mixed.recordedDataOnly, false);
  assert.equal(mixed.workspaceView, 'orrery');
  assert.equal(parseViewPreferences({ version: 1, preferences: { recordedDataOnly: 'yes' } }).recordedDataOnly, false);
  assert.equal(mixed.skyMode, 'off');
  assert.equal(mixed.skyQuality, 'enhanced');
  assert.equal(mixed.planetDisplayMode, 'physical');
  assert.deepEqual(mixed.features, { ...DEFAULT_RENDER_FEATURES, craters: false });
  assert.ok(!('extra' in mixed) && !('unknown' in mixed.features), 'unknown fields are dropped');
});

test('record badge mode defaults on upgrade and all four choices round-trip independently of rendering', () => {
  const saved = { version: 1, preferences: { distanceMode: 'linear', textureQuality: 'low' } };
  const migrated = parseViewPreferences(saved);
  assert.equal(DEFAULT_VIEW_PREFERENCES.recordBadgeMode, 'notable');
  assert.equal(migrated.recordBadgeMode, 'notable');
  assert.equal(migrated.distanceMode, 'linear');
  assert.equal(migrated.textureQuality, 'low');
  assert.deepEqual(parseViewPreferences({ ...saved, preferences: { ...saved.preferences, recordBadgeMode: 'invalid' } }), migrated);
  for (const recordBadgeMode of RECORD_BADGE_MODES) {
    for (const preset of Object.values(VIEW_PRESETS)) {
      const prefs = { ...migrated, recordBadgeMode, textureQuality: preset.textureQuality, skyQuality: preset.skyQuality, features: preset.features };
      assert.deepEqual(decodeViewPreferences(encodeViewPreferences(prefs)), prefs);
    }
  }
});

test('preferences are restored before the first render and kept out of journal data', () => {
  const main = read('../src/main.tsx');
  const restoreAt = main.indexOf('restoreViewPreferences();'), renderAt = main.indexOf('createRoot(root).render(');
  assert.ok(restoreAt > 0 && restoreAt < renderAt, 'restore precedes render');
  assert.match(main, /if \(!\(import\.meta\.env\.DEV && REVIEW_ROUTES\.some\(route => params\.has\(route\)\)\)\) restoreViewPreferences\(\);/);
  const storage = read('../src/ui/viewPreferenceStorage.ts');
  assert.match(storage, /localStorage\?\.getItem\(VIEW_PREFERENCES_KEY\)/);
  assert.match(storage, /localStorage\?\.setItem\(VIEW_PREFERENCES_KEY, text\)/);
  assert.doesNotMatch(storage, /services\/catalog|invoke\(|sqlite/i, 'never the journal/catalog database');
  assert.equal(VIEW_PREFERENCES_KEY, 'orbitographer.viewPreferences');
  // Every View Settings store is restored.
  for (const setter of ['setPlanetDisplayMode', 'setBrownDwarfView', 'setYoungStarEnvironment', 'setEvolvedStarEnvironment',
    'setCompactStarEffects', 'setStellarInteractions', 'setSkyView', 'setRenderFeatures']) assert.match(storage, new RegExp(setter + '\\('), setter);
  const app = read('../src/ui/App.tsx');
  assert.match(app, /useViewPreferencePersistence\(\{ distanceMode, bodySizeMode, adaptiveBodyScaling, adaptiveStrength, showOrbitLines, showBodyLabels, showMapBodyLabels, textureQuality, cameraRotation, recordedDataOnly, autoInspectScans, recordBadgeMode, workspaceView \}\);/);
  assert.match(app, /isSystemMap \? showMapBodyLabels : showBodyLabels/);
  assert.match(read('../src/ui/App.tsx'), /useState<CameraRotationMode>\(\(\) => initialViewPreferences\(\)\.cameraRotation\)/);
});

// ---------------------------------------------------------------- byte-budget LRU
const bytes = (n: number) => new Uint8Array(n);
test('ByteBudgetLru evicts least-recently-used entries by bytes', () => {
  const cache = new ByteBudgetLru<string, Uint8Array>(100, v => v.byteLength);
  cache.set('a', bytes(40)); cache.set('b', bytes(40));
  assert.equal(cache.bytes, 80);
  cache.get('a'); // a becomes most recent
  cache.set('c', bytes(40)); // evicts b (least recent)
  assert.deepEqual([cache.has('a'), cache.has('b'), cache.has('c')], [true, false, true]);
  assert.equal(cache.bytes, 80);
  // Replacing a key re-accounts its size.
  cache.set('a', bytes(10));
  assert.equal(cache.bytes, 50);
  // Larger than the whole budget: never stored, evicts nothing.
  assert.equal(cache.set('huge', bytes(101)), false);
  assert.equal(cache.has('huge'), false); assert.equal(cache.size, 2);
  cache.trim(20);
  assert.ok(cache.bytes <= 20); assert.equal(cache.size as number, 1);
  cache.clear();
  assert.deepEqual([cache.size, cache.bytes], [0, 0]);
  assert.throws(() => new ByteBudgetLru(-1, () => 0));
});

test('repeated set/get/trim cycles never leak accounting (switching soak)', () => {
  const budget = 256 * MiB, bake = 26 * MiB;
  const cache = new ByteBudgetLru<string, { size: number }>(budget, v => v.size);
  for (let cycle = 0; cycle < 50; cycle++) {
    for (let k = 0; k < 30; k++) cache.set('body-' + ((k * 7 + cycle) % 40), { size: bake });
    assert.ok(cache.bytes <= budget, 'within budget');
    assert.equal(cache.bytes, cache.size * bake, 'bytes match entries');
    if (cycle % 5 === 0) { cache.trim(0); assert.deepEqual([cache.size, cache.bytes], [0, 0]); }
  }
  assert.equal(Math.floor(budget / bake), 9, 'about ten 2K bakes fit');
});

test('terrestrial cache uses the 256 MiB byte budget and Low releases it', () => {
  const source = read('../src/rendering/terrestrialTextureCache.ts');
  assert.match(source, /export const TERRESTRIAL_CACHE_BUDGET_BYTES = 256 \* 1024 \* 1024 - CLOUD_CACHE_BUDGET_BYTES;/);
  assert.match(source, /new ByteBudgetLru<string, CloudResult>\(CLOUD_CACHE_BUDGET_BYTES/);
  assert.match(source, /new ByteBudgetLru<string, TerrestrialResult>\(TERRESTRIAL_CACHE_BUDGET_BYTES, terrestrialBakeBytes\)/);
  assert.match(source, /result\.bake\.albedo\.byteLength \+ result\.bake\.normal\.byteLength \+ result\.bake\.roughness\.byteLength/);
  assert.doesNotMatch(source, /MAX_CACHED/);
  assert.match(read('../src/rendering/OrreryScene.tsx'), /if \(plan\.minimal\) trimTerrestrialCache\(0\);/);
});

test('a clear (High -> Low) is never refilled by bakes requested before it', () => {
  const cache = new ByteBudgetLru<string, Uint8Array>(100, v => v.byteLength);
  const inFlight = cache.generation;          // bake requested at High
  cache.set('kept', bytes(10));
  cache.clear();                              // switch to Low
  assert.equal(cache.setIfCurrent(inFlight, 'late', bytes(10)), false, 'stale in-flight result is not cached');
  assert.deepEqual([cache.size, cache.bytes, cache.has('late')], [0, 0, false]);
  // A request made after the clear (back at High) caches normally; trims that are not a clear keep the generation.
  const fresh = cache.generation;
  cache.trim(50);
  assert.equal(cache.setIfCurrent(fresh, 'new', bytes(10)), true);
  assert.equal(cache.has('new'), true);
  const source = read('../src/rendering/terrestrialTextureCache.ts');
  assert.match(source, /const generation = cache\.generation;[\s\S]*scheduleBake[\s\S]*cache\.setIfCurrent\(generation, key, result\)/);
  assert.match(source, /if \(bytes <= 0\)\s*\{\s*cache\.clear\(\);\s*clearDecodedBases\(\);\s*\}\s*else cache\.trim\(bytes\);/);
  assert.match(source, /function clearDecodedBases\(\)\s*\{\s*baseGeneration\+\+;\s*clearDecodedWorkerBases\(baseGeneration\);\s*\}/);
  assert.doesNotMatch(source, /cache\.set\(recipe\.key/);
});

test('"Automatically inspect scanned and mapped bodies" persists off; missing or invalid values stay on', () => {
  const off = { ...DEFAULT_VIEW_PREFERENCES, autoInspectScans: false };
  assert.equal(decodeViewPreferences(encodeViewPreferences(off)).autoInspectScans, false);
  // A preference document saved before this option existed starts enabled.
  const older = JSON.stringify({ version: VIEW_PREFERENCES_VERSION, preferences: { distanceMode: 'linear' } });
  assert.equal(decodeViewPreferences(older).autoInspectScans, true);
  const invalid = JSON.stringify({ version: VIEW_PREFERENCES_VERSION, preferences: { autoInspectScans: 'no' } });
  assert.equal(decodeViewPreferences(invalid).autoInspectScans, true);
});

// Existing profiles retain their baseline, and opting in persists.
test('adaptive body scaling is opt-in and round-trips independently', () => {
  assert.equal(DEFAULT_VIEW_PREFERENCES.adaptiveBodyScaling, false);
  assert.equal(parseViewPreferences({ version: 1, preferences: { adaptiveBodyScaling: 'yes' } }).adaptiveBodyScaling, false);
  assert.equal(parseViewPreferences({ version: 1, preferences: { distanceMode: 'linear' } }).adaptiveBodyScaling, false);
  const adapted = { ...DEFAULT_VIEW_PREFERENCES, adaptiveBodyScaling: true, bodySizeMode: 'real' as const };
  assert.deepEqual(decodeViewPreferences(encodeViewPreferences(adapted)), adapted);
});

test('E2: adaptive strength defaults to Enhanced, validates independently and persists at every slider position', () => {
  assert.equal(DEFAULT_VIEW_PREFERENCES.adaptiveStrength, 50);
  assert.equal(parseViewPreferences({ version: 1, preferences: { adaptiveBodyScaling: true } }).adaptiveStrength, 50);
  for (const adaptiveStrength of [-1,101,2.5,'50',null,Infinity,NaN]) {
    const parsed = parseViewPreferences({ version: 1, preferences: { adaptiveStrength, adaptiveBodyScaling: true, distanceMode: 'linear' } });
    assert.equal(parsed.adaptiveStrength, 50);
    assert.equal(parsed.adaptiveBodyScaling, true);
    assert.equal(parsed.distanceMode, 'linear');
  }
  for (let adaptiveStrength = 0; adaptiveStrength <= 100; adaptiveStrength++) {
    const prefs = { ...DEFAULT_VIEW_PREFERENCES, adaptiveStrength };
    assert.deepEqual(decodeViewPreferences(encodeViewPreferences(prefs)), prefs);
  }
});

test('E2: accessible strength slider is independent, persisted and redraws existing scene', () => {
  const ui = read('../src/ui/SettingsPanel.tsx');
  assert.match(ui, /<label className="view-setting-label" htmlFor=\{id\}>Scaling strength<\/label>/);
  assert.match(ui, /type="range" min=\{MIN_ADAPTIVE_STRENGTH\} max=\{MAX_ADAPTIVE_STRENGTH\} step=\{1\}/);
  assert.match(ui, /disabled=\{!props\.adaptiveBodyScaling \|\| !!props\.systemMap\}/);
  const app = read('../src/ui/App.tsx');
  assert.match(app, /useState\(\(\) => initialViewPreferences\(\)\.adaptiveStrength\)/);
  assert.match(app, /adaptiveStrength=\{adaptiveStrength\} onAdaptiveStrength=\{setAdaptiveStrength\}/);
  assert.match(app, /adaptiveBodyScaling=\{adaptiveBodyScaling\} adaptiveStrength=\{adaptiveStrength\}/);
  const storage = read('../src/ui/viewPreferenceStorage.ts');
  assert.match(storage, /adaptiveStrength: app\.adaptiveStrength/);
  assert.match(storage, /app\.adaptiveBodyScaling, app\.adaptiveStrength, app\.showOrbitLines/);
  const scene = read('../src/rendering/OrreryScene.tsx');
  assert.match(scene, /adaptiveCalibrationRef\.current = adaptiveScaleCalibration\(adaptiveStrength\);\s*sceneActions\.current\?\.redraw\(\);\s*\}, \[adaptiveBodyScaling, adaptiveStrength\]\);/);
  assert.match(scene, /adaptiveRadiusFactor\(item\.baselineRadius, distance, focal, calibration\)/);
  assert.match(scene, /spaciousRadiusFactor\(item\.baselineRadius, distance, focal, calibration\)/);
});

test('E3: NLIPS scene uses radial distance and world-only clearance, never projected overlap', () => {
  const scene = read('../src/rendering/OrreryScene.tsx');
  const block = scene.slice(scene.indexOf('const applyAdaptiveSizes ='), scene.indexOf('const draw =', scene.indexOf('const applyAdaptiveSizes =')));
  assert.match(block, /worldOf\(item, adaptWorldPosition\)\.distanceTo\(camera\.position\)/);
  assert.match(block, /spaciousClearanceFactors\(entries\)/);
  assert.match(block, /adaptiveCameraLimit\(extent, distance, camera\.near\)/);
  assert.doesNotMatch(block, /matrixWorldInverse|viewX|viewY|camera\.far|adaptiveFrustumFactor/);
  assert.doesNotMatch(read('../src/domain/adaptiveBodyScale.ts'), /screenEnvelope|extraRoomFraction|adaptiveFrustumFactor/);
});

test('Science overlays default off, validate per switch and round-trip', async () => {
  const { DEFAULT_SCIENCE_OVERLAYS } = await import('../src/domain/viewPreferences.ts');
  assert.deepEqual(DEFAULT_VIEW_PREFERENCES.overlays, DEFAULT_SCIENCE_OVERLAYS);
  assert.ok(Object.values(DEFAULT_SCIENCE_OVERLAYS).every(v => v === false), 'every overlay is opt-in');
  const on = { ...DEFAULT_VIEW_PREFERENCES, overlays: { hill: true, roche: false, lobes: true, lagrange: false, habitableZone: true } };
  assert.deepEqual(decodeViewPreferences(encodeViewPreferences(on)).overlays, on.overlays);
  const mixed = decodeViewPreferences(JSON.stringify({ version: VIEW_PREFERENCES_VERSION,
    preferences: { ...DEFAULT_VIEW_PREFERENCES, overlays: { hill: 'yes', lagrange: true, extra: true } } }));
  assert.deepEqual(mixed.overlays, { ...DEFAULT_SCIENCE_OVERLAYS, lagrange: true });
  const missing = decodeViewPreferences(JSON.stringify({ version: VIEW_PREFERENCES_VERSION, preferences: { distanceMode: 'linear' } }));
  assert.deepEqual(missing.overlays, DEFAULT_SCIENCE_OVERLAYS, 'older saved preferences gain the defaults');
});

// ------------------------------------------------- Interface text size
test('Interface text size: Normal by default, validated per field, and older saved settings stay valid', async () => {
  const { INTERFACE_TEXT_SIZES, INTERFACE_TEXT_SCALE } = await import('../src/domain/viewPreferences.ts');
  assert.equal(DEFAULT_VIEW_PREFERENCES.interfaceTextSize, 'normal');
  assert.deepEqual([...INTERFACE_TEXT_SIZES], ['small', 'normal', 'large', 'extra-large']);
  assert.deepEqual({ ...INTERFACE_TEXT_SCALE }, { small: 1, normal: 1, large: 1.15, 'extra-large': 1.3 });
  for (const size of INTERFACE_TEXT_SIZES) {
    const text = encodeViewPreferences({ ...DEFAULT_VIEW_PREFERENCES, interfaceTextSize: size });
    assert.equal(decodeViewPreferences(text).interfaceTextSize, size, size + ' round-trips');
  }
  // A save from before the setting existed (no field) restores Normal and keeps everything else.
  const old = { version: VIEW_PREFERENCES_VERSION, preferences: { distanceMode: 'linear', showBodyLabels: true } };
  const restored = parseViewPreferences(old);
  assert.equal(restored.interfaceTextSize, 'normal');
  assert.equal(restored.distanceMode, 'linear');
  assert.equal(restored.showBodyLabels, true);
  for (const bad of ['huge', 'Large', 2, null, true]) {
    const parsed = parseViewPreferences({ version: VIEW_PREFERENCES_VERSION, preferences: { interfaceTextSize: bad, distanceMode: 'linear' } });
    assert.equal(parsed.interfaceTextSize, 'normal', 'unknown ' + String(bad) + ' falls back to Normal');
    assert.equal(parsed.distanceMode, 'linear', 'without rejecting the other fields');
  }
});

test('Interface text size: restored before the first render, saved, and applied as the root data-text-size attribute', () => {
  const storage = read('../src/ui/viewPreferenceStorage.ts');
  assert.match(storage, /if \(values\.interfaceTextSize !== undefined\) applyInterfaceTextSize\(values\.interfaceTextSize\);/);
  assert.match(storage, /if \(next === DEFAULT_INTERFACE_TEXT_SIZE\) root\.removeAttribute\('data-text-size'\);\s*else root\.setAttribute\('data-text-size', next\);/);
  assert.match(storage, /interfaceTextSize, cameraRotation/, 'the persistence hook saves it');
  const panel = read('../src/ui/SettingsPanel.tsx');
  assert.match(panel, /<Segmented setting="interface-text-size" label="Interface text size" value=\{textSize\} onChange=\{applyInterfaceTextSize\}\s*stacked/);
  for (const value of ['small', 'normal', 'large', 'extra-large']) assert.match(panel, new RegExp(`\\{ value: '${value}', label: '`));
});
