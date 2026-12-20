/**
 * Where community (Spansh) data shows up for a system and a body.
 * Present only while community data is enabled (the native side then
 * attaches `community`); otherwise these render nothing. P3 adds the
 * automatic request for an incomplete system and a manual Refresh; the
 * request itself runs natively (`fetch_community_data`).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { sectionId } from '../domain/inspectorDisclosure.ts';
import type { BodyNode, CommunitySearch, CommunitySearchResult, SystemSnapshot } from '../domain/types.ts';
import type { GalacticPositionRecord } from '../domain/galacticCoordinates.ts';
import {
  bodyCommunityRows, COMMUNITY_CREDIT, communityFetchLine, communitySearchLine, communitySummary, missingInfoLines,
  searchResultDistanceLy, shouldAutoFetch, type CommunityFetchState
} from '../domain/communityData.ts';
import { communityDataSettings, fetchCommunityData, searchCommunitySystems } from '../services/catalog.ts';

export interface CommunityFetchControl {
  state: CommunityFetchState;
  /** Ask Spansh again for the shown system, replacing what is stored. */
  refresh: () => void;
}

const IDLE: CommunityFetchState = { kind: 'idle' };

/**
 * P3: ask Spansh once when an incomplete system without a stored answer is
 * shown, and on Refresh. A rate-limited request is retried only while the
 * same system is still shown; anything that stored an answer reloads it.
 */
export function useCommunityFetch(system: SystemSnapshot, reload: () => void): CommunityFetchControl {
  const [state, setState] = useState<{ address: string; value: CommunityFetchState }>({ address: system.address, value: IDLE });
  const shown = useRef(system.address);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearTimer = () => { if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; } };
  const run = useCallback((address: string, refresh: boolean) => {
    clearTimer();
    setState({ address, value: { kind: 'fetching' } });
    fetchCommunityData(address, refresh).then(result => {
      if (shown.current !== address) return;
      if (result.outcome === 'rateLimited') {
        setState({ address, value: { kind: 'waiting' } });
        timer.current = setTimeout(() => { if (shown.current === address) run(address, refresh); }, (result.retryAfterMs ?? 1000) + 50);
        return;
      }
      if (result.outcome === 'failed') {
        setState({ address, value: { kind: 'failed', message: result.message ?? 'unknown error' } });
        return;
      }
      setState({ address, value: IDLE });
      if (result.outcome === 'fetched' || result.outcome === 'notFound') reload();
    }, error => {
      if (shown.current === address) setState({ address, value: { kind: 'failed', message: String(error) } });
    });
  }, [reload]);
  const auto = shouldAutoFetch(system);
  useEffect(() => {
    shown.current = system.address;
    clearTimer();
    setState({ address: system.address, value: IDLE });
    if (auto) run(system.address, false);
    return clearTimer;
  }, [system.address, auto, run]);
  const refresh = useCallback(() => run(system.address, true), [run, system.address]);
  return { state: state.address === system.address ? state.value : IDLE, refresh };
}

/** P4: whether community data is on (re-read whenever `revision` changes). */
export function useCommunityEnabled(desktop: boolean, revision: number): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!desktop) { setEnabled(false); return; }
    let live = true;
    communityDataSettings().then(status => { if (live) setEnabled(status.enabled); }, () => { /* keep the last answer */ });
    return () => { live = false; };
  }, [desktop, revision]);
  return enabled;
}

function lightYears(value: number): string {
  return (value < 100 ? value.toFixed(2) : value.toLocaleString('en-US', { maximumFractionDigits: 1 })) + ' ly';
}

/**
 * P4 (owner decision D1): the separate Spansh search, beside the system
 * picker, shown only while community data is on. Typing sends nothing; one
 * request per Search, through the native usage-policy limiter. Opening a
 * result already in the journals or already stored sends nothing either.
 */
