/**
 * Pre-M6 Stage 1: recorded planetary volcanism and volatile deposit stability.
 *
 * `parseVolcanism` keeps everything the journal's Scan `Volcanism` string
 * records, without guessing:
 *   - intensity  "minor" | "major" | unspecified (no word; NOT minor),
 *   - mechanism  "magma" | "geysers" (or unknown when absent),
 *   - substance  from the documented Elite vocabulary,
 * and the original string. It distinguishes an ABSENT field (unknown), an
 * explicit NONE ("" or "No volcanism"), a RECOGNISED type and an
 * UNRECOGNISED non-empty string. An unrecognised string never becomes rocky
 * magma or a volatile: it produces no deposit.
 *
 * Journal vocabulary (Frontier journal Scan event; the owner's journals
 * contain the starred forms, the rest are documented game values):
 *   <minor|major|-> <substance> <magma|geysers> volcanism, where
 *   magma:   rocky*, silicate, metallic*, water*, ammonia*, methane*,
 *            nitrogen*, sulphur dioxide
 *   geysers: silicate vapour*, water*, carbon dioxide*, ammonia, methane,
 *            nitrogen, helium
 *
 * `volatileDepositStability` decides whether a frozen deposit of a recorded
 * volatile can persist at the RECORDED surface conditions. It is a coarse,
 * documented phase/sublimation model (see `VOLATILES` and the design doc):
 *   - At or above the volatile's triple-point temperature no solid deposit is
 *     stable (it melts or sublimes).
 *   - Airless (recorded): equilibrium vapour pressure p_sat(T̄) at the recorded
 *     MEAN temperature, from Clausius–Clapeyron anchored at the triple point,
 *     compared with two documented thresholds: p_sat ≤ 1e-11 Pa → stable (net
 *     sublimation ≲ 1 m per Gyr for water ice); p_sat ≥ 1e-7 Pa → unstable (a
 *     millimetre-scale fresh frost is lost within centuries); between →
 *     uncertain (persistence depends on unrecorded deposition rate, albedo,
 *     regolith burial and cold traps).
 *   - A recorded atmosphere OF THAT VOLATILE (e.g. CO₂ frost under a CO₂
 *     atmosphere): stable when p_sat(T̄) ≤ recorded pressure (condensation at
 *     the mean temperature); uncertain when only the coldest zonal latitude
 *     reaches it; otherwise unstable.
 *   - Another recorded atmosphere: stable only if vacuum-stable; otherwise
 *     uncertain (the volatile's partial pressure is not recorded and an
 *     atmosphere slows sublimation).
 *   - Atmosphere not recorded: vacuum bands, but an unstable result is
 *     reported as uncertain (the missing atmosphere could change it).
 *   - Temperature not recorded: unknown (no frost is claimed).
 * The mean temperature does not resolve cold traps, seasons or day/night, so
 * every result is a global, illustrative-placement statement, not a map.
 */

export type VolcanismIntensity = 'minor' | 'unspecified' | 'major';
export type VolcanismMechanism = 'magma' | 'geysers' | 'unknown';
export type VolcanismSubstance = 'rocky' | 'silicate' | 'metallic' | 'water' | 'ammonia' | 'methane' |
  'nitrogen' | 'carbonDioxide' | 'sulphurDioxide' | 'helium';
/** Frozen-deposit-forming volatiles (helium has no solid phase at surface pressures). */
export type Volatile = 'water' | 'ammonia' | 'methane' | 'nitrogen' | 'carbonDioxide' | 'sulphurDioxide';

/**
 * - absent:       no Volcanism field (unknown; nothing is claimed)
 * - none:         explicitly recorded none ("" / "No volcanism")
 * - present:      a recognised substance + mechanism
 * - unrecognised: a non-empty string outside the known vocabulary
 */
export type VolcanismStatus = 'absent' | 'none' | 'present' | 'unrecognised';

