import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DEMO_SYSTEMS } from '../domain/demoGallery.ts';
import {
  appendSystemPage, bookmarkSystemScroll, nearCatalogPageEnd, readSystemCatalogPrefix
} from '../domain/systemCatalog.ts';
import {
  CONTENTS_SECTIONS, contentsQuery, contentsSummary, facetLabel
} from '../domain/catalogContents.ts';
import type { ContentsCriterion, ContentsMatchMode } from '../domain/catalogContents.ts';
import type { CommunityStoredSystem, SystemSearchPage, SystemSummary } from '../domain/types.ts';
import { discoveryCriterion, discoveryDetail } from '../domain/discoveryCriteria.ts';
import type { DiscoveryOverrides } from '../domain/discoveryPreferences.ts';
import { DiscoveryCriteriaEditor } from './DiscoveryCriteriaEditor.tsx';
import { searchSystems, storedCommunitySystems } from '../services/catalog.ts';

const PAGE_SIZE = 60;
const EMPTY_PAGE: SystemSearchPage = { items: [], total: 0, nextOffset: null };
const SECTION_HEADINGS = { stars: 'Stars', planets: 'Planets & moons', characteristics: 'Characteristics', discoveries: 'Discoveries' } as const;

type Props = {
  desktop: boolean;
  activeAddress: string;
  activeName: string;
  catalogRevision: number;
  onSelect: (address: string) => void;
  discoveryThresholds: DiscoveryOverrides;
  onDiscoveryThresholds: (next: DiscoveryOverrides) => void;
  /** Controls shown right after the contents filter (the ◇ Spansh search). */
  actions?: ReactNode;
};

/** "Col 285 Sector AB-C d1 A" in system "Col 285 Sector AB-C d1" -> "A". */
function bodyLabel(bodyName: string, systemName: string): string {
  return bodyName.startsWith(systemName + ' ') ? bodyName.slice(systemName.length + 1) : bodyName;
}
function matchText(item: SystemSummary): string | null {
  if (!item.matches?.length) return null;
  const shown = item.matches.map(match => discoveryCriterion(match.facet)?.scope === 'system'
    ? facetLabel(match.facet) + ' (system)'
    : bodyLabel(match.bodyName, item.name) + ': ' + facetLabel(match.facet));
  const more = (item.matchCount ?? shown.length) - shown.length;
  return shown.join(' · ') + (more > 0 ? ' · +' + more + ' more' : '');
}

/**
 * Searches the full SQLite catalog instead of mounting thousands of <option>s.
 * Selection is independent of the current search page. Closing the menu
 * retains its loaded pages, search, and scroll position until a new search.
 *
 * The compact Contents Filter restricts the same paged search (AND with the
 * name/address text) to systems whose RECORDED journal bodies match the
 * selected stellar/planetary classes or characteristics. Synthetic demo
 * systems are not journal data and are hidden while it is active.
 */
