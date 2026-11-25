/**
 * M5 Package B (ORR-078): plain-language presentation of a Phase C1 nebula
 * environment for the user-facing Nebulae panel.
 *
 * Pure text/grouping only. It never re-evaluates membership or visibility and
 * never upgrades a conclusion: `predicted-*` states stay predictions,
 * `unknown` stays unknown, and catalogue `real` / `procgen` / `planetary`
 * labels are shown exactly. Culling (computation) is reported as coverage,
 * never as a scientific "nothing there" result.
 */
import type {
  Evidence, Membership, MembershipReason, MembershipState, NebulaEnvironment, Visibility, VisibilityReason, VisibilityState
} from './nebulaEnvironment.ts';
import type { ExtentConfidence } from './nebulaExtents.ts';

export type CatalogueType = 'real' | 'procgen' | 'planetary';

/** Exact EDAstro `Type` value, with a short explanation. */
export function catalogueTypeLabel(type: CatalogueType): { label: string; title: string } {
  switch (type) {
    case 'real': return { label: 'real', title: 'Catalogue type "real": a known real astronomical object placed in Elite Dangerous.' };
    case 'procgen': return { label: 'procgen', title: 'Catalogue type "procgen": an Elite-generated (procedural) nebula. Its appearance here is illustrative.' };
    case 'planetary': return { label: 'planetary', title: 'Catalogue type "planetary": a planetary nebula around a catalogued host system.' };
  }
}

/** Evidence tiers shown to users. Established conclusions need identity or reviewed evidence. */
export type EvidenceTier = 'established' | 'predicted' | 'unknown';
export function evidenceTier(evidence: Evidence): EvidenceTier {
  return evidence === 'identity' || evidence === 'reviewed' ? 'established' : evidence === 'prior' ? 'predicted' : 'unknown';
}
export const EVIDENCE_TEXT: Readonly<Record<Evidence, { label: string; title: string }>> = Object.freeze({
  identity: { label: 'Catalogue identity', title: 'Established: the exact catalogue System name matches this system and its journal StarPos is within 0.5 ly of the catalogued point.' },
  reviewed: { label: 'Researched extent', title: 'Established: rests on a per-object researched size (and, for brightness, researched optics), not a generic class guess.' },
  prior: { label: 'Illustrative prior', title: 'Predicted: rests on an ILLUSTRATIVE size/brightness range for the nebula class. A model prediction, not a measurement.' },
  none: { label: 'No usable data', title: 'Nothing usable to decide this (for example, the system has no journal position).' }
});

export const MEMBERSHIP_STATE_TEXT: Readonly<Record<MembershipState, string>> = Object.freeze({
  'planetary-host': 'Host system',
  inside: 'Inside',
  outside: 'Outside',
  'predicted-outside': 'Predicted outside',
  uncertain: 'Uncertain'
});
export const MEMBERSHIP_REASON_TEXT: Readonly<Record<MembershipReason, string>> = Object.freeze({
  'exact-host-identity': 'The catalogue names this exact system as the host, and its journal position matches.',
  'host-position-mismatch': 'The catalogue host name matches, but the journal position is more than 0.5 ly from the catalogued point.',
  'host-name-position-unknown': 'The catalogue host name matches, but this system has no journal position to confirm it.',
  'host-name-case-mismatch': 'The catalogue host name matches only when letter case is ignored.',
  'position-matches-other-name': 'The position matches the catalogued host point, but the system name differs.',
  'within-reviewed-extent': 'Within the inner bound of a researched extent.',
  'outside-reviewed-extent': 'Beyond the outer bound of a researched extent.',
  'reviewed-extent-boundary': 'Between the inner and outer bounds of a researched extent.',
  'beyond-illustrative-prior': 'Beyond the largest plausible size for this class (illustrative prior).',
  'within-illustrative-prior': 'Within the plausible size range for this class; the actual size is not known.',
  'reference-system-position-unknown': 'This system has no journal position, so membership cannot be evaluated.'
});

export const VISIBILITY_STATE_TEXT: Readonly<Record<VisibilityState, string>> = Object.freeze({
  visible: 'Visible',
  obscured: 'Obscured',
  'below-resolution': 'Too small to resolve',
  'predicted-visible': 'Predicted visible',
  'predicted-obscured': 'Predicted obscured',
  'predicted-below-resolution': 'Predicted too small',
  unknown: 'Unknown'
});
export const VISIBILITY_REASON_TEXT: Readonly<Record<VisibilityReason, string>> = Object.freeze({
  'observer-inside': 'This system lies inside it.',
  'resolved-contrast': 'Large and bright enough to stand out against the sky.',
  'dust-extinction': 'Galactic dust along the line of sight dims it below visibility.',
  'background-glare': 'Too little contrast against the bright Milky Way behind it.',
  'too-faint': 'Too faint to stand out against the sky.',
  'no-background-light': 'A dark cloud with too little light behind it to show as a silhouette.',
  'below-resolution': 'Too small to resolve at the current sky quality.',
  'insufficient-data': 'Optimistic and pessimistic estimates disagree; its size or brightness is not known well enough.',
  'membership-uncertain': 'Membership is uncertain, so its appearance from here is not evaluated.'
});

export const EXTENT_CONFIDENCE_TEXT: Readonly<Record<ExtentConfidence, string>> = Object.freeze({
  sourced: 'sourced', inferred: 'inferred', illustrative: 'illustrative', unknown: 'unknown'
});

