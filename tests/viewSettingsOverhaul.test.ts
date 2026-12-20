// v0.5.6 View Settings overhaul: three-tier Texture Quality (Low = lightweight
// SVG for every class), independent render features that remove work rather
// than hide it, and the reorganised View Settings contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import * as THREE from 'three';
import {
  LOW_GAS_TINTS, LOW_PATTERNS, LOW_TEXTURE_ROOT, lowQualityAppearance, lowStellarPattern, lowTexturePath
} from '../src/domain/lowQualityAppearance.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { PLANET_CLASS_JOURNAL_NAMES } from '../src/domain/environment.ts';
import { STELLAR_RENDERED_FAMILIES } from '../src/domain/materialCatalog.ts';
import {
  DEFAULT_RENDER_FEATURES, VIEW_PRESETS, featureApplies, featureInactiveNote, renderPlan, type RenderFeatures
} from '../src/domain/renderFeatures.ts';
import { DEMO_SYSTEMS } from '../src/domain/demoGallery.ts';
import { terrestrialRecipe, type TerrestrialRecipe } from '../src/domain/terrestrialRecipe.ts';
import { CRATER_MODEL_VERSION } from '../src/domain/craters.ts';
import { effectiveTextureQuality, surfaceModeForQuality, textureQualityNote } from '../src/domain/textureQuality.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';
import { needsTerrestrialBake } from '../src/rendering/terrestrialMaterial.ts';
import { createStellarEffects } from '../src/rendering/stellarEffects.ts';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { buildBodyModelNotes } from '../src/rendering/bodyModelNotes.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import type { BodyRecord, RawScan } from '../src/domain/types.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const ADDRESS = '3932277478106';
const star = (id: number, starType: string, extra: RawScan = {}): BodyRecord =>
  ({ id, name: 'Star ' + id, kind: 'Star', scan: { BodyID: id, StarType: starType, Radius: 6.9e8, SurfaceTemperature: 5800, StellarMass: 1, ...extra } });
const planet = (id: number, planetClass: string, extra: RawScan = {}): BodyRecord =>
  ({ id, name: 'Planet ' + id, kind: 'Planet', scan: { BodyID: id, PlanetClass: planetClass, Radius: 2.4e6, SurfaceTemperature: 300, ...extra } });
const low = (body: BodyRecord) => lowQualityAppearance(body, classifyAppearance(body));
const allBodies = () => DEMO_SYSTEMS.flatMap(system => system.bodies.map(body => ({ system, body })));

// ---------------------------------------------------------------- Low SVG coverage
test('Low: every exact stellar family has a supported lightweight appearance', () => {
  for (const family of STELLAR_RENDERED_FAMILIES) {
    const appearance = low(star(1, family === 'SupermassiveBlackHole' ? 'SupermassiveBlackHole' : family));
    assert.equal(appearance.fallback, false, family);
    assert.equal(appearance.pattern, lowStellarPattern(family), family);
    assert.ok(appearance.texturePath.startsWith(LOW_TEXTURE_ROOT) && appearance.texturePath.endsWith('.svg'), family);
  }
  // Exact literals keep their morphology (never reduced to an initial).
  assert.equal(low(star(1, 'H')).pattern, 'star-black-hole');
  assert.equal(low(star(1, 'SupermassiveBlackHole')).pattern, 'star-black-hole');
  assert.equal(low(star(1, 'K_OrangeGiant')).pattern, 'star-giant');
  assert.equal(low(star(1, 'K')).pattern, 'star-dwarf');
  assert.equal(low(star(1, 'DO')).pattern, 'star-smooth', 'DO is a white dwarf, not O');
  assert.equal(low(star(1, 'T')).pattern, 'star-brown-dwarf');
  assert.equal(low(star(1, 'TTS')).pattern, 'star-dwarf', 'TTS is not a T brown dwarf');
  assert.equal(low(star(1, 'WC')).pattern, 'star-smooth');
  assert.equal(low(star(1, 'C')).pattern, 'star-giant');
  // Colour follows the class palette: an M dwarf and an A dwarf differ.
  assert.notEqual(low(star(1, 'M')).tint, low(star(1, 'A')).tint);
});

