// M5 Package C: interaction art (ORR-081), wind/jet quality and REAL/REAL
// robustness (ORR-082), neutron beams vs jets (ORR-085).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  BEAM_AVERAGED_ROTATIONS_PER_FRAME, BEAM_RESOLVED_ROTATIONS_PER_FRAME, JET_FLOW_SECONDS, JET_FLOW_WRAP_LENGTHS, JET_NOISE_FREQUENCY,
  jetFlowFrame, pulsarBeamFrame, pulsarBeamModel, validRotationPeriod
} from '../src/domain/neutronEmission.ts';
import { spinAt } from '../src/domain/spin.ts';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { createStellarEffects } from '../src/rendering/stellarEffects.ts';
import { smoothStreamCentreline, createInteractionOverlay, STREAM_BLEND, STREAM_SAMPLES } from '../src/rendering/stellarInteractions.ts';
import { screenSystemInteractions } from '../src/domain/binaryInteraction.ts';
import { DEMO_SYSTEMS } from '../src/domain/demoGallery.ts';
import { BINARY_REVIEW_CASES } from '../src/ui/binaryReviewFixture.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { VOLUME_MAX_STEPS, WIND_TERM_MEANS, volumeSteps } from '../src/rendering/volumetric.ts';
import { buildBodyModelNotes } from '../src/rendering/bodyModelNotes.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const UTC = Date.UTC(2026, 10, 20, 12);
const star = (scan: Record<string, unknown>, id = 3): BodyRecord => ({ id, name: 'Test ' + id, kind: 'Star', scan: { StarType: 'N', ...scan } });
const neutron = (scan: Record<string, unknown>, compact = true) => stellarRecipe(star(scan), '42', false, false, false, compact)!;

// ---------------------------------------------------------------- ORR-085 model
test('rotation periods: finite non-zero values only; sign is the sweep sense', () => {
  assert.equal(validRotationPeriod(3.06), 3.06);
  assert.equal(validRotationPeriod(-0.25), -0.25);
  for (const bad of [0, NaN, Infinity, -Infinity, null, undefined, '3.06']) assert.equal(validRotationPeriod(bad), null, String(bad));
  assert.equal(pulsarBeamModel(undefined, 7).status, 'no-period');
  assert.equal(pulsarBeamModel(0, 7).status, 'no-period');
  assert.equal(pulsarBeamModel(-2, 7).status, 'animated');
});

test('beam geometry is illustrative but deterministic per star', () => {
  const a = pulsarBeamModel(3, 12345), b = pulsarBeamModel(3, 12345), c = pulsarBeamModel(3, 54321);
  assert.deepEqual(a, b);
  assert.notEqual(a.obliquityRad, c.obliquityRad);
  for (let seed = 0; seed < 500; seed++) {
    const m = pulsarBeamModel(1, seed);
    assert.ok(m.obliquityRad >= 25 * Math.PI / 180 - 1e-12 && m.obliquityRad <= 60 * Math.PI / 180 + 1e-12);
    assert.ok(m.azimuthOffsetRad >= 0 && m.azimuthOffsetRad < 2 * Math.PI);
  }
  assert.match(a.note, /not journal-measured/);
});