export function SpanshSearch({ viewing, onOpen }: {
  viewing: { address: string; galacticPosition?: GalacticPositionRecord | null };
  onOpen: (address: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState(false);
  const [search, setSearch] = useState<CommunitySearch | null>(null);
  const [opening, setOpening] = useState<{ address: string; line: string } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const outside = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const submit = async () => {
    if (pending) return;
    setPending(true);
    setOpening(null);
    try {
      setSearch(await searchCommunitySystems(query));
    } catch (error) {
      setSearch({ outcome: 'failed', count: 0, results: [], message: String(error) });
    } finally {
      setPending(false);
    }
  };
  const openResult = async (result: CommunitySearchResult) => {
    if (result.inCatalogue || result.stored) {
      setOpen(false);
      onOpen(result.address);
      return;
    }
    setOpening({ address: result.address, line: 'Asking Spansh for this system…' });
    try {
      // An explicit open: Refresh semantics, so a recent failure does not block it (the limiter still applies).
      const fetched = await fetchCommunityData(result.address, true);
      if (fetched.outcome === 'fetched' || fetched.outcome === 'stored') {
        setOpening(null);
        setOpen(false);
        onOpen(result.address);
        return;
      }
      const line = fetched.outcome === 'notFound' ? 'Spansh has no details for this system.'
        : fetched.outcome === 'rateLimited' ? 'Waiting a moment to stay within Spansh\'s request limits; try again shortly.'
        : fetched.outcome === 'off' ? 'Community data was turned off.'
        : `Spansh request failed: ${fetched.message ?? 'unknown error'}`;
      setOpening({ address: result.address, line });
    } catch (error) {
      setOpening({ address: result.address, line: `Spansh request failed: ${String(error)}` });
    }
  };
  const line = communitySearchLine(search, pending);
  return <div className="spansh-search" ref={rootRef}>
    <button type="button" className="spansh-search-button" aria-haspopup="dialog" aria-expanded={open} aria-controls="spanshSearchPanel"
      aria-label="Search Spansh community data" onClick={() => setOpen(value => !value)}
      data-tooltip="Search Spansh for any system by name, including systems you have never visited">
      <span className="spansh-search-glyph" aria-hidden="true">◇</span><span className="spansh-search-label">Spansh</span>
    </button>
    {open && <div id="spanshSearchPanel" className="spansh-search-panel" role="dialog" aria-label="Search Spansh"
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); } }}>
      <form className="spansh-search-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <label className="sr-only" htmlFor="spanshSearchInput">System name or address</label>
        <input id="spanshSearchInput" ref={inputRef} type="search" value={query} maxLength={100}
          placeholder="System name or address" autoComplete="off" spellCheck={false}
          onChange={event => setQuery(event.target.value)} />
        <button type="submit" className="contents-show" disabled={pending || query.trim().length < 2}>Search</button>
      </form>
      <p className="view-setting-note spansh-search-note">Sends the text to Spansh when you press Search. Results marked ◇ come from Spansh, not your journals.</p>
      {line && <p className="view-setting-note spansh-search-state" role="status">{line}</p>}
      {search?.outcome === 'found' && search.results.length > 0 && <ul className="spansh-search-results" aria-label="Spansh results">
        {search.results.map(result => {
          const distance = searchResultDistanceLy(viewing, result);
          return <li key={result.address}>
            <button type="button" className="spansh-search-result" data-community-address={result.address}
              disabled={opening?.address === result.address && opening.line.startsWith('Asking')}
              onClick={() => void openResult(result)}>
              <span className="spansh-search-result-name">{result.address === viewing.address ? <>{result.name} <em>· Viewing</em></> : result.name}</span>
              <small>
                {distance !== null && <span>{lightYears(distance)}</span>}
                {result.inCatalogue ? <span>In your journals</span> : <span><span aria-hidden="true">◇</span> {result.stored ? 'Stored' : 'Spansh'}</span>}
              </small>
            </button>
            {opening?.address === result.address && <p className="view-setting-note" role="status">{opening.line}</p>}
          </li>;
        })}
      </ul>}
      <p className="view-setting-note spansh-search-credit">{COMMUNITY_CREDIT}</p>
    </div>}
  </div>;
}

