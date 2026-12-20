import * as THREE from 'three';
import { GAS_ART_VERSION, GAS_MAP_WIDTH, GAS_MAP_HEIGHT } from '../domain/gasAppearance.ts';
import { GAS_PROFILES } from '../domain/gasCatalog.ts';
import { GAS_COLUMN_SHADING_VERSION, GGG_EMISSION_RADIANCE, TWILIGHT_MU0, gasNadir, viewCap } from '../domain/gasColumnShading.ts';
import { gasDecodeSrgb } from '../domain/gasAppearance.ts';
import { GAS_RELIEF_FINE_WEIGHT, GAS_RELIEF_SOFTNESS, GAS_RELIEF_TAPS_RAD, GAS_RELIEF_TILT_CAP, GAS_RELIEF_VERSION, gasReliefParams } from '../domain/gasRelief.ts';
import type { GasReliefParams } from '../domain/gasRelief.ts';
import { GAS_DISPLAY_LIMITS } from '../domain/gasGiantPhysics.ts';
import type { GasColumnOptics } from '../domain/gasGiantPhysics.ts';
import {
  GAS_PREVIEW_HEIGHT, GAS_PREVIEW_WIDTH, gasTextureKey, hasGasBake, findCachedGasBake, releaseGasBake, requestGasBake, requestGasPreview, retainGasBake
} from './gasTextureCache.ts';
import { BAKE_PRIORITY, bakeRequestOptions } from './bakeScheduler.ts';
import type { BakePolicy, BakePriority } from './bakeScheduler.ts';
export { gasTextureKey } from './gasTextureCache.ts';
import type { GasRecipe } from '../domain/gasAppearance.ts';
import type { GasGpuView } from './gasGpuLive.ts';
import type { GasGpuMap } from './gasGpuPrototype.ts';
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
type GasMapBinding = { current: THREE.Texture; materials: Set<THREE.MeshBasicMaterial | THREE.MeshStandardMaterial> };
const gasBindings = new WeakMap<THREE.Texture,GasMapBinding>();
/** CPU DataTexture remains the lifecycle/status handle. Actual GPU targets
 * are bound only to materials in their owning renderer. No texture mutation
 * or handle aliasing across contexts. */
export function bindGasMap(handle: THREE.Texture, material: THREE.MeshBasicMaterial | THREE.MeshStandardMaterial) {
  const binding = gasBindings.get(handle);
  if (!binding) return;
  binding.materials.add(material); material.map = binding.current;
}

