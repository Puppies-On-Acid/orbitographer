import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { SOLAR_REFERENCE, STEFAN_BOLTZMANN, blackbodyVisibleResponse, computeAllIllumination } from '../src/domain/stellarRadiometry.ts';
import {
  LIGHTING_DISPLAY, VISIBLE_CALIBRATION_WM2, displayLightSet, observerAdaptation, systemLightingExposure, whiteBalanced
} from '../src/rendering/lightingDisplay.ts';
import {
  ULTRACOOL_REFLECTANCE_ANCHORS, intrinsicVisibleExitance, ultracoolBalance, ultracoolReflectance
} from '../src/domain/ultracoolIllumination.ts';
import { ULTRACOOL_GLOW_STRUCTURE, ultracoolExposure, ultracoolGlowRadiance, ultracoolLighting, ultracoolReflectedPixel } from '../src/rendering/ultracoolLighting.ts';
import { bakeStellarMap } from '../src/domain/stellarSurface.ts';
import { STELLAR_PROFILES } from '../src/domain/materialCatalog.ts';
import { configureStellarMaterial, STELLAR_PROGRAM_KEY } from '../src/rendering/stellarMaterial.ts';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { inspectorFromScene, sceneSpinFrame, setSceneSpin } from '../src/rendering/bodySpin.ts';
import { spinAt } from '../src/domain/spin.ts';
import { systemOrientation } from '../src/domain/systemOrientation.ts';
import { acesFilmic } from '../src/domain/photosphereShading.ts';
import { companionLightNotice } from '../src/rendering/bodyModelNotes.ts';
import { DEMO_SYSTEMS } from '../src/domain/demoGallery.ts';
import type { BodyRecord, RawScan, Vector3 } from '../src/domain/types.ts';

/** M5 Package D (ORR-083): external stellar illumination of L/T/Y dwarfs. */
const AU = SOLAR_REFERENCE.astronomicalUnitM, RSUN = SOLAR_REFERENCE.radiusM, TSUN = SOLAR_REFERENCE.temperatureK;
const EPOCH = Date.parse('2026-11-20T00:00:00Z');
const ADDRESS = '18446744073709551615';
const ORIGIN = { x: 0, y: 0, z: 0 };
const close = (a: number, b: number, rel = 1e-9, label = '') => assert.ok(Math.abs(a - b) <= rel * Math.abs(b) + 1e-300, `${label} ${a} != ${b}`);
const star = (id: number, scan: RawScan = {}): BodyRecord => ({ id, name: 'Star ' + id, kind: 'Star',
  scan: { StarType: 'G', Radius: RSUN, SurfaceTemperature: TSUN, ...scan } });
const dwarf = (id: number, type: 'L' | 'T' | 'Y', temperature: number | undefined, scan: RawScan = {}): BodyRecord => ({ id, name: 'Dwarf ' + id, kind: 'Star',
  scan: { StarType: type, Radius: 0.09 * RSUN, ...(temperature === undefined ? {} : { SurfaceTemperature: temperature }), Subclass: 0, Luminosity: 'V', ...scan } });
const planet = (id: number, scan: RawScan = {}): BodyRecord => ({ id, name: 'World ' + id, kind: 'Planet', scan: { PlanetClass: 'Icy body', Radius: 3e6, ...scan } });
const tree = (bodies: BodyRecord[]) => buildHierarchy({ address: ADDRESS, name: 'Package D fixture', bodies });
const at = (entries: [number, Vector3 | null][]) => new Map(entries);
const solarExposure = (bodies: BodyRecord[]) => systemLightingExposure(tree(bodies));
const visibleY = (radius: number, temperature: number, distance: number) =>
  STEFAN_BOLTZMANN * temperature ** 4 * (radius / distance) ** 2 * blackbodyVisibleResponse(temperature).xyzPerWatt[1];
const exposureOf = LIGHTING_DISPLAY.toneMappingExposure;

test('an isolated L/T/Y dwarf receives no external light and is not lit by itself', () => {
  for (const [type, temperature] of [['L', 1974], ['T', 1273], ['Y', 632]] as const) {
    const t = tree([dwarf(0, type, temperature)]);
    const lit = ultracoolLighting(t, EPOCH, 0, type, temperature, systemLightingExposure(t), at([[0, ORIGIN]]));
    assert.equal(lit.illumination.contributing, 0);
    assert.equal(lit.set.lights.length, 0);
    assert.equal(lit.balance.reflectedShare, 0);
    // Its own (valid) R and T would make it a luminous source: never counted for itself.
    assert.ok(!lit.illumination.contributions.some(c => c.sourceId === 0));
    const pixel = ultracoolReflectedPixel(lit.set, { x: 0, y: 0, z: 1 }, lit.reflectance.albedo, exposureOf);
    assert.deepEqual(pixel.output, [0, 0, 0]);
    const notice = companionLightNotice(t, t.nodes.get(0)!, EPOCH);
    assert.equal(notice.unknown, false);
    assert.match(notice.summary, /No other star recorded/);
  }
});

