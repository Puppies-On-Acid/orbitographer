import { STEFAN_BOLTZMANN, blackbodyVisibleResponse, displayVisibleY } from './stellarRadiometry.ts';
import type { TargetIllumination } from './stellarRadiometry.ts';

/**
 * M5 Package D (ORR-083): external stellar illumination of L/T/Y dwarfs.
 * Pure physical/model layer; the display mapping lives in
 * `src/rendering/ultracoolLighting.ts` and the GLSL in `stellarMaterial.ts`.
 *
 * An ultracool dwarf's visible appearance is modelled as TWO separate terms:
 *
 * 1. Intrinsic emission (journal SurfaceTemperature): the dwarf's own thermal
 *    radiation. Visible exitance M_vis = sigma T^4 x Y(T), where Y(T) is the
 *    CIE-weighted visible fraction of a blackbody at T (stellarRadiometry).
 *    It falls from ~10x the visible irradiance of 1 AU sunlight at 1974 K to
 *    ~1% at 1273 K and ~1e-10 at 632 K.
 * 2. External illumination: visible starlight from the OTHER stars of the
 *    system (computeSystemIllumination already excludes the target itself),
 *    scattered back by the atmosphere. Radiance = A E_vis mu0 / pi for a
 *    Lambert-equivalent spherical albedo A (a MODEL CHOICE, below).
 *
 * The dwarf never illuminates itself; reflected light is never counted as
 * emission and vice versa. Missing source data remains unknown (no solar or
 * studio fallback), exactly as for planets.
 */
export const ULTRACOOL_ILLUMINATION_VERSION = 'ultracool-reflection-1';
export type UltracoolFamily = 'L' | 'T' | 'Y';
export const isUltracoolFamily = (family: string): family is UltracoolFamily => family === 'L' || family === 'T' || family === 'Y';

/**
 * Reflectance anchors: Lambert-equivalent spherical albedo in the three
 * effective display bands (680 / 550 / 440 nm, the same RGB convention as
 * the atmosphere optics) against the RECORDED effective temperature.
 *
 * MODEL CHOICE, NOT A MEASUREMENT. Elite journals record no albedo, cloud
 * species, particle sizes or phase function. The temperature sequence follows
 * the published equilibrium-chemistry classes of substellar/giant-planet
 * reflection spectra (Sudarsky, Burrows & Pinto 2000, ApJ 538, 885; Marley et
 * al. 1999, ApJ 513, 879) and hot-Jupiter albedo measurements (Evans et al.
 * 2013, ApJL 772, L16), deliberately hedged toward the middle of each range:
 *   >= 1800 K  iron/silicate condensate decks high in the atmosphere (dusty L):
 *              moderately reflective, reddened by iron and alkali absorption.
 *   ~1300 K    L/T transition: condensates sink and break up; broad Na/K
 *              absorption dominates, so the atmosphere is dark.
 *   ~900 K     clear T atmosphere: Na/K wings and CH4 absorb red/yellow,
 *              Rayleigh scattering survives in the blue: dark blue-grey.
 *   ~500 K     alkalis condensed out (sulfide/chloride hazes): still mostly
 *              clear, slightly brighter blue-grey.
 *   <= 300 K   water-ice clouds are PREDICTED by models but unconfirmed (no
 *              direct detection in WISE 0855: JWST, A&A 2025,
 *              doi:10.1051/0004-6361/202452547): a
 *              hedged neutral value far below cloud-deck model albedos, never
 *              an icy-white surface.
 * Values are interpolated in log T and clamped outside the anchors. The
 * recorded temperature is used literally, even outside typical astronomical
 * ranges (Elite Y dwarfs are often 400-700 K).
 */
export const ULTRACOOL_REFLECTANCE_ANCHORS: readonly { temperatureK: number; albedo: readonly [number, number, number]; regime: string }[] = [
  { temperatureK: 300, albedo: [0.24, 0.25, 0.27], regime: 'possible water-ice clouds (model-dependent, unconfirmed)' },
  { temperatureK: 500, albedo: [0.07, 0.1, 0.17], regime: 'mostly clear; alkali/methane absorption with blue Rayleigh scattering' },
  { temperatureK: 900, albedo: [0.03, 0.05, 0.11], regime: 'clear; strong alkali/methane absorption with blue Rayleigh scattering' },
  { temperatureK: 1300, albedo: [0.1, 0.08, 0.08], regime: 'thinning, patchy condensate clouds; strong alkali absorption' },
  { temperatureK: 1800, albedo: [0.3, 0.24, 0.18], regime: 'iron/silicate condensate cloud decks' }
];

