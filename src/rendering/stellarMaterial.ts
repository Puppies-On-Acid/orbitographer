import * as THREE from 'three';
import { blackbodyChromaticity } from '../domain/stellarColor.ts';
import { ultracoolCloudEmission, CLOUD_EMISSION_GAIN } from '../domain/ultracoolAtmosphere.ts';
import { STELLAR_MATERIAL_VERSION, STELLAR_PROFILES, WHITE_DWARF_FAMILIES, WOLF_RAYET_FAMILIES } from '../domain/materialCatalog.ts';
import { LIMB_DARKENING_VERSION, quadraticLimb, recordedLogG, type QuadraticLimb } from '../domain/limbDarkening.ts';
import { planckSlope } from '../domain/starspots.ts';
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
import { StellarActivityRuntime } from '../domain/stellarActivityRuntime.ts';
import type { ActivityDisplayInputs } from '../domain/stellarActivityRuntime.ts';
import { ultracoolGasSpec } from '../domain/ultracoolGas.ts';
import { GAS_MAP_HEIGHT, GAS_MAP_WIDTH } from '../domain/gasAppearance.ts';
import { gasTextureKey, releaseGasBake, requestGasBake, retainGasBake } from './gasTextureCache.ts';
import { ACTIVITY_DECLARATIONS, ACTIVITY_FRAGMENT, ACTIVITY_SHADER_VERSION, activityDefines } from './stellarActivityShader.ts';
import type { ActivityVariant } from './stellarActivityShader.ts';
import type { StellarRegime } from '../domain/stellarActivityProfile.ts';

/** Shader regime variant of the living-photosphere family for a physical regime. */
export function activityVariant(regime: StellarRegime, family?: string): ActivityVariant {
  // Item 3: hot radiative regimes (O/B/A dwarfs, AeBe, A/B supergiants, Wolf-Rayet photospheres) get
  // the soft diffuse field; F supergiants join the evolved cool convection.
  return regime === 'convective' ? 'convective' : regime === 'radiative' || regime === 'wind' ? 'radiative'
    : regime === 'evolved-hot' ? (family === 'F_WhiteSuperGiant' ? 'evolved' : 'radiative')
    : regime === 'evolved-cool' ? 'evolved'
    : regime === 'degenerate' ? 'degenerate' : regime === 'ultracool' ? 'ultracool' : regime === 'neutron' ? 'neutron' : 'none';
}
/** Display inputs shared by every star in a view (written by the owning viewer each frame). */
export interface StellarDisplayState { enhanced: boolean; transients: boolean }
export const DEFAULT_STELLAR_DISPLAY: StellarDisplayState = Object.freeze({ enhanced: false, transients: true });
/** Whether the family's existing illustrative toggle allows its conditional variability. */
export function variabilityAllowed(recipe: StellarRecipe, gate: string): boolean {
  return gate === 'photosphere' || (gate === 'compact' ? recipe.variability || recipe.environment || recipe.pulsarBeam : recipe.environment);
}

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
  // Fourth pass B4: maximum anisotropic filtering (grazing angles near the limb).
  texture.anisotropy = maxAnisotropy;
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
  // Third pass B3: brighter (1.4 -> 1.85) so the K giant reads as a light source, not matte clay.
  // Fourth pass A1: with the saturation boost reverted (plain blackbody apricot), 1.85 -> 2.4 keeps the
  // disc centre a light source (~0.76 linear in red, like the dwarfs' ~0.8): exposure, not saturation.
  K_OrangeGiant: { shape: [0.35, 2.6, 1.8, 2.4], limbTint: [1.0, 0.9, 0.8] },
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
// Third pass D1: T/Y own glow very muted, night sides near black (was T 0.55, Y 0.62).
export const BROWN_BACKGROUND_SCALE = Object.freeze({ L: 0.65, T: 0.3, Y: 0.3 });

/** Per-frame stellar update; `updateLights` (L/T/Y only, no-op otherwise)
 * writes the companion starlight of `ultracoolLighting` in the VIEW'S world
 * frame (`rotation` converts physical-frame directions, as for planets). */
export type StellarMaterialUpdate = ((utcMs: number, warp: number, display?: StellarDisplayState) => void) & {
  updateLights: (set: DisplayLightSet | null, rotation?: THREE.Quaternion | null) => void;
  /** Activity runtime (null for black holes and stars without a living photosphere). */
  activity: StellarActivityRuntime | null;
};

/** GPU slots for companion starlight on an ultracool dwarf (same budget and
 * CPU merge rule as planets: `displayLightSet`). */
export const ULTRACOOL_LIGHT_SLOTS = PHYSICAL_LIGHT_SHADER_SOURCES;
/** Third pass C4: families whose baked network channel read as a pale oval "bubble" overlay. */
const NO_NETWORK_FAMILIES: ReadonlySet<StellarFamily> = new Set(['K_OrangeGiant', 'MS', 'S'] as StellarFamily[]);