/** Interpretation used for deposits (derived from the recorded parts). */
export type VolcanismFamily =
  | 'silicateMagma'    // rocky / silicate / metallic magma: solidified volcanic rock
  | 'silicateVapour'   // silicate vapour geysers: vent-associated mineral deposits, never lava
  | 'volatile'         // water, ammonia, methane, nitrogen, CO2, SO2 magma or geysers
  | 'noDeposit';       // helium geysers: no solid deposit at surface pressures

export interface RecordedVolcanism {
  status: VolcanismStatus;
  /** Exact journal string (null when the field is absent or not a string). */
  raw: string | null;
  intensity: VolcanismIntensity | null;
  mechanism: VolcanismMechanism | null;
  substance: VolcanismSubstance | null;
  family: VolcanismFamily | null;
}

const SUBSTANCES: ReadonlyArray<readonly [RegExp, VolcanismSubstance]> = [
  // Longest phrases first so "silicate vapour" is not read as "silicate".
  [/^silicate vapou?r$/, 'silicate'], [/^carbon dioxide$/, 'carbonDioxide'], [/^sul(ph|f)ur dioxide$/, 'sulphurDioxide'],
  [/^rocky$/, 'rocky'], [/^silicate$/, 'silicate'], [/^metallic$/, 'metallic'], [/^water$/, 'water'],
  [/^ammonia$/, 'ammonia'], [/^methane$/, 'methane'], [/^nitrogen$/, 'nitrogen'], [/^helium$/, 'helium']
];
const NONE_STRINGS = new Set(['', 'no volcanism', 'none']);

const ABSENT: RecordedVolcanism = { status: 'absent', raw: null, intensity: null, mechanism: null, substance: null, family: null };

function familyOf(substance: VolcanismSubstance, mechanism: 'magma' | 'geysers', vapour: boolean): VolcanismFamily | null {
  if (substance === 'helium') return mechanism === 'geysers' ? 'noDeposit' : null;
  if (substance === 'rocky' || substance === 'metallic') return mechanism === 'magma' ? 'silicateMagma' : null;
  if (substance === 'silicate') return mechanism === 'magma' && !vapour ? 'silicateMagma' : mechanism === 'geysers' ? 'silicateVapour' : null;
  return 'volatile';
}

/** Parse a journal Scan `Volcanism` value; never throws, never guesses. */
export function parseVolcanism(value: unknown): RecordedVolcanism {
  if (typeof value !== 'string') return ABSENT;
  const text = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (NONE_STRINGS.has(text)) return { status: 'none', raw: value, intensity: null, mechanism: null, substance: null, family: null };
  let rest = text.replace(/ volcanism$/, '');
  let intensity: VolcanismIntensity = 'unspecified';
  const lead = /^(minor|major) /.exec(rest);
  if (lead) { intensity = lead[1] as VolcanismIntensity; rest = rest.slice(lead[0].length); }
  const tail = / (magma|geysers?)$/.exec(rest);
  const mechanism: VolcanismMechanism = tail ? (tail[1] === 'magma' ? 'magma' : 'geysers') : 'unknown';
  const phrase = tail ? rest.slice(0, tail.index) : rest;
  const match = SUBSTANCES.find(([pattern]) => pattern.test(phrase));
  const substance = match ? match[1] : null;
  const family = substance && mechanism !== 'unknown' ? familyOf(substance, mechanism, /vapou?r/.test(phrase)) : null;
  if (!substance || mechanism === 'unknown' || !family) {
    return { status: 'unrecognised', raw: value, intensity, mechanism, substance, family: null };
  }
  return { status: 'present', raw: value, intensity, mechanism, substance, family };
}

/** Recorded rocky/silicate/metallic MAGMA: the only volcanism that justifies solidified volcanic rock. */
export const isSilicateMagma = (v: RecordedVolcanism) => v.status === 'present' && v.family === 'silicateMagma';

/**
 * Illustrative extent multiplier from the RECORDED intensity word (an ordinal,
 * not a rate): minor 0.6×, unspecified 1.0× (the pre-Stage-1 extent), major
 * 1.4×. Unspecified stays distinct from minor.
 */
export const INTENSITY_EXTENT: Readonly<Record<VolcanismIntensity, number>> = { minor: 0.6, unspecified: 1, major: 1.4 };

