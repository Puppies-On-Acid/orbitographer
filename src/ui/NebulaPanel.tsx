/**
 * M5 Package B (ORR-078): the user-facing Nebulae panel (formerly the
 * DEV-only Phase C1 `NebulaDiagnostics`).
 *
 * Production scope (all builds): membership, visibility and nearest
 * catalogue entries for the selected system in plain language, with units,
 * evidence tiers (established / predicted / unknown), coverage (what was
 * skipped for efficiency), the EDAstro credit and the opt-in diagnostic sky
 * outlines. DEV-only: evaluator timings, worker mode, request keys and the
 * raw JSON summary consumed by native QA (`data-nebula-env`).
 *
 * The catalogue/worker still loads lazily: App requests the environment only
 * while this panel is open, outlines are on, or a Galactic sky needs it.
 * Dismissal: close button, Escape, or a pointer press outside the opener and
 * panel. Presses inside (including the outline toggle) never close it.
 */
import { memo, useEffect, useRef } from 'react';
import type { NebulaEnvironmentState } from './useNebulaEnvironment.ts';
import type { Membership, NebulaEnvironment, Visibility } from '../domain/nebulaEnvironment.ts';
import {
  EVIDENCE_TEXT, MEMBERSHIP_REASON_TEXT, MEMBERSHIP_STATE_TEXT, NEBULA_COLUMNS, VISIBILITY_REASON_TEXT, VISIBILITY_STATE_TEXT,
  belowResolutionCount, catalogueTypeLabel, coverageText, evidenceTier, formatContrast, formatDegrees, formatExtent, formatLy,
  membershipSummary, visibilityGroups
} from '../domain/nebulaPresentation.ts';
import { NEBULA_OUTLINE_COLOURS } from '../rendering/nebulaDiagnosticLayer.ts';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: NebulaEnvironmentState;
  systemName: string;
  /** Outlines are baked into the Galactic sky only. */
  galacticSky: boolean;
  markers: boolean;
  onMarkers: (on: boolean) => void;
};

const hex = (colour: number) => '#' + colour.toString(16).padStart(6, '0');

function TypeBadge({ type }: { type: Membership['nebula']['type'] }) {
  const t = catalogueTypeLabel(type);
  return <span className={'nebula-type nebula-type-' + type} title={t.title}>{t.label}</span>;
}
function Evidence({ evidence }: { evidence: Membership['evidence'] }) {
  const tier = evidenceTier(evidence);
  return <span className={'nebula-evidence nebula-evidence-' + tier} title={EVIDENCE_TEXT[evidence].title}>{EVIDENCE_TEXT[evidence].label}</span>;
}
function Heading({ column }: { column: keyof typeof NEBULA_COLUMNS }) {
  const c = NEBULA_COLUMNS[column];
  return <th scope="col" className="num" title={c.title}>{c.label}</th>;
}

function MembershipTable({ rows }: { rows: readonly Membership[] }) {
  return <div className="nebula-table-wrap"><table className="nebula-table">
    <caption className="sr-only">Catalogued nebulae this system is inside, hosts, or may be inside</caption>
    <thead><tr><th scope="col">Nebula</th><th scope="col">Result</th><Heading column="distance"/><Heading column="extent"/></tr></thead>
    <tbody>{rows.map(m => <tr key={m.nebula.id} data-nebula-membership={m.state}>
      <td><span className="nebula-name" title={'Catalogue System: ' + m.nebula.system}>{m.nebula.name}</span> <TypeBadge type={m.nebula.type}/>
        <span className="nebula-reason">{MEMBERSHIP_REASON_TEXT[m.reason]}</span></td>
      <td><span className={'nebula-state neb-' + m.state}>{MEMBERSHIP_STATE_TEXT[m.state]}</span><Evidence evidence={m.evidence}/></td>
      <td className="num">{formatLy(m.distanceLy)}</td>
      <td className="num" title={m.extent.basis + (m.extent.sources.length ? '\n' + m.extent.sources.join('\n') : '')}>{formatExtent(m)}</td>
    </tr>)}</tbody>
  </table></div>;
}

