import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import {
  GM_EARTH, GM_SUN, ROCHE_FLUID, ROCHE_RIGID, ROUTH_MASS_FRACTION, accelerationAt, barycentreMembers, bodyMass,
  domingosCriticalAxis, effectivePotential, hillSphere, hostMass, lagrangeFrame, lagrangePositionsAt, orbitPlaneNormal, pairFrameAt,
  pairInfluence, rocheLimits, twoBodyPairs, zeroVelocityContours
} from '../src/domain/gravityZones.ts';
import { eggletonRocheFactor } from '../src/domain/binaryInteraction.ts';
import { syzygyVeilDemo } from '../src/domain/eclipseDemo.ts';
import type { BodyRecord, RawScan, SystemSnapshot } from '../src/domain/types.ts';

const AU = 149_597_870_700, RSUN = 695_700_000, REARTH = 6_371_000;
const EPOCH = '2026-12-17T00:00:00Z';
const period = (axis: number, gm: number) => 2 * Math.PI * Math.sqrt(axis ** 3 / gm);
const close = (actual: number, expected: number, rel: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= rel * Math.abs(expected), what + ': ' + actual + ' vs ' + expected);

const orbit = (parents: Record<string, number>[], axis: number, per: number, extra: RawScan = {}): RawScan => ({
  Parents: parents, SemiMajorAxis: axis, OrbitalPeriod: per, Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0,
  AscendingNode: 0, MeanAnomaly: 0, ...extra });

function snapshot(records: [number, string, BodyRecord['kind'], RawScan][]): SystemSnapshot {
  const address = '9007199254711099';
  return { address, name: 'Bench', bodies: records.map(([id, name, kind, fields]) => ({ id, name, kind,
    scan: { timestamp: EPOCH, BodyID: id, SystemAddress: address, ...fields } })) };
}

/** Sun, Earth (mass 1 M⊕ at 1 AU) and the Moon. */
function sunEarthMoon(options: { earthMass?: number | null; moonAxis?: number; sunMass?: number } = {}): SystemSnapshot {
  const sun = options.sunMass ?? 1, earth = options.earthMass === undefined ? 1 : options.earthMass;
  const moonAxis = options.moonAxis ?? 384_400_000;
  return snapshot([
    [0, 'Sun', 'Star', { StarType: 'G', StellarMass: sun, Radius: RSUN, SurfaceTemperature: 5772 }],
    [1, 'Earth', 'Planet', { ...(earth === null ? {} : { MassEM: earth }), Radius: REARTH, ...orbit([{ Star: 0 }], AU, period(AU, GM_SUN * 1 + GM_EARTH)) }],
    [2, 'Moon', 'Planet', { MassEM: 0.0123, Radius: 1_737_400, ...orbit([{ Planet: 1 }, { Star: 0 }], moonAxis, period(moonAxis, GM_EARTH * 1.0123)) }]
  ]);
}

test('Hill sphere of the Earth matches the textbook ~1.5 million km and the Moon is inside the prograde guide', () => {
  const tree = buildHierarchy(sunEarthMoon());
  const hill = hillSphere(tree, 1);
  assert.equal(hill.status, 'ok');
  close(hill.circularM!, AU * Math.cbrt(GM_EARTH / (3 * GM_SUN)), 1e-12, 'r_H');
  close(hill.circularM!, 1.4966e9, 1e-3, 'r_H in metres');
  assert.equal(hill.host!.mass!.source, 'recorded');
  assert.equal(hill.host!.keplerConsistent, true);
  close(hill.progradeGuideM!, 0.4895 * hill.circularM!, 1e-12, 'prograde guide (e = 0)');
  close(hill.retrogradeGuideM!, 0.9309 * hill.circularM!, 1e-12, 'retrograde guide (e = 0)');
  assert.deepEqual(hill.satellites.map(s => s.zone), ['inside-guide']);
});

test('Domingos guides shrink with eccentricity and a satellite beyond them is flagged, not removed', () => {
  assert.ok(domingosCriticalAxis(1, 0.2, 0, false) < domingosCriticalAxis(1, 0, 0, false));
  assert.equal(domingosCriticalAxis(1, 0.99, 0.5, false), 0);
  const tree = buildHierarchy(sunEarthMoon({ moonAxis: 1.0e9 }));
  const hill = hillSphere(tree, 1);
  assert.equal(hill.satellites[0].zone, 'beyond-guide');
  const far = hillSphere(buildHierarchy(sunEarthMoon({ moonAxis: 2.0e9 })), 1);
  assert.equal(far.satellites[0].zone, 'outside-hill');
});

test('missing masses are never defaulted and a contradictory host mass is reported', () => {
  const unknown = hillSphere(buildHierarchy(sunEarthMoon({ earthMass: null })), 1);
  assert.equal(unknown.status, 'unavailable');
  assert.equal(unknown.circularM, null);
  assert.match(unknown.reasons.join(), /Body mass unknown/);
  // A recorded StellarMass of 3 contradicts the 1 M☉ orbit: kept, but approximate and reported.
  const tree = buildHierarchy(sunEarthMoon({ sunMass: 3 }));
  const host = hostMass(tree, 1)!;
  assert.equal(host.keplerConsistent, false);
  close(host.keplerGm!, GM_SUN, 1e-6, 'Kepler host GM');
  const hill = hillSphere(tree, 1);
  assert.equal(hill.status, 'approximate');
  assert.equal(hill.host!.mass!.source, 'recorded');
});

