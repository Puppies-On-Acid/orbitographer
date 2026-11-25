import test from 'node:test';
import assert from 'node:assert/strict';
import { bodyClassLabel, buildBodyReport, isMoonBody, terraformingLabel } from '../src/domain/bodyKnowledge.ts';
import { beltNameForCluster, classifyOrbitingBand, isAsteroidBeltCluster, orbitingBands } from '../src/domain/orbitingBands.ts';
import { DEMO_SYSTEM } from '../src/domain/demo.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import type { BodyRecord, BodyTree, RawScan } from '../src/domain/types.ts';

function withScans(entries: Array<{ id: number; kind: BodyRecord['kind']; scan: RawScan }>): BodyTree {
  return buildHierarchy({
    address: '9007199254741999', name: 'Sample',
    bodies: [
      { id: 0, name: 'Sample', kind: 'Star', scan: { StarType: 'G', Radius: 6.9e8 } },
      ...entries.map(entry => ({
        ...entry,
        name: 'Sample ' + entry.id,
        scan: { Parents: [{ Star: 0 }], ...entry.scan }
      }))
    ]
  });
}
function section(tree: BodyTree, id: number, title: string) {
  return buildBodyReport(tree.nodes.get(id)!, tree).sections.find(row => row.title === title);
}

test('star classification uses journal spectral class, not appearance presets', () => {
  const tree = withScans([
    { id: 1, kind: 'Star', scan: { StarType: 'K', Subclass: 7 } },
    { id: 2, kind: 'Star', scan: { StarType: 'N' } },
    { id: 3, kind: 'Star', scan: { StarType: 'DA' } },
    { id: 4, kind: 'Star', scan: { StarType: 'H' } },
    { id: 5, kind: 'Star', scan: { StarType: 'K_OrangeGiant' } },
    { id: 6, kind: 'Star', scan: { StarType: 'WN' } }
  ]);
  assert.equal(bodyClassLabel(tree.nodes.get(0)!, tree.nodes), 'G-Class Star');
  assert.equal(bodyClassLabel(tree.nodes.get(1)!, tree.nodes), 'K-Class Star');
  assert.equal(bodyClassLabel(tree.nodes.get(2)!, tree.nodes), 'Neutron Star');
  assert.equal(bodyClassLabel(tree.nodes.get(3)!, tree.nodes), 'White Dwarf (DA)');
  assert.equal(bodyClassLabel(tree.nodes.get(4)!, tree.nodes), 'Black Hole');
  assert.equal(bodyClassLabel(tree.nodes.get(5)!, tree.nodes), 'K-Class Orange Giant');
  assert.equal(bodyClassLabel(tree.nodes.get(6)!, tree.nodes), 'Wolf-Rayet Star (WN)');
});

test('left-pane labels use planetary chemistry, terraform state and parent ancestry', () => {
  const tree = buildHierarchy(DEMO_SYSTEM);
  const metal = tree.nodes.get(3)!;
  metal.scan.TerraformState = 'Candidate for terraforming';
  assert.equal(bodyClassLabel(metal, tree.nodes), 'Terraformable High Metal Content Planet');
  assert.equal(bodyClassLabel(tree.nodes.get(5)!, tree.nodes), 'Rocky Moon');
  assert.equal(isMoonBody(tree.nodes.get(5)!, tree.nodes), true);
  assert.equal(bodyClassLabel(tree.nodes.get(7)!, tree.nodes), 'Icy Moon');
  assert.equal(isMoonBody(tree.nodes.get(7)!, tree.nodes), true);

  const gas = tree.nodes.get(6)!;
  gas.scan.PlanetClass = 'Sudarsky class IV gas giant';
  assert.equal(bodyClassLabel(gas, tree.nodes), 'Class IV Gas Giant');
  metal.scan.TerraformState = 'Not terraformable';
  assert.equal(bodyClassLabel(metal, tree.nodes), 'High Metal Content Planet');
  assert.equal(terraformingLabel('Candidate for terraforming'), 'Terraformable');
  assert.equal(terraformingLabel('Terraformable'), 'Terraformable');
  assert.equal(terraformingLabel('Terraforming'), 'Terraforming');
  assert.equal(terraformingLabel('Terraformed'), 'Terraformed');
  assert.equal(terraformingLabel('Not terraformable'), null);
  assert.equal(terraformingLabel(null), null);
});

