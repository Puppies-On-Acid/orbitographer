import { lightingGeometryAt, lightingSpanSec } from '../domain/illuminationGeometry.ts';
import {
  SOLAR_REFERENCE, STEFAN_BOLTZMANN, blackbodyVisibleResponse, computeSystemIllumination, displayVisibleY, illuminatedBodyIds
} from '../domain/stellarRadiometry.ts';
import type { IlluminationBasis, IlluminationStatus, TargetIllumination } from '../domain/stellarRadiometry.ts';
import type { BodyTree, Vector3 } from '../domain/types.ts';
import { eclipseGeometry, rotateEclipseGeometry } from '../domain/eclipses.ts';
import type { EclipseBody, EclipseGeometry } from '../domain/eclipses.ts';

/**
 * Physical-to-display lighting contract shared by the orrery and inspector.
 *
 * The domain layer (`stellarRadiometry.ts`) produces per-star physical
 * W/m^2 values. This adapter converts the CIE-weighted VISIBLE irradiance
 * into Three.js linear-light direct-light irradiance for planetary
 * materials. It never feeds back into, rescales or clips physical values.
 *
 * 1. White balance: linear sRGB is scaled so a 5772 K blackbody is neutral
 *    (the existing review-sun convention). Applied only here, at display.
 * 2. System exposure reference E_ref: a TIME-INDEPENDENT, deterministic
 *    log-mean over planets of each planet's median visible irradiance across
 *    fixed sample instants (independent of current UTC, camera, selection
 *    and LOG/REAL/EXAG modes). It is a display choice, not a calibration.
 * 3. Candidate display key for visible irradiance Y: D = K * s(Y/E_ref),
 *    s(x) = x^p below the reference and 1 + (p/q)(1 - x^-q) above it
 *    (p = 0.5, q = 0.35: C1-smooth at x = 1, strictly monotonic, bounded by
 *    1 + p/q ~ 2.43). Brighter physical illumination is always brighter on
 *    screen. Gain is additionally bounded by a fixed visible radiometric
 *    calibration times a bounded observer exposure (`observerAdaptation`),
 *    so a cold/distant system cannot amplify darkness to daylight while a
 *    genuinely lit dim system (e.g. Pluto-like light) remains readable.
 *    Bright sources retain the compressed shoulder. One gain per target scales EVERY source
 *    equally, so per-source ratios, colours and directions are preserved.
 * 4. No ambient/night floor and no missing-data studio or solar substitution.
 * No normalisation by star count, no dominant-star choice.
 */
export const LIGHTING_DISPLAY = Object.freeze({
  /** Three.js direct irradiance at the system reference (shader divides by pi). */
  keyIrradiance: 5,
  belowReferenceExponent: 0.5,
  /** Shoulder rate above the reference; the key never exceeds K (1 + p/q). */
  aboveReferenceShoulder: 0.35,
  /** Explicit zero: no invented ambient/night-side illumination. */
  floorIrradiance: 0,
  /** Shared ACES exposure for lit planets in both views. */
  toneMappingExposure: 1.22,
  whiteBalanceTemperatureK: SOLAR_REFERENCE.temperatureK,
  exposureSamples: 32
});

/** GPU uniform slots per material. All sources are always summed on the CPU;
 * beyond this the faintest are merged (see `displayLightSet`). */
export const PHYSICAL_LIGHT_SHADER_SOURCES = 8;

const white = blackbodyVisibleResponse(LIGHTING_DISPLAY.whiteBalanceTemperatureK);
const WHITE_BALANCE = white.linearRgbPerWatt.map(c => white.xyzPerWatt[1] / c) as [number, number, number];

/** Display calibration ONLY: nominal solar visible Y at 1 AU. Never a
 * substitute for missing star data. Bounding gain to this fixed radiometric
 * unit prevents system auto-exposure from promoting an IR dwarf's tiny
 * optical tail to daylight. Below this bound display light is linear in
 * absolute visible W/m²; no ambient or dark-adaptation floor is added. */
export const VISIBLE_CALIBRATION_WM2 = STEFAN_BOLTZMANN * SOLAR_REFERENCE.temperatureK ** 4
  * (SOLAR_REFERENCE.radiusM / SOLAR_REFERENCE.astronomicalUnitM) ** 2 * white.xyzPerWatt[1];