test('a 632 K Y dwarf 1 AU from a solar G star: calculated visible irradiance, own direction, full reflected share', () => {
  const bodies = [star(1), dwarf(2, 'Y', 632)];
  const t = tree(bodies);
  const positions = at([[1, ORIGIN], [2, { x: AU, y: 0, z: 0 }]]);
  const lit = ultracoolLighting(t, EPOCH, 2, 'Y', 632, systemLightingExposure(t), positions);
  assert.equal(lit.illumination.status, 'known');
  close(lit.balance.incidentVisibleY, visibleY(RSUN, TSUN, AU), 1e-9, 'visible Y');
  close(lit.balance.incidentVisibleY, VISIBLE_CALIBRATION_WM2, 1e-6, 'solar calibration');
  assert.deepEqual(lit.set.lights[0].direction, { x: -1, y: 0, z: 0 });
  // Intrinsic 632 K visible exitance is ~1e-10 of 1 AU sunlight: reflection dominates.
  assert.ok(lit.balance.intrinsicVisibleY! < 1e-7 && lit.balance.reflectedShare > 0.999999);
  // No planet: the fixed 1 AU solar calibration, no adaptation; reference light -> key 5.
  assert.equal(lit.exposureBasis, 'calibration');
  close(lit.set.key, LIGHTING_DISPLAY.keyIrradiance, 1e-6);
  assert.equal(lit.set.observerGain, 1);
  // Planetary display colour x the (here ~1 - 1e-9) reflected share.
  assert.equal(lit.weight, lit.balance.reflectedShare, 'a Y dwarf is never glow-capped');
  const expected = whiteBalanced(lit.illumination.contributions[0].visibleLinearRgbWm2).map(c => c * lit.set.gain * lit.weight);
  lit.set.lights[0].color.forEach((c, i) => close(c, expected[i], 1e-12));
  // Day side lit, night side exactly dark.
  const day = ultracoolReflectedPixel(lit.set, { x: -1, y: 0, z: 0 }, lit.reflectance.albedo, exposureOf).output;
  const night = ultracoolReflectedPixel(lit.set, { x: 1, y: 0, z: 0 }, lit.reflectance.albedo, exposureOf).output;
  assert.ok(day[1] > 0.02 && day[2] > 0.02, String(day));
  assert.deepEqual(night, [0, 0, 0]);
  // Same irradiance with an (orbiting, hence positioned) planet present:
  // same physical inputs, system exposure basis.
  const withPlanet = tree([star(0), dwarf(2, 'Y', 632), planet(3, { Parents: [{ Star: 0 }], SemiMajorAxis: AU, OrbitalPeriod: 3.15e7, Eccentricity: 0,
    OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0, MeanAnomaly: 0, timestamp: new Date(EPOCH).toISOString() })]);
  const lit2 = ultracoolLighting(withPlanet, EPOCH, 2, 'Y', 632, systemLightingExposure(withPlanet), at([[0, ORIGIN], [2, { x: AU, y: 0, z: 0 }], [3, { x: 0, y: AU, z: 0 }]]));
  assert.equal(lit2.exposureBasis, 'system');
  close(lit2.balance.incidentVisibleY, lit.balance.incidentVisibleY, 1e-12);
});

test('a Y dwarf close to an M dwarf: redder, weaker light from the recorded M radius and temperature', () => {
  const m = star(1, { StarType: 'M', Radius: 0.35 * RSUN, SurfaceTemperature: 2900 });
  const t = tree([m, dwarf(2, 'Y', 450)]);
  const d = 0.08 * AU;
  const lit = ultracoolLighting(t, EPOCH, 2, 'Y', 450, systemLightingExposure(t), at([[1, ORIGIN], [2, { x: 0, y: d, z: 0 }]]));
  close(lit.balance.incidentVisibleY, visibleY(0.35 * RSUN, 2900, d), 1e-9);
  assert.deepEqual(lit.set.lights[0].direction, { x: 0, y: -1, z: 0 });
  const g = ultracoolLighting(tree([star(1), dwarf(2, 'Y', 450)]), EPOCH, 2, 'Y', 450, solarExposure([star(1)]), at([[1, ORIGIN], [2, { x: AU, y: 0, z: 0 }]]));
  const ratio = (c: [number, number, number]) => c[0] / c[2];
  assert.ok(ratio(lit.set.lights[0].color) > 3 * ratio(g.set.lights[0].color), 'M light is much redder than G light');
});

