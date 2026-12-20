import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { evolvedStarEnvironment } from '../src/domain/evolvedStarEnvironment.ts';
import { fitYoungEnvironment } from '../src/domain/youngStarEnvironment.ts';
import { WHITE_DWARF_CODES } from '../src/domain/whiteDwarfs.ts';
import { createStellarEffects } from '../src/rendering/stellarMaterial.ts';
import { createEvolvedEnvironment } from '../src/rendering/evolvedStarEnvironment.ts';
import { VOLUME_KIND, VOLUME_VERSION, volumeDriftDays } from '../src/rendering/volumetric.ts';

const ADDRESS = '18446744073709551615';
const recipe = (StarType: string, id = 1, flags: { young?: boolean; evolved?: boolean; compact?: boolean } = {}) =>
  stellarRecipe({ id, name: 'x', kind: 'Star', scan: { StarType, SurfaceTemperature: 40000, RotationPeriod: 3e5, AxialTilt: 0.2 } },
    ADDRESS, false, flags.young ?? false, flags.evolved ?? false, flags.compact ?? false)!;
const volumesOf = (group: THREE.Object3D) => { const out: THREE.Mesh[] = []; group.traverse(o => { if (o instanceof THREE.Mesh && (o.material as THREE.Material).customProgramCacheKey().startsWith(VOLUME_VERSION + ':')) out.push(o); }); return out; };
const fakeShader = (material: THREE.Material) => {
  const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <opaque_fragment>' };
  material.onBeforeCompile(shader as never, null as never);
  return shader;
};

test('O wind: default OFF, only the hot & compact toggle enables it; white dwarfs never gain an environment', () => {
  assert.equal(recipe('O').environment, false);
  assert.equal(recipe('O', 1, { young: true, evolved: true }).environment, false, 'young/evolved toggles do not enable the O wind');
  assert.equal(recipe('O', 1, { compact: true }).environment, true);
  const off = createStellarEffects(recipe('O'));
  assert.equal(volumesOf(off.group).length, 0); off.dispose();
  for (const code of WHITE_DWARF_CODES) {
    const all = recipe(code, 3, { young: true, evolved: true, compact: true });
    assert.equal(all.environment, false, code + ': no nebula, disk, jet or envelope');
    assert.equal(evolvedStarEnvironment(all), null);
    const effects = createStellarEffects(all);
    assert.equal(volumesOf(effects.group).length, 0, code + ' adds no volume'); effects.dispose();
  }
  // Earlier families are unaffected by the new toggle.
  for (const code of ['B_BlueWhiteSuperGiant', 'WN', 'M_RedSuperGiant', 'TTS']) assert.equal(recipe(code, 1, { compact: true }).environment, false, code);
  // B dwarfs join the hot-star wind architecture under the same Hot & compact toggle
  // (default OFF); late-B winds are absent (temperature-led), so the layer is often not drawn.
  assert.equal(recipe('B').environment, false);
  assert.equal(recipe('B', 1, { compact: true }).environment, true);
});

test('O wind model: attached, illustrative, seeded strength, thinner than Wolf-Rayet, no invented rates', () => {
  const densities = new Set<number>();
  for (let id = 0; id < 50; id++) {
    const r = recipe('O', id, { compact: true }), env = evolvedStarEnvironment(r)!;
    assert.deepEqual(env, evolvedStarEnvironment(r), 'deterministic');
    assert.equal(env.morphology, 'o-wind'); assert.equal(env.illustrative, true); assert.equal(env.emission, true);
    assert.equal(env.innerRadius, 1, 'attached at the photosphere'); assert.ok(env.outerRadius > 2 && env.outerRadius < 4);
    assert.equal(env.colors.inner, r.color, 'starts from the temperature-led display colour');
    assert.match(env.label, /schematic/); assert.match(env.label, /no wind speed, mass-loss rate, magnetic field or nebula is recorded/);
    assert.ok(env.density < 0.15 / 0.75 * 1.0, 'below the Wolf-Rayet wind volume density');
    densities.add(env.density);
  }
  assert.ok(densities.size > 10, 'strength varies by identity');
  assert.equal(VOLUME_KIND['o-wind'], 13);
  assert.deepEqual([VOLUME_KIND.wind, VOLUME_KIND['radiative-wind'], VOLUME_KIND['plumes-dust']], [0, 8, 12], 'existing kinds keep their ids');
  assert.ok(volumeDriftDays('o-wind') < 1, 'fast line-driven flow cadence (display only)');
});

