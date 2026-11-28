import { computeSystemIllumination } from '../domain/stellarRadiometry.ts';
import { acesFilmic } from '../domain/photosphereShading.ts';
import type { TargetIllumination } from '../domain/stellarRadiometry.ts';
import { ultracoolBalance, ultracoolDisplayBalance, ultracoolReflectance } from '../domain/ultracoolIllumination.ts';
import type { UltracoolBalance, UltracoolFamily, UltracoolReflectance } from '../domain/ultracoolIllumination.ts';
import { LIGHTING_DISPLAY, VISIBLE_CALIBRATION_WM2, displayLightSet } from './lightingDisplay.ts';
import { BROWN_BACKGROUND_SCALE } from './stellarMaterial.ts';
import { brownDisplayEmission } from '../domain/stellarAppearance.ts';
import type { DisplayLightSet, SystemExposure } from './lightingDisplay.ts';
import type { LightingGeometry } from '../domain/illuminationGeometry.ts';
import type { BodyTree, Vector3 } from '../domain/types.ts';

/**
 * M5 Package D: display adapter for companion starlight on L/T/Y dwarfs,
 * shared by the orrery and the 3D inspector (same inputs -> same uniforms).
 *
 * The reflected term uses the PLANETARY display contract unchanged: the same
 * per-source W/m^2, white balance, system reference, bounded observer
 * exposure and gain as a planet would receive at the dwarf's position
 * (`displayLightSet`), and the same ACES curve and exposure in the shader.
 * The planetary Exploration visibility cue is NOT applied: an ultracool dwarf
 * is a star, and its display aid is the separate Brown-dwarf "Enhanced
 * exposure" setting. Physical/Exploration therefore never changes it.
 *
 * Exposure basis: the system reference is computed over planets/moons only
 * (so adding this feature cannot change any planet's display). A system with
 * no illuminated planet has no reference; the dwarf then uses the fixed 1 AU
 * solar display calibration with NO observer adaptation (purely linear below
 * daylight), never a per-dwarf auto-exposure that would lift faint light.
 */
export interface UltracoolLighting {
  illumination: TargetIllumination;
  reflectance: UltracoolReflectance;
  balance: UltracoolBalance;
  displayBalance: UltracoolBalance;
  /** Display light set with colours multiplied by `weight`. */
  set: DisplayLightSet;
  /** Scalar applied to every source: min(reflected share, glow cap). */
  weight: number;
  /** Physical-ratio cap from the drawn self-emission (null: no cap). */
  glowCap: number | null;
  exposureBasis: 'system' | 'calibration';
}

const CALIBRATION_EXPOSURE: SystemExposure = Object.freeze({
  referenceVisibleWm2: VISIBLE_CALIBRATION_WM2, adaptationVisibleWm2: null, sampledBodies: 0, samples: 0
});

export function ultracoolExposure(exposure: SystemExposure): { exposure: SystemExposure; basis: 'system' | 'calibration' } {
  return exposure.referenceVisibleWm2 !== null && exposure.referenceVisibleWm2 > 0 && Number.isFinite(exposure.referenceVisibleWm2)
    ? { exposure, basis: 'system' } : { exposure: CALIBRATION_EXPOSURE, basis: 'calibration' };
}

/** Lighting of one ultracool dwarf from every OTHER star at one UTC.
 * `physical` is the physical metre solution for the same UTC, or (Issue #88)
 * a `LightingGeometry` for it: relative frames and, when built with
 * `estimates`, labelled Exploration estimates. */
