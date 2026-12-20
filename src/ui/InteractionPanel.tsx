import { useMemo } from 'react';
import { stellarScanFacts } from '../domain/stellarScan.ts';
import { shortName } from './BodyHierarchy.tsx';
import {
  ASTRONOMICAL_UNIT_M, AXIS_MASS_TOLERANCE, NEAR_FILLING_FILL, REASON_TEXT, REGIME_LABEL, SOLAR_RADIUS_M,
  instantaneousInteraction
} from '../domain/binaryInteraction.ts';
import type { BinaryInteractionAssessment, DonorAssessment, StellarSourceFacts } from '../domain/binaryInteraction.ts';
import type { BodyTree } from '../domain/types.ts';
import { windCollisionPanelText } from '../domain/windCollision.ts';
import type { InspectorDisclosure } from './inspectorSectionStorage.ts';

/**
 * Inspector diagnostics for M3 Priority 5 Stage B. Four provenance groups:
 * Journal facts (recorded) · Derived geometric screening · Assumed model ·
 * Illustrative effect. Nothing here is an observed accretion state.
 */
const sig = (value: number, digits = 4) => Number.isFinite(value) ? Number(value.toPrecision(digits)).toLocaleString('en-US', { maximumSignificantDigits: digits }) : '—';
const au = (m: number | null) => m === null ? 'unknown' : sig(m / ASTRONOMICAL_UNIT_M) + ' AU (' + sig(m / SOLAR_RADIUS_M) + ' R☉)';
const solarRadii = (m: number | null) => m === null ? 'not recorded' : sig(m / SOLAR_RADIUS_M) + ' R☉';
const fill = (f: number | null) => f === null ? '—' : f.toFixed(3);
const days = (s: number | null) => s === null ? 'unknown' : sig(s / 86400) + ' d';

function Row({ name, value, note }: { name: string; value: string; note?: string }) {
  return <div className="detail-row">
    <div className="detail-name">{name}</div>
    <div className="detail-value" title={note}>{value}</div>
  </div>;
}

function Source({ facts }: { facts: StellarSourceFacts }) {
  return <>
    <Row name={'Body ' + facts.bodyId} value={facts.starType ?? 'StarType not recorded'} note={facts.name} />
    <Row name="StellarMass" value={facts.massSolar === null ? 'not recorded' : sig(facts.massSolar) + ' M☉'} />
    <Row name="Radius" value={solarRadii(facts.radiusM)} />
    <Row name="SurfaceTemperature" value={facts.temperatureK === null ? 'not recorded' : Math.round(facts.temperatureK).toLocaleString('en-US') + ' K'} />
    <Row name="Luminosity class" value={facts.luminosityClass ?? 'not recorded'} />
    <Row name="Rotation period" value={days(facts.rotationPeriodSec)} />
  </>;
}

function Orientation({ o, names }: { o: DonorAssessment; names: Map<number, string> }) {
  const label = (names.get(o.donorId) ?? o.donorId) + ' → ' + (names.get(o.accretorId) ?? o.accretorId);
  if (o.massRatio === null) {
    return <Row name={label} value="not assessed" note={o.reasons.map(r => REASON_TEXT[r.code]).join('; ') || undefined} />;
  }
  return <>
    <Row name={label} value={REGIME_LABEL[o.regime]} />
    <Row name="  Mass ratio q = M_d/M_a" value={sig(o.massRatio)} />
    <Row name="  Eggleton k(q) = R_L/d" value={sig(o.rocheFactor!, 6)} />
    <Row name={'  Roche lobe R_L (' + (o.screeningBasis === 'periastron' ? 'periastron' : 'mean separation') + ')'} value={solarRadii(o.rocheLobeM)} />
    <Row name="  Roche fill fraction (model)" value={'mean ' + fill(o.fillMean) + ' · periastron ' + fill(o.fillPeriastron)} />
  </>;
}

