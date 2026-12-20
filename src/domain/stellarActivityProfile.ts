import { fnv1a32, mulberry32 } from './seededRandom.ts';
import type { StellarFamily } from './materialCatalog.ts';
import {
  CARBON_FAMILIES, COOL_GIANT_FAMILIES, S_TYPE_FAMILIES, WHITE_DWARF_FAMILIES, WOLF_RAYET_FAMILIES
} from './materialCatalog.ts';
import type { StellarScanFacts } from './stellarScan.ts';

/**
 * Individual, physics-informed ILLUSTRATIVE activity profiles.
 *
 * Layering (AR-01): recorded journal facts -> derived quantities (with provenance) -> a stable
 * individual profile (this module) -> deterministic UTC state (stellarActivitySchedule.ts) ->
 * display sampling (stellarActivitySampling.ts) -> GPU representation. Nothing in this module
 * depends on appearance mode, quality, LOD, warp, camera, selection or time.
 *
 * Seeds. The activity namespace `stellar-activity-1` is INDEPENDENT of the base material
 * version: base material seeds, bake keys and accepted maps are untouched. Every draw is a
 * named substream `fnv1a32(identity|stellar-activity-1|stream|key)` -> one Mulberry32 step,
 * so adding a new stream never reseeds an existing one. The 32-bit hash is random input
 * only; the identity is the exact decimal SystemAddress + BodyID text.
 *
 * Honesty. No measured magnetic field, activity level, cycle, wind rate, abundance or event
 * history is inferred. Missing inputs use conservative class priors marked `illustrative` or
 * `assumed-class`, never `recorded`. A body without an exact identity gets one neutral, quiet
 * illustration (no regions, no events), never a fabricated identity.
 */
export const STELLAR_ACTIVITY_VERSION = 'stellar-activity-1';

export type StellarRegime =
  | 'convective' | 'radiative' | 'evolved-cool' | 'evolved-hot' | 'wind' | 'degenerate' | 'ultracool' | 'neutron' | 'lens';
export type Provenance = 'recorded' | 'derived' | 'assumed-class' | 'illustrative' | 'unknown';

/** IAU 2015 nominal solar values (Prsa et al. 2016). */
export const GM_SUN = 1.3271244e20;
export const R_SUN_M = 6.957e8;
export const T_SUN_K = 5772;
const LOGG_SUN_CGS = Math.log10(GM_SUN / (R_SUN_M * R_SUN_M) * 100);
const U64_MAX = 18_446_744_073_709_551_615n;

/** Exact identity text (decimal u64 SystemAddress + safe BodyID) or null when not exact. */
export function activityIdentity(address: string | null | undefined, bodyId: number | null | undefined): string | null {
  if (typeof address !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(address) || BigInt(address) > U64_MAX) return null;
  if (typeof bodyId !== 'number' || !Number.isSafeInteger(bodyId) || bodyId < 0) return null;
  return address + ':' + bodyId;
}

/** Named illustrative draw in [0, 1). A null identity returns the neutral 0.5. */
export function activityDraw(identity: string | null, stream: string, key: string): number {
  if (identity === null) return 0.5;
  return mulberry32(fnv1a32(identity + '|' + STELLAR_ACTIVITY_VERSION + '|' + stream + '|' + key))();
}
/** Unsigned 32-bit substream seed (for GPU hashes). Null identity -> fixed neutral seed. */
export function activitySeed(identity: string | null, stream: string): number {
  return fnv1a32((identity ?? 'neutral') + '|' + STELLAR_ACTIVITY_VERSION + '|' + stream);
}

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smoothstep = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Class-typical temperatures used ONLY to choose illustrative morphology when SurfaceTemperature is missing. */
export const ASSUMED_TEMPERATURE_K: Readonly<Record<StellarFamily, number>> = {
  O: 38000, B: 18000, A: 8800, F: 6700, G: 5700, K: 4600, M: 3300, L: 1800, T: 1000, Y: 420, N: 1e6, TTS: 4300, AeBe: 9500,
  H: 0, SupermassiveBlackHole: 0, MS: 3400, S: 3300, CS: 3200, C: 3000, CN: 2800, CJ: 2900, CH: 4300, CHd: 5600,
  W: 50000, WN: 45000, WNC: 55000, WC: 70000, WO: 120000,
  A_BlueWhiteSuperGiant: 9000, B_BlueWhiteSuperGiant: 18000, F_WhiteSuperGiant: 6600,
  K_OrangeGiant: 4500, M_RedGiant: 3500, M_RedSuperGiant: 3500,
  D: 12000, DA: 15000, DAB: 20000, DAO: 50000, DAZ: 12000, DAV: 11800, DB: 20000, DBZ: 16000, DBV: 25000, DO: 70000,
  DOV: 120000, DQ: 9000, DC: 6000, DCV: 8000, DX: 12000
};

