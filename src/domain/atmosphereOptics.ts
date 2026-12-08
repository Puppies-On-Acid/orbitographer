/**
 * M3 Priority 5 Stage A — atmospheric optics from RECORDED journal data.
 *
 * Converts one terrestrial body's Scan fields into the small set of numbers
 * the shared atmosphere shader needs, and states which of them are recorded,
 * derived from recorded values under a stated physical model, or purely
 * illustrative. Nothing missing is filled in silently.
 *
 * Physics (documented approximations, not radiative transfer):
 * - Gas (Rayleigh) scattering: vertical optical depth tau(lambda) =
 *   N_col * sum_i x_i sigma_i(lambda), with the column number density
 *   N_col = P / (g * mean molecular mass) from RECORDED SurfacePressure and
 *   SurfaceGravity (or g = G M / R^2 from recorded MassEM and Radius), and
 *   per-gas cross-sections sigma = 32 pi^3 (n-1)^2 F_K / (3 lambda^4 N_L^2)
 *   from tabulated STP refractivities (n-1) and King factors F_K. Gas mixing
 *   ratios come from the recorded AtmosphereComposition (treated as mole
 *   fractions — the journal does not state the basis) or, when that is not
 *   recorded, from the recorded atmosphere TYPE (labelled as an assumption).
 * - Scale height H = R_gas T / (M g) from the recorded surface temperature.
 *   The shader works in "display" geometry whose scale height is never
 *   thinner than DISPLAY_MIN_SCALE_HEIGHT of the displayed radius, so a
 *   physically ~0.1 %-thick layer stays resolvable on screen. The VERTICAL
 *   optical depth (disk haze, sunlight reddening) is preserved exactly; the
 *   grazing (limb) optical depth is then lower than physical by about
 *   sqrt(H / H_display). Stated in the notes.
 * - Gas absorption: coarse visible methane and water-vapour band averages;
 *   no bolometric/IR absorption is converted to visible opacity.
 * - Aerosols / haze (Mie): unmeasured. A negligible, explicitly illustrative
 *   background is separate from the gas. A hot/thick gas name is never
 *   taken as evidence of opaque acid/tholin/water-droplet cloud decks.
 * - Multiple scattering: an isotropic source per channel from the two-stream
 *   slab reflectance including absorption, calibrated against a Monte Carlo
 *   reference (see `multipleScatteringFactor`). Documented approximation.
 *
 * RGB channels use effective wavelengths 680 / 550 / 440 nm for linear-sRGB
 * R / G / B — an approximation that ignores the full spectral response.
 */
import type { RawScan } from './types.ts';
import { numberField } from './types.ts';
import { normalizeEnvironment } from './environment.ts';
import type { AtmosphereKey } from './environment.ts';

export const ATMOSPHERE_MODEL_VERSION = 'p5-atmosphere-3';
export type Rgb = readonly [number, number, number];

/** Effective wavelengths (m) for the linear-sRGB R, G, B channels. */
export const RGB_WAVELENGTHS_M: Rgb = [680e-9, 550e-9, 440e-9];
const LOSCHMIDT = 2.6867811e25;     // m^-3 at 273.15 K, 1 atm (refractivity reference)
const AMU = 1.66053906660e-27;      // kg
const R_GAS = 8.314462618;          // J/(mol K)
const G_NEWTON = 6.67430e-11;
const EARTH_MASS = 5.9722e24;       // kg (journal MassEM unit)
const ATM = 101325;

/** Display scale height floor and ceiling as a fraction of the displayed radius. */
export const DISPLAY_MIN_SCALE_HEIGHT = 0.007;
export const DISPLAY_MAX_SCALE_HEIGHT = 0.05;
// In spherical gravity the isothermal potential increment is g0*h/(1+h/R).
// Bound the relative correction to the constant-g exponent to 10%.
const MAX_COLUMN_POTENTIAL_CORRECTION = 0.10;
export const MAX_LOCAL_ATMOSPHERE_ALTITUDE = MAX_COLUMN_POTENTIAL_CORRECTION / (1 - MAX_COLUMN_POTENTIAL_CORRECTION);
/** Illustrative display scale height when temperature/radius/gravity are not recorded. */
export const DISPLAY_DEFAULT_SCALE_HEIGHT = 0.01;

