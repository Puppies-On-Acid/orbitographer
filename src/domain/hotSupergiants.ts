/**
 * Exact Elite journal `StarType` literals for the hot/intermediate evolved
 * supergiants (journal star-description appendix): `A_BlueWhiteSuperGiant`,
 * `B_BlueWhiteSuperGiant` and `F_WhiteSuperGiant`.
 *
 * Matching is on the WHOLE trimmed string, case-insensitively, and happens
 * before any first-letter fallback: an A supergiant is never an ordinary `A`
 * (and `AeBe` is not either). Near misses (`A_BlueWhiteGiant`, `B_SuperGiant`,
 * `F_BlueWhiteSuperGiant`, ...) stay unclassified rather than guessed. The
 * code says nothing measured about luminosity, wind or variability; `Subclass`,
 * `Luminosity` (a class, not watts), temperature, radius, mass and signed
 * rotation are carried separately from the Scan, and remain unknown when absent.
 */
export const HOT_SUPERGIANT_CODES = ['A_BlueWhiteSuperGiant', 'B_BlueWhiteSuperGiant', 'F_WhiteSuperGiant'] as const;
export type HotSupergiantCode = typeof HOT_SUPERGIANT_CODES[number];

export interface HotSupergiantClass {
  code: HotSupergiantCode;
  /** Spectral letter of the family, for display only (never an MK code). */
  spectral: 'A' | 'B' | 'F';
  name: string;
}

const NAMES: Readonly<Record<HotSupergiantCode, Omit<HotSupergiantClass, 'code'>>> = {
  A_BlueWhiteSuperGiant: { spectral: 'A', name: 'A blue-white supergiant' },
  B_BlueWhiteSuperGiant: { spectral: 'B', name: 'B blue-white supergiant' },
  F_WhiteSuperGiant: { spectral: 'F', name: 'F white supergiant' }
};
const EXACT = new Map<string, HotSupergiantClass>(HOT_SUPERGIANT_CODES.map(code => [code.toUpperCase(), { code, ...NAMES[code] }]));

export function hotSupergiantClass(starType: string | null | undefined): HotSupergiantClass | null {
  if (typeof starType !== 'string') return null;
  return EXACT.get(starType.trim().toUpperCase()) ?? null;
}

/** Classifier swatch colours: restrained, original, NOT measured photometry.
 * Distinct from the ordinary A/B/F swatches: A cool white with a faint blue
 * cast, B blue-white, F ivory/cream. */
export const HOT_SUPERGIANT_APPEARANCE_COLORS: Readonly<Record<HotSupergiantCode, number>> = {
  A_BlueWhiteSuperGiant: 0xe6edff,
  B_BlueWhiteSuperGiant: 0xc2d4ff,
  F_WhiteSuperGiant: 0xfcecd0
};
