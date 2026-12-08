import test from 'node:test';
import assert from 'node:assert/strict';
import { gasGiantModel, GAS_CLASS_PHYSICS } from '../src/domain/gasGiantPhysics.ts';
import {
  CONDENSATES, GAS_DECK_MODEL_VERSION, TROPOPAUSE_BAR, coldTrappedAbsorbers, gasDeckModel, profileTemperature, saturated
} from '../src/domain/gasAtmosphereLayers.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { gasRecipe } from '../src/domain/gasAppearance.ts';
import type { RawScan } from '../src/domain/types.ts';

const model = (scan: RawScan) => {
  const m = gasGiantModel({ event: 'Scan', MassEM: 300, Radius: 7e7, ...scan })!;
  return gasDeckModel(m.facts, GAS_CLASS_PHYSICS[m.facts.kind].deckBar);
};

test('literature condensation fits reproduce their published 1-bar checks', () => {
  // Morley et al. 2012 quote ~1000 K (Na2S), ~800 K (KCl, ZnS), ~1340 K (MnS), ~1520 K (Cr);
  // Lodders & Fegley 2024 (Table 2) tabulate NH4SH at 203 K (1 bar) and 222 K (10 bar).
  const t1 = (species: keyof typeof CONDENSATES) => {
    const rule = CONDENSATES[species].rule;
    assert.equal(rule.kind, 'fit');
    return rule.kind === 'fit' ? 1e4 / rule.a : NaN;
  };
  assert.ok(Math.abs(t1('Na2S') - 1000) < 10);
  assert.ok(Math.abs(t1('KCl') - 800) < 10);
  assert.ok(Math.abs(t1('ZnS') - 800) < 10);
  assert.ok(Math.abs(t1('MnS') - 1340) < 10);
  assert.ok(Math.abs(t1('Cr') - 1520) < 10);
  assert.ok(Math.abs(t1('NH4SH') - 203) < 2, 'NH4SH fit gives the tabulated 203 K at 1 bar');
  assert.ok(saturated('H2O', 1, 250, 1e-3) && !saturated('H2O', 1, 300, 1e-3));
});

test('candidate decks follow Sudarsky-like ordering and stay labelled as candidates', () => {
  assert.equal(GAS_DECK_MODEL_VERSION, 'gas-decks-2');
  const cold = model({ PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 141 })!;
  assert.deepEqual(cold.decks.slice(0, 3).map(d => d.species), ['NH3', 'NH4SH', 'H2O']);
  assert.equal(cold.reflectingSource, 'deck');
  const hot = model({ PlanetClass: 'Sudarsky class V gas giant', SurfaceTemperature: 1600 })!;
  assert.ok(hot.decks.some(d => d.species === 'MgSiO3' && d.basePressureBar < 3), 'high silicate clouds in class V');
  assert.ok(!hot.decks.some(d => d.species === 'NH3' || d.species === 'H2O'));
  const warm = model({ PlanetClass: 'Sudarsky class III gas giant', SurfaceTemperature: 500 })!;
  assert.ok(!warm.decks.some(d => d.species === 'NH3' || d.species === 'H2O'), 'class III has no volatile clouds');
  for (const deck of [...cold.decks, ...hot.decks]) assert.ok(deck.basePressureBar > 0 && deck.tau550 >= 0);
  assert.ok(cold.notes[0].startsWith('Assumed profile'), 'profile disclosed as an assumption');
});

test('water/helium variants keep distinct proxies; life classes use abiotic physics only', () => {
  const water = model({ PlanetClass: 'Water giant', SurfaceTemperature: 250 })!;
  assert.equal(water.decks[0].species, 'H2O');
  assert.equal(water.decks[0].abundanceSource, 'class proxy');
  const helium = model({ PlanetClass: 'Helium gas giant', SurfaceTemperature: 200 })!;
  assert.ok(helium.kappa > model({ PlanetClass: 'Sudarsky class II gas giant', SurfaceTemperature: 200 })!.kappa, 'monatomic-rich column');
  const life = model({ PlanetClass: 'Gas giant with water based life', SurfaceTemperature: 200 })!;
  const abiotic = model({ PlanetClass: 'Sudarsky class II gas giant', SurfaceTemperature: 200 })!;
  assert.deepEqual(life.decks.map(d => d.species), abiotic.decks.map(d => d.species));
  const recorded = model({ PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 141,
    AtmosphereComposition: [{ Name: 'Hydrogen', Percent: 73 }, { Name: 'Helium', Percent: 26 }, { Name: 'Ammonia', Percent: 1 }] })!;
  assert.equal(recorded.decks.find(d => d.species === 'NH3')?.abundanceSource, 'recorded');
});

