import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { environmentFitText, fitEnvironmentInDisplay, fitYoungEnvironment, youngStarEnvironment } from '../src/domain/youngStarEnvironment.ts';
import type { EnvironmentRoom } from '../src/domain/youngStarEnvironment.ts';
import { createStellarEffects } from '../src/rendering/stellarMaterial.ts';
import { ORBIT_CROSSING_VEIL } from '../src/rendering/youngStarEnvironment.ts';

const TTS = { innerRadius: 2.6, outerRadius: 10 };
const room = (orbit: number | null, companion: number | null = null): EnvironmentRoom =>
  ({ orbit, orbitBody: orbit === null ? null : 'Planet b’s orbit', companion, companionBody: companion === null ? null : 'the separation from Star B' });

test('LOG/EXAG crossing: planet orbits no longer clip or hide the disk; flagged as a display convention', () => {
  // The default LOG/EXAG case that previously reported no-room (~1.6 displayed radii).
  assert.equal(fitEnvironmentInDisplay(TTS, room(1.6), false).status, 'no-room');
  const crossing = fitEnvironmentInDisplay(TTS, room(1.6), true);
  assert.equal(crossing.status, 'full'); assert.equal(crossing.scale, 1); assert.equal(crossing.crossesOrbits, true);
  assert.equal(crossing.limitedBy, null);
  assert.match(environmentFitText(crossing), /across planetary orbit paths.*display convention, not a physical relation/);
  // A planet beyond the drawn disk is not crossed.
  assert.equal(fitEnvironmentInDisplay(TTS, room(40), true).crossesOrbits, false);
  // No planets at all: nothing is crossed.
  assert.equal(fitEnvironmentInDisplay(TTS, room(null), true).crossesOrbits, false);
});

test('companion stars still bound the disk under the crossing convention (never engulfed)', () => {
  for (const [companion, status] of [[6, 'compressed'], [2.5, 'trimmed'], [1.5, 'no-room']] as const) {
    const fit = fitEnvironmentInDisplay(TTS, room(1.6, companion), true);
    assert.equal(fit.status, status, 'companion room ' + companion);
    assert.equal(fit.limitedBy, 'the separation from Star B');
    if (status !== 'no-room') assert.ok(fit.visibleOuter <= companion * 0.95 + 1e-12);
    assert.equal(fit.crossesOrbits, status !== 'no-room');
  }
  // A companion farther than the full disk does not constrain it.
  assert.equal(fitEnvironmentInDisplay(TTS, room(1.6, 50), true).status, 'full');
});

test('other scale combinations keep the existing full/compressed/trimmed/no-room orbit limits', () => {
  for (const orbit of [50, 6, 2.5, 1.5, null]) {
    const before = fitYoungEnvironment(TTS, orbit, orbit === null ? null : 'Planet b’s orbit');
    const after = fitEnvironmentInDisplay(TTS, room(orbit), false);
    assert.deepEqual({ ...after, crossesOrbits: undefined }, { ...before, crossesOrbits: undefined });
    assert.equal(after.crossesOrbits, false);
  }
  // The tighter of orbit and companion wins when crossing is not allowed.
  assert.equal(fitEnvironmentInDisplay(TTS, room(6, 3), false).limitedBy, 'the separation from Star B');
  assert.equal(fitEnvironmentInDisplay(TTS, room(3, 6), false).limitedBy, 'Planet b’s orbit');
  assert.equal(fitEnvironmentInDisplay({ innerRadius: 0, outerRadius: 0 }, room(1.6), true).status, 'diskless');
});

test('crossing veil restrains every disk layer and is removed when not crossing', () => {
  let recipe = null;
  for (let id = 0; id < 200 && !recipe; id++) {
    const r = stellarRecipe({ id, name: 'x', kind: 'Star', scan: { StarType: 'TTS' } }, '42', false, true)!;
    if (youngStarEnvironment(r)!.morphology === 'classical-disk') recipe = r;
  }
  const effects = createStellarEffects(recipe!);
  const shaders: THREE.WebGLProgramParametersWithUniforms[] = [];
  effects.group.traverse(o => {
    if (!(o instanceof THREE.Mesh) || !(o.material as THREE.Material).customProgramCacheKey().startsWith('young-environment-11:')) return;
    const key = (o.material as THREE.Material).customProgramCacheKey();
    if (/funnel|spot|outflow/.test(key)) return;
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader } as THREE.WebGLProgramParametersWithUniforms;
    (o.material as THREE.Material).onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    // Third pass A1: the veil scales coverage (emission and absorption alike).
    assert.ok(shader.fragmentShader.includes('coverage *= diffuseColor.a * diskVeil;'), key);
    shaders.push(shader);
  });
  assert.ok(shaders.length >= 6, 'lower, mid, upper, gas, wall and rim layers');
  effects.setEnvironmentFit(fitEnvironmentInDisplay(youngStarEnvironment(recipe!)!, room(1.6), true));
  assert.ok(shaders.every(s => s.uniforms.diskVeil.value === ORBIT_CROSSING_VEIL));
  assert.ok(ORBIT_CROSSING_VEIL > 0.3 && ORBIT_CROSSING_VEIL < 1);
  effects.setEnvironmentFit(fitEnvironmentInDisplay(youngStarEnvironment(recipe!)!, room(40), false));
  assert.ok(shaders.every(s => s.uniforms.diskVeil.value === 1));
  effects.dispose();
});

test('orrery allows crossing only in LOG/EXAG and strengthens only orbit paths that pass through a crossing disk', () => {
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.match(scene, /allowOrbitCrossing = modeRef\.current === 'logarithmic' && sizeRef\.current === 'exaggerated'/);
  assert.match(scene, /crossingDisks\.some\(disk => Math\.abs\(lineCenter\.distanceTo\(disk\.center\) - ring\.radius\) < disk\.radius\)/);
  assert.match(scene, /line\.renderOrder = crossed \? 7 : 0;\s*material\.opacity = crossed \? Math\.min\(0\.85, material\.userData\.baseOpacity \* ORBIT_CROSSING_LINE_GAIN\) : material\.userData\.baseOpacity/);
  // Companion room is always applied (shared domain rule used by the scene).
  // Item 13: attached atmospheres/winds use the stagnation/Roche fraction; disks/dust keep the 45 % rule.
  assert.match(scene, /environmentRoom\(tree, id, item\.body\.scale\.x, modeRef\.current, limits, starPositions, displayName,\s*attached \? otherId => attachedRoomFraction\(tree, id, otherId, clock\) : undefined\)/);
  const room = readFileSync(new URL('../src/domain/environmentRoom.ts', import.meta.url), 'utf8');
  assert.match(room, /companion: Number\.isFinite\(companion\) \? companion \/ displayed : null/);
});
