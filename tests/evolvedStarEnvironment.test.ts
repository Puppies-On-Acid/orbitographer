import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { evolvedStarEnvironment } from '../src/domain/evolvedStarEnvironment.ts';
import { fitYoungEnvironment } from '../src/domain/youngStarEnvironment.ts';
import { createStellarEffects } from '../src/rendering/stellarMaterial.ts';
import { createEvolvedEnvironment } from '../src/rendering/evolvedStarEnvironment.ts';

const ADDRESS = '18446744073709551615';
const CODES = ['MS', 'S', 'CS', 'C', 'CN', 'CJ', 'CH', 'CHd', 'W', 'WN', 'WNC', 'WC', 'WO'];
const recipe = (StarType: string, id = 1, young = false, evolved = true) =>
  stellarRecipe({ id, name: 'x', kind: 'Star', scan: { StarType, RotationPeriod: 9e5, AxialTilt: 0.2 } }, ADDRESS, false, young, evolved)!;
const meshesOf = (group: THREE.Object3D) => { const out: THREE.Mesh[] = []; group.traverse(o => { if (o instanceof THREE.Mesh) out.push(o); }); return out; };

test('evolved environments are default OFF and independent of the young-star toggle', () => {
  for (const code of CODES) {
    assert.equal(recipe(code, 1, false, false).environment, false, code + ' default OFF');
    assert.equal(recipe(code, 1, true, false).environment, false, 'young toggle does not enable ' + code);
    assert.equal(recipe(code, 1, false, true).environment, true);
  }
  assert.equal(recipe('TTS', 1, false, true).environment, false, 'evolved toggle does not enable TTS');
  assert.equal(recipe('G', 1, false, true).environment, false);
  assert.equal(recipe('N', 1, false, true).environment, false);
});

test('morphologies are deterministic, chemistry-appropriate, and often empty (nothing invented)', () => {
  const seen: Record<string, Set<string>> = {};
  for (const code of CODES) {
    seen[code] = new Set();
    for (let id = 0; id < 160; id++) {
      const env = evolvedStarEnvironment(recipe(code, id))!;
      assert.deepEqual(env, evolvedStarEnvironment(recipe(code, id)));
      assert.equal(env.illustrative, true); seen[code].add(env.morphology);
      if (env.morphology === 'none') { assert.equal(env.innerRadius, 0); assert.equal(env.outerRadius, 0); }
      else assert.ok(env.outerRadius > env.innerRadius && env.innerRadius > 1.3, code + ' ' + env.morphology);
      if (env.morphology === 'dust-arcs') assert.match(env.label, /no companion is recorded or inferred/);
      if (env.morphology === 'ejecta-nebula') { assert.equal(env.emission, true); assert.match(env.label, /compressed from light-year scale/); }
    }
    assert.ok(seen[code].has('none'), code + ' has a star-only variant');
  }
  for (const code of ['MS', 'S']) assert.deepEqual([...seen[code]].sort(), ['none', 'thin-dust'], 'S stars: sparse dust at most');
  // Wolf-Rayet codes carry no environment preset at all
  // (ejecta nebulae -> separate work; binary dust only from actual companions, windInteractions.ts).
  for (const code of ['W', 'WN', 'WNC', 'WC', 'WO']) assert.deepEqual([...seen[code]], ['none'], code);
  for (const code of CODES) assert.ok(!seen[code].has('dust-arcs') && !seen[code].has('ejecta-nebula'), 'no WR presets');
  for (const code of ['W', 'WN', 'WNC', 'WC', 'WO', 'MS', 'S', 'CH']) assert.ok(!seen[code].has('dusty-envelope'));
  assert.equal(evolvedStarEnvironment(recipe('G')), null);
});

