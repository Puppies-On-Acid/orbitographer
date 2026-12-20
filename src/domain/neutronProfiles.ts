import { activityDraw, GM_SUN } from './stellarActivityProfile.ts';
import type { StellarActivityProfile } from './stellarActivityProfile.ts';
import { ACTIVITY_EPOCH_MS, TAU, windowIndex, windowStart } from './stellarActivityTime.ts';

/**
 * ILLUSTRATIVE neutron-star activity profiles.
 *
 * Four primary profiles from a physically weighted deterministic draw (exact identity + recipe):
 * quiescent (neither modeled activity), pulsar-like only, magnetar-like only, combined. Weights use
 * |RotationPeriod| only (short spin favours pulsar-like; slower 1-12 s overlap favours magnetar-like
 * and combined); no hard thresholds, no classification from period alone. Age_MY is NOT used (its
 * meaning for remnants is unverified). Nothing is a detection, field strength, spin-down, X-ray
 * luminosity or radio claim; StarType stays N.
 *
 * Relativistic surface optics (nonrotating Schwarzschild exterior): compactness u = r_s / R from
 * RECORDED mass and radius, drawn for any static star (u < 8/9, the Buchdahl limit); beyond it (or
 * with missing data) no bending/redshift is drawn. Optical apparent radius (see neutronApparentRatio)
 * and gravitational redshift 1 / sqrt(1 - u) - 1 are DERIVED values (inspector). The surface mapping
 * is Beloborodov (2002) below u = 0.5; from u = 0.5 the whole surface is visible and the mapping is
 * held at its u = 0.5 form (see NEUTRON_MAPPING_MAX_U). Light-cylinder radius c |P| / 2 pi is a
 * reference scale only.
 */
export const NEUTRON_PROFILE_VERSION = 'neutron-profiles-1';
export type NeutronProfileKind = 'quiescent' | 'pulsar-like' | 'magnetar-like' | 'combined';
const C = 299_792_458, R_SUN = 6.957e8;
const HOUR = 3600000, DAY = 86400000;
export const MAGNETAR_EPISODE_WINDOW_MS = 30 * DAY;

