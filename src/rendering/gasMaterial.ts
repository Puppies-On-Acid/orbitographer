import * as THREE from 'three';
import { GAS_ART_VERSION, GAS_MAP_WIDTH, GAS_MAP_HEIGHT } from '../domain/gasAppearance.ts';
import { GAS_PROFILES } from '../domain/gasCatalog.ts';
import { GAS_COLUMN_SHADING_VERSION, TWILIGHT_MU0, gasNadir } from '../domain/gasColumnShading.ts';
import { GAS_DISPLAY_LIMITS } from '../domain/gasGiantPhysics.ts';
import type { GasColumnOptics } from '../domain/gasGiantPhysics.ts';
import {
  GAS_PREVIEW_HEIGHT, GAS_PREVIEW_WIDTH, gasTextureKey, hasGasBake, releaseGasBake, requestGasBake, requestGasPreview, retainGasBake
} from './gasTextureCache.ts';
import { BAKE_PRIORITY, bakeRequestOptions } from './bakeScheduler.ts';
import type { BakePolicy, BakePriority } from './bakeScheduler.ts';
export { gasTextureKey } from './gasTextureCache.ts';
import type { GasRecipe } from '../domain/gasAppearance.ts';
import { PHYSICAL_LIGHT_PROGRAM, createPhysicalLightUniforms, patchPhysicalLightShader, writePhysicalLights } from './physicalLightMaterial.ts';
import type { DisplayLightSet } from './lightingDisplay.ts';
import { RING_SHADOW_PROGRAM, patchRingShadow } from './ringShadow.ts';
import type { RingShadowSource } from './ringShadow.ts';

/**
 * Gas-giant band map, owned by the caller: a placeholder replaced IN PLACE by
 * the worker bake (no shader variant change). `ready` fires after the swap or
 * on failure, never after `texture.dispose()`, which also withdraws the bake.
 * While shown, the map is registered as live so other views and the next
 * scene share it instead of re-baking (`gasTextureCache.ts`). On a first
 * visit a 512x256 preview of the same map is shown before the 2K bake
 * (`gasState` stays 'generating' until the 2K map is in place).
 */