test('two or more stars: independent colours and directions, linear additive irradiance', () => {
  const g = star(1), k = star(3, { StarType: 'K', Radius: 0.7 * RSUN, SurfaceTemperature: 4400 }), mm = star(4, { StarType: 'M', Radius: 0.3 * RSUN, SurfaceTemperature: 3000 });
  for (const [type, temperature] of [['L', 1974], ['T', 1100], ['Y', 600]] as const) {
    const t = tree([g, dwarf(2, type, temperature), k, mm]);
    const positions = at([[1, { x: 2 * AU, y: 0, z: 0 }], [3, { x: 0, y: 0.5 * AU, z: 0 }], [4, { x: 0, y: 0, z: -0.05 * AU }], [2, ORIGIN]]);
    const lit = ultracoolLighting(t, EPOCH, 2, type, temperature, systemLightingExposure(t), positions);
    assert.equal(lit.illumination.contributing, 3);
    assert.deepEqual(lit.set.lights.map(l => l.sourceIds[0]), [1, 3, 4]);
    assert.deepEqual(lit.set.lights.map(l => l.direction), [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }]);
    const colours = lit.set.lights.map(l => l.color[0] / l.color[2]);
    assert.ok(colours[0] < colours[1] && colours[1] < colours[2], 'G bluest, M reddest');
    // A normal seeing all three gets exactly the sum of single-source irradiances.
    const n = { x: 1, y: 1, z: -1 }, len = Math.hypot(1, 1, 1), normal = { x: n.x / len, y: n.y / len, z: n.z / len };
    const all = ultracoolReflectedPixel(lit.set, normal, lit.reflectance.albedo, exposureOf).irradiance;
    const parts = lit.set.lights.map(l => ultracoolReflectedPixel({ ...lit.set, lights: [l] }, normal, lit.reflectance.albedo, exposureOf).irradiance);
    for (let c = 0; c < 3; c++) close(all[c], parts.reduce((s, p) => s + p[c], 0), 1e-12);
    // Each hemisphere facing only one star is lit by that star alone.
    const onlyK = ultracoolReflectedPixel(lit.set, { x: 0, y: 1, z: 0 }, lit.reflectance.albedo, exposureOf).irradiance;
    lit.set.lights[1].color.forEach((c, i) => close(onlyK[i], c, 1e-12));
  }
});

test('inverse-square: incident light falls as 1/d^2; the displayed light stays proportional below daylight', () => {
  const t = tree([star(1), dwarf(2, 'Y', 500)]);
  const lit = (d: number) => ultracoolLighting(t, EPOCH, 2, 'Y', 500, systemLightingExposure(t), at([[1, ORIGIN], [2, { x: d, y: 0, z: 0 }]]));
  const [a, b, c] = [2 * AU, 4 * AU, 8 * AU].map(lit);
  close(a.balance.incidentVisibleY / b.balance.incidentVisibleY, 4, 1e-12);
  close(b.balance.incidentVisibleY / c.balance.incidentVisibleY, 4, 1e-12);
  // Calibration basis is linear below the 1 AU reference (no lift of faint light).
  close(a.set.key / b.set.key, 4, 1e-9); close(b.set.key / c.set.key, 4, 1e-9);
  // Nearer than 1 AU: compressed but still brighter (monotonic shoulder, bounded).
  const near = lit(0.3 * AU), one = lit(AU);
  assert.ok(near.set.key > one.set.key && near.set.key < LIGHTING_DISPLAY.keyIrradiance * 2.43);
});

