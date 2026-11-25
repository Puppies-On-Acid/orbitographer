import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import {
  ASTRONOMICAL_UNIT_M, AXIS_MASS_TOLERANCE, MAX_ILLUSTRATED_PAIRS, REASON_TEXT, REGIME_LABEL, SOLAR_RADIUS_M,
  circularizationFraction, diskOuterFraction, eggletonRocheFactor, findResolvedStellarPairs,
  innerLagrangeFromDonor, instantaneousInteraction, periastronEnvelope, relativeOrbit, relativeVectorAt,
  rocheStreamPath, screenSystemInteractions, windDonorBasis
} from '../src/domain/binaryInteraction.ts';
import type { BinaryInteractionAssessment, InteractionRegime } from '../src/domain/binaryInteraction.ts';
import { barycentreRecord, syntheticPairBodies, tidalLanternDemo } from '../src/domain/binaryDemo.ts';
import type { SyntheticPair, SyntheticStar } from '../src/domain/binaryDemo.ts';
import { BINARY_REVIEW_CASES, binaryReviewTriple } from '../src/ui/binaryReviewFixture.ts';
import { DEMO_SYSTEMS } from '../src/domain/demoGallery.ts';
import { physicalPairSeparationAt } from '../src/domain/encounterDiagnostics.ts';
import { forecastPotentialOverlaps } from '../src/domain/encounters.ts';
import type { SystemSnapshot } from '../src/domain/types.ts';
import { createInteractionOverlay } from '../src/rendering/stellarInteractions.ts';

const AU = ASTRONOMICAL_UNIT_M, RSUN = SOLAR_RADIUS_M;
const EPOCH_MS = Date.parse('2026-11-18T12:00:00Z');
const G: SyntheticStar = { code: 'G', mass: 1.0, radius: 1.2, temperature: 5800, rotation: 'sync' };
const M: SyntheticStar = { code: 'M', mass: 0.5, radius: 0.4, temperature: 3500, rotation: 'sync' };

function system(pair: Partial<SyntheticPair> & Pick<SyntheticPair, 'stars' | 'separation'>, address = '9007199254990999'): SystemSnapshot {
  const full: SyntheticPair = { barycentreId: 0, above: [], ids: [1, 2], ...pair };
  return { address, name: 'Test · BINARY', bodies: [barycentreRecord(address, 'Test', 0, []), ...syntheticPairBodies(address, 'Test', full, ['A', 'B'])] };
}
const screenOf = (s: SystemSnapshot) => screenSystemInteractions(buildHierarchy(s));
const only = (s: SystemSnapshot): BinaryInteractionAssessment => {
  const screen = screenOf(s);
  assert.equal(screen.assessments.length, 1);
  return screen.assessments[0];
};
const codes = (a: BinaryInteractionAssessment) => new Set([...a.reasons, ...(a.primary?.reasons ?? [])].map(r => r.code));

test('Eggleton k(q) matches the brief to 1e-9 and rejects invalid mass ratios', () => {
  assert.ok(Math.abs(eggletonRocheFactor(1) - 0.3789205184) < 1e-9);
  assert.ok(Math.abs(eggletonRocheFactor(0.1) - 0.2067729241) < 1e-9);
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => eggletonRocheFactor(bad), RangeError);
  // Monotonic in q and bounded (R_L < d).
  let previous = 0;
  for (const q of [1e-4, 0.01, 0.1, 0.5, 1, 2, 10, 1e4]) {
    const k = eggletonRocheFactor(q);
    assert.ok(k > previous && k < 1 && Number.isFinite(k)); previous = k;
  }
});

test('lobe-filling separations are not one AU cutoff (worked examples, unit-safe)', () => {
  const k1 = eggletonRocheFactor(1), k01 = eggletonRocheFactor(0.1);
  assert.ok(Math.abs(10 * RSUN / k1 / AU - 0.1227) < 5e-4);
  assert.ok(Math.abs(100 * RSUN / k1 / AU - 1.227) < 5e-3);
  assert.ok(Math.abs(100 * RSUN / k01 / AU - 2.25) < 5e-3);
});

