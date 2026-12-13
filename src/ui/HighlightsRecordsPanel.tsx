import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { SystemSnapshot } from '../domain/types.ts';
import type { AvailableRecord } from '../domain/galacticRecords.ts';
import { describeRecordMetric, findRecordCategories, recordCategories, recordCategoryFamilies, RecordMetadataLoader } from '../domain/galacticRecords.ts';
import { DISCOVERY_GROUPS, systemHighlights } from '../domain/systemHighlights.ts';
import { listRecordMetrics, listRecordPlanetClasses } from '../services/catalog.ts';
import { RecordLeaderboard, type RecordSelection, type RecordTarget } from './RecordLeaderboard.tsx';
import { CloseIcon } from './icons.tsx';
import type { SystemDiscoveryView } from './useSystemDiscoveries.ts';
import type { EclipseSample } from '../domain/discoveryEvidence.ts';
import { DiscoveryEvidenceView } from './DiscoveryEvidenceView.tsx';

type WorldScope = 'all' | 'planet' | 'moon';
type Tab = 'system' | 'galaxy';
interface Props {
  open: boolean;
  desktop: boolean;
  system: SystemSnapshot;
  discovery: SystemDiscoveryView;
  catalogRevision: number;
  onClose: () => void;
  onNavigate: (systemAddress: string, bodyId: number | null) => void;
  onSample: (sample: EclipseSample) => void;
  /** UI-05: a record badge to show (metric and exact holder identity). */
  focus?: { metric: string; systemAddress: string; bodyId: number; nonce: number } | null;
}

/**
 * Highlights & Records. Issue #162: two tabs (this system's highlights; the
 * personal Galactic Records) so the complete leaderboard owns the panel's
 * height instead of competing with a second scroll region. The panel stays
 * mounted while hidden, so the tab, category, search, scope, class,
 * direction, group collapse and last-selected record survive a fly-to.
 */
