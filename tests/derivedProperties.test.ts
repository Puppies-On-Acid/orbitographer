import test from 'node:test';
import assert from 'node:assert/strict';
import {
  angularDiameter, atmosphereQuantities, breakupPeriod, compactness, equilibriumTemperature, escapeVelocity, gravitationalRedshift,
  impliedAlbedo, jeansBand, jeansParameter, keplerSpeedAt, lightAndTemperature, orbitalSpeedNow, orbitMeanStarlight, sig, skyFromBody,
  solarDay, starlightNow, staticDerived, surfaceGravity, tidalAcceleration, tidalQuantities
} from '../src/domain/derivedProperties.ts';
import type { DerivedQuantity, FluxEstimate } from '../src/domain/derivedProperties.ts';
import {
  ASTRONOMICAL_UNIT, EARTH_MASS_KG, GM_EARTH, GM_SUN, MOON_TIDE_ON_EARTH, REFERENCE, SOLAR_RADIUS, SPEED_OF_LIGHT, STEFAN_BOLTZMANN
} from '../src/domain/physicalConstants.ts';
import { EARTH_FLUX_WM2 } from '../src/domain/habitableZones.ts';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import type { BodyRecord, RawScan } from '../src/domain/types.ts';

const STAMP = '3310-06-01T00:00:00Z';
const T0 = Date.parse(STAMP);
const YEAR = 365.256363 * 86400;
const SIDEREAL_DAY = 86164.0905;

/** A Sol-like system from nominal values (benchmarks, not journal data). */
function sol(overrides: Partial<Record<number, RawScan>> = {}) {
  const bodies: BodyRecord[] = [
    { id: 0, name: 'Sol', kind: 'Star', scan: { StarType: 'G', Radius: SOLAR_RADIUS, SurfaceTemperature: 5772, StellarMass: 1, RotationPeriod: 25.38 * 86400 } },
    { id: 1, name: 'Earth', kind: 'Planet', scan: {
      Parents: [{ Star: 0 }], PlanetClass: 'Earthlike body', Radius: 6_371_000, MassEM: 1, SurfaceGravity: 9.80665, SurfaceTemperature: 288,
      SurfacePressure: 101325, Atmosphere: 'Thin nitrogen atmosphere', AtmosphereType: 'EarthLike',
      AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 78 }, { Name: 'Oxygen', Percent: 21 }, { Name: 'Argon', Percent: 1 }],
      SemiMajorAxis: ASTRONOMICAL_UNIT, Eccentricity: 0.0167, OrbitalInclination: 0, Periapsis: 102.9, AscendingNode: 0,
      OrbitalPeriod: YEAR, MeanAnomaly: 0, RotationPeriod: SIDEREAL_DAY, AxialTilt: 0.4091, timestamp: STAMP } },
    { id: 2, name: 'Moon', kind: 'Planet', scan: {
      Parents: [{ Planet: 1 }, { Star: 0 }], PlanetClass: 'Rocky body', Radius: 1_737_400, MassEM: 0.0123, SurfaceGravity: 1.62,
      SurfaceTemperature: 250, SurfacePressure: 0, Atmosphere: '',
      SemiMajorAxis: 384_400_000, Eccentricity: 0.0549, OrbitalInclination: 5.145, Periapsis: 0, AscendingNode: 0,
      OrbitalPeriod: 27.321661 * 86400, MeanAnomaly: 90, RotationPeriod: 27.321661 * 86400, TidalLock: true, timestamp: STAMP } }
  ];
  for (const body of bodies) if (overrides[body.id]) body.scan = { ...body.scan, ...overrides[body.id] };
  return buildHierarchy({ address: '10477373803', name: 'Sol', bodies });
}
const find = (rows: DerivedQuantity[], id: string) => rows.find(r => r.id === id);
const close = (actual: number, expected: number, relative: number, label: string) =>
  assert.ok(Math.abs(actual - expected) <= relative * Math.abs(expected), label + ': ' + actual + ' vs ' + expected);

