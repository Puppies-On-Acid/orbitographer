/**
 * M5 Package B (ORR-084): the BODY INSPECTOR's "MODEL & DATA NOTES" group.
 *
 * The full model and provenance text that used to sit above the rotating 3D
 * preview (stellar model disclosures, physical starlight, display assistance,
 * terrestrial surface, atmosphere and ring provenance). Collapsed by default
 * and keyboard/screen-reader accessible; the summary shows how many notes
 * report missing or unknown data so warnings are never hidden. The notes are
 * cheap and recomputed only when the App clock re-renders (about 2 Hz); the
 * text is rendered only while the group is open.
 */
import { useState } from 'react';
import type { BodyNode, BodyTree } from '../domain/types.ts';
import type { EnvironmentFit } from '../domain/youngStarEnvironment.ts';
import type { SurfaceViewMode } from '../rendering/materials.ts';
import { useBodyModelNotes } from '../rendering/bodyModelNotes.ts';

type Props = {
  body: BodyNode;
  tree: BodyTree;
  surfaceMode: SurfaceViewMode;
  simTime: number;
  orreryEnvironmentFit?: EnvironmentFit;
  /** Issue #88: labelled illustrative lighting allowed (false under Recorded Data Only). */
  estimatedLighting?: boolean;
};

export function BodyModelDetails({ body, tree, surfaceMode, simTime, orreryEnvironmentFit, estimatedLighting = true }: Props) {
  const [open, setOpen] = useState(false);
  const notes = useBodyModelNotes({ body, lightingTree: tree, systemAddress: tree.address, surfaceMode, simTime, orreryEnvironmentFit, estimatedLighting });
  if (notes.length === 0) return null;
  const warnings = notes.filter(n => n.warning).length;
  return <details className="inspector-group model-notes" data-model-notes open={open}
    onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary>MODEL & DATA NOTES
      <span className={'inspector-count' + (warnings ? ' model-notes-warning' : '')}
        title={warnings ? warnings + ' note(s) report missing, unknown or partial data' : undefined}>
        {warnings ? warnings + ' ⚠' : notes.length}</span>
    </summary>
    {open && <div className="model-notes-content">
      {notes.map(n => <section key={n.id} className={'model-note' + (n.warning ? ' warning' : '')} data-model-note={n.id}>
        <h4>{n.title}</h4>
        {!n.detail.startsWith(n.summary) && <p className="model-note-summary">{n.summary}</p>}
        {n.detail.split('\n').map((line, index) => <p key={index}>{line}</p>)}
      </section>)}
    </div>}
  </details>;
}