test('one depth-safe O-wind volume: REAL-size visible, LOD, attached fit, no-room, disposed', () => {
  const r = recipe('O', 1, { compact: true }), env = evolvedStarEnvironment(r)!;
  const effects = createStellarEffects(r);
  const volumes = volumesOf(effects.group);
  assert.equal(volumes.length, 1, 'one continuous volume; not a Wolf-Rayet wind volume');
  const m = volumes[0].material as THREE.MeshBasicMaterial;
  assert.equal(m.depthTest, true); assert.equal(m.depthWrite, false); assert.equal(m.blendSrc, THREE.OneFactor, 'premultiplied');
  effects.setDetail(60); assert.ok(volumes[0].visible);
  effects.setDetail(0.5); assert.equal(volumes[0].visible, false, 'unresolvable: not drawn');
  effects.setDetail(60);
  const frame = volumes[0].parent!;
  effects.setEnvironmentFit(fitYoungEnvironment(env, 2.2, 'companion'));
  assert.ok(frame.visible); assert.equal(frame.scale.x, 1, 'trimmed, never compressed');
  effects.setEnvironmentFit(fitYoungEnvironment(env, 1.2, 'companion'));
  assert.equal(frame.visible, true, 'item 13: attached wind trimmed to a soft limb, never withheld');
  let freed = 0; const owned = new Set<{ addEventListener: (e: string, f: () => void) => void }>();
  for (const mesh of volumesOf(effects.group)) { owned.add(mesh.material as never); owned.add(mesh.geometry as never); }
  for (const o of owned) o.addEventListener('dispose', () => freed++);
  effects.dispose(); assert.equal(freed, owned.size);
});

test('O wind flow: independent of spin, exact on seek, settles at extreme warp, fades with camera inside', () => {
  const camera = new THREE.PerspectiveCamera(); camera.position.set(0, 0, 40); camera.updateMatrixWorld();
  const effects = createStellarEffects(recipe('O', 1, { compact: true }));
  const volume = volumesOf(effects.group)[0], frame = volume.parent!.parent!;
  const t0 = Date.UTC(2026, 10, 18), t1 = t0 + 3 * 3600000;
  effects.update(t0, 1, camera, 900);
  const q0 = frame.quaternion.clone(), cycle0 = fakeShader(volume.material as THREE.Material).uniforms.volCycle.value;
  effects.update(t1, 1, camera, 900);
  assert.ok(frame.quaternion.equals(q0), 'frame follows tilt only');
  effects.update(t0, 1, camera, 900);
  assert.equal(fakeShader(volume.material as THREE.Material).uniforms.volCycle.value, cycle0, 'seek back is exact');
  effects.dispose();
  const view = createEvolvedEnvironment(evolvedStarEnvironment(recipe('O', 1, { compact: true }))!);
  const cycle = (motion: number) => { view.update(Date.UTC(2026, 10, 18, 5), camera, 1, 80, motion); return fakeShader(view.meshes[0].material as THREE.Material).uniforms.volCycle.value as number; };
  assert.equal(cycle(0), 0, 'settles at 100,000x (no strobing)'); assert.notEqual(cycle(1), 0);
  const fade = (distance: number) => { camera.position.set(0, 0, distance); camera.updateMatrixWorld(); view.update(Date.UTC(2026, 10, 18), camera, 1, 80); return fakeShader(view.meshes[0].material as THREE.Material).uniforms.volCameraFade.value; };
  assert.equal(fade(40), 1); assert.equal(fade(3.2 * 0.5), 0, 'camera inside: no full-screen veil');
});
