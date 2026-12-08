import { normalizeEnvironment } from './environment.ts';
import type { PlanetClassKey } from './environment.ts';
import {
  GASES, METHANE_ABSORPTION, RGB_WAVELENGTHS_M, WATER_ABSORPTION, gravityOf, mixture, rayleighCrossSection
} from './atmosphereOptics.ts';
import type { Rgb } from './atmosphereOptics.ts';
import { numberField } from './types.ts';
import type { RawScan } from './types.ts';

/**
 * Pre-M6 gas-giant refinement: journal-driven circulation scales and
 * gas-column optics for every gas-giant family and water giants.
 *
 * Elite Dangerous records no cloud maps, winds or aerosols for giants. What it
 * does record (PlanetClass, SurfaceTemperature, SurfaceGravity or
 * MassEM + Radius, Radius, RotationPeriod and AtmosphereComposition) sets
 * physically meaningful SCALES, which this module derives and labels:
 *
 * - Band / jet count: Rhines scaling. Zonal jets on a rotating giant are
 *   spaced by L_beta = pi sqrt(U / beta), beta = 2 Omega / a, so the number of
 *   jets grows as sqrt(Omega a) (Rhines 1975; Vasavada & Showman 2005). The
 *   ratio to a reference giant (the catalog median P = 1.1e5 s, a = 6.5e7 m)
 *   multiplies each art family's authored jet count, so a typical giant keeps
 *   its approved look and fast/large rotators get more, narrower bands while
 *   slow (often tidally locked) rotators get fewer, broader ones. Vortex size
 *   scales with the deformation radius (~1/Omega, applied as the inverse
 *   square root of the same ratio) and the latitude where banding gives way
 *   to polar turbulence moves poleward for faster rotation.
 * - Colour tone: the recorded temperature's position inside its class
 *   (log scale) shifts saturation/lightness by an illustrative per-class rule.
 * - Column optics: molecular Rayleigh optical depth above an illustrative
 *   per-class reflecting level P_deck, tau(lambda) = sigma_mix(lambda) P_deck
 *   / (m_mix g) (column number density P/(m g)), from the RECORDED
 *   composition (gas tables shared with `atmosphereOptics.ts`) and RECORDED
 *   (or MassEM/Radius-derived) gravity; methane and water vapour absorption
 *   from the same column; an ILLUSTRATIVE per-class aerosol haze whose
 *   column scales with the same 1/g. Low-gravity giants therefore show
 *   deeper, bluer, softer limbs; heavy giants stay crisp. A helium-rich
 *   column scatters less (He sigma ~7 % of H2) and is heavier (mu ~ 2.6-3).
 *
 * Missing data is never invented: no rotation/radius means the family's
 * authored band scale; no gravity means no column layer (plain diffuse
 * shading, as before); no recorded composition uses a FLAGGED class proxy.
 * None of this changes orbits, masses, lighting physics or journals.
 */
export const GAS_PHYSICS_VERSION = 'gas-physics-1';

export type GasClassKey = Extract<PlanetClassKey,
  'gas1' | 'gas2' | 'gas3' | 'gas4' | 'gas5' | 'ammoniaLife' | 'waterLife' | 'waterGiantLife' | 'waterGiant' | 'helium' | 'heliumRich'>;
export const GAS_CLASS_KEYS: readonly GasClassKey[] = ['gas1', 'gas2', 'gas3', 'gas4', 'gas5', 'ammoniaLife', 'waterLife', 'waterGiantLife', 'waterGiant', 'helium', 'heliumRich'];
export function isGasClass(kind: PlanetClassKey | null | undefined): kind is GasClassKey {
  return !!kind && (GAS_CLASS_KEYS as readonly string[]).includes(kind);
}

export interface GasHaze {
  /** Vertical aerosol optical depth at 550 nm for a reference-gravity column. */
  tau: number;
  /** Angstrom exponent: tau ∝ lambda^-angstrom. */
  angstrom: number;
  /** Single-scattering albedo per R, G, B. */
  albedo: Rgb;
  /** Henyey–Greenstein asymmetry. */
  g: number;
}

