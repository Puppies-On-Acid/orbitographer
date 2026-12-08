import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  ATMOSPHERE_MODEL_VERSION, DISPLAY_MIN_SCALE_HEIGHT, GASES, HAZE_PROFILES, RGB_WAVELENGTHS_M,
  assessAtmosphere, multipleScatteringFactor, rayleighCrossSection, twoStreamReflectance, twoStreamTransmittance, verticalOpticalDepth
} from '../src/domain/atmosphereOptics.ts';
import { slabReflectance } from '../scripts/m3/atmosphere-reference-mc.ts';
import { HIGHLIGHT_START, acesFilmic, atmosphereToneMap } from '../src/rendering/atmosphereToneMap.ts';
import type { AtmosphereOptics } from '../src/domain/atmosphereOptics.ts';
import {
  ATMOSPHERE_SAMPLES, EXP_CAP, SHADOW_SOFTNESS, TAU_CAP, aerial, chapman, skylight, sky, sunTransmittance, traceRay
} from '../src/domain/atmosphereScattering.ts';
import type { StarLight, Vec3 } from '../src/domain/atmosphereScattering.ts';
import { ATMOSPHERE_FRAGMENT_LIBRARY, createAtmosphereUniforms } from '../src/rendering/atmosphereShader.ts';
import { configureAtmosphericLighting, createAtmosphereShell } from '../src/rendering/atmosphereMaterial.ts';
import { PHYSICAL_LIGHT_PROGRAM, configurePhysicalLighting } from '../src/rendering/physicalLightMaterial.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import type { BodyRecord, RawScan } from '../src/domain/types.ts';

const ADDRESS = '18446744073709551615';
const EARTH: RawScan = {
  PlanetClass: 'Earthlike body', SurfaceTemperature: 288, SurfacePressure: 101325, Atmosphere: 'Suitable for water-based life',
  AtmosphereType: 'EarthLike', SurfaceGravity: 9.80665, Radius: 6.371e6,
  AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 78.1 }, { Name: 'Oxygen', Percent: 20.9 }, { Name: 'Argon', Percent: 0.93 }]
};
const VENUS_LIKE: RawScan = { PlanetClass: 'Water world', SurfaceTemperature: 735, SurfacePressure: 9.2e6, Atmosphere: 'Hot thick carbon dioxide atmosphere',
  AtmosphereType: 'CarbonDioxide', SurfaceGravity: 8.87, Radius: 6.05e6 };
const THIN_N2: RawScan = { PlanetClass: 'Icy body', SurfaceTemperature: 85, SurfacePressure: 2000, Atmosphere: 'Thin nitrogen atmosphere',
  AtmosphereType: 'Nitrogen', SurfaceGravity: 1.2, Radius: 2.0e6 };
const AMMONIA: RawScan = { PlanetClass: 'Ammonia world', SurfaceTemperature: 225, SurfacePressure: 150000, Atmosphere: 'Ammonia atmosphere',
  AtmosphereType: 'Ammonia', SurfaceGravity: 8.4, Radius: 6.1e6 };
const AIRLESS: RawScan = { PlanetClass: 'Rocky body', SurfaceTemperature: 300, SurfacePressure: 0, Atmosphere: '', AtmosphereType: 'None', SurfaceGravity: 3, Radius: 2e6 };
const optics = (scan: RawScan) => assessAtmosphere(scan)!.optics!;
/** Keep the accepted analogue/Monte-Carlo baselines as explicit laboratory
 * aerosol inputs, rather than pretending gas labels measure aerosol loads. */
const analogue = (scan: RawScan, name: 'venus' | 'ammonia'): AtmosphereOptics => {
  const o = optics(scan), p = HAZE_PROFILES[name];
  const tau = Math.min(p.tauMax, p.tauAt1Atm * Math.sqrt((scan.SurfacePressure as number) / 101325));
  const hazeTau = RGB_WAVELENGTHS_M.map(l => tau * (550e-9 / l) ** p.angstrom) as Vec3;
  const hazeScaleHeight = o.displayScaleHeight * p.heightRatio;
  const multipleScattering = [0,1,2].map(c => {
    const scattering = o.rayleighTau[c] + hazeTau[c] * p.albedo[c];
    const extinction = o.rayleighTau[c] + o.absorptionTau[c] + hazeTau[c];
    return multipleScatteringFactor(scattering, extinction, hazeTau[c] * p.albedo[c] * p.g / scattering);
  }) as Vec3;
  const topFor = (t: number, h: number) => h * Math.max(6, Math.log(t * Math.sqrt(2 * Math.PI / h) / .002));
  return { ...o, hazeTau, hazeLabel:p.label, hazeAlbedo:p.albedo, hazeG:p.g, hazeScaleHeight, multipleScattering,
    topAltitude:Math.min(.4,Math.max(topFor(Math.max(...o.rayleighTau) + Math.max(...o.absorptionTau),o.displayScaleHeight),topFor(Math.max(...hazeTau),hazeScaleHeight))) };
};
const sun = (x: number, y: number, z: number, e = 5): StarLight => {
  const l = Math.hypot(x, y, z);
  return { towardStar: [x / l, y / l, z / l], irradiance: [e, e, e] };
};
const near = (actual: number, expected: number, relative: number, label = '') =>
  assert.ok(Math.abs(actual - expected) <= relative * Math.abs(expected), `${label}: ${actual} vs ${expected}`);