test('Low: every planet class has a supported appearance; gas classes are distinguishable', () => {
  const gasTints = new Map<number, string>();
  for (const [key, names] of Object.entries(PLANET_CLASS_JOURNAL_NAMES)) {
    for (const name of names) {
      const appearance = low(planet(2, name));
      assert.equal(appearance.fallback, false, name);
      assert.equal(appearance.id, 'planet:' + key, name);
    }
    const appearance = low(planet(2, names[0]));
    if (appearance.pattern === 'planet-gas') {
      assert.ok(!gasTints.has(appearance.tint), 'gas tint ' + key + ' duplicates ' + gasTints.get(appearance.tint));
      gasTints.set(appearance.tint, key);
    }
  }
  assert.equal(gasTints.size, Object.keys(LOW_GAS_TINTS).length, 'every gas class has its own tint');
  // Distinct morphologies where the class differs in kind.
  assert.equal(low(planet(2, 'Earthlike body')).pattern, 'planet-earth');
  assert.equal(low(planet(2, 'Water world')).pattern, 'planet-ocean');
  assert.equal(low(planet(2, 'Ammonia world')).pattern, 'planet-ocean');
  assert.notEqual(low(planet(2, 'Water world')).tint, low(planet(2, 'Ammonia world')).tint);
  assert.equal(low(planet(2, 'Icy body')).pattern, 'planet-icy');
  assert.equal(low(planet(2, 'Metal rich body')).pattern, 'planet-metal');
  assert.equal(low(planet(2, 'Rocky body')).pattern, 'planet-rocky');
});

test('Low: unknown or unsupported classes get a clearly distinguishable fallback', () => {
  for (const body of [star(3, 'X'), star(3, 'NotAType'), { ...star(3, ''), scan: { BodyID: 3 } } as BodyRecord, planet(4, 'Unobtainium world'), planet(4, '')]) {
    const appearance = low(body);
    assert.equal(appearance.fallback, true, JSON.stringify(body.scan));
    assert.equal(appearance.pattern, 'unknown');
  }
});

test('Low: every synthetic demo body has a supported Low appearance (coverage of rare classes)', () => {
  for (const { body } of allBodies()) {
    if (body.kind !== 'Star' && body.kind !== 'Planet') continue;
    if (body.kind === 'Planet' && classifyAppearance(body).family === 'unknown') continue; // belt clusters etc.
    assert.equal(low(body).fallback, false, body.name);
  }
});

test('Low SVGs: 12 small filter-free 512x256 maps exist for every pattern', () => {
  assert.equal(LOW_PATTERNS.length, 12);
  for (const pattern of LOW_PATTERNS) {
    const file = new URL('../public' + lowTexturePath(pattern), import.meta.url);
    assert.ok(existsSync(file), pattern);
    const svg = readFileSync(file, 'utf8');
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="512" height="256"/, pattern);
    assert.doesNotMatch(svg, /<filter|<fe[A-Z]|<image|href="http/, pattern + ': no filters, rasters or external refs');
    assert.match(svg, /Orbitographer original/, pattern);
    assert.ok(svg.length < 16000, pattern + ' stays small');
  }
});