export interface GasClassPhysics {
  /** Classification temperature span (K) used only for the tone position. */
  temperatureRangeK: readonly [number, number];
  /** Illustrative effective reflecting level (bar): cloud deck, or the depth
   * photons reach in cloud-free/absorbing classes. Literature-motivated
   * (Sudarsky, Burrows & Pinto 2000) but NOT a recorded quantity. */
  deckBar: number;
  /** Used ONLY when AtmosphereComposition is not recorded (flagged). */
  proxyComposition: Readonly<Record<string, number>>;
  /** ILLUSTRATIVE aerosol analogue (the game records no aerosols). */
  haze: GasHaze;
  /** Saturation / lightness change per unit tone (+1 = hottest in class). */
  tone: { saturation: number; lightness: number };
  hazeLabel: string;
}

const SOLAR_MIX = { hydrogen: 73.5, helium: 26.5 } as const;
/** All values ILLUSTRATIVE design choices with physical motivation, see each label. */
export const GAS_CLASS_PHYSICS: Readonly<Record<GasClassKey, GasClassPhysics>> = {
  gas1: { temperatureRangeK: [40, 150], deckBar: 0.7, proxyComposition: SOLAR_MIX, tone: { saturation: 0.22, lightness: -0.07 },
    haze: { tau: 0.1, angstrom: 1.5, albedo: [0.97, 0.93, 0.8], g: 0.65 }, hazeLabel: 'Jupiter-like ammonia-ice deck under a blue-absorbing chromophore haze' },
  gas2: { temperatureRangeK: [150, 250], deckBar: 1.2, proxyComposition: SOLAR_MIX, tone: { saturation: 0.18, lightness: -0.05 },
    haze: { tau: 0.06, angstrom: 1.0, albedo: [0.99, 0.985, 0.96], g: 0.7 }, hazeLabel: 'bright water-cloud deck with little chromophore' },
  gas3: { temperatureRangeK: [250, 800], deckBar: 2.0, proxyComposition: SOLAR_MIX, tone: { saturation: 0.2, lightness: -0.12 },
    haze: { tau: 0.015, angstrom: 1.0, albedo: [0.95, 0.95, 0.95], g: 0.5 }, hazeLabel: 'nearly cloud-free deep column (Rayleigh dominated)' },
  gas4: { temperatureRangeK: [800, 1400], deckBar: 0.6, proxyComposition: SOLAR_MIX, tone: { saturation: 0.1, lightness: -0.14 },
    haze: { tau: 0.05, angstrom: 0.5, albedo: [0.75, 0.55, 0.45], g: 0.5 }, hazeLabel: 'alkali-metal absorbing haze (dark, red-brown)' },
  gas5: { temperatureRangeK: [1400, 2600], deckBar: 0.3, proxyComposition: SOLAR_MIX, tone: { saturation: -0.18, lightness: 0.08 },
    haze: { tau: 0.12, angstrom: 0.5, albedo: [0.98, 0.95, 0.9], g: 0.7 }, hazeLabel: 'high silicate/iron cloud haze' },
  ammoniaLife: { temperatureRangeK: [100, 150], deckBar: 0.7, proxyComposition: SOLAR_MIX, tone: { saturation: 0.2, lightness: -0.06 },
    haze: { tau: 0.1, angstrom: 1.5, albedo: [0.95, 0.95, 0.8], g: 0.65 }, hazeLabel: 'ammonia-ice deck under an olive-tinged absorbing haze' },
  waterLife: { temperatureRangeK: [150, 250], deckBar: 1.2, proxyComposition: SOLAR_MIX, tone: { saturation: 0.2, lightness: -0.06 },
    haze: { tau: 0.07, angstrom: 1.2, albedo: [0.98, 0.93, 0.84], g: 0.68 }, hazeLabel: 'water-cloud deck under a warm amber haze' },
  waterGiantLife: { temperatureRangeK: [150, 250], deckBar: 1.0, proxyComposition: { water: 98.4, ammonia: 0.8, methane: 0.8 }, tone: { saturation: 0.18, lightness: -0.05 },
    haze: { tau: 0.08, angstrom: 1.0, albedo: [0.985, 0.95, 0.88], g: 0.7 }, hazeLabel: 'water-ice/droplet haze with a warm tinge' },
  waterGiant: { temperatureRangeK: [140, 360], deckBar: 0.6, proxyComposition: { water: 98.4, ammonia: 0.8, methane: 0.8 }, tone: { saturation: 0.14, lightness: -0.04 },
    haze: { tau: 0.12, angstrom: 0.3, albedo: [0.995, 0.995, 0.995], g: 0.75 }, hazeLabel: 'bright grey water-ice crystal haze' },
  helium: { temperatureRangeK: [40, 1000], deckBar: 1.5, proxyComposition: { helium: 90, hydrogen: 10 }, tone: { saturation: 0.12, lightness: -0.05 },
    haze: { tau: 0.03, angstrom: 1.0, albedo: [0.97, 0.97, 0.96], g: 0.6 }, hazeLabel: 'thin grey haze over a weakly scattering helium column' },
  heliumRich: { temperatureRangeK: [60, 1800], deckBar: 1.2, proxyComposition: { hydrogen: 66.5, helium: 33.5 }, tone: { saturation: 0.12, lightness: -0.06 },
    haze: { tau: 0.05, angstrom: 1.0, albedo: [0.97, 0.97, 0.965], g: 0.6 }, hazeLabel: 'thin grey haze over a helium-enriched column' }
};

