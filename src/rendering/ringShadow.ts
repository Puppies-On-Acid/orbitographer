import * as THREE from 'three';
import { RING_EXP_CAP, RING_PENUMBRA_ANGLE } from '../domain/planetaryRings.ts';
import type { RingModel, RingProfile } from '../domain/planetaryRings.ts';

/**
 * M3 Priority 6: the ring radial profile on the GPU, and the ring-shadow
 * patch for the HOST planet's own shaders (surface, gas, atmosphere and
 * cloud deck). Ringless planets never receive this patch, so their programs
 * stay identical to the ringless physical-lighting program (which since M5
 * Package E also carries the eclipse library). The profile texture is shared
 * with the ring view: retire the host material with `RingSystemView`.
 *
 * Geometry is evaluated in PHYSICAL planet radii, independent of LOG/REAL
 * distances and EXAG/REAL body sizes: the surface point is the unit-sphere
 * position of the fragment, the ring plane is the body's equatorial plane
 * (local +Y of the spinning surface mesh = the recorded spin axis by the
 * documented convention), and the ring radius rho where the ray toward each
 * star crosses that plane indexes the same profile texture the ring draws.
 */
export const RING_SHADOW_PROGRAM = 'ring-shadow-2';

/** Profile texture plus its physical radial range in host radii. */
export interface RingShadowSource {
  texture: THREE.DataTexture;
  /** rho (host radii) at u = 0 and u = 1. */
  rhoRange: readonly [number, number];
  samples: number;
}

/**
 * Half-float RGBA profile: R = normal optical depth, GBA = linear albedo
 * colour. 1 x N with CPU box-filtered mipmaps (fine ringlets do not alias
 * at a distance); linear filtering of RGBA16F is core WebGL2.
 */
