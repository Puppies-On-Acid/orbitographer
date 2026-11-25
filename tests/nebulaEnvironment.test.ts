import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EDASTRO_SNAPSHOT, NEBULA_CATALOGUE_CREDIT, NEBULA_RUNTIME_FORMAT, RUNTIME_COLUMNS, buildNebulaIndex,
  catalogueFromRuntime, catalogueVersionFor, type NebulaIndex, type RuntimeRow
} from '../src/domain/nebulaCatalogue.ts';
import {
  HOST_POSITION_TOLERANCE_LY, evaluateNebulaEnvironment, membershipFor, sightLine, skyResolutionRad, visibilityFor,
  type NebulaEnvironment
} from '../src/domain/nebulaEnvironment.ts';
import { REVIEWED_NEBULAE, type NebulaProfile } from '../src/domain/nebulaExtents.ts';
import { galacticContextFor, type EliteGalacticVector } from '../src/domain/galacticCoordinates.ts';
import { RUNTIME_JSON } from '../scripts/m3/runtime-nebula-path.ts';

const index = buildNebulaIndex(catalogueFromRuntime(JSON.parse(readFileSync(RUNTIME_JSON, 'utf8'))));
const known = (position: EliteGalacticVector) => galacticContextFor({ address: '1', galacticPosition:
  { ...position, sourceEvent: 'FSDJump', observedAt: '2026-11-19T00:00:00Z', journalFile: 'J.log', conflictDetected: false } });
const unknown = galacticContextFor({ address: '1', galacticPosition: null });
const env = (name: string, position: EliteGalacticVector | null, extra: Parameters<typeof evaluateNebulaEnvironment>[2] = {}, idx = index) =>
  evaluateNebulaEnvironment(idx, { name, context: position ? known(position) : unknown }, extra);
const member = (e: NebulaEnvironment, id: string) => e.memberships.find(m => m.nebula.id === id);
const seen = (e: NebulaEnvironment, id: string) => e.visibility.find(v => v.nebula.id === id)!;

// Journal-style StarPos (1/32 ly). Real systems from EDSM (fetched 2026-11-19),
// used only as fixed test positions; locations as in the Phase A/B fixtures.
const P = {
  sol: { x: 0, y: 0, z: 0 },
  colonia: { x: -9530.5, y: -910.28125, z: 19808.125 },
  anchorage: { x: 28.6875, y: -19.78125, z: 25899.6875 },
  /** Far side of the core: Hypuae Euq is Phase A's anticentre fixture, so use Beagle-side positions instead. */
  beagle: { x: -1111.5625, y: -134.21875, z: 65269.75 },
  hip58832: { x: -111.6875, y: 5319.21875, z: -1115.375 },
  lazuriteHost: { x: 3886.78125, y: -660.6875, z: 33718.8125 },
  /** Inside M42, 1.41 ly from the catalogue point, different name. */
  v1332Orionis: { x: 593.625, y: -430.84375, z: -1071.78125 },
  pmd200948: { x: 594.90625, y: -431.4375, z: -1071.78125 },
  merope: { x: -78.59375, y: -149.625, z: -340.53125 }
} satisfies Record<string, EliteGalacticVector>;
const ORION = index.byId('Orion Nebula')!.position;
const offset = (from: EliteGalacticVector, dx: number, dy = 0, dz = 0) => ({ x: from.x + dx, y: from.y + dy, z: from.z + dz });

test('planetary host: exact System + coordinate cross-check -> planetary-host with interior view', () => {
  const e = env('Aemonz WZ-Y e6771', P.lazuriteHost);
  const m = member(e, 'Aemonz WZ-Y e6771 (Lazurite Nebula)')!;
  assert.equal(m.state, 'planetary-host');
  assert.equal(m.reason, 'exact-host-identity');
  assert.ok(m.distanceLy! < HOST_POSITION_TOLERANCE_LY, `rounding offset ${m.distanceLy}`);
  assert.equal(m.evidence, 'identity');
  assert.equal(e.memberships[0].state, 'planetary-host', 'host sorts first');
  const v = seen(e, m.nebula.id);
  assert.equal(v.presentation, 'interior');
  assert.equal(v.state, 'visible');
  assert.ok(e.active.includes(m.nebula.id));
});