function VisibilityTable({ rows, caption }: { rows: readonly Visibility[]; caption: string }) {
  return <div className="nebula-table-wrap"><table className="nebula-table">
    <caption className="sr-only">{caption}</caption>
    <thead><tr><th scope="col">Nebula</th><th scope="col">Result</th><Heading column="distance"/><Heading column="angular"/>
      <Heading column="extinction"/><Heading column="contrast"/></tr></thead>
    <tbody>{rows.map(v => <tr key={v.nebula.id} data-nebula-visibility={v.state}>
      <td><span className="nebula-name" title={'Catalogue System: ' + v.nebula.system + ' · modelled kind: ' + v.kind}>{v.nebula.name}</span> <TypeBadge type={v.nebula.type}/>
        <span className="nebula-reason">{VISIBILITY_REASON_TEXT[v.reason]}</span></td>
      <td><span className={'nebula-state neb-' + v.state}>{VISIBILITY_STATE_TEXT[v.state]}</span><Evidence evidence={v.evidence}/></td>
      <td className="num">{formatLy(v.distanceLy)}</td>
      <td className="num">{formatDegrees(v.nominal.angularRadiusDeg)}</td>
      <td className="num">{v.nominal.extinctionMag.toFixed(2)}</td>
      <td className="num">{formatContrast(v)}</td>
    </tr>)}</tbody>
  </table></div>;
}

function Results({ env, galacticSky, markers, onMarkers }: { env: NebulaEnvironment; galacticSky: boolean; markers: boolean; onMarkers: (on: boolean) => void }) {
  const positioned = env.observer.status === 'known';
  const groups = visibilityGroups(env);
  const tooSmall = belowResolutionCount(env);
  const outlinesUsable = galacticSky && positioned;
  return <>
    <section className="nebula-section" aria-labelledby="nebulaMembershipTitle">
      <h3 id="nebulaMembershipTitle">Inside a nebula?</h3>
      {env.memberships.length
        ? <MembershipTable rows={env.memberships}/>
        : <p className="nebula-empty">{positioned
          ? 'No evaluated catalogued nebula contains, or may contain, this position.'
          : 'No catalogue host-name match. Without a journal position nothing else can be checked.'}</p>}
    </section>

    <section className="nebula-section" aria-labelledby="nebulaVisibilityTitle">
      <h3 id="nebulaVisibilityTitle">Visible from here</h3>
      {!positioned ? <p className="nebula-empty">Not evaluated: this system has no journal position (none is inferred).</p>
        : groups.length === 0 ? <p className="nebula-empty">No evaluated nebula is large enough to resolve from here.</p>
        : groups.map(group => <div key={group.id} className="nebula-group" data-nebula-group={group.id}>
          <h4>{group.title} <span className="nebula-count">{group.rows.length + group.hidden}</span><span className="nebula-group-note">{group.note}</span></h4>
          <VisibilityTable rows={group.rows} caption={group.title + ' visibility results'}/>
          {group.hidden > 0 && <p className="nebula-more">{group.hidden} more not listed (lowest-ranked).</p>}
        </div>)}
      {positioned && (tooSmall.established + tooSmall.predicted) > 0 && <p className="nebula-more">
        {tooSmall.established + tooSmall.predicted} more are too small to resolve at this sky quality
        {tooSmall.predicted ? ' (' + tooSmall.predicted + ' of them predicted from illustrative sizes)' : ''}.</p>}
    </section>

    <section className="nebula-section" aria-labelledby="nebulaNearestTitle">
      <h3 id="nebulaNearestTitle">Nearest catalogue entries</h3>
      {env.nearest.length === 0 ? <p className="nebula-empty">Not available without a journal position.</p> : <>
        <p className="nebula-note">The closest catalogued reference points, whatever their visibility.</p>
        <div className="nebula-table-wrap"><table className="nebula-table">
          <caption className="sr-only">Nearest catalogue entries</caption>
          <thead><tr><th scope="col">Nebula</th><th scope="col">Type</th><Heading column="distance"/></tr></thead>
          <tbody>{env.nearest.map(n => <tr key={n.nebula.id} data-nebula-nearest={n.nebula.id}>
            <td><span className="nebula-name">{n.nebula.name}</span><span className="nebula-reason">{n.nebula.system}</span></td>
            <td><TypeBadge type={n.nebula.type}/></td>
            <td className="num">{formatLy(n.distanceLy)}</td>
          </tr>)}</tbody>
        </table></div>
      </>}
    </section>

    <section className="nebula-section" aria-labelledby="nebulaOutlinesTitle">
      <h3 id="nebulaOutlinesTitle">Diagnostic sky outlines</h3>
      <label className={'nebula-toggle' + (outlinesUsable ? '' : ' disabled')}>
        <input type="checkbox" checked={markers} disabled={!outlinesUsable && !markers}
          onChange={e => onMarkers(e.target.checked)} data-nebula-markers/>
        <span>Draw diagnostic outlines <em>(illustrative, not nebula shapes)</em></span>
      </label>
      <p className="nebula-note">{outlinesUsable
        ? 'Thin circles at catalogued positions and modelled sizes, coloured by result. Toggling rebuilds the sky background.'
        : galacticSky ? 'Needs a journal position for this system.' : 'Shown only with the Galactic background sky (View Settings).'}</p>
      {markers && <ul className="nebula-key" aria-label="Outline colours">
        {([['interior', 'Inside / host system (three great circles)'], ['uncertain', 'Membership uncertain'], ['visible', 'Visible'],
          ['obscured', 'Obscured'], ['predicted-visible', 'Predicted visible'], ['predicted-obscured', 'Predicted obscured'],
          ['unknown', 'Unknown']] as const).map(([key, text]) =>
          <li key={key}><span className="nebula-swatch" style={{ background: hex(NEBULA_OUTLINE_COLOURS[key]) }} aria-hidden="true"/>{text}</li>)}
      </ul>}
    </section>

    <details className="nebula-about">
      <summary>About these results</summary>
      <dl>
        <dt>Established</dt><dd>Rests on catalogue identity (the exact catalogue System name, with this system’s journal StarPos within 0.5 ly of the catalogued point) or on a per-object researched size and optics.</dd>
        <dt>Predicted</dt><dd>{EVIDENCE_TEXT.prior.title.replace(/^Predicted: /, '')}</dd>
        <dt>Unknown</dt><dd>The optimistic and pessimistic estimates disagree, or the data needed is missing.</dd>
        <dt>Visibility model</dt><dd>Apparent size against the baked sky resolution ({env.computation.resolutionDeg.toFixed(3)}{'°'} at {env.quality} sky quality),
          surface brightness, dust extinction along this line of sight and contrast against the background, all within the approved
          illustrative Galactic sky model. A resolved nebula does not dim with distance; it only shrinks.</dd>
        <dt>Coverage</dt><dd data-nebula-computation>{coverageText(env)}</dd>
      </dl>
    </details>
  </>;
}

