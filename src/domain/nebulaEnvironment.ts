/**
 * M3 Priority 9 Phase C1: nebula membership and visibility for a selected
 * system. Pure and deterministic; no Three.js, orbits, LOG/REAL or lighting.
 *
 * ## Evidence (what a conclusion rests on)
 * Every scientific conclusion carries an `evidence` value, and the TYPES only
 * allow established states for strong evidence:
 * - `identity`: exact catalogue `System` + validated StarPos (planetary host);
 * - `reviewed`: a per-object researched extent (`sourced` or `inferred`) and,
 *   where brightness matters, non-illustrative optics;
 * - `prior`: rests on at least one ILLUSTRATIVE class prior. Such results
 *   are model predictions and use distinct `predicted-*` states, never the
 *   established names;
 * - `none`: nothing usable (e.g. the observer position is unknown).
 * All visibility is computed within the approved Phase B sky model (its
 * illustrative dust and display); `reviewed` means the per-object inputs are
 * researched, not that the Galaxy model is an observation.
 *
 * ## Membership (scientific conclusion per evaluated nebula)
 * - `planetary-host` (identity): the selected system's exact journal name
 *   equals a `planetary` row's `System` AND its validated StarPos lies within
 *   HOST_POSITION_TOLERANCE_LY of the catalogued point. No radius is needed.
 * - `inside` / `outside` (reviewed): the validated StarPos against a reviewed
 *   extent's inner/outer bounds, whatever the system is called.
 * - `predicted-outside` (prior): only an illustrative class prior's maximum
 *   plausible radius places the position outside. A model prediction, NOT
 *   verified physical non-membership.
 * - `uncertain`: missing coordinates, a position within an illustrative
 *   prior, between a reviewed extent's bounds, or a host name/position
 *   disagreement.
 * Identity never comes from decorated Names, addresses or name patterns.
 *
 * ## Visibility (how distinguishable a nebula is from this position)
 * 1. Apparent size: angular radius atan(R / d) against the baked sky's
 *    resolution (one cube texel of angular radius, i.e. >= 2 texels across).
 * 2. Intrinsic brightness: V surface brightness range {bright region, mean,
 *    faint extent} (or V optical depth for dark clouds). The nominal case uses
 *    the magnitude midpoint of bright region and mean, because detectability
 *    is driven by brighter structure. A RESOLVED source's surface brightness
 *    does not fall with distance (no inverse-square dimming); only its
 *    angular size shrinks.
 * 3. Extinction: V optical depth to the near edge along THIS line of sight
 *    through Phase B's `dustDensity`; no distance cutoff, no solid core.
 * 4. Contrast: 8-bit display levels after adding the nebula to (or, for dark
 *    clouds, removing light behind it from) Phase B's background along the
 *    same line, through Phase B's absolute display curve and diffuse floor.
 * 5. Observer inside a nebula: interior presentation, weighted by membership.
 * Each estimate is made at nominal, optimistic and pessimistic ends of the
 * size/brightness/extinction ranges. States:
 * - `visible` / `obscured` / `below-resolution` (reviewed or identity);
 * - `predicted-visible` / `predicted-obscured` / `predicted-below-resolution`
 *   (prior, and the ends agree);
 * - `unknown`: the ends disagree on prior-based inputs, the membership is
 *   uncertain within the extent, or there is no position.
 *
 * ## Computation (not science)
 * `computation` reports what was NOT evaluated and why: unreviewed entries
 * beyond the largest class prior radius (membership) and `planetary` entries
 * too far for even the largest prior size to resolve (visibility) are
 * culled for efficiency. Culled entries carry no conclusion; under the
 * priors they would only ever be `predicted-outside` /
 * `predicted-below-resolution`.
 *
 * Surface-brightness calibration (INFERRED, +/- ~1 mag): Phase B's integrated
 * luminance from Sol toward the Galactic anticentre in the plane is equated
 * with ~22.0 V mag/arcsec^2 (~200 S10; Leinert et al. 1998, A&AS 127, 1).
 */
import {
  SKY_MODEL, SKY_QUALITY, diffuseFloor, dustDensity, emissivity, observerGalactocentric,
  type SkyQuality
} from './galacticSky.ts';
import { eliteToIauGalactic, type EliteGalacticVector, type GalacticContext } from './galacticCoordinates.ts';
import type { NebulaEntry, NebulaIndex } from './nebulaCatalogue.ts';
import {
  CLASS_PRIORS, MAX_PRIOR_RADIUS_LY, NEBULA_EXTENT_TABLE_VERSION, REVIEWED_NEBULAE, isReviewedExtent, profileFor,
  type ExtentConfidence, type NebulaKind, type NebulaProfile, type ValueRange
} from './nebulaExtents.ts';

