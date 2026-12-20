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
import type { InspectorDisclosure } from './inspectorSectionStorage.ts';

type Props = {
  body: BodyNode;
  tree: BodyTree;
  surfaceMode: SurfaceViewMode;
  simTime: number;
  orreryEnvironmentFit?: EnvironmentFit;
  /** Labelled illustrative lighting allowed (false under Recorded Data Only). */
  estimatedLighting?: boolean;
  /** Remembered disclosure state; content renders only while open. */
  disclosure?: InspectorDisclosure;
};

export function BodyModelDetails({ body, tree, surfaceMode, simTime, orreryEnvironmentFit, estimatedLighting = true, disclosure }: Props) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = disclosure ? disclosure.open : localOpen;
  const notes = useBodyModelNotes({ body, lightingTree: tree, systemAddress: tree.address, surfaceMode, simTime, orreryEnvironmentFit, estimatedLighting });
  if (notes.length === 0) return null;
  const warnings = notes.filter(n => n.warning).length;
  return <details className="inspector-group model-notes" data-model-notes data-section-id={disclosure?.['data-section-id']} open={open}
    onToggle={event => disclosure ? disclosure.onToggle(event) : setLocalOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary>Model &amp; data notes
      <span className={'inspector-count' + (warnings ? ' model-notes-warning' : '')}
        title={warnings ? warnings + ' note(s) report missing, unknown or partial data' : undefined}>
        {warnings ? warnings + ' ⚠' : notes.length}</span>
    </summary>
    {open && <div className="model-notes-content">
      {notes.map(n => <section key={n.id} className={'model-note' + (n.warning ? ' warning' : '')} data-model-note={n.id}>
        <h4>{n.title}</h4>
        {n.lead === undefined && !n.detail.startsWith(n.summary) && <p className="model-note-summary">{n.summary}</p>}
        {(n.lead !== undefined ? n.lead : n.detail).split('\n').filter(line => line.trim()).map((line, index) => <p key={index}>{line}</p>)}
        {n.rows && <table className="model-rows" data-model-rows={n.id}><tbody>
          {n.rows.map(row => <tr key={row.label}>
            <th scope="row">{row.label}</th>
            <td>{row.value} <span className={'model-provenance ' + row.provenance}>{row.provenance}</span>
              <span className="model-why">{row.why}</span></td>
          </tr>)}
        </tbody></table>}
      </section>)}
    </div>}
  </details>;
}