test('mismatched host: name without matching position, case-only name, position with another name', () => {
  const moved = member(env('Aemonz WZ-Y e6771', offset(P.lazuriteHost, 5)), 'Aemonz WZ-Y e6771 (Lazurite Nebula)')!;
  assert.equal(moved.state, 'uncertain'); assert.equal(moved.reason, 'host-position-mismatch');
  const cased = member(env('aemonz wz-y e6771', P.lazuriteHost), 'Aemonz WZ-Y e6771 (Lazurite Nebula)')!;
  assert.equal(cased.state, 'uncertain'); assert.equal(cased.reason, 'host-name-case-mismatch'); assert.equal(cased.nameMatch, 'case-only');
  const other = member(env('Some Other System', P.lazuriteHost), 'Aemonz WZ-Y e6771 (Lazurite Nebula)')!;
  assert.equal(other.state, 'uncertain'); assert.equal(other.reason, 'position-matches-other-name');
  // The decorated Name is not a system identity.
  const decorated = member(env('Aemonz WZ-Y e6771 (Lazurite Nebula)', P.lazuriteHost), 'Aemonz WZ-Y e6771 (Lazurite Nebula)')!;
  assert.notEqual(decorated.state, 'planetary-host');
});

test('unknown position: never outside, never inferred; only exact identity is reported as uncertain', () => {
  const host = env('Aemonz WZ-Y e6771', null);
  assert.equal(host.observer.status, 'unknown');
  assert.deepEqual(host.memberships.map(m => [m.state, m.reason]), [['uncertain', 'host-name-position-unknown']]);
  assert.equal(host.visibility.length, 0);
  assert.ok(Object.values(host.visibilityCounts).every(n => n === 0), 'no visibility conclusions without a position');
  assert.equal(host.computation.visibility.notEvaluated, EDASTRO_SNAPSHOT.rows);
  assert.equal(host.computation.notEvaluatedReason, 'observer-position-unknown');
  assert.equal(host.active.length, 0);
  const other = env('Unpositioned System', null);
  assert.equal(other.memberships.length, 0);
  assert.equal(other.membershipCounts.outside + other.membershipCounts['predicted-outside'], 0, 'unknown position is not "outside"');
});

test('real nebula (Orion): systems with different names inside the reviewed extent, edge band, outside', () => {
  const inside = member(env('V1332 Orionis', P.v1332Orionis), 'Orion Nebula')!;
  assert.equal(inside.state, 'inside'); assert.equal(inside.reason, 'within-reviewed-extent');
  assert.equal(inside.nameMatch, 'none'); assert.equal(inside.evidence, 'reviewed'); assert.equal(inside.extent.confidence, 'sourced'); assert.equal(inside.weight, 1);
  assert.equal(member(env('PMD2009 48', P.pmd200948), 'Orion Nebula')!.state, 'inside');
  const r = REVIEWED_NEBULAE['Orion Nebula'].extent.radiusLy;
  const edge = member(env('Edge probe', offset(ORION, 0.5 * (r.min + r.max))), 'Orion Nebula')!;
  assert.equal(edge.state, 'uncertain'); assert.equal(edge.reason, 'reviewed-extent-boundary');
  assert.ok(edge.weight > 0 && edge.weight < 1);
  const out = env('Outside probe', offset(ORION, r.max + 1));
  assert.equal(member(out, 'Orion Nebula'), undefined);
  assert.equal(membershipFor(index.byId('Orion Nebula')!, { name: 'x', context: known(offset(ORION, r.max + 1)) }).reason, 'outside-reviewed-extent');
  // Interior presentation for the inside system.
  assert.equal(seen(env('V1332 Orionis', P.v1332Orionis), 'Orion Nebula').presentation, 'interior');
});