test('beam azimuth follows the photosphere spin phase exactly (pause, replay, seek, sign)', () => {
  const model = pulsarBeamModel(3.06, 99);
  const at = (utc: number, warp = 1) => pulsarBeamFrame(model, spinAt({ RotationPeriod: 3.06 }, utc).angleRad, warp);
  // Pure function of UTC: replay and seek give identical results, no history.
  assert.deepEqual(at(UTC), at(UTC));
  assert.deepEqual(at(UTC + 86_400_000 * 365), at(UTC + 86_400_000 * 365));
  // One recorded period later the beam is back (to float precision).
  const turn = Math.abs(at(UTC).azimuthRad - at(UTC + 3060).azimuthRad);
  assert.ok(Math.min(turn, 2 * Math.PI - turn) < 1e-6, String(turn));
  // A quarter period advances a quarter turn, prograde for positive periods.
  const q = (at(UTC + 765).azimuthRad - at(UTC).azimuthRad + 4 * Math.PI) % (2 * Math.PI);
  assert.ok(Math.abs(q - Math.PI / 2) < 1e-6, String(q));
  // Retrograde: negative period turns the other way.
  const retro = pulsarBeamModel(-3.06, 99);
  const r0 = pulsarBeamFrame(retro, spinAt({ RotationPeriod: -3.06 }, UTC).angleRad, 1);
  const r1 = pulsarBeamFrame(retro, spinAt({ RotationPeriod: -3.06 }, UTC + 765).angleRad, 1);
  assert.ok(Math.abs(((r1.azimuthRad - r0.azimuthRad + 4 * Math.PI) % (2 * Math.PI)) - 1.5 * Math.PI) < 1e-6);
  assert.equal(r0.sense, -1); assert.equal(at(UTC).sense, 1);
  // Paused: exact, sharp beam (no smear, no averaging).
  const paused = at(UTC, 0);
  assert.equal(paused.smearRad, 0); assert.equal(paused.averaged, 0); assert.equal(paused.sense, 0);
  assert.equal(paused.azimuthRad, at(UTC, 1).azimuthRad, 'warp never changes the phase, only the smear');
});

test('no strobing: smear covers the angle swept per 30 fps frame; unresolvable sweeps average out', () => {
  const slow = pulsarBeamModel(3.06, 1), msp = pulsarBeamModel(0.0016, 1), absurd = pulsarBeamModel(1e-9, 1), glacial = pulsarBeamModel(1e9, 1);
  const f1 = pulsarBeamFrame(slow, 0, 1);
  assert.ok(Math.abs(f1.rotationsPerFrame - 1 / 30 / 3.06) < 1e-12);
  assert.ok(Math.abs(f1.smearRad - 2 * Math.PI / 30 / 3.06) < 1e-12);
  assert.equal(f1.averaged, 0, '3 s pulsar at 1x: individual sweeps');
  assert.equal(pulsarBeamFrame(slow, 0, 100).averaged, 1, '100x: ~1 turn per frame would alias');
  assert.equal(pulsarBeamFrame(msp, 0, 1).averaged, 1, 'millisecond period at 1x: averaged');
  assert.equal(pulsarBeamFrame(absurd, 0, 1).averaged, 1);
  assert.equal(pulsarBeamFrame(absurd, 0, 1).smearRad, 2 * Math.PI, 'smear capped at a full turn');
  assert.equal(pulsarBeamFrame(glacial, 0, 100_000).averaged, 0);
  // The crossfade is continuous and monotone in rotations per frame.
  let last = -1;
  for (let k = 0; k <= 100; k++) {
    const rpf = k / 100 * 0.5, warp = rpf * 30 * 3.06, a = pulsarBeamFrame(slow, 0, warp).averaged;
    assert.ok(a >= last - 1e-12); last = a;
    if (rpf <= BEAM_RESOLVED_ROTATIONS_PER_FRAME) assert.equal(a, 0);
    if (rpf >= BEAM_AVERAGED_ROTATIONS_PER_FRAME) assert.equal(a, 1);
  }
  const none = pulsarBeamFrame(pulsarBeamModel(null, 1), 1, 1000);
  assert.deepEqual([none.smearRad, none.averaged, none.sense], [0, 0, 0]);
});