/** v2: evidence-typed conclusions and separate computational culling. */
export const NEBULA_ENVIRONMENT_VERSION = 2;
/**
 * Catalogue coordinates are rounded to 6 significant digits (<= 0.05 ly per
 * axis far from Sol) while journal StarPos uses 1/32 ly; 0.5 ly accepts that
 * rounding and rejects any genuinely different system position.
 */
export const HOST_POSITION_TOLERANCE_LY = 0.5;
/** 8-bit display-level differences: detection threshold and full visibility. */
export const CONTRAST_DETECT_LEVELS = 2;
export const CONTRAST_VISIBLE_LEVELS = 4;
export const CONTRAST_FULL_LEVELS = 8;
/** Extinction model uncertainty (multiplicative) for optimistic/pessimistic ends. */
export const EXTINCTION_RANGE = Object.freeze({ low: 0.7, high: 1.4 });
export const SURFACE_BRIGHTNESS_CALIBRATION = Object.freeze({ referenceMagPerArcsec2: 22.0, longitudeDeg: 180, latitudeDeg: 0 });
/** Bounded work and output. */
export const NEBULA_LIMITS = Object.freeze({ active: 32, nearest: 12, octaves: 2 });

export type Evidence = 'identity' | 'reviewed' | 'prior' | 'none';

export type MembershipState = 'planetary-host' | 'inside' | 'outside' | 'predicted-outside' | 'uncertain';
/** Only these state/evidence pairs can exist. */
export type MembershipConclusion =
  | { readonly state: 'planetary-host'; readonly evidence: 'identity' }
  | { readonly state: 'inside' | 'outside'; readonly evidence: 'reviewed' }
  | { readonly state: 'predicted-outside'; readonly evidence: 'prior' }
  | { readonly state: 'uncertain'; readonly evidence: Evidence };
export type MembershipReason =
  | 'exact-host-identity' | 'host-position-mismatch' | 'host-name-position-unknown' | 'host-name-case-mismatch'
  | 'position-matches-other-name' | 'within-reviewed-extent' | 'outside-reviewed-extent' | 'reviewed-extent-boundary'
  | 'beyond-illustrative-prior' | 'within-illustrative-prior' | 'reference-system-position-unknown';

/** Per-case model outcome (one end of the ranges), not a conclusion. */
export type CaseOutcome = 'visible' | 'obscured' | 'below-resolution';
export type VisibilityState =
  | 'visible' | 'obscured' | 'below-resolution'
  | 'predicted-visible' | 'predicted-obscured' | 'predicted-below-resolution'
  | 'unknown';
export type VisibilityConclusion =
  | { readonly state: 'visible'; readonly evidence: 'identity' | 'reviewed' }
  | { readonly state: 'obscured' | 'below-resolution'; readonly evidence: 'reviewed' }
  | { readonly state: 'predicted-visible' | 'predicted-obscured' | 'predicted-below-resolution'; readonly evidence: 'prior' }
  | { readonly state: 'unknown'; readonly evidence: Evidence };
export type VisibilityReason =
  | 'observer-inside' | 'resolved-contrast' | 'dust-extinction' | 'background-glare' | 'too-faint'
  | 'no-background-light' | 'below-resolution' | 'insufficient-data' | 'membership-uncertain';

export interface NebulaRef {
  readonly id: string; readonly name: string; readonly system: string; readonly type: NebulaEntry['type'];
  readonly index: number; readonly position: NebulaEntry['position'];
}
export interface ExtentSummary {
  readonly radiusLy: ValueRange; readonly confidence: ExtentConfidence; readonly reviewed: boolean;
  readonly basis: string; readonly sources: readonly string[]; readonly profile: string;
}
interface MembershipDetail {
  readonly nebula: NebulaRef;
  readonly reason: MembershipReason;
  readonly distanceLy: number | null;
  /** Interior weight 0..1 (1 deep inside, 0 outside), smooth across a reviewed boundary. */
  readonly weight: number;
  readonly nameMatch: 'exact' | 'case-only' | 'none';
  readonly extent: ExtentSummary;
}
export type Membership = MembershipDetail & MembershipConclusion;

