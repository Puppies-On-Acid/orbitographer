import * as THREE from 'three';
import { STELLAR_MATERIAL_VERSION, STELLAR_PROFILES } from '../domain/materialCatalog.ts';
import type { StellarFamily } from '../domain/materialCatalog.ts';
import { STELLAR_MAP_WIDTH, STELLAR_MAP_HEIGHT } from '../domain/stellarSurface.ts';
import type { StellarRecipe } from '../domain/stellarAppearance.ts';
import { releaseStellarBake, requestStellarBake, retainStellarBake } from './stellarTextureCache.ts';
import { stellarTextureKey } from '../domain/stellarAppearance.ts';
import { canLookUpMaterials, terrainResearch } from './terrestrialPersistence.ts';
import { BAKE_PRIORITY, bakeRequestOptions } from './bakeScheduler.ts';
import type { BakePolicy, BakePriority } from './bakeScheduler.ts';
import { stellarActivity, stellarEffectRecipe, whiteDwarfPulsation } from '../domain/stellarEffects.ts';
import { DWARF_SHADING_VERSION, dwarfShading, isDwarfFamily } from '../domain/photosphereShading.ts';
import { ULTRACOOL_CLOUD_ALBEDO, ULTRACOOL_ILLUMINATION_VERSION, isUltracoolFamily, ultracoolCloudContrast, ultracoolReflectance } from '../domain/ultracoolIllumination.ts';
import { LIGHTING_DISPLAY, PHYSICAL_LIGHT_SHADER_SOURCES } from './lightingDisplay.ts';
import type { DisplayLightSet } from './lightingDisplay.ts';

/**
 * Stellar surface map for one star, owned by the caller. It starts as a 1x1
 * placeholder and is replaced IN PLACE by the 2048x1024 worker bake (the map
 * slot is already bound, so no shader variant changes). `ready` fires after
 * the swap (or on failure), never after `texture.dispose()`; disposing the
 * texture withdraws the bake request (bakeScheduler.ts). Neutron stars and
 * black holes need no bake and are ready at once.
 */
export function createStellarTexture(recipe: StellarRecipe, ready: () => void, maxAnisotropy: number,
  priority: BakePriority | BakePolicy = BAKE_PRIORITY.scene, firstDraw?: AbortSignal): THREE.DataTexture {
  // Placeholder until the bake arrives. A = 0: no heat (L/T/Y) and no spots
  // (B-M dwarfs); other families ignore A.
  const texture = new THREE.DataTexture(new Uint8Array([190, 60, 128, recipe.brownDwarf || isDwarfFamily(recipe.family) ? 0 : 255]), 1, 1, THREE.RGBAFormat);
  // Packed linear emission/activity/detail data, not an sRGB photograph.
  texture.colorSpace = THREE.NoColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = Math.min(8, maxAnisotropy);
  texture.needsUpdate = true;
  // Compact neutron cores and black holes need no 2K photosphere bake.
  const noBake = recipe.family === 'N' || recipe.blackHole;
  texture.userData.stellarState = noBake ? 'ready' : 'generating';
  texture.userData.bakeMs = 0;
  if (noBake) return texture;
  if (terrainResearch) texture.userData.issue130Stellar = true;
  const key = stellarTextureKey(recipe);
  let disposed = false, retained = false;
  // Disposing the texture withdraws this request: a still-queued bake that
  // no other view wants is dropped (bakeScheduler.ts).
  const request = new AbortController();
  const onDispose = () => {
    disposed = true;
    request.abort();
    if (retained) { retained = false; releaseStellarBake(key); }
    texture.image.data = null;
  };
  texture.addEventListener('dispose', onDispose);
  void requestStellarBake(recipe, bakeRequestOptions(priority, request.signal), firstDraw).then(bake => {
    if (disposed) return;
    texture.removeEventListener('dispose', onDispose);
    texture.dispose(); // release 1x1 allocation before changing dimensions
    texture.addEventListener('dispose', onDispose);
    texture.image = { data: bake.pixels, width: STELLAR_MAP_WIDTH, height: STELLAR_MAP_HEIGHT };
    if (terrainResearch || canLookUpMaterials()) { retainStellarBake(key, bake); retained = true; }
    texture.userData.stellarState = 'ready';
    texture.userData.bakeMs = bake.milliseconds;
    texture.needsUpdate = true; ready();
  }).catch(error => {
    if (disposed) return;
    texture.userData.stellarState = 'failed'; console.error(error); ready();
  });
  return texture;
}