test('jet knots advect outward on simulated time, wrap seamlessly and settle at high warp', () => {
  assert.equal(JET_FLOW_WRAP_LENGTHS * JET_NOISE_FREQUENCY, 32, 'wrap = one noise period');
  const a = jetFlowFrame(UTC, 1, 5), b = jetFlowFrame(UTC + JET_FLOW_SECONDS * 1000, 1, 5);
  assert.ok(Math.abs(((b.flow - a.flow + JET_FLOW_WRAP_LENGTHS) % JET_FLOW_WRAP_LENGTHS) - 1) < 1e-6, 'one jet length per JET_FLOW_SECONDS');
  assert.deepEqual(jetFlowFrame(UTC, 0, 5), jetFlowFrame(UTC, 0, 5));
  for (const utc of [0, UTC, 1e13, NaN]) {
    const f = jetFlowFrame(utc, 1, 9);
    assert.ok(f.flow >= 0 && f.flow < JET_FLOW_WRAP_LENGTHS && Number.isFinite(f.flow));
  }
  assert.equal(jetFlowFrame(UTC, 0, 5).detail, 1, 'paused: sharp');
  assert.equal(jetFlowFrame(UTC, 1, 5).detail, 1, '1x: knots visibly move outward');
  assert.equal(jetFlowFrame(UTC, 1000, 5).detail, 0, 'high warp: time-averaged jet');
  assert.equal(jetFlowFrame(UTC, Infinity, 5).detail, 0);
});

// ---------------------------------------------------------- recipe / rendering
const meshes = (root: THREE.Object3D) => { const out: THREE.Mesh[] = []; root.traverse(o => { if (o instanceof THREE.Mesh) out.push(o); }); return out; };
const named = (root: THREE.Object3D, name: string) => { let hit: THREE.Object3D | null = null; root.traverse(o => { if (o.name === name) hit = o; }); return hit as THREE.Object3D | null; };

test('beams are opt-in (Hot & compact stars) and exist only for neutron stars with a valid period', () => {
  assert.equal(neutron({ RotationPeriod: 3 }, false).pulsarBeam, false, 'default OFF');
  assert.equal(neutron({ RotationPeriod: 3 }).pulsarBeam, true);
  assert.ok(named(createStellarEffects(neutron({ RotationPeriod: 3 })).group, 'pulsar-beams'));
  assert.equal(named(createStellarEffects(neutron({ RotationPeriod: 3 }, false)).group, 'pulsar-beams'), null);
  for (const missing of [{}, { RotationPeriod: 0 }, { RotationPeriod: 'fast' }]) {
    assert.equal(named(createStellarEffects(neutron(missing)).group, 'pulsar-beams'), null, JSON.stringify(missing));
  }
  // White dwarfs: never jets or beams, whatever their spin or the toggle.
  for (const code of ['D', 'DA', 'DAB', 'DAO', 'DAZ', 'DAV', 'DB', 'DBZ', 'DBV', 'DO', 'DOV', 'DQ', 'DC', 'DCV', 'DX']) {
    const r = stellarRecipe(star({ StarType: code, RotationPeriod: 2, SurfaceTemperature: 20000 }), '42', false, false, false, true)!;
    assert.equal(r.pulsarBeam, false, code);
    const fx = createStellarEffects(r);
    assert.equal(named(fx.group, 'pulsar-beams'), null, code);
    assert.equal(meshes(fx.group).filter(m => (m.material as THREE.Material).customProgramCacheKey().startsWith('neutron-emission-1')).length, 0, code + ' has no jets');
    assert.equal(fx.neutronState(), null);
    fx.dispose();
  }
});