test('membership weight is smooth and monotonic across a reviewed boundary', () => {
  const entry = index.byId('Orion Nebula')!;
  let previous = 1;
  for (let d = 0; d <= 20; d += 0.25) {
    const m = membershipFor(entry, { name: 'probe', context: known(offset(ORION, d)) });
    assert.ok(m.weight <= previous + 1e-12);
    assert.ok(previous - m.weight < 0.12, `jump at ${d} ly`);
    previous = m.weight;
  }
  assert.equal(previous, 0);
});

test('Elite procedural nebula (Dr. Kay\'s Soul): reference system is related but extent unknown', () => {
  const ref = index.byId("Dr. Kay's Soul")!;
  const e = env('Greae Hypa DF-R d4-23', ref.position);
  const m = member(e, "Dr. Kay's Soul")!;
  assert.equal(m.state, 'uncertain'); assert.equal(m.reason, 'within-illustrative-prior');
  assert.equal(m.nameMatch, 'exact'); assert.equal(m.evidence, 'prior');
  assert.equal(seen(e, "Dr. Kay's Soul").state, 'unknown');
  const far = membershipFor(ref, { name: 'x', context: known(offset(ref.position, 400)) });
  // Only an illustrative prior says so: a prediction, never verified non-membership.
  assert.equal(far.state, 'predicted-outside'); assert.equal(far.reason, 'beyond-illustrative-prior'); assert.equal(far.evidence, 'prior');
});

test('Pleiades (inferred extent): Merope lies in the uncertain band, not asserted inside', () => {
  const m = member(env('Merope', P.merope), 'Pleiades')!;
  assert.equal(m.state, 'uncertain'); assert.equal(m.reason, 'reviewed-extent-boundary'); assert.equal(m.evidence, 'reviewed'); assert.equal(m.extent.confidence, 'inferred');
});

test('overlapping nebulae are all kept, ordered deterministically, with no double counting', () => {
  const reviewed: Record<string, NebulaProfile> = {
    ...REVIEWED_NEBULAE,
    'Running Man Nebula': { ...REVIEWED_NEBULAE['Orion Nebula'], id: 'Running Man Nebula',
      extent: { ...REVIEWED_NEBULAE['Orion Nebula'].extent, radiusLy: { min: 12, nominal: 13, max: 16 }, confidence: 'sourced',
        basis: 'TEST-ONLY synthetic overlap extent', sources: [] } }
  };
  const a = env('V1332 Orionis', P.v1332Orionis, { reviewed });
  const b = env('V1332 Orionis', P.v1332Orionis, { reviewed });
  const inside = a.memberships.filter(m => m.state === 'inside').map(m => m.nebula.id);
  assert.deepEqual(inside, ['Orion Nebula', 'Running Man Nebula']);
  assert.equal(new Set(a.memberships.map(m => m.nebula.id)).size, a.memberships.length);
  assert.equal(a.key, b.key);
  assert.deepEqual(a.memberships, b.memberships);
  assert.equal(a.visibility.filter(v => v.presentation === 'interior').length, 2);
});

