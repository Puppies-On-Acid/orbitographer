import * as THREE from 'three';
import { RING_DISPLAY_EXPONENT } from '../domain/displayScale.ts';
import { ATMOSPHERE_PROGRAM } from './atmosphereShader.ts';
import type { AtmosphereShell } from './atmosphereMaterial.ts';
import {
  createRingAtmosphereMask, createRingAtmosphereSlot, RING_ATMOSPHERE_BLEND, RING_ATMOSPHERE_MASK, RING_ATMOSPHERE_TRANSPORT
} from './atmosphereRingCompositing.ts';
import type { ProjectedAtmosphere } from './atmosphereRingCompositing.ts';
import {
  RING_DUST_G, RING_DUST_MAX, RING_DUST_MIN, RING_DUST_TAU_THICK, RING_DUST_TAU_THIN, RING_EXP_CAP, RING_MU_MIN,
  RING_PENUMBRA_ANGLE, RING_RECIPE_VERSION
} from '../domain/planetaryRings.ts';
import type { RingModel, ShadowAtmosphere } from '../domain/planetaryRings.ts';
import { systemSources } from '../domain/stellarRadiometry.ts';
import type { TargetIllumination } from '../domain/stellarRadiometry.ts';
import { createPhysicalLightUniforms, writePhysicalLights } from './physicalLightMaterial.ts';
import { PHYSICAL_LIGHT_SHADER_SOURCES, displayLightSet, whiteBalanced } from './lightingDisplay.ts';
import type { DisplayLightSet, SystemExposure } from './lightingDisplay.ts';
import { createRingProfileTexture, ringShadowSource } from './ringShadow.ts';
import { ECLIPSE_FRAGMENT_LIBRARY, ECLIPSE_PROGRAM } from './eclipseShader.ts';
import type { RingShadowSource } from './ringShadow.ts';
import type { BodyTree } from '../domain/types.ts';

/**
 * M3 Priority 6 — procedural planetary ring rendering shared by the orrery
 * and the inspector.
 *
 * ONE annulus per host covers every drawable ring of that host; the radial
 * profile texture carries each ring's optical depth and albedo (overlaps
 * add), so adjacent or overlapping recorded rings never z-fight or seam.
 * The local geometry lies in XY with +Z as the ring normal; the caller
 * orients it onto the host's equatorial plane (bodySpin.sceneRingQuaternion
 * in the orrery, the equatorial frame in the inspector).
 *
 * Radiance (GLSL mirror of domain/planetaryRings.ts, constants pinned by
 * tests): for every physical star (Priority 3.5 uniforms) the slab
 * single-scattering law with a macroscopic/dust phase blend plus Hapke's
 * multiple-scattering term on the lit face; diffuse transmission on the
 * unlit face. The host planet's shadow (with a reddened atmospheric fringe
 * where the host has recorded optics) is evaluated in PHYSICAL host radii.
 * Background transmittance is T = exp(-tau/mu); since rings-3 (ORR-087) the
 * output alpha is the display-encoded blend factor derived from T
 * (`RING_BLEND_FRAGMENT`), not 1 - T.
 *
 * Draw order: the mesh is drawn twice. The half farther than the host
 * centre draws before the atmosphere limb shell (renderOrder 1.5), the near
 * half after it (renderOrder 3), so the limb is correctly over the far ring
 * and under the near ring. Rings never write depth; opaque bodies hide them.
 */
/** rings-2 (2026-11-19 regression fix): rings receive their host's
 * Exploration visibility cue (ADR-0022) as the same kind of neutral ALBEDO
 * REVEAL the host surface gets (separate from the physical slab law, which
 * is unchanged): strength x albedo x coverage x (0.08 + 0.92 sum_i w_i S_i F_i),
 * S_i = planet shadow toward star i, F_i = 1 on the lit face and the
 * transmitted fraction exp(-tau/mu0_i) on the unlit face (dense rings stay
 * dark from behind). Exactly zero in Physical mode. */
/** rings-3 (M5 Package E, ORR-087): display-encoded blend correction (see
 * RING_BLEND_FRAGMENT); the scattering law itself is unchanged. */