export function HighlightsRecordsPanel({
  open, desktop, system, discovery, catalogRevision, onClose, onNavigate, onSample, focus = null
}: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [tab, setTab] = useState<Tab>('system');
  const [available, setAvailable] = useState<AvailableRecord[]>([]);
  const [planetClasses, setPlanetClasses] = useState<string[]>([]);
  const [metric, setMetric] = useState('');
  const [scope, setScope] = useState<WorldScope>('all');
  const [planetClass, setPlanetClass] = useState('');
  const [reverse, setReverse] = useState(false);
  const [search, setSearch] = useState('');
  const [categoryPicker, setCategoryPicker] = useState<'search' | 'families' | null>(null);
  const [expandedFamilies, setExpandedFamilies] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedGroups, setExpandedGroups] = useState({ Exploration: true, 'Interesting Quirks': true });
  const categoryHeading = useRef<HTMLHeadingElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const browseButton = useRef<HTMLButtonElement>(null);
  const [lastSelected, setLastSelected] = useState<RecordSelection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedRevision, setLoadedRevision] = useState<number | null>(null);
  const [metadataLoader] = useState(() => new RecordMetadataLoader());
  const [retry, setRetry] = useState(0);
  const [loadingCategories, setLoadingCategories] = useState(false);
  // UI-05: the badge being shown; cleared by any manual filter change.
  const [target, setTarget] = useState<(RecordTarget & { metric: string }) | null>(null);
  useLayoutEffect(() => {
    if (!focus) return;
    // Badges rank the whole population of their metric (planets and moons
    // together; stars separately) in the metric's default direction.
    setTab('galaxy');
    setMetric(focus.metric);
    setScope('all');
    setPlanetClass('');
    setReverse(false);
    setCategoryPicker(null);
    setTarget({ metric: focus.metric, systemAddress: focus.systemAddress, bodyId: focus.bodyId, nonce: focus.nonce });
  }, [focus?.nonce]);
  const highlights = useMemo(() => systemHighlights(system, discovery.items), [system, discovery.items]);
  const highlightGroups = useMemo(() => DISCOVERY_GROUPS.map(group => ({
    group, items: highlights.filter(item => item.group === group)
  })).filter(({ items }) => items.length > 0), [highlights]);
  const options = useMemo(() => recordCategories(available), [available]);
  const selectedMetric = metric || options[0]?.metric || '';
  const selectedInfo = describeRecordMetric(selectedMetric);
  const effectiveScope = selectedInfo?.system ? 'all'
    : selectedInfo?.world ? (selectedMetric === 'moon_count' || selectedInfo.pair ? 'all' : scope) : 'star';
  const effectiveClass = selectedInfo?.world && selectedMetric !== 'moon_count' && !selectedInfo.pair
    ? (planetClass || null) : null;
  const asc = selectedMetric === 'system_distance_sol' ? false
    : selectedInfo?.ascending ? !reverse : reverse;

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (tab === 'galaxy' && categoryPicker) {
        setCategoryPicker(null);
        window.requestAnimationFrame(() => categoryHeading.current?.focus());
      } else onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose, tab, categoryPicker]);
  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!open || !desktop || tab !== 'galaxy') return;
    if (loadedRevision === catalogRevision) return;
    let cancelled = false;
    setLoadingCategories(true);
    setError(null);
    void metadataLoader.request(catalogRevision, () => !cancelled, listRecordMetrics, listRecordPlanetClasses).then(result => {
      if (cancelled || !result) return;
      const categories = recordCategories(result.metrics);
      setAvailable(categories);
      setMetric(current => current || categories[0]?.metric || '');
      setPlanetClasses(result.classes);
      setLoadedRevision(catalogRevision);
      setLoadingCategories(false);
      setError(null);
    }).catch(cause => {
      if (!cancelled) {
        setLoadingCategories(false);
        setError('Could not read local records: ' + String(cause));
      }
    });
    return () => { cancelled = true; };
  }, [open, desktop, tab, catalogRevision, retry, loadedRevision, metadataLoader]);
  const searchedOptions = useMemo(() => findRecordCategories(options, search), [options, search]);
  const groupedOptions = useMemo(() => recordCategoryFamilies(options), [options]);
  const chooseMetric = (next: string) => {
    setTarget(null);
    if (next !== selectedMetric) {
      setMetric(next);
      setScope('all');
      setPlanetClass('');
      setReverse(false);
    }
    setCategoryPicker(null);
    window.requestAnimationFrame(() => categoryHeading.current?.focus());
  };
  const categoryChoice = (item: AvailableRecord) => <button type="button" key={item.metric}
    aria-pressed={selectedMetric === item.metric}
    className={'records-category-choice' + (selectedMetric === item.metric ? ' is-selected' : '')}
    onClick={() => chooseMetric(item.metric)}>
    {describeRecordMetric(item.metric)?.title}
    <span>{item.qualifyingBodies.toLocaleString()}</span>
  </button>;
  const tabButton = (id: Tab, label: string) => <button type="button" role="tab" id={'records-tab-' + id}
    aria-selected={tab === id} aria-controls={'records-tabpanel-' + id} tabIndex={tab === id ? 0 : -1}
    className={'records-tab' + (tab === id ? ' active' : '')} onClick={() => setTab(id)}
    onKeyDown={event => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const next: Tab = tab === 'system' ? 'galaxy' : 'system';
        setTab(next);
        document.getElementById('records-tab-' + next)?.focus();
      }
    }}>{label}</button>;

  return <div className="records-overlay" hidden={!open}>
    <button type="button" className="records-backdrop" onClick={onClose}
      aria-label="Close Highlights and Records panel" tabIndex={-1}/>
    <section className="records-panel" role="dialog" aria-label="Highlights and Records">
      <div className="records-header">
        <h2>Highlights &amp; Records</h2>
        <button type="button" className="tool-button records-close" ref={closeRef}
          aria-label="Close highlights and records" data-tooltip="Close (Esc)" onClick={onClose}><CloseIcon /></button>
      </div>
      <div className="records-tabs" role="tablist" aria-label="Highlights and Records">
        {tabButton('system', 'System Highlights')}
        {tabButton('galaxy', 'Galactic Records')}
      </div>
      <div className="records-body" id="records-tabpanel-system" role="tabpanel" aria-labelledby="records-tab-system" hidden={tab !== 'system'}>
        <p className="records-caption">Discoveries in {system.name}. Select a body to inspect it or a system discovery to fit the whole system.</p>
        {highlightGroups.map(({ group, items }) => {
          const sectionId = 'records-highlight-' + group.toLowerCase().replaceAll(' ', '-');
          return <div className="records-group" key={group}>
            <button type="button" className="records-group-toggle"
              aria-expanded={expandedGroups[group]} aria-controls={sectionId}
              onClick={() => setExpandedGroups(previous => ({
                ...previous, [group]: !previous[group]
              }))}>
              <span className="disclosure-caret" aria-hidden="true" data-open={expandedGroups[group]}></span>
              <span>{group}</span> <span className="records-group-count">{items.length}</span>
            </button>
            <div id={sectionId} hidden={!expandedGroups[group]}>
              {items.map(item => <div className="records-discovery" key={item.key}>
                <button type="button" className="records-entry"
                  onClick={() => onNavigate(system.address, item.bodyId)}
                  data-tooltip={item.bodyName ? 'Inspect ' + item.bodyName : 'Fit ' + system.name}>
                  <span><strong>{item.title}</strong><small>{item.bodyName ?? 'System-wide'}{' \u00b7 '}{item.detail}</small></span>
                </button>
                <DiscoveryEvidenceView item={item} onSample={onSample}/>
              </div>)}
            </div>
          </div>;
        })}
        {discovery.pending && <p className="records-empty" role="status">Checking discovery criteria...</p>}
        {discovery.error && <p className="records-error" role="status">{discovery.error}</p>}
        {!highlights.length && !discovery.pending && !discovery.error &&
          <p className="records-empty">No discoveries match the available journal evidence and current criteria.</p>}
      </div>
      <div className="records-body records-galaxy" id="records-tabpanel-galaxy" role="tabpanel" aria-labelledby="records-tab-galaxy" hidden={tab !== 'galaxy'}>
        <p className="records-caption">
          Rankings use qualifying measurements from your local journal catalog.
          Rescans update existing observations.
        </p>
        {!desktop && <p className="records-empty">Personal records require the desktop journal catalog.</p>}
        {desktop && !error && (loadingCategories || loadedRevision !== catalogRevision) &&
          <div className="records-empty">
            <span role="status">Loading record categories…</span>
            <progress aria-label="Loading record categories" />
          </div>}
        {desktop && !selectedMetric && !error && !loadingCategories && loadedRevision === catalogRevision &&
          <p className="records-empty">No qualified measurements have been indexed yet. Refresh your journals to populate records.</p>}
        {desktop && selectedMetric && <>
          <div className="records-controls">
            <div className="records-field">
              <label className="records-search-label" htmlFor="records-search">Find a Category</label>
              <input id="records-search" ref={searchField} className="records-search" value={search} type="search"
                onChange={event => {
                  const next = event.target.value;
                  setSearch(next);
                  setCategoryPicker(next.trim() ? 'search' : null);
                }}
                onFocus={() => { if (search.trim()) setCategoryPicker('search'); }}
                onClick={() => { if (search.trim()) setCategoryPicker('search'); }}
                placeholder="Pressure, moons, iron..." />
            </div>
            <button type="button" ref={browseButton} className="contents-clear records-browse-button"
              aria-expanded={categoryPicker === 'families'} aria-controls="record-category-picker"
              onClick={() => setCategoryPicker(categoryPicker === 'families' ? null : 'families')}>
              Browse Categories by Family
            </button>
          </div>
          <h3 className="records-selected-category" ref={categoryHeading} tabIndex={-1}>{selectedInfo?.title}</h3>
          {categoryPicker && <>
            <button type="button" className="text-button records-back-to-ranks" onClick={() => {
              setCategoryPicker(null);
              window.requestAnimationFrame(() => categoryHeading.current?.focus());
            }}>Show rankings</button>
            <div id="record-category-picker" className="records-category-browser" aria-label={
              categoryPicker === 'search' ? 'Matching categories' : 'Category families'}>
              {categoryPicker === 'search' ? <>
                <p className="records-caption" role="status">{searchedOptions.length
                  ? searchedOptions.length.toLocaleString() + ' matching categories'
                  : 'No categories match your search.'}</p>
                {searchedOptions.map(categoryChoice)}
              </> : groupedOptions.map(([group,items]) =>
                <details className="records-category-family" key={group} open={expandedFamilies.has(group)}
                  onToggle={event => {
                    const isOpen = event.currentTarget.open;
                    setExpandedFamilies(previous => {
                      if (previous.has(group) === isOpen) return previous;
                      const next = new Set(previous);
                      if (isOpen) next.add(group);
                      else next.delete(group);
                      return next;
                    });
                  }}>
                  <summary>{group} <span>({items.length})</span></summary>
                  <div className="records-category-choices">{items.map(categoryChoice)}</div>
                </details>)}
            </div>
          </>}
          <div className="records-rankings" hidden={categoryPicker !== null}>
          <div className="records-filters">
            {selectedInfo?.world && selectedMetric!=='moon_count' && !selectedInfo.pair && <>
              <fieldset className="records-scope segmented">
                <legend className="sr-only">Compare</legend>
                {([
                  ['all','All worlds'],['planet','Planets'],['moon','Moons']
                ] as const).map(([id,label])=>
                  <label key={id} className={scope===id ? 'checked' : ''}><input type="radio" name="records-world-scope" value={id}
                    checked={scope===id} onChange={()=>{ setTarget(null); setScope(id); }}/><span>{label}</span></label>)}
              </fieldset>
              <label className="sr-only" htmlFor="records-world-class">Journal world class</label>
              <select id="records-world-class" className="records-select records-class" value={planetClass}
                onChange={event=>{ setTarget(null); setPlanetClass(event.target.value); }} data-tooltip="Journal world class">
                <option value="">All recorded classes</option>
                {planetClasses.map(klass=><option key={klass} value={klass}>{klass}</option>)}
              </select>
            </>}
            {selectedMetric!=='moon_count' && selectedMetric!=='system_distance_sol' && <label className="records-direction">
              <input type="checkbox" checked={reverse} onChange={event=>{ setTarget(null); setReverse(event.target.checked); }}/>
              Reverse ranking
            </label>}
          </div>
          {selectedInfo && <p className="records-caption records-provenance">
            <span className={'provenance-tag ' + (selectedInfo.derived ? 'derived' : 'recorded')}>{selectedInfo.derived ? 'Derived' : 'Recorded'}</span>
            {selectedInfo.provenance ?? (selectedInfo.system
              ? (selectedMetric==='system_distance_sol'
                ? 'Distance calculated from validated journal StarPos; conflicted or missing positions excluded.'
                : 'Counts include only evidence in your local journal history; incomplete scans are lower bounds.')
              : selectedInfo.derived?'Derived from recorded measurements.':'Recorded journal measurements.')}
            {selectedMetric==='moon_count'?' Counts are a lower bound when journal coverage is incomplete.':''}
            {' Equal values share a rank (#1, #1, #3).'}
          </p>}
          {selectedMetric && <RecordLeaderboard enabled={open && tab === 'galaxy'} metric={selectedMetric} info={selectedInfo}
            scope={effectiveScope} planetClass={effectiveClass} ascending={asc} revision={catalogRevision}
            lastSelected={lastSelected}
            target={target && target.metric === selectedMetric ? target : null}
            onSelect={entry => {
              setLastSelected({ metric: selectedMetric, systemAddress: entry.systemAddress, bodyId: entry.bodyId });
              onNavigate(entry.systemAddress, entry.bodyId);
            }}/>}
          </div>
        </>}
        {error && <div role="alert" className="records-error">{error} <button type="button" className="text-button" onClick={() => { setError(null); setRetry(value => value + 1); }}>Try again</button></div>}
      </div>
    </section>
  </div>;
}