export function createRingProfileTexture(profile: RingProfile): THREE.DataTexture {
  const levels: { data: Uint16Array; width: number; height: number }[] = [];
  let tau = Float64Array.from(profile.tau), albedo = Float64Array.from(profile.albedo), width = profile.samples;
  for (;;) {
    const data = new Uint16Array(width * 4);
    for (let i = 0; i < width; i++) {
      data[i * 4] = THREE.DataUtils.toHalfFloat(tau[i]);
      for (let c = 0; c < 3; c++) data[i * 4 + 1 + c] = THREE.DataUtils.toHalfFloat(albedo[i * 3 + c]);
    }
    levels.push({ data, width, height: 1 });
    if (width === 1) break;
    const next = Math.max(1, width >> 1);
    const t = new Float64Array(next), a = new Float64Array(next * 3);
    for (let i = 0; i < next; i++) {
      const j = Math.min(width - 1, 2 * i + 1);
      t[i] = 0.5 * (tau[2 * i] + tau[j]);
      for (let c = 0; c < 3; c++) a[i * 3 + c] = 0.5 * (albedo[2 * i * 3 + c] + albedo[j * 3 + c]);
    }
    tau = t; albedo = a; width = next;
  }
  const texture = new THREE.DataTexture(levels[0].data, profile.samples, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.mipmaps = levels;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.NoColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.needsUpdate = true;
  texture.userData.ringProfile = true;
  return texture;
}

/** Shadow source for a modelled host, or null when the shadow cannot be
 * placed physically (no recorded host radius, or nothing drawable). */
export function ringShadowSource(model: RingModel | null, texture: THREE.DataTexture | null): RingShadowSource | null {
  if (!model?.profile || !texture || model.hostRadiusM === null) return null;
  return { texture, rhoRange: [model.profile.innerM / model.hostRadiusM, model.profile.outerM / model.hostRadiusM], samples: model.profile.samples };
}

const VERTEX_DECLARATIONS = `
varying vec3 vRingShadowCenter;
varying vec3 vRingShadowPole;`;
const VERTEX_BODY = `
vRingShadowCenter = ( modelViewMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
vRingShadowPole = ( modelViewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz;`;

/** Requires `vViewPosition` (MeshStandardMaterial) to be declared earlier. */
export const RING_SHADOW_FRAGMENT = `
uniform sampler2D ringShadowProfile;
uniform vec3 ringShadowRange;
uniform float ringShadowLayer;
varying vec3 vRingShadowCenter;
varying vec3 vRingShadowPole;
vec3 physicalRingShadow( vec3 towardLight ) {
  // Project the faceted fragment back onto the true sphere of this layer:
  // at a low sun over the ring plane the tessellation error would otherwise
  // be magnified by 1/tan(elevation) into dashed shadow bands.
  vec3 s = normalize( -vViewPosition - vRingShadowCenter ) * ringShadowLayer;
  vec3 n = normalize( vRingShadowPole );
  float texelsPerPixel = length( fwidth( s ) ) * ringShadowRange.z / max( ringShadowRange.y - ringShadowRange.x, 1e-6 );
  float ln = dot( towardLight, n );
  if ( abs( ln ) < 1e-5 ) return vec3( 1.0 );
  float t = -dot( s, n ) / ln;
  if ( t <= 0.0 ) return vec3( 1.0 );
  float rho = length( s + t * towardLight );
  float u = ( rho - ringShadowRange.x ) / ( ringShadowRange.y - ringShadowRange.x );
  // Footprint in u of (a) one pixel: the ring radius hit changes ~1/|L.n|
  // times faster than the surface point, and (b) the stellar disc's
  // penumbra: angular radius x distance to the ring plane, stretched by
  // 1/|L.n| in the plane (a low star blurs fine gaps, as real shadows do).
  // Transmittance exp(-tau/|L.n|) is very non-linear, so the TRANSMITTANCE
  // of 4 taps across that footprint is averaged (filtering tau alone lets
  // thin gaps alias into dashed bands), each tap from a quarter-footprint level.
  float stretch = 1.0 / max( abs( ln ), 1e-3 );
  float penumbraTexels = ${RING_PENUMBRA_ANGLE} * t * stretch * ringShadowRange.z / max( ringShadowRange.y - ringShadowRange.x, 1e-6 );
  float footprint = length( vec2( texelsPerPixel * stretch, penumbraTexels ) );
  float du = footprint / ringShadowRange.z;
  if ( u + 0.5 * du <= 0.0 || u - 0.5 * du >= 1.0 ) return vec3( 1.0 );
  float lod = log2( max( 0.25 * footprint, 1.0 ) );
  float transmitted = 0.0;
  for ( int k = 0; k < 4; k ++ ) {
    float uk = u + du * ( float( k ) - 1.5 ) * 0.25;
    float tau = uk <= 0.0 || uk >= 1.0 ? 0.0 : textureLod( ringShadowProfile, vec2( uk, 0.5 ), lod ).r;
    transmitted += exp( -min( tau / abs( ln ), ${RING_EXP_CAP.toFixed(1)} ) );
  }
  return vec3( 0.25 * transmitted );
}`;

/** Lines of the Priority 3.5 / 5 programs where each star's irradiance enters. */
const LIGHT_SITES: readonly (readonly [string, string])[] = [
  // (M5 Package E: every site already carries the star's eclipse factor.)
  ['directLight.color = physicalLightColor[ i ] * eclipseVis[ i ];', 'directLight.color = physicalLightColor[ i ] * eclipseVis[ i ] * physicalRingShadow( directLight.direction );'],
  ['physicalLightColor[ i ] * eclipseVis[ i ] * atmoSun( atmoSurfacePoint(), directLight.direction )',
    'physicalLightColor[ i ] * eclipseVis[ i ] * physicalRingShadow( directLight.direction ) * atmoSun( atmoSurfacePoint(), directLight.direction )'],
  ['physicalLightColor[ i ] * eclipseVis[ i ] * atmoSkylight( atmoSurfacePoint(), directLight.direction )',
    'physicalLightColor[ i ] * eclipseVis[ i ] * physicalRingShadow( directLight.direction ) * atmoSkylight( atmoSurfacePoint(), directLight.direction )'],
  ['atmoForward += physicalLightColor[ i ] * eclipseVis[ i ] * atmoSun( atmoPoint, L )', 'atmoForward += physicalLightColor[ i ] * eclipseVis[ i ] * physicalRingShadow( L ) * atmoSun( atmoPoint, L )'],
  ['physicalIrradiance += physicalLightColor[ i ] * eclipseVis[ i ] * max(', 'physicalIrradiance += physicalLightColor[ i ] * eclipseVis[ i ] * physicalRingShadow( towardSource ) * max('],
  // Gas-giant column model (gasMaterial.ts): deck and layer share one source term.
  ['vec3 gasSource = physicalLightColor[ i ] * eclipseVis[ i ];', 'vec3 gasSource = physicalLightColor[ i ] * eclipseVis[ i ] * physicalRingShadow( towardSource );'],
  // Exploration cue (ADR-0022): its per-star phase term is shadowed by the
  // rings too, so ring shadows stay visible on an Exploration-lit planet.
  ['phase += planetVisibilityWeights[i] * max( dot( N, L ), 0.0 ) * eclipseVis[i];', 'phase += planetVisibilityWeights[i] * max( dot( N, L ), 0.0 ) * eclipseVis[i] * physicalRingShadow( L ).g;']
];

function replaceFirst(source: string, search: string, replacement: string): string {
  const index = source.indexOf(search);
  if (index < 0) throw new Error('Ring shadow shader hook not found: ' + search);
  return source.slice(0, index) + replacement + source.slice(index + search.length);
}

/**
 * Patch an already physically-lit host program (call LAST in
 * onBeforeCompile). `layer` = radius of the mesh geometry in planet radii
 * (1 surface, CLOUD_DECK_RADIUS for clouds). Every star's direct light (and
 * its atmospheric skylight / cloud forward scattering) is multiplied by the
 * ring transmittance exp(-tau(rho)/|L.n|) along its own direction.
 */
export function patchRingShadow(shader: THREE.WebGLProgramParametersWithUniforms, source: RingShadowSource, layer = 1) {
  shader.uniforms.ringShadowProfile = { value: source.texture };
  shader.uniforms.ringShadowRange = { value: new THREE.Vector3(source.rhoRange[0], source.rhoRange[1], source.samples) };
  shader.uniforms.ringShadowLayer = { value: layer };
  shader.vertexShader = replaceFirst(shader.vertexShader, '#include <common>', '#include <common>' + VERTEX_DECLARATIONS);
  shader.vertexShader = replaceFirst(shader.vertexShader, '#include <project_vertex>', '#include <project_vertex>' + VERTEX_BODY);
  let fragment = replaceFirst(shader.fragmentShader, 'uniform vec3 physicalLightFloor;', 'uniform vec3 physicalLightFloor;' + RING_SHADOW_FRAGMENT);
  let sites = 0;
  for (const [search, replacement] of LIGHT_SITES) {
    const parts = fragment.split(search);
    sites += parts.length - 1;
    fragment = parts.join(replacement);
  }
  if (!sites) throw new Error('Ring shadow: no physical light site found');
  shader.fragmentShader = fragment;
}