test('L1, circularisation and disk radii follow the Roche potential', () => {
  assert.ok(Math.abs(innerLagrangeFromDonor(0.5) - 0.5) < 1e-12);
  // Small accretor: Hill limit 1 - x_L1 = h (1 - h/3 + ...), h = (mu/3)^(1/3).
  for (const mu of [1e-6, 1e-4]) {
    const h = Math.cbrt(mu / 3);
    assert.ok(Math.abs((1 - innerLagrangeFromDonor(mu)) / (h * (1 - h / 3)) - 1) < 1e-3);
  }
  for (const q of [0.1, 0.3, 0.5, 1, 2]) {
    const mu = 1 / (1 + q);
    // Frank, King & Raine fit r_circ/a = (1+q)(0.5 - 0.227 log q)^4.
    const fkr = (1 + q) * (0.5 - 0.227 * Math.log10(q)) ** 4;
    assert.ok(Math.abs(circularizationFraction(mu) / fkr - 1) < 0.06, 'q=' + q);
    assert.ok(diskOuterFraction(q) > circularizationFraction(mu), 'disk extends beyond r_circ');
    // The L1 point lies beyond the volume-equivalent lobe radius.
    assert.ok(innerLagrangeFromDonor(mu) > eggletonRocheFactor(q));
  }
});

test('ballistic L1 stream curves under Coriolis and matches Lubow & Shu closest approach', () => {
  for (const q of [0.3, 0.5, 1]) {
    const mu = 1 / (1 + q);
    const path = rocheStreamPath(mu, 0);
    assert.ok(path.points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y) && p.z === 0));
    assert.ok(Math.abs(path.points[0].x - innerLagrangeFromDonor(mu)) < 1e-9 && path.points[0].y === 0);
    // Not a straight beam: deflected opposite to the orbital motion (-y).
    assert.ok(Math.min(...path.points.map(p => p.y)) < -0.05);
    const rmin = Math.min(...path.points.map(p => Math.hypot(p.x - 1, p.y)));
    assert.ok(Math.abs(rmin / (0.0488 * q ** -0.464) - 1) < 0.15, 'q=' + q + ' rmin ' + rmin);
    assert.ok(path.flightOrbits > 0.1 && path.flightOrbits < 0.5);
    assert.deepEqual(rocheStreamPath(mu, 0), path, 'deterministic');
  }
  const toDisk = rocheStreamPath(0.6, diskOuterFraction(2 / 3));
  assert.equal(toDisk.end, 'stop-radius');
});

const EXPECTED: Record<string, { regime: InteractionRegime; visual: string | null; disk?: string | null; hotspot?: string }> = {
  'rlof-bh': { regime: 'roche-overflow-candidate', visual: 'rlof-stream', disk: 'schematic', hotspot: 'disk-edge' },
  'rlof-ns': { regime: 'roche-overflow-candidate', visual: 'rlof-stream', disk: 'schematic', hotspot: 'disk-edge' },
  'rlof-wd': { regime: 'roche-overflow-candidate', visual: 'rlof-stream', disk: 'schematic', hotspot: 'disk-edge' },
  'rlof-star': { regime: 'roche-overflow-candidate', visual: 'rlof-stream', disk: null, hotspot: 'stellar-surface' },
  'wind-bh': { regime: 'wind-focused-candidate', visual: 'focused-wind', disk: 'faint', hotspot: 'none' },
  'eccentric': { regime: 'eccentric-periastron-candidate', visual: 'periastron-stream', disk: 'schematic', hotspot: 'disk-edge' },
  'quiet-bh': { regime: 'contact-or-unsupported', visual: null },
  'detached-wind': { regime: 'detached-roche-wind-unknown', visual: null }
};

