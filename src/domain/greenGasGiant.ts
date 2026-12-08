import { normalizeEnvironment } from './environment.ts';
import type { PlanetClassKey } from './environment.ts';
import { numberField } from './types.ts';
import type { RawScan } from './types.ts';

/**
 * Issue #102: independent Green Gas Giant (GGG) appearance predictor.
 *
 * Reverse-engineered GAME behaviour, not thermodynamics. The rule was
 * researched and published by the EDGGG project (https://ed-ggg.github.io/edggg/
 * densitydemo.html, page dated 5 Oct 2026, read 2026-12-05; credit EDGGG
 * and its contributors). This is an independent implementation of the
 * published description; no EDGGG code, palette or image is used.
 *
 * Published rule (seven "rungs" of cloud-layer temperatures):
 *   t      = float32(SurfaceTemperature)
 *   ceil   = 100/340/700/1200/1500/5000 K for t >= 0/75/330/680/900/1400 K
 *   rho    = MassEM * 5.97219e24 / (4/3 * pi * Radius^3)   (kg m^-3, Radius m)
 *   top    = (rho / 1300 * t)^1.2 * (1/180) * (130000 / rho) + t
 *   step   = (min(ceil, top) - t) * (1/7), clamped for classes II-V
 *   rung k = float32(step * k + min(ceil, t)),  k = 0..6
 * A rung EXACTLY equal (float32) to a class "crack" temperature receives no
 * band colour in game and keeps the default green. Some giants first receive a
 * hidden random temperature adjustment ("nudge") that no journal records.
 *
 * Evidence classes are deliberately conservative:
 *  - 'predicted'        deterministic exact hit, never nudged, robust to the
 *                       journal's decimal rounding of MassEM and Radius;
 *  - 'nudge-dependent'  exact hit, but a hidden nudge may move the ladder;
 *  - 'precision-edge'   the outcome flips within the journal rounding interval,
 *                       or a rung is within two float32 steps of a crack;
 *  - 'unpredictable'    always nudged: only a visit can tell;
 *  - 'not-predicted'    calculated non-match (with any nudge caveat recorded);
 *  - 'unsupported-class' / 'missing-input': no calculation, NOT a negative.
 * Water giants (with or without life) and helium/helium-rich giants are
 * unsupported: the published rule is not verified for them here.
 */
export const GGG_PREDICTOR_VERSION = 'ggg-predictor-1';
/** Earth mass used by the published rule (kg). Appearance rule only. */
export const GGG_EARTH_MASS_KG = 5.97219e24;
/** CODATA 2018 gravitational constant (diagnostic gravity consistency only). */
const GRAVITATIONAL_CONSTANT = 6.6743e-11;

/** Published ceiling ladder: [minimum surface temperature K, ceiling K]. */
export const GGG_CEILINGS: readonly (readonly [number, number])[] = [[0, 100], [75, 340], [330, 700], [680, 1200], [900, 1500], [1400, 5000]];
export type GggRuleClass = 'I' | 'II' | 'III' | 'IV' | 'V' | 'ammoniaLife' | 'waterLife';
/** Published step clamps (K) for Sudarsky II-V. */
export const GGG_STEP_LIMITS: Readonly<Partial<Record<GggRuleClass, readonly [number, number]>>> = {
  II: [5, 20], III: [30, 100], IV: [50, 100], V: [250, 1000]
};
/** Published nudge windows: <= lower always, between maybe, >= upper none. */
export const GGG_NUDGE_WINDOWS: Readonly<Partial<Record<GggRuleClass, readonly [number, number]>>> = {
  II: [250, 280], III: [365, 415], IV: [500, 700], V: [1000, 1500]
};
const CRACKS_COLD: readonly number[] = [115, 250, 270, 370, 700, 900, 1400];
const CRACKS_OTHER: readonly number[] = [114, 210, 270, 370, 700, 900, 1400];
/** Published crack temperatures by rule class. */
export function gggCracks(ruleClass: GggRuleClass): readonly number[] {
  return ruleClass === 'I' || ruleClass === 'ammoniaLife' ? CRACKS_COLD : CRACKS_OTHER;
}
/** Only these recorded classes are calculated; everything else is unsupported. */
export const GGG_RULE_CLASSES: Readonly<Partial<Record<PlanetClassKey, GggRuleClass>>> = {
  gas1: 'I', gas2: 'II', gas3: 'III', gas4: 'IV', gas5: 'V', ammoniaLife: 'ammoniaLife', waterLife: 'waterLife'
};