// ---------------------------------------------------------------- Render plan
test('render plan: defaults keep every feature on; Low forces every body effect off', () => {
  assert.deepEqual({ ...DEFAULT_RENDER_FEATURES }, { craters: true, atmospheres: true, stellarPlasma: true, lensing: true, belts: true, nebulae: true, stellarTransients: true });
  const standard = renderPlan('m3-standard');
  assert.equal(standard.minimal, false);
  assert.equal(standard.craters, false, 'no crater generation at Standard');
  assert.equal(standard.clouds, false, 'no cloud deck generation at Standard');
  assert.equal(standard.atmospheres, false, 'no gas or terrestrial atmospheric work at Standard');
  assert.ok(standard.stellarPlasma && standard.lensing && standard.eclipses && standard.ringShadows && standard.interactions);
  const high = renderPlan('m3-preview');
  assert.ok(high.craters && high.clouds && high.atmospheres);
  assert.equal(renderPlan('original').atmospheres, false, 'missing-asset Standard fallback has no atmospheric work');
  const minimal = renderPlan('minimal');
  for (const key of ['craters', 'atmospheres', 'clouds', 'stellarPlasma', 'stellarIllustrations', 'lensing', 'eclipses', 'ringShadows', 'interactions'] as const) {
    assert.equal(minimal[key], false, key);
  }
  // Belts and nebulae are not body surfaces: they keep their own switches in Low.
  assert.ok(minimal.belts && minimal.nebulae);
  const off: RenderFeatures = { craters: false, atmospheres: false, stellarPlasma: false, lensing: false, belts: false, nebulae: false, stellarTransients: false };
  const highOff = renderPlan('m3-preview', off);
  for (const key of ['craters', 'atmospheres', 'clouds', 'stellarPlasma', 'lensing', 'belts', 'nebulae'] as const) assert.equal(highOff[key], false, key);
  // Never a physics switch: eclipses, ring shadows and illumination are not user features.
  assert.ok(highOff.eclipses && highOff.ringShadows);
});

test('feature applicability is honest per Texture Quality', () => {
  assert.equal(featureApplies('craters', 'high'), true);
  assert.equal(featureApplies('craters', 'standard'), false);
  assert.equal(featureInactiveNote('craters', 'standard'), 'Craters are generated only at High texture quality; your switch setting is saved.');
  assert.equal(featureApplies('atmospheres', 'standard'), false);
  assert.equal(featureInactiveNote('atmospheres', 'standard'), 'Atmospheres and clouds are generated only at High texture quality; your switch setting is saved.');
  assert.equal(featureApplies('atmospheres', 'high'), true);
  for (const feature of ['craters', 'atmospheres', 'stellarPlasma', 'lensing'] as const) {
    assert.equal(featureApplies(feature, 'low'), false, feature);
    assert.equal(featureInactiveNote(feature, 'low'), 'Not drawn at Low texture quality.');
  }
  for (const feature of ['belts', 'nebulae'] as const) for (const quality of ['low', 'standard', 'high'] as const) assert.equal(featureApplies(feature, quality), true);
  assert.equal(VIEW_PRESETS.default.textureQuality, 'standard');
  assert.deepEqual(VIEW_PRESETS.default.features, DEFAULT_RENDER_FEATURES);
  assert.equal(VIEW_PRESETS.lightweight.textureQuality, 'low');
  assert.equal(VIEW_PRESETS.lightweight.skyQuality, 'basic');
  assert.ok(Object.values(VIEW_PRESETS.lightweight.features).every(value => value === false));
});

test('Standard is the enhanced High base with an honest missing-assets fallback', () => {
  assert.equal(surfaceModeForQuality('low', true), 'minimal');
  assert.equal(surfaceModeForQuality('low', false), 'minimal');
  assert.equal(surfaceModeForQuality('standard', true), 'm3-standard');
  assert.equal(surfaceModeForQuality('high', true), 'm3-preview');
  assert.equal(surfaceModeForQuality('standard', false), 'original');
  assert.equal(surfaceModeForQuality('high', false), 'original');
  assert.equal(effectiveTextureQuality('standard', true), 'standard');
  assert.equal(effectiveTextureQuality('high', false), 'standard');
  assert.match(textureQualityNote('standard', true, true), /Enhanced terrestrial surfaces/);
  assert.match(textureQualityNote('standard', false, false), /not installed or verified/);
  const savedHighFeatures = { ...DEFAULT_RENDER_FEATURES };
  const standard = renderPlan('m3-standard', savedHighFeatures);
  const high = renderPlan('m3-preview', savedHighFeatures);
  assert.equal(standard.atmospheres, false);
  assert.equal(standard.craters, false);
  assert.equal(high.atmospheres, true);
  assert.equal(high.craters, true);
  assert.equal(savedHighFeatures.atmospheres, true, 'temporarily suppressed preferences must remain intact');
  assert.equal(savedHighFeatures.craters, true);
});

