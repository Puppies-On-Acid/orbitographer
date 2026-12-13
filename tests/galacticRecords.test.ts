import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  describeRecordMetric, findRecordCategories, formatRecordValue, recordCategories, recordCategoryFamilies, RecordMetadataLoader,
  recordCategoryOrder
} from '../src/domain/galacticRecords.ts';
import type { BodyRecordBadge } from '../src/domain/galacticRecords.ts';
import {
  MAX_SCROLL_HEIGHT, badgeTier, pagesFor, primaryBadge, rankDescription, rankLabel,
  sortBadges, virtualWindow
} from '../src/domain/recordPages.ts';
import { bodyDiscoveries, DISCOVERY_GROUPS, indexedDiscoveries, systemHighlights } from '../src/domain/systemHighlights.ts';
import type { BodyRecord, SystemSnapshot } from '../src/domain/types.ts';

const planet = (id:number,name:string,scan:Record<string,unknown>):BodyRecord =>
  ({id,name,kind:'Planet',scan:{event:'Scan',...scan}});
const system: SystemSnapshot = {
  name:'Observed',address:'18446744073709551610',
  bodies:[
    planet(10,'Observed 10',{PlanetClass:'Sudarsky class I gas giant'}),
    planet(11,'Observed 11',{PlanetClass:'Rocky body',SurfaceTemperature:900,
      Radius:6000000,SurfacePressure:200000,TidalLock:true,
      Volcanism:'minor silicate vapour geysers',TerraformState:'Candidate for terraforming',
      Parents:[{Planet:10},{Star:0}]}),
    planet(12,'Observed 12',{PlanetClass:'Icy body',SurfaceTemperature:120,
      Radius:1000000,SurfacePressure:0,Parents:[{Null:30},{Planet:10},{Star:0}],
      FSSSignals:[{Type_Localised:'Biological',Count:2}]}),
    planet(13,'Observed 13',{PlanetClass:'Rocky body',SurfaceTemperature:650,
      Radius:4000000,Parents:[{Star:0}]}),
    {id:14,name:'Signals only',kind:'Unknown',scan:{event:'FSSBodySignals',SurfaceTemperature:20000}},
    {id:99,name:'Synthetic placeholder',kind:'Planet',scan:{SurfaceTemperature:50000}},
  ]
};

test('record registry distinguishes measured versus derived quantities and formats journal SI units',()=>{
  assert.equal(describeRecordMetric('world_pressure')?.derived,false);
  assert.equal(describeRecordMetric('world_density')?.derived,true);
  assert.equal(describeRecordMetric('star_luminosity_derived')?.derived,true);
  assert.equal(describeRecordMetric('partial_oxygen')?.derived,true);
  assert.equal(describeRecordMetric('atmos_oxygen')?.group,'Atmospheric Composition');
  assert.equal(describeRecordMetric('material_iron')?.group,'Surface Materials');
  assert.equal(describeRecordMetric('unrecognized_identifier'),null);
  assert.equal(formatRecordValue('world_pressure',101325),'1 atm');
  assert.equal(formatRecordValue('world_radius',6371000),'12,742 km diameter');
  assert.equal(formatRecordValue('world_gravity',9.80665),'1 g');
  assert.equal(formatRecordValue('world_temperature',273),'273 K');
  assert.equal(formatRecordValue('moon_count',7),'7 recorded moons');
  const categories=[{metric:'world_temperature',qualifyingBodies:8},
    {metric:'moon_count',qualifyingBodies:3}].sort(recordCategoryOrder);
  assert.equal(categories[0].metric,'moon_count','requested moon record discoverable first');
});

test('system highlights preserve recorded exploration traits without local rankings',()=>{
  const highlights=systemHighlights(system);
  assert.ok(highlights.every(item => item.group === 'Exploration'));
  assert.ok(highlights.some(item=>item.title==='Terraformable candidate'&&item.bodyId===11));
  assert.ok(highlights.some(item=>item.title==='Recorded volcanism'&&item.bodyId===11));
  assert.ok(highlights.some(item=>item.title==='Biological signals'&&item.bodyId===12));
  assert.ok(highlights.every(item=>item.bodyId!==14&&item.bodyId!==99),
    'observation-only and fabricated placeholders excluded');
});

