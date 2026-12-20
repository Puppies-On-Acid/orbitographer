import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { stellarRecipe, stellarTextureKey, stellarFamilyFor } from '../src/domain/stellarAppearance.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { surfaceMaterialFor, isBlackHoleStarType, STELLAR_BATCH2_FAMILIES } from '../src/domain/materialCatalog.ts';
import { computeSystemIllumination } from '../src/domain/stellarRadiometry.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import {
  blackHoleLensModel, schwarzschildRadiusMetres, lensDeflection, einsteinImpact, lensExtent,
  CRITICAL_TO_SCHWARZSCHILD, LENS_SHADER_CONSTANTS
} from '../src/domain/blackHoleLens.ts';
import { youngStarEnvironment, youngDiskPhase } from '../src/domain/youngStarEnvironment.ts';
import { bakeStellarMap, stellarSample, stellarPixel } from '../src/domain/stellarSurface.ts';
import { configureStellarMaterial, createStellarTexture, createStellarEffects, BLACK_HOLE_MATERIAL_VERSION } from '../src/rendering/stellarMaterial.ts';
import { createBlackHoleLens } from '../src/rendering/blackHoleLens.ts';
import { backgroundStarPositions } from '../src/rendering/backgroundStars.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const star = (StarType: string, scan: Record<string, unknown> = {}, id = 1): BodyRecord => ({ id, name: 'Synthetic ' + StarType, kind: 'Star', scan: { StarType, ...scan } });
const ADDRESS = '18446744073709551615';

test('batch-2 journal literals are matched whole and never reduced to a first letter', () => {
  assert.deepEqual([...STELLAR_BATCH2_FAMILIES], ['TTS', 'AeBe', 'H', 'SupermassiveBlackHole']);
  assert.equal(stellarFamilyFor('TTS'), 'TTS'); assert.equal(stellarFamilyFor('T'), 'T');
  assert.equal(stellarFamilyFor(' aebe '), 'AeBe'); assert.equal(stellarFamilyFor('A'), 'A');
  assert.equal(stellarFamilyFor('SuperMassiveBlackHole'), 'SupermassiveBlackHole');
  for (const near of ['TT', 'TTSX', 'AEB', 'HH', 'H_stellar', 'Supermassive', 'BlackHole']) assert.equal(stellarFamilyFor(near), null);
  // Classification colour/preset: TTS must not inherit the T brown-dwarf colour.
  const tts = classifyAppearance(star('TTS')), t = classifyAppearance(star('T'));
  assert.notEqual(tts.color, t.color); assert.equal(tts.preset, 'TTS');
  assert.notEqual(classifyAppearance(star('AeBe')).color, classifyAppearance(star('A')).color);
  assert.equal(classifyAppearance(star('SupermassiveBlackHole')).preset, 'SuperMassiveBlackHole');
  assert.ok(isBlackHoleStarType('H') && isBlackHoleStarType('SupermassiveBlackHole') && isBlackHoleStarType('SUPERMASSIVEBLACKHOLE'));
  assert.ok(!isBlackHoleStarType('HH') && !isBlackHoleStarType(null) && !isBlackHoleStarType('N'));
  // The journal spelling no longer gets an emitting photosphere SVG.
  const smbh = star('SupermassiveBlackHole');
  assert.equal(surfaceMaterialFor(smbh, classifyAppearance(smbh)).texturePath, null);
});

test('a journal-spelled supermassive black hole is never chosen as the gas-giant light source', () => {
  const bodies: BodyRecord[] = [
    { id: 0, name: 'Hole', kind: 'Star', scan: { StarType: 'SupermassiveBlackHole', Radius: 1e10, SurfaceTemperature: 0 } },
    { id: 1, name: 'Giant', kind: 'Planet', scan: { PlanetClass: 'Class I gas giant', Parents: [{ Star: 0 }], SemiMajorAxis: 1e11, Eccentricity: 0,
      OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0, OrbitalPeriod: 1e8, MeanAnomaly: 0, timestamp: '2026-11-16T23:46:12Z' } }
  ];
  const tree = buildHierarchy({ address: '42', name: 'x', bodies });
  const light = computeSystemIllumination(tree, Date.parse('2026-11-17T00:00:00Z'), 1);
  assert.equal(light.contributing, 0);
  assert.equal(light.totalBolometricWm2, 0);
  assert.equal(light.contributions[0].status, 'black-hole');
});

