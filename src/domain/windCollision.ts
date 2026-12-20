import type { BodyTree, Vector3 } from './types.ts';
import { offsetAtTime } from './kepler.ts';
import { stellarScanFacts } from './stellarScan.ts';
import { stellarFamilyFor } from './stellarAppearance.ts';
import { activityDraw, activityIdentity, stellarActivityProfile, GM_SUN, R_SUN_M } from './stellarActivityProfile.ts';
import type { StellarActivityProfile } from './stellarActivityProfile.ts';
import { escapeVelocityKms, windProfile } from './stellarWindModel.ts';
import type { WindProfile } from './stellarWindModel.ts';
import { findResolvedStellarPairs, screenSystemInteractions } from './binaryInteraction.ts';

/**
 * Colliding-wind and WC dust-spiral SCREENING.
 *
 * Every number here is an ILLUSTRATIVE model estimate; the journal records no wind, mass-loss
 * rate, wind speed or dust. Physical inputs are the recorded radius, temperature and mass and the
 * resolved orbit; everything else is a documented prior:
 *  - mass-loss rate: O/B dwarfs and B/A/F supergiants from the Vink, de Koter & Lamers (2001)
 *    mass-loss recipe evaluated with the RECORDED luminosity (4 pi R^2 sigma T^4), mass and the wind
 *    model's v_inf/v_esc ('derived'); Wolf-Rayet stars from class priors typical of Galactic WR
 *    stars (Crowther 2007; Nugis & Lamers 2000) ('class-prior'); never above 1e-4 Msun/yr;
 *  - both stars must have a non-negligible hot or Wolf-Rayet wind (>= 1e-10 Msun/yr; absent late-B
 *    winds do not count);
 *  - visibility screen: the stronger wind's particle density at the momentum-balance stagnation
 *    point (beta-law velocity) must reach ~1e5 cm^-3 (a smooth fade over half a decade). Wide pairs
 *    whose winds have thinned out to an invisible collision are never drawn;
 *  - when the stagnation point falls inside the weaker star, the stronger wind collides with its
 *    photosphere (`onSurface`) and the shock wraps that star;
 *  - dust spirals only for WC stars of a visible colliding-wind pair: a RECORDED late subclass
 *    (WC7-WC9) qualifies, an early one (WC4-WC6) does not, and an unknown or zero subclass gives a
 *    conservative seeded subset. Never WO, WN, WNC or W.
 * Pure and deterministic; identical for every view.
 */
export const WIND_COLLISION_VERSION = 'wind-collision-1';
export const NEGLIGIBLE_MASS_LOSS = 1e-10; // Msun/yr
export const VISIBLE_STAGNATION_DENSITY = 1e5; // particles per cm^3 (illustrative visibility screen)
const MAX_MASS_LOSS = 1e-4;
const MSUN_G = 1.98847e33, YEAR_S = 3.15576e7, M_H_G = 1.6735e-24, MU = 1.3;
const L_SUN_W = 3.828e26, SIGMA = 5.670374419e-8;

export interface MassLossEstimate {
  msunPerYear: number;
  basis: 'derived' | 'class-prior' | 'none';
  vinfKms: number;
}

const WR_PRIOR: Record<string, number> = { W: 1e-5, WN: 1e-5, WNC: 1.2e-5, WC: 1.5e-5, WO: 1e-5 };

