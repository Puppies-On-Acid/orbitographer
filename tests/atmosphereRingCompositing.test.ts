import test from 'node:test';
import assert from 'node:assert/strict';
import { assessAtmosphere } from '../src/domain/atmosphereOptics.ts';
import type { AtmosphereOptics } from '../src/domain/atmosphereOptics.ts';
import { sky, type SegmentResult, type StarLight, type Vec3 } from '../src/domain/atmosphereScattering.ts';
import { ringModel, ringTransmittance } from '../src/domain/planetaryRings.ts';
import * as THREE from 'three';
import { createAtmosphereShell } from '../src/rendering/atmosphereMaterial.ts';
import { createAtmosphereOverlap, spectralCore } from '../src/rendering/atmosphereOverlap.ts';
import { createAtmosphereRingCompositor, ringAfterShell, ringAtmosphereOwner } from '../src/rendering/atmosphereRingCompositing.ts';
import { CLOUD_RING_OVERLAY_ORDER } from '../src/rendering/cloudRingCompositing.ts';
import { createRingSystem, RING_RENDER_ORDER } from '../src/rendering/ringMaterial.ts';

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

// A background ring seen through two or more foreground atmospheres (two
// atmospheric moons in front of a ringed giant): the ring must be composited
// at its own depth between the gas layers, not behind one foreground column.

const atmosphere = (type: string, pressure: number, temperature: number) => assessAtmosphere({
  BodyID: 1, BodyName: 'Synthetic Moon', PlanetClass: 'Rocky body', Radius: 3e6, SurfaceGravity: 6,
  SurfaceTemperature: temperature, SurfacePressure: pressure, Atmosphere: `${type.toLowerCase()} atmosphere`,
  AtmosphereType: type, AtmosphereComposition: [{ Name: type, Percent: 100 }]
})!.optics!;
const cases: Array<[string, AtmosphereOptics]> = [
  ['thin water', atmosphere('Water', 2e4, 450)], ['thick water', atmosphere('Water', 3e6, 600)],
  ['thin methane', atmosphere('Methane', 2e4, 90)], ['thick methane', atmosphere('Methane', 2e6, 110)],
  ['nitrogen', atmosphere('Nitrogen', 1e5, 300)]
];
const sideStars: StarLight[] = [{ towardStar: [.48, .3, .82], irradiance: [2.9, 2.9, 2.9] }];
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Spherical moon in view space: centre and planet radius (display units). */
type Moon = { center: THREE.Vector3; radius: number; optics: AtmosphereOptics };
const top = (moon: Moon) => moon.radius * (1 + moon.optics.topAltitude);

/** Gas column of one moon on the camera ray, from `from` (camera = 0) to `to`. */
function column(moon: Moon, ray: THREE.Vector3, from: number, to = Infinity): SegmentResult {
  const start = ray.clone().multiplyScalar(from).sub(moon.center).divideScalar(moon.radius);
  const mid = moon.center.dot(ray);
  return sky(moon.optics, start.toArray() as Vec3, ray.toArray() as Vec3, 0, sideStars, (to - mid) / moon.radius);
}
const add = (a: Vec3, b: Vec3, k: Vec3 | number = 1) => a.map((x, c) => x + (typeof k === 'number' ? k : k[c]) * b[c]) as Vec3;
const mul = (a: Vec3, b: Vec3) => a.map((x, c) => x * b[c]) as Vec3;

/** Two moons, the first nearer, whose atmospheres overlap on `ray`. */
function pair(front: AtmosphereOptics, back: AtmosphereOptics) {
  const a: Moon = { center: v(-.2, 0, -8), radius: 1, optics: front };
  const b: Moon = { center: v(.35, .1, -13), radius: 1.3, optics: back };
  // Through both limbs: just outside each opaque disk, inside each gas shell.
  const ray = new THREE.Vector3();
  let best = Infinity;
  for (let x = -.2; x <= .2; x += .0005) for (let y = -.2; y <= .2; y += .0005) {
    const r = v(x, y, -1).normalize();
    const miss = (m: Moon, depth: number) => {
      const b2 = m.center.clone().cross(r).length() / m.radius;
      return b2 > 1 + .15 * m.optics.topAltitude && b2 < 1 + .55 * m.optics.topAltitude ? Math.abs(b2 - 1 - depth * m.optics.topAltitude) : Infinity;
    };
    const score = miss(a, .3) + miss(b, .3);
    if (score < best) { best = score; ray.copy(r); }
  }
  assert.ok(Number.isFinite(best), 'a ray crosses both limbs');
  return { a, b, ray };
}
const exitOf = (moon: Moon, ray: THREE.Vector3) => {
  const mid = moon.center.dot(ray), impact = moon.center.clone().cross(ray).length();
  const half = Math.sqrt(top(moon) ** 2 - impact ** 2);
  return { entry: mid - half, exit: mid + half };
};