export const VOLCANISM_SUBSTANCE_LABEL: Readonly<Record<VolcanismSubstance, string>> = {
  rocky: 'rocky', silicate: 'silicate', metallic: 'metallic', water: 'water', ammonia: 'ammonia', methane: 'methane',
  nitrogen: 'nitrogen', carbonDioxide: 'carbon dioxide', sulphurDioxide: 'sulphur dioxide', helium: 'helium'
};

/** One-line recorded description, e.g. `"major silicate vapour geysers volcanism" (intensity major · geysers · silicate vapour)`. */
export function describeRecordedVolcanism(v: RecordedVolcanism): string {
  if (v.status === 'absent') return 'Volcanism not recorded (field absent): no volcanic deposits.';
  if (v.status === 'none') return 'No volcanism recorded.';
  const parts = 'intensity ' + v.intensity + ' · mechanism ' + v.mechanism + ' · substance ' +
    (v.substance ? (v.family === 'silicateVapour' ? 'silicate vapour' : VOLCANISM_SUBSTANCE_LABEL[v.substance]) : 'unrecognised');
  return 'Volcanism "' + v.raw!.trim() + '" (' + parts + ')' + (v.status === 'unrecognised'
    ? ': not in the known journal vocabulary, so no deposit is inferred.' : '.');
}

// ---------------------------------------------------------------------------
// Volatile deposit stability
// ---------------------------------------------------------------------------

const R_GAS = 8.314462618; // J/(mol K)

export interface VolatileConstants {
  label: string;
  /** Triple point: temperature (K) and pressure (Pa). */
  tripleK: number;
  triplePa: number;
  /** Mean enthalpy of sublimation below the triple point (J/mol), approximate. */
  sublimationJPerMol: number;
  /** Journal atmosphere key of the same substance (for the condensation test). */
  atmosphere: string;
}

/**
 * Triple points: NIST Chemistry WebBook values (H2O 273.16 K / 611.657 Pa,
 * CO2 216.58 K / 518 kPa, NH3 195.4 K / 6.06 kPa, CH4 90.69 K / 11.70 kPa,
 * N2 63.15 K / 12.52 kPa, SO2 197.7 K / 1.67 kPa). Sublimation enthalpies are
 * rounded literature values (e.g. the Fray & Schmitt 2009 review of ice
 * vapour pressures); a 5 % error moves the thresholds below by about 5 %,
 * far smaller than the width of the stable/uncertain/unstable bands.
 */
export const VOLATILES: Readonly<Record<Volatile, VolatileConstants>> = {
  water: { label: 'water ice', tripleK: 273.16, triplePa: 611.657, sublimationJPerMol: 51000, atmosphere: 'water' },
  carbonDioxide: { label: 'CO₂ frost', tripleK: 216.58, triplePa: 518000, sublimationJPerMol: 26100, atmosphere: 'carbonDioxide' },
  ammonia: { label: 'ammonia ice', tripleK: 195.4, triplePa: 6060, sublimationJPerMol: 30500, atmosphere: 'ammonia' },
  methane: { label: 'methane ice', tripleK: 90.69, triplePa: 11696, sublimationJPerMol: 9700, atmosphere: 'methane' },
  nitrogen: { label: 'nitrogen ice', tripleK: 63.15, triplePa: 12520, sublimationJPerMol: 6800, atmosphere: 'nitrogen' },
  sulphurDioxide: { label: 'SO₂ frost', tripleK: 197.7, triplePa: 1670, sublimationJPerMol: 34000, atmosphere: 'sulphurDioxide' }
};

/** Vacuum-sublimation thresholds on equilibrium vapour pressure (Pa). */
export const VACUUM_STABLE_PA = 1e-11;
export const VACUUM_UNSTABLE_PA = 1e-7;

/** Equilibrium vapour pressure over the solid (Clausius–Clapeyron from the triple point). */
export function sublimationPressurePa(volatile: Volatile, temperatureK: number): number {
  const c = VOLATILES[volatile];
  return c.triplePa * Math.exp(-(c.sublimationJPerMol / R_GAS) * (1 / temperatureK - 1 / c.tripleK));
}

