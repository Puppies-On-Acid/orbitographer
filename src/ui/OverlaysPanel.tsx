import { memo, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { ROUTH_MASS_FRACTION } from '../domain/gravityZones.ts';
import { HZ_MODEL, HZ_TEFF_MAX_K, HZ_TEFF_MIN_K } from '../domain/habitableZones.ts';
import type { BodySizeMode, DistanceMode } from '../domain/displayScale.ts';
import type { BodyTree } from '../domain/types.ts';
import type { ScienceOverlays } from '../domain/viewPreferences.ts';
import { scienceOverlayPlan, type OverlayItemState, type OverlayReport } from '../rendering/scienceOverlays.ts';
import { setScienceOverlays, useScienceOverlays } from '../rendering/scienceOverlayView.ts';
import { distance } from './ZoneAnalysisPanels.tsx';

/**
 * The Overlays panel (its own scene button, beside
 * Nebulae). Switches for the opt-in science overlays, a colour key, what
 * was actually drawn for the current selection and scale, and the physical
 * values behind each overlay. All values are physical; the drawing follows
 * the orbit display scale. Dismissal as for Nebulae: close button, Escape,
 * or a press outside the opener and panel.
 */
type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tree: BodyTree;
  selectedId: number | null;
  report: OverlayReport | null;
  distanceMode: DistanceMode;
  bodySizeMode: BodySizeMode;
  adaptiveBodyScaling: boolean;
};

const SWATCH = {
  hill: '#5ec8ff', guide: '#b5ecff', rigid: '#ff5a4a', fluid: '#ffb347', lobes: '#ff8ad8', potential: '#d7a6ff',
  lagrange: '#d7a6ff', conservative: '#3ddc84', optimistic: '#a8f0c0'
} as const;

function Swatch({ colour, label }: { colour: string; label: string }) {
  return <span className="overlay-key-item"><span className="overlay-swatch" style={{ background: colour }} aria-hidden="true" />{label}</span>;
}

function stateText(state: OverlayItemState | undefined, notApplicable: string): string | null {
  switch (state) {
    case 'drawn': return null;
    case 'inside-body': return 'Drawn, but inside the displayed body at this scale (try linear distance and real sizes).';
    case 'not-applicable': return notApplicable;
    case 'unavailable': return 'Not drawn: the positions needed are unknown (orbit phase not recorded).';
    case 'needs-selection': return 'Select a body to show this overlay.';
    default: return null;
  }
}

function Toggle({ name, checked, onChange, children }: { name: keyof ScienceOverlays; checked: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  return <label className="nebula-toggle overlay-toggle">
    <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} data-overlay-toggle={name} />
    <span>{children}</span>
  </label>;
}