interface GasData { label: string; refractivity: number; king: number; molarMass: number }
/** STP refractivity (n-1) near 550 nm, King correction factor, molar mass (g/mol). */
export const GASES: Readonly<Record<string, GasData>> = {
  nitrogen: { label: 'N₂', refractivity: 2.98e-4, king: 1.034, molarMass: 28.014 },
  oxygen: { label: 'O₂', refractivity: 2.71e-4, king: 1.096, molarMass: 31.998 },
  argon: { label: 'Ar', refractivity: 2.81e-4, king: 1.0, molarMass: 39.948 },
  carbondioxide: { label: 'CO₂', refractivity: 4.49e-4, king: 1.15, molarMass: 44.01 },
  methane: { label: 'CH₄', refractivity: 4.44e-4, king: 1.0, molarMass: 16.043 },
  ammonia: { label: 'NH₃', refractivity: 3.79e-4, king: 1.0, molarMass: 17.031 },
  water: { label: 'H₂O', refractivity: 2.56e-4, king: 1.0, molarMass: 18.015 },
  helium: { label: 'He', refractivity: 3.5e-5, king: 1.0, molarMass: 4.0026 },
  hydrogen: { label: 'H₂', refractivity: 1.39e-4, king: 1.0, molarMass: 2.016 },
  neon: { label: 'Ne', refractivity: 6.7e-5, king: 1.0, molarMass: 20.18 },
  sulphurdioxide: { label: 'SO₂', refractivity: 6.86e-4, king: 1.0, molarMass: 64.066 },
  // Hot vapour atmospheres: no reliable visible refractivity tabulated here;
  // a generic heavy-molecule value is used and flagged.
  silicates: { label: 'silicate vapour', refractivity: 5.0e-4, king: 1.0, molarMass: 60.08 },
  iron: { label: 'iron vapour', refractivity: 5.0e-4, king: 1.0, molarMass: 55.845 },
  unresolved: { label: 'unresolved gas (N₂-like optical proxy)', refractivity: 2.98e-4, king: 1.034, molarMass: 28.014 }
};
const GENERIC_GASES = new Set(['silicates', 'iron', 'unresolved']);
const GAS_ALIASES: Readonly<Record<string, string>> = { sulfurdioxide: 'sulphurdioxide', silicatevapour: 'silicates' };

/** Rayleigh scattering cross-section (m^2) of one molecule at wavelength (m). */
export function rayleighCrossSection(gas: GasData, wavelengthM: number): number {
  return 32 * Math.PI ** 3 * gas.refractivity ** 2 * gas.king / (3 * wavelengthM ** 4 * LOSCHMIDT ** 2);
}

/** Band-averaged methane absorption cross-sections (m^2/molecule) for R, G, B
 * (~0.05 / 0.005 / 0 per km-amagat; weak visible bands at 619 and 727 nm). */
export const METHANE_ABSORPTION: Rgb = [1.9e-30, 1.9e-31, 0];
/** Weak visible overtone bands of water VAPOUR, not white droplets or IR
 * opacity. Deliberately coarse band averages, not line-by-line HITRAN.
 * CO₂/N₂/SO₂ have no strong absorption in these effective visible bands;
 * SO₂'s strong UV absorption does not imply yellow acid clouds. */
export const WATER_ABSORPTION: Rgb = [4e-31, 1e-32, 0];

/** Atmosphere-type default composition, used ONLY when AtmosphereComposition
 * is not recorded (flagged as an assumption). */
const TYPE_COMPOSITION: Readonly<Partial<Record<AtmosphereKey, Readonly<Record<string, number>>>>> = {
  earthlike: { nitrogen: 78, oxygen: 21, argon: 1 },
  ammonia: { ammonia: 100 }, water: { water: 100 }, carbonDioxide: { carbondioxide: 100 },
  methane: { methane: 100 }, helium: { helium: 100 }, argon: { argon: 100 }, neon: { neon: 100 },
  sulphurDioxide: { sulphurdioxide: 100 }, nitrogen: { nitrogen: 100 }, oxygen: { oxygen: 100 },
  silicateVapour: { silicates: 100 }, metallicVapour: { iron: 100 }
};

export interface HazeProfile {
  label: string;
  /** Vertical optical depth at 550 nm for a 1 atm column (scaled by sqrt(P/1 atm)). */
  tauAt1Atm: number;
  tauMax: number;
  /** Angstrom exponent: tau ∝ lambda^-alpha. */
  angstrom: number;
  /** Single-scattering albedo per R, G, B. */
  albedo: Rgb;
  /** Henyey–Greenstein asymmetry. */
  g: number;
  /** Aerosol scale height relative to the gas scale height. */
  heightRatio: number;
}

/** ILLUSTRATIVE aerosol assumptions per recorded atmosphere type. The game
 * records no aerosols; these are restrained analogues, never measurements.
 * Round 2 (2026-11-18, owner review): spectral single-scattering albedos and
 * heights follow the analogue's observed behaviour — cold ammonia/hydrogen
 * atmospheres are coloured by a HIGH, blue-absorbing chromophore haze above
 * the Rayleigh layer (small absorbing particles: steep Angstrom exponent 3,
 * w ~0.55 green / 0.3 blue, so neither the Rayleigh blue nor a green residue
 * dominates the veil); Venus's cloud-top albedo spectrum (~0.85 red / ~0.6
 * blue) is reproduced by a haze at 1.3x the gas scale height with
 * w = 0.996 / 0.988 / 0.970. Recorded Rayleigh columns are never changed. */