test('formula benchmarks (Sol, nominal values)', () => {
  const earthKg = EARTH_MASS_KG;
  close(earthKg / (4 / 3 * Math.PI * 6_371_000 ** 3), 5513, 0.001, 'Earth density');
  close(escapeVelocity(GM_EARTH, 6_371_000), 11_186, 0.001, 'Earth escape velocity');
  close(keplerSpeedAt(ASTRONOMICAL_UNIT, YEAR, ASTRONOMICAL_UNIT), 29_785, 0.001, 'Earth mean orbital speed (circular)');
  close(breakupPeriod(GM_EARTH, 6_371_000) / 3600, 1.406, 0.001, 'Earth breakup period');
  close(tidalAcceleration(REFERENCE.moonGm, 6_371_000, 384_400_000), 1.10e-6, 0.01, 'Moon tide on Earth');
  close(MOON_TIDE_ON_EARTH, 1.10e-6, 0.01, 'Moon tide constant');
  close(tidalAcceleration(GM_SUN, 6_371_000, ASTRONOMICAL_UNIT), 5.05e-7, 0.01, 'Solar tide on Earth');
  close(angularDiameter(SOLAR_RADIUS, ASTRONOMICAL_UNIT) * 180 / Math.PI, 0.5329, 0.001, 'Sun from Earth');
  close(REFERENCE.sunFromEarthDeg, 0.5329, 0.001, 'Sun from Earth constant');
  close(surfaceGravity(GM_SUN, SOLAR_RADIUS), 274.2, 0.001, 'Sun surface gravity');
  close(escapeVelocity(GM_SUN, SOLAR_RADIUS), 617_700, 0.001, 'Sun escape velocity');
  close(equilibriumTemperature(EARTH_FLUX_WM2, 0, 4), 278.3, 0.002, 'Earth T_eq (A = 0, f = 4)');
  close(REFERENCE.earthColumnKgM2, 10_332, 0.001, 'Earth column mass');
  // White dwarf (Sirius B-like inputs): z from the formula, about 75 km/s.
  const u = compactness(1.018 * GM_SUN, 0.00864 * SOLAR_RADIUS);
  close(gravitationalRedshift(u) * SPEED_OF_LIGHT / 1000, 75.0, 0.005, 'white-dwarf redshift');
  // Jeans: N2 on Earth at 288 K is held; the screen is optimistic by design.
  const lambda = jeansParameter(GM_EARTH, 28.014, 288, 6_371_000);
  close(lambda, 732, 0.005, 'N2 Jeans parameter');
  assert.equal(jeansBand(lambda), 'held for billions of years');
  assert.equal(jeansBand(10), 'slow thermal escape');
  assert.equal(jeansBand(2), 'rapid (hydrodynamic) escape');
  // Implied albedo round trip.
  const t = equilibriumTemperature(1000, 0.3, 4);
  close(impliedAlbedo(1000, t, 4), 0.3, 1e-9, 'implied albedo round trip');
});

test('significant figures and scientific notation', () => {
  assert.equal(sig(5513.4), '5,513');
  assert.equal(sig(1.0998e-6, 2), '1.1×10⁻⁶');
  assert.equal(sig(1.9e9), '1.9×10⁹');
  assert.equal(sig(0.0123, 3), '0.0123');
  assert.equal(sig(Number.NaN), '—');
});

test('static rows: Earth density, escape velocity, spin and orbit speeds; units appended', () => {
  const tree = sol();
  const earth = staticDerived(tree.nodes.get(1)!);
  assert.equal(find(earth.physical, 'density')!.display, '5,513 kg/m³');
  assert.equal(find(earth.physical, 'escape-velocity')!.display, '11.19 km/s');
  assert.equal(find(earth.physical, 'gravity-check'), undefined, 'consistent recorded gravity shows no check row');
  assert.equal(find(earth.physical, 'surface-gravity'), undefined, 'planets keep the recorded SurfaceGravity row');
  assert.match(find(earth.spin, 'equatorial-speed')!.display, /^464\.6 m\/s$/);
  assert.match(find(earth.spin, 'breakup')!.display, /^1\.41 hours · spin at 5\.87\d? % of breakup rate$/);
  assert.match(find(earth.spin, 'breakup')!.note!, /0\.345 %/);
  assert.equal(find(earth.orbit, 'orbit-speed-mean')!.display, '29.78 km/s');
  assert.ok(find(earth.orbit, 'orbit-speed-periapsis')!.valueSi! > find(earth.orbit, 'orbit-speed-apoapsis')!.valueSi!);
  assert.equal(earth.radiusUnits, '0.9989 R⊕');
  assert.equal(earth.massUnits, null, 'Jupiter masses only for gas giants');
  const sun = staticDerived(tree.nodes.get(0)!);
  assert.match(find(sun.physical, 'surface-gravity')!.display, /^274\.2 m\/s² \(27\.96 g\) · log g 4\.438$/);
  assert.equal(find(sun.physical, 'escape-velocity')!.display, '617.7 km/s');
  assert.equal(sun.radiusUnits, '1 R☉');
  assert.equal(find(sun.physical, 'redshift'), undefined, 'redshift only for white dwarfs and neutron stars');
  assert.deepEqual(sun.orbit, [], 'no orbit rows without any orbit field');
});

