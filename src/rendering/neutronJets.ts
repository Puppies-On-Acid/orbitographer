import * as THREE from 'three';
import { stellarRandom } from './stellarFilaments.ts';
import { GLSL_SMOOTH_NOISE, volumeNoiseTexture } from './volumetric.ts';
import { JET_NOISE_FREQUENCY, NEUTRON_EMISSION_VERSION } from '../domain/neutronEmission.ts';
import type { PulsarBeamFrame, PulsarBeamModel } from '../domain/neutronEmission.ts';

/**
 * M5 Package C (ORR-085): neutron-star display layers.
 *
 * - Material JETS lie along the recorded SPIN axis (local +/-Y of the caller's
 *   tilt frame) and never swing round with the rotation. Three nested,
 *   smoothly tapered sheaths (core, sheath, cocoon) per side carry knots and
 *   filaments that advect OUTWARD on simulated time (`jetFlowFrame`); a slow,
 *   labelled-illustrative helical twist of the filament pattern moves with the
 *   flow, never as a rigid rotation of the jet.
 * - PULSAR BEAMS (radiation) are two narrow cones about an illustrative
 *   magnetic axis inclined to the spin axis, carried round at the recorded
 *   RotationPeriod (`pulsarBeamFrame`), smeared over the angle swept per
 *   displayed frame and replaced by the time-averaged swept cone when single
 *   sweeps cannot be resolved at 30 fps. Optional (Hot & compact stars).
 *
 * Extents are authored display lengths in core radii, not measured jet
 * lengths, speeds or beam widths. Additive, depth-tested, never depth-writing.
 */
/** Visible jet extent in core radii (authored display length). */
export const NEUTRON_VISIBLE_EXTENT = 36;
const JET_LENGTH = 33;
/** Beam display length in core radii (radiation has no edge; display choice). */
export const PULSAR_BEAM_LENGTH = 26;

const LAYERS = [
  { base: 0.22, tip: 0.9, color: 0xc4ecff, opacity: 0.95, radial: 14 },
  { base: 0.55, tip: 2.6, color: 0x7f97ff, opacity: 0.32, radial: 16 },
  { base: 1.1, tip: 5.2, color: 0x7a5ee8, opacity: 0.14, radial: 18 }
] as const;

function tubeGeometry(positions: number[], normals: number[], uvs: number[], index: number[]) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * One smooth tapered sheath per side along +/-Y with a gentle seeded bend
 * (illustrative; real jets bend in their environment). Attributes: `uv.x`
 * along (0..1 from the star), `uv.y` around (0..1). No strand bundles: the
 * structure is in the shading, so the silhouette has no mechanical kinks.
 */
export function neutronJetGeometry(seed: number, layer: number): THREE.BufferGeometry {
  const random = stellarRandom(seed + layer * 7117);
  const { base, tip, radial } = LAYERS[layer];
  const segments = 72;
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], index: number[] = [];
  let offset = 0;
  for (const sign of [-1, 1]) {
    const bendAngle = random() * Math.PI * 2, bend = 0.6 + random() * 1.2;
    const centre = (t: number) => {
      // Quadratic drift: zero slope at the star, a smooth gentle curve outward.
      const d = bend * t * t;
      return new THREE.Vector3(d * Math.cos(bendAngle), sign * (0.35 + t * JET_LENGTH), d * Math.sin(bendAngle));
    };
    for (let i = 0; i <= segments; i++) {
      const t = i / segments, c = centre(t);
      const tangent = centre(Math.min(1, t + 1e-3)).sub(centre(Math.max(0, t - 1e-3))).normalize();
      const side = new THREE.Vector3(1, 0, 0).addScaledVector(tangent, -tangent.x).normalize();
      const up = new THREE.Vector3().crossVectors(tangent, side);
      // Collimated, slowly opening sheath: narrow at the base, rounded start.
      const width = (base + (tip - base) * Math.pow(t, 0.75)) * (0.35 + 0.65 * Math.sin(Math.min(1, t * 6) * Math.PI / 2));
      for (let j = 0; j <= radial; j++) {
        const a = j / radial * Math.PI * 2, n = side.clone().multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a));
        positions.push(c.x + n.x * width, c.y + n.y * width, c.z + n.z * width);
        normals.push(n.x, n.y, n.z); uvs.push(t, j / radial);
      }
    }
    for (let i = 0; i < segments; i++) for (let j = 0; j < radial; j++) {
      const a = offset + i * (radial + 1) + j, b = a + radial + 1;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
    offset += (segments + 1) * (radial + 1);
  }
  return tubeGeometry(positions, normals, uvs, index);
}