export function InteractionPanel({ tree, assessment, utcMs, physicalScale, enabled, disclosure }: {
  tree: BodyTree; assessment: BinaryInteractionAssessment; utcMs: number; physicalScale: boolean; enabled: boolean;
  /** Remembered disclosure state (default: closed, uncontrolled). */
  disclosure?: InspectorDisclosure;
}) {
  const now = useMemo(() => instantaneousInteraction(tree, assessment, utcMs), [tree, assessment, utcMs]);
  // Third pass F4: the colliding-wind shell uses the renderer's own gate (windCollisionGate).
  const windText = useMemo(() => windCollisionPanelText(tree, assessment.pair.bodyIds), [tree, assessment]);
  const names = new Map(assessment.sources.map(s => [s.bodyId, s.starType ?? 'Body ' + s.bodyId] as const));
  // Item 18: name the pair ("black hole + 1 (M)"): short body name, else its class; type in parentheses.
  const pairLabel = assessment.pair.bodyIds.map(id => {
    const node = tree.nodes.get(id), type = node ? stellarScanFacts(node.scan).starType : null;
    const short = node ? shortName(node.name, tree.name) : '';
    const label = short && short !== node?.name ? short : type === 'H' || type === 'SupermassiveBlackHole' ? 'black hole' : type ?? 'body ' + id;
    return short && short !== node?.name && type ? label + ' (' + type + ')' : label;
  }).join(' + ');
  const { orbit, primary, visual } = assessment;
  const reasons = [...new Set(assessment.reasons.concat(primary?.reasons ?? []).map(r => REASON_TEXT[r.code] + (r.bodyId !== undefined ? ' (body ' + r.bodyId + ')' : '')))];
  return <details className="inspector-group interaction-panel" {...disclosure}>
    <summary>Stellar interaction: {pairLabel}<span className="inspector-count">{assessment.confidence === 'none' ? 'Screen' : assessment.confidence.charAt(0).toUpperCase() + assessment.confidence.slice(1)}</span></summary>
    <div className="inspector-group-content">
      <p className="interaction-regime" data-regime={assessment.regime}><strong>{REGIME_LABEL[assessment.regime]}</strong>
        {' '}— inferred from recorded fields; not an observed transfer.</p>
      <h4>Journal facts</h4>
      {assessment.sources.map(s => <Source key={s.bodyId} facts={s} />)}
      <h4>Derived geometric screening</h4>
      <Row name="Hierarchy" value={assessment.pair.hierarchy === 'barycentric-pair' ? 'Barycentre ' + assessment.pair.parentId + ' (two stars)' : 'Direct orbit of star ' + assessment.pair.parentId} />
      <Row name="Relative orbit a_rel" value={orbit.status === 'consistent' ? au(orbit.semiMajorAxisM)
        : orbit.status === 'mass-inconsistent' ? au(orbit.semiMajorAxisM) + ' (geometry only)'
        : orbit.status === 'inconsistent' ? 'inconsistent component orbits' : 'unknown'} />
      {orbit.axisMassCheck && <Row name={'Axis–mass check a·M (body ' + orbit.axisMassCheck.bodyIds.join(' / ') + ')'}
        value={orbit.axisMassCheck.products.map(v => sig(v / ASTRONOMICAL_UNIT_M)).join(' / ') + ' AU·M☉ · Δ ' + (orbit.axisMassCheck.relativeDifference * 100).toFixed(1) + ' % '
          + (orbit.axisMassCheck.withinTolerance ? '(within ' : '(EXCEEDS ') + AXIS_MASS_TOLERANCE * 100 + ' %)'}
        note="Recorded SemiMajorAxis × StellarMass of each component; a two-body orbit requires a_A·M_A = a_B·M_B. Beyond the tolerance, Roche screening and illustration are withheld." />}
      <Row name="Eccentricity · periastron" value={orbit.eccentricity === null ? 'unknown' : orbit.eccentricity.toFixed(3) + ' · ' + au(orbit.periastronM)} />
      <Row name="Relative period" value={days(orbit.periodSec)} />
      <Row name="Separation at simulated UTC" value={now.separationM === null ? 'phase unknown' : au(now.separationM)} />
      {primary && now.fillNow !== null && <Row name="Fill f(t) of possible donor" value={fill(now.fillNow)} note="Instantaneous Eggleton value; not rigorous for eccentric or asynchronous orbits" />}
      {assessment.orientations.map(o => <Orientation key={o.donorId} o={o} names={names} />)}
      {primary && primary.massRatio !== null && <Row name="Possible donor → potential accretor" value={names.get(primary.donorId) + ' → ' + names.get(primary.accretorId)} note="Chosen by Roche filling and wind class, never by which star is more massive" />}
      <h4>Assumed model</h4>
      <Row name="Roche lobe" value="Eggleton 1983 (circular, synchronised)" />
      <Row name="Near-filling band" value={'f ≥ ' + NEAR_FILLING_FILL + ' (UI screening value)'} />
      <Row name="Wind" value={primary?.windBasis ? primary.windBasis + '; rate, speed and density unknown' : 'no wind basis; wind information unknown'} />
      <h4>Illustrative effect</h4>
      {visual ? <>
        <Row name="Drawn in AUTO" value={visual.kind === 'rlof-stream' ? 'L1 stream' : visual.kind === 'periastron-stream' ? 'Periastron-enhanced stream (smooth ramp)' : 'Focused wind (low opacity)'} />
        <Row name="Accretor rendering" value={visual.disk ? (visual.disk.strength === 'faint' ? 'faint schematic disk' : 'schematic disk') + (visual.hotspot === 'disk-edge' ? ' + rim hotspot' : '') : visual.hotspot === 'stellar-surface' ? 'direct-impact surface hotspot, no disk' : 'no disk'} />
        <Row name="L1 from donor (Roche potential)" value={sig(visual.l1FromDonor * 100, 3) + ' % of separation'} />
        <Row name="Scale" value={physicalScale ? 'REAL/REAL: physical geometry' : 'Schematic, not to physical scale (LOG or EXAG)'} />
        <Row name="Status" value={enabled ? 'shown (toggle AUTO)' : 'hidden (Stellar interactions OFF)'} />
      </> : <Row name="Drawn in AUTO" value="nothing — candidate state, phase or data insufficient" />}
      {windText && <Row name="Colliding winds (AUTO)" value={windText} />}
      <p className="interaction-disclaimer">Illustrative, not journal-observed. No disk, jet, wind rate, transfer rate or gas temperature is recorded; orbits and masses are unchanged.</p>
      {reasons.length > 0 && <ul className="interaction-reasons">{reasons.map(r => <li key={r}>{r}</li>)}</ul>}
    </div>
  </details>;
}
