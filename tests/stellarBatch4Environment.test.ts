import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { evolvedStarEnvironment } from '../src/domain/evolvedStarEnvironment.ts';
import { ATTACHED_MIN_OUTER, environmentFitText, fitEnvironmentInDisplay, fitYoungEnvironment } from '../src/domain/youngStarEnvironment.ts';
import { createStellarEffects } from '../src/rendering/stellarMaterial.ts';
import { createEvolvedEnvironment } from '../src/rendering/evolvedStarEnvironment.ts';
import { VOLUME_VERSION, volumeDriftDays } from '../src/rendering/volumetric.ts';

const ADDRESS = '18446744073709551615';
const CODES = ['A_BlueWhiteSuperGiant', 'B_BlueWhiteSuperGiant', 'F_WhiteSuperGiant'] as const;
const EXPECTED = { A_BlueWhiteSuperGiant: 'extended-atmosphere', B_BlueWhiteSuperGiant: 'radiative-wind', F_WhiteSuperGiant: 'atmospheric-haze' } as const;
const recipe = (StarType: string, id = 1, young = false, evolved = true, scan: Record<string, unknown> = {}) =>
  stellarRecipe({ id, name: 'x', kind: 'Star', scan: { StarType, SurfaceTemperature: 9000, RotationPeriod: 9e5, AxialTilt: 0.2, ...scan } }, ADDRESS, false, young, evolved)!;
const volumesOf = (group: THREE.Object3D) => { const out: THREE.Mesh[] = []; group.traverse(o => { if (o instanceof THREE.Mesh && (o.material as THREE.Material).customProgramCacheKey().startsWith(VOLUME_VERSION + ':')) out.push(o); }); return out; };
const fakeShader = (material: THREE.Material) => {
  const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <opaque_fragment>' };
  material.onBeforeCompile(shader as never, null as never);
  return shader;
};

test('supergiant environments are default OFF, share the evolved-star toggle, ignore the young-star toggle', () => {
  for (const code of CODES) {
    assert.equal(recipe(code, 1, false, false).environment, false, code + ' default OFF');
    assert.equal(recipe(code, 1, true, false).environment, false, 'young toggle does not enable ' + code);
    assert.equal(recipe(code, 1, false, true).environment, true);
    const off = createStellarEffects(recipe(code, 1, false, false));
    assert.equal(volumesOf(off.group).length, 0, 'toggle OFF adds no volume'); off.dispose();
  }
  // Ordinary A/B/F never gain an environment from the toggle.
  for (const code of ['A', 'B', 'F']) assert.equal(recipe(code, 1, false, true).environment, false);
});

test('morphology per class: deterministic, attached, illustrative, seeded strength, temperature-led colour', () => {
  for (const code of CODES) {
    const densities = new Set<number>();
    for (let id = 0; id < 60; id++) {
      const r = recipe(code, id), env = evolvedStarEnvironment(r)!;
      assert.deepEqual(env, evolvedStarEnvironment(r), 'deterministic');
      assert.equal(env.morphology, EXPECTED[code]); assert.equal(env.illustrative, true);
      assert.equal(env.innerRadius, 1, 'attached at the photosphere');
      assert.ok(env.outerRadius > 2 && env.outerRadius < 4, 'schematic, compact extent');
      assert.equal(env.colors.inner, r.color, 'starts from the temperature-led display colour');
      assert.match(env.label, /schematic/); assert.match(env.label, /no .*(mass-loss|wind).* recorded/);
      assert.doesNotMatch(env.label, /\bmeasured\b(?! )/);
      densities.add(env.density);
    }
    assert.ok(densities.size > 10, code + ' strength varies by identity');
  }
  // A Wolf–Rayet wind stays the denser wind; the B wind is the only emitting supergiant layer.
  const b = evolvedStarEnvironment(recipe('B_BlueWhiteSuperGiant'))!;
  assert.equal(b.emission, true);
  assert.equal(evolvedStarEnvironment(recipe('A_BlueWhiteSuperGiant'))!.emission, false);
  assert.ok(b.density < 0.15 / 0.75, 'B wind density below the Wolf–Rayet wind volume density (0.15)');
  // Earlier families keep their own models (no supergiant morphologies leak).
  for (let id = 0; id < 40; id++) for (const code of ['CN', 'WC', 'MS']) {
    assert.ok(!['extended-atmosphere', 'radiative-wind', 'atmospheric-haze'].includes(evolvedStarEnvironment(recipe(code, id))!.morphology));
  }
});

