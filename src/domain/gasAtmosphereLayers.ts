import { RGB_WAVELENGTHS_M } from './atmosphereOptics.ts';
import type { Rgb } from './atmosphereOptics.ts';
import type { GasClassKey, GasGiantFacts } from './gasGiantPhysics.ts';

/**
 * Issue #102: variable, scientifically motivated candidate condensate decks.
 *
 * INDEPENDENT of the seven Elite appearance rungs (`greenGasGiant.ts`): those
 * are a game colour ladder, not measured cloud levels. Elite records no
 * pressure–temperature profile, cloud altitude, particle size, wind or trace
 * abundance for giants, so every deck here is a CANDIDATE under explicit
 * assumptions, each labelled:
 *
 *  ASSUMED profile: the recorded SurfaceTemperature is taken as the temperature
 *    at the 1 bar reference level (a convention, not a recorded profile). Below
 *    0.3 bar the column follows a dry adiabat T = T1 (P / 1 bar)^kappa with
 *    kappa = R / c_p of the (recorded or proxy) composition; above 0.3 bar it is
 *    isothermal (a simple radiative upper atmosphere; Jupiter-like T(0.3)/T(1)
 *    ~ 0.7). Deep radiative zones of strongly irradiated giants, H2 ortho/para
 *    and vibrational heat capacity, moist adiabats and inter-deck depletion of
 *    O, S, Mg/Si are NOT modelled (gas-decks-2 limitations).
 *  ABUNDANCE BASIS: the class proxy hydrogen 73.5 / helium 26.5 (also the
 *    split the game records for most giants) is used as the mixing ratio, as
 *    in gas-physics-1; whether the game's percentages are by mass or by mole is
 *    undocumented (a ~10 % uncertainty in mean molar mass). Solar condensable
 *    fractions are order of magnitude (about a factor 2).
 *  ASSUMED abundances: solar-composition condensable mole fractions (Lodders
 *    2020 order of magnitude), scaled by the column's hydrogen fraction; a
 *    RECORDED water/ammonia/methane share replaces the assumed value.
 *  CONDENSATION (literature fits, P in bar):
 *    NH4SH  10^4/T = 49.18 - 4.225 log P            Lodders & Fegley 2024 (arXiv:2410.11138), solar
 *    Na2S   10^4/T = 10.045 - 0.72 log P            Morley et al. 2012 Eq. 13 (Visscher et al. 2006)
 *    KCl    10^4/T = 12.479 - 0.879 log P           Morley et al. 2012 Eq. 20
 *    ZnS    10^4/T = 12.527 - 0.63 log P            Morley et al. 2012 Eq. 16
 *    MnS    10^4/T = 7.447 - 0.42 log P             Morley et al. 2012 Eq. 10
 *    Cr     10^4/T = 6.576 - 0.486 log P            Morley et al. 2012 Eq. 7
 *    MgSiO3 10^4/T = 6.26 - 0.35 log P              Visscher, Lodders & Fegley 2010 Eq. 20
 *    Mg2SiO4 10^4/T = 5.89 - 0.37 log P             Visscher, Lodders & Fegley 2010 Eq. 18
 *    Fe     10^4/T = 5.44 - 0.48 log P              Visscher, Lodders & Fegley 2010 Eq. 2
 *    (all at [Fe/H] = 0: the fits ignore the column's actual abundance). H2O,
 *    NH3 and CH4 use partial-pressure saturation with Clausius–Clapeyron
 *    vapour pressures anchored at their triple points (constant latent heats;
 *    no condensation above the critical temperature).
 *  ILLUSTRATIVE optics: cloud mass column (condensable column at the deck base
 *    divided by 1 + f_sed, f_sed = 3), effective particle radius, particle
 *    density and single-scattering albedo per species; tau = 3 Q m / (4 rho r)
 *    with Q = 2 at visible wavelengths, tau(lambda) ∝ lambda^-alpha.
 *
 * No measured wind, cloud altitude, trace abundance or biological process is
 * invented: life-bearing classes use their abiotic analogue's physics.
 */
export const GAS_DECK_MODEL_VERSION = 'gas-decks-2';

export type CondensateSpecies = 'CH4' | 'NH3' | 'NH4SH' | 'H2O' | 'KCl' | 'ZnS' | 'Na2S' | 'MnS' | 'Cr' | 'MgSiO3' | 'Mg2SiO4' | 'Fe';