export interface DerivedStellarQuantities {
  temperatureK: number;
  temperatureBasis: 'recorded' | 'assumed-class';
  massSolar: number | null;
  radiusSolar: number | null;
  /** log10 surface gravity (cgs) from RECORDED mass and radius, else null. */
  loggCgs: number | null;
  /** Signed recorded rotation period in days (negative = retrograde), else null. */
  rotationDays: number | null;
  /** Convective turnover time (days): Wright et al. 2011 mass relation (0.09-1.36 Msun) or a temperature prior. */
  turnoverDays: number | null;
  turnoverBasis: Provenance;
  /** Rossby number |P| / tau from recorded rotation, else null. */
  rossby: number | null;
  /** Omega / Omega_crit (Roche, R_eq = 1.5 R_pole approximation) from recorded P, R, M; else null. */
  criticalRotation: number | null;
}

export function deriveStellarQuantities(family: StellarFamily, facts: Pick<StellarScanFacts, 'temperatureK' | 'massSolar' | 'radiusMetres' | 'rotationPeriodSec'>): DerivedStellarQuantities {
  const recordedT = facts.temperatureK !== null && Number.isFinite(facts.temperatureK) && facts.temperatureK > 0;
  const temperatureK = recordedT ? facts.temperatureK! : ASSUMED_TEMPERATURE_K[family];
  const massSolar = facts.massSolar !== null && facts.massSolar > 0 && Number.isFinite(facts.massSolar) ? facts.massSolar : null;
  const radiusSolar = facts.radiusMetres !== null && facts.radiusMetres > 0 && Number.isFinite(facts.radiusMetres) ? facts.radiusMetres / R_SUN_M : null;
  const loggCgs = massSolar !== null && radiusSolar !== null
    ? Math.log10(GM_SUN * massSolar / (radiusSolar * R_SUN_M) ** 2 * 100) : null;
  const P = facts.rotationPeriodSec;
  const rotationDays = P !== null && Number.isFinite(P) && P !== 0 ? P / 86400 : null;
  let turnoverDays: number | null = null, turnoverBasis: Provenance = 'unknown';
  if (massSolar !== null && massSolar >= 0.09 && massSolar <= 1.36) {
    const x = Math.log10(massSolar);
    turnoverDays = 10 ** (1.16 - 1.49 * x - 0.54 * x * x);
    turnoverBasis = 'derived';
  } else if (temperatureK > 2300 && temperatureK < 7000) {
    // Prior: a main-sequence mass from temperature (approximate M ~ (T/5772)^1.9), labelled illustrative.
    const x = Math.log10(clamp((temperatureK / T_SUN_K) ** 1.9, 0.09, 1.36));
    turnoverDays = 10 ** (1.16 - 1.49 * x - 0.54 * x * x);
    turnoverBasis = 'illustrative';
  }
  const rossby = rotationDays !== null && turnoverDays !== null ? Math.abs(rotationDays) / turnoverDays : null;
  let criticalRotation: number | null = null;
  if (rotationDays !== null && massSolar !== null && radiusSolar !== null) {
    const omega = 2 * Math.PI / Math.abs(rotationDays * 86400);
    const req = 1.5 * radiusSolar * R_SUN_M; // equatorial radius at critical rotation
    const omegaCrit = Math.sqrt(GM_SUN * massSolar / req ** 3);
    const w = omega / omegaCrit;
    criticalRotation = Number.isFinite(w) ? w : null;
  }
  return { temperatureK, temperatureBasis: recordedT ? 'recorded' : 'assumed-class', massSolar, radiusSolar, loggCgs,
    rotationDays, turnoverDays, turnoverBasis, rossby, criticalRotation };
}

