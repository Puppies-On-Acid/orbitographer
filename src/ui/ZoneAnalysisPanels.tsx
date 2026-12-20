import { useMemo } from 'react';
import {
  GM_EARTH, GM_SUN, KEPLER_MASS_TOLERANCE, ROUTH_MASS_FRACTION, accelerationAt, hillSphere, pairInfluence, rocheLimits, twoBodyPairs
} from '../domain/gravityZones.ts';
import { positionsAt } from '../domain/hierarchy.ts';
import type { HillSphere, MassFact, PairInfluence, RocheLimits, RocheZone, SatelliteZone } from '../domain/gravityZones.ts';
import {
  HZ_BOUNDARIES, HZ_BOUNDARY_LABEL, HZ_MODEL, HZ_TEFF_MAX_K, HZ_TEFF_MIN_K, ZONE_LABEL, bodyZoneAt, massVariantText, orbitExposure,
  recordedPlanetMass, recordedTerraformState, starHabitableZone
} from '../domain/habitableZones.ts';
import type { InstantZone, OrbitExposure, ZoneClass } from '../domain/habitableZones.ts';
import { systemSources } from '../domain/stellarRadiometry.ts';
import { tidalQuantities } from '../domain/derivedProperties.ts';
import type { BodyTree } from '../domain/types.ts';
import type { InspectorDisclosure } from './inspectorSectionStorage.ts';

/**
 * Inspector panels for approximate gravitational
 * influence criteria and habitable-zone exposure. Values come from recorded
 * journal fields through pure domain code (`gravityZones.ts`,
 * `habitableZones.ts`); nothing here changes an orbit, a light or the
 * journal. Physical metres throughout, independent of LOG/EXAG display.
 */

const AU = 149_597_870_700;
/** Time-dependent rows resample in steps of at least an hour (a fraction of
 * the orbit), so a running clock does not recompute them every frame. */
const HOUR_MS = 3_600_000;
const sig = (value: number, digits = 4) => Number.isFinite(value)
  ? Number(value.toPrecision(digits)).toLocaleString('en-US', { maximumSignificantDigits: digits }) : '—';
/** Kilometres below ~0.01 AU, astronomical units above. */
export function distance(m: number | null): string {
  if (m === null || !Number.isFinite(m)) return 'unknown';
  return m < 1.5e9 ? sig(m / 1000) + ' km' : sig(m / AU) + ' AU';
}
const pct = (f: number) => (f * 100).toFixed(f > 0 && f < 0.01 ? 2 : 1) + ' %';
const massText = (m: MassFact | null) => m === null ? 'unknown'
  : (m.gm >= 0.01 * GM_SUN ? sig(m.gm / GM_SUN) + ' M☉' : sig(m.gm / GM_EARTH) + ' M⊕')
    + ' · ' + (m.source === 'recorded' ? 'recorded' : m.source === 'summed' ? 'summed' : 'derived (Kepler)');

function Row({ name, value, note }: { name: string; value: string; note?: string }) {
  return <div className="detail-row">
    <div className="detail-name">{name}</div>
    <div className="detail-value" title={note}>{value}</div>
  </div>;
}

const SATELLITE_ZONE: Readonly<Record<SatelliteZone, string>> = {
  'inside-guide': 'within the stability guide',
  'beyond-guide': 'beyond the stability guide (may be unstable)',
  'outside-hill': 'reaches beyond the Hill sphere',
  unknown: 'orbit not recorded'
};
const ROCHE_ZONE: Readonly<Record<RocheZone, string>> = {
  'inside-rigid': 'periapsis inside the rigid limit',
  'inside-fluid': 'periapsis between rigid and fluid limits',
  outside: 'outside both limits',
  unknown: 'density or orbit not recorded'
};

