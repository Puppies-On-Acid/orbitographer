import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import type { StellarRecipe } from '../src/domain/stellarAppearance.ts';
import { DISK_AZIMUTH_PER_POLE_TURN, youngDiskPhase, youngStarEnvironment } from '../src/domain/youngStarEnvironment.ts';
import type { YoungStarEnvironment } from '../src/domain/youngStarEnvironment.ts';
import { beltClock, beltParticleRevolutions, beltParticles, beltSystemModel } from '../src/domain/asteroidBelts.ts';
import { beltPlaneForHost } from '../src/domain/beltOrientation.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import type { BodyRecord, RawScan } from '../src/domain/types.ts';
import { createStellarEffects } from '../src/rendering/stellarMaterial.ts';
import { sceneSpinFrame, setSceneSpin } from '../src/rendering/bodySpin.ts';
import { BELT_VERTEX_SHADER, createBeltBoundsGeometry, createBeltView } from '../src/rendering/asteroidBeltView.ts';
import { YOUNG_ENVIRONMENT_VERSION } from '../src/rendering/youngStarEnvironment.ts';

/**
 * World-space rotation direction of the illustrative young-star disk versus
 * the star's own spin and an asteroid belt around the same host. Directions
 * are angular-momentum vectors (r0 x r1) of tracked points pushed through the
 * REAL scene transforms (OrreryScene's orbital premultiply, the equator tilt,
 * setSceneSpin, the belt plane quaternion), not signs of local parameters.
 * SYNTHETIC fixtures only; never journal observations.
 */
const ADDRESS = '9007199254740993'; // > 2^53: exact decimal text
const RSUN = 695_700_000;
const T0 = Date.UTC(3310, 4, 7, 12);

const ROTATION_CASES = [
  { name: 'recorded prograde', fields: { RotationPeriod: 267_840 }, basis: 'recorded-stellar-rotation', sense: 1 },
  { name: 'unrecorded', fields: {}, basis: 'default-prograde', sense: 1 },
  { name: 'recorded retrograde', fields: { RotationPeriod: -267_840 }, basis: 'recorded-stellar-rotation', sense: -1 }
] as const;

/** Star orientation: a root star (+Z pole) and one on an inclined orbit. */
const FRAMES = [
  { name: 'reference plane', orbit: {} as RawScan },
  { name: 'inclined orbit', orbit: { OrbitalInclination: 35, AscendingNode: 120 } as RawScan }
];

function starScan(type: string, extra: RawScan, orbit: RawScan): RawScan {
  return { StarType: type, StellarMass: type === 'TTS' ? 0.78 : 2.4, Radius: (type === 'TTS' ? 1.62 : 2.5) * RSUN,
    SurfaceTemperature: type === 'TTS' ? 4180 : 9600, AxialTilt: 0.2, ...orbit, ...extra,
    Rings: [{ Name: 'Spin Test A Belt', RingClass: 'eRingClass_Rocky', InnerRad: 2.0e10, OuterRad: 3.4e10, MassMT: 4.2e11 }] };
}

/** First synthetic identity with the requested disk morphology. */
function findYoung(type: 'TTS' | 'AeBe', morphology: string, extra: RawScan, orbit: RawScan) {
  for (let id = 0; id < 400; id++) {
    const body: BodyRecord = { id, name: 'Spin Test ' + type, kind: 'Star', scan: starScan(type, extra, orbit) };
    const recipe = stellarRecipe(body, ADDRESS, false, true)!;
    const env = youngStarEnvironment(recipe)!;
    if (env.morphology === morphology) return { body, recipe, env };
  }
  throw new Error('no ' + type + ' ' + morphology + ' identity');
}

const angularMomentum = (center: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3) =>
  a.clone().sub(center).cross(b.clone().sub(center)).normalize();

/** Scene as OrreryScene builds it: host group -> effects group (orbital
 * premultiply) and belt view group, both siblings under the host group. */
