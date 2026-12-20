import { activityDraw, GM_SUN, R_SUN_M } from './stellarActivityProfile.ts';
import type { StellarActivityProfile } from './stellarActivityProfile.ts';
import type { StellarFamily } from './materialCatalog.ts';
import { cycleFraction, TAU } from './stellarActivityTime.ts';
import { ejectionRecipe } from './stellarEvolvedEvents.ts';

/**
 * ILLUSTRATIVE, display-only stellar variability, gravity darkening and
 * chemically-peculiar (Ap-like) surface patches.
 *
 * Eligibility screens use recorded temperature / mass / radius / rotation with seeded
 * individual outcomes (stable photospheres stay valid and common). No variable-star class,
 * period, amplitude, abundance or magnetic topology is claimed for any journal star, and none
 * of this changes the recorded radius, physical luminosity, irradiance or orbits: it only
 * modulates the displayed surface brightness/colour pattern.
 *
 * Mode patterns are real spherical harmonics in the body frame (pole = recorded spin axis):
 * brightness ~ 1 + sum A_k P_l^m(cos theta) cos(m phi - phase_k). Phases are reduced on the CPU
 * (double precision) and averaged analytically over a frame's exposure with the exact
 * sinusoid factor sinc(pi E / P), so fast modes fade instead of flickering at warp.
 */
export const VARIABILITY_VERSION = 'stellar-variability-1';

export type VariabilityKind =
  | 'none' | 'delta-scuti' | 'gamma-dor' | 'hybrid' | 'beta-cep' | 'spb' | 'stochastic-hot' | 'alpha-cyg' | 'cepheid'
  | 'mira' | 'semiregular' | 'solar-like' | 'wd-dav' | 'wd-dbv' | 'wd-dov' | 'wd-dcv';
/** Which existing display toggle governs this family's conditional variability. */
export type VariabilityGate = 'photosphere' | 'evolved' | 'compact' | 'young';

export interface PulsationMode { l: number; m: number; periodMs: number; amplitude: number; phase: number }
export interface VariabilityProfile {
  kind: VariabilityKind;
  gate: VariabilityGate;
  modes: readonly PulsationMode[];
  /** Slowly evolving large-scale convective asymmetry (core photospheric
   * structure, NOT conditional variability: drawn by eligibility alone, never gated). */
  structure: readonly PulsationMode[];
  /** Display colour-temperature coupling (radial pulsators are hotter near maximum). */
  colour: number;
  periodBasis: 'derived' | 'illustrative';
  illustrative: true;
}
export const MAX_MODES = 4;

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (e0: number, e1: number, x: number) => { const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1); return t * t * (3 - 2 * t); };
const DAY = 86400000;
const NONE = (gate: VariabilityGate): VariabilityProfile => ({ kind: 'none', gate, modes: [], structure: [], colour: 0, periodBasis: 'illustrative', illustrative: true });

export function variabilityGate(family: StellarFamily, regime: StellarActivityProfile['regime']): VariabilityGate {
  if (regime === 'degenerate' || family === 'O' || family === 'N') return 'compact';
  if (family === 'TTS' || family === 'AeBe') return 'young';
  if (regime === 'evolved-cool' || regime === 'evolved-hot' || regime === 'wind') return 'evolved';
  return 'photosphere';
}

/** Pulsation constant estimate P = Q / sqrt(rho / rho_sun) (Q ~ 0.04 d for radial fundamental). */
export function dynamicalPeriodDays(massSolar: number, radiusSolar: number, q = 0.04): number {
  return q / Math.sqrt(massSolar / radiusSolar ** 3);
}
/** Solar-like oscillation frequency of maximum power (Kjeldsen & Bedding 1995 scaling), in microhertz. */
export function nuMaxMicroHz(loggCgs: number, temperatureK: number): number {
  return 3090 * 10 ** (loggCgs - 4.438) / Math.sqrt(temperatureK / 5777);
}