test('gas giants get Jupiter units; a gravity disagreement shows a check row', () => {
  const tree = buildHierarchy({ address: '1', name: 'G', bodies: [
    { id: 0, name: 'Star', kind: 'Star', scan: { StarType: 'G', Radius: SOLAR_RADIUS, SurfaceTemperature: 5772, StellarMass: 1 } },
    { id: 1, name: 'Giant', kind: 'Planet', scan: { Parents: [{ Star: 0 }], PlanetClass: 'Sudarsky class I gas giant', Radius: 71_492_000, MassEM: 317.83, SurfaceGravity: 30 } }
  ] });
  const giant = staticDerived(tree.nodes.get(1)!);
  assert.equal(giant.radiusUnits, '1 R_J');
  assert.equal(giant.massUnits, '1 M_J');
  const check = find(giant.physical, 'gravity-check')!;
  assert.match(check.display, /^GM\/R² gives 24\.79 m\/s², -17 % from the recorded value$/);
});

test('compact stars: redshift, the Buchdahl note and u >= 1 refused', () => {
  const tree = buildHierarchy({ address: '2', name: 'C', bodies: [
    { id: 0, name: 'WD', kind: 'Star', scan: { StarType: 'DA', Radius: 0.00864 * SOLAR_RADIUS, StellarMass: 1.018, SurfaceTemperature: 25000 } },
    { id: 1, name: 'NS', kind: 'Star', scan: { StarType: 'N', Radius: 12_000, StellarMass: 1.4, RotationPeriod: 0.0015, Parents: [{ Star: 0 }] } },
    { id: 2, name: 'Tight', kind: 'Star', scan: { StarType: 'N', Radius: 7_620, StellarMass: 2.35, Parents: [{ Star: 0 }] } },
    { id: 3, name: 'Impossible', kind: 'Star', scan: { StarType: 'N', Radius: 720, StellarMass: 13.65, Parents: [{ Star: 0 }] } },
    { id: 4, name: 'Hole', kind: 'Star', scan: { StarType: 'H', Radius: 30_000, StellarMass: 10, Parents: [{ Star: 0 }] } }
  ] });
  const wd = find(staticDerived(tree.nodes.get(0)!).physical, 'redshift')!;
  assert.match(wd.display, /^z = 2\.50\d×10⁻⁴ \(75(\.0\d?)? km\/s\)$/);
  const ns = staticDerived(tree.nodes.get(1)!);
  assert.ok(find(ns.physical, 'redshift')!.valueSi! > 0.1);
  assert.match(find(ns.physical, 'escape-velocity')!.display, /\(0\.\d+ c\)$/);
  assert.match(find(ns.spin, 'breakup')!.applicability, /relativistic limit differs/);
  const tight = find(staticDerived(tree.nodes.get(2)!).physical, 'redshift')!;
  assert.match(tight.note!, /Buchdahl/);
  const impossible = find(staticDerived(tree.nodes.get(3)!).physical, 'redshift')!;
  assert.equal(impossible.valueSi, null);
  assert.match(impossible.unavailableReason!, /inside the Schwarzschild radius/);
  const hole = staticDerived(tree.nodes.get(4)!);
  assert.deepEqual([hole.physical, hole.spin], [[], []], 'no surface quantities for a black hole');
});

test('missing and invalid inputs name the missing field and never invent a value', () => {
  const tree = buildHierarchy({ address: '3', name: 'M', bodies: [
    { id: 0, name: 'Star', kind: 'Star', scan: { StarType: 'K' } },
    { id: 1, name: 'Bare', kind: 'Planet', scan: { Parents: [{ Star: 0 }], Radius: 0, RotationPeriod: 0, SemiMajorAxis: 1e10, Eccentricity: 1.2 } },
    { id: 2, name: 'NoRadius', kind: 'Planet', scan: { Parents: [{ Star: 0 }], MassEM: 1, OrbitalPeriod: 1e7, Eccentricity: 0.1, SemiMajorAxis: Number.NaN } }
  ] });
  const bare = staticDerived(tree.nodes.get(1)!);
  for (const row of [...bare.physical, ...bare.spin, ...bare.orbit]) {
    assert.equal(row.valueSi, null, row.id);
    assert.ok(row.unavailableReason && row.display === 'not calculated', row.id);
  }
  assert.equal(find(bare.physical, 'density')!.unavailableReason, 'MassEM and Radius not recorded');
  assert.equal(find(bare.orbit, 'orbit-speed-mean')!.unavailableReason, 'OrbitalPeriod not recorded');
  const noRadius = staticDerived(tree.nodes.get(2)!);
  assert.equal(find(noRadius.physical, 'escape-velocity')!.unavailableReason, 'Radius not recorded');
  assert.equal(find(noRadius.orbit, 'orbit-speed-mean')!.unavailableReason, 'SemiMajorAxis not recorded');
  assert.equal(noRadius.radiusUnits, null);
  const star = staticDerived(tree.nodes.get(0)!);
  assert.equal(find(star.physical, 'surface-gravity')!.unavailableReason, 'StellarMass and Radius not recorded');
});