export type GggNudge = 'none' | 'maybe' | 'always';
export type GggPredictionStatus = 'predicted' | 'nudge-dependent' | 'precision-edge' | 'unpredictable' | 'not-predicted'
  | 'unsupported-class' | 'missing-input';
export type GggRegime = 'ceiling' | 'density' | 'step-clamped';

export interface GggLadder {
  /** float32(SurfaceTemperature) as a double. */
  temperatureK: number;
  ceilingK: number;
  densityKgM3: number;
  topK: number;
  stepK: number;
  regime: GggRegime;
  /** Seven float32 rung temperatures (as doubles), k = 0..6. */
  rungs: number[];
}

export interface GggPrediction {
  version: typeof GGG_PREDICTOR_VERSION;
  status: GggPredictionStatus;
  ruleClass: GggRuleClass | null;
  nudge: GggNudge | null;
  ladder: GggLadder | null;
  /** First exact hit (k, crack) of the nominal ladder, if any. */
  hit: { rung: number; crackK: number } | null;
  /** Journal-rounding interval check of the density (null: not evaluated). */
  interval: { densityLowKgM3: number; densityHighKgM3: number; admitsGreen: boolean; admitsOther: boolean } | null;
  /** Rungs within two float32 steps of a crack (EDGGG "on the edge"). */
  nearCracks: { rung: number; crackK: number; valueK: number }[];
  /** Diagnostic only: recorded vs implied surface gravity relative difference. */
  gravityResidual: number | null;
  reason: string;
}

const fround = Math.fround;

/** Published nudge rule; `t` is float32(SurfaceTemperature). */
export function gggNudge(ruleClass: GggRuleClass, t: number): GggNudge {
  const window = GGG_NUDGE_WINDOWS[ruleClass];
  if (window) return t >= window[1] ? 'none' : t > window[0] ? 'maybe' : 'always';
  if (t > 80 && t < 110 + 0.1 * t) return t > 100 ? 'maybe' : 'always';
  return 'none';
}

/** Bulk density with the published constant and operation order (kg m^-3). */
export function gggDensity(massEM: number, radiusM: number): number {
  return massEM * GGG_EARTH_MASS_KG / (4 / 3 * Math.PI * Math.pow(radiusM, 3));
}

/** The seven-rung ladder for a density. Inputs must already be validated. */
export function gggLadder(ruleClass: GggRuleClass, surfaceTemperatureK: number, density: number): GggLadder {
  const t = fround(surfaceTemperatureK);
  let ceiling = 10000;
  for (const [minimum, value] of GGG_CEILINGS) { if (t >= minimum) ceiling = value; else break; }
  const top = Math.pow(density / 1300 * t, 1.2) * (1 / 180) * (130000 / density) + t;
  const free = ((ceiling < top ? ceiling : top) - t) * (1 / 7);
  let step = free;
  const limits = GGG_STEP_LIMITS[ruleClass];
  if (limits) { step = Math.min(step, limits[1]); step = Math.max(step, limits[0]); }
  const bottom = ceiling < t ? ceiling : t;
  const rungs: number[] = [];
  for (let k = 0; k < 7; k++) rungs.push(fround(step * k + bottom));
  const regime: GggRegime = step !== free ? 'step-clamped' : top < ceiling ? 'density' : 'ceiling';
  return { temperatureK: t, ceilingK: ceiling, densityKgM3: density, topK: top, stepK: step, regime, rungs };
}

