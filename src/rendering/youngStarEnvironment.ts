import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { youngDiskPhase } from '../domain/youngStarEnvironment.ts';
import type { EnvironmentFit, YoungStarEnvironment } from '../domain/youngStarEnvironment.ts';
import { stellarRandom } from './stellarFilaments.ts';
import { GLSL_SMOOTH_NOISE_FN, volumeNoiseTexture } from './volumetric.ts';

// young-environment-2: prograde disk rotation about the recorded pole and a
// spin-sense-aware spiral winding (see DISK_AZIMUTH_PER_POLE_TURN).
// young-environment-3 (M5 Package C, ORR-082): outflow knots and funnel
// streaks are advected smooth noise instead of perfectly periodic sines; the
// outflow tube is rounder and tapers smoothly. Disk art is unchanged.
export const YOUNG_ENVIRONMENT_VERSION = 'young-environment-3';
const NO_LIMIT = 1e6;
/** Opacity multiplier while a LOG/EXAG disk is drawn across orbit paths. */
export const ORBIT_CROSSING_VEIL = 0.6;

/** Flared sheet in the equatorial XZ plane. side -1/+1 = lower/upper scattering
 * surface, 0 = absorbing midplane. Log radial spacing resolves the inner rim. */
function flaredSheet(env: YoungStarEnvironment, side: -1 | 0 | 1) {
  const radial = 48, angular = 160, positions: number[] = [], index: number[] = [];
  for (let i = 0; i <= radial; i++) {
    const r = env.innerRadius * Math.pow(env.outerRadius / env.innerRadius, i / radial);
    const h = side * env.flare * r * Math.pow(r / env.innerRadius, 0.25);
    for (let j = 0; j <= angular; j++) {
      const phi = j / angular * Math.PI * 2;
      positions.push(r * Math.cos(phi), h, r * Math.sin(phi));
    }
  }
  for (let i = 0; i < radial; i++) for (let j = 0; j < angular; j++) {
    const a = i * (angular + 1) + j, b = a + angular + 1;
    index.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  return geometry;
}

const hex = (value: number) => new THREE.Color(value);
const NOISE = `
  float youngHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float youngNoise(vec3 x) {
    vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(youngHash(i), youngHash(i + vec3(1,0,0)), f.x), mix(youngHash(i + vec3(0,1,0)), youngHash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(youngHash(i + vec3(0,0,1)), youngHash(i + vec3(1,0,1)), f.x), mix(youngHash(i + vec3(0,1,1)), youngHash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  vec2 youngRotate(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
  float youngClumps(vec2 p, float seed) {
    vec3 q = vec3(p, seed);
    return youngNoise(q * 1.35) * 0.62 + youngNoise(q * 3.3 + 7.1) * 0.38;
  }`;

type Shared = Record<string, { value: unknown }>;

function diskMaterial(shared: Shared, layer: 'mid' | 'upper' | 'lower' | 'rim' | 'gas' | 'wall') {
  const material = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthTest: true, depthWrite: false,
    side: layer === 'wall' ? THREE.FrontSide : THREE.DoubleSide, toneMapped: false, blending: layer === 'rim' || layer === 'gas' ? THREE.AdditiveBlending : THREE.NormalBlending });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, shared);
    shader.uniforms.diskSide = { value: layer === 'upper' ? 1 : layer === 'lower' ? -1 : 0 };
    shader.uniforms.diskLayer = { value: layer === 'wall' ? 4 : layer === 'gas' ? 3 : layer === 'rim' ? 2 : layer === 'mid' ? 0 : 1 };
    // modelMatrix exists only in Three's vertex stage: pass world-space data.
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 diskLocal; varying vec3 diskWorld; varying vec3 diskInward;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ndiskLocal = position; diskWorld = (modelMatrix * vec4(position, 1.0)).xyz;\n'
        + 'diskInward = -(mat3(modelMatrix) * vec3(position.x, 0.0, position.z));');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 diskLocal; varying vec3 diskWorld; varying vec3 diskInward;
      uniform float diskInner, diskOuter, diskLimit, diskFlare, diskDensity, diskRim, diskArms, diskShadows,
        diskPattern, diskShearCycle, diskShearSpan, diskSeed, diskSide, diskLayer, diskVeil, diskWinding;
      uniform vec3 diskGap, diskCenter, diskNormal, diskRimColor, diskSurfaceColor, diskOuterColor, diskMidColor, diskCameraLocal;
      ${NOISE}`)
      .replace('#include <opaque_fragment>', `
        float r = length(diskLocal.xz);
        float t = clamp(log(max(r, 1e-4) / diskInner) / log(diskOuter / diskInner), 0.0, 1.0);
        float phi = atan(diskLocal.z, diskLocal.x);
        // Schematic radial envelope; fades before any known orbit (diskLimit).
        float envelope = (diskLayer > 1.5 ? 1.0 : smoothstep(0.0, 0.14, t) * (1.0 - smoothstep(0.62, 1.0, t)))
          * (1.0 - smoothstep(diskLimit * 0.85, diskLimit, r));
        // Faint concentric dust rings (common in resolved disks; placement illustrative).
        float rings = 1.0 - 0.14 * (0.5 + 0.5 * sin(t * 38.0 + diskSeed * 3.0)) * smoothstep(0.1, 0.3, t);
        if (diskGap.z > 0.0) envelope *= 1.0 - diskGap.z * exp(-pow((t - diskGap.x) / diskGap.y, 2.0));
        // phi grows about -Y; diskPattern carries the (signed) rotation sense.
        float pa = phi - diskPattern;
        // Rigid pattern-speed structures: trailing two-arm spiral, radial shadow lanes.
        // diskWinding = spinSense keeps the arms trailing for either sense
        // (+1 reproduces the original prograde arms exactly).
        float spiral = diskArms > 0.5 ? 0.12 + 0.88 * pow(0.5 + 0.5 * cos(2.0 * (pa - 2.4 * diskWinding * log(max(r, 1e-4) / diskInner))), 2.0) : 1.0;
        float lane = 0.0;
        if (diskShadows > 0.5) lane = pow(max(0.0, cos(pa - 0.7)), 10.0) + (diskShadows > 1.5 ? pow(max(0.0, cos(pa - 0.7 - 3.14159)), 10.0) : 0.0);
        float lanes = 1.0 - 0.85 * min(lane, 1.0) * smoothstep(0.02, 0.18, t);
        // Keplerian-sheared dust clumps, bounded by a two-phase crossfade.
        float omega = pow(diskInner / max(r, diskInner), 1.5);
        float c2 = fract(diskShearCycle + 0.5), blend = abs(diskShearCycle - 0.5) * 2.0;
        vec2 base = youngRotate(diskLocal.xz, -diskPattern);
        float clumps = mix(youngClumps(youngRotate(base, -diskShearSpan * diskShearCycle * omega), diskSeed),
          youngClumps(youngRotate(base, -diskShearSpan * c2 * omega), diskSeed + 17.0), blend);
        float dustTexture = (0.78 + 0.55 * (clumps - 0.5)) * rings;
        vec3 toCam = normalize(cameraPosition - diskWorld);
        vec3 fromStar = normalize(diskWorld - diskCenter);
        float cosView = abs(dot(toCam, diskNormal));
        // Normalized Henyey-Greenstein (g = 0.45), restrained: dust forward-scatters starlight.
        float cosScatter = dot(fromStar, toCam);
        float hg = (1.0 - 0.2025) / pow(1.2025 - 0.9 * cosScatter, 1.5);
        float phase = mix(1.0, hg, 0.55);
        float illum = pow(diskInner / max(r, diskInner), 1.05);
        float rimBoost = 1.0 + diskRim * 0.55 * (1.0 - smoothstep(0.0, 0.35, t));
        vec3 radiance;
        float tau;
        if (diskLayer > 3.5) {
          // Outer slab wall, faded in only near edge-on where thin sheets have
          // no projected area: opacity is the optical depth along the view
          // chord through the dusty annulus, so the midplane lane can occult
          // the star exactly as an edge-on disk does. Elsewhere sheets suffice.
          vec3 dir = normalize(diskLocal - diskCameraLocal);
          float horizontal = max(length(dir.xz), 1e-6);
          vec2 d2 = dir.xz / horizontal;
          float p = abs(diskCameraLocal.x * d2.y - diskCameraLocal.z * d2.x);
          float outerEff = min(diskOuter * 0.9, diskLimit);
          float chord = max(2.0 * sqrt(max(outerEff * outerEff - p * p, 0.0)) - 2.0 * sqrt(max(diskInner * diskInner - p * p, 0.0)), 0.0);
          float vertical = exp(-2.5 * pow(diskLocal.y / (diskFlare * diskOuter * 0.6), 2.0));
          tau = 0.32 * diskDensity * chord * vertical * (0.8 + 0.4 * clumps);
          // Silhouette dust: near-black, with a whisper of forward-scattered light.
          radiance = diskMidColor * 0.4 + diskSurfaceColor * 0.004;
          diffuseColor.a *= (1.0 - smoothstep(0.05, 0.28, abs(dir.y))) * (1.0 - exp(-tau)) * smoothstep(outerEff, outerEff * 0.55, p);
        } else if (diskLayer > 2.5) {
          // Optically thin hot gas inside the dust-sublimation rim: a faint
          // additive glow, so the cavity is not a black-hole-like void.
          float s = clamp((r - 1.0) / max(diskInner - 1.0, 1e-3), 0.0, 1.0);
          radiance = mix(diskRimColor, diskSurfaceColor, 0.45) * 0.3 * diskDensity * smoothstep(0.0, 0.1, s) * (1.0 - smoothstep(0.6, 1.0, s))
            * (0.55 + 0.45 * clumps) / max(r * r * 0.5, 0.5);
          diffuseColor.a *= envelope;
        } else if (diskLayer > 1.5) {
          // Inner rim wall: only its star-facing inner face is irradiated.
          float lit = smoothstep(0.1, 0.8, dot(toCam, normalize(diskInward)));
          float height = 1.0 - smoothstep(0.0, 1.0, abs(diskLocal.y) / (diskFlare * diskInner * 1.15));
          radiance = diskRimColor * diskRim * 0.26 * lit * height * (0.35 + 0.9 * clumps) * lanes * diskDensity;
          diffuseColor.a *= envelope;
        } else if (diskLayer < 0.5) {
          // Absorbing midplane: dark dust, opaque only when seen edge-on.
          radiance = diskMidColor * 0.4 + diskSurfaceColor * 0.02 * illum * phase;
          tau = 0.5 * diskDensity * envelope * dustTexture;
          diffuseColor.a *= 1.0 - exp(-tau / max(cosView, 0.035));
        } else {
          float facing = sign(dot(toCam, diskNormal)) * diskSide > 0.0 ? 1.0 : 0.32;
          vec3 tint = mix(mix(diskRimColor, diskSurfaceColor, smoothstep(0.0, 0.22, t)), diskOuterColor, smoothstep(0.35, 1.0, t));
          radiance = tint * (0.07 + 1.9 * illum * phase * rimBoost) * facing * spiral * lanes * dustTexture;
          tau = 0.6 * diskDensity * envelope * spiral * dustTexture;
          diffuseColor.a *= 1.0 - exp(-tau / max(cosView, 0.035));
        }
        // Restrained veil (1 normally) keeps crossed orbit paths readable.
        diffuseColor.a *= diskVeil;
        outgoingLight = vec3(1.0) - exp(-radiance);
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => YOUNG_ENVIRONMENT_VERSION + ':' + layer;
  return material;
}