export function createGasTexture(recipe: GasRecipe, ready: () => void, maxAnisotropy: number,
  priority: BakePriority | BakePolicy = BAKE_PRIORITY.scene): THREE.DataTexture {
  // Low-detail placeholder in the family's mid tone while the worker bakes
  // (never blocks input; reads as the right family instead of a grey disc).
  const tone = GAS_PROFILES[recipe.study].palette[1];
  const texture = new THREE.DataTexture(new Uint8Array([tone[0], tone[1], tone[2], 255]), 1, 1, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = Math.min(8, maxAnisotropy);
  texture.needsUpdate = true;
  texture.userData.gasState = 'generating';
  const key = gasTextureKey(recipe);
  let disposed = false, retained = false;
  const request = new AbortController();
  const onDispose = () => {
    disposed = true; request.abort();
    if (retained) { retained = false; releaseGasBake(key); }
  };
  texture.addEventListener('dispose', onDispose);
  // Three.js requires a fresh GPU allocation when dimensions change.
  // Dispose the previous storage without marking this live texture dead.
  const swap = (data: Uint8Array, width: number, height: number) => {
    texture.removeEventListener('dispose', onDispose);
    texture.dispose();
    texture.addEventListener('dispose', onDispose);
    texture.image = { data, width, height };
    texture.needsUpdate = true;
  };
  const options = bakeRequestOptions(priority, request.signal);
  // First visit: this giant's own pattern at preview size, then 2K (see
  // requestGasPreview). Maps already shown elsewhere or cached skip it.
  const preview = hasGasBake(recipe) ? Promise.resolve() : requestGasPreview(recipe, options).then(bake => {
    if (disposed || texture.userData.gasState !== 'generating') return;
    swap(bake.pixels, GAS_PREVIEW_WIDTH, GAS_PREVIEW_HEIGHT);
    texture.userData.gasPreview = true;
    ready();
  }, () => { /* the 2K bake below still runs and reports */ });
  void preview.then(() => disposed ? Promise.reject(new Error('disposed')) : requestGasBake(recipe, options)).then(bake => {
    if (disposed) return;
    swap(bake.pixels, GAS_MAP_WIDTH, GAS_MAP_HEIGHT);
    texture.userData.gasPreview = false;
    retainGasBake(key, bake);
    retained = true;
    texture.userData.gasState = 'ready';
    texture.userData.bakeMs = bake.milliseconds;
    ready();
  }).catch(error => {
    if (disposed) return;
    texture.userData.gasState = 'failed';
    console.error(error);
    ready();
  });
  return texture;
}

/** GLSL mirror of `domain/gasColumnShading.ts` (change together; native
 * parity: `scripts/pre-m6/gas-giant-native.mjs gpu`). */
export const GAS_COLUMN_DECLARATIONS = `
uniform vec3 gasRayleighTau;
uniform vec3 gasHazeScatterTau;
uniform vec3 gasExtinctionTau;
uniform float gasHazeG;
uniform float gasInvCap2;
uniform vec3 gasNadirScatter;
uniform vec3 gasNadirTransmission;
// Floor keeps the airmass finite for a star on/below the local horizon even
// with a zero layer: an infinite airmass gave 0 * exp(-0 * inf) = NaN, which
// blanked every OTHER star's light too (multi-star regression, fixed).
float gasAirmass( float mu ) { return inversesqrt( max( mu * mu + gasInvCap2, 1e-6 ) ); }
vec3 gasLayerScatter( float m0, float m, float c ) {
  float pr = 0.75 * ( 1.0 + c * c );
  float d = 1.0 + gasHazeG * gasHazeG - 2.0 * gasHazeG * c;
  float ph = ( 1.0 - gasHazeG * gasHazeG ) / ( d * sqrt( d ) );
  vec3 ext = max( gasExtinctionTau, vec3( 1e-6 ) );
  return ( gasRayleighTau * pr + gasHazeScatterTau * ph ) / ( 4.0 * ext ) * ( m / ( m + m0 ) ) * ( 1.0 - exp( -ext * ( m + m0 ) ) );
}`;

/** Per star: nadir-anchored deck transmission + layer single scattering.
 * `gasSource` is also the ring-shadow hook site (ringShadow.ts). */
export const GAS_COLUMN_OUTPUT = `
float gasMu = max( dot( normal, geometryViewDir ), 0.0 );
float gasM = gasAirmass( gasMu );
// gas-column-2: the layer is thinned where the map is darker than its nadir scatter, so nadir equals the map everywhere.
vec3 gasLayerShare = min( diffuseColor.rgb / max( gasNadirScatter, vec3( 1e-6 ) ), vec3( 1.0 ) );
vec3 gasDeck = ( diffuseColor.rgb - gasNadirScatter * gasLayerShare ) / gasNadirTransmission;
vec3 physicalIrradiance = physicalLightFloor;
vec3 gasReflected = vec3( 0.0 );
for ( int i = 0; i < PHYSICAL_LIGHT_MAX; i ++ ) {
  if ( i >= physicalLightCount ) break;
  vec3 towardSource = normalize( ( viewMatrix * vec4( physicalLightDirection[ i ], 0.0 ) ).xyz );
  vec3 gasSource = physicalLightColor[ i ] * eclipseVis[ i ];
  float gasMu0 = max( dot( normal, towardSource ), 0.0 );
  float gasM0 = gasAirmass( gasMu0 );
  gasReflected += gasSource * ( gasDeck * gasMu0 * exp( -gasExtinctionTau * ( gasM0 + gasM ) )
    + gasLayerScatter( gasM0, gasM, -dot( towardSource, geometryViewDir ) ) * gasLayerShare * smoothstep( 0.0, ${TWILIGHT_MU0.toFixed(3)}, gasMu0 ) );
}
vec3 outgoingLight = ( gasReflected + diffuseColor.rgb * ( physicalIrradiance + vec3( planetVisibility( normal ) ) ) ) * RECIPROCAL_PI;`;

export interface GasColumnUniforms {
  gasRayleighTau: { value: THREE.Vector3 };
  gasHazeScatterTau: { value: THREE.Vector3 };
  gasExtinctionTau: { value: THREE.Vector3 };
  gasHazeG: { value: number };
  gasInvCap2: { value: number };
  gasNadirScatter: { value: THREE.Vector3 };
  gasNadirTransmission: { value: THREE.Vector3 };
}

/** Static per-body uniforms. Null optics (unknown gravity) = zero layer, i.e.
 * exactly the pre-refinement Lambert shading of the map. */
export function createGasColumnUniforms(optics: GasColumnOptics | null): GasColumnUniforms {
  const v = (rgb: readonly number[]) => new THREE.Vector3(rgb[0], rgb[1], rgb[2]);
  if (!optics) return {
    gasRayleighTau: { value: new THREE.Vector3() }, gasHazeScatterTau: { value: new THREE.Vector3() },
    gasExtinctionTau: { value: new THREE.Vector3() }, gasHazeG: { value: 0 },
    gasInvCap2: { value: 1 / GAS_DISPLAY_LIMITS.defaultAirmassCap ** 2 },
    gasNadirScatter: { value: new THREE.Vector3() }, gasNadirTransmission: { value: new THREE.Vector3(1, 1, 1) }
  };
  const nadir = gasNadir(optics);
  return {
    gasRayleighTau: { value: v(optics.rayleighTau) }, gasHazeScatterTau: { value: v(optics.hazeScatterTau) },
    gasExtinctionTau: { value: v(optics.extinctionTau) }, gasHazeG: { value: optics.hazeG },
    gasInvCap2: { value: 1 / (optics.airmassCap * optics.airmassCap) },
    gasNadirScatter: { value: v(nadir.scatter) }, gasNadirTransmission: { value: v(nadir.transmission) }
  };
}

export const GAS_PROGRAM = GAS_ART_VERSION + '-' + GAS_COLUMN_SHADING_VERSION;

/** Same opaque, linear-space shading in both views: the baked map as nadir
 * reflectance under the body's journal-derived gas column (no ground bump,
 * self emission, painted highlights or weather loop). Every known star
 * contributes its own direction and colour (shared physical multi-star
 * bridge); the display-only floor and Exploration cue light the map as before.
 * One program for every giant (plus the ringed variant): optics are uniforms. */
export function configureGasMaterial(material: THREE.MeshStandardMaterial, ringShadow: RingShadowSource | null = null,
  optics: GasColumnOptics | null = null) {
  const uniforms = createPhysicalLightUniforms();
  const column = createGasColumnUniforms(optics);
  material.roughness = 1;
  material.metalness = 0;
  material.color.setHex(0xffffff);
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, column);
    patchPhysicalLightShader(shader, uniforms, 'diffuse', { declarations: GAS_COLUMN_DECLARATIONS, output: GAS_COLUMN_OUTPUT });
    // M3 Priority 6: the giant's own rings shadow its cloud tops.
    if (ringShadow) patchRingShadow(shader, ringShadow);
  };
  material.customProgramCacheKey = () => GAS_PROGRAM + ':' + PHYSICAL_LIGHT_PROGRAM + (ringShadow ? ':' + RING_SHADOW_PROGRAM : '');
  return (set: DisplayLightSet | null, rotation: THREE.Quaternion | null = null, extraFloor = 0) =>
    writePhysicalLights(uniforms, set, rotation, extraFloor);
}
