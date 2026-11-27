import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';
import { assessAtmosphere } from '../src/domain/atmosphereOptics.ts';
import { atmosphericAerosol } from '../src/domain/atmosphericClouds.ts';
import { DENSE_CHORD_MIN_TRANSITION, DENSE_CHORD_TRANSITION_SCALE, integrateSegment, traceRay } from '../src/domain/atmosphereScattering.ts';
import type { StarLight, Vec3 } from '../src/domain/atmosphereScattering.ts';
import type { AtmosphereOptics } from '../src/domain/atmosphereOptics.ts';
import { interpretAtmosphere } from '../src/domain/atmosphericInterpretation.ts';

const address = '18446744073709550123';
const synthetic = (gases: Record<string, number>, temperature: number, pressure: number,
  gravity: number, radius = 6e6) => ({
  PlanetClass: 'High metal content body', AtmosphereType: 'WaterRich', SurfaceTemperature: temperature,
  SurfacePressure: pressure, SurfaceGravity: gravity, Radius: radius,
  AtmosphereComposition: Object.entries(gases).map(([Name, Percent]) => ({ Name, Percent }))
});
const cases = [
  [synthetic({ Water: 100 }, 550, 70_000, 1.7, 1.2e6), 'lofted water droplets'],
  [synthetic({ CarbonDioxide: 98.8, SulphurDioxide: 1 }, 1200, 32e6, 12), 'carbon dioxide and sulfur'],
  [synthetic({ Ammonia: 99.8 }, 272, 5e6, 2.8, 2.4e6), 'ammonia condensate'],
  [synthetic({ SulphurDioxide: 90, Nitrogen: 10 }, 880, 20e6, 8), 'sulfur-rich aerosol'],
  [synthetic({ Silicates: 99.9 }, 4200, 9e9, 22), 'silicate condensate'],
  [synthetic({ Iron: 99, Silicates: 1 }, 5200, 4.2e11, 20), 'iron-bearing particles'],
  [synthetic({ Silicates: 70, Water: 17, CarbonDioxide: 12 }, 3900, 1.9e9, 40), 'mixed mineral and volatile aerosol']
] as const;
const light: StarLight = { towardStar: [.55, 0, Math.sqrt(1 - .55 ** 2)], irradiance: [1, 1, 1] };
const distance = (a: readonly number[], b: readonly number[]) => Math.max(...a.map((v, c) => Math.abs(v - b[c])));

function radial(o: AtmosphereOptics, impact: number, samples: number): Vec3 {
  const toCamera: Vec3 = [0, 0, 1], vacuum: Vec3 = [0, 0, 0];
  const half = Math.sqrt((1 + o.topAltitude) ** 2 - impact ** 2);
  const hit = impact < 1 ? Math.sqrt(1 - impact ** 2) : 0;
  const front = integrateSegment(o, [impact, 0, hit], toCamera, half - hit, toCamera, vacuum, [light], samples);
  if (impact < 1) return front;
  const back = integrateSegment(o, [impact, 0, 0], [0, 0, -1], half, toCamera, vacuum, [light], samples);
  return [front[0] + back[0], front[1] + back[1], front[2] + back[2]];
}

test('extreme RGB quadrature converges and the two sides of the ground silhouette meet', () => {
  const base = assessAtmosphere(cases[5][0])!.optics!;
  const dense: AtmosphereOptics = { ...base, transport: 'dense' };
  let oldError = 0, denseError = 0;
  for (let i = 0; i < 120; i++) {
    const b = .94 + (base.topAltitude + .059) * i / 120;
    const reference = radial(base, b, 512);
    oldError = Math.max(oldError, distance(radial(base, b, 12), reference));
    denseError = Math.max(denseError, distance(radial(dense, b, 12), reference));
  }
  assert.ok(oldError > .16 && denseError < .045, JSON.stringify({ oldError, denseError }));
  assert.ok(distance(radial(dense, .999999, 12), radial(dense, 1.000001, 12)) < .0001);
  assert.ok(distance(radial(base, .999999, 12), radial(base, 1.000001, 12)) > .001);
});