test('named locations: no false interiors; deterministic, bounded and fast', () => {
  for (const [name, position] of Object.entries({ Sol: P.sol, Colonia: P.colonia, 'Explorer\'s Anchorage': P.anchorage,
    'Beagle Point': P.beagle, 'HIP 58832': P.hip58832 })) {
    const started = performance.now();
    const e = env(name, position);
    const ms = performance.now() - started;
    assert.equal(e.memberships.filter(m => m.state === 'inside' || m.state === 'planetary-host').length, 0, name);
    assert.ok(e.memberships.every(m => m.state === 'uncertain'), name);
    assert.equal(e.key, env(name, position).key, `${name} deterministic`);
    assert.ok(e.computation.visibility.evaluated <= 348 + 400, `${name} bounded (${e.computation.visibility.evaluated})`);
    assert.ok(e.active.length <= 32);
    const total = Object.values(e.visibilityCounts).reduce((a, b) => a + b, 0);
    assert.equal(total, e.computation.visibility.evaluated, `${name} conclusions only for evaluated entries`);
    assert.equal(total + e.computation.visibility.culled, EDASTRO_SNAPSHOT.rows, `${name} every entry evaluated or culled once`);
    const members = Object.values(e.membershipCounts).reduce((a, b) => a + b, 0);
    assert.equal(members + e.computation.membership.culled, EDASTRO_SNAPSHOT.rows);
    assert.ok(ms < 400, `${name}: ${ms.toFixed(0)} ms`);
  }
});

test('visibility: Orion resolved from Sol, Crab below resolution, Coalsack silhouetted against the Milky Way', () => {
  const sol = env('Sol', P.sol);
  const orion = seen(sol, 'Orion Nebula');
  assert.equal(orion.state, 'visible'); assert.equal(orion.presentation, 'exterior');
  assert.ok(orion.nominal.angularRadiusDeg > 0.4 && orion.nominal.angularRadiusDeg < 0.7);
  const crab = seen(sol, 'Crab Nebula');
  assert.equal(crab.state, 'below-resolution'); assert.equal(crab.evidence, 'reviewed'); assert.ok(crab.robust);
  assert.ok(Math.atan2(5.5, crab.distanceLy) < skyResolutionRad('enhanced'));
  const coalsack = seen(sol, 'Coalsack');
  // C3: reviewed extent AND optical depth inferred from published extinction: established.
  assert.equal(coalsack.kind, 'dark'); assert.equal(coalsack.state, 'visible'); assert.equal(coalsack.evidence, 'reviewed');
  assert.equal(coalsack.opticsConfidence, 'inferred');
  // From high above the plane there is no Milky Way behind the dark cloud.
  const hip = seen(env('HIP 58832', P.hip58832), 'Coalsack');
  assert.ok(hip.state !== 'visible' && hip.state !== 'predicted-visible', hip.state);
});

test('extinction follows the specific line of sight (Lagoon from the plane vs from above it)', () => {
  const fromSol = seen(env('Sol', P.sol), 'Lagoon Nebula');
  const fromAbove = seen(env('HIP 58832', P.hip58832), 'Lagoon Nebula');
  assert.ok(fromSol.nominal.extinctionMag > 1, `Sol A_V ${fromSol.nominal.extinctionMag}`);
  assert.ok(fromAbove.nominal.extinctionMag < 0.2, `HIP A_V ${fromAbove.nominal.extinctionMag}`);
  assert.equal(fromSol.state, 'obscured'); assert.equal(fromSol.reason, 'dust-extinction');
  assert.equal(fromAbove.state, 'visible');
});

/** A tiny synthetic catalogue for controlled geometry (TEST-ONLY objects). */
function syntheticIndex(rows: RuntimeRow[]): NebulaIndex {
  const counts = { real: 0, procgen: 0, planetary: 0 };
  for (const r of rows) counts[r[5]]++;
  const sha256 = 'f'.repeat(64);
  const doc = { format: NEBULA_RUNTIME_FORMAT, formatVersion: 1, catalogueVersion: catalogueVersionFor(sha256),
    source: { title: 't', url: 't', sha256, bytes: 0, rows: rows.length, header: [] }, credit: NEBULA_CATALOGUE_CREDIT,
    permission: 'test', counts, columns: [...RUNTIME_COLUMNS], rows };
  return buildNebulaIndex(catalogueFromRuntime(doc, { ...EDASTRO_SNAPSHOT, sha256, rows: rows.length, counts }));
}
const bright = (radius: number): NebulaProfile => ({ id: 'synthetic',
  extent: { radiusLy: { min: radius, nominal: radius, max: radius }, confidence: 'sourced', reviewed: true, basis: 'TEST-ONLY', sources: [] },
  optics: { kind: 'emission', surfaceBrightness: { min: 19, nominal: 19, max: 19 }, confidence: 'sourced', basis: 'TEST-ONLY' }, caveats: [] });