export const RING_PROGRAM = 'rings-3:' + RING_RECIPE_VERSION + ':' + ECLIPSE_PROGRAM;
export const RING_LUMA = [0.2126729, 0.7151522, 0.072175] as const;
export const RING_RADIAL_SEGMENTS = 64;
export const RING_ANGULAR_SEGMENTS = 256;
export const RING_RENDER_ORDER = Object.freeze({ far: 1.5, near: 3 });

export interface RingUniforms {
  ringProfile: { value: THREE.DataTexture };
  ringRhoRange: { value: THREE.Vector2 };
  ringHasHost: { value: number };
  ringHostLight: { value: THREE.Vector3 };
  ringAtmoTau: { value: THREE.Vector3 };
  ringAtmoH: { value: number };
}

const f = (x: number) => Number.isInteger(x) ? x.toFixed(1) : String(x);

const VERTEX_DECLARATIONS = `
attribute float aRingU;
varying float vRingU;
varying vec3 vRingView;
varying vec3 vRingCenter;
varying vec3 vRingNormal;`;
const VERTEX_BODY = `
vRingU = aRingU;
vRingView = mvPosition.xyz;
vRingCenter = ( modelViewMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
vRingNormal = ( modelViewMatrix * vec4( 0.0, 0.0, 1.0, 0.0 ) ).xyz;`;

/** Fragment library: declares its own physical-light, visibility and eclipse uniforms (the host is a MeshBasicMaterial). */
export const RING_FRAGMENT_LIBRARY = `
#define PHYSICAL_LIGHT_MAX ${PHYSICAL_LIGHT_SHADER_SOURCES}
#define RING_MU_MIN ${f(RING_MU_MIN)}
#define RING_EXP_CAP ${f(RING_EXP_CAP)}
#define RING_DUST_G ${f(RING_DUST_G)}
#define RING_PENUMBRA_ANGLE ${f(RING_PENUMBRA_ANGLE)}
uniform vec3 physicalLightDirection[PHYSICAL_LIGHT_MAX];
uniform vec3 physicalLightColor[PHYSICAL_LIGHT_MAX];
uniform int physicalLightCount;
${ECLIPSE_FRAGMENT_LIBRARY}
uniform vec3 physicalLightFloor;
uniform float planetVisibilityStrength;
uniform float planetVisibilityWeights[PHYSICAL_LIGHT_MAX];
uniform sampler2D ringProfile;
uniform vec2 ringRhoRange;
uniform float ringHasHost;
uniform float ringSide;
uniform vec3 ringHostLight;
uniform vec3 ringAtmoTau;
uniform float ringAtmoH;
varying float vRingU;
varying vec3 vRingView;
varying vec3 vRingCenter;
varying vec3 vRingNormal;
// Physical background transmittance exp(-tau/mu) of this fragment (ORR-087).
float ringTransmit = 1.0;
float ringDisplayY = 0.0;
float ringDust( float tau ) {
  return mix( ${f(RING_DUST_MAX)}, ${f(RING_DUST_MIN)}, smoothstep( ${f(RING_DUST_TAU_THIN)}, ${f(RING_DUST_TAU_THICK)}, tau ) );
}
float ringPhase( float cosPhase, float dust ) {
  float c = clamp( cosPhase, -1.0, 1.0 ), a = acos( c );
  float macro = 0.8488263632 * ( sin( a ) + ( PI - a ) * c );
  float g2 = RING_DUST_G * RING_DUST_G;
  float hg = ( 1.0 - g2 ) / pow( 1.0 + g2 + 2.0 * RING_DUST_G * c, 1.5 );
  return mix( macro, hg, dust );
}
vec3 ringHapkeH( float mu, vec3 albedo ) {
  vec3 gamma = sqrt( max( vec3( 0.0 ), 1.0 - min( albedo, vec3( 0.999 ) ) ) );
  return ( 1.0 + 2.0 * mu ) / ( 1.0 + 2.0 * gamma * mu );
}
// Radiance per unit normal-incidence irradiance (includes the albedo).
vec3 ringScatter( float tau, float mu, float mu0, bool lit, float cosPhase, vec3 albedo ) {
  if ( mu0 <= 0.0 ) return vec3( 0.0 );
  float m = max( mu, RING_MU_MIN ), m0 = max( mu0, RING_MU_MIN );
  float phase = ringPhase( cosPhase, ringDust( tau ) );
  float slab;
  if ( lit ) slab = m0 / ( m + m0 ) * ( 1.0 - exp( -min( RING_EXP_CAP, tau * ( 1.0 / m + 1.0 / m0 ) ) ) );
  else if ( abs( m0 - m ) < 1e-3 ) slab = tau / m * exp( -min( RING_EXP_CAP, tau / m ) );
  else slab = m0 / ( m0 - m ) * ( exp( -min( RING_EXP_CAP, tau / m0 ) ) - exp( -min( RING_EXP_CAP, tau / m ) ) );
  vec3 value = vec3( phase * slab );
  if ( lit ) {
    float cover = 1.0 - exp( -min( RING_EXP_CAP, tau * ( 1.0 / m + 1.0 / m0 ) ) );
    value += m0 / ( m + m0 ) * ( ringHapkeH( m, albedo ) * ringHapkeH( m0, albedo ) - 1.0 ) * cover * cover;
  }
  return albedo * value * 0.0795774715;
}
// Host shadow at ring point q (host radii) toward unit L; reddened fringe
// through the host atmosphere (Chapman tangent path), no refraction.
vec3 ringPlanetShadow( vec3 q, vec3 L ) {
  float t = dot( q, L );
  if ( t >= 0.0 ) return vec3( 1.0 );
  float b = sqrt( max( dot( q, q ) - t * t, 0.0 ) );
  float soft = max( 0.003, RING_PENUMBRA_ANGLE * -t );
  float lit = smoothstep( 1.0 - soft, 1.0 + soft, b );
  if ( ringAtmoH <= 0.0 ) return vec3( lit );
  float path = sqrt( 6.2831853 / ringAtmoH ) * exp( -max( b - 1.0, 0.0 ) / ringAtmoH );
  return lit * exp( -min( vec3( RING_EXP_CAP ), ringAtmoTau * path ) );
}`;