// ---- 1. Recorded-data optics -------------------------------------------------
test('Rayleigh cross-sections and an Earth-like recorded column reproduce textbook values', () => {
  near(rayleighCrossSection(GASES.nitrogen, 550e-9), 4.6e-31, 0.05, 'N2 sigma(550 nm)');
  const earth = assessAtmosphere(EARTH)!;
  assert.equal(earth.state, 'atmosphere');
  assert.equal(earth.optics!.rayleighProvenance, 'derived');
  near(earth.optics!.rayleighTau[1], 0.097, 0.08, 'tau_R(550)');
  // lambda^-4: blue/red ratio (680/440)^4.
  near(earth.optics!.rayleighTau[2] / earth.optics!.rayleighTau[0], (680 / 440) ** 4, 1e-9, 'lambda^-4');
  near(earth.facts.scaleHeightM!, 8430, 0.02, 'scale height');
  near(earth.facts.columnKgM2!, 101325 / 9.80665, 1e-12, 'column');
  assert.equal(earth.facts.compositionSource, 'recorded');
  assert.deepEqual([...RGB_WAVELENGTHS_M], [680e-9, 550e-9, 440e-9]);
  // The physical scale height (0.13 % of R) is display-exaggerated, and says so.
  assert.equal(earth.optics!.displayScaleHeight, DISPLAY_MIN_SCALE_HEIGHT);
  assert.ok(earth.notes.illustrative.some(n => /Display thickness exaggerated/.test(n) && /vertical optical depth unchanged/.test(n)));
  assert.ok(earth.notes.illustrative.some(n => /aerosols are NOT recorded/.test(n)));
});

test('airless, unrecorded, zero-pressure and non-terrestrial bodies get no atmosphere', () => {
  const airless = assessAtmosphere(AIRLESS)!;
  assert.equal(airless.state, 'airless');
  assert.equal(airless.optics, null);
  // An explicit "no atmosphere" record wins over a stray pressure value.
  const stray = assessAtmosphere({ ...AIRLESS, SurfacePressure: 500 })!;
  assert.equal(stray.optics, null);
  assert.ok(stray.notes.recorded.some(n => /no scattering is drawn/.test(n)));
  const unrecorded = assessAtmosphere({ PlanetClass: 'Rocky body', SurfaceTemperature: 300, SurfacePressure: 5000, Radius: 2e6 })!;
  assert.equal(unrecorded.state, 'unrecorded');
  assert.equal(unrecorded.optics, null);
  const zero = assessAtmosphere({ ...THIN_N2, SurfacePressure: 0 })!;
  assert.equal(zero.state, 'atmosphere');
  assert.equal(zero.optics, null);
  assert.equal(assessAtmosphere({ PlanetClass: 'Class I gas giant', SurfaceTemperature: 80 }), null, 'gas giants are outside Stage A');
  assert.equal(assessAtmosphere({ StarType: 'G' }), null);
});

test('missing measurements are never invented: illustrative fallbacks are labelled', () => {
  const noPressure = assessAtmosphere({ ...AMMONIA, SurfacePressure: undefined })!;
  assert.equal(noPressure.optics!.rayleighProvenance, 'illustrative');
  assert.equal(noPressure.facts.columnKgM2, null);
  assert.ok(noPressure.notes.illustrative.some(n => /Gas column UNKNOWN \(SurfacePressure not recorded\)/.test(n)));
  assert.ok(noPressure.summary.includes('ILLUSTRATIVE'));
  // Gravity from recorded MassEM + Radius is DERIVED, not recorded.
  const derived = assessAtmosphere({ ...EARTH, SurfaceGravity: undefined, MassEM: 1 })!;
  assert.equal(derived.facts.gravitySource, 'derived (MassEM, Radius)');
  near(derived.facts.gravity!, 9.82, 0.01, 'g from M and R');
  assert.ok(derived.notes.derived.some(n => /from recorded MassEM and Radius/.test(n)));
  // No gravity at all: column unknown -> illustrative.
  const noGravity = assessAtmosphere({ ...EARTH, SurfaceGravity: undefined })!;
  assert.equal(noGravity.optics!.rayleighProvenance, 'illustrative');
  // No temperature: scale height not derivable -> illustrative geometry.
  const noT = assessAtmosphere({ ...EARTH, SurfaceTemperature: undefined })!;
  assert.equal(noT.optics!.geometryProvenance, 'illustrative');
  assert.equal(noT.facts.scaleHeightM, null);
  // Composition not recorded: an assumption from the recorded type, flagged.
  const typed = assessAtmosphere({ ...EARTH, AtmosphereComposition: undefined })!;
  assert.equal(typed.facts.compositionSource, 'assumed from atmosphere type');
  assert.equal(typed.optics!.rayleighProvenance, 'illustrative');
  assert.equal(typed.optics!.geometryProvenance, 'illustrative');
  assert.match(typed.summary, /ILLUSTRATIVE/);
  assert.ok(typed.notes.illustrative.some(n => /AtmosphereComposition missing or unusable: assumed/.test(n)));
  assert.ok(typed.notes.illustrative.some(n => /Rayleigh optical depth/.test(n)));
  assert.ok(!typed.notes.derived.some(n => /Rayleigh optical depth|Scale height H/.test(n)));
  // Unknown gas names are reported, not guessed.
  const odd = assessAtmosphere({ ...EARTH, AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 90 }, { Name: 'Xenonium', Percent: 10 }] })!;
  assert.ok(odd.notes.unknown.some(n => /xenonium/i.test(n)));
  assert.ok(odd.notes.recorded.some(n => /N₂ 90(\.0)?%/.test(n)), 'recorded percentages quoted as recorded');
  assert.equal(odd.facts.composition.nitrogen, 90);
  assert.equal(odd.facts.composition.unresolved, 10);
  assert.ok(odd.notes.illustrative.some(n => /proxy/.test(n)));
  assert.equal(odd.optics!.rayleighProvenance, 'illustrative');
});