interface SpeciesData {
  label: string;
  /** Molar mass (g/mol) of the condensing material. */
  molarMass: number;
  /** Assumed solar mole fraction of the limiting gas (relative to H2-dominated gas). */
  solarFraction: number;
  /** Condensation rule. */
  rule: { kind: 'fit'; a: number; b: number }
    | { kind: 'clausius'; tripleK: number; triplePa: number; sublimationJ: number; vaporizationJ: number; criticalK: number };
  /** Illustrative particle properties. */
  radiusM: number; densityKgM3: number; albedo: Rgb; angstrom: number;
}

const R_GAS = 8.314462618;
/** All abundances ASSUMED solar order of magnitude; optics ILLUSTRATIVE. */
export const CONDENSATES: Readonly<Record<CondensateSpecies, SpeciesData>> = {
  CH4: { label: 'Methane ice', molarMass: 16.04, solarFraction: 5.6e-4,
    rule: { kind: 'clausius', tripleK: 90.69, triplePa: 11696, sublimationJ: 9700, vaporizationJ: 8200, criticalK: 190.6 },
    radiusM: 20e-6, densityKgM3: 520, albedo: [0.99, 0.99, 0.995], angstrom: 0.1 },
  NH3: { label: 'Ammonia ice', molarMass: 17.03, solarFraction: 1.4e-4,
    rule: { kind: 'clausius', tripleK: 195.4, triplePa: 6060, sublimationJ: 31200, vaporizationJ: 23400, criticalK: 405.4 },
    radiusM: 5e-6, densityKgM3: 820, albedo: [0.995, 0.995, 0.99], angstrom: 0.3 },
  NH4SH: { label: 'Ammonium hydrosulfide', molarMass: 51.11, solarFraction: 3.0e-5,
    rule: { kind: 'fit', a: 49.18, b: 4.225 }, radiusM: 5e-6, densityKgM3: 1170, albedo: [0.98, 0.95, 0.88], angstrom: 0.3 },
  H2O: { label: 'Water ice/droplets', molarMass: 18.02, solarFraction: 1.0e-3,
    rule: { kind: 'clausius', tripleK: 273.16, triplePa: 611.657, sublimationJ: 51059, vaporizationJ: 45050, criticalK: 647.1 },
    radiusM: 20e-6, densityKgM3: 920, albedo: [0.999, 0.999, 0.999], angstrom: 0.1 },
  KCl: { label: 'Potassium chloride', molarMass: 74.55, solarFraction: 1.2e-7,
    rule: { kind: 'fit', a: 12.479, b: 0.879 }, radiusM: 5e-6, densityKgM3: 1990, albedo: [0.999, 0.999, 0.998], angstrom: 0.4 },
  ZnS: { label: 'Zinc sulfide', molarMass: 97.47, solarFraction: 4.0e-8,
    rule: { kind: 'fit', a: 12.527, b: 0.63 }, radiusM: 5e-6, densityKgM3: 4090, albedo: [0.97, 0.96, 0.9], angstrom: 0.4 },
  Na2S: { label: 'Sodium sulfide', molarMass: 78.04, solarFraction: 1.0e-6,
    rule: { kind: 'fit', a: 10.045, b: 0.72 }, radiusM: 5e-6, densityKgM3: 1860, albedo: [0.95, 0.9, 0.85], angstrom: 0.4 },
  MnS: { label: 'Manganese sulfide', molarMass: 87.0, solarFraction: 3.3e-7,
    rule: { kind: 'fit', a: 7.447, b: 0.42 }, radiusM: 5e-6, densityKgM3: 4000, albedo: [0.9, 0.85, 0.8], angstrom: 0.4 },
  Cr: { label: 'Chromium', molarMass: 52.0, solarFraction: 4.4e-7,
    rule: { kind: 'fit', a: 6.576, b: 0.486 }, radiusM: 5e-6, densityKgM3: 7190, albedo: [0.55, 0.55, 0.55], angstrom: 0.4 },
  MgSiO3: { label: 'Enstatite (MgSiO₃)', molarMass: 100.39, solarFraction: 3.2e-5,
    rule: { kind: 'fit', a: 6.26, b: 0.35 }, radiusM: 10e-6, densityKgM3: 3200, albedo: [0.999, 0.995, 0.99], angstrom: 0.2 },
  Mg2SiO4: { label: 'Forsterite (Mg₂SiO₄)', molarMass: 140.69, solarFraction: 1.6e-5,
    rule: { kind: 'fit', a: 5.89, b: 0.37 }, radiusM: 10e-6, densityKgM3: 3270, albedo: [0.999, 0.995, 0.99], angstrom: 0.2 },
  Fe: { label: 'Iron', molarMass: 55.85, solarFraction: 2.9e-5,
    rule: { kind: 'fit', a: 5.44, b: 0.48 }, radiusM: 10e-6, densityKgM3: 7870, albedo: [0.5, 0.48, 0.45], angstrom: 0.2 }
};
/** Upper-atmosphere first: the order clouds stack in a cooling column. */
export const CONDENSATE_ORDER: readonly CondensateSpecies[] = ['CH4', 'NH3', 'NH4SH', 'H2O', 'KCl', 'ZnS', 'Na2S', 'MnS', 'Cr', 'MgSiO3', 'Mg2SiO4', 'Fe'];