export interface VisibilityCase {
  readonly outcome: CaseOutcome | 'not-evaluated';
  readonly angularRadiusDeg: number;
  readonly extinctionMag: number;
  readonly contrastLevels: number;
}
interface VisibilityDetail {
  readonly nebula: NebulaRef;
  readonly reason: VisibilityReason;
  readonly presentation: 'interior' | 'exterior' | 'none';
  /** Smooth LOD weight 0..1 (resolution x contrast, or interior weight). */
  readonly weight: number;
  readonly distanceLy: number;
  readonly kind: NebulaKind;
  /** The optimistic and pessimistic ends agree. */
  readonly robust: boolean;
  readonly nominal: VisibilityCase;
  readonly optimistic: VisibilityCase;
  readonly pessimistic: VisibilityCase;
  /** Phase B background (display levels) along the same line of sight. */
  readonly backgroundLevels: number;
  readonly extentConfidence: ExtentConfidence;
  readonly opticsConfidence: ExtentConfidence;
}
export type Visibility = VisibilityDetail & VisibilityConclusion;

/** Computational bookkeeping: what was evaluated, culled or skipped. Never a scientific claim. */
export interface NebulaComputation {
  readonly membership: { readonly evaluated: number; readonly culled: number; readonly notEvaluated: number };
  readonly visibility: { readonly evaluated: number; readonly culled: number; readonly notEvaluated: number };
  /** Spatial cull radii (ly) and why entries were skipped. */
  readonly membershipCullRadiusLy: number;
  readonly planetaryCullRadiusLy: number;
  readonly notEvaluatedReason: 'observer-position-unknown' | null;
  readonly sightLines: number;
  readonly resolutionDeg: number;
}

