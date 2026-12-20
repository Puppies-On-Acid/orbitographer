import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatRecordValue, type MetricPresentation, type RecordHolder } from '../domain/galacticRecords.ts';
import {
  MAX_SCROLL_HEIGHT, RECORD_PAGE_SIZE, badgeTier, leaderboardKey, pagesFor, rankDescription, rankLabel, recordRowHeight, virtualWindow
} from '../domain/recordPages.ts';
import { getRecordLeaderboardPage, getRecordPosition } from '../services/catalog.ts';
import { LeaderboardController, type PageFetch, type RecordTarget } from './leaderboardController.ts';
import { useInterfaceTextSize } from './viewPreferenceStorage.ts';

export type RecordSelection = { metric: string; systemAddress: string; bodyId: number | null };
export type { RecordTarget } from './leaderboardController.ts';
type Props = {
  enabled: boolean;
  metric: string;
  info: MetricPresentation | null;
  scope: 'all' | 'planet' | 'moon' | 'star';
  planetClass: string | null;
  ascending: boolean;
  revision: number;
  lastSelected: RecordSelection | null;
  onSelect: (entry: RecordHolder) => void;
  target?: RecordTarget | null;
  /** Injectable for tests; production uses the Tauri commands. */
  fetchPage?: PageFetch;
  fetchPosition?: typeof getRecordPosition;
};

/**
 * The complete, scrollable leaderboard for one category.
 *
 * The scrollbar spans every qualifying holder; only visible rows are in the
 * DOM and only visible pages (100 rows) are requested. All request state
 * lives in `LeaderboardController` (F01-F04): one record generation on screen
 * with atomic replacement after journal updates, at most two outstanding
 * requests with bounded backoff and a manual Retry, and every request and
 * follow-up built from the current immutable filter context, so an obsolete
 * completion can never submit another filter's parameters.
 */
