/**
 * Exact Elite journal `StarType` literals for the S-type, Carbon and
 * Wolf–Rayet families (journal star-description appendix). Matching is on the
 * WHOLE trimmed string, case-insensitively, before any first-letter fallback:
 * `WC` is a Wolf–Rayet carbon-sequence star, never a cool carbon giant; `MS`
 * is an M/S transition star, never an ordinary M; `CHd` is not `CH`; and
 * unsupported strings such as `SC` stay unclassified rather than guessed.
 */
export const S_TYPE_CODES = ['MS', 'S'] as const;
export const CARBON_CODES = ['CS', 'C', 'CN', 'CJ', 'CH', 'CHd'] as const;
export const WOLF_RAYET_CODES = ['W', 'WN', 'WNC', 'WC', 'WO'] as const;
export type SStarCode = typeof S_TYPE_CODES[number];
export type CarbonCode = typeof CARBON_CODES[number];
export type WolfRayetCode = typeof WOLF_RAYET_CODES[number];
export type UnusualStellarCode = SStarCode | CarbonCode | WolfRayetCode;
export type UnusualStellarGroup = 'S-type' | 'Carbon' | 'Wolf-Rayet';

const EXACT = new Map<string, { group: UnusualStellarGroup; code: UnusualStellarCode }>([
  ...S_TYPE_CODES.map(code => [code.toUpperCase(), { group: 'S-type' as const, code }] as const),
  ...CARBON_CODES.map(code => [code.toUpperCase(), { group: 'Carbon' as const, code }] as const),
  ...WOLF_RAYET_CODES.map(code => [code.toUpperCase(), { group: 'Wolf-Rayet' as const, code }] as const)
]);

export function unusualStellarClass(starType: string | null | undefined): { group: UnusualStellarGroup; code: UnusualStellarCode } | null {
  if (typeof starType !== 'string') return null;
  return EXACT.get(starType.trim().toUpperCase()) ?? null;
}

/** Classifier swatch colours: restrained, original, NOT measured photometry.
 * Cool S/carbon giants are amber-red to deep copper; Wolf–Rayet blue-white. */
export const UNUSUAL_APPEARANCE_COLORS: Readonly<Record<UnusualStellarCode, number>> = {
  MS: 0xe0784a, S: 0xd2804e,
  CS: 0xcf6a3e, C: 0xc4502e, CN: 0xb8442a, CJ: 0xbf4c30, CH: 0xd8743e, CHd: 0xe2924e,
  W: 0xd4e2ff, WN: 0xcfdcff, WNC: 0xd2deff, WC: 0xdae4ff, WO: 0xc8d6ff
};
