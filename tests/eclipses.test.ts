import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ECLIPSE_MAX_OCCLUDERS, ECLIPSE_PATTERN, ECLIPSE_UNION_SAMPLES, discCoveredFraction, eclipseBodies, eclipseEvents,
  eclipseGeometry, eclipseKind, eclipseVisibleFraction, mayOcclude, rotateEclipseGeometry, segmentArea
} from '../src/domain/eclipses.ts';
import type { EclipseBody, EclipseGeometry, EclipseSphere } from '../src/domain/eclipses.ts';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { SOLAR_REFERENCE, computeSystemIllumination } from '../src/domain/stellarRadiometry.ts';
import { displayLightSet, orientDisplayLightSet, systemLightingExposure, withEclipses } from '../src/rendering/lightingDisplay.ts';
import { createPhysicalLightUniforms, writePhysicalLights } from '../src/rendering/physicalLightMaterial.ts';
import { ECLIPSE_FRAGMENT_LIBRARY } from '../src/rendering/eclipseShader.ts';
import { DEMO_SYSTEMS } from '../src/domain/demoGallery.ts';
import type { BodyRecord, RawScan, Vector3 } from '../src/domain/types.ts';

const AU = SOLAR_REFERENCE.astronomicalUnitM, RSUN = SOLAR_REFERENCE.radiusM;
type V = Vector3;
const v = (x: number, y: number, z: number): V => ({ x, y, z });
const norm = (a: V) => Math.hypot(a.x, a.y, a.z);
const sub = (a: V, b: V) => v(a.x - b.x, a.y - b.y, a.z - b.z);
const scale = (a: V, k: number) => v(a.x * k, a.y * k, a.z * k);
const dot = (a: V, b: V) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: V, b: V) => v(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const unit = (a: V) => scale(a, 1 / norm(a));

/** Independent reference: visible solid-angle fraction of a uniformly bright
 * spherical source from point p, by exact 3D ray-sphere tests over a fine
 * (theta, phi) grid of the source's cap (no planar approximation). */
function bruteVisible(p: V, source: EclipseSphere, occluders: readonly EclipseSphere[], n = 360): number {
  const toS = sub(source, p), dS = norm(toS), u = unit(toS);
  const a = Math.asin(source.radius / dS);
  const helper = Math.abs(u.x) < 0.9 ? v(1, 0, 0) : v(0, 1, 0);
  const t1 = unit(cross(u, helper)), t2 = cross(u, t1);
  let total = 0, open = 0;
  for (let i = 0; i < n; i++) {
    const theta = a * (i + 0.5) / n, w = Math.sin(theta);
    for (let j = 0; j < n; j++) {
      const phi = 2 * Math.PI * (j + 0.5) / n;
      const d = v(u.x * Math.cos(theta) + (t1.x * Math.cos(phi) + t2.x * Math.sin(phi)) * Math.sin(theta),
        u.y * Math.cos(theta) + (t1.y * Math.cos(phi) + t2.y * Math.sin(phi)) * Math.sin(theta),
        u.z * Math.cos(theta) + (t1.z * Math.cos(phi) + t2.z * Math.sin(phi)) * Math.sin(theta));
      total += w;
      let blocked = false;
      for (const o of occluders) {
        const rel = sub(o, p), t = dot(rel, d);
        if (t <= 0 || t >= dS) continue;
        if (norm(sub(rel, scale(d, t))) < o.radius) { blocked = true; break; }
      }
      if (!blocked) open += w;
    }
  }
  return open / total;
}

/** Hand-built geometry for one source slot (receiver radii, receiver at origin). */
function geometry(source: EclipseSphere, occluders: EclipseSphere[]): EclipseGeometry {
  return { version: 'eclipse-1', receiverId: 0, receiverRadiusM: 1, sources: [source], occluders,
    masks: [occluders.reduce((m, _, k) => m | (1 << k), 0)], dropped: 0 };
}

// Sun-like source 1 AU away along +X, in units of an Earth-sized receiver.
const RE = 6.371e6;
const SUN: EclipseSphere = { id: 1, x: AU / RE, y: 0, z: 0, radius: RSUN / RE };

test('segment and disc overlap match closed forms', () => {
  assert.ok(Math.abs(segmentArea(1, 1) - Math.PI / 2) < 1e-12, 'half disc');
  assert.ok(Math.abs(segmentArea(1, 2) - Math.PI) < 1e-12, 'full disc');
  // Thin segment: series branch agrees with the direct formula across the switch.
  const h = 1.24e-3, direct = (() => { const t = 4 * Math.asin(Math.sqrt(h / 2)); return 0.5 * (t - Math.sin(t)); })();
  assert.ok(Math.abs(segmentArea(1, h) - direct) / direct < 1e-6);
  assert.equal(discCoveredFraction(0.5, 2), 0, 'disjoint');
  assert.equal(discCoveredFraction(3, 1), 1, 'total (umbra)');
  assert.ok(Math.abs(discCoveredFraction(0.4, 0.3) - 0.16) < 1e-15, 'annular = (b/a)^2');
  // Two equal discs one radius apart: lens area 2pi/3 - sqrt(3)/2.
  assert.ok(Math.abs(discCoveredFraction(1, 1) - (2 * Math.PI / 3 - Math.sqrt(3) / 2) / Math.PI) < 1e-12, 'lens');
  // A huge occluder whose edge passes through the source centre covers half.
  assert.ok(Math.abs(discCoveredFraction(1e6, 1e6, 0) - 0.5) < 1e-6, 'straight edge through centre');
  // Continuity at the regime boundaries.
  for (const [b, c] of [[0.4, 0.6], [0.4, 1.4], [2, 1], [1, 1e-9]] as const) {
    const lo = discCoveredFraction(b, c * (1 - 1e-9)), hi = discCoveredFraction(b, c * (1 + 1e-9));
    assert.ok(Math.abs(lo - hi) < 1e-6, `continuous at b=${b} c=${c}: ${lo} ${hi}`);
  }
  assert.equal(eclipseKind(3, 1), 'total');
  assert.equal(eclipseKind(0.4, 0.3), 'annular');
  assert.equal(eclipseKind(0.9, 1.2), 'partial');
  assert.equal(eclipseKind(0.5, 2), null);
});

test('disc overlap agrees with planar numerical integration', () => {
  for (const [b, c] of [[0.3, 0.9], [0.8, 0.5], [1.7, 1.2], [4.5, 4.0], [250, 250.4], [0.05, 0.97]] as const) {
    const n = 1200;
    let hit = 0, all = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const x = -1 + 2 * (i + 0.5) / n, y = -1 + 2 * (j + 0.5) / n;
      if (x * x + y * y > 1) continue;
      all++;
      if ((x - c) ** 2 + y ** 2 < b * b) hit++;
    }
    assert.ok(Math.abs(discCoveredFraction(b, c) - hit / all) < 2e-3, `b=${b} c=${c}: ${discCoveredFraction(b, c)} vs ${hit / all}`);
  }
});

