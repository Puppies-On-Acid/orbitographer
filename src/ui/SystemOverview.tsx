import { useState } from 'react';
import type { SystemBodyCounts } from '../domain/bodyList.ts';
import { coordinateSummary } from '../domain/galacticCoordinates.ts';
import { copyText } from './clipboard.ts';
import type { SystemSnapshot } from '../domain/types.ts';
import { RecordsIcon } from './icons.tsx';
import { SystemCommunitySummary, type CommunityFetchControl } from './CommunityDataView.tsx';

function ly(value: number): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ly';
}
/** Recorded StarPos component: every recorded digit (1/32 ly steps). */
function coordinate(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 5 });
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return <button type="button" className="text-button copy-button" aria-label={label}
    data-tooltip={state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label}
    onClick={() => void copyText(text).then(ok => {
      setState(ok ? 'copied' : 'failed');
      window.setTimeout(() => setState('idle'), 1600);
    })}>{state === 'copied' ? 'Copied' : 'Copy'}</button>;
}

/**
 * The journal StarPos (recorded) and the distances
 * derived from it, from the existing validated coordinate context.
 */
function GalacticPosition({ system, synthetic }: { system: SystemSnapshot; synthetic: boolean }) {
  const summary = coordinateSummary(system);
  if (summary.status !== 'recorded' && summary.status !== 'conflicting') {
    return <div><dt>Galactic position</dt><dd data-coordinates={summary.status}>
      {synthetic ? 'Not applicable (synthetic test system).'
        : summary.status === 'not-recorded' ? 'Not recorded: no valid StarPos in your journals for this system.'
        : 'Unavailable: the recorded StarPos failed validation.'}</dd></div>;
  }
  // A community-only system's position is Spansh's, never a journal StarPos.
  const fromSpansh = summary.sourceEvent === 'Spansh';
  return <>
    <div><dt>{fromSpansh ? 'Position (from Spansh)' : 'StarPos (recorded)'}</dt><dd data-coordinates={summary.status} data-coordinates-source={fromSpansh ? 'spansh' : 'journal'}>
      <span className="overview-coordinates mono">
        <span>X {coordinate(summary.x)}</span><span>Y {coordinate(summary.y)}</span><span>Z {coordinate(summary.z)}</span>
        <span className="overview-unit">ly</span>
      </span>
      <span className="overview-copy-row">
        <span className="overview-provenance">{fromSpansh ? 'Spansh, not your journals' : summary.sourceEvent} · {summary.observedAt.slice(0, 10)}</span>
        <CopyButton text={summary.triplet} label="Copy full-precision StarPos X, Y, Z" />
      </span>
    </dd></div>
    {summary.status === 'conflicting'
      ? <div><dt>Distances</dt><dd className="overview-caution" data-distances="withheld">
        <span className="status-glyph" aria-hidden="true">⚠ </span>
        Your journals recorded conflicting positions for this system; the newest is shown above and distances are not established.</dd></div>
      : <div><dt>Distances (derived)</dt><dd className="overview-distances" data-distances="derived">
        <span>Sol <strong>{ly(summary.solLy)}</strong></span>
        <span data-tooltip="In-game Sagittarius A* (StarPos 25.21875, -20.90625, 25899.96875)">Sagittarius A* <strong>{ly(summary.sagittariusLy)}</strong></span>
      </dd></div>}
  </>;
}

/** UTC calendar day from journal provenance; no local-zone date rollover. */
export function journalDateLabel(timestamp?: string | null): string {
  if (!timestamp || !/^\d{4}-\d{2}-\d{2}T/.test(timestamp)) return 'Unavailable';
  const date = new Date(timestamp.slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date)
    : 'Unavailable';
}

function plural(count: number, one: string, many: string): string {
  return count.toLocaleString() + ' ' + (count === 1 ? one : many);
}

type Props = {
  system: SystemSnapshot;
  counts: SystemBodyCounts;
  synthetic: boolean;
  /** Bodies known only from other bodies' recorded Parents (not scanned). */
  unscannedReferences: number;
  recordsOpen: boolean;
  onToggleRecords: () => void;
  /** The Spansh request state and Refresh for this system. */
  communityFetch?: CommunityFetchControl;
};