test('Galactic core obscuration depends on the line of sight, not on a solid core blocker', () => {
  // Targets 10,000 ly BEYOND Sgr A* as seen from Sol (Elite: +z toward the core, +y north).
  const rows: RuntimeRow[] = [
    ['T plane', 'T plane sys', 25, -20, 36000, 'real', 1],
    ['T b+2', 'T b+2 sys', 25, 1250, 36000, 'real', 1],
    ['T b+10', 'T b+10 sys', 25, 6350, 36000, 'real', 1],
    // In-plane longitude sweep at the same depth (l = -20..20 deg).
    ...[-20, -15, -10, -5, 5, 10, 15, 20].map((l): RuntimeRow =>
      [`T l${l}`, `T l${l} sys`, -36000 * Math.tan(l * Math.PI / 180), -20, 36000, 'real', 1])
  ];
  const idx = syntheticIndex(rows);
  const reviewed = Object.fromEntries(rows.map(r => [r[0], bright(400)]));
  const e = env('Sol', P.sol, { reviewed }, idx);
  const a = (id: string) => seen(e, id).nominal.extinctionMag;
  assert.ok(a('T plane') > 8, `through the core in the plane: ${a('T plane')}`);
  assert.ok(a('T b+2') < a('T plane') / 2, `b=+2: ${a('T b+2')}`);
  assert.ok(a('T b+10') < 0.5, `b=+10: ${a('T b+10')}`);
  assert.equal(seen(e, 'T plane').state, 'obscured');
  assert.equal(seen(e, 'T plane').reason, 'dust-extinction');
  // Same depth and latitude, different longitude: the dust column follows lanes
  // and gaps (non-monotonic in |l|), not a uniform wall around the core.
  const sweep = [-20, -15, -10, -5, 5, 10, 15, 20].map(l => a(`T l${l}`));
  assert.ok(Math.max(...sweep) / Math.min(...sweep) > 3, sweep.map(v => v.toFixed(1)).join(' '));
  assert.ok(a('T l10') < a('T l5') && a('T l10') < a('T l15'), 'a lane gap between denser columns');
  // The far-side object off the plane is distinguishable although it lies beyond the core.
  assert.equal(seen(e, 'T b+10').state, 'visible');
});

test('resolved surface brightness is distance-independent; only angular size shrinks', () => {
  // Toward the north Galactic pole: negligible dust and a black background.
  const rows: RuntimeRow[] = [['N1', 'N1 sys', 0, 1000, 0, 'real', 1], ['N2', 'N2 sys', 0, 2000, 0, 'real', 1]];
  const idx = syntheticIndex(rows);
  const reviewed = { N1: bright(60), N2: bright(60) };
  const e = env('Sol', P.sol, { reviewed }, idx);
  const n1 = seen(e, 'N1'), n2 = seen(e, 'N2');
  assert.ok(Math.abs(n1.nominal.contrastLevels - n2.nominal.contrastLevels) < 0.3,
    `${n1.nominal.contrastLevels} vs ${n2.nominal.contrastLevels}: no inverse-square dimming of resolved SB`);
  assert.ok(Math.abs(n1.nominal.angularRadiusDeg / n2.nominal.angularRadiusDeg - 2) < 0.01);
});

