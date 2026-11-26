import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeRecordMetric, formatRecordValue, recordCategoryOrder, recordRank } from '../src/domain/galacticRecords.ts';
import { systemHighlights } from '../src/domain/systemHighlights.ts';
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

test('system highlights are journal-scanned, parent-linked and preserve traits',()=>{
  const highlights=systemHighlights(system);
  assert.ok(highlights.some(item=>item.title==='Hottest recorded world'&&item.bodyId===11));
  assert.ok(highlights.some(item=>item.title==='Coldest recorded world'&&item.bodyId===12));
  assert.ok(highlights.some(item=>item.title==='Most recorded moons'&&item.bodyId===10&&
    item.detail.includes('2 scanned moons')));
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
  assert.ok(app.indexOf('className="system-card"')<app.indexOf('className="records-opener"'));
  assert.ok(app.indexOf('className="records-opener"')<app.indexOf('className="filter-row"'));
  assert.match(app,/First recorded scan/);
  assert.match(app,/Last visited/);
  assert.match(panel,/Most Recorded Moons|moon_count/);
  assert.match(panel,/onNavigate\(entry\.systemAddress,entry\.bodyId\)/);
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

  // Both Current System Highlights groups are controlled with real buttons,
  // keyboard-accessible expanded state, and hidden content.
  assert.match(panel, /\['Records','Exploration'\] as const/);
  assert.match(panel, /\[expandedGroups, setExpandedGroups\] = useState/);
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
  assert.match(panel, /lastSelected\?\.metric === selectedMetric/);
  assert.match(panel, /lastSelected\.systemAddress === entry\.systemAddress/);
  assert.match(panel, /lastSelected\.bodyId === entry\.bodyId/);
  assert.match(panel, /setLastSelected\(\{/);
  assert.match(panel, /' · Last selected'/);
  assert.match(panel, /onNavigate\(entry\.systemAddress,entry\.bodyId\)/);
});

test('journal-observed system-level records have honest units and no made-up body target',()=>{
  assert.equal(describeRecordMetric('system_distance_sol')?.group,'System Records');
  assert.equal(describeRecordMetric('system_distance_sol')?.derived,true);
  assert.equal(describeRecordMetric('system_scanned_moons')?.system,true);
  assert.equal(formatRecordValue('system_distance_sol',1250.125),'1,250.13 ly');
  assert.equal(formatRecordValue('system_scanned_bodies',91),'91 scanned bodies');
  assert.equal(formatRecordValue('system_biological_worlds',12),'12 worlds with biological signals');
  assert.equal(describeRecordMetric('world_ring_density_derived')?.derived,true);
  assert.equal(describeRecordMetric('world_equatorial_speed_derived')?.derived,true);
  assert.equal(describeRecordMetric('world_organic_species')?.group,'Life & Geology');
  const ranked=[{metric:'system_scanned_bodies',qualifyingBodies:120},
    {metric:'world_organic_species',qualifyingBodies:30}].sort(recordCategoryOrder);
  assert.equal(ranked[0].metric,'system_scanned_bodies');
});

test('tied measurements share competition ranks but return only the selected five',()=>{
  const values=[150,150,130,120,120];
  const entries=values.map((value,i)=>({
    systemAddress:'1844674407370955161'+i,systemName:'System '+i,
    bodyId:i,bodyName:'World '+i,bodyScanned:true,value,
    bodyScope:'planet' as const,planetClass:'Rocky body'
  }));
  assert.deepEqual(entries.map((_,i)=>recordRank(entries,i)),[
    {rank:1,tied:true},{rank:1,tied:true},{rank:3,tied:false},
    {rank:4,tied:true},{rank:4,tied:true}
  ]);
});

test('system metrics and scan-only discovery categories remain SQLite indexed',()=>{
  const records=readFileSync(new URL('../src-tauri/src/records.rs',import.meta.url),'utf8');
  const systems=readFileSync(new URL('../src-tauri/src/system_records.rs',import.meta.url),'utf8');
  const catalog=readFileSync(new URL('../src-tauri/src/catalog.rs',import.meta.url),'utf8');
  const main=readFileSync(new URL('../src-tauri/src/main.rs',import.meta.url),'utf8');

  assert.match(records,/CREATE TABLE IF NOT EXISTS record_system_metrics/);
  assert.match(records,/CREATE INDEX IF NOT EXISTS record_system_metrics_rank_idx/);
  assert.match(records,/CREATE INDEX IF NOT EXISTS record_metrics_global_rank_idx/);
  assert.match(records,/pub fn badges\(/);
  assert.match(records,/LIMIT 5/);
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
  assert.match(app,/getSystemRecordBadges\(system.address\)/);
  assert.match(app,/className="body-record-rank"/);
  assert.match(app,/className="inspector-group body-record-details"/);
  assert.match(app,/id === null/);
  assert.match(app,/setFitSystemToken\(token => token \+ 1\)/);
  assert.match(panel,/optgroup label=\{group\}/);
  assert.match(panel,/records-category-browser/);
  assert.match(panel,/recordRank\(results.entries,i\)/);
  assert.match(panel,/entry.bodyId===null/);
  assert.match(service,/invoke<BodyRecordBadge\[\]>\('get_system_record_badges', \{ address \}\)/);
});
