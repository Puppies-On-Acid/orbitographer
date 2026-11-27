import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpretAtmosphere, cloudDisplayRadius } from '../src/domain/atmosphericInterpretation.ts';
import { saturationPressurePa } from '../src/domain/atmosphericCondensation.ts';
import { assessAtmosphere } from '../src/domain/atmosphereOptics.ts';
import { upperAtmosphere } from '../src/domain/atmosphericUpperLayer.ts';

const atmosphere = (gases: Record<string, number>, temperature: number, pressure: number, gravity = 7) => ({
  PlanetClass: 'Rocky body', AtmosphereType: 'WaterRich', SurfaceTemperature: temperature,
  SurfacePressure: pressure, SurfaceGravity: gravity, Radius: 5e6,
  AtmosphereComposition: Object.entries(gases).map(([Name, Percent]) => ({ Name, Percent }))
});

test('saturation functions use Pa and reject out-of-range and supercritical temperatures', () => {
  assert.ok(Math.abs(saturationPressurePa('water', 373.15)! / 101325 - 1) < .002);
  assert.ok(Math.abs(saturationPressurePa('methane', 111.7)! / 101325 - 1) < .01);
  assert.ok(Math.abs(saturationPressurePa('carbondioxide', 194.7)! / 101325 - 1) < .03);
  assert.equal(saturationPressurePa('methane', 191), null);
  assert.equal(saturationPressurePa('water', NaN), null);
  assert.equal(saturationPressurePa('nitrogen', 5), null);
});

test('chemistry preserves exact percentages and is independent of the label and optical normalization', () => {
  const scan = atmosphere({ Silicates: 72.123456, Water: 15.876543, 'Carbon dioxide': 11.654321 }, 3970, 2e9);
  const original = structuredClone(scan);
  const result = interpretAtmosphere(scan);
  assert.equal(result.eligibility, 'outside-model');
  assert.equal(result.haze?.family, 'mineral');
  assert.equal(result.layer, null);
  assert.equal(result.knownPercentages.silicates, 72.123456);
  assert.ok(Math.abs(result.unknownPercent! - .34568) < 1e-9);
  assert.deepEqual(interpretAtmosphere({ ...scan, AtmosphereType: 'MethaneRich' }), result);
  assert.deepEqual(scan, original);
});

test('unidentified metallic vapour cannot qualify for an iron-bearing upper layer', () => {
  const upper = (scan: ReturnType<typeof atmosphere>) =>
    upperAtmosphere(assessAtmosphere(scan)!.optics!, interpretAtmosphere(scan), scan);
  const iron = atmosphere({ Iron: 100 }, 3500, 8e8);
  assert.equal(upper(iron)?.appearance?.family, 'iron-bearing particles');
  for (const name of ['Metals', 'Metallic vapour']) {
    const scan = atmosphere({ [name]: 100 }, 3500, 8e8);
    const science = interpretAtmosphere(scan);
    assert.deepEqual(science.recordedComposition, [{ name, percent: 100 }]);
    assert.equal(science.knownPercentages.iron, undefined);
    assert.equal(science.unknownPercent, 100);
    assert.equal(science.eligibility, 'unresolved');
    const transport = upper(scan)!;
    assert.equal(transport.appearance, null);
    assert.deepEqual(transport.optics.rayleighTau, upper(iron)!.optics.rayleighTau);
  }
});

test('malformed duplicate and over-total compositions cannot supply cloud chemistry', () => {
  const invalid: Record<string, number>[] = [{ Methane: 55, methane: 45 }, { Methane: 100.04 }];
  for (const gases of invalid) {
    const scan = atmosphere(gases, 116, 50_000);
    const result = interpretAtmosphere(scan);
    assert.equal(result.eligibility, 'unresolved');
    assert.equal(result.layer, null);
    assert.deepEqual(result.recordedComposition, scan.AtmosphereComposition.map(({ Name, Percent }) => ({ name: Name, percent: Percent })));
  }
});

test('a minority condensate can win under a cooling profile; gravity changes the physical altitude', () => {
  const scan = atmosphere({ Nitrogen: 91, Methane: 8, Ammonia: .3, Argon: .2 }, 135, 120000);
  const layer = interpretAtmosphere(scan).layer!;
  assert.equal(layer.species, 'methane');
  assert.ok(layer.temperatureK < scan.SurfaceTemperature);
  assert.ok(layer.partialPressurePa < 9600);
  assert.ok(layer.altitudeRangeM[0] <= layer.altitudeM && layer.altitudeRangeM[1] >= layer.altitudeM);
  const twiceGravity = interpretAtmosphere({ ...scan, SurfaceGravity: 14 }).layer!;
  assert.ok(Math.abs(layer.altitudeM / twiceGravity.altitudeM - 2) < 1e-10);
});

test('clear controls and missing data do not acquire label-based clouds', () => {
  for (const scan of [atmosphere({ Helium: 80, Hydrogen: 20 }, 49, 16000), atmosphere({ Nitrogen: 80, Oxygen: 20 }, 230, 100000)]) {
    const result = interpretAtmosphere(scan);
    assert.equal(result.eligibility, 'clear');
    assert.equal(result.layer, null);
    assert.equal(result.haze, null);
  }
  const scan = atmosphere({ Water: 100 }, 320, 1200);
  const absent = { ...scan, AtmosphereComposition: undefined };
  assert.equal(interpretAtmosphere(absent).layer, null);
  assert.ok(assessAtmosphere(absent)?.optics, 'historical illustrative optics retained');
  for (const missing of ['SurfacePressure', 'SurfaceGravity', 'SurfaceTemperature', 'Radius']) {
    assert.equal(interpretAtmosphere({ ...scan, [missing]: null }).eligibility, 'unresolved');
  }
});

test('supersaturated and extreme columns preserve gas depth without invented opaque condensates', () => {
  const ammonia = atmosphere({ Ammonia: 100 }, 270, 5e6);
  assert.deepEqual(interpretAtmosphere(ammonia).surfaceInconsistencies, ['ammonia']);
  assert.equal(interpretAtmosphere(ammonia).layer, null);
  const dense = atmosphere({ 'Carbon dioxide': 100 }, 1200, 33e6, 12.7);
  assert.equal(interpretAtmosphere(dense).eligibility, 'outside-model');
  assert.ok(assessAtmosphere(dense)!.optics!.rayleighTau[1] > 40);
  assert.equal(interpretAtmosphere(atmosphere({ Iron: 100 }, 6500, 1e12)).layer, null);
});

test('cloud display geometry expresses altitude in the atmosphere’s scale heights and rejects invalid layers', () => {
  assert.equal(cloudDisplayRadius(24000, 12000, .007, .12), 1.014);
  assert.equal(cloudDisplayRadius(1200, 600, .007, .12), 1.014);
  assert.equal(cloudDisplayRadius(240000, 12000, .007, .12), null);
  assert.equal(cloudDisplayRadius(2, 0, .007, .12), null);
});