test('attached orrery fit: never compressed, trimmed to the room, explicit no-room; text says trimmed', () => {
  const env = { innerRadius: 1, outerRadius: 3.4 };
  assert.equal(fitYoungEnvironment(env, null).status, 'full');
  assert.equal(fitYoungEnvironment(env, 10).status, 'full');
  const trimmed = fitYoungEnvironment(env, 2.5, 'the separation from X');
  assert.equal(trimmed.status, 'trimmed'); assert.equal(trimmed.scale, 1, 'attached layers keep their true scale');
  assert.equal(trimmed.attached, true); assert.ok(Math.abs(trimmed.visibleOuter - 2.375) < 1e-9);
  assert.match(environmentFitText(trimmed), /trimmed at 2\.4 displayed stellar radii to stay inside the separation from X/);
  assert.doesNotMatch(environmentFitText(trimmed), /minimum rim/);
  // An attached atmosphere is part of the star; with little room
  // it is trimmed to a soft limb, never withheld.
  const none = fitYoungEnvironment(env, ATTACHED_MIN_OUTER / 0.95 - 0.01, 'Y');
  assert.equal(none.status, 'trimmed'); assert.ok(none.visibleOuter >= 1.12 && none.visibleOuter < ATTACHED_MIN_OUTER);
  // Detached environments keep their accepted rim/compression rule.
  assert.equal(fitYoungEnvironment({ innerRadius: 3.6, outerRadius: 5.2 }, 5).status, 'compressed');
  // LOG/EXAG convention: may cross planetary orbit paths, never a companion.
  const crossing = fitEnvironmentInDisplay(env, { orbit: 2, orbitBody: 'World 1’s orbit', companion: null, companionBody: null }, true);
  assert.equal(crossing.status, 'full'); assert.equal(crossing.crossesOrbits, true);
  assert.equal(fitEnvironmentInDisplay(env, { orbit: 2, orbitBody: 'w', companion: 2, companionBody: 'c' }, true).status, 'trimmed');
});

test('one depth-safe volume per supergiant: REAL-size visible, own-size LOD, fit-aware, disposed', () => {
  for (const code of CODES) {
    const r = recipe(code), env = evolvedStarEnvironment(r)!;
    const effects = createStellarEffects(r);
    const volumes = volumesOf(effects.group);
    assert.equal(volumes.length, 1, code + ': one continuous volume, no nested shells, no WR wind');
    const m = volumes[0].material as THREE.MeshBasicMaterial;
    assert.equal(m.depthTest, true); assert.equal(m.depthWrite, false);
    assert.equal(m.blending, THREE.CustomBlending); assert.equal(m.blendSrc, THREE.OneFactor, 'premultiplied');
    assert.equal((volumes[0].geometry as THREE.SphereGeometry).parameters.radius, env.outerRadius);
    assert.ok(Math.abs(effects.extent - Math.max(1.32, env.outerRadius * 1.05)) < 1e-9);
    effects.setDetail(60);
    assert.ok(volumes[0].visible, 'environment drawn in both size modes');
    effects.setDetail(1.5); assert.ok(volumes[0].visible, 'a 1.5 px star still shows a resolvable layer');
    effects.setDetail(0.5); assert.equal(volumes[0].visible, false, 'unresolvable: not drawn');
    effects.setDetail(60);
    const frame = volumes[0].parent!;
    effects.setEnvironmentFit(fitYoungEnvironment(env, 2.2, 'companion'));
    assert.ok(frame.visible); assert.equal(frame.scale.x, 1);
    const shader = fakeShader(m);
    assert.ok(Math.abs((shader.uniforms.volLimit.value as number) - 2.09) < 1e-9, 'soft outer trim reaches the shader');
    effects.setEnvironmentFit(fitYoungEnvironment(env, 1.2, 'companion'));
    assert.equal(frame.visible, true, 'item 13: attached layers stay as a soft limb (never withheld)');
    let freed = 0; const owned = new Set<{ addEventListener: (e: string, f: () => void) => void }>();
    for (const mesh of volumesOf(effects.group)) { owned.add(mesh.material as never); owned.add(mesh.geometry as never); }
    for (const o of owned) o.addEventListener('dispose', () => freed++);
    effects.dispose(); assert.equal(freed, owned.size);
  }
});

