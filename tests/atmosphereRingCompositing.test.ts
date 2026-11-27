import test from 'node:test';
import assert from 'node:assert/strict';
import { assessAtmosphere } from '../src/domain/atmosphereOptics.ts';
import { sky, type SegmentResult, type StarLight, type Vec3 } from '../src/domain/atmosphereScattering.ts';
import { ringModel, ringTransmittance } from '../src/domain/planetaryRings.ts';
import * as THREE from 'three';
import { createAtmosphereShell } from '../src/rendering/atmosphereMaterial.ts';
import { createAtmosphereRingCompositor } from '../src/rendering/atmosphereRingCompositing.ts';
import { createRingSystem } from '../src/rendering/ringMaterial.ts';

const optics = (pressure: number) => assessAtmosphere({
  BodyID: 1, BodyName: 'Synthetic Moon', PlanetClass: 'Rocky body',
  Radius: 5e6, SurfaceGravity: 7, SurfaceTemperature: 340, SurfacePressure: pressure,
  Atmosphere: 'nitrogen atmosphere', AtmosphereType: 'Nitrogen',
  AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 100 }]
})!.optics!;
const thin = optics(27_000), dense = optics(9e6);
const direction: Vec3 = [0, 0, -1];
const stars: StarLight[] = [{ towardStar: [0, 0, 1], irradiance: [2.8, 2.8, 2.8] }];

function transport(o: typeof thin, impact: number, sheet = Infinity) {
  return sky(o, [impact, 0, 10], direction, 0, stars, sheet);
}

/** Reference composition in scene-linear units. The GPU applies the same
 * identity to its existing display-encoded layers and ring opacity fit. */
function composite(full: SegmentResult, front: SegmentResult, ringColor: Vec3, ringT: number): number[] {
  return full.inscatter.map((s, channel) =>
    ringT * s + front.transmittance[channel] * ringColor[channel] + (1 - ringT) * front.inscatter[channel]);
}

test('foreground haze survives an absorbing background ring while a foreground ring attenuates haze', () => {
  const b = 1 + thin.topAltitude * 0.08;
  const full = transport(thin, b);
  const airBehindRing = transport(thin, b, -2);
  const darkRing: Vec3 = [0, 0, 0];
  const ringT = ringTransmittance(0.7, 0.65);
  assert.ok(full.inscatter.every(x => x > 0));
  assert.deepEqual(airBehindRing, { inscatter: [0, 0, 0], transmittance: [1, 1, 1] });
  composite(full, full, darkRing, ringT).forEach((x, channel) => assert.ok(Math.abs(x - full.inscatter[channel]) < 1e-12));
  assert.deepEqual(composite(full, airBehindRing, darkRing, ringT), full.inscatter.map(x => x * ringT));
  assert.deepEqual(composite(full, airBehindRing, darkRing, ringTransmittance(0, .65)), full.inscatter);
});

test('a bright background structure is transmitted spectrally and loses more contrast in a dense limb', () => {
  const full = transport(thin, 1.01);
  const thick = transport(dense, 1.01);
  const light: Vec3 = [.3, .3, .3];
  assert.ok(full.transmittance[0] > full.transmittance[1] && full.transmittance[1] > full.transmittance[2]);
  const transmitted = composite(full, full, light, .2).map((x, c) => x - full.inscatter[c]);
  assert.ok(transmitted[0] > transmitted[1] && transmitted[1] > transmitted[2] && transmitted[2] > 0);
  for (const [c, t] of thick.transmittance.entries()) assert.ok(t < full.transmittance[c] * .5);
});

test('moving the ring plane through a limb changes its forecolumn continuously in both transports', () => {
  for (const o of [thin, dense]) {
    const b = 1 + o.topAltitude * .17, far = transport(o, b);
    const entry = -Math.sqrt((1 + o.topAltitude) ** 2 - b * b);
    const front = transport(o, b, entry + 1e-8);
    assert.ok(front.inscatter.every(x => x < 1e-5));
    let previous: Vec3 = [1, 1, 1];
    for (let step = 1; step <= 100; step++) {
      const limit = entry * (1 - step / 50);
      const segment = transport(o, b, limit);
      segment.transmittance.forEach((x, channel) => assert.ok(Number.isFinite(x) && x <= previous[channel] + 1e-8));
      previous = segment.transmittance;
    }
    for (const [c, x] of previous.entries()) assert.ok(Math.abs(x - far.transmittance[c]) < 1e-11);
  }
});

test('transport to a foreground ring crossing the apparent disk stops before the opaque surface', () => {
  const b = .85, ground = -Math.sqrt(1 - b * b);
  const foreground = transport(thin, b, ground - .02);
  const surface = transport(thin, b, ground);
  assert.ok(foreground.transmittance.every((t, c) => t > surface.transmittance[c]));
  assert.deepEqual(transport(thin, b, -ground), surface);
});

test('off-screen pairs and map mode keep their original draws, overlapping pairs share buffers and dispose', () => {
  const root = new THREE.Scene();
  const host = new THREE.Group(), moon = new THREE.Group();
  root.add(host, moon);
  const data = ringModel({ Radius: 100,
    Rings: [{ Name: 'Synthetic 1 A Ring', RingClass: 'eRingClass_Icy', InnerRad: 200, OuterRad: 400, MassMT: 100 }]
  }, 'Planet', '9007199254741039', 1);
  const ring = createRingSystem(data, m => m / 100)!;
  host.add(ring.group);
  const shell = createAtmosphereShell(thin);
  moon.add(shell.mesh);
  const geometry = new THREE.SphereGeometry(), cloudMaterial = new THREE.MeshStandardMaterial();
  const deck = new THREE.Mesh(geometry, cloudMaterial);
  moon.add(deck);
  const compositor = createAtmosphereRingCompositor([ring], [shell], new Map([[shell, deck]]))!;
  const camera = new THREE.PerspectiveCamera(40, 1, .1, 50);
  camera.position.z = 12;
  const extraRing = ring.group.children[2] as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  const extraCloud = deck.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  assert.equal(extraRing.geometry, (ring.group.children[0] as THREE.Mesh).geometry);
  assert.equal(extraCloud.geometry, deck.geometry);
  moon.position.x = 20;
  compositor.update(camera, true);
  assert.equal(extraRing.visible, false);
  assert.equal(extraCloud.visible, false);
  moon.position.x = 2.5;
  compositor.update(camera, true);
  assert.equal(extraRing.visible, true);
  assert.equal(extraCloud.visible, true);
  compositor.update(camera, false);
  assert.equal(extraRing.visible, false);
  assert.equal(extraCloud.visible, false);
  let disposed = 0;
  for (const material of [extraRing.material, extraCloud.material]) material.addEventListener('dispose', () => disposed++);
  compositor.dispose();
  ring.dispose();
  assert.equal(disposed, 2);
  assert.equal(extraCloud.parent, null);
  assert.equal(ring.group.parent, null);
  shell.dispose();
  geometry.dispose();
  cloudMaterial.dispose();
});
