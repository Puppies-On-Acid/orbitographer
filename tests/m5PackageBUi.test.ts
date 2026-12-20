// M5 Package B: clickable labels (ORR-036), status-strip removal and the
// Nebulae panel (ORR-071/078), sidebar heading (ORR-079), Texture Quality
// (ORR-080) and the decluttered Body Inspector preview (ORR-084).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LABEL_CLICK_TOLERANCE_PX, isSceneBodyPick, labelActivation } from '../src/domain/cameraInteraction.ts';
import { buildNebulaIndex, catalogueFromRuntime } from '../src/domain/nebulaCatalogue.ts';
import { evaluateNebulaEnvironment, type NebulaEnvironment } from '../src/domain/nebulaEnvironment.ts';
import { galacticContextFor, type EliteGalacticVector } from '../src/domain/galacticCoordinates.ts';
import { RUNTIME_JSON } from '../scripts/m3/runtime-nebula-path.ts';
import {
  EVIDENCE_TEXT, MEMBERSHIP_REASON_TEXT, MEMBERSHIP_STATE_TEXT, VISIBILITY_REASON_TEXT, VISIBILITY_STATE_TEXT,
  catalogueRows, catalogueTypeLabel, coverageText, evidenceTier, formatContrast, formatLy, membershipSummary, visibilityGroups
} from '../src/domain/nebulaPresentation.ts';
import {
  DEFAULT_TEXTURE_QUALITY, TEXTURE_QUALITY_TEXT, effectiveTextureQuality, surfaceModeForQuality, textureQualityNote
} from '../src/domain/textureQuality.ts';
import { buildBodyModelNotes, stellarNotice, type BodyModelNoteInput } from '../src/rendering/bodyModelNotes.ts';
import { DEMO_SYSTEMS } from '../src/domain/demoGallery.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import type { BodyNode, BodyTree, SystemSnapshot } from '../src/domain/types.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const app = read('../src/ui/App.tsx');
const scene = read('../src/rendering/OrreryScene.tsx');
const settings = read('../src/ui/SettingsPanel.tsx');
const panel = read('../src/ui/NebulaPanel.tsx');
const preview = read('../src/rendering/BodyPreview3D.tsx');
const css = read('../src/ui/style.css');

// ---------------------------------------------------------------- ORR-036
test('label activation: a short primary click on a pressed label selects that body', () => {
  assert.equal(labelActivation(7, 0, 0, 0, 0), 7);
  assert.equal(labelActivation(7, 0, 0, 3, 4), 7, '5 px jitter is still a click');
  assert.equal(labelActivation(7, 0, 0, LABEL_CLICK_TOLERANCE_PX, 0), 7, 'tolerance is inclusive');
  assert.equal(labelActivation(7, 0, 0, LABEL_CLICK_TOLERANCE_PX + 0.5, 0), null, 'a drag rotates instead');
  assert.equal(labelActivation(0, 0, 0, 0, 0), 0, 'body id 0 (e.g. the primary star) is valid');
  assert.equal(labelActivation(null, 0, 0, 0, 0), null, 'press did not start on a label');
  assert.equal(labelActivation(7, 2, 2, 0, 0), null, 'right button pans, never selects');
  assert.equal(labelActivation(7, 0, 2, 0, 0), null);
  assert.equal(labelActivation(Number.MAX_SAFE_INTEGER + 1, 0, 0, 0, 0), null, 'never a guessed identity');
  // A label press is never also a canvas raycast pick.
  assert.equal(isSceneBodyPick(false, 0, 0, 0, 0), false);
});