test('day/night phase follows the light direction for every camera orientation (CPU reference)', () => {
  const t = tree([star(1), dwarf(2, 'T', 900)]);
  const lit = ultracoolLighting(t, EPOCH, 2, 'T', 900, systemLightingExposure(t), at([[1, ORIGIN], [2, { x: AU, y: 0, z: 0 }]]));
  const L = lit.set.lights[0].direction;
  const litFraction = (view: Vector3) => {
    // Visible hemisphere facing the camera direction `view`; count lit area.
    let lit2 = 0, total = 0;
    for (let i = 0; i < 4000; i++) {
      const u = (i + 0.5) / 4000, phi = i * 2.399963;
      const r = Math.sqrt(u), x = r * Math.cos(phi), y = r * Math.sin(phi), z = Math.sqrt(1 - u);
      // Orthonormal basis with `view` as +z.
      const w = view, a = Math.abs(w.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
      const e1 = new THREE.Vector3(a.x, a.y, a.z).cross(new THREE.Vector3(w.x, w.y, w.z)).normalize();
      const e2 = new THREE.Vector3(w.x, w.y, w.z).cross(e1);
      const n = { x: e1.x * x + e2.x * y + w.x * z, y: e1.y * x + e2.y * y + w.y * z, z: e1.z * x + e2.z * y + w.z * z };
      total++;
      if (ultracoolReflectedPixel(lit.set, n, lit.reflectance.albedo, exposureOf).irradiance[1] > 0) lit2++;
    }
    return lit2 / total;
  };
  for (const [view, expected] of [[L, 1], [{ x: 0, y: 1, z: 0 }, 0.5], [{ x: -L.x, y: -L.y, z: -L.z }, 0]] as const) {
    assert.ok(Math.abs(litFraction(view) - expected) < 0.02, JSON.stringify(view));
  }
});

test('orbital motion: pure function of simulated UTC (pause, warp, seek and reset are exact)', () => {
  const period = 3.15e7, axis = AU;
  const t = tree([
    star(0), dwarf(1, 'Y', 520, { Parents: [{ Star: 0 }], SemiMajorAxis: axis, OrbitalPeriod: period, Eccentricity: 0.1, OrbitalInclination: 20,
      Periapsis: 10, AscendingNode: 40, MeanAnomaly: 0, timestamp: new Date(EPOCH).toISOString(), RotationPeriod: 40000, AxialTilt: 0.3 })
  ]);
  const exposure = systemLightingExposure(t);
  const run = (utc: number) => ultracoolLighting(t, utc, 1, 'Y', 520, exposure);
  const a = run(EPOCH), later = run(EPOCH + period * 250), again = run(EPOCH);
  assert.equal(a.illumination.contributing, 1);
  assert.notDeepEqual(a.set.lights[0].direction, later.set.lights[0].direction, 'direction moves along the orbit');
  assert.deepEqual(again, a, 'seek/reset reproduces the same light exactly');
  assert.deepEqual(run(EPOCH + 1234), run(EPOCH + 1234), 'paused (same UTC) is identical');
  // The orrery passes the shared physical solve; the inspector solves its own: identical.
  assert.deepEqual(ultracoolLighting(t, EPOCH + 999, 1, 'Y', 520, exposure, positionsAt(t, EPOCH + 999, 'linear', 1)), run(EPOCH + 999));
  // Eccentric orbit: periapsis is brighter than apoapsis.
  const peri = run(EPOCH), apo = run(EPOCH + period * 1000 / 2);
  assert.ok(peri.balance.incidentVisibleY > apo.balance.incidentVisibleY * 1.4, 'periapsis (1 - e)^-2 vs apoapsis (1 + e)^-2');
});

test('missing or invalid source data never becomes light; partial systems keep the known sources', () => {
  const positions = at([[1, ORIGIN], [3, { x: 0, y: AU, z: 0 }], [2, { x: AU, y: 0, z: 0 }]]);
  for (const bad of [{ Radius: undefined }, { SurfaceTemperature: undefined }, { Radius: -1 }, { SurfaceTemperature: 'hot' }]) {
    const t = tree([star(1, bad), dwarf(2, 'Y', 600)]);
    const lit = ultracoolLighting(t, EPOCH, 2, 'Y', 600, systemLightingExposure(t), positions);
    assert.equal(lit.illumination.status, 'unknown'); assert.equal(lit.set.lights.length, 0);
    const notice = companionLightNotice(t, t.nodes.get(2)!, EPOCH);
    assert.equal(notice.unknown, true); assert.match(notice.text, /UNKNOWN/);
  }
  // Unpositioned source and unpositioned dwarf.
  const t = tree([star(1), dwarf(2, 'Y', 600)]);
  assert.equal(ultracoolLighting(t, EPOCH, 2, 'Y', 600, systemLightingExposure(t), at([[1, null], [2, ORIGIN]])).illumination.status, 'unknown');
  assert.equal(ultracoolLighting(t, EPOCH, 2, 'Y', 600, systemLightingExposure(t), at([[1, ORIGIN], [2, null]])).set.lights.length, 0);
  // Partial: one valid G star and one star without a temperature.
  const partial = tree([star(1), star(3, { SurfaceTemperature: undefined }), dwarf(2, 'Y', 600)]);
  const lit = ultracoolLighting(partial, EPOCH, 2, 'Y', 600, systemLightingExposure(partial), positions);
  assert.equal(lit.illumination.status, 'partial'); assert.equal(lit.set.lights.length, 1);
  // The inspector notice solves real orbits: star 0 anchored, dwarf orbiting it.
  const orbiting = tree([star(0), star(3, { SurfaceTemperature: undefined }), dwarf(2, 'Y', 600, { Parents: [{ Star: 0 }], SemiMajorAxis: AU,
    OrbitalPeriod: 3e7, Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0, MeanAnomaly: 0, timestamp: new Date(EPOCH).toISOString() })]);
  const notice = companionLightNotice(orbiting, orbiting.nodes.get(2)!, EPOCH);
  assert.equal(notice.chip, 'Companion light partial'); assert.match(notice.text, /PARTIAL/);
  // The dwarf's own missing temperature: albedo is an explicit class assumption, intrinsic unknown.
  const unknownT = ultracoolLighting(t, EPOCH, 2, 'Y', null, systemLightingExposure(t), at([[1, ORIGIN], [2, { x: AU, y: 0, z: 0 }]]));
  assert.equal(unknownT.reflectance.basis, 'assumed-class');
  assert.equal(unknownT.balance.intrinsicVisibleY, null);
  assert.equal(unknownT.balance.reflectedShare, 1);
  assert.equal(intrinsicVisibleExitance(null), null); assert.equal(intrinsicVisibleExitance(NaN), null);
});

test('recorded low and unusually high Y temperatures are used literally (no astrophysical average)', () => {
  for (const temperature of [250, 300, 420, 632, 780, 1000]) {
    const body = dwarf(2, 'Y', temperature);
    const recipe = stellarRecipe(body, ADDRESS)!;
    assert.equal(recipe.facts.temperatureK, temperature);
    const reflectance = ultracoolReflectance('Y', temperature);
    assert.equal(reflectance.basis, 'temperature');
    // Shader uniforms carry exactly this model albedo.
    const material = new THREE.MeshBasicMaterial();
    configureStellarMaterial(material, recipe);
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <opaque_fragment>' };
    material.onBeforeCompile(shader as never, null as never);
    assert.deepEqual((shader.uniforms.ultracoolAlbedo.value as THREE.Vector3).toArray(), [...reflectance.albedo]);
  }
  // Below the coolest anchor the anchor holds; an unusually warm Y gets the clear T-like albedo.
  assert.deepEqual(ultracoolReflectance('Y', 250).albedo, ULTRACOOL_REFLECTANCE_ANCHORS[0].albedo);
  assert.deepEqual(ultracoolReflectance('Y', 900).albedo, ULTRACOOL_REFLECTANCE_ANCHORS[2].albedo);
  // Intrinsic visible exitance rises steeply and monotonically with temperature.
  const values = [400, 632, 900, 1273, 1974].map(t => intrinsicVisibleExitance(t)!);
  for (let i = 1; i < values.length; i++) assert.ok(values[i] > values[i - 1] * 10);
  close(intrinsicVisibleExitance(1974)! / VISIBLE_CALIBRATION_WM2, 9.9, 0.01, 'L0 glow ~10x 1 AU sunlight');
});

test('reflected share: a hot L dwarf is glow-dominated, a Y dwarf reflection-dominated', () => {
  const t = tree([star(1), dwarf(2, 'L', 1974), dwarf(3, 'T', 1273), dwarf(4, 'Y', 632)]);
  const positions = at([[1, ORIGIN], [2, { x: AU, y: 0, z: 0 }], [3, { x: 0, y: AU, z: 0 }], [4, { x: 0, y: 0, z: AU }]]);
  const share = (id: number, type: 'L' | 'T' | 'Y', temperature: number) =>
    ultracoolLighting(t, EPOCH, id, type, temperature, systemLightingExposure(t), positions).balance.reflectedShare;
  const l = share(2, 'L', 1974), tt = share(3, 'T', 1273), y = share(4, 'Y', 632);
  assert.ok(l < 0.05, 'L ' + l); assert.ok(tt > 0.5 && tt < 0.99, 'T ' + tt); assert.ok(y > 0.999999, 'Y ' + y);
  // One scalar weight scales every source equally: directions and ratios preserved.
  const lit = ultracoolLighting(t, EPOCH, 2, 'L', 1974, systemLightingExposure(t), positions);
  const planetary = displayLightSet(lit.illumination, ultracoolExposure(systemLightingExposure(t)).exposure);
  lit.set.lights[0].color.forEach((c, i) => close(c, planetary.lights[0].color[i] * lit.weight, 1e-12));
  // Glow cap: drawn reflection <= physical ratio x drawn glow (pre-curve linear).
  assert.ok(lit.weight <= l && lit.glowCap !== null);
  const drawnReflected = LIGHTING_DISPLAY.toneMappingExposure * lit.reflectance.albedoY * lit.balance.incidentVisibleY * planetary.gain * lit.weight / Math.PI;
  assert.ok(drawnReflected <= lit.balance.ratio * ultracoolGlowRadiance('L', 1974) * (1 + 1e-9));
  assert.deepEqual(lit.set.lights[0].direction, planetary.lights[0].direction);
  // ultracoolBalance identity.
  const b = ultracoolBalance(lit.illumination, lit.reflectance, 1974);
  close(b.ratio / (1 + b.ratio), l, 1e-12);
});

test('scene and inspector: identical light set; directions light the same surface points', () => {
  const scan: RawScan = { OrbitalInclination: 35, AscendingNode: -120, AxialTilt: 0.5, RotationPeriod: 31000 };
  const t = tree([star(1), dwarf(2, 'T', 950, scan), planet(3)]);
  const exposure = systemLightingExposure(t);
  const positions = at([[1, ORIGIN], [2, { x: 0.6 * AU, y: 0.2 * AU, z: -0.1 * AU }], [3, { x: 0, y: AU, z: 0 }]]);
  const scene = ultracoolLighting(t, EPOCH, 2, 'T', 950, exposure, positions);
  const inspector = ultracoolLighting(t, EPOCH, 2, 'T', 950, exposure, new Map(positions));
  assert.deepEqual(scene.set, inspector.set, 'same brightness, colour and physical direction');
  const frame = sceneSpinFrame(scan), toInspector = inspectorFromScene(frame);
  const orientation = systemOrientation(ADDRESS).quaternion;
  const frameQuat = new THREE.Quaternion(orientation.x, orientation.y, orientation.z, orientation.w);
  for (const utc of [EPOCH, EPOCH + 86_400_000 * 17.3]) {
    const d = scene.set.lights[0].direction, physical = new THREE.Vector3(d.x, d.y, d.z);
    // Orrery: world = systemFrame * physical; body world = systemFrame * spin.
    const bodyWorld = frameQuat.clone().multiply(setSceneSpin(new THREE.Quaternion(), frame, scan, utc));
    const localOrrery = physical.clone().applyQuaternion(frameQuat).applyQuaternion(bodyWorld.clone().invert());
    // Inspector: lights through inspectorFromScene; body = Rz(tilt) Ry(spin).
    const pose = spinAt(scan, utc);
    const model = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, pose.tiltRad ?? 0))
      .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, pose.angleRad, 0)));
    const localInspector = physical.clone().applyQuaternion(toInspector).applyQuaternion(model.clone().invert());
    assert.ok(localOrrery.distanceTo(localInspector) < 1e-9);
  }
  // Both renderers route the same calculation into the same material hook.
  const orrery = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  const preview = readFileSync(new URL('../src/rendering/BodyPreview3D.tsx', import.meta.url), 'utf8');
  assert.match(orrery, /dwarf\.update\.updateLights\(sceneLightSet\(lit\.set\)\)/);
  assert.match(orrery, /if \(!showingMap \|\| !set\.lights\.length\) return orientDisplayLightSet\(set, toWorld\);/);
  assert.match(preview, /updateStellar\?\.updateLights\(ultracool\?\.set \?\? null, inspectorRotation\)/);
});

