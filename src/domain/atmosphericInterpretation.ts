import { GASES, gravityOf, canonicalGasName } from './atmosphereOptics.ts';
import { CONDENSABLES, saturationPressurePa } from './atmosphericCondensation.ts';
import type { Condensable } from './atmosphericCondensation.ts';
import { normalizeEnvironment } from './environment.ts';
import { numberField } from './types.ts';
import type { RawScan } from './types.ts';

export const ATMOSPHERIC_INTERPRETATION_VERSION = 'chemistry-1';
export type AerosolFamily = 'hydrocarbon' | 'sulfur-bearing' | 'mineral';
type Eligibility = 'airless' | 'unresolved' | 'outside-model' | 'clear' | 'plausible';
export interface CondensationLayer {
  species: Condensable;
  phase: 'ice' | 'liquid';
  altitudeM: number;
  altitudeRangeM: readonly [number, number];
  temperatureK: number;
  pressurePa: number;
  partialPressurePa: number;
  /** Approximate precursor mass above the base in the illustrative profile, kg/m². */
  availableColumn: number;
  confidence: 'conditional' | 'profile-sensitive';
}

export interface AtmosphericInterpretation {
  recordedComposition: readonly { name: string; percent: number }[] | null;
  knownPercentages: Readonly<Partial<Record<string, number>>>;
  unknownPercent: number | null;
  eligibility: Eligibility;
  layer: CondensationLayer | null;
  haze: { family: AerosolFamily; strength: number } | null;
  scaleHeightM: number | null;
  surfaceInconsistencies: Condensable[];
  limits: string[];
}

const R = 8.314462618;
const MIN_PRESSURE_PA = 10;
const MAX_PRESSURE_PA = 12_000_000;
const MAX_ALTITUDE_RADII = 0.15;
const MAX_LOG_PRESSURE_DROP = 6.5;
const TRIPLE_K: Readonly<Record<Condensable, number>> = {
  water: 273.16, ammonia: 195.4, methane: 90.69, carbondioxide: 216.592,
  sulphurdioxide: 197.7, nitrogen: 63.15, oxygen: 54.36, argon: 83.806
};

function compositionOf(scan: RawScan, validComposition: boolean) {
  const entries = Array.isArray(scan.AtmosphereComposition) ? scan.AtmosphereComposition : [];
  const recordedComposition = entries.flatMap(entry => {
    if (!entry || typeof entry !== 'object' || typeof entry.Name !== 'string'
      || typeof entry.Percent !== 'number' || !Number.isFinite(entry.Percent) || entry.Percent < 0) return [];
    return [{ name: entry.Name, percent: entry.Percent }];
  });
  const knownPercentages: Partial<Record<string, number>> = Object.create(null);
  let knownTotal = 0;
  for (const { name, percent } of recordedComposition) {
    const gas = canonicalGasName(name);
    if (gas === 'unresolved' || !Object.hasOwn(GASES, gas)) continue;
    knownTotal += percent;
    knownPercentages[gas] = (knownPercentages[gas] ?? 0) + percent;
  }
  return {
    recordedComposition: recordedComposition.length ? recordedComposition : null,
    knownPercentages,
    unknownPercent: recordedComposition.length ? Math.max(0, 100 - knownTotal) : null,
    usable: validComposition && knownTotal >= 90,
    knownTotal
  };
}

function molarMassOf(knownPercentages: Partial<Record<string, number>>, knownTotal: number): number {
  return Object.entries(knownPercentages).reduce((sum, [gas, percent]) => sum + GASES[gas].molarMass * percent!, 0) / knownTotal;
}

/** One recognised gas of the recorded composition. */
export interface RecognisedGas { gas: string; label: string; molarMassGmol: number; percent: number }
/** The recorded AtmosphereComposition as the chemistry model reads
 * it (same parsing and the same >= 90 % recognised rule), shared with the
 * inspector's derived atmosphere rows so both use one mean molar mass. */
