/**
 * Issue #102: the BODY INSPECTOR's Green Gas Giant evidence and the user's
 * own, local, editable and retractable observation of THIS exact body.
 *
 * Observations are stored in the local catalog (never written to journals,
 * never treated as recorded scan facts) and keyed by exact decimal
 * SystemAddress + BodyID. Predictions are labelled as a model of game
 * behaviour; uncertain candidates are never shown as confirmed.
 */
import { useState } from 'react';
import { gggEvidence, GGG_VERDICT_LABELS, isRecordedGiant } from '../domain/gasGiantEvidence.ts';
import type { BodyNode, BodyTree, GasObservation } from '../domain/types.ts';
import { editGasGiantObservation } from '../services/catalog.ts';
import type { InspectorDisclosure } from './inspectorSectionStorage.ts';

type Props = {
  body: BodyNode;
  tree: BodyTree;
  /** Desktop catalog systems only (synthetic demos cannot store observations). */
  editable: boolean;
  /** Called after a committed edit; the returned promise reloads the system. */
  onChanged: (observations: GasObservation[]) => Promise<void> | void;
  /** Issue #178 B: remembered disclosure state (default: closed, uncontrolled). */
  disclosure?: InspectorDisclosure;
};

export function GasObservationControl({ body, tree, editable, onChanged, disclosure }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const observation = tree.gasObservations?.find(item => item.bodyId === body.id) ?? null;
  // A conflicted observation stays visible (and retractable) even if this
  // body is no longer a recorded giant.
  if (!isRecordedGiant(body) && !observation) return null;
  const listed = tree.gasCatalogue?.find(item => item.bodyId === body.id) ?? null;
  const evidence = gggEvidence(body, observation, listed);
  // A conflicted observation belongs to a different body: never carry its note over.
  const conflicted = !!observation?.identityConflict;
  const note = draft ?? (conflicted ? '' : observation?.note ?? '');
  const save = (kind: GasObservation['observation'] | null) => {
    setBusy(true); setError(null);
    editGasGiantObservation(tree.address, body.id, kind, kind ? note.trim() || null : null).then(async items => {
      setDraft(null);
      try { await onChanged(items); }
      catch (cause) { setError('Saved, but the system could not be reloaded: ' + String(cause)); }
    }, cause => setError(String(cause))).finally(() => setBusy(false));
  };
  return <details className="inspector-group ggg-evidence span-full" data-ggg-verdict={evidence.verdict} {...disclosure}>
    <summary>Green Gas Giant<span className={'inspector-count' + (evidence.verdict === 'conflict' ? ' model-notes-warning' : '')}>
      {evidence.verdict === 'confirmed' ? 'Yours' : evidence.verdict === 'catalogued' ? 'Catalogued' : evidence.verdict === 'predicted' ? 'Predicted'
        : evidence.verdict === 'candidate' ? 'Uncertain' : evidence.verdict === 'conflict' ? 'Conflict'
        : evidence.verdict === 'observed-not-green' ? 'Not green' : '—'}</span></summary>
    <div className="ggg-evidence-content">
      <p className="ggg-verdict">{GGG_VERDICT_LABELS[evidence.verdict]}.</p>
      {evidence.notes.map((line, i) => <p key={i}>{line}</p>)}
      {observation && <p>Your observation: <strong>{observation.observation === 'green' ? 'green' : 'not green'}</strong>
        {' '}(updated {observation.updatedAt.slice(0, 10)}).{conflicted ? ' It was recorded for a body that no longer matches this scan and is not counted.' : ''}
        {conflicted && observation.note ? ' Its note: “' + observation.note + '”.' : ''}</p>}
      {editable ? <fieldset className="ggg-observation" disabled={busy}>
        <legend>Your local observation (not a journal fact)</legend>
        <label>Note (optional)
          <input type="text" maxLength={500} value={note} onChange={event => setDraft(event.target.value)}
            placeholder="e.g. green belts seen from orbit"/>
        </label>
        <div className="ggg-observation-actions">
          {isRecordedGiant(body) && <>
            <button type="button" onClick={() => save('green')}>{conflicted ? 'Replace with: green' : 'Record as green'}</button>
            <button type="button" onClick={() => save('notGreen')}>{conflicted ? 'Replace with: not green' : 'Record as not green'}</button>
          </>}
          {observation && <button type="button" onClick={() => save(null)}>Retract my observation</button>}
        </div>
      </fieldset> : <p className="contents-note">Observations can be recorded for systems in your journal catalog.</p>}
      {error && <p className="ggg-error" role="alert">{error}</p>}
      {listed && <p className="contents-note">{listed.attribution}.</p>}
    </div>
  </details>;
}