export const MAX_VISIBLE_DISPLAY_GAIN = LIGHTING_DISPLAY.keyIrradiance / VISIBLE_CALIBRATION_WM2;

/**
 * Observer exposure (2026-11-19 correction): a bounded, partial CAMERA/EYE
 * adaptation to a dim system. It multiplies only the display gain bound; it
 * is not irradiance, ambient light or a new source, and it never changes the
 * W/m² values, spectra, directions or ratios of any source.
 *
 * Adaptation level E_a: the BRIGHTEST planet/moon orbit-median visible Y
 * in the system (time-independent; same samples as E_ref). An observer
 * adapts to the brightest daylight in view, so any system containing a world
 * lit at least like Earth (E_a >= Y_cal) keeps the approved display exactly,
 * and fainter worlds in such mixed systems stay faint rather than being
 * renormalised one by one. With r = E_a / Y_cal the observer gain is
 *   A(r) = 1                       for r >= 1 (approved daylight unchanged)
 *   A(r) = min(A_max, r^-kappa)    for r < 1
 * so the brightest world's median light is displayed at K r^(1-kappa)
 * (never above the daylight key K) instead of K r.
 * kappa = 0.8: CIECAM02 (CIE 159:2004) brightness Q of an adapted
 * achromatic white falls as L_A^0.205-0.208 between 1 AU solar illuminance
 * and 1e-5 of it, i.e. an adapted observer still perceives dimmer systems
 * as dimmer, by about r^0.2. This is a documented display choice, not a
 * calibrated vision model.
 * A_max: adaptation stops where a perfectly white Lambertian surface under
 * the adaptation level E_a would fall below 5 cd/m² (upper mesopic limit, CIE
 * 191:2010): E_v = 683 lm/W x Y, L = E_v / pi. Below that rod vision, colour
 * loss and Purkinje shift would apply, which are not modelled, so darker
 * systems simply darken linearly again (Y dwarfs and remote systems stay
 * dark). A depends ONLY on the time-independent adaptation level: no
 * camera, selection, UTC, warp or scale-mode dependency, hence no pumping.
 * One A per system scales every source of every body equally, so source
 * ratios, colours, directions, phases and body-to-body ordering survive.
 */
export const OBSERVER_ADAPTATION = Object.freeze({
  exponent: 0.8,
  photopicLimitCdM2: 5,
  luminousEfficacyLmPerW: 683
});
/** Smallest r = E_a / Y_cal that the observer still adapts to (~1.253e-4). */
export const MIN_ADAPTED_REFERENCE_RATIO = OBSERVER_ADAPTATION.photopicLimitCdM2 * Math.PI
  / OBSERVER_ADAPTATION.luminousEfficacyLmPerW / VISIBLE_CALIBRATION_WM2;
/** Maximum observer gain (~1323, about +10.4 photographic stops). */
export const MAX_OBSERVER_GAIN = MIN_ADAPTED_REFERENCE_RATIO ** -OBSERVER_ADAPTATION.exponent;

/** Observer exposure gain A for an adaptation level E_a in visible W/m²
 * (1, i.e. no adaptation, when unknown/invalid: never a solar substitute). */
export function observerAdaptation(adaptationY: number | null | undefined): number {
  if (adaptationY === null || adaptationY === undefined || !(adaptationY > 0) || !Number.isFinite(adaptationY)) return 1;
  const r = adaptationY / VISIBLE_CALIBRATION_WM2;
  return r >= 1 ? 1 : Math.min(MAX_OBSERVER_GAIN, r ** -OBSERVER_ADAPTATION.exponent);
}

/** Linear RGB scaled so the white-point blackbody has R = G = B = Y. */
export function whiteBalanced(rgb: readonly [number, number, number]): [number, number, number] {
  return [rgb[0] * WHITE_BALANCE[0], rgb[1] * WHITE_BALANCE[1], rgb[2] * WHITE_BALANCE[2]];
}