/** Reference giant for circulation ratios: the owner-catalog median rotation
 * (about 1.1e5 s for every Sudarsky class) and a typical radius. */
export const CIRCULATION_REFERENCE = Object.freeze({ rotationPeriodS: 1.1e5, radiusM: 6.5e7 });
/** Column scale reference: Jupiter's surface gravity (m/s^2). */
export const REFERENCE_GRAVITY = 24.79;
/** Display bounds (documented in the ADR, not physics). */
export const GAS_DISPLAY_LIMITS = Object.freeze({
  jetRatio: [0.55, 1.75] as const,
  vortexRatio: [0.75, 1.35] as const,
  polarOnsetDeg: [52, 74] as const,
  /** Column scale g_ref / g: a 2.5 m/s^2 giant is not 10x hazier on screen. */
  columnScale: [0.02, 5] as const,
  /** Per-channel total vertical extinction of the drawn layer. */
  maxExtinction: 0.8,
  /** Spherical-shell airmass cap sqrt(pi R / 2H); default when T/R unknown. */
  airmassCap: [8, 300] as const,
  defaultAirmassCap: 40
});

const AVOGADRO = 6.02214076e23;
const R_GAS = 8.314462618;
const clampTo = (x: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, x));
const fmt = (x: number, digits = 3) => Number(x.toPrecision(digits)).toString();

export interface GasGiantFacts {
  kind: GasClassKey;
  temperatureK: number | null;
  radiusM: number | null;
  gravity: number | null;
  gravitySource: string | null;
  rotationPeriodS: number | null;
  tidalLock: boolean | null;
  /** Mixing ratios in percent (normalised), recorded or class proxy. */
  composition: Readonly<Record<string, number>>;
  compositionSource: 'recorded' | 'class proxy';
  meanMolarMass: number;
  scaleHeightM: number | null;
}

export interface GasCirculation {
  /** Multiplier on the family's jet count (1 = reference giant). */
  jetRatio: number;
  /** Multiplier on vortex size. */
  vortexRatio: number;
  /** Latitude (degrees) where zonal banding yields to polar turbulence. */
  polarOnsetDeg: number;
  /** Temperature position inside the class, -1 coldest .. +1 hottest (0 unknown). */
  tone: number;
}

/** Column optics for the gas shading layer (all per R, G, B). */
export interface GasColumnOptics {
  rayleighTau: Rgb;
  /** Aerosol scattering optical depth (omega * tau). */
  hazeScatterTau: Rgb;
  /** Total extinction: Rayleigh + aerosol + molecular absorption. */
  extinctionTau: Rgb;
  hazeG: number;
  airmassCap: number;
  /** Issue #102 limb haze (gas-column-5): cap of the VIEW-path airmass only, the
   * display geometry shared with the limb shell (gasLimbHaze.ts). Absent = airmassCap.
   * The incidence (sun) path keeps `airmassCap`, so the accepted terminator is unchanged. */
  limbAirmassCap?: number;
}

export interface GasGiantModel {
  version: typeof GAS_PHYSICS_VERSION;
  facts: GasGiantFacts;
  circulation: GasCirculation;
  /** null when gravity is unknown: plain diffuse shading, no layer. */
  optics: GasColumnOptics | null;
  notes: { recorded: string[]; derived: string[]; illustrative: string[]; unknown: string[] };
}

