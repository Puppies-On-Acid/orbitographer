/**
 * Exact Elite journal `StarType` literals for white dwarfs (journal
 * star-description appendix): exactly these fifteen, and no others.
 *
 * Matching is on the WHOLE trimmed string, case-insensitively, before any
 * first-letter handling: `DO`/`DOV` are never an ordinary `O` star, `DQ` is
 * never a Carbon giant, `DX` is not the exotic `X`, and a subtype is never
 * collapsed into a generic `D`. Astronomically valid designations that the
 * Elite appendix does not list (`DZ`, `DBA`, `DQV`, ...) stay unclassified.
 *
 * The letters describe SPECTRAL absorption/atmosphere (hydrogen, helium,
 * ionised helium, carbon, metals, featureless) and, for the V codes, an
 * association with a class of pulsators. They are research interpretations
 * for original art, not observed facts about any individual journal star:
 * no measured abundance, field, period, amplitude, disk or companion follows.
 */
export const WHITE_DWARF_CODES = ['D', 'DA', 'DAB', 'DAO', 'DAZ', 'DAV', 'DB', 'DBZ', 'DBV', 'DO', 'DOV', 'DQ', 'DC', 'DCV', 'DX'] as const;
export type WhiteDwarfCode = typeof WHITE_DWARF_CODES[number];

/** Dominant spectral signature used by the approximate material model. */
export type WhiteDwarfAtmosphere = 'unspecified' | 'hydrogen' | 'hydrogen-helium' | 'hydrogen-ionized-helium'
  | 'helium' | 'ionized-helium' | 'carbon' | 'featureless' | 'uncertain';

export interface WhiteDwarfClass {
  code: WhiteDwarfCode;
  atmosphere: WhiteDwarfAtmosphere;
  /** Z suffix: detectable metal lines (pollution); never a metallic surface or a disk. */
  metals: boolean;
  /** V suffix: pulsator association; never a measured period or amplitude. */
  variable: boolean;
  name: string;
}

const SPEC: Readonly<Record<WhiteDwarfCode, Omit<WhiteDwarfClass, 'code'>>> = {
  D: { atmosphere: 'unspecified', metals: false, variable: false, name: 'white dwarf (unspecified spectral type)' },
  DA: { atmosphere: 'hydrogen', metals: false, variable: false, name: 'DA white dwarf (hydrogen lines)' },
  DAB: { atmosphere: 'hydrogen-helium', metals: false, variable: false, name: 'DAB white dwarf (hydrogen and neutral-helium lines)' },
  DAO: { atmosphere: 'hydrogen-ionized-helium', metals: false, variable: false, name: 'DAO white dwarf (hydrogen and ionised-helium lines)' },
  DAZ: { atmosphere: 'hydrogen', metals: true, variable: false, name: 'DAZ white dwarf (hydrogen lines with metal pollution)' },
  DAV: { atmosphere: 'hydrogen', metals: false, variable: true, name: 'DAV white dwarf (hydrogen-line pulsator class)' },
  DB: { atmosphere: 'helium', metals: false, variable: false, name: 'DB white dwarf (neutral-helium lines)' },
  DBZ: { atmosphere: 'helium', metals: true, variable: false, name: 'DBZ white dwarf (helium lines with metal pollution)' },
  DBV: { atmosphere: 'helium', metals: false, variable: true, name: 'DBV white dwarf (helium-line pulsator class)' },
  DO: { atmosphere: 'ionized-helium', metals: false, variable: false, name: 'DO white dwarf (ionised-helium lines)' },
  DOV: { atmosphere: 'ionized-helium', metals: false, variable: true, name: 'DOV white dwarf (hot ionised-helium pulsator class)' },
  DQ: { atmosphere: 'carbon', metals: false, variable: false, name: 'DQ white dwarf (carbon features)' },
  DC: { atmosphere: 'featureless', metals: false, variable: false, name: 'DC white dwarf (featureless continuum)' },
  DCV: { atmosphere: 'featureless', metals: false, variable: true, name: 'DCV white dwarf (variable featureless class)' },
  DX: { atmosphere: 'uncertain', metals: false, variable: false, name: 'DX white dwarf (unclassified spectral features)' }
};
const EXACT = new Map<string, WhiteDwarfClass>(WHITE_DWARF_CODES.map(code => [code.toUpperCase(), { code, ...SPEC[code] }]));

export function whiteDwarfClass(starType: string | null | undefined): WhiteDwarfClass | null {
  if (typeof starType !== 'string') return null;
  return EXACT.get(starType.trim().toUpperCase()) ?? null;
}

/** One restrained classifier swatch for every white dwarf (neutral white):
 * visible colour is led by the recorded temperature, not by the suffix. */
export const WHITE_DWARF_APPEARANCE_COLOR = 0xe8eefa;

/**
 * Fifth pass E1 (owner decision 2026-12-15): light bending at a white dwarf's limb is real but tiny.
 * Deflection of a ray grazing a mass M of radius R, weak-field general relativity: 4GM / (R c^2)
 * radians = 2 r_s / R (the Sun: 1.75 arcsec, Eddington 1919; the prompt's "2GM/(Rc^2)" is the
 * Newtonian half), from the RECORDED StellarMass (solar masses) and Radius (metres); null when either
 * is missing. ~0.01 degrees for a typical white dwarf, far below anything a display can show, so no
 * lens is ever drawn for them.
 */
export const SOLAR_GM_M3_S2 = 1.32712440018e20;
export const LIGHT_SPEED_M_S = 299792458;
export function limbLightBendingDeg(massSolar: number | null, radiusMetres: number | null): number | null {
  if (massSolar === null || radiusMetres === null || !(massSolar > 0) || !(radiusMetres > 0)) return null;
  return (4 * SOLAR_GM_M3_S2 * massSolar / (radiusMetres * LIGHT_SPEED_M_S * LIGHT_SPEED_M_S)) * 180 / Math.PI;
}