test('no temperature: no profile; zero recorded SurfacePressure does not remove the atmosphere; no gravity: no optical depth', () => {
  assert.equal(model({ PlanetClass: 'Sudarsky class I gas giant' }), null);
  const zeroPressure = model({ PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 141, SurfacePressure: 0 })!;
  assert.ok(zeroPressure.decks.length > 0);
  const m = gasGiantModel({ event: 'Scan', PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 141 })!;
  const noGravity = gasDeckModel(m.facts, 0.7)!;
  assert.ok(noGravity.decks.every(d => d.tau550 === 0));
  assert.equal(noGravity.reflectingSource, 'class analogue');
  assert.equal(profileTemperature(150, 0.3, 0.01), profileTemperature(150, 0.3, 0.1), 'isothermal above the tropopause');
});

test('R3 regressions: decks found from the tropopause, supercritical vapour never condenses, bulk vapour capped, cold trap applied', () => {
  // gas-decks-1 tested saturation at 1e-4 bar and dropped this water deck.
  const warm = model({ PlanetClass: 'Sudarsky class III gas giant', SurfaceTemperature: 300 })!;
  const upper = profileTemperature(300, warm.kappa, TROPOPAUSE_BAR);
  assert.equal(saturated('H2O', 1e-4, upper, 1e-3), false, 'unsaturated at the old test level');
  assert.equal(saturated('H2O', TROPOPAUSE_BAR, upper, 1e-3), true, 'saturated at the tropopause');
  assert.ok(warm.decks.some(d => d.species === 'H2O'));
  assert.equal(saturated('H2O', 300, 700, 1), false, 'above the critical point (647.1 K) no water condenses');
  assert.equal(saturated('NH3', 300, 410, 1), false);
  assert.equal(saturated('CH4', 300, 195, 1), false);
  const water = model({ PlanetClass: 'Water giant', SurfaceTemperature: 250 })!;
  assert.ok(water.notes.some(n => n.includes('bulk constituent')), 'bulk water disclosed and capped');
  const cold = model({ PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 141 })!;
  const trapped = coldTrappedAbsorbers(cold, { temperatureK: 141 });
  assert.ok(trapped.water !== undefined && trapped.water < 1e-6, 'water above its deep deck is cold-trapped');
});

test('the drawn optics and the inspector notes use the same deck reflecting level', () => {
  const b = { id: 7, name: 'Test 7', kind: 'Planet' as const, scan: { event: 'Scan', BodyID: 7, PlanetClass: 'Sudarsky class I gas giant',
    SurfaceTemperature: 141, MassEM: 300, Radius: 7e7 } };
  const recipe = gasRecipe(b, classifyAppearance(b), '10477373803')!;
  assert.equal(recipe.decks?.reflectingSource, 'deck');
  const level = Number(recipe.decks!.reflectingLevelBar.toPrecision(3));
  assert.ok(recipe.model.notes.illustrative.some(n => n.startsWith('Reflecting level ' + level + ' bar from the candidate deck model')));
});

test('R6 A2: deep out-of-range water is still cold-trapped; the trap is taken at the tropopause, never above it', () => {
  const cold = model({ PlanetClass: 'Sudarsky class I gas giant', SurfaceTemperature: 40 })!;
  assert.ok(cold.outOfRange.includes('H2O'), 'water base deeper than modelled');
  assert.ok(coldTrappedAbsorbers(cold, { temperatureK: 40 }).water !== undefined, 'still cold-trapped');
  const high = { ...model({ PlanetClass: 'Sudarsky class II gas giant', SurfaceTemperature: 230 })!, reflectingLevelBar: 0.05 };
  const atTropopause = { ...high, reflectingLevelBar: TROPOPAUSE_BAR };
  assert.equal(coldTrappedAbsorbers(high, { temperatureK: 230 }).water, coldTrappedAbsorbers(atTropopause, { temperatureK: 230 }).water);
});