/** Normalised composition (percent) from the recorded field, or the class proxy. */
function compositionOf(scan: RawScan, kind: GasClassKey): { composition: Record<string, number>; source: GasGiantFacts['compositionSource']; unknownNames: string[]; unusable: boolean } {
  const recorded = mixture(normalizeEnvironment(scan).composition, null);
  // A recording with no gas of tabulated optics (only unknown names, or only
  // non-positive shares) resolves to 100 % 'unresolved': that is not usable
  // composition, so the flagged class proxy is used instead.
  const usable = Object.keys(recorded.composition).some(k => k !== 'unresolved');
  if (recorded.source === 'recorded' && usable)
    return { composition: recorded.composition, source: 'recorded', unknownNames: recorded.unknownNames, unusable: false };
  const proxy = GAS_CLASS_PHYSICS[kind].proxyComposition;
  const total = Object.values(proxy).reduce((a, b) => a + b, 0);
  return { composition: Object.fromEntries(Object.entries(proxy).map(([k, v]) => [k, v * 100 / total])), source: 'class proxy', unknownNames: recorded.unknownNames,
    unusable: recorded.source === 'recorded' };
}

/** Recorded-temperature position in the class span (log scale), -1..1. */
export function temperatureTone(kind: GasClassKey, temperatureK: number | null): number {
  if (temperatureK === null || !(temperatureK > 0)) return 0;
  const [lo, hi] = GAS_CLASS_PHYSICS[kind].temperatureRangeK;
  const x = (Math.log(temperatureK) - Math.log(lo)) / (Math.log(hi) - Math.log(lo));
  return Math.max(-1, Math.min(1, 2 * x - 1));
}

/** Rhines-scaled circulation ratios; 1 / neutral when inputs are missing. */
export function gasCirculation(facts: Pick<GasGiantFacts, 'kind' | 'radiusM' | 'rotationPeriodS' | 'temperatureK'>): GasCirculation {
  const tone = temperatureTone(facts.kind, facts.temperatureK);
  if (facts.rotationPeriodS === null || facts.radiusM === null) return { jetRatio: 1, vortexRatio: 1, polarOnsetDeg: 62, tone };
  const ref = CIRCULATION_REFERENCE;
  const ratio = Math.sqrt((ref.rotationPeriodS / facts.rotationPeriodS) * (facts.radiusM / ref.radiusM));
  const jetRatio = clampTo(ratio, GAS_DISPLAY_LIMITS.jetRatio);
  return {
    jetRatio,
    vortexRatio: clampTo(1 / Math.sqrt(jetRatio), GAS_DISPLAY_LIMITS.vortexRatio),
    polarOnsetDeg: clampTo(62 + 9 * Math.log2(jetRatio), GAS_DISPLAY_LIMITS.polarOnsetDeg),
    tone
  };
}

/** Vertical column optics above the class reflecting level (see module doc). */
/** `deckBar` defaults to the class analogue; Issue #102 passes the deck
 * model's (bounded, illustrative) reflecting level and cold-trapped water /
 * methane fractions (0-1) above it. */