test('jets lie along the recorded spin axis and never rotate with the star; beams do', () => {
  const r = neutron({ RotationPeriod: 3.06, AxialTilt: 0.4 });
  const fx = createStellarEffects(r);
  const cam = new THREE.PerspectiveCamera(42, 1, 0.1, 1000); cam.position.set(0, 0, 60); cam.updateMatrixWorld();
  const jetMeshes = meshes(fx.group).filter(m => (m.material as THREE.Material).customProgramCacheKey() === 'neutron-emission-1:jet');
  assert.equal(jetMeshes.length, 3, 'core, sheath, cocoon');
  const axisOf = () => { const q = new THREE.Quaternion(); jetMeshes[0].getWorldQuaternion(q); return new THREE.Vector3(0, 1, 0).applyQuaternion(q); };
  const beamOf = () => { const b = named(fx.group, 'pulsar-beams')!; const q = new THREE.Quaternion(); b.children[0].children[0].getWorldQuaternion(q); return new THREE.Vector3(0, 1, 0).applyQuaternion(q); };
  fx.update(UTC, 1, cam, 800); const jet0 = axisOf(), beam0 = beamOf();
  fx.update(UTC + 765, 1, cam, 800); const jet1 = axisOf(), beam1 = beamOf();
  assert.ok(jet0.distanceTo(jet1) < 1e-9, 'jet axis fixed over a quarter turn');
  assert.ok(Math.abs(jet0.angleTo(new THREE.Vector3(-Math.sin(0.4), Math.cos(0.4), 0))) < 1e-9, 'jet axis = recorded tilted pole');
  assert.ok(beam0.distanceTo(beam1) > 0.1, 'beam axis carried round by the spin');
  // The beam keeps a fixed inclination to the spin axis while it sweeps.
  assert.ok(Math.abs(beam0.angleTo(jet0) - beam1.angleTo(jet1)) < 1e-6);
  const state = fx.neutronState()!;
  assert.equal(state.beamStatus, 'animated'); assert.ok(state.flow >= 0);
  // Unknown tilt: the untilted pole, as for the photosphere (nothing invented).
  const untilted = createStellarEffects(neutron({ RotationPeriod: 3 }));
  untilted.update(UTC, 1, cam, 800);
  const u = meshes(untilted.group).find(m => (m.material as THREE.Material).customProgramCacheKey() === 'neutron-emission-1:jet')!;
  const uq = new THREE.Quaternion(); u.getWorldQuaternion(uq);
  assert.ok(new THREE.Vector3(0, 1, 0).applyQuaternion(uq).distanceTo(new THREE.Vector3(0, 1, 0)) < 1e-9);
  fx.dispose(); untilted.dispose();
});

test('neutron layers follow the close-view LOD and release every GPU resource', () => {
  const fx = createStellarEffects(neutron({ RotationPeriod: 1.2 }));
  const disposed = { geometry: 0, material: 0 };
  const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>();
  fx.group.traverse(o => { if (o instanceof THREE.Mesh) { geometries.add(o.geometry); materials.add(o.material as THREE.Material); } });
  geometries.forEach(g => g.addEventListener('dispose', () => disposed.geometry++));
  materials.forEach(m => m.addEventListener('dispose', () => disposed.material++));
  fx.setDetail(0.5);
  assert.equal(named(fx.group, 'pulsar-beams')!.visible, false, 'beams hidden when the star is a sub-pixel point');
  fx.setDetail(30);
  assert.equal(named(fx.group, 'pulsar-beams')!.visible, true);
  fx.dispose();
  assert.equal(disposed.geometry, geometries.size); assert.equal(disposed.material, materials.size);
});

// ------------------------------------------------------------------- ORR-081
// Demo gallery systems plus the binary review fixture (BH/NS/WD/star accretors,
// focused winds, periastron streams, direct impacts).
const plans = [...DEMO_SYSTEMS, ...BINARY_REVIEW_CASES.map(c => c.system)].flatMap(system => {
  const tree = buildHierarchy(system);
  return screenSystemInteractions(tree).illustrated.map(a => ({ tree, a, plan: a.visual! }));
});
const maxTurnDeg = (pts: readonly { x: number; y: number }[]) => {
  let max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const ax = pts[i].x - pts[i - 1].x, ay = pts[i].y - pts[i - 1].y, bx = pts[i + 1].x - pts[i].x, by = pts[i + 1].y - pts[i].y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la < 1e-12 || lb < 1e-12) continue;
    max = Math.max(max, Math.acos(Math.min(1, Math.max(-1, (ax * bx + ay * by) / (la * lb)))) * 180 / Math.PI);
  }
  return max;
};