test('review fixtures land on their intended regimes and visual plans', () => {
  assert.equal(BINARY_REVIEW_CASES.length, Object.keys(EXPECTED).length);
  for (const c of BINARY_REVIEW_CASES) {
    const a = only(c.system), want = EXPECTED[c.key];
    assert.equal(a.regime, want.regime, c.key);
    assert.equal(a.visual?.kind ?? null, want.visual, c.key);
    if (want.visual) {
      assert.equal(a.visual!.disk?.strength ?? null, want.disk, c.key);
      assert.equal(a.visual!.hotspot, want.hotspot, c.key);
      assert.equal(a.visual!.donorId, c.donorId); assert.equal(a.visual!.accretorId, c.accretorId);
    }
    assert.ok(REGIME_LABEL[a.regime].length > 0);
    for (const r of codes(a)) assert.ok(REASON_TEXT[r], r);
  }
  assert.ok(codes(only(BINARY_REVIEW_CASES.find(c => c.key === 'quiet-bh')!.system)).has('no-stellar-donor'));
  const wind = only(BINARY_REVIEW_CASES.find(c => c.key === 'wind-bh')!.system);
  assert.ok(codes(wind).has('wind-rate-unrecorded') && codes(wind).has('filling-band-model-specific'));
  const detached = only(BINARY_REVIEW_CASES.find(c => c.key === 'detached-wind')!.system);
  assert.ok(detached.primary!.windBasis && codes(detached).has('wind-rate-unrecorded'), 'wind-eligible but rate unknown');
});

test('f just below and above 1; 0.95 is near-filling, never automatic overflow', () => {
  const at = (fill: number) => only(system({ stars: [G, M], separation: { donor: 0, fill } }));
  assert.equal(at(1.001).regime, 'roche-overflow-candidate');
  assert.notEqual(at(0.999).regime, 'roche-overflow-candidate');
  assert.equal(at(0.95).regime, 'near-filling');
  assert.equal(at(0.95).visual, null, 'no visual for a near-filling non-wind donor');
  assert.equal(at(0.79).regime, 'detached-roche-wind-unknown');
  assert.ok(Math.abs(at(1.001).primary!.fillScreening! - 1.001) < 1e-9);
});

test('donor follows radius and filling, not which star is more massive', () => {
  // Massive B supergiant feeding a LESS massive black hole.
  const bh = only(BINARY_REVIEW_CASES.find(c => c.key === 'rlof-bh')!.system);
  const donor = bh.sources.find(s => s.bodyId === bh.primary!.donorId)!, accretor = bh.sources.find(s => s.bodyId === bh.primary!.accretorId)!;
  assert.ok(donor.massSolar! > accretor.massSolar! && accretor.kind === 'black-hole');
  // Algol-like: the LESS massive, larger star is the donor.
  const algol = only(BINARY_REVIEW_CASES.find(c => c.key === 'rlof-star')!.system);
  const d2 = algol.sources.find(s => s.bodyId === algol.primary!.donorId)!;
  assert.equal(d2.starType, 'K');
  assert.ok(d2.massSolar! < algol.sources.find(s => s.bodyId !== d2.bodyId)!.massSolar!);
  // Both orientations are assessed for two ordinary stars.
  assert.equal(algol.orientations.filter(o => o.massRatio !== null).length, 2);
  // Swapping body order gives the same physical donor.
  const swapped = only(system({ ids: [1, 2], stars: [M, { ...G, radius: 1.2 }], separation: { donor: 1, fill: 1.05 } }));
  assert.equal(swapped.primary!.donorId, 2);
});

test('missing or invalid data yields unknown with reasons, never defaults', () => {
  const noMass = only(system({ stars: [G, { ...M, mass: null }], separation: 3 * RSUN }));
  assert.equal(noMass.regime, 'unknown');
  assert.ok(codes(noMass).has('mass-missing'));
  assert.equal(noMass.sources[1].massSolar, null);
  assert.equal(noMass.visual, null);
  const noRadius = only(system({ stars: [{ ...G, radius: null }, { ...M, radius: null }], separation: 3 * RSUN }));
  assert.equal(noRadius.regime, 'unknown');
  assert.ok(codes(noRadius).has('radius-missing'));
  // Zero / negative / NaN journal fields are treated as missing.
  for (const bad of [0, -2, Number.NaN]) {
    const s = system({ stars: [G, M], separation: { donor: 0, fill: 1.05 } });
    s.bodies[1].scan.StellarMass = bad;
    assert.equal(only(s).regime, 'unknown', String(bad));
  }
  // Partial: one direction unassessed and the other detached -> not "detached".
  const partial = system({ stars: [G, { ...M }], separation: { donor: 0, fill: 0.3 } });
  delete partial.bodies[2].scan.Radius;
  delete partial.bodies[1].scan.Radius;
  partial.bodies[1].scan.Radius = 1.2 * RSUN;
  const p = only(partial);
  assert.equal(p.regime, 'unknown');
  assert.ok(codes(p).has('partial-assessment'));
  // Missing phase: geometry still screens, but nothing is drawn.
  const noPhase = only(system({ stars: [G, M], separation: { donor: 0, fill: 1.05 }, meanAnomaly: null }));
  assert.equal(noPhase.regime, 'roche-overflow-candidate');
  assert.equal(noPhase.visual, null);
  assert.ok(codes(noPhase).has('phase-unknown'));
  assert.equal(instantaneousInteraction(buildHierarchy(system({ stars: [G, M], separation: { donor: 0, fill: 1.05 }, meanAnomaly: null })), noPhase, EPOCH_MS).separationM, null);
});