export function gasColumnOptics(facts: GasGiantFacts, deckBar = GAS_CLASS_PHYSICS[facts.kind].deckBar,
  absorbers: { water?: number; methane?: number } = {}): { optics: GasColumnOptics | null; clamped: boolean; columnScale: number | null } {
  if (facts.gravity === null || !(facts.gravity > 0)) return { optics: null, clamped: false, columnScale: null };
  const physics = GAS_CLASS_PHYSICS[facts.kind];
  const rawScale = REFERENCE_GRAVITY / facts.gravity;
  const columnScale = clampTo(rawScale, GAS_DISPLAY_LIMITS.columnScale);
  // Column number density above the deck at the CLAMPED display gravity.
  const gravity = REFERENCE_GRAVITY / columnScale;
  const molecularMassKg = facts.meanMolarMass / 1000 / AVOGADRO;
  const column = deckBar * 1e5 / (molecularMassKg * gravity);
  const fractions = Object.entries(facts.composition).map(([name, percent]) => [name, percent / 100] as const);
  const rayleigh = RGB_WAVELENGTHS_M.map(wavelength =>
    fractions.reduce((sum, [name, x]) => sum + x * rayleighCrossSection(GASES[name], wavelength), 0) * column) as unknown as Rgb;
  const methane = Math.min(absorbers.methane ?? Infinity, (facts.composition.methane ?? 0) / 100);
  const water = Math.min(absorbers.water ?? Infinity, (facts.composition.water ?? 0) / 100);
  const absorption = [0, 1, 2].map(i => (methane * METHANE_ABSORPTION[i] + water * WATER_ABSORPTION[i]) * column);
  const haze = physics.haze;
  const hazeTau = RGB_WAVELENGTHS_M.map(w => haze.tau * columnScale * (w / 550e-9) ** -haze.angstrom);
  let clamped = rawScale !== columnScale;
  const extinction = [0, 1, 2].map(i => rayleigh[i] + hazeTau[i] + absorption[i]);
  // Display bound: scale every component of a channel together (keeps ratios).
  const scale = [0, 1, 2].map(i => extinction[i] > GAS_DISPLAY_LIMITS.maxExtinction ? GAS_DISPLAY_LIMITS.maxExtinction / extinction[i] : 1);
  if (scale.some(s => s < 1)) clamped = true;
  let airmassCap: number = GAS_DISPLAY_LIMITS.defaultAirmassCap;
  if (facts.scaleHeightM !== null && facts.radiusM !== null)
    airmassCap = clampTo(Math.sqrt(Math.PI * facts.radiusM / (2 * facts.scaleHeightM)), GAS_DISPLAY_LIMITS.airmassCap);
  return {
    optics: {
      rayleighTau: rayleigh.map((t, i) => t * scale[i]) as unknown as Rgb,
      hazeScatterTau: hazeTau.map((t, i) => t * haze.albedo[i] * scale[i]) as unknown as Rgb,
      extinctionTau: extinction.map((t, i) => t * scale[i]) as unknown as Rgb,
      hazeG: haze.g,
      airmassCap
    },
    clamped,
    columnScale
  };
}

/** Facts, circulation, optics and provenance notes for one gas giant (null: not a gas class). */
/** `reflecting` (Issue #102): the deck model's reflecting level and cold-trapped
 * absorbers; omitted, the class analogue level is used as in gas-physics-1. */