test('recipes preserve every recorded fact; no MK designation, colour or emission is fabricated', () => {
  for (const type of STELLAR_BATCH2_FAMILIES) {
    const source = star(type, { Subclass: 0, Luminosity: 'VII', StellarMass: 9.3, Radius: 27465, SurfaceTemperature: 4180,
      SystemAddress: ADDRESS, RotationPeriod: 3600, AxialTilt: 0.2 });
    const before = structuredClone(source);
    const recipe = stellarRecipe(source, ADDRESS)!;
    assert.deepEqual(source, before);
    assert.equal(recipe.facts.spectralDesignation, null);
    assert.equal(recipe.facts.radiusMetres, 27465);
    assert.equal(recipe.facts.massSolar, 9.3);
    assert.equal(recipe.environment, false, 'environment is opt-in');
    assert.notEqual(recipe.seed, stellarRecipe(source, '18446744073709551614')!.seed);
  }
  const hole = stellarRecipe(star('H', { StellarMass: 9.3, SurfaceTemperature: 4180 }), ADDRESS)!;
  assert.equal(hole.blackHole, true); assert.equal(hole.color, 0); assert.equal(hole.displayEmission, 0);
  const young = stellarRecipe(star('TTS', { SurfaceTemperature: 4180 }), ADDRESS)!;
  assert.equal(young.youngStar, true); assert.equal(young.lens, null);
  assert.notEqual(young.color, stellarRecipe(star('TTS', { SurfaceTemperature: 3200 }), ADDRESS)!.color, 'temperature-led');
  assert.equal(stellarRecipe(star('TTS'), ADDRESS)!.facts.temperatureK, null);
  assert.equal(stellarRecipe(star('TTS'), ADDRESS, false, true)!.environment, true);
  assert.equal(stellarRecipe(star('G'), ADDRESS, false, true)!.environment, false);
});

test('texture namespaces keep accepted map keys and give batch-2 families their own', () => {
  // M5 Package D: B-M dwarfs moved to their own main-sequence namespace.
  assert.equal(stellarTextureKey({ family: 'G', variant: 0 }), 'dwarf-photosphere-2:G:0');
  assert.equal(stellarTextureKey({ family: 'T', variant: 2 }), 'brown-dwarf-4:T:2');
  // The TTS map is spot-free under its own namespace (live regions draw the spots).
  assert.equal(stellarTextureKey({ family: 'TTS', variant: 1 }), 'young-star-2:TTS:1');
  assert.equal(stellarTextureKey({ family: 'AeBe', variant: 1 }), 'young-star-1:AeBe:1');
  assert.equal(stellarTextureKey({ family: 'H', variant: 0 }), 'black-hole-1:H:0');
});