const FRAGMENT_BODY = `
      {
        vec4 ringSample = texture2D( ringProfile, vec2( vRingU, 0.5 ) );
        float tau = ringSample.r;
        vec3 albedo = max( ringSample.gba, vec3( 0.0 ) );
        vec3 C = vRingCenter, P = vRingView;
        // Near half (ringSide > 0) keeps fragments in front of the plane
        // through the host centre facing the camera; far half the rest.
        vec3 away = isOrthographic ? vec3( 0.0, 0.0, -1.0 ) : C;
        #ifdef RING_ATMOSPHERE_OVERLAP
          int ringOverlap = ringAtmosphereIndex( P );
          #ifdef RING_ATMOSPHERE_CORRECTED
            if ( ringOverlap != ringAtmosphereSlot ) discard;
          #else
            if ( ringOverlap != -1 ) discard;
          #endif
        #endif
        #ifndef RING_ATMOSPHERE_CORRECTED
          if ( ( dot( P - C, away ) > 0.0 ) == ( ringSide > 0.0 ) ) discard;
        #endif
        if ( tau < 1e-4 ) discard;
        vec3 n = normalize( vRingNormal );
        vec3 V = isOrthographic ? vec3( 0.0, 0.0, 1.0 ) : normalize( -P );
        float vn = dot( V, n ), mu = max( abs( vn ), RING_MU_MIN );
        vec3 radial = P - C;
        radial -= dot( radial, n ) * n;
        vec3 outward = radial / max( length( radial ), 1e-30 );
        float rho = mix( ringRhoRange.x, ringRhoRange.y, vRingU );
        vec3 q = outward * rho;
        // ORR-089: each star's eclipse by other bodies at this ring point.
        eclipseEvaluate( q );
        vec3 radiance = vec3( 0.0 );
        float cuePhase = 0.0;
        for ( int i = 0; i < PHYSICAL_LIGHT_MAX; i ++ ) {
          if ( i >= physicalLightCount ) break;
          vec3 L = normalize( ( viewMatrix * vec4( physicalLightDirection[ i ], 0.0 ) ).xyz );
          float ln = dot( L, n );
          // M5 Package E (ORR-089): other bodies' eclipses of this star at
          // the ring point (the host is not an occluder of its own geometry:
          // its shadow stays the ringPlanetShadow model below).
          float eclipse = eclipseVis[ i ];
          vec3 E = physicalLightColor[ i ] * eclipse;
          vec3 shadow = ringHasHost > 0.5 ? ringPlanetShadow( q, L ) : vec3( 1.0 );
          E *= shadow;
          radiance += E * ringScatter( tau, mu, abs( ln ), ln * vn > 0.0, dot( L, V ), albedo );
          // Exploration reveal weight for this star: shadowed, and only the
          // transmitted fraction when the viewer sees the unlit face.
          float through = ln * vn > 0.0 ? 1.0 : exp( -min( RING_EXP_CAP, tau / max( abs( ln ), RING_MU_MIN ) ) );
          cuePhase += planetVisibilityWeights[ i ] * shadow.g * through * eclipse;
        }
        if ( ringHostLight.r + ringHostLight.g + ringHostLight.b > 0.0 && rho > 1.0 ) {
          // Ring around a STAR: light from the central star at grazing incidence.
          float alpha = min( 0.9, 1.0 / rho );
          radiance += ringHostLight / ( rho * rho ) * ringScatter( tau, mu, 0.2122065908 * alpha, true, dot( -outward, V ), albedo );
        }
        float cover = 1.0 - exp( -min( RING_EXP_CAP, tau / mu ) );
        radiance += physicalLightFloor * albedo * 0.5 * cover * RECIPROCAL_PI;
        // Exploration albedo reveal (planetVisibility analogue; shape-only 0.45 x 2/3 without sources).
        if ( physicalLightCount == 0 ) cuePhase = 0.45 * 0.6666667;
        radiance += planetVisibilityStrength * ( 0.08 + 0.92 * cuePhase ) * albedo * cover * RECIPROCAL_PI;
        outgoingLight = radiance;
        diffuseColor.a = cover;
        ringTransmit = 1.0 - cover;
      }
      #include <opaque_fragment>`;