/** Illustrative mass-loss rate of a hot or Wolf-Rayet wind (null wind: 0). */
export function massLossPrior(profile: StellarActivityProfile, wind: WindProfile): MassLossEstimate {
  if (wind.kind === 'wolf-rayet') return { msunPerYear: WR_PRIOR[profile.family] ?? 1e-5, basis: 'class-prior', vinfKms: wind.terminalKms };
  if (wind.kind !== 'hot' && wind.kind !== 'supergiant-intermediate') return { msunPerYear: 0, basis: 'none', vinfKms: 0 };
  const d = profile.derived;
  if (d.radiusSolar === null || d.massSolar === null || d.temperatureBasis !== 'recorded') {
    // Without recorded R, M and T the recipe cannot be evaluated: a conservative class prior.
    const prior = profile.family === 'O' ? 3e-7 : profile.family === 'B' ? 1e-9 : 1e-7;
    return { msunPerYear: prior, basis: 'class-prior', vinfKms: wind.terminalKms };
  }
  const T = d.temperatureK;
  const L = 4 * Math.PI * (d.radiusSolar * R_SUN_M) ** 2 * SIGMA * T ** 4 / L_SUN_W;
  const vesc = escapeVelocityKms(d.massSolar, d.radiusSolar);
  const ratio = Math.max(1, wind.terminalKms / Math.max(vesc, 1));
  const lgL = Math.log10(L / 1e5), lgM = Math.log10(d.massSolar / 30);
  // Vink et al. (2001) eqs. 24 (hot side, 27.5-50 kK) and 25 (cool side, 12.5-22.5 kK); blended
  // gradually across the bi-stability region instead of an imposed jump (as the wind model does).
  const tHot = Math.min(Math.max(T, 27500), 50000), tCool = Math.min(Math.max(T, 12500), 22500);
  const hot = -6.697 + 2.194 * lgL - 1.313 * lgM - 1.226 * Math.log10(ratio / 2) + 0.933 * Math.log10(tHot / 40000)
    - 10.92 * Math.log10(tHot / 40000) ** 2;
  const cool = -6.688 + 2.21 * lgL - 1.339 * lgM - 1.601 * Math.log10(ratio / 2) + 1.07 * Math.log10(tCool / 20000);
  const w = Math.min(1, Math.max(0, (T - 21000) / 6500));
  const value = Math.min(MAX_MASS_LOSS, 10 ** (cool + (hot - cool) * w));
  return { msunPerYear: value, basis: 'derived', vinfKms: wind.terminalKms };
}

/** Wind particle density (cm^-3) at distance r (m) from a star of radius R (m), beta-law velocity. */
export function windDensity(m: MassLossEstimate, beta: number, radiusM: number, rM: number): number {
  if (!(m.msunPerYear > 0) || !(m.vinfKms > 0) || !(rM > radiusM)) return 0;
  const v = Math.max(m.vinfKms * 1e5 * Math.pow(Math.max(1 - radiusM / rM, 0.01), beta), 1e5); // cm/s
  const mdot = m.msunPerYear * MSUN_G / YEAR_S, r = rM * 100;
  return mdot / (4 * Math.PI * r * r * v) / (MU * M_H_G);
}

export interface WindStar {
  id: number;
  family: string;
  subclass: number | null;
  radiusM: number;
  profile: StellarActivityProfile;
  wind: WindProfile;
  massLoss: MassLossEstimate;
}

export interface WindPartnerPair {
  /** Star ids; the second may be the dominant wind source of a resolved subsystem. */
  ids: readonly [number, number];
  /** Lowest common barycentre/host (the orbit whose period sets the spiral spacing). */
  commonId: number;
  stars: readonly [WindStar, WindStar];
  periodSec: number | null;
  eccentricity: number | null;
}

function windStar(tree: BodyTree, id: number): WindStar | null {
  const node = tree.nodes.get(id);
  if (!node || node.kind !== 'Star') return null;
  const facts = stellarScanFacts(node.scan), family = stellarFamilyFor(facts.starType);
  if (!family || facts.radiusMetres === null || !(facts.radiusMetres > 0)) return null;
  const profile = stellarActivityProfile(family, facts, activityIdentity(tree.address, id));
  const wind = windProfile(profile);
  return { id, family, subclass: facts.subclass, radiusM: facts.radiusMetres, profile, wind, massLoss: massLossPrior(profile, wind) };
}

/** Stars below a node (recursively through barycentres and stellar hosts). */
function starsUnder(tree: BodyTree, id: number, out: number[] = []): number[] {
  const node = tree.nodes.get(id);
  if (!node) return out;
  if (node.kind === 'Star') out.push(id);
  for (const child of node.children) {
    const c = tree.nodes.get(child);
    if (c && (c.kind === 'Star' || c.kind === 'Barycentre')) starsUnder(tree, child, out);
  }
  return out;
}