export interface SystemExposure {
  /** CIE-Y visible irradiance (W/m^2) mapped to the display key; null if no
   * body in the system ever receives known visible light. */
  referenceVisibleWm2: number | null;
  /** Observer adaptation level E_a: the largest per-body orbit-median
   * visible Y (W/m^2). Omitted/null means no observer adaptation (A = 1). */
  adaptationVisibleWm2?: number | null;
  sampledBodies: number;
  samples: number;
}

/** Fixed, arbitrary sampling origin (same as the spin meridian reference). */
const EXPOSURE_ORIGIN_MS = Date.UTC(2014, 11, 16);
const exposureCache = new WeakMap<BodyTree, SystemExposure>();
const estimatedExposureCache = new WeakMap<BodyTree, SystemExposure>();

/** Time-independent log-mean/brightest per-body medians over fixed samples. */
function exposureFrom(tree: BodyTree, estimates: boolean): SystemExposure {
  const span = estimates ? lightingSpanSec(tree, true) : (() => {
    let longest = 0;
    for (const node of tree.nodes.values()) {
      const period = node.orbit.elements?.periodSec;
      if (period !== undefined && Number.isFinite(period) && period > longest) longest = period;
    }
    return longest;
  })();
  const count = span > 0 ? LIGHTING_DISPLAY.exposureSamples : 1;
  const ids = illuminatedBodyIds(tree);
  const perBody = new Map<number, number[]>();
  for (let k = 0; k < count; k++) {
    const utc = EXPOSURE_ORIGIN_MS + span * 1000 * (k + 0.5) / count;
    const geometry = lightingGeometryAt(tree, utc, { estimates });
    for (const id of ids) {
      const illumination = computeSystemIllumination(tree, utc, id, geometry);
      const y = estimates ? displayVisibleY(illumination) : illumination.totalVisibleXyzWm2[1];
      if (y > 0 && Number.isFinite(y)) {
        const list = perBody.get(id) ?? [];
        list.push(y);
        perBody.set(id, list);
      }
    }
  }
  let logSum = 0, brightest = 0;
  for (const values of perBody.values()) {
    values.sort((a, b) => a - b);
    const mid = values.length >> 1;
    const median = values.length % 2 ? values[mid] : 0.5 * (values[mid - 1] + values[mid]);
    logSum += Math.log(median);
    brightest = Math.max(brightest, median);
  }
  return {
    referenceVisibleWm2: perBody.size ? Math.exp(logSum / perBody.size) : null,
    adaptationVisibleWm2: perBody.size ? brightest : null,
    sampledBodies: perBody.size, samples: count
  };
}

/**
 * Display exposure of a system. `estimates` (Issue #88, Exploration only)
 * lets bodies lit ONLY by labelled estimates take part, but never alters a
 * system that already has recorded lighting: the recorded-geometry exposure
 * is computed first and used whenever any body has it, so estimates cannot
 * shift the reference, observer adaptation or brightness of recorded worlds
 * between Exploration and Physical. A system with no recorded lighting falls
 * back to an exposure from the estimates themselves (otherwise key = 0).
 */
export function systemLightingExposure(tree: BodyTree, estimates = false): SystemExposure {
  const cached = exposureCache.get(tree);
  const recorded = cached ?? exposureFrom(tree, false);
  if (!cached) exposureCache.set(tree, recorded);
  if (!estimates || recorded.referenceVisibleWm2 !== null) return recorded;
  const estimatedCached = estimatedExposureCache.get(tree);
  if (estimatedCached) return estimatedCached;
  const estimated = exposureFrom(tree, true);
  estimatedExposureCache.set(tree, estimated);
  return estimated;
}

/** Display key D (Three.js irradiance) for a target's total visible Y.
 * `observerGain` is the system's `observerAdaptation(E_a)` (1 = none). */
export function displayKey(visibleY: number, referenceY: number | null, observerGain = 1): number {
  if (!(visibleY > 0) || !Number.isFinite(visibleY) || referenceY === null || !(referenceY > 0) || !Number.isFinite(referenceY)) return 0;
  const x = visibleY / referenceY;
  const p = LIGHTING_DISPLAY.belowReferenceExponent, q = LIGHTING_DISPLAY.aboveReferenceShoulder;
  const shaped = x <= 1 ? x ** p : 1 + (p / q) * (1 - x ** -q);
  return Math.min(LIGHTING_DISPLAY.keyIrradiance * shaped, visibleY * (MAX_VISIBLE_DISPLAY_GAIN * observerGain));
}

