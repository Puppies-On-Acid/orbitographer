import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DEMO_SYSTEMS } from '../domain/demoGallery.ts';
import {
  appendSystemPage, bookmarkSystemScroll, nearCatalogPageEnd, shouldRefreshCatalogSnapshot
} from '../domain/systemCatalog.ts';
import {
  CONTENTS_SECTIONS, contentsQuery, contentsSummary, facetLabel
} from '../domain/catalogContents.ts';
import type { ContentsCriterion, ContentsMatchMode } from '../domain/catalogContents.ts';
import type { SystemSearchPage, SystemSummary } from '../domain/types.ts';
import { searchSystems } from '../services/catalog.ts';

const PAGE_SIZE = 60;
const EMPTY_PAGE: SystemSearchPage = { items: [], total: 0, nextOffset: null };
const SECTION_HEADINGS = { stars: 'STARS', planets: 'PLANETS & MOONS', characteristics: 'CHARACTERISTICS' } as const;

type Props = {
  desktop: boolean;
  activeAddress: string;
  activeName: string;
  catalogRevision: number;
  onSelect: (address: string) => void;
};

/** "Col 285 Sector AB-C d1 A" in system "Col 285 Sector AB-C d1" -> "A". */
function bodyLabel(bodyName: string, systemName: string): string {
  return bodyName.startsWith(systemName + ' ') ? bodyName.slice(systemName.length + 1) : bodyName;
}
function matchText(item: SystemSummary): string | null {
  if (!item.matches?.length) return null;
  const shown = item.matches.map(match => bodyLabel(match.bodyName, item.name) + ': ' + facetLabel(match.facet));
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
export function SystemPicker({ desktop, activeAddress, activeName, catalogRevision, onSelect }: Props) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<SystemSearchPage>(EMPTY_PAGE);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const [dataRevision, setDataRevision] = useState(catalogRevision);
  const [criteria, setCriteria] = useState<string[]>([]);
  const [matchMode, setMatchMode] = useState<ContentsMatchMode>('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(['main-sequence', 'wolf-rayet', 'planet-classes', 'characteristics']));
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const filterPanelRef = useRef<HTMLDivElement>(null);
  const sequenceRef = useRef(0);
  const pagingRef = useRef(false);
  const savedScrollTopRef = useRef(0);
  const preserveBrowsingRef = useRef(false);
  const openRef = useRef(open);
  const search = query.trim();
  const contents = useMemo(() => contentsQuery(criteria, matchMode), [criteria, matchMode]);
  // Stable dependency for the search effect (the object identity changes).
  const contentsKey = contents ? JSON.stringify(contents) : '';
  const filtering = contents !== null;
  const summary = contentsSummary(criteria);
  const demos = filtering ? [] : DEMO_SYSTEMS.filter(demo =>
    (demo.name + ' synthetic test system').toLocaleLowerCase('en-US')
      .includes(search.toLocaleLowerCase('en-US')));

  // An open/deeply browsed list is a snapshot. Live journal refreshes must not
  // jump back to the top after someone selects a system from an older page.
  // Consequence: once the picker has been opened and closed (closePicker
  // preserves browsing), live refreshes no longer update the list, totals or
  // body counts until a new query/filter restarts the results.
  useEffect(() => {
    if (shouldRefreshCatalogSnapshot(open, preserveBrowsingRef.current)) {
      setDataRevision(catalogRevision);
    }
  }, [catalogRevision, open]);

  const closePicker = () => {
    // The global outside-click handler also runs while this popup is hidden.
    // Do not overwrite the bookmark with a hidden container's scrollTop=0.
    if (!openRef.current) return;
    savedScrollTopRef.current = bookmarkSystemScroll(
      true, savedScrollTopRef.current, scrollRef.current?.scrollTop ?? null
    );
    openRef.current = false;
    preserveBrowsingRef.current = true;
    setOpen(false);
  };

  /** A new query or contents filter intentionally starts at the top. */
  const restartResults = () => {
    preserveBrowsingRef.current = false;
    savedScrollTopRef.current = 0;
  };
  const updateSearch = (value: string) => {
    restartResults();
    setQuery(value);
    setFilterOpen(false);
    setOpen(true);
  };
  const toggleCriterion = (id: string) => {
    restartResults();
    setCriteria(current => current.includes(id) ? current.filter(entry => entry !== id) : [...current, id]);
  };
  const changeMode = (mode: ContentsMatchMode) => {
    restartResults();
    setMatchMode(mode);
  };
  const clearContents = () => {
    restartResults();
    setCriteria([]);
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
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = savedScrollTopRef.current;
    }
  }, [open]);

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
  }, [filterOpen]);

  useEffect(() => {
    const sequence = ++sequenceRef.current;
    pagingRef.current = false;
    setLoadingMore(false);
    setPage(EMPTY_PAGE);
    savedScrollTopRef.current = 0;
    setLoading(desktop);
    setError('');
    if (!desktop) return;
    // Debounce typing/filter changes, and discard superseded responses.
    const timer = window.setTimeout(() => {
      void searchSystems(search, 0, PAGE_SIZE, contents).then(result => {
        if (sequence !== sequenceRef.current) return;
        setPage(result);
        if (scrollRef.current) scrollRef.current.scrollTop = 0;
      }).catch(cause => {
        if (sequence === sequenceRef.current) setError(String(cause));
      }).finally(() => {
        if (sequence === sequenceRef.current) setLoading(false);
      });
    }, search || contents ? 160 : 0);
    return () => {
      window.clearTimeout(timer);
      sequenceRef.current++;
    };
    // contentsKey captures every change to `contents`.
  }, [desktop, search, contentsKey, dataRevision, retryKey]);

  const loadMore = async () => {
    const offset = page.nextOffset;
    if (!desktop || offset === null || loading || pagingRef.current) return;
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
    preserveBrowsingRef.current = true;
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
    return <button key={criterion.id} type="button" aria-pressed={pressed} title={criterion.title}
      className={'contents-chip' + (pressed ? ' active' : '') + (any ? ' any' : '')}
      onClick={() => toggleCriterion(criterion.id)}>{criterion.label}</button>;
  };
  const modeWord = matchMode === 'all' ? 'all' : 'any';

  return <div className="system-picker" ref={rootRef}>
    <label className="field-label" htmlFor="systemSearch">SEARCH VISITED SYSTEMS</label>
    <div className="system-search-row">
      <input id="systemSearch" className="system-search-input" type="search"
        placeholder="Search names or system IDs..." value={query}
        role="combobox" aria-autocomplete="list" aria-controls="systemResults"
        aria-expanded={open} aria-label="Search visited systems"
        autoComplete="off"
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
        title="Filter systems by what your imported journals recorded (star classes, planet classes, characteristics)"
        onClick={() => {
          closePicker();
          setFilterOpen(current => !current);
        }}>
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 3h12l-4.6 5.4V13l-2.8 1.2V8.4z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
        {criteria.length > 0 && <span className="contents-filter-badge">{criteria.length}</span>}
      </button>
      {filterOpen && <div id="contentsFilterPanel" ref={filterPanelRef} className="contents-panel"
        role="dialog" aria-label="Contents filter"
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); closeFilter(true); } }}>
        <div className="contents-panel-head">
          <span className="eyebrow">CONTENTS FILTER</span>
          <div className="contents-mode" role="radiogroup" aria-label="Combine selected contents">
            {(['all', 'any'] as const).map(mode => <label key={mode}
              className={'contents-mode-option' + (matchMode === mode ? ' checked' : '')}
              title={mode === 'all' ? 'A system must contain every selected type' : 'A system may contain any selected type'}>
              <input type="radio" name="contentsMatchMode" value={mode} checked={matchMode === mode}
                onChange={() => changeMode(mode)} />
              <span>{mode === 'all' ? 'Match all' : 'Match any'}</span>
            </label>)}
          </div>
        </div>
        <p className="contents-note">Matches bodies recorded in your imported journal scans.
          Unscanned bodies are unknown, so other systems may still contain them.</p>
        <div className="contents-panel-body">
          {(['stars', 'planets', 'characteristics'] as const).map(kind => <div key={kind} className="contents-kind">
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
                  <span aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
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
      </div>}
    </div>
    {criteria.length > 0 && <div className="contents-active" title={'Systems containing ' + modeWord + ' of: ' + summary}>
      <span className="contents-active-text">
        <span className="contents-active-mode">{criteria.length === 1 ? 'HAS' : matchMode === 'all' ? 'HAS ALL' : 'HAS ANY'}</span> {summary}
      </span>
      <button type="button" onClick={clearContents} aria-label="Clear contents filter">Clear</button>
    </div>}
    <label className="field-label" htmlFor="systemPickerButton">ACTIVE SYSTEM</label>
    <button id="systemPickerButton" className="system-picker-button" type="button"
      aria-haspopup="listbox" aria-controls="systemResults" aria-expanded={open}
      title={activeName} onClick={() => {
        setFilterOpen(false);
        if (open) closePicker(); else setOpen(true);
      }}>
      <span>{activeName}</span>
      <span aria-hidden="true">⌄</span>
    </button>
    {/* Keep the popup mounted so browser scroll and loaded results survive closing. */}
    <div className="system-popup" hidden={!open}>
      <div className="system-popup-summary">
        {loading ? 'Searching systems…' :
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
          if (element.scrollTop > 0) preserveBrowsingRef.current = true;
          if (nearCatalogPageEnd(element.scrollTop, element.clientHeight,
            element.scrollHeight, page.nextOffset !== null)) void loadMore();
        }}>
        {demos.map(demo => <button key={demo.address} type="button" role="option"
          aria-selected={activeAddress === demo.address}
          className={'system-result' + (activeAddress === demo.address ? ' active' : '')}
          onClick={() => selectSystem(demo.address)}>
          <span>{demo.name.replace(' · DEMO', '')} — Demo</span>
          <small>SYNTHETIC · {demo.bodies.length} test bodies · not journal data</small>
        </button>)}
        {page.items.map(item => {
          const matched = matchText(item);
          return <button type="button" key={item.address} role="option"
            aria-selected={activeAddress === item.address}
            className={'system-result' + (activeAddress === item.address ? ' active' : '')}
            onClick={() => selectSystem(item.address)} title={item.name}>
            <span>{item.name}</span><small>{item.bodyCount.toLocaleString()} scanned bodies</small>
            {matched && <small className="system-result-matches" title={matched}>{matched}</small>}
          </button>;
        })}
        {!loading && !error && demos.length === 0 && page.total === 0 &&
          <div className="system-results-message">{filtering
            ? 'No imported system ' + (search ? 'matching this text ' : '') + 'records ' +
              (criteria.length === 1 ? '' : modeWord + ' of: ') + summary +
              '. Only scanned bodies are indexed; unscanned bodies are unknown.'
            : 'No matching visited systems.'}</div>}
        {loading && <div className="system-results-message">Loading…</div>}
        {error && <div className="system-results-message error">
          Search failed. <button type="button" onClick={() => setRetryKey(key => key + 1)}>Retry</button>
        </div>}
        {page.nextOffset !== null && <button type="button" className="system-load-more"
          disabled={loadingMore} onClick={() => void loadMore()}>
          {loadingMore ? 'Loading more…' : 'Load more systems'}
        </button>}
      </div>
      <div className="system-popup-footer">
        {page.items.length.toLocaleString()} of {page.total.toLocaleString()} {filtering || search ? 'matching' : 'visited'} systems loaded
      </div>
    </div>
  </div>;
}