test('aggregate metals retain the generic heavy-vapour optics without being labelled as recorded iron', () => {
  const scan = { ...EARTH, AtmosphereType: 'MetallicVapour', Atmosphere: 'Hot metallic vapour atmosphere',
    SurfacePressure: 80e6, SurfaceTemperature: 2800 };
  const iron = assessAtmosphere({ ...scan, AtmosphereComposition: [{ Name: 'Iron', Percent: 100 }] })!;
  for (const name of ['Metals', 'Metallic vapour']) {
    const aggregate = assessAtmosphere({ ...scan, AtmosphereComposition: [{ Name: name, Percent: 100 }] })!;
    assert.deepEqual(aggregate.optics!.rayleighTau, iron.optics!.rayleighTau);
    assert.doesNotMatch(aggregate.notes.recorded.join(' '), /iron vapour/);
    assert.equal(aggregate.optics!.rayleighProvenance, 'illustrative');
    assert.equal(aggregate.optics!.geometryProvenance, 'illustrative');
  }
  const unknown = assessAtmosphere({ ...scan, AtmosphereComposition: [{ Name: 'constructor', Percent: 100 }] })!;
  assert.equal(unknown.facts.composition.unresolved, 100);
  assert.ok(unknown.optics!.rayleighTau.every(Number.isFinite));
});

test('optical depth follows the recorded column: pressure, gravity and composition', () => {
  const at = (scan: RawScan) => verticalOpticalDepth(optics(scan))[1];
  assert.ok(at({ ...EARTH, SurfacePressure: 2 * 101325 }) > at(EARTH));
  assert.ok(at({ ...EARTH, SurfaceGravity: 4.9 }) > at(EARTH), 'lower gravity: more column per pascal');
  const co2 = optics({ ...EARTH, AtmosphereComposition: [{ Name: 'CarbonDioxide', Percent: 100 }] });
  assert.ok(co2.rayleighTau[1] > optics(EARTH).rayleighTau[1] * 1.5, 'CO2 scatters ~2.4x N2 per molecule');
  const methane = optics({ ...THIN_N2, Atmosphere: 'Thick methane atmosphere', AtmosphereType: 'Methane', SurfacePressure: 150000 });
  assert.ok(methane.absorptionTau[0] > methane.absorptionTau[1] && methane.absorptionTau[2] === 0, 'methane absorbs red');
  assert.deepEqual(optics(EARTH).absorptionTau, [0, 0, 0]);
  // Deterministic.
  assert.deepEqual(assessAtmosphere(VENUS_LIKE), assessAtmosphere(VENUS_LIKE));
  assert.equal(assessAtmosphere(EARTH)!.version, ATMOSPHERE_MODEL_VERSION);
});

test('gas labels and pressure do not fabricate opaque aerosol/cloud chemistry', () => {
  const water = assessAtmosphere({ ...VENUS_LIKE, SurfaceTemperature: 292, SurfacePressure: 180000, Atmosphere: 'Carbon dioxide atmosphere' })!;
  assert.match(water.optics!.hazeLabel, /negligible/);
  const rocky = assessAtmosphere({ ...THIN_N2, PlanetClass: 'Rocky body', Atmosphere: 'Thin carbon dioxide atmosphere', AtmosphereType: 'CarbonDioxide' })!;
  assert.match(rocky.optics!.hazeLabel, /negligible/);
  assert.ok(Math.max(...assessAtmosphere(VENUS_LIKE)!.optics!.hazeTau) < .07);
  assert.match(assessAtmosphere(THIN_N2)!.optics!.hazeLabel, /negligible/);
  assert.match(assessAtmosphere(AMMONIA)!.optics!.hazeLabel, /negligible/);
});