/** Third pass A5: cubic B-spline read of one mip level (4 bilinear taps; Sigg & Hadwiger 2005).
 * Smooth (C2) magnification of a coarse level, with no texel squares. */
/**
 * Fourth pass B2/B3 (owner review 2026-12-15): limb geometry per PIXEL from the true sphere.
 * The view direction, normal and mu come from intersecting the pixel's ray with the sphere
 * (view-space centre + radius from the vertex stage), not from mesh normals interpolated across
 * the 40x24 facets (angular panels inside the limb). At the silhouette, MSAA shades a partially
 * covered pixel once, at its centre, which can lie OUTSIDE the true circle: the interpolated normal
 * was extrapolated there and gave the darkest extreme-limb value, a serrated dark fringe between the
 * disc and its glow. Here the impact parameter is clamped to the middle of the pixel's covered part
 * (half a pixel footprint inside the limb), so an edge pixel takes the mean limb value of what it
 * covers and MSAA blends it smoothly with the glow.
 */
export const STELLAR_TRUE_SPHERE = `
        vec3 stellarRayD = isOrthographic ? vec3(0.0, 0.0, -1.0) : normalize(-stellarView);
        vec3 stellarRayO = isOrthographic ? vec3(-stellarView.xy, 0.0) : vec3(0.0);
        vec3 stellarOc = stellarSphere.xyz - stellarRayO;
        float stellarTca = dot(stellarOc, stellarRayD);
        float stellarImpact = length(stellarOc - stellarTca * stellarRayD) / max(stellarSphere.w, 1e-9);
        float stellarFootprint = min(fwidth(stellarImpact), 0.5);
        float stellarImpactEff = min(stellarImpact, 1.0 - 0.5 * stellarFootprint);
        float stellarMuTrue = sqrt(max(0.0, 1.0 - stellarImpactEff * stellarImpactEff));
        vec3 stellarN = normalize(stellarRayO + stellarRayD * (stellarTca - stellarSphere.w * stellarMuTrue) - stellarSphere.xyz);`;

const BICUBIC_LOD = `
#ifdef USE_MAP
vec4 stellarBicubicLod(sampler2D tex, vec2 uv, float lod) {
  vec2 size = vec2(textureSize(tex, int(lod)));
  vec2 st = uv * size - 0.5, i = floor(st), f = st - i;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  vec2 w3 = f * f * f / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (i - 0.5 + w1 / g0) / size, h1 = (i + 1.5 + w3 / g1) / size;
  return g0.y * (g0.x * textureLod(tex, vec2(h0.x, h0.y), lod) + g1.x * textureLod(tex, vec2(h1.x, h0.y), lod))
       + g1.y * (g0.x * textureLod(tex, vec2(h0.x, h1.y), lod) + g1.x * textureLod(tex, vec2(h1.x, h1.y), lod));
}
#endif
`;
export const STELLAR_PROGRAM_KEY = STELLAR_MATERIAL_VERSION + ':emission:' + DWARF_SHADING_VERSION + ':' + ULTRACOOL_ILLUMINATION_VERSION + ':' + LIMB_DARKENING_VERSION + ':true-sphere-1:wr-edge-2:uc-clouds-3:ns-disc-2';

/**
 * Third pass B1: quadratic limb-darkening coefficients for a photosphere (recorded temperature; log g
 * from recorded mass and radius, else 4.5 for dwarfs and young stars and 2.0 for giants). Null keeps a
 * family's own limb treatment: white dwarfs (Eddington-Barbier proxy, item 17), brown dwarfs and
 * ultracool atmospheres, neutron stars (light bending), black holes and Wolf-Rayet winds (no
 * photospheric limb), or a missing temperature.
 */