function buildScene(recipe: StellarRecipe, body: BodyRecord, scan: RawScan) {
  const host = new THREE.Group(); host.position.set(40, -7, 13);
  const frame = sceneSpinFrame(scan);
  const effects = createStellarEffects(recipe);
  effects.group.quaternion.premultiply(frame.orbital);
  effects.group.scale.setScalar(2.5);
  host.add(effects.group);
  const tree = buildHierarchy({ address: ADDRESS, name: 'Spin Test · SYNTHETIC', bodies: [body] });
  const belt = beltSystemModel(scan, 'Star', ADDRESS, body.id)!.belts[0];
  const plane = beltPlaneForHost(tree, body.id, (scan.Rings as RawScan[])[0]);
  const beltView = createBeltView(belt, beltParticles(belt), 1024, createBeltBoundsGeometry(), plane.normal);
  host.add(beltView.group);
  const photosphere = new THREE.Object3D(); host.add(photosphere);
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 1e5); camera.position.set(40, 60, 90); camera.lookAt(host.position);
  // Capture the REAL disk uniforms and GLSL via the material's compile hook.
  const disks: { mesh: THREE.Mesh; uniforms: Record<string, { value: number }>; fragment: string }[] = [];
  const funnels: THREE.Mesh[] = [];
  effects.group.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    const key = (object.material as THREE.Material).customProgramCacheKey();
    if (key === YOUNG_ENVIRONMENT_VERSION + ':funnel') funnels.push(object);
    if (key !== YOUNG_ENVIRONMENT_VERSION + ':upper') return;
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader } as THREE.WebGLProgramParametersWithUniforms;
    (object.material as THREE.Material).onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    disks.push({ mesh: object, uniforms: shader.uniforms as Record<string, { value: number }>, fragment: shader.fragmentShader });
  });
  assert.equal(disks.length, 1, 'one upper scattering sheet');
  const at = (utc: number) => {
    effects.update(utc, 1, camera, 900);
    setSceneSpin(photosphere.quaternion, frame, scan, utc);
    host.updateMatrixWorld(true);
  };
  return { host, effects, beltView, belt, disk: disks[0], funnel: funnels[0] ?? null, photosphere, at,
    dispose: () => { effects.dispose(); beltView.dispose(); } };
}

/** CPU mirror of the GLSL azimuth conventions; pinned against the shader text. */
const SHADER_CONVENTIONS = [
  'float phi = atan(diskLocal.z, diskLocal.x);',
  'float pa = phi - diskPattern;',
  'cos(2.0 * (pa - 2.4 * diskWinding * log(max(r, 1e-4) / diskInner)))',
  'float omega = pow(diskInner / max(r, diskInner), 1.5);',
  'vec2 base = youngRotate(diskLocal.xz, -diskPattern);',
  'youngClumps(youngRotate(base, -diskShearSpan * diskShearCycle * omega), diskSeed)',
  'vec2 youngRotate(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }'
];
// Local disk point (XZ plane) at shader azimuth phi = atan(z, x).
const diskPoint = (r: number, phi: number) => new THREE.Vector3(r * Math.cos(phi), 0, r * Math.sin(phi));

function patternPeriodSec(env: YoungStarEnvironment) {
  const mid = Math.sqrt(env.innerRadius * env.outerRadius);
  return env.innerPeriodSec * Math.pow(mid / env.innerRadius, 1.5);
}

test('pinned GLSL conventions used by the CPU direction mirror', () => {
  const { recipe, body } = findYoung('AeBe', 'spiral-shadow', {}, {});
  const scene = buildScene(recipe, body, body.scan);
  for (const snippet of SHADER_CONVENTIONS) assert.ok(scene.disk.fragment.includes(snippet), snippet);
  // Belt particles: theta only ever grows (uint phase), local XY about +Z.
  assert.ok(BELT_VERTEX_SHADER.includes('theta += 6.2831853 * fract('));
  assert.ok(BELT_VERTEX_SHADER.includes('vec3 local = vec3( r * cos( theta ), r * sin( theta ), position.z * sigma );'));
  assert.equal(DISK_AZIMUTH_PER_POLE_TURN, -1);
  scene.dispose();
});