test('upper scenarios use distinct recorded precursors and preserve molecular transport', () => {
  for (const [body, family] of cases) {
    const saved = structuredClone(body);
    const before = assessAtmosphere(body)!.optics!;
    const science = interpretAtmosphere(body);
    assert.equal(science.layer, null);
    const refined = atmosphericAerosol(before, science, address, 7, body);
    assert.equal(refined.aerosol?.family, family);
    assert.equal(refined.optics!.rayleighTau, before.rayleighTau);
    assert.equal(refined.optics!.absorptionTau, before.absorptionTau);
    assert.ok(refined.aerosol!.explanation?.length);
    assert.ok(refined.optics!.hazeTau[1] <= 24);
    assert.deepEqual(body, saved);
  }
  const dry = synthetic({ CarbonDioxide: 100 }, 1100, 35e6, 12);
  const treatment = atmosphericAerosol(assessAtmosphere(dry)!.optics!, interpretAtmosphere(dry), address, 7, dry);
  assert.equal(treatment.optics?.transport, 'dense');
  assert.equal(treatment.aerosol, null, 'CO₂ alone supplies no modeled aerosol precursor in this high-temperature column');
});

test('extreme outer boundary is optically thin and the ground stays dark without light', () => {
  const body = synthetic({ Iron: 100 }, 5400, 1e18, 24, 8e7);
  const base = assessAtmosphere(body)!.optics!;
  const { optics } = atmosphericAerosol(base, interpretAtmosphere(body), address, 7, body);
  assert.ok(optics && optics.topAltitude <= .4);
  for (const [tau, h] of [[Math.max(...optics.rayleighTau), optics.displayScaleHeight],
    [Math.max(...optics.hazeTau), optics.hazeScaleHeight]]) {
    const z = optics.topAltitude;
    const tangent = tau * Math.sqrt(2 * Math.PI * (1 + z) / h) * Math.exp(-z / h);
    assert.ok(tangent <= .001001, 'optically thin even at the capped geometric boundary');
  }
  const ray = traceRay(optics, [0, 0, 4], [0, 0, -1], []);
  assert.ok(ray.hitSurface);
  assert.deepEqual(ray.inscatter, [0, 0, 0]);
  assert.ok(ray.transmittance.every(t => t < 1e-20 && Number.isFinite(t)));
  const lit = traceRay(optics, [0, 0, 4], [0, 0, -1], [light]);
  assert.ok(lit.inscatter.every(v => Number.isFinite(v) && v >= 0 && v <= 1 / Math.PI));
});

test('the upper-source projection has no grazing-angle derivative jump', () => {
  const width = Math.max(DENSE_CHORD_MIN_TRANSITION, DENSE_CHORD_TRANSITION_SCALE * .015);
  const front = (d: number) => Math.sqrt(.5 * (d + Math.hypot(d, width)));
  const step = 1e-6;
  const left = (front(0) - front(-step)) / step;
  const right = (front(step) - front(0)) / step;
  assert.ok(Math.abs(left - right) < 1e-4);
});

test('the accepted composed classes keep their original atmosphere and cloud paths', () => {
  for (const PlanetClass of ['Earthlike body', 'Water world', 'Ammonia world']) {
    const scan = { ...cases[1][0], PlanetClass };
    const body = { id: 7, name: 'Synthetic legacy control', kind: 'Planet' as const, scan };
    const result = surfaceRecipe(body, classifyAppearance(body), address, 'm3-preview');
    assert.equal(result.terrestrial?.mode, 'compose');
    assert.equal(result.aerosol, null);
    assert.deepEqual(result.atmosphere?.optics, assessAtmosphere(scan)?.optics);
    assert.notEqual(result.cloudDeck?.bake.kind, 'chemistry');
  }
});

test('clear and thin controls keep their existing paths', () => {
  const clear = synthetic({ Helium: 80, Hydrogen: 19, Neon: 1 }, 48, 20_000, 24);
  const thin = synthetic({ CarbonDioxide: 100 }, 181, 3200, 1.3, 1.2e6);
  const sulfur = synthetic({ SulphurDioxide: 100 }, 611, 590_000, 9.9);
  for (const body of [clear, thin, sulfur]) {
    const before = assessAtmosphere(body)!.optics!;
    const science = interpretAtmosphere(body);
    const result = atmosphericAerosol(before, science, address, 7, body);
    assert.equal(result.optics?.transport, undefined);
    assert.equal(result.optics?.rayleighTau, before.rayleighTau);
    assert.equal(result.aerosol?.explanation, undefined);
  }
});