export function SystemPicker({
  desktop, activeAddress, activeName, catalogRevision, onSelect, discoveryThresholds, onDiscoveryThresholds, actions
}: Props) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<SystemSearchPage>(EMPTY_PAGE);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const [criteria, setCriteria] = useState<string[]>([]);
  // Stored Spansh systems matching the text (offline; empty while off).
  const [stored, setStored] = useState<CommunityStoredSystem[]>([]);
  const [matchMode, setMatchMode] = useState<ContentsMatchMode>('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const [editingCriteria, setEditingCriteria] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(['main-sequence', 'wolf-rayet', 'planet-classes', 'characteristics']));
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const filterPanelRef = useRef<HTMLDivElement>(null);
  const discoveryCriteriaButton = useRef<HTMLButtonElement>(null);
  const sequenceRef = useRef(0);
  const pagingRef = useRef(false);
  const savedScrollTopRef = useRef(0);
  const openRef = useRef(open);
  const pageRef = useRef(page);
  const searchKeyRef = useRef('');
  const loadedRevisionRef = useRef<number | null>(null);
  const search = query.trim();
  const contents = useMemo(() => contentsQuery(criteria, matchMode, discoveryThresholds),
    [criteria, matchMode, discoveryThresholds]);
  // Stable dependency for the search effect (the object identity changes).
  const contentsKey = contents ? JSON.stringify(contents) : '';
  const filtering = contents !== null;
  const summary = contentsSummary(criteria);
  const demos = filtering ? [] : DEMO_SYSTEMS.filter(demo =>
    (demo.name + ' synthetic test system').toLocaleLowerCase('en-US')
      .includes(search.toLocaleLowerCase('en-US')));

  const closePicker = () => {
    // The global outside-click handler also runs while this popup is hidden.
    // Do not overwrite the bookmark with a hidden container's scrollTop=0.
    if (!openRef.current) return;
    savedScrollTopRef.current = bookmarkSystemScroll(
      true, savedScrollTopRef.current, scrollRef.current?.scrollTop ?? null
    );
    openRef.current = false;
    setOpen(false);
  };

  const updateSearch = (value: string) => {
    setQuery(value);
    setFilterOpen(false);
    setOpen(true);
  };
  const toggleCriterion = (id: string) => {
    setCriteria(current => current.includes(id) ? current.filter(entry => entry !== id) : [...current, id]);
  };
  const clearContents = () => setCriteria([]);
  const closeCriteria = () => {
    setEditingCriteria(false);
    window.requestAnimationFrame(() => discoveryCriteriaButton.current?.focus());
  };
  const closeFilter = (refocus: boolean) => {
    setFilterOpen(false);
    if (refocus) filterButtonRef.current?.focus();
  };
  const showFilteredResults = () => {
    setFilterOpen(false);
    setOpen(true);
  };

  useLayoutEffect(() => {
    openRef.current = open;
    pageRef.current = page;
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = savedScrollTopRef.current;
    }
  }, [open, page]);

  useEffect(() => {
    const onOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        closePicker();
        setFilterOpen(false);
      }
    };
    document.addEventListener('pointerdown', onOutside);
    return () => document.removeEventListener('pointerdown', onOutside);
  }, []);

  useEffect(() => {
    // Keyboard users land inside the filter dialog when it opens.
    if (filterOpen) filterPanelRef.current?.querySelector<HTMLElement>('input:checked, button')?.focus();
    else setEditingCriteria(false);
  }, [filterOpen]);

  useLayoutEffect(() => {
    const sequence = ++sequenceRef.current;
    const isCurrent = () => sequence === sequenceRef.current;
    const searchKey = JSON.stringify([desktop, search, contentsKey]);
    const sameSearch = searchKey === searchKeyRef.current;
    searchKeyRef.current = searchKey;
    const { items, nextOffset } = pageRef.current;
    const loadedCount = sameSearch ? nextOffset ?? items.length : 0;
    if (!sameSearch) {
      setPage(EMPTY_PAGE);
      savedScrollTopRef.current = 0;
    }
    pagingRef.current = false;
    setLoadingMore(false);
    setLoading(desktop);
    setError('');
    if (!desktop) return;
    // A committed import refreshes the existing prefix even while closed.
    // Keep its rows and scroll bookmark until the replacement is ready.
    const timer = window.setTimeout(() => {
      void readSystemCatalogPrefix(loadedCount,
        offset => searchSystems(search, offset, PAGE_SIZE, contents), isCurrent
      ).then(result => {
        if (!result || !isCurrent()) return;
        loadedRevisionRef.current = catalogRevision;
        setPage(result);
      }).catch(cause => {
        if (isCurrent()) setError(String(cause));
      }).finally(() => {
        if (isCurrent()) setLoading(false);
      });
    }, !sameSearch && (search || contents) ? 160 : 0);
    return () => {
      window.clearTimeout(timer);
      sequenceRef.current++;
    };
    // contentsKey captures every change to `contents`.
  }, [desktop, search, contentsKey, catalogRevision, retryKey]);

  useEffect(() => {
    if (!desktop || !search || filtering) { setStored([]); return; }
    let live = true;
    const timer = window.setTimeout(() => {
      storedCommunitySystems(search).then(found => { if (live) setStored(found); }, () => { if (live) setStored([]); });
    }, 160);
    return () => { live = false; window.clearTimeout(timer); };
  }, [desktop, search, filtering, catalogRevision]);

  const canPage = !loading && loadedRevisionRef.current === catalogRevision;
  const loadMore = async () => {
    const offset = page.nextOffset;
    if (!desktop || offset === null || !canPage || pagingRef.current) return;
    const sequence = sequenceRef.current;
    pagingRef.current = true;
    setLoadingMore(true);
    try {
      const next = await searchSystems(search, offset, PAGE_SIZE, contents);
      if (sequence !== sequenceRef.current) return;
      setPage(previous => {
        if (previous.nextOffset !== offset) return previous;
        // Preserve scroll position and exact IDs if the catalog changes.
        return appendSystemPage(previous, next);
      });
      setError('');
    } catch (cause) {
      if (sequence === sequenceRef.current) setError(String(cause));
    } finally {
      if (sequence === sequenceRef.current) {
        pagingRef.current = false;
        setLoadingMore(false);
      }
    }
  };

  const selectSystem = (address: string) => {
    // Keep the current query, filter and all fetched pages for the next opening.
    closePicker();
    onSelect(address);
  };

  const focusFirstResult = () => {
    setFilterOpen(false);
    setOpen(true);
    window.requestAnimationFrame(() => {
      scrollRef.current?.querySelector<HTMLButtonElement>('[role="option"]')?.focus();
    });
  };

  const chip = (criterion: ContentsCriterion, any = false) => {
    const pressed = criteria.includes(criterion.id);
    const discovery = discoveryCriterion(criterion.id);
    return <button key={criterion.id} type="button" aria-pressed={pressed}
      title={discovery ? discoveryDetail(discovery, discoveryThresholds) : criterion.title}
      className={'contents-chip' + (pressed ? ' active' : '') + (any ? ' any' : '')}
      onClick={() => toggleCriterion(criterion.id)}>{criterion.label}</button>;
  };
  const sameBody = matchMode === 'sameBody';
  const modeWord = matchMode === 'any' ? 'any' : 'all';
  const firstPageLoading = loading && page.items.length === 0;

  return <div className="system-picker" ref={rootRef}>
    {/* The picker lives in the masthead. The ACTIVE system is a
        separate control from the search text, so typing never looks like a
        system change; the popup lists results under both. */}
    <button id="systemPickerButton" className="system-picker-button" type="button"
      aria-haspopup="listbox" aria-controls="systemResults" aria-expanded={open}
      aria-label={'Active system: ' + activeName + '. Browse visited systems'}
      data-tooltip={'Active system: ' + activeName + ' · browse visited systems'}
      onClick={() => {
        setFilterOpen(false);
        if (open) closePicker(); else setOpen(true);
      }}>
      <span className="system-picker-kicker" aria-hidden="true">System</span>
      <span className="system-picker-name">{activeName}</span>
      <svg className="system-picker-caret" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
    <div className="system-search-row">
      <label className="sr-only" htmlFor="systemSearch">Search visited systems</label>
      <svg className="system-search-icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="m10.5 10.5 3.2 3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      <input id="systemSearch" className="system-search-input" type="search"
        placeholder="Search systems or IDs…" value={query}
        role="combobox" aria-autocomplete="list" aria-controls="systemResults"
        aria-expanded={open} aria-label="Search visited systems"
        autoComplete="off" spellCheck={false}
        onFocus={() => { setFilterOpen(false); setOpen(true); }}
        onChange={event => updateSearch(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); closePicker(); }
          if (event.key === 'ArrowDown') { event.preventDefault(); focusFirstResult(); }
          if (event.key === 'Enter' && search && page.items.length === 1 && demos.length === 0) {
            event.preventDefault(); selectSystem(page.items[0].address);
          }
        }}/>
      <button ref={filterButtonRef} type="button"
        className={'contents-filter-button' + (criteria.length ? ' active' : '')}
        aria-haspopup="dialog" aria-expanded={filterOpen} aria-controls="contentsFilterPanel"
        aria-label={criteria.length
          ? 'Contents filter, ' + criteria.length + ' active' : 'Filter systems by recorded contents'}
        data-tooltip={criteria.length
          ? 'Contents filter: ' + (sameBody ? 'same body has ' : 'has ' + modeWord + ' of ') + summary
          : 'Filter systems by what your imported journals recorded (star classes, planet classes, characteristics)'}
        onClick={() => {
          closePicker();
          setFilterOpen(current => !current);
        }}>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 3h12l-4.6 5.4V13l-2.8 1.2V8.4z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
        {criteria.length > 0 && <span className="contents-filter-badge">{criteria.length}</span>}
      </button>
    </div>
    {actions}
    {filterOpen && <div id="contentsFilterPanel" ref={filterPanelRef} className="contents-panel"
      role="dialog" aria-label={editingCriteria ? 'Discovery criteria' : 'Contents filter'}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        if (editingCriteria) closeCriteria();
        else closeFilter(true);
      }}>
      {editingCriteria ? <DiscoveryCriteriaEditor values={discoveryThresholds} onApply={onDiscoveryThresholds}
        onBack={closeCriteria}/> : <>
      <div className="contents-panel-head">
        <span className="contents-panel-title">Contents filter</span>
        <div className="contents-mode" role="radiogroup" aria-label="Combine selected contents">
          {([{ mode: 'all', title: 'A system must contain every selected type', label: 'Match all' },
            { mode: 'any', title: 'A system may contain any selected type', label: 'Match any' },
            { mode: 'sameBody', title: 'One body must match every selected type', label: 'Same body' }] as const)
            .map(({ mode, title, label }) => <label key={mode}
            className={'contents-mode-option' + (matchMode === mode ? ' checked' : '')}
            title={title}>
            <input type="radio" name="contentsMatchMode" value={mode} checked={matchMode === mode}
              onChange={() => setMatchMode(mode)} />
            <span>{label}</span>
          </label>)}
        </div>
      </div>
      <p className="contents-note">Matches recorded journal scans and derived discovery criteria.
        Unscanned bodies are unknown, so other systems may still contain them.</p>
      {sameBody && criteria.some(id => discoveryCriterion(id)?.scope === 'system') &&
        <p className="contents-note" role="status">Choose Match all or Match any to include a system-wide discovery.</p>}
      <div className="discovery-criteria-toolbar">
        <button type="button" className="contents-clear" ref={discoveryCriteriaButton} onClick={() => setEditingCriteria(true)}>
          Discovery criteria{Object.keys(discoveryThresholds).length > 0 ? ' · Custom' : ''}
        </button>
      </div>
      <div className="contents-panel-body">
        {(['stars', 'planets', 'characteristics', 'discoveries'] as const).map(kind => <div key={kind} className="contents-kind">
          <div className="contents-kind-heading">{SECTION_HEADINGS[kind]}</div>
          {CONTENTS_SECTIONS.filter(section => section.kind === kind).map(section => {
            const ids = [...(section.any ? [section.any.id] : []), ...section.criteria.map(entry => entry.id)];
            const active = ids.filter(id => criteria.includes(id)).length;
            const isOpen = expanded.has(section.id) || active > 0;
            const single = CONTENTS_SECTIONS.filter(entry => entry.kind === kind).length === 1;
            return <div key={section.id} className="contents-section">
              {!single && <button type="button" className="contents-section-toggle" aria-expanded={isOpen}
                aria-controls={'contents-' + section.id}
                onClick={() => setExpanded(current => {
                  const next = new Set(current);
                  if (isOpen) next.delete(section.id); else next.add(section.id);
                  return next;
                })}>
                <span className="disclosure-caret" aria-hidden="true" data-open={isOpen}></span>
                <span>{section.label}</span>
                {active > 0 && <span className="contents-section-count">{active}</span>}
              </button>}
              {(isOpen || single) && <div id={'contents-' + section.id} className={'contents-chips' + (single ? ' flat' : '')}>
                {section.any && chip(section.any, true)}
                {section.criteria.map(entry => chip(entry))}
              </div>}
            </div>;
          })}
        </div>)}
      </div>
      <div className="contents-panel-foot">
        <button type="button" className="contents-clear" disabled={!criteria.length} onClick={clearContents}>Clear all</button>
        <button type="button" className="contents-show" onClick={showFilteredResults}>
          {!filtering ? 'Done' : loading ? 'Searching…' : 'Show ' + page.total.toLocaleString() +
            (page.total === 1 ? ' system' : ' systems')}
        </button>
      </div>
      </>}
    </div>}
    {/* Keep the popup mounted so browser scroll and loaded results survive closing. */}
    <div className="system-popup" hidden={!open}>
      {criteria.length > 0 && <div className="contents-active" title={'Systems containing ' + modeWord + ' of: ' + summary}>
        <span className="contents-active-text">
          <span className="contents-active-mode">{sameBody ? 'Same body' : criteria.length === 1 ? 'Has' : matchMode === 'all' ? 'Has all' : 'Has any'}</span> {summary}
        </span>
        <button type="button" onClick={clearContents} aria-label="Clear contents filter">Clear</button>
      </div>}
      <div className="system-popup-summary">
        {firstPageLoading ? 'Searching systems…' :
          filtering || search ? page.total.toLocaleString() + (page.total === 1 ? ' matching system' : ' matching systems') :
            page.total.toLocaleString() + ' visited systems'}
        <span className="system-popup-actions">
          {filtering && <button type="button" onClick={clearContents}>Clear filter</button>}
          {search && <button type="button" onClick={() => updateSearch('')}>Clear</button>}
        </span>
      </div>
      <div id="systemResults" className="system-results" role="listbox"
        aria-label="Available star systems" ref={scrollRef}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); closePicker(); }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')];
            const index = options.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === 'ArrowDown' ? index + 1 : index - 1;
            options[Math.max(0, Math.min(options.length - 1, next))]?.focus();
          }
        }}
        onScroll={event => {
          if (!open) return; // Hiding the popup must not erase the saved position.
          const element = event.currentTarget;
          savedScrollTopRef.current = element.scrollTop;
          if (nearCatalogPageEnd(element.scrollTop, element.clientHeight,
            element.scrollHeight, page.nextOffset !== null)) void loadMore();
        }}>
        {/* Data-system-address (exact decimal SystemAddress) lets QA drivers pick a system by address. */}
        {demos.map(demo => <button key={demo.address} type="button" role="option"
          aria-selected={activeAddress === demo.address} data-system-address={demo.address}
          className={'system-result' + (activeAddress === demo.address ? ' active' : '')}
          onClick={() => selectSystem(demo.address)}>
          <span>{demo.name.replace(' · DEMO', '')} — Demo{activeAddress === demo.address && <em className="system-result-viewing"> · Viewing</em>}</span>
          <small>Synthetic · {demo.bodies.length} test bodies · not journal data</small>
        </button>)}
        {page.items.map(item => {
          const matched = matchText(item);
          return <button type="button" key={item.address} role="option"
            aria-selected={activeAddress === item.address} data-system-address={item.address}
            className={'system-result' + (activeAddress === item.address ? ' active' : '')}
            onClick={() => selectSystem(item.address)} title={item.name}>
            <span>{item.name}{activeAddress === item.address && <em className="system-result-viewing"> · Viewing</em>}</span>
            <small>{item.bodyCount.toLocaleString()} scanned bodies</small>
            {matched && <small className="system-result-matches" title={matched}>{matched}</small>}
          </button>;
        })}
        {stored.length > 0 && <div className="system-results-heading" role="presentation" data-community-stored>
          <span aria-hidden="true">◇</span> Stored from Spansh · not in your journals</div>}
        {stored.map(entry => <button type="button" key={'spansh-' + entry.address} role="option"
          aria-selected={activeAddress === entry.address} data-community-address={entry.address} data-system-address={entry.address}
          className={'system-result community' + (activeAddress === entry.address ? ' active' : '')}
          onClick={() => selectSystem(entry.address)} title={entry.name}>
          <span><span aria-hidden="true">◇ </span>{entry.name}{activeAddress === entry.address && <em className="system-result-viewing"> · Viewing</em>}</span>
          <small>Spansh community data · not visited</small>
        </button>)}
        {!loading && !error && demos.length === 0 && page.total === 0 && stored.length === 0 &&
          <div className="system-results-message">{filtering
            ? 'No imported system ' + (search ? 'matching this text ' : '') + 'records ' +
              (criteria.length === 1 ? '' : modeWord + ' of: ') + summary +
              '. Only scanned bodies are indexed; unscanned bodies are unknown.'
            : 'No matching visited systems.'}</div>}
        {firstPageLoading && <div className="system-results-message">Loading…</div>}
        {error && <div className="system-results-message error">
          Search failed. <button type="button" onClick={() => setRetryKey(key => key + 1)}>Retry</button>
        </div>}
        {page.nextOffset !== null && <button type="button" className="system-load-more"
          disabled={!canPage || loadingMore} onClick={() => void loadMore()}>
          {loadingMore ? 'Loading more…' : 'Load more systems'}
        </button>}
      </div>
      <div className="system-popup-footer">
        {page.items.length.toLocaleString()} of {page.total.toLocaleString()} {filtering || search ? 'matching' : 'visited'} systems loaded
      </div>
    </div>
  </div>;
}
