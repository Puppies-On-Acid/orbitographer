import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyEnvironment, normalizeEnvironment, ENVIRONMENT_RULE_VERSION } from '../src/domain/environment.ts';
import { classifyAppearance, PLANET_VARIANT_IDS, RESERVED_PLANET_IDS } from '../src/domain/appearance.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';
import { appearanceSeed } from '../src/domain/materialCatalog.ts';
import type { RawScan, BodyRecord } from '../src/domain/types.ts';

const scan = (PlanetClass: string, extras: RawScan = {}): RawScan => ({
  PlanetClass, SurfaceTemperature: 200, Landable: false, TidalLock: false,
  AtmosphereType: 'Nitrogen', Atmosphere: 'nitrogen atmosphere',
  AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 100 }],
  TerraformState: '', MassEM: 1, ...extras
});
const ref = (klass: string, extras: RawScan = {}) => classifyEnvironment(scan(klass, extras)).reference;

// Independent boundary expectations transcribed from the pinned source, with
// the explicitly reviewed Class II 2450 -> 245 K correction. Not generated
// from the production table: either side can regress without changing the other.
const gasBoundaries: Array<[string, Array<[number, string, string]>]> = [
  ['Class I gas giant', [
    [35,'GG1v15','GG1v13'],[40,'GG1v13','GG1v4'],[45,'GG1v4','GG1v9'],[50,'GG1v9','GG1v2'],
    [55,'GG1v2','GG1v16'],[60,'GG1v16','GG1v19'],[65,'GG1v19','GG1v18'],[70,'GG1v18','GG1v11'],
    [78,'GG1v11','GG1v3'],[85,'GG1v3','GG1v6'],[90,'GG1v6','GG1v8'],[100,'GG1v8','GG1v1'],
    [110,'GG1v1','GG1v5'],[130,'GG1v5','GG1v17'],[135,'GG1v17','GG1v20'],[140,'GG1v20','GG1v14'],
    [150,'GG1v14','GG1v7'],[170,'GG1v7','GG1v10']]],
  ['Class II gas giant', [[160,'GG2v4','GG2v7'],[175,'GG2v7','GG2v5'],[200,'GG2v5','GG2v8'],
    [245,'GG2v8','GG2v6'],[260,'GG2v6','GG2v1'],[275,'GG2v1','GG2v2'],[300,'GG2v2','GG2v3']]],
  ['Class III gas giant', [[300,'GG3v2','GG3v3'],[340,'GG3v3','GG3v12'],[370,'GG3v12','GG3v1'],
    [400,'GG3v1','GG3v5'],[500,'GG3v5','GG3v4'],[570,'GG3v4','GG3v8'],[600,'GG3v8','GG3v10'],
    [620,'GG3v10','GG3v7'],[660,'GG3v7','GG3v9'],[700,'GG3v9','GG3v11'],[742,'GG3v11','GG3v13'],[760,'GG3v13','GG3v6']]],
  ['Class IV gas giant', [[810,'GG4v9','GG4v6'],[830,'GG4v6','GG4v4'],[880,'GG4v4','GG4v10'],
    [950,'GG4v10','GG4v3'],[1010,'GG4v3','GG4v1'],[1070,'GG4v1','GG4v7'],[1125,'GG4v7','GG4v2'],
    [1200,'GG4v2','GG4v13'],[1220,'GG4v13','GG4v11'],[1240,'GG4v11','GG4v8'],[1270,'GG4v8','GG4v12'],[1300,'GG4v12','GG4v5']]],
  ['Class V gas giant', [[1600,'GG5v3','GG5v4'],[1620,'GG5v4','GG5v1'],[1700,'GG5v1','GG5v2'],[1850,'GG5v2','GG5v5']]],
  ['Gas giant with ammonia based life', [[105,'GGAv8','GGAv11'],[110,'GGAv11','GGAv9'],[115,'GGAv9','GGAv2'],
    [120,'GGAv2','GGAv12'],[124,'GGAv12','GGAv14'],[128,'GGAv14','GGAv7'],[130,'GGAv7','GGAv13'],
    [134,'GGAv13','GGAv6'],[138,'GGAv6','GGAv1'],[142,'GGAv1','GGAv3'],[148,'GGAv3','GGAv5'],[152,'GGAv5','GGAv4']]],
  ['Gas giant with water based life', [[152,'GGWv24','GGWv16'],[155,'GGWv16','GGWv3'],[158,'GGWv3','GGWv14'],
    [160,'GGWv14','GGWv22'],[162,'GGWv22','GGWv20'],[165,'GGWv20','GGWv25'],[172,'GGWv25','GGWv2'],
    [175,'GGWv2','GGWv13'],[180,'GGWv13','GGWv9'],[185,'GGWv9','GGWv21'],[190,'GGWv21','GGWv7'],
    [200,'GGWv7','GGWv8'],[205,'GGWv8','GGWv15'],[210,'GGWv15','GGWv17'],[213,'GGWv17','GGWv6'],
    [216,'GGWv6','GGWv18'],[219,'GGWv18','GGWv10'],[222,'GGWv10','GGWv11'],[225,'GGWv11','GGWv23'],
    [228,'GGWv23','GGWv5'],[232,'GGWv5','GGWv12'],[236,'GGWv12','GGWv4']]],
  ['Helium gas giant', [[110,'GGHv3','GGHv6'],[125,'GGHv6','GGHv2'],[140,'GGHv2','GGHv5'],
    [180,'GGHv5','GGHv4'],[270,'GGHv4','GGHv1'],[600,'GGHv1','GGHv9'],[700,'GGHv9','GGHv8']]],
  ['Water giant', [[155,'WTGv6','WTGv2'],[160,'WTGv2','WTGv1'],[165,'WTGv1','WTGv3'],
    [170,'WTGv3','WTGv4'],[180,'WTGv4','WTGv5'],[190,'WTGv5','WTGv7']]]
];
for (const [klass, boundaries] of gasBoundaries) test(klass + ': exact temperature boundaries', () => {
  for (const [t, before, at] of boundaries) {
    assert.equal(ref(klass, { SurfaceTemperature: t - 0.001 }), before, klass + ' below ' + t);
    assert.equal(ref(klass, { SurfaceTemperature: t }), at, klass + ' at ' + t);
    assert.equal(ref(klass, { SurfaceTemperature: t + 0.001 }), at, klass + ' above ' + t);
  }
});