export const HAZE_PROFILES: Readonly<Record<string, HazeProfile>> = {
  earthlike: { label: 'thin background sea-salt/sulphate haze (Earth-like clean air)', tauAt1Atm: 0.07, tauMax: 0.3, angstrom: 1.3, albedo: [0.96, 0.96, 0.95], g: 0.75, heightRatio: 0.3 },
  water: { label: 'water-droplet mist (marine haze over liquid water)', tauAt1Atm: 0.07, tauMax: 1.5, angstrom: 0.4, albedo: [0.995, 0.995, 0.995], g: 0.8, heightRatio: 0.35 },
  ammonia: { label: 'high tan blue-absorbing chromophore haze (cold NH₃ analogue)', tauAt1Atm: 0.35, tauMax: 3, angstrom: 3.0, albedo: [0.98, 0.55, 0.3], g: 0.65, heightRatio: 3 },
  methane: { label: 'orange organic (tholin) haze (Titan analogue)', tauAt1Atm: 2.5, tauMax: 6, angstrom: 1.6, albedo: [0.93, 0.74, 0.46], g: 0.62, heightRatio: 2 },
  sulphurDioxide: { label: 'pale-yellow sulphuric-acid haze (Venus analogue)', tauAt1Atm: 0.5, tauMax: 30, angstrom: 0.5, albedo: [0.996, 0.988, 0.97], g: 0.72, heightRatio: 1.3 },
  venus: { label: 'pale-yellow sulphuric-acid cloud haze (hot thick CO₂: Venus analogue)', tauAt1Atm: 3, tauMax: 30, angstrom: 0.4, albedo: [0.996, 0.988, 0.97], g: 0.72, heightRatio: 1.3 },
  dust: { label: 'reddish suspended dust (Mars analogue)', tauAt1Atm: 0.6, tauMax: 2, angstrom: 0.3, albedo: [0.96, 0.84, 0.66], g: 0.62, heightRatio: 1 },
  silicateVapour: { label: 'mineral condensate haze (hot rock-vapour analogue)', tauAt1Atm: 0.4, tauMax: 4, angstrom: 0.5, albedo: [0.9, 0.85, 0.78], g: 0.6, heightRatio: 1 },
  metallicVapour: { label: 'dark metal condensate haze', tauAt1Atm: 0.4, tauMax: 4, angstrom: 0.5, albedo: [0.76, 0.72, 0.68], g: 0.6, heightRatio: 1 },
  clear: { label: 'negligible assumed aerosol haze (gas opacity computed separately)', tauAt1Atm: 0.01, tauMax: 0.05, angstrom: 1.0, albedo: [0.97, 0.97, 0.97], g: 0.7, heightRatio: 0.5 }
};
const THICK = 2, THIN = 4;
// The profiles above remain explicit analogue studies, not automatic clouds.
// Gas type/pressure cannot establish aerosol abundance or acid/tholin chemistry.

export type AtmosphereState = 'airless' | 'unrecorded' | 'atmosphere';

export interface AtmosphereFacts {
  pressurePa: number | null;
  temperatureK: number | null;
  radiusM: number | null;
  gravity: number | null;
  gravitySource: 'recorded' | 'derived (MassEM, Radius)' | null;
  /** Mean molar mass (g/mol) of the mixture used. */
  meanMolarMass: number | null;
  compositionSource: 'recorded' | 'assumed from atmosphere type' | null;
  /** Gas mixing ratios used (percent, normalised to the recorded total). */
  composition: Readonly<Record<string, number>>;
  columnKgM2: number | null;
  scaleHeightM: number | null;
}

export interface AtmosphereOptics {
  /** Optical-depth quadrature and shared dense display compositor. */
  transport?: 'dense';
  version: typeof ATMOSPHERE_MODEL_VERSION;
  /** Vertical (zenith) optical depths, R/G/B. */
  rayleighTau: Rgb;
  absorptionTau: Rgb;
  hazeTau: Rgb;
  hazeAlbedo: Rgb;
  hazeG: number;
  /** Isotropic multiple-scattering source factor per channel (Monte-Carlo-calibrated two-stream; 0 to ~5.5). */
  multipleScattering: Rgb;
  /** Gas scale height of the display geometry, in planet radii. */
  displayScaleHeight: number;
  /** Hydrostatic gas scale height before display adjustment, in planet radii. */
  physicalScaleHeight?: number;
  /** Aerosol scale height of the display geometry, in planet radii. */
  hazeScaleHeight: number;
  /** Shell top altitude above the surface, in planet radii. */
  topAltitude: number;
  /** How the gas optical depth was obtained. */
  rayleighProvenance: 'derived' | 'illustrative';
  /** Haze is always illustrative (no recorded aerosol data). */
  hazeLabel: string;
  geometryProvenance: 'derived' | 'illustrative';
}