test('single occluder: penumbra, umbra and annular match 3D ray casting', () => {
  // Moon-sized occluder at lunar distance toward the Sun, sampled across its shadow.
  const dMoon = 3.84e8 / RE, rMoon = 1.7374e6 / RE;
  for (const offset of [0, 0.004, 0.012, 0.03, 0.06]) {
    const moon: EclipseSphere = { id: 2, x: dMoon, y: offset * dMoon, z: 0, radius: rMoon };
    const g = geometry(SUN, [moon]);
    const p = v(1, 0, 0);
    const brute = bruteVisible(p, SUN, [moon]);
    assert.ok(Math.abs(eclipseVisibleFraction(g, 0, p) - brute) < 2e-3, `moon offset ${offset}: ${eclipseVisibleFraction(g, 0, p)} vs ${brute}`);
  }
  // Annular: a smaller apparent occluder centred on the source.
  const small: EclipseSphere = { id: 3, x: 4.05e8 / RE, y: 0, z: 0, radius: 1.7374e6 / RE };
  const annular = eclipseVisibleFraction(geometry(SUN, [small]), 0, v(1, 0, 0));
  const b = Math.asin(small.radius / (small.x - 1)) / Math.asin(SUN.radius / (SUN.x - 1));
  assert.ok(b < 1 && Math.abs(annular - (1 - b * b)) < 1e-6, 'annular fraction 1 - (b/a)^2');
  assert.ok(Math.abs(annular - bruteVisible(v(1, 0, 0), SUN, [small])) < 2e-3);
  // Planet-on-moon (lunar eclipse): the receiver behind a large planet.
  const planet: EclipseSphere = { id: 4, x: 60, y: 0.2, z: 0, radius: 1 * 3.67 }; // planet 3.67 moon radii at 60
  const behind = v(-1, 0, 0);
  const g = geometry(SUN, [planet]);
  for (const p of [v(1, 0, 0), v(0, 1, 0), v(0, 0, 1), behind]) {
    assert.ok(Math.abs(eclipseVisibleFraction(g, 0, p) - bruteVisible(p, SUN, [planet])) < 2e-3);
  }
});