/**
 * Candidate wind pairs: resolved two-star pairs, plus a star sharing a barycentre with ONE
 * resolved subsystem (its partner is the subsystem's dominant wind source; the subsystem's own
 * pair is screened separately). Pairs without known orbital phases are skipped by the caller.
 */
const PAIR_CACHE = new WeakMap<BodyTree, WindPartnerPair[]>();
/**
 * ONE gate for the colliding-wind overlay and the inspector, so the panel's
 * "Drawn" status always matches the screen. A pair whose binary screening is "contact or unsupported
 * model" (a star overfills its Roche lobe: no thin-shell geometry applies) draws nothing; nor does a
 * pair without both winds.
 */
export interface WindCollisionGate { readonly drawable: boolean; readonly reason: 'drawable' | 'contact-or-unsupported' | 'no-wind' }
export function windCollisionGate(tree: BodyTree, pair: WindPartnerPair): WindCollisionGate {
  if (pair.stars.some(s => !(s.massLoss.msunPerYear > 0))) return { drawable: false, reason: 'no-wind' };
  const [a, b] = pair.ids;
  const unsupported = screenSystemInteractions(tree).assessments.some(x => x.regime === 'contact-or-unsupported'
    && x.pair.bodyIds.includes(a) && x.pair.bodyIds.includes(b));
  return unsupported ? { drawable: false, reason: 'contact-or-unsupported' } : { drawable: true, reason: 'drawable' };
}

/** Third pass F4: inspector text for the colliding-wind shell of a star pair (null: no such pair). */
export function windCollisionPanelText(tree: BodyTree, ids: readonly [number, number]): string | null {
  const pair = windPartnerPairs(tree).find(p => p.ids.includes(ids[0]) && p.ids.includes(ids[1]));
  if (!pair) return null;
  const gate = windCollisionGate(tree, pair);
  return gate.drawable ? 'wind-collision shock (illustrative), where both winds reach a resolvable shock'
    : gate.reason === 'no-wind' ? 'nothing — both stars need a modelled wind'
    : 'nothing — screening: contact or unsupported model (no thin-shell geometry)';
}

/** Third pass F4: the colliding-wind pairs (with their gate) that involve a body, for the inspector. */
export function windCollisionsForBody(tree: BodyTree, bodyId: number): { pair: WindPartnerPair; gate: WindCollisionGate }[] {
  return windPartnerPairs(tree).filter(p => p.ids.includes(bodyId)).map(pair => ({ pair, gate: windCollisionGate(tree, pair) }));
}

export function windPartnerPairs(tree: BodyTree): WindPartnerPair[] {
  const cached = PAIR_CACHE.get(tree);
  if (cached) return cached;
  const out: WindPartnerPair[] = [];
  PAIR_CACHE.set(tree, out);
  const { pairs, excluded } = findResolvedStellarPairs(tree);
  const push = (a: number, b: number, common: number) => {
    const A = windStar(tree, a), B = windStar(tree, b);
    if (!A || !B) return;
    const orbitNode = tree.nodes.get(b)?.parentId === common ? tree.nodes.get(b) : tree.nodes.get(a)?.parentId === common ? tree.nodes.get(a) : null;
    // The pair's period/eccentricity: the outer orbit of whichever member orbits the common parent
    // directly (a subsystem's barycentre otherwise).
    let outer = orbitNode ?? null;
    if (!outer) {
      for (const child of tree.nodes.get(common)?.children ?? []) {
        const c = tree.nodes.get(child);
        if (c && starsUnder(tree, child).includes(b)) { outer = c; break; }
      }
    }
    out.push({ ids: [a, b], commonId: common, stars: [A, B], periodSec: outer?.orbit.elements?.periodSec ?? null,
      eccentricity: outer?.orbit.geometry?.eccentricity ?? null });
  };
  for (const pair of pairs) push(pair.bodyIds[0], pair.bodyIds[1], pair.parentId);
  for (const ex of excluded) {
    if (ex.reason !== 'star-and-subsystem' || ex.starIds.length !== 1) continue;
    const parent = tree.nodes.get(ex.parentId);
    const subsystems = (parent?.children ?? []).filter(c => tree.nodes.get(c)?.kind === 'Barycentre');
    if (subsystems.length !== 1) continue;
    // Dominant wind source of the subsystem (largest momentum rate).
    let best: WindStar | null = null, bestMomentum = 0;
    for (const id of starsUnder(tree, subsystems[0])) {
      const s = windStar(tree, id);
      const p = s ? s.massLoss.msunPerYear * s.massLoss.vinfKms : 0;
      if (s && p > bestMomentum) { best = s; bestMomentum = p; }
    }
    if (best) push(ex.starIds[0], best.id, ex.parentId);
  }
  return out;
}

