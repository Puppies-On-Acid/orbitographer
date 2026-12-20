import { activityDraw } from './stellarActivityProfile.ts';
import type { StellarActivityProfile } from './stellarActivityProfile.ts';
import { ACTIVITY_EPOCH_MS, TAU, windowIndex, windowStart } from './stellarActivityTime.ts';
import { T_SUN_K } from './stellarActivityProfile.ts';

/**
 * Rare, deterministic, ILLUSTRATIVE episodic mass
 * ejections of evolved stars, sharing one lifecycle architecture with independent recipes:
 *  - 'sme'  red-supergiant surface mass ejection (Betelgeuse 2019-20 Great Dimming as an
 *           inspiration): convective disturbance, lifting, broad asymmetric ejection, cooling,
 *           conditional dust condensation, possible line-of-sight obscuration, dispersal;
 *  - 'yhg'  yellow-hypergiant-like atmospheric instability (Rho Cas as a reference) for
 *           exceptionally luminous F supergiants only;
 *  - 'lbv'  LBV-like dense outflow episode for exceptional high-luminosity hot supergiants.
 * Strict eligibility from RECORDED radius and temperature (derived luminosity); a seeded
 * subset only; quiet individuals are valid. Not every event escapes, forms dust or obscures.
 * No event energy, measured mass loss, variability history or evolutionary prediction
 * (supernova, LBV classification, hypergiant status) is implied. Display only.
 */
export const EVOLVED_EVENT_VERSION = 'evolved-events-1';
const DAY = 86400000, YEAR = 365.25 * DAY;
export const EJECTION_WINDOW_MS = Math.round(YEAR);
export const MAX_EJECTIONS = 2;