test('Schwarzschild-assumption lens model derives radii from mass and never rewrites journal Radius', () => {
  assert.ok(Math.abs(schwarzschildRadiusMetres(1) - 2953.25) < 0.5);
  const model = blackHoleLensModel({ massSolar: 9.3, radiusMetres: 27465 });
  assert.equal(model.basis, 'schwarzschild-assumption'); assert.equal(model.lensing, true);
  assert.equal(model.journalRadiusMetres, 27465);
  assert.ok(Math.abs(model.criticalImpactMetres! / model.schwarzschildRadiusMetres! - 3 * Math.sqrt(3) / 2) < 1e-12);
  assert.ok(Math.abs(model.shadowToDisplayRadius - CRITICAL_TO_SCHWARZSCHILD) < 0.01);
  for (const mass of [null, 0, -1, NaN, Infinity]) {
    const unknown = blackHoleLensModel({ massSolar: mass as number | null, radiusMetres: 27465 });
    assert.equal(unknown.lensing, false); assert.equal(unknown.basis, 'unknown-mass-proxy');
    assert.equal(unknown.schwarzschildRadiusMetres, null); assert.equal(unknown.shadowToDisplayRadius, 1);
  }
  // Disagreeing radius is bounded; missing radius keeps a unit display factor.
  assert.equal(blackHoleLensModel({ massSolar: 9.3, radiusMetres: 1 }).shadowToDisplayRadius, 4);
  assert.equal(blackHoleLensModel({ massSolar: 9.3, radiusMetres: 1e9 }).shadowToDisplayRadius, 1);
  assert.equal(blackHoleLensModel({ massSolar: 9.3, radiusMetres: null }).shadowToDisplayRadius, 1);
  // Recipe path: StellarMass string is not a recorded number.
  assert.equal(stellarRecipe(star('H', { StellarMass: '9.3' }), ADDRESS)!.lens!.lensing, false);
});

test('deflection law: weak-field limit, monotonic, divergent at the photon sphere, finite elsewhere', () => {
  const rsOverBc = 1 / CRITICAL_TO_SCHWARZSCHILD;
  for (const u of [200, 1000]) assert.ok(Math.abs(lensDeflection(u) / (2 * rsOverBc / u) - 1) < 0.01);
  let previous = Infinity;
  for (let u = 1.0001; u < 500; u *= 1.05) {
    const a = lensDeflection(u);
    assert.ok(Number.isFinite(a) && a > 0 && a <= previous + 1e-12, 'u=' + u); previous = a;
  }
  assert.ok(lensDeflection(1.001) > 6); assert.equal(lensDeflection(1), Infinity); assert.equal(lensDeflection(NaN), Infinity);
  assert.ok(Math.abs(einsteinImpact(2, 50) - Math.sqrt(2 * rsOverBc * 2 * 50)) < 1e-12);
  assert.equal(einsteinImpact(0, 50), 0); assert.ok(lensExtent(1, 1e-6) >= 4);
});

test('lens pass shares the CPU deflection constants and draws only behind scene geometry', () => {
  const sky = { texture: new THREE.CubeTexture(), bytes: 0, dispose() {} };
  const lens = createBlackHoleLens(sky, { fullscreen: false, reversedDepth: true });
  const material = lens.mesh.material as THREE.ShaderMaterial;
  for (const value of Object.values(LENS_SHADER_CONSTANTS)) assert.ok(material.fragmentShader.includes(value.toFixed(8)));
  assert.equal(material.uniforms.lensFarZ.value, 0, 'reversed depth clears to 0');
  assert.equal(createBlackHoleLens(sky, { fullscreen: true, reversedDepth: false }).mesh.material instanceof THREE.ShaderMaterial, true);
  assert.equal(material.depthTest, true); assert.equal(material.depthWrite, false); assert.equal(material.transparent, true);
  assert.equal(material.depthFunc, THREE.LessEqualDepth); assert.equal(lens.mesh.renderOrder, -1); assert.equal(lens.mesh.frustumCulled, false);
  const camera = new THREE.PerspectiveCamera(48, 1.6, 0.1, 2000);
  camera.position.set(0, 0, 40); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
  assert.equal(lens.update(camera, new THREE.Vector3(0, 0, 0), 1, 900, 1.22), true);
  const rect = material.uniforms.lensRect.value as THREE.Vector4;
  assert.ok(rect.x <= 0 && rect.z >= 0 && rect.y <= 0 && rect.w >= 0 && rect.x >= -1 && rect.w <= 1);
  assert.equal(material.uniforms.lensDistance.value, 40);
  // Behind the camera and far beyond the lens field: no pass.
  assert.equal(lens.update(camera, new THREE.Vector3(0, 0, 4000), 1, 900, 1.22), false);
  // A REAL-size stellar hole at orrery distance is sub-pixel: skipped.
  assert.equal(lens.update(camera, new THREE.Vector3(0, 0, 0), 1e-9, 900, 1.22), false);
  // Camera inside the lens field: full-screen bounds.
  camera.position.set(0, 0, 3); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  assert.equal(lens.update(camera, new THREE.Vector3(0, 0, 0), 1, 900, 1.22), true);
  assert.deepEqual(rect.toArray(), [-1, -1, 1, 1]);
  let freed = 0; lens.mesh.geometry.addEventListener('dispose', () => freed++); material.addEventListener('dispose', () => freed++);
  lens.dispose(); assert.equal(freed, 2);
});