/** Physical offset (m) from star a to star b at a UTC instant, through their common ancestor. */
export function physicalOffset(tree: BodyTree, a: number, b: number, utcMs: number): Vector3 | null {
  const chain = (id: number) => { const ids: number[] = []; let n = tree.nodes.get(id); while (n) { ids.push(n.id); n = n.parentId === null ? undefined : tree.nodes.get(n.parentId); } return ids; };
  const ca = chain(a), cb = chain(b);
  const common = ca.find(id => cb.includes(id));
  if (common === undefined) return null;
  const sum = (ids: number[]) => {
    const p = { x: 0, y: 0, z: 0 };
    for (const id of ids) {
      if (id === common) break;
      const e = tree.nodes.get(id)?.orbit.elements;
      if (!e) return null;
      const o = offsetAtTime(e, utcMs);
      p.x += o.x; p.y += o.y; p.z += o.z;
    }
    return p;
  };
  const pa = sum(ca), pb = sum(cb);
  if (!pa || !pb) return null;
  return { x: pb.x - pa.x, y: pb.y - pa.y, z: pb.z - pa.z };
}

export interface WindCollisionState {
  /** Index (0/1) of the stronger (higher momentum-rate) wind in the pair. */
  stronger: 0 | 1;
  /** Momentum-rate ratio weaker / stronger (<= 1). */
  eta: number;
  separationM: number;
  /** Stagnation distance from the stronger star as a fraction of the separation. */
  stagnationFraction: number;
  /** The stagnation point lies inside the weaker star: wind-photosphere collision. */
  onSurface: boolean;
  /** Stronger wind's particle density at the stagnation point (cm^-3). */
  stagnationDensity: number;
  /** Smooth visibility weight from the density screen (0 = not drawn). */
  visibility: number;
  reason: 'visible' | 'negligible-wind' | 'too-tenuous' | 'no-separation';
}

/** Screen one pair at a physical separation (m). */
export function windCollisionAt(pair: WindPartnerPair, separationM: number): WindCollisionState {
  const [A, B] = pair.stars;
  const pa = A.massLoss.msunPerYear * A.massLoss.vinfKms, pb = B.massLoss.msunPerYear * B.massLoss.vinfKms;
  const stronger: 0 | 1 = pb > pa ? 1 : 0;
  const S = pair.stars[stronger], W = pair.stars[1 - stronger as 0 | 1];
  const eta = Math.min(pa, pb) / Math.max(pa, pb, 1e-300);
  const none = (reason: WindCollisionState['reason']): WindCollisionState => ({ stronger, eta: Number.isFinite(eta) ? eta : 0, separationM,
    stagnationFraction: 0.5, onSurface: false, stagnationDensity: 0, visibility: 0, reason });
  if (!(separationM > 0)) return none('no-separation');
  if (!(A.massLoss.msunPerYear >= NEGLIGIBLE_MASS_LOSS) || !(B.massLoss.msunPerYear >= NEGLIGIBLE_MASS_LOSS)) return none('negligible-wind');
  const fraction = 1 / (1 + Math.sqrt(eta));
  const fromWeaker = separationM * (1 - fraction);
  const onSurface = fromWeaker < W.radiusM * 1.05;
  const rStag = onSurface ? Math.max(separationM - W.radiusM * 1.05, S.radiusM * 1.01) : separationM * fraction;
  const density = windDensity(S.massLoss, S.wind.beta, S.radiusM, rStag);
  const x = Math.log10(Math.max(density, 1e-30) / VISIBLE_STAGNATION_DENSITY);
  const visibility = Math.max(0, Math.min(1, (x + 0.5) / 0.5));
  return { stronger, eta, separationM, stagnationFraction: onSurface ? rStag / separationM : fraction, onSurface, stagnationDensity: density,
    visibility, reason: visibility > 0 ? 'visible' : 'too-tenuous' };
}