/** Scale the entire rendered column into the local domain of the
 * constant-gravity model. Extended or unresolved profiles are optical-column
 * proxies. Their modelled visual thickness does not specify a bound atmosphere. */
export function atmosphereAltitudeScale(o: AtmosphereOptics): number {
  const nominalScale = (o.physicalScaleHeight ?? o.displayScaleHeight) / o.displayScaleHeight;
  return Math.min(nominalScale, MAX_LOCAL_ATMOSPHERE_ALTITUDE / o.topAltitude);
}

export function atmospherePhysicalRadius(o: AtmosphereOptics, displayedRadius: number): number {
  return 1 + Math.min(MAX_LOCAL_ATMOSPHERE_ALTITUDE, Math.max(0, displayedRadius - 1) * atmosphereAltitudeScale(o));
}

export function usesCompactAtmosphere(o: AtmosphereOptics): boolean {
  const nominalScale = (o.physicalScaleHeight ?? o.displayScaleHeight) / o.displayScaleHeight;
  return nominalScale * o.topAltitude > MAX_LOCAL_ATMOSPHERE_ALTITUDE;
}

export interface AtmosphereAssessment {
  version: typeof ATMOSPHERE_MODEL_VERSION;
  state: AtmosphereState;
  /** Null for airless/unrecorded bodies, or when the recorded column is zero. */
  optics: AtmosphereOptics | null;
  facts: AtmosphereFacts;
  notes: { recorded: string[]; derived: string[]; illustrative: string[]; unknown: string[] };
  summary: string;
}

const fmt = (value: number, digits = 2) => value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toPrecision(digits);
const fmtAtm = (pa: number) => fmt(pa / ATM) + ' atm';
const compact = (value: string) => value.toLowerCase().replace(/[\s_-]/g, '');
export function canonicalGasName(value: string): string {
  const name = compact(value);
  return Object.hasOwn(GAS_ALIASES, name) ? GAS_ALIASES[name] : name;
}

/**
 * Two-stream (hemispheric-mean) reflectance of a homogeneous slab of
 * extinction optical depth `extinctionTau` over a black surface, with
 * single-scattering albedo w = scattering/extinction and asymmetry g:
 * g1 = 2 - w(1+g), g2 = w(1-g), l = sqrt(g1^2 - g2^2),
 * R = g2 sinh(l t) / (l cosh(l t) + g1 sinh(l t)); conservative limit
 * g2 t / (1 + g1 t). Absorption enters through w, so multiply scattered light
 * in an absorbing haze decays the way it physically does.
 */
export function twoStreamReflectance(scatteringTau: number, extinctionTau: number, meanG: number): number {
  if (!(extinctionTau > 0) || !(scatteringTau > 0)) return 0;
  const w = Math.min(1, scatteringTau / extinctionTau);
  const g1 = 2 - w * (1 + meanG), g2 = w * (1 - meanG);
  const l = Math.sqrt(Math.max(0, g1 * g1 - g2 * g2));
  if (l * extinctionTau < 1e-6) return g2 * extinctionTau / (1 + g1 * extinctionTau);
  const x = Math.min(l * extinctionTau, 40), sh = Math.sinh(x), ch = Math.cosh(x);
  return g2 * sh / (l * ch + g1 * sh);
}

/** Two-stream total (direct + diffuse) transmittance of the same slab
 * (diffuse-incidence form): l / (l cosh(l t) + g1 sinh(l t)); conservative
 * limit 1 / (1 + g1 t). */
export function twoStreamTransmittance(scatteringTau: number, extinctionTau: number, meanG: number): number {
  if (!(extinctionTau > 0)) return 1;
  const w = Math.min(1, Math.max(0, scatteringTau / extinctionTau));
  const g1 = 2 - w * (1 + meanG), g2 = w * (1 - meanG);
  const l = Math.sqrt(Math.max(0, g1 * g1 - g2 * g2));
  if (l * extinctionTau < 1e-6) return 1 / (1 + g1 * extinctionTau);
  const x = Math.min(l * extinctionTau, 40);
  return l / (l * Math.cosh(x) + g1 * Math.sinh(x));
}