test('Standard shares High base material IDs, texture paths and colour settings across classes', () => {
  const examples = [
    planet(11, 'Rocky body', { SurfaceGravity: 1.6, AtmosphereType: 'None' }),
    planet(12, 'High metal content body', { SurfaceGravity: 2.4, Volcanism: 'minor metallic magma volcanism' }),
    planet(13, 'Icy body', { SurfaceGravity: 1.9, AtmosphereType: 'None' }),
    planet(14, 'Earthlike body', { SurfacePressure: 101325, SurfaceGravity: 9.8, AtmosphereType: 'EarthLike' }),
    planet(15, 'Water world', { SurfacePressure: 100000, SurfaceGravity: 9.8 }),
    planet(16, 'Ammonia world', { SurfacePressure: 150000, SurfaceGravity: 6.2 }),
    planet(17, 'Class III gas giant'),
    star(18, 'K')
  ];
  for (const body of examples) {
    const appearance = classifyAppearance(body);
    const standard = surfaceRecipe(body, appearance, ADDRESS, 'm3-standard', false, false, false, false, true);
    const highWithoutExtras = surfaceRecipe(body, appearance, ADDRESS, 'm3-preview', false, false, false, false, true, { craters: false, clouds: false });
    for (const key of ['texturePath', 'normalTexturePath', 'roughnessTexturePath', 'reviewMaterialId', 'roughness', 'metalness'] as const) {
      assert.deepEqual(standard[key], highWithoutExtras[key], body.name + ': ' + key);
    }
    assert.deepEqual(standard.terrestrial, highWithoutExtras.terrestrial, body.name + ': enhanced base recipe and key');
    assert.deepEqual(standard.gas, highWithoutExtras.gas);
    assert.deepEqual(standard.stellar, highWithoutExtras.stellar);
    assert.equal(standard.terrestrial?.craters ?? null, null, body.name + ': crater regime absent');
    assert.equal(standard.terrestrial?.clouds ?? null, null, body.name + ': cloud deck absent');
  }
});

// ---------------------------------------------------------------- Low creates no expensive recipes
test('Low surface recipes carry no bake, effect or atmosphere recipe for any demo body', () => {
  let stars = 0, planets = 0;
  for (const { system, body } of allBodies()) {
    if (body.kind !== 'Star' && body.kind !== 'Planet') continue;
    const appearance = classifyAppearance(body);
    const recipe = surfaceRecipe(body, appearance, system.address, 'minimal', true, true, true, true, true);
    assert.equal(recipe.stellar, null, body.name);
    assert.equal(recipe.gas, null, body.name);
    assert.equal(recipe.terrestrial, null, body.name);
    assert.equal(recipe.atmosphere, null, body.name);
    assert.equal(recipe.normalTexturePath, null);
    assert.equal(recipe.roughnessTexturePath, null);
    assert.ok(recipe.low && recipe.texturePath === recipe.low.texturePath, body.name);
    if (body.kind === 'Star') stars++; else planets++;
  }
  assert.ok(stars > 40 && planets > 40, 'demo gallery covers many classes: ' + stars + ' stars, ' + planets + ' planets');
  // Standard and High are unchanged by the new optional argument.
  const body = planet(9, 'Rocky body', { Atmosphere: '', AtmosphereType: 'None', SurfaceGravity: 1.6 });
  const appearance = classifyAppearance(body);
  assert.deepEqual(surfaceRecipe(body, appearance, ADDRESS, 'original'), surfaceRecipe(body, appearance, ADDRESS, 'original', false, false, false, false, false, {}));
  assert.equal(surfaceRecipe(body, appearance, ADDRESS, 'original').low, null);
});

// ---------------------------------------------------------------- Craters / clouds remove work
const airless = (cls: string, T: number, volcanism = '', id = 7) =>
  planet(id, cls, { SurfaceTemperature: T, Atmosphere: '', AtmosphereType: 'None', Volcanism: volcanism, SurfaceGravity: 1.6 });