for (const type of ['TTS', 'AeBe'] as const) {
  const morphology = type === 'TTS' ? 'classical-disk' : 'spiral-shadow';
  for (const rotation of ROTATION_CASES) for (const frameCase of FRAMES) {
    test(type + ' ' + morphology + ' disk world-space direction: ' + rotation.name + ', ' + frameCase.name, () => {
      const { body, recipe, env } = findYoung(type, morphology, rotation.fields, frameCase.orbit);
      assert.equal(env.spinSense, rotation.sense);
      assert.equal(env.spinSenseBasis, rotation.basis);
      const scene = buildScene(recipe, body, body.scan);
      const { mesh, uniforms } = scene.disk;
      const world = (local: THREE.Vector3) => mesh.localToWorld(local.clone());

      // --- Rigid pattern (spiral arms, shadow lanes): fixed pa at mid radius.
      const dt = patternPeriodSec(env) / 100;
      scene.at(T0);
      const center = world(new THREE.Vector3());
      const p0 = uniforms.diskPattern.value, s0 = uniforms.diskShearSpan.value, c0 = uniforms.diskShearCycle.value;
      assert.equal(p0, youngDiskPhase(env, T0, 1).pattern, 'uniform comes from the deterministic UTC phase');
      const rMid = Math.sqrt(env.innerRadius * env.outerRadius);
      const a = world(diskPoint(rMid, 0.3 + p0));
      const tiltedArmInner = world(diskPoint(env.innerRadius * 1.5, 2.4 * uniforms.diskWinding.value * Math.log(1.5) + p0));
      const tiltedArmOuter = world(diskPoint(env.innerRadius * 1.8, 2.4 * uniforms.diskWinding.value * Math.log(1.8) + p0));
      scene.at(T0 + dt * 1000);
      const p1 = uniforms.diskPattern.value, c1 = uniforms.diskShearCycle.value;
      const b = world(diskPoint(rMid, 0.3 + p1));
      const disk = angularMomentum(center, a, b);

      // Star spin: photosphere (setSceneSpin) only when RotationPeriod is recorded.
      // The disk sheet sits in the equator frame: local +Y is the recorded pole.
      const starPole = new THREE.Vector3(0, 1, 0).applyQuaternion(mesh.getWorldQuaternion(new THREE.Quaternion()));
      if ('RotationPeriod' in rotation.fields) {
        const period = Math.abs(rotation.fields.RotationPeriod) / 100 * 1000;
        scene.at(T0);
        const s0p = scene.photosphere.localToWorld(new THREE.Vector3(1, 0, 0));
        const starCenter = scene.photosphere.localToWorld(new THREE.Vector3());
        scene.at(T0 + period);
        const s1p = scene.photosphere.localToWorld(new THREE.Vector3(1, 0, 0));
        const star = angularMomentum(starCenter, s0p, s1p);
        assert.ok(disk.dot(star) > 0.99, 'disk co-rotates with the recorded stellar spin: ' + disk.dot(star));
        // Magnetospheric funnels stay anchored to (co-rotate with) the star.
        if (scene.funnel) {
          scene.at(T0);
          const f0 = scene.funnel.localToWorld(new THREE.Vector3(1, 0, 0)), fc = scene.funnel.localToWorld(new THREE.Vector3());
          scene.at(T0 + period);
          const f1 = scene.funnel.localToWorld(new THREE.Vector3(1, 0, 0));
          assert.ok(angularMomentum(fc, f0, f1).dot(star) > 0.99, 'funnels co-rotate with the star');
        }
      } else {
        // Unrecorded rotation: prograde about the recorded pole by assumption.
        assert.ok(disk.dot(starPole) > 0.99, 'default disk turns right-handed about the pole: ' + disk.dot(starPole));
      }

      // --- Asteroid belt particles (CPU mirror of the GLSL fixed-point phase).
      const motion = scene.belt.motion!;
      assert.ok(motion, 'belt has recorded host mass, so it moves');
      const beltDt = motion.tickSeconds / motion.revPerTickAtReference / 100 * 1000;
      const theta = (utc: number) => 2 * Math.PI * beltParticleRevolutions(motion, 1, beltClock(motion, utc));
      const local = (angle: number) => new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0);
      const g = scene.beltView.group;
      const beltCenter = g.localToWorld(new THREE.Vector3());
      const beltL = angularMomentum(beltCenter, g.localToWorld(local(theta(T0))), g.localToWorld(local(theta(T0 + beltDt))));
      const beltAgreement = disk.dot(beltL);
      if (rotation.sense > 0) assert.ok(beltAgreement > 0.7, 'prograde disk turns with the belt: ' + beltAgreement);
      else assert.ok(beltAgreement < -0.7, 'genuine retrograde stellar spin is respected, not overridden: ' + beltAgreement);

      // --- Spiral arms trail: the outer part of an arm crest lags behind.
      if (env.spiralArms) {
        const lead = angularMomentum(center, tiltedArmInner, tiltedArmOuter).dot(disk);
        assert.ok(lead < -0.99, 'trailing spiral for this rotation sense: ' + lead);
      }

      // --- Differentially sheared clumps: same sense, inner faster (Kepler).
      assert.ok(c1 > c0, 'test window does not cross a shear crossfade wrap');
      assert.ok(Math.abs(s0) > 0 && Math.sign(s0) === DISK_AZIMUTH_PER_POLE_TURN * env.spinSense, 'shear shares the pattern sense');
      const clump = (r: number, pattern: number, cycle: number) => {
        // Noise coordinate q fixed: xz = youngRotate(q, pattern + span*cycle*omega).
        const omega = Math.pow(env.innerRadius / Math.max(r, env.innerRadius), 1.5);
        return diskPoint(r, 1.1 + pattern + s0 * cycle * omega);
      };
      const advance = (r: number) => {
        const u = world(clump(r, p0, c0)).sub(center), v = world(clump(r, p1, c1)).sub(center);
        return Math.sign(u.clone().cross(v).dot(disk)) * u.angleTo(v);
      };
      const inner = advance(env.innerRadius * 1.1), outer = advance(env.outerRadius * 0.9);
      assert.ok(inner > 0 && outer > 0, 'clumps move with the disk: ' + inner + ', ' + outer);
      assert.ok(inner > outer, 'inner clumps orbit faster than outer clumps');
      scene.dispose();
    });
  }
}