test('Roche limits: rigid and fluid coefficients, the rigid identity and per-satellite density', () => {
  const tree = buildHierarchy(sunEarthMoon());
  const roche = rocheLimits(tree, 1);
  assert.equal(roche.status, 'ok');
  close(roche.hostDensityKgM3!, 5514, 0.01, 'Earth bulk density');
  const rocky = roche.reference.find(r => r.label === 'Rocky')!;
  close(rocky.fluidM / rocky.rigidM, ROCHE_FLUID / ROCHE_RIGID, 1e-12, 'fluid/rigid');
  close(rocky.fluidM, 2.44 * REARTH * Math.cbrt(roche.hostDensityKgM3! / 3000), 1e-12, 'fluid formula');
  // Rigid limit equals R_s (2 M / m)^(1/3) to the 1.26 ~ 2^(1/3) rounding.
  const moon = roche.satellites[0];
  const moonMassRatio = 1 / 0.0123;
  close(moon.rigidM!, 1_737_400 * Math.cbrt(2 * moonMassRatio), 0.001, 'rigid identity');
  assert.equal(moon.zone, 'outside');
  const barycentre = rocheLimits(buildHierarchy(syzygyVeilDemo()), 0);
  assert.equal(barycentre.status, 'unavailable');
});

test('Lagrange points match the Earth-Moon reference values and the Routh criterion', () => {
  const mu = 0.012150585;
  const frame = lagrangeFrame(mu);
  close(frame.points.L1[0], 0.836915, 2e-6, 'L1');
  close(frame.points.L2[0], 1.155682, 2e-6, 'L2');
  close(frame.points.L3[0], -1.005063, 2e-6, 'L3');
  close(frame.points.L4[1], Math.sqrt(3) / 2, 1e-12, 'L4');
  assert.equal(frame.trojanStable, true);
  close(ROUTH_MASS_FRACTION, 0.0385209, 1e-6, 'Routh');
  assert.equal(lagrangeFrame(0.5).trojanStable, false);
  // Collinear points are equilibria: the gradient of the effective potential vanishes.
  for (const name of ['L1', 'L2', 'L3'] as const) {
    const x = frame.points[name][0], h = 1e-6;
    const slope = (effectivePotential(x + h, 0, mu) - effectivePotential(x - h, 0, mu)) / (2 * h);
    assert.ok(Math.abs(slope) < 1e-6, name + ' slope ' + slope);
  }
  // A tiny mass ratio still resolves L1 near the Hill radius (mu/3)^(1/3).
  const tiny = lagrangeFrame(3e-6);
  close(1 - 3e-6 - tiny.points.L1[0], Math.cbrt(1e-6), 0.01, 'L1 Hill distance');
});

test('barycentre members, summed masses and circumbinary host mass in the Syzygy Veil demo', () => {
  const tree = buildHierarchy(syzygyVeilDemo());
  assert.deepEqual(barycentreMembers(tree, 0), [1, 2]);
  const total = bodyMass(tree, 0)!;
  assert.equal(total.source, 'summed');
  close(total.gm, GM_SUN * 1.45, 1e-9, 'summed barycentre');
  const giantHost = hostMass(tree, 3)!;
  assert.equal(giantHost.mass!.source, 'summed');
  assert.equal(giantHost.keplerConsistent, true);
  assert.equal(hillSphere(tree, 1).status, 'unavailable', 'a binary member has no Hill sphere');
  const binary = twoBodyPairs(tree).find(p => p.kind === 'barycentric')!;
  const influence = pairInfluence(tree, binary);
  assert.equal(influence.status, 'ok');
  close(influence.separationM!, 0.12 * AU, 1e-9, 'relative axis');
  close(influence.primaryLobeM!, 0.12 * AU * eggletonRocheFactor(1 / 0.45), 1e-12, 'lobe of A');
  close(influence.secondaryLobeM!, 0.12 * AU * eggletonRocheFactor(0.45), 1e-12, 'lobe of B');
  assert.equal(influence.lagrange!.trojanStable, false);
});

test('barycentric axes that contradict the recorded masses give no lobes or Lagrange points', () => {
  const sep = 0.2 * AU, per = period(sep, GM_SUN * 1.5);
  const tree = buildHierarchy(snapshot([
    [0, 'AB', 'Barycentre', {}],
    [1, 'A', 'Star', { StellarMass: 1, Radius: RSUN, ...orbit([{ Null: 0 }], sep / 2, per) }],
    [2, 'B', 'Star', { StellarMass: 0.5, Radius: RSUN / 2, ...orbit([{ Null: 0 }], sep / 2, per, { Periapsis: 180 }) }]
  ]));
  const influence = pairInfluence(tree, twoBodyPairs(tree)[0]);
  assert.equal(influence.status, 'mass-inconsistent');
  assert.equal(influence.lagrange, null);
});