test('stream centrelines sweep without a dogleg and follow the physical path beyond a bounded display blend', () => {
  assert.ok(plans.length >= 8, 'interaction candidates: ' + plans.length);
  assert.ok(new Set(plans.map(p => p.plan.kind)).size >= 3, 'stream, periastron and wind kinds');
  assert.ok(new Set(plans.map(p => p.plan.accretor)).size >= 3, 'several accretor kinds');
  for (const { a, plan } of plans) {
    const entry = plan.hotspot === 'stellar-surface' && plan.accretorRadiusFraction !== null ? { radius: plan.accretorRadiusFraction } : null;
    const disk = plan.hotspot === 'disk-edge' && plan.disk && plan.accretor !== 'star' ? { outer: plan.disk.outerFraction } : null;
    const c = smoothStreamCentreline(plan.l1FromDonor, plan.stream.points, entry, STREAM_SAMPLES, disk);
    const n = c.points.length;
    assert.equal(n, STREAM_SAMPLES);
    assert.ok(c.points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y) && p.z === 0));
    assert.ok(Math.hypot(c.points[0].x, c.points[0].y) < 1e-9, 'starts at the donor centre');
    // Uniform arc-length sampling.
    const steps = c.points.slice(1).map((p, i) => Math.hypot(p.x - c.points[i].x, p.y - c.points[i].y));
    const mean = steps.reduce((s, v) => s + v, 0) / steps.length;
    assert.ok(steps.every(s => Math.abs(s - mean) / mean < 0.05), a.key + ' spacing');
    // Continuous curvature everywhere.
    const turns = c.points.slice(1, -1).map((q, i) => maxTurnDeg([c.points[i], q, c.points[i + 2]]));
    const jump = Math.max(...turns.slice(1).map((v, i) => Math.abs(v - turns[i])));
    assert.ok(Math.max(...turns) < 4, `${a.key} max turn ${Math.max(...turns).toFixed(2)} deg`);
    assert.ok(jump < 1, `${a.key} curvature jump ${jump.toFixed(2)} deg between samples`);
    // No DOGLEG: outside the physical donor, the heading changes by less than
    // 6 degrees over any 5 % of the stream (the former axis-aligned nozzle turned
    // ~12 degrees per 5 % right after L1). The disk-merge curve is excluded.
    const heading = c.points.slice(1).map((q, i) => Math.atan2(q.y - c.points[i].y, q.x - c.points[i].x));
    const window = Math.round(0.05 * n), stop = c.rimAlong !== null ? Math.round(c.rimAlong * (n - 1)) : n;
    let elbow = 0;
    for (let i = 0; i + window < heading.length && i + window <= stop; i++) {
      if (Math.hypot(c.points[i].x, c.points[i].y) < plan.donorRadiusFraction * 0.9) continue;
      const d = heading[i + window] - heading[i];
      elbow = Math.max(elbow, Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) * 180 / Math.PI);
    }
    assert.ok(elbow < 6, `${a.key} heading change ${elbow.toFixed(2)} deg per 5 % of arc`);
    // Bounded display-only blend near L1; the physical path is followed beyond it.
    assert.ok(c.blendDeviation < 0.02, `${a.key} blend deviation ${c.blendDeviation.toFixed(4)} separations`);
    const l1 = c.points[Math.round(c.l1Along * (n - 1))];
    assert.ok(Math.hypot(l1.x - plan.l1FromDonor, l1.y) < 0.02, a.key + ' L1 placement');
    let travelled = 0, beyond = 0;
    for (let i = 1; i < plan.stream.points.length; i++) {
      const p = plan.stream.points[i], q = plan.stream.points[i - 1];
      travelled += Math.hypot(p.x - q.x, p.y - q.y);
      if (travelled < STREAM_BLEND.outside + 0.02) continue;
      beyond = Math.max(beyond, Math.min(...c.points.map(r => Math.hypot(p.x - r.x, p.y - r.y))));
    }
    assert.ok(beyond < 0.003, `${a.key} deviation beyond the blend ${beyond.toFixed(4)}`);
    if (disk) {
      // The physical impact point lies on the centreline; the merge continues inside the disk.
      const end = plan.stream.points.at(-1)!, rim = c.points[Math.round(c.rimAlong! * (n - 1))];
      assert.ok(Math.hypot(end.x - rim.x, end.y - rim.y) < 0.004, a.key + ' rim impact on the centreline');
      assert.ok(c.rimAlong! > 0.55 && c.rimAlong! < 0.97, a.key + ' rim fraction ' + c.rimAlong);
      const last = c.points.at(-1)!;
      assert.ok(Math.hypot(last.x - 1, last.y) < disk.outer * 0.85, a.key + ' merge ends inside the disk');
    } else if (!entry) {
      const end = plan.stream.points.at(-1)!, last = c.points.at(-1)!;
      assert.ok(Math.hypot(end.x - last.x, end.y - last.y) < 1e-9, 'stream end preserved exactly');
    }
  }
});