const ULTRACOOL_TTS_MAX_K = 2400;
/**
 * Third pass B4: convective granulation amplitude tapers with temperature instead of switching off
 * at a regime boundary: full through F, weak in late A (about 0.35 at 7,560 K), none above 8,000 K
 * (the thin surface convection zone vanishes; e.g. Kupka & Muthsam 2017 review of A-star
 * convection). Shared by the dwarf shading and the live surface. Display amplitude only.
 */
export const CONVECTION_TAPER_START_K = 6900, CONVECTION_TAPER_END_K = 8000;
export function convectionTaper(temperatureK: number): number {
  const t = Math.min(1, Math.max(0, (temperatureK - CONVECTION_TAPER_START_K) / (CONVECTION_TAPER_END_K - CONVECTION_TAPER_START_K)));
  return 1 - t * t * (3 - 2 * t);
}

/** Physical regime from the exact journal family plus recorded properties (ST-TT-01 hybrid). */
export function stellarRegime(family: StellarFamily, derived: Pick<DerivedStellarQuantities, 'temperatureK' | 'temperatureBasis'>): StellarRegime {
  if (family === 'H' || family === 'SupermassiveBlackHole') return 'lens';
  if (family === 'N') return 'neutron';
  if ((WHITE_DWARF_FAMILIES as readonly string[]).includes(family)) return 'degenerate';
  if (family === 'L' || family === 'T' || family === 'Y') return 'ultracool';
  // ST-TT-01: a recorded TTS with an L/T/Y-like RECORDED temperature uses the ultracool
  // atmosphere regime; the journal classification stays exactly TTS.
  if (family === 'TTS') return derived.temperatureBasis === 'recorded' && derived.temperatureK < ULTRACOOL_TTS_MAX_K ? 'ultracool' : 'convective';
  if ((WOLF_RAYET_FAMILIES as readonly string[]).includes(family)) return 'wind';
  if (family === 'A_BlueWhiteSuperGiant' || family === 'B_BlueWhiteSuperGiant') return 'evolved-hot';
  if (family === 'F_WhiteSuperGiant') return 'evolved-hot';
  if ((COOL_GIANT_FAMILIES as readonly string[]).includes(family) || (S_TYPE_FAMILIES as readonly string[]).includes(family)
    || (CARBON_FAMILIES as readonly string[]).includes(family)) return 'evolved-cool';
  // Third pass B4: a late-A dwarf with a RECORDED temperature below the taper's end keeps a thin
  // convective surface (weak granulation, convectionTaper); hotter A, B, O and AeBe are radiative.
  if (family === 'A' && derived.temperatureBasis === 'recorded' && derived.temperatureK < CONVECTION_TAPER_END_K) return 'convective';
  if (family === 'O' || family === 'B' || family === 'A' || family === 'AeBe') return 'radiative';
  return 'convective'; // F, G, K, M, TTS
}

export interface ActivityCycle {
  kind: 'none' | 'regular' | 'irregular';
  periodDays: number;
  amplitude: number;
  phase: number;
}

