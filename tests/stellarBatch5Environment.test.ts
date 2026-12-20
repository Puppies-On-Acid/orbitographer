import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { evolvedStarEnvironment } from '../src/domain/evolvedStarEnvironment.ts';
import type { EvolvedMorphology } from '../src/domain/evolvedStarEnvironment.ts';
import { fitYoungEnvironment } from '../src/domain/youngStarEnvironment.ts';
import { createStellarEffects } from '../src/rendering/stellarMaterial.ts';
import { createEvolvedEnvironment, ENVIRONMENT_VOLUME_STYLE } from '../src/rendering/evolvedStarEnvironment.ts';
import { VOLUME_KIND, VOLUME_VERSION, volumeDriftDays } from '../src/rendering/volumetric.ts';

const ADDRESS = '18446744073709551615';
const CODES = ['K_OrangeGiant', 'M_RedGiant', 'M_RedSuperGiant'] as const;
const POOLS: Record<typeof CODES[number], readonly EvolvedMorphology[]> = {
  K_OrangeGiant: ['sparse-outflow', 'none'],
  M_RedGiant: ['molecular-atmosphere', 'molecular-dust', 'none'],
  M_RedSuperGiant: ['supergiant-plumes', 'plumes-dust']
};
const NEW_KINDS = ['sparse-outflow', 'molecular-atmosphere', 'molecular-dust', 'supergiant-plumes', 'plumes-dust'] as const;
const recipe = (StarType: string, id = 1, young = false, evolved = true, address = ADDRESS) =>
  stellarRecipe({ id, name: 'x', kind: 'Star', scan: { StarType, SurfaceTemperature: 3600, RotationPeriod: 9e7, AxialTilt: 0.2 } }, address, false, young, evolved)!;
const volumesOf = (group: THREE.Object3D) => { const out: THREE.Mesh[] = []; group.traverse(o => { if (o instanceof THREE.Mesh && (o.material as THREE.Material).customProgramCacheKey().startsWith(VOLUME_VERSION + ':')) out.push(o); }); return out; };
const fakeShader = (material: THREE.Material) => {
  const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <common>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <opaque_fragment>' };
  material.onBeforeCompile(shader as never, null as never);
  return shader;
};
const find = (code: string, morphology: string) => {
  for (let id = 0; id < 400; id++) if (evolvedStarEnvironment(recipe(code, id))!.morphology === morphology) return recipe(code, id);
  throw new Error(code + ' ' + morphology);
};

test('cool-giant environments are default OFF, share the evolved-star toggle, ignore the young-star toggle', () => {
  for (const code of CODES) for (let id = 0; id < 10; id++) {
    assert.equal(recipe(code, id, false, false).environment, false, code + ' default OFF');
    assert.equal(recipe(code, id, true, false).environment, false, 'young toggle does not enable ' + code);
    assert.equal(recipe(code, id, false, true).environment, true);
    const off = createStellarEffects(recipe(code, id, false, false));
    assert.equal(volumesOf(off.group).length, 0, 'toggle OFF adds no volume'); off.dispose();
  }
  for (const code of ['K', 'M', 'G']) assert.equal(recipe(code, 1, false, true).environment, false, code + ' dwarfs never gain one');
});