export interface DustSpiralEligibility {
  eligible: boolean;
  /** Pair index of the WC star. */
  wc: 0 | 1 | null;
  basis: 'recorded-late-subclass' | 'seeded-subset' | 'recorded-early-subclass' | 'not-wc';
}

/** WC dust-spiral eligibility (independent of the instantaneous screen; the renderer multiplies). */
export function dustSpiralEligibility(pair: WindPartnerPair): DustSpiralEligibility {
  const index = pair.stars.findIndex(s => s.family === 'WC');
  if (index < 0) return { eligible: false, wc: null, basis: 'not-wc' };
  const star = pair.stars[index], sub = star.subclass;
  if (sub !== null && sub >= 7) return { eligible: true, wc: index as 0 | 1, basis: 'recorded-late-subclass' };
  if (sub !== null && sub >= 4) return { eligible: false, wc: index as 0 | 1, basis: 'recorded-early-subclass' };
  // Unknown or zero subclass (Elite records WC0 for every WC star seen here): a conservative seeded subset.
  const draw = star.profile.identity ? activityDraw(star.profile.identity, 'wind-collision', 'wc-dust') : 1;
  return { eligible: draw < 0.5, wc: index as 0 | 1, basis: 'seeded-subset' };
}

/**
 * Cantó, Raga & Wilkin (1996) thin-shell colliding-wind surface. Star 1 (stronger wind) at the
 * origin, star 2 at distance 1 on +x, eta = momentum ratio (<= 1). Fills `out` with (x, rho)
 * profile points (cylindrical, units of the separation) for polar angles theta measured at star 1,
 * until the shell reaches `maxRadius`; returns the count. Pure.
 */
export function crwShellProfile(eta: number, samples: number, maxRadius: number, out: Float64Array): number {
  const e = Math.min(Math.max(eta, 1e-8), 0.999);
  // Asymptotic angle at star 2: theta1_inf - tan(theta1_inf) = pi / (1 - eta).
  let count = 0;
  const thetaMax = Math.PI * 0.98;
  for (let i = 0; i < samples; i++) {
    const theta = i === 0 ? 1e-4 : thetaMax * Math.pow(i / (samples - 1), 1.35);
    const rhs = 1 + e * (theta / Math.tan(theta) - 1);
    // Solve theta1 cot theta1 = rhs on (0, pi) by bisection (left side decreases monotonically).
    let lo = 1e-6, hi = Math.PI - 1e-6;
    for (let k = 0; k < 60; k++) {
      const mid = 0.5 * (lo + hi), f = mid / Math.tan(mid) - rhs;
      if (f > 0) lo = mid; else hi = mid;
    }
    const theta1 = 0.5 * (lo + hi);
    if (theta + theta1 >= Math.PI - 1e-3) break;
    const R = Math.sin(theta1) / Math.sin(theta + theta1);
    if (!(R > 0) || R > maxRadius) break;
    out[count * 2] = R * Math.cos(theta); out[count * 2 + 1] = R * Math.sin(theta);
    count++;
  }
  return count;
}

/** Orbital aberration of the shock axis (rad): atan(v_orb / v_wind) of the stronger wind. */
export function shockAberration(pair: WindPartnerPair, separationM: number): number {
  const M = (pair.stars[0].profile.derived.massSolar ?? 0) + (pair.stars[1].profile.derived.massSolar ?? 0);
  if (!(M > 0) || !(separationM > 0)) return 0;
  const vOrb = Math.sqrt(GM_SUN * M / separationM) / 1000;
  const vWind = Math.max(pair.stars[0].massLoss.vinfKms, pair.stars[1].massLoss.vinfKms, 1);
  return Math.atan(vOrb / vWind);
}