test('eccentric pairs: periastron screening, approximate, smooth deterministic envelope', () => {
  const c = BINARY_REVIEW_CASES.find(x => x.key === 'eccentric')!;
  const tree = buildHierarchy(c.system), a = only(c.system);
  assert.equal(a.confidence, 'approximate');
  assert.ok(codes(a).has('periastron-screening') && codes(a).has('eccentric-approximate'));
  assert.ok(a.primary!.fillMean! < 1 && a.primary!.fillPeriastron! >= 1);
  const period = a.orbit.periodSec! * 1000;
  let min = Infinity, max = -Infinity, envMax = 0, envMin = 1;
  for (let i = 0; i < 200; i++) {
    const now = instantaneousInteraction(tree, a, EPOCH_MS + period * i / 200);
    assert.ok(now.separationM! >= a.orbit.periastronM! * 0.999 && now.separationM! <= a.orbit.apastronM! * 1.001);
    min = Math.min(min, now.separationM!); max = Math.max(max, now.separationM!);
    const env = periastronEnvelope(now.fillNow);
    envMax = Math.max(envMax, env); envMin = Math.min(envMin, env);
  }
  assert.ok(envMax > 0.99 && envMin === 0, 'episodic: on near periastron, off near apastron');
  assert.equal(periastronEnvelope(0.9), 0); assert.equal(periastronEnvelope(1.1), 1);
  assert.ok(Math.abs(periastronEnvelope(1.0) - 0.5) < 1e-12);
  assert.equal(periastronEnvelope(null), 0); assert.equal(periastronEnvelope(Number.NaN), 0);
  // Without phase: periastron candidate metadata only.
  const geometryOnly = structuredClone(c.system);
  for (const b of geometryOnly.bodies) delete b.scan.MeanAnomaly;
  const g = only(geometryOnly);
  assert.equal(g.regime, 'eccentric-periastron-candidate');
  assert.equal(g.visual, null);
});

test('contact, overlap and gross overfill are unsupported, not streams', () => {
  const overlap = only(system({ stars: [{ ...G, radius: 1.2 }, { ...G, radius: 1.2 }], separation: 2.0 * RSUN }));
  assert.equal(overlap.regime, 'contact-or-unsupported');
  assert.ok(codes(overlap).has('photospheric-overlap'));
  assert.equal(overlap.visual, null);
  const both = only(system({ stars: [{ ...G, radius: 1.0 }, { ...G, radius: 0.95 }], separation: { donor: 1, fill: 1.02 } }));
  assert.equal(both.regime, 'contact-or-unsupported');
  assert.ok(codes(both).has('both-lobes-filled'));
  const gross = only(system({ stars: [G, M], separation: { donor: 0, fill: 1.6 } }));
  assert.equal(gross.regime, 'contact-or-unsupported');
  assert.ok(codes(gross).has('gross-overfill'));
});