export function gasGiantModel(scan: RawScan,
  reflecting: { deckBar: number; source: 'deck' | 'class analogue'; absorbers: { water?: number; methane?: number } } | null = null): GasGiantModel | null {
  const env = normalizeEnvironment(scan);
  if (!isGasClass(env.planetClass)) return null;
  const kind = env.planetClass;
  const notes: GasGiantModel['notes'] = { recorded: [], derived: [], illustrative: [], unknown: [] };
  const radius = numberField(scan, 'Radius');
  const radiusM = radius !== null && radius > 0 ? radius : null;
  const gravity = gravityOf(scan);
  const period = numberField(scan, 'RotationPeriod');
  const rotationPeriodS = period !== null && period !== 0 ? Math.abs(period) : null;
  const mix = compositionOf(scan, kind);
  const meanMolarMass = Object.entries(mix.composition).reduce((sum, [name, percent]) => sum + GASES[name].molarMass * percent / 100, 0);
  const scaleHeightM = env.temperatureK !== null && env.temperatureK > 0 && gravity.value !== null
    ? R_GAS * env.temperatureK / (meanMolarMass / 1000 * gravity.value) : null;
  const facts: GasGiantFacts = {
    kind, temperatureK: env.temperatureK, radiusM, gravity: gravity.value, gravitySource: gravity.source,
    rotationPeriodS, tidalLock: env.tidalLock, composition: mix.composition, compositionSource: mix.source,
    meanMolarMass, scaleHeightM
  };
  const circulation = gasCirculation(facts);
  const column = reflecting ? gasColumnOptics(facts, reflecting.deckBar, reflecting.absorbers) : gasColumnOptics(facts);

  if (env.temperatureK !== null && env.temperatureK > 0) notes.recorded.push('SurfaceTemperature ' + fmt(env.temperatureK, 4) + ' K: colour tone ' + (circulation.tone >= 0 ? '+' : '') + circulation.tone.toFixed(2) + ' within the class span ' + GAS_CLASS_PHYSICS[kind].temperatureRangeK.join('–') + ' K.');
  else notes.unknown.push((env.temperatureK === null ? 'SurfaceTemperature not recorded' : 'SurfaceTemperature recorded as ' + fmt(env.temperatureK, 4) + ' K (not physical)') + ': neutral class tone.');
  if (rotationPeriodS !== null && radiusM !== null) {
    notes.recorded.push('RotationPeriod ' + fmt(rotationPeriodS / 3600, 3) + ' h' + (period! < 0 ? ' (retrograde)' : '') + (env.tidalLock ? ', tidally locked' : '') + '; Radius ' + fmt(radiusM / 1000, 4) + ' km.');
    notes.derived.push('Band scale ×' + circulation.jetRatio.toFixed(2) + ' (Rhines scaling, jets ∝ √(Ωa), relative to a ' + fmt(CIRCULATION_REFERENCE.rotationPeriodS / 3600, 3) + ' h, ' + fmt(CIRCULATION_REFERENCE.radiusM / 1000, 3) + ' km reference giant); vortex size ×' + circulation.vortexRatio.toFixed(2) + '; polar turbulence above ' + circulation.polarOnsetDeg.toFixed(0) + '°.');
  } else notes.unknown.push((rotationPeriodS === null && radiusM === null ? 'RotationPeriod and Radius' : rotationPeriodS === null ? 'RotationPeriod' : 'Radius') + ' not recorded: the family’s authored band scale is used.');
  if (mix.source === 'recorded') notes.recorded.push('AtmosphereComposition: ' + Object.entries(mix.composition).sort((a, b) => b[1] - a[1]).map(([k, v]) => GASES[k].label + ' ' + fmt(v, 3) + '%').join(', ') + '.');
  else notes.illustrative.push((mix.unusable ? 'AtmosphereComposition recorded without any gas of tabulated optics' : 'AtmosphereComposition not recorded') + ': class proxy ' + Object.entries(mix.composition).map(([k, v]) => GASES[k].label + ' ' + fmt(v, 3) + '%').join(', ') + ' (assumed).');
  if (mix.unknownNames.length) notes.unknown.push('Gas(es) without tabulated optics, treated as an N₂-like proxy: ' + mix.unknownNames.join(', ') + '.');
  if (gravity.value !== null) {
    (gravity.source === 'recorded' ? notes.recorded : notes.derived).push('Surface gravity ' + fmt(gravity.value, 3) + ' m/s² (' + gravity.source + ').');
    if (scaleHeightM !== null) notes.derived.push('Scale height ' + fmt(scaleHeightM / 1000, 3) + ' km (mean molar mass ' + fmt(meanMolarMass, 3) + ' g/mol).');
  }
  if (column.optics) {
    const o = column.optics;
    notes.derived.push('Molecular Rayleigh optical depth above the reflecting level (R/G/B): ' + o.rayleighTau.map(t => fmt(t, 2)).join(' / ') + '.');
    notes.illustrative.push(reflecting?.source === 'deck'
      ? 'Reflecting level ' + Number(reflecting.deckBar.toPrecision(3)) + ' bar from the candidate deck model; aerosol haze (' + GAS_CLASS_PHYSICS[kind].hazeLabel + ') is a class analogue. The game records neither. Haze column scales with 1/g like the gas.'
      : 'Reflecting level ' + GAS_CLASS_PHYSICS[kind].deckBar + ' bar and aerosol haze (' + GAS_CLASS_PHYSICS[kind].hazeLabel + ') are class analogues; the game records neither. Haze column scales with 1/g like the gas.');
    const reduced = (['water', 'methane'] as const).filter(k => reflecting?.absorbers[k] !== undefined
      && reflecting.absorbers[k]! < (facts.composition[k] ?? 0) / 100);
    if (reduced.length) notes.derived.push('Absorption by ' + reduced.join(' and ') + ' above the reflecting level limited to its saturation mixing ratio at the tropopause (cold trap, assumed profile; Rayleigh column keeps the deep mean molar mass).');
    if (column.clamped) notes.illustrative.push('Layer thickness limited for display (column scale ' + fmt(column.columnScale!, 3) + ', max extinction ' + GAS_DISPLAY_LIMITS.maxExtinction + ').');
  } else notes.unknown.push('Surface gravity unknown (no SurfaceGravity or MassEM + Radius): no gas-column limb layer is drawn.');
  notes.illustrative.push('Cloud bands, storms and polar structure are original procedural art seeded by system address and BodyID; positions are not observations.');
  return { version: GAS_PHYSICS_VERSION, facts, circulation, optics: column.optics, notes };
}