test('partial journal scans never invent missing characteristics', () => {
  const tree = withScans([
    { id: 1, kind: 'Planet', scan: { PlanetClass: 'Rocky ice body',
      SemiMajorAxis: 1e9, Eccentricity: 0.2, OrbitalPeriod: 4500 } }
  ]);
  const row = tree.nodes.get(1)!;
  assert.equal(bodyClassLabel(row, tree.nodes), 'Rocky-Ice Planet');
  const info = buildBodyReport(row, tree);
  assert.equal(info.sections.find(s => s.title === 'ENVIRONMENT & SURFACE'), undefined);
  assert.equal(info.sections.find(s => s.title === 'ATMOSPHERIC COMPOSITION'), undefined);
  const orbital = info.sections.find(s => s.title === 'ORBITAL MECHANICS')!;
  assert.ok(orbital.facts.some(r => r.label === 'Orbital period' && r.value.includes('hours')));
  assert.ok(orbital.facts.some(r => r.label === 'Orbit data' && r.value.includes('unavailable')));
  assert.ok(!info.insights.some(x => x.title.includes('Terraform')));
});

test('physical units and derived quantities are journal-specific and labeled', () => {
  const tree = withScans([
    { id: 1, kind: 'Planet', scan: {
      PlanetClass: 'High metal content body', Radius: 6_371_000,
      MassEM: 1, SurfaceTemperature: 288.15, SurfaceGravity: 9.80665,
      SurfacePressure: 101325, AxialTilt: Math.PI / 2, RotationPeriod: -86400,
      Landable: true, TidalLock: true, TerraformState: 'Terraformable',
      Atmosphere: 'Thin oxygen atmosphere', Volcanism: 'Minor Silicate Vapour Geysers',
      Composition: { Ice: 0.1, Rock: 0.7, Metal: 0.2 },
      Materials: { iron: 20.5, sulphur: 14.2 },
      AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 76 }, { Name: 'Oxygen', Percent: 24 }]
    }}
  ]);
  const physical = section(tree, 1, 'PHYSICAL CHARACTERISTICS')!.facts;
  assert.ok(physical.some(row => row.label === 'Diameter (derived)' && row.value.includes('12,742 km')));
  assert.ok(physical.some(row => row.label === 'Bulk density (derived)' && row.value.includes('kg/m³')));
  assert.ok(physical.some(row => row.label === 'Axial tilt' && row.value.includes('90°')));
  assert.ok(physical.some(row => row.label === 'Surface gravity' && row.value.startsWith('1 g')));
  assert.ok(physical.some(row => row.label === 'Rotation period' && row.value.includes('retrograde')));
  const atmosphere = section(tree, 1, 'ENVIRONMENT & SURFACE')!.facts;
  assert.ok(atmosphere.some(row => row.label === 'Surface pressure' &&
    row.value.includes('1 atm')));
  const solid = section(tree, 1, 'SOLID COMPOSITION')!.facts;
  assert.ok(solid.some(row => row.label === 'Rock' && row.value === '70%'));
  const materials = section(tree, 1, 'SURFACE MATERIALS')!.facts;
  assert.ok(materials.some(row => row.label === 'iron' && row.value === '20.5%'));
  const composition = section(tree, 1, 'ATMOSPHERIC COMPOSITION')!.facts;
  assert.ok(composition.some(row => row.label === 'Nitrogen' && row.value === '76%'));
  const insightTitles = buildBodyReport(tree.nodes.get(1)!, tree).insights.map(v => v.title);
  assert.ok(insightTitles.includes('Terraformable'));
  assert.ok(insightTitles.includes('Tidally locked'));
  assert.ok(insightTitles.includes('Volcanic activity'));
});

test('star mass, age and absolute magnitude are presented from scan fields', () => {
  const tree = withScans([]);
  tree.nodes.get(0)!.scan = {
    StarType: 'G', Radius: 7e8, StellarMass: 1.2,
    Age_MY: 4600, AbsoluteMagnitude: 4.75, Luminosity: 'V', Subclass: 2
  };
  const physical = section(tree, 0, 'PHYSICAL CHARACTERISTICS')!.facts;
  assert.ok(physical.some(row => row.label === 'Stellar age' && row.value === '4.6 billion years'));
  assert.ok(physical.some(row => row.label === 'Luminosity class' && row.value === 'V'));
  assert.ok(physical.some(row => row.label === 'Stellar mass' && row.value === '1.2 solar masses'));
});

test('actual ring bands have distinct radii, widths and composition', () => {
  const tree = buildHierarchy(DEMO_SYSTEM);
  const rings = section(tree, 6, 'RINGS')!.facts;
  assert.ok(rings.some(r => r.value === 'Icy'));
  assert.ok(rings.some(r => r.label === '  Ring width (derived)' && r.value.includes('44,000 km')));
  assert.equal(section(tree, 6, 'ASTEROID BELTS'), undefined);
});