test('flow is independent of photospheric rotation, repeatable on seek, settles at extreme warp', () => {
  const camera = new THREE.PerspectiveCamera(); camera.position.set(0, 0, 40); camera.updateMatrixWorld();
  for (const code of CODES) {
    const r = recipe(code), effects = createStellarEffects(r);
    const volume = volumesOf(effects.group)[0];
    const frame = volume.parent!.parent!;
    const t0 = Date.UTC(2026, 10, 18), t1 = t0 + 3 * 3600000;
    effects.update(t0, 1, camera, 900);
    const q0 = frame.quaternion.clone(), cycle0 = fakeShader(volume.material as THREE.Material).uniforms.volCycle.value;
    effects.update(t1, 1, camera, 900);
    assert.ok(frame.quaternion.equals(q0), code + ': environment frame follows tilt only, not the photosphere spin');
    effects.update(t0, 1, camera, 900);
    assert.equal(fakeShader(volume.material as THREE.Material).uniforms.volCycle.value, cycle0, 'seek back is exact');
    effects.dispose();
  }
  // Cadence: B wind flows in hours, A/F layers drift over days/weeks.
  assert.ok(volumeDriftDays('radiative-wind') < 1 && volumeDriftDays('extended-atmosphere') > 1 && volumeDriftDays('atmospheric-haze') > volumeDriftDays('extended-atmosphere'));
  const view = (code: string) => createEvolvedEnvironment(evolvedStarEnvironment(recipe(code))!);
  const b = view('B_BlueWhiteSuperGiant'), a = view('A_BlueWhiteSuperGiant');
  const cycle = (v: ReturnType<typeof view>, motion: number) => { v.update(Date.UTC(2026, 10, 18, 5), camera, 1, 80, motion); return fakeShader(v.meshes[0].material as THREE.Material).uniforms.volCycle.value as number; };
  assert.equal(cycle(b, 0), 0, 'fast B wind settles at 100,000x (no strobing)');
  assert.notEqual(cycle(b, 1), 0);
  assert.equal(cycle(a, 0), cycle(a, 1), 'slow A atmosphere keeps its exact UTC drift');
  assert.ok(Number.isFinite(cycle(b, 1)));
  // Camera inside a supergiant layer: it fades out instead of veiling the view.
  const fade = (v: ReturnType<typeof view>, distance: number) => { camera.position.set(0, 0, distance); camera.updateMatrixWorld(); v.update(Date.UTC(2026, 10, 18), camera, 1, 80); return fakeShader(v.meshes[0].material as THREE.Material).uniforms.volCameraFade.value; };
  assert.equal(fade(b, 40), 1); assert.equal(fade(b, 3.4 * 0.5), 0); assert.ok((fade(b, 3.4 * 0.85) as number) > 0 && (fade(b, 3.4 * 0.85) as number) < 1);
  const wn = createEvolvedEnvironment({ ...evolvedStarEnvironment(recipe('WC', 3))!, morphology: 'ejecta-nebula', innerRadius: 3.2, outerRadius: 11 });
  assert.equal(fade(wn, 2), 1, 'existing kinds keep their inside-the-volume rendering');
});
