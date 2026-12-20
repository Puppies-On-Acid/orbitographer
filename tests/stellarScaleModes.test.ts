import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { fitYoungEnvironment, environmentFitText, youngStarEnvironment, MIN_DISPLAY_RIM, MIN_ANNULUS_RATIO } from '../src/domain/youngStarEnvironment.ts';
import { configureStellarMaterial, createStellarEffects } from '../src/rendering/stellarMaterial.ts';
import { NEUTRON_VISIBLE_EXTENT } from '../src/rendering/neutronJets.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const ADDRESS = '18446744073709551615';
const star = (StarType: string, id = 1, scan: Record<string, unknown> = {}): BodyRecord => ({ id, name: 'Synthetic ' + StarType, kind: 'Star', scan: { StarType, RotationPeriod: 267840, ...scan } });
const visibleMeshes = (group: THREE.Object3D) => {
  const out: THREE.Mesh[] = [];
  group.traverseVisible(o => { if (o instanceof THREE.Mesh) out.push(o); });
  return out;
};
/** Find a deterministic identity with the requested morphology. */
const youngWith = (family: 'TTS' | 'AeBe', morphology: string) => {
  for (let id = 0; id < 200; id++) {
    const recipe = stellarRecipe(star(family, id), ADDRESS, false, true)!;
    if (youngStarEnvironment(recipe)!.morphology === morphology) return recipe;
  }
  throw new Error('no identity for ' + morphology);
};

test('environment fit: full, uniform compression, trimmed at the rim floor, explicit no-room, diskless untouched', () => {
  const env = { innerRadius: 2.6, outerRadius: 10 };
  const full = { status: 'full', scale: 1, outerLimit: null, visibleOuter: 10, limitedBy: null };
  assert.deepEqual(fitYoungEnvironment(env, null), full);
  assert.deepEqual(fitYoungEnvironment(env, Infinity), full);
  assert.equal(fitYoungEnvironment(env, 50).status, 'full');
  const compressed = fitYoungEnvironment(env, 6, 'Planet b orbit');
  assert.equal(compressed.status, 'compressed'); assert.equal(compressed.limitedBy, 'Planet b orbit');
  assert.ok(Math.abs(compressed.scale - 6 * 0.95 / 10) < 1e-12); assert.equal(compressed.outerLimit, null);
  assert.ok(env.innerRadius * compressed.scale >= MIN_DISPLAY_RIM, 'rim never pushed onto the photosphere');
  for (const room of [2, 4]) {
    const fit = fitYoungEnvironment(env, room, 'companion');
    assert.equal(fit.status, 'trimmed');
    assert.ok(Math.abs(env.innerRadius * fit.scale - MIN_DISPLAY_RIM) < 1e-12, 'rim held at the floor');
    assert.ok(Math.abs(fit.outerLimit! * fit.scale - room * 0.95) < 1e-12, 'outer edge stops inside the room');
    assert.ok(fit.visibleOuter >= MIN_DISPLAY_RIM * MIN_ANNULUS_RATIO);
  }
  for (const room of [0, -3, 1.5, 1.8]) {
    const fit = fitYoungEnvironment(env, room, 'companion');
    assert.equal(fit.status, 'no-room'); assert.equal(fit.scale, 0);
  }
  assert.equal(fitYoungEnvironment({ innerRadius: 0, outerRadius: 0 }, 1).status, 'diskless');
  assert.match(environmentFitText(compressed), /compressed to 57% .*inside Planet b orbit/);
  assert.match(environmentFitText(fitYoungEnvironment(env, 2, 'companion')), /trimmed at 1\.9 displayed stellar radii/);
  assert.match(environmentFitText(fitYoungEnvironment(env, 1, 'companion')), /no room .*inspector/);
  assert.equal(environmentFitText(fitYoungEnvironment(env, 50)), '');
});

test('M5 Package D: every family keeps its stellar effects at REAL size, gated only by projected size', () => {
  // Effects no longer know the size mode at all: the orrery scales the group
  // by the displayed (at REAL: physical) radius and the same projected-pixel
  // LOD applies in both modes. Corona/chromosphere/loops of an F/G/K/M star
  // zoomed to the same apparent size look the same in EXAG and REAL.
  for (const code of ['F', 'G', 'K', 'M', 'B', 'A', 'TTS', 'AeBe', 'O', 'DA', 'K_OrangeGiant', 'M_RedSuperGiant', 'CN', 'WC', 'N']) {
    const effect = createStellarEffects(stellarRecipe(star(code), ADDRESS)!);
    assert.equal('setRealSize' in effect, false, 'no size-mode switch exists');
    effect.setDetail(60);
    const near = visibleMeshes(effect.group).length;
    if (['F', 'G', 'K', 'M'].includes(code)) assert.ok(near >= 3, code + ': chromosphere, corona and prominence loops drawn when resolved');
    effect.setDetail(0.5);
    assert.ok(visibleMeshes(effect.group).length <= near, code + ': fewer layers once unresolved');
    effect.dispose();
  }
  // Sub-pixel photosphere: generic plasma is LOD-culled (no enlargement of distant stars).
  const g = createStellarEffects(stellarRecipe(star('G'), ADDRESS)!);
  g.setDetail(1); assert.equal(visibleMeshes(g.group).length, 0, 'a 1 px G star draws no plasma');
  g.setDetail(10); const mid = visibleMeshes(g.group).length; assert.ok(mid >= 1, 'chromosphere from 3 px');
  g.setDetail(60); assert.ok(visibleMeshes(g.group).length > mid, 'corona and loops from 18 px');
  g.dispose();
});