/** Column headings with units and explanations (shared by the tables). */
export const NEBULA_COLUMNS = Object.freeze({
  distance: { label: 'Distance (ly)', title: 'Straight-line distance in light years from this system’s journal StarPos to the catalogued reference point.' },
  extent: { label: 'Radius (ly)', title: 'Assumed physical radius range in light years, with its confidence (sourced, inferred or illustrative). EDAstro records no size.' },
  angular: { label: 'Size (°)', title: 'Apparent angular radius in degrees from here (nominal case).' },
  extinction: { label: 'Dust (mag)', title: 'V-band extinction in magnitudes from Galactic dust along this line of sight (Phase B sky model, nominal case).' },
  contrast: { label: 'Contrast', title: '8-bit display levels the nebula adds to (or, for dark clouds, removes from) the background: nominal [pessimistic–optimistic]. About 4 or more reads as visible.' }
});

export interface VisibilityGroup {
  readonly id: 'established' | 'predicted' | 'unknown';
  readonly title: string;
  readonly note: string;
  readonly rows: readonly Visibility[];
  /** Rows of this group not listed (beyond the display limit). */
  readonly hidden: number;
}

/** Rows shown per visibility group; the counts always cover every evaluated entry. */
export const VISIBILITY_ROWS_PER_GROUP = 12;

/**
 * Visible and obscured nebulae grouped by evidence. Too-small entries are
 * counted, not listed (they cannot be seen at this sky resolution anyway).
 */
export function visibilityGroups(env: NebulaEnvironment, limit = VISIBILITY_ROWS_PER_GROUP): VisibilityGroup[] {
  const listed = env.visibility.filter(v => v.state !== 'below-resolution' && v.state !== 'predicted-below-resolution');
  const pick = (id: VisibilityGroup['id']) => listed.filter(v => (v.state === 'unknown' ? 'unknown' : evidenceTier(v.evidence)) === id);
  const make = (id: VisibilityGroup['id'], title: string, note: string): VisibilityGroup => {
    const all = pick(id);
    return { id, title, note, rows: all.slice(0, limit), hidden: Math.max(0, all.length - limit) };
  };
  return [
    make('established', 'Established', 'Researched size and optics, or this system is inside it.'),
    make('predicted', 'Predicted', 'Model predictions from illustrative class ranges; not measured.'),
    make('unknown', 'Unknown', 'Not enough information to decide.')
  ].filter(group => group.rows.length > 0);
}

/** Entries too small to resolve here (established and predicted), for the count line. */
export function belowResolutionCount(env: NebulaEnvironment): { established: number; predicted: number } {
  return { established: env.visibilityCounts['below-resolution'], predicted: env.visibilityCounts['predicted-below-resolution'] };
}

/** Number of catalogue rows (evaluated + culled + not evaluated) behind the counts. */
export function catalogueRows(env: NebulaEnvironment): number {
  const m = env.computation.membership;
  return m.evaluated + m.culled + m.notEvaluated;
}

const count = (n: number) => n.toLocaleString('en-US');
/**
 * What was and was not evaluated. Culled entries carry NO conclusion, so the
 * lists are never "every nearby nebula".
 */
export function coverageText(env: NebulaEnvironment): string {
  const c = env.computation;
  const rows = catalogueRows(env);
  if (c.notEvaluatedReason === 'observer-position-unknown') {
    return `This system has no journal position, so only an exact catalogue host-name match can be checked (${count(c.membership.evaluated)} of ${count(rows)} entries). `
      + 'Membership stays uncertain and visibility is not evaluated; no position is inferred.';
  }
  return `Membership checked for ${count(c.membership.evaluated)} of ${count(rows)} catalogue entries and visibility for ${count(c.visibility.evaluated)}. `
    + `Unresearched entries farther than ${count(Math.round(c.membershipCullRadiusLy))} ly (membership) and planetary nebulae farther than `
    + `${count(Math.round(c.planetaryCullRadiusLy))} ly (visibility) are skipped for efficiency: skipped entries carry no conclusion, `
    + 'so these lists are not every nearby nebula. Distances are to catalogued reference points.';
}

/** One-line summary for the panel header. */
export function membershipSummary(env: NebulaEnvironment): string {
  const host = env.memberships.find(m => m.state === 'planetary-host');
  if (host) return 'Host system of ' + host.nebula.name;
  const inside = env.memberships.filter(m => m.state === 'inside');
  if (inside.length) return 'Inside ' + inside.map(m => m.nebula.name).join(', ');
  const uncertain = env.memberships.filter(m => m.state === 'uncertain').length;
  if (uncertain) return 'Membership uncertain for ' + uncertain + ' nebula' + (uncertain === 1 ? '' : 'e');
  return env.observer.status === 'known' ? 'Not inside any evaluated catalogued nebula' : 'Position unknown';
}

/** Short formatted values (no rounding into false precision). */
export function formatLy(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return value < 10 ? value.toFixed(2) : count(Math.round(value));
}
export function formatDegrees(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return value >= 10 ? value.toFixed(0) : value >= 0.1 ? value.toFixed(2) : value.toFixed(3);
}
export function formatExtent(m: Pick<Membership, 'extent'>): string {
  const r = m.extent.radiusLy;
  return (r.min === r.max ? String(r.min) : r.min + '–' + r.max) + ' · ' + EXTENT_CONFIDENCE_TEXT[m.extent.confidence];
}
export function formatContrast(v: Visibility): string {
  return v.nominal.contrastLevels.toFixed(1) + ' [' + v.pessimistic.contrastLevels.toFixed(1) + '–' + v.optimistic.contrastLevels.toFixed(1) + ']';
}