test('multiple-scattering factor is bounded and vanishes for thin or absorbing air', () => {
  assert.equal(multipleScatteringFactor(0, 0, 0), 0);
  assert.ok(multipleScatteringFactor(0.01, 0.01, 0) < 0.02);
  assert.ok(multipleScatteringFactor(100, 100, 0.7) < 6, 'finite for thick forward-scattering haze');
  assert.ok(multipleScatteringFactor(10, 10, 0.7) > multipleScatteringFactor(10, 40, 0.7), 'absorption damps it');
  // Two-stream slab: energy conserved for conservative scattering, lost to absorption otherwise.
  for (const tau of [0.1, 1, 10]) {
    near(twoStreamReflectance(tau, tau, 0.3) + twoStreamTransmittance(tau, tau, 0.3), 1, 1e-9, 'R + T = 1 (conservative)');
    assert.ok(twoStreamReflectance(0.8 * tau, tau, 0.3) + twoStreamTransmittance(0.8 * tau, tau, 0.3) < 1);
  }
});

test('shader scattering model agrees with an independent Monte Carlo slab reference', () => {
  // Plane-parallel slab, sun at zenith, near-nadir view: CPU mirror of the shader vs Monte Carlo.
  const slab = (tau: number, rayleighFraction: number, omega: number, g: number): AtmosphereOptics => {
    const r = tau * rayleighFraction, hazeExt = tau * (1 - rayleighFraction) / omega;
    const scatter = r + hazeExt * omega, extinction = r + hazeExt, meanG = scatter > 0 ? hazeExt * omega * g / scatter : 0;
    const ms = multipleScatteringFactor(scatter, extinction, meanG);
    return { ...optics(EARTH), rayleighTau: [r, r, r], absorptionTau: [0, 0, 0], hazeTau: [hazeExt, hazeExt, hazeExt], hazeAlbedo: [omega, omega, omega],
      hazeG: g, multipleScattering: [ms, ms, ms], displayScaleHeight: 0.007, hazeScaleHeight: 0.007,
      topAltitude: 0.007 * Math.max(6, Math.log(extinction * Math.sqrt(2 * Math.PI / 0.007) / 0.002)) };
  };
  const cases: [number, number, number, number, number][] = [
    // tau, Rayleigh fraction, omega, g, allowed relative error
    [1, 1, 1, 0, 0.12], [3, 1, 1, 0, 0.12], [30, 0, 0.995, 0.72, 0.15], [3, 0.5, 0.95, 0.7, 0.2], [5, 0, 0.8, 0.65, 0.35]
  ];
  for (const [tau, rf, omega, g, tolerance] of cases) {
    const reference = slabReflectance({ tau, rayleighFraction: rf, omega, g }, 30000, [[0.9, 1.0]], 11)[0].total;
    const model = aerial(slab(tau, rf, omega, g), [0, 0, 1], [0.2, 0, Math.sqrt(1 - 0.04)], 20, [sun(0, 0, 1, 1)]).inscatter[0] * Math.PI;
    assert.ok(Math.abs(model - reference) <= tolerance * reference, `tau ${tau} rf ${rf} w ${omega}: model ${model} vs MC ${reference}`);
  }
  // The stage-1 factor (3.4 w^2 t'/(2+t')) was 2.4x too bright for this absorbing haze; never brighter than MC + 10 % now.
  const absorbing = aerial(slab(5, 0, 0.8, 0.65), [0, 0, 1], [0, 0, 1], 20, [sun(0, 0, 1, 1)]).inscatter[0] * Math.PI;
  assert.ok(absorbing < 1.1 * slabReflectance({ tau: 5, rayleighFraction: 0, omega: 0.8, g: 0.65 }, 30000, [[0.9, 1.0]], 11)[0].total);
});

test('skylight: scattered starlight reaches the ground, bounded by the beam it left', () => {
  const o = optics(EARTH);
  for (const zenith of [0, 0.8, 1.3]) {
    const L: Vec3 = [Math.sin(zenith), 0, Math.cos(zenith)];
    const sky = skylight(o, [0, 0, 1], L), direct = sunTransmittance(o, [0, 0, 1], L);
    for (let c = 0; c < 3; c++) {
      assert.ok(sky[c] > 0, 'some sky light by day');
      assert.ok(sky[c] + Math.cos(zenith) * direct[c] <= Math.cos(zenith) + 1e-12, 'never more than the incident flux');
    }
    assert.ok(sky[2] > sky[0], 'Rayleigh sky light is blue');
  }
  assert.deepEqual(skylight(o, [0, 0, 1], [0, 0, -1]), [0, 0, 0], 'none at night');
});