/** Opener button + popover panel. Memoised: App re-renders on every clock tick. */
export const NebulaPanel = memo(function NebulaPanel({ open, onOpenChange, state, systemName, galacticSky, markers, onMarkers }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // Any press outside the opener and the panel dismisses it; the press
    // itself is not consumed, so camera drags and selection proceed normally.
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onOpenChange(false);
    };
    document.addEventListener('pointerdown', outside);
    panelRef.current?.focus();
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, onOpenChange]);

  const close = () => { onOpenChange(false); triggerRef.current?.focus(); };
  const env = state.status === 'ready' ? state.environment : null;

  return <div className="nebula-menu" ref={rootRef}
    onKeyDown={event => { if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(); } }}>
    <button ref={triggerRef} type="button" className="scene-mode nebula-trigger" data-nebula-diagnostics-toggle
      aria-haspopup="dialog" aria-expanded={open} aria-controls="nebulaPanel"
      title="Catalogued nebulae for this system: membership, visibility and nearest entries (EDAstro catalogue)"
      onClick={() => onOpenChange(!open)}>
      <span className="nebula-glyph" aria-hidden="true">{'◌'}</span>
      <span>Nebulae</span>
    </button>
    {open && <div id="nebulaPanel" ref={panelRef} className="nebula-panel" role="dialog" aria-labelledby="nebulaPanelTitle"
      tabIndex={-1} data-nebula-diagnostics data-nebula-status={state.status}
      data-nebula-env={import.meta.env.DEV ? devSummary(state) : undefined}>
      <div className="nebula-panel-head">
        <div className="nebula-panel-heading">
          <h2 id="nebulaPanelTitle">Nebulae</h2>
          <p className="nebula-panel-sub">
            <span className="nebula-system">{systemName}</span>
            {env && <span> {'·'} {membershipSummary(env)}</span>}
          </p>
        </div>
        <button type="button" className="icon-button nebula-close" onClick={close} aria-label="Close Nebulae panel" title="Close (Esc)">{'×'}</button>
      </div>
      <div className="nebula-panel-body">
        {env && <p className="nebula-position">{env.observer.position
          ? 'Journal StarPos ' + [env.observer.position.x, env.observer.position.y, env.observer.position.z]
            .map(v => v.toLocaleString('en-US', { maximumFractionDigits: 2 })).join(', ') + ' ly'
          : 'No journal StarPos for this system: membership is uncertain and visibility is not evaluated (no position is inferred).'}
          {!galacticSky && ' Nebulae are drawn only with the Galactic background sky; these results still describe this position.'}</p>}
        {state.status === 'loading' && <p className="nebula-status" role="status">Loading the nebula catalogue{'…'}</p>}
        {state.status === 'error' && <p className="nebula-status nebula-error" role="alert">
          The nebula catalogue could not be loaded ({state.error ?? 'unknown error'}). No nebula results or nebula sky layers are shown.</p>}
        {state.status === 'disabled' && <p className="nebula-status" role="status">Nebula evaluation is not running.</p>}
        {env && <Results env={env} galacticSky={galacticSky} markers={markers} onMarkers={onMarkers}/>}
        {import.meta.env.DEV && <DeveloperDetails state={state}/>}
      </div>
      <p className="nebula-credit">
        Catalogue: EDAstro Nebulae Coordinates Catalogue{env ? ' (' + env.catalogueVersion + ')' : ''} {'·'} credit EDAstro, CMDR Orvidius and CMDR Marx.
        Positions are catalogue reference points; EDAstro records no sizes or shapes.
      </p>
    </div>}
  </div>;
});