export function variabilityProfile(p: StellarActivityProfile): VariabilityProfile {
  const gate = variabilityGate(p.family, p.regime);
  if (p.identity === null) return NONE(gate);
  const d = (key: string) => activityDraw(p.identity, 'variability', key);
  const T = p.derived.temperatureK, f = p.family;
  const modes: PulsationMode[] = [];
  let periodBasis: VariabilityProfile['periodBasis'] = 'illustrative';
  const add = (l: number, m: number, periodDays: number, amplitude: number, key: string) =>
    modes.push({ l, m, periodMs: periodDays * DAY, amplitude, phase: d('phase-' + key) });
  const many = (n: number, lmax: number, lo: number, hi: number, alo: number, ahi: number, key: string) => {
    for (let i = 0; i < n; i++) {
      const l = 1 + Math.floor(d(key + '-l' + i) * lmax);
      const m = Math.round((d(key + '-m' + i) * 2 - 1) * l);
      add(l, m, lo * (hi / lo) ** d(key + '-p' + i), mix(alo, ahi, d(key + '-a' + i)) / (1 + i * 0.5), key + i);
    }
  };
  let kind: VariabilityKind = 'none', colour = 0;
  const dwarf = f === 'A' || f === 'F' || f === 'B' || f === 'AeBe';
  if (dwarf && T >= 6300 && T <= 8600) {
    const strip = 1 - Math.abs(T - 7500) / 1300;
    const ds = d('delta-scuti') < 0.25 + 0.35 * strip;
    const gd = T >= 6900 && T <= 7600 && d('gamma-dor') < 0.3;
    if (ds) many(3, 2, 0.02, 0.25, 0.004, 0.02, 'ds');
    if (gd) many(2, 1, 0.3, 3, 0.003, 0.01, 'gd');
    kind = ds && gd ? 'hybrid' : ds ? 'delta-scuti' : gd ? 'gamma-dor' : 'none';
  } else if ((f === 'B' || f === 'AeBe') && T > 20000 && T <= 31000 && d('beta-cep') < 0.4) {
    kind = 'beta-cep'; many(3, 2, 2 / 24, 8 / 24, 0.004, 0.015, 'bc'); add(0, 0, mix(3, 7, d('bc-radial')) / 24, 0.01, 'bc-r');
  } else if ((f === 'B' || f === 'AeBe') && T >= 11000 && T <= 20000 && d('spb') < 0.35) {
    kind = 'spb'; many(3, 2, 0.5, 3, 0.003, 0.012, 'spb');
  } else if (f === 'O' && d('stochastic') < 0.7) {
    kind = 'stochastic-hot'; many(4, 3, 0.2, 2, 0.002, 0.008, 'sto');
  } else if ((f === 'A_BlueWhiteSuperGiant' || f === 'B_BlueWhiteSuperGiant') && d('alpha-cyg') < 0.7) {
    kind = 'alpha-cyg'; many(4, 3, 1, 50, 0.006, 0.03, 'acyg');
  } else if (f === 'F_WhiteSuperGiant' && T >= 5500 && T <= 6900 && d('cepheid') < 0.55) {
    kind = 'cepheid'; colour = 0.6;
    let P = 3 * (30 / 3) ** d('ceph-period');
    if (p.derived.massSolar !== null && p.derived.radiusSolar !== null) { P = clamp(dynamicalPeriodDays(p.derived.massSolar, p.derived.radiusSolar), 1, 80); periodBasis = 'derived'; }
    const a = mix(0.12, 0.25, d('ceph-amp'));
    add(0, 0, P, a, 'c1'); modes.push({ l: 0, m: 0, periodMs: P * DAY / 2, amplitude: a * 0.35, phase: modes[0].phase * 2 + 0.15 });
  } else if (f === 'K_OrangeGiant' && p.derived.loggCgs !== null && d('solar-like') < 0.8) {
    kind = 'solar-like'; periodBasis = 'derived';
    const P = 1e6 / nuMaxMicroHz(p.derived.loggCgs, T) / 86400;
    for (let i = 0; i < 3; i++) add(i % 3, 0, P * (1 + 0.04 * (i - 1)), 0.0025, 'sl' + i);
  } else if ((f === 'M_RedGiant' || f === 'MS' || f === 'S' || f === 'C' || f === 'CN' || f === 'CJ' || f === 'CS') ) {
    const miraOdds = T < 3300 ? 0.45 : 0.2;
    const v = d('lpv');
    if (v < miraOdds) {
      kind = 'mira'; colour = 0.5;
      const P = mix(150, 500, d('mira-period')), a = mix(0.18, 0.32, d('mira-amp'));
      add(0, 0, P, a, 'mira'); modes.push({ l: 0, m: 0, periodMs: P * DAY / 2, amplitude: a * 0.3, phase: modes[0].phase * 2 + 0.2 });
    } else if (v < miraOdds + 0.4) {
      kind = 'semiregular'; colour = 0.3;
      add(0, 0, mix(30, 150, d('sr1')), mix(0.04, 0.1, d('sra1')), 'sr1'); add(1, 0, mix(40, 200, d('sr2')), mix(0.02, 0.06, d('sra2')), 'sr2');
    }
  } else if ((f === 'B_BlueWhiteSuperGiant' || f === 'A_BlueWhiteSuperGiant') && ejectionRecipe(p).kind === 'lbv') {
    // LBV-like S Dor-like slow excursions: visually brighter when cooler (negative colour coupling).
    kind = 'alpha-cyg'; colour = -0.5;
    add(0, 0, mix(3, 10, d('sdor')) * 365.25, mix(0.1, 0.2, d('sdor-amp')), 'sdor');
    many(2, 3, 2, 40, 0.005, 0.02, 'lbv-acyg');
  } else if (f === 'M_RedSuperGiant' && d('rsg-sr') < 0.75) {
    kind = 'semiregular'; colour = 0.25;
    add(0, 0, mix(300, 1000, d('rsg1')), mix(0.05, 0.12, d('rsga1')), 'rsg1');
    add(0, 0, mix(1500, 5000, d('lsp')), mix(0.03, 0.07, d('lspa')), 'lsp');
  } else if (f === 'DAV') {
    // Item 17: realistic seeded amplitudes (ZZ Ceti light curves reach ~1-30 %), largest near the
    // red edge of the strip (cooler DAVs: longer periods, larger amplitudes).
    const red = smoothstep(12600, 10800, p.derived.temperatureK);
    kind = 'wd-dav'; many(3, 2, mix(100, 400, red) / 86400, mix(400, 1400, red) / 86400, mix(0.02, 0.08, red), mix(0.06, 0.3, red), 'dav');
  } else if (f === 'DBV') {
    kind = 'wd-dbv'; many(3, 2, 120 / 86400, 1080 / 86400, 0.02, 0.15, 'dbv');
  } else if (f === 'DOV') {
    kind = 'wd-dov'; many(3, 2, 300 / 86400, 2600 / 86400, 0.01, 0.08, 'dov');
  } else if (f === 'DCV') {
    kind = 'wd-dcv'; many(2, 1, 100 / 86400, 1000 / 86400, 0.01, 0.05, 'dcv');
  }
  // Large-scale asymmetric convection (years): strong for red supergiants, mild for M giants.
  const structure: PulsationMode[] = [];
  if (f === 'M_RedSuperGiant' || f === 'M_RedGiant' || f === 'MS' || f === 'S' || f === 'C' || f === 'CN' || f === 'CJ' || f === 'CS') {
    const strong = f === 'M_RedSuperGiant' ? 1 : 0.4;
    structure.push({ l: 1, m: 1, periodMs: mix(3, 8, d('asym-1')) * 365.25 * DAY, amplitude: strong * mix(0.06, 0.12, d('asym-a1')), phase: d('asym-p1') });
    structure.push({ l: 2, m: d('asym-m') < 0.5 ? -1 : 2, periodMs: mix(2, 6, d('asym-2')) * 365.25 * DAY, amplitude: strong * mix(0.04, 0.09, d('asym-a2')), phase: d('asym-p2') });
  }
  const room = MAX_MODES - structure.length;
  if (modes.length > room) modes.length = room;
  return { kind, gate, modes, structure, colour, periodBasis, illustrative: true };
}