test('journal Rings entries distinguish belts and rings by Name, not RingClass', () => {
  const belt = { Name: 'Test Star A Belt', RingClass: 'eRingClass_Rocky',
    MassMT: 9.188e13, InnerRad: 5.9227e8, OuterRad: 1.8098e9 };
  const ring = { Name: 'Test Star A Ring', RingClass: 'eRingClass_Rocky',
    MassMT: 1.2e9, InnerRad: 7e8, OuterRad: 1e9 };
  assert.equal(classifyOrbitingBand(belt), 'asteroidBelt');
  assert.equal(classifyOrbitingBand(ring), 'ring');
  assert.equal(classifyOrbitingBand({ Name: 'Test Star B BELT' }), 'asteroidBelt');
  assert.equal(classifyOrbitingBand({ Name: 'Test Star C RING ' }), 'ring');
  assert.equal(classifyOrbitingBand({ Name: 'Test Star A Belt Cluster 4' }), 'asteroidBelt');
  assert.equal(classifyOrbitingBand({ RingClass: 'eRingClass_Icy' }), 'unclassified');
  assert.equal(classifyOrbitingBand({ Name: 'Undocumented Structure' }), 'unclassified');

  const tree = withScans([]);
  const star = tree.nodes.get(0)!;
  star.scan.Rings = [belt];
  let report = buildBodyReport(star, tree);
  assert.ok(!report.insights.some(item => item.title === 'Ringed body'));
  assert.ok(report.insights.some(item => item.title === 'Asteroid belts'));
  assert.equal(report.sections.find(item => item.title === 'RINGS'), undefined);
  const belts = report.sections.find(item => item.title === 'ASTEROID BELTS')!.facts;
  assert.ok(belts.some(row => row.label === 'Test Star A Belt' && row.value === 'Rocky'));
  assert.ok(belts.some(row => row.label === '  Belt width (derived)'));

  // Rare genuine ring-bearing stars are not excluded merely because they are stars.
  star.scan.Rings = [belt, ring];
  report = buildBodyReport(star, tree);
  assert.ok(report.insights.some(item => item.title === 'Ringed body' &&
    item.description.includes('1 confirmed ring')));
  assert.ok(report.insights.some(item => item.title === 'Asteroid belts'));
  assert.equal(orbitingBands(star.scan).rings.length, 1);
  assert.equal(orbitingBands(star.scan).asteroidBelts.length, 1);
  assert.equal(report.sections.find(item => item.title === 'RINGS')!.facts[0].label,
    'Test Star A Ring');
  assert.equal(report.sections.find(item => item.title === 'ASTEROID BELTS')!.facts[0].label,
    'Test Star A Belt');
});

test('unknown Rings entries remain visible without an invented ring classification', () => {
  const tree = withScans([{
    id: 1, kind: 'Planet', scan: {
      PlanetClass: 'Icy body',
      Rings: [{ RingClass: 'eRingClass_Icy', InnerRad: 1e7, OuterRad: 2e7 }]
    }
  }]);
  const moon = tree.nodes.get(1)!;
  const report = buildBodyReport(moon, tree);
  assert.equal(orbitingBands(moon.scan).rings.length, 0);
  assert.equal(report.sections.find(item => item.title === 'RINGS'), undefined);
  assert.equal(report.sections.find(item => item.title === 'ASTEROID BELTS'), undefined);
  assert.ok(!report.insights.some(item => item.title === 'Ringed body'));
  assert.ok(report.insights.some(item => item.title === 'Unclassified orbital structures'));
  assert.ok(report.sections.some(item => item.title === 'UNCLASSIFIED ORBITAL STRUCTURES'));
  assert.deepEqual(orbitingBands({ Rings: [null, 'invalid'] }), {
    rings: [], asteroidBelts: [], unclassified: []
  });
});