/** Distance from x to the next float32 above it (positive x). */
function f32Ulp(x: number): number {
  const buffer = new Float32Array([x]), bits = new Uint32Array(buffer.buffer);
  bits[0] += 1;
  return buffer[0] - fround(x);
}

/**
 * Journal precision: Elite prints SurfaceTemperature, MassEM and Radius with
 * six decimals. (JSON parsing drops trailing zeros, so the printed precision
 * cannot be recovered from the parsed number; the fixed quantum is the
 * documented assumption.) Rounding intervals are +-half this quantum.
 */
export const GGG_JOURNAL_QUANTUM = 1e-6;
/** Relative widening of the density interval: covers last-ULP differences
 * of `pow` between V8, the native build and the game (Gemini R2 finding). */
export const GGG_DENSITY_MARGIN = 1e-12;
/** Every float32 temperature whose decimal rounding is the recorded value
 * (more than one only below ~16 K, where float32 steps < 1e-6 K). */
export function gggTemperatureCandidates(surfaceTemperatureK: number): number[] {
  const h = GGG_JOURNAL_QUANTUM / 2, out: number[] = [];
  // Never step below zero (a negative float32 would walk away from the value).
  const buffer = new Float32Array([Math.max(surfaceTemperatureK - h, 0)]), bits = new Uint32Array(buffer.buffer);
  if (buffer[0] < surfaceTemperatureK - h) bits[0] += 1;
  while (buffer[0] <= surfaceTemperatureK + h && out.length < 16) { if (buffer[0] > 0) out.push(buffer[0]); bits[0] += 1; }
  const nominal = fround(surfaceTemperatureK);
  return out.includes(nominal) ? out : [...out, nominal];
}

const finitePositive = (x: number | null): x is number => x !== null && Number.isFinite(x) && x > 0;

function result(partial: Partial<GggPrediction> & Pick<GggPrediction, 'status' | 'reason'>): GggPrediction {
  return { version: GGG_PREDICTOR_VERSION, ruleClass: null, nudge: null, ladder: null, hit: null, interval: null,
    nearCracks: [], gravityResidual: null, ...partial };
}