function HillRows({ hill, names }: { hill: HillSphere; names: (id: number) => string }) {
  if (hill.status === 'unavailable') return <Row name="Hill sphere" value="not assessed" note={hill.reasons.join('; ')} />;
  return <>
    <Row name="Body mass" value={massText(hill.bodyMass)} note={hill.bodyMass?.basis} />
    <Row name={'Host mass (' + names(hill.hostId!) + ')'} value={massText(hill.host!.mass)} note={hill.host!.mass?.basis} />
    {hill.host!.keplerDifference !== null && <Row name="Host mass vs orbit (Kepler)"
      value={'Δ ' + pct(hill.host!.keplerDifference) + (hill.host!.keplerConsistent ? ' (consistent)' : ' (EXCEEDS ' + KEPLER_MASS_TOLERANCE * 100 + ' %)')}
      note="G(M+m) = 4π²a³/P² from the recorded SemiMajorAxis and OrbitalPeriod, compared with the recorded host mass" />}
    <Row name="Hill radius a·∛(m/3M)" value={distance(hill.circularM)} note="Hill 1878; assumes the body is much lighter than its host" />
    <Row name="  at periapsis a(1−e)·∛(m/3M)" value={distance(hill.periapsisM)} note="Conservative form for an eccentric orbit (Hamilton & Burns 1992)" />
    <Row name="  prograde moon guide" value={distance(hill.progradeGuideM)} note="Domingos, Winter & Yokoyama 2006: 0.4895 r_H (1 − 1.0305 e)" />
    <Row name="  retrograde moon guide" value={distance(hill.retrogradeGuideM)} note="Domingos, Winter & Yokoyama 2006: 0.9309 r_H (1 − 1.0764 e)" />
    {hill.satellites.map(s => <Row key={s.bodyId} name={'  ' + names(s.bodyId)}
      value={SATELLITE_ZONE[s.zone] + (s.retrograde ? ' · retrograde' : '')}
      note={s.semiMajorAxisM === null ? undefined : 'a ' + distance(s.semiMajorAxisM) + ', apoapsis ' + distance(s.apoapsisM) + ', guide ' + distance(s.criticalAxisM)
        + '. Retrograde means a recorded inclination above 90° to the parent\'s reference plane, which may not be the host\'s orbital plane.'} />)}
  </>;
}

function RocheRows({ roche, names }: { roche: RocheLimits; names: (id: number) => string }) {
  if (roche.status === 'unavailable') return null;
  return <>
    {/* The host's bulk density is shown once, under Physical characteristics; cited here. */}
    {roche.reference.map(r => <Row key={r.label} name={'  ' + r.label + ' satellite (' + r.densityKgM3 + ' kg/m³, reference)'}
      value={distance(r.rigidM) + ' – ' + distance(r.fluidM)}
      note={'Rigid (1.26) to fluid (2.44) Roche limit; reference density, not body data. Host bulk density ' + sig(roche.hostDensityKgM3!) + ' kg/m³ (Physical characteristics).'} />)}
    {roche.satellites.map(s => <Row key={s.bodyId} name={'  ' + names(s.bodyId)} value={ROCHE_ZONE[s.zone]}
      note={s.rigidM === null ? undefined : 'density ' + sig(s.densityKgM3!) + ' kg/m³, limits ' + distance(s.rigidM) + ' – ' + distance(s.fluidM) + ', periapsis ' + distance(s.periapsisM)} />)}
  </>;
}