test('pairing uses only resolved hierarchy: triples and unrelated companions are never joined', () => {
  const triple = buildHierarchy(binaryReviewTriple());
  const { pairs, excluded } = findResolvedStellarPairs(triple);
  assert.deepEqual(pairs.map(p => p.bodyIds), [[2, 3]]);
  assert.deepEqual(excluded, [{ parentId: 0, reason: 'star-and-subsystem', starIds: [4] }]);
  // Two separate sub-binaries: never cross-paired, even if close in LOG.
  const lantern = screenSystemInteractions(buildHierarchy(tidalLanternDemo()));
  assert.deepEqual(lantern.assessments.map(a => a.pair.bodyIds), [[2, 3], [5, 6]]);
  assert.deepEqual(lantern.assessments.map(a => a.regime), ['roche-overflow-candidate', 'roche-overflow-candidate']);
  // Existing demos: multi-star barycentres are excluded, never nearest-neighbour paired.
  for (const demo of DEMO_SYSTEMS) {
    const screen = screenSystemInteractions(buildHierarchy(demo));
    for (const a of screen.assessments) {
      const tree = buildHierarchy(demo);
      const parent = tree.nodes.get(a.pair.parentId)!;
      assert.ok(parent.kind === 'Star' || parent.children.filter(id => tree.nodes.get(id)!.kind === 'Star').length === 2);
    }
    // Only Tidal Lantern illustrates anything among the shipped demos.
    assert.equal(screen.illustrated.length, demo.name.startsWith('Tidal Lantern') ? 2 : 0, demo.name);
  }
  // Direct star-around-star orbit is supported.
  const direct = system({ stars: [G, M], separation: 0.5 * AU });
  direct.bodies[2].scan.Parents = [{ Star: 1 }, { Null: 0 }];
  direct.bodies[2].scan.SemiMajorAxis = 0.5 * AU;
  const pairsDirect = findResolvedStellarPairs(buildHierarchy(direct)).pairs;
  assert.deepEqual(pairsDirect.map(p => [p.hierarchy, ...p.bodyIds]), [['direct-orbit', 1, 2]]);
  assert.equal(relativeOrbit(buildHierarchy(direct), pairsDirect[0]).semiMajorAxisM, 0.5 * AU);
});

test('relative orbit: a_rel is the SUM of barycentric axes and must be self-consistent', () => {
  const s = system({ stars: [G, M], separation: 0.2 * AU });
  const tree = buildHierarchy(s), pair = findResolvedStellarPairs(tree).pairs[0];
  const orbit = relativeOrbit(tree, pair);
  assert.equal(orbit.status, 'consistent');
  assert.ok(Math.abs(orbit.semiMajorAxisM! / (0.2 * AU) - 1) < 1e-12);
  assert.ok(orbit.semiMajorAxisM! > (tree.nodes.get(1)!.orbit.geometry!.semiMajorAxis));
  // Worldline separation equals the existing physical encounter pipeline.
  for (const dt of [0, 3.7e6, 9.1e7]) {
    const v = relativeVectorAt(tree, pair, EPOCH_MS + dt)!;
    const reference = physicalPairSeparationAt(tree, 1, 2, EPOCH_MS + dt)!;
    assert.ok(Math.abs(Math.hypot(v.x, v.y, v.z) / reference.centreMetres - 1) < 1e-9);
  }
  // Mismatched periods -> inconsistent -> unknown.
  const broken = structuredClone(s);
  broken.bodies[2].scan.OrbitalPeriod = (broken.bodies[2].scan.OrbitalPeriod as number) * 1.1;
  const b = only(broken);
  assert.equal(b.regime, 'unknown');
  assert.ok(codes(b).has('relative-orbit-inconsistent'));
  // Alternative circular convention: equal periapsis with phase +180 deg.
  const alt = structuredClone(s);
  alt.bodies[2].scan.Periapsis = alt.bodies[1].scan.Periapsis;
  alt.bodies[2].scan.MeanAnomaly = (alt.bodies[1].scan.MeanAnomaly as number) + 180;
  alt.bodies[1].scan.Eccentricity = alt.bodies[2].scan.Eccentricity = 0;
  assert.equal(relativeOrbit(buildHierarchy(alt), pair).status, 'consistent');
  // Asterion (same periapsis, phase +180, e 0.18) is NOT a two-body orbit.
  const asterion = screenSystemInteractions(buildHierarchy(DEMO_SYSTEMS[0]));
  assert.equal(asterion.assessments[0].regime, 'unknown');
});