test('LOD weight fades smoothly to zero through the resolution limit (no single cutoff distance)', () => {
  const entry = { id: 'S', index: 0, name: 'S', system: 'S sys', type: 'real' as const, regionId: 1, position: { x: 0, y: 1000, z: 0 } };
  const reviewed = { S: bright(5) };
  let previous = Infinity, sawPartial = false;
  for (let d = 200; d <= 4000; d += 50) {
    const observer = { x: 0, y: 1000 - d, z: 0 };
    const m = membershipFor(entry, { name: 'o', context: known(observer) }, reviewed);
    const { visibility } = visibilityFor(entry, m, observer, 'enhanced', reviewed);
    assert.ok(visibility.weight <= previous + 1e-9, `non-monotonic at ${d}`);
    if (Number.isFinite(previous)) assert.ok(previous - visibility.weight < 0.12, `jump at ${d} ly`);
    if (visibility.weight > 0.05 && visibility.weight < 0.95) sawPartial = true;
    previous = visibility.weight;
  }
  assert.ok(sawPartial, 'a transition band exists');
  assert.equal(previous, 0);
});

test('illustrative extents that straddle thresholds return unknown, not fabricated certainty', () => {
  const e = env('Sol', P.sol);
  const unreviewed = e.visibility.filter(v => v.extentConfidence === 'illustrative');
  for (const v of unreviewed) {
    if (v.optimistic.outcome !== v.pessimistic.outcome) assert.equal(v.state, 'unknown', v.nebula.id);
  }
  assert.ok(unreviewed.some(v => v.state === 'unknown' && v.reason === 'insufficient-data'));
});

test('sight line agrees with itself across split points (front + behind conserved)', () => {
  const target = { x: 25, y: 1250, z: 36000 };
  const a = sightLine(P.sol, target, 5000), b = sightLine(P.sol, target, 20000);
  const ta = a.front + a.behind, tb = b.front + b.behind;
  assert.ok(Math.abs(ta - tb) / ta < 1e-9, `${ta} vs ${tb}`);
  assert.ok(b.tauFront > a.tauFront);
});

// ---------------------------------------------------------------------------
// Evidence regression tests (C1 corrections): illustrative priors may PREDICT
// but never ESTABLISH a conclusion; culling is computation, not science.
// ---------------------------------------------------------------------------
const ESTABLISHED_VISIBILITY = new Set(['visible', 'obscured', 'below-resolution']);

test('regression: an illustrative prior never yields definitive "outside" (was outside/beyond-class-maximum)', () => {
  // A planetary entry 10 ly away: beyond its 3 ly illustrative prior, within the cull radius.
  const host = index.bySystem('Aemonz WZ-Y e6771')!;
  const m = membershipFor(host, { name: 'Probe', context: known(offset(host.position, 10)) });
  assert.equal(m.state, 'predicted-outside'); assert.equal(m.evidence, 'prior'); assert.equal(m.reason, 'beyond-illustrative-prior');
  for (const position of [P.sol, P.colonia, P.lazuriteHost, P.v1332Orionis, P.merope, P.hip58832]) {
    const e = env('Probe', position);
    // Every evaluated "outside" rests on a reviewed extent.
    for (const { entry } of index.withinRadius(position, 250)) {
      const mm = membershipFor(entry, { name: 'Probe', context: known(position) });
      if (mm.state === 'outside') assert.equal(mm.extent.reviewed, true, entry.id);
      if (!mm.extent.reviewed) assert.notEqual(mm.state, 'outside', entry.id);
    }
    assert.ok(e.membershipCounts.outside <= Object.keys(REVIEWED_NEBULAE).length, 'only reviewed entries can be outside');
  }
});