test('starlight, orbit average, equilibrium temperature and implied albedo', () => {
  const tree = sol();
  const now = starlightNow(tree, 1, T0);
  assert.equal(now.bound, 'exact');
  close(now.valueWm2!, EARTH_FLUX_WM2, 0.04, 'Earth starlight now (eccentric orbit)');
  const mean = orbitMeanStarlight(tree, 1, T0);
  assert.equal(mean.bound, 'exact');
  close(mean.valueWm2!, EARTH_FLUX_WM2 / Math.sqrt(1 - 0.0167 ** 2), 1e-9, 'single-star analytic mean');
  const rows = lightAndTemperature(tree.nodes.get(1)!, now, mean);
  assert.match(find(rows, 'equilibrium-temperature')!.display, /^≈ 278 – 331 K$/);
  assert.match(find(rows, 'temperature-gap')!.display, /^≈ \+9\.\d+ K$/);
  assert.equal(find(rows, 'implied-albedo'), undefined, 'Earth has an atmosphere: no implied albedo');
  // The Moon: the sampled mean over the Earth's year (both phases recorded), airless.
  const moonMean = orbitMeanStarlight(tree, 2, T0);
  assert.equal(moonMean.bound, 'exact');
  assert.match(moonMean.method, /^mean of 240 samples/);
  close(moonMean.valueWm2!, EARTH_FLUX_WM2, 0.01, 'Moon orbit-average starlight');
  const moon = lightAndTemperature(tree.nodes.get(2)!, starlightNow(tree, 2, T0), moonMean);
  const albedo = find(moon, 'implied-albedo')!;
  assert.ok(albedo.valueSi! > 0 && albedo.valueSi! < 1);
  assert.equal(albedo.note, 'Starlight alone can explain the recorded temperature.');
  // A lower-bound starlight never yields an implied albedo, and marks T_eq as a lower bound.
  const lower: FluxEstimate = { ...moonMean, bound: 'lower', reason: 'x' };
  const lowerRows = lightAndTemperature(tree.nodes.get(2)!, starlightNow(tree, 2, T0), lower);
  assert.match(find(lowerRows, 'equilibrium-temperature')!.display, /^≥ /);
  assert.match(find(lowerRows, 'implied-albedo')!.unavailableReason!, /lower bound/);
  // Hot airless body: warmer than starlight can make it.
  const hot = lightAndTemperature({ ...tree.nodes.get(2)!, scan: { ...tree.nodes.get(2)!.scan, SurfaceTemperature: 600 } }, now, mean);
  assert.match(find(hot, 'implied-albedo')!.note!, /more heat than starlight/);
  assert.deepEqual(lightAndTemperature(tree.nodes.get(0)!, now, mean), [], 'stars get no planet light rows');
});

test('starlight is unknown without stellar radius and temperature; a second unrecorded star makes a lower bound', () => {
  const unknownStar = sol({ 0: { Radius: null as unknown as number } });
  const now = starlightNow(unknownStar, 1, T0);
  assert.equal(now.valueWm2, null);
  const rows = lightAndTemperature(unknownStar.nodes.get(1)!, now, orbitMeanStarlight(unknownStar, 1, T0));
  assert.ok(find(rows, 'starlight-now')!.unavailableReason);
  assert.ok(find(rows, 'starlight-mean')!.unavailableReason);
  const twoStars = buildHierarchy({ address: '4', name: 'Two', bodies: [
    { id: 0, name: 'A', kind: 'Star', scan: { StarType: 'G', Radius: SOLAR_RADIUS, SurfaceTemperature: 5772, StellarMass: 1 } },
    { id: 5, name: 'B', kind: 'Star', scan: { StarType: 'M' } },
    { id: 1, name: 'P', kind: 'Planet', scan: { Parents: [{ Star: 0 }], SemiMajorAxis: ASTRONOMICAL_UNIT, Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0 } }
  ] });
  const mean = orbitMeanStarlight(twoStars, 1, T0);
  assert.equal(mean.bound, 'lower');
  assert.match(mean.method, /parent star A only/);
});