export interface MagneticProfile {
  /** Normalized illustrative activity 0..1 (quiet .. saturated). Never a measured field. */
  activity: number;
  activityBasis: Provenance;
  activityClass: 'quiet' | 'active' | 'highly-active';
  topology: 'none' | 'solar' | 'multipolar' | 'dipolar';
  /** Illustrative equator-to-pole fractional differential rotation (sign follows spin). */
  differential: number;
  cycle: ActivityCycle;
  /** Highest latitude (radians) of emerging active regions. */
  maxLatitude: number;
  /** Spot umbra darkening scale and typical active-region angular width (radians). */
  spotScale: number;
  regionWidth: number;
  /** Mean regions emerging per day at full activity (illustrative). */
  emergenceRate: number;
  /** Region lifetime range (days). */
  regionLife: readonly [number, number];
  /** Flares per region-day at full activity, and the power-law index of their amplitude. */
  flareRate: number;
  flareIndex: number;
  /** Flare duration range (minutes). */
  flareMinutes: readonly [number, number];
  /** Probability that a large eruption escapes as a CME (confined/failed otherwise). */
  cmeEscape: number;
  /** Prominence eruptions per region-day at full activity. */
  eruptionRate: number;
  /** Exceptional superflares eligible (conditional, rare). */
  superflares: boolean;
  /** Chromosphere/spicule and coronal display strengths, 0..1 (illustrative). */
  chromosphere: number;
  corona: number;
  /** Filament strands per region (0 = none) and their height factor. */
  strands: number;
  strandHeight: number;
}

export interface ConvectionProfile {
  /** Illustrative granulation cells per stellar radius (scale-height scaling, Sun = 512). */
  cellsPerRadius: number;
  /** Time dilation of the cell lifecycle relative to the solar recipe (>= 1 = slower). */
  lifetimeScale: number;
  /** Granular intensity contrast scale (display, relative to G = 1). */
  contrast: number;
  basis: Provenance;
}

export interface StellarActivityProfile {
  version: typeof STELLAR_ACTIVITY_VERSION;
  identity: string | null;
  family: StellarFamily;
  regime: StellarRegime;
  /** Quantities that drive APPEARANCE (cell scale, winds, variability eligibility). Equal to the
   * recorded-derived values unless those are clearly inconsistent with the class (item 15). */
  derived: DerivedStellarQuantities;
  /** Derived from the RECORDED mass/radius only (what the inspector reports). */
  recorded: DerivedStellarQuantities;
  /** Item 15: class consistency of the recorded gravity/mass inputs. */
  classConsistency: ClassConsistency;
  convection: ConvectionProfile;
  magnetic: MagneticProfile;
  illustrative: true;
}

export interface ClassConsistency {
  status: 'consistent' | 'gravity-atypical' | 'mass-atypical' | 'mass-radius-atypical';
  /** Inspector note (null when consistent). */
  note: string | null;
}

/**
 * Item 15 (owner review): class-typical appearance inputs for evolved classes whose RECORDED radius
 * or mass is clearly inconsistent with the class (for example Elite M_RedGiant entries at ~0.46 Rsun,
 * dwarf-like gravity, or implausible Wolf-Rayet masses). Only the gravity-driven APPEARANCE inputs
 * use these priors; physical values (luminosity, irradiance, orbits, radii, masses) never change and
 * no correction factor is invented. Ranges: log g maxima of giants/supergiants/AGB/carbon stars.
 */