test('Class I retains inclusive 30 K endpoint; no threshold uses rounded journal values', () => {
  assert.equal(ref('Class I gas giant', { SurfaceTemperature: 30 }), 'GG1v12');
  assert.equal(ref('Class I gas giant', { SurfaceTemperature: 30.001 }), 'GG1v15');
});

test('water-life, ammonia-life, water giant and both helium classes remain disjoint', () => {
  assert.equal(ref('Gas giant with ammonia based life', { SurfaceTemperature: 153 }), 'GGAv4');
  for (const klass of ['Water giant with life', 'Gas giant with water-based life']) {
    assert.equal(ref(klass, { SurfaceTemperature: 153 }), 'GGWv16');
    assert.equal(ref(klass, { SurfaceTemperature: 153, AtmosphereComposition: [{ Name: 'Oxygen', Percent: 1 }] }), 'GGWv1');
    assert.equal(ref(klass, { SurfaceTemperature: 240, AtmosphereComposition: [{ Name: 'Oxygen', Percent: 1 }] }), 'GGWv19');
    assert.equal(ref(klass, { SurfaceTemperature: 240, AtmosphereComposition: [{ Name: 'Oxygen', Percent: 0 }] }), 'GGWv4');
  }
  for (const klass of ['Helium gas giant', 'Helium-rich gas giant']) {
    assert.equal(ref(klass, { SurfaceTemperature: 100 }), 'GGHv3');
    for (const Name of ['Antimony', 'Cadmium', 'Niobium']) {
      assert.equal(ref(klass, { SurfaceTemperature: 100, AtmosphereComposition: [{ Name, Percent: 0.1 }] }), 'GGHv7');
    }
  }
});

