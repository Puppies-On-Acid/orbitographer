import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { stellarEffectRecipe, stellarEffectLod, stellarActivity } from '../src/domain/stellarEffects.ts';
import { STELLAR_FIRST_PASS_FAMILIES } from '../src/domain/materialCatalog.ts';
import { createStellarEffects } from '../src/rendering/stellarEffects.ts';
import { neutronJetGeometry, NEUTRON_VISIBLE_EXTENT } from '../src/rendering/neutronJets.ts';
const recipe = (type: string) => stellarRecipe({id: 1, name: 'test', kind: 'Star', scan: {StarType: type}}, '18446744073709551615')!;
test('eight effects profiles are deterministic illustrations without invented physical activity', () => {
  for (const type of STELLAR_FIRST_PASS_FAMILIES) {
    const source = recipe(type), before = structuredClone(source);
    assert.deepEqual(stellarEffectRecipe(source), stellarEffectRecipe(source));
    assert.equal(stellarEffectRecipe(source).illustrative, true);
    assert.deepEqual(source, before); assert.equal(source.facts.temperatureK, null);
  }
  assert.equal(stellarEffectRecipe(recipe('T')).loops, 0);
  assert.ok(stellarEffectRecipe(recipe('T')).corona < stellarEffectRecipe(recipe('G')).corona / 10);
});
test('coronal geometry respects depth, reduces distant detail and disposes owned resources once', () => {
  const effect = createStellarEffects(recipe('G'));
  const materials = new Set<THREE.Material>(), geometries = new Set<THREE.BufferGeometry>();
  effect.group.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    const m = object.material as THREE.MeshBasicMaterial;
    assert.equal(m.depthTest, true); assert.equal(m.depthWrite, false); assert.equal(m.transparent, true);
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader } as THREE.WebGLProgramParametersWithUniforms;
    m.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    assert.ok(shader.fragmentShader.includes('#include <logdepthbuf_fragment>'));
    materials.add(m); geometries.add(object.geometry);
  });
  assert.equal(effect.setDetail(2), 0); assert.ok(effect.group.children.every(c => !c.visible));
  assert.equal(effect.setDetail(8), 1); assert.equal(effect.group.children.filter(c => c.visible).length, 1);
  effect.setDetail(3);
  assert.equal(((effect.group.children.find(c => c.visible) as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity, 0);
  // A G star with a corona also carries the faint wind shell (drawn only in Enhanced).
  assert.equal(effect.setDetail(50), 2); assert.equal(effect.group.children.filter(c => c.visible).length, 4);
  let freed = 0; for (const r of [...materials, ...geometries]) r.addEventListener('dispose', () => freed++);
  effect.dispose(); assert.equal(freed, materials.size + geometries.size);
  effect.dispose(); assert.equal(freed, materials.size + geometries.size);
  assert.equal(stellarEffectLod(NaN), 0);
});

test('all eight effects update without measured motion, preserve facts and dispose repeated visits', () => {
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 1000); camera.position.z = 100;
  for (const family of STELLAR_FIRST_PASS_FAMILIES) {
    const source = recipe(family), original = structuredClone(source);
    const effect = createStellarEffects(source);
    effect.update(1700000000000, 1000, camera, 800);
    const pose = effect.group.children[0].quaternion.clone();
    effect.update(1700100000000, 1000, camera, 800);
    assert.ok(effect.group.children[0].quaternion.equals(pose)); // unknown spin remains unknown
    assert.deepEqual(source, original);
    let owned = 0, disposed = 0;
    const resources = new Set<THREE.BufferGeometry | THREE.Material>();
    effect.group.traverse(o => { if (o instanceof THREE.Mesh) { resources.add(o.geometry); resources.add(o.material); } });
    for (const r of resources) { owned++; r.addEventListener('dispose', () => disposed++); }
    effect.dispose(); effect.dispose(); assert.equal(disposed, owned);
  }
});

test('neutron lobes are reproducible, independently shaped and bounded by illustrative extent', () => {
  const a = neutronJetGeometry(123, 1), b = neutronJetGeometry(123, 1), c = neutronJetGeometry(124, 1);
  assert.deepEqual(a.getAttribute('position').array, b.getAttribute('position').array);
  assert.notDeepEqual(a.getAttribute('position').array, c.getAttribute('position').array);
  a.computeBoundingSphere(); assert.ok(a.boundingSphere!.radius < NEUTRON_VISIBLE_EXTENT);
  const p = a.getAttribute('position');
  assert.ok(Array.from(p.array).every(Number.isFinite));
  let min = 0, max = 0;
  for (let i = 0; i < p.count; i++) { min = Math.min(min, p.getY(i)); max = Math.max(max, p.getY(i)); }
  assert.ok(min < -8 && max > 8); assert.notEqual(-min, max);
  a.dispose(); b.dispose(); c.dispose();
});

test('illustrative activity is repeatable on seek, bounded at extreme warp, and identity-specific', () => {
  const a = stellarActivity(123, 1700000000000, 1);
  assert.deepEqual(a, stellarActivity(123, 1700000000000, 0));
  assert.notDeepEqual(a, stellarActivity(124, 1700000000000, 1));
  stellarActivity(123, 1700100000000, 1000);
  assert.deepEqual(a, stellarActivity(123, 1700000000000, 1));
  assert.equal(stellarActivity(123, 1700000000000, 100000).strength, 0);
  assert.ok(Number.isFinite(stellarActivity(0, NaN, 0).phase));
});