/** Modelled pressure range (bar); decks outside are reported as out of range. */
export const DECK_PRESSURE_RANGE: readonly [number, number] = [1e-4, 300];
export const TROPOPAUSE_BAR = 0.3;
/** ILLUSTRATIVE cap on the condensable fraction feeding a deck's cloud mass
 * when the condensable is the BULK gas (water giants): without a moist
 * adiabat the trace-gas column estimate would suspend much of the atmosphere. */
export const BULK_CLOUD_FRACTION_CAP = 0.01;
/** ILLUSTRATIVE sedimentation efficiency (Ackerman & Marley 2001 style). */
export const F_SED = 3;
/** ILLUSTRATIVE: effective cloud top relative to the deck base pressure. */
export const CLOUD_TOP_FRACTION = 0.5;
/** Display bounds of the reflecting level (bar). */
export const REFLECTING_LEVEL_LIMITS: readonly [number, number] = [0.05, 10];

const HEAT_CAPACITY_R: Readonly<Record<string, number>> = { hydrogen: 3.5, helium: 2.5, water: 4, methane: 4, ammonia: 4.5 };
const RECORDED_CONDENSABLE: Partial<Record<CondensateSpecies, string>> = { H2O: 'water', NH3: 'ammonia', CH4: 'methane' };

export interface CondensateDeck {
  species: CondensateSpecies;
  label: string;
  /** Pressure (bar) and temperature (K) of the candidate deck base. */
  basePressureBar: number;
  baseTemperatureK: number;
  /** Illustrative visible optical depth at 550 nm and per R, G, B. */
  tau550: number;
  tauRgb: Rgb;
  albedo: Rgb;
  /** Where the limiting abundance came from. */
  abundanceSource: 'recorded' | 'class proxy' | 'assumed solar';
}

export interface GasDeckModel {
  version: typeof GAS_DECK_MODEL_VERSION;
  /** Adiabatic exponent R/c_p used for the assumed profile. */
  kappa: number;
  /** Temperature of the assumed isothermal upper atmosphere (K). */
  upperTemperatureK: number;
  /** Candidate decks inside the modelled range, top (lowest pressure) first. */
  decks: CondensateDeck[];
  /** Species that would condense only outside the modelled pressure range. */
  outOfRange: CondensateSpecies[];
  /** Effective reflecting level (bar) and its source. */
  reflectingLevelBar: number;
  reflectingSource: 'deck' | 'class analogue';
  /** Index into `decks` of the first optically thick deck, or -1. */
  topDeck: number;
  notes: string[];
}

/** Assumed profile: adiabat below the tropopause, isothermal above. */
export function profileTemperature(t1: number, kappa: number, pressureBar: number): number {
  return t1 * Math.pow(Math.max(pressureBar, TROPOPAUSE_BAR), kappa);
}

function saturationPa(rule: Extract<SpeciesData['rule'], { kind: 'clausius' }>, t: number): number {
  const latent = t < rule.tripleK ? rule.sublimationJ : rule.vaporizationJ;
  return rule.triplePa * Math.exp(-latent / R_GAS * (1 / t - 1 / rule.tripleK));
}