export function stellarLimbCoefficients(recipe: StellarRecipe, dwarf: { limbA: readonly [number, number, number]; limbB: readonly [number, number, number] } | null): QuadraticLimb | null {
  if (dwarf) return { a: dwarf.limbA, b: dwarf.limbB };
  const T = recipe.facts.temperatureK;
  if (T === null || recipe.brownDwarf || recipe.blackHole || recipe.family === 'N'
    || WHITE_DWARF_FAMILIES.includes(recipe.family) || WOLF_RAYET_FAMILIES.includes(recipe.family)) return null;
  const giant = ['K_OrangeGiant', 'M_RedGiant', 'M_RedSuperGiant', 'A_BlueWhiteSuperGiant', 'B_BlueWhiteSuperGiant', 'F_WhiteSuperGiant',
    'C', 'CN', 'CJ', 'CH', 'CHd', 'CS', 'MS', 'S'].includes(recipe.family);
  return quadraticLimb(T, recordedLogG(recipe.facts.massSolar, recipe.facts.radiusMetres) ?? (giant ? 2.0 : 4.5));
}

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
  // Living photosphere (one program per regime variant; state shared by every view).
  const runtime = new StellarActivityRuntime(recipe.family, recipe.facts, recipe.identity ?? null, recipe.binary ?? false);
  const variant = activityVariant(runtime.profile.regime, recipe.family);
  // Ultracool cloud structure baked by the gas map pipeline (shared
  // worker, cache and residency), sampled with zonal advection; placeholder until the bake arrives.
  const ultracoolMap = { value: null as THREE.Texture | null }, ultracoolMapReady = { value: 0 };
  // Sixth pass A1: polar-cap onset latitude (radians) of the cloud map; the zonal advection fades out there.
  const ultracoolPolar = { value: Math.PI / 2 };
  if (variant === 'ultracool' && runtime.atmosphere && recipe.identity) {
    const [address, bodyText] = recipe.identity.split(':');
    const spec = ultracoolGasSpec(runtime.atmosphere, address, Number(bodyText));
    if (spec) {
      if (spec.polarOnsetDeg !== null) ultracoolPolar.value = spec.polarOnsetDeg * Math.PI / 180;
      const texture = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, THREE.RGBAFormat);
      texture.colorSpace = THREE.NoColorSpace; texture.wrapS = THREE.RepeatWrapping; texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.magFilter = THREE.LinearFilter; texture.minFilter = THREE.LinearMipmapLinearFilter; texture.generateMipmaps = true; texture.needsUpdate = true;
      ultracoolMap.value = texture;
      const key = gasTextureKey({ bake: spec });
      let retained = false, disposed = false;
      void requestGasBake({ bake: spec }).then(bake => {
        if (disposed) return;
        texture.dispose(); // release the 1x1 (immutable) allocation before changing dimensions
        texture.image = { data: bake.pixels, width: GAS_MAP_WIDTH, height: GAS_MAP_HEIGHT } as unknown as typeof texture.image;
        texture.needsUpdate = true; retainGasBake(key, bake); retained = true; ultracoolMapReady.value = 1;
      }).catch(() => { /* keep the procedural fallback (the activity cloud windows) */ });
      material.addEventListener('dispose', () => { disposed = true; texture.dispose(); if (retained) releaseGasBake(key); });
    }
  }
  const allowVariability = variabilityAllowed(recipe, runtime.variability.gate);
  const act = variant === 'none' ? null : {
    actSeed: { value: runtime.seed }, actBlock: { value: 0 }, actClock: { value: runtime.clock }, actRetention: { value: runtime.retention },
    actMode: { value: runtime.mode }, actShape: { value: runtime.shape }, actStencil: { value: 1 },
    actRegions: { value: runtime.regions }, actRegionCount: { value: 0 }, actModes: { value: runtime.modes }, actModeCount: { value: 0 },
    actPatches: { value: runtime.patches }, actPatchContrast: { value: runtime.patchContrast }, actPatchCount: { value: runtime.patchCount },
    actBands: { value: runtime.bands }, actBandClock: { value: runtime.bandClock }, actOcclusion: runtime.occultation,
    actNeutron: { value: runtime.neutronParams }, actNeutronSpin: { value: runtime.neutronSpin }, actSpots: { value: runtime.spots }, actFamilyTint: { value: runtime.tint }, actSpotStyle: { value: runtime.spotStyle }, actSpotRatio: { value: runtime.spotRatio }
  };
  // Three passes `material.defines` to every built-in material's program (the key differs per variant).
  const withDefines = material as THREE.Material & { defines?: Record<string, string> };
  withDefines.defines = { ...(withDefines.defines ?? {}), ...activityDefines(variant),
    // Item 16: Wolf-Rayet pseudo-photospheres fade toward the limb into their own wind (no hard sphere).
    ...(WOLF_RAYET_FAMILIES.includes(recipe.family) ? { STELLAR_WIND_EDGE: '1' } : {}) };
  material.onBeforeCompile = shader => {
    if (act) {
      Object.assign(shader.uniforms, act);
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 actLocal;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nactLocal = normal;' + (variant === 'neutron'
          ? '\nactViewLocal = normalize(transpose(mat3(modelViewMatrix)) * (-(modelViewMatrix * vec4(position, 1.0)).xyz));' : ''));
      if (variant === 'neutron') shader.vertexShader = shader.vertexShader.replace('varying vec3 actLocal;', 'varying vec3 actLocal; varying vec3 actViewLocal;');
    }
    // Background scales stay fixed. Only mask-driven core/scattered heat
    // changes; enhanced exposure skips this lighting path entirely.
    // Third pass D1 (owner decision): no ember strands / pockets on brown dwarfs (y = z = 0); the multilayer
    // cloud map and the reflected companion light carry the look.
    shader.uniforms.brownHeat = { value: new THREE.Vector3(...(recipe.enhanced || !recipe.brownDwarf ? [1, 0, 0] as const
      : recipe.family === 'L' ? [BROWN_BACKGROUND_SCALE.L, 0, 0] as const
      : recipe.family === 'T' ? [BROWN_BACKGROUND_SCALE.T, 0, 0] as const : [BROWN_BACKGROUND_SCALE.Y, 0, 0] as const)) };
    // Angular UV footprint and positive mip bias soften only the existing
    // heat mask; they never blur/repaint the cloud material or create a map.
    shader.uniforms.brownScatter = { value: new THREE.Vector3(...(recipe.family === 'L' ? [0.012, 0.024, 2] as const
      : recipe.family === 'T' ? [0.008, 0.016, 1.5] as const : [0, 0, 4] as const)) };
    shader.uniforms.brownEmber = { value: new THREE.Vector3(...(recipe.family === 'L' ? [1, 0.10, 0.018] as const
      : recipe.family === 'T' ? [0.9, 0.065, 0.018] as const : [0.6, 0.015, 0.025] as const)) };
    // Sixth pass A2: cloud thickness drives EMITTED brightness and colour (thick: dim, dull rust-brown
    // tops at ~0.85 T; gaps: brighter, warmer deeper layers at ~1.35 T), by recorded temperature; Y none.
    const cloudEmission = recipe.brownDwarf ? ultracoolCloudEmission(recipe.facts.temperatureK) : ultracoolCloudEmission(null);
    const unitLuminance = (c: readonly number[]) => { const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; return c.map(x => x / Math.max(l, 1e-6)); };
    const deepRgb = cloudEmission.strength > 0 ? unitLuminance(blackbodyChromaticity(cloudEmission.deepK)) : [0, 0, 0];
    // "Dull": the cool tops' blackbody colour mixed 35 % toward a greyed rust-brown.
    const topBlackbody = cloudEmission.strength > 0 ? blackbodyChromaticity(cloudEmission.topK) : [0, 0, 0];
    const topRgb = cloudEmission.strength > 0 ? unitLuminance(topBlackbody.map((c, i) => c + ([1, 0.42, 0.22][i] - c) * 0.35)) : [0, 0, 0];
    const cloudGain = cloudEmission.strength * (recipe.enhanced ? CLOUD_EMISSION_GAIN.enhanced : CLOUD_EMISSION_GAIN.natural);
    shader.uniforms.brownDeepGlow = { value: new THREE.Vector4(deepRgb[0], deepRgb[1], deepRgb[2], cloudGain) };
    shader.uniforms.brownTopColor = { value: new THREE.Vector3(topRgb[0], topRgb[1], topRgb[2]) };
    shader.uniforms.brownCloudEmission = { value: new THREE.Vector2(cloudEmission.strength, cloudEmission.gapLow) };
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
    // Third pass B1: published quadratic limb darkening for every photosphere it describes.
    const ld = stellarLimbCoefficients(recipe, dwarf);
    shader.uniforms.stellarLdA = { value: new THREE.Vector3(...(ld?.a ?? [0, 0, 0])) };
    shader.uniforms.stellarLdB = { value: new THREE.Vector3(...(ld?.b ?? [0, 0, 0])) };
    shader.uniforms.stellarLdOn = { value: ld ? 1 : 0 };
    // Third pass C4: no baked network overlay on cool giants and S-type stars (the soft cells remain).
    shader.uniforms.stellarNetwork = { value: NO_NETWORK_FAMILIES.has(recipe.family) ? 0 : 1 };
    // Third pass A5: per-band Planck temperature slope (normalised to V) so surface brightness
    // variation reads as temperature: dim lanes/patches warmer, bright cells bluer, never grey.
    shader.uniforms.stellarTempSlope = { value: new THREE.Vector3(...planckSlope(recipe.facts.temperatureK)) };
    shader.uniforms.ultracoolLightDirection = lightDirection;
    shader.uniforms.ultracoolLightColor = lightColor;
    shader.uniforms.ultracoolLightCount = lightCount;
    shader.uniforms.ultracoolAlbedo = { value: new THREE.Vector3(...(reflectance?.albedo ?? [0, 0, 0])) };
    shader.uniforms.ultracoolMap = ultracoolMap; shader.uniforms.ultracoolMapReady = ultracoolMapReady;
    shader.uniforms.ultracoolPolar = ultracoolPolar;
    const cloudAlbedo = ultracool ? ULTRACOOL_CLOUD_ALBEDO[ultracool] : [0, 0, 0, 0] as const;
    shader.uniforms.ultracoolCloud = { value: new THREE.Vector4(cloudAlbedo[0], cloudAlbedo[1], cloudAlbedo[2], cloudAlbedo[3] * cloudContrast) };
    shader.uniforms.brownCloud = { value: cloudContrast };
    shader.uniforms.ultracoolExposure = { value: LIGHTING_DISPLAY.toneMappingExposure };
    // Fourth pass B2/B3: the vertex stage also passes the sphere's view-space centre and radius, so
    // the fragment stage intersects each pixel's ray with the TRUE sphere (see STELLAR_TRUE_SPHERE).
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 stellarNormal; varying vec3 stellarView; varying vec4 stellarSphere;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nstellarNormal = normalize(normalMatrix * normal); stellarView = -(modelViewMatrix * vec4(position, 1.0)).xyz;'
        + '\nvec3 stellarCentreView = (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz; stellarSphere = vec4(stellarCentreView, length(-stellarView - stellarCentreView));');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\n' + BICUBIC_LOD + 'varying vec3 stellarNormal; varying vec3 stellarView; varying vec4 stellarSphere; uniform float stellarEmission; uniform float stellarLimb; uniform float stellarContrast; uniform float stellarActivity; uniform float stellarPhase; uniform int stellarKind; uniform vec3 brownHeat; uniform vec3 brownScatter; uniform vec3 brownEmber; uniform vec4 brownDeepGlow; uniform vec3 brownTopColor; uniform vec2 brownCloudEmission; uniform vec4 supergiantShape; uniform vec3 supergiantLimbTint; uniform vec3 stellarPulse;' + DWARF_DECLARATIONS + ULTRACOOL_DECLARATIONS)
      .replace('#include <opaque_fragment>', `
        ${STELLAR_TRUE_SPHERE}
        float mu = stellarMuTrue;
        // Fourth pass C1: display-space convection modulation (set by the live surface; 1 elsewhere).
        vec3 actDisplayGain = vec3(1.0);
        vec3 fields = vec3(0.7, 0.2, 0.5);
        float buriedHeat = 0.0;
        #ifdef USE_MAP
          vec4 packedFields = texture2D(map, vMapUv);
          fields = packedFields.rgb;
          #ifdef ACT_LOWPASS_BAKE
            // Issue #105 item 3: stars with a live surface keep only the LOW-FREQUENCY part of the baked
            // cell/detail channels (one convection system; no baked "cracked-plate" mosaic).
            // Third pass A5: read that low-frequency level with a 4-tap cubic B-spline instead of
            // bilinear magnification (64x32 texels over a mid-zoom disc made soft squares).
            fields.rb = stellarBicubicLod(map, vMapUv, 5.0).rb;
            // Third pass A4: at the poles the 64x32 level's texels converge, so its longitude
            // variation fanned out into streaks from one point. Fade the baked field to neutral there;
            // the procedural 3D layers (activity overlay) carry the polar structure.
            // Only the true polar cap (latitude > ~70 deg): a wider fade blanked the whole visible disc
            // whenever a pole faced the camera (Phase 2 diagnostic).
            float lowpassPole = smoothstep(0.88, 0.99, abs(sin((vMapUv.y - 0.5) * 3.14159265)));
            fields = mix(fields, vec3(0.5), lowpassPole);
          #endif
          buriedHeat = packedFields.a;
        #endif
        float cell = fields.r;
        #ifdef STELLAR_WIND_EDGE
          // Third pass F2: a Wolf-Rayet star's visible "surface" lies in its opaque wind: no photospheric
          // texture (the baked cells and network are neutralised).
          cell = 0.62; fields.g = 0.3;
        #endif
        float structure = mix(0.64, smoothstep(0.38, 0.91, cell), 0.45 + stellarContrast);
        float limb = 1.0 - stellarLimb * 0.7 * (1.0 - mu);
        // Third pass B1 (CPU: limbIntensity in domain/limbDarkening.ts): published per-band quadratic
        // law where it applies (stellarLdOn); white dwarfs, brown dwarfs, neutron stars and
        // Wolf-Rayet winds keep their own treatments (the former linear 'limb').
        float ldX = 1.0 - mu;
        vec3 ldLaw = stellarLdOn > 0.5 ? max(vec3(0.0), vec3(1.0) - stellarLdA * ldX - stellarLdB * ldX * ldX) : vec3(limb);
        // Third pass C4: on K giants and S/MS stars (stellarNetwork = 0) the baked network channel is a
        // SOFT, WARM brightening of the same hue (blurred, no white mix): the large soft cells stay,
        // the pale whitened "bubble" ovals go. Elsewhere (incl. the owner's reference red giant) unchanged.
        #ifdef USE_MAP
          if (stellarNetwork < 0.5) fields.g = mix(stellarBicubicLod(map, vMapUv, 3.0).g, 0.5, smoothstep(0.85, 0.98, abs(sin((vMapUv.y - 0.5) * 3.14159265))));
        #endif
        vec3 tint = mix(diffuse, vec3(1.0), fields.g * pow(cell, 3.0) * 0.22 * stellarNetwork);
        vec3 stellarRadiance = tint * stellarEmission * (0.55 + structure * 2.4 + fields.g * 0.32) * ldLaw;
        vec3 ultracoolTint = vec3(1.0);
        #if defined(ACT_BANDS) && defined(USE_MAP)
          if (stellarKind == 1 && ultracoolMapReady > 0.5) {
            // Issue #105 item 9: the #102-pipeline cloud map, advected by differential zonal flow on
            // simulation time (bounded two-phase crossfade; no per-frame bakes). Inverted deck logic:
            // thick high clouds are cooler and dimmer; gaps show deeper, hotter, brighter layers.
            float ucLat = (vMapUv.y - 0.5) * 3.14159265;
            // Sixth pass A1: no zonal shear inside the polar cap (sheared polar rings drew spiral seams and,
            // through the two-phase crossfade, doubled "scrambled" patches); it fades out above the onset.
            float ucJets = cos(ucLat * actBands.x) * (1.0 - smoothstep(ultracoolPolar - 0.3, ultracoolPolar, abs(ucLat)));
            float ucA = actBandClock.x, ucB = fract(ucA + 0.5);
            // Sixth pass A1: mip level from the PHYSICAL footprint (the longitude derivative x cos latitude).
            // Plain trilinear filtering of the equirectangular map picked ever coarser mips toward the pole,
            // smearing the polar weather into a radial pinch. The baked field is seamless on the sphere.
            vec2 ucFoot = vec2(max(cos(ucLat), 0.01), 1.0);
            vec2 ucDx = dFdx(vMapUv) * ucFoot, ucDy = dFdy(vMapUv) * ucFoot;
            vec4 uc = mix(textureGrad(ultracoolMap, vec2(vMapUv.x - actBandClock.y * ucJets * ucA, vMapUv.y), ucDx, ucDy),
              textureGrad(ultracoolMap, vec2(vMapUv.x - actBandClock.y * ucJets * ucB, vMapUv.y), ucDx, ucDy), abs(ucA - 0.5) * 2.0);
            float ucThick = smoothstep(0.12, 0.7, dot(uc.rgb, vec3(0.2126, 0.7152, 0.0722)));
            // Enhanced: IR-inspired contrast on the SAME cloud state (labelled illustrative).
            // Sixth pass A1: soft limits (a hard clamp drew flat plateaus with edges).
            ucThick = smoothstep(0.0, 1.0, 0.5 + (ucThick - 0.5) * (actMode.x > 0.8 ? 1.8 : 1.0));
            // Fifth pass C1/C3: fields.r too: the Y cloudiness reads fields.r (ULTRACOOL_CLOUD_ALBEDO.Y), which
            // still came from the old baked brown-dwarf map's Voronoi cells (its cell network), not the clouds.
            cell = 1.0 - ucThick; fields.g = 1.0 - ucThick; fields.r = 1.0 - ucThick;
            // Chemistry/cloud-led albedo hue for the reflected companion light (methane/water bluer,
            // clouds greyer), normalised so it changes colour, not the albedo level.
            // Third pass D2: luminance-normalised and applied weakly below; the model albedo already
            // carries the chemistry colour (the map hue on top doubled it: a saturated flat blue Y).
            ultracoolTint = uc.rgb / max(dot(uc.rgb, vec3(0.2126, 0.7152, 0.0722)), 1e-3);
          }
        #endif
        if (stellarKind == 1) {
          // A is heat data, never physical transparency or a measured map.
          diffuseColor.a = 1.0;
          // M5 Package D: late-T clearing flattens visible cloud structure
          // (brownCloud = 1 reproduces the authored L/Y/early-T map exactly).
          float brownCell = mix(0.5, cell, brownCloud), brownDeck = mix(0.4, fields.g, brownCloud);
          stellarRadiance = mix(diffuse * vec3(0.62, 0.45, 0.36), diffuse, brownDeck) * stellarEmission * brownHeat.x * (0.3 + brownCell * brownCell * 2.1 + fields.b * 0.12) * limb;
          // Sixth pass A2 (owner decision 2026-12-16): EMISSION follows cloud thickness, continuously with
          // temperature (brownCloudEmission.x: L full, late T faint, Y zero, where the former path stays).
          // Thin cloud and gaps (brownCell high) are brighter and warmer (deeper, hotter layers), thick cloud
          // dimmer and a duller rust-brown; soft gap weights only, so never veins or cracks. The level is
          // normalised so the disc average stays near the display emission (local contrast, not a boost).
          if (brownCloudEmission.x > 0.0 && ultracoolMapReady > 0.5) {
            // Emitted level rises exponentially with cloud thinness (deeper layers are hotter: no plateau at
            // either end, so thick regions keep their structure), normalised to 1 at the class's typical deck
            // (brownCloudEmission.y); the colour follows the thinness from the dull tops to the deep layers.
            float ucGap = smoothstep(brownCloudEmission.y - 0.25, brownCloudEmission.y + 0.25, brownCell);
            vec3 ucChroma = mix(brownTopColor, brownDeepGlow.rgb, ucGap);
            // Saturating (tanh) rather than unbounded: the clearest T windows were driven onto the display
            // shoulder (a flat orange plateau).
            float ucLevel = exp(brownDeepGlow.w * 0.28 * tanh((brownCell - brownCloudEmission.y) / 0.28));
            vec3 ucEmitted = ucChroma * dot(diffuse, vec3(0.2126, 0.7152, 0.0722)) * 0.9 * ucLevel * stellarEmission * brownHeat.x * limb;
            stellarRadiance = mix(stellarRadiance, ucEmitted, smoothstep(0.0, 0.12, brownCloudEmission.x));
          }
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
        // Issue #105 third pass G1: the surface is the brightest element (its glow is dimmer, ~0.4),
        // blue-white just below the shoulder's saturation so hotspots read as brighter, whiter patches.
        // Light bending shows more than a hemisphere: no limb darkening, bright to the edge.
        // Fifth pass F1: the glare is the strong, tight bloom (stellarGlow NEUTRON_GLARE_AMPLITUDE); the disc
        // itself sits lower on the shoulder (x0.75) so hotspots read as whiter patches (a x3 overexposure
        // washed them out; at x1 a quiescent star's 5-15 % caps were invisible).
        // Sixth pass C2: x0.6 (was 0.75), a little lower on the shoulder, so the (display-contrast) hot caps read as brighter, whiter patches
        // that visibly turn with the recorded spin; the tight glare carries the overexposed look (C1).
        if (stellarKind == 2) stellarRadiance = vec3(2.2, 2.45, 3.0) * 0.6 * (0.94 + 0.06 * mu);
        // Hot/intermediate supergiants: a gentle linear response to the baked
        // field (no granular smoothstep), structure washing out toward the
        // limb through the extended atmosphere, and a slight scattering tint
        // there. Display radiance only; no calibrated luminosity is implied.
        if (stellarKind == 3) {
          float sgPath = pow(1.0 - mu, supergiantShape.y);
          float sgStructure = mix(1.0 + (cell - 0.62) * supergiantShape.z, 1.0, sgPath * supergiantShape.x);
          vec3 sgTint = mix(diffuse, diffuse * supergiantLimbTint, sgPath);
          sgTint = mix(sgTint, vec3(1.0), fields.g * 0.12 * stellarNetwork);
          sgTint *= 1.0 + 0.3 * fields.g * (1.0 - stellarNetwork);
          stellarRadiance = sgTint * stellarEmission * supergiantShape.w * sgStructure * ldLaw;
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
          stellarRadiance = diffuse * dwarfTint * stellarEmission * dwarfDetail.z * dwarfIntensity
            * (1.0 - dwarfDetail.y * (1.0 - dwarfSinLat * dwarfSinLat)) * ldLaw
            * pow(vec3(max(dwarfIntensity, 1e-3)), stellarTempSlope - 1.0);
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
          vec3 ultracoolN = stellarN;
          vec3 ultracoolE = vec3(0.0);
          for (int i = 0; i < ULTRACOOL_LIGHT_MAX; i ++) {
            if (i >= ultracoolLightCount) break;
            vec3 towardSource = normalize((viewMatrix * vec4(ultracoolLightDirection[i], 0.0)).xyz);
            ultracoolE += ultracoolLightColor[i] * max(dot(ultracoolN, towardSource), 0.0);
          }
          // Sixth pass A1: a SOFT clamp (zero slope at 0 and 1): the Y's x2.9 deck gain with a hard clamp drew
          // flat plateaus with hard edges ("scrambled" patches at the pole).
          float ultracoolCloudiness = smoothstep(0.0, 1.0, ultracoolCloud.z + ultracoolCloud.x * fields.r + ultracoolCloud.y * fields.g);
          vec3 ultracoolA = ultracoolAlbedo * (1.0 + ultracoolCloud.w * (2.0 * ultracoolCloudiness - 1.0)) * mix(vec3(1.0), ultracoolTint, 0.25);
          ultracoolReflected = ultracoolACES(ultracoolA * ultracoolE * RECIPROCAL_PI * ultracoolExposure);
        }
        // Shared soft shoulder retains granular contrast without view-specific
        // bloom; reflected light combines as a screen (1-(1-a)(1-b)), so each
        // term alone is reproduced exactly and the sum never exceeds 1.
        // Issue #105 item 8 (CPU mirror: stellarShoulder): hue-preserving shoulder, so the recorded-
        // temperature chromaticity survives (the max channel follows 1 - exp(-m), the others keep ratio).
        vec3 stellarSr = max(stellarRadiance, vec3(0.0));
        float stellarM = max(max(stellarSr.r, stellarSr.g), stellarSr.b);
        vec3 stellarEmitted = stellarM > 1e-6 ? stellarSr * ((1.0 - exp(-stellarM)) / stellarM) : stellarSr;
        float stellarWhite = stellarM > 1e-6 ? min(min(stellarSr.r, stellarSr.g), stellarSr.b) / stellarM : 0.0;
        stellarEmitted = mix(stellarEmitted, vec3(1.0) - exp(-stellarSr), stellarWhite * stellarWhite);
        stellarEmitted = min(stellarEmitted * actDisplayGain, vec3(1.0));
        outgoingLight = vec3(1.0) - (vec3(1.0) - stellarEmitted) * (vec3(1.0) - ultracoolReflected);
        #include <opaque_fragment>`);
    if (act) {
      // The living photosphere replaces the former warp-dependent surface flicker
      // (the M5 term above stays at zero for these stars) and the M5 white-dwarf two-mode wave.
      shader.fragmentShader = shader.fragmentShader
        .replace('uniform vec3 stellarPulse;', 'uniform vec3 stellarPulse;' + ACTIVITY_DECLARATIONS)
        .replace('        // V-class white dwarfs only (zero amplitude elsewhere)', ACTIVITY_FRAGMENT
          + '\n        #ifdef STELLAR_WIND_EDGE\n          // Fourth pass D4 / fifth pass B3: the core fades gently toward the edge (to 80 %; the fourth pass\n          // used 45 %, and the glow plus the wind just outside it then read brighter than the disc: a\n          // traceable rim). The glow is scaled to stay below this edge (GLOW_WOLF_RAYET_LEVEL).\n          stellarRadiance *= mix(0.8, 1.0, smoothstep(0.0, 1.0, mu));\n        #endif'
          + '\n        // V-class white dwarfs only (zero amplitude elsewhere)');
      if (isDwarfFamily(recipe.family) && runtime.profile.regime === 'convective')
        // Dynamic active regions replace the baked static spot channel on convective dwarfs.
        shader.fragmentShader = shader.fragmentShader
          .replace('dwarfIntensity = max(dwarfIntensity, 0.0) * (1.0 - dwarfShape.w * buriedHeat);', 'dwarfIntensity = max(dwarfIntensity, 0.0);')
          .replace('float dwarfSpot = min(1.0, buriedHeat * 1.2);', 'float dwarfSpot = 0.0;')
          // Fourth pass C1: the live multi-scale field is the ONE convection system; the baked map's
          // magnified low-pass cells, network and detail no longer add their own blotches.
          .replace('float dwarfIntensity = 1.0 + dwarfShape.x * (fields.r - 0.5) * 2.0 + dwarfShape.y * (fields.g - 0.5) * 2.0\n            + dwarfShape.z * fields.g * 1.6 * (1.0 - mu) * (1.0 - mu) * smoothstep(0.0, 0.15, mu) + dwarfDetail.x * (fields.b - 0.5);',
            'float dwarfIntensity = 1.0;');
    }
  };
  material.customProgramCacheKey = () => act ? STELLAR_PROGRAM_KEY + ':' + ACTIVITY_SHADER_VERSION + ':' + variant
    + (isDwarfFamily(recipe.family) && variant === 'convective' ? ':dyn-spots' : '') : STELLAR_PROGRAM_KEY;
  const profile = stellarEffectRecipe(recipe);
  const displayInputs: ActivityDisplayInputs = { warp: 0, enhanced: false, transients: true, variabilityAllowed: allowVariability };
  const update = (utcMs: number, warp: number, display: StellarDisplayState = DEFAULT_STELLAR_DISPLAY) => {
    if (act) {
      displayInputs.warp = warp; displayInputs.enhanced = display.enhanced; displayInputs.transients = display.transients;
      if (runtime.update(utcMs, displayInputs)) {
        act.actBlock.value = runtime.block; act.actRegionCount.value = runtime.regionCount; act.actModeCount.value = runtime.modeCount;
      }
      return;
    }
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
  return Object.assign(update, { updateLights, activity: act ? runtime : null });
}