test('the ring fragment belongs to the deepest atmosphere entered before it', () => {
  const { a, b, ray } = pair(cases[0][1], cases[1][1]);
  const bounds = [a, b].map(m => new THREE.Vector4(m.center.x, m.center.y, m.center.z, top(m)));
  const A = exitOf(a, ray), B = exitOf(b, ray);
  assert.ok(A.exit < B.entry, 'the gas columns are disjoint along the ray');
  const at = (distance: number, orthographic = false) => ringAtmosphereOwner(ray.clone().multiplyScalar(distance), bounds, orthographic);
  assert.equal(at(A.entry - .5), 0, 'in front of both: the frontmost shell draws it last, with an empty prefix');
  assert.equal(at((A.entry + A.exit) / 2), 0, 'inside the nearer gas');
  assert.equal(at((A.exit + B.entry) / 2), 0, 'between the moons: behind the nearer gas only');
  assert.equal(at((B.entry + B.exit) / 2), 1, 'inside the farther gas');
  assert.equal(at(B.exit + 4), 1, 'behind both: after the farther shell, before the nearer one');
  assert.equal(ringAtmosphereOwner(ray.clone().multiplyScalar(B.exit + 4), [bounds[1]]), 0);
  assert.equal(ringAtmosphereOwner(v(5, 5, -20), bounds), -1);
  // With the shells' own shapes: this ray stays inside both spectral cores
  // and misses both solids, so nothing changes.
  const shapes = [a, b].map(m => { const solid = 1 / (1 + m.optics.topAltitude); return new THREE.Vector2(spectralCore(solid), solid); });
  assert.equal(ringAtmosphereOwner(ray.clone().multiplyScalar(B.exit + 4), bounds, false, shapes), 1);
  // A ring fragment behind a covered solid is hidden, also where only the
  // analytic disk (not the tessellated planet) would cover it.
  const throughA = a.center.clone().normalize();
  assert.equal(ringAtmosphereOwner(throughA.clone().multiplyScalar(a.center.length() + 2), bounds, false, shapes), -2);
  assert.equal(ringAtmosphereOwner(throughA.clone().multiplyScalar(a.center.length() - 2), bounds, false, shapes), 0);
  // In the farther shell's grazing band the nearer gas keeps the fragment:
  // its overlap transmission fades to its mean there, so no hand-over.
  const graze = Math.sqrt((1 + shapes[1].x) / 2) * bounds[1].w;
  const side = new THREE.Vector3().crossVectors(b.center, new THREE.Vector3(0, 0, 1)).normalize();
  const bandRay = b.center.clone().addScaledVector(side, graze).normalize();
  const bandOwner = (point: THREE.Vector3) => ringAtmosphereOwner(point, [new THREE.Vector4(bandRay.x * 9, bandRay.y * 9, bandRay.z * 9, 3), bounds[1]], false,
    [new THREE.Vector2(.9, 0), shapes[1]]);
  assert.equal(bandOwner(bandRay.clone().multiplyScalar(B.exit + 4)), 0);
  assert.equal(ringAtmosphereOwner(bandRay.clone().multiplyScalar(B.exit + 4), [new THREE.Vector4(bandRay.x * 9, bandRay.y * 9, bandRay.z * 9, 3), bounds[1]],
    false, [new THREE.Vector2(.9, 0), new THREE.Vector2(1, shapes[1].y)]), 1, 'the band test ray does reach the farther gas');
  assert.equal(ringAtmosphereOwner(bandRay.clone().multiplyScalar(B.exit + 4), [bounds[1]], false, [shapes[1]]), 0);
  // Orthographic rays run along -Z from the camera plane.
  const ortho = [new THREE.Vector4(0, 0, -8, 1.1), new THREE.Vector4(.2, 0, -13, 1.4)];
  const point = (z: number) => v(.1, 0, z);
  assert.equal(ringAtmosphereOwner(point(-6), ortho, true), 0);
  assert.equal(ringAtmosphereOwner(point(-10), ortho, true), 0);
  assert.equal(ringAtmosphereOwner(point(-12.5), ortho, true), 1);
  assert.equal(ringAtmosphereOwner(point(-20), ortho, true), 1);
});