export interface RecognisedComposition {
  gases: RecognisedGas[];
  /** Mean molar mass (g/mol) normalised over the recognised gases; null unless usable. */
  meanMolarMassGmol: number | null;
  /** 100 minus the recognised percentages; null when no composition is recorded. */
  unknownPercent: number | null;
  usable: boolean;
}
export function recognisedComposition(scan: RawScan): RecognisedComposition {
  const env = normalizeEnvironment(scan);
  const { knownPercentages, unknownPercent, usable, knownTotal } = compositionOf(scan, env.composition !== null);
  const gases = Object.entries(knownPercentages).filter(([, percent]) => percent! > 0)
    .map(([gas, percent]) => ({ gas, label: GASES[gas].label, molarMassGmol: GASES[gas].molarMass, percent: percent! }))
    .sort((a, b) => b.percent - a.percent || a.gas.localeCompare(b.gas));
  return { gases, meanMolarMassGmol: usable && knownTotal > 0 ? molarMassOf(knownPercentages, knownTotal) : null, unknownPercent, usable };
}

interface Profile { pressure: number; temperature: number; gravity: number; radius: number; scaleHeight: number; mass: number }

/** T = T₀ (P/P₀)^κ, integrated analytically under hydrostatic, constant-g,
 * uniform-mixing assumptions. A bounded set of slopes brackets sensitivity. */
function coldTrap(gas: Condensable, fraction: number, profile: Profile, slope: number) {
  let previous: { x: number; ratio: number } | null = null;
  for (let i = 0; i <= 44; i++) {
    const x = i * MAX_LOG_PRESSURE_DROP / 44;
    const heightH = -Math.expm1(-slope * x) / slope;
    const altitudeM = profile.scaleHeight * heightH;
    const pressurePa = profile.pressure * Math.exp(-x);
    if (altitudeM > profile.radius * MAX_ALTITUDE_RADII || pressurePa < MIN_PRESSURE_PA) break;
    const temperatureK = profile.temperature * Math.exp(-slope * x);
    const saturation = saturationPressurePa(gas, temperatureK);
    if (!saturation) { previous = null; continue; }
    const ratio = Math.log(pressurePa * fraction / saturation);
    if (previous && previous.ratio < 0 && ratio >= 0) {
      const crossing = x - (x - previous.x) * ratio / (ratio - previous.ratio);
      const t = profile.temperature * Math.exp(-slope * crossing);
      const p = profile.pressure * Math.exp(-crossing);
      const z = profile.scaleHeight * -Math.expm1(-slope * crossing) / slope;
      const availableColumn = p / profile.gravity * fraction * (GASES[gas].molarMass / profile.mass);
      if (z > 0 && availableColumn >= 0.03 && Number.isFinite(availableColumn)) {
        return { altitudeM: z, temperatureK: t, pressurePa: p, partialPressurePa: p * fraction, availableColumn };
      }
    }
    previous = { x, ratio };
  }
  return null;
}

function plausibleHaze(gases: AtmosphericInterpretation['knownPercentages'], temperature: number, pressure: number): AtmosphericInterpretation['haze'] {
  const fraction = (gas: string) => (gases[gas] ?? 0) / 100;
  const scale = Math.min(1, Math.sqrt(pressure / 101_325));
  if (temperature >= 55 && temperature <= 500 && fraction('methane') >= 0.015 && fraction('nitrogen') >= 0.05) {
    return { family: 'hydrocarbon', strength: scale * Math.min(1, Math.sqrt(fraction('methane') * 5)) };
  }
  if (temperature >= 175 && temperature <= 1050 && fraction('sulphurdioxide') >= 0.03) {
    return { family: 'sulfur-bearing', strength: scale * Math.sqrt(fraction('sulphurdioxide')) };
  }
  if (temperature >= 1500 && temperature <= 5000 && fraction('iron') + fraction('silicates') >= 0.1) {
    return { family: 'mineral', strength: scale * Math.sqrt(fraction('iron') + fraction('silicates')) };
  }
  return null;
}

/** Chemistry uses only recorded percentages. Its domain bounds do not change
 * the separate molecular optics or any recorded data. */