test('FSS, SAA and organic signals remain distinct and readable', () => {
  const tree = withScans([{
    id: 1, kind: 'Planet', scan: {
      PlanetClass: 'Icy body', FSSSignals: [
        { Type: '$SAA_SignalType_Geological;', Count: 3 }
      ],
      SAAObservations: [
        { BodyName: 'Sample 1', Signals: [
          { Type: '$SAA_SignalType_Biological;', Type_Localised: 'Biological', Count: 2 }
        ], Genuses: [{ Genus: '$Codex_Ent_Bacterial_Genus_Name;', Genus_Localised: 'Bacterium' }] },
        { BodyName: 'Sample 1 A Ring', Signals: [{ Type: 'LowTemperatureDiamond',
          Type_Localised: 'Low Temperature Diamonds', Count: 1 }] }
      ],
      OrganicObservations: [
        { Genus: 'Stratum', Species: 'Tectonicas', ScanType: 'Log',
          Variant_Localised: 'Stratum Tectonicas - Blue' },
        { Genus: 'Stratum', Species: 'Tectonicas', ScanType: 'Analyse',
          Variant_Localised: 'Stratum Tectonicas - Blue' }
      ]
    }
  }]);
  const signals = section(tree, 1, 'SIGNALS & ORGANIC LIFE')!.facts;
  assert.ok(signals.some(r => r.label === 'FSS body signals' && r.value.includes('3 Geological')));
  assert.ok(signals.some(r => r.label === 'Sample 1' && r.value.includes('2 Biological')));
  assert.ok(signals.some(r => r.label === 'Sample 1 A Ring' && r.value.includes('Low Temperature Diamonds')));
  assert.ok(signals.some(r => r.label === '  Reported genera' && r.value === 'Bacterium'));
  assert.equal(signals.filter(r => r.label.startsWith('Organic ')).length, 1);
  assert.ok(signals.some(r => r.label === 'Organic 1' && r.value.includes('Analyse')));
  const titles = buildBodyReport(tree.nodes.get(1)!, tree).insights.map(v => v.title);
  assert.ok(titles.includes('Biological signals'));
  assert.ok(titles.includes('Organic specimens recorded'));
});

test('no volcanism is not misreported as geological activity', () => {
  const tree = withScans([{ id: 1, kind: 'Planet', scan: {
    PlanetClass: 'Rocky body', Volcanism: 'None'
  } }]);
  const insights = buildBodyReport(tree.nodes.get(1)!, tree).insights;
  assert.ok(!insights.some(item => item.title === 'Volcanic activity'));
});

test('system superlatives compare only observed measurements in current system', () => {
  const tree = buildHierarchy(DEMO_SYSTEM);
  const starA = buildBodyReport(tree.nodes.get(1)!, tree);
  const starB = buildBodyReport(tree.nodes.get(2)!, tree);
  assert.ok(starA.insights.some(v => v.title === 'Largest scanned star' &&
    v.provenance === 'System comparison'));
  assert.ok(!starB.insights.some(v => v.title === 'Largest scanned star'));
  const system1 = buildHierarchy({ address: '2', name: 'Blank',
    bodies: [{ id: 0, kind: 'Star', name: 'Blank', scan: { StarType: 'M' } }] });
  const lone = buildBodyReport(system1.nodes.get(0)!, system1);
  assert.ok(!lone.insights.some(v => v.provenance === 'System comparison'));
});

test('belt-cluster Scan records are labeled Asteroid Belt, never unknown planets', () => {
  const tree = buildHierarchy(DEMO_SYSTEM);
  const parentStar = tree.nodes.get(2)!;
  const cluster = tree.nodes.get(12)!;
  assert.equal(cluster.kind, 'Unknown');
  assert.equal(cluster.parentId, 2); // Parents Ring pseudo-ID skips to the real star.
  assert.equal(bodyClassLabel(cluster, tree.nodes), 'Asteroid Belt');
  assert.ok(isAsteroidBeltCluster(cluster));
  assert.equal(beltNameForCluster(cluster.name), 'Asterion Reach B A Belt');
  assert.equal(orbitingBands(parentStar.scan).asteroidBelts.length, 1);
  assert.equal(orbitingBands(parentStar.scan).rings.length, 0);
  const report = buildBodyReport(cluster, tree);
  assert.equal(report.classification, 'Asteroid Belt');
  assert.ok(report.insights.some(insight => insight.title === 'Asteroid belt cluster'));
  assert.ok(!report.insights.some(insight => insight.title === 'Ringed body'));
  const hostReport = buildBodyReport(parentStar, tree);
  assert.ok(hostReport.insights.some(insight => insight.title === 'Asteroid belts'));
  assert.ok(hostReport.sections.find(section => section.title === 'ASTEROID BELTS')?.facts.some(
    row => row.label.includes('placeholder plane') &&
      row.value.includes('Estimated from 2 planet orbits')));
});

test('only explicitly named asteroid belt clusters receive the belt label', () => {
  const examples = [
    { kind: 'Unknown' as const, name: 'Test A Belt Cluster 11', expected: true },
    { kind: 'Unknown' as const, name: 'Test B Ring Cluster 11', expected: false },
    { kind: 'Unknown' as const, name: 'Unclassified Object', expected: false },
    { kind: 'Planet' as const, name: 'Test A Belt Cluster 11', expected: false }
  ];
  for (const value of examples) {
    assert.equal(isAsteroidBeltCluster(value), value.expected);
  }
  assert.equal(beltNameForCluster('Test A Belt Cluster 11'), 'Test A Belt');
  assert.equal(beltNameForCluster('Test B Ring Cluster 11'), null);
  assert.equal(beltNameForCluster('Test A Belt'), null);
});