test('overlapping occluders combine without double counting', () => {
  const p = v(1, 0, 0);
  const a = Math.asin(SUN.radius / (SUN.x - 1));
  const at = (angleX: number, angleY: number, radiusAngle: number, distance: number, id: number): EclipseSphere =>
    ({ id, x: 1 + distance, y: Math.tan(angleY * a) * distance, z: Math.tan(angleX * a) * distance, radius: Math.sin(radiusAngle * a) * distance });
  const cases: EclipseSphere[][] = [
    [at(0.3, 0, 0.6, 5e4, 2), at(-0.1, 0.2, 0.5, 9e4, 3)],          // strong mutual overlap
    [at(0.7, 0, 0.5, 5e4, 2), at(-0.7, 0, 0.5, 9e4, 3)],            // disjoint on the disc: exact sum
    [at(0.2, 0.2, 0.45, 5e4, 2), at(-0.3, 0.1, 0.4, 7e4, 3), at(0.0, -0.4, 0.5, 9e4, 4)] // three
  ];
  for (const occluders of cases) {
    const g = geometry(SUN, occluders);
    const visible = eclipseVisibleFraction(g, 0, p), brute = bruteVisible(p, SUN, occluders, 500);
    const single = occluders.map(o => 1 - eclipseVisibleFraction(geometry(SUN, [o]), 0, p));
    const covered = 1 - visible;
    assert.ok(covered >= Math.max(...single) - 1e-12 && covered <= Math.min(1, single.reduce((s, x) => s + x, 0)) + 1e-12, 'union bounds');
    assert.ok(Math.abs(visible - brute) < 0.02, `union ${visible} vs brute ${brute}`);
  }
  // Disjoint case is exact (zero correction).
  const disjoint = cases[1], g = geometry(SUN, disjoint);
  const sum = disjoint.map(o => 1 - eclipseVisibleFraction(geometry(SUN, [o]), 0, p)).reduce((s, x) => s + x, 0);
  assert.ok(Math.abs((1 - eclipseVisibleFraction(g, 0, p)) - sum) < 1e-12);
  // The same occluder listed twice never counts twice.
  const twice = geometry(SUN, [cases[0][0], { ...cases[0][0], id: 9 }]);
  assert.ok(Math.abs(eclipseVisibleFraction(twice, 0, p) - eclipseVisibleFraction(geometry(SUN, [cases[0][0]]), 0, p)) < 0.02);
  assert.equal(ECLIPSE_PATTERN.length, ECLIPSE_UNION_SAMPLES);
});

test('each star is eclipsed independently; foreground star occults its companion', () => {
  const red: EclipseSphere = { id: 7, x: AU / RE, y: 0.05 * AU / RE, z: 0, radius: 0.5 * RSUN / RE };
  const moon: EclipseSphere = { id: 2, x: 3.84e8 / RE, y: 0, z: 0, radius: 3e6 / RE };
  const g: EclipseGeometry = { version: 'eclipse-1', receiverId: 0, receiverRadiusM: 1, sources: [SUN, red], occluders: [moon],
    masks: [1, 1], dropped: 0 };
  const p = v(1, 0, 0);
  assert.equal(eclipseVisibleFraction(g, 0, p), 0, 'totally eclipsed white star');
  assert.equal(eclipseVisibleFraction(g, 1, p), 1, 'companion unaffected');
  // A star in front of its companion blocks it as an opaque disc.
  const behind: EclipseSphere = { id: 8, x: 3 * AU / RE, y: 0, z: 0, radius: 2 * RSUN / RE };
  const front: EclipseSphere = { id: 9, x: AU / RE, y: 0, z: 0, radius: RSUN / RE };
  const occ: EclipseGeometry = { version: 'eclipse-1', receiverId: 0, receiverRadiusM: 1, sources: [behind, front], occluders: [front],
    masks: [1, 0], dropped: 0 };
  const covered = 1 - eclipseVisibleFraction(occ, 0, p);
  assert.ok(covered > 0.2 && Math.abs(covered - (1 - bruteVisible(p, behind, [front]))) < 3e-3, 'stellar occultation');
  assert.equal(eclipseVisibleFraction(occ, 1, p), 1, 'never eclipses itself');
});