test('stream merges into the disk: flattened, widened and faded over the merge, no clipped impact spot', () => {
  const merged = plans.find(p => p.plan.hotspot === 'disk-edge' && p.plan.accretor === 'black-hole')!;
  const overlay = createInteractionOverlay(screenSystemInteractions(merged.tree), merged.tree)!;
  let checked = 0;
  overlay.group.traverse(o => {
    if (!(o instanceof THREE.Mesh) || !(o.material as THREE.ShaderMaterial).uniforms?.uFadeEnd) return;
    const m = o.material as THREE.ShaderMaterial, g = o.geometry;
    const pos = g.getAttribute('position'), along = g.getAttribute('along');
    // Vertical (z) half-extent vs in-plane half-width near the start and at the end.
    const extent = (lo: number, hi: number) => {
      let z = 0;
      for (let i = 0; i < pos.count; i++) { const s = along.getX(i); if (s < lo || s > hi) continue; z = Math.max(z, Math.abs(pos.getZ(i))); }
      return z;
    };
    if (m.uniforms.uFadeEnd.value < 0.9) {
      checked++;
      assert.ok(m.uniforms.uFadeEnd.value > 0.5, 'fade starts just before the rim');
      assert.ok(extent(0.985, 1) < 0.6 * extent(0.3, 0.35) + 0.02, 'the merge lies into the disk plane');
    }
  });
  assert.ok(checked >= 1, 'a disk-edge stream with a merge');
  overlay.dispose();
  const source = read('../src/rendering/stellarInteractions.ts');
  // Impact spot is smeared downstream and fades before the rim (no hard clip).
  assert.match(source, /\* \(1\.0 - smoothstep\(uOuter \* 0\.86, uOuter \* 0\.98, r\)\);/);
  assert.match(source, /float spread = dTheta >= 0\.0 \? dTheta \/ 0\.55 : dTheta \/ 0\.2;/);
  assert.match(source, /hotspot\.scale\.setScalar\(widths\.end \* 5\);/);
});

test('overlay geometry: smooth tube, seamless advected noise, default OFF and full disposal', () => {
  for (const { tree, a } of plans.slice(0, 4)) {
    const overlay = createInteractionOverlay(screenSystemInteractions(tree), tree)!;
    assert.equal(overlay.group.visible, false, 'default OFF');
    overlay.group.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      const pos = o.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) assert.ok(Number.isFinite(pos.getX(i) + pos.getY(i) + pos.getZ(i)), a.key);
      const key = (o.material as THREE.Material).customProgramCacheKey();
      // Causal transport (3 -> 4); follow-up item 14 stream/disk overhaul (4 -> 5).
      assert.ok(key.startsWith('stellar-interactions-5'), key);
    });
    overlay.dispose();
  }
  const source = read('../src/rendering/stellarInteractions.ts');
  assert.doesNotMatch(source, /sin\(6\.2831853 \* s/, 'no periodic sine clumps');
  assert.match(source, /const flowU = \(\(STREAM_NOISE_FREQUENCY \* flow\) % 32 \+ 32\) % 32;/, 'flow wraps at the noise period');
  assert.match(source, /vec3 q = vec3\(cos\(th\) \* 1\.6, sin\(th\) \* 1\.6, lr \* 6\.0 \+ uSeed\);/, 'disk pattern has no atan seam');
});