test('approved Highlights & Records button stays between system summary and body filters',()=>{
  const app=readFileSync(new URL('../src/ui/App.tsx',import.meta.url),'utf8');
  const panel=readFileSync(new URL('../src/ui/HighlightsRecordsPanel.tsx',import.meta.url),'utf8');
  const stylesheet=readFileSync(new URL('../src/ui/style.css',import.meta.url),'utf8');
  const overview=readFileSync(new URL('../src/ui/SystemOverview.tsx',import.meta.url),'utf8');
  // Issue #162: the compact overview (with the opener) precedes the hierarchy filters.
  assert.ok(app.indexOf('<SystemOverview')<app.indexOf('<BodyHierarchy'));
  assert.ok(overview.indexOf('className="overview-dates"')<overview.indexOf('className="records-opener"'));
  assert.match(overview,/First recorded scan/);
  assert.match(overview,/Last recorded visit/);
  assert.match(overview,/data-system-address>\{system\.address\}/,'exact decimal address stays available');
  assert.match(panel,/Most Recorded Moons|moon_count/);
  assert.match(panel,/onNavigate\(entry\.systemAddress, entry\.bodyId\)/);
  assert.match(app,/nextCameraRequest\(previous, 'focus'\)/);
  assert.match(stylesheet,/\.records-panel/);
});