/** Family albedo when the temperature is NOT recorded: an explicitly
 * assumed class-typical value (never a temperature substituted into physics). */
const FAMILY_ASSUMED_ANCHOR: Readonly<Record<UltracoolFamily, number>> = { L: 4, T: 2, Y: 1 };

export interface UltracoolReflectance {
  /** Lambert-equivalent spherical albedo (linear RGB bands). Model choice. */
  albedo: readonly [number, number, number];
  /** CIE-Y (luminance) weighted albedo used for physical ratios. */
  albedoY: number;
  regime: string;
  /** 'temperature': interpolated from the recorded temperature;
   * 'assumed-class': temperature not recorded, class-typical assumption. */
  basis: 'temperature' | 'assumed-class';
}

const luminance = (rgb: readonly [number, number, number]) => 0.2126729 * rgb[0] + 0.7151522 * rgb[1] + 0.072175 * rgb[2];

export function ultracoolReflectance(family: UltracoolFamily, temperatureK: number | null): UltracoolReflectance {
  const anchors = ULTRACOOL_REFLECTANCE_ANCHORS;
  if (temperatureK === null || !Number.isFinite(temperatureK) || temperatureK <= 0) {
    const anchor = anchors[FAMILY_ASSUMED_ANCHOR[family]];
    return { albedo: anchor.albedo, albedoY: luminance(anchor.albedo), regime: anchor.regime, basis: 'assumed-class' };
  }
  if (temperatureK <= anchors[0].temperatureK) {
    return { albedo: anchors[0].albedo, albedoY: luminance(anchors[0].albedo), regime: anchors[0].regime, basis: 'temperature' };
  }
  const last = anchors[anchors.length - 1];
  if (temperatureK >= last.temperatureK) return { albedo: last.albedo, albedoY: luminance(last.albedo), regime: last.regime, basis: 'temperature' };
  let i = 0;
  while (temperatureK > anchors[i + 1].temperatureK) i++;
  const a = anchors[i], b = anchors[i + 1];
  const t = Math.log(temperatureK / a.temperatureK) / Math.log(b.temperatureK / a.temperatureK);
  const albedo = [0, 1, 2].map(k => a.albedo[k] + (b.albedo[k] - a.albedo[k]) * t) as [number, number, number];
  return { albedo, albedoY: luminance(albedo), regime: t < 0.5 ? a.regime : b.regime, basis: 'temperature' };
}

/** Physical intrinsic visible exitance M_vis = sigma T^4 Y(T) (W/m^2 x CIE
 * Y). Null when the temperature is unknown: missing is never zero. */
export function intrinsicVisibleExitance(temperatureK: number | null): number | null {
  if (temperatureK === null || !Number.isFinite(temperatureK) || temperatureK <= 0) return null;
  const value = STEFAN_BOLTZMANN * temperatureK ** 4 * blackbodyVisibleResponse(temperatureK).xyzPerWatt[1];
  return Number.isFinite(value) && value >= 0 ? value : null;
}

export interface UltracoolBalance {
  /** Total visible irradiance from the other stars (W/m^2 x CIE Y). */
  incidentVisibleY: number;
  /** Physical reflected visible radiance at the sub-stellar point (x pi):
   * A_Y x E_Y. Same units as `intrinsicVisibleExitance`. */
  reflectedVisibleY: number;
  /** Physical intrinsic visible exitance, or null if T is unknown. */
  intrinsicVisibleY: number | null;
  /** rho = reflected / intrinsic at the sub-stellar point (Infinity when the
   * intrinsic term is negligible or unknown and light is incident). */
  ratio: number;
  /**
   * Reflected share of the physical day-side visible radiance:
   * s = rho / (1 + rho) (1 when the intrinsic term is unknown).
   * DISPLAY COMBINATION RULE: the self-emission and planetary display
   * contracts have different scales, so the reflected term is drawn with the
   * planetary contract (same irradiance, gain and tone curve as a planet in
   * the same system) multiplied by s. A dwarf whose own glow physically
   * dominates (hot L) therefore shows almost no added reflected light, while
   * a Y dwarf (s ~ 1) shows its companion-lit hemisphere in full.
   */
  reflectedShare: number;
}