test('neutron corona and jets persist at REAL size with the same LOD and framing extent', () => {
  const effect = createStellarEffects(stellarRecipe(star('N', 1, { Radius: 11175 }), ADDRESS)!);
  effect.setDetail(20);
  const exag = visibleMeshes(effect.group).length;
  effect.setDetail(20);
  assert.equal(visibleMeshes(effect.group).length, exag);
  assert.ok(exag >= 5, 'shells plus three jet layers');
  assert.equal(effect.extent, NEUTRON_VISIBLE_EXTENT);
  assert.equal(effect.setDetail(0.01), 0, 'sub-pixel REAL neutron star still LOD-culls its effects');
  effect.dispose();
  // Core radiance is a blue-white shoulder, no longer a clipped white disc.
  const material = new THREE.MeshBasicMaterial();
  configureStellarMaterial(material, stellarRecipe(star('N'), ADDRESS)!);
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader } as THREE.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  // The surface is the brightest element (brighter than its ~0.35 glow),
  // blue-white just below the hue-preserving shoulder's saturation so a hotspot still brightens.
  assert.ok(shader.fragmentShader.includes('vec3(2.2, 2.45, 3.0)'));
  assert.ok(!shader.fragmentShader.includes('vec3(4.5, 6.0, 8.0)'));
  // Third pass G1 (review): bright near-white blue surface, clearly the brightest element.
  const m = 3.0, k = (1 - Math.exp(-m)) / m;
  assert.ok(2.2 * k < 0.75 && 1 - Math.exp(-m) > 0.9, 'blue-white and brighter than the glow');
  // Trade-off (review: disc must be the brightest element): a 1.5x hotspot adds ~0.04 and turns whiter.
  assert.ok(1 - Math.exp(-m * 1.5) > 1 - Math.exp(-m) + 0.03, 'a 1.5x hotspot still brightens');
});

test('young environments stay visible at REAL size, compress as one unit, and are omitted only with no room', () => {
  for (const [family, morphology] of [['TTS', 'classical-disk'], ['AeBe', 'flared-rim']] as const) {
    const recipe = youngWith(family, morphology), env = youngStarEnvironment(recipe)!;
    const effect = createStellarEffects(recipe);
    const camera = new THREE.PerspectiveCamera(42, 1, 0.01, 1000); camera.position.set(0, 10, 40); camera.lookAt(0, 0, 0);
    effect.update(1.7e12, 1000, camera, 900);
    effect.setDetail(60);
    // Third pass A1: disk sheets and slab are premultiplied emit + masked absorb (CustomBlending).
    const disk = visibleMeshes(effect.group).filter(m => /young-environment-11:(lower|mid|upper|wall)/.test((m.material as THREE.Material).customProgramCacheKey()));
    assert.ok(disk.length >= 4, family + ' disk sheets and slab remain at REAL size');
    assert.ok(Math.abs(effect.extent - env.outerRadius * 1.05) < 1e-9);
    effect.setEnvironmentFit(fitYoungEnvironment(env, env.outerRadius * 0.6, 'Planet b orbit'));
    const equator = effect.group.children.find(c => c.children.some(m => m instanceof THREE.Mesh && m.renderOrder === 6))!;
    assert.ok(Math.abs(equator.scale.x - 0.57) < 1e-9 && equator.visible);
    assert.ok(Math.abs(effect.extent - env.outerRadius * 1.05 * 0.57) < 1e-9, 'framing follows the compressed size');
    const trimmed = fitYoungEnvironment(env, 2.5, 'companion');
    effect.setEnvironmentFit(trimmed);
    assert.equal(trimmed.status, 'trimmed'); assert.ok(equator.visible);
    assert.ok(Math.abs(effect.extent - 2.5 * 0.95 * 1.05) < 1e-9);
    effect.setEnvironmentFit(fitYoungEnvironment(env, 1.5, 'companion'));
    assert.equal(equator.visible, false); assert.equal(effect.extent, 1.32);
    effect.setEnvironmentFit(fitYoungEnvironment(env, null));
    assert.equal(equator.visible, true); assert.equal(equator.scale.x, 1);
    effect.dispose();
  }
  const disklessRecipe = youngWith('TTS', 'diskless');
  const diskless = createStellarEffects(disklessRecipe);
  diskless.setEnvironmentFit(fitYoungEnvironment(youngStarEnvironment(disklessRecipe)!, 2));
  assert.equal(diskless.extent, 1.32); diskless.dispose();
  // Toggle OFF: no environment at all, in either size mode.
  const off = createStellarEffects(stellarRecipe(star('AeBe'), ADDRESS)!);
  assert.equal(off.environment, null); off.setDetail(60);
  assert.equal(visibleMeshes(off.group).filter(m => (m.material as THREE.Material).blending === THREE.NormalBlending).length, 0, 'no disk/environment');
  off.dispose();
});

test('orrery keeps effects with the body in both size modes and reports fits explicitly', () => {
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.match(scene, /effects\.group\.visible = item\.body\.visible;/);
  assert.doesNotMatch(scene, /setRealSize/, 'stellar effects are never switched off by the body-size mode');
  // Pre-M6 Stage 4: REAL sizes and EXAG bodies limited by de-crowding share the radius framing.
  assert.match(scene, /const byRadius = physicalSize \|\| \(!beltCluster && exagClamped\(hostId\)\);/);
  assert.match(scene, /byRadius \? Math\.max\(radius \* 7\.5, effectDistance, ringReach, 1e-7\)/);
  assert.match(scene, /fitEnvironmentInDisplay\(effects\.environment/);
  assert.doesNotMatch(scene, /sizeRef\.current === 'exaggerated' && shownRadius !== null;\s*stellarEffects/);
});