test('compositing after the deepest entered gas matches front-to-back transport; one foreground column does not', () => {
  const ringLight: Vec3 = [.21, .17, .12], background: Vec3 = [.012, .012, .016];
  const R = ringTransmittance(.45, .7);
  for (const [frontName, front] of cases) for (const [backName, back] of cases) {
    const { a, b, ray } = pair(front, back);
    const B = exitOf(b, ray);
    for (const [where, ring] of [['behind both', B.exit + 3], ['inside the farther gas', B.entry + .6 * (B.exit - B.entry)]] as const) {
      const label = `${frontName} over ${backName}, ring ${where}`;
      const fullA = column(a, ray, 0), fullB = column(b, ray, 0);
      // Independent reference: segments integrated separately, composed in
      // their true depth order (camera, A, B before the ring, ring, B beyond, sky).
      const preB = column(b, ray, 0, ring), postB = column(b, ray, ring);
      const behind = add(postB.inscatter, background, postB.transmittance);
      const atRing = add(ringLight, behind, R);
      const reference = add(fullA.inscatter, add(preB.inscatter, atRing, preB.transmittance), fullA.transmittance);
      // Renderer sequence: farther shell, ring correction with that shell's
      // prefix (owner), then the nearer shell's transmission and scattering.
      let canvas = add(fullB.inscatter, background, fullB.transmittance);
      canvas = add(add(canvas.map(x => R * x) as Vec3, preB.inscatter, 1 - R), ringLight, preB.transmittance);
      const interleaved = add(fullA.inscatter, canvas, fullA.transmittance);
      // Previous sequence: both shells, then the ring with the nearer column only.
      let old = add(fullA.inscatter, add(fullB.inscatter, background, fullB.transmittance), fullA.transmittance);
      old = add(add(old.map(x => R * x) as Vec3, fullA.inscatter, 1 - R), ringLight, fullA.transmittance);
      const ringSeen = mul(mul(ringLight, fullA.transmittance), preB.transmittance);
      for (let c = 0; c < 3; c++) {
        const scale = Math.max(reference[c], 1e-6);
        assert.ok(Math.abs(interleaved[c] - reference[c]) <= .02 * scale + 1e-9, `${label}: channel ${c} ${interleaved[c]} vs ${reference[c]}`);
        // The previous path omits the farther gas: the ring is not dimmed by
        // it and the farther gas is dimmed by the ring as if it lay behind.
        const missing = fullA.transmittance[c] * ((1 - preB.transmittance[c]) * ringLight[c] - (1 - R) * preB.inscatter[c]);
        assert.ok(Math.abs(old[c] - reference[c] - missing) <= .02 * scale + 1e-9, `${label}: previous error, channel ${c}`);
        assert.ok(ringSeen[c] <= ringLight[c] * fullA.transmittance[c] + 1e-12);
      }
    }
  }
});

test('a thick farther atmosphere hides the ring that the previous single-column path showed through it', () => {
  const { a, b, ray } = pair(cases[0][1], cases[3][1]);
  const fullA = column(a, ray, 0), fullB = column(b, ray, 0);
  const ringLight: Vec3 = [.3, .3, .3];
  const reference = mul(mul(ringLight, fullA.transmittance), fullB.transmittance);
  const previous = mul(ringLight, fullA.transmittance);
  assert.ok(fullB.transmittance[2] < .5, 'the farther limb is optically thick in blue');
  assert.ok(previous[2] > 2 * reference[2]);
});