test('label clicks no longer depend on a stale drag flag and keep camera drags working', () => {
  // The defect: left pointerdown on labels was swallowed (stopPropagation), so
  // the drag flag from the PREVIOUS canvas drag never reset and every later
  // label click was ignored.
  assert.doesNotMatch(scene, /draggedScenePointer/);
  assert.doesNotMatch(scene, /stopPropagation\(\)/, 'label presses reach the shared camera host');
  // Identity is captured at press time; activation goes through the established focus path.
  assert.match(scene, /labelId: event\.button === 0 \? labelIdAt\(event\.target\) : null/);
  assert.match(scene, /const labelled = labelActivation\(start\.labelId, start\.button, event\.button,/);
  assert.match(scene, /if \(labelled !== null\) \{\s*activateBody\(labelled\);\s*return;\s*\}/);
  // Keyboard (Enter/Space) activation only; a mouse click can never select twice.
  assert.match(scene, /const keyboardActivateLabel = \(event: MouseEvent\) => \{\s*if \(event\.detail !== 0\) return;/);
  assert.match(scene, /labelLayer\.removeEventListener\('click', keyboardActivateLabel\)/);
  // App routes scene selection (labels and canvas picks) to select + fly + follow.
  assert.match(app, /onSelect=\{selectBody\}/);
  // Selection is shared by selectBody/inspectBody (and recorded in history).
  assert.match(app, /const applySelection = useCallback\(\(id: number, intent: CameraIntent\) => \{\s*(?:\/\/[^\n]*\s*)?lastManualSelectionRef\.current = Date\.now\(\); manualSelectionRevisionRef\.current\+\+;\s*setSelectedId\(id\);\s*setCameraRequest\(previous => nextCameraRequest\(previous, intent\)\);/);
  assert.match(app, /const selectBody = useCallback\(\(id: number\) => \{\s*applySelection\(id, 'focus'\);/);
  // Body-list single click still only inspects.
  assert.match(read('../src/ui/BodyHierarchy.tsx'), /onClick=\{\(\) => inspectBody\(onInspect, node\.id\)\}/);
  // Inferred markers have accessible focus labels in the diagram only.
  assert.match(scene, /button\.setAttribute\('aria-label', label\)/);
  assert.match(scene, /if \(!mapEntry && node\.inferred\) continue;/);
  assert.match(scene, /if \(showingMap && tree\.nodes\.get\(id\)\?\.inferred\) \{[\s\S]*?\} else onSelectRef\.current\(id\);/);
});

// ------------------------------------------------------------ ORR-071/078
const index = buildNebulaIndex(catalogueFromRuntime(JSON.parse(readFileSync(RUNTIME_JSON, 'utf8'))));
const known = (position: EliteGalacticVector) => galacticContextFor({ address: '1', galacticPosition:
  { ...position, sourceEvent: 'FSDJump', observedAt: '2026-11-19T00:00:00Z', journalFile: 'J.log', conflictDetected: false } });
const envAt = (name: string, position: EliteGalacticVector | null): NebulaEnvironment =>
  evaluateNebulaEnvironment(index, { name, context: position ? known(position) : galacticContextFor({ address: '1', galacticPosition: null }) });
const SOL = { x: 0, y: 0, z: 0 };
/** Inside M42 (reviewed), different name (same fixture as nebulaEnvironment.test). */
const V1332_ORIONIS = { x: 593.625, y: -430.84375, z: -1071.78125 };

test('nebula presentation never upgrades a prediction and keeps catalogue type labels exact', () => {
  for (const env of [envAt('Sol', SOL), envAt('V1332 Orionis', V1332_ORIONIS)]) {
    const groups = visibilityGroups(env, 1000);
    for (const group of groups) for (const v of group.rows) {
      if (group.id === 'established') assert.ok(['visible', 'obscured'].includes(v.state) && evidenceTier(v.evidence) === 'established', v.nebula.id);
      if (group.id === 'predicted') assert.ok(v.state.startsWith('predicted-') && v.evidence === 'prior', v.nebula.id);
      if (group.id === 'unknown') assert.equal(v.state, 'unknown');
      assert.ok(!v.state.endsWith('below-resolution'), 'too-small entries are counted, not listed');
    }
    // Every listed/evaluated entry is accounted for.
    const listed = groups.reduce((n, g) => n + g.rows.length + g.hidden, 0);
    const tooSmall = env.visibilityCounts['below-resolution'] + env.visibilityCounts['predicted-below-resolution'];
    assert.equal(listed + tooSmall, env.visibility.length);
  }
  assert.deepEqual(['real', 'procgen', 'planetary'].map(t => catalogueTypeLabel(t as 'real').label), ['real', 'procgen', 'planetary']);
});

test('nebula presentation: membership summary, coverage honesty and unknown positions', () => {
  const orion = envAt('V1332 Orionis', V1332_ORIONIS);
  assert.match(membershipSummary(orion), /^Inside .*Orion Nebula/);
  const sol = envAt('Sol', SOL);
  assert.equal(catalogueRows(sol), 5875);
  assert.match(coverageText(sol), /skipped entries carry no conclusion, so these lists are not every nearby nebula/);
  const nowhere = envAt('Nowhere', null);
  assert.equal(membershipSummary(nowhere), 'Position unknown');
  assert.match(coverageText(nowhere), /no journal position[\s\S]*no position is inferred/);
  // Every state, reason and evidence value has plain-language text.
  for (const record of [MEMBERSHIP_STATE_TEXT, MEMBERSHIP_REASON_TEXT, VISIBILITY_STATE_TEXT, VISIBILITY_REASON_TEXT])
    for (const [key, text] of Object.entries(record)) assert.ok(text.length > 3 && !/[A-Z]{2,}_/.test(text), key);
  assert.deepEqual(Object.keys(VISIBILITY_STATE_TEXT).sort(), Object.keys(sol.visibilityCounts).sort());
  assert.deepEqual(Object.keys(MEMBERSHIP_STATE_TEXT).sort(), Object.keys(sol.membershipCounts).sort());
  assert.match(EVIDENCE_TEXT.prior.title, /ILLUSTRATIVE[\s\S]*not a measurement/);
  assert.equal(formatLy(null), '—');
  assert.equal(formatLy(3.14159), '3.14');
  assert.equal(formatLy(1234.6), '1,235');
  const v = orion.visibility[0];
  assert.match(formatContrast(v), /^-?\d+\.\d \[-?\d+\.\d–-?\d+\.\d\]$/);
});

test('Nebulae opener + panel: placement, dismissal, production scope and credit', () => {
  // Opener labelled simply "Nebulae"; View Settings became the Settings panel, so it is last in the toolbar.
  assert.match(panel, /<span>Nebulae<\/span>/);
  assert.doesNotMatch(panel + app, /NEBULAE \(DEV\)/);
  assert.match(app, /<NebulaPanel open=\{nebulaPanel\}[\s\S]*?\/>\s*<\/div>/);
  assert.doesNotMatch(app, /<ViewSettings /);
  // Available in every build; the catalogue still loads lazily.
  assert.doesNotMatch(app, /import\.meta\.env\.DEV && nebulaPanel|import\.meta\.env\.DEV && \(nebulaPanel/);
  // v0.5.6: the Nebulae render feature gates the sky's own need (the panel can still ask).
  assert.match(app, /const nebulaWanted = \(skyView\.mode === 'galactic' && galacticContext\.status === 'known' && nebulaeOn\)\s*\|\| nebulaPanel \|\| nebulaMarkers;/);
  assert.match(app, /if \(nebulaMarkers && currentEnvironment\) \{/);
  // Dismissal: outside press, Escape, close button; inside presses never close.
  assert.match(panel, /document\.addEventListener\('pointerdown', outside\)/);
  assert.match(panel, /if \(!rootRef\.current\?\.contains\(event\.target as Node\)\) onOpenChange\(false\)/);
  assert.match(panel, /event\.key === 'Escape' && open/);
  assert.match(panel, /aria-label="Close Nebulae panel"/);
  assert.match(panel, /aria-haspopup="dialog" aria-expanded=\{open\} aria-controls="nebulaPanel"/);
  assert.match(panel, /role="dialog" aria-labelledby="nebulaPanelTitle"/);
  assert.match(panel, /triggerRef\.current\?\.focus\(\)/);
  // Loading / error / empty states and units.
  assert.match(panel, /Loading the nebula catalogue/);
  assert.match(panel, /The nebula catalogue could not be loaded/);
  assert.match(panel, /No evaluated catalogued nebula contains, or may contain, this position\./);
  assert.match(panel, /<caption className="sr-only">/);
  assert.match(css, /\.sr-only \{/);
  // Diagnostic outlines: opt-in, labelled illustrative, key shown.
  assert.match(panel, /data-nebula-markers/);
  assert.match(panel, /Draw diagnostic outlines <em>\(illustrative, not nebula shapes\)<\/em>/);
  // Credit is always shown; developer internals are DEV-only.
  assert.match(panel, /credit EDAstro, CMDR Orvidius and CMDR Marx/);
  assert.match(panel, /data-nebula-env=\{import\.meta\.env\.DEV \? devSummary\(state\) : undefined\}/);
  assert.match(panel, /\{import\.meta\.env\.DEV && <DeveloperDetails state=\{state\}\/>\}/);
  // The panel fits the canvas (anchored to the top bar) and scrolls internally.
  assert.match(css, /\.nebula-panel \{[^}]*width: min\(600px, 100%\)[^}]*max-height: min\(680px, calc\(100vh - 160px\)\)/);
  assert.match(css, /\.nebula-panel-body \{[^}]*overflow-y: auto/);
});

test('former status-strip disclosures are preserved in View Settings', () => {
  assert.match(settings, /<span className="view-setting-status" data-sky-legend>\{props\.skyLegend\}<\/span> \{props\.skyNote\}/);
  assert.match(app, /skyLegend=\{skyDisclosure\.legend\} skyNote=\{skyDisclosure\.note\}/);
  assert.match(settings, /drawn here, not observed' \+ \(physicalScale \? '' : ', schematic scale'\)/);
  assert.match(app, /interactionsShown=\{!isSystemMap && stellarInteractions && surfaceMode !== 'minimal' && interactionScreen\.illustrated\.length > 0\}/);
  // Belt-cluster caveat moved to the inspector.
  assert.match(app, /isAsteroidBeltCluster\(selected\) && <div className="data-note span-full" data-belt-note>/);
  assert.match(app, /Orbital angle\/epoch conventions remain provisional/);
});

// ---------------------------------------------------------------- ORR-080
test('Texture Quality: public-beta Low/Standard/High contract, enhanced Standard and verified-asset fallback', () => {
  // Low remains lightweight. Standard (still the default) shares
  // High's enhanced base materials, but suppresses crater/atmosphere work.
  assert.equal(DEFAULT_TEXTURE_QUALITY, 'standard');
  assert.equal(surfaceModeForQuality('low', true), 'minimal');
  assert.equal(surfaceModeForQuality('low', false), 'minimal', 'Low never needs the 2K assets');
  assert.equal(surfaceModeForQuality('standard', true), 'm3-standard');
  assert.equal(surfaceModeForQuality('standard', false), 'original', 'Standard falls back to original art without verified assets');
  assert.equal(surfaceModeForQuality('high', true), 'm3-preview');
  assert.equal(surfaceModeForQuality('high', false), 'original', 'never High without verified assets');
  assert.equal(effectiveTextureQuality('standard', true), 'standard');
  assert.equal(effectiveTextureQuality('standard', false), 'standard');
  assert.equal(effectiveTextureQuality('high', false), 'standard');
  assert.equal(effectiveTextureQuality('high', true), 'high');
  assert.equal(effectiveTextureQuality('low', false), 'low');
  assert.match(TEXTURE_QUALITY_TEXT.low, /lightweight SVG appearance[\s\S]*Positions, orbits, lighting, labels and journal data are unchanged/);
  assert.match(TEXTURE_QUALITY_TEXT.standard, /same enhanced 2K terrestrial base materials[\s\S]*without impact craters\/ejecta or Atmospheres & Clouds/);
  assert.match(TEXTURE_QUALITY_TEXT.high, /same enhanced terrestrial surfaces as Standard[\s\S]*craters\/ejecta and Atmospheres & Clouds/);
  assert.equal(textureQualityNote('standard', false, false),
    'Enhanced 2K textures are not installed or verified. Original terrestrial materials are used; High falls back to Standard.');
  assert.equal(textureQualityNote('standard', true, true),
    'Enhanced terrestrial surfaces without crater/ejecta or atmosphere/cloud generation.');
  assert.match(textureQualityNote('low', false, false), /Lightweight SVG appearance for every body/);
  assert.match(textureQualityNote('high', true, false), /detail tiles not installed/);
  assert.equal(textureQualityNote('high', true, true), 'Terrestrial worlds use the enhanced materials.');
  // UI: three options. Standard degrades gracefully; High requires verified assets.
  assert.match(settings, /setting="texture-quality" label="Texture Quality"/);
  assert.match(settings, /\{ value: 'low', label: 'Low', title: TEXTURE_QUALITY_TEXT\.low \}/);
  assert.match(settings, /\{ value: 'standard', label: 'Standard', title: TEXTURE_QUALITY_TEXT\.standard \}/);
  assert.match(settings, /\{ value: 'high', label: 'High', title: props\.highQualityAvailable \? TEXTURE_QUALITY_TEXT\.high : TEXTURE_QUALITY_TEXT\.unavailable,\s*disabled: !props\.highQualityAvailable \}/);
  assert.doesNotMatch(settings, /M3 art|label: 'BASE'|label: '2K'|m3-art/);
  assert.match(app, /const surfaceMode = surfaceModeForQuality\(textureQuality, m3PreviewAvailable\);/);
  // Missing High assets fall back to Standard; a chosen Low stays Low.
  assert.match(app, /setTextureQuality\(current => current === 'high' \? 'standard' : current\)/);
  assert.equal((app.match(/surfaceMode=\{surfaceMode\}/g) ?? []).length, 3, 'orrery, preview and inspector notes share one effective mode');
});

// ---------------------------------------------------------------- ORR-084
const NOW = Date.UTC(2026, 10, 20, 12);
const noteInput = (body: BodyNode, tree: BodyTree, extra: Partial<BodyModelNoteInput> = {}): BodyModelNoteInput => ({
  body, lightingTree: tree, systemAddress: tree.address, surfaceMode: 'original', simTime: NOW,
  planetDisplayMode: 'exploration', brownEnhanced: false, youngEnvironment: false, evolvedEnvironment: false, compactEffects: false,
  terrestrialLibrary: false, ...extra
});
const trees = DEMO_SYSTEMS.map(buildHierarchy);
const starWith = (code: string) => {
  for (const tree of trees) for (const body of tree.nodes.values()) if (body.kind === 'Star' && body.scan.StarType === code) return { tree, body };
  throw new Error('no demo star ' + code);
};
/** A copy of a demo system with one body's scan edited (synthetic test input only). */
const edited = (code: string, edit: (scan: Record<string, unknown>) => void) => {
  const { tree, body } = starWith(code);
  const system = DEMO_SYSTEMS.find(s => s.address === tree.address)!;
  const copy: SystemSnapshot = { ...system, bodies: system.bodies.map(b => b.id === body.id ? { ...b, scan: { ...b.scan } } : b) };
  edit(copy.bodies.find(b => b.id === body.id)!.scan as Record<string, unknown>);
  const next = buildHierarchy(copy);
  return { tree: next, body: next.nodes.get(body.id)! };
};

test('inspector preview: no model paragraphs above the 3D model; chips are short and warnings come first', () => {
  // Production markup: the model button comes first; former lines only on DEV review pages.
  const render = preview.slice(preview.indexOf('return <div className="body-preview-frame"'));
  const button = render.indexOf('<button ref={host}');
  const above = render.slice(0, button);
  assert.match(above, /\{inlineModelNotes && notes\.map/);
  assert.doesNotMatch(above.replace(/\{inlineModelNotes && notes\.map[\s\S]*?<\/small>\)\}/, ''), /<small|<p /);
  assert.match(render.slice(button), /\{!inlineModelNotes && chips\.length > 0 && <ul className="body-preview-status"/);
  assert.match(preview, /const chips = \[\.\.\.notes\.filter\(n => n\.warning\), \.\.\.notes\.filter\(n => !n\.warning\)\]/);
  assert.doesNotMatch(read('../src/ui/App.tsx'), /inlineModelNotes/);
  assert.doesNotMatch(read('../src/main.tsx'), /StellarReview/);
  for (const page of ['AtmosphereReview', 'GasReview', 'LightingReview', 'RingReview', 'TerrestrialReview'])
    assert.match(read('../src/ui/' + page + '.tsx'), /<BodyPreview3D inlineModelNotes /, page);
  // Full text is in the accessible inspector group.
  assert.match(app, /<BodyModelDetails body=\{selected\} tree=\{tree\} surfaceMode=\{surfaceMode\} simTime=\{simTime\}/);

  let chips = 0;
  for (const tree of trees) for (const body of tree.nodes.values()) {
    if (body.kind !== 'Star' && body.kind !== 'Planet') continue;
    for (const surfaceMode of ['original', 'm3-preview'] as const) for (const illustrative of [false, true]) {
      const notes = buildBodyModelNotes(noteInput(body, tree, { surfaceMode, youngEnvironment: illustrative, evolvedEnvironment: illustrative, compactEffects: illustrative }));
      for (const n of notes) {
        if (n.chip === null) continue;
        chips++;
        assert.ok(n.chip.length <= 40 && !/\.\s/.test(n.chip), 'chip, not a paragraph: ' + n.chip);
        assert.ok(n.detail.length > 0);
      }
      if (body.kind === 'Planet') assert.ok(notes.some(n => n.id === 'lighting') && notes.some(n => n.id === 'display'), body.name);
    }
  }
  assert.ok(chips > 0);
});

test('inspector notes keep every stellar model disclosure verbatim, across all demo stellar families', () => {
  let families = 0;
  for (const tree of trees) for (const body of tree.nodes.values()) {
    if (body.kind !== 'Star') continue;
    for (const env of [false, true]) {
      const text = stellarNotice(body, tree.address, env, undefined, env, env);
      const note = buildBodyModelNotes(noteInput(body, tree, { youngEnvironment: env, evolvedEnvironment: env, compactEffects: env })).find(n => n.id === 'stellar');
      if (text === null) { assert.equal(note, undefined); continue; }
      families++;
      assert.equal(note!.detail, text, 'provenance text unchanged for ' + body.scan.StarType);
      assert.ok(note!.chip === null || note!.chip.length <= 40);
    }
  }
  assert.ok(families >= 40, 'covers O, white dwarfs, giants, supergiants, carbon/S/WR, young stars and black holes: ' + families);
  // The owner's K orange giant example: no chip (no paragraph) unless an illustrative environment is drawn.
  const { tree, body } = starWith('K_OrangeGiant');
  assert.equal(buildBodyModelNotes(noteInput(body, tree)).find(n => n.id === 'stellar')!.chip, null);
});

test('genuine missing-data warnings stay visible as chips', () => {
  const noTemp = edited('K_OrangeGiant', scan => { delete scan.SurfaceTemperature; });
  const kNote = buildBodyModelNotes(noteInput(noTemp.body, noTemp.tree)).find(n => n.id === 'stellar')!;
  assert.equal(kNote.warning, true);
  assert.equal(kNote.chip, 'Temperature unknown');
  assert.match(kNote.detail, /class only \(temperature unknown\)/);
  const noMass = edited('H', scan => { delete scan.StellarMass; });
  const bh = buildBodyModelNotes(noteInput(noMass.body, noMass.tree)).find(n => n.id === 'stellar')!;
  assert.equal(bh.chip, 'StellarMass not recorded · no lens');
  // A black hole has no temperature by nature: never a false "Temperature unknown".
  const hole = starWith('H');
  assert.equal(buildBodyModelNotes(noteInput(hole.body, hole.tree)).find(n => n.id === 'stellar')!.warning, false);
  const brown = edited('T', scan => { delete scan.SurfaceTemperature; });
  const bd = buildBodyModelNotes(noteInput(brown.body, brown.tree)).find(n => n.id === 'brown-dwarf')!;
  assert.equal(bd.chip, 'Temperature unknown');
  assert.match(bd.detail, /colors not calibrated\. Temperature unknown\./);
});

test('planet notes keep the physical-lighting, display, atmosphere and ring provenance', () => {
  let planets = 0, atmospheres = 0;
  for (const tree of trees) for (const body of tree.nodes.values()) {
    if (body.kind !== 'Planet') continue;
    planets++;
    const notes = buildBodyModelNotes(noteInput(body, tree, { surfaceMode: 'm3-preview' }));
    const lighting = notes.find(n => n.id === 'lighting')!;
    assert.match(lighting.detail, /^Starlight (at simulated UTC|none modelled|unknown)/);
    assert.ok(lighting.illumination, 'physical solution kept for the DEV/QA data hook');
    if (lighting.illumination!.contributing === 0) assert.equal(lighting.warning, true);
    const atmosphere = notes.find(n => n.id === 'atmosphere');
    if (atmosphere) { atmospheres++; assert.ok(atmosphere.data?.['atmosphere-state']); }
    // Low quality draws no atmosphere or terrestrial art: no such notes.
    const low = buildBodyModelNotes(noteInput(body, tree));
    assert.ok(!low.some(n => n.id === 'atmosphere' || n.id === 'terrain'));
  }
  assert.ok(planets > 50 && atmospheres > 0, planets + ' planets, ' + atmospheres + ' atmospheres');
  // The rename reaches the starlight text too.
  assert.doesNotMatch(read('../src/rendering/bodyModelNotes.ts'), /M3 ART 2K/);
});