/** True when the species is condensed at (P, T) for mole fraction x. */
export function saturated(species: CondensateSpecies, pressureBar: number, temperatureK: number, fraction: number): boolean {
  const rule = CONDENSATES[species].rule;
  if (rule.kind === 'fit') return temperatureK <= 1e4 / (rule.a - rule.b * Math.log10(pressureBar));
  if (temperatureK >= rule.criticalK) return false;
  return fraction * pressureBar * 1e5 >= saturationPa(rule, temperatureK);
}

/** Saturation mixing ratio of a Clausius species at (P, T); null for fits. */
export function saturationFraction(species: CondensateSpecies, pressureBar: number, temperatureK: number): number | null {
  const rule = CONDENSATES[species].rule;
  if (rule.kind !== 'clausius' || temperatureK >= rule.criticalK) return null;
  return saturationPa(rule, temperatureK) / (pressureBar * 1e5);
}

/**
 * Cloud base: the deepest saturated level (bisection in log P). Saturation is
 * strongest AT the tropopause: above it the column is isothermal while the
 * partial pressure (and a fit's condensation temperature) falls with height,
 * so a species unsaturated at the tropopause condenses nowhere above it
 * (gas-decks-1 tested 1e-4 bar and missed such decks; Gemini R3 finding).
 */
function deckBase(species: CondensateSpecies, t1: number, kappa: number, fraction: number): number | 'below' | null {
  const [, hi] = DECK_PRESSURE_RANGE, lo = TROPOPAUSE_BAR;
  const sat = (p: number) => saturated(species, p, profileTemperature(t1, kappa, p), fraction);
  const top = sat(lo), bottom = sat(hi);
  if (!top) return null;          // unsaturated at the tropopause: no deck anywhere in the column
  if (bottom) return 'below';     // saturated everywhere: the base lies deeper than modelled
  let a = Math.log10(lo), b = Math.log10(hi);
  for (let i = 0; i < 60; i++) { const m = (a + b) / 2; if (sat(10 ** m)) a = m; else b = m; }
  return 10 ** a;
}

export function gasDeckModel(facts: GasGiantFacts, classDeckBar: number): GasDeckModel | null {
  const t1 = facts.temperatureK, gravity = facts.gravity;
  if (t1 === null || !(t1 > 0)) return null;
  const notes: string[] = [];
  const composition = Object.entries(facts.composition).map(([name, percent]) => [name, percent / 100] as const);
  const cp = composition.reduce((sum, [name, x]) => sum + x * (HEAT_CAPACITY_R[name] ?? 3.5), 0);
  const kappa = 1 / Math.max(cp, 1);
  const hydrogen = facts.composition.hydrogen ?? 0;
  const hydrogenScale = Math.min(1, hydrogen / 73.5);
  const decks: CondensateDeck[] = [];
  const outOfRange: CondensateSpecies[] = [];
  for (const species of CONDENSATE_ORDER) {
    const data = CONDENSATES[species];
    const recordedName = RECORDED_CONDENSABLE[species];
    // A recorded (or flagged class-proxy) share of the condensing gas replaces
    // the assumed solar abundance; it is treated as the deep mixing ratio.
    const listed = recordedName && (facts.composition[recordedName] ?? 0) > 0 ? facts.composition[recordedName] / 100 : null;
    const source: CondensateDeck['abundanceSource'] = listed === null ? 'assumed solar'
      : facts.compositionSource === 'recorded' ? 'recorded' : 'class proxy';
    const fraction = listed ?? data.solarFraction * hydrogenScale;
    if (!(fraction > 0)) continue;
    const base = deckBase(species, t1, kappa, fraction);
    if (base === null) continue;
    if (base === 'below') { outOfRange.push(species); continue; }
    const baseT = profileTemperature(t1, kappa, base);
    let tau550 = 0;
    if (gravity !== null && gravity > 0) {
      const cloudFraction = Math.min(fraction, BULK_CLOUD_FRACTION_CAP);
      if (fraction > BULK_CLOUD_FRACTION_CAP) notes.push(data.label + ' is a bulk constituent (' + (100 * fraction).toPrecision(3)
        + ' %): moist-adiabat physics is not modelled and its cloud mass is capped (illustrative).');
      const column = cloudFraction * (data.molarMass / Math.max(facts.meanMolarMass, 1)) * base * 1e5 / gravity / (1 + F_SED);
      tau550 = 3 * 2 * column / (4 * data.densityKgM3 * data.radiusM);
    }
    const tauRgb = RGB_WAVELENGTHS_M.map(w => tau550 * (w / 550e-9) ** -data.angstrom) as unknown as Rgb;
    decks.push({ species, label: data.label, basePressureBar: base, baseTemperatureK: baseT, tau550, tauRgb, albedo: data.albedo,
      abundanceSource: source });
  }
  decks.sort((a, b) => a.basePressureBar - b.basePressureBar);
  const topDeck = decks.findIndex(deck => deck.tau550 >= 1);
  let reflectingLevelBar = classDeckBar, reflectingSource: GasDeckModel['reflectingSource'] = 'class analogue';
  if (topDeck >= 0) {
    const [lo, hi] = REFLECTING_LEVEL_LIMITS;
    reflectingLevelBar = Math.min(hi, Math.max(lo, decks[topDeck].basePressureBar * CLOUD_TOP_FRACTION));
    reflectingSource = 'deck';
  }
  const upper = t1 * Math.pow(TROPOPAUSE_BAR, kappa);
  notes.unshift('Assumed profile: SurfaceTemperature ' + t1.toPrecision(4) + ' K taken at 1 bar; dry adiabat (κ = ' + kappa.toFixed(3)
    + ') below ' + TROPOPAUSE_BAR + ' bar, isothermal ' + upper.toPrecision(3) + ' K above. Not a recorded temperature profile.');
  if (gravity === null) notes.push('Surface gravity unknown: candidate deck optical depths cannot be estimated.');
  if (outOfRange.length) notes.push('Condensates whose base lies deeper than ' + DECK_PRESSURE_RANGE[1] + ' bar (not modelled): '
    + outOfRange.map(s => CONDENSATES[s].label).join(', ') + '.');
  notes.push(topDeck >= 0 ? 'Effective reflecting level ' + reflectingLevelBar.toPrecision(2) + ' bar from the '
    + decks[topDeck].label.toLowerCase() + ' candidate deck (illustrative cloud top at ' + CLOUD_TOP_FRACTION + ' × base pressure, bounded to '
    + REFLECTING_LEVEL_LIMITS.join('–') + ' bar for display).'
    : 'No optically thick candidate deck in range: class-analogue reflecting level ' + classDeckBar + ' bar (illustrative).');
  return { version: GAS_DECK_MODEL_VERSION, kappa, upperTemperatureK: upper, decks, outOfRange, reflectingLevelBar, reflectingSource, topDeck, notes };
}