export interface DisplayLight {
  /** Physical-frame unit vector toward the source (or merged sources). */
  direction: Vector3;
  /** Linear RGB direct irradiance in Three.js units. */
  color: [number, number, number];
  sourceIds: number[];
}

export interface DisplayLightSet {
  /** Optional display assistance; not a star, physical flux or atmosphere source. */
  visibility?: { strength: number; weights: readonly number[] };
  status: IlluminationStatus;
  /** Issue #88: what the lights are made of. `estimated` and `mixed` sets
   * carry labelled illustrative geometry (Exploration only); the physical
   * `status` above ignores it. */
  basis?: IlluminationBasis;
  /** Sources lit from illustrative geometry (ascending BodyID). */
  estimatedSourceIds?: number[];
  lights: DisplayLight[];
  /** Neutral display-only ambient irradiance. */
  floor: number;
  /** Display key D and the gain applied to every source (D / Y_total). */
  key: number;
  gain: number;
  /** Observer exposure A already contained in `gain` (display only; 1 = none). */
  observerGain: number;
  /** GPU budget accounting: sources merged into the last slot, their share
   * of visible irradiance, and the directional dispersion of that merge
   * (0 = identical directions; 1 = cancelling directions). */
  merged: { sources: number; visibleFraction: number; directionalError: number };
  /** M5 Package E (ORR-089): physical eclipse geometry for these slots
   * (receiver radii, same frame as `direction`). Absent/null = no eclipse. */
  eclipse?: EclipseGeometry | null;
}

/**
 * Convert one physical illumination result into at most `maxSources` GPU
 * lights. If more stars contribute, the brightest `maxSources - 1` keep
 * their own slot and the remainder share the last slot: summed colour (so
 * the total intercepted power on a sphere is conserved exactly) along the
 * irradiance-weighted mean direction. The approximation is reported, never
 * silent. Kept slots are emitted in BodyID order for stable uniforms; a
 * merged slot, if any, is appended last.
 */
export function displayLightSet(
  illumination: TargetIllumination, exposure: SystemExposure,
  maxSources = PHYSICAL_LIGHT_SHADER_SOURCES,
  /** Additional visible Y (W/m^2) lighting the same target that is not in
   * `illumination` (M3 P6: a star-hosted ring's own host star). It shares
   * the single display key, so every source keeps its physical ratio. */
  extraVisibleY = 0
): DisplayLightSet {
  const live = illumination.contributions.filter(c => (c.status === 'contributing' || c.status === 'estimated') && c.directionToSource
    && c.visibleXyzWm2[1] > 0);
  const totalY = displayVisibleY(illumination) + Math.max(0, extraVisibleY);
  const observerGain = observerAdaptation(exposure.adaptationVisibleWm2);
  const key = displayKey(totalY, exposure.referenceVisibleWm2, observerGain);
  // In the linear range displayKey returns exactly Y * bound; use the bound
  // itself (no key/Y rounding) so every target in that range shares one gain.
  const bound = MAX_VISIBLE_DISPLAY_GAIN * observerGain;
  const gain = key > 0 ? (key >= totalY * bound ? bound : key / totalY) : 0;
  const estimatedSourceIds = live.filter(c => c.status === 'estimated').map(c => c.sourceId).sort((a, b) => a - b);
  const base = { status: illumination.status, basis: illumination.basis, estimatedSourceIds, floor: LIGHTING_DISPLAY.floorIrradiance, key, gain,
    observerGain };
  if (!live.length || gain === 0) return { ...base, lights: [], merged: { sources: 0, visibleFraction: 0, directionalError: 0 } };
  const slots = Math.max(1, Math.floor(maxSources));
  const ranked = [...live].sort((a, b) => b.visibleXyzWm2[1] - a.visibleXyzWm2[1] || a.sourceId - b.sourceId);
  const own = live.length <= slots ? ranked : ranked.slice(0, slots - 1);
  const rest = live.length <= slots ? [] : ranked.slice(slots - 1);
  const light = (c: typeof live[number]): DisplayLight => {
    const rgb = whiteBalanced(c.visibleLinearRgbWm2);
    return { direction: { ...c.directionToSource! }, color: [rgb[0] * gain, rgb[1] * gain, rgb[2] * gain], sourceIds: [c.sourceId] };
  };
  const lights = own.sort((a, b) => a.sourceId - b.sourceId).map(light);
  let merged = { sources: 0, visibleFraction: 0, directionalError: 0 };
  if (rest.length) {
    const color: [number, number, number] = [0, 0, 0];
    let x = 0, y = 0, z = 0, weight = 0;
    for (const c of rest) {
      const rgb = whiteBalanced(c.visibleLinearRgbWm2);
      for (let k = 0; k < 3; k++) color[k] += rgb[k] * gain;
      const w = c.visibleXyzWm2[1];
      x += w * c.directionToSource!.x; y += w * c.directionToSource!.y; z += w * c.directionToSource!.z;
      weight += w;
    }
    const length = Math.hypot(x, y, z);
    const direction = length > 1e-12 * weight ? { x: x / length, y: y / length, z: z / length } : { ...rest[0].directionToSource! };
    lights.push({ direction, color, sourceIds: rest.map(c => c.sourceId).sort((a, b) => a - b) });
    merged = { sources: rest.length, visibleFraction: weight / totalY, directionalError: weight > 0 ? 1 - length / weight : 0 };
  }
  return { ...base, lights, merged };
}