export interface NeutronProfile {
  kind: NeutronProfileKind;
  /** |P| in seconds when recorded. */
  periodSec: number | null;
  /** Illustrative magnetic obliquity (rad) and hotspot geometry (NICER-inspired asymmetry). */
  obliquity: number;
  spotA: { lat: number; lon: number; radius: number };
  spotB: { lat: number; lon: number; radius: number };
  hotspotContrast: number;
  /** Material jets independently eligible (energetic pulsar-like only, seeded). */
  jets: boolean;
  /** Pulsar-like directional beams (drawn only with the Hot & compact toggle). */
  beams: boolean;
  /** Magnetar-like activity: twisted magnetosphere (Enhanced), bursts, outbursts, rare giant flares. */
  magnetar: { twist: number; episodeOdds: number; burstOdds: number } | null;
  optics: { compactness: number | null; apparentRadiusRatio: number | null; redshift: number | null; valid: boolean };
  lightCylinderMetres: number | null;
  illustrative: true;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Smooth, illustrative material-jet odds for pulsar-like profiles
 * (replacing the hard "P < 0.1 s" rule): highest for isolated pulsar-like stars around 20-150 ms
 * (young energetic pulsars), low under ~20 ms and lower still with a binary companion (recycled
 * millisecond pulsars), declining past ~0.3 s and rare above ~1 s. Never for quiescent or
 * magnetar-only profiles (the caller applies that). Seeded; the inspector explains the outcome.
 */
export function neutronJetOdds(periodSec: number | null, binary: boolean): number {
  if (periodSec === null || !(periodSec > 0)) return 0.02;
  const x = Math.log10(periodSec);
  const s = (a: number, b: number, v: number) => { const t = Math.min(Math.max((v - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
  const rise = s(-2.3, -1.7, x), fall = 1 - s(-0.82, 0, x);
  const odds = 0.03 + 0.12 * (1 - rise) + 0.57 * rise * fall;
  return binary && x < -1.7 ? odds * 0.3 : odds;
}

export function neutronProfile(p: StellarActivityProfile, rotationPeriodSec: number | null, radiusMetres: number | null, binary = false): NeutronProfile {
  const d = (k: string) => activityDraw(p.identity, 'neutron', k);
  const P = rotationPeriodSec !== null && Number.isFinite(rotationPeriodSec) && rotationPeriodSec !== 0 ? Math.abs(rotationPeriodSec) : null;
  const pulsarWeight = P === null ? 0.25 : P < 0.03 ? 0.85 : P < 1 ? 0.65 : P < 5 ? 0.35 : 0.15;
  // Third pass G2 (owner review): magnetar-like activity is RARE (about 1 % of known neutron stars, e.g.
  // the McGill catalogue's ~30 magnetars against ~3000 radio pulsars). The former weights (0.35 at 1-12 s)
  // made ~29 % of the owner's 1,221 neutron stars magnetar-like or combined; these keep it to a few
  // percent while still favouring the slow-spin overlap. Same per-identity draw, new thresholds.
  const magnetarWeight = P === null ? 0.01 : P < 0.1 ? 0.002 : P < 1 ? 0.008 : P <= 12 ? 0.03 : 0.03;
  const pulsar = p.identity !== null && d('pulsar') < pulsarWeight;
  const magnetar = p.identity !== null && d('magnetar') < magnetarWeight;
  const kind: NeutronProfileKind = pulsar && magnetar ? 'combined' : pulsar ? 'pulsar-like' : magnetar ? 'magnetar-like' : 'quiescent';
  const obliquity = d('obliquity') * Math.PI / 2;
  // Antipodal-ish caps displaced from the magnetic axis (asymmetric, unequal sizes).
  // Item 19: magnetar-like caps are larger and asymmetric (visible past the limb via light bending).
  const capScale = magnetar ? 1.7 : 1;
  const spotA = { lat: Math.PI / 2 - obliquity, lon: TAU * d('spot-lon'), radius: mix(0.08, 0.2, d('spot-a')) * capScale };
  const spotB = { lat: -(Math.PI / 2 - obliquity) + mix(-0.4, 0.4, d('spot-shift')), lon: spotA.lon + Math.PI + mix(-0.8, 0.8, d('spot-twist')), radius: mix(0.05, 0.25, d('spot-b')) * (magnetar ? 1.3 : 1) };
  const M = p.derived.massSolar, R = radiusMetres;
  let compactness: number | null = null, valid = false;
  if (M !== null && R !== null && R > 0) {
    compactness = 2 * GM_SUN * M / (C * C * R);
    valid = compactness > 0 && compactness < NEUTRON_BUCHDAHL_U;
  }
  return {
    kind, periodSec: P, obliquity, spotA, spotB,
    hotspotContrast: kind === 'quiescent' ? mix(0.05, 0.15, d('contrast')) : mix(0.2, 0.5, d('contrast')),
    jets: pulsar && d('jets') < neutronJetOdds(P, binary),
    beams: pulsar,
    magnetar: magnetar ? { twist: mix(0.3, 1, d('twist')), episodeOdds: mix(0.08, 0.25, d('episodes')), burstOdds: mix(0.15, 0.4, d('bursts')) } : null,
    optics: { compactness, valid,
      apparentRadiusRatio: valid ? neutronApparentRatio(compactness!) : null,
      redshift: valid ? 1 / Math.sqrt(1 - compactness!) - 1 : null },
    lightCylinderMetres: P !== null ? C * P / TAU : null,
    illustrative: true
  };
}

/** Beloborodov (2002): emission angle psi seen at apparent angle alpha (both from the view axis). */
export function bentEmissionCos(cosAlpha: number, compactness: number): number {
  return 1 - (1 - cosAlpha) / (1 - compactness);
}

export interface MagnetarState { burst: number; outburst: number; giantFlare: number }
/**
 * Deterministic magnetar-like transients at `t`, averaged over the frame exposure (display
 * sampling; events themselves never depend on it). Bursts are 0.1-1 s; outbursts decay over
 * months; giant flares are very rare spikes with a short pulsating tail. Bounded lookback.
 */
export function magnetarState(p: StellarActivityProfile, profile: NeutronProfile, t: number, exposureMs: number): MagnetarState {
  const out = { burst: 0, outburst: 0, giantFlare: 0 };
  const m = profile.magnetar;
  if (!m || p.identity === null) return out;
  const w = windowIndex(t, MAGNETAR_EPISODE_WINDOW_MS);
  for (let i = w - 6; i <= w; i++) {
    const id = `${p.identity}|${NEUTRON_PROFILE_VERSION}|episode|${i}`;
    const e = (k: string) => activityDraw(id, 'magnetar', k);
    if (e('exists') >= m.episodeOdds) continue;
    const start = windowStart(i, MAGNETAR_EPISODE_WINDOW_MS) + Math.floor(e('start') * MAGNETAR_EPISODE_WINDOW_MS);
    const active = mix(5, 40, e('active')) * DAY, decay = mix(60, 180, e('decay')) * DAY;
    const dt = t - start;
    if (dt >= 0 && dt < active + decay) {
      out.outburst = Math.max(out.outburst, (dt < 2 * DAY ? dt / (2 * DAY) : Math.exp(-(dt - 2 * DAY) / (decay / 3))) * mix(0.4, 1, e('outburst')));
      if (dt < active) {
        // Short bursts in hourly slots during the active phase (exact boxcar mean over the exposure).
        const slot = Math.floor(t / HOUR);
        for (let s = slot - 1; s <= slot + 1; s++) {
          const b = (k: string) => activityDraw(id + '|' + s, 'burst', k);
          if (b('exists') >= m.burstOdds) continue;
          const bs = s * HOUR + b('start') * HOUR, dur = mix(100, 1000, b('duration'));
          const lo = t - exposureMs / 2, hi = t + exposureMs / 2;
          const overlap = exposureMs > 0 ? Math.max(0, Math.min(hi, bs + dur) - Math.max(lo, bs)) / exposureMs : (t >= bs && t < bs + dur ? 1 : 0);
          out.burst = Math.max(out.burst, overlap * mix(0.4, 1, b('amplitude')));
        }
      }
    }
    if (e('giant') < 0.002) {
      const gs = start + e('giant-start') * active, gdt = t - gs;
      if (gdt >= 0 && gdt < 6 * 60000) out.giantFlare = Math.max(out.giantFlare, gdt < 300 ? 1 : 0.35 * Math.exp(-gdt / 120000) * (0.6 + 0.4 * Math.cos(TAU * gdt / 7500)));
    }
  }
  return out;
}
export { ACTIVITY_EPOCH_MS, R_SUN };

/**
 * Fifth pass F2/F3 (owner plan), seventh pass C1 (exact exterior up to the Buchdahl limit): what a
 * neutron star's light bending looks like on screen, from the RECORDED StellarMass and Radius
 * (non-rotating Schwarzschild exterior). Background rays outside the apparent disc are deflected with
 * the same exact Schwarzschild law as the black-hole lens (critical impact b_c = 1.5 sqrt(3) r_s); the
 * disc is self-luminous, so no shadow is ever seen. b_c lies INSIDE the apparent disc only while the
 * surface is outside the photon sphere (u < 2/3); for u > 2/3 the apparent edge IS b_c. Returned as
 * display ratios (they carry over to any displayed size). null when the mass or radius is missing or
 * the star would be more compact than any static star can be (u >= 8/9, Buchdahl 1959).
 */
export interface NeutronLensDisplay { compactness: number; apparentRatio: number; criticalToApparent: number; visibleFraction: number; limbDeflectionRad: number }
/** DISPLAY contrast of the hot polar caps (illustrative). The profile's contrast
 * (quiescent 5-15 %, like a pulsed X-ray fraction) is invisible on the display shoulder of a ~10^6 K
 * disc; in visible light a cap twice as hot is roughly twice as bright (Rayleigh-Jeans), so the caps are
 * drawn at 0.9 + 2 x the profile contrast (quiescent 1.0-1.2, pulsar-like 1.3-1.9). Nothing is measured. */
export function neutronHotspotDisplayContrast(profileContrast: number): number {
  return 0.9 + 2 * profileContrast;
}

/** Observed neutron-star masses span about 1.1-2.3 solar masses; a recorded mass
 * below 1.1 is flagged as atypical in the inspector (the star is still drawn from its recorded values). */
export const NEUTRON_TYPICAL_MASS_MIN = 1.1;

/** Seventh pass C1: Buchdahl (1959) limit R > 9/8 r_s for any static star (u = r_s / R < 8/9). */
export const NEUTRON_BUCHDAHL_U = 8 / 9;
/** Seventh pass C1: the surface lies inside its own photon sphere (R < 1.5 r_s) above u = 2/3. */
export const NEUTRON_PHOTON_SPHERE_U = 2 / 3;
/** Seventh pass C1: compactness above which a recorded radius is smaller than realistic equations of
 * state allow for the mass: GM/(R c^2) > 0.3, i.e. u > 0.6 (the most compact stable stars of realistic
 * nucleonic EOS reach GM/Rc^2 ~ 0.3; causality alone allows ~0.35: Lattimer & Prakash 2016, Phys. Rep.
 * 621, 127, and Lattimer & Prakash 2001, ApJ 550, 426). */
export const NEUTRON_REALISTIC_EOS_MAX_U = 0.6;
/** Seventh pass C1: the Beloborodov surface mapping reaches the whole surface (limb = antipode) at u = 0.5;
 * more compact stars keep that mapping (whole surface visible, continuous at 0.5). Their extra, multiply
 * imaged rings of the surface (u > 2/3: a thin band at the edge) are not drawn separately. */
export const NEUTRON_MAPPING_MAX_U = 0.5;
/**
 * Seventh pass C1: apparent radius / R for a non-rotating star of compactness u (exact Schwarzschild
 * exterior). For u <= 2/3 the largest impact parameter that reaches the surface is the tangent ray,
 * b = R / sqrt(1 - u). For u > 2/3 rays with b between b_c and R / sqrt(1 - u) turn around outside the
 * photon sphere and never reach the surface, so the apparent edge is the capture radius
 * b_c = 1.5 sqrt(3) r_s. The two meet at u = 2/3 (continuous). Note: max(R / sqrt(1 - u), b_c) would
 * always pick the first term (u sqrt(1 - u) peaks at u = 2/3), which is why this is piecewise.
 */
export function neutronApparentRatio(u: number): number {
  return u <= NEUTRON_PHOTON_SPHERE_U ? 1 / Math.sqrt(1 - u) : 1.5 * Math.sqrt(3) * u;
}
export function neutronLensDisplay(massSolar: number | null, radiusMetres: number | null): NeutronLensDisplay | null {
  if (massSolar === null || radiusMetres === null || !(massSolar > 0) || !(radiusMetres > 0)) return null;
  const u = 2 * GM_SUN * massSolar / (C * C * radiusMetres);
  if (!(u > 0 && u < NEUTRON_BUCHDAHL_U)) return null;
  const apparentRatio = neutronApparentRatio(u);
  // Fraction of the surface visible: emission angle psi at the limb, cos(psi_max) = 1 - 1/(1 - u)
  // (Beloborodov); it reaches the antipode (-1) at u = 0.5, and the whole surface stays visible above.
  const cosPsiMax = Math.max(-1, 1 - 1 / (1 - Math.min(u, NEUTRON_MAPPING_MAX_U)));
  return { compactness: u, apparentRatio, criticalToApparent: Math.min(1, 1.5 * Math.sqrt(3) * u / apparentRatio),
    visibleFraction: (1 - cosPsiMax) / 2, limbDeflectionRad: 2 * u };
}