test('named atmosphere and modifiers are independent of majority gas and pressure', () => {
  const e = normalizeEnvironment(scan('High metal content body', {
    AtmosphereType: 'CarbonDioxide', Atmosphere: 'thick carbon dioxide-rich atmosphere',
    SurfacePressure: 297890.25, AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 97.9 }, { Name: 'CarbonDioxide', Percent: 2 }]
  }));
  assert.equal(e.atmosphere, 'carbonDioxide');
  assert.equal(e.atmosphereModifiers, 66);
  assert.equal(e.atmospherePressurePa, 297890.25);
  assert.equal(e.composition?.get('nitrogen'), 97.9);
  assert.equal(normalizeEnvironment({ SurfacePressure: 0 }).atmosphere, null);
  assert.equal(normalizeEnvironment({ AtmosphereType: '' }).atmosphere, 'none');
  assert.equal(normalizeEnvironment({}).atmosphere, null);
  assert.equal(normalizeEnvironment({ Atmosphere: 'no atmosphere' }).atmosphere, 'none');
  assert.equal(normalizeEnvironment({ AtmosphereType: 'Water', Atmosphere: 'methane atmosphere' }).atmosphere, null);
});

test('HMC airless and landable precedence and tidal-lock branches', () => {
  assert.equal(ref('High metal content body', { AtmosphereType: '', Atmosphere: '', Landable: undefined, SurfaceTemperature: 345 }), 'HMCv34');
  assert.equal(ref('High metal content body', { Landable: true, SurfaceTemperature: 234 }), 'HMCv27');
  assert.equal(ref('High metal content body', { Landable: true, TidalLock: true, SurfaceTemperature: 234 }), 'HMCv30');
  for (const [t, id] of [[300,'HMCv34'],[500,'HMCv32'],[700,'HMCv31'],[900,'HMCv35'],[1000,'HMCv36']] as const) {
    assert.equal(ref('High metal content body', { Landable: true, SurfaceTemperature: t }), id);
  }
  assert.equal(ref('High metal content body', { Landable: true, TidalLock: true, SurfaceTemperature: 999 }), 'HMCv33');
  assert.equal(ref('High metal content body', { Landable: undefined }), null);
});

test('atmosphere aliases preserve named gases and never turn modifier-only text into vacuum', () => {
  for (const [AtmosphereType, expected] of [
    ['CarbonDioxideRich','carbonDioxide'],['Water-rich','water'],['MethaneRich','methane'],
    ['Ammonia-rich','ammonia'],['Argon-rich','argon'],['NeonRich','neon']
  ] as const) {
    const e=normalizeEnvironment({AtmosphereType});
    assert.equal(e.atmosphere,expected);
    assert.equal(e.atmosphereModifiers,64);
  }
  assert.equal(normalizeEnvironment({Atmosphere:'Ammonia and oxygen'}).atmosphere,'ammonia');
  for (const Atmosphere of ['thick atmosphere','rich','hot thin atmosphere']) {
    assert.equal(normalizeEnvironment({Atmosphere}).atmosphere,null);
  }
  assert.equal(normalizeEnvironment({AtmosphereType:'Nitrogen'}).atmosphereModifiers,null);
  assert.equal(normalizeEnvironment({AtmosphereType:'CarbonDioxideRich',Atmosphere:'thick carbon dioxide atmosphere'}).atmosphereModifiers,66);
});