test('atmosphere tone mapping: standard ACES below the highlight band, hue kept near white, greys unchanged', () => {
  const exposure = 1.22;
  for (const rgb of [[0.05, 0.04, 0.03], [0.3, 0.2, 0.1], [0.02, 0.05, 0.12]]) {
    assert.ok(Math.max(...acesFilmic(rgb, exposure)) < HIGHLIGHT_START);
    assert.deepEqual(atmosphereToneMap(rgb, exposure), acesFilmic(rgb, exposure), 'mid-tones bit-identical');
  }
  const grey = atmosphereToneMap([3, 3, 3], exposure), greyStd = acesFilmic([3, 3, 3], exposure);
  for (let c = 0; c < 3; c++) near(grey[c], greyStd[c], 1e-4, 'grey (ACES matrices are grey-preserving to ~1e-5)');
  // Venus-like haze under a display key of ~7.9: standard ACES is near neutral, the atmosphere map keeps cream.
  const venus = [0.829, 0.662, 0.553].map(r => r * 7.9 / Math.PI);
  const std = acesFilmic(venus, exposure), kept = atmosphereToneMap(venus, exposure);
  assert.ok(std[2] / std[0] > 0.88, 'standard ACES washes the hue out (linear blue/red ~0.91 = sRGB 240/245)');
  assert.ok(kept[2] / kept[0] < 0.8 && kept[2] / kept[0] > 0.55, 'pale yellow retained');
  assert.ok(Math.max(...kept) <= 1 && Math.abs(Math.max(...kept) - Math.max(...std)) < 0.01, 'same peak brightness');
});

// ---- 2. Scattering reference (mirrors the shader) -----------------------------
test('Chapman function is exact at zenith and continuous through the horizon', () => {
  near(chapman(800, 0, 1), 1, 0.01, 'vertical');
  near(chapman(800, 0, 0), Math.sqrt(Math.PI * 800 / 2), 1e-9, 'grazing');
  near(chapman(800, 2, 1e-6), chapman(800, 2, -1e-6), 1e-3, 'continuity at mu = 0');
  assert.ok(chapman(800, 0, -0.5) > 1e30 || chapman(800, 0, -0.5) === Infinity || chapman(800, 0, -0.5) > 0);
  assert.ok(Number.isFinite(chapman(1 / 0.007, 0, -0.9)), 'exponent cap keeps float32-safe values');
});

test('energy: path radiance never exceeds a white Lambert reflector, thick hazes approach Venus-like albedo', () => {
  const light = [sun(0, 0, 1)];
  for (const scan of [EARTH, VENUS_LIKE, THIN_N2, AMMONIA]) {
    const o = optics(scan);
    for (const angle of [0, 0.6, 1.2, 1.45]) {
      const point: Vec3 = [Math.sin(angle), 0, Math.cos(angle)];
      const result = aerial(o, point, [0, 0, 1], 5, light);
      for (let c = 0; c < 3; c++) {
        const reflectance = result.inscatter[c] * Math.PI / 5;
        assert.ok(reflectance >= 0 && reflectance <= 1.0, `${scan.PlanetClass} ${angle} ${reflectance}`);
        assert.ok(result.transmittance[c] >= 0 && result.transmittance[c] <= 1);
      }
    }
  }
  const thick = aerial(analogue(VENUS_LIKE, 'venus'), [0, 0, 1], [0, 0, 1], 5, light);
  const venus = thick.inscatter.map(v => v * Math.PI / 5);
  // Venus-like albedo spectrum (~0.85 red, ~0.6 blue) from the illustrative cloud-haze analogue.
  assert.ok(venus[0] > 0.7 && venus[0] < 0.95, 'bright red channel ' + venus[0]);
  assert.ok(venus[2] / venus[0] > 0.55 && venus[2] / venus[0] < 0.8, 'pale-yellow spectrum ' + venus[2] / venus[0]);
  assert.ok(thick.transmittance.every(t => t < 1e-6), 'surface hidden');
});

test('Earth-like air is blue on the disk and at the limb; sunlight reddens toward the terminator', () => {
  const o = optics(EARTH);
  const light = [sun(0, 0, 1)];
  const disk = aerial(o, [0, 0, 1], [0, 0, 1], 5, light);
  assert.ok(disk.inscatter[2] > 2 * disk.inscatter[0], 'Rayleigh blue path radiance');
  assert.ok(disk.transmittance[0] > 0.85 && disk.transmittance[2] > 0.6, 'surface stays clearly visible');
  const limb = traceRay(o, [1 + 2 * o.displayScaleHeight, 0, 40], [0, 0, -1], [sun(1, 0, 0)]);
  assert.equal(limb.hitSurface, false);
  assert.ok(limb.inscatter[2] > limb.inscatter[0] * 2, 'blue limb');
  const ratio = (z: number) => { const t = sunTransmittance(o, [0, 0, 1], [Math.sin(z), 0, Math.cos(z)]); return t[0] / Math.max(1e-12, t[2]); };
  assert.ok(ratio(85 * Math.PI / 180) > ratio(60 * Math.PI / 180) && ratio(60 * Math.PI / 180) > ratio(0), 'reddening grows with solar zenith');
  // Deep in the planet's shadow no direct starlight arrives.
  assert.deepEqual(sunTransmittance(o, [0, 0, 1], [0, 0, -1]), [0, 0, 0]);
  // Twilight: just past the geometric terminator the high atmosphere is still lit.
  const twilight = traceRay(o, [0, 1 + 1.5 * o.displayScaleHeight, 40], [0, 0, -1], [sun(-0.05, 0, -1)]);
  assert.ok(twilight.inscatter[0] > 0, 'lit upper atmosphere beyond the terminator');
});