function scene() {
  const root = new THREE.Scene();
  const host = new THREE.Group();
  host.position.set(0, 0, -30);
  host.rotation.x = 1.1;
  root.add(host);
  const ring = createRingSystem(ringModel({ Radius: 100,
    Rings: [{ Name: 'Synthetic 1 A Ring', RingClass: 'eRingClass_Icy', InnerRad: 200, OuterRad: 900, MassMT: 100 }]
  }, 'Planet', '9007199254741039', 1), m => m / 20)!;
  host.add(ring.group);
  const optics = cases[4][1];
  const geometry = new THREE.SphereGeometry(), surface = new THREE.MeshBasicMaterial();
  const near = new THREE.Mesh(geometry, surface), far = new THREE.Mesh(geometry, surface);
  near.position.set(-.3, 0, -9);
  far.position.set(.4, 0, -13);
  far.scale.setScalar(1.3);
  const a = createAtmosphereShell(optics), b = createAtmosphereShell(optics);
  near.add(a.mesh);
  far.add(b.mesh);
  const deck = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  far.add(deck);
  root.add(near, far);
  const decks = new Map([[b, deck]]);
  const overlap = createAtmosphereOverlap([a, b], [near, far], decks)!;
  const compositor = createAtmosphereRingCompositor([ring], [a, b], decks)!;
  const camera = new THREE.PerspectiveCamera(40, 1, .1, 100);
  const frame = () => { root.updateMatrixWorld(true); overlap(camera, true); compositor.update(camera, true); };
  return { ring, a, b, near, far, deck, frame, compositor, dispose() {
    compositor.dispose(); ring.dispose(); a.dispose(); b.dispose(); geometry.dispose(); surface.dispose();
  } };
}

test('each ring correction draws directly after its own ranked atmosphere and deck, before nearer gas', () => {
  const { ring, a, b, far, deck, frame, dispose } = scene();
  frame();
  const slots = ring.group.children.slice(2) as THREE.Mesh[];
  assert.equal(slots.length, 2);
  assert.ok(slots.every(slot => slot.visible));
  const [extinctionA, scatterA] = a.mesh.children, [extinctionB, scatterB] = b.mesh.children;
  assert.ok(scatterB.renderOrder < extinctionA.renderOrder, 'the farther shell is ranked first');
  // Slot 0 binds the frontmost shell, slot 1 the farther one.
  assert.ok(slots[1].renderOrder > scatterB.renderOrder && slots[1].renderOrder > deck.renderOrder);
  assert.ok(slots[1].renderOrder < extinctionA.renderOrder);
  assert.ok(slots[0].renderOrder > scatterA.renderOrder && slots[0].renderOrder < RING_RENDER_ORDER.near);
  const overlay = deck.children[0];
  assert.equal(overlay.visible, true);
  assert.ok(overlay.renderOrder > slots[1].renderOrder && overlay.renderOrder < extinctionA.renderOrder);
  assert.ok(extinctionB.renderOrder < scatterB.renderOrder);
  // Without a shared ray the shells are not ranked: established orders return.
  far.position.x = 40;
  frame();
  assert.equal(slots[0].renderOrder, RING_RENDER_ORDER.near);
  assert.equal(b.layer(), null);
  far.position.x = .4;
  frame();
  assert.notEqual(b.layer(), null);
  far.visible = false;
  frame();
  assert.equal(slots[0].renderOrder, RING_RENDER_ORDER.near);
  assert.equal(overlay.renderOrder, CLOUD_RING_OVERLAY_ORDER);
  dispose();
});

test('the post-shell order stays inside the gap before the next ranked shell', () => {
  for (const n of [2, 3, 8, 40]) {
    const gap = .2 / n;
    for (let rank = 0; rank < n - 1; rank++) {
      const order = 1.6 + 1.25 * (rank + .5) / n, nextExtinction = 1.6 + 1.25 * (rank + 1.5) / n - gap;
      for (const deckOrder of [null, order + gap, order - 2 * gap]) {
        const after = ringAfterShell({ order, gap }, deckOrder)!;
        assert.ok(after.ring > Math.max(order, deckOrder ?? -Infinity));
        assert.ok(after.deck > after.ring && after.deck < nextExtinction);
      }
    }
  }
  assert.equal(ringAfterShell(null, 2.5), null);
});