export interface NebulaObserver { readonly name: string; readonly context: GalacticContext | null }
export interface NebulaEnvironment {
  readonly version: number;
  readonly key: string;
  readonly catalogueVersion: string;
  readonly credit: string;
  readonly quality: SkyQuality;
  readonly observer: { readonly name: string; readonly status: 'known' | 'unknown'; readonly position: EliteGalacticVector | null };
  /** Evaluated memberships other than outside / predicted-outside (overlaps kept), deterministic order. */
  readonly memberships: readonly Membership[];
  /** Counts over EVALUATED entries only (see `computation` for the rest). */
  readonly membershipCounts: Readonly<Record<MembershipState, number>>;
  /** Every evaluated visibility candidate, deterministic order. */
  readonly visibility: readonly Visibility[];
  readonly visibilityCounts: Readonly<Record<VisibilityState, number>>;
  /** At most NEBULA_LIMITS.active ESTABLISHED `visible` nebulae a renderer may instantiate (no predictions). */
  readonly active: readonly string[];
  readonly nearest: readonly { readonly nebula: NebulaRef; readonly distanceLy: number }[];
  readonly computation: NebulaComputation;
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const ref = (e: NebulaEntry): NebulaRef => ({ id: e.id, name: e.name, system: e.system, type: e.type, index: e.index, position: e.position });
const extentSummary = (p: NebulaProfile): ExtentSummary => ({
  radiusLy: p.extent.radiusLy, confidence: p.extent.confidence, reviewed: p.extent.reviewed,
  basis: p.extent.basis, sources: p.extent.sources.map(s => s.url), profile: p.id
});
const isPriorOptics = (p: NebulaProfile) => p.optics.confidence === 'illustrative' || p.optics.confidence === 'unknown';

/** Angular resolution of the baked sky: one cube texel (radius) at the quality's face size. */
export function skyResolutionRad(quality: SkyQuality): number {
  return (Math.PI / 2) / SKY_QUALITY[quality].cubeSize;
}

// ---------------------------------------------------------------------------
// Membership
// ---------------------------------------------------------------------------
export function membershipFor(entry: NebulaEntry, observer: NebulaObserver,
  reviewed: Readonly<Record<string, NebulaProfile>> = REVIEWED_NEBULAE): Membership {
  const profile = profileFor(entry, reviewed);
  const extent = extentSummary(profile);
  const nameMatch = observer.name === entry.system ? 'exact'
    : observer.name.toLowerCase() === entry.system.toLowerCase() ? 'case-only' : 'none';
  const known = observer.context?.status === 'known' ? observer.context.position : null;
  const base = { nebula: ref(entry), extent, nameMatch } as const;
  if (!known) {
    return { ...base, state: 'uncertain', evidence: 'none', distanceLy: null, weight: 0,
      reason: entry.type === 'planetary' && nameMatch === 'exact' ? 'host-name-position-unknown' : 'reference-system-position-unknown' };
  }
  const d = Math.hypot(known.x - entry.position.x, known.y - entry.position.y, known.z - entry.position.z);
  const r = profile.extent.radiusLy;
  if (entry.type === 'planetary') {
    if (nameMatch === 'exact') {
      return d <= HOST_POSITION_TOLERANCE_LY
        ? { ...base, state: 'planetary-host', evidence: 'identity', reason: 'exact-host-identity', distanceLy: d, weight: 1 }
        : { ...base, state: 'uncertain', evidence: 'identity', reason: 'host-position-mismatch', distanceLy: d, weight: 0 };
    }
    if (d <= HOST_POSITION_TOLERANCE_LY) {
      return { ...base, state: 'uncertain', evidence: 'identity', distanceLy: d, weight: 0,
        reason: nameMatch === 'case-only' ? 'host-name-case-mismatch' : 'position-matches-other-name' };
    }
  }
  if (isReviewedExtent(profile)) {
    const weight = 1 - smoothstep(r.min, r.max, d);
    if (d <= r.min) return { ...base, state: 'inside', evidence: 'reviewed', reason: 'within-reviewed-extent', distanceLy: d, weight };
    if (d >= r.max) return { ...base, state: 'outside', evidence: 'reviewed', reason: 'outside-reviewed-extent', distanceLy: d, weight: 0 };
    return { ...base, state: 'uncertain', evidence: 'reviewed', reason: 'reviewed-extent-boundary', distanceLy: d, weight };
  }
  // Illustrative prior only: it can PREDICT exclusion, never establish it.
  if (d >= r.max) return { ...base, state: 'predicted-outside', evidence: 'prior', reason: 'beyond-illustrative-prior', distanceLy: d, weight: 0 };
  return { ...base, state: 'uncertain', evidence: 'prior', reason: 'within-illustrative-prior', distanceLy: d, weight: 0 };
}

const MEMBERSHIP_RANK: Record<MembershipState, number> = { 'planetary-host': 0, inside: 1, uncertain: 2, 'predicted-outside': 3, outside: 4 };
const byMembership = (a: Membership, b: Membership) => MEMBERSHIP_RANK[a.state] - MEMBERSHIP_RANK[b.state]
  || b.weight - a.weight || (a.distanceLy ?? Infinity) - (b.distanceLy ?? Infinity) || a.nebula.index - b.nebula.index;

// ---------------------------------------------------------------------------
// Line of sight through Phase B's Galaxy: the SAME sample grid, emissivity,
// dust, unresolved weighting and reddening as the bake's march (enhanced
// steps), with fewer noise octaves. The split falls inside one grid cell,
// which is shared proportionally, so front + behind equals the bake's
// integral for every split.
// ---------------------------------------------------------------------------
export interface SightLine {
  /** V optical depth from the observer to `split`. */
  readonly tauFront: number;
  /** Displayed-light luminance (unresolved, dust-dimmed) nearer than `split`. */
  readonly front: number;
  /** Luminance beyond `split` (already dimmed by all dust in front of it). */
  readonly behind: number;
}

/** Sight line from an Elite observer toward an Elite target, split at `splitLy` along it. */
export function sightLine(observer: EliteGalacticVector, target: EliteGalacticVector, splitLy: number,
  options: { steps: number; octaves: number } = { steps: SKY_QUALITY.enhanced.steps, octaves: NEBULA_LIMITS.octaves }): SightLine {
  const m = SKY_MODEL;
  const o = observerGalactocentric(observer);
  const v = eliteToIauGalactic({ x: target.x - observer.x, y: target.y - observer.y, z: target.z - observer.z });
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  const d = { x: v.x / len, y: v.y / len, z: v.z / len };
  const split = Math.min(m.marchEnd, Math.max(0, splitLy));
  const ratio = Math.pow(m.marchEnd / m.marchStart, 1 / options.steps);
  let s0 = 0, s1 = m.marchStart, tau = 0, front = 0, behind = 0, tauFront = 0;
  for (let i = 0; i < options.steps; i++) {
    const ds = s1 - s0, s = 0.5 * (s0 + s1);
    const gx = o.x + d.x * s, gy = o.y + d.y * s, gz = o.z + d.z * s;
    const e = emissivity(gx, gy, gz);
    const dust = dustDensity(gx, gy, gz, options.octaves);
    const mid = tau + 0.5 * dust * ds;
    const unresolved = smoothstep(m.resolvedNear, m.resolvedFar, s);
    const ed = e.disk * ds * unresolved, eb = e.bulge * ds * unresolved;
    const lum = 0.2126 * (ed * m.diskColor[0] + eb * m.bulgeColor[0]) * Math.exp(-mid * m.reddening[0])
      + 0.7152 * (ed * m.diskColor[1] + eb * m.bulgeColor[1]) * Math.exp(-mid * m.reddening[1])
      + 0.0722 * (ed * m.diskColor[2] + eb * m.bulgeColor[2]) * Math.exp(-mid * m.reddening[2]);
    const f = Math.min(1, Math.max(0, (split - s0) / ds));
    front += lum * f; behind += lum * (1 - f); tauFront += dust * ds * f;
    tau += dust * ds;
    s0 = s1; s1 *= ratio;
  }
  return { tauFront, front, behind };
}

// ---------------------------------------------------------------------------
// Phase B display (scalar luminance version of `displayCurve` + sRGB).
// ---------------------------------------------------------------------------
const srgb = (c: number) => c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
/** 8-bit display level of an integrated luminance after Phase B's floor and absolute curve. */
export function displayLevels(luminance: number, floor: number): number {
  const m = SKY_MODEL;
  const lum = luminance - floor;
  if (!(lum > 0)) return 0;
  const x = Math.min(1, Math.max(0, (Math.log10(lum) - m.displayLogBlack) / (m.displayLogWhite - m.displayLogBlack)));
  return 255 * srgb(m.displayMax * Math.pow(x, m.displayGamma));
}

let calibration: number | null = null;
/** Phase B luminance of the calibration reference (Sol, anticentre, plane). */
export function surfaceBrightnessReference(): number {
  if (calibration !== null) return calibration;
  const c = SURFACE_BRIGHTNESS_CALIBRATION;
  const l = c.longitudeDeg * Math.PI / 180, b = c.latitudeDeg * Math.PI / 180;
  // IAU direction -> Elite vector (Elite = (-Y, Z, X)) at a distance beyond the march.
  const iau = { x: Math.cos(b) * Math.cos(l), y: Math.cos(b) * Math.sin(l), z: Math.sin(b) };
  const target = { x: -iau.y * 1e5, y: iau.z * 1e5, z: iau.x * 1e5 };
  const line = sightLine({ x: 0, y: 0, z: 0 }, target, 0);
  calibration = line.front + line.behind;
  return calibration;
}
/** Phase B luminance units for a V surface brightness (mag/arcsec^2). */
export function luminanceForSurfaceBrightness(mag: number): number {
  return surfaceBrightnessReference() * Math.pow(10, -0.4 * (mag - SURFACE_BRIGHTNESS_CALIBRATION.referenceMagPerArcsec2));
}

// ---------------------------------------------------------------------------
// Visibility
// ---------------------------------------------------------------------------
interface CaseInput { radius: number; brightnessMag?: number; opticalDepth?: number; extinctionScale: number }
function evaluateCase(input: CaseInput, d: number, line: SightLine, floor: number, resolution: number): VisibilityCase & { outcome: CaseOutcome; noDust: number; onBlack: number } {
  const theta = Math.atan2(input.radius, d);
  const tauFront = line.tauFront * input.extinctionScale;
  const extinctionMag = 1.0857 * tauFront;
  const background = line.front + line.behind;
  const bgLevels = displayLevels(background, floor);
  let contrast: number, noDust: number, onBlack: number;
  if (input.opticalDepth !== undefined) {
    // Absorption: only light from beyond the cloud is removed.
    const removed = line.behind * (1 - Math.exp(-input.opticalDepth));
    contrast = bgLevels - displayLevels(background - removed, floor);
    noDust = contrast; onBlack = 0;
  } else {
    const n = luminanceForSurfaceBrightness(input.brightnessMag ?? 99);
    contrast = displayLevels(background + n * Math.exp(-tauFront), floor) - bgLevels;
    noDust = displayLevels(background + n, floor) - bgLevels;
    onBlack = displayLevels(floor + n * Math.exp(-tauFront), floor);
  }
  const outcome: CaseOutcome = theta < resolution ? 'below-resolution' : contrast >= CONTRAST_VISIBLE_LEVELS ? 'visible' : 'obscured';
  return { outcome, angularRadiusDeg: theta * 180 / Math.PI, extinctionMag, contrastLevels: contrast, noDust, onBlack };
}

/** Map a model outcome to a conclusion under the given evidence (the only place predicted states are made). */
function conclude(outcome: CaseOutcome, evidence: 'reviewed' | 'prior'): VisibilityConclusion {
  if (evidence === 'reviewed') return { state: outcome, evidence };
  return { state: `predicted-${outcome}`, evidence };
}

const VISIBILITY_RANK: Record<VisibilityState, number> = {
  visible: 0, 'predicted-visible': 1, unknown: 2, obscured: 3, 'predicted-obscured': 4, 'below-resolution': 5, 'predicted-below-resolution': 6
};
const byVisibility = (a: Visibility, b: Visibility) => VISIBILITY_RANK[a.state] - VISIBILITY_RANK[b.state]
  || b.weight - a.weight || a.distanceLy - b.distanceLy || a.nebula.index - b.nebula.index;

export function visibilityFor(entry: NebulaEntry, membership: Membership, observer: EliteGalacticVector, quality: SkyQuality,
  reviewed: Readonly<Record<string, NebulaProfile>> = REVIEWED_NEBULAE): { visibility: Visibility; sightLine: boolean } {
  const profile = profileFor(entry, reviewed);
  const r = profile.extent.radiusLy;
  const d = membership.distanceLy ?? Math.hypot(observer.x - entry.position.x, observer.y - entry.position.y, observer.z - entry.position.z);
  const resolution = skyResolutionRad(quality);
  const optics = profile.optics;
  const sb = optics.surfaceBrightness, tau = optics.opticalDepth;
  const extentEvidence = isReviewedExtent(profile) ? 'reviewed' : 'prior';
  const common = { nebula: ref(entry), distanceLy: d, kind: optics.kind,
    extentConfidence: profile.extent.confidence, opticsConfidence: optics.confidence } as const;
  const skipped: VisibilityCase = { outcome: 'not-evaluated', angularRadiusDeg: d > 0 ? Math.atan2(r.nominal, d) * 180 / Math.PI : 90, extinctionMag: 0, contrastLevels: 0 };
  if (membership.state === 'planetary-host' || membership.state === 'inside') {
    const inside: VisibilityCase = { ...skipped, outcome: 'visible', angularRadiusDeg: 90 };
    return { sightLine: false, visibility: { ...common, state: 'visible', evidence: membership.evidence, reason: 'observer-inside',
      presentation: 'interior', weight: membership.weight, robust: true, nominal: inside, optimistic: inside, pessimistic: inside, backgroundLevels: 0 } };
  }
  if (membership.state === 'uncertain' && membership.distanceLy !== null && membership.distanceLy < r.max) {
    return { sightLine: false, visibility: { ...common, state: 'unknown', evidence: membership.evidence, reason: 'membership-uncertain',
      presentation: 'none', weight: 0, robust: false, nominal: skipped, optimistic: skipped, pessimistic: skipped, backgroundLevels: 0 } };
  }
  // Cheap geometric decision: even the largest (reviewed or prior) extent is unresolvable.
  if (Math.atan2(r.max, d) < resolution) {
    const tiny = (radius: number): VisibilityCase => ({ ...skipped, outcome: 'below-resolution', angularRadiusDeg: Math.atan2(radius, d) * 180 / Math.PI });
    return { sightLine: false, visibility: { ...common, ...conclude('below-resolution', extentEvidence), reason: 'below-resolution',
      presentation: 'none', weight: 0, robust: true, nominal: tiny(r.nominal), optimistic: tiny(r.max), pessimistic: tiny(r.min), backgroundLevels: 0 } };
  }
  const line = sightLine(observer, entry.position, Math.max(SKY_MODEL.marchStart, d - r.nominal));
  const floor = diffuseFloor(observer);
  const dark = tau !== undefined;
  // Detection is driven by brighter structure, not by a mean that includes a
  // faint halo: the nominal case uses the midpoint (in magnitudes) between the
  // bright-region estimate and the full-extent mean.
  const detectMag = sb ? 0.5 * (sb.min + sb.nominal) : undefined;
  const nominal = evaluateCase({ radius: r.nominal, brightnessMag: detectMag, opticalDepth: tau?.nominal, extinctionScale: 1 }, d, line, floor, resolution);
  const optimistic = evaluateCase({ radius: r.max, brightnessMag: sb?.min, opticalDepth: tau?.max, extinctionScale: EXTINCTION_RANGE.low }, d, line, floor, resolution);
  const pessimistic = evaluateCase({ radius: r.min, brightnessMag: sb?.max, opticalDepth: tau?.min, extinctionScale: EXTINCTION_RANGE.high }, d, line, floor, resolution);
  const robust = optimistic.outcome === pessimistic.outcome;
  // Resolution depends on size only; visible/obscured also on brightness.
  const evidence: 'reviewed' | 'prior' = nominal.outcome === 'below-resolution'
    ? extentEvidence
    : extentEvidence === 'prior' || isPriorOptics(profile) ? 'prior' : 'reviewed';
  let conclusion: VisibilityConclusion;
  let reason: VisibilityReason;
  if (evidence === 'prior' && !robust) { conclusion = { state: 'unknown', evidence }; reason = 'insufficient-data'; }
  else {
    conclusion = conclude(nominal.outcome, evidence);
    if (nominal.outcome === 'below-resolution') reason = 'below-resolution';
    else if (nominal.outcome === 'visible') reason = 'resolved-contrast';
    else if (dark) reason = displayLevels(line.behind + line.front, floor) < CONTRAST_VISIBLE_LEVELS ? 'no-background-light' : 'background-glare';
    else if (nominal.noDust >= CONTRAST_VISIBLE_LEVELS) reason = 'dust-extinction';
    else if (nominal.onBlack >= CONTRAST_VISIBLE_LEVELS) reason = 'background-glare';
    else reason = 'too-faint';
  }
  const theta = Math.atan2(r.nominal, d);
  const resolvedCase = conclusion.state !== 'unknown' && nominal.outcome !== 'below-resolution';
  const weight = resolvedCase
    ? smoothstep(resolution, 3 * resolution, theta) * smoothstep(CONTRAST_DETECT_LEVELS, CONTRAST_FULL_LEVELS, nominal.contrastLevels)
    : 0;
  const strip = (c: ReturnType<typeof evaluateCase>): VisibilityCase =>
    ({ outcome: c.outcome, angularRadiusDeg: c.angularRadiusDeg, extinctionMag: c.extinctionMag, contrastLevels: c.contrastLevels });
  const presentation = conclusion.state === 'visible' || conclusion.state === 'predicted-visible' ? 'exterior' : 'none';
  return { sightLine: true, visibility: { ...common, ...conclusion, reason, presentation, weight, robust,
    nominal: strip(nominal), optimistic: strip(optimistic), pessimistic: strip(pessimistic),
    backgroundLevels: displayLevels(line.front + line.behind, floor) } };
}

// ---------------------------------------------------------------------------
// Environment for one observer
// ---------------------------------------------------------------------------
export interface EnvironmentOptions {
  readonly quality?: SkyQuality;
  readonly reviewed?: Readonly<Record<string, NebulaProfile>>;
}

const quantize = (v: number, step: number) => Math.round(v / step);
const emptyMembershipCounts = (): Record<MembershipState, number> => ({ 'planetary-host': 0, inside: 0, outside: 0, 'predicted-outside': 0, uncertain: 0 });
const emptyVisibilityCounts = (): Record<VisibilityState, number> => ({
  visible: 0, obscured: 0, 'below-resolution': 0, 'predicted-visible': 0, 'predicted-obscured': 0, 'predicted-below-resolution': 0, unknown: 0
});
/** Membership is evaluated for every entry within this radius; unreviewed entries farther out are culled. */
export const MEMBERSHIP_CULL_RADIUS_LY = MAX_PRIOR_RADIUS_LY;

export function evaluateNebulaEnvironment(index: NebulaIndex, observer: NebulaObserver, options: EnvironmentOptions = {}): NebulaEnvironment {
  const quality = options.quality ?? 'enhanced';
  const reviewed = options.reviewed ?? REVIEWED_NEBULAE;
  const catalogue = index.catalogue;
  const rows = catalogue.entries.length;
  const known = observer.context?.status === 'known' ? observer.context.position : null;
  const memberships: Membership[] = [];
  const membershipCounts = emptyMembershipCounts();
  const visibilityCounts = emptyVisibilityCounts();
  const resolution = skyResolutionRad(quality);
  const planetaryReach = CLASS_PRIORS.planetary.extent.radiusLy.max / Math.tan(resolution);
  const base = { version: NEBULA_ENVIRONMENT_VERSION, catalogueVersion: catalogue.version, credit: catalogue.credit, quality };

  if (!known) {
    // Only exact System identity can RELATE to an unpositioned system, and
    // even then membership stays uncertain. Nothing else is evaluated.
    const exact = index.bySystem(observer.name);
    if (exact) memberships.push(membershipFor(exact, observer, reviewed));
    for (const m of memberships) membershipCounts[m.state]++;
    return { ...base, key: `nebula${NEBULA_ENVIRONMENT_VERSION}:${catalogue.version}:${quality}:unknown:${memberships.map(m => m.nebula.index).join(',')}`,
      observer: { name: observer.name, status: 'unknown', position: null }, memberships, membershipCounts,
      visibility: [], visibilityCounts, active: [], nearest: [],
      computation: { membership: { evaluated: memberships.length, culled: 0, notEvaluated: rows - memberships.length },
        visibility: { evaluated: 0, culled: 0, notEvaluated: rows }, membershipCullRadiusLy: MEMBERSHIP_CULL_RADIUS_LY,
        planetaryCullRadiusLy: planetaryReach, notEvaluatedReason: 'observer-position-unknown', sightLines: 0,
        resolutionDeg: resolution * 180 / Math.PI } };
  }

  // Membership: every entry within the largest prior radius, every reviewed
  // entry (few; their outside is verifiable at any distance) and an exact
  // System match anywhere (host/position conflicts). The rest is culled.
  const candidates = new Map(index.withinRadius(known, MEMBERSHIP_CULL_RADIUS_LY).map(h => [h.entry.index, h.entry]));
  for (const name of Object.keys(reviewed)) { const e = index.byId(name); if (e) candidates.set(e.index, e); }
  const exact = index.bySystem(observer.name) ?? index.bySystemFolded(observer.name);
  if (exact) candidates.set(exact.index, exact);
  const membershipById = new Map<number, Membership>();
  for (const entry of candidates.values()) {
    const m = membershipFor(entry, observer, reviewed);
    membershipById.set(entry.index, m);
    membershipCounts[m.state]++;
    if (m.state !== 'outside' && m.state !== 'predicted-outside') memberships.push(m);
  }
  memberships.sort(byMembership);

  // Visibility: all real + procgen (348, bounded), planetary entries close
  // enough that even the largest prior size could resolve, and any current
  // membership. Farther planetary entries are culled (computational).
  const visibilitySet = new Map<number, NebulaEntry>();
  for (const entry of catalogue.entries) if (entry.type !== 'planetary') visibilitySet.set(entry.index, entry);
  for (const hit of index.withinRadius(known, planetaryReach, { types: ['planetary'] })) visibilitySet.set(hit.entry.index, hit.entry);
  for (const m of memberships) { const e = index.byId(m.nebula.id); if (e) visibilitySet.set(e.index, e); }
  const results: Visibility[] = [];
  let sightLines = 0;
  for (const entry of visibilitySet.values()) {
    const membership = membershipById.get(entry.index) ?? membershipFor(entry, observer, reviewed);
    const { visibility, sightLine: traced } = visibilityFor(entry, membership, known, quality, reviewed);
    if (traced) sightLines++;
    results.push(visibility);
  }
  results.sort(byVisibility);
  for (const v of results) visibilityCounts[v.state]++;
  const active = results.filter(v => v.state === 'visible' && v.weight > 0).slice(0, NEBULA_LIMITS.active).map(v => v.nebula.id);
  const nearest = index.nearest(known, NEBULA_LIMITS.nearest).map(h => ({ nebula: ref(h.entry), distanceLy: h.distanceLy }));
  const keyParts = [
    ...memberships.map(m => `${m.nebula.index}:${m.state}:${quantize(m.weight, 0.05)}`),
    '|', ...results.filter(v => active.includes(v.nebula.id)).map(v => `${v.nebula.index}:${v.presentation}:${quantize(v.weight, 0.05)}`)
  ];
  const q = (v: number) => Math.round(v * 32);
  return {
    ...base,
    key: `nebula${NEBULA_ENVIRONMENT_VERSION}.${NEBULA_EXTENT_TABLE_VERSION}:${catalogue.version}:${quality}:${q(known.x)},${q(known.y)},${q(known.z)}:${keyParts.join(',')}`,
    observer: { name: observer.name, status: 'known', position: known },
    memberships, membershipCounts, visibility: results, visibilityCounts, active, nearest,
    computation: {
      membership: { evaluated: candidates.size, culled: rows - candidates.size, notEvaluated: 0 },
      visibility: { evaluated: results.length, culled: rows - visibilitySet.size, notEvaluated: 0 },
      membershipCullRadiusLy: MEMBERSHIP_CULL_RADIUS_LY, planetaryCullRadiusLy: planetaryReach, notEvaluatedReason: null,
      sightLines, resolutionDeg: resolution * 180 / Math.PI
    }
  };
}
