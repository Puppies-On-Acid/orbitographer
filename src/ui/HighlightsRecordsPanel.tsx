import { useEffect, useMemo, useRef, useState } from 'react';
import type { SystemSnapshot } from '../domain/types.ts';
import type { AvailableRecord, RecordLeaderboard } from '../domain/galacticRecords.ts';
import { describeRecordMetric, formatRecordValue, recordCategoryOrder, recordRank } from '../domain/galacticRecords.ts';
import { systemHighlights } from '../domain/systemHighlights.ts';
import { getRecordLeaderboard, listRecordMetrics, listRecordPlanetClasses } from '../services/catalog.ts';

type WorldScope = 'all' | 'planet' | 'moon';
interface Props {
  open: boolean;
  desktop: boolean;
  system: SystemSnapshot;
  catalogRevision: number;
  onClose: () => void;
  onNavigate: (systemAddress: string, bodyId: number | null) => void;
}
export function HighlightsRecordsPanel({
  open, desktop, system, catalogRevision, onClose, onNavigate
}: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [available, setAvailable] = useState<AvailableRecord[]>([]);
  const [planetClasses, setPlanetClasses] = useState<string[]>([]);
  const [metric, setMetric] = useState('moon_count');
  const [scope, setScope] = useState<WorldScope>('all');
  const [planetClass, setPlanetClass] = useState('');
  const [reverse, setReverse] = useState(false);
  const [search, setSearch] = useState('');
  // This panel remains mounted while hidden, so comparisons survive a fly-to.
  const [expandedGroups, setExpandedGroups] = useState({ Records: true, Exploration: true });
  const [lastSelected, setLastSelected] = useState<{
    metric: string; systemAddress: string; bodyId: number | null;
  } | null>(null);
  const [results, setResults] = useState<RecordLeaderboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const highlights = useMemo(() => systemHighlights(system), [system]);
  const options = useMemo(() => available.filter(v => describeRecordMetric(v.metric))
    .sort(recordCategoryOrder), [available]);
  const selectedMetric = options.some(v => v.metric === metric)
    ? metric : (options[0]?.metric ?? '');
  const selectedInfo = describeRecordMetric(selectedMetric);
  const effectiveScope = selectedInfo?.system ? 'all'
    : selectedInfo?.world ? (selectedMetric === 'moon_count' ? 'all' : scope) : 'star';
  const effectiveClass = selectedInfo?.world && selectedMetric !== 'moon_count'
    ? (planetClass || null) : null;
  const asc = selectedMetric === 'system_distance_sol' ? false
    : selectedInfo?.ascending ? !reverse : reverse;

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);
  useEffect(() => {
    if (!open || !desktop) return;
    let cancelled = false;
    void Promise.all([listRecordMetrics(),listRecordPlanetClasses()]).then(([next,classes]) => {
      if (!cancelled) { setAvailable(next); setPlanetClasses(classes); setError(null); }
    }).catch(cause => {
      if (!cancelled) setError('Could not read local records: ' + String(cause));
    });
    return () => { cancelled = true; };
  }, [open, desktop, catalogRevision]);
  useEffect(() => {
    if (!open || !desktop || !selectedMetric) { setResults(null); return; }
    let cancelled = false;
    setLoading(true);
    void getRecordLeaderboard(selectedMetric,effectiveScope,effectiveClass,asc)
      .then(next => { if (!cancelled) { setResults(next); setError(null); } })
      .catch(cause => { if (!cancelled) { setResults(null); setError(String(cause)); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open,desktop,selectedMetric,effectiveScope,effectiveClass,asc,catalogRevision]);
  const groupMatches = (group: 'Records'|'Exploration') => highlights.filter(h=>h.group===group);
  const searchedOptions = options.filter(v =>
    (describeRecordMetric(v.metric)?.title??'').toLowerCase().includes(search.toLowerCase()) ||
    (describeRecordMetric(v.metric)?.group??'').toLowerCase().includes(search.toLowerCase()));
  const displayedOptions = searchedOptions.some(v=>v.metric===selectedMetric)
    ? searchedOptions : [...options.filter(v=>v.metric===selectedMetric),...searchedOptions];
  const groupedOptions = Object.entries(displayedOptions.reduce<Record<string, AvailableRecord[]>>(
    (groups, item) => {
      const group = describeRecordMetric(item.metric)?.group ?? 'Other';
      (groups[group] ??= []).push(item);
      return groups;
    }, {}
  )).sort(([a],[b]) => a.localeCompare(b));
  const chooseMetric = (next: string) => {
    setMetric(next);
    setScope('all');
    setPlanetClass('');
    setReverse(false);
  };

  // Hide rather than unmount: retain the selected category, search, world
  // scope, direction, filters, last-opened body and collapse preferences.
  return <div className="records-overlay" hidden={!open}>
    <button type="button" className="records-backdrop" onClick={onClose}
      aria-label="Close Highlights and Records panel"/>
    <section className="records-panel" role="dialog" aria-label="Highlights and Records">
      <div className="records-header">
        <div><div className="eyebrow">PERSONAL EXPLORATION</div><h2>Highlights &amp; Records</h2></div>
        <button type="button" className="records-close" ref={closeRef}
          aria-label="Close highlights and records" onClick={onClose}>×</button>
      </div>
      <div className="records-body">
        <section className="records-section" aria-labelledby="records-system">
          <h3 id="records-system">Current System Highlights</h3>
          <p className="records-caption">Recorded discoveries in {system.name}. Click a body to inspect and fly to it.</p>
          {(['Records','Exploration'] as const).map(group => {
            const items = groupMatches(group);
            if (items.length === 0) return null;
            const sectionId = 'records-highlight-' + group.toLowerCase();
            return <div className="records-group" key={group}>
              <button type="button" className="records-group-toggle"
                aria-expanded={expandedGroups[group]} aria-controls={sectionId}
                onClick={() => setExpandedGroups(previous => ({
                  ...previous, [group]: !previous[group]
                }))}>
                <span>{group} <span className="records-group-count">({items.length})</span></span>
                <span className="records-group-chevron" aria-hidden="true">
                  {expandedGroups[group] ? '▾' : '▸'}
                </span>
              </button>
              <div id={sectionId} hidden={!expandedGroups[group]}>
                {items.map(item=>
                  <button type="button" className="records-entry" key={item.key}
                    onClick={()=>onNavigate(system.address,item.bodyId)}
                    title={'Select and fly to '+item.detail}>
                    <span><strong>{item.title}</strong><small>{item.detail}</small></span>
                    <span aria-hidden="true">↗</span>
                  </button>)}
              </div>
            </div>;
          })}
          {highlights.length===0 &&
            <p className="records-empty">No comparable scanned highlights are recorded here yet. Missing data is not counted as absence.</p>}
        </section>

        <section className="records-section" aria-labelledby="records-galaxy">
          <h3 id="records-galaxy">My Galactic Records</h3>
          <p className="records-caption">
            Top five among your locally cached journal scans, not the entire galaxy.
            One record per body regardless of rescans. Derived values are labelled.
          </p>
          {!desktop && <p className="records-empty">Personal records require the desktop journal catalog.</p>}
          {desktop && options.length===0 && !error &&
            <p className="records-empty">No qualified measurements have been indexed yet. Refresh your journals to populate records.</p>}
          {desktop && options.length>0 && <>
            <label className="records-search-label" htmlFor="records-search">Find a record category</label>
            <input id="records-search" className="records-search" value={search}
              onChange={event=>setSearch(event.target.value)} placeholder="Pressure, rocky, moons, iron…"/>
            <label className="records-search-label" htmlFor="records-category">Category</label>
            <select id="records-category" className="records-select" value={selectedMetric}
              onChange={event=>chooseMetric(event.target.value)}>
              {groupedOptions.map(([group, items])=>
                <optgroup label={group} key={group}>
                  {items.map(item=><option key={item.metric} value={item.metric}>
                    {describeRecordMetric(item.metric)?.title} ({item.qualifyingBodies})
                  </option>)}
                </optgroup>)}
            </select>
            <details className="records-category-browser">
              <summary>Browse categories by family ({options.length} available)</summary>
              {groupedOptions.map(([group,items])=><details className="records-category-family" key={group}>
                <summary>{group} <span>({items.length})</span></summary>
                <div className="records-category-choices">
                  {items.map(item=><button type="button" key={item.metric}
                    aria-pressed={selectedMetric===item.metric}
                    className={'records-category-choice' + (selectedMetric===item.metric?' is-selected':'')}
                    onClick={()=>chooseMetric(item.metric)}>
                    {describeRecordMetric(item.metric)?.title}
                    <span>{item.qualifyingBodies.toLocaleString()}</span>
                  </button>)}
                </div>
              </details>)}
            </details>
            {selectedInfo?.world && selectedMetric!=='moon_count' && <>
              <fieldset className="records-scope">
                <legend>Compare</legend>
                {([
                  ['all','All worlds'],['planet','Planets'],['moon','Moons']
                ] as const).map(([id,label])=>
                  <label key={id}><input type="radio" name="records-world-scope" value={id}
                    checked={scope===id} onChange={()=>setScope(id)}/>{label}</label>)}
              </fieldset>
              <label className="records-search-label" htmlFor="records-world-class">Journal world class</label>
              <select id="records-world-class" className="records-select" value={planetClass}
                onChange={event=>setPlanetClass(event.target.value)}>
                <option value="">All recorded classes</option>
                {planetClasses.map(klass=><option key={klass} value={klass}>{klass}</option>)}
              </select>
            </>}
            {selectedMetric!=='moon_count' && selectedMetric!=='system_distance_sol' && <label className="records-direction">
              <input type="checkbox" checked={reverse} onChange={event=>setReverse(event.target.checked)}/>
              Reverse ranking (lowest / least)
            </label>}
            {selectedInfo && <p className="records-caption">
              {selectedInfo.system
                ? (selectedMetric==='system_distance_sol'
                  ? 'Distance calculated from validated journal StarPos; conflicted or missing positions excluded.'
                  : 'Counts include only evidence in your local journal history; incomplete scans are lower bounds.')
                : selectedInfo.derived?'Derived from recorded measurements.':'Recorded journal measurements.'}
              {selectedMetric==='moon_count'?' Counts are a lower bound when journal coverage is incomplete.':''}
              {' Equal values share a rank; only five entries are shown.'}
            </p>}
            {loading ? <p className="records-empty" role="status">Loading record rankings…</p> :
              results && <>
                <p className="records-caption">{results.qualifyingBodies.toLocaleString()} qualifying {selectedInfo?.system?'systems':selectedMetric==='moon_count'?'host bodies':'scanned bodies'}.</p>
                {results.entries.map((entry,i)=>{
                  const wasSelected = lastSelected?.metric === selectedMetric &&
                    lastSelected.systemAddress === entry.systemAddress &&
                    lastSelected.bodyId === entry.bodyId;
                  const rank = recordRank(results.entries,i);
                  return <button type="button"
                    className={'records-entry' + (wasSelected ? ' records-entry-last' : '')}
                    key={entry.systemAddress+':'+entry.bodyId}
                    onClick={()=>{
                      setLastSelected({
                        metric: selectedMetric,
                        systemAddress: entry.systemAddress,
                        bodyId: entry.bodyId
                      });
                      onNavigate(entry.systemAddress,entry.bodyId);
                    }}
                    title={entry.bodyId===null
                      ? 'Open and fit '+entry.systemName
                      : 'Go to '+entry.bodyName+' in '+entry.systemName}
                    aria-label={(wasSelected ? 'Last selected record: ' : 'Select record: ') +
                      (entry.bodyId===null ? entry.systemName : entry.bodyName+' in '+entry.systemName)}>
                    <span className="records-rank" title={rank.tied?'Shared rank':''}>
                      #{rank.rank}{rank.tied?'=':''}
                    </span>
                    <span><strong>{entry.bodyName||'Body '+entry.bodyId}</strong>
                      <small>{entry.systemName}{selectedMetric==='moon_count'&&!entry.bodyScanned?' · Host not scanned':''}
                        {entry.bodyId===null?' · Open system overview':''}
                        {wasSelected?' · Last selected':''}</small>
                    </span>
                    <span className="records-value">
                      {formatRecordValue(selectedMetric,entry.value)}
                    </span>
                  </button>;
                })}
                {results.entries.length===0 &&
                  <p className="records-empty">No recorded bodies match these filters.</p>}
              </>}
          </>}
          {error && <p role="alert" className="records-error">{error}</p>}
        </section>
      </div>
    </section>
  </div>;
}