/**
 * Isotropic multiple-scattering source factor for one channel,
 * m = A R / (1 - B R) (1 + C g R^2) with the two-stream reflectance R above.
 * A, B, C were least-squares fitted (2026-11-18) so that the shader's single
 * scattering + this isotropic source reproduces an independent plane-
 * parallel Monte Carlo reference (scripts/m3/atmosphere-reference-mc.ts:
 * Rayleigh, Henyey-Greenstein w = 0.8-0.995, tau 0.1-30, nadir and 60 deg
 * views): within ~+/-12 % for Rayleigh and mixed slabs and ~10 % for a
 * Venus-like conservative haze; strongly absorbing thick hazes come out up
 * to ~30 % darker than the reference (never brighter). Replaces the
 * stage-1 factor, which ignored absorption beyond w^2 and was up to 2.4x
 * too bright for absorbing hazes.
 */
export const MULTIPLE_SCATTERING_FIT = Object.freeze({ A: 1.32, B: 0.59, C: 1.2 });
export function multipleScatteringFactor(scatteringTau: number, extinctionTau: number, meanG: number): number {
  const R = twoStreamReflectance(scatteringTau, extinctionTau, meanG);
  const { A, B, C } = MULTIPLE_SCATTERING_FIT;
  return A * R / (1 - B * R) * (1 + C * meanG * R * R);
}

/** Recorded-or-derived surface gravity (m/s^2). Shared with the gas-giant
 * column model (`gasGiantPhysics.ts`). */
export function gravityOf(scan: RawScan): { value: number | null; source: AtmosphereFacts['gravitySource'] } {
  const recorded = numberField(scan, 'SurfaceGravity');
  if (recorded !== null && recorded > 0) return { value: recorded, source: 'recorded' };
  const mass = numberField(scan, 'MassEM'), radius = numberField(scan, 'Radius');
  if (mass !== null && mass > 0 && radius !== null && radius > 0) {
    const value = G_NEWTON * (mass / radius) * (EARTH_MASS / radius);
    if (Number.isFinite(value) && value > 0) return { value, source: 'derived (MassEM, Radius)' };
  }
  return { value: null, source: null };
}

/** Mixing ratios from the recorded composition or (flagged) from the type.
 * Shared with the gas-giant column model (`gasGiantPhysics.ts`). */
export function mixture(composition: ReadonlyMap<string, number> | null, type: AtmosphereKey | null) {
  const out: Record<string, number> = {};
  let source: AtmosphereFacts['compositionSource'] = null;
  const unknownNames: string[] = [];
  if (composition && composition.size) {
    source = 'recorded';
    for (const [rawName, percent] of composition) {
      const gas = canonicalGasName(rawName);
      // Preserve the existing optical proxy without resolving the recorded metal species.
      const name = gas === 'metallicvapour' || gas === 'metals' ? 'iron' : gas;
      if (!(percent > 0)) continue;
      if (!Object.hasOwn(GASES, name)) { unknownNames.push(rawName); continue; }
      out[name] = (out[name] ?? 0) + percent;
    }
  }
  if (source === 'recorded') {
    const known = Object.values(out).reduce((a, b) => a + b, 0);
    // Do not promote 10% of a known gas to a fabricated 100% atmosphere.
    if (known < 99.5) out.unresolved = 100 - known;
  }
  if (!Object.keys(out).length && type && TYPE_COMPOSITION[type]) {
    source = 'assumed from atmosphere type';
    Object.assign(out, TYPE_COMPOSITION[type]);
  }
  const total = Object.values(out).reduce((a, b) => a + b, 0);
  if (total > 0) for (const key of Object.keys(out)) out[key] = out[key] * 100 / total;
  return { composition: out, source: total > 0 ? source : null, unknownNames };
}

/**
 * Atmospheric optics for one terrestrial body, or an explicit airless /
 * unrecorded assessment. `scan` must belong to a terrestrial planet (gas
 * giants are outside Stage A and return null).
 */