test('per-identity morphology pools: dust is never universal; genuine no-environment variants remain', () => {
  for (const code of CODES) {
    const seen = new Map<string, number>();
    for (let a = 0; a < 6; a++) for (let id = 0; id < 80; id++) {
      const r = recipe(code, id, false, true, String(18446744073709551000n + BigInt(a * 97)));
      const env = evolvedStarEnvironment(r)!;
      assert.deepEqual(env, evolvedStarEnvironment(r), 'deterministic');
      assert.ok(POOLS[code].includes(env.morphology), code + ' ' + env.morphology);
      seen.set(env.morphology, (seen.get(env.morphology) ?? 0) + 1);
      assert.equal(env.illustrative, true);
      if (env.morphology === 'none') { assert.equal(env.density, 0); assert.equal(env.outerRadius, 0); continue; }
      assert.equal(env.innerRadius, 1, 'attached at the photosphere');
      assert.ok(env.outerRadius >= 2 && env.outerRadius <= 3.6, 'schematic, compact extent');
      assert.equal(env.colors.inner, r.color, 'starts from the temperature-led display colour');
      assert.match(env.label, /schematic/);
      assert.match(env.label, /no .*(mass-loss|wind speed).* (is )?recorded/);
      assert.doesNotMatch(env.label, /supernova (imminent|soon)|erupting/);
      assert.ok(env.density > 0 && env.density < 0.25, 'translucent');
    }
    for (const m of POOLS[code]) assert.ok((seen.get(m) ?? 0) > 20, code + ' reaches ' + m + ' (' + (seen.get(m) ?? 0) + ')');
  }
  // K giants never draw dust; red supergiant dust is the minority variant.
  const rsg = new Map<string, number>();
  for (let id = 0; id < 400; id++) { const m = evolvedStarEnvironment(recipe('M_RedSuperGiant', id))!.morphology; rsg.set(m, (rsg.get(m) ?? 0) + 1); }
  assert.ok((rsg.get('plumes-dust') ?? 0) < (rsg.get('supergiant-plumes') ?? 0), 'dust occasional, no eruption assumed');
  assert.equal(ENVIRONMENT_VOLUME_STYLE['sparse-outflow'].clump, 0, 'K outflow has no dust term');
  assert.equal(ENVIRONMENT_VOLUME_STYLE['molecular-atmosphere'].clump, 0);
  assert.equal(ENVIRONMENT_VOLUME_STYLE['supergiant-plumes'].clump, 0);
  assert.ok(ENVIRONMENT_VOLUME_STYLE['molecular-dust'].clump > 0 && ENVIRONMENT_VOLUME_STYLE['plumes-dust'].clump > 0);
  // Earlier families keep their own models (no cool-giant morphologies leak).
  for (let id = 0; id < 40; id++) for (const code of ['CN', 'WC', 'MS', 'A_BlueWhiteSuperGiant']) {
    assert.ok(!(NEW_KINDS as readonly string[]).includes(evolvedStarEnvironment(recipe(code, id))!.morphology));
  }
});

test('shader kinds: dust/no-dust variants share one density model; existing kinds keep their ids', () => {
  assert.equal(VOLUME_KIND['molecular-atmosphere'], VOLUME_KIND['molecular-dust']);
  assert.equal(VOLUME_KIND['supergiant-plumes'], VOLUME_KIND['plumes-dust']);
  assert.deepEqual([VOLUME_KIND.wind, VOLUME_KIND['dust-arcs'], VOLUME_KIND['extended-atmosphere'], VOLUME_KIND['atmospheric-haze']], [0, 6, 7, 9]);
  assert.deepEqual([VOLUME_KIND['sparse-outflow'], VOLUME_KIND['molecular-atmosphere'], VOLUME_KIND['supergiant-plumes']], [10, 11, 12]);
  // Slow cadences (days to a season), never a measured pulsation or flow speed.
  assert.ok(volumeDriftDays('sparse-outflow') < volumeDriftDays('molecular-atmosphere'));
  assert.ok(volumeDriftDays('molecular-dust') < volumeDriftDays('supergiant-plumes'));
  assert.equal(volumeDriftDays('plumes-dust'), volumeDriftDays('supergiant-plumes'));
  assert.equal(volumeDriftDays('dust-arcs'), 60, 'existing dust unchanged');
});