test('craters off: the recipe has no crater regime, so the bake never rasterises craters', () => {
  const crater = airless('Rocky body', 300, '', 31);
  const on = terrestrialRecipe(crater, ADDRESS, true) as TerrestrialRecipe;
  const off = terrestrialRecipe(crater, ADDRESS, true, { craters: false }) as TerrestrialRecipe;
  assert.ok(on.craters, 'fixture has craters by default');
  assert.equal(off.craters, null);
  assert.ok(!off.key.includes(CRATER_MODEL_VERSION), 'key carries no crater state');
  assert.equal(off.key, on.key.slice(0, on.key.length - (':' + JSON.stringify(on.craters)).length), 'same key as the crater-free recipe');
  // A crater-only body then needs no bake at all (its approved composite only).
  assert.equal(needsTerrestrialBake(on), true);
  assert.equal(needsTerrestrialBake(off), false);
  assert.ok(off.notes.illustrative.some(n => /craters switched off/.test(n)));
  // Every other recipe draw is identical (overlays, composite, seed).
  const volcanic = airless('Rocky body', 900, 'minor silicate magma volcanism', 32);
  const vOn = terrestrialRecipe(volcanic, ADDRESS, true)!, vOff = terrestrialRecipe(volcanic, ADDRESS, true, { craters: false })!;
  assert.deepEqual(vOff.overlays, vOn.overlays);
  assert.equal(vOff.composite, vOn.composite);
  assert.equal(vOff.seed, vOn.seed);
  // surfaceRecipe passes the option through (orrery + inspector share it).
  const appearance = classifyAppearance(crater);
  assert.equal(surfaceRecipe(crater, appearance, ADDRESS, 'm3-preview', false, false, false, false, true, { craters: false }).terrestrial!.craters, null);
});

test('clouds off: composed recipes drop the cloud deck only (surface draws unchanged)', () => {
  const earth = planet(40, 'Earthlike body', { Atmosphere: 'thin nitrogen atmosphere', AtmosphereType: 'EarthLike', SurfacePressure: 101325, SurfaceTemperature: 288, SurfaceGravity: 9.8 });
  const on = terrestrialRecipe(earth, ADDRESS, true)!;
  const off = terrestrialRecipe(earth, ADDRESS, true, { clouds: false })!;
  assert.ok(on.clouds, 'fixture has a cloud deck');
  assert.equal(off.clouds, null);
  assert.notEqual(off.key, on.key);
  assert.deepEqual(off.geography, on.geography);
  assert.deepEqual(off.zones, on.zones);
  assert.equal(off.seed, on.seed);
});

// ---------------------------------------------------------------- Stellar plasma removes geometry
const meshCount = (group: THREE.Object3D) => { let n = 0; group.traverse(o => { if (o instanceof THREE.Mesh) n++; }); return n; };
test('stellar plasma off: no shells, loops, jets, beams or winds are created', () => {
  for (const [type, extra] of [['G', {}], ['N', { RotationPeriod: 1.2 }], ['WC', {}], ['O', {}]] as const) {
    // Compact effects only for the neutron star (pulsar beams); the O-star wind is an environment.
    const recipe = stellarRecipe(star(5, type, extra), ADDRESS, false, false, false, type === 'N')!;
    const on = createStellarEffects(recipe), off = createStellarEffects(recipe, { plasma: false });
    assert.ok(meshCount(on.group) > 0, type + ' has plasma layers by default');
    assert.equal(meshCount(off.group), 0, type + ' creates no plasma meshes when off');
    assert.equal(off.neutronState(), null);
    on.dispose(); off.dispose();
  }
  // An illustrative environment keeps its own switch.
  const young = stellarRecipe(star(6, 'TTS', { SurfaceTemperature: 4200 }), ADDRESS, false, true)!;
  const env = createStellarEffects(young, { plasma: false });
  assert.ok(env.environment, 'TTS environment still modelled');
  env.dispose();
});