function glowMaterial(color: number, opacity: number, shared: Shared, kind: 'funnel' | 'spot' | 'outflow') {
  const material = new THREE.MeshBasicMaterial({ color, opacity, transparent: true, blending: THREE.AdditiveBlending,
    depthTest: true, depthWrite: false, toneMapped: false });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, shared);
    shader.uniforms.glowKind = { value: kind === 'funnel' ? 0 : kind === 'spot' ? 1 : 2 };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 glowUv; varying vec3 glowNormal; varying vec3 glowView; varying vec3 glowLocal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nglowUv = uv; glowLocal = position; glowNormal = normalize(normalMatrix * normal); glowView = -(modelViewMatrix * vec4(position, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec2 glowUv; varying vec3 glowNormal; varying vec3 glowView; varying vec3 glowLocal;
      uniform float glowKind, diskLimit, envPhase, diskSeed;
      uniform highp sampler3D volNoiseTex;
      ${GLSL_SMOOTH_NOISE_FN}`)
      .replace('#include <opaque_fragment>', `
        float edge = pow(max(dot(normalize(glowNormal), normalize(glowView)), 0.0), 0.8);
        float strength = edge;
        if (glowKind < 0.5) {
          // Infall brightens toward the stellar surface where gas shocks; clumpy
          // streaks drift down the funnel (one activity cycle moves the
          // pattern exactly one 32-unit noise period: seamless).
          float t = glowUv.x;
          float infall = volNoiseS(vec3(t * 10.0 - envPhase * 5.0929582, glowUv.y * 3.0 + diskSeed, diskSeed));
          strength *= (0.35 + 1.2 * t * t) * (0.7 + 0.45 * smoothstep(0.25, 0.8, infall));
          strength *= 1.0 - smoothstep(diskLimit * 0.85, diskLimit, length(glowLocal));
        } else if (glowKind > 1.5) {
          // Knots move OUTWARD along the outflow: irregular (smooth noise), not a
          // periodic train; a full activity cycle advances 32 noise units.
          float t = glowUv.x, around = glowUv.y * 6.2831853;
          float along = t * 8.0 - envPhase * 5.0929582;
          float k = volNoiseS(vec3(along, diskSeed * 0.7, 3.1));
          float strand = volNoiseS(vec3(cos(around) * 1.4, sin(around) * 1.4, along * 0.5 + diskSeed));
          float knots = (0.3 + 0.95 * smoothstep(0.42, 0.85, k)) * (0.7 + 0.5 * smoothstep(0.3, 0.85, strand));
          strength *= knots * (1.0 - smoothstep(0.55, 1.0, t)) * smoothstep(0.0, 0.05, t);
          strength *= 1.0 - smoothstep(diskLimit * 0.85, diskLimit, abs(glowLocal.y));
        }
        diffuseColor.a *= strength;
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => YOUNG_ENVIRONMENT_VERSION + ':' + kind;
  return material;
}

/** Dipole field line r = L sin^2(theta) from the inner disk to the stellar surface. */
function funnelGeometry(env: YoungStarEnvironment) {
  const random = stellarRandom(env.seed + 4049), pieces: THREE.BufferGeometry[] = [], spots: THREE.BufferGeometry[] = [];
  const L = env.innerRadius, thetaSurface = Math.asin(Math.sqrt(Math.min(1, 1.02 / L)));
  for (let k = 0; k < env.funnels; k++) {
    const azimuth = (k + 0.25 * random()) / env.funnels * Math.PI * 2;
    for (const sign of [1, -1]) {
      if (sign === -1 && random() < 0.35) continue; // tilted dipoles often feed one pole more
      const points = Array.from({ length: 33 }, (_, i) => {
        const theta = Math.PI / 2 - (Math.PI / 2 - thetaSurface) * (i / 32);
        const r = L * Math.sin(theta) ** 2;
        return new THREE.Vector3(r * Math.sin(theta) * Math.cos(azimuth), sign * r * Math.cos(theta), r * Math.sin(theta) * Math.sin(azimuth));
      });
      const path = new THREE.CatmullRomCurve3(points);
      const tube = new THREE.TubeGeometry(path, 40, 1, 7, false);
      const position = tube.getAttribute('position'), uv = tube.getAttribute('uv');
      for (let i = 0; i < position.count; i++) {
        const t = uv.getX(i), center = path.getPointAt(t), width = 0.13 * (1 - 0.5 * t);
        position.setXYZ(i, center.x + (position.getX(i) - center.x) * width, center.y + (position.getY(i) - center.y) * width,
          center.z + (position.getZ(i) - center.z) * width);
      }
      tube.computeVertexNormals(); pieces.push(tube);
      const spot = new THREE.SphereGeometry(0.075, 14, 10);
      const foot = points[points.length - 1].clone().normalize();
      spot.translate(foot.x, foot.y, foot.z); spots.push(spot);
    }
  }
  const funnels = mergeGeometries(pieces)!, hotspots = mergeGeometries(spots)!;
  [...pieces, ...spots].forEach(piece => piece.dispose());
  return { funnels, hotspots };
}

function outflowGeometry(env: YoungStarEnvironment) {
  const random = stellarRandom(env.seed + 9173), pieces: THREE.BufferGeometry[] = [];
  const length = env.outerRadius * 1.25;
  for (const sign of [1, -1]) {
    const bend = random() * 6;
    const points = Array.from({ length: 25 }, (_, j) => {
      const t = j / 24;
      return new THREE.Vector3(0.12 * t * Math.sin(t * 5 + bend), sign * (1.15 + t * length), 0.12 * t * Math.cos(t * 4 + bend));
    });
    const path = new THREE.CatmullRomCurve3(points);
    const tube = new THREE.TubeGeometry(path, 64, 1, 14, false);
    const position = tube.getAttribute('position'), uv = tube.getAttribute('uv');
    for (let i = 0; i < position.count; i++) {
      // Collimated, slowly opening; rounded where it leaves the star.
      const t = uv.getX(i), center = path.getPointAt(t), width = (0.05 + 0.32 * Math.pow(t, 0.85)) * (0.55 + 0.45 * Math.sin(Math.min(1, t * 8) * Math.PI / 2));
      position.setXYZ(i, center.x + (position.getX(i) - center.x) * width, center.y + (position.getY(i) - center.y) * width,
        center.z + (position.getZ(i) - center.z) * width);
    }
    tube.computeVertexNormals(); pieces.push(tube);
  }
  const merged = mergeGeometries(pieces)!; pieces.forEach(piece => piece.dispose()); return merged;
}

/**
 * Illustrative young-star environment. `equator` holds the non-spinning disk
 * and outflow (aligned with the recorded spin axis/tilt, but dust is NOT spun
 * as a rigid surface); `spinning` holds magnetospheric funnels and hotspots,
 * which co-rotate with the star because its field is anchored on the star.
 */
export function createYoungEnvironment(env: YoungStarEnvironment) {
  const equator = new THREE.Group(), spinning = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [], materials: THREE.Material[] = [];
  const distant: THREE.Object3D[] = [], detail: THREE.Object3D[] = [];
  const shared: Shared = {
    diskInner: { value: env.innerRadius }, diskOuter: { value: env.outerRadius }, diskLimit: { value: NO_LIMIT },
    diskFlare: { value: env.flare }, diskDensity: { value: env.density }, diskRim: { value: env.rimBrightness },
    diskArms: { value: env.spiralArms }, diskShadows: { value: env.shadowLanes },
    diskPattern: { value: 0 }, diskShearCycle: { value: 0 }, diskShearSpan: { value: 0 },
    diskWinding: { value: env.spinSense },
    diskSeed: { value: (env.seed % 997) / 7.0 },
    diskGap: { value: new THREE.Vector3(env.gap?.center ?? 0.5, env.gap?.width ?? 1, env.gap?.depth ?? 0) },
    diskCenter: { value: new THREE.Vector3() }, diskNormal: { value: new THREE.Vector3(0, 1, 0) },
    diskRimColor: { value: hex(env.colors.rim) }, diskSurfaceColor: { value: hex(env.colors.surface) },
    diskOuterColor: { value: hex(env.colors.outer) }, diskMidColor: { value: hex(env.colors.midplane) },
    diskCameraLocal: { value: new THREE.Vector3() }, diskVeil: { value: 1 },
    envPhase: { value: 0 }, volNoiseTex: { value: volumeNoiseTexture() }
  };
  const sheets: { mesh: THREE.Mesh; side: number }[] = [];
  if (env.innerRadius > 0) {
    for (const [layer, side] of [['lower', -1], ['mid', 0], ['upper', 1]] as const) {
      const geometry = flaredSheet(env, side), material = diskMaterial(shared, layer);
      const mesh = new THREE.Mesh(geometry, material); equator.add(mesh); distant.push(mesh);
      sheets.push({ mesh, side }); geometries.push(geometry); materials.push(material);
    }
    const gasGeometry = new THREE.RingGeometry(1.04, env.innerRadius * 1.02, 128, 6).rotateX(-Math.PI / 2);
    const gasMaterial = diskMaterial(shared, 'gas');
    const gas = new THREE.Mesh(gasGeometry, gasMaterial); gas.renderOrder = 4;
    equator.add(gas); distant.push(gas); geometries.push(gasGeometry); materials.push(gasMaterial);
    const wallHeight = env.flare * env.outerRadius * 2.4;
    const wallGeometry = new THREE.CylinderGeometry(env.outerRadius, env.outerRadius, wallHeight, 160, 8, true);
    const wallMaterial = diskMaterial(shared, 'wall');
    // Drawn after rim, gas, funnels and outflow so the near slab occludes them edge-on.
    const wall = new THREE.Mesh(wallGeometry, wallMaterial); wall.renderOrder = 6;
    equator.add(wall); distant.push(wall); geometries.push(wallGeometry); materials.push(wallMaterial);
    const rimHeight = env.flare * env.innerRadius * 2.3;
    const rimGeometry = new THREE.CylinderGeometry(env.innerRadius, env.innerRadius, rimHeight, 160, 1, true);
    const rimMaterial = diskMaterial(shared, 'rim');
    const rim = new THREE.Mesh(rimGeometry, rimMaterial); rim.renderOrder = 4;
    equator.add(rim); distant.push(rim); geometries.push(rimGeometry); materials.push(rimMaterial);
  }
  let funnelMesh: THREE.Mesh | null = null;
  if (env.funnels > 0) {
    const { funnels, hotspots } = funnelGeometry(env);
    for (const [geometry, material] of [[funnels, glowMaterial(0xffbf86, 0.9, shared, 'funnel')],
      [hotspots, glowMaterial(0xfff1d6, 0.95, shared, 'spot')]] as const) {
      const mesh = new THREE.Mesh(geometry, material); mesh.renderOrder = 5;
      spinning.add(mesh); distant.push(mesh); geometries.push(geometry); materials.push(material);
      if (geometry === funnels) funnelMesh = mesh;
    }
  }
  if (env.outflow) {
    const geometry = outflowGeometry(env), material = glowMaterial(0xff6f82, 0.5, shared, 'outflow');
    const mesh = new THREE.Mesh(geometry, material); mesh.renderOrder = 5;
    equator.add(mesh); distant.push(mesh); geometries.push(geometry); materials.push(material);
  }
  const center = new THREE.Vector3(), normal = new THREE.Vector3(), toCamera = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  return {
    equator, spinning, distant, detail, geometries, materials,
    extent: env.innerRadius > 0 ? Math.max(1.32, env.outerRadius * 1.05) : 1.32,
    /** Uniform display compression (dust, rim, gas, outflow and funnel
     * lengths together) or explicit omission; hotspots stay on the surface. */
    setFit(fit: EnvironmentFit | null) {
      const hidden = fit?.status === 'no-room';
      const scale = fit?.status === 'compressed' || fit?.status === 'trimmed' ? fit.scale : 1;
      equator.visible = !hidden; spinning.visible = !hidden;
      equator.scale.setScalar(scale); funnelMesh?.scale.setScalar(scale);
      shared.diskLimit.value = fit?.outerLimit ?? NO_LIMIT;
      shared.diskVeil.value = fit?.crossesOrbits ? ORBIT_CROSSING_VEIL : 1;
    },
    update(utcMs: number, motion: number, activityPhase: number, camera: THREE.Camera) {
      const phase = youngDiskPhase(env, utcMs, motion);
      shared.diskPattern.value = phase.pattern; shared.diskShearCycle.value = phase.shearCycle;
      shared.diskShearSpan.value = phase.shearSpan; shared.envPhase.value = activityPhase;
      equator.getWorldPosition(center); (shared.diskCenter.value as THREE.Vector3).copy(center);
      equator.getWorldQuaternion(rotation);
      normal.set(0, 1, 0).applyQuaternion(rotation); (shared.diskNormal.value as THREE.Vector3).copy(normal);
      // Transparent sheets share a centre, so order them explicitly far-to-near.
      camera.getWorldPosition(toCamera);
      (shared.diskCameraLocal.value as THREE.Vector3).copy(equator.worldToLocal(toCamera.clone()));
      toCamera.sub(center);
      const above = toCamera.dot(normal) >= 0;
      for (const sheet of sheets) sheet.mesh.renderOrder = 1 + (above ? sheet.side + 1 : 1 - sheet.side);
    }
  };
}