/** sinc attenuation of a sinusoid of period P averaged over an exposure E (exact). */
export function modeRetention(periodMs: number, exposureMs: number): number {
  const x = Math.PI * exposureMs / Math.abs(periodMs);
  return x < 1e-6 ? 1 : Math.abs(Math.sin(x) / x);
}
/** Wrapped GPU phase of a mode at UTC (time-reversal safe: a pure function of t). */
export function modePhase(mode: PulsationMode, utcMs: number): number {
  return cycleFraction(utcMs, mode.periodMs, mode.phase) * TAU;
}

/** Associated Legendre P_l^m(x) for l <= 3 (unnormalized, display only). */
export function legendre(l: number, m: number, x: number): number {
  const a = Math.abs(m), s = Math.sqrt(Math.max(0, 1 - x * x));
  if (l === 0) return 1;
  if (l === 1) return a === 0 ? x : s;
  if (l === 2) return a === 0 ? 0.5 * (3 * x * x - 1) : a === 1 ? 3 * x * s : 3 * s * s;
  return a === 0 ? 0.5 * (5 * x * x * x - 3 * x) : a === 1 ? 1.5 * (5 * x * x - 1) * s : a === 2 ? 15 * x * s * s : 15 * s * s * s;
}
const NORM = (l: number, m: number) => l === 0 ? 1 : l === 3 && Math.abs(m) === 3 ? 1 / 15 : l === 3 && Math.abs(m) === 2 ? 1 / 5.8 : l === 2 && Math.abs(m) === 2 ? 1 / 3 : l === 2 && Math.abs(m) === 1 ? 1 / 1.5 : l === 3 && Math.abs(m) === 1 ? 1 / 2.7 : 1;
/**
 * CPU reference of the GLSL pulsation field: relative brightness change at body-frame
 * direction (unit, Y = pole) for already-computed wrapped phases and retained amplitudes.
 */