const CLASS_PRIOR: Partial<Record<StellarFamily, { radius: number; mass: number; maxLogg: number; label: string }>> = {
  K_OrangeGiant: { radius: 20, mass: 1.3, maxLogg: 3.6, label: 'giant' },
  M_RedGiant: { radius: 80, mass: 1.5, maxLogg: 2.8, label: 'giant' },
  M_RedSuperGiant: { radius: 700, mass: 15, maxLogg: 1.5, label: 'supergiant' },
  A_BlueWhiteSuperGiant: { radius: 60, mass: 15, maxLogg: 2.8, label: 'supergiant' },
  B_BlueWhiteSuperGiant: { radius: 40, mass: 18, maxLogg: 3.3, label: 'supergiant' },
  F_WhiteSuperGiant: { radius: 70, mass: 10, maxLogg: 2.6, label: 'supergiant' },
  MS: { radius: 150, mass: 1.5, maxLogg: 2.2, label: 'giant' }, S: { radius: 150, mass: 1.5, maxLogg: 2.2, label: 'giant' },
  C: { radius: 200, mass: 1.8, maxLogg: 2.0, label: 'giant' }, CN: { radius: 200, mass: 1.8, maxLogg: 2.0, label: 'giant' },
  CJ: { radius: 200, mass: 1.8, maxLogg: 2.0, label: 'giant' }, CS: { radius: 150, mass: 1.7, maxLogg: 2.2, label: 'giant' },
  CH: { radius: 15, mass: 1, maxLogg: 3.4, label: 'giant' }, CHd: { radius: 60, mass: 0.8, maxLogg: 2.4, label: 'supergiant' },
};
const WR_MASS_RANGE: readonly [number, number] = [5, 90];
export function classConsistency(family: StellarFamily, recorded: DerivedStellarQuantities): ClassConsistency {
  const prior = CLASS_PRIOR[family];
  if (prior && recorded.loggCgs !== null && recorded.loggCgs > prior.maxLogg + 0.5) return { status: 'gravity-atypical',
    note: `Recorded radius implies dwarf-like gravity, atypical for this class; surface appearance uses class-typical ${prior.label} values (illustrative).` };
  if (['W', 'WN', 'WNC', 'WC', 'WO'].includes(family) && recorded.massSolar !== null && (recorded.massSolar < WR_MASS_RANGE[0] || recorded.massSolar > WR_MASS_RANGE[1]))
    return { status: 'mass-atypical', note: 'Recorded mass atypical for a Wolf-Rayet star; wind appearance uses a class-typical mass (illustrative).' };
  // Third pass H1: dwarfs and young stars whose RECORDED mass and radius imply a surface gravity no
  // star of the class has (e.g. a Herbig Ae/Be star at 9.7 Msun and 0.21 Rsun, log g ~6.8). Notice
  // only: rendering keeps every recorded value (owner decision 2026-12-13).
  if (MAIN_SEQUENCE_LIKE.has(family) && recorded.loggCgs !== null && (recorded.loggCgs > 5.6 || recorded.loggCgs < 3.0))
    return { status: 'mass-radius-atypical',
      note: `Recorded mass and radius imply log g ${recorded.loggCgs.toFixed(1)}, outside the range of ${family === 'TTS' || family === 'AeBe' ? 'young' : 'main-sequence'} stars (about 3-5.5); the star is drawn from its recorded values.` };
  return { status: 'consistent', note: null };
}
const MAIN_SEQUENCE_LIKE: ReadonlySet<StellarFamily> = new Set(['O', 'B', 'A', 'F', 'G', 'K', 'M', 'TTS', 'AeBe'] as StellarFamily[]);

/** Fourth pass C3: activity-class cuts on the rotationActivity index (Ro ~ 0.14 and ~ 0.8). */
export const ACTIVITY_CLASS_CUTS = Object.freeze({ highly: 0.95, active: 0.55 });
/** Wright et al. (2011) saturated / unsaturated rotation-activity proxy mapped to 0..1. */
export function rotationActivity(rossby: number): number {
  const ratio = rossby <= 0.13 ? 10 ** -3.13 : 10 ** -3.13 * (rossby / 0.13) ** -2.7;
  return clamp((Math.log10(ratio) + 8) / (8 - 3.13));
}

const QUIET: MagneticProfile = Object.freeze({
  activity: 0, activityBasis: 'illustrative', activityClass: 'quiet', topology: 'none', differential: 0,
  cycle: Object.freeze({ kind: 'none', periodDays: 0, amplitude: 0, phase: 0 }), maxLatitude: 0, spotScale: 0, regionWidth: 0.1,
  emergenceRate: 0, regionLife: Object.freeze([1, 1]) as readonly [number, number], flareRate: 0, flareIndex: 2, flareMinutes: Object.freeze([10, 60]) as readonly [number, number],
  cmeEscape: 0, eruptionRate: 0, superflares: false, chromosphere: 0, corona: 0, strands: 0, strandHeight: 0
}) as MagneticProfile;