function PairRows({ influence, names }: { influence: PairInfluence; names: (id: number) => string }) {
  const { pair } = influence;
  const title = names(pair.primaryId) + ' + ' + names(pair.secondaryId);
  if (influence.status === 'unavailable' || influence.status === 'mass-inconsistent') {
    return <Row name={title} value={influence.status === 'mass-inconsistent' ? 'masses contradict the orbit' : 'not assessed'} note={influence.reasons.join('; ')} />;
  }
  const lag = influence.lagrange!;
  const sep = influence.separationM!;
  const p = lag.points;
  // Distances from the lighter body (at x = 1 - mu) for the collinear points.
  const fromLight = (x: number) => distance(Math.abs(x - (1 - lag.mu)) * sep);
  return <>
    <Row name={title} value={(pair.kind === 'barycentric' ? 'barycentric pair' : 'direct orbit') + (influence.status === 'approximate' ? ' · approximate' : '')}
      note={influence.reasons.join('; ') || undefined} />
    <Row name="  Separation · eccentricity" value={distance(sep) + ' · ' + influence.eccentricity!.toFixed(3)} />
    <Row name="  Mass fraction μ" value={sig(lag.mu)} />
    <Row name={'  Roche lobe of ' + names(pair.primaryId)} value={distance(influence.primaryLobeM)} note="Eggleton 1983 volume-equivalent radius (circular, synchronised)" />
    <Row name={'  Roche lobe of ' + names(pair.secondaryId)} value={distance(influence.secondaryLobeM)} note="Eggleton 1983 volume-equivalent radius (circular, synchronised)" />
    <Row name="  L1 · L2 from the lighter body" value={fromLight(p.L1[0]) + ' · ' + fromLight(p.L2[0])} note="Circular restricted three-body problem, exact roots" />
    <Row name="  L3 from the barycentre" value={distance(Math.abs(p.L3[0]) * sep)} />
    <Row name="  L4 / L5" value={lag.trojanStable ? '60° ahead/behind · linearly stable' : '60° ahead/behind · not stable (μ ≥ ' + sig(ROUTH_MASS_FRACTION, 3) + ')'}
      note="Routh criterion for the circular restricted problem; other bodies and eccentricity can still destabilise them" />
  </>;
}

/** Gravity, tidal limits and equilibrium points for one body. */
export function GravityZonesPanel({ tree, bodyId, utcMs, disclosure }: { tree: BodyTree; bodyId: number; utcMs: number; disclosure?: InspectorDisclosure }) {
  const open = disclosure?.open ?? true;
  const period = tree.nodes.get(bodyId)?.orbit.elements?.periodSec ?? 0;
  const step = Math.max(HOUR_MS, period * 1000 / 64);
  const sampleUtc = Math.floor(utcMs / step) * step;
  // Pull of every recorded mass at this body's physical position, and the tides
  // across it, only while open.
  const positions = useMemo(() => open ? positionsAt(tree, sampleUtc, 'linear', 1) : null, [open, tree, sampleUtc]);
  const field = useMemo(() => {
    const here = positions?.get(bodyId);
    return positions && here ? accelerationAt(tree, positions, here, bodyId) : null;
  }, [positions, tree, bodyId]);
  const tides = useMemo(() => positions ? tidalQuantities(tree, bodyId, positions) : [], [positions, tree, bodyId]);
  const analysis = useMemo(() => {
    const hill = hillSphere(tree, bodyId);
    const roche = rocheLimits(tree, bodyId);
    const pairs = twoBodyPairs(tree).filter(p => p.primaryId === bodyId || p.secondaryId === bodyId || (p.kind === 'barycentric' && p.parentId === bodyId))
      .map(p => pairInfluence(tree, p));
    return { hill, roche, pairs };
  }, [tree, bodyId]);
  const names = (id: number) => tree.nodes.get(id)?.name ?? 'Body ' + id;
  const { hill, roche, pairs } = analysis;
  const available = (hill.status !== 'unavailable' ? 1 : 0) + (roche.status === 'ok' ? 1 : 0) + pairs.filter(p => p.status !== 'unavailable').length;
  return <details className="inspector-group interaction-panel zone-panel" data-zone-panel="gravity" {...disclosure}>
    <summary>Gravity &amp; stability<span className="inspector-count">{available ? 'Approximate' : 'Unavailable'}</span></summary>
    <div className="inspector-group-content">
      <p className="interaction-regime">Analytic criteria from recorded masses and orbits. They show where gravity and tides dominate;
        they do not guarantee long-term stability, and orbits are unchanged.</p>
      <h4>Hill sphere</h4>
      <HillRows hill={hill} names={names} />
      {roche.status === 'ok' && <><h4>Tidal disruption (Roche limits)</h4><RocheRows roche={roche} names={names} /></>}
      <h4>Gravitational acceleration here</h4>
      {field && field.sources > 0 ? <>
        <Row name="Total (inertial)" value={sig(field.magnitude, 3) + ' m/s²'} note={'Vector sum of GM/r² from ' + field.sources + ' bodies with recorded mass and position, at the simulated time'} />
        <Row name="Strongest single pull" value={field.dominantId === null ? '—' : names(field.dominantId)} />
        {field.missing > 0 && <Row name="Not included" value={field.missing + ' bodies'} note="Mass or position unknown: the total is incomplete" />}
      </> : <Row name="Acceleration" value="unknown" note="This body's position at the simulated time is not recorded" />}
      {tides.length > 0 && <><h4>Tidal acceleration</h4>
        {tides.map(t => <Row key={t.id} name={t.label} value={t.display}
          note={[t.unavailableReason, t.formula + '.', t.applicability].filter(Boolean).join(' ')} />)}</>}
      {pairs.length > 0 && <h4>Two-body pairs (Roche lobes and Lagrange points)</h4>}
      {pairs.map(p => <PairRows key={p.pair.parentId + ':' + p.pair.secondaryId} influence={p} names={names} />)}
      <p className="interaction-disclaimer">Masses come from StellarMass / MassEM, sums of resolved pairs, or Kepler's third law where marked.
        Missing masses are never assumed. Values are physical and do not change with LOG or EXAG display.</p>
    </div>
  </details>;
}