test('HMC atmospheric chemistry and temperature boundaries', () => {
  const fixture: Array<[string, number, string, string]> = [
    ['Ammonia',369,'HMCv17','HMCv29'],['Argon',200,'HMCv26','HMCv26'],['Methane',328,'HMCv11','HMCv19'],
    ['Nitrogen',199,'HMCv2','HMCv2'],['Nitrogen',200,'HMCv5','HMCv5'],
    ['SulphurDioxide',699,'HMCv23','HMCv23'],['SulphurDioxide',700,'HMCv37','HMCv37'],
    ['Water',399,'HMCv4','HMCv4'],['Water',400,'HMCv13','HMCv13'],['Water',700,'HMCv16','HMCv16'],['Water',1000,'HMCv20','HMCv20'],
    ['CarbonDioxide',219,'HMCv9','HMCv9'],['CarbonDioxide',220,'HMCv12','HMCv12'],['CarbonDioxide',250,'HMCv6','HMCv6'],
    ['CarbonDioxide',285,'HMCv28','HMCv28'],['CarbonDioxide',350,'HMCv8','HMCv7'],['CarbonDioxide',400,'HMCv24','HMCv1'],
    ['CarbonDioxide',600,'HMCv3','HMCv3'],['CarbonDioxide',700,'HMCv25','HMCv25'],['CarbonDioxide',900,'HMCv18','HMCv18'],
    ['CarbonDioxide',1250,'HMCv18','HMCv18'],['CarbonDioxide',1250.001,'HMCv14','HMCv14']
  ];
  for (const [AtmosphereType, SurfaceTemperature, normal, locked] of fixture) {
    const input = { AtmosphereType, Atmosphere: undefined, SurfaceTemperature };
    assert.equal(ref('High metal content body', input), normal);
    assert.equal(ref('High metal content body', { ...input, TidalLock: true }), locked);
  }
});

test('ice, rocky-ice and rocky overrides preserve exact atmosphere/lock semantics', () => {
  assert.equal(ref('Icy body', { Landable: true }), 'ICYv7');
  for (const [AtmosphereType, SurfaceTemperature, id] of [
    ['Helium',200,'ICYv10'],['Neon',54,'ICYv6'],['Neon',55,'ICYv9'],['Argon',99,'ICYv1'],['Argon',100,'ICYv5'],
    ['Nitrogen',104,'ICYv2'],['Nitrogen',105,'ICYv3'],['Nitrogen',150,'ICYv4'],['Methane',200,'ICYv8']
  ] as const) assert.equal(ref('Icy body', { AtmosphereType, Atmosphere: undefined, SurfaceTemperature }), id);
  assert.equal(ref('Icy body', { AtmosphereType: 'Methane', Atmosphere: undefined, TidalLock: true }), 'ICYv3');
  assert.equal(ref('Rocky ice body', { SurfaceTemperature: 49 }), 'RIBv1');
  assert.equal(ref('Rocky ice body', { SurfaceTemperature: 50 }), 'RIBv2');
  assert.equal(ref('Rocky ice body', { SurfaceTemperature: 150 }), 'RIBv4');
  assert.equal(ref('Rocky ice body', { TidalLock: true }), 'RIBv3');
  assert.equal(ref('Rocky ice body', { SurfaceTemperature: 130, Atmosphere: 'thick nitrogen-rich atmosphere' }), 'RIBv4');
  assert.equal(ref('Rocky ice body', { Atmosphere: 'hot thin nitrogen atmosphere' }), 'RIBv1');
  assert.equal(ref('Rocky ice body', { SurfaceTemperature: 130, Atmosphere: 'hot thick nitrogen-rich atmosphere' }), 'RIBv2');
  assert.equal(ref('Rocky body', { SurfaceTemperature: 55 }), 'RBDv6');
  assert.equal(ref('Rocky body', { SurfaceTemperature: 55, Landable: true }), 'RBDv2');
  for (const [SurfaceTemperature, id] of [[149,'RBDv2'],[150,'RBDv1'],[300,'RBDv3'],[400,'RBDv4'],[500,'RBDv5']] as const) {
    assert.equal(ref('Rocky body', { SurfaceTemperature }), id);
  }
});