// ------------------------------------------------------------------- ORR-082
test('ray march starts at the bounding-sphere entry: float32-stable at REAL/REAL distances', () => {
  const f = Math.fround;
  const dot = (a: number[], b: number[]) => f(f(f(a[0] * b[0]) + f(a[1] * b[1])) + f(a[2] * b[2]));
  const norm = (a: number[]) => { const l = f(Math.sqrt(dot(a, a))); return a.map(v => f(v / l)); };
  const R = 3.2;
  // A ray through impact parameter b: entry point on the sphere, camera at distance D along +z.
  const hits = (D: number, fromEntry: boolean) => {
    let ok = 0, total = 0;
    for (let k = 1; k < 40; k++) {
      const b = R * k / 40, entry = [f(b), 0, f(Math.sqrt(R * R - b * b))], cam = [0, 0, f(D)];
      const dir = norm(entry.map((v, i) => f(v - cam[i])));
      const o = fromEntry ? entry : cam;
      const bb = dot(o, dir), c = f(dot(o, o) - f(R * R)), disc = f(f(bb * bb) - c);
      const chord = disc > 0 ? f(2 * Math.sqrt(disc)) : 0;
      total++;
      if (Math.abs(chord - 2 * Math.sqrt(R * R - b * b * (D * D) / (D * D))) < 0.05 * 2 * R) ok++;
    }
    return ok / total;
  };
  for (const D of [1e4, 1e5, 1e6, 1e7]) {
    assert.ok(hits(D, true) > 0.97, 'entry origin at D=' + D + ': ' + hits(D, true));
  }
  assert.ok(hits(1e6, false) < 0.5, 'the former camera origin loses most rays at 1e6 local units: ' + hits(1e6, false));
  assert.match(read('../src/rendering/volumetric.ts'), /vec3 rayO = dot\(volCamera, volCamera\) < volOuter \* volOuter \? volCamera : volLocal;/);
});

test('wind sampling and anti-aliasing contract (dust and atmospheres unchanged)', () => {
  for (const px of [1, 11, 12, 59, 60, 159, 160, 2000]) {
    // No per-pixel jitter any more (continuous step count instead), so the
    // mid tiers take a few more samples (14/20/28 -> 16/24/30); the far tier is unchanged.
    const legacy = px < 12 ? 8 : px < 60 ? 16 : px < 160 ? 24 : 30;
    for (const kind of ['thin-dust', 'detached-shell', 'dusty-envelope', 'extended-atmosphere', 'molecular-atmosphere', 'supergiant-plumes', 'ejecta-nebula'] as const) {
      assert.equal(volumeSteps(kind, px), legacy, kind + ' ' + px);
    }
    for (const kind of ['wind', 'radiative-wind', 'o-wind'] as const) assert.equal(volumeSteps(kind, px), px >= 160 ? VOLUME_MAX_STEPS : legacy);
  }
  assert.equal(VOLUME_MAX_STEPS, 36);
  for (const v of Object.values(WIND_TERM_MEANS)) assert.ok(v > 0.1 && v < 1.5);
  const source = read('../src/rendering/volumetric.ts');
  // Unresolved clumps/streaks fade to their mean (brightness kept), smooth noise for winds.
  assert.match(source, /mix\(\$\{WIND_TERM_MEANS\.oClump\.toFixed\(3\)\}, smoothstep\(0\.5, 0\.88, clumps\) \* 2\.8, volResolve\(1\.0 \/ freq, r\)\)/);
  assert.match(source, /float volN\(vec3 x\) \{ return volSmooth > 0\.5 \? volNoiseS\(x\) : volNoise\(x\); \}/);
  assert.match(source, /f = f \* f \* f \* \(f \* \(f \* 6\.0 - 15\.0\) \+ 10\.0\);/, 'quintic texel remap');
});

