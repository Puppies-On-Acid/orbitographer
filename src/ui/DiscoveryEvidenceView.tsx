import { memo } from 'react';
import { estimateEclipseCoverage, formatDiscoveryMeasurement } from '../domain/discoveryEvidence.ts';
import type { EclipseSample } from '../domain/discoveryEvidence.ts';
import { formatEliteUtc } from '../domain/eliteTime.ts';
import type { SystemHighlight } from '../domain/systemHighlights.ts';

export const DiscoveryEvidenceView = memo(function DiscoveryEvidenceView({ item, showPair = false, onSample }: {
  item: SystemHighlight;
  showPair?: boolean;
  onSample: (sample: EclipseSample) => void;
}) {
  const evidence = item.evidence;
  if (!evidence) return null;
  const name = (id: number) => item.names?.get(id) ?? 'Body ' + id;
  const eclipse = evidence.eclipse;
  return <div className="discovery-evidence">
    {showPair && evidence.pair && <p>Pair · {evidence.pair.map(name).join(' + ')}</p>}
    {evidence.participants?.map(({ bodyId, role }) => <p key={role + bodyId}>{role} · {name(bodyId)}</p>)}
    {evidence.note && <p>{evidence.note}</p>}
    {evidence.measurements && <dl>
      {evidence.measurements.map(({ label, value, unit, provenance }) => <div key={label}>
        <dt>{label}</dt>
        <dd><span>{formatDiscoveryMeasurement(value, unit)}</span><small>{provenance}</small></dd>
      </div>)}
    </dl>}
    {eclipse && <>
      <p><strong>Modeled sample</strong> · {formatEliteUtc(eclipse.utcMs)}</p>
      <p>Observer centre · {name(eclipse.observerId)}</p>
      <p>Resolved stellar sources · {eclipse.starIds.map(name).join(', ')}</p>
      <ul>
        {eclipse.overlaps.map(overlap => <li key={overlap.sourceId + '/' + overlap.occluderId}>
          {name(overlap.occluderId)} covers approximately {formatDiscoveryMeasurement(100 * estimateEclipseCoverage(overlap), '%')}
          {' of ' + name(overlap.sourceId) + '’s apparent disc.'}
        </li>)}
      </ul>
      <p>Coverage is estimated per occluder using circular angular discs. The same area can be covered by multiple occluders.
        This body-centre model does not establish visibility from the surface.
        The sampling interval was {formatDiscoveryMeasurement(eclipse.stepSeconds, 's')}. Other events may fall between samples.</p>
      <button type="button" className="contents-clear discovery-sample-button" onClick={() => onSample(eclipse)}>
        Go to sampled time
      </button>
    </>}
  </div>;
});