/**
 * M5 Package E (ORR-089): attach physical eclipse geometry for `receiverId`
 * to a display light set, slot by slot (`sourceIds` of each light). Colours,
 * gain, key and exposure are untouched: the shader multiplies each source by
 * its own visible fraction, so an eclipse can never pump exposure.
 * `bodies` = `eclipseBodies(tree, physical)` for the SAME UTC; `bound` = the
 * receiver's surface/ring extent in its radii. The independently bounded
 * atmosphere can reduce its local support when a physical solid is close.
 */
export function withEclipses(set: DisplayLightSet, receiverId: number, bodies: readonly EclipseBody[] | null,
  bound = 1, atmosphereBound = 1): DisplayLightSet {
  if (!bodies || !set.lights.length) return set.eclipse === undefined ? set : { ...set, eclipse: null };
  const eclipse = eclipseGeometry(receiverId, set.lights.map(light => light.sourceIds), bodies, bound, atmosphereBound);
  return { ...set, eclipse: eclipse && eclipse.masks.some(mask => mask !== 0) ? eclipse : null };
}

/** Irradiance-weighted mean direction of all lit sources (null if none or
 * they cancel). Used only to aim an inspection camera, never for shading. */
export function meanLightDirection(set: DisplayLightSet): Vector3 | null {
  let x = 0, y = 0, z = 0, total = 0;
  for (const l of set.lights) {
    const w = l.color[0] + l.color[1] + l.color[2];
    x += w * l.direction.x; y += w * l.direction.y; z += w * l.direction.z; total += w;
  }
  const length = Math.hypot(x, y, z);
  return total > 0 && length > 0.05 * total ? { x: x / length, y: y / length, z: z / length } : null;
}

/**
 * M5 Package A: re-express a display light set in the orrery's Galactic
 * display frame. Physical directions are computed in the system's local
 * orbital frame; the scene rotates the whole local hierarchy by the system
 * orientation, so every world-space light direction must rotate with it.
 * Colours, gains, floor and visibility weights are untouched, and n.L is
 * preserved exactly. Null/identity rotation returns the input unchanged.
 */
export function orientDisplayLightSet<T extends { lights: { direction: Vector3 }[]; eclipse?: EclipseGeometry | null }>(
  set: T | null, rotate: ((v: Vector3) => Vector3) | null
): T | null {
  if (!set || !rotate) return set;
  const oriented = { ...set, lights: set.lights.map(light => ({ ...light, direction: rotate(light.direction) })) };
  // Eclipse vectors rotate rigidly with the same frame (ORR-089).
  if (set.eclipse) oriented.eclipse = rotateEclipseGeometry(set.eclipse, rotate);
  return oriented;
}
