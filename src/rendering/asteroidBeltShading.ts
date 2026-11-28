import { displayVisibleY, systemSources } from '../domain/stellarRadiometry.ts';
import type { IlluminationStatus, TargetIllumination } from '../domain/stellarRadiometry.ts';
import type { BodyTree, Vector3 } from '../domain/types.ts';
import { LIGHTING_DISPLAY, MAX_VISIBLE_DISPLAY_GAIN, displayKey, displayLightSet, observerAdaptation, whiteBalanced } from './lightingDisplay.ts';
import type { SystemExposure } from './lightingDisplay.ts';
import { visibilityStrength } from './planetVisibility.ts';
import type { PlanetDisplayMode } from './planetVisibility.ts';

/**
 * M3 Priority 8 — CPU reference for asteroid-belt particle shading. The
 * GLSL in asteroidBeltView.ts mirrors these functions and constants; they
 * must change together (pinned by tests).
 *
 * Physical lighting (Priority 3.5 contract, unchanged): every particle is a
 * display TARGET like a planet. Its visible irradiance is the sum of
 *  - the host star at the particle's PHYSICAL radius r: Y_host(r_ref)(r_ref/r)^2
 *    along the particle-to-host direction (star-hosted belts), and
 *  - every other star, evaluated at the host position (W/m^2 from
 *    computeSystemIllumination; directions uniform across the belt),
 * and its display key is the SAME `displayKey(Y, E_ref, A)` as a planet at that
 * irradiance: one gain per particle scales every source, so colours, ratios
 * and brightness ordering are preserved, with no ambient floor.
 * A particle is a Lambert sphere: its disc-averaged radiance is
 * (2/3) A E Phi(alpha) / pi with the Lambert-sphere phase function
 * Phi(alpha) = (sin alpha + (pi - alpha) cos alpha) / pi.
 *
 * Exploration assistance (illustrative, zero in Physical mode): the same
 * neutral `visibilityStrength(key)` cue as planets (fades to zero in daylight,
 * keeps dim environments ordered, never tinted by the star) on the particle's
 * own albedo (as for planets, which keeps its bounded slope from inverting
 * brightness ordering), plus, on an albedo lifted to at least
 * BELT_SHADING.cueMinAlbedo (dark C-type rocks), a neutral night-side LOCATOR of
 * BELT_SHADING.locator x the particle's own display key (a fixed fraction of
 * its full-phase brightness). Unresolved belt particles seen from their
 * unlit side (the near half of a belt viewed from outside) would otherwise
 * vanish entirely; the locator keeps the whole belt identifiable while
 * scaling with the real illumination, and a small CONSTANT neutral floor
 * (BELT_SHADING.floor) so a belt around a Y dwarf, a black hole or a star
 * without recorded data stays identifiable. A constant added everywhere
 * cannot reorder environments: brighter physical light stays brighter.
 * None of these terms adds stellar energy; all are zero in Physical mode.
 */
export const BELT_SHADING = Object.freeze({
  /** Disc average of a Lambert sphere at zero phase (2/3). */
  discFactor: 2 / 3,
  cueFloor: 0.08,
  cueSlope: 0.92,
  /** Shape-only cue when no source is known (planet rule: 0.45 N.z). */
  noLightCue: 0.45,
  /** Exploration cue luminance albedo floor (illustrative). */
  cueMinAlbedo: 0.22,
  /** Exploration night-side locator, fraction of full-phase display brightness. */
  locator: 0.12,
  /** Exploration constant neutral floor, in cue units (x lifted albedo / pi). */
  floor: 0.8,
  /** Other stars per belt material (the host has its own slot). */
  otherSources: 7
});

const LUMA = [0.2126, 0.7152, 0.0722] as const;
const luma = (c: readonly number[]) => LUMA[0] * c[0] + LUMA[1] * c[1] + LUMA[2] * c[2];

/** Lambert-sphere integral phase function, 1 at full phase, 0 at new. */
export function lambertSpherePhase(alphaRad: number): number {
  const a = Math.min(Math.PI, Math.max(0, alphaRad));
  return (Math.sin(a) + (Math.PI - a) * Math.cos(a)) / Math.PI;
}

export interface BeltLight {
  /** Physical/world unit vector toward the source. */
  direction: Vector3;
  /** White-balanced linear RGB visible irradiance (W/m^2, before display gain). */
  rgb: [number, number, number];
}

export interface BeltLightInputs {
  status: IlluminationStatus;
  /** System display reference E_ref (W/m^2 visible Y), or null (no light). */
  referenceY: number | null;
  /** Host star at the reference radius (null: not a luminous star with data). */
  host: { rgb: [number, number, number]; y: number; referenceRadiusM: number } | null;
  /** Other stars at the host position (at most BELT_SHADING.otherSources). */
  others: BeltLight[];
  othersY: number;
  merged: number;
  /** System observer exposure `observerAdaptation(E_a)`, display only (default 1). */
  observerGain?: number;
}

const UNIT_EXPOSURE: SystemExposure = { referenceVisibleWm2: 1, sampledBodies: 0, samples: 0 };

/**
 * Physical inputs for one host's belts. `illumination` is the Priority 3.5
 * result AT THE HOST (other stars only). The host's own light is added when
 * it is a luminous star with recorded Radius and SurfaceTemperature.
 */