export function ultracoolBalance(illumination: TargetIllumination, reflectance: UltracoolReflectance, temperatureK: number | null): UltracoolBalance {
  return reflectionBalance(illumination.totalVisibleXyzWm2[1], reflectance, temperatureK);
}

/** Display reflection can include labelled Exploration estimates. */
export function ultracoolDisplayBalance(illumination: TargetIllumination, reflectance: UltracoolReflectance, temperatureK: number | null): UltracoolBalance {
  return reflectionBalance(displayVisibleY(illumination), reflectance, temperatureK);
}

function reflectionBalance(incident: number, reflectance: UltracoolReflectance, temperatureK: number | null): UltracoolBalance {
  const incidentVisibleY = Number.isFinite(incident) && incident > 0 ? incident : 0;
  const reflectedVisibleY = reflectance.albedoY * incidentVisibleY;
  const intrinsicVisibleY = intrinsicVisibleExitance(temperatureK);
  if (reflectedVisibleY <= 0) return { incidentVisibleY, reflectedVisibleY: 0, intrinsicVisibleY, ratio: 0, reflectedShare: 0 };
  if (intrinsicVisibleY === null || intrinsicVisibleY <= 0) {
    return { incidentVisibleY, reflectedVisibleY, intrinsicVisibleY, ratio: Infinity, reflectedShare: 1 };
  }
  const ratio = reflectedVisibleY / intrinsicVisibleY;
  return { incidentVisibleY, reflectedVisibleY, intrinsicVisibleY, ratio, reflectedShare: ratio / (1 + ratio) };
}

/**
 * Local cloud modulation of the albedo, read from the baked brown-dwarf map:
 * cloud = clamp(offset + wR * R + wG * G), albedo x (1 + amplitude (2 cloud - 1)).
 * L: G is the condensate deck (brighter where cloudy); T: G marks cloud
 * WINDOWS (holes into darker clear gas), so cloud = 1 - G; Y: the subtle broad
 * opacity variation in R. Mean factor ~1, so the class albedo is preserved
 * on average. Illustrative structure, not a measured cloud map.
 */
export const ULTRACOOL_CLOUD_ALBEDO: Readonly<Record<UltracoolFamily, readonly [number, number, number, number]>> = {
  // Third pass D2: stronger cloud-led reflectance so the bands read on the lit side (0.35/0.3/0.2).
  // Sixth pass A2: the deck reads 1 - G since the fifth pass (G became cloud THINNESS from the multilayer cloud map), so the
  // former [0, 1, 0] made gaps the most reflective: thick cloud reflects most, as for T.
  L: [0, -1, 1, 0.5],
  T: [0, -1, 1, 0.45],
  // Fifth pass C3: the Y deck now reads the cloud map (it read the old baked cells): +/-15 % keeps it subtle.
  Y: [2.9, 0, -0.89, 0.15]
};

/**
 * Visible cloud-structure contrast of the baked L/T/Y map (1 = authored).
 * T dwarfs only: early T (the L/T transition, ~1200-1400 K) keeps patchy
 * cloud breaks; by late T (below ~800 K) condensate decks have sunk below
 * the photosphere and the visible structure flattens (contrast falls to
 * 0.45). Uses the RECORDED temperature first, else the recorded subclass
 * (0 early ... 9 late), else a labelled mid assumption. Illustrative: no
 * cloud fraction is recorded. L and Y keep their authored contrast.
 */
export function ultracoolCloudContrast(family: UltracoolFamily, temperatureK: number | null, subclass: number | null):
  { contrast: number; basis: 'temperature' | 'subclass' | 'assumed' | 'not-applicable' } {
  if (family !== 'T') return { contrast: 1, basis: 'not-applicable' };
  const ramp = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  if (temperatureK !== null && Number.isFinite(temperatureK) && temperatureK > 0) return { contrast: 1 - 0.55 * ramp(1250, 750, temperatureK), basis: 'temperature' };
  if (subclass !== null && Number.isInteger(subclass) && subclass >= 0 && subclass <= 9) return { contrast: 1 - 0.55 * ramp(2, 8, subclass), basis: 'subclass' };
  return { contrast: 1 - 0.55 * 0.5, basis: 'assumed' };
}