export function ultracoolLighting(tree: BodyTree, utcMs: number, bodyId: number, family: UltracoolFamily,
  temperatureK: number | null, systemExposure: SystemExposure,
  physical?: ReadonlyMap<number, Vector3 | null> | LightingGeometry): UltracoolLighting {
  const illumination = computeSystemIllumination(tree, utcMs, bodyId, physical);
  const reflectance = ultracoolReflectance(family, temperatureK);
  const balance = ultracoolBalance(illumination, reflectance, temperatureK);
  const displayBalance = illumination.estimated ? ultracoolDisplayBalance(illumination, reflectance, temperatureK) : balance;
  const { exposure, basis } = ultracoolExposure(systemExposure);
  const planetary = displayLightSet(illumination, exposure);
  // Glow cap: the drawn reflection may not exceed (physical reflected /
  // intrinsic ratio) x the DRAWN visible-mode self-emission. The two terms
  // live on different display scales (compressive stellar emission versus
  // the planetary contract), so without it a glow-dominated L dwarf near a
  // bright star would show far more reflected than emitted light. Pre-curve
  // linear radiances on both sides:
  //   exposure x A E gain / pi <= (A E / M_vis) x glow
  //   =>  weight <= glow pi / (exposure M_vis gain).
  // Unknown temperature (M_vis unknown) has no cap. Enhanced exposure never
  // enters it (it is a display aid, not emission).
  const glow = ultracoolGlowRadiance(family, temperatureK);
  const glowCap = balance.intrinsicVisibleY !== null && balance.intrinsicVisibleY > 0 && planetary.gain > 0
    ? glow * Math.PI / (LIGHTING_DISPLAY.toneMappingExposure * balance.intrinsicVisibleY * planetary.gain) : null;
  const weight = Math.min(displayBalance.reflectedShare, glowCap ?? Infinity);
  // One scalar per body: directions, colours and per-source ratios survive.
  const set: DisplayLightSet = weight === 1 ? planetary : {
    ...planetary,
    lights: weight > 0 ? planetary.lights.map(light => ({ ...light, color: [light.color[0] * weight, light.color[1] * weight, light.color[2] * weight] as [number, number, number] })) : []
  };
  return { illumination, reflectance, balance, displayBalance, set, weight, glowCap, exposureBasis: basis };
}

/** Mean drawn visible-mode luminance of an L/T/Y self-emission (linear, before
 * the stellar shoulder): display emission x cloud-background scale x the
 * mean of the shader's structure/tint term over the three baked patterns
 * (measured once from `brown-dwarf-4`; tested). Heat glimpses are excluded. */
export const ULTRACOOL_GLOW_STRUCTURE = Object.freeze({ L: 0.2134, T: 0.1561, Y: 0.1276 });
export function ultracoolGlowRadiance(family: UltracoolFamily, temperatureK: number | null): number {
  return brownDisplayEmission(family, temperatureK, false) * BROWN_BACKGROUND_SCALE[family] * ULTRACOOL_GLOW_STRUCTURE[family];
}

/** Compact DEV/QA summary (numbers only, no pixels). */
export function ultracoolSummary(id: number, lit: UltracoolLighting) {
  return {
    id, status: lit.illumination.status, contributing: lit.illumination.contributing, unavailable: lit.illumination.unavailable,
    incidentVisibleY: lit.balance.incidentVisibleY, reflectedVisibleY: lit.balance.reflectedVisibleY,
    intrinsicVisibleY: lit.balance.intrinsicVisibleY, share: lit.balance.reflectedShare, glowCap: lit.glowCap, weight: lit.weight,
    basis: lit.illumination.basis, estimated: lit.illumination.estimated, displayBalance: lit.displayBalance,
    albedo: lit.reflectance.albedo, albedoBasis: lit.reflectance.basis, exposureBasis: lit.exposureBasis,
    key: lit.set.key, gain: lit.set.gain, observerGain: lit.set.observerGain,
    lights: lit.set.lights.map(l => ({ sources: l.sourceIds, direction: [l.direction.x, l.direction.y, l.direction.z], color: l.color }))
  };
}

/**
 * CPU reference of the GLSL reflected term (stellarMaterial.ts, kind 1), for
 * tests: linear irradiance E = sum_i colour_i max(n.L_i, 0) over the display
 * lights, reflected radiance A x E / pi, then the planetary ACES curve at
 * `exposure`. `normal` and the light directions must share one frame.
 * `cloudFactor` is the local albedo modulation (1 = class mean).
 */
export function ultracoolReflectedPixel(set: DisplayLightSet | null, normal: Vector3, albedo: readonly [number, number, number],
  exposure: number, cloudFactor = 1): { irradiance: [number, number, number]; output: [number, number, number] } {
  const irradiance: [number, number, number] = [0, 0, 0];
  for (const light of set?.lights ?? []) {
    const cosine = Math.max(0, normal.x * light.direction.x + normal.y * light.direction.y + normal.z * light.direction.z);
    for (let c = 0; c < 3; c++) irradiance[c] += light.color[c] * cosine;
  }
  const radiance = [0, 1, 2].map(c => albedo[c] * cloudFactor * irradiance[c] / Math.PI * exposure) as [number, number, number];
  return { irradiance, output: acesFilmic(radiance, 1) };
}