test('exact 64-bit identity, spin-sign independence and purity (no mutation, forecasts unchanged)', async () => {
  const address = '18446744073709551615';
  const s = system({ stars: [G, M], separation: { donor: 0, fill: 1.05 } }, address);
  const a = only(s);
  assert.equal(a.key, '18446744073709551615:1-2');
  assert.equal(a.systemAddress, address);
  const negative = structuredClone(s);
  negative.bodies[1].scan.RotationPeriod = -(negative.bodies[1].scan.RotationPeriod as number);
  const n = only(negative);
  assert.equal(n.regime, a.regime);
  assert.deepEqual(n.primary!.reasons, a.primary!.reasons);
  const tree = buildHierarchy(s);
  const before = JSON.stringify([...tree.nodes.values()]);
  const forecastBefore = await forecastPotentialOverlaps(tree, EPOCH_MS, 30);
  screenSystemInteractions(tree);
  instantaneousInteraction(tree, a, EPOCH_MS);
  assert.equal(JSON.stringify([...tree.nodes.values()]), before);
  assert.deepEqual(await forecastPotentialOverlaps(tree, EPOCH_MS, 30), forecastBefore);
  // Physics modules never depend on the illustrative screening.
  for (const file of ['encounters.ts', 'kepler.ts', 'hierarchy.ts', 'stellarRadiometry.ts', 'encounterDiagnostics.ts']) {
    assert.doesNotMatch(readFileSync(new URL('../src/domain/' + file, import.meta.url), 'utf8'), /binaryInteraction/);
  }
});

test('wind basis comes from the recorded class only and illustrated pairs are bounded', () => {
  assert.match(windDonorBasis('O', 'V')!, /line-driven/);
  assert.match(windDonorBasis('M_RedGiant', 'III')!, /slow wind/);
  assert.match(windDonorBasis('G', 'Ib')!, /Ib/);
  assert.equal(windDonorBasis('G', 'V'), null);
  assert.equal(windDonorBasis(null, null), null);
  // Ten RLOF sub-binaries: at most MAX_ILLUSTRATED_PAIRS are drawn.
  const address = '9007199254991999', bodies = [barycentreRecord(address, 'Many', 0, [])];
  for (let i = 0; i < 10; i++) {
    const bary = 100 + i * 3;
    bodies.push(barycentreRecord(address, 'Many', bary, [{ Null: 0 }], { SemiMajorAxis: 1e12 * (i + 1), Eccentricity: 0, OrbitalInclination: 0, AscendingNode: 0, Periapsis: 0, OrbitalPeriod: 1e9, MeanAnomaly: i * 36 }));
    bodies.push(...syntheticPairBodies(address, 'Many', { barycentreId: bary, above: [{ Null: 0 }], ids: [bary + 1, bary + 2], stars: [G, M], separation: { donor: 0, fill: 1.05 } }, ['A', 'B']));
  }
  const screen = screenSystemInteractions(buildHierarchy({ address, name: 'Many', bodies }));
  assert.equal(screen.assessments.length, 10);
  assert.equal(screen.illustrated.length, MAX_ILLUSTRATED_PAIRS);
});

// ---------------------------------------------------------------------------
// Barycentric axes vs recorded masses (pre-merge correction)
// ---------------------------------------------------------------------------

/** The rlof-bh review pair with the accretor's StellarMass scaled so that
 * |a_A M_A - a_B M_B| / max equals `difference` (axes untouched). */
function withAxisMassDifference(difference: number): SystemSnapshot {
  const s = structuredClone(BINARY_REVIEW_CASES.find(c => c.key === 'rlof-bh')!.system);
  const accretor = s.bodies.find(b => b.id === 2)!;
  accretor.scan.StellarMass = (accretor.scan.StellarMass as number) / (1 - difference);
  return s;
}

test('axis-mass check: consistent and near-tolerance pairs are screened unchanged', () => {
  assert.equal(AXIS_MASS_TOLERANCE, 0.15);
  const exact = only(BINARY_REVIEW_CASES.find(c => c.key === 'rlof-bh')!.system);
  assert.equal(exact.orbit.status, 'consistent');
  assert.ok(exact.orbit.axisMassCheck!.relativeDifference < 1e-12 && exact.orbit.axisMassCheck!.withinTolerance);
  for (const difference of [0.05, 0.14, 0.1499]) {
    const a = only(withAxisMassDifference(difference));
    assert.ok(Math.abs(a.orbit.axisMassCheck!.relativeDifference - difference) < 1e-9, String(difference));
    assert.equal(a.orbit.status, 'consistent');
    assert.equal(a.regime, 'roche-overflow-candidate', String(difference));
    assert.equal(a.visual?.kind, 'rlof-stream');
    assert.ok(!codes(a).has('barycentric-axes-mass-mismatch'));
  }
});