test('explicit ammonia aerosol analogue retains its calibrated ochre behaviour without inferring it from gas', () => {
  const recorded = { ...assessAtmosphere(AMMONIA)!, optics: analogue(AMMONIA, 'ammonia') };
  near(recorded.optics!.rayleighTau[1], optics(AMMONIA).rayleighTau[1], 0, 'recorded column unchanged');
  assert.ok(recorded.optics!.hazeScaleHeight > 2 * recorded.optics!.displayScaleHeight, 'haze above the gas');
  assert.ok(HAZE_PROFILES.ammonia.albedo[2] < 0.6 && HAZE_PROFILES.ammonia.albedo[0] > 0.95);
  assert.match(recorded.optics!.hazeLabel, /blue-absorbing/);
  // Full-phase disk centre over an ochre surface (linear 0.43/0.25/0.11): hue stays ochre (red > green > blue).
  const o = recorded.optics!, A: Vec3 = [0.43, 0.25, 0.11];
  const view = aerial(o, [0, 0, 1], [0, 0, 1], 20, [sun(0, 0, 1, 1)]), direct = sunTransmittance(o, [0, 0, 1], [0, 0, 1]), skyLight = skylight(o, [0, 0, 1], [0, 0, 1]);
  const shown = A.map((a, c) => a * (direct[c] + skyLight[c]) * view.transmittance[c] + view.inscatter[c] * Math.PI);
  assert.ok(shown[0] > shown[1] && shown[1] > shown[2], 'ochre ordering ' + shown.join('/'));
});

test('more atmosphere veils more surface; airless shows none', () => {
  const light = [sun(0, 0, 1)];
  const veil = (scan: RawScan) => aerial(optics(scan), [0, 0, 1], [0, 0, 1], 5, light).transmittance[1];
  assert.ok(veil(THIN_N2) > veil(EARTH) && veil(EARTH) > veil(AMMONIA) && veil(AMMONIA) > veil(VENUS_LIKE));
  assert.equal(assessAtmosphere(AIRLESS)!.optics, null);
});

test('independent of LOG/REAL distance and EXAG/REAL size: only planet-radius units enter', () => {
  const o = optics(EARTH);
  const light = [sun(0.3, 0.2, 1)];
  // Camera outside the atmosphere: result does not depend on how far away it is.
  const a = aerial(o, [0, 0, 1], [0, 0, 1], 3, light), b = aerial(o, [0, 0, 1], [0, 0, 1], 3e6, light);
  for (let c = 0; c < 3; c++) { near(a.inscatter[c], b.inscatter[c], 1e-12); near(a.transmittance[c], b.transmittance[c], 1e-12); }
  // Uniforms depend on the scan only (no display radius, distance mode or size mode input).
  const u = createAtmosphereUniforms(o, 1);
  assert.equal(u.atmoH.value, o.displayScaleHeight);
  assert.equal(u.atmoTop.value, o.topAltitude);
  // The shell is sized in planet radii (no screen-space minimum): it scales with the displayed body.
  const shell = createAtmosphereShell(o);
  near(shell.mesh.scale.x, 1 + o.topAltitude, 1e-12);
  shell.dispose();
});

test('multi-star: each star scatters independently and contributions add', () => {
  const o = optics(EARTH);
  const one = sun(1, 0, 0.3), two = { ...sun(-0.4, 0.8, 0.5), irradiance: [3, 2, 1] as Vec3 };
  const point: Vec3 = [0.2, 0.1, Math.sqrt(1 - 0.05)];
  const both = aerial(o, point, [0, 0, 1], 4, [one, two]);
  const a = aerial(o, point, [0, 0, 1], 4, [one]), b = aerial(o, point, [0, 0, 1], 4, [two]);
  for (let c = 0; c < 3; c++) near(both.inscatter[c], a.inscatter[c] + b.inscatter[c], 1e-12, 'additive');
  // Direction matters: a star behind the planet adds no direct-beam limb on the far side.
  const behind = sky(o, [1 + o.displayScaleHeight, 0, 0], [0, 0, -1], 30, [sun(0, 0, -1)]);
  const front = sky(o, [1 + o.displayScaleHeight, 0, 0], [0, 0, -1], 30, [sun(0, 0, 1)]);
  assert.ok(behind.inscatter[2] !== front.inscatter[2]);
});