export function RecordLeaderboard({
  enabled, metric, info, scope, planetClass, ascending, revision, lastSelected, onSelect, target = null,
  fetchPage = getRecordLeaderboardPage, fetchPosition = getRecordPosition
}: Props) {
  const population = leaderboardKey({ metric, scope, planetClass, ascending });
  const [, setVersion] = useState(0);
  const board = useMemo(() =>
    new LeaderboardController(fetchPage, () => setVersion(v => v + 1), undefined, fetchPosition),
  [fetchPage, fetchPosition]);
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(400);
  const [active, setActive] = useState(0);
  const scrollFrame = useRef({ frame: 0, value: 0 });
  const seenRevision = useRef(revision);
  const lastScroll = useRef<string | null>(null);
  // Rows grow with the Interface text size (same whole-pixel height as tokens.css).
  const rowHeight = recordRowHeight(useInterfaceTextSize());

  useLayoutEffect(() => {
    if (!enabled) return;
    board.resume();
    return () => {
      board.dispose();
      window.cancelAnimationFrame(scrollFrame.current.frame);
      scrollFrame.current.frame = 0;
      lastScroll.current = null;
    };
  }, [enabled, board]);

  useLayoutEffect(() => {
    setActive(0);
    setScrollTop(0);
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [enabled, population]);

  useEffect(() => {
    const element = scroller.current;
    if (!enabled || !element) return;
    const observer = new ResizeObserver(() => setViewport(element.clientHeight));
    observer.observe(element);
    setViewport(element.clientHeight);
    return () => observer.disconnect();
  }, [enabled]);

  const current = enabled && board.population === population;
  const total = current ? board.store.total() : null;
  // Without a known total yet, ask for the first page to learn it.
  const view = virtualWindow(total === null ? 0 : scrollTop, viewport, total ?? RECORD_PAGE_SIZE, rowHeight);
  const pages = pagesFor(view.start, Math.max(view.end, view.start + 1), RECORD_PAGE_SIZE);
  const pageSignature = pages.join(',');
  useLayoutEffect(() => {
    if (!enabled) return;
    const changedQuery = board.setQuery({ metric, scope, planetClass, ascending });
    const changedTarget = board.setTarget(target);
    const changedRevision = seenRevision.current !== revision;
    seenRevision.current = revision;
    if (changedRevision && !changedQuery) board.refresh();
    const generation = board.store.generation;
    const verifiedIndex = board.targetResult?.verifiedIndex;
    const error = board.error;
    board.setWanted(pages);
    if (changedQuery || changedTarget || changedRevision ||
      generation !== board.store.generation || verifiedIndex !== board.targetResult?.verifiedIndex || error !== board.error) {
      setVersion(v => v + 1);
    }
  }, [enabled, board, metric, scope, planetClass, ascending, target, revision, pageSignature]);

  const rowAt = (index: number): RecordHolder | undefined => current ? board.store.row(index) : undefined;
  const exhausted = current && board.exhausted();
  const error = current ? board.error : null;
  const scrollToIndex = (index: number) => {
    const element = scroller.current;
    if (!element || total === null) return;
    const height = element.clientHeight;
    const natural = total * rowHeight;
    const maxScroll = Math.max(0, Math.min(natural, MAX_SCROLL_HEIGHT) - height);
    const scale = natural > height ? maxScroll / (natural - height) : 1;
    const top = index * rowHeight;
    const virtualTop = scale > 0 ? element.scrollTop / scale : 0;
    if (top < virtualTop || top + rowHeight > virtualTop + height) {
      element.scrollTop = (top - Math.max(0, height - rowHeight) / 2) * scale;
      setScrollTop(element.scrollTop);
    }
  };
  const targetState = current && board.targetResult?.target === target ? board.targetResult : null;
  const targetIndex = targetState?.verifiedIndex;
  useLayoutEffect(() => {
    if (!target || targetIndex == null) {
      lastScroll.current = null;
      return;
    }
    const key = population + ':' + target.nonce + ':' + board.store.generation + ':' + targetIndex;
    if (lastScroll.current === key || !scroller.current?.clientHeight) return;
    lastScroll.current = key;
    setActive(targetIndex);
    scrollToIndex(targetIndex);
  });
  const activate = (index: number) => {
    const entry = rowAt(index);
    if (entry) onSelect(entry);
  };
  const loadingFirst = total === null && !error;
  const empty = total === 0;
  const subject = info?.system ? 'systems' : info?.pair ? 'compatible pairs' : metric === 'moon_count' ? 'host bodies' : 'scanned bodies';
  const rows = [];
  for (let index = view.start; index < view.end && total !== null; index++) {
    const entry = rowAt(index);
    const top = view.firstTop + (index - view.start) * rowHeight;
    if (!entry) {
      rows.push(<div key={'p' + index} className="record-row is-pending" role="option" aria-selected={false}
        aria-posinset={index + 1} aria-setsize={total} aria-busy="true" id={'record-row-' + index}
        style={{ transform: `translateY(${top}px)` }}>
        <span className="record-rank">#{(index + 1).toLocaleString()}</span>
        <span className="record-name"><span className="skeleton-line" /></span>
        <span className="record-value"><span className="skeleton-line short" /></span>
      </div>);
      continue;
    }
    const wasSelected = lastSelected?.metric === metric && lastSelected.systemAddress === entry.systemAddress && lastSelected.bodyId === entry.bodyId;
    const tier = badgeTier(entry.rank);
    const name = entry.bodyId === null ? entry.systemName : entry.bodyName || 'Body ' + entry.bodyId;
    rows.push(<div key={entry.systemAddress + ':' + entry.bodyId} id={'record-row-' + index}
      role="option" aria-selected={index === active} aria-posinset={index + 1} aria-setsize={total}
      aria-current={wasSelected ? 'true' : undefined}
      aria-label={rankDescription(entry.rank, entry.tied) + ': ' + name + (entry.bodyId === null ? '' : ' in ' + entry.systemName) + ', ' + formatRecordValue(metric, entry.value) + (wasSelected ? ', last selected' : '')}
      className={'record-row' + (wasSelected ? ' is-last' : '') + (index === active ? ' is-active' : '')
        + (index === targetIndex && entry.systemAddress === target?.systemAddress && entry.bodyId === target.bodyId ? ' is-target' : '')}
      style={{ transform: `translateY(${top}px)` }}
      data-tooltip={entry.bodyId === null ? 'Open and fit ' + entry.systemName : 'Go to ' + name + ' in ' + entry.systemName}
      onMouseDown={event => event.preventDefault()}
      onClick={() => { setActive(index); onSelect(entry); scroller.current?.focus(); }}>
      <span className={'record-rank' + (tier ? ' rank-' + tier : '')}>{rankLabel(entry.rank, entry.tied)}</span>
      <span className="record-name">
        <strong>{name}</strong>
        <small>{entry.bodyId === null ? 'Open system overview' : entry.systemName}
          {metric === 'moon_count' && !entry.bodyScanned ? ' · Host not scanned' : ''}
          {wasSelected ? ' · Last selected' : ''}</small>
      </span>
      <span className="record-value">{formatRecordValue(metric, entry.value)}</span>
    </div>);
  }

  return <div className="leaderboard">
    <div className="leaderboard-status" role="status" aria-live="polite">
      {loadingFirst ? 'Loading record rankings…'
        : total !== null ? total.toLocaleString() + ' qualifying ' + subject
        : null}
      {total !== null && board.store.refreshing && <span className="leaderboard-loading"> · updating rankings…</span>}
      {total !== null && !board.store.refreshing && board.store.missing(board.visiblePages).length > 0 && !exhausted && <span className="leaderboard-loading"> · loading more…</span>}
    </div>
    <div className="leaderboard-scroll" ref={scroller} tabIndex={0} role="listbox"
      aria-label="Leaderboard" aria-busy={loadingFirst}
      aria-activedescendant={total && active >= view.start && active < view.end ? 'record-row-' + active : undefined}
      onScroll={event => {
        // One state update per animation frame, however fast the wheel or scrollbar moves.
        const pending = scrollFrame.current;
        pending.value = event.currentTarget.scrollTop;
        if (!pending.frame) pending.frame = window.requestAnimationFrame(() => { pending.frame = 0; setScrollTop(pending.value); });
      }}
      onKeyDown={event => {
        if (!total) return;
        const step = Math.max(1, Math.floor(viewport / rowHeight) - 1);
        const next = event.key === 'ArrowDown' ? active + 1 : event.key === 'ArrowUp' ? active - 1
          : event.key === 'PageDown' ? active + step : event.key === 'PageUp' ? active - step
          : event.key === 'Home' ? 0 : event.key === 'End' ? total - 1 : null;
        if (next !== null) {
          event.preventDefault();
          const index = Math.max(0, Math.min(total - 1, next));
          setActive(index);
          scrollToIndex(index);
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activate(active);
        }
      }}>
      <div className="leaderboard-content" style={{ height: total ? view.contentHeight : 0 }}>{rows}</div>
      {empty && <p className="records-empty">No qualifying records match these filters.</p>}
    </div>
    {targetState?.notice && <p role="status" className="records-empty records-target-notice">{targetState.notice}</p>}
    {(error || exhausted) && <p role="alert" className="records-error">
      {exhausted ? 'Some rankings could not be loaded after several attempts.' : 'Loading rankings failed; retrying automatically.'}
      {error && <span className="records-error-detail"> {error}</span>}
      {exhausted && <button type="button" className="text-button records-retry" onClick={() => board.retry()}>Retry</button>}
    </p>}
  </div>;
}