const ZONE_ORDER: readonly ZoneClass[] = ['too-hot', 'optimistic-inner', 'conservative', 'optimistic-outer', 'too-cold'];

function instantText(zone: InstantZone): string {
  switch (zone.status) {
    case 'known': return ZONE_LABEL[zone.zone!];
    case 'lower-bound': return 'at least ' + ZONE_LABEL[zone.recordedStarsZone!].toLowerCase() + ' (more light possible)';
    case 'outside-model': return 'outside the model';
    case 'no-light': return 'no starlight';
    default: return 'unknown';
  }
}

function ExposureRows({ exposure, names }: { exposure: OrbitExposure; names: (id: number) => string }) {
  if (exposure.status === 'unavailable' || !exposure.fractions) {
    return <Row name="Orbit exposure" value="not assessed" note={exposure.reasons.join('; ') || undefined} />;
  }
  const span = exposure.spanSec === null ? 'one orbit' : sig(exposure.spanSec / 86400) + ' d';
  return <>
    <Row name="Method" value={exposure.method === 'single-star-geometry' ? 'single star, orbit geometry (' + exposure.samples + ' samples)'
      : exposure.method === 'host-star-only' ? 'host star only (colder limit), ' + exposure.samples + ' samples'
        : 'physical ephemeris, ' + exposure.samples + ' samples over ' + span} note={exposure.reasons.join('; ') || undefined} />
    {exposure.status === 'partial' && <Row name="Coverage" value={pct(exposure.coverage) + ' of samples classified'} />}
    <Row name="Flux range" value={sig(exposure.minEarthFluxes!, 3) + ' – ' + sig(exposure.maxEarthFluxes!, 3) + ' × Earth'} />
    {ZONE_ORDER.filter(z => exposure.fractions![z] > 0).map(z => <Row key={z} name={'  ' + ZONE_LABEL[z]} value={pct(exposure.fractions![z])} />)}
    {exposure.transitions.slice(0, 6).map((t, i) => <Row key={i} name={'  ' + (t.utcMs === null ? 'at mean anomaly ' + Math.round(t.meanAnomalyDeg) + '°' : new Date(t.utcMs).toISOString().slice(0, 16).replace('T', ' ') + ' UTC')}
      value={ZONE_LABEL[t.from].split(' (')[0] + ' → ' + ZONE_LABEL[t.to].split(' (')[0]} note={names(exposure.bodyId)} />)}
    {exposure.transitions.length > 6 && <Row name="  …" value={exposure.transitions.length - 6 + ' more crossings'} />}
  </>;
}