export interface JetUniforms { flow: { value: number }; detail: { value: number } }

export function neutronJetMaterial(layer: number, seed: number, uniforms: JetUniforms) {
  const { color, opacity } = LAYERS[layer];
  const material = new THREE.MeshBasicMaterial({ color, opacity, transparent: true, blending: THREE.AdditiveBlending,
    depthTest: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    shader.uniforms.jetFlow = uniforms.flow; shader.uniforms.jetDetail = uniforms.detail;
    shader.uniforms.jetSeed = { value: (seed % 997) / 31.0 + layer * 7.3 };
    shader.uniforms.volNoiseTex = { value: volumeNoiseTexture() };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
      varying vec2 jetUv; varying vec3 jetNormal; varying vec3 jetView;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        jetUv = uv; jetNormal = normalize(normalMatrix * normal);
        jetView = -(modelViewMatrix * vec4(transformed, 1.0)).xyz;`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec2 jetUv; varying vec3 jetNormal; varying vec3 jetView;
      uniform float jetFlow, jetDetail, jetSeed;
      ${GLSL_SMOOTH_NOISE}`)
      .replace('#include <opaque_fragment>', `
        float s = jetUv.x, around = jetUv.y * 6.2831853;
        // Soft volumetric cross-section: bright through the axis, no hard rim.
        float jetEdge = pow(abs(dot(normalize(jetNormal), normalize(jetView))), 1.15);
        float jetEnds = smoothstep(0.0, 0.03, s) * (1.0 - smoothstep(0.5, 1.0, s)) * (1.0 - 0.55 * s);
        // Outward advection: (s - flow) jet lengths x ${JET_NOISE_FREQUENCY} noise units; the flow
        // wraps after exactly one noise period, so the wrap is seamless.
        float along = (s - jetFlow) * ${JET_NOISE_FREQUENCY.toFixed(1)};
        // Illustrative slow helical twist of the PATTERN, carried by the flow.
        float twist = around + along * 0.35;
        vec2 ring = vec2(cos(twist), sin(twist)) * 1.6;
        float knots = volNoiseS(vec3(along, jetSeed, jetSeed * 0.5));
        float strands = volNoiseS(vec3(ring, along * 0.9 + jetSeed));
        float structure = (0.55 + 0.9 * smoothstep(0.3, 0.78, knots)) * (0.6 + 0.8 * smoothstep(0.25, 0.85, strands));
        // At high warp the knots would alias: settle to the time-averaged jet.
        diffuseColor.a *= jetEdge * jetEnds * mix(0.92, structure, jetDetail);
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => NEUTRON_EMISSION_VERSION + ':jet';
  return material;
}

/** Narrow open cone along +Y from near the surface (uv.x = along). */
function beamConeGeometry(halfWidthRad: number): THREE.BufferGeometry {
  const segments = 40, radial = 20, start = 1.15, slope = Math.tan(halfWidthRad);
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], index: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments, y = start + t * (PULSAR_BEAM_LENGTH - start), r = Math.max(0.05, y * slope);
    for (let j = 0; j <= radial; j++) {
      const a = j / radial * Math.PI * 2;
      positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
      normals.push(Math.cos(a), -slope, Math.sin(a));
      uvs.push(t, j / radial);
    }
  }
  for (let i = 0; i < segments; i++) for (let j = 0; j < radial; j++) {
    const a = i * (radial + 1) + j, b = a + radial + 1;
    index.push(a, b, a + 1, a + 1, b, b + 1);
  }
  return tubeGeometry(positions, normals, uvs, index);
}

/** Hollow cone about +Y at polar angle `polar`: the surface a swept beam traces. */
function sweptConeGeometry(polar: number): THREE.BufferGeometry {
  const segments = 32, radial = 96, start = 1.15, sp = Math.sin(polar), cp = Math.cos(polar);
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], index: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments, d = start + t * (PULSAR_BEAM_LENGTH - start);
    for (let j = 0; j <= radial; j++) {
      const a = j / radial * Math.PI * 2;
      positions.push(Math.cos(a) * sp * d, cp * d, Math.sin(a) * sp * d);
      normals.push(Math.cos(a) * cp, -sp, Math.sin(a) * cp);
      uvs.push(t, j / radial);
    }
  }
  for (let i = 0; i < segments; i++) for (let j = 0; j < radial; j++) {
    const a = i * (radial + 1) + j, b = a + radial + 1;
    index.push(a, b, a + 1, a + 1, b, b + 1);
  }
  return tubeGeometry(positions, normals, uvs, index);
}

function beamMaterial(strength: { value: number }, swept: boolean) {
  const material = new THREE.MeshBasicMaterial({ color: swept ? 0x9fb8ff : 0xd8e8ff, transparent: true,
    blending: THREE.AdditiveBlending, depthTest: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    shader.uniforms.beamStrength = strength;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
      varying vec2 beamUv; varying vec3 beamNormal; varying vec3 beamView;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        beamUv = uv; beamNormal = normalize(normalMatrix * normal); beamView = -(modelViewMatrix * vec4(transformed, 1.0)).xyz;`);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec2 beamUv; varying vec3 beamNormal; varying vec3 beamView; uniform float beamStrength;`)
      .replace('#include <opaque_fragment>', `
        float facing = abs(dot(normalize(beamNormal), normalize(beamView)));
        // Soft cross-section (the swept sheet softer at grazing angles); fades outward.
        float crossFade = ${swept ? 'pow(facing, 0.6)' : 'pow(facing, 1.4)'};
        float alongFade = smoothstep(0.0, 0.06, beamUv.x) * pow(1.0 - beamUv.x, 1.6);
        diffuseColor.a *= beamStrength * crossFade * alongFade;
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => NEUTRON_EMISSION_VERSION + (swept ? ':swept' : ':beam');
  return material;
}

export interface PulsarBeams {
  /** Child of the caller's spin-axis frame (local +Y = recorded spin axis). */
  group: THREE.Group;
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
  /** Current smear stretch and strengths (QA hook). */
  state(): { stretch: number; beam: number; swept: number; azimuthRad: number };
  update(frame: PulsarBeamFrame, opacity: number): void;
}

/**
 * Two opposite beams about the illustrative magnetic axis, carried round the
 * spin axis, plus the time-averaged swept cones. `opacity` is the caller's
 * LOD fade (0..1). Returns null when no valid period exists (nothing sweeps).
 */
export function createPulsarBeams(model: PulsarBeamModel): PulsarBeams | null {
  if (model.status !== 'animated') return null;
  const group = new THREE.Group();
  group.name = 'pulsar-beams';
  const spin = new THREE.Group(), tilt = new THREE.Group(), smear = new THREE.Group();
  group.add(spin); spin.add(tilt); tilt.add(smear);
  // Magnetic axis: tilted from the spin axis (+Y) toward +X by the obliquity.
  tilt.rotation.z = -model.obliquityRad;
  const beamStrength = { value: 0 }, sweptStrength = { value: 0 };
  const cone = beamConeGeometry(model.halfWidthRad);
  const beamMat = beamMaterial(beamStrength, false);
  for (const sign of [1, -1]) {
    const mesh = new THREE.Mesh(cone, beamMat);
    if (sign < 0) mesh.rotation.x = Math.PI;
    smear.add(mesh);
  }
  const sweptNorth = sweptConeGeometry(model.obliquityRad), sweptSouth = sweptConeGeometry(Math.PI - model.obliquityRad);
  const sweptMat = beamMaterial(sweptStrength, true);
  const swept = [new THREE.Mesh(sweptNorth, sweptMat), new THREE.Mesh(sweptSouth, sweptMat)];
  swept.forEach(mesh => group.add(mesh));
  const beamWidthAlongSweep = 2 * model.halfWidthRad;
  let stretch = 1, azimuth = 0;
  return {
    group,
    geometries: [cone, sweptNorth, sweptSouth],
    materials: [beamMat, sweptMat],
    state: () => ({ stretch, beam: beamStrength.value, swept: sweptStrength.value, azimuthRad: azimuth }),
    update(frame, opacity) {
      // Centre the per-frame smear on the middle of the angle swept this frame
      // (it trails the current phase), stretch it along the sweep direction
      // (local Z after the tilt) and dim it so the energy is conserved.
      azimuth = frame.azimuthRad;
      spin.rotation.y = frame.azimuthRad - frame.sense * frame.smearRad / 2;
      stretch = Math.min(12, 1 + frame.smearRad * Math.sin(model.obliquityRad) / beamWidthAlongSweep);
      smear.scale.set(1, 1, stretch);
      beamStrength.value = 0.9 * opacity * (1 - frame.averaged) / stretch;
      // Time-averaged hollow cones: dimmer, since a beam spends only a small
      // fraction of each turn at any azimuth.
      sweptStrength.value = 0.22 * opacity * frame.averaged;
      smear.visible = beamStrength.value > 1e-3;
      swept.forEach(mesh => { mesh.visible = sweptStrength.value > 1e-3; });
    }
  };
}