test('water worlds, ammonia worlds and Earth-like exemplars use recorded conditions', () => {
  const fixture: Array<[string, RawScan, string]> = [
    ['Water world',{ AtmosphereType:'',Atmosphere:'' },'WTRv10'],
    ...([259,260,280,300,400].map((SurfaceTemperature,i) => ['Water world',
      {AtmosphereType:'CarbonDioxide',Atmosphere:undefined,SurfaceTemperature},['WTRv6','WTRv5','WTRv7','WTRv2','WTRv11'][i]]) as Array<[string,RawScan,string]>),
    ['Water world',{ AtmosphereType:'Ammonia',Atmosphere:undefined,TidalLock:true },'WTRv12'],
    ...([274,275,350,380].map((SurfaceTemperature,i) => ['Water world',
      {AtmosphereType:'Ammonia',Atmosphere:undefined,SurfaceTemperature},['WTRv1','WTRv13','WTRv9','WTRv4'][i]]) as Array<[string,RawScan,string]>),
    ['Water world',{SurfaceTemperature:249},'WTRv3'],['Water world',{SurfaceTemperature:250},'WTRv8'],
    ['Ammonia world',{TerraformState:'Terraformable'},'AMWv2'],
    ['Ammonia world',{Atmosphere:'thick nitrogen atmosphere'},'AMWv3'],
    ['Ammonia world',{Atmosphere:'nitrogen-rich atmosphere'},'AMWv4'],
    ['Ammonia world',{Landable:true},'AMWv5'],['Ammonia world',{SurfaceTemperature:189},'AMWv6'],
    ['Ammonia world',{SurfaceTemperature:190},'AMWv3'],['Ammonia world',{SurfaceTemperature:200},'AMWv1'],
    ['Ammonia world',{SurfaceTemperature:210},'AMWv4'],
    ['Earthlike body',{SurfaceTemperature:288,MassEM:1},'ELWv1'],
    ['Earthlike body',{SurfaceTemperature:288,MassEM:1.9},'ELWv1'],
    ['Earthlike body',{TidalLock:true},'ELWv7'],['Earthlike body',{SurfaceTemperature:261,MassEM:0.1},'ELWv4'],
    ['Earthlike body',{SurfaceTemperature:269},'ELWv8'],['Earthlike body',{SurfaceTemperature:270},'ELWv2'],
    ['Earthlike body',{SurfaceTemperature:285},'ELWv3'],['Earthlike body',{SurfaceTemperature:300},'ELWv5']
  ];
  for (const [klass, fields, expected] of fixture) assert.equal(ref(klass, fields), expected, klass + JSON.stringify(fields));
});

test('Earth exemplar preserves integer-cast mass boundaries and exact source temperature', () => {
  const masses: Array<[number, boolean]> = [
    [1 - Number.EPSILON, false], [1, true], [1 + Number.EPSILON, true],
    [1.13, true], [1.9, true], [2 - Number.EPSILON, true],
    [2, false], [2 + 2 * Number.EPSILON, false]
  ];
  for (const [MassEM, exemplar] of masses) {
    for (const TidalLock of [false, true]) {
      assert.equal(ref('Earthlike body', { MassEM, SurfaceTemperature: 288, TidalLock }),
        exemplar ? 'ELWv1' : TidalLock ? 'ELWv7' : 'ELWv3',
        `MassEM=${MassEM}, TidalLock=${TidalLock}`);
    }
  }
  for (const SurfaceTemperature of [288 - 1e-6, 288 + 1e-6]) {
    assert.equal(ref('Earthlike body', { MassEM: 1.9, SurfaceTemperature }), 'ELWv3');
    assert.equal(ref('Earthlike body', { MassEM: 1.9, SurfaceTemperature, TidalLock: true }), 'ELWv7');
  }
});