test('UTC phases stay deterministic under pause, warp and seeking; magnitudes unchanged', () => {
  for (const rotation of ROTATION_CASES) {
    const { env } = findYoung('AeBe', 'spiral-shadow', rotation.fields, {});
    const period = patternPeriodSec(env);
    const phase = youngDiskPhase(env, T0, 1);
    // Paused / re-sought to the same UTC: identical values (no frame state).
    assert.deepEqual(youngDiskPhase(env, T0, 1), phase);
    // Seeking a whole number of pattern periods returns the same pattern.
    const later = youngDiskPhase(env, T0 + 7 * period * 1000, 1);
    const wrap = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    assert.ok(Math.abs(wrap(later.pattern - phase.pattern + 1e-9) - 1e-9) < 1e-5);
    // Speed relationship unchanged: one percent of the pattern period turns the
    // local azimuth by 2 pi / 100, in the signed sense DISK_AZIMUTH_PER_POLE_TURN * spinSense.
    const step = youngDiskPhase(env, T0 + period * 10, 1);
    const delta = wrap(step.pattern - phase.pattern + Math.PI) - Math.PI;
    assert.ok(Math.abs(delta - DISK_AZIMUTH_PER_POLE_TURN * env.spinSense * 2 * Math.PI / 100) < 1e-6, String(delta));
    assert.ok(Math.abs(Math.abs(phase.shearSpan) - Math.PI) < 1e-12, 'shear span magnitude stays pi');
    assert.equal(youngDiskPhase(env, T0, 0).shearSpan, 0, 'extreme warp still settles clump shear (+0)');
  }
  // Recorded masses/radii still give the Kepler basis; the sense never alters periods.
  const pro = findYoung('TTS', 'classical-disk', { RotationPeriod: 1e5 }, {}).env;
  const retro = findYoung('TTS', 'classical-disk', { RotationPeriod: -1e5 }, {}).env;
  assert.equal(pro.innerPeriodSec, retro.innerPeriodSec);
  assert.equal(pro.periodBasis, 'kepler-at-schematic-rim');
});
