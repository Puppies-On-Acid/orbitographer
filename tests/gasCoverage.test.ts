import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PLANET_VARIANT_IDS, classifyAppearance } from '../src/domain/appearance.ts';
import { gasRecipe, bakeGas, legacyGasSpec } from '../src/domain/gasAppearance.ts';
import { GAS_REFERENCE_STUDIES, GAS_STUDIES } from '../src/domain/gasCatalog.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';
import { GAS_REVIEW_CASES, GAS_REVIEW_BODY_IDS, gasReviewSystem } from '../src/domain/gasReviewCatalog.ts';
import { appearanceSeed } from '../src/domain/materialCatalog.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const address = '9007199254741999';
const classes = ['Class I gas giant','Class II gas giant','Class III gas giant','Class IV gas giant',
  'Class V gas giant','Gas giant with ammonia based life','Gas giant with water based life',
  'Water giant with life','Helium gas giant','Helium rich gas giant','Water giant'];
const body = (PlanetClass: string, extras = {}): BodyRecord => ({id:10,name:'Synthetic',kind:'Planet',scan:{PlanetClass,...extras}});

test('approved prototypes remain the neutral point of the refined generator (pre-expansion pixel recipes)', () => {
  const approved = {rose:'bff0e79f203e4322ec2302ae21dab9cf67544d8ba8c9e339c7377024dc102b4f',
    maroon:'a88c63a45364063582af90cd490c82d604df7829c8d28370f458be94c54821e0',
    olive:'d78de5400f2eab92c58040d2c611b51b9c094e8f77f4fab9a001746269d6f976'};
  for (const study of ['rose','maroon','olive'] as const) {
    assert.equal(createHash('sha256').update(bakeGas(legacyGasSpec(study,0),64,32)).digest('hex'), approved[study]);
  }
});

test('gas manifest covers exactly 114 IDs, preserving the reserved GGAv10', () => {
  const expected = PLANET_VARIANT_IDS.filter(id => /^(GG[1-5AWH]|WTG)v/.test(id));
  assert.equal(expected.length, 114);
  assert.deepEqual([...GAS_REFERENCE_STUDIES.keys()].sort(), expected.sort());
  assert.deepEqual([...GAS_REFERENCE_STUDIES].filter(([,v]) => v === null).map(([id]) => id), ['GGAv10']);
  assert.ok([...GAS_REFERENCE_STUDIES.values()].every(value => value === null || GAS_STUDIES.includes(value)));
});

test('journal-driven matrix reaches and renders every one of the 113 active gas IDs', () => {
  const seen = new Set<string>();
  for (const klass of classes) for (let temperature = 0; temperature <= 2200; temperature++) {
    for (const composition of [[], [{Name:'Oxygen',Percent:1},{Name:'Cadmium',Percent:1}]]) {
      const record = body(klass, {SurfaceTemperature:temperature,AtmosphereComposition:composition});
      const appearance = classifyAppearance(record), recipe = gasRecipe(record, appearance, address);
      assert.ok(recipe, `${klass} ${temperature}`);
      assert.equal(appearance.environment?.status, 'journal-rule');
      assert.equal(recipe.reference, appearance.environment?.reference);
      assert.ok(recipe.reference && GAS_REFERENCE_STUDIES.has(recipe.reference));
      assert.notEqual(recipe.reference, 'GGAv10');
      seen.add(recipe.reference!);
    }
  }
  assert.equal(seen.size, 113);
  assert.deepEqual([...GAS_REFERENCE_STUDIES.keys()].filter(id => id !== 'GGAv10' && !seen.has(id)), []);
});

test('all gas classes keep missing temperature/composition unknown while displaying family art', () => {
  for (const klass of classes) {
    const record = body(klass), appearance = classifyAppearance(record);
    const recipe = surfaceRecipe(record, appearance, address).gas;
    assert.ok(recipe);
    assert.equal(recipe.reference, null);
    assert.equal(appearance.environment?.status, 'insufficient-data');
    assert.deepEqual(appearance.environment?.missingFields, ['SurfaceTemperature']);
    assert.equal(appearance.environment?.environment.temperatureK, null);
  }
  for (const klass of ['Water giant with life','Gas giant with water based life','Helium gas giant','Helium rich gas giant']) {
    const record = body(klass, {SurfaceTemperature:klass.startsWith('Helium') ? 100 : 153});
    const appearance = classifyAppearance(record);
    assert.equal(gasRecipe(record, appearance, address)?.reference, null);
    assert.deepEqual(appearance.environment?.missingFields, ['AtmosphereComposition']);
  }
  for (const klass of ['Unknown gas giant','Gas giant with methane based life','Water world','constructor']) {
    const record = body(klass);
    assert.equal(gasRecipe(record, classifyAppearance(record), address), null);
  }
});

test('every family/variation produces unique repeatable maps and native review covers all families', () => {
  const hashes = new Set<string>();
  for (const study of GAS_STUDIES) for (let variant = 0; variant < 3; variant++) {
    const pixels = bakeGas(legacyGasSpec(study, variant), 64, 32);
    assert.deepEqual(pixels, bakeGas(legacyGasSpec(study, variant), 64, 32));
    hashes.add(createHash('sha256').update(pixels).digest('hex'));
  }
  assert.equal(hashes.size, GAS_STUDIES.length * 3);
  const reviewed = new Set<string>();
  GAS_REVIEW_CASES.forEach((_, i) => {
    const system = gasReviewSystem(i, 135, 0), record = system.bodies[1];
    const appearance = classifyAppearance(record);
    const recipe = surfaceRecipe(record, appearance, system.address).gas!;
    reviewed.add(recipe.study);
    assert.deepEqual(recipe, surfaceRecipe(record, appearance, system.address, 'm3-preview').gas);
  });
  // The ultracool cloud studies are brown-dwarf recipes, not gas-giant review cases.
  assert.deepEqual([...reviewed].sort(), [...GAS_STUDIES].filter(study => !study.startsWith('ultracool')).sort());
  assert.equal(new Set(GAS_REVIEW_BODY_IDS.map(id => appearanceSeed(address,id) % 3)).size, 3);
});