function convectionProfile(regime: StellarRegime, d: DerivedStellarQuantities, family: StellarFamily, draw: (k: string) => number): ConvectionProfile {
  const tRatio = d.temperatureK / T_SUN_K;
  // Granule size ~ 10 pressure scale heights, H ~ T / g: cells per radius ~ g R / T.
  let gR: number | null = null, basis: Provenance = 'illustrative';
  if (d.massSolar !== null && d.radiusSolar !== null) { gR = d.massSolar / d.radiusSolar; basis = 'derived'; }
  const prior: Partial<Record<StellarFamily, number>> = {
    F: 0.93, G: 1, K: 1.07, M: 1.0, TTS: 0.6, K_OrangeGiant: 0.12, M_RedGiant: 0.03, M_RedSuperGiant: 0.02,
    F_WhiteSuperGiant: 0.05, MS: 0.03, S: 0.03, C: 0.025, CN: 0.02, CJ: 0.025, CH: 0.15, CHd: 0.1, CS: 0.03
  };
  // Low-gravity envelopes: granules span many more scale heights (few dominant cells; RSG convection
  // simulations), so evolved stars use a larger granule-to-H ratio (factor 0.3, illustrative).
  const evolvedScale = regime === 'evolved-cool' || regime === 'evolved-hot' ? 0.3 : 1;
  const raw = 512 * (gR ?? prior[family] ?? 1) / Math.max(0.2, tRatio) * evolvedScale;
  const scatter = 1 + 0.12 * (draw('cells') - 0.5);
  // Evolved stars: few, huge, slowly evolving cells; dwarfs: fine and fast.
  const cellsPerRadius = clamp(raw * scatter, regime === 'evolved-cool' || regime === 'evolved-hot' ? 2.5 : 120, 1400);
  // Lifetime ~ size / velocity; giant convective velocities are several times solar.
  const sizeRatio = 512 / cellsPerRadius * (d.radiusSolar ?? (regime === 'evolved-cool' ? 80 : 1));
  const velocity = regime === 'evolved-cool' || regime === 'evolved-hot' ? 6 : 1;
  // Ultracool cloud cells evolve over about a day (the field's 10-minute cell lifecycle x 144).
  const lifetimeScale = regime === 'ultracool' ? 144 : clamp(sizeRatio / velocity, 0.3, 2e5);
  const contrast = (family === 'F' ? 1.15 : family === 'K' ? 0.8 : family === 'M' ? 0.55 : family === 'TTS' ? 0.7
    : regime === 'evolved-cool' ? 1.2 : regime === 'evolved-hot' ? 0.6 : 1) * (regime === 'convective' ? convectionTaper(d.temperatureK) : 1);
  return { cellsPerRadius, lifetimeScale, contrast, basis };
}