test('axis-mass check: beyond tolerance or contradictory -> unknown, reason kept, never illustrated', () => {
  const swapped = structuredClone(BINARY_REVIEW_CASES.find(c => c.key === 'rlof-bh')!.system);
  const [x, y] = [swapped.bodies.find(b => b.id === 1)!, swapped.bodies.find(b => b.id === 2)!];
  [x.scan.StellarMass, y.scan.StellarMass] = [y.scan.StellarMass, x.scan.StellarMass];
  const cases: [string, SystemSnapshot][] = [['0.1501', withAxisMassDifference(0.1501)], ['0.16', withAxisMassDifference(0.16)],
    ['0.6', withAxisMassDifference(0.6)], ['swapped masses', swapped]];
  for (const [label, s] of cases) {
    const tree = buildHierarchy(s), screen = screenSystemInteractions(tree), a = screen.assessments[0];
    assert.equal(a.orbit.status, 'mass-inconsistent', label);
    assert.equal(a.regime, 'unknown', label);
    assert.equal(a.confidence, 'none');
    assert.equal(a.primary, null);
    assert.equal(a.visual, null);
    assert.equal(screen.illustrated.length, 0, label + ': no overlay even with AUTO');
    assert.equal(createInteractionOverlay(screen, tree), null, label);
    assert.ok(codes(a).has('barycentric-axes-mass-mismatch'));
    assert.ok(a.orientations.every(o => o.regime === 'unknown' && o.massRatio === null));
    // Every stellar-donor direction names the contradiction (compact objects never donate).
    const stellar = a.orientations.filter(o => !o.reasons.some(r => r.code === 'compact-donor-not-modelled'));
    assert.ok(stellar.length >= 1 && stellar.every(o => o.reasons.some(r => r.code === 'barycentric-axes-mass-mismatch')));
    // Diagnostics preserved: recorded values, geometry and the products.
    assert.equal(a.sources[0].massSolar, s.bodies.find(b => b.id === 1)!.scan.StellarMass);
    assert.equal(a.sources[1].radiusM, s.bodies.find(b => b.id === 2)!.scan.Radius);
    assert.ok(a.orbit.semiMajorAxisM! > 0 && a.orbit.axisMassCheck!.relativeDifference > AXIS_MASS_TOLERANCE);
    assert.equal(instantaneousInteraction(tree, a, EPOCH_MS).fillNow, null);
    assert.ok(instantaneousInteraction(tree, a, EPOCH_MS).separationM! > 0, 'separation still reported');
  }
  // Deterministic: identical results on repeat.
  assert.deepEqual(only(withAxisMassDifference(0.16)), only(withAxisMassDifference(0.16)));
  // Mass missing: check not applicable; the pair is unknown for the missing mass.
  const missing = structuredClone(swapped);
  delete missing.bodies.find(b => b.id === 2)!.scan.StellarMass;
  const m = only(missing);
  assert.equal(m.orbit.axisMassCheck, null);
  assert.equal(m.regime, 'unknown');
  assert.ok(codes(m).has('mass-missing') && !codes(m).has('barycentric-axes-mass-mismatch'));
});

test('axis-mass check leaves every valid fixture, the triple and all demos unchanged', () => {
  const systems = [...BINARY_REVIEW_CASES.map(c => c.system), binaryReviewTriple(), ...DEMO_SYSTEMS];
  const seen = new Set<InteractionRegime>();
  for (const system of systems) {
    for (const a of screenSystemInteractions(buildHierarchy(system)).assessments) {
      assert.notEqual(a.orbit.status, 'mass-inconsistent', a.key);
      if (a.orbit.axisMassCheck) assert.ok(a.orbit.axisMassCheck.relativeDifference < 1e-9, a.key + ' builder pairs are exact');
      seen.add(a.regime);
    }
  }
  // Six regimes from fixtures/demos; contact is covered by the dedicated test.
  for (const regime of ['unknown', 'detached-roche-wind-unknown', 'wind-focused-candidate', 'roche-overflow-candidate',
    'eccentric-periastron-candidate', 'contact-or-unsupported'] as InteractionRegime[]) assert.ok(seen.has(regime), regime);
  assert.equal(only(system({ stars: [G, M], separation: { donor: 0, fill: 0.95 } })).regime, 'near-filling');
});
