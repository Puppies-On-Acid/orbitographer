import { BLACKBODY_COLOR_MANIFEST, BLACKBODY_COLOR_TABLE } from './blackbodyColorTable.ts';
import type { StellarFamily } from './materialCatalog.ts';

/**
 * The visible display colour
 * of a star follows its RECORDED temperature. Chromaticity comes from the committed blackbody table
 * (Planck x CIE 1931 -> linear sRGB, max channel 1; scripts/issue-105/generate-color-table.mjs);
 * the display luminance is a smooth function of temperature only (fitted to the previously accepted
 * palettes), so brightness stays with the existing exposure and two stars at the same recorded
 * temperature get the same colour whatever their class. Physical luminosity and irradiance are
 * untouched (this is display colour only).
 *
 * Exceptions: L/T/Y and ultracool T Tauri stars keep their molecular-absorption palette (a
 * blackbody is a poor visible proxy there); carbon, S/MS and Wolf-Rayet stars take a SUBTLE
 * spectral adjustment on top of the blackbody base; black holes and neutron stars are excluded.
 * The class palette is only a labelled fallback when the temperature is missing or invalid.
 */
export type ColorBasis = 'recorded-temperature' | 'class-palette-fallback' | 'molecular-palette' | 'not-a-photosphere';

const LOG_MIN = Math.log(BLACKBODY_COLOR_MANIFEST.temperatureMinK), LOG_MAX = Math.log(BLACKBODY_COLOR_MANIFEST.temperatureMaxK);

/** Linear-sRGB blackbody chromaticity (max channel 1), log-T interpolation, clamped to the table. */
export function blackbodyChromaticity(temperatureK: number): [number, number, number] {
  const n = BLACKBODY_COLOR_MANIFEST.samples;
  const f = Math.min(Math.max((Math.log(Math.max(temperatureK, 1)) - LOG_MIN) / (LOG_MAX - LOG_MIN), 0), 1) * (n - 1);
  const i = Math.min(Math.floor(f), n - 2), w = f - i, t = BLACKBODY_COLOR_TABLE;
  return [0, 1, 2].map(c => t[i * 3 + c] * (1 - w) + t[(i + 1) * 3 + c] * w) as [number, number, number];
}

/** Display luminance target by temperature (log-T piecewise linear through the former palettes' trend). */
const LUMINANCE: readonly [number, number][] = [[2000, 0.2], [2800, 0.24], [3300, 0.32], [4000, 0.45], [4600, 0.6], [5700, 0.8], [6700, 0.9],
  [9000, 0.9], [15000, 0.85], [40000, 0.75], [200000, 0.7]];
export function displayLuminance(temperatureK: number): number {
  const lt = Math.log(temperatureK);
  if (temperatureK <= LUMINANCE[0][0]) return LUMINANCE[0][1];
  for (let i = 1; i < LUMINANCE.length; i++) {
    const [t1, l1] = LUMINANCE[i];
    if (temperatureK <= t1) { const [t0, l0] = LUMINANCE[i - 1]; const w = (lt - Math.log(t0)) / (Math.log(t1) - Math.log(t0)); return l0 + (l1 - l0) * w; }
  }
  return LUMINANCE[LUMINANCE.length - 1][1];
}

/** Subtle molecular/emission-line adjustments on top of the blackbody base (multipliers, <= 18 %). */
export const SPECTRAL_ADJUSTMENT: Partial<Record<StellarFamily, readonly [number, number, number]>> = {
  // Carbon stars: C2/CN/CO bands remove green/blue light; CN strongest, CS (between S and C) weaker,
  // CH (population II, weaker bands) and CHd (hydrogen-deficient, few molecules) weakest.
  C: [1, 0.9, 0.83], CN: [1, 0.88, 0.8], CJ: [1, 0.9, 0.82], CS: [1, 0.93, 0.88], CH: [1, 0.95, 0.91], CHd: [1, 0.98, 0.96],
  // S/MS: ZrO (S) and TiO + ZrO (MS) bands.
  S: [1, 0.95, 0.91], MS: [1, 0.94, 0.9],
  // Wolf-Rayet: strong emission lines over a hot continuum; restrained per-code accents.
  W: [0.98, 0.99, 1], WN: [0.97, 0.99, 1], WNC: [0.98, 0.98, 1], WC: [1, 0.97, 1], WO: [0.95, 0.97, 1]
};

const MOLECULAR = new Set<string>(['L', 'T', 'Y']);
const NOT_A_PHOTOSPHERE = new Set<string>(['H', 'SupermassiveBlackHole', 'N']);
/**
 * Fourth pass A1: the chromaticity of an infinitely hot blackbody (Rayleigh-Jeans limit, B ~ lambda^-4;
 * CIE 1931 2-deg xy = (0.2399, 0.2342)) in linear sRGB relative to its blue channel. No display colour
 * may be bluer than this: a spectral accent is clamped to it.
 */