// ---------------------------------------------------------------- Inspector notes
test('inspector notes disclose Low and switched-off features without hiding recorded facts', () => {
  const tree = buildHierarchy(DEMO_SYSTEMS[0]);
  const body = [...tree.nodes.values()].find(node => node.kind === 'Planet')!;
  const base = { body, lightingTree: tree, systemAddress: tree.address, simTime: Date.UTC(2026, 10, 22), planetDisplayMode: 'exploration' as const,
    brownEnhanced: false, youngEnvironment: false, evolvedEnvironment: false, compactEffects: false, terrestrialLibrary: false };
  const lowNotes = buildBodyModelNotes({ ...base, surfaceMode: 'minimal' });
  const quality = lowNotes.find(n => n.id === 'quality');
  assert.ok(quality && /Low texture quality/.test(quality.summary));
  assert.ok(lowNotes.some(n => n.id === 'lighting'), 'starlight facts stay');
  assert.ok(!buildBodyModelNotes({ ...base, surfaceMode: 'original' }).some(n => n.id === 'quality'));
  // A star whose default notes carry a stellar-model note.
  const starCase = DEMO_SYSTEMS.map(buildHierarchy).flatMap(t => [...t.nodes.values()].filter(n => n.kind === 'Star').map(n => ({ t, n })))
    .find(({ t, n }) => buildBodyModelNotes({ ...base, lightingTree: t, systemAddress: t.address, body: n, surfaceMode: 'original' }).some(note => note.id === 'stellar'))!;
  const plasmaOff = buildBodyModelNotes({ ...base, lightingTree: starCase.t, systemAddress: starCase.t.address, body: starCase.n, surfaceMode: 'original',
    features: { ...DEFAULT_RENDER_FEATURES, stellarPlasma: false } });
  assert.ok(plasmaOff.find(n => n.id === 'stellar')?.detail.includes('Switched off in View Settings (not generated): stellar plasma'));
  // Low replaces the procedural stellar note with the quality note.
  const lowStar = buildBodyModelNotes({ ...base, lightingTree: starCase.t, systemAddress: starCase.t.address, body: starCase.n, surfaceMode: 'minimal' });
  assert.ok(!lowStar.some(n => n.id === 'stellar') && lowStar.some(n => n.id === 'quality'));
});

// ---------------------------------------------------------------- Renderer contracts (source)
test('orrery and inspector consume one render plan; off creates no work', () => {
  const orrery = read('../src/rendering/OrreryScene.tsx');
  const preview = read('../src/rendering/BodyPreview3D.tsx');
  const app = read('../src/ui/App.tsx');
  for (const source of [orrery, preview]) {
    assert.match(source, /const plan = renderPlan\(surfaceMode, \{ craters: featureCraters, atmospheres: featureAtmospheres,/);
    assert.match(source, /\{ craters: plan\.craters, clouds: plan\.clouds && atmosphereOn(?: && \(!schematic \|\| litSchematic\))?, tree(?:: lightingTree)? \}\);/);
    assert.match(source, /surface\.stellar && \(plan\.stellarPlasma \|\| surface\.stellar\.environment\)/);
    assert.match(source, /plasma: plan\.stellarPlasma(?:, activity: [^}]+)? \}/);
  }
  assert.match(orrery, /if \(!schematic && plan\.lensing && surface\.stellar\?\.lens\?\.lensing\) lensCandidates\.push\(node\.id\);/);
  assert.match(orrery, /if \(reviewBelts && plan\.belts\) \{/);
  assert.match(orrery, /const interactionOverlay = plan\.interactions \? createInteractionOverlay\(interactionScreen, tree\) : null;/);
  assert.match(orrery, /const occluders = !plan\.eclipses \|\|/);
  assert.match(orrery, /const ringShadow = plan\.ringShadows \? ringView\?\.shadow \?\? null : null;/);
  assert.match(orrery, /renderer\.domElement\.dataset\.renderWork = JSON\.stringify\(/);
  assert.match(preview, /const lensModel = plan\.lensing \? surface\.stellar\?\.lens \?\? null : null;/);
  assert.match(preview, /plan\.eclipses && lightingTree && physical/);
  // Nebulae off: no layers and no catalogue worker for the sky (the panel can still ask).
  assert.match(app, /if \(skyView\.mode !== 'galactic' \|\| !nebulaeOn\) return null;/);
  assert.match(app, /if \(skyView\.mode !== 'galactic' \|\| !nebulaeOn\) return EMPTY_VOLUME_PLAN;/);
});