/**
 * M5 Package E (ORR-087) — demonstrated defect: WebGL blends this
 * premultiplied layer against the display-ENCODED (sRGB) framebuffer, so
 * alpha = 1 - T applied the physical background transmittance T to encoded
 * values: an effective linear transmittance of roughly T^2 (for a mid-grey
 * background T = 0.5 showed ~0.23 of the light behind, T = 0.2 ~0.04), i.e.
 * semi-transparent rings over a planet or the sky looked far darker than
 * their optical depth. The blend factor is now the line through the exact
 * display composite enc(Y + T B) at B = 0 and at a reference background
 * B_ref (display-linear):
 *   1 - alpha = (enc(Y + T B_ref) - enc(Y)) / enc(B_ref)
 * (Y = display-linear ring luminance) using the renderer's own output
 * transfer (identity for a linear target, which restores alpha = 1 - T).
 * Exact over black (ring radiance and look against space unchanged) and
 * over B_ref. B_ref = 0.4 minimises the mean display-code error over
 * T 0.1-0.9, ring luminance 0-0.15 and backgrounds 0.02-0.8 (mean 6.5 /
 * worst 21 codes of 255, versus 19 / 76 for alpha = 1 - T; tests pin it).
 * No single blend factor can be exact for every background (sRGB is not a
 * pure power law); this is a display-compositing choice, not physics.
 * Colour, the scattering law, optical depth and tone mapping are untouched;
 * tone mapping still applies per layer, as for every transparent layer of
 * the forward renderer.
 */
export const RING_BLEND_REFERENCE = 0.4;
export const RING_BLEND_TONEMAP = `
#include <tonemapping_fragment>
ringDisplayY = dot( gl_FragColor.rgb, vec3( ${RING_LUMA.join(', ')} ) );`;
export const RING_BLEND_FRAGMENT = `
#include <colorspace_fragment>
gl_FragColor.a = clamp( 1.0 - ( linearToOutputTexel( vec4( vec3( ringDisplayY + ringTransmit * ${RING_BLEND_REFERENCE} ), 1.0 ) ).g
  - linearToOutputTexel( vec4( vec3( ringDisplayY ), 1.0 ) ).g ) / linearToOutputTexel( vec4( vec3( ${RING_BLEND_REFERENCE} ), 1.0 ) ).g, 0.0, 1.0 );`;