export const INFINITE_TEMPERATURE_RGB: readonly [number, number, number] = (() => {
  const x = 0.2399, y = 0.2342, X = x / y, Z = (1 - x - y) / y;
  const r = 3.2406 * X - 1.5372 - 0.4986 * Z, g = -0.9689 * X + 1.8758 + 0.0415 * Z, b = 0.0557 * X - 0.204 + 1.057 * Z;
  return [r / b, g / b, 1];
})();

const srgbByte = (linear: number) => {
  const c = Math.min(Math.max(linear, 0), 1);
  return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
};

/** Display colour (sRGB hex) and its basis. `ultracool`: an ST-TT-01 ultracool T Tauri star. */
export function stellarDisplayColor(family: StellarFamily, temperatureK: number | null, palette: number, ultracool = false): { hex: number; basis: ColorBasis } {
  if (NOT_A_PHOTOSPHERE.has(family)) return { hex: palette, basis: 'not-a-photosphere' };
  if (MOLECULAR.has(family) || ultracool) return { hex: palette, basis: 'molecular-palette' };
  if (temperatureK === null || !Number.isFinite(temperatureK) || temperatureK <= 0) return { hex: palette, basis: 'class-palette-fallback' };
  // Fourth pass A1 (owner decision 2026-12-15): the third pass's display saturation exponent is
  // reverted. Chromaticity is purely the blackbody of the recorded temperature (exposure carries
  // brightness): the exponent pushed O, B and Wolf-Rayet stars bluer than any blackbody can be and
  // Sun-like stars peach; strict colorimetry's "apricot" is correct for a 3,720 K K giant.
  const chroma = blackbodyChromaticity(temperatureK);
  const adjust = SPECTRAL_ADJUSTMENT[family] ?? [1, 1, 1];
  const rgb = chroma.map((c, i) => c * adjust[i]);
  // A spectral accent never pushes a colour past the infinite-temperature limit.
  if (rgb[2] >= rgb[0] && rgb[2] >= rgb[1]) for (const i of [0, 1]) rgb[i] = Math.max(rgb[i], INFINITE_TEMPERATURE_RGB[i] * rgb[2]);
  const max = Math.max(...rgb), luminance = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const scale = Math.min(displayLuminance(temperatureK) / Math.max(luminance, 1e-6), 1 / max);
  const [r, g, b] = rgb.map(c => srgbByte(c * scale));
  return { hex: (r << 16) | (g << 8) | b, basis: 'recorded-temperature' };
}

/**
 * Typical recorded-temperature ranges (K) per journal class (the ST-* reference ranges; broad
 * literature spans). Strip-based variants use their instability strips: DAV (ZZ Ceti), DBV (V777
 * Her), DOV (GW Vir). Families without a meaningful single range are absent (never flagged).
 */
export const CLASS_TEMPERATURE_RANGE_K: Partial<Record<StellarFamily, readonly [number, number]>> = {
  O: [30000, 52000], B: [10000, 31000], A: [7300, 10000], F: [6000, 7400], G: [5200, 6100], K: [3800, 5300], M: [2300, 3900],
  L: [1300, 2300], T: [500, 1350], Y: [250, 550], TTS: [2400, 6000], AeBe: [7300, 31000],
  W: [30000, 210000], WN: [30000, 140000], WNC: [40000, 140000], WC: [40000, 210000], WO: [100000, 250000],
  A_BlueWhiteSuperGiant: [7500, 10500], B_BlueWhiteSuperGiant: [10000, 31000], F_WhiteSuperGiant: [5800, 7600],
  K_OrangeGiant: [3800, 5200], M_RedGiant: [2500, 3900], M_RedSuperGiant: [3200, 4300],
  MS: [2600, 3800], S: [2600, 3800], C: [2000, 3600], CN: [2000, 3600], CJ: [2000, 3600], CS: [2600, 3700], CH: [4000, 5600], CHd: [5000, 8000],
  DAV: [10500, 13000], DBV: [22000, 31000], DOV: [75000, 200000]
};
export const ATYPICAL_MARGIN = 0.12;
export const ATYPICAL_TEMPERATURE_NOTE = 'Recorded temperature atypical for this class; colour follows the recorded value.';

/** True when a recorded temperature lies well outside its class's reference range (+/- 12 %). */
export function temperatureAtypical(family: StellarFamily, temperatureK: number | null): boolean {
  const range = CLASS_TEMPERATURE_RANGE_K[family];
  if (!range || temperatureK === null || !Number.isFinite(temperatureK) || temperatureK <= 0) return false;
  return temperatureK < range[0] * (1 - ATYPICAL_MARGIN) || temperatureK > range[1] * (1 + ATYPICAL_MARGIN);
}