test('regression: reviewed extents still support justified inside AND outside at any distance', () => {
  const sol = env('Sol', P.sol);
  // Reviewed entries are always evaluated (cheap), so their verified outside is counted, not culled.
  assert.equal(sol.membershipCounts.outside, Object.keys(REVIEWED_NEBULAE).length);
  const crab = membershipFor(index.byId('Crab Nebula')!, { name: 'Sol', context: known(P.sol) });
  assert.equal(crab.state, 'outside'); assert.equal(crab.evidence, 'reviewed'); assert.equal(crab.reason, 'outside-reviewed-extent');
  const orion = env('V1332 Orionis', P.v1332Orionis);
  assert.equal(orion.membershipCounts.inside, 1);
  assert.equal(member(orion, 'Orion Nebula')!.evidence, 'reviewed');
});

test('regression: prior-only unresolvability is predicted-below-resolution; culled planetaries carry no conclusion', () => {
  // A synthetic UNREVIEWED real entry 90,000 ly away: even the 250 ly prior is unresolvable.
  const idx = syntheticIndex([['Far unreviewed', 'Far sys', 0, 0, 90000, 'real', 1], ['Far reviewed', 'Far r sys', 0, 0, -90000, 'real', 1]]);
  const reviewedFar = { 'Far reviewed': bright(5) };
  const e = env('Sol', P.sol, { reviewed: reviewedFar }, idx);
  const unreviewed = seen(e, 'Far unreviewed'), reviewedEntry = seen(e, 'Far reviewed');
  assert.equal(unreviewed.state, 'predicted-below-resolution'); assert.equal(unreviewed.evidence, 'prior');
  assert.equal(reviewedEntry.state, 'below-resolution'); assert.equal(reviewedEntry.evidence, 'reviewed');
  // Real catalogue: distant planetary entries are CULLED (computation), not counted as below resolution.
  const sol = env('Sol', P.sol);
  assert.ok(sol.computation.visibility.culled > 5000, `${sol.computation.visibility.culled} culled`);
  assert.equal(sol.visibilityCounts['below-resolution'] + sol.visibilityCounts['predicted-below-resolution'] + sol.computation.visibility.culled
    + sol.visibilityCounts.visible + sol.visibilityCounts['predicted-visible'] + sol.visibilityCounts.obscured
    + sol.visibilityCounts['predicted-obscured'] + sol.visibilityCounts.unknown, EDASTRO_SNAPSHOT.rows);
  assert.ok(sol.visibilityCounts['below-resolution'] < 10, 'established below-resolution only for reviewed objects');
  const culledLazurite = sol.visibility.find(v => v.nebula.id === 'Aemonz WZ-Y e6771 (Lazurite Nebula)');
  assert.equal(culledLazurite, undefined, 'a culled entry has no visibility record at all');
});

test('invariant: established states rest only on identity or reviewed inputs; predicted states only on priors', () => {
  for (const [name, position] of [['Sol', P.sol], ['Aemonz WZ-Y e6771', P.lazuriteHost], ['V1332 Orionis', P.v1332Orionis],
    ['Merope', P.merope], ['HIP 58832', P.hip58832], ['Colonia', P.colonia]] as const) {
    const e = env(name, position);
    for (const v of e.visibility) {
      if (ESTABLISHED_VISIBILITY.has(v.state)) {
        assert.ok(v.evidence === 'reviewed' || v.evidence === 'identity', `${name}/${v.nebula.id}`);
        if (v.presentation !== 'interior') assert.ok(v.extentConfidence === 'sourced' || v.extentConfidence === 'inferred', `${name}/${v.nebula.id}`);
        if (v.state !== 'below-resolution' && v.presentation !== 'interior') assert.notEqual(v.opticsConfidence, 'illustrative', `${name}/${v.nebula.id}`);
      }
      if (v.state.startsWith('predicted-')) assert.equal(v.evidence, 'prior', `${name}/${v.nebula.id}`);
    }
    for (const m of e.memberships) {
      if (m.state === 'inside') assert.equal(m.evidence, 'reviewed');
      if (m.state === 'planetary-host') assert.equal(m.evidence, 'identity');
    }
    // Renderers may only instantiate established results.
    for (const id of e.active) assert.equal(seen(e, id).state, 'visible');
  }
});