function magneticProfile(regime: StellarRegime, d: DerivedStellarQuantities, family: StellarFamily, identity: string | null): MagneticProfile {
  if (identity === null) return QUIET;
  const draw = (key: string) => activityDraw(identity, 'magnetic', key);
  const T = d.temperatureK;
  // Classes without a solar-type dynamo here (radiative, compact, ultracool, lens) have their
  // own modules; giants keep secondary, weak magnetism.
  // Late-A dwarfs with weak surface convection stay magnetically quiet (no solar-type spots).
  const solarLike = (regime === 'convective' && family !== 'A') || (regime === 'evolved-cool' && (family === 'K_OrangeGiant' || family === 'CH'));
  if (!solarLike) {
    if (family === 'A' && draw('a-flare') < 0.03) {
      // ST-A: exceptional, conservative flares on an otherwise magnetically quiet surface.
      return { ...QUIET, activity: 0.04, activityClass: 'quiet', flareRate: 0.02, flareMinutes: [10, 40], regionWidth: 0.08,
        emergenceRate: 0.02, regionLife: [1, 3], maxLatitude: 0.6, spotScale: 0 };
    }
    return QUIET;
  }
  let activity: number, activityBasis: Provenance;
  if (d.rossby !== null && d.turnoverBasis !== 'unknown') {
    activity = rotationActivity(d.rossby); activityBasis = 'derived';
  } else {
    const mean: Partial<Record<StellarFamily, number>> = { F: 0.28, G: 0.36, K: 0.4, M: 0.5, TTS: 0.75, K_OrangeGiant: 0.18, CH: 0.12 };
    activity = mean[family] ?? 0.3; activityBasis = 'illustrative';
  }
  // Individual scatter (activity-rotation relations are population trends, not individual fields).
  // Fourth pass C3: +/-0.06 index units (about +/-0.3 dex in Lx/Lbol, the observed spread of the
  // Wright et al. 2011 relation); the former +/-0.16 (~0.8 dex) moved Ro 0.45 stars into saturation.
  activity = clamp(activity + 0.12 * (draw('scatter') - 0.5));
  // Kraft break (~6250 K): gradual loss of solar-like magnetism toward hotter F stars.
  const kraft = 1 - 0.85 * smoothstep(6000, 6800, T);
  activity *= kraft;
  if (family === 'K_OrangeGiant' || family === 'CH') activity *= 0.5;
  if (family === 'TTS') activity = clamp(0.55 + 0.45 * activity);
  activity = clamp(activity);
  // Fourth pass C3 (owner review 2026-12-15): class cuts on the same Wright et al. (2011) scale as the
  // index (turnover from their mass relation, Ro = P / tau): saturated activity (Ro <= ~0.13) maps to
  // index 1.0, so "highly active" means index >= ACTIVITY_CLASS_CUTS.highly (Ro <~ 0.14) and "active"
  // index >= ACTIVITY_CLASS_CUTS.active (Ro <~ 0.8); the Sun (Ro ~ 2) is quiet. The former 0.3 / 0.65
  // cuts called Ro 0.45 "highly active".
  const activityClass = activity < ACTIVITY_CLASS_CUTS.active ? 'quiet' : activity < ACTIVITY_CLASS_CUTS.highly ? 'active' : 'highly-active';
  const fullyConvective = family === 'M' && d.massSolar !== null ? d.massSolar < 0.35 : family === 'M' && T < 3200;
  const topology: MagneticProfile['topology'] = fullyConvective ? (draw('topology') < 0.55 ? 'dipolar' : 'multipolar')
    : activityClass === 'highly-active' ? (draw('topology') < 0.4 ? 'multipolar' : 'solar') : 'solar';
  // Differential rotation: solar-like G, stronger F, weaker K, restrained M (Reinhold & Gizon 2015 trends).
  const dr = family === 'F' ? mix(0.12, 0.32, draw('differential')) : family === 'G' ? mix(0.10, 0.22, draw('differential'))
    : family === 'K' ? mix(0.04, 0.14, draw('differential')) : family === 'M' ? mix(0.002, 0.04, draw('differential'))
    : family === 'TTS' ? mix(0.005, 0.05, draw('differential')) : mix(0.02, 0.08, draw('differential'));
  // Cycles: regular (solar-like), irregular (fast/saturated) or none; never imposed on every star.
  const cycleDraw = draw('cycle');
  const kind: ActivityCycle['kind'] = activityClass === 'highly-active' ? (cycleDraw < 0.6 ? 'irregular' : cycleDraw < 0.8 ? 'regular' : 'none')
    : cycleDraw < 0.55 ? 'regular' : cycleDraw < 0.8 ? 'irregular' : 'none';
  const periodYears = family === 'M' ? mix(4, 14, draw('cycle-period')) : family === 'K' ? mix(7, 20, draw('cycle-period'))
    : family === 'F' ? mix(3, 12, draw('cycle-period')) : mix(7, 16, draw('cycle-period'));
  const cycle: ActivityCycle = { kind, periodDays: periodYears * 365.25, amplitude: kind === 'none' ? 0 : mix(0.25, 0.6, draw('cycle-amplitude')), phase: draw('cycle-phase') };
  const flareScale = family === 'M' ? 3.5 : family === 'K' ? 1.2 : family === 'TTS' ? 2.5 : family === 'F' ? 0.6 : 1;
  const confined = family === 'M' ? 0.12 : family === 'K' ? 0.35 : family === 'TTS' ? 0.25 : 0.5;
  return {
    activity, activityBasis, activityClass, topology, differential: dr, cycle,
    // Third pass C1: active M dwarfs carry MANY SMALLER spots, including polar spots (Doppler-imaging
    // results for active M dwarfs), rather than a few large solar-like groups.
    maxLatitude: topology === 'dipolar' || (family === 'M' && activityClass !== 'quiet') ? 1.45 : activityClass === 'highly-active' ? 1.2 : 0.62,
    spotScale: family === 'M' ? (activityClass !== 'quiet' ? 0.8 : 1.0) : family === 'TTS' ? 1.5 : family === 'K' ? 1.1 : family === 'F' ? 0.75 : 1,
    regionWidth: family === 'M' ? (activityClass !== 'quiet' ? 0.08 : 0.13) : family === 'TTS' ? 0.18 : family === 'K_OrangeGiant' ? 0.16 : 0.1,
    emergenceRate: family === 'F' ? 0.6 : family === 'M' ? (activityClass !== 'quiet' ? 4.0 : 1.1) : 0.9,
    regionLife: family === 'M' || family === 'TTS' ? [3, 45] : family === 'K_OrangeGiant' ? [10, 90] : [2, 30],
    flareRate: 0.22 * flareScale, flareIndex: family === 'M' ? 1.9 : 2.1,
    flareMinutes: family === 'M' ? [4, 70] : family === 'TTS' ? [20, 240] : [10, 180],
    cmeEscape: confined, eruptionRate: family === 'M' ? 0.05 : 0.08,
    superflares: activity > 0.55 && (family === 'M' || family === 'K' || family === 'G' || family === 'TTS') && draw('superflare') < 0.35,
    chromosphere: clamp(0.35 + 0.65 * activity) * (family === 'F' ? kraft : 1),
    corona: clamp(0.25 + 0.75 * activity) * (family === 'K_OrangeGiant' || family === 'CH' ? 0.3 : 1),
    // Item 6: fewer, broader prominence strands per region (no wire bundles).
    strands: family === 'K_OrangeGiant' || family === 'CH' ? 2 : 3,
    strandHeight: family === 'M' ? 0.8 : family === 'TTS' ? 1.3 : 1
  };
}

