import { activityDraw, GM_SUN, R_SUN_M } from './stellarActivityProfile.ts';
import type { StellarActivityProfile } from './stellarActivityProfile.ts';
import type { BodyNode, BodyTree } from './types.ts';
import { numberField, textField } from './types.ts';

/**
 * ILLUSTRATIVE ultracool atmosphere recipes.
 *
 * Temperature- and gravity-informed condensate ELIGIBILITY (not measured chemistry):
 *  - refractory iron/silicate decks: L and early T, sinking/clearing across the L/T transition
 *    (Marley & Robinson 2015; Morley et al. 2014);
 *  - salt/sulfide decks (Na2S, KCl, MnS-inspired): late T and warm Y, conditional;
 *  - water-ice clouds: cold Y only and conditional (never automatic from the Y code);
 *  - ammonia condensates: the coldest Y, advanced conditional.
 * Zonal band count follows a Rhines-scale proxy (more, narrower bands for faster RECORDED
 * rotation and larger radius); unknown rotation keeps a class prior labelled illustrative.
 * Cloud windows reveal deeper, warmer layers (brighter intrinsic emission, less reflection).
 * Intrinsic emission and reflected companion light stay separate (ADR-0035); nothing here
 * changes physical luminosity, irradiance or other-body lighting. No abundance, cloud
 * altitude, wind speed or spectrum is claimed.
 */
export const ULTRACOOL_ATMOSPHERE_VERSION = 'ultracool-atmosphere-1';

export type CondensateDeck = 'iron-silicate' | 'salt-sulfide' | 'water-ice' | 'ammonia';
export interface UltracoolAtmosphere {
  /** Rendering class-like regime: the journal code for L/T/Y, or the L/T/Y-like regime chosen for an ultracool TTS. */
  regimeClass: 'L' | 'T' | 'Y';
  temperatureK: number;
  temperatureBasis: 'recorded' | 'assumed-class';
  lowGravity: boolean;
  bands: number;
  bandBasis: 'derived' | 'illustrative';
  /** Illustrative differential zonal drift (fraction of a turn per rotation, equator vs mid-latitude). */
  zonalShear: number;
  decks: readonly CondensateDeck[];
  /** Fraction of the disc in deep cloud windows (patchiness; highest across the L/T transition). */
  windows: number;
  /** Cloud-window emission gain (warmer deeper layers) and band contrast. */
  windowGain: number;
  bandContrast: number;
  illustrative: true;
}

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smoothstep = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

export function ultracoolRegimeClass(temperatureK: number): 'L' | 'T' | 'Y' {
  return temperatureK >= 1300 ? 'L' : temperatureK >= 500 ? 'T' : 'Y';
}

export function ultracoolAtmosphere(p: StellarActivityProfile): UltracoolAtmosphere | null {
  if (p.regime !== 'ultracool') return null;
  const T = p.derived.temperatureK;
  const regimeClass = p.family === 'L' || p.family === 'T' || p.family === 'Y' ? p.family : ultracoolRegimeClass(T);
  const d = (k: string) => activityDraw(p.identity, 'ultracool', k);
  const lowGravity = p.family === 'TTS' || (p.derived.loggCgs !== null && p.derived.loggCgs < 4.5);
  // Rhines-scale proxy: n ~ sqrt(Omega R / U), normalized to ~10 bands for a 1 R_J, 5 h rotator.
  let bands = regimeClass === 'L' ? 6 : regimeClass === 'T' ? 8 : 10, bandBasis: UltracoolAtmosphere['bandBasis'] = 'illustrative';
  if (p.derived.rotationDays !== null && p.derived.radiusSolar !== null) {
    const omega = 2 * Math.PI / Math.abs(p.derived.rotationDays * 86400);
    const R = p.derived.radiusSolar * R_SUN_M;
    // Item 9: recorded gravity enters through the jet speed scale (a weak illustrative U ~ g^-1/4
    // proxy relative to log g 5, so n ~ g^(1/8)); missing gravity leaves the rotation/radius estimate.
    const gravityFactor = p.derived.loggCgs !== null ? Math.pow(10, (p.derived.loggCgs - 5) / 8) : 1;
    bands = Math.round(clamp(10 * Math.sqrt((omega * R) / (2 * Math.PI / (5 * 3600) * 7.1492e7)) * gravityFactor, 2, 24));
    bandBasis = 'derived';
  }
  const decks: CondensateDeck[] = [];
  if (T > 1000) decks.push('iron-silicate');
  if (T > 350 && T < 1300 && d('salt') < 0.75) decks.push('salt-sulfide');
  if (T < 400 && d('water') < 0.6) decks.push('water-ice');
  if (T < 250 && d('ammonia') < 0.35) decks.push('ammonia');
  // Patchy cloud windows peak across the L/T transition (~1100-1400 K).
  const transition = Math.exp(-(((T - 1250) / 220) ** 2));
  const windows = clamp(0.08 + 0.5 * transition + 0.15 * d('windows') + (lowGravity ? 0.05 : 0));
  return {
    regimeClass, temperatureK: T, temperatureBasis: p.derived.temperatureBasis, lowGravity, bands, bandBasis,
    zonalShear: (0.02 + 0.06 * d('shear')) * (regimeClass === 'Y' ? 0.6 : 1),
    decks, windows, windowGain: 0.25 + 0.35 * smoothstep(800, 1400, T) + 0.1 * d('gain'),
    bandContrast: regimeClass === 'L' ? 0.12 : regimeClass === 'T' ? 0.18 : 0.22, illustrative: true
  };
}