test('Earth exemplar missing-data guards do not invent mass, lock or temperature', () => {
  for (const MassEM of [undefined, null, '1.9', 0, -1, NaN, Infinity, -Infinity]) {
    const selected = classifyEnvironment(scan('Earthlike body', { MassEM, SurfaceTemperature: 288 }));
    assert.equal(selected.environment.massEarth, null);
    assert.equal(selected.reference, null);
    assert.equal(selected.status, 'insufficient-data');
    assert.deepEqual(selected.missingFields, ['MassEM']);
  }
  // Mass is required only when it can change the selected branch.
  assert.equal(ref('Earthlike body', { MassEM: undefined, SurfaceTemperature: 270 }), 'ELWv2');
  assert.equal(ref('Earthlike body', { MassEM: undefined, SurfaceTemperature: 261 }), null);
  assert.equal(ref('Earthlike body', { MassEM: undefined, SurfaceTemperature: 261, TidalLock: true }), 'ELWv7');
  assert.equal(ref('Earthlike body', { MassEM: 1.9, SurfaceTemperature: 288, TidalLock: undefined }), 'ELWv1');
  assert.equal(ref('Earthlike body', { MassEM: 2, SurfaceTemperature: 288, TidalLock: undefined }), null);
  assert.equal(ref('Earthlike body', { MassEM: 1.9, SurfaceTemperature: undefined }), null);
});

test('metal-rich thermal bands remain distinct for landable and nonlandable worlds', () => {
  for (const [Landable, points] of [
    [true,[[999,'MRBv7'],[1000,'MRBv2'],[1200,'MRBv12'],[2000,'MRBv8']]],
    [false,[[1599,'MRBv9'],[1600,'MRBv3'],[1800,'MRBv4'],[1900,'MRBv10'],[2000,'MRBv11'],
      [2200,'MRBv14'],[2400,'MRBv8'],[2600,'MRBv13'],[3500,'MRBv1'],[5000,'MRBv5'],[6000,'MRBv6']]]
  ] as const) for (const [SurfaceTemperature, expected] of points) assert.equal(ref('Metal-rich body', { Landable, SurfaceTemperature }), expected);
});

test('missing and invalid observations never become zero, false, vacuum or a hot extreme', () => {
  for (const SurfaceTemperature of [undefined, null, '153', NaN, Infinity, -1]) {
    const selected = classifyEnvironment(scan('Class II gas giant', { SurfaceTemperature }));
    assert.equal(selected.reference, null);
    assert.equal(selected.status, 'insufficient-data');
    assert.deepEqual(selected.missingFields, ['SurfaceTemperature']);
  }
  for (const AtmosphereComposition of [undefined, null, {}, [{Name:'Oxygen',Percent:NaN}],
    [{Name:'Oxygen',Percent:-1}], [{Name:'Oxygen',Percent:101}], [{Name:'Oxygen',Percent:60},{Name:'Nitrogen',Percent:60}]]) {
    assert.equal(ref('Gas giant with water based life', {SurfaceTemperature:153,AtmosphereComposition}), null);
  }
  assert.equal(ref('Rocky ice body', {TidalLock:undefined}), null);
  assert.equal(ref('High metal content body', {AtmosphereType:undefined,Atmosphere:undefined,SurfacePressure:0}), null);
  assert.equal(classifyEnvironment({PlanetClass:'Unknown gas giant'}).status, 'unknown-class');
  assert.equal(classifyEnvironment({PlanetClass:'Gas giant with methane based life'}).status, 'unknown-class');
  for (const PlanetClass of ['constructor','toString','__proto__']) {
    assert.equal(classifyEnvironment({PlanetClass}).status, 'unknown-class');
  }
  assert.equal(normalizeEnvironment({AtmosphereType:'constructor'}).atmosphere, null);
  assert.equal(ref('Rocky ice body',{Atmosphere:undefined}), null, 'base gas type does not establish modifiers');
  assert.equal(ref('Ammonia world',{SurfaceTemperature:100,AtmosphereType:undefined,Atmosphere:'unknown gas'}), null);
});