/** CPU mirror of the blend factor for an sRGB output (tests / QA). */
export function ringDisplayAlpha(displayY: number, transmit: number, encode: (x: number) => number = srgbEncode): number {
  const reference = RING_BLEND_REFERENCE;
  return Math.min(1, Math.max(0, 1 - (encode(displayY + transmit * reference) - encode(displayY)) / encode(reference)));
}
/** Three.js sRGBTransferOETF (exponent 0.41666 as in the shader chunk). */
export function srgbEncode(x: number): number {
  return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 0.41666) - 0.055;
}

function replaceOnce(source: string, search: string, replacement: string): string {
  const index = source.indexOf(search);
  if (index < 0) throw new Error('Ring shader hook not found: ' + search);
  return source.slice(0, index) + replacement + source.slice(index + search.length);
}

/** One ring material (near or far half) sharing the system's uniforms. */
export function createRingMaterial(shared: RingUniforms, lights: ReturnType<typeof createPhysicalLightUniforms>, side: 1 | -1,
  mask?: ReturnType<typeof createRingAtmosphereMask>, slot?: ReturnType<typeof createRingAtmosphereSlot>): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff, side: THREE.DoubleSide, transparent: true, depthWrite: false, depthTest: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor, dithering: true
  });
  const sideUniform = { value: side };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, lights, shared, { ringSide: sideUniform }, mask, slot?.uniforms);
    const composition = (mask ? '\n#define RING_ATMOSPHERE_OVERLAP\n' + RING_ATMOSPHERE_MASK : '') +
      (slot ? '\n#define RING_ATMOSPHERE_CORRECTED\n' + RING_ATMOSPHERE_TRANSPORT : '');
    shader.vertexShader = replaceOnce(shader.vertexShader, '#include <common>', '#include <common>' + VERTEX_DECLARATIONS);
    shader.vertexShader = replaceOnce(shader.vertexShader, '#include <project_vertex>', '#include <project_vertex>' + VERTEX_BODY);
    let fragment = replaceOnce(shader.fragmentShader, '#include <common>', '#include <common>' + RING_FRAGMENT_LIBRARY + composition);
    fragment = replaceOnce(fragment, '#include <opaque_fragment>', FRAGMENT_BODY);
    fragment = replaceOnce(fragment, '#include <tonemapping_fragment>', RING_BLEND_TONEMAP + (slot ? '\nvec3 ringDisplayLight = gl_FragColor.rgb;' : ''));
    fragment = replaceOnce(fragment, '#include <colorspace_fragment>', RING_BLEND_FRAGMENT + (slot ? RING_ATMOSPHERE_BLEND : ''));
    shader.fragmentShader = fragment;
  };
  material.customProgramCacheKey = () => RING_PROGRAM + (slot ? ':gas-prefix:' + ATMOSPHERE_PROGRAM : mask ? ':gas-mask' : '');
  // A flat, double-sided annulus needs only one submission per optical layer.
  if (mask) material.forceSinglePass = true;
  material.userData.ringSide = side;
  return material;
}

/**
 * Annulus in local XY: radial rows uniform in PHYSICAL metres across the
 * profile span (attribute aRingU = profile coordinate), each placed at its
 * DISPLAY radius `displayRadius(metres)` (REAL: metres / unit; EXAG: the
 * established host-relative curve). Angular seam duplicated.
 */