/** Habitable-zone boundaries (stars) or exposure (planets and moons). */
export function HabitableZonePanel({ tree, bodyId, utcMs, disclosure }: { tree: BodyTree; bodyId: number; utcMs: number; disclosure?: InspectorDisclosure }) {
  const node = tree.nodes.get(bodyId);
  const open = disclosure?.open ?? true;
  const step = Math.max(HOUR_MS, (node?.orbit.elements?.periodSec ?? 0) * 1000 / 16);
  const startUtc = Math.floor(utcMs / step) * step;
  const star = useMemo(() => node?.kind === 'Star' ? systemSources(tree).find(s => s.id === bodyId) ?? null : null, [tree, bodyId, node]);
  const instant = useMemo(() => node?.kind === 'Planet' ? bodyZoneAt(tree, bodyId, utcMs) : null, [tree, bodyId, node, utcMs]);
  // Sampling the orbit is the expensive part: only while the panel is open.
  const exposure = useMemo(() => open && node?.kind === 'Planet' ? orbitExposure(tree, bodyId, startUtc) : null, [open, tree, bodyId, node, startUtc]);
  if (!node || (node.kind !== 'Star' && node.kind !== 'Planet')) return null;
  const names = (id: number) => tree.nodes.get(id)?.name ?? 'Body ' + id;
  const starZone = star ? starHabitableZone(star) : null;
  const terraform = recordedTerraformState(tree, bodyId);
  const badge = starZone ? (starZone.status === 'ok' ? 'Model' : 'Outside model')
    : instant ? (instant.status === 'known' ? 'Model' : instant.status === 'lower-bound' ? 'Lower bound' : 'Unavailable') : 'Unavailable';
  return <details className="inspector-group interaction-panel zone-panel" data-zone-panel="habitable" {...disclosure}>
    <summary>Habitable-zone exposure<span className="inspector-count">{badge}</span></summary>
    <div className="inspector-group-content">
      <p className="interaction-regime">Stellar-flux limits from a published climate model. Being inside them does not mean
        liquid water, an atmosphere or life.</p>
      {starZone && <>
        <h4>This star alone</h4>
        {/* Luminosity is shown once, under Physical characteristics; cited in the boundary notes. */}
        {starZone.status === 'ok' ? HZ_BOUNDARIES.map(b => <Row key={b} name={HZ_BOUNDARY_LABEL[b]} value={distance(starZone.distancesM![b])}
          note={'From the bolometric luminosity ' + sig(starZone.luminositySolar!) + ' L☉ (Physical characteristics)'} />)
          : <Row name="Boundaries" value="not computed" note={starZone.reason ?? undefined} />}
        <Row name="Note" value="Other stars in the system add light" note="Planet panels combine every star with spectral weighting" />
      </>}
      {instant && <>
        <h4>Now (simulated UTC)</h4>
        {/* Total starlight is shown once, under Environment & surface; cited here. */}
        <Row name="Zone" value={instantText(instant)}
          note={[instant.reason, 'Total starlight now: ' + sig(instant.flux.earthFluxes, 3) + ' × Earth (see Environment & surface)'].filter(Boolean).join('. ')} />
        <h4>Over the orbit</h4>
        {exposure && <ExposureRows exposure={exposure} names={names} />}
        <h4>Elite's record</h4>
        <Row name="TerraformState (recorded)" value={terraform ?? 'not recorded'} note="Elite's own classification; independent of this model" />
      </>}
      <h4>Model</h4>
      <Row name="Boundaries" value={HZ_MODEL} note={'Valid for stars between ' + HZ_TEFF_MIN_K + ' and ' + HZ_TEFF_MAX_K + ' K; never extrapolated'} />
      {node.kind === 'Planet' && <Row name="Inner conservative limit" value={massVariantText(recordedPlanetMass(tree, bodyId))} />}
      <Row name="Several stars" value="spectrally weighted flux" note="Haghighipour & Kaltenegger 2013: Σ F_i / S_eff(T_i)" />
      <p className="interaction-disclaimer">Geometric flux only: no albedo, clouds, atmosphere, tidal or internal heating. Recorded geometry only; illustrative positions are never used.</p>
    </div>
  </details>;
}