test('scene starfield generator is unchanged, so the lens deflects the same stars', () => {
  const positions = backgroundStarPositions();
  let seed = 123456;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; };
  for (let i = 0; i < 30; i += 3) {
    const phi = 2 * Math.PI * random(), z = 2 * random() - 1, radial = Math.sqrt(1 - z * z), r = 500 + 500 * random();
    assert.ok(Math.abs(positions[i] - r * radial * Math.cos(phi)) < 1e-3);
    assert.ok(Math.abs(positions[i + 2] - r * z) < 1e-3);
  }
  assert.equal(positions.length, 2200 * 3);
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  // M3 P3.5: no scene lights at all; black holes emit nothing in the shared
  // physical radiometry (tests/physicalLighting.test.ts).
  assert.doesNotMatch(scene, /new THREE\.PointLight/, 'black holes (and all stars) add no scene light');
  // M3 P9 Phase B: the lens source moved into the shared background
  // controller. Classic mode still deflects exactly these stars; the orrery
  // takes its lens cube from the same controller as the visible background.
  const sky = readFileSync(new URL('../src/rendering/sceneSky.ts', import.meta.url), 'utf8');
  // P9 C1: the production default of the (test-seam) legacy lens factory is
  // still createLensSky, called with the same star positions.
  assert.match(sky, /legacyLens \?\? createLensSky/);
  assert.match(sky, /makeLegacyLens\(renderer, backgroundStarPositions\(\)/);
  assert.match(scene, /sceneSky\.lensSky\(\)/);
});

test('black-hole capture material is opaque, unlit and marks only the unknown-mass proxy', () => {
  for (const [scan, proxy] of [[{ StellarMass: 9.3, Radius: 27465 }, 0], [{ Radius: 27465 }, 1]] as const) {
    const recipe = stellarRecipe(star('H', scan), ADDRESS)!;
    for (const material of [new THREE.MeshBasicMaterial(), new THREE.MeshStandardMaterial()]) {
      configureStellarMaterial(material, recipe);
      const shader = { uniforms: {}, vertexShader: THREE.ShaderLib[material instanceof THREE.MeshBasicMaterial ? 'basic' : 'standard'].vertexShader,
        fragmentShader: THREE.ShaderLib[material instanceof THREE.MeshBasicMaterial ? 'basic' : 'standard'].fragmentShader } as THREE.WebGLProgramParametersWithUniforms;
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
      assert.equal(shader.uniforms.blackHoleProxy.value, proxy);
      assert.ok(shader.fragmentShader.includes('#include <logdepthbuf_fragment>'));
      assert.equal(material.color.getHex(), 0); assert.equal(material.toneMapped, false);
      assert.equal(material.depthWrite, true); assert.equal(material.transparent, false);
      assert.equal(material.customProgramCacheKey(), BLACK_HOLE_MATERIAL_VERSION);
    }
  }
  const texture = createStellarTexture(stellarRecipe(star('SupermassiveBlackHole', { StellarMass: 4e6 }), ADDRESS)!, () => {}, 16);
  assert.equal(texture.image.width, 1); assert.equal(texture.userData.stellarState, 'ready'); texture.dispose();
  const effects = createStellarEffects(stellarRecipe(star('H', { StellarMass: 9.3 }), ADDRESS)!);
  let meshes = 0; effects.group.traverse(o => { if (o instanceof THREE.Mesh) meshes++; });
  assert.equal(meshes, 0, 'no corona, disk or jet is drawn for a black hole'); effects.dispose();
});