export function createRingGeometry(innerM: number, outerM: number, displayRadius: (metres: number) => number,
  radialSegments = RING_RADIAL_SEGMENTS, angularSegments = RING_ANGULAR_SEGMENTS): THREE.BufferGeometry {
  const rows = radialSegments + 1, columns = angularSegments + 1;
  const position = new Float32Array(rows * columns * 3), u = new Float32Array(rows * columns);
  for (let j = 0; j < rows; j++) {
    const fraction = j / radialSegments, radius = displayRadius(innerM + (outerM - innerM) * fraction);
    for (let k = 0; k < columns; k++) {
      const angle = 2 * Math.PI * k / angularSegments, index = j * columns + k;
      position[index * 3] = radius * Math.cos(angle);
      position[index * 3 + 1] = radius * Math.sin(angle);
      u[index] = fraction;
    }
  }
  const index: number[] = [];
  for (let j = 0; j < radialSegments; j++) for (let k = 0; k < angularSegments; k++) {
    const a = j * columns + k, b = a + 1, c = a + columns, d = c + 1;
    index.push(a, c, b, b, c, d);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('aRingU', new THREE.BufferAttribute(u, 1));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

export interface RingSystemView {
  model: RingModel;
  /** Holds the far and near meshes; orient its local +Z onto the host pole. */
  group: THREE.Group;
  /** For the host's own planet shaders; null if the shadow cannot be placed. */
  shadow: RingShadowSource | null;
  /** Rebuild display geometry for a new size mapping (REAL/EXAG). */
  setDisplay(displayRadius: (metres: number) => number): void;
  /** Same display light set as the host (planet) or `starRingLights` (star). */
  updateLights(set: DisplayLightSet | null, rotation?: THREE.Quaternion | null, hostLight?: readonly [number, number, number] | null): void;
  /** Outer display radius of the last geometry build. */
  outerDisplayRadius(): number;
  /** Existing opacity profile and the inverse radial display mapping for cloud ordering. */
  compositingProfile: { texture: THREE.DataTexture; inverseMapping: THREE.Vector3 };
  /** Set up bounded, shared-geometry draws before asynchronous scene preparation. */
  enableAtmosphereCompositing(template: AtmosphereShell, slots: number): (active: readonly ProjectedAtmosphere[], view: THREE.Matrix4) => void;
  dispose(): void;
}

/**
 * GPU objects for one host's rings, or null when nothing is drawable.
 * `atmosphere` (recorded host optics) only colours the host-shadow fringe.
 */
export function createRingSystem(model: RingModel | null, displayRadius: (metres: number) => number,
  atmosphere: ShadowAtmosphere | null = null): RingSystemView | null {
  if (!model?.profile || !model.rings.length) return null;
  const profile = model.profile;
  const texture = createRingProfileTexture(profile);
  const shadow = ringShadowSource(model, texture);
  const hostRadius = model.hostRadiusM;
  const shared: RingUniforms = {
    ringProfile: { value: texture },
    ringRhoRange: { value: hostRadius ? new THREE.Vector2(profile.innerM / hostRadius, profile.outerM / hostRadius) : new THREE.Vector2(0, 0) },
    ringHasHost: { value: hostRadius ? 1 : 0 },
    ringHostLight: { value: new THREE.Vector3() },
    ringAtmoTau: { value: atmosphere ? new THREE.Vector3(...atmosphere.tau) : new THREE.Vector3() },
    ringAtmoH: { value: atmosphere && hostRadius ? atmosphere.scaleHeight : 0 }
  };
  const lights = createPhysicalLightUniforms();
  const far = createRingMaterial(shared, lights, -1), near = createRingMaterial(shared, lights, 1);
  const materials = [far, near];
  let geometry = createRingGeometry(profile.innerM, profile.outerM, displayRadius);
  const inverseMapping = new THREE.Vector3();
  function updateInverseMapping(map: (metres: number) => number) {
    const inner = map(profile.innerM), outer = map(profile.outerM);
    const midpoint = map((profile.innerM + profile.outerM) / 2);
    // The established display mapping is linear or the host-relative EXAG power law.
    const exponent = Math.abs(midpoint - (inner + outer) / 2) > outer * 1e-8 ? 1 / RING_DISPLAY_EXPONENT : 1;
    inverseMapping.set(outer, exponent, (inner / outer) ** exponent);
  }
  updateInverseMapping(displayRadius);
  const group = new THREE.Group();
  const meshes = [new THREE.Mesh(geometry, far), new THREE.Mesh(geometry, near)];
  meshes[0].renderOrder = RING_RENDER_ORDER.far;
  meshes[1].renderOrder = RING_RENDER_ORDER.near;
  for (const mesh of meshes) {
    mesh.raycast = () => {}; // never pickable; bodies stay selectable through rings
    mesh.userData.ringSystem = model.hostId;
    group.add(mesh);
  }
  group.userData.ringModel = model.key;
  return {
    model, group, shadow,
    setDisplay(map) {
      const old = geometry;
      geometry = createRingGeometry(profile.innerM, profile.outerM, map);
      updateInverseMapping(map);
      for (const mesh of meshes) mesh.geometry = geometry;
      old.dispose();
    },
    updateLights(set, rotation = null, hostLight = null) {
      writePhysicalLights(lights, set, rotation);
      shared.ringHostLight.value.set(hostLight?.[0] ?? 0, hostLight?.[1] ?? 0, hostLight?.[2] ?? 0);
    },
    outerDisplayRadius: () => inverseMapping.x,
    compositingProfile: { texture, inverseMapping },
    enableAtmosphereCompositing(template, count) {
      const mask = createRingAtmosphereMask();
      for (const [index, side] of ([-1, 1] as const).entries()) {
        materials[index].dispose();
        materials[index] = createRingMaterial(shared, lights, side, mask);
        meshes[index].material = materials[index];
      }
      const slots = Array.from({ length: count }, (_, index) => {
        const slot = createRingAtmosphereSlot(index, template);
        const material = createRingMaterial(shared, lights, 1, mask, slot);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.renderOrder = RING_RENDER_ORDER.near;
        mesh.visible = false;
        mesh.raycast = () => {};
        mesh.userData.ringSystem = model.hostId;
        group.add(mesh);
        meshes.push(mesh);
        materials.push(material);
        return { slot, mesh };
      });
      return (active, view) => {
        mask.ringAtmosphereCount.value = active.length;
        for (const [index, { slot, mesh }] of slots.entries()) {
          const entry = active[index];
          mesh.visible = entry !== undefined;
          if (!entry) continue;
          // Between depth-ranked atmospheres the correction follows its own
          // shell; otherwise it keeps the established near-ring order.
          mesh.renderOrder = entry.order ?? RING_RENDER_ORDER.near;
          mask.ringAtmosphereBounds.value[index].copy(entry.sphere);
          mask.ringAtmosphereShapes.value[index].copy(entry.shape);
          slot.use(entry.shell, view);
        }
      };
    },
    dispose() {
      group.removeFromParent();
      geometry.dispose();
      for (const material of materials) material.dispose();
      texture.dispose();
    }
  };
}

/** Shadow-fringe optics from a host's recorded atmosphere: vertical
 * extinction per channel and the PHYSICAL scale height when derivable. */
export function ringShadowAtmosphere(optics: { rayleighTau: readonly number[]; absorptionTau: readonly number[]; hazeTau: readonly number[]; displayScaleHeight: number } | null,
  physicalScaleHeightRatio: number | null): ShadowAtmosphere | null {
  if (!optics) return null;
  const tau = [0, 1, 2].map(c => optics.rayleighTau[c] + optics.absorptionTau[c] + optics.hazeTau[c]) as [number, number, number];
  const h = physicalScaleHeightRatio !== null && physicalScaleHeightRatio > 0 ? physicalScaleHeightRatio : optics.displayScaleHeight;
  return tau.some(t => t > 0) && h > 0 ? { tau, scaleHeight: h } : null;
}

/**
 * Lights for a ring around a STAR: the other stars at the host's position
 * (physical W/m^2, as for any target) plus the host star itself, whose
 * visible flux at the ring's reference radius joins the single display key.
 * Returns the host light as display irradiance at the PHOTOSPHERE; the
 * shader scales it by (R_star / r)^2 and the grazing factor 2 alpha / (3 pi).
 */
export function starRingLights(tree: BodyTree, illumination: TargetIllumination, model: RingModel, exposure: SystemExposure):
  { set: DisplayLightSet; hostLight: [number, number, number] | null } {
  const source = systemSources(tree).find(s => s.id === model.hostId);
  const luminous = source?.kind === 'luminous' && source.visible && source.exitanceWm2 !== null && model.hostRadiusM !== null && model.profile;
  if (!luminous) return { set: displayLightSet(illumination, exposure), hostLight: null };
  const rhoRef = Math.sqrt(model.profile!.innerM * model.profile!.outerM) / model.hostRadiusM!;
  const exitance = source.exitanceWm2!, visible = source.visible!;
  const hostY = visible.xyzPerWatt[1] * exitance / (rhoRef * rhoRef);
  const set = displayLightSet(illumination, exposure, PHYSICAL_LIGHT_SHADER_SOURCES, hostY);
  const rgb = whiteBalanced([visible.linearRgbPerWatt[0] * exitance, visible.linearRgbPerWatt[1] * exitance, visible.linearRgbPerWatt[2] * exitance]);
  return { set, hostLight: [rgb[0] * set.gain, rgb[1] * set.gain, rgb[2] * set.gain] };
}