/**
 * Supergiant display shading (illustrative, not radiative transfer):
 * `shape` = (limb veil strength, veil exponent in (1 - mu), structure gain,
 * radiance level); `limbTint` multiplies the colour where sight lines cross
 * the most extended atmosphere. A/B scatter slightly bluer toward the limb, F
 * slightly warmer. A low-gravity atmosphere also washes small-scale structure
 * out toward the limb instead of the dwarfs' sharp granular edge.
 */
export const SUPERGIANT_SHADING: Readonly<Partial<Record<StellarFamily, { shape: readonly [number, number, number, number]; limbTint: readonly [number, number, number] }>>> = {
  A_BlueWhiteSuperGiant: { shape: [0.55, 2.4, 1.7, 1.8], limbTint: [0.94, 0.98, 1.08] },
  B_BlueWhiteSuperGiant: { shape: [0.65, 2.0, 1.5, 1.75], limbTint: [0.9, 0.97, 1.1] },
  F_WhiteSuperGiant: { shape: [0.4, 3.0, 2.1, 1.85], limbTint: [1.05, 0.97, 0.88] },
  // Cool giants share the same low-gravity branch: stronger limb darkening
  // comes from the profile `limb`; the limb also reddens (cooler, higher
  // layers and molecular opacity), and structure washes out toward it. The
  // red supergiant's extended atmosphere softens it furthest inward.
  K_OrangeGiant: { shape: [0.35, 2.6, 1.8, 1.4], limbTint: [1.0, 0.9, 0.8] },
  M_RedGiant: { shape: [0.45, 2.2, 1.9, 1.4], limbTint: [1.0, 0.84, 0.74] },
  M_RedSuperGiant: { shape: [0.55, 1.8, 2.6, 1.3], limbTint: [1.0, 0.82, 0.72] },
  // O: soft limb with restrained blue scattering; bounded level so the hot
  // core keeps visible detail instead of clipping to a flat white disc.
  O: { shape: [0.5, 2.2, 2.4, 1.5], limbTint: [0.92, 0.97, 1.08] },
  // White dwarfs: high gravity means a geometrically thin atmosphere, so
  // almost no limb veil (crisp edge), gentle structure gain, neutral limb.
  D: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DA: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DAB: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DAO: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DAZ: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DAV: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DB: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DBZ: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DBV: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DO: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DOV: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DQ: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [1.02, 0.99, 0.96] },
  DC: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DCV: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] },
  DX: { shape: [0.1, 3.0, 1.2, 1.7], limbTint: [0.98, 0.99, 1.02] }
};

/** Visible-mode cloud-background scale of the L/T/Y emission (approved M3). */
export const BROWN_BACKGROUND_SCALE = Object.freeze({ L: 0.65, T: 0.55, Y: 0.62 });

/** Per-frame stellar update; `updateLights` (L/T/Y only, no-op otherwise)
 * writes the companion starlight of `ultracoolLighting` in the VIEW'S world
 * frame (`rotation` converts physical-frame directions, as for planets). */
export type StellarMaterialUpdate = ((utcMs: number, warp: number) => void) & {
  updateLights: (set: DisplayLightSet | null, rotation?: THREE.Quaternion | null) => void;
};