test('young photospheres are original, seamless, deterministic and distinct between TTS and AeBe', () => {
  for (const family of ['TTS', 'AeBe'] as const) for (let variant = 0; variant < 3; variant++) {
    for (const v of [0, 0.21, 0.5, 0.93, 1]) assert.equal(stellarPixel(family, variant, 0, v), stellarPixel(family, variant, 1, v));
    for (const u of [0, 0.4, 0.8]) for (const v of [0, 1]) assert.deepEqual(stellarSample(family, variant, u, v), stellarSample(family, variant, 0, v));
  }
  const tts = bakeStellarMap('TTS', 0, 128, 64), aebe = bakeStellarMap('AeBe', 0, 128, 64);
  assert.deepEqual(tts, bakeStellarMap('TTS', 0, 128, 64));
  assert.notDeepEqual(tts, bakeStellarMap('T', 0, 128, 64)); assert.notDeepEqual(aebe, bakeStellarMap('A', 0, 128, 64));
  const values = (map: Uint8Array) => Array.from(map.filter((_, i) => i % 4 === 0)).sort((a, b) => a - b);
  const spread = (sorted: number[]) => sorted[Math.floor(sorted.length * 0.95)] - sorted[Math.floor(sorted.length * 0.05)];
  const ttsValues = values(tts), aebeValues = values(aebe);
  assert.ok(spread(ttsValues) > spread(aebeValues), 'AeBe surface is deliberately restrained');
  // T Tauri spots come only from the live active regions now; the
  // map carries no baked starspots (one spot system), so no umbra-dark texels remain.
  assert.equal(ttsValues.filter(v => v < 80).length, 0, 'TTS map has no baked spots');
  assert.equal(aebeValues.filter(v => v < 80).length, 0, 'AeBe has no starspots');
  assert.ok(tts.every((n, i) => i % 4 !== 3 || n === 255));
  assert.deepEqual(stellarSample('H', 0, 0.3, 0.4), [0, 0, 0]);
});

test('illustrative environments are deterministic, include diskless/weak cases and keep TTS/AeBe distinct', () => {
  const recipeFor = (type: string, id: number, scan: Record<string, unknown> = {}) => stellarRecipe(star(type, scan, id), ADDRESS, false, true)!;
  const seen = { TTS: new Set<string>(), AeBe: new Set<string>() };
  for (let id = 0; id < 300; id++) for (const type of ['TTS', 'AeBe'] as const) {
    const env = youngStarEnvironment(recipeFor(type, id))!;
    assert.deepEqual(env, youngStarEnvironment(recipeFor(type, id)));
    assert.equal(env.illustrative, true); seen[type].add(env.morphology);
    if (env.morphology === 'diskless') { assert.equal(env.innerRadius, 0); assert.equal(env.funnels, 0); }
    else { assert.ok(env.outerRadius > env.innerRadius && env.innerRadius > 1); }
    if (type === 'AeBe') { assert.equal(env.funnels, 0); assert.equal(env.outflow, false); }
    if (env.funnels) assert.equal(env.morphology, 'classical-disk');
  }
  assert.deepEqual([...seen.TTS].sort(), ['classical-disk', 'diskless', 'weak-disk']);
  assert.deepEqual([...seen.AeBe].sort(), ['cleared', 'flared-rim', 'ring-gap', 'spiral-shadow']);
  assert.equal(youngStarEnvironment(recipeFor('G', 1)), null);
  // Kepler period only when both mass and radius are recorded.
  const known = youngStarEnvironment(recipeFor('AeBe', 3, { StellarMass: 2.4, Radius: 1.74e9 }))!;
  assert.equal(known.periodBasis, 'kepler-at-schematic-rim');
  const rim = known.innerRadius * 1.74e9;
  assert.ok(Math.abs(known.innerPeriodSec - 2 * Math.PI * Math.sqrt(rim ** 3 / (1.3271244e20 * 2.4))) < 1e-6);
  assert.equal(youngStarEnvironment(recipeFor('AeBe', 3, { StellarMass: 2.4 }))!.periodBasis, 'illustrative-default');
  const env = youngStarEnvironment(recipeFor('TTS', 4))!;
  assert.deepEqual(youngDiskPhase(env, 1.7e12, 1), youngDiskPhase(env, 1.7e12, 1));
  assert.equal(youngDiskPhase(env, 1.7e12, 0).shearSpan, 0, 'extreme warp settles clump shear');
  assert.ok(Math.abs(youngDiskPhase(env, 1.7e12, 1).shearSpan) <= Math.PI + 1e-12);
});