test('culling is conservative and the geometry is rigid-rotation invariant', () => {
  let seed = 12345;
  const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let trial = 0; trial < 40; trial++) {
    const source: EclipseSphere = { id: 1, x: 2e4, y: 0, z: 0, radius: 100 * (0.5 + rand()) };
    const d = 20 + rand() * 2000;
    const o: EclipseSphere = { id: 2, x: d, y: (rand() - 0.5) * 0.04 * d, z: (rand() - 0.5) * 0.04 * d, radius: 0.2 + rand() * 4 };
    const bound = 1 + rand() * 2;
    const allowed = mayOcclude(source, o, bound);
    for (let k = 0; k < 60; k++) {
      const dir = unit(v(rand() - 0.5, rand() - 0.5, rand() - 0.5));
      const p = scale(dir, bound * rand() ** (1 / 3));
      if (bruteVisible(p, source, [o], 40) < 1 - 1e-9) assert.ok(allowed, `missed occlusion at trial ${trial}`);
    }
  }
  // Rotation invariance (display orientation / inspector frame).
  const moon: EclipseSphere = { id: 2, x: 3.84e8 / RE, y: 2.1e6 / RE, z: -1e6 / RE, radius: 1.7374e6 / RE };
  const g = geometry(SUN, [moon]);
  const axis = unit(v(0.3, -0.7, 0.65)), angle = 1.234;
  const rotate = (q: V) => {
    const c = Math.cos(angle), s = Math.sin(angle), k = dot(axis, q), x = cross(axis, q);
    return v(q.x * c + x.x * s + axis.x * k * (1 - c), q.y * c + x.y * s + axis.y * k * (1 - c), q.z * c + x.z * s + axis.z * k * (1 - c));
  };
  const turned = rotateEclipseGeometry(g, rotate)!;
  for (const p of [v(1, 0, 0), unit(v(1, 0.3, 0)), unit(v(0.9, -0.1, 0.2))]) {
    assert.ok(Math.abs(eclipseVisibleFraction(g, 0, p) - eclipseVisibleFraction(turned, 0, rotate(p))) < 1e-9);
  }
});

// ---- Hierarchy-driven cases (physical positions only) ---------------------
const EPOCH = Date.parse('2026-11-21T00:00:00Z');
const orbit = (parents: Record<string, number>[], axis: number, period: number, extra: RawScan = {}): RawScan => ({
  Parents: parents, SemiMajorAxis: axis, OrbitalPeriod: period, Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0,
  AscendingNode: 0, MeanAnomaly: 0, timestamp: new Date(EPOCH).toISOString(), ...extra
});
const star = (id: number, scan: RawScan = {}): BodyRecord => ({ id, name: 'Star ' + id, kind: 'Star',
  scan: { StarType: 'G', Radius: RSUN, SurfaceTemperature: 5772, ...scan } });
const world = (id: number, scan: RawScan): BodyRecord => ({ id, name: 'World ' + id, kind: 'Planet', scan: { PlanetClass: 'Rocky body', ...scan } });
// Planet at 1 AU with a moon whose orbit is coplanar; both start at mean
// anomaly 0 (moon between star and planet only when its phase is 180 deg).
function system(moonScan: RawScan = { Radius: 1.7374e6 }): BodyRecord[] {
  return [
    star(0),
    world(1, { Radius: RE, ...orbit([{ Star: 0 }], AU, 365.25 * 86400) }),
    world(2, { ...orbit([{ Planet: 1 }, { Star: 0 }], 3.84e8, 27.3 * 86400, { MeanAnomaly: 180 }), ...moonScan })
  ];
}
const build = (bodies: BodyRecord[]) => buildHierarchy({ address: '18446744073709551615', name: 'Eclipse fixture', bodies });