export interface CompactDiskScreen { eligible: boolean; truncationMetres: number | null; reason: string }
const massOf = (node: BodyNode | undefined) => {
  if (!node) return null;
  const m = numberField(node.scan, 'StellarMass') ?? (numberField(node.scan, 'MassEM') !== null ? numberField(node.scan, 'MassEM')! * 3.0034896e-6 : null);
  return m !== null && m > 0 ? m : null;
};
/**
 * ST-TT-01: compact circumsubstellar disk screen for an ULTRACOOL TTS orbiting a more massive
 * body. Uses the RELATIVE orbit (barycentric axis scaled by (m + M) / M) and periastron, the
 * circular low-mass Hill radius r_H = a (1 - e) (m / 3M)^(1/3) and ~1/3 r_H truncation as research
 * references. Missing masses / orbit, comparable masses or no room give no disk (never invented).
 */
export function compactDiskScreen(tree: BodyTree, host: BodyNode): CompactDiskScreen {
  const no = (reason: string): CompactDiskScreen => ({ eligible: false, truncationMetres: null, reason });
  const T = numberField(host.scan, 'SurfaceTemperature');
  if (textField(host.scan, 'StarType') !== 'TTS' || T === null || T >= 2400) return { eligible: true, truncationMetres: null, reason: 'not an ultracool TTS' };
  const m = massOf(host), R = numberField(host.scan, 'Radius');
  if (m === null || R === null || !(R > 0)) return no('mass or radius not recorded');
  const geometry = host.orbit.geometry;
  if (!geometry) return { eligible: true, truncationMetres: null, reason: 'isolated (no recorded orbit): ordinary schematic limits' };
  const parent = host.parentId !== null && host.parentId !== undefined ? tree.nodes.get(host.parentId) : undefined;
  let M = massOf(parent);
  if (M === null && parent) {
    let sum = 0;
    for (const id of parent.children) if (id !== host.id) { const s = massOf(tree.nodes.get(id)); if (s !== null) sum += s; }
    M = sum > 0 ? sum : null;
  }
  if (M === null) return no('companion mass not recorded');
  if (m / M > 0.3) return no('comparable masses: no stable compact-disk assumption');
  const relative = geometry.semiMajorAxis * (m + M) / M;
  const hill = relative * (1 - geometry.eccentricity) * Math.cbrt(m / (3 * M));
  const truncation = hill / 3;
  if (truncation < 3 * R) return no('insufficient physical clearance inside the Hill radius');
  return { eligible: true, truncationMetres: truncation, reason: 'compact disk truncated at ~1/3 Hill radius (illustrative)' };
}
export { GM_SUN };

/**
 * Sixth pass A2 (owner decision 2026-12-16): a brown dwarf lights itself from inside, so its cloud
 * pattern drives EMITTED brightness and colour (it replaces the fifth pass's additive under-glow).
 * Thick cloud has high, cool tops: dimmer and a duller rust-brown (`topK`, ~0.85 T). Thin cloud and gaps
 * show deeper, hotter layers: brighter and warmer, red-orange toward orange-yellow (`deepK`, ~1.35 T).
 * `strength` (0..1) scales the gap-to-thick contrast by the RECORDED temperature, continuous across
 * classes: full for L, still strong across the L/T transition, very faint for late T, zero for Y (whose
 * look is reflected light). `gapLow` is the cloud-gap threshold: highest (patchiest: fewer, more
 * distinct gaps) across the L/T transition (~1,100-1,300 K). Local contrast only (tens of percent at a
 * gap); the disc-averaged level stays near the display emission. Display only, illustrative: no cloud
 * fraction or layer temperature is recorded.
 */
const EMISSION_CONTRAST: readonly [number, number][] = [[450, 0], [550, 0], [700, 0.12], [900, 0.4], [1100, 0.75], [1300, 0.85], [1600, 1]];
export interface UltracoolCloudEmission { strength: number; topK: number; deepK: number; gapLow: number }
export function ultracoolCloudEmission(temperatureK: number | null): UltracoolCloudEmission {
  if (temperatureK === null || !(temperatureK > 0)) return { strength: 0, topK: 0, deepK: 0, gapLow: 0.5 };
  const t = EMISSION_CONTRAST;
  let strength = temperatureK <= t[0][0] ? 0 : temperatureK >= t[t.length - 1][0] ? t[t.length - 1][1] : 0;
  for (let i = 0; i + 1 < t.length; i++) if (temperatureK >= t[i][0] && temperatureK < t[i + 1][0])
    strength = t[i][1] + (t[i + 1][1] - t[i][1]) * (temperatureK - t[i][0]) / (t[i + 1][0] - t[i][0]);
  const transition = Math.max(0, 1 - Math.abs(temperatureK - 1200) / 250);
  // Thresholds sit in the upper part of each class's cloud-thinness distribution (L maps: median ~0.5;
  // T maps are clearer, median ~0.62), so gaps are the minority, brighter patches.
  const ramp = Math.max(0, Math.min(1, (1500 - temperatureK) / 400)), tMap = ramp * ramp * (3 - 2 * ramp);
  return { strength, topK: Math.max(500, 0.85 * temperatureK), deepK: Math.max(900, 1.35 * temperatureK), gapLow: 0.48 + 0.13 * tMap + 0.05 * transition };
}
/** Emission slope with cloud thinness at strength 1 (level = exp(gain x 0.28 tanh((thinness - gapLow) / 0.28)),
 * saturating): the clearest gaps reach ~3.5x the deck in Visible light (whose level is dim) and ~2.7x in
 * Enhanced exposure; the thickest cloud ~0.3x / 0.4x. */
export const CLOUD_EMISSION_GAIN = Object.freeze({ natural: 4.5, enhanced: 3.6 });