test('environment geometry is optional, depth-safe, LOD-limited and fully disposed', () => {
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 1000); camera.position.set(0, 20, 60); camera.lookAt(0, 0, 0);
  let checked = 0;
  for (let id = 0; id < 40 && checked < 3; id++) {
    const recipe = stellarRecipe(star('TTS', { RotationPeriod: 267840, AxialTilt: 0.2 }, id), ADDRESS, false, true)!;
    const env = youngStarEnvironment(recipe)!;
    if (env.morphology !== 'classical-disk') continue;
    checked++;
    const effects = createStellarEffects(recipe);
    assert.ok(effects.extent >= env.outerRadius, 'camera framing includes the schematic disk');
    const materials = new Set<THREE.Material>(), geometries = new Set<THREE.BufferGeometry>();
    effects.group.traverse(o => { if (o instanceof THREE.Mesh) { materials.add(o.material); geometries.add(o.geometry); } });
    for (const material of materials) { assert.equal(material.depthTest, true); assert.equal(material.depthWrite, false); assert.equal(material.transparent, true); }
    effects.setEnvironmentFit({ status: 'compressed', scale: 0.6, outerLimit: null, visibleOuter: 6, limitedBy: 'test orbit' });
    effects.update(1.7e12, 1000, camera, 900);
    const sheets: THREE.Mesh[] = [];
    // Third pass A1: emitters (funnels, gas, rim, outflow) draw first at 1; the sheets are ordered 2-4.
    effects.group.traverse(o => { if (o instanceof THREE.Mesh && o.renderOrder >= 2 && o.renderOrder <= 4) sheets.push(o); });
    assert.equal(sheets.length, 3);
    const above = sheets.map(s => s.renderOrder).join();
    camera.position.set(0, -20, 60); camera.lookAt(0, 0, 0); effects.update(1.7e12, 1000, camera, 900);
    assert.notEqual(sheets.map(s => s.renderOrder).join(), above, 'sheet order follows the camera side');
    camera.position.set(0, 20, 60); camera.lookAt(0, 0, 0);
    // Gated by the disk's own projected radius (visibleOuter 6 R), not the
    // photosphere's: a 1 px star still shows a 6 px disk; 0.3 px -> 1.8 px hides.
    assert.equal(effects.setDetail(1), 0); assert.ok(sheets.every(s => s.visible), 'resolvable disk around a sub-LOD star');
    assert.ok(Math.abs(effects.environmentPixels - 6) < 1e-9);
    effects.setDetail(0.3); assert.ok(sheets.every(s => !s.visible), 'unresolvable disk is not drawn');
    let freed = 0, owned = materials.size + geometries.size;
    for (const r of [...materials, ...geometries]) r.addEventListener('dispose', () => freed++);
    effects.dispose(); effects.dispose(); assert.equal(freed, owned);
  }
  assert.equal(checked, 3);
  // Toggle off: the same star draws only its photosphere effects.
  const plain = createStellarEffects(stellarRecipe(star('TTS', {}, 1), ADDRESS)!);
  assert.equal(plain.environment, null); assert.equal(plain.extent, 1.32); plain.dispose();
});