test('local highlight groups can collapse and reopen with their prior state',()=>{
  const app=readFileSync(new URL('../src/ui/App.tsx',import.meta.url),'utf8');
  const panel=readFileSync(new URL('../src/ui/HighlightsRecordsPanel.tsx',import.meta.url),'utf8');
  const css=readFileSync(new URL('../src/ui/style.css',import.meta.url),'utf8');

  // Mount once and hide the actual panel. Unmounting here would reset every
  // selected metric, class, scope and last-opened entry after a fly-to.
  assert.match(app, /<div id="highlights-records-panel">/);
  assert.doesNotMatch(app, /\{recordsOpen\s*&&\s*<div id="highlights-records-panel">/);
  assert.match(panel, /className="records-overlay" hidden=\{!open\}/);
  assert.match(css, /\.records-overlay\[hidden\]\s*\{\s*display:\s*none;/);

  // Both System Highlights groups use real buttons,
  // keyboard-accessible expanded state, and hidden content.
  assert.deepEqual(DISCOVERY_GROUPS, ['Exploration', 'Interesting Quirks']);
  assert.match(panel, /DISCOVERY_GROUPS\.map/);
  assert.match(panel, /\[expandedGroups, setExpandedGroups\] = useState\(\{ Exploration: true, 'Interesting Quirks': true \}\)/);
  assert.match(panel, /setExpandedGroups\(previous => \(\{\s*\.\.\.previous, \[group\]: !previous\[group\]/);
  assert.match(panel, /className="records-group-toggle"/);
  assert.match(panel, /aria-expanded=\{expandedGroups\[group\]\}/);
  assert.match(panel, /aria-controls=\{sectionId\}/);
  assert.match(panel, /hidden=\{!expandedGroups\[group\]\}/);
});

test('Galactic Record comparison remembers category, filters and the last-opened body',()=>{
  const panel=readFileSync(new URL('../src/ui/HighlightsRecordsPanel.tsx',import.meta.url),'utf8');
  assert.match(panel, /\[metric, setMetric\] = useState/);
  assert.match(panel, /\[scope, setScope\] = useState/);
  assert.match(panel, /\[planetClass, setPlanetClass\] = useState/);
  assert.match(panel, /\[reverse, setReverse\] = useState/);
  assert.match(panel, /\[search, setSearch\] = useState/);
  assert.match(panel, /\[lastSelected, setLastSelected\] = useState/);
  const board = readFileSync(new URL('../src/ui/RecordLeaderboard.tsx',import.meta.url),'utf8');
  assert.match(board, /lastSelected\?\.metric === metric/);
  assert.match(board, /lastSelected\.systemAddress === entry\.systemAddress/);
  assert.match(board, /lastSelected\.bodyId === entry\.bodyId/);
  assert.match(panel, /setLastSelected\(\{/);
  assert.match(board, /' · Last selected'/);
  assert.match(panel, /onNavigate\(entry\.systemAddress, entry\.bodyId\)/);
});

test('journal-observed system-level records have honest units and no made-up body target',()=>{
  assert.equal(describeRecordMetric('system_distance_sol')?.group,'System Survey');
  assert.equal(describeRecordMetric('system_distance_sol')?.derived,true);
  assert.equal(describeRecordMetric('system_scanned_moons')?.system,true);
  assert.equal(formatRecordValue('system_distance_sol',1250.125),'1,250.13 ly');
  assert.equal(formatRecordValue('system_scanned_bodies',91),'91 scanned bodies');
  assert.equal(formatRecordValue('system_biological_worlds',12),'12 worlds with biological signals');
  assert.equal(describeRecordMetric('world_ring_density_derived')?.derived,true);
  assert.equal(describeRecordMetric('world_equatorial_speed_derived')?.derived,true);
  assert.equal(describeRecordMetric('world_organic_species')?.group,'Life, Geology & Sites');
  const ranked=[{metric:'system_scanned_bodies',qualifyingBodies:120},
    {metric:'world_organic_species',qualifyingBodies:30}].sort(recordCategoryOrder);
  assert.equal(ranked[0].metric,'system_scanned_bodies');
});


test('Issue #162: leaderboard ranks come from the full population and are labelled without colour alone',()=>{
  assert.equal(rankLabel(1,true),'#1=');
  assert.equal(rankLabel(3,false),'#3');
  assert.equal(rankDescription(1,true),'Tied rank 1');
  assert.deepEqual([1,2,3,4,10,11,0,1.5].map(badgeTier),['gold','silver','bronze','top-ten','top-ten',null,null,null]);
  const badges:BodyRecordBadge[]=[
    {bodyId:1,metric:'world_radius',rank:7,value:1,tied:false},
    {bodyId:1,metric:'world_mass',rank:2,value:1,tied:true},
    {bodyId:1,metric:'atmos_argon',rank:2,value:1,tied:false}];
  assert.equal(primaryBadge(badges)?.metric,'atmos_argon','best rank, untied first');
  assert.deepEqual(sortBadges(badges).map(b=>b.metric),['atmos_argon','world_mass','world_radius']);
  assert.equal(primaryBadge([]),null);
});

test('Issue #162: virtual window renders only visible rows and keeps every row reachable',()=>{
  const small=virtualWindow(0,460,1000,46,6);
  assert.equal(small.start,0);
  assert.equal(small.end,17,'10 visible + 1 partial + 6 overscan');
  assert.equal(small.contentHeight,46000);
  const middle=virtualWindow(46*500,460,1000,46,6);
  assert.equal(middle.start,494);
  assert.equal(middle.firstTop,494*46);
  // Past the browser height limit the scrollbar maps proportionally.
  const huge=2_000_000;
  const end=virtualWindow(MAX_SCROLL_HEIGHT,460,huge,46,0);
  assert.equal(end.contentHeight,MAX_SCROLL_HEIGHT);
  assert.equal(end.end,huge,'the last row is reachable at the end of the scrollbar');
  assert.ok(end.firstTop>=MAX_SCROLL_HEIGHT-460-46&&end.firstTop<=MAX_SCROLL_HEIGHT);
  assert.deepEqual(virtualWindow(0,460,0).end,0);
  assert.deepEqual(pagesFor(95,215,100),[0,1,2]);
  assert.deepEqual(pagesFor(10,10,100),[]);
});

test('system metrics and scan-only discovery categories remain SQLite indexed',()=>{
  const records=readFileSync(new URL('../src-tauri/src/records.rs',import.meta.url),'utf8');
  const systems=readFileSync(new URL('../src-tauri/src/system_records.rs',import.meta.url),'utf8');
  const catalog=readFileSync(new URL('../src-tauri/src/catalog.rs',import.meta.url),'utf8');
  const main=readFileSync(new URL('../src-tauri/src/main.rs',import.meta.url),'utf8');

  assert.match(records,/CREATE TABLE IF NOT EXISTS record_system_metrics/);
  assert.match(records,/CREATE INDEX IF NOT EXISTS record_system_metrics_rank_idx/);
  // Issue #162: one covering page index (built in the import transaction) and top-ten badges.
  assert.match(records,/CREATE INDEX IF NOT EXISTS record_metrics_page_idx/);
  assert.match(records,/DROP INDEX IF EXISTS record_metrics_global_rank_idx/);
  assert.match(catalog,/crate::records::ensure_rank_indexes\(&tx, &mut/);
  assert.match(records,/pub fn badges\(/);
  assert.match(records,/pub const BADGE_RANK_LIMIT: i64 = 10;/);
  assert.match(records,/pub const MAX_RECORD_PAGE: i64 = 200;/);
  assert.doesNotMatch(records,/LIMIT 5/,'no fixed five-row limit remains');
  assert.match(systems,/pub fn backfill_with_progress\(/);
  assert.match(catalog,/crate::system_records::backfill_with_progress\(&tx, &mut/);
  assert.match(systems,/pub fn refresh\(/);
  assert.match(systems,/record_system_counts_version/);
  assert.match(systems,/system_organic_species/);
  assert.match(systems,/system_biological_signals/);
  assert.match(systems,/conflict_detected=0/);
  // Changed systems are refreshed once per completed import, with stage progress.
  assert.match(catalog,/let changed_system_count = record_changed_systems\.len\(\)/);
  assert.match(catalog,/for \(index,\s*address\) in record_changed_systems\.into_iter\(\)\.enumerate\(\)/);
  assert.match(catalog,/crate::system_records::refresh\(&tx, &address\)\?/);
  assert.match(main,/get_system_record_badges/);
});

test('sidebar and inspector show personal ranks; system records open whole-system overview',()=>{
  const app=readFileSync(new URL('../src/ui/App.tsx',import.meta.url),'utf8');
  const panel=readFileSync(new URL('../src/ui/HighlightsRecordsPanel.tsx',import.meta.url),'utf8');
  const service=readFileSync(new URL('../src/services/catalog.ts',import.meta.url),'utf8');
  assert.match(app,/useRecordBadges\(\s*desktop && !demoByAddress\(system.address\) \? system.address : null,\s*catalogRevision, recordBadgeMode, getSystemRecordBadges/);
  const tree=readFileSync(new URL('../src/ui/BodyHierarchy.tsx',import.meta.url),'utf8');
  const board=readFileSync(new URL('../src/ui/RecordLeaderboard.tsx',import.meta.url),'utf8');
  assert.match(tree,/className=\{'record-badge tier-' \+ tier\}/);
  assert.match(tree,/primaryBadge\(badges\)/,'one compact badge per row');
  assert.match(app,/className="inspector-group body-record-details span-half"/);
  assert.match(app,/id === null/);
  assert.match(app,/setFitSystemToken\(token => token \+ 1\)/);
  assert.doesNotMatch(panel,/id="records-category"|<optgroup/);
  assert.match(panel,/records-category-browser/);
  assert.match(board,/rankLabel\(entry\.rank, entry\.tied\)/,'ranks come from the native full-population ranking');
  assert.match(board,/entry\.bodyId === null/);
  assert.match(service,/invoke<RecordLeaderboard>\('get_record_leaderboard_page', \{ metric, scope, planetClass, ascending, offset, limit \}\)/);
  assert.match(service,/invoke<BodyRecordBadge\[\]>\('get_system_record_badges', \{ address, mode \}\)/);
});


test('system highlights use native discovery evidence and suppress duplicates and unknown bodies', () => {
  const snapshot = {...system, discoveryMatches: [
    {bodyId: 11, bodyName: 'test', facet: 'discovery:cold'},
    {bodyId: 11, bodyName: 'test', facet: 'discovery:cold'},
    {bodyId: 99999, bodyName: 'missing', facet: 'discovery:cold'},
    {bodyId: 11, bodyName: 'test', facet: 'discovery:unknown'}
  ]};
  const matches = systemHighlights(snapshot).filter(h => h.group === 'Interesting Quirks');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].bodyId, 11);
  assert.equal(matches[0].title, 'Extremely cold body');
});


test('system-relative discovery highlights distinguish exploration and candidate quirks', () => {
  const snapshot = {...system, discoveryMatches: [
    {bodyId: 11, bodyName: 'Observed 11', facet: 'discovery:rel_inclined_landable'},
    {bodyId: 11, bodyName: 'Observed 11', facet: 'discovery:rel_close_ring'},
    {bodyId: 12, bodyName: 'Observed 12', facet: 'discovery:rel_shepherd'}
  ]};
  const highlights = systemHighlights(snapshot);
  assert.ok(highlights.some(h => h.group === 'Exploration' && h.title === 'Inclined landable near rings' && h.bodyId === 11));
  assert.ok(highlights.some(h => h.group === 'Interesting Quirks' && h.title === 'Close parent-ring candidate' && h.detail.includes('actual ring plane unknown')));
  assert.ok(highlights.some(h => h.title === 'Shepherd moon candidate' && h.detail.includes('outer boundary') && h.detail.includes('confinement unconfirmed')));
});


test('advanced discovery highlights disclose system material and modeled eclipse evidence', () => {
  const snapshot = {...system, discoveryMatches: [
    {bodyId: 11, bodyName: 'Observed 11', facet: 'discovery:rel_full_fsd_materials'},
    {bodyId: 11, bodyName: 'Observed 11', facet: 'discovery:rel_guardian_site'},
    {bodyId: 12, bodyName: 'Observed 12', facet: 'discovery:rel_multistar_eclipse'}
  ]};
  const highlights = systemHighlights(snapshot);
  assert.ok(highlights.some(h => h.group === 'Exploration' && h.title === 'Full FSD injection materials' && h.bodyId === null));
  assert.ok(highlights.some(h => h.title === 'Guardian sites / ruins' && h.detail.includes('subtype unconfirmed')));
  assert.ok(highlights.some(h => h.group === 'Interesting Quirks' && h.title === 'Multiple-star eclipse candidate' && h.detail.includes('not an exhaustive')));
});

test('record search and family browsing share unique canonical categories', () => {
  const options = recordCategories([
    { metric: 'world_temperature', qualifyingBodies: 9 },
    { metric: 'system_guardian_signals', qualifyingBodies: 3 },
    { metric: 'world_guardian_signals', qualifyingBodies: 6 },
    { metric: 'system_fsd_material_coverage', qualifyingBodies: 11 },
    { metric: 'system_guardian_signals', qualifyingBodies: 3 },
    { metric: 'unrecognized_identifier', qualifyingBodies: 100 }
  ]);
  const families = recordCategoryFamilies(options);
  const familyIds = families.flatMap(([, items]) => items.map(item => item.metric));
  assert.equal(familyIds.length, 4);
  assert.equal(new Set(familyIds).size, familyIds.length);
  assert.deepEqual(findRecordCategories(options, 'guardian system').map(item => item.metric), ['system_guardian_signals']);
  assert.deepEqual(findRecordCategories(options, 'guardian').map(item => item.metric).sort(),
    ['system_guardian_signals', 'world_guardian_signals']);
  assert.deepEqual(findRecordCategories(options, 'nothing here'), []);
  const panel = readFileSync(new URL('../src/ui/HighlightsRecordsPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /searchedOptions\.map\(categoryChoice\)/);
  assert.match(panel, /items\.map\(categoryChoice\)/);
  assert.match(panel, /aria-pressed=\{selectedMetric === item\.metric\}/);
  assert.match(panel, /setExpandedFamilies/);
});

test('inspector and Highlights use the same eligible native results with explicit scope', () => {
  const match = (bodyId: number, facet: string) => ({ bodyId, bodyName: 'Scanned body', facet });
  const snapshot = { ...system, discoveryMatches: [
    match(11, 'discovery:cold'), match(11, 'discovery:cold'),
    match(11, 'discovery:rel_full_fsd_materials'), match(12, 'discovery:rel_full_fsd_materials'),
    match(12, 'discovery:rel_guardian_site'), match(14, 'discovery:rel_guardian_site')
  ] };
  const discoveries = indexedDiscoveries(snapshot, snapshot.discoveryMatches, { cold: 34 });
  const highlights = systemHighlights(snapshot, discoveries);
  assert.equal(highlights.filter(item => item.bodyId === null).length, 1);
  assert.deepEqual(bodyDiscoveries(discoveries, 11).map(item => item.title), ['Extremely cold body']);
  assert.deepEqual(bodyDiscoveries(discoveries, 12).map(item => item.title), ['Guardian sites / ruins']);
  assert.match(bodyDiscoveries(discoveries, 11)[0].detail, /Temperature below 34 K/);
  assert.deepEqual(bodyDiscoveries(discoveries, 14), []);
  assert.deepEqual(bodyDiscoveries(discoveries, null), []);
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /Noteworthy characteristics|report\.insights/);
  assert.match(app, /bodyDiscoveries\(discovery\.items, selectedId\)/);
});

test('discovery record registry preserves independent eligibility, provenance, units and ranking direction',()=>{
  const closest = describeRecordMetric('world_rel_binary_periapsis');
  assert.equal(closest?.ascending,true);
  assert.equal(closest?.derived,true);
  assert.equal(closest?.pair,true);
  assert.equal(describeRecordMetric('world_rel_binary_radius_ratio')?.ascending,false);
  assert.equal(describeRecordMetric('star_rel_binary_radius_ratio')?.world,false);
  assert.equal(describeRecordMetric('world_rel_ring_width_min')?.ascending,true);
  assert.equal(describeRecordMetric('world_nonlocked_rotation_period')?.ascending,true);
  assert.equal(describeRecordMetric('world_landable_gravity')?.derived,false);
  assert.equal(describeRecordMetric('world_rel_ring_clearance')?.provenance?.includes('Not a measured 3D encounter'),true);
  assert.equal(describeRecordMetric('system_fsd_material_coverage')?.system,true);
  assert.equal(formatRecordValue('world_landable_gravity',9.80665),'1 g');
  assert.equal(formatRecordValue('world_rel_ring_clearance',1234),'1.234 km');
  assert.equal(formatRecordValue('world_rel_irradiation_ratio',2.25),'2.25×');
  assert.equal(formatRecordValue('world_rel_binary_radius_ratio',0.8),'80%');
  assert.equal(formatRecordValue('system_fsd_material_coverage',6),'6 / 8 recorded ingredients');
  const native = readFileSync(new URL('../src-tauri/src/records.rs',import.meta.url),'utf8');
  const discovery = readFileSync(new URL('../src-tauri/src/discovery.rs',import.meta.url),'utf8');
  const systems = readFileSync(new URL('../src-tauri/src/system_records.rs',import.meta.url),'utf8');
  const ids = new Set([...native.matchAll(/"(world_landable_[a-z_]+|world_nonlocked_rotation_period|world_guardian_signals)"/g),
    ...discovery.matchAll(/"((?:world|star)_rel_[a-z_]+)"/g),
    ...systems.matchAll(/"(system_guardian_signals|system_fsd_material_coverage)"/g)].map(m=>m[1]));
  assert.equal(ids.size,22);
  for(const metric of ids) assert.ok(describeRecordMetric(metric),metric);
});

test('Issue #221: record metadata reads are deferred to the Galactic Records tab and leave the native UI thread', () => {
  const panel = readFileSync(new URL('../src/ui/HighlightsRecordsPanel.tsx', import.meta.url), 'utf8');
  const native = readFileSync(new URL('../src-tauri/src/main.rs', import.meta.url), 'utf8');
  assert.match(panel, /if \(!open \|\| !desktop \|\| tab !== 'galaxy'\) return;/);
  assert.match(panel, /Loading record categories/);
  assert.match(panel, /loadedRevision === catalogRevision/);
  assert.match(panel, /setRetry\(value => value \+ 1\)/);
  for (const command of ['list_record_metrics', 'list_record_planet_classes']) {
    const body = native.split('async fn ' + command + '(')[1]?.split('#[tauri::command]')[0];
    assert.match(body ?? '', /spawn_blocking/);
  }
});

test('record metadata reopens share one pending pair and reuse the successful revision', async () => {
  const loader = new RecordMetadataLoader();
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const metrics = async () => { calls++; await gate; return [{ metric: 'world_mass', qualifyingBodies: 3 }]; };
  const classes = async () => { calls++; await gate; return ['Rocky body']; };
  let open = true;
  const first = loader.request(1, () => open, metrics, classes);
  open = false;
  const reopened = loader.request(1, () => true, metrics, classes);
  await Promise.resolve();
  assert.equal(calls, 2);
  release();
  assert.deepEqual(await first, await reopened);
  assert.deepEqual(await loader.request(1, () => true, metrics, classes), await reopened);
  assert.equal(calls, 2);
  await loader.request(2, () => true, metrics, classes);
  assert.equal(calls, 4);
});

test('metadata waits for both native reads before retrying or starting a newer revision', async () => {
  const loader = new RecordMetadataLoader();
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = loader.request(1, () => true,
    async () => { calls++; throw new Error('locked'); },
    async () => { calls++; await gate; return []; });
  const failed = assert.rejects(first, /locked/);
  let current = true;
  const obsolete = loader.request(2, () => current, async () => { calls++; return []; }, async () => { calls++; return []; });
  current = false;
  const next = loader.request(3, () => true, async () => { calls++; return []; }, async () => { calls++; return []; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls, 2, 'no second native pair while the first sibling is running');
  release();
  await failed;
  assert.equal(await obsolete, undefined);
  assert.deepEqual(await next, { metrics: [], classes: [] });
  assert.equal(calls, 4);
  // A failed revision is not cached.
  await loader.request(1, () => true, async () => { calls++; return []; }, async () => { calls++; return []; });
  assert.equal(calls, 6);
});

test('saving a catalog connection invalidates cached record metadata even without imported events', () => {
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /function connectionSaved\(next: DataConnection\) \{[\s\S]*?catalogPublisher\.publish\(\);\s*void refresh\(\);/);
});