test('environment layers: depth-safe, absorbing dust vs emitting ejecta, REAL-size visible, fit-aware, disposed', () => {
  const find = (code: string, morphology: string) => {
    for (let id = 0; id < 200; id++) if (evolvedStarEnvironment(recipe(code, id))!.morphology === morphology) return recipe(code, id);
    throw new Error(code + ' ' + morphology);
  };
  for (const [code, morphology] of [['CN', 'dusty-envelope'], ['C', 'detached-shell'], ['MS', 'thin-dust'], ['CHd', 'dust-puffs']] as const) {
    const r = find(code, morphology), env = evolvedStarEnvironment(r)!;
    const effects = createStellarEffects(r);
    // Exactly one continuous environment volume (no nested shells); a
    // Wolf�Rayet star additionally carries its own wind volume.
    const volumes = meshesOf(effects.group).filter(m => (m.material as THREE.Material).customProgramCacheKey().startsWith('stellar-volume-17:'));
    const layers = volumes.filter(m => (m.geometry as THREE.SphereGeometry).parameters.radius === env.outerRadius);
    assert.equal(layers.length, 1, code + ' single environment volume');
    assert.equal(volumes.length, code.startsWith('W') ? 2 : 1);
    for (const layer of layers) {
      const m = layer.material as THREE.MeshBasicMaterial;
      assert.equal(m.depthTest, true); assert.equal(m.depthWrite, false); assert.equal(m.blending, THREE.CustomBlending);
      assert.equal(m.blendSrc, THREE.OneFactor, 'premultiplied');
    }
    assert.ok(Math.abs(effects.extent - Math.max(code.startsWith('W') ? 2.6 : 1.32, env.outerRadius * 1.05)) < 1e-9);
    effects.setDetail(60);
    assert.ok(layers.every(l => l.visible), 'environment is not photospheric plasma');
    const frame = layers[0].parent!;
    effects.setEnvironmentFit(fitYoungEnvironment(env, env.outerRadius * 0.5, 'Planet b orbit'));
    assert.ok(frame.scale.x < 1 && frame.visible);
    effects.setEnvironmentFit(fitYoungEnvironment(env, 1.5, 'companion'));
    assert.equal(frame.visible, false);
    let freed = 0; const owned = new Set<{ addEventListener: (e: string, f: () => void) => void }>();
    for (const l of meshesOf(effects.group)) { owned.add(l.material as never); owned.add(l.geometry as never); }
    for (const o of owned) o.addEventListener('dispose', () => freed++);
    effects.dispose(); assert.equal(freed, owned.size);
  }
  // Star-only variants and toggle OFF add no layers.
  const off = createStellarEffects(recipe('CN', 1, false, false));
  assert.equal(meshesOf(off.group).filter(m => (m.material as THREE.Material).customProgramCacheKey().startsWith('stellar-volume-12:')).length, 0);
  off.dispose();
});

test('environment volumes: fit limit/veil reach the shader, drift is repeatable, no nested shells', () => {
  for (const morphology of ['thin-dust', 'detached-shell', 'dusty-envelope', 'dust-puffs'] as const) {
    let r = null;
    for (let id = 0; id < 200 && !r; id++) for (const code of ['MS', 'C', 'CN', 'CHd', 'W', 'WC']) {
      const c = recipe(code, id); if (evolvedStarEnvironment(c)!.morphology === morphology) { r = c; break; }
    }
    const env = evolvedStarEnvironment(r!)!;
    const view = createEvolvedEnvironment(env);
    assert.equal(view.meshes.length, 1, morphology);
    const material = view.meshes[0].material as THREE.MeshBasicMaterial;
    assert.equal(material.depthTest, true); assert.equal(material.depthWrite, false);
    assert.equal(material.blendSrc, THREE.OneFactor, 'premultiplied');
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <opaque_fragment>' };
    material.onBeforeCompile(shader as never, null as never);
    const u = shader.uniforms;
    view.setFit({ status: 'trimmed', scale: 0.5, outerLimit: env.outerRadius * 0.6, visibleOuter: env.outerRadius * 0.3, limitedBy: 'Planet b orbit' });
    assert.equal(u.volLimit.value, env.outerRadius * 0.6); assert.equal(view.group.scale.x, 0.5);
    view.setFit({ ...fitYoungEnvironment(env, env.outerRadius * 4, 'Planet b orbit'), crossesOrbits: true });
    assert.equal(u.volVeil.value, 0.6);
    view.setFit(null);
    assert.equal(u.volVeil.value, 1); assert.ok((u.volLimit.value as number) > 1e5);
    const camera = new THREE.PerspectiveCamera(); camera.position.set(0, 0, 40); camera.updateMatrixWorld();
    view.update(Date.UTC(2026, 0, 1), camera, 1, 80); const a = u.volCycle.value;
    view.update(Date.UTC(2026, 3, 1), camera, 1, 80); assert.notEqual(u.volCycle.value, a);
    view.update(Date.UTC(2026, 0, 1), camera, 1, 80); assert.equal(u.volCycle.value, a, 'seek back is exact');
    assert.match(shader.fragmentShader, /volDensityAt/);
  }
});