test('atmosphere: molecular mass, scale height, column, total mass and gas retention', () => {
  const tree = sol();
  const rows = atmosphereQuantities(tree.nodes.get(1)!);
  close(find(rows, 'molar-mass')!.valueSi!, 28.97, 0.001, 'mean molecular mass');
  close(find(rows, 'scale-height')!.valueSi!, 8429, 0.002, 'scale height');
  assert.equal(find(rows, 'scale-height')!.display, '≈ 8.43 km');
  close(find(rows, 'column-mass')!.valueSi!, 10_332, 0.001, 'column mass');
  assert.match(find(rows, 'column-mass')!.display, /\(1 × Earth\)$/);
  assert.match(find(rows, 'atmosphere-mass')!.display, /^5\.27×10¹⁸ kg \(1 × Earth\)$/);
  assert.match(find(rows, 'jeans:nitrogen')!.display, /^λ ≈ 732 · held for billions of years$/);
  assert.match(find(rows, 'jeans:nitrogen')!.applicability, /optimistic/);
  assert.deepEqual(atmosphereQuantities(tree.nodes.get(2)!), [], 'airless: no atmosphere rows');
  // Unrecognised composition: no molecular mass or scale height, but the column mass stays.
  const odd = atmosphereQuantities({ ...tree.nodes.get(1)!, scan: { ...tree.nodes.get(1)!.scan, AtmosphereComposition: [{ Name: 'Unobtainium', Percent: 80 }, { Name: 'Nitrogen', Percent: 20 }] } });
  assert.match(find(odd, 'molar-mass')!.unavailableReason!, /less than 90 %/);
  assert.ok(find(odd, 'scale-height')!.unavailableReason);
  assert.ok(find(odd, 'column-mass')!.valueSi! > 0);
});

test('tides from the host now and at the orbit extremes, plus the strongest other source', () => {
  const tree = sol();
  const positions = positionsAt(tree, T0, 'linear', 1);
  const earth = tidalQuantities(tree, 1, positions);
  const host = find(earth, 'tide-host')!;
  assert.equal(host.label, 'From Sol now');
  close(host.valueSi!, tidalAcceleration(GM_SUN, 6_371_000, ASTRONOMICAL_UNIT * (1 - 0.0167)), 1e-9, 'solar tide now (perihelion)');
  assert.ok(find(earth, 'tide-host-extremes'));
  const moonOnEarth = find(earth, 'tide:2')!;
  close(moonOnEarth.valueSi!, MOON_TIDE_ON_EARTH, 0.08, 'lunar tide on Earth (phase-dependent distance)');
  assert.match(moonOnEarth.display, /× the Moon on Earth\)$/);
  const moon = tidalQuantities(tree, 2, positions);
  assert.equal(find(moon, 'tide-host')!.label, 'From Earth now');
  // Without phase there is no "now" value, but the extremes remain.
  const noPhase = sol({ 1: { MeanAnomaly: null as unknown as number }, 2: { MeanAnomaly: null as unknown as number } });
  const rows = tidalQuantities(noPhase, 2, positionsAt(noPhase, T0, 'linear', 1));
  assert.ok(find(rows, 'tide-host')!.unavailableReason);
  assert.ok(find(rows, 'tide-host-extremes')!.valueSi! > 0);
});

