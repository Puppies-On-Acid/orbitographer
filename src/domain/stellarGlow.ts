import { CARBON_FAMILIES, COOL_GIANT_FAMILIES, S_TYPE_FAMILIES, SUPERGIANT_FAMILIES, WHITE_DWARF_FAMILIES, WOLF_RAYET_FAMILIES,
  type StellarFamily } from './materialCatalog.ts';
import { limbIntensity, quadraticLimb } from './limbDarkening.ts';

/**
 * The soft display glow of every luminous star.
 *
 * A camera-facing, additive halo drawn around the photosphere in multiples of the DISPLAYED
 * stellar radius, so it scales with the body in every size mode. It fades to exactly zero at
 * `outer` (no shell edge) and is the same in Natural and Enhanced. Owner reference: the M red giant
 * Graea Hypue GS-S d4-174 D, whose attached atmosphere glows saturated and fades smoothly.
 *
 * Display only: not a measured corona, wind or scattering halo, and it never changes luminosity,
 * irradiance or any physical quantity.
 */
export const STELLAR_GLOW_VERSION = 'stellar-glow-1';

export interface StellarGlowSpec {
  /** Outer radius of the halo, in displayed stellar radii (intensity is exactly 0 there). */
  readonly outer: number;
  /** Halo intensity just outside the limb, as a fraction of display white (linear). */
  readonly amplitude: number;
  /** Fraction of the limb value the halo adds over the outermost 4 % of the disc (0 for flat limbs):
   * it fills a strongly darkened extreme limb (no dark ring inside the glow) without a bright rim. */
  readonly limbFill: number;
}

export interface StellarGlowInput {
  readonly family: StellarFamily;
  readonly temperatureK: number | null;
  readonly blackHole: boolean;
}

/** Brightness scaling from the RECORDED temperature: 0 at 2,500 K, 1 at 40,000 K (log scale). */
export function glowHotness(temperatureK: number | null): number {
  if (temperatureK === null || !(temperatureK > 0)) return 0.4;
  return Math.min(1, Math.max(0, Math.log(temperatureK / 2500) / Math.log(16)));
}

/**
 * Fifth pass A2/B3/B4 (measured, Natural, the owner's reference stars at ~215 px radius): the glow
 * just outside the limb must never be brighter than the disc's own outermost limb, or a dark ring
 * shows between disc and glow (or, where the glow is much brighter, a bright rim around a dim disc).
 * The amplitude above assumes a disc whose centre sits at ~0.75 of display white; these factors
 * scale it by each shading path's MEASURED disc level relative to that assumption, so the glow at
 * 1.005 R stays at or below ~0.45 of the disc at 0.985 R. Main-sequence O-K dwarfs, young stars and
 * white dwarfs already met it (factor 1, unchanged). Display only.
 */
export function glowDiscLevel(family: StellarFamily, temperatureK: number | null): number {
  if (CARBON_FAMILIES.includes(family)) return 0.16;     // CN 2,833 K: glow 2.9x the limb
  if (S_TYPE_FAMILIES.includes(family)) return 0.28;     // S 3,218 K, MS 2,811 K: 1.7-2.1x
  if (COOL_GIANT_FAMILIES.includes(family)) return 0.63; // K giant 3,720 K: 0.70
  if (SUPERGIANT_FAMILIES.includes(family)) return 0.62; // A 8,566 K 0.81, B 13,770 K 0.76
  // M dwarfs: the strongly darkened, dimmer cool limb (M6 2,512 K: 0.86; M3 3,334 K: 0.55).
  if (family === 'M' && temperatureK !== null) return Math.min(1, Math.max(0.45, 0.54 + 0.000377 * (temperatureK - 2512)));
  return 1;
}

/** Fifth pass B3: Wolf-Rayet glow level (its opaque-wind core no longer fades at the edge, so the
 * glow plus the wind just outside stays below the core: brightness falls from the core outward). */
export const GLOW_WOLF_RAYET_LEVEL = 0.3;

export function stellarGlowSpec(input: StellarGlowInput): StellarGlowSpec | null {
  if (input.blackHole) return null;
  // Fifth pass F1: glare. A ~10^6 K surface is ~50-100x brighter per area than a 15,000 K white dwarf
  // (visible surface brightness ~ T at these extremes): a strong, tight bloom around an overexposed core.
  // Sixth pass C1 (owner): TIGHT - an intense halo falling off within ~0.6 radii (was 3.6), so the lensed
  // zone just outside the limb shows its displaced and arced background stars.
  if (input.family === 'N') return { outer: NEUTRON_GLARE_OUTER, amplitude: NEUTRON_GLARE_AMPLITUDE, limbFill: 0 };
  if (WHITE_DWARF_FAMILIES.includes(input.family)) return { outer: 2.6, amplitude: 0.3, limbFill: 0 };
  if (WOLF_RAYET_FAMILIES.includes(input.family)) return { outer: 3.6, amplitude: 0.35 * GLOW_WOLF_RAYET_LEVEL, limbFill: 0 };
  const t = input.temperatureK;
  // Brown dwarfs (and ultracool young objects): only an L-like faint deep-red warmth; T/Y none.
  if (input.family === 'L' || input.family === 'T' || input.family === 'Y' || (t !== null && t < 1800)) {
    return t !== null && t >= 1300 && input.family !== 'T' && input.family !== 'Y' ? { outer: 1.5, amplitude: 0.012, limbFill: 0 } : null;
  }
  // Never brighter than the (limb-darkened) photosphere next to it: the amplitude follows the mean
  // V-band intensity of the outer limb (mu 0..0.3, Claret & Bloemen 2011) at the display centre level
  // (~0.75), so a strongly darkened cool limb gets a faint glow and a hot star a stronger one.
  const hot = glowHotness(t);
  const limb = quadraticLimb(t ?? 5800, 4.5);
  let mean = 0;
  for (let i = 0; i < 6; i++) mean += limbIntensity(limb, 1, (i + 0.5) * 0.05) / 6;
  const edge = limbIntensity(limb, 1, 0.02);
  return { outer: 1.6 + 0.7 * hot, amplitude: Math.min(0.24, Math.max(0.04, 0.6 * 0.75 * mean)) * glowDiscLevel(input.family, t),
    limbFill: 0.35 * Math.max(0, 1 - edge / Math.max(mean, 1e-6)) };
}

/**
 * Radial profile (CPU reference of the GLSL in rendering/stellarGlow.ts): r in stellar radii from
 * the centre. A steep inner core plus a broad halo, windowed by (1 - x^2)^2 so value AND slope reach
 * zero at `outer`. Inside the photosphere (r < 1) the star itself hides the halo.
 */
export function stellarGlowProfile(spec: StellarGlowSpec, r: number): number {
  if (r >= spec.outer) return 0;
  // Over the disc: only the outermost 4 % of the radius, ramping in (overlaps the dark extreme limb).
  const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  // The quad sits at the star's centre plane: over the disc the photosphere hides it (value only
  // matters in the ~1 % facet gap of the tessellated silhouette). limbFill is no longer used.
  const inner = ss(0.975, 0.985, r);
  if (r < 1) return spec.amplitude * inner;
  const x = (r - 1) / (spec.outer - 1);
  const window = (1 - x * x) ** 2;
  return spec.amplitude * (0.75 * Math.exp(-7 * x) + 0.25 * Math.exp(-2.2 * x)) * window * inner;
}

/** Neutron-star glare (white dwarfs keep 0.3 over 2.6 radii): sixth pass C1, tight and intense. */
export const NEUTRON_GLARE_AMPLITUDE = 1.3;
export const NEUTRON_GLARE_OUTER = 1.6;
