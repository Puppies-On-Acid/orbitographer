import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { rocheStreamPath, screenSystemInteractions } from '../src/domain/binaryInteraction.ts';
import { BINARY_REVIEW_CASES } from '../src/ui/binaryReviewFixture.ts';
import { createInteractionOverlay, gasTint, streamTubeGeometry } from '../src/rendering/stellarInteractions.ts';

/** M3 P5 Stage B: headless three.js checks of the optional interaction overlay. */
const EPOCH_MS = Date.parse('2026-11-18T12:00:00Z');


function overlayFor(key: string) {
  const c = BINARY_REVIEW_CASES.find(x => x.key === key)!;
  const tree = buildHierarchy(c.system), screen = screenSystemInteractions(tree);
  return { c, tree, screen, overlay: createInteractionOverlay(screen, tree)! };
}

test('overlay: none for quiet systems; hidden while OFF; additive, depth-tested, non-writing, not pickable', () => {
  for (const key of ['quiet-bh', 'detached-wind']) {
    const c = BINARY_REVIEW_CASES.find(x => x.key === key)!;
    const tree = buildHierarchy(c.system);
    assert.equal(createInteractionOverlay(screenSystemInteractions(tree), tree), null, key);
  }
  const { overlay } = overlayFor('rlof-bh');
  assert.equal(overlay.group.visible, false, 'created hidden');
  const body = { position: new THREE.Vector3(), radius: 1, visible: true };
  overlay.update({ enabled: false, utcMs: EPOCH_MS, warp: 0, physicalScale: false, bodies: () => body });
  assert.equal(overlay.group.visible, false);
  overlay.group.traverse(object => {
    assert.equal(object.userData.bodyId, undefined, 'never a pick target');
    const material = (object as THREE.Mesh).material as THREE.Material | undefined;
    if (material && 'depthWrite' in material) {
      assert.equal(material.depthWrite, false); assert.equal(material.depthTest, true);
      // The stream composites absorb-then-emit (premultiplied); disk/hotspot stay additive.
      assert.ok(material.blending === THREE.AdditiveBlending || (material.blending === THREE.CustomBlending
        && material.blendSrc === THREE.OneFactor && material.blendDst === THREE.OneMinusSrcAlphaFactor)); assert.equal(material.transparent, true);
    }
  });
  overlay.dispose();
});

test('overlay transform: REAL/REAL places L1 physically; LOG/EXAG anchors at the donor surface; follows moving stars', () => {
  const { c, overlay, screen } = overlayFor('rlof-wd');
  const plan = screen.illustrated[0].visual!;
  const donor = new THREE.Vector3(10, -4, 2), accretor = new THREE.Vector3(14, -1, 2);
  const views = new Map([[c.donorId, { position: donor, radius: 0.5, visible: true }], [c.accretorId, { position: accretor, radius: 0.01, visible: true }]]);
  const map = (point: THREE.Vector3) => { overlay.group.updateMatrixWorld(true); return point.clone().applyMatrix4(overlay.group.children.find(o => o.type === 'Group')!.matrixWorld); };
  overlay.update({ enabled: true, utcMs: EPOCH_MS, warp: 1, physicalScale: true, bodies: id => views.get(id) ?? null });
  assert.ok(map(new THREE.Vector3(1, 0, 0)).distanceTo(accretor) < 1e-9);
  assert.ok(map(new THREE.Vector3(0, 0, 0)).distanceTo(donor) < 1e-9);
  const l1 = donor.clone().lerp(accretor, plan.l1FromDonor);
  assert.ok(map(new THREE.Vector3(plan.l1FromDonor, 0, 0)).distanceTo(l1) < 1e-9);
  // Schematic: L1 maps onto the displayed donor surface (radius 2 of separation 5).
  views.get(c.donorId)!.radius = 2;
  overlay.update({ enabled: true, utcMs: EPOCH_MS, warp: 1, physicalScale: false, bodies: id => views.get(id) ?? null });
  const separation = donor.distanceTo(accretor);
  assert.ok(Math.abs(map(new THREE.Vector3(plan.l1FromDonor, 0, 0)).distanceTo(donor) - 2) < 1e-9);
  assert.ok(overlay.state()[0].schematic && overlay.state()[0].visible);
  assert.ok(Math.abs(overlay.state()[0].scale - (1 - 2 / separation) / (1 - plan.l1FromDonor)) < 1e-12);
  // Moving stars: the frame follows the new positions.
  accretor.set(10, 1, 2);
  overlay.update({ enabled: true, utcMs: EPOCH_MS + 1e6, warp: 1, physicalScale: true, bodies: id => views.get(id) ?? null });
  assert.ok(map(new THREE.Vector3(1, 0, 0)).distanceTo(accretor) < 1e-9);
  // Unknown position (hidden body group): nothing drawn for the pair.
  views.get(c.accretorId)!.visible = false;
  overlay.update({ enabled: true, utcMs: EPOCH_MS, warp: 1, physicalScale: true, bodies: id => views.get(id) ?? null });
  assert.equal(overlay.state()[0].visible, false);
  overlay.dispose();
});