test('inspector notes explain jets vs beams honestly, with a warning when no period exists', () => {
  const body = (scan: Record<string, unknown>) => {
    const system = { address: '42', name: 'T', bodies: [{ id: 0, name: 'T', kind: 'Star' as const, scan: { StarType: 'N', Radius: 11000, ...scan } }] };
    const tree = buildHierarchy(system);
    return { tree, body: tree.nodes.get(0)! };
  };
  const notes = (scan: Record<string, unknown>, compactEffects: boolean) => {
    const { tree, body: b } = body(scan);
    return buildBodyModelNotes({ body: b, lightingTree: tree, systemAddress: '42', surfaceMode: 'original', simTime: UTC, planetDisplayMode: 'exploration',
      brownEnhanced: false, youngEnvironment: false, evolvedEnvironment: false, compactEffects, terrestrialLibrary: false }).find(n => n.id === 'stellar')!;
  };
  // With an exact identity the illustrative neutron PROFILE is the
  // one source of truth for the badge, the note and the rendering; the M5 jet/beam text and the
  // "Illustrative pulsar beams" chip remain only for stars without an exact identity.
  const on = notes({ RotationPeriod: -3.06, AxialTilt: 0.2 }, true);
  assert.match(on.chip ?? '', /^(Quiescent|Pulsar-like|Magnetar-like|Pulsar- and magnetar-like \(combined\)) \(illustrative\)$/);
  assert.match(on.detail, /Activity profile: .* \(illustrative\)\. Why: seeded from this star's exact identity and weighted by the recorded rotation period \(3\.060 seconds\)/);
  assert.match(on.detail, /spin axis from the recorded axial tilt/);
  assert.match(on.detail, /Elite records every neutron star as type N and shows beam cones on all of them/);
  assert.doesNotMatch(on.detail, /ILLUSTRATIVE pulsar beams ON|Jets: ILLUSTRATIVE collimated outflow/);
  const noPeriod = notes({}, true);
  assert.equal(noPeriod.warning, true);
  assert.equal(noPeriod.chip, 'Rotation period not recorded');
  assert.match(noPeriod.detail, /axial tilt not recorded, so the untilted pole is assumed/);
  const off = notes({ RotationPeriod: 3 }, false);
  assert.doesNotMatch(off.detail, /ILLUSTRATIVE pulsar beams ON/);
});

test('REAL-size accretor close-ups: the disk is rasterised down to its inner edge, and EXAG clearance leaves a visible annulus', async () => {
  const { diskAnnulusGeometry, diskClearance } = await import('../src/rendering/stellarInteractions.ts');
  const g = diskAnnulusGeometry(0.3);
  const pos = g.getAttribute('position');
  let min = Infinity, max = 0;
  for (let i = 0; i < pos.count; i++) { const r = Math.hypot(pos.getX(i), pos.getY(i)); min = Math.min(min, r); max = Math.max(max, r); }
  // The former RingGeometry stopped at 1e-3 of the outer radius (3e-4 here),
  // far outside a REAL-size compact accretor's inner edge.
  assert.ok(min < 1e-6 && Math.abs(max - 0.3) < 1e-6, `${min} .. ${max}`);
  g.dispose();
  // Clearance-limited (EXAG-size) display: inner edge < 0.8 x outer for every accretor.
  for (const [kind, inner] of [['black-hole', 1.6], ['neutron-star', 3.0], ['white-dwarf', 1.15]] as const) {
    assert.ok(inner < 0.8 * diskClearance(kind), kind + ' ' + diskClearance(kind));
  }
  assert.ok(Math.abs(diskClearance('white-dwarf') - 1.84) < 1e-9, 'white dwarfs essentially unchanged (was 1.8)');
});