// ---- 3. Shader / material bridge -----------------------------------------------
function shaderFrom(kind: 'physical' | 'basic') {
  const source = THREE.ShaderLib[kind];
  return { uniforms: {}, vertexShader: source.vertexShader, fragmentShader: source.fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
}

test('GLSL mirrors the CPU reference constants', () => {
  assert.match(ATMOSPHERE_FRAGMENT_LIBRARY, /k < atmoSampleCount/);
  assert.match(ATMOSPHERE_FRAGMENT_LIBRARY, new RegExp(`#define ATMO_TAU_CAP ${TAU_CAP}\\.0\\b`));
  assert.match(ATMOSPHERE_FRAGMENT_LIBRARY, new RegExp(`#define ATMO_EXP_CAP ${EXP_CAP}\\.0\\b`));
  assert.match(ATMOSPHERE_FRAGMENT_LIBRARY, new RegExp(`#define ATMO_SHADOW_SOFTNESS ${SHADOW_SOFTNESS}\\b`));
  // Same structure: quadratic bunching, Chapman, shadow, phase constants 3/(16pi), 1/(4pi), 3/(8pi).
  for (const fragment of ['u * u', 'ds = len * 2.0 * u / samples', 'atmoChapman', 'atmoLit', '0.0596831', '0.0795775', '0.1193662']) {
    assert.ok(ATMOSPHERE_FRAGMENT_LIBRARY.includes(fragment), fragment);
  }
  assert.doesNotMatch(ATMOSPHERE_FRAGMENT_LIBRARY, /\bhalf\b/, 'reserved GLSL word');
});

test('surface, cloud and shell patches hook Three.js shaders; airless materials are untouched', () => {
  const o = optics(EARTH);
  for (const kind of ['surface', 'cloud'] as const) {
    const material = new THREE.MeshStandardMaterial();
    configureAtmosphericLighting(material, o, kind, kind === 'cloud' ? 1.012 : 1);
    const shader = shaderFrom('physical');
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    assert.match(shader.fragmentShader, /directLight\.color = physicalLightColor\[ i \] \* eclipseVis\[ i \] \* atmoSun\( atmoSurfacePoint\(\), directLight\.direction \);/);
    assert.match(shader.fragmentShader, /irradiance \+= physicalLightColor\[ i \] \* eclipseVis\[ i \] \* atmoSkylight\(/);
    assert.match(shader.fragmentShader, /vec3 atmoStd = toneMapping\( gl_FragColor\.rgb \);/);
    assert.doesNotMatch(shader.fragmentShader, /#include <tonemapping_fragment>/);
    assert.match(shader.fragmentShader, /outgoingLight = outgoingLight \* atmoT \+ atmoS;\s*}\s*#include <opaque_fragment>/);
    assert.match(shader.vertexShader, /vAtmoScale = length/);
    assert.equal(/atmoForward/.test(shader.fragmentShader), kind === 'cloud');
    // Library is declared after the physical-light uniforms it reads.
    assert.ok(shader.fragmentShader.indexOf('uniform vec3 physicalLightFloor;') < shader.fragmentShader.indexOf('float atmoChapman'));
    assert.ok('atmoRayleigh' in shader.uniforms && 'physicalLightColor' in shader.uniforms);
    assert.equal(shader.uniforms.atmoSampleCount.value, ATMOSPHERE_SAMPLES);
    assert.notEqual(material.customProgramCacheKey(), new THREE.MeshStandardMaterial().customProgramCacheKey());
  }
  // A planet without recorded atmosphere keeps the exact Priority 3.5 program.
  const plain = new THREE.MeshStandardMaterial();
  configurePhysicalLighting(plain);
  assert.equal(plain.customProgramCacheKey(), PHYSICAL_LIGHT_PROGRAM + ':standard');
  const shader = shaderFrom('physical');
  plain.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  assert.doesNotMatch(shader.fragmentShader, /atmo/);
  assert.match(shader.fragmentShader, /#include <tonemapping_fragment>/, 'airless planets keep standard ACES');
  const shell = createAtmosphereShell(o);
  const basic = shaderFrom('basic');
  (shell.mesh.material as THREE.MeshBasicMaterial).onBeforeCompile(basic, {} as THREE.WebGLRenderer);
  assert.match(basic.fragmentShader, /outgoingLight = atmoSky\(/);
  assert.match(basic.vertexShader, /vAtmoView = mvPosition\.xyz;/);
  assert.match(basic.fragmentShader, /vec3 atmoStd = toneMapping/);
  const material = shell.mesh.material as THREE.MeshBasicMaterial;
  assert.equal(material.side, THREE.BackSide);
  assert.equal(material.depthWrite, false);
  assert.equal(material.depthTest, true);
  assert.equal(material.blendSrc, THREE.OneFactor);
  assert.equal(material.blendDst, THREE.OneMinusSrcAlphaFactor);
  shell.dispose();
});

test('atmosphere shell releases its GPU resources and detaches on dispose', () => {
  const shell = createAtmosphereShell(optics(VENUS_LIKE));
  const parent = new THREE.Object3D();
  parent.add(shell.mesh);
  const disposed: string[] = [];
  shell.mesh.geometry.addEventListener('dispose', () => disposed.push('geometry'));
  (shell.mesh.material as THREE.Material).addEventListener('dispose', () => disposed.push('material'));
  shell.dispose();
  assert.deepEqual(disposed.sort(), ['geometry', 'material']);
  assert.equal(shell.mesh.parent, null);
  assert.equal(shell.mesh.raycast(new THREE.Raycaster(), []), undefined, 'not pickable');
});

test('orrery and inspector create, light and dispose the same atmosphere; BASE mode has none', () => {
  const body: BodyRecord = { id: 7, name: 'Test', kind: 'Planet', scan: EARTH };
  const appearance = classifyAppearance(body);
  assert.equal(surfaceRecipe(body, appearance, ADDRESS, 'original').atmosphere, null, 'BASE mode unchanged');
  const preview = surfaceRecipe(body, appearance, ADDRESS, 'm3-preview');
  assert.equal(preview.atmosphere?.state, 'atmosphere');
  const rocky: BodyRecord = { id: 8, name: 'Rock', kind: 'Planet', scan: { ...THIN_N2, PlanetClass: 'Rocky body' } };
  assert.equal(surfaceRecipe(rocky, classifyAppearance(rocky), ADDRESS, 'm3-preview').atmosphere?.state, 'atmosphere', 'thin-atmosphere composite classes too');
  const gas: BodyRecord = { id: 9, name: 'Gas', kind: 'Planet', scan: { PlanetClass: 'Class I gas giant', SurfaceTemperature: 80 } };
  assert.equal(surfaceRecipe(gas, classifyAppearance(gas), ADDRESS, 'm3-preview').atmosphere, null);
  const orrery = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  const inspector = readFileSync(new URL('../src/rendering/BodyPreview3D.tsx', import.meta.url), 'utf8');
  // Terrestrial optics keep their aerosol; a gas giant's limb shell (Issue #102) has none.
  assert.match(orrery, /createAtmosphereShell\(skyOptics, optics \? surface\.aerosol : null\)/);
  assert.match(orrery, /const skyOptics = optics \?\? \(surface\.gas && atmosphereOn \? gasLimbOptics\(surface\.gas\) : null\);/);
  assert.match(orrery, /for \(const sky of atmosphereShells\) sky\.dispose\(\);/);
  assert.match(orrery, /sky\?\.updateLights\(set\)/);
  assert.match(inspector, /createAtmosphereShell\(skyOptics, optics \? surface\.aerosol : null\)/);
  assert.match(inspector, /const skyOptics = optics \?\? \(planet && surface\.gas && atmosphereOn \? gasLimbOptics\(surface\.gas\) : null\);/);
  assert.match(inspector, /sky\?\.dispose\(\);/);
  assert.match(inspector, /sky\?\.updateLights\(set, rotation\)/);
  // The Priority 4 tinted limb is retired: exactly one rim.
  const clouds = readFileSync(new URL('../src/rendering/terrestrialMaterial.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(clouds, /atmosphereStrength|AdditiveBlending/);
});

test('physical light uniforms are written identically to every atmosphere layer', () => {
  const o: AtmosphereOptics = optics(EARTH);
  const material = new THREE.MeshStandardMaterial();
  const write = configureAtmosphericLighting(material, o, 'surface');
  const shader = shaderFrom('physical');
  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  const shell = createAtmosphereShell(o);
  const basic = shaderFrom('basic');
  (shell.mesh.material as THREE.MeshBasicMaterial).onBeforeCompile(basic, {} as THREE.WebGLRenderer);
  const set = { status: 'known' as const, floor: 0.08, key: 5, gain: 1, observerGain: 1, merged: { sources: 0, visibleFraction: 0, directionalError: 0 },
    lights: [{ direction: { x: 1, y: 0, z: 0 }, color: [4, 3, 2] as [number, number, number], sourceIds: [1] },
      { direction: { x: 0, y: 1, z: 0 }, color: [1, 1, 1] as [number, number, number], sourceIds: [2] }] };
  const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
  write(set, rotation);
  shell.updateLights(set, rotation);
  const a = shader.uniforms as Record<string, { value: unknown }>, b = basic.uniforms as Record<string, { value: unknown }>;
  assert.equal(a.physicalLightCount.value, 2);
  assert.equal(b.physicalLightCount.value, 2);
  for (let i = 0; i < 2; i++) {
    assert.ok((a.physicalLightDirection.value as THREE.Vector3[])[i].distanceTo((b.physicalLightDirection.value as THREE.Vector3[])[i]) < 1e-12);
    assert.ok((a.physicalLightColor.value as THREE.Vector3[])[i].equals((b.physicalLightColor.value as THREE.Vector3[])[i]));
  }
  shell.dispose();
});