/**
 * Compact system overview. The name and a one-line count summary
 * lead; recorded dates follow as a two-row list; the exact SystemAddress and
 * provenance notes sit in an expandable details section. Synthetic demo
 * systems and incomplete journal coverage stay visibly labelled.
 */
export function SystemOverview({ system, counts, synthetic, unscannedReferences, recordsOpen, onToggleRecords, communityFetch }: Props) {
  // A system the journals never recorded, opened from Spansh.
  const communityOnly = system.community?.communityOnlySystem === true;
  return <section className="system-overview" aria-label="System overview" data-community-only-system={communityOnly ? 'true' : undefined}>
    <div className={'overview-source' + (synthetic ? ' synthetic' : '') + (communityOnly ? ' community' : '')}>
      {synthetic ? 'Synthetic test system · not journal data' : communityOnly ? '◇ Spansh community data · not in your journals' : 'Elite Dangerous journal'}
    </div>
    <h2 className="overview-name" title={system.name}>{system.name}</h2>
    {!communityOnly && <p className="overview-counts" aria-label={plural(counts.stars, 'star', 'stars') + ', ' + plural(counts.planets, 'planet', 'planets') + ', ' + plural(counts.moons, 'moon', 'moons')}>
      <span><strong>{counts.stars}</strong> {counts.stars === 1 ? 'star' : 'stars'}</span>
      <span className="overview-dot" aria-hidden="true">·</span>
      <span><strong>{counts.planets}</strong> {counts.planets === 1 ? 'planet' : 'planets'}</span>
      <span className="overview-dot" aria-hidden="true">·</span>
      <span><strong>{counts.moons}</strong> {counts.moons === 1 ? 'moon' : 'moons'}</span>
    </p>}
    {unscannedReferences > 0 && <p className="overview-coverage" data-coverage="incomplete">
      <span className="status-glyph" aria-hidden="true">◇</span>
      {plural(unscannedReferences, 'body is', 'bodies are')} referenced by recorded orbits but not scanned
    </p>}
    <SystemCommunitySummary system={system} fetch={communityFetch} />
    {!communityOnly && <dl className="overview-dates" aria-label="Journal exploration history">
      <div>
        <dt data-tooltip="Earliest valid body Scan event in your available local journals, in UTC. Not necessarily your first visit or the first discovery in Elite Dangerous.">First recorded scan</dt>
        <dd><time dateTime={system.firstScanAt ?? undefined}>{journalDateLabel(system.firstScanAt)}</time></dd>
      </div>
      <div>
        <dt data-tooltip="Latest valid Location or FSDJump event in your available local journals, in UTC. Scan and signal observations do not count as visits.">Last recorded visit</dt>
        <dd><time dateTime={system.lastVisitedAt ?? undefined}>{journalDateLabel(system.lastVisitedAt)}</time></dd>
      </div>
    </dl>}
    <details className="overview-details">
      <summary><span className="disclosure-caret" aria-hidden="true"></span>System details</summary>
      <dl>
        <div><dt>System address</dt><dd className="mono overview-copy-row" data-system-address-row>
          <span data-system-address>{system.address}</span>
          <CopyButton text={system.address} label="Copy exact system address" /></dd></div>
        <GalacticPosition system={system} synthetic={synthetic} />
        {system.recordedBodyCount !== undefined && <div data-recorded-body-count>
          <dt data-tooltip="Stars and planets in the system according to your latest FSS discovery scan (honk). Barycentres and belt clusters are not counted.">FSS body count</dt>
          <dd>{system.recordedBodyCount}</dd></div>}
        <div><dt>Source</dt><dd>{synthetic
          ? 'Intentionally fake test input for appearance coverage; never a journal observation or catalog entry.'
          : communityOnly ? 'Spansh community data (player uploads via EDDN); none of it is from your journals, and nothing here counts toward your records or discoveries.'
          : 'Merged from Scan, Location and FSDJump events in your local journals. Dates are UTC calendar days.'}</dd></div>
      </dl>
    </details>
    <button type="button" className="records-opener"
      onClick={onToggleRecords}
      aria-expanded={recordsOpen} aria-controls="highlights-records-panel"
      data-tooltip="Current-system highlights and your personal Galactic Records">
      <RecordsIcon /><span>Highlights &amp; Records</span>
    </button>
  </section>;
}