export function beltLightInputs(tree: BodyTree, illumination: TargetIllumination, hostId: number,
  exposure: SystemExposure, referenceRadiusM: number): BeltLightInputs {
  // Reuse the P3.5 slot merge (beyond 7 sources the faintest share a slot),
  // then remove its uniform gain to recover raw W/m^2 per slot.
  const set = displayLightSet(illumination, UNIT_EXPOSURE, BELT_SHADING.otherSources);
  const others = set.gain > 0 ? set.lights.map(l => ({ direction: { ...l.direction },
    rgb: [l.color[0] / set.gain, l.color[1] / set.gain, l.color[2] / set.gain] as [number, number, number] })) : [];
  const source = systemSources(tree).find(s => s.id === hostId);
  let host: BeltLightInputs['host'] = null;
  if (source?.kind === 'luminous' && source.visible && source.exitanceWm2 !== null && source.radiusM !== null
    && referenceRadiusM > 0 && Number.isFinite(referenceRadiusM)) {
    const dilution = (source.radiusM / referenceRadiusM) ** 2;
    const flux = source.exitanceWm2 * dilution;
    const v = source.visible;
    host = { rgb: whiteBalanced([v.linearRgbPerWatt[0] * flux, v.linearRgbPerWatt[1] * flux, v.linearRgbPerWatt[2] * flux]),
      y: v.xyzPerWatt[1] * flux, referenceRadiusM };
  }
  // Display Y: includes labelled Exploration estimates when the caller built them (Issue #88).
  const othersY = Math.max(0, displayVisibleY(illumination));
  // The host star itself is a resolved source; other stars keep their status.
  const status: IlluminationStatus = !host ? illumination.status
    : illumination.status === 'known' || illumination.contributions.length === 0 ? 'known' : 'partial';
  return { status, referenceY: exposure.referenceVisibleWm2, host, others, othersY, merged: set.merged.sources,
    observerGain: observerAdaptation(exposure.adaptationVisibleWm2) };
}

export interface BeltShadeInput {
  /** Linear albedo colour of the particle (population tint x albedo x brightness). */
  albedo: readonly [number, number, number];
  /** Physical radius / host reference radius. */
  rho: number;
  /** Unit vector from the particle toward the host centre (world frame). */
  toHost: Vector3;
  /** Unit vector from the particle toward the camera. */
  toViewer: Vector3;
  mode: PlanetDisplayMode;
}

const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;

/** Disc-averaged linear radiance of one particle (CPU mirror of the GLSL). */
export function beltParticleRadiance(lights: BeltLightInputs, input: BeltShadeInput): { rgb: [number, number, number]; key: number; cue: number } {
  const hostScale = lights.host ? 1 / (input.rho * input.rho) : 0;
  const y = lights.othersY + (lights.host ? lights.host.y * hostScale : 0);
  const key = displayKey(y, lights.referenceY, lights.observerGain ?? 1);
  const gain = y > 0 && key > 0 ? key / y : 0;
  const disc: [number, number, number] = [0, 0, 0];
  const weights: { w: number; phase: number }[] = [];
  const add = (rgb: readonly number[], direction: Vector3, scale: number) => {
    const phase = lambertSpherePhase(Math.acos(Math.max(-1, Math.min(1, dot(direction, input.toViewer)))));
    for (let c = 0; c < 3; c++) disc[c] += rgb[c] * scale * gain * phase;
    weights.push({ w: luma(rgb) * scale, phase });
  };
  if (gain > 0) {
    if (lights.host) add(lights.host.rgb, input.toHost, hostScale);
    for (const l of lights.others) add(l.rgb, l.direction, 1);
  }
  const strength = visibilityStrength(key, input.mode, key / (lights.observerGain ?? 1));
  const total = weights.reduce((s, x) => s + x.w, 0);
  const phaseCue = total > 0 ? weights.reduce((s, x) => s + x.w / total * BELT_SHADING.discFactor * x.phase, 0)
    : BELT_SHADING.noLightCue * BELT_SHADING.discFactor;
  const locator = input.mode === 'exploration' ? BELT_SHADING.locator * key * BELT_SHADING.discFactor + BELT_SHADING.floor : 0;
  const planetCue = strength * (BELT_SHADING.cueFloor + BELT_SHADING.cueSlope * phaseCue);
  const albedoLuma = luma(input.albedo);
  const lift = albedoLuma > 0 ? Math.max(1, BELT_SHADING.cueMinAlbedo / albedoLuma) : 0;
  const rgb = [0, 1, 2].map(c => (BELT_SHADING.discFactor * input.albedo[c] * disc[c]
    + input.albedo[c] * planetCue + input.albedo[c] * lift * locator) / Math.PI) as [number, number, number];
  return { rgb, key, cue: planetCue + locator };
}

/** Display constants injected into the GLSL (pinned by tests). */
export const BELT_DISPLAY_CONSTANTS = Object.freeze({
  key: LIGHTING_DISPLAY.keyIrradiance,
  p: LIGHTING_DISPLAY.belowReferenceExponent,
  q: LIGHTING_DISPLAY.aboveReferenceShoulder,
  maxGain: MAX_VISIBLE_DISPLAY_GAIN
});