test('solar day: Earth 24 h, a locked moon, retrograde rotation, two suns', () => {
  const tree = sol();
  const earth = solarDay(tree, 1)!;
  close(earth.valueSi!, 86400, 0.0005, 'Earth solar day');
  assert.equal(earth.display, '≈ 24 hours (Sol)');
  // The Moon is locked to Earth, so its day follows Earth's orbit around the Sun: the synodic month.
  const moon = solarDay(tree, 2)!;
  close(moon.valueSi! / 86400, 29.53, 0.001, 'lunar solar day (synodic month)');
  const locked = solarDay(sol({ 1: { RotationPeriod: YEAR } }), 1)!;
  assert.equal(locked.valueSi, Infinity);
  assert.match(locked.display, /always faces Sol/);
  const retro = solarDay(sol({ 1: { RotationPeriod: -SIDEREAL_DAY } }), 1)!;
  assert.ok(retro.valueSi! < 86164);
  const venusLike = solarDay(sol({ 1: { RotationPeriod: -243.0226 * 86400, OrbitalPeriod: 224.701 * 86400 } }), 1)!;
  close(venusLike.valueSi! / 86400, 116.75, 0.001, 'Venus solar day');
  const fastOrbit = solarDay(sol({ 1: { RotationPeriod: 10 * 86400, OrbitalPeriod: 5 * 86400 } }), 1)!;
  assert.match(fastOrbit.note!, /rises in the west/);
  const binary = buildHierarchy({ address: '5', name: 'B', bodies: [
    { id: 0, name: 'AB', kind: 'Barycentre', scan: {} },
    { id: 1, name: 'A', kind: 'Star', scan: { StarType: 'G', Parents: [{ Null: 0 }], OrbitalPeriod: 1e6 } },
    { id: 2, name: 'B', kind: 'Star', scan: { StarType: 'K', Parents: [{ Null: 0 }], OrbitalPeriod: 1e6 } },
    { id: 3, name: 'P', kind: 'Planet', scan: { Parents: [{ Null: 0 }], OrbitalPeriod: 1e8, RotationPeriod: 1e5 } }
  ] });
  assert.match(solarDay(binary, 3)!.unavailableReason!, /Two suns/);
  assert.equal(solarDay(sol({ 1: { RotationPeriod: null as unknown as number } }), 1)!.unavailableReason, 'RotationPeriod not recorded');
  assert.equal(solarDay(tree, 0), null, 'stars have no solar day row');
});

test('orbital speed now and the sky seen from the body', () => {
  const tree = sol();
  const v = orbitalSpeedNow(tree.nodes.get(1)!, T0)!;
  // Mean anomaly 0 at the timestamp: periapsis.
  close(v.valueSi!, 2 * Math.PI * ASTRONOMICAL_UNIT / YEAR * Math.sqrt(1.0167 / 0.9833), 1e-6, 'speed at periapsis now');
  const positions = positionsAt(tree, T0, 'linear', 1);
  const sky = skyFromBody(tree, 1, positions);
  const sun = find(sky, 'sky:0')!;
  close(sun.valueSi! * 180 / Math.PI, 0.5329 / 0.9833, 0.002, 'Sun at perihelion');
  assert.match(sun.display, /° \(1 × Sun from Earth\)$/);
  const moonInSky = find(sky, 'sky:2')!;
  close(moonInSky.valueSi! * 180 / Math.PI, 0.52, 0.08, 'Moon from Earth');
  assert.match(find(skyFromBody(tree, 2, positions), 'sky-parent-extremes')!.label, /^Earth at periapsis \/ apoapsis$/);
  assert.equal(orbitalSpeedNow(sol({ 1: { MeanAnomaly: null as unknown as number } }).nodes.get(1)!, T0)!.unavailableReason, 'Orbit phase not recorded');
});

test('Stefan–Boltzmann and solar luminosity agree with the habitable-zone Earth flux', () => {
  const L = 4 * Math.PI * SOLAR_RADIUS ** 2 * STEFAN_BOLTZMANN * 5772 ** 4;
  close(L / (4 * Math.PI * ASTRONOMICAL_UNIT ** 2), EARTH_FLUX_WM2, 1e-12, 'S⊕');
});