test('overlay animation is a pure function of UTC (seek back = same frame) and fades detail at high warp', () => {
  const { c, overlay } = overlayFor('rlof-bh');
  const views = new Map([[c.donorId, { position: new THREE.Vector3(0, 0, 0), radius: 1, visible: true }], [c.accretorId, { position: new THREE.Vector3(5, 0, 0), radius: 0.2, visible: true }]]);
  const uniforms = () => { const out: number[] = []; overlay.group.traverse(o => { const m = (o as THREE.Mesh).material as THREE.ShaderMaterial; if (m?.uniforms) for (const u of Object.values(m.uniforms)) if (typeof u.value === 'number') out.push(u.value); }); return out; };
  const at = (utcMs: number, warp = 0) => { overlay.update({ enabled: true, utcMs, warp, physicalScale: false, bodies: id => views.get(id) ?? null }); return uniforms(); };
  const first = at(EPOCH_MS + 12345678), later = at(EPOCH_MS + 98765432);
  assert.notDeepEqual(first, later);
  assert.deepEqual(at(EPOCH_MS + 12345678), first, 'seeking back reproduces the frame');
  assert.ok(uniforms().every(Number.isFinite));
  at(EPOCH_MS + 1e15); // far-future UTC stays finite (bounded phases)
  assert.ok(uniforms().every(Number.isFinite));
  // At 1,000,000x the clumps would strobe: structure fades to its mean.
  let detail = 1;
  at(EPOCH_MS, 1e6);
  overlay.group.traverse(o => { const m = (o as THREE.Mesh).material as THREE.ShaderMaterial; if (m?.uniforms?.uDetail) detail = Math.min(detail, m.uniforms.uDetail.value); });
  assert.equal(detail, 0);
  overlay.dispose();
});

test('overlay disposes every geometry, material and the shared glow texture', () => {
  const { overlay } = overlayFor('rlof-wd');
  const disposed = new Set<unknown>(), resources = new Set<THREE.EventDispatcher<{ dispose: object }>>();
  overlay.group.traverse(o => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry && o.type === 'Mesh') resources.add(mesh.geometry as never);
    if (mesh.material) resources.add(mesh.material as never);
    const map = (mesh.material as THREE.SpriteMaterial | undefined)?.map;
    if (map) resources.add(map as never);
  });
  assert.ok(resources.size >= 5, 'stream, disk, hotspot resources');
  for (const r of resources) r.addEventListener('dispose', () => disposed.add(r));
  overlay.dispose();
  assert.equal(disposed.size, resources.size);
  assert.equal(overlay.group.children.length, 0);
});