/** System overview line plus, when useful, the reasons the record is incomplete. */
export function SystemCommunitySummary({ system, fetch }: { system: SystemSnapshot; fetch?: CommunityFetchControl }) {
  const community = system.community;
  if (!community) return null;
  const reasons = community.status !== 'stored' ? missingInfoLines(community) : [];
  const state = fetch?.state ?? IDLE;
  const line = communityFetchLine(state);
  const canRefresh = fetch && state.kind !== 'fetching' && state.kind !== 'waiting'
    && (community.status !== 'none' || state.kind === 'failed');
  return <div className="overview-coverage overview-community" data-community-status={community.status} data-community-fetch={state.kind}>
    <p><span className="status-glyph" aria-hidden="true">◇</span> {communitySummary(community)}</p>
    {line && <p className="view-setting-note community-fetch-state" role="status">{line}</p>}
    {canRefresh && <p className="community-refresh">
      <button type="button" className="text-button" onClick={fetch.refresh}
        data-tooltip="Ask Spansh again for this system and replace the stored answer (one request).">
        {state.kind === 'failed' ? 'Try again' : 'Refresh from Spansh'}
      </button>
    </p>}
    {community.identityConflicts.length > 0 && <p className="view-setting-note">
      Ignored for {community.identityConflicts.map(c => `body ${c.bodyId} (journal “${c.journalName}”, Spansh “${c.communityName}”)`).join('; ')}: the records describe different bodies.
    </p>}
    {reasons.length > 0 && <details className="overview-details">
      <summary><span className="disclosure-caret" aria-hidden="true"></span>Why this record is incomplete</summary>
      <ul className="community-reasons">{reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
    </details>}
  </div>;
}

/** Inspector group: fields filled from Spansh and fields where the journal value was kept. */
export function BodyCommunityDetails({ body }: { body: BodyNode }) {
  const community = body.community;
  if (!community) return null;
  if (community.communityOnly) {
    return <details className="inspector-group community-details" data-community-body={body.id} data-community-only="true" data-section-id={sectionId.community} open>
      <summary>Community data (Spansh)<span className="inspector-count">known only from Spansh</span></summary>
      <p className="view-setting-note community-only-note">
        Not in your journals: every value for this body comes from Spansh. It is drawn and can be inspected,
        but it is never counted as scanned or discovered, never enters your records, and is left out of forecasts.
      </p>
      <p className="view-setting-note">{COMMUNITY_CREDIT}</p>
    </details>;
  }
  const { filled, conflicts } = bodyCommunityRows(community, body.scan as Record<string, unknown>, body.name, body.kind);
  return <details className="inspector-group community-details" data-community-body={body.id} data-section-id={sectionId.community}>
    <summary>Community data (Spansh)
      <span className="inspector-count">{filled.length} filled{conflicts.length ? ` · ${conflicts.length} differ` : ''}</span>
    </summary>
    {filled.length > 0 && <>
      <p className="view-setting-note">Not recorded in your journals; shown from Spansh. Never counted in your records.</p>
      <dl className="community-fields">
        {filled.map(row => <div key={row.key} data-community-field={row.key}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
      </dl>
    </>}
    {conflicts.length > 0 && <>
      <p className="view-setting-note">Spansh disagrees with your journal here; your journal value is used.</p>
      <table className="community-conflicts">
        <thead><tr><th scope="col">Field</th><th scope="col">Your journal</th><th scope="col">Spansh</th></tr></thead>
        <tbody>{conflicts.map(row => <tr key={row.key} data-community-conflict={row.key}>
          <th scope="row">{row.label}</th><td>{row.journal}</td><td>{row.community}</td></tr>)}</tbody>
      </table>
    </>}
    <p className="view-setting-note">{COMMUNITY_CREDIT}</p>
  </details>;
}