/** Build the stable individual profile. Pure; identical for every view, mode and quality. */
export function stellarActivityProfile(family: StellarFamily, facts: StellarScanFacts, identity: string | null): StellarActivityProfile {
  const recorded = deriveStellarQuantities(family, facts);
  const consistency = classConsistency(family, recorded);
  const prior = CLASS_PRIOR[family];
  // Appearance inputs: class priors replace only the inconsistent recorded inputs (item 15).
  const derived = consistency.status === 'gravity-atypical' && prior
    ? deriveStellarQuantities(family, { ...facts, radiusMetres: prior.radius * R_SUN_M, massSolar: prior.mass })
    : consistency.status === 'mass-atypical' ? deriveStellarQuantities(family, { ...facts, massSolar: 20 }) : recorded;
  const regime = stellarRegime(family, derived);
  const convection = convectionProfile(regime, derived, family, key => activityDraw(identity, 'convection', key));
  const magnetic = magneticProfile(regime, derived, family, identity);
  return { version: STELLAR_ACTIVITY_VERSION, identity, family, regime, derived, recorded, classConsistency: consistency, convection, magnetic, illustrative: true };
}

/** Normalized cycle modulation of the activity level at a UTC instant (analytic, no history). */
export function cycleFactor(cycle: ActivityCycle, utcMs: number, epochMs: number): number {
  if (cycle.kind === 'none' || !(cycle.periodDays > 0)) return 1;
  const t = (utcMs - epochMs) / (cycle.periodDays * 86400000);
  const s = cycle.kind === 'regular' ? Math.sin(2 * Math.PI * (t + cycle.phase))
    : 0.6 * Math.sin(2 * Math.PI * (t + cycle.phase)) + 0.4 * Math.sin(2 * Math.PI * (t * 2.618 + cycle.phase * 3.1));
  return clamp(1 + cycle.amplitude * s, 0.05, 2);
}
export { LOGG_SUN_CGS };