test('one depth-safe volume per drawn layer: REAL-size visible, LOD, attached fit, no-room, disposed', () => {
  for (const [code, morphology] of [['K_OrangeGiant', 'sparse-outflow'], ['M_RedGiant', 'molecular-atmosphere'], ['M_RedGiant', 'molecular-dust'],
    ['M_RedSuperGiant', 'supergiant-plumes'], ['M_RedSuperGiant', 'plumes-dust']] as const) {
    const r = find(code, morphology), env = evolvedStarEnvironment(r)!;
    const effects = createStellarEffects(r);
    const volumes = volumesOf(effects.group);
    assert.equal(volumes.length, 1, code + ': one continuous volume, no nested shells');
    const m = volumes[0].material as THREE.MeshBasicMaterial;
    assert.equal(m.depthTest, true); assert.equal(m.depthWrite, false);
    assert.equal(m.blending, THREE.CustomBlending); assert.equal(m.blendSrc, THREE.OneFactor, 'premultiplied');
    assert.equal((volumes[0].geometry as THREE.SphereGeometry).parameters.radius, env.outerRadius);
    effects.setDetail(60);
    assert.ok(volumes[0].visible, 'drawn (both size modes)');
    effects.setDetail(0.5); assert.equal(volumes[0].visible, false, 'unresolvable: not drawn');
    effects.setDetail(60);
    const frame = volumes[0].parent!;
    effects.setEnvironmentFit(fitYoungEnvironment(env, 2.0, 'companion'));
    assert.ok(frame.visible); assert.equal(frame.scale.x, 1, 'attached: trimmed, never compressed');
    effects.setEnvironmentFit(fitYoungEnvironment(env, 1.2, 'companion'));
    assert.equal(frame.visible, true, 'item 13: attached layers stay as a soft limb (never withheld)');
    let freed = 0; const owned = new Set<{ addEventListener: (e: string, f: () => void) => void }>();
    for (const mesh of volumesOf(effects.group)) { owned.add(mesh.material as never); owned.add(mesh.geometry as never); }
    for (const o of owned) o.addEventListener('dispose', () => freed++);
    effects.dispose(); assert.equal(freed, owned.size);
  }
  // A star-only identity creates no volume even with the toggle ON.
  const none = createStellarEffects(find('K_OrangeGiant', 'none'));
  assert.equal(volumesOf(none.group).length, 0); none.dispose();
});

test('flow independent of rotation, exact on seek, camera-inside fade, legacy kinds untouched', () => {
  const camera = new THREE.PerspectiveCamera(); camera.position.set(0, 0, 40); camera.updateMatrixWorld();
  for (const [code, morphology] of [['K_OrangeGiant', 'sparse-outflow'], ['M_RedGiant', 'molecular-dust'], ['M_RedSuperGiant', 'plumes-dust']] as const) {
    const effects = createStellarEffects(find(code, morphology));
    const volume = volumesOf(effects.group)[0];
    const frame = volume.parent!.parent!;
    const t0 = Date.UTC(2026, 10, 18), t1 = t0 + 30 * 3600000;
    effects.update(t0, 1, camera, 900);
    const q0 = frame.quaternion.clone(), cycle0 = fakeShader(volume.material as THREE.Material).uniforms.volCycle.value;
    effects.update(t1, 1, camera, 900);
    assert.ok(frame.quaternion.equals(q0), code + ': frame follows tilt only, not the photospheric spin');
    effects.update(t1, 100000, camera, 900);
    assert.ok(Number.isFinite(fakeShader(volume.material as THREE.Material).uniforms.volCycle.value as number), 'extreme warp stays finite');
    effects.update(t0, 1, camera, 900);
    assert.equal(fakeShader(volume.material as THREE.Material).uniforms.volCycle.value, cycle0, 'seek back is exact');
    effects.dispose();
  }
  const fade = (morphology: string, distance: number) => {
    const env = evolvedStarEnvironment(find(morphology === 'sparse-outflow' ? 'K_OrangeGiant' : morphology.startsWith('molecular') ? 'M_RedGiant' : 'M_RedSuperGiant', morphology))!;
    const v = createEvolvedEnvironment(env);
    camera.position.set(0, 0, distance * env.outerRadius); camera.updateMatrixWorld(); v.update(Date.UTC(2026, 10, 18), camera, 1, 80);
    return fakeShader(v.meshes[0].material as THREE.Material).uniforms.volCameraFade.value as number;
  };
  for (const kind of NEW_KINDS) {
    assert.equal(fade(kind, 10), 1, kind + ' fully drawn from outside');
    assert.equal(fade(kind, 0.5), 0, kind + ' camera deep inside: faded, no full-screen veil');
  }
});