test('hierarchy: moon shadow on planet and planet shadow on moon at the shared UTC', () => {
  const tree = build(system());
  const physical = positionsAt(tree, EPOCH, 'linear', 1);
  const bodies = eclipseBodies(tree, physical);
  assert.deepEqual(bodies.map(b => b.id), [0, 1, 2]);
  const exposure = systemLightingExposure(tree);
  const lit = (id: number) => withEclipses(displayLightSet(computeSystemIllumination(tree, EPOCH, id, physical), exposure), id, bodies);
  const onPlanet = eclipseEvents(lit(1).eclipse ?? null);
  assert.equal(onPlanet.length, 1);
  assert.equal(onPlanet[0].occluderId, 2);
  assert.equal(onPlanet[0].dayside, true);
  // Moon at full phase position? Here the moon sits sunward: its own eclipse geometry must not include the planet.
  assert.equal(eclipseEvents(lit(2).eclipse ?? null).length, 0);
  // Half a SYNODIC month later (moon anti-sunward) the planet shadows the moon.
  const synodicDays = 1 / (1 / 27.3 - 1 / 365.25);
  const later = EPOCH + synodicDays * 86400e3 / 2;
  const physicalLater = positionsAt(tree, later, 'linear', 1);
  const set = withEclipses(displayLightSet(computeSystemIllumination(tree, later, 2, physicalLater), exposure), 2, eclipseBodies(tree, physicalLater));
  const lunar = eclipseEvents(set.eclipse ?? null);
  assert.equal(lunar.length, 1);
  assert.equal(lunar[0].occluderId, 1);
  assert.equal(lunar[0].kind, 'total', 'an Earth-sized planet totally eclipses a near-side moon');
  // Determinism: same UTC, same geometry (pause / seek / warp re-evaluation).
  assert.deepEqual(withEclipses(displayLightSet(computeSystemIllumination(tree, later, 2, physicalLater), exposure), 2,
    eclipseBodies(tree, positionsAt(tree, later, 'linear', 1))).eclipse, set.eclipse);
});

test('missing data never fabricates an eclipse; display gain never compensates', () => {
  // Moon without a recorded Radius: casts nothing, receives nothing.
  const tree = build(system({}));
  const physical = positionsAt(tree, EPOCH, 'linear', 1);
  const bodies = eclipseBodies(tree, physical);
  assert.deepEqual(bodies.map(b => b.id), [0, 1]);
  const exposure = systemLightingExposure(tree);
  const plain = displayLightSet(computeSystemIllumination(tree, EPOCH, 1, physical), exposure);
  const set = withEclipses(plain, 1, bodies);
  assert.equal(set.eclipse, null);
  assert.equal(withEclipses(displayLightSet(computeSystemIllumination(tree, EPOCH, 2, physical), exposure), 2, bodies).eclipse, null);
  // With the radius, the eclipse rides on the set while colours/gain/key stay identical.
  const full = build(system());
  const fp = positionsAt(full, EPOCH, 'linear', 1);
  const base = displayLightSet(computeSystemIllumination(full, EPOCH, 1, fp), systemLightingExposure(full));
  const eclipsed = withEclipses(base, 1, eclipseBodies(full, fp));
  assert.ok(eclipsed.eclipse);
  assert.deepEqual(eclipsed.lights, base.lights);
  assert.equal(eclipsed.gain, base.gain);
  assert.equal(eclipsed.key, base.key);
  // Unpositioned moon (no orbit): excluded.
  const lost = build([star(0), world(1, { Radius: RE, ...orbit([{ Star: 0 }], AU, 365.25 * 86400) }),
    world(2, { Radius: 1.7e6, Parents: [{ Planet: 1 }, { Star: 0 }] })]);
  assert.deepEqual(eclipseBodies(lost, positionsAt(lost, EPOCH, 'linear', 1)).map(b => b.id), [0, 1]);
});