test('shared renderer recipe remains illustrative, deterministic and non-mutating', () => {
  const body: BodyRecord = {id:42,name:'synthetic',kind:'Planet',scan:scan('Class IV gas giant',{SurfaceTemperature:1117})};
  const original = structuredClone(body);
  const appearance = classifyAppearance(body);
  assert.equal(appearance.preset, 'GG4v7'); // GAS-001 documented source prediction.
  assert.equal(ref('Class III gas giant',{SurfaceTemperature:637}), 'GG3v7'); // Corrected GAS-003 class.
  assert.equal(appearance.environment?.version, ENVIRONMENT_RULE_VERSION);
  assert.equal(appearance.approximate, true);
  const recipe = surfaceRecipe(body, appearance, '18446744073709551615');
  assert.deepEqual(recipe, surfaceRecipe(body, classifyAppearance(body), '18446744073709551615'));
  assert.equal(recipe.texturePath, '/textures/gas.svg');
  assert.deepEqual(body, original);
  const addressSeed = appearanceSeed('18446744073709551615',42);
  assert.equal(addressSeed, appearanceSeed('18446744073709551615',42));
  const partial = classifyAppearance({ ...body, scan:{PlanetClass:'Class IV gas giant'} });
  assert.equal(partial.preset, 'GG4v1');
  assert.equal(partial.environment?.status, 'insufficient-data');
  assert.equal(partial.environment?.environment.temperatureK, null);
});

test('rule matrix selects only catalog references and preserves all six reserved IDs', () => {
  const seen = new Set<string>();
  const classes = ['Ammonia world','Earthlike body','High metal content body','Icy body','Metal rich body',
    'Rocky body','Rocky ice body','Water world',...gasBoundaries.map(([klass])=>klass),'Water giant with life','Helium rich gas giant'];
  const temperatures = [0,30,30.1,35,40,45,50,54,55,60,65,70,78,85,90,99,100,104,105,109,110,114,115,119,120,123,124,125,127,128,129,130,133,134,135,137,138,140,142,148,150,152,153,155,158,160,162,165,170,172,175,180,185,189,190,199,200,205,210,213,216,219,220,222,225,228,232,236,245,249,250,259,260,261,269,270,274,275,280,285,288,299,300,328,340,350,370,380,399,400,499,500,570,599,600,619,620,659,660,699,700,742,760,810,830,880,899,900,949,950,999,1000,1010,1070,1125,1200,1220,1240,1250,1251,1270,1300,1599,1600,1620,1700,1800,1850,1900,2000,2200,2400,2600,3500,5000,6000];
  for (const klass of classes) for (const t of temperatures) for (const Landable of [false,true]) {
    for (const AtmosphereType of ['', 'Nitrogen','Ammonia','CarbonDioxide','Methane','SulphurDioxide','Water','Argon','Neon','Helium']) {
      for (const TidalLock of [false,true]) {
        const reference = ref(klass, {SurfaceTemperature:t,Landable,TidalLock,AtmosphereType,
          Atmosphere: AtmosphereType === '' ? '' : AtmosphereType + ' atmosphere'});
        if (reference) {
          assert.ok(PLANET_VARIANT_IDS.includes(reference), reference);
          assert.ok(!RESERVED_PLANET_IDS.has(reference), reference);
          seen.add(reference);
        }
      }
    }
  }
  // Targeted modifiers/composition/mass variants complete the nonthermal branches.
  for (const klass of classes) for (const extra of [
    {TerraformState:'Terraformable'}, {Atmosphere:'thick nitrogen atmosphere'}, {Atmosphere:'nitrogen-rich atmosphere'},
    {Atmosphere:'hot thin nitrogen atmosphere'}, {Atmosphere:'thick nitrogen-rich atmosphere'},
    {MassEM:0.1,SurfaceTemperature:261},{MassEM:1,SurfaceTemperature:288},
    {SurfaceTemperature:153,AtmosphereComposition:[{Name:'Oxygen',Percent:1}]},
    {SurfaceTemperature:240,AtmosphereComposition:[{Name:'Oxygen',Percent:1}]},
    {SurfaceTemperature:100,AtmosphereComposition:[{Name:'Cadmium',Percent:1}]}
  ]) {const reference=ref(klass,extra);if(reference)seen.add(reference);}
  assert.deepEqual([...PLANET_VARIANT_IDS.filter(id=>!RESERVED_PLANET_IDS.has(id)&&!seen.has(id))], []);
  assert.equal(seen.size,206);
});