export function interpretAtmosphere(scan: RawScan): AtmosphericInterpretation {
  const env = normalizeEnvironment(scan);
  const { recordedComposition, knownPercentages, unknownPercent, usable, knownTotal } = compositionOf(scan, env.composition !== null);
  const result: AtmosphericInterpretation = {
    recordedComposition, knownPercentages, unknownPercent, eligibility: 'unresolved', layer: null,
    haze: null, scaleHeightM: null, surfaceInconsistencies: [], limits: []
  };
  const pressure = env.atmospherePressurePa;
  if (env.atmosphere === 'none' || pressure === 0) {
    result.eligibility = 'airless';
    return result;
  }
  const temperature = env.temperatureK;
  const gravity = gravityOf(scan).value;
  const radius = numberField(scan, 'Radius');
  if (!recordedComposition || !usable) result.limits.push('Recorded composition is missing, incomplete or inconsistent. Chemistry remains unresolved.');
  if (!(temperature && pressure && gravity && radius && radius > 0)) {
    result.limits.push('A positive temperature, pressure, gravity and radius are required for a cloud altitude.');
    return result;
  }
  if (!usable) return result;
  // Normalizing the known constituents is confined to the scale-height mass
  // estimate. The equilibrium partial pressures still use raw percentages.
  const mass = molarMassOf(knownPercentages, knownTotal);
  const scaleHeight = R * temperature / (mass / 1000) / gravity;
  if (Number.isFinite(scaleHeight)) result.scaleHeightM = scaleHeight;
  result.haze = plausibleHaze(knownPercentages, temperature, pressure);
  if (pressure > MAX_PRESSURE_PA || temperature > 1500 || temperature < 35
    || scaleHeight <= 0 || scaleHeight / radius > MAX_ALTITUDE_RADII) {
    if (result.haze) result.haze.strength *= 0.3;
    result.eligibility = 'outside-model';
    result.limits.push('Outside the dilute hydrostatic condensation model. Dense-fluid phases, reactions and cloud altitude are unresolved.');
    return result;
  }
  if (pressure < MIN_PRESSURE_PA) {
    result.eligibility = 'clear';
    result.limits.push('The recorded pressure is below the model’s cloud-column search range.');
    return result;
  }
  const profile = { pressure, temperature, gravity, radius, scaleHeight, mass };
  const candidates = CONDENSABLES.flatMap(gas => {
    const fraction = (knownPercentages[gas] ?? 0) / 100;
    if (fraction < (gas === 'carbondioxide' ? 0.01 : 0.001)) return [];
    const surfaceSat = saturationPressurePa(gas, temperature);
    if (surfaceSat && pressure * fraction > surfaceSat * 1.1) {
      result.surfaceInconsistencies.push(gas);
      return [];
    }
    const found = coldTrap(gas, fraction, profile, 0.20);
    if (!found) return [];
    const sensitivity = [coldTrap(gas, fraction, profile, 0.17), coldTrap(gas, fraction, profile, 0.23)];
    const heights = [found.altitudeM, ...sensitivity.flatMap(layer => layer ? [layer.altitudeM] : [])];
    return [{
      ...found, species: gas, phase: found.temperatureK < TRIPLE_K[gas] ? 'ice' : 'liquid',
      altitudeRangeM: [Math.min(...heights), Math.max(...heights)],
      confidence: sensitivity.every(Boolean) && unknownPercent! < 1 ? 'conditional' : 'profile-sensitive'
    } satisfies CondensationLayer];
  });
  // The majority bulk gas need not be the best-supported cloud former.
  candidates.sort((a, b) => b.availableColumn - a.availableColumn);
  result.layer = candidates[0] ?? null;
  result.eligibility = result.layer ? 'plausible' : result.surfaceInconsistencies.length ? 'unresolved' : 'clear';
  if (result.surfaceInconsistencies.length) {
    result.limits.push('Reported surface vapour exceeds the pure-component saturation estimate for some constituents. Their condensation altitude is unresolved.');
    if (result.layer) result.layer.confidence = 'profile-sensitive';
  }
  return result;
}

export function cloudDisplayRadius(altitudeM: number, physicalScaleHeightM: number, displayScaleHeight: number, topAltitude: number): number | null {
  const height = (altitudeM / physicalScaleHeightM) * displayScaleHeight;
  // The existing atmosphere geometry clips very extended columns. An
  // unrepresentable deck is not snapped to an arbitrary altitude.
  return Number.isFinite(height) && height > 0 && height < topAltitude ? 1 + height : null;
}