const DWARF_DECLARATIONS = `
uniform vec4 dwarfShape; uniform vec4 dwarfDetail; uniform float stellarNetwork; uniform vec3 stellarTempSlope; uniform vec3 stellarLdA; uniform vec3 stellarLdB; uniform float stellarLdOn; uniform float brownCloud;`;
/** Three r181 ACESFilmicToneMapping (constants copied exactly; the CPU twin is
 * `acesFilmic` in photosphereShading.ts). Needed because stellar materials
 * are not tone mapped by the renderer. */
const ULTRACOOL_DECLARATIONS = `
#define ULTRACOOL_LIGHT_MAX ${ULTRACOOL_LIGHT_SLOTS}
uniform vec3 ultracoolLightDirection[ULTRACOOL_LIGHT_MAX];
uniform vec3 ultracoolLightColor[ULTRACOOL_LIGHT_MAX];
uniform int ultracoolLightCount;
uniform vec3 ultracoolAlbedo;
uniform sampler2D ultracoolMap;
uniform float ultracoolMapReady;
uniform float ultracoolPolar;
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
  return Object.assign((_utcMs: number, _warp: number, _display?: StellarDisplayState) => {}, { updateLights: () => {}, activity: null });
}

export { createStellarEffects } from './stellarEffects.ts';