export const OverlaysPanel = memo(function OverlaysPanel({ open, onOpenChange, tree, selectedId, report, distanceMode, bodySizeMode, adaptiveBodyScaling }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const settings = useScienceOverlays();
  const anyOn = Object.values(settings).some(Boolean);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onOpenChange(false);
    };
    document.addEventListener('pointerdown', outside);
    panelRef.current?.focus();
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, onOpenChange]);

  const plan = useMemo(() => open ? scienceOverlayPlan(tree, selectedId !== null && tree.nodes.has(selectedId) ? selectedId : null) : null, [open, tree, selectedId]);
  const close = () => { onOpenChange(false); triggerRef.current?.focus(); };
  const name = (id: number) => tree.nodes.get(id)?.name ?? 'Body ' + id;
  const selectedName = selectedId !== null && tree.nodes.has(selectedId) ? name(selectedId) : null;
  const trueScale = distanceMode === 'linear' && bodySizeMode === 'real' && !adaptiveBodyScaling;
  const schematicCauses = [distanceMode === 'logarithmic' && 'logarithmic distance', bodySizeMode === 'exaggerated' && 'exaggerated sizes',
    adaptiveBodyScaling && 'adaptive body scaling'].filter(Boolean).join(', ');
  const pair = plan?.pair ?? null;
  const lag = pair?.lagrange ?? null;

  return <div className="nebula-menu overlay-menu" ref={rootRef}
    onKeyDown={event => { if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close(); } }}>
    <button ref={triggerRef} type="button" className={'scene-mode overlay-trigger' + (anyOn ? ' is-active' : '')} data-overlays-toggle
      aria-haspopup="dialog" aria-expanded={open} aria-controls="overlaysPanel"
      title="Science overlays: Hill spheres, Roche limits and lobes, Lagrange points and habitable zones"
      onClick={() => onOpenChange(!open)}>
      <span>Overlays</span>
    </button>
    {open && <div id="overlaysPanel" ref={panelRef} className="nebula-panel overlay-panel" role="dialog" aria-labelledby="overlaysPanelTitle" tabIndex={-1}>
      <div className="nebula-panel-head">
        <div className="nebula-panel-heading">
          <h2 id="overlaysPanelTitle">Overlays</h2>
          <p className="nebula-panel-sub">{selectedName ? <>Selected: <span className="nebula-system">{selectedName}</span></> : 'No body selected'}</p>
        </div>
        <button type="button" className="icon-button nebula-close" onClick={close} aria-label="Close Overlays panel" title="Close (Esc)">{'×'}</button>
      </div>
      <div className="nebula-panel-body">
        <p className="nebula-position" data-overlay-scale={trueScale ? 'true' : 'schematic'}>{trueScale
          ? 'True scale: linear distance with real sizes. Overlays are drawn at their physical sizes.'
          : 'Schematic scale (' + schematicCauses + '): overlays follow the same compressed scale as the orbits, so they line up with the bodies but are not to scale. The values below are physical.'}</p>

        <section className="nebula-section" aria-labelledby="overlayGravityTitle">
          <h3 id="overlayGravityTitle">Gravity and stability · selected body</h3>
          <Toggle name="hill" checked={settings.hill} onChange={on => setScienceOverlays({ hill: on })}>
            Hill sphere and moon-stability guide
          </Toggle>
          <p className="nebula-note"><Swatch colour={SWATCH.hill} label="Hill sphere" /> <Swatch colour={SWATCH.guide} label="Prograde moon guide" /></p>
          {settings.hill && <p className="nebula-note" data-overlay-state={report?.hill}>
            {plan?.hill ? 'Hill radius ' + distance(plan.hill.radiusM) + ' · prograde guide ' + distance(plan.hill.guideM) + '. Where the body\'s gravity dominates its host\'s; moons inside the guide are usually stable. Not a guarantee.' : null}
            {' '}{stateText(report?.hill, 'Not available: needs recorded masses and an orbit (binary members use Roche lobes instead).')}</p>}

          <Toggle name="roche" checked={settings.roche} onChange={on => setScienceOverlays({ roche: on })}>Roche limits</Toggle>
          <p className="nebula-note"><Swatch colour={SWATCH.rigid} label="Rigid body" /> <Swatch colour={SWATCH.fluid} label="Fluid body" /></p>
          {settings.roche && <p className="nebula-note" data-overlay-state={report?.roche}>
            {plan?.roche ? (plan.roche.basis === 'satellite'
              ? 'Around ' + name(plan.roche.centre) + ' for ' + (selectedName ?? 'this body') + '\'s recorded density: ' + distance(plan.roche.rigidM) + ' (rigid) to ' + distance(plan.roche.fluidM) + ' (fluid).'
              : 'Around ' + name(plan.roche.centre) + ' for a rocky satellite (3,000 kg/m³ reference density, not body data): ' + distance(plan.roche.rigidM) + ' to ' + distance(plan.roche.fluidM) + '.')
              + ' Inside these distances tides would pull a satellite apart; real bodies fall between the two.' : null}
            {' '}{stateText(report?.roche, 'Not available: needs recorded mass and Radius.')}</p>}

          <Toggle name="lobes" checked={settings.lobes} onChange={on => setScienceOverlays({ lobes: on })}>Roche lobes and zero-velocity curves</Toggle>
          <p className="nebula-note"><Swatch colour={SWATCH.lobes} label="Roche lobes (L1 level)" /> <Swatch colour={SWATCH.potential} label="L2 and L3 levels" /></p>
          {settings.lobes && <p className="nebula-note" data-overlay-state={report?.lobes}>
            {plan?.contours && pair ? 'Effective potential in the frame rotating with ' + name(pair.pair.primaryId) + ' and ' + name(pair.pair.secondaryId)
              + ' (circular restricted three-body problem, mass fraction μ ' + lag!.mu.toPrecision(3) + '). Lobe radii ' + distance(pair.primaryLobeM) + ' and ' + distance(pair.secondaryLobeM) + ' (Eggleton).'
              + (pair.status === 'approximate' ? ' Eccentric pair: the shapes pulsate with the separation.' : '') : null}
            {' '}{stateText(report?.lobes, 'Shown for binary pairs: select a member of a barycentre pair (or the barycentre).')}</p>}

          <Toggle name="lagrange" checked={settings.lagrange} onChange={on => setScienceOverlays({ lagrange: on })}>Lagrange points L1–L5</Toggle>
          <p className="nebula-note"><Swatch colour={SWATCH.lagrange} label="L1–L5 (L4/L5 dimmed when not stable)" /></p>
          {settings.lagrange && <p className="nebula-note" data-overlay-state={report?.lagrange}>
            {lag && pair ? 'For ' + name(pair.pair.primaryId) + ' and ' + name(pair.pair.secondaryId) + ': L4/L5 '
              + (lag.trojanStable ? 'linearly stable' : 'not stable (mass fraction above ' + ROUTH_MASS_FRACTION.toPrecision(3) + ')')
              + '. Equilibria of the idealised two-body problem; other bodies and eccentricity move them.'
              + (report?.lagrangeHidden ? ' ' + report.lagrangeHidden + ' point(s) fall inside a displayed body at this scale.' : '') : null}
            {' '}{stateText(report?.lagrange, 'Not available: needs recorded masses of the body and what it orbits.')}</p>}
        </section>

        <section className="nebula-section" aria-labelledby="overlayHzTitle">
          <h3 id="overlayHzTitle">Habitable zones · whole system</h3>
          <Toggle name="habitableZone" checked={settings.habitableZone} onChange={on => setScienceOverlays({ habitableZone: on })}>Habitable-zone bands</Toggle>
          <p className="nebula-note"><Swatch colour={SWATCH.conservative} label="Conservative" /> <Swatch colour={SWATCH.optimistic} label="Optimistic" /></p>
          {settings.habitableZone && <p className="nebula-note" data-overlay-state={report?.habitableZone}>
            {'Stellar-flux limits from ' + HZ_MODEL + ' (1 M⊕), combining every star with spectral weighting, in the plane of each host\'s planets. They move with the stars. Stars outside '
              + HZ_TEFF_MIN_K + '–' + HZ_TEFF_MAX_K + ' K are not modelled.'}
            {report?.hzLowerBound ? ' Dimmed edges are inner bounds: some starlight is unknown.' : ''}
            {report?.hzReasons.length ? ' ' + report.hzReasons.join('. ') + '.' : ''}
            {' '}{stateText(report?.habitableZone, 'No star with planets in this system.')}</p>}
        </section>
        <p className="nebula-note">Overlays use recorded masses, radii, temperatures and orbits only; missing values are never assumed.
          They are approximate criteria: they do not guarantee orbital stability and do not mean liquid water or life.
          Shown in the 3D Orrery only.</p>
      </div>
    </div>}
  </div>;
});