/** Predict from raw recorded fields. `planetClass` is the normalized class. */
export function predictGreenGasGiantFrom(planetClass: PlanetClassKey | null, surfaceTemperatureK: number | null,
  massEM: number | null, radiusM: number | null, surfaceGravity: number | null = null): GggPrediction {
  const ruleClass = planetClass ? GGG_RULE_CLASSES[planetClass] ?? null : null;
  if (!ruleClass) return result({ status: 'unsupported-class', reason: planetClass
    ? 'The published rule is not verified for this planet class; no prediction is made.'
    : 'Not a recorded gas giant class.' });
  const missing = [['SurfaceTemperature', surfaceTemperatureK], ['MassEM', massEM], ['Radius', radiusM]]
    .filter(([, value]) => !finitePositive(value as number | null)).map(([name]) => name);
  if (missing.length) return result({ status: 'missing-input', ruleClass,
    reason: missing.join(', ') + ' not recorded as a finite positive number; no prediction (not a negative).' });
  const t = fround(surfaceTemperatureK!);
  const nudge = gggNudge(ruleClass, t);
  const density = gggDensity(massEM!, radiusM!);
  if (!(density > 0) || !Number.isFinite(density)) return result({ status: 'missing-input', ruleClass, nudge,
    reason: 'Density is not finite; no prediction.' });
  const ladder = gggLadder(ruleClass, surfaceTemperatureK!, density);
  const cracks = gggCracks(ruleClass);
  const hitRung = ladder.rungs.findIndex(value => cracks.includes(value));
  const hit: GggPrediction['hit'] = hitRung < 0 ? null : { rung: hitRung, crackK: ladder.rungs[hitRung] };
  const nearCracks: GggPrediction['nearCracks'] = [];
  for (let rung = 1; rung < 7; rung++) {
    const value = ladder.rungs[rung];
    if (cracks.includes(value)) continue;
    for (const crack of cracks) if (Math.abs(value - crack) <= 2 * f32Ulp(crack)) nearCracks.push({ rung, crackK: crack, valueK: value });
  }
  // Journal rounding: rungs are non-decreasing in density, so the extreme
  // densities of the MassEM/Radius rounding interval bound every rung.
  const h = GGG_JOURNAL_QUANTUM / 2;
  const low = gggDensity(Math.max(massEM! - h, massEM! / 2), radiusM! + h) * (1 - GGG_DENSITY_MARGIN);
  const high = gggDensity(massEM! + h, Math.max(radiusM! - h, radiusM! / 2)) * (1 + GGG_DENSITY_MARGIN);
  const lowLadder = gggLadder(ruleClass, surfaceTemperatureK!, low), highLadder = gggLadder(ruleClass, surfaceTemperatureK!, high);
  if (![...ladder.rungs, ...lowLadder.rungs, ...highLadder.rungs].every(Number.isFinite))
    return result({ status: 'missing-input', ruleClass, nudge, reason: 'Recorded values give a non-finite ladder; no prediction (not a negative).' });
  let admitsGreen = false, admitsOther = false;
  for (let k = 0; k < 7; k++) {
    const a = lowLadder.rungs[k], b = highLadder.rungs[k];
    if (cracks.some(c => c >= a && c <= b)) admitsGreen = true;
    if (!(a === b && cracks.includes(a))) admitsOther = true;
  }
  // A nominal hit is robust only if every rung that hits stays exactly on it.
  if (hit) admitsOther = !(lowLadder.rungs[hit.rung] === highLadder.rungs[hit.rung] && lowLadder.rungs[hit.rung] === hit.crackK);
  // Temperature rounding (only matters below ~16 K): any other admissible
  // float32 temperature with a different outcome makes the case uncertain.
  for (const t of gggTemperatureCandidates(surfaceTemperatureK!)) {
    if (t === ladder.temperatureK) continue;
    const other = gggLadder(ruleClass, t, density).rungs.some(value => cracks.includes(value));
    if (other !== !!hit) { if (hit) admitsOther = true; else admitsGreen = true; }
  }
  const interval = { densityLowKgM3: low, densityHighKgM3: high, admitsGreen, admitsOther };
  let gravityResidual: number | null = null;
  if (finitePositive(surfaceGravity)) {
    const implied = GRAVITATIONAL_CONSTANT * massEM! * GGG_EARTH_MASS_KG / (radiusM! * radiusM!);
    gravityResidual = (surfaceGravity - implied) / implied;
  }
  const base = { ruleClass, nudge, ladder, hit, interval, nearCracks, gravityResidual };
  if (nudge === 'always') return result({ ...base, status: 'unpredictable',
    reason: 'A hidden random temperature adjustment always applies at this temperature; only a visit can show whether it is green.' });
  const edge = hit ? admitsOther : admitsGreen || (ladder.regime === 'density' && nearCracks.length > 0);
  if (edge) return result({ ...base, status: 'precision-edge',
    reason: hit ? 'An exact crack hit that does not survive the journal rounding of MassEM/Radius; uncertain.'
      : 'No exact hit, but the journal rounding of MassEM/Radius or float32 precision admits one; uncertain.' });
  if (hit) return result({ ...base, status: nudge === 'maybe' ? 'nudge-dependent' : 'predicted',
    reason: nudge === 'maybe' ? 'Exact crack hit, unless a hidden random adjustment moved this ladder.'
      : 'Deterministic exact crack hit under the published rule.' });
  return result({ ...base, status: 'not-predicted', reason: nudge === 'maybe'
    ? 'No crack hit, unless a hidden random adjustment moved this ladder.' : 'Calculated non-match under the published rule.' });
}

/** Prediction from a recorded Scan (only exact journal fields are used). */
export function predictGreenGasGiant(scan: RawScan): GggPrediction {
  const env = normalizeEnvironment(scan);
  return predictGreenGasGiantFrom(env.planetClass, numberField(scan, 'SurfaceTemperature'), numberField(scan, 'MassEM'),
    numberField(scan, 'Radius'), numberField(scan, 'SurfaceGravity'));
}