/** DEV-only evaluator internals for native QA (never in production builds). */
function DeveloperDetails({ state }: { state: NebulaEnvironmentState }) {
  const env = state.environment, c = env?.computation, t = state.timings;
  return <details className="nebula-about nebula-dev">
    <summary>Developer details (DEV build only)</summary>
    <p>Status {state.status} {'·'} mode {state.mode ?? '—'} {'·'} request {state.requestId ?? '—'}</p>
    {t && <p>Evaluate {t.evaluateMs.toFixed(1)} ms{t.load ? ` · catalogue fetch ${t.load.fetchMs.toFixed(1)} / validate ${t.load.validateMs.toFixed(1)} / index ${t.load.indexMs.toFixed(1)} ms` : ''}
      {t.workerStartupMs !== null ? ` · worker startup ${t.workerStartupMs.toFixed(1)} ms` : ''}</p>}
    {c && <p>Membership evaluated {c.membership.evaluated}, culled {c.membership.culled} beyond {c.membershipCullRadiusLy} ly {'·'} visibility evaluated
      {' '}{c.visibility.evaluated}, culled {c.visibility.culled} planetary beyond {Math.round(c.planetaryCullRadiusLy)} ly {'·'} sight lines {c.sightLines}
      {c.notEvaluatedReason ? ' · not evaluated: ' + c.notEvaluatedReason : ''}</p>}
    {env && <p className="nebula-dev-key">{env.key}</p>}
  </details>;
}

/** Same JSON summary the Phase C1 native QA driver reads (DEV only). */
function devSummary(state: NebulaEnvironmentState): string {
  const env = state.environment;
  return env ? JSON.stringify({
    key: env.key, observer: env.observer, membershipCounts: env.membershipCounts, visibilityCounts: env.visibilityCounts,
    memberships: env.memberships.map(m => ({ id: m.nebula.id, state: m.state, evidence: m.evidence, reason: m.reason, d: m.distanceLy, weight: m.weight })),
    visible: env.visibility.filter(v => v.state === 'visible').map(v => ({ id: v.nebula.id, evidence: v.evidence, reason: v.reason, weight: v.weight, robust: v.robust })),
    predictedVisible: env.visibility.filter(v => v.state === 'predicted-visible').map(v => v.nebula.id),
    reviewed: env.visibility.filter(v => v.extentConfidence !== 'illustrative').map(v => ({ id: v.nebula.id, state: v.state, evidence: v.evidence, reason: v.reason,
      thetaDeg: v.nominal.angularRadiusDeg, extinctionMag: v.nominal.extinctionMag, contrast: v.nominal.contrastLevels })),
    computation: env.computation, timings: state.timings, active: env.active, mode: state.mode
  }) : JSON.stringify({ status: state.status, error: state.error, mode: state.mode });
}
