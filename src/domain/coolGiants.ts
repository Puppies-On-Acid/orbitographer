/**
 * Exact Elite journal `StarType` literals for the cool evolved giants
 * (journal star-description appendix): `K_OrangeGiant`, `M_RedGiant` and
 * `M_RedSuperGiant`.
 *
 * Matching is on the WHOLE trimmed string, case-insensitively, and happens
 * before any first-letter fallback: a K giant is never an ordinary `K` dwarf,
 * an M giant is never an `M` dwarf (nor `MS`/S-type), and a red supergiant is
 * never collapsed into `M_RedGiant`. Near misses (`K_OrangeSuperGiant`,
 * `M_RedGiants`, `M_Giant`, ...) stay unclassified rather than guessed. The
 * code says nothing measured about evolutionary stage, pulsation, dust or
 * mass loss; `Subclass`, `Luminosity` (a class, not watts), temperature,
 * radius, mass and signed rotation are carried separately from the Scan, and
 * remain unknown when absent.
 */
export const COOL_GIANT_CODES = ['K_OrangeGiant', 'M_RedGiant', 'M_RedSuperGiant'] as const;
export type CoolGiantCode = typeof COOL_GIANT_CODES[number];

export interface CoolGiantClass {
  code: CoolGiantCode;
  /** Spectral letter of the family, for display only (never an MK code). */
  spectral: 'K' | 'M';
  /** Giant or supergiant, from the literal itself (not a measured class). */
  size: 'giant' | 'supergiant';
  name: string;
}

const NAMES: Readonly<Record<CoolGiantCode, Omit<CoolGiantClass, 'code'>>> = {
  K_OrangeGiant: { spectral: 'K', size: 'giant', name: 'K orange giant' },
  M_RedGiant: { spectral: 'M', size: 'giant', name: 'M red giant' },
  M_RedSuperGiant: { spectral: 'M', size: 'supergiant', name: 'M red supergiant' }
};
const EXACT = new Map<string, CoolGiantClass>(COOL_GIANT_CODES.map(code => [code.toUpperCase(), { code, ...NAMES[code] }]));

export function coolGiantClass(starType: string | null | undefined): CoolGiantClass | null {
  if (typeof starType !== 'string') return null;
  return EXACT.get(starType.trim().toUpperCase()) ?? null;
}

/** Classifier swatch colours: restrained, original, NOT measured photometry.
 * Distinct from the ordinary K/M swatches: K giant golden-orange, M giant
 * deep red-orange, red supergiant crimson/orange-red. */
export const COOL_GIANT_APPEARANCE_COLORS: Readonly<Record<CoolGiantCode, number>> = {
  K_OrangeGiant: 0xffb866,
  M_RedGiant: 0xff7a4c,
  M_RedSuperGiant: 0xf05a38
};