/** Temperature (K) at which the solid's vapour pressure equals `pressurePa`. */
export function sublimationTemperatureK(volatile: Volatile, pressurePa: number): number {
  const c = VOLATILES[volatile];
  return 1 / (1 / c.tripleK - (R_GAS / c.sublimationJPerMol) * Math.log(pressurePa / c.triplePa));
}

export type DepositStability = 'stable' | 'uncertain' | 'unstable' | 'unknown';
export interface StabilityResult { state: DepositStability; reason: string }

export interface StabilityInput {
  temperatureK: number | null;
  pressurePa: number | null;
  /** Journal atmosphere key; 'none' = recorded airless; null = not recorded. */
  atmosphere: string | null;
  /** Coldest zonal temperature (K) when the existing zonal model applies; else null. */
  coldestK: number | null;
}

const fmtK = (k: number) => Math.round(k) + ' K';

/** Whether a frozen deposit of `volatile` can persist under the recorded conditions. */
export function volatileDepositStability(volatile: Volatile, input: StabilityInput): StabilityResult {
  const c = VOLATILES[volatile];
  const t = input.temperatureK;
  if (t === null) return { state: 'unknown', reason: 'surface temperature not recorded, so ' + c.label + ' stability cannot be assessed' };
  if (t >= c.tripleK) {
    return { state: 'unstable', reason: 'the recorded ' + fmtK(t) + ' is at or above the ' + c.label.replace(/ (ice|frost)$/, '') +
      ' triple point (' + fmtK(c.tripleK) + '): no solid deposit can persist' };
  }
  const p = sublimationPressurePa(volatile, t);
  const stableK = sublimationTemperatureK(volatile, VACUUM_STABLE_PA), unstableK = sublimationTemperatureK(volatile, VACUUM_UNSTABLE_PA);
  const band = '(vacuum model: stable ≤ ' + fmtK(stableK) + ', unstable ≥ ' + fmtK(unstableK) + ')';
  const vacuum: DepositStability = p <= VACUUM_STABLE_PA ? 'stable' : p >= VACUUM_UNSTABLE_PA ? 'unstable' : 'uncertain';
  const atm = input.atmosphere;
  if (atm !== null && atm !== 'none' && atm === c.atmosphere && input.pressurePa !== null && input.pressurePa > 0) {
    if (p <= input.pressurePa) return { state: 'stable', reason: c.label + ' condenses under the recorded ' + atm + ' atmosphere at the recorded ' + fmtK(t) };
    if (input.coldestK !== null && sublimationPressurePa(volatile, input.coldestK) <= input.pressurePa) {
      return { state: 'uncertain', reason: c.label + ' can condense only at the coldest latitudes of the zonal model (' + fmtK(input.coldestK) + '), not at the recorded mean ' + fmtK(t) };
    }
    return { state: 'unstable', reason: c.label + ' would sublime into the recorded ' + atm + ' atmosphere at the recorded ' + fmtK(t) };
  }
  if (atm !== null && atm !== 'none') {
    return vacuum === 'stable'
      ? { state: 'stable', reason: c.label + ' is stable even without an atmosphere at the recorded ' + fmtK(t) + ' ' + band }
      : { state: 'uncertain', reason: c.label + ' at the recorded ' + fmtK(t) + ' depends on its unrecorded partial pressure in the ' + atm + ' atmosphere ' + band };
  }
  if (vacuum === 'stable') return { state: 'stable', reason: c.label + ' is stable against sublimation at the recorded mean ' + fmtK(t) + ' ' + band };
  if (vacuum === 'uncertain') {
    return { state: 'uncertain', reason: c.label + ' persistence at the recorded mean ' + fmtK(t) + ' depends on unrecorded deposition rate, burial and cold traps ' + band };
  }
  return atm === null
    ? { state: 'uncertain', reason: c.label + ' would sublime at the recorded ' + fmtK(t) + ' without an atmosphere, but no atmosphere is recorded either way ' + band }
    : { state: 'unstable', reason: c.label + ' sublimes on an airless surface at the recorded mean ' + fmtK(t) + ' ' + band };
}