export type EjectionKind = 'sme' | 'yhg' | 'lbv';
export interface EjectionRecipe { eligible: boolean; kind: EjectionKind | null; reason: string; ratePerYear: number; dustCapable: boolean }
export interface EjectionSpec {
  id: string; kind: EjectionKind; start: number; rise: number; expansion: number; dispersal: number;
  direction: [number, number, number]; spread: number; reach: number; density: number; dusty: boolean;
}
export interface EjectionState { spec: EjectionSpec; radius: number; size: number; density: number; dust: number }

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smooth = (x: number) => { x = clamp(x); return x * x * (3 - 2 * x); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Derived bolometric luminosity (Lsun) from recorded R and T only (null otherwise). */
export function derivedLuminosity(p: StellarActivityProfile): number | null {
  const R = p.derived.radiusSolar;
  if (R === null || p.derived.temperatureBasis !== 'recorded') return null;
  return R * R * (p.derived.temperatureK / T_SUN_K) ** 4;
}

export function ejectionRecipe(p: StellarActivityProfile): EjectionRecipe {
  const none = (reason: string): EjectionRecipe => ({ eligible: false, kind: null, reason, ratePerYear: 0, dustCapable: false });
  if (p.identity === null) return none('no exact identity');
  const d = (k: string) => activityDraw(p.identity, 'ejection', k);
  const L = derivedLuminosity(p);
  if (p.family === 'M_RedSuperGiant') {
    if (d('eligible') >= 0.6) return none('quiet red supergiant (no illustrative ejections)');
    return { eligible: true, kind: 'sme', reason: 'illustrative surface mass ejections', ratePerYear: mix(0.03, 0.1, d('rate')), dustCapable: true };
  }
  if (p.family === 'F_WhiteSuperGiant') {
    if (L === null) return none('radius or temperature not recorded');
    if (L < 1e5) return none('not exceptionally luminous');
    if (d('eligible') >= 0.35) return none('stable luminous F supergiant');
    return { eligible: true, kind: 'yhg', reason: 'yellow-hypergiant-like instability (illustrative)', ratePerYear: mix(0.05, 0.15, d('rate')), dustCapable: p.derived.temperatureK < 7000 };
  }
  if (p.family === 'B_BlueWhiteSuperGiant' || p.family === 'A_BlueWhiteSuperGiant') {
    if (L === null) return none('radius or temperature not recorded');
    if (L < 3e5) return none('below the illustrative LBV-like luminosity screen');
    if (d('eligible') >= 0.15) return none('stable luminous hot supergiant');
    return { eligible: true, kind: 'lbv', reason: 'LBV-like episodic dense outflow (illustrative)', ratePerYear: mix(0.03, 0.08, d('rate')), dustCapable: false };
  }
  return none('family has no episodic ejection recipe');
}

/** Ejections launched in one yearly window (pure). */
export function ejectionSpecs(p: StellarActivityProfile, recipe: EjectionRecipe, window: number): EjectionSpec[] {
  if (!recipe.eligible || recipe.kind === null) return [];
  const id = `${p.identity}|${EVOLVED_EVENT_VERSION}|${recipe.kind}|${window}`;
  const d = (k: string) => activityDraw(id, 'ejection-event', k);
  if (d('exists') >= recipe.ratePerYear) return [];
  const z = 2 * d('lat') - 1, a = TAU * d('lon'), s = Math.sqrt(1 - z * z);
  const kind = recipe.kind;
  return [{
    id, kind, start: windowStart(window, EJECTION_WINDOW_MS) + Math.floor(d('start') * EJECTION_WINDOW_MS),
    rise: Math.round((kind === 'sme' ? mix(60, 200, d('rise')) : mix(30, 120, d('rise'))) * DAY),
    expansion: Math.round((kind === 'lbv' ? mix(1, 4, d('expansion')) : mix(1, 3, d('expansion'))) * YEAR),
    dispersal: Math.round(mix(1, 3, d('dispersal')) * YEAR),
    direction: [s * Math.cos(a), z, s * Math.sin(a)], spread: kind === 'lbv' ? mix(0.6, 1.1, d('spread')) : mix(0.35, 0.8, d('spread')),
    reach: kind === 'sme' ? mix(1.2, 2.4, d('reach')) : mix(1.5, 3, d('reach')), density: mix(0.6, 1.4, d('density')),
    dusty: recipe.dustCapable && d('dust') < 0.7
  }];
}

/** Lifecycle state of one ejection at `t` (null outside its life). Radii in stellar radii above the photosphere. */
export function ejectionAt(e: EjectionSpec, t: number): EjectionState | null {
  const dt = t - e.start, total = e.rise + e.expansion + e.dispersal;
  if (dt < 0 || dt > total) return null;
  if (dt <= e.rise) {
    const u = dt / e.rise;
    return { spec: e, radius: 0.15 * smooth(u), size: e.spread * (0.5 + 0.3 * u), density: e.density * smooth(u), dust: 0 };
  }
  if (dt <= e.rise + e.expansion) {
    const u = (dt - e.rise) / e.expansion;
    // Cooling expansion; conditional condensation after roughly the first third.
    return { spec: e, radius: 0.15 + e.reach * (1 - (1 - u) ** 1.5), size: e.spread * (0.8 + 0.7 * u), density: e.density * (1 - 0.4 * u),
      dust: e.dusty ? smooth((u - 0.3) / 0.4) : 0 };
  }
  const u = (dt - e.rise - e.expansion) / e.dispersal;
  return { spec: e, radius: 0.15 + e.reach + 0.6 * u, size: e.spread * (1.5 + 0.8 * u), density: e.density * 0.6 * (1 - smooth(u)), dust: e.dusty ? 1 - 0.5 * u : 0 };
}

/** Bounded lookback: all ejections alive at `t` (at most MAX_EJECTIONS, newest first). */
export function ejectionsAt(p: StellarActivityProfile, recipe: EjectionRecipe, t: number): EjectionState[] {
  if (!recipe.eligible) return [];
  const w = windowIndex(t, EJECTION_WINDOW_MS), out: EjectionState[] = [];
  for (let i = w; i >= w - 8 && out.length < MAX_EJECTIONS; i--) for (const s of ejectionSpecs(p, recipe, i)) {
    const st = ejectionAt(s, t);
    if (st) out.push(st);
  }
  return out;
}
export { ACTIVITY_EPOCH_MS };
