import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { assessAtmosphere } from '../src/domain/atmosphereOptics.ts';
import { sky, type StarLight, type Vec3 } from '../src/domain/atmosphereScattering.ts';
import { demoByAddress } from '../src/domain/demoGallery.ts';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { createAtmosphereShell } from '../src/rendering/atmosphereMaterial.ts';
import { createAtmosphereOverlap, sphereEntry } from '../src/rendering/atmosphereOverlap.ts';

const optics = assessAtmosphere({ Radius: 2e6, SurfaceGravity: 1.7, SurfaceTemperature: 430, SurfacePressure: 78_000,
  Atmosphere: 'Nitrogen atmosphere', AtmosphereType: 'Nitrogen', PlanetClass: 'Rocky body',
  AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 100 }]
})!.optics!;
const leftCenter = new THREE.Vector3(-.63, -.04, .65 - 9.2);
const rightCenter = new THREE.Vector3(1.13, .13, -.62 - 9.2);
const foregroundRadius = 1.32, backgroundRadius = .76;
const stars: StarLight[] = [{ towardStar: [.862,.12,-.491], irradiance:[3,3.15,3.4] }];
const ray = new THREE.Vector3(89.5 * Math.tan(14 * Math.PI / 180) / 250, -.5 / 250, -1).normalize();

function renderedColumn(stop: number) {
  return sky(optics, leftCenter.clone().multiplyScalar(-1 / foregroundRadius).toArray() as Vec3,
    ray.toArray() as Vec3, 0, stars, (stop - leftCenter.dot(ray)) / foregroundRadius);
}

test('a background solid inside the visible foreground gas clips its tail and preserves the spectral prefix', () => {
  const entry = sphereEntry(leftCenter, foregroundRadius * (1 + optics.topAltitude), ray)!;
  const solid = sphereEntry(rightCenter, backgroundRadius, ray)!;
  assert.ok(leftCenter.distanceTo(rightCenter) > foregroundRadius + backgroundRadius, 'the solids are disjoint');
  assert.equal(sphereEntry(leftCenter, foregroundRadius, ray), null);
  assert.ok(entry < solid && solid < 2 * leftCenter.dot(ray) - entry);
  const clipped = renderedColumn(solid), full = renderedColumn(Infinity);
  assert.ok(clipped.inscatter.every(v => v > 0));
  assert.ok(full.inscatter.every((v, i) => v > clipped.inscatter[i]));
  assert.ok(clipped.transmittance[0] > clipped.transmittance[2]);
  assert.ok(clipped.transmittance.every((v, i) => v > full.transmittance[i] && v <= 1));
});

test('reversing depth stops all background scattering when a foreground body covers the shell entry', () => {
  const entry = sphereEntry(leftCenter, foregroundRadius * (1 + optics.topAltitude), ray)!;
  const closer = rightCenter.clone();
  closer.z = 2.2 - 9.2;
  const solid = sphereEntry(closer, backgroundRadius, ray)!;
  assert.ok(solid < entry);
  assert.deepEqual(renderedColumn(solid), { inscatter:[0,0,0], transmittance:[1,1,1] });
  assert.equal(sphereEntry(new THREE.Vector3(0,0,4), 1, new THREE.Vector3(0,0,-1)), null);
});

test('only overlapping projections use depth-sorted transmission and deck draws', () => {
  const geometry = new THREE.SphereGeometry();
  const surface = new THREE.MeshBasicMaterial();
  const near = new THREE.Mesh(geometry,surface), far = new THREE.Mesh(geometry,surface);
  const a = createAtmosphereShell(optics), b = createAtmosphereShell(optics);
  const deck = new THREE.Mesh(geometry,surface);
  deck.renderOrder = 2.5;
  near.position.set(-.4,0,-9);
  far.position.set(.5,0,-12);
  near.add(a.mesh);
  far.add(b.mesh,deck);
  const camera = new THREE.PerspectiveCamera(30,1,.1,100);
  const apply = createAtmosphereOverlap([a,b],[near,far],new Map([[b,deck]]))!;
  apply(camera,true);
  assert.ok(a.mesh.children.every(child => child.visible));
  assert.ok(b.mesh.children[1].renderOrder < deck.renderOrder && deck.renderOrder < a.mesh.children[0].renderOrder);
  assert.equal((a.mesh.material as THREE.Material).visible,false);
  far.position.z = -6;
  apply(camera,true);
  assert.ok(a.mesh.children[1].renderOrder < b.mesh.children[0].renderOrder);
  far.position.x = 8;
  apply(camera,true);
  assert.ok(a.mesh.children.every(child => !child.visible));
  assert.equal((a.mesh.material as THREE.Material).visible,true);
  assert.equal(deck.renderOrder,2.5);
  apply(camera,false);
  let disposed = 0;
  for (const child of a.mesh.children as THREE.Mesh<THREE.BufferGeometry,THREE.Material>[]) {
    assert.equal(child.geometry,a.mesh.geometry);
    child.material.addEventListener('dispose',() => disposed++);
  }
  a.dispose();
  b.dispose();
  assert.equal(disposed,2);
  assert.equal(near.children.length,0);
  geometry.dispose();
  surface.dispose();
});

test('Cyan Transit uses two resolved, physically disjoint bodies with recorded-style atmospheric inputs', () => {
  const demo = demoByAddress('9007199254756999')!;
  const tree = buildHierarchy(demo);
  const positions = positionsAt(tree,Date.parse(String(demo.bodies[1].scan.timestamp)), 'linear', 1);
  const planet = positions.get(1)!, moon = positions.get(2)!;
  assert.ok(planet && moon);
  const distance = Math.hypot(planet.x-moon.x, planet.y-moon.y, planet.z-moon.z);
  assert.ok(Math.abs(distance - 12e6) < 1e-4);
  assert.equal(tree.nodes.get(2)!.parentId,1);
  assert.ok(demo.bodies.slice(1).every(body => assessAtmosphere(body.scan)?.optics));
  assert.ok(distance > Number(demo.bodies[1].scan.Radius) + Number(demo.bodies[2].scan.Radius));
});