test('LOG/REAL x EXAG/REAL: only PHYSICAL positions enter; display layouts would give a different (wrong) answer', () => {
  const t = tree([star(0), dwarf(1, 'Y', 600, { Parents: [{ Star: 0 }], SemiMajorAxis: 3 * AU, OrbitalPeriod: 1e8, Eccentricity: 0, OrbitalInclination: 0,
    Periapsis: 0, AscendingNode: 0, MeanAnomaly: 0, timestamp: new Date(EPOCH).toISOString() })]);
  const exposure = systemLightingExposure(t);
  const physical = ultracoolLighting(t, EPOCH, 1, 'Y', 600, exposure);
  assert.deepEqual(ultracoolLighting(t, EPOCH, 1, 'Y', 600, exposure, positionsAt(t, EPOCH, 'linear', 1)), physical);
  const logLayout = ultracoolLighting(t, EPOCH, 1, 'Y', 600, exposure, positionsAt(t, EPOCH, 'logarithmic', 1e9));
  assert.notEqual(logLayout.balance.incidentVisibleY, physical.balance.incidentVisibleY);
  // No size/distance mode reaches the calculation or the material.
  const source = readFileSync(new URL('../src/rendering/ultracoolLighting.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /modeRef|sizeRef|logarithmic|scaleContext|metresPerUnit/);
});

test('bounded observer exposure and Physical/Exploration separation are respected; planets are unchanged', () => {
  // Dim system: a remote K star, one icy world and a Y dwarf. The dwarf uses
  // the SAME observer gain as the planet, and no Exploration cue at all.
  const k = star(1, { StarType: 'K', Radius: 0.7 * RSUN, SurfaceTemperature: 4400 });
  const bodies = [k, planet(3), dwarf(2, 'Y', 500)];
  const t = tree(bodies);
  const exposure = systemLightingExposure(t);
  const positions = at([[1, ORIGIN], [3, { x: 40 * AU, y: 0, z: 0 }], [2, { x: 0, y: 40 * AU, z: 0 }]]);
  const lit = ultracoolLighting(t, EPOCH, 2, 'Y', 500, exposure, positions);
  assert.equal(lit.set.observerGain, observerAdaptation(exposure.adaptationVisibleWm2));
  assert.equal(lit.set.visibility, undefined, 'no planetary Exploration cue on a star');
  // Planet display sets are computed exactly as before (no shared state touched).
  const before = [...computeAllIllumination(t, EPOCH)].map(([, r]) => displayLightSet(r, exposure));
  ultracoolLighting(t, EPOCH, 2, 'Y', 500, exposure, positions);
  const after = [...computeAllIllumination(t, EPOCH)].map(([, r]) => displayLightSet(r, exposure));
  assert.deepEqual(after, before);
  assert.deepEqual(systemLightingExposure(t), exposure);
  // L/T/Y never become exposure targets; the stellar shader never reads the planet mode.
  const material = readFileSync(new URL('../src/rendering/stellarMaterial.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(material, /planetDisplay|planetVisibility/);
  // Enhanced exposure keeps the same reflected light (recipe flag only changes self-emission).
  const normal = stellarRecipe(dwarf(2, 'Y', 500), ADDRESS)!, enhanced = stellarRecipe(dwarf(2, 'Y', 500), ADDRESS, true)!;
  const uniforms = (recipe: typeof normal) => {
    const m = new THREE.MeshBasicMaterial(); configureStellarMaterial(m, recipe);
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <opaque_fragment>' };
    m.onBeforeCompile(shader as never, null as never); return shader.uniforms;
  };
  assert.deepEqual((uniforms(normal).ultracoolAlbedo.value as THREE.Vector3).toArray(), (uniforms(enhanced).ultracoolAlbedo.value as THREE.Vector3).toArray());
  assert.equal(uniforms(normal).ultracoolExposure.value, LIGHTING_DISPLAY.toneMappingExposure);
});

test('stellar shader: reflected term only for L/T/Y, zero lights give exactly the old self-emission', () => {
  const compile = (body: BodyRecord) => {
    const material = new THREE.MeshBasicMaterial();
    const update = configureStellarMaterial(material, stellarRecipe(body, ADDRESS)!);
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader };
    material.onBeforeCompile(shader as never, null as never);
    return { material, update, shader };
  };
  const y = compile(dwarf(2, 'Y', 600));
  // Hue-preserving shoulder; reflected light still combines as a screen (zero lights = self-emission).
  assert.match(y.shader.fragmentShader, /outgoingLight = vec3\(1\.0\) - \(vec3\(1\.0\) - stellarEmitted\) \* \(vec3\(1\.0\) - ultracoolReflected\)/);
  assert.match(y.shader.fragmentShader, /stellarKind == 1 && ultracoolLightCount > 0/);
  // The ultracool atmosphere is a regime variant of the shared program.
  assert.ok(y.material.customProgramCacheKey().startsWith(STELLAR_PROGRAM_KEY));
  const t = tree([star(1), dwarf(2, 'Y', 600)]);
  const lit = ultracoolLighting(t, EPOCH, 2, 'Y', 600, systemLightingExposure(t), at([[1, ORIGIN], [2, { x: AU, y: 0, z: 0 }]]));
  const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
  y.update.updateLights(lit.set, rotation);
  assert.equal(y.shader.uniforms.ultracoolLightCount.value, 1);
  const dir = (y.shader.uniforms.ultracoolLightDirection.value as THREE.Vector3[])[0];
  assert.ok(dir.distanceTo(new THREE.Vector3(0, -1, 0)) < 1e-12, 'physical direction rotated into the view frame');
  y.update.updateLights(null);
  assert.equal(y.shader.uniforms.ultracoolLightCount.value, 0);
  assert.ok((y.shader.uniforms.ultracoolLightColor.value as THREE.Vector3[]).every(c => c.lengthSq() === 0));
  // Other stars: same program, zero lights, updateLights is a no-op.
  for (const body of [star(1), star(5, { StarType: 'M', SurfaceTemperature: 3000 }), star(6, { StarType: 'DA', SurfaceTemperature: 20000 })]) {
    const other = compile(body);
    other.update.updateLights(lit.set);
    assert.equal(other.shader.uniforms.ultracoolLightCount.value, 0);
    // Living-photosphere regimes extend the shared key with their variant only.
    assert.ok(other.material.customProgramCacheKey().startsWith(STELLAR_PROGRAM_KEY));
  }
  // GLSL ACES constants are exactly Three's (CPU twin: acesFilmic).
  const chunk = THREE.ShaderChunk.tonemapping_pars_fragment;
  for (const constant of ['0.0245786', '0.000090537', '0.983729', '0.4329510', '0.238081', '0.59719', '0.35458', '0.04823', '1.60475', '-0.53108', '-0.07367', '0.90834', '0.83777', '1.07602']) {
    assert.ok(chunk.includes(constant.replace('-', '- ')) || chunk.includes(constant), constant);
    assert.ok(y.shader.fragmentShader.includes(constant), constant);
  }
  assert.deepEqual(acesFilmic([0, 0, 0], 1), [0, 0, 0]);
  const ramp = [0.01, 0.1, 0.5, 1, 4].map(v => acesFilmic([v, v, v], 1.22)[1]);
  for (let i = 1; i < ramp.length; i++) assert.ok(ramp[i] > ramp[i - 1]);
});

test('Pelagic Spectrum L/T/Y and the new Package D demos receive calculated companion light', () => {
  const pelagic = DEMO_SYSTEMS.find(s => s.name === 'Pelagic Spectrum · DEMO')!;
  const t = buildHierarchy(pelagic);
  const exposure = systemLightingExposure(t);
  for (const id of [7, 8, 9]) {
    const node = t.nodes.get(id)!;
    const type = node.scan.StarType as 'L' | 'T' | 'Y';
    const lit = ultracoolLighting(t, EPOCH, id, type, node.scan.SurfaceTemperature as number, exposure);
    assert.equal(lit.illumination.status, 'known', type);
    assert.ok(lit.set.lights.length >= 2, type + ' lit by several stars');
    assert.ok(lit.balance.incidentVisibleY > 0);
  }
});

test('glow cap: tracks the baked mean structure; strongly irradiated L shows reflection near its physical ratio', () => {
  // ULTRACOOL_GLOW_STRUCTURE matches the mean of the shader's structure/tint term over the bakes.
  const lin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  for (const family of ['L', 'T', 'Y'] as const) {
    const hex = STELLAR_PROFILES[family].color, d = [lin((hex >> 16) & 255), lin((hex >> 8) & 255), lin(hex & 255)];
    let sum = 0, n = 0;
    for (let v = 0; v < 3; v++) {
      const px = bakeStellarMap(family, v, 128, 64);
      for (let i = 0; i < px.length; i += 4) {
        const cell = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255;
        const tint = [0, 1, 2].map(k => d[k] * [0.62, 0.45, 0.36][k] * (1 - g) + d[k] * g);
        sum += (0.2126 * tint[0] + 0.7152 * tint[1] + 0.0722 * tint[2]) * (0.3 + cell * cell * 2.1 + b * 0.12); n++;
      }
    }
    close(sum / n, ULTRACOOL_GLOW_STRUCTURE[family], 0.05, family);
  }
  const pelagic = buildHierarchy(DEMO_SYSTEMS.find(s => s.name === 'Pelagic Spectrum · DEMO')!);
  const lit = ultracoolLighting(pelagic, EPOCH, 7, 'L', 1974, systemLightingExposure(pelagic));
  assert.ok(lit.balance.ratio > 0.3 && lit.balance.ratio < 3, 'reflected and intrinsic comparable: ' + lit.balance.ratio);
  assert.ok(lit.weight < lit.balance.reflectedShare / 10, 'capped well below the share');
  // When capped, the drawn (pre-curve) reflection equals rho x the drawn glow exactly.
  const drawn = LIGHTING_DISPLAY.toneMappingExposure * lit.reflectance.albedoY * lit.balance.incidentVisibleY * lit.set.gain * lit.weight / Math.PI;
  close(drawn, lit.balance.ratio * ultracoolGlowRadiance('L', 1974), 1e-9);
  // Unknown temperature: no intrinsic term, no cap.
  assert.equal(ultracoolLighting(pelagic, EPOCH, 7, 'L', null, systemLightingExposure(pelagic)).glowCap, null);
});