export function pulsationBrightness(modes: readonly { l: number; m: number; amplitude: number }[], phases: readonly number[], d: readonly [number, number, number]): number {
  let b = 0;
  const lon = Math.atan2(d[2], d[0]);
  for (let i = 0; i < modes.length; i++) {
    const { l, m, amplitude } = modes[i];
    b += amplitude * NORM(l, m) * legendre(l, m, d[1]) * Math.cos(m * lon - phases[i]);
  }
  return b;
}

export interface GravityDarkening { eligible: boolean; depth: number; omega: number | null; basis: 'derived' | 'none' }
/**
 * Display-only gravity darkening (von Zeipel, beta 0.25 radiative / 0.08 convective) from
 * RECORDED rotation, mass and radius, for the families without the M5 dwarf branch (O,
 * supergiants, AeBe). Eligible above Omega/Omega_crit = 0.3; geometry stays spherical.
 */
export function gravityDarkening(p: StellarActivityProfile): GravityDarkening {
  const w = p.derived.criticalRotation;
  if (w === null || !(w > 0.3)) return { eligible: false, depth: 0, omega: w, basis: w === null ? 'none' : 'derived' };
  const T = p.derived.temperatureK;
  const beta = T > 7500 ? 0.25 : 0.08;
  const x = 0.01438777 / (550e-9 * T), gamma = x / -Math.expm1(-x);
  const q = Math.min(0.9, w * w * 0.84); // omega^2 R^3/(GM) at R_eq ~ R
  return { eligible: true, depth: Math.min(0.6, beta * gamma * q), omega: w, basis: 'derived' };
}

export interface PeculiarPatches { eligible: boolean; patches: readonly { lat: number; lon: number; radius: number; contrast: number }[]; obliquity: number }
/** Conditional Ap/Bp-like persistent abundance-patch morphology (A / late-B dwarfs only). */
export function peculiarPatches(p: StellarActivityProfile): PeculiarPatches {
  const T = p.derived.temperatureK;
  const candidate = (p.family === 'A' || p.family === 'B') && T >= 7000 && T <= 16000 && p.identity !== null;
  if (!candidate || activityDraw(p.identity, 'peculiar', 'exists') >= 0.1) return { eligible: false, patches: [], obliquity: 0 };
  const d = (k: string) => activityDraw(p.identity, 'peculiar', k);
  const n = 2 + Math.floor(d('count') * 3);
  const obliquity = d('obliquity') * Math.PI / 2;
  const patches = Array.from({ length: n }, (_, i) => ({
    lat: Math.asin(2 * d('lat' + i) - 1), lon: TAU * d('lon' + i), radius: mix(0.25, 0.6, d('radius' + i)),
    contrast: (d('sign' + i) < 0.6 ? 1 : -1) * mix(0.04, 0.1, d('contrast' + i))
  }));
  return { eligible: true, patches, obliquity };
}
export { GM_SUN, R_SUN_M };