test('inspector wiring: no separate menu; time-dependent values join their sections, computed only when open', async () => {
  const { readFileSync, existsSync } = await import('node:fs');
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const app = read('../src/ui/App.tsx'), zones = read('../src/ui/ZoneAnalysisPanels.tsx');
  // Owner decision 2026-12-17 23:20: no "Derived conditions" category.
  assert.equal(existsSync(new URL('../src/ui/DerivedConditionsPanel.tsx', import.meta.url)), false);
  assert.doesNotMatch(app, /DerivedConditionsPanel|Derived conditions/);
  assert.match(app, /withTimedDerived\(report\.sections, sky\)/);
  assert.match(app, /timedBody && \(environmentOpen \|\| skyOpen\) \? positionsAt\(journalTree, timedUtc, 'linear', 1\) : null/);
  assert.match(app, /window\.setTimeout\(\(\) => setOrbitMean/, 'the orbit average runs after the selection renders');
  assert.match(app, /<summary>How these are calculated<\/summary>/);
  // Tides live with gravity, computed from the panel's own positions while it is open.
  assert.match(zones, /const positions = useMemo\(\(\) => open \? positionsAt\(tree, sampleUtc, 'linear', 1\) : null/);
  assert.match(zones, /tidalQuantities\(tree, bodyId, positions\)/);
  assert.match(zones, /<h4>Tidal acceleration<\/h4>/);
  // One row per value: cited instead of repeated.
  assert.doesNotMatch(zones, /name="Bulk density"/);
  assert.doesNotMatch(zones, /Luminosity 4πR²σT⁴/);
  assert.doesNotMatch(zones, /name="Total starlight"/);
  assert.match(zones, /\(Physical characteristics\)/);
  assert.match(zones, /see Environment & surface/);
});

test('placement: each derived value sits in the category it fits', async () => {
  const { buildBodyReport, withTimedDerived, SKY_SECTION } = await import('../src/domain/bodyKnowledge.ts');
  const { timedDerived, orbitMeanStarlight } = await import('../src/domain/derivedProperties.ts');
  const tree = sol();
  const report = buildBodyReport(tree.nodes.get(1)!, tree);
  const section = (sections: typeof report.sections, title: string) => sections.find(s => s.title === title)!;
  const labels = (sections: typeof report.sections, title: string) => section(sections, title)?.facts.map(f => f.label) ?? [];
  assert.ok(labels(report.sections, 'PHYSICAL CHARACTERISTICS').includes('Solar day (derived)'));
  const env = labels(report.sections, 'ENVIRONMENT & SURFACE');
  assert.ok(env.indexOf('Surface pressure') < env.indexOf('Scale height (derived)'), 'scale height beside the pressure');
  assert.ok(env.includes('Column mass (derived)') && env.includes('Atmosphere mass (derived)'));
  const comp = labels(report.sections, 'ATMOSPHERIC COMPOSITION');
  assert.ok(comp.includes('Mean molecular mass (derived)') && comp.includes('N₂ retention (derived)'));
  assert.ok(section(report.sections, 'ENVIRONMENT & SURFACE').derived!.some(d => d.id === 'scale-height'), 'calculation list per section');
  // Time-dependent values, merged.
  const positions = positionsAt(tree, T0, 'linear', 1);
  const timed = timedDerived(tree, 1, T0, { positions, mean: orbitMeanStarlight(tree, 1, T0), environment: true, sky: true });
  const merged = withTimedDerived(report.sections, timed);
  const mergedEnv = labels(merged, 'ENVIRONMENT & SURFACE');
  for (const label of ['Starlight now (derived)', 'Starlight, orbit average (derived)', 'Equilibrium temperature (derived)', 'Recorded vs equilibrium (derived)'])
    assert.ok(mergedEnv.includes(label), label);
  const orbital = labels(merged, 'ORBITAL MECHANICS');
  assert.equal(orbital.indexOf('Orbital speed now (derived)'), orbital.indexOf('Speed at apoapsis (derived)') + 1);
  assert.deepEqual(labels(merged, SKY_SECTION), ['Sol', 'Moon', 'Sol at periapsis / apoapsis']);
  assert.equal(labels(report.sections, SKY_SECTION).length, 0, 'the report itself is not changed');
  // Closed sections compute nothing.
  const closed = timedDerived(tree, 1, T0, { positions: null, mean: null, environment: false, sky: false });
  assert.deepEqual([closed.environment, closed.sky], [[], []]);
  // Without this body's position the sky says why instead of staying empty.
  const noPhase = sol({ 1: { MeanAnomaly: null as unknown as number } });
  const sky = timedDerived(noPhase, 1, T0, { positions: positionsAt(noPhase, T0, 'linear', 1), mean: null, environment: false, sky: true }).sky;
  assert.match(sky.find(r => r.id === 'sky-now')!.unavailableReason!, /orbit phase missing/);
});

test('report rows: derived values appear once, beside their inputs', async () => {
  const { buildBodyReport } = await import('../src/domain/bodyKnowledge.ts');
  const tree = sol();
  const labels = (id: number) => buildBodyReport(tree.nodes.get(id)!, tree).sections.flatMap(s => s.facts.map(f => f.label));
  const earth = labels(1);
  for (const label of ['Bulk density (derived)', 'Escape velocity (derived)', 'Equatorial rotation speed (derived)', 'Breakup period (derived)',
    'Mean orbital speed (derived)', 'Speed at periapsis (derived)', 'Speed at apoapsis (derived)']) {
    assert.equal(earth.filter(l => l === label).length, 1, label);
  }
  const physical = buildBodyReport(tree.nodes.get(1)!, tree).sections.find(s => s.title === 'PHYSICAL CHARACTERISTICS')!.facts;
  assert.equal(physical.find(f => f.label === 'Radius')!.value, '6,371 km (0.9989 R⊕)');
  const order = physical.map(f => f.label);
  assert.ok(order.indexOf('Rotation period') < order.indexOf('Breakup period (derived)') && order.indexOf('Breakup period (derived)') < order.indexOf('Axial tilt'),
    'spin rows follow the rotation period');
  const sun = labels(0);
  assert.equal(sun.filter(l => l === 'Surface gravity (derived)').length, 1);
  assert.equal(sun.filter(l => l === 'Bolometric luminosity (derived)').length, 1);
});

test('owner review (follow-up): "How these are calculated" states shared formulas, inputs and caveats once', async () => {
  const { mergeDerivedExplanations } = await import('../src/domain/derivedProperties.ts');
  const base = { valueSi: 1, unit: 'm', display: '1 m', basis: 'static', unavailableReason: null } as const;
  const row = (id: string, label: string, formula: string, inputs: [string, string][], applicability: string, provenance: 'derived' | 'assumption' = 'derived'): DerivedQuantity =>
    ({ ...base, id, label, formula, applicability, provenance, inputs: inputs.map(([field, value]) => ({ field, value, source: 'recorded' })) } as unknown as DerivedQuantity);
  const caveat = 'Recorded radii only.';
  // Same formula, different inputs (angular sizes): one entry, inputs per body, caveat once.
  const sky = mergeDerivedExplanations([row('a', 'Star A', 'θ = 2 asin(R / d)', [['Star A Radius', '1 km']], caveat), row('b', 'Star B', 'θ = 2 asin(R / d)', [['Star B Radius', '2 km']], caveat)]);
  assert.equal(sky.length, 1);
  assert.deepEqual(sky[0].labels, ['Star A', 'Star B']);
  assert.deepEqual(sky[0].inputs, [{ label: null, text: 'Star A Radius 1 km' }, { label: null, text: 'Star B Radius 2 km' }], 'the body name is not repeated before its own input');
  // Same inputs and caveat, different formulas (orbital speeds): one entry, formulas per label.
  const inputs: [string, string][] = [['SemiMajorAxis', '1 AU'], ['OrbitalPeriod', '1 yr']];
  const speeds = mergeDerivedExplanations([row('m', 'Mean speed', '2πa / P', inputs, 'Relative to the parent.'), row('p', 'Periapsis speed', 'n·a·√((1+e)/(1−e))', inputs, 'Relative to the parent.'),
    row('d', 'Density', 'M / V', [['MassEM', '1']], 'Sphere.')]);
  assert.equal(speeds.length, 2);
  assert.deepEqual(speeds[0].formulas, [{ label: 'Mean speed', text: '2πa / P' }, { label: 'Periapsis speed', text: 'n·a·√((1+e)/(1−e))' }]);
  assert.deepEqual(speeds[0].inputs, [{ label: null, text: 'SemiMajorAxis 1 AU; OrbitalPeriod 1 yr' }]);
  assert.equal(speeds[1].labels[0], 'Density', 'order follows the first row of each entry');
  // Identical retention screens for several gases: one entry.
  const gases = mergeDerivedExplanations(['N₂', 'O₂', 'Ar'].map(gas => row(gas, gas + ' retention', 'λ = GMm / (kTR)', [['SurfaceTemperature', '292 K']], 'Screening only.', 'assumption')));
  assert.equal(gases.length, 1);
  assert.equal(gases[0].assumption, true);
  assert.equal(gases[0].inputs.length, 1);
  // A formula without inputs joins the entry, but the shared inputs then name the labels that use them.
  const withNow = mergeDerivedExplanations([row('m', 'Mean speed', '2πa / P', inputs, 'Relative.'), row('n', 'Speed now', 'v(r)', [], 'Relative.')]);
  assert.equal(withNow.length, 1);
  assert.deepEqual(withNow[0].inputs, [{ label: 'Mean speed', text: 'SemiMajorAxis 1 AU; OrbitalPeriod 1 yr' }]);
  const nowFirst = mergeDerivedExplanations([row('n', 'Speed now', 'v(r)', [], 'Relative.'), row('m', 'Mean speed', '2πa / P', inputs, 'Relative.'), row('p', 'Peri speed', 'f', inputs, 'Relative.')]);
  assert.deepEqual(nowFirst[0].inputs, [{ label: 'Mean speed, Peri speed', text: 'SemiMajorAxis 1 AU; OrbitalPeriod 1 yr' }]);
  // The inspector renders merged entries without repeating the labels (App.tsx DerivedFormulas).
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /const entries = mergeDerivedExplanations\(rows\);/);
  assert.match(app, /entry\.formulas\.length > 1\s*\? <>\{entry\.formulas\.map/);
  // Different caveats never merge.
  assert.equal(mergeDerivedExplanations([row('x', 'X', 'f', [], 'One.'), row('y', 'Y', 'f', [], 'Two.')]).length, 2);
});
