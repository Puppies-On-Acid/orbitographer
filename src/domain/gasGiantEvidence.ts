import { predictGreenGasGiant } from './greenGasGiant.ts';
import { normalizeEnvironment } from './environment.ts';
import { isGasClass } from './gasGiantPhysics.ts';
import type { GggPrediction } from './greenGasGiant.ts';
import type { BodyRecord, GasCatalogueMatch, GasObservation } from './types.ts';

/**
 * Issue #102: one Green Gas Giant (GGG) verdict per exact body, combining
 * independent evidence sources without letting any of them overwrite another:
 *
 *  1. the user's own local observation (editable, retractable; never a
 *     journal fact) — `confirmed` only when its identity still matches;
 *  2. the offline EDGGG confirmed catalogue (bundled data, used with the
 *     maintainer's permission), matched natively to this exact body by name
 *     and corroborated by recorded StarPos and class — `catalogued`;
 *  3. the deterministic appearance prediction (`greenGasGiant.ts`).
 *
 * The three stay distinct (verdicts, facets, notes). Contradictions are
 * surfaced as `conflict`, never silently resolved. Region-level Codex
 * discoveries are not exact-body evidence and are not ingested.
 */
export const GGG_EVIDENCE_VERSION = 'ggg-evidence-2';

/** Catalogue status (data is bundled; identities resolved against local journals). */
export const GGG_CATALOGUE_ENABLED = true;
export const GGG_CATALOGUE_ATTRIBUTION = 'Confirmed Green Gas Giant catalogue data: EDGGG (https://ed-ggg.github.io/edggg/)';
export const GGG_CATALOGUE_STATUS = 'Confirmed catalogue: EDGGG data bundled offline with the maintainer’s permission; identities are matched to your own scanned bodies by name, StarPos and class. ' + GGG_CATALOGUE_ATTRIBUTION + '.';

export type GggVerdict =
  | 'confirmed'          // your identity-consistent green observation
  | 'catalogued'         // identity-corroborated EDGGG catalogue entry
  | 'observed-not-green' // your identity-consistent "not green" observation
  | 'conflict'           // sources disagree or an identity does not match
  | 'predicted'          // deterministic model prediction (not confirmed)
  | 'candidate'          // nudge-dependent or precision-edge prediction
  | 'unpredictable'      // always-randomized: only a visit can tell
  | 'not-predicted'      // calculated non-match
  | 'unsupported'        // class not calculated (not a negative)
  | 'missing-data'       // inputs not recorded (not a negative)
  | 'not-a-giant';

export interface GggEvidence {
  version: typeof GGG_EVIDENCE_VERSION;
  verdict: GggVerdict;
  prediction: GggPrediction;
  observation: GasObservation | null;
  catalogue: GasCatalogueMatch | null;
  /** Drawn green (identity-consistent observation, corroborated catalogue entry or deterministic prediction). */
  renderGreen: boolean;
  /** Human-readable reasons, most important first. */
  notes: string[];
}

/** Same rule as Rust `giant_class` + `event == "Scan"`: an exact recorded giant class. */
export function isRecordedGiant(body: BodyRecord): boolean {
  return body.kind === 'Planet' && body.scan.event === 'Scan' && isGasClass(normalizeEnvironment(body.scan).planetClass);
}

export function gggEvidence(body: BodyRecord, observation: GasObservation | null = null,
  catalogue: GasCatalogueMatch | null = null): GggEvidence {
  const prediction = predictGreenGasGiant(body.scan);
  const giant = isRecordedGiant(body);
  const own = observation && observation.bodyId === body.id ? observation : null;
  const listed = catalogue && catalogue.bodyId === body.id ? catalogue : null;
  const catalogued = listed?.status === 'confirmed' ? listed : null;
  const notes: string[] = [];
  const predictedGreen = prediction.status === 'predicted';
  const ownValid = own && !own.identityConflict ? own : null;
  if (catalogued) notes.push('Listed as confirmed Green Gas Giant #' + catalogued.number + ' in the EDGGG catalogue (' + catalogued.page + '); '
    + catalogued.notes.join('; ') + '.');
  if (listed?.status === 'conflict') notes.push('An EDGGG catalogue entry (#' + listed.number + ') has this body’s name but does not match its record: '
    + listed.notes.join('; ') + '. It is not counted.');
  if (listed?.status === 'unverified') notes.push('EDGGG catalogue entry #' + listed.number + ' has this body’s name and class, but no StarPos is recorded for '
    + 'this system to corroborate it, so it is shown but not counted (' + listed.page + ').');
  let verdict: GggVerdict;
  if (own?.identityConflict) {
    verdict = 'conflict';
    notes.push('Your observation was recorded for "' + (own.bodyName ?? 'Body ' + own.bodyId) + '", which no longer matches this scanned body. It is kept but not counted.');
  } else if (!giant) verdict = 'not-a-giant';
  else if (ownValid?.observation === 'green') {
    verdict = 'confirmed';
    if (!catalogued && prediction.status === 'not-predicted' && prediction.nudge === 'none')
      notes.push('Your observation disagrees with the deterministic model, which predicts no green layer. Your observation is shown; the model may be incomplete for this body.');
  } else if (ownValid?.observation === 'notGreen') {
    verdict = predictedGreen || catalogued ? 'conflict' : 'observed-not-green';
    if (catalogued) notes.push('You recorded this body as not green, but the EDGGG catalogue lists it as green. Both are shown; neither overrides the other.');
    else if (predictedGreen) notes.push('You recorded this body as not green, but the deterministic model predicts green. Both are shown; neither overrides the journal.');
  } else if (catalogued) {
    verdict = 'catalogued';
    if (prediction.status === 'not-predicted' && prediction.nudge === 'none')
      notes.push('The deterministic model predicts no green layer for this catalogued giant; the model may be incomplete for this body.');
  } else if (listed?.status === 'conflict') verdict = 'conflict';
  else verdict = prediction.status === 'predicted' ? 'predicted'
    : prediction.status === 'nudge-dependent' || prediction.status === 'precision-edge' ? 'candidate'
    : prediction.status === 'unpredictable' ? 'unpredictable'
    : prediction.status === 'not-predicted' ? 'not-predicted'
    : prediction.status === 'missing-input' ? 'missing-data' : 'unsupported';
  if (giant) notes.push(prediction.reason);
  // A stale observation of a different body, or a non-matching catalogue entry,
  // is never counted for or against this body: its prediction still applies.
  const renderGreen = verdict === 'confirmed' || verdict === 'catalogued' || verdict === 'predicted'
    || (giant && verdict === 'conflict' && !ownValid && !catalogued && prediction.status === 'predicted');
  return { version: GGG_EVIDENCE_VERSION, verdict, prediction, observation: own, catalogue: listed, renderGreen, notes };
}

export const GGG_VERDICT_LABELS: Readonly<Record<GggVerdict, string>> = {
  confirmed: 'Green Gas Giant — confirmed by your observation',
  catalogued: 'Green Gas Giant — confirmed in the EDGGG catalogue',
  'observed-not-green': 'Observed by you as not green',
  conflict: 'Conflicting Green Gas Giant evidence',
  predicted: 'Green Gas Giant — predicted by the appearance model (unconfirmed)',
  candidate: 'Possible Green Gas Giant — uncertain candidate',
  unpredictable: 'Green colour cannot be predicted (hidden random adjustment)',
  'not-predicted': 'Not predicted to be green',
  unsupported: 'Green colour not calculated for this class',
  'missing-data': 'Green colour not calculated (missing journal data)',
  'not-a-giant': 'Not a giant'
};