test('eclipse uniforms follow the light slots and the view rotation', () => {
  const tree = build(system());
  const physical = positionsAt(tree, EPOCH, 'linear', 1);
  const set = withEclipses(displayLightSet(computeSystemIllumination(tree, EPOCH, 1, physical), systemLightingExposure(tree)), 1,
    eclipseBodies(tree, physical));
  const uniforms = createPhysicalLightUniforms();
  writePhysicalLights(uniforms, set);
  assert.equal(uniforms.eclipseMask.value[0], 1);
  const source = uniforms.eclipseSource.value[0];
  assert.ok(Math.abs(source.w - RSUN / RE) < 1e-6 * (RSUN / RE));
  // Orientation (orrery system frame) rotates eclipse vectors with the light directions.
  const rotate = (q: V) => v(-q.y, q.x, q.z);
  const oriented = orientDisplayLightSet(set, rotate)!;
  writePhysicalLights(uniforms, oriented);
  const s = oriented.eclipse!.sources[0]!, l = oriented.lights[0].direction;
  assert.ok(dot(unit(v(s.x, s.y, s.z)), l) > 0.9999, 'eclipse source agrees with the light direction');
  // No geometry -> masks cleared.
  writePhysicalLights(uniforms, { ...set, eclipse: null });
  assert.deepEqual(uniforms.eclipseMask.value, Array(uniforms.eclipseMask.value.length).fill(0));
  assert.ok(ECLIPSE_FRAGMENT_LIBRARY.includes('float eclipseVisible( int i, vec3 pView )'));
});

test('occluder budget keeps the largest bodies and is disclosed', () => {
  const bodies: EclipseBody[] = [{ id: 0, kind: 'Star', position: v(AU, 0, 0), radiusM: RSUN },
    { id: 1, kind: 'Planet', position: v(0, 0, 0), radiusM: RE }];
  for (let k = 0; k < ECLIPSE_MAX_OCCLUDERS + 3; k++) {
    bodies.push({ id: 10 + k, kind: 'Planet', position: v(2e8 + k * 1e7, 0, 0), radiusM: 1e5 * (k + 1) });
  }
  const g = eclipseGeometry(1, [[0]], bodies)!;
  assert.equal(g.occluders.length, ECLIPSE_MAX_OCCLUDERS);
  assert.equal(g.dropped, 3);
  assert.ok(!g.occluders.some(o => o.id === 10 || o.id === 11), 'smallest dropped');
});

test('synthetic eclipse demo produces moon, planet and moon-on-moon eclipses', () => {
  const demo = DEMO_SYSTEMS.find(s => s.name.startsWith('Syzygy Veil'));
  assert.ok(demo, 'demo present');
  const tree = buildHierarchy(demo);
  const kinds = new Set<string>();
  const pairs = new Set<string>();
  const day = 86400e3;
  for (let t = 0; t < 12 * day; t += day / 96) {
    const utc = Date.parse('2026-11-22T00:00:00Z') + t;
    const physical = positionsAt(tree, utc, 'linear', 1);
    const bodies = eclipseBodies(tree, physical);
    const exposure = systemLightingExposure(tree);
    for (const node of tree.nodes.values()) {
      if (node.kind !== 'Planet') continue;
      const set = withEclipses(displayLightSet(computeSystemIllumination(tree, utc, node.id, physical), exposure), node.id, bodies, 2);
      for (const e of eclipseEvents(set.eclipse ?? null)) {
        if (!e.dayside) continue;
        kinds.add(e.kind);
        const occluder = tree.nodes.get(e.occluderId)!, receiver = node;
        pairs.add((receiver.parentId === e.occluderId ? 'planet-on-moon' : occluder.parentId === receiver.id ? 'moon-on-planet' : 'moon-on-moon'));
      }
    }
  }
  for (const kind of ['partial', 'total', 'annular']) assert.ok(kinds.has(kind), 'demo shows ' + kind + ' eclipses');
  for (const pair of ['planet-on-moon', 'moon-on-planet', 'moon-on-moon']) assert.ok(pairs.has(pair), 'demo shows ' + pair);
});

test('eclipseVisible has exactly one call site per program (D3D11 compile size guard)', async () => {
  const { ATMOSPHERE_FRAGMENT_LIBRARY } = await import('../src/rendering/atmosphereShader.ts');
  const { RING_FRAGMENT_LIBRARY } = await import('../src/rendering/ringMaterial.ts');
  const count = (text: string) => text.split('eclipseVisible(').length - 1;
  // Definition + the single call inside eclipseEvaluate.
  assert.equal(count(ECLIPSE_FRAGMENT_LIBRARY), 2);
  assert.equal(count(ATMOSPHERE_FRAGMENT_LIBRARY), 0, 'atmosphere reads eclipseVis[ i ]');
  assert.equal(count(RING_FRAGMENT_LIBRARY.replace(ECLIPSE_FRAGMENT_LIBRARY, '')), 0, 'rings read eclipseVis[ i ]');
});