test('instantaneous Lagrange positions: L4 is equidistant from both bodies and L1 lies between them', () => {
  const tree = buildHierarchy(syzygyVeilDemo());
  const influence = pairInfluence(tree, twoBodyPairs(tree).find(p => p.kind === 'barycentric')!);
  const utc = Date.parse('2026-11-25T06:00:00Z');
  const at = lagrangePositionsAt(tree, influence, utc)!;
  const pos = positionsAt(tree, utc, 'linear', 1);
  const a = pos.get(1)!, b = pos.get(2)!;
  const dist = (p: { x: number; y: number; z: number }, q: { x: number; y: number; z: number }) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
  close(dist(at.points.L4, a), at.separationM, 1e-9, 'L4 to A');
  close(dist(at.points.L4, b), at.separationM, 1e-9, 'L4 to B');
  close(dist(at.points.L1, a) + dist(at.points.L1, b), at.separationM, 1e-9, 'L1 collinear between');
  close(at.separationM, 0.12 * AU, 1e-6, 'circular separation');
});

test('acceleration sums recorded masses only and counts what it could not use', () => {
  const tree = buildHierarchy(sunEarthMoon());
  const pos = positionsAt(tree, Date.parse(EPOCH), 'linear', 1);
  const sample = accelerationAt(tree, pos, { x: 0, y: 2 * AU, z: 0 });
  assert.equal(sample.sources, 3);
  close(sample.magnitude, GM_SUN / (2 * AU) ** 2, 0.01, 'solar acceleration at 2 AU');
  const noMass = buildHierarchy(sunEarthMoon({ earthMass: null }));
  assert.equal(accelerationAt(noMass, positionsAt(noMass, Date.parse(EPOCH), 'linear', 1), { x: 0, y: 2 * AU, z: 0 }).missing, 1);
});

test('direct pairs come from the hierarchy only, never from display proximity', () => {
  const pairs = twoBodyPairs(buildHierarchy(sunEarthMoon()));
  assert.deepEqual(pairs.map(p => [p.kind, p.primaryId, p.secondaryId]), [['direct', 0, 1], ['direct', 1, 2]]);
  const earthMoon = pairInfluence(buildHierarchy(sunEarthMoon()), pairs[1]);
  assert.equal(earthMoon.status, 'ok');
  close(earthMoon.lagrange!.mu, 0.0123 / 1.0123, 1e-9, 'Earth-Moon mu');
});

test('zero-velocity contours: the L1 curve passes through L1 and encloses both bodies', () => {
  const mu = 0.2;
  const frame = lagrangeFrame(mu);
  const contours = zeroVelocityContours(mu);
  assert.ok(contours.lobes.length > 0 && contours.L2.length > 0 && contours.L3.length > 0);
  let nearest = Infinity, minX = Infinity, maxX = -Infinity;
  for (let i = 0; i < contours.lobes.length; i += 2) {
    const x = contours.lobes[i], y = contours.lobes[i + 1];
    nearest = Math.min(nearest, Math.hypot(x - frame.points.L1[0], y));
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
  }
  assert.ok(nearest < 0.03, 'L1 curve touches L1: ' + nearest);
  assert.ok(minX < -mu && maxX > 1 - mu, 'lobes reach beyond both bodies');
  assert.ok(maxX < frame.points.L2[0] && minX > frame.points.L3[0], 'lobes stay inside L2 and L3');
});

test('pair frame and acceleration helpers: barycentre origin, normal from the orbit, dominant source', () => {
  const tree = buildHierarchy(syzygyVeilDemo());
  const influence = pairInfluence(tree, twoBodyPairs(tree).find(p => p.kind === 'barycentric')!);
  const pos = positionsAt(tree, Date.parse(EPOCH), 'linear', 1);
  const frame = pairFrameAt(tree, influence, pos)!;
  const bary = pos.get(0)!;
  assert.ok(Math.hypot(frame.origin.x - bary.x, frame.origin.y - bary.y, frame.origin.z - bary.z) < 1e-3 * frame.separationM * 1e-6, 'origin at the barycentre');
  close(frame.xAxis.x * frame.yAxis.x + frame.xAxis.y * frame.yAxis.y + frame.xAxis.z * frame.yAxis.z + 1, 1, 1e-9, 'orthogonal axes');
  const sem = buildHierarchy(sunEarthMoon());
  const p = positionsAt(sem, Date.parse(EPOCH), 'linear', 1);
  const onEarth = accelerationAt(sem, p, p.get(1)!, 1);
  assert.equal(onEarth.dominantId, 0, 'the Sun dominates the Earth\'s acceleration');
  const onMoon = accelerationAt(sem, p, p.get(2)!, 2);
  assert.equal(onMoon.dominantId, 0, 'the Sun also out-pulls the Earth at the Moon');
  assert.ok(orbitPlaneNormal(sem.nodes.get(1)!.orbit.geometry!)!.z > 0.999);
});
