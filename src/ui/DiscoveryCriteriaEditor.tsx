import { useLayoutEffect, useRef, useState } from 'react';
import { discoveryCriterion } from '../domain/discoveryCriteria.ts';
import {
  DEFAULT_DISCOVERY_OVERRIDES, DISCOVERY_THRESHOLDS, validDiscoveryThreshold, type DiscoveryOverrides
} from '../domain/discoveryPreferences.ts';

const SECTIONS = [
  ['physical', 'Physical characteristics'], ['orbits', 'Orbital characteristics'],
  ['rings', 'Rings'], ['landable', 'Landable destinations']
] as const;

export function DiscoveryCriteriaEditor({ values, onApply, onBack }: {
  values: DiscoveryOverrides;
  onApply: (next: DiscoveryOverrides) => void;
  onBack: () => void;
}) {
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(
    DISCOVERY_THRESHOLDS.map(row => [row.key, String(values[row.key] ?? row.defaultValue)])));
  const [error, setError] = useState('');
  const heading = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);
  const save = (next: DiscoveryOverrides) => {
    try {
      onApply(next);
      onBack();
    } catch {
      setError('Could not save discovery criteria. Your active criteria are unchanged.');
    }
  };
  return <form className="discovery-criteria-editor" onSubmit={event => {
    event.preventDefault();
    const values: Record<string, number> = {};
    for (const row of DISCOVERY_THRESHOLDS) {
      const entered = draft[row.key].trim();
      const value = Number(entered);
      if (!entered || !validDiscoveryThreshold(row.key, value)) {
        setError('Enter a value from ' + row.min + ' to ' + row.max + ' for ' + row.label.toLowerCase() + '.');
        return;
      }
      values[row.key] = value;
    }
    save(values);
  }}>
    <div className="contents-panel-head">
      <span className="contents-panel-title" ref={heading} tabIndex={-1}>Discovery criteria</span>
      <button type="button" className="contents-clear" onClick={onBack}>Back to filters</button>
    </div>
    <p className="contents-note">Applies to Contents, System Highlights and the Body Inspector. Required journal evidence still applies.</p>
    <div className="contents-panel-body discovery-criteria-fields">
      {SECTIONS.map(([id, label]) => <fieldset key={id}>
        <legend>{label}</legend>
        {DISCOVERY_THRESHOLDS.filter(row => discoveryCriterion(row.facet)?.section === id).map(row =>
          <label className="discovery-criteria-field" key={row.key}>
            <span>{row.label}{row.unit ? ' (' + row.unit + ')' : ''}</span>
            <input type="number" min={row.min} max={row.max} step="any" required
              aria-describedby={'discovery-bound-' + row.key} value={draft[row.key]}
              onChange={event => setDraft(previous => ({ ...previous, [row.key]: event.target.value }))}/>
            <small id={'discovery-bound-' + row.key}>{row.min}–{row.max} · Default {row.defaultValue}</small>
          </label>)}
      </fieldset>)}
    </div>
    {error && <p className="records-error" role="alert">{error}</p>}
    <div className="contents-panel-foot">
      <button type="button" className="contents-clear" onClick={() => save(DEFAULT_DISCOVERY_OVERRIDES)}>Restore defaults</button>
      <button type="submit" className="contents-show">Apply criteria</button>
    </div>
  </form>;
}