/** Helper for summaries: decks of a class at a representative temperature. */
export function describeDeck(deck: CondensateDeck): string {
  return deck.label + ' ~' + deck.basePressureBar.toPrecision(2) + ' bar, ' + Math.round(deck.baseTemperatureK) + ' K, τ≈'
    + (deck.tau550 >= 100 ? '>100' : deck.tau550.toPrecision(2)) + ' (' + deck.abundanceSource
    + (deck.abundanceSource === 'assumed solar' ? ' abundance' : ' mixing ratio') + '; illustrative optical depth)';
}

/**
 * Cold trap: above a water or methane deck at/below the reflecting level, the
 * vapour is limited to its saturation mixing ratio there, not the deep value.
 * Returned fractions (0-1) replace the deep share in the column absorption.
 */
export function coldTrappedAbsorbers(model: GasDeckModel, facts: Pick<GasGiantFacts, 'temperatureK'>): { water?: number; methane?: number } {
  const t1 = facts.temperatureK;
  if (t1 === null || !(t1 > 0)) return {};
  const out: { water?: number; methane?: number } = {};
  // The trap is the minimum saturation mixing ratio, reached at the tropopause
  // (isothermal above, pressure falling): never evaluate it above that level.
  const level = Math.max(model.reflectingLevelBar, TROPOPAUSE_BAR), t = profileTemperature(t1, model.kappa, level);
  for (const [species, key] of [['H2O', 'water'], ['CH4', 'methane']] as const) {
    const deck = model.decks.find(d => d.species === species);
    // A base deeper than the modelled range is still a deck below the reflecting level.
    const deep = model.outOfRange.includes(species);
    if (!deep && (!deck || deck.basePressureBar < model.reflectingLevelBar)) continue;
    const x = saturationFraction(species, level, t);
    if (x !== null) out[key] = Math.min(1, Math.max(0, x));
  }
  return out;
}
export type { GasClassKey };