export function createGasTexture(recipe: GasRecipe, ready: () => void, maxAnisotropy: number,
  priority: BakePriority | BakePolicy = BAKE_PRIORITY.scene, firstDraw?: AbortSignal, gpuView?: GasGpuView): THREE.DataTexture {
  // Low-detail placeholder in the family's mid tone while the worker bakes
  // (never blocks input; reads as the right family instead of a grey disc).
  const tone = recipe.bake.layers?.style?.groupColors[0] ?? GAS_PROFILES[recipe.study].palette[1];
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
  const binding: GasMapBinding = {current:texture,materials:new Set()};
  gasBindings.set(texture,binding);
  let gpuMap: GasGpuMap | null = null;
  const publish = (map: THREE.Texture) => {
    binding.current=map;
    for(const material of binding.materials) material.map=map;
  };
  const dropGpu = () => { gpuMap?.dispose(); gpuMap=null; };
  let disposed = false, retained = false;
  const request = new AbortController();
  const onDispose = () => {
    disposed = true; request.abort();
    if (retained) { retained = false; releaseGasBake(key); }
    binding.materials.clear(); gasBindings.delete(texture); dropGpu();
    texture.image.data = null;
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
    publish(texture); dropGpu(); texture.userData.gasBackend = 'cpu';
  };
  const options = bakeRequestOptions(priority, request.signal);
  // First visit: this giant's own pattern at preview size, then 2K (see
  // requestGasPreview). Maps already shown elsewhere or cached skip it.
  const preview = () => gpuMap || hasGasBake(recipe) ? Promise.resolve() : requestGasPreview(recipe, options).then(bake => {
    if (disposed || texture.userData.gasState !== 'generating') return;
    swap(bake.pixels, GAS_PREVIEW_WIDTH, GAS_PREVIEW_HEIGHT);
    texture.userData.gasPreview = true;
    ready();
  }, () => { /* the 2K bake below still runs and reports */ });
  const finishCpu = (bake: Awaited<ReturnType<typeof requestGasBake>>) => {
    if (disposed) return;
    swap(bake.pixels, GAS_MAP_WIDTH, GAS_MAP_HEIGHT);
    texture.userData.gasPreview = false;
    retainGasBake(key, bake);
    retained = true;
    texture.userData.gasState = 'ready';
    texture.userData.bakeMs = bake.milliseconds;
    ready();
  };
  const generate = async () => {
    // Preserve all existing CPU cache hits. No GPU map is read back or
    // written into the byte-exact persistent CPU namespace.
    if (gpuView?.eligible()) {
      try {
        const cached = await findCachedGasBake(recipe,options,firstDraw);
        if (disposed || gpuView.signal.aborted || options.demote?.aborted) return;
        if(cached) { finishCpu(cached); return; }
        for(const [width,height] of [[GAS_PREVIEW_WIDTH,GAS_PREVIEW_HEIGHT],[GAS_MAP_WIDTH,GAS_MAP_HEIGHT]]) {
          const map=await gpuView.request(recipe.bake,width,height,options);
          if(disposed || gpuView.signal.aborted || options.demote?.aborted) { map.dispose(); return; }
          const previous=gpuMap; gpuMap=map; publish(map.texture); previous?.dispose();
          texture.userData.gasBackend='gpu';
          texture.userData.gasPreview=width===GAS_PREVIEW_WIDTH;
          texture.userData.gasState=width===GAS_MAP_WIDTH?'ready':'generating';
          texture.userData.bakeMs=map.milliseconds;
          ready();
        }
        return;
      } catch {
        if(disposed || gpuView.signal.aborted || options.demote?.aborted) return;
        // Keep a valid GPU preview until the CPU preview/full map replaces
        // it. Unsupported, busy, over-budget and failed GPU jobs use CPU.
      }
    }
    finishCpu(await requestGasBake(recipe, options, preview, firstDraw));
  };
  void generate().catch(error => {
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
// gas-column-5: view-path cap (limb shell display geometry); incidence keeps gasInvCap2.
uniform float gasInvViewCap2;
uniform vec3 gasNadirScatter;
uniform vec3 gasNadirTransmission;
uniform vec3 gasEmission;
// gas-relief-1 (Issue #102 Package C): (tilt gain, height scale, shadow, depth tau); 0 = off.
uniform vec4 gasRelief;
varying vec3 vGasPole;
// Floor keeps the airmass finite for a star on/below the local horizon even
// with a zero layer: an infinite airmass gave 0 * exp(-0 * inf) = NaN, which
// blanked every OTHER star's light too (multi-star regression, fixed).
float gasAirmass( float mu ) { return inversesqrt( max( mu * mu + gasInvCap2, 1e-6 ) ); }
float gasViewAirmass( float mu ) { return inversesqrt( max( mu * mu + gasInvViewCap2, 1e-6 ) ); }
vec3 gasLayerScatter( float m0, float m, float c ) {
  float pr = 0.75 * ( 1.0 + c * c );
  float d = 1.0 + gasHazeG * gasHazeG - 2.0 * gasHazeG * c;
  float ph = ( 1.0 - gasHazeG * gasHazeG ) / ( d * sqrt( d ) );
  vec3 ext = max( gasExtinctionTau, vec3( 1e-6 ) );
  return ( gasRayleighTau * pr + gasHazeScatterTau * ph ) / ( 4.0 * ext ) * ( m / ( m + m0 ) ) * ( 1.0 - exp( -ext * ( m + m0 ) ) );
}`;

/** gas-relief-1 helpers, injected after the map declarations (they read
 * the map). CPU reference: domain/gasRelief.ts (change together). */
export const GAS_RELIEF_DECLARATIONS = `
float gasLightness( vec3 c ) { return sqrt( max( dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ), 0.0 ) ); }
float gasHeight( vec2 uv, float lod ) {
#ifdef USE_MAP
  return gasLightness( textureLod( map, uv, lod ).rgb );
#else
  return 0.0;
#endif
}`;

/** Per star: nadir-anchored deck transmission + layer single scattering.
 * `gasSource` is also the ring-shadow hook site (ringShadow.ts). */
export const GAS_COLUMN_OUTPUT = `
float gasMu = max( dot( normal, geometryViewDir ), 0.0 );
// GAS_RELIEF_UV is vMapUv: relief samples exactly the shown albedo map.
// gas-relief-1: relative cloud-top height from the map's luminance against
// its local mean; capped tilt, per-star cloud shadows, slant attenuation.
vec3 gasNormal = normal, gasE = vec3( 0.0 ), gasNo = vec3( 0.0 );
float gasRel = 0.0, gasDepth = 0.0, gasLod = 0.0, gasStep = 0.0, gasCenter2 = 0.0, gasLift = 0.0, gasShadowFade = 0.0;
vec2 gasUvPerRad = vec2( 0.0 );
#ifdef USE_MAP
if ( gasRelief.y > 0.0 && physicalLightCount > 0 ) {
  vec2 gasSize = vec2( textureSize( map, 0 ) );
  // Isotropic angular footprint of a pixel on the sphere (radians), from the
  // interpolated normal: no equirectangular pole inflation (C-R3 M2).
  float gasTexel = 6.2831853 / gasSize.x;
  float gasPix = max( length( fwidth( normal ) ), 1e-6 );
  gasStep = max( gasPix, gasTexel );
  gasLod = log2( gasStep / gasTexel );
  vec3 gasEast = cross( normalize( vGasPole ), normal );
  float gasCos = length( gasEast );
  if ( gasCos > 0.02 && gasSize.x > 2.0 ) {
    gasE = gasEast / gasCos; gasNo = cross( normal, gasE );
    gasUvPerRad = vec2( 1.0 / ( 6.2831853 * gasCos ), 1.0 / 3.14159265 );
    float gasMean = gasHeight( GAS_RELIEF_UV, gasLod + 3.0 );
    gasRel = gasHeight( GAS_RELIEF_UV, gasLod ) - gasMean;
    gasCenter2 = gasHeight( GAS_RELIEF_UV, gasLod + 2.0 );
    // Elevated clouds stay lit slightly past the terminator (depression up to sqrt(2z)).
    gasLift = sqrt( 2.0 * max( gasRel, 0.0 ) * gasRelief.y );
    // Shadows are defined in fixed sphere radians; fade them when the pixel footprint outgrows the taps.
    gasShadowFade = 1.0 - smoothstep( ${GAS_RELIEF_TAPS_RAD[1].toFixed(4)}, ${GAS_RELIEF_TAPS_RAD[2].toFixed(4)}, gasStep );
    // Two-scale slope: fine detail plus broad billows (soft, cloud-like shading).
    vec2 du = vec2( gasStep * 2.0 * gasUvPerRad.x, 0.0 ), dv = vec2( 0.0, gasStep * 2.0 * gasUvPerRad.y );
    vec2 fineG = vec2( gasHeight( GAS_RELIEF_UV + du, gasLod + 1.0 ) - gasHeight( GAS_RELIEF_UV - du, gasLod + 1.0 ),
      gasHeight( GAS_RELIEF_UV + dv, gasLod + 1.0 ) - gasHeight( GAS_RELIEF_UV - dv, gasLod + 1.0 ) ) / ( 4.0 * gasStep );
    vec2 broadG = vec2( gasHeight( GAS_RELIEF_UV + du * 4.0, gasLod + 3.0 ) - gasHeight( GAS_RELIEF_UV - du * 4.0, gasLod + 3.0 ),
      gasHeight( GAS_RELIEF_UV + dv * 4.0, gasLod + 3.0 ) - gasHeight( GAS_RELIEF_UV - dv * 4.0, gasLod + 3.0 ) ) / ( 16.0 * gasStep );
    // Relief fades out smoothly toward the poles (no hard cutoff at the frame singularity).
    float gasPoleFade = smoothstep( 0.02, 0.12, gasCos );
    vec2 grad = ( ${GAS_RELIEF_FINE_WEIGHT.toFixed(2)} * fineG + ${(1 - GAS_RELIEF_FINE_WEIGHT).toFixed(2)} * broadG ) * gasRelief.x * gasPoleFade;
    grad *= min( 1.0, ${GAS_RELIEF_TILT_CAP.toFixed(3)} / max( length( grad ), 1e-6 ) );
    gasNormal = normalize( normal - grad.x * gasE - grad.y * gasNo );
    gasDepth = clamp( -gasRel * 4.0, 0.0, 1.0 ) * gasPoleFade;
    gasShadowFade *= gasPoleFade;
    gasLift *= gasPoleFade;
  }
}
#endif
float gasM = gasViewAirmass( gasMu );
// gas-column-3: alpha packs the illustrative emission mask (255 = none).
float gasEmissionMask = 1.0 - diffuseColor.a;
diffuseColor.a = 1.0;
// gas-column-2: the layer is thinned where the map is darker than its nadir scatter, so nadir equals the map everywhere.
vec3 gasLayerShare = min( diffuseColor.rgb / max( gasNadirScatter, vec3( 1e-6 ) ), vec3( 1.0 ) );
vec3 gasDeck = ( diffuseColor.rgb - gasNadirScatter * gasLayerShare ) / gasNadirTransmission;
vec3 physicalIrradiance = physicalLightFloor;
vec3 gasReflected = vec3( 0.0 );
for ( int i = 0; i < PHYSICAL_LIGHT_MAX; i ++ ) {
  if ( i >= physicalLightCount ) break;
  vec3 towardSource = normalize( ( viewMatrix * vec4( physicalLightDirection[ i ], 0.0 ) ).xyz );
  vec3 gasSource = physicalLightColor[ i ] * eclipseVis[ i ];
  float gasMuRaw = dot( normal, towardSource );
  float gasMu0 = max( gasMuRaw, 0.0 );
  float gasM0 = gasAirmass( gasMu0 );
  float gasLit = 1.0;
#ifdef USE_MAP
  if ( gasShadowFade > 0.0 && gasMu0 > 0.0 ) {
    vec2 gasLt = vec2( dot( towardSource, gasE ), dot( towardSource, gasNo ) );
    float gasHz = length( gasLt );
    if ( gasHz > 1e-3 ) {
      vec2 gasDir = gasLt / gasHz * gasUvPerRad;
      float gasSlope = gasMu0 / gasHz, gasOcc = 0.0;
      for ( int k = 0; k < ${GAS_RELIEF_TAPS_RAD.length}; k ++ ) {
        float gasS = k == 0 ? ${GAS_RELIEF_TAPS_RAD[0].toFixed(4)} : k == 1 ? ${GAS_RELIEF_TAPS_RAD[1].toFixed(4)} : ${GAS_RELIEF_TAPS_RAD[2].toFixed(4)};
        // Matched mips (tap and centre both two levels down): no self-shadowing of fine crevices.
        float gasDz = ( gasHeight( GAS_RELIEF_UV + gasDir * gasS, gasLod + 2.0 ) - gasCenter2 ) * gasRelief.y;
        gasOcc = max( gasOcc, smoothstep( 0.0, ${GAS_RELIEF_SOFTNESS.toFixed(4)}, gasDz - gasS * gasSlope ) );
      }
      // Fade shadows into the terminator (continuous where elevated clouds stay lit past it).
      gasLit = 1.0 - gasRelief.z * gasOcc * gasShadowFade * smoothstep( 0.0, ${TWILIGHT_MU0.toFixed(3)}, gasMu0 );
    }
  }
#endif
  // Direct light on the cloud deck needs the sun above the (elevation-raised)
  // horizon: no night-side leak through the tilted normal (C-R3 M1).
  // With relief off (gasStep == 0) this is exactly the gas-column-3 deck term.
  float gasMu0r = gasStep > 0.0 ? max( dot( gasNormal, towardSource ), 0.0 ) * smoothstep( -gasLift, ${TWILIGHT_MU0.toFixed(3)}, gasMuRaw ) : gasMu0;
  float gasSlant = exp( -gasRelief.w * gasDepth * max( gasM0 + gasM - 2.0, 0.0 ) );
  gasReflected += gasSource * ( gasDeck * gasMu0r * gasLit * gasSlant * exp( -gasExtinctionTau * ( gasM0 + gasM ) )
    + gasLayerScatter( gasM0, gasM, -dot( towardSource, geometryViewDir ) ) * gasLayerShare * smoothstep( 0.0, ${TWILIGHT_MU0.toFixed(3)}, gasMu0 ) );
}
vec3 outgoingLight = ( gasReflected + diffuseColor.rgb * ( physicalIrradiance + vec3( planetVisibility( normal ) ) ) ) * RECIPROCAL_PI
  + gasEmission * gasEmissionMask * exp( -gasExtinctionTau * gasM );`;

export interface GasColumnUniforms {
  gasRayleighTau: { value: THREE.Vector3 };
  gasHazeScatterTau: { value: THREE.Vector3 };
  gasExtinctionTau: { value: THREE.Vector3 };
  gasHazeG: { value: number };
  gasInvCap2: { value: number };
  gasInvViewCap2: { value: number };
  gasNadirScatter: { value: THREE.Vector3 };
  gasNadirTransmission: { value: THREE.Vector3 };
  /** Linear emission radiance (display units, x observer exposure); zero for non-GGGs. */
  gasEmission: { value: THREE.Vector3 };
  /** gas-relief-1 (tilt, height, shadow, depth tau); zero = no relief shading. */
  gasRelief: { value: THREE.Vector4 };
}

/** Static per-body uniforms. Null optics (unknown gravity) = zero layer, i.e.
 * exactly the pre-refinement Lambert shading of the map. */
export function createGasColumnUniforms(optics: GasColumnOptics | null): GasColumnUniforms {
  const v = (rgb: readonly number[]) => new THREE.Vector3(rgb[0], rgb[1], rgb[2]);
  if (!optics) return {
    gasRayleighTau: { value: new THREE.Vector3() }, gasHazeScatterTau: { value: new THREE.Vector3() },
    gasExtinctionTau: { value: new THREE.Vector3() }, gasHazeG: { value: 0 },
    gasInvCap2: { value: 1 / GAS_DISPLAY_LIMITS.defaultAirmassCap ** 2 }, gasInvViewCap2: { value: 1 / GAS_DISPLAY_LIMITS.defaultAirmassCap ** 2 },
    gasNadirScatter: { value: new THREE.Vector3() }, gasNadirTransmission: { value: new THREE.Vector3(1, 1, 1) },
    gasEmission: { value: new THREE.Vector3() }, gasRelief: { value: new THREE.Vector4() }
  };
  const nadir = gasNadir(optics);
  return {
    gasRayleighTau: { value: v(optics.rayleighTau) }, gasHazeScatterTau: { value: v(optics.hazeScatterTau) },
    gasExtinctionTau: { value: v(optics.extinctionTau) }, gasHazeG: { value: optics.hazeG },
    gasInvCap2: { value: 1 / (optics.airmassCap * optics.airmassCap) }, gasInvViewCap2: { value: 1 / viewCap(optics) ** 2 },
    gasNadirScatter: { value: v(nadir.scatter) }, gasNadirTransmission: { value: v(nadir.transmission) },
    gasEmission: { value: new THREE.Vector3() }, gasRelief: { value: new THREE.Vector4() }
  };
}

export const GAS_PROGRAM = GAS_ART_VERSION + '-' + GAS_COLUMN_SHADING_VERSION + '-' + GAS_RELIEF_VERSION;

/** Relief parameters of a recipe (null without a gas-layers-3 style). */
export function gasReliefOf(recipe: GasRecipe | null): GasReliefParams | null {
  return gasReliefParams(recipe?.bake.layers?.style?.relief ?? null);
}

const DEV_RELIEF_TOGGLE = !!import.meta.env?.DEV;
// DEV-only native A/B of relief shading (the relief review script was retired in the QA cleanup; the hook stays for manual A/B):
// window.__issue102SetRelief(false|true) rewrites every live relief uniform.
const devReliefUniforms = new Set<WeakRef<{ uniform: { value: THREE.Vector4 }; relief: GasReliefParams }>>();
if (DEV_RELIEF_TOGGLE) Object.assign(globalThis, {
  __issue102SetRelief: (on: boolean) => {
    let n = 0;
    for (const ref of devReliefUniforms) {
      const entry = ref.deref();
      if (!entry) { devReliefUniforms.delete(ref); continue; }
      const r = entry.relief;
      if (on) entry.uniform.value.set(r.tilt, r.height, r.shadow, r.depthTau); else entry.uniform.value.set(0, 0, 0, 0);
      n++;
    }
    return n;
  }
});
/** Linear emission colour of a recipe (zero when its map packs no emission). */
export function gasEmissionColor(recipe: GasRecipe | null): [number, number, number] {
  const layers = recipe?.bake.layers;
  // gas-layers-3 bakes green with the style's strength (C-R6).
  const green = layers?.style ? layers.style.greenStrength : layers?.green;
  if (!layers || !(green! > 0) || !(layers.emission > 0)) return [0, 0, 0];
  return layers.greenColor.map(c => GGG_EMISSION_RADIANCE * gasDecodeSrgb(c)) as [number, number, number];
}

/** Same opaque, linear-space shading in both views: the baked map as nadir
 * reflectance under the body's journal-derived gas column (no ground bump,
 * self emission, painted highlights or weather loop). Every known star
 * contributes its own direction and colour (shared physical multi-star
 * bridge); the display-only floor and Exploration cue light the map as before.
 * One program for every giant (plus the ringed variant): optics are uniforms. */
export function configureGasMaterial(material: THREE.MeshStandardMaterial, ringShadow: RingShadowSource | null = null,
  optics: GasColumnOptics | null = null, emission: readonly [number, number, number] = [0, 0, 0],
  relief: GasReliefParams | null = null) {
  const uniforms = createPhysicalLightUniforms();
  const column = createGasColumnUniforms(optics);
  // Relief is part of the cloud-top appearance (Standard and High; Low has no
  // map): independent of the High-only scattering column (Atmospheres & clouds).
  if (relief) column.gasRelief.value.set(relief.tilt, relief.height, relief.shadow, relief.depthTau);
  if (DEV_RELIEF_TOGGLE && relief) {
    // Held by the material, so the registry entry lives exactly as long as it does.
    const entry = { uniform: column.gasRelief, relief };
    material.userData.gasReliefReview = entry;
    const ref = new WeakRef(entry);
    devReliefUniforms.add(ref);
    material.addEventListener('dispose', () => { devReliefUniforms.delete(ref); delete material.userData.gasReliefReview; });
  }
  material.roughness = 1;
  material.metalness = 0;
  // The map's alpha is an emission mask, never coverage: stay opaque.
  material.transparent = false; material.alphaTest = 0; material.opacity = 1; material.alphaHash = false;
  material.color.setHex(0xffffff);
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, column);
    patchPhysicalLightShader(shader, uniforms, 'diffuse', { declarations: GAS_COLUMN_DECLARATIONS, output: GAS_COLUMN_OUTPUT });
    // F8 (C-R5): every hook must match, or the program would silently lose relief.
    const hook = (source: string, from: string, to: string) => {
      if (!source.includes(from)) throw new Error('Gas relief shader hook missing: ' + from);
      return source.replace(from, to);
    };
    shader.fragmentShader = hook(hook(shader.fragmentShader, '#include <map_pars_fragment>', '#include <map_pars_fragment>' + GAS_RELIEF_DECLARATIONS),
      '#include <common>', '#include <common>' + String.fromCharCode(10) + '#define GAS_RELIEF_UV vMapUv');
    // Texture north (+Y of the SphereGeometry) in view space: east/north frame without derivatives.
    shader.vertexShader = hook(hook(shader.vertexShader, '#include <common>', '#include <common>\nvarying vec3 vGasPole;'),
      '#include <begin_vertex>', '#include <begin_vertex>\nvGasPole = normalize( ( modelViewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );');
    // M3 Priority 6: the giant's own rings shadow its cloud tops.
    if (ringShadow) patchRingShadow(shader, ringShadow);
  };
  material.customProgramCacheKey = () => GAS_PROGRAM + ':' + PHYSICAL_LIGHT_PROGRAM + (ringShadow ? ':' + RING_SHADOW_PROGRAM : '');
  return (set: DisplayLightSet | null, rotation: THREE.Quaternion | null = null, extraFloor = 0) => {
    writePhysicalLights(uniforms, set, rotation, extraFloor);

    // Same observer exposure as reflected light; independent of every source.
    const exposure = set?.observerGain ?? 1;
    column.gasEmission.value.set(emission[0] * exposure, emission[1] * exposure, emission[2] * exposure);
  };
}