/** GPU slots for companion starlight on an ultracool dwarf (same budget and
 * CPU merge rule as planets: `displayLightSet`). */
export const ULTRACOOL_LIGHT_SLOTS = PHYSICAL_LIGHT_SHADER_SOURCES;
export const STELLAR_PROGRAM_KEY = STELLAR_MATERIAL_VERSION + ':emission:' + DWARF_SHADING_VERSION + ':' + ULTRACOOL_ILLUMINATION_VERSION;

/** Shared self-emission contract. Deliberately bypass view-specific exposure:
 * calibrated photometry is not implied by these display radiances. Three's
 * depth, color-space and context-recovery shader chunks remain intact.
 * Exception (M5 Package D): an L/T/Y dwarf adds REFLECTED companion
 * starlight with the planetary display contract (see ultracoolLighting.ts);
 * its self-emission is unchanged and never lights itself. */
export function configureStellarMaterial(material: THREE.MeshBasicMaterial | THREE.MeshStandardMaterial, recipe: StellarRecipe): StellarMaterialUpdate {
  if (recipe.blackHole) return configureBlackHoleMaterial(material, recipe);
  const activity = { value: 0 }, phase = { value: 0 }, pulse = { value: new THREE.Vector3(0, 0, 0) };
  // M5 Package D: main-sequence B-M dwarf shading from recorded facts.
  const dwarf = isDwarfFamily(recipe.family) ? dwarfShading(recipe.family, recipe.facts) : null;
  // M5 Package D: reflected companion starlight on L/T/Y. Directions/colours
  // are rewritten every simulated-time update; empty (count 0) otherwise.
  const ultracool = isUltracoolFamily(recipe.family) ? recipe.family : null;
  const reflectance = ultracool ? ultracoolReflectance(ultracool, recipe.facts.temperatureK) : null;
  // Early/late T: visible cloud-break contrast (1 for L, Y and other stars).
  const cloudContrast = ultracool ? ultracoolCloudContrast(ultracool, recipe.facts.temperatureK, recipe.facts.subclass).contrast : 1;
  const lightDirection = { value: Array.from({ length: ULTRACOOL_LIGHT_SLOTS }, () => new THREE.Vector3(0, 0, 1)) };
  const lightColor = { value: Array.from({ length: ULTRACOOL_LIGHT_SLOTS }, () => new THREE.Vector3()) };
  const lightCount = { value: 0 };
  material.color.setHex(recipe.color);
  material.toneMapped = false;
  material.transparent = false;
  material.depthTest = true;
  material.depthWrite = true;
  material.onBeforeCompile = shader => {
    // Background scales stay fixed. Only mask-driven core/scattered heat
    // changes; enhanced exposure skips this lighting path entirely.
    shader.uniforms.brownHeat = { value: new THREE.Vector3(...(recipe.enhanced || !recipe.brownDwarf ? [1, 0, 0] as const
      : recipe.family === 'L' ? [BROWN_BACKGROUND_SCALE.L, 0.12, 0.12] as const
      : recipe.family === 'T' ? [BROWN_BACKGROUND_SCALE.T, 0.065, 0.055] as const : [BROWN_BACKGROUND_SCALE.Y, 0, 0.05] as const)) };
    // Angular UV footprint and positive mip bias soften only the existing
    // heat mask; they never blur/repaint the cloud material or create a map.
    shader.uniforms.brownScatter = { value: new THREE.Vector3(...(recipe.family === 'L' ? [0.012, 0.024, 2] as const
      : recipe.family === 'T' ? [0.008, 0.016, 1.5] as const : [0, 0, 4] as const)) };
    shader.uniforms.brownEmber = { value: new THREE.Vector3(...(recipe.family === 'L' ? [1, 0.10, 0.018] as const
      : recipe.family === 'T' ? [0.9, 0.065, 0.018] as const : [0.6, 0.015, 0.025] as const)) };
    shader.uniforms.stellarActivity = activity; shader.uniforms.stellarPhase = phase; shader.uniforms.stellarPulse = pulse;
    shader.uniforms.stellarEmission = { value: recipe.displayEmission };
    shader.uniforms.stellarLimb = { value: STELLAR_PROFILES[recipe.family].limb };
    shader.uniforms.stellarContrast = { value: STELLAR_PROFILES[recipe.family].contrast };
    // Evolved low-gravity branch: batch-4 supergiants and batch-5 cool giants.
    const supergiant = SUPERGIANT_SHADING[recipe.family] ?? null;
    shader.uniforms.stellarKind = { value: recipe.brownDwarf ? 1 : recipe.family === 'N' ? 2 : supergiant ? 3 : 0 };
    shader.uniforms.supergiantShape = { value: new THREE.Vector4(...(supergiant?.shape ?? [0, 1, 1, 1])) };
    shader.uniforms.supergiantLimbTint = { value: new THREE.Vector3(...(supergiant?.limbTint ?? [1, 1, 1])) };
    if (dwarf) shader.uniforms.stellarKind.value = 4;
    shader.uniforms.dwarfShape = { value: new THREE.Vector4(dwarf?.granulation ?? 0, dwarf?.radiative ?? 0, dwarf?.faculae ?? 0, dwarf?.spotDepth ?? 0) };
    shader.uniforms.dwarfDetail = { value: new THREE.Vector4(dwarf?.fine ?? 0, dwarf?.gravityDarkening ?? 0, dwarf?.level ?? 1, 0) };
    shader.uniforms.dwarfLimb = { value: new THREE.Vector3(...(dwarf?.limb ?? [0, 0, 0])) };
    shader.uniforms.ultracoolLightDirection = lightDirection;
    shader.uniforms.ultracoolLightColor = lightColor;
    shader.uniforms.ultracoolLightCount = lightCount;
    shader.uniforms.ultracoolAlbedo = { value: new THREE.Vector3(...(reflectance?.albedo ?? [0, 0, 0])) };
    const cloudAlbedo = ultracool ? ULTRACOOL_CLOUD_ALBEDO[ultracool] : [0, 0, 0, 0] as const;
    shader.uniforms.ultracoolCloud = { value: new THREE.Vector4(cloudAlbedo[0], cloudAlbedo[1], cloudAlbedo[2], cloudAlbedo[3] * cloudContrast) };
    shader.uniforms.brownCloud = { value: cloudContrast };
    shader.uniforms.ultracoolExposure = { value: LIGHTING_DISPLAY.toneMappingExposure };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 stellarNormal; varying vec3 stellarView;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nstellarNormal = normalize(normalMatrix * normal); stellarView = -(modelViewMatrix * vec4(position, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 stellarNormal; varying vec3 stellarView; uniform float stellarEmission; uniform float stellarLimb; uniform float stellarContrast; uniform float stellarActivity; uniform float stellarPhase; uniform int stellarKind; uniform vec3 brownHeat; uniform vec3 brownScatter; uniform vec3 brownEmber; uniform vec4 supergiantShape; uniform vec3 supergiantLimbTint; uniform vec3 stellarPulse;' + DWARF_DECLARATIONS + ULTRACOOL_DECLARATIONS)
      .replace('#include <opaque_fragment>', `
        float mu = clamp(dot(normalize(stellarNormal), normalize(stellarView)), 0.0, 1.0);
        vec3 fields = vec3(0.7, 0.2, 0.5);
        float buriedHeat = 0.0;
        #ifdef USE_MAP
          vec4 packedFields = texture2D(map, vMapUv);
          fields = packedFields.rgb;
          buriedHeat = packedFields.a;
        #endif
        float cell = fields.r;
        float structure = mix(0.64, smoothstep(0.38, 0.91, cell), 0.45 + stellarContrast);
        float limb = 1.0 - stellarLimb * 0.7 * (1.0 - mu);
        vec3 tint = mix(diffuse, vec3(1.0), fields.g * pow(cell, 3.0) * 0.22);
        vec3 stellarRadiance = tint * stellarEmission * (0.55 + structure * 2.4 + fields.g * 0.32) * limb;
        if (stellarKind == 1) {
          // A is heat data, never physical transparency or a measured map.
          diffuseColor.a = 1.0;
          // M5 Package D: late-T clearing flattens visible cloud structure
          // (brownCloud = 1 reproduces the authored L/Y/early-T map exactly).
          float brownCell = mix(0.5, cell, brownCloud), brownDeck = mix(0.4, fields.g, brownCloud);
          stellarRadiance = mix(diffuse * vec3(0.62, 0.45, 0.36), diffuse, brownDeck) * stellarEmission * brownHeat.x * (0.3 + brownCell * brownCell * 2.1 + fields.b * 0.12) * limb;
          float halo = 0.0;
          #ifdef USE_MAP
            if (brownHeat.z > 0.0) {
              if (brownHeat.y == 0.0) {
                // Y: only broad, extremely faint buried warmth; no strand
                // core, luminous rim or neighboring halo samples.
                halo = texture2D(map, vMapUv, brownScatter.z).a;
              } else {
                vec2 spread = brownScatter.xy;
                halo = (texture2D(map, vMapUv + vec2(spread.x, 0.0), brownScatter.z).a + texture2D(map, vMapUv - vec2(spread.x, 0.0), brownScatter.z).a
                  + texture2D(map, vMapUv + vec2(0.0, spread.y), brownScatter.z).a + texture2D(map, vMapUv - vec2(0.0, spread.y), brownScatter.z).a) * 0.25;
              }
            }
          #endif
          // Diffusion is redder than the strand core, attenuated by local
          // cloud transmission. It adds no uniform whole-body light floor.
          vec3 scatteredTint = brownEmber * vec3(1.0, 0.45, 0.65);
          stellarRadiance += (brownEmber * brownHeat.y * buriedHeat
            + scatteredTint * brownHeat.z * halo * (0.35 + 0.65 * fields.g)) * limb;
        }
        // Neutron core: blue-white shoulder rather than a clipped white disc
        // (exposed at REAL size, where it was previously shown without its
        // corona). Display radiance only; not calibrated X-ray/thermal flux.
        if (stellarKind == 2) stellarRadiance = vec3(0.9, 1.45, 4.0) * limb * (0.8 + 0.2 * mu);
        // Hot/intermediate supergiants: a gentle linear response to the baked
        // field (no granular smoothstep), structure washing out toward the
        // limb through the extended atmosphere, and a slight scattering tint
        // there. Display radiance only; no calibrated luminosity is implied.
        if (stellarKind == 3) {
          float sgPath = pow(1.0 - mu, supergiantShape.y);
          float sgStructure = mix(1.0 + (cell - 0.62) * supergiantShape.z, 1.0, sgPath * supergiantShape.x);
          vec3 sgTint = mix(diffuse, diffuse * supergiantLimbTint, sgPath);
          sgTint = mix(sgTint, vec3(1.0), fields.g * 0.12);
          stellarRadiance = sgTint * stellarEmission * supergiantShape.w * sgStructure * limb;
        }
        // M5 Package D main-sequence dwarfs (CPU reference: shadeDwarf in
        // photosphereShading.ts; change both together). A = spot coverage.
        if (stellarKind == 4) {
          diffuseColor.a = 1.0;
          float dwarfSinLat = 0.0;
          #ifdef USE_MAP
            dwarfSinLat = sin((vMapUv.y - 0.5) * 3.14159265);
          #endif
          float dwarfIntensity = 1.0 + dwarfShape.x * (fields.r - 0.5) * 2.0 + dwarfShape.y * (fields.g - 0.5) * 2.0
            + dwarfShape.z * fields.g * 1.6 * (1.0 - mu) * (1.0 - mu) * smoothstep(0.0, 0.15, mu) + dwarfDetail.x * (fields.b - 0.5);
          dwarfIntensity = max(dwarfIntensity, 0.0) * (1.0 - dwarfShape.w * buriedHeat);
          float dwarfSpot = min(1.0, buriedHeat * 1.2);
          vec3 dwarfTint = vec3(1.0, 1.0 - 0.22 * dwarfSpot, 1.0 - 0.38 * dwarfSpot);
          vec3 dwarfLimbLaw = vec3(1.0) - dwarfLimb * (1.0 - mu);
          stellarRadiance = diffuse * dwarfTint * stellarEmission * dwarfDetail.z * dwarfIntensity
            * (1.0 - dwarfDetail.y * (1.0 - dwarfSinLat * dwarfSinLat)) * dwarfLimbLaw;
        }
        stellarRadiance *= 1.0 + stellarActivity * fields.g * fields.g * (0.5 + 0.5 * sin(stellarPhase + fields.b * 6.28));
        // V-class white dwarfs only (zero amplitude elsewhere): two schematic
        // nonradial modes, a dipole and a prograde l=2 wave, on the surface.
        #ifdef USE_MAP
          if (stellarPulse.x > 0.0) {
            float pLat = (vMapUv.y - 0.5) * 3.14159265, pLon = vMapUv.x * 6.2831853;
            stellarRadiance *= 1.0 + stellarPulse.x * (0.6 * sin(pLat) * cos(stellarPulse.y) + 0.4 * cos(pLat) * cos(pLat) * cos(2.0 * pLon - stellarPulse.z));
          }
        #endif
        // M5 Package D: companion starlight REFLECTED by an L/T/Y atmosphere
        // (Lambert, model albedo, local cloud modulation), shaded with the
        // planetary display contract: same per-source irradiance and ACES
        // curve/exposure as a planet. Zero lights -> exactly zero.
        vec3 ultracoolReflected = vec3(0.0);
        if (stellarKind == 1 && ultracoolLightCount > 0) {
          vec3 ultracoolN = normalize(stellarNormal);
          vec3 ultracoolE = vec3(0.0);
          for (int i = 0; i < ULTRACOOL_LIGHT_MAX; i ++) {
            if (i >= ultracoolLightCount) break;
            vec3 towardSource = normalize((viewMatrix * vec4(ultracoolLightDirection[i], 0.0)).xyz);
            ultracoolE += ultracoolLightColor[i] * max(dot(ultracoolN, towardSource), 0.0);
          }
          float ultracoolCloudiness = clamp(ultracoolCloud.z + ultracoolCloud.x * fields.r + ultracoolCloud.y * fields.g, 0.0, 1.0);
          vec3 ultracoolA = ultracoolAlbedo * (1.0 + ultracoolCloud.w * (2.0 * ultracoolCloudiness - 1.0));
          ultracoolReflected = ultracoolACES(ultracoolA * ultracoolE * RECIPROCAL_PI * ultracoolExposure);
        }
        // Shared soft shoulder retains granular contrast without view-specific
        // bloom; reflected light combines as a screen (1-(1-a)(1-b)), so each
        // term alone is reproduced exactly and the sum never exceeds 1.
        outgoingLight = vec3(1.0) - exp(-stellarRadiance) * (vec3(1.0) - ultracoolReflected);
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => STELLAR_PROGRAM_KEY;
  const profile = stellarEffectRecipe(recipe);
  const update = (utcMs: number, warp: number) => {
    const state = stellarActivity(recipe.seed, utcMs, warp, profile.cadence);
    phase.value = state.phase; activity.value = profile.activity * (state.strength * 0.15 + state.pulse);
    if (recipe.variability) {
      const wave = whiteDwarfPulsation(recipe.seed, utcMs, warp);
      pulse.value.set(wave.amplitude, wave.phase1, wave.phase2);
    }
  };
  const updateLights = (set: DisplayLightSet | null, rotation: THREE.Quaternion | null = null) => {
    if (!ultracool) return;
    const lights = set?.lights ?? [];
    const count = Math.min(lights.length, ULTRACOOL_LIGHT_SLOTS);
    for (let i = 0; i < ULTRACOOL_LIGHT_SLOTS; i++) {
      if (i < count) {
        const l = lights[i];
        lightDirection.value[i].set(l.direction.x, l.direction.y, l.direction.z);
        if (rotation) lightDirection.value[i].applyQuaternion(rotation);
        lightColor.value[i].set(l.color[0], l.color[1], l.color[2]);
      } else lightColor.value[i].set(0, 0, 0);
    }
    lightCount.value = count;
  };
  return Object.assign(update, { updateLights });
}

const DWARF_DECLARATIONS = `
uniform vec4 dwarfShape; uniform vec4 dwarfDetail; uniform vec3 dwarfLimb; uniform float brownCloud;`;
/** Three r181 ACESFilmicToneMapping (constants copied exactly; the CPU twin is
 * `acesFilmic` in photosphereShading.ts). Needed because stellar materials
 * are not tone mapped by the renderer. */
const ULTRACOOL_DECLARATIONS = `
#define ULTRACOOL_LIGHT_MAX ${ULTRACOOL_LIGHT_SLOTS}
uniform vec3 ultracoolLightDirection[ULTRACOOL_LIGHT_MAX];
uniform vec3 ultracoolLightColor[ULTRACOOL_LIGHT_MAX];
uniform int ultracoolLightCount;
uniform vec3 ultracoolAlbedo;
uniform vec4 ultracoolCloud;
uniform float ultracoolExposure;
vec3 ultracoolRRT(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 ultracoolACES(vec3 color) {
  const mat3 inputMat = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 outputMat = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  color = inputMat * (color / 0.6);
  color = outputMat * ultracoolRRT(color);
  return clamp(color, 0.0, 1.0);
}`;

export const BLACK_HOLE_MATERIAL_VERSION = 'black-hole-capture-1';
/** Opaque, unlit capture silhouette shared by orrery and inspector. It writes
 * depth, so bodies behind it are hidden and bodies in front cover it. A hole
 * WITHOUT recorded mass has no lens model; its faint cool rim marks a
 * selection proxy, not emission, and is never shown when the lens is known. */
function configureBlackHoleMaterial(material: THREE.MeshBasicMaterial | THREE.MeshStandardMaterial, recipe: StellarRecipe): StellarMaterialUpdate {
  material.color.setHex(0x000000);
  if (material instanceof THREE.MeshStandardMaterial) { material.emissive.setHex(0x000000); material.emissiveIntensity = 0; }
  material.toneMapped = false;
  material.transparent = false;
  material.depthTest = true;
  material.depthWrite = true;
  const proxy = recipe.lens?.lensing ? 0 : 1;
  material.onBeforeCompile = shader => {
    shader.uniforms.blackHoleProxy = { value: proxy };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 captureNormal; varying vec3 captureView;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ncaptureNormal = normalize(normalMatrix * normal); captureView = -(modelViewMatrix * vec4(position, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 captureNormal; varying vec3 captureView; uniform float blackHoleProxy;')
      .replace('#include <opaque_fragment>', `
        float captureMu = clamp(dot(normalize(captureNormal), normalize(captureView)), 0.0, 1.0);
        diffuseColor.a = 1.0;
        outgoingLight = blackHoleProxy * vec3(0.11, 0.13, 0.17) * pow(1.0 - captureMu, 3.0);
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => BLACK_HOLE_MATERIAL_VERSION;
  return Object.assign((_utcMs: number, _warp: number) => {}, { updateLights: () => {} });
}

export { createStellarEffects } from './stellarEffects.ts';