test('stream tube geometry is finite and bounded; tint follows recorded temperature', () => {
  const path = rocheStreamPath(0.6, 0.3);
  const geometry = streamTubeGeometry(path.points, path.along, s => 0.02 - 0.01 * s, 10);
  const position = geometry.getAttribute('position');
  assert.equal(position.count, path.points.length * 11);
  assert.ok((position.array as Float32Array).every(Number.isFinite));
  assert.ok(geometry.index!.count === (path.points.length - 1) * 10 * 6);
  geometry.dispose();
  const cool = gasTint(3200), hot = gasTint(30000), unknown = gasTint(null);
  assert.ok(cool[0] > cool[2] && hot[2] > hot[0]);
  assert.deepEqual(unknown, [0.95, 0.78, 0.64]);
});

test('default OFF, ref-driven toggle (no scene rebuild), lens untouched, labelled illustrative', () => {
  const store = readFileSync(new URL('../src/rendering/stellarInteractionView.ts', import.meta.url), 'utf8');
  assert.match(store, /let auto = false;/);
  assert.match(store, /\(\) => false\)/, 'server snapshot OFF');
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.match(scene, /interactionsRef\.current = stellarInteractions/);
  const deps = scene.match(/\}\), \[tree, schematicLayout, webglGeneration[^\]]+\]\)/)?.[0];
  assert.ok(deps, 'scene effect dependencies found');
  assert.doesNotMatch(deps, /stellarInteractions/, 'toggle is not an effect dependency');
  assert.match(scene, /interactionOverlay\?\.dispose\(\)/);
  const lens = readFileSync(new URL('../src/rendering/blackHoleLens.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(lens, /interaction/i);
  const ui = readFileSync(new URL('../src/ui/InteractionPanel.tsx', import.meta.url), 'utf8');
  assert.match(ui, /Illustrative, not journal-observed/);
  assert.match(ui, /Journal facts/); assert.match(ui, /Derived geometric screening/); assert.match(ui, /Assumed model/); assert.match(ui, /Illustrative effect/);
  // The toggle now lives in the consolidated View Settings popover.
  const button = readFileSync(new URL('../src/ui/SettingsPanel.tsx', import.meta.url), 'utf8');
  assert.match(button, /Physics-informed illustrative AUTO/);
  assert.match(button, /'OFF'/);
});

test('overlay never magnifies a stream because the displayed donor is small; nozzle clips at the displayed photosphere', () => {
  const { c, overlay, screen } = overlayFor('rlof-star');
  const plan = screen.illustrated[0].visual!;
  const views = new Map([[c.donorId, { position: new THREE.Vector3(0, 0, 0), radius: 0.05, visible: true }],
    [c.accretorId, { position: new THREE.Vector3(10, 0, 0), radius: 0.4, visible: true }]]);
  const cutOf = () => { let cut = -1; overlay.group.traverse(o => { const m = (o as THREE.Mesh).material as THREE.ShaderMaterial; if (m?.uniforms?.uCut) cut = m.uniforms.uCut.value; }); return cut; };
  overlay.update({ enabled: true, utcMs: EPOCH_MS, warp: 0, physicalScale: false, bodies: id => views.get(id) ?? null });
  assert.equal(overlay.state()[0].scale, 1, 'no magnification about the accretor');
  const smallDonorCut = cutOf();
  // A large displayed donor pulls L1 onto its surface (c < 1) and clips the whole nozzle.
  views.get(c.donorId)!.radius = 0.9 * 10 * plan.l1FromDonor + 0.5;
  overlay.update({ enabled: true, utcMs: EPOCH_MS, warp: 0, physicalScale: false, bodies: id => views.get(id) ?? null });
  assert.ok(overlay.state()[0].scale < 1);
  assert.ok(cutOf() > smallDonorCut && smallDonorCut >= 0);
  // Physical scale: clipped exactly at the recorded photosphere R_d/d.
  overlay.update({ enabled: true, utcMs: EPOCH_MS, warp: 0, physicalScale: true, bodies: id => views.get(id) ?? null });
  assert.equal(overlay.state()[0].scale, 1);
  overlay.dispose();
});