export function assessAtmosphere(scan: RawScan): AtmosphereAssessment | null {
  const env = normalizeEnvironment(scan);
  const terrestrial = ['earth', 'water', 'ammonia', 'rocky', 'rockyIce', 'icy', 'hmc', 'metalRich'];
  if (!env.planetClass || !terrestrial.includes(env.planetClass)) return null;
  const notes = { recorded: [] as string[], derived: [] as string[], illustrative: [] as string[], unknown: [] as string[] };
  if (scan.AtmosphereComposition !== undefined && scan.AtmosphereComposition !== null && env.composition === null)
    notes.unknown.push('AtmosphereComposition is malformed/unusable; any type-based mixture below is explicitly assumed, not measured.');
  const radius = numberField(scan, 'Radius');
  const gravity = gravityOf(scan);
  const facts: AtmosphereFacts = {
    pressurePa: env.atmospherePressurePa, temperatureK: env.temperatureK, radiusM: radius !== null && radius > 0 ? radius : null,
    gravity: gravity.value, gravitySource: gravity.source, meanMolarMass: null, compositionSource: null, composition: {},
    columnKgM2: null, scaleHeightM: null
  };
  const base = { version: ATMOSPHERE_MODEL_VERSION, facts, notes } as const;
  if (env.atmosphere === 'none') {
    notes.recorded.push('No atmosphere recorded.');
    if (env.atmospherePressurePa !== null && env.atmospherePressurePa > 0) {
      notes.recorded.push('SurfacePressure ' + fmtAtm(env.atmospherePressurePa) + ' is also recorded; the explicit "no atmosphere" record is kept and no scattering is drawn.');
    }
    return { ...base, state: 'airless', optics: null, summary: 'Airless (recorded) · no atmospheric scattering' };
  }
  const mix = mixture(env.composition, env.atmosphere);
  if (env.atmosphere === null && !mix.source) {
    notes.unknown.push('Atmosphere type not recorded (or contradictory): no atmosphere is drawn.');
    return { ...base, state: 'unrecorded', optics: null, summary: 'Atmosphere not recorded · none drawn' };
  }
  facts.composition = mix.composition;
  facts.compositionSource = mix.source;
  const typeLabel = env.atmosphere ?? 'composition only';
  notes.recorded.push('Atmosphere type: ' + typeLabel + (env.atmosphereModifiers ? ' (' + ['hot', 'thick', 'thin'].filter((_, i) => env.atmosphereModifiers! & (1 << i)).join(', ') + ')' : '') + '.');
  const mixText = Object.entries(mix.composition).sort((a, b) => b[1] - a[1]).map(([k, v]) => GASES[k].label + ' ' + fmt(v, 3) + '%').join(', ');
  if (mix.source === 'recorded') {
    const raw = [...env.composition!].sort((x, y) => y[1] - x[1]);
    const recordedTotal = raw.reduce((sum, [, v]) => sum + v, 0);
    notes.recorded.push('AtmosphereComposition (treated as mole fractions): ' + raw.map(([k, v]) =>
      (GASES[canonicalGasName(k)]?.label ?? k) + ' ' + fmt(v, 3) + '%').join(', ') + '.');
    if (Math.abs(recordedTotal - 100) > 0.5 || mix.unknownNames.length) notes.illustrative.push('Unresolved composition uses an explicitly assumed N₂-like optical/mass proxy; recognised percentages are preserved: ' + mixText + '.');
  }
  else if (mix.source) notes.illustrative.push('AtmosphereComposition missing or unusable: assumed ' + mixText + ' from the recorded atmosphere type.');
  if (mix.unknownNames.length) notes.unknown.push('Unrecognised composition entries unresolved: ' + mix.unknownNames.join(', ') + '.');
  const generic = Object.keys(mix.composition).filter(k => GENERIC_GASES.has(k));
  if (generic.some(gas => gas !== 'unresolved')) {
    notes.illustrative.push('Mineral and metallic gas optics use generic heavy-molecule proxies. Aggregate metal labels do not identify iron.');
  }
  const compositionIsDerived = mix.source === 'recorded' && !generic.length && !mix.unknownNames.length;
  const molar = Object.entries(mix.composition).reduce((sum, [k, v]) => sum + GASES[k].molarMass * v / 100, 0);
  facts.meanMolarMass = molar > 0 ? molar : null;

  const pressure = env.atmospherePressurePa;
  if (pressure !== null) notes.recorded.push('SurfacePressure ' + fmtAtm(pressure) + '.');
  if (pressure === 0) {
    notes.recorded.push('Recorded surface pressure is zero: no scattering column, nothing drawn.');
    return { ...base, state: 'atmosphere', optics: null, summary: 'Atmosphere recorded with zero pressure · no scattering drawn' };
  }
  if (gravity.source === 'recorded') notes.recorded.push('SurfaceGravity ' + fmt(gravity.value!, 3) + ' m/s².');
  else if (gravity.source) notes.derived.push('Surface gravity ' + fmt(gravity.value!, 3) + ' m/s² from recorded MassEM and Radius (SurfaceGravity not recorded).');
  if (facts.temperatureK !== null) notes.recorded.push('SurfaceTemperature ' + Math.round(facts.temperatureK) + ' K.');

  // ---- Gas column and Rayleigh / absorption optical depths ------------------
  let rayleigh: [number, number, number] = [0, 0, 0];
  const absorption: [number, number, number] = [0, 0, 0];
  let rayleighProvenance: AtmosphereOptics['rayleighProvenance'];
  const modifiers = env.atmosphereModifiers ?? 0;
  if (pressure !== null && gravity.value !== null && facts.meanMolarMass) {
    facts.columnKgM2 = pressure / gravity.value;
    const column = facts.columnKgM2 / (facts.meanMolarMass * AMU); // molecules / m^2
    for (let c = 0; c < 3; c++) {
      let sigma = 0;
      for (const [k, v] of Object.entries(mix.composition)) sigma += v / 100 * rayleighCrossSection(GASES[k], RGB_WAVELENGTHS_M[c]);
      rayleigh[c] = column * sigma;
      absorption[c] = column * ((mix.composition.methane ?? 0) / 100 * METHANE_ABSORPTION[c]
        + (mix.composition.water ?? 0) / 100 * WATER_ABSORPTION[c]);
    }
    if (![...rayleigh, ...absorption, facts.columnKgM2].every(v => Number.isFinite(v) && v >= 0 && v < 1e25)) {
      facts.columnKgM2 = Number.isFinite(facts.columnKgM2) ? facts.columnKgM2 : null;
      notes.unknown.push('Recorded column exceeds the stable ideal-gas/RGB model range; no atmosphere is fabricated.');
      return { ...base, state: 'atmosphere', optics: null, summary: 'Atmospheric optics unavailable · extreme recorded column outside model' };
    }
    rayleighProvenance = compositionIsDerived ? 'derived' : 'illustrative';
    notes[rayleighProvenance].push('Rayleigh optical depth τ(680/550/440 nm) = ' + rayleigh.map(t => fmt(t, 2)).join(' / ') +
      ' from column P/g = ' + fmt(facts.columnKgM2, 3) + ' kg/m² and per-gas cross-sections.');
    if (absorption[0] > 0) notes[rayleighProvenance].push('Methane/water-vapour visible absorption τ(R/G) = ' + fmt(absorption[0], 2) + ' / ' + fmt(absorption[1], 2) + ' (coarse visible band averages).');
  } else {
    // Atmosphere recorded but its column is not: an illustrative reference,
    // never presented as a measurement. Thin/Thick modifiers scale it.
    const reference = modifiers & THIN ? 0.005 : modifiers & THICK ? 0.05 : 0.02;
    const relative = facts.meanMolarMass ? Object.entries(mix.composition).reduce((s, [k, v]) =>
      s + v / 100 * rayleighCrossSection(GASES[k], RGB_WAVELENGTHS_M[1]), 0) / rayleighCrossSection(GASES.nitrogen, RGB_WAVELENGTHS_M[1]) : 1;
    rayleigh = RGB_WAVELENGTHS_M.map(l => reference * relative * (RGB_WAVELENGTHS_M[1] / l) ** 4) as [number, number, number];
    rayleighProvenance = 'illustrative';
    notes.illustrative.push('Gas column UNKNOWN (' + [pressure === null ? 'SurfacePressure' : null, gravity.value === null ? 'gravity' : null]
      .filter(Boolean).join(' and ') + ' not recorded): illustrative reference optical depth τ₅₅₀ ≈ ' + fmt(rayleigh[1], 2) + ' is drawn, not a measurement.');
  }

  // ---- Scale height and display geometry -----------------------------------
  let displayScaleHeight = DISPLAY_DEFAULT_SCALE_HEIGHT;
  let physicalScaleHeight: number | undefined;
  let geometryProvenance: AtmosphereOptics['geometryProvenance'] = 'illustrative';
  if (facts.temperatureK !== null && facts.temperatureK > 0 && gravity.value !== null && facts.meanMolarMass && facts.radiusM !== null) {
    facts.scaleHeightM = (R_GAS / (facts.meanMolarMass / 1000)) * (facts.temperatureK / gravity.value);
    if (!(facts.scaleHeightM > 0) || !Number.isFinite(facts.scaleHeightM)) {
      facts.scaleHeightM = null;
      notes.unknown.push('Scale height outside the finite hydrostatic model; atmosphere not drawn.');
      return { ...base, state: 'atmosphere', optics: null, summary: 'Atmospheric optics unavailable · scale height outside model' };
    }
    const ratio = facts.scaleHeightM / facts.radiusM;
    if (Number.isFinite(ratio) && ratio > 0) physicalScaleHeight = ratio;
    displayScaleHeight = Math.min(DISPLAY_MAX_SCALE_HEIGHT, Math.max(DISPLAY_MIN_SCALE_HEIGHT, ratio));
    geometryProvenance = compositionIsDerived ? 'derived' : 'illustrative';
    notes[geometryProvenance].push('Scale height H = RT/(Mg) ≈ ' + fmt(facts.scaleHeightM / 1000, 3) + ' km (' + fmt(ratio * 100, 2) + '% of the radius).');
    if (ratio < DISPLAY_MIN_SCALE_HEIGHT) notes.illustrative.push('Display thickness exaggerated to ' + fmt(DISPLAY_MIN_SCALE_HEIGHT * 100, 2) +
      '% of the radius per scale height (×' + fmt(DISPLAY_MIN_SCALE_HEIGHT / ratio, 2) + ') so the limb is resolvable; vertical optical depth unchanged, limb optical depth ~' +
      fmt(Math.sqrt(DISPLAY_MIN_SCALE_HEIGHT / ratio), 2) + '× lower than physical.');
    else if (ratio > DISPLAY_MAX_SCALE_HEIGHT) notes.illustrative.push('Very extended atmosphere: display thickness capped at ' + fmt(DISPLAY_MAX_SCALE_HEIGHT * 100, 2) + '% of the radius per scale height.');
  } else {
    notes.illustrative.push('Scale height not derivable (' + [facts.temperatureK === null ? 'temperature' : null, gravity.value === null ? 'gravity' : null,
      facts.radiusM === null ? 'radius' : null].filter(Boolean).join(', ') + ' not recorded): illustrative display thickness.');
  }

  // ---- Illustrative haze ------------------------------------------------------
  const haze = HAZE_PROFILES.clear;
  const pressureAtm = pressure !== null ? pressure / ATM : (modifiers & THIN ? 0.03 : modifiers & THICK ? 10 : 1);
  const tau550 = Math.min(haze.tauMax, haze.tauAt1Atm * Math.sqrt(Math.max(0, pressureAtm)));
  const hazeTau = RGB_WAVELENGTHS_M.map(l => tau550 * (RGB_WAVELENGTHS_M[1] / l) ** haze.angstrom) as [number, number, number];
  notes.illustrative.push('Haze: ' + haze.label + ', τ₅₅₀ ≈ ' + fmt(tau550, 2) + ' — aerosols are NOT recorded by the game; illustrative assumption scaled by ' +
    (pressure !== null ? 'recorded' : 'illustrative') + ' pressure.');

  // ---- Multiple scattering and shell extent -----------------------------------
  const multiple = [0, 1, 2].map(c => {
    const scattering = rayleigh[c] + hazeTau[c] * haze.albedo[c];
    const extinction = rayleigh[c] + absorption[c] + hazeTau[c];
    const g = scattering > 0 ? hazeTau[c] * haze.albedo[c] * haze.g / scattering : 0;
    return multipleScatteringFactor(scattering, extinction, g);
  }) as [number, number, number];
  const hazeScaleHeight = displayScaleHeight * haze.heightRatio;
  const topAltitude = atmosphereTopAltitude(Math.max(...rayleigh) + Math.max(...absorption), Math.max(...hazeTau), displayScaleHeight, hazeScaleHeight);

  const optics: AtmosphereOptics = {
    version: ATMOSPHERE_MODEL_VERSION, rayleighTau: rayleigh, absorptionTau: absorption, hazeTau, hazeAlbedo: haze.albedo, hazeG: haze.g,
    multipleScattering: multiple, displayScaleHeight, physicalScaleHeight, hazeScaleHeight, topAltitude, rayleighProvenance, hazeLabel: haze.label, geometryProvenance
  };
  const totalTau = rayleigh[1] + absorption[1] + hazeTau[1];
  const summary = 'Atmosphere τ₅₅₀ ' + fmt(totalTau, 2) + ' · Rayleigh ' + (rayleighProvenance === 'derived'
    ? 'from recorded ' + (pressure !== null ? fmtAtm(pressure) : '') : 'ILLUSTRATIVE (column or composition assumptions)') + ' · haze illustrative';
  return { ...base, state: 'atmosphere', optics, summary };
}

/** Shell top altitude (planet radii): where the grazing optical depth of each
 * exponential profile falls below ~0.002, at least six gas scale heights,
 * at most 0.4. Shared with the gas-giant limb shell (`gasLimbHaze.ts`). */
export function atmosphereTopAltitude(gasTau: number, hazeTau: number, scaleHeight: number, hazeScaleHeight: number): number {
  const topFor = (tau: number, height: number) => tau > 0
    ? height * Math.max(6, Math.log(tau * Math.sqrt(2 * Math.PI / height) / 0.002)) : 0;
  return Math.min(0.4, Math.max(topFor(gasTau, scaleHeight), topFor(hazeTau, hazeScaleHeight), 6 * scaleHeight));
}

/** Total vertical extinction optical depth per channel. */
export function verticalOpticalDepth(optics: AtmosphereOptics): [number, number, number] {
  return [0, 1, 2].map(c => optics.rayleighTau[c] + optics.absorptionTau[c] + optics.hazeTau[c]) as [number, number, number];
}
