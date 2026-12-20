import { orbitPlaneNormal } from './gravityZones.ts';
import { solveKepler } from './kepler.ts';
import { SOLAR_REFERENCE, STEFAN_BOLTZMANN, computeSystemIllumination, systemSources } from './stellarRadiometry.ts';
import type { StellarSourceFacts, TargetIllumination } from './stellarRadiometry.ts';
import { numberField, textField } from './types.ts';
import type { BodyTree, Vector3 } from './types.ts';

/**
 * Model-dependent habitable-zone (HZ) boundaries and orbital
 * exposure (pure, renderer-independent; never changes an orbit or a light).
 *
 * Boundaries: Kopparapu et al. (2014, ApJL 787, L29), 1-D cloud-free climate
 * model for an Earth-mass planet with an N2-CO2-H2O atmosphere:
 *   S_eff(T) = S_eff,sun + a T* + b T*^2 + c T*^3 + d T*^4,  T* = T_eff - 5780 K,
 * valid for 2600 K <= T_eff <= 7200 K. S_eff is the stellar flux at the
 * boundary in units of the present Earth flux; d = sqrt((L/L_sun) / S_eff) AU.
 * Conservative zone: runaway greenhouse (inner) to maximum greenhouse
 * (outer). Optimistic zone: recent Venus to early Mars (empirical limits).
 * Stars outside the T_eff range are reported as outside the model: the
 * polynomial is NEVER extrapolated (white dwarfs, neutron stars, Wolf-Rayet,
 * O/B stars, L/T/Y dwarfs, giants hotter or cooler than the fit).
 *
 * Luminosity: L = 4 pi R^2 sigma T^4 from the recorded Radius and
 * SurfaceTemperature (`stellarRadiometry.ts`); journal `Luminosity` is a
 * class, not watts, and AbsoluteMagnitude is not used.
 *
 * Several stars: spectrally weighted flux (Haghighipour & Kaltenegger 2013,
 * ApJ 777, 166): a boundary b is crossed where
 *   W_b = sum_i F_i / (S_earth S_eff,b(T_i)) = 1,
 * F_i the bolometric irradiance from star i at the planet (inverse square,
 * physical positions only). W_b > 1 means hotter than boundary b.
 *
 * Zone membership is a GEOMETRIC flux criterion. It does not say that a
 * world has liquid water, an atmosphere or life, does not include the
 * body's own albedo, atmosphere, tidal or internal heat, and is independent
 * of Elite's recorded TerraformState, which is reported separately.
 */

export type HzBoundary = 'recentVenus' | 'runawayGreenhouse' | 'maximumGreenhouse' | 'earlyMars';
export const HZ_BOUNDARIES: readonly HzBoundary[] = ['recentVenus', 'runawayGreenhouse', 'maximumGreenhouse', 'earlyMars'];
export const HZ_BOUNDARY_LABEL: Readonly<Record<HzBoundary, string>> = {
  recentVenus: 'Recent Venus (optimistic inner)',
  runawayGreenhouse: 'Runaway greenhouse (conservative inner)',
  maximumGreenhouse: 'Maximum greenhouse (conservative outer)',
  earlyMars: 'Early Mars (optimistic outer)'
};

/** Kopparapu et al. (2014) Table 1, 1 Earth-mass planet: [S_eff,sun, a, b, c, d]. */
export const KOPPARAPU_2014: Readonly<Record<HzBoundary, readonly [number, number, number, number, number]>> = {
  recentVenus: [1.776, 2.136e-4, 2.533e-8, -1.332e-11, -3.097e-15],
  runawayGreenhouse: [1.107, 1.332e-4, 1.580e-8, -8.308e-12, -1.931e-15],
  maximumGreenhouse: [0.356, 6.171e-5, 1.698e-9, -3.198e-12, -5.575e-16],
  earlyMars: [0.320, 5.547e-5, 1.526e-9, -2.874e-12, -5.011e-16]
};
/** Kopparapu et al. (2014) runaway-greenhouse fits for 0.1 and 5 Earth masses (inner edge only; the paper gives
 * no mass dependence for the other limits). */
export const KOPPARAPU_2014_RUNAWAY_BY_MASS: Readonly<Record<'0.1' | '5', readonly [number, number, number, number, number]>> = {
  '0.1': [0.990, 1.209e-4, 1.404e-8, -7.418e-12, -1.713e-15],
  '5': [1.188, 1.433e-4, 1.707e-8, -8.968e-12, -2.084e-15]
};
export const HZ_MASS_MIN_EM = 0.1;
export const HZ_MASS_MAX_EM = 5;
export const HZ_MODEL = 'Kopparapu et al. 2014';
export const HZ_TEFF_MIN_K = 2600;
export const HZ_TEFF_MAX_K = 7200;
/** Nominal solar luminosity 4 pi R^2 sigma T^4 with the IAU 2015 B3 nominal R and T (= 3.828e26 W). */
export const SOLAR_LUMINOSITY_W = 4 * Math.PI * SOLAR_REFERENCE.radiusM ** 2 * STEFAN_BOLTZMANN * SOLAR_REFERENCE.temperatureK ** 4;
/** Present Earth flux S_earth = L_sun / (4 pi AU^2), W/m^2 (~1361). */
export const EARTH_FLUX_WM2 = SOLAR_LUMINOSITY_W / (4 * Math.PI * SOLAR_REFERENCE.astronomicalUnitM ** 2);
/** Out-of-model stars may supply at most this share of the flux before the zone becomes outside-model. */
export const OUT_OF_MODEL_FLUX_LIMIT = 0.01;
/** Orbit-exposure sampling bounds. */
export const EXPOSURE_SAMPLES = 720;
export const EXPOSURE_MAX_SPAN_SEC = 100 * 365.25 * 86_400;

const poly = ([s, a, b, c, d]: readonly [number, number, number, number, number], t: number) => s + t * (a + t * (b + t * (c + t * d)));

/**
 * Effective flux at a boundary (Earth = 1), or null outside 2600-7200 K.
 * With a recorded planet mass in 0.1-5 Earth masses the runaway-greenhouse
 * limit follows the paper's mass fits, interpolated linearly in log mass
 * between the published 0.1, 1 and 5 Earth-mass curves (an interpolation
 * choice; the paper tabulates only those three). Other masses, or no planet
 * (overlay contours, a star's own panel), use the 1 Earth-mass fits.
 */
export function boundaryFlux(boundary: HzBoundary, temperatureK: number, planetMassEM: number | null = null): number | null {
  if (!(temperatureK >= HZ_TEFF_MIN_K && temperatureK <= HZ_TEFF_MAX_K)) return null;
  const t = temperatureK - 5780;
  const earth = poly(KOPPARAPU_2014[boundary], t);
  if (boundary !== 'runawayGreenhouse' || planetMassEM === null || !(planetMassEM >= HZ_MASS_MIN_EM && planetMassEM <= HZ_MASS_MAX_EM)) return earth;
  const m = Math.log(planetMassEM);
  if (planetMassEM <= 1) {
    const low = poly(KOPPARAPU_2014_RUNAWAY_BY_MASS['0.1'], t);
    return low + (earth - low) * (m - Math.log(0.1)) / -Math.log(0.1);
  }
  const high = poly(KOPPARAPU_2014_RUNAWAY_BY_MASS['5'], t);
  return earth + (high - earth) * m / Math.log(5);
}

/** How the inner conservative limit was chosen for a planet mass (inspector text). */
export function massVariantText(planetMassEM: number | null): string {
  if (planetMassEM === null) return '1 M⊕ fits (no recorded mass)';
  if (planetMassEM < HZ_MASS_MIN_EM || planetMassEM > HZ_MASS_MAX_EM) return '1 M⊕ fits (recorded mass outside the 0.1–5 M⊕ fits)';
  return 'runaway limit for ' + Number(planetMassEM.toPrecision(3)) + ' M⊕ (log-mass interpolation of the 0.1/1/5 M⊕ fits)';
}

export type StarZoneStatus = 'ok' | 'outside-model' | 'no-light' | 'unavailable';
export interface StarHabitableZone {
  starId: number;
  status: StarZoneStatus;
  luminosityW: number | null;
  luminositySolar: number | null;
  temperatureK: number | null;
  /** Boundary distances (m) for this star alone; null unless `ok`. */
  distancesM: Readonly<Record<HzBoundary, number>> | null;
  reason: string | null;
}

/** Circumstellar boundaries for one star in isolation. */
export function starHabitableZone(source: StellarSourceFacts): StarHabitableZone {
  const base = { starId: source.id, luminosityW: source.luminosityW, temperatureK: source.temperatureK,
    luminositySolar: source.luminosityW === null ? null : source.luminosityW / SOLAR_LUMINOSITY_W, distancesM: null };
  if (source.kind === 'black-hole') return { ...base, status: 'no-light', reason: 'Black hole: no photospheric light' };
  if (source.kind !== 'luminous') return { ...base, status: 'unavailable', reason: source.reason };
  const t = source.temperatureK!;
  if (t < HZ_TEFF_MIN_K || t > HZ_TEFF_MAX_K) {
    return { ...base, status: 'outside-model', reason: 'Surface temperature ' + Math.round(t) + ' K is outside the model range ' + HZ_TEFF_MIN_K + '–' + HZ_TEFF_MAX_K + ' K' };
  }
  const distance = (b: HzBoundary) => Math.sqrt(source.luminosityW! / (4 * Math.PI * EARTH_FLUX_WM2 * boundaryFlux(b, t)!));
  return { ...base, status: 'ok', reason: null, distancesM: {
    recentVenus: distance('recentVenus'), runawayGreenhouse: distance('runawayGreenhouse'),
    maximumGreenhouse: distance('maximumGreenhouse'), earlyMars: distance('earlyMars') } };
}

// ---------------------------------------------------------------------------
// Weighted flux at a body or a point
// ---------------------------------------------------------------------------

export type ZoneClass = 'too-hot' | 'optimistic-inner' | 'conservative' | 'optimistic-outer' | 'too-cold';
export const ZONE_LABEL: Readonly<Record<ZoneClass, string>> = {
  'too-hot': 'Inside the recent-Venus limit (hotter)',
  'optimistic-inner': 'Optimistic zone, inner edge',
  conservative: 'Conservative zone',
  'optimistic-outer': 'Optimistic zone, outer edge',
  'too-cold': 'Beyond the early-Mars limit (colder)'
};

/** W_b for each boundary: > 1 means hotter than the boundary. */
export type ZoneIndices = Readonly<Record<HzBoundary, number>>;

export function classify(indices: ZoneIndices): ZoneClass {
  if (indices.recentVenus > 1) return 'too-hot';
  if (indices.runawayGreenhouse > 1) return 'optimistic-inner';
  if (indices.maximumGreenhouse >= 1) return 'conservative';
  if (indices.earlyMars >= 1) return 'optimistic-outer';
  return 'too-cold';
}

/** One star's flux at the target; the minimal input of the weighting. */
export interface FluxTerm { temperatureK: number; fluxWm2: number }

export interface WeightedFlux {
  /** In-model indices; null when no in-model star contributes. */
  indices: ZoneIndices | null;
  inModelFluxWm2: number;
  outOfModelFluxWm2: number;
  /** Total recorded flux in units of the present Earth flux. */
  earthFluxes: number;
}

/** Spectrally weighted indices from per-star flux terms. */
export function weightFlux(terms: readonly FluxTerm[], planetMassEM: number | null = null): WeightedFlux {
  const w = { recentVenus: 0, runawayGreenhouse: 0, maximumGreenhouse: 0, earlyMars: 0 };
  let inModel = 0, outOfModel = 0;
  for (const term of terms) {
    if (!(term.fluxWm2 > 0)) continue;
    const seffInner = boundaryFlux('recentVenus', term.temperatureK);
    if (seffInner === null) { outOfModel += term.fluxWm2; continue; }
    inModel += term.fluxWm2;
    for (const b of HZ_BOUNDARIES) w[b] += term.fluxWm2 / (EARTH_FLUX_WM2 * boundaryFlux(b, term.temperatureK, planetMassEM)!);
  }
  return { indices: inModel > 0 ? w : null, inModelFluxWm2: inModel, outOfModelFluxWm2: outOfModel,
    earthFluxes: (inModel + outOfModel) / EARTH_FLUX_WM2 };
}

export type ExposureStatus = 'known' | 'lower-bound' | 'outside-model' | 'no-light' | 'unknown';
export interface InstantZone {
  status: ExposureStatus;
  /** Classification; for `lower-bound` only `too-hot` is certain, so others give null. */
  zone: ZoneClass | null;
  /** The zone the recorded stars alone give (more light can only make it hotter). */
  recordedStarsZone: ZoneClass | null;
  flux: WeightedFlux;
  reason: string | null;
}

function zoneOf(flux: WeightedFlux, gaps: number, noLightOnly: boolean): InstantZone {
  const total = flux.inModelFluxWm2 + flux.outOfModelFluxWm2;
  if (total > 0 && flux.outOfModelFluxWm2 / total > OUT_OF_MODEL_FLUX_LIMIT) {
    return { status: 'outside-model', zone: null, recordedStarsZone: null, flux,
      reason: Math.round(100 * flux.outOfModelFluxWm2 / total) + ' % of the light comes from stars outside the model range' };
  }
  if (!flux.indices) {
    if (gaps > 0) return { status: 'unknown', zone: null, recordedStarsZone: null, flux, reason: 'No star with resolvable light' };
    return { status: noLightOnly ? 'no-light' : 'unknown', zone: null, recordedStarsZone: null, flux,
      reason: noLightOnly ? 'No starlight reaches this body' : 'No star with resolvable light' };
  }
  const recorded = classify(flux.indices);
  if (gaps > 0) {
    // Missing stars can only add flux: "too hot" survives, everything else is a lower bound.
    return { status: recorded === 'too-hot' ? 'known' : 'lower-bound', zone: recorded === 'too-hot' ? recorded : null,
      recordedStarsZone: recorded, flux, reason: gaps + ' star(s) without resolvable light: the zone could be warmer' };
  }
  return { status: 'known', zone: recorded, recordedStarsZone: recorded, flux, reason: null };
}

/** Zone of a body from one physical illumination solve (recorded geometry only; estimated lighting for unscanned barycentres is ignored). */
/** Recorded MassEM of a planet or moon (the runaway-limit mass variant), else null. */
export function recordedPlanetMass(tree: BodyTree, bodyId: number): number | null {
  const node = tree.nodes.get(bodyId);
  const m = node?.kind === 'Planet' ? numberField(node.scan, 'MassEM') : null;
  return m !== null && m > 0 && Number.isFinite(m) ? m : null;
}

export function zoneFromIllumination(tree: BodyTree, illumination: TargetIllumination): InstantZone {
  const sources = new Map(systemSources(tree).map(s => [s.id, s]));
  const terms: FluxTerm[] = [];
  let gaps = 0;
  for (const c of illumination.contributions) {
    if (c.status === 'contributing') terms.push({ temperatureK: sources.get(c.sourceId)!.temperatureK!, fluxWm2: c.bolometricWm2 });
    else if (c.status !== 'black-hole') gaps++;
  }
  return zoneOf(weightFlux(terms, recordedPlanetMass(tree, illumination.targetId)), gaps, illumination.contributions.length > 0 && illumination.contributions.every(c => c.status === 'black-hole'));
}

/** Instantaneous zone of a body at simulated UTC. */
export function bodyZoneAt(tree: BodyTree, bodyId: number, utcMs: number): InstantZone {
  return zoneFromIllumination(tree, computeSystemIllumination(tree, utcMs, bodyId));
}

/**
 * Indices at an arbitrary point (overlay contours): every luminous star with
 * a physical position; returns null where a missing star could change the
 * answer or the point lies inside a photosphere.
 */
export function zoneIndicesAtPoint(tree: BodyTree, positions: ReadonlyMap<number, Vector3 | null>, point: Vector3): WeightedFlux | null {
  const terms: FluxTerm[] = [];
  for (const source of systemSources(tree)) {
    if (source.kind === 'black-hole') continue;
    const pos = positions.get(source.id) ?? null;
    if (source.kind !== 'luminous' || !pos) return null;
    const d = Math.hypot(pos.x - point.x, pos.y - point.y, pos.z - point.z);
    if (!(d > source.radiusM!)) return null;
    const ratio = source.radiusM! / d;
    terms.push({ temperatureK: source.temperatureK!, fluxWm2: source.exitanceWm2! * ratio * ratio });
  }
  return weightFlux(terms);
}

// ---------------------------------------------------------------------------
// Orbital exposure
// ---------------------------------------------------------------------------

export interface ZoneTransition { utcMs: number | null; meanAnomalyDeg: number; from: ZoneClass; to: ZoneClass }
export type ExposureMethod = 'single-star-geometry' | 'sampled-ephemeris' | 'host-star-only';
export interface OrbitExposure {
  bodyId: number;
  method: ExposureMethod | null;
  status: 'ok' | 'partial' | 'unavailable';
  /** Time fractions per zone over the sampled span (sum 1 over classified samples). */
  fractions: Readonly<Record<ZoneClass, number>> | null;
  /** Classified samples / all samples. */
  coverage: number;
  minEarthFluxes: number | null;
  maxEarthFluxes: number | null;
  /** Sampled span (s) and sample count. */
  spanSec: number | null;
  samples: number;
  startUtcMs: number | null;
  transitions: ZoneTransition[];
  reasons: string[];
}

const emptyFractions = (): Record<ZoneClass, number> => ({ 'too-hot': 0, 'optimistic-inner': 0, conservative: 0, 'optimistic-outer': 0, 'too-cold': 0 });

function luminousSources(tree: BodyTree): StellarSourceFacts[] {
  return systemSources(tree).filter(s => s.kind !== 'black-hole');
}

/**
 * Time spent in each zone over one orbit.
 * - `single-star-geometry`: the body orbits the system's only star, which is
 *   in-model; flux depends only on r = a (1 - e cos E), so the time fractions
 *   follow from uniform mean-anomaly samples without any phase. Transition
 *   times are given only when the phase is recorded.
 * - `sampled-ephemeris`: otherwise, the full physical illumination is
 *   sampled over the longest period in the body's ancestor chain (bounded),
 *   which needs recorded phases for every body involved.
 */
export function orbitExposure(tree: BodyTree, bodyId: number, startUtcMs: number, samples = EXPOSURE_SAMPLES): OrbitExposure {
  const node = tree.nodes.get(bodyId);
  const out = (reasons: string[]): OrbitExposure => ({ bodyId, method: null, status: 'unavailable', fractions: null, coverage: 0,
    minEarthFluxes: null, maxEarthFluxes: null, spanSec: null, samples: 0, startUtcMs: null, transitions: [], reasons });
  if (!node) return out(['Body not in this system']);
  if (node.kind === 'Star') return out(['Stars are not assessed']);
  const lit = luminousSources(tree);
  const host = node.parentId === null ? undefined : lit.find(s => s.id === node.parentId);
  const geometry = node.orbit.geometry;
  const geometryExposure = (): OrbitExposure | null => {
    if (!host || host.kind !== 'luminous' || !geometry) return null;
    const zone = starHabitableZone(host);
    if (zone.status !== 'ok') return out([zone.reason ?? 'Host star outside the model']);
    const fractions = emptyFractions(), transitions: ZoneTransition[] = [];
    const { semiMajorAxis: a, eccentricity: e } = geometry;
    const planetMass = recordedPlanetMass(tree, bodyId);
    let min = Infinity, max = -Infinity;
    const classes: ZoneClass[] = [];
    for (let i = 0; i < samples; i++) {
      const meanAnomaly = 2 * Math.PI * (i + 0.5) / samples;
      const r = a * (1 - e * Math.cos(solveKepler(meanAnomaly, e)));
      const w = weightFlux([{ temperatureK: host.temperatureK!, fluxWm2: host.luminosityW! / (4 * Math.PI * r * r) }], planetMass);
      const cls = classify(w.indices!);
      classes.push(cls);
      fractions[cls]++;
      min = Math.min(min, w.earthFluxes); max = Math.max(max, w.earthFluxes);
    }
    for (const k of Object.keys(fractions) as ZoneClass[]) fractions[k] /= samples;
    // Crossings between consecutive samples, including the wrap from the last to the first.
    const elements = node.orbit.elements;
    const nowDeg = elements ? elements.meanAnomalyDeg + 360 * ((startUtcMs - elements.epochMs) / 1000) / elements.periodSec : 0;
    for (let i = 0; i < samples; i++) {
      const from = classes[i], to = classes[(i + 1) % samples];
      if (from === to) continue;
      const deg = 360 * ((i + 1) % samples) / samples;
      const utcMs = elements ? startUtcMs + (((deg - nowDeg) % 360 + 360) % 360) / 360 * elements.periodSec * 1000 : null;
      transitions.push({ utcMs, meanAnomalyDeg: deg, from, to });
    }
    if (elements) transitions.sort((x, y) => x.utcMs! - y.utcMs!);
    return { bodyId, method: 'single-star-geometry', status: 'ok', fractions, coverage: 1, minEarthFluxes: min, maxEarthFluxes: max,
      spanSec: elements?.periodSec ?? numberField(node.scan, 'OrbitalPeriod'), samples, startUtcMs: elements ? startUtcMs : null,
      transitions, reasons: elements ? [] : ['Phase not recorded: time fractions only, no entry/exit dates'] };
  };
  if (lit.length === 1) { const single = geometryExposure(); if (single) return single; }
  // Several stars whose relative positions are unknown: the host star alone is a
  // LOWER BOUND on the light (other stars can only add flux), flagged as such.
  const hostOnly = (reasons: string[]): OrbitExposure => {
    const single = lit.length > 1 ? geometryExposure() : null;
    if (!single || single.status === 'unavailable') return out(reasons);
    return { ...single, method: 'host-star-only', status: 'partial',
      reasons: [...reasons, 'Host star only: ' + (lit.length - 1) + ' other star(s) not included, so the zones shown are colder limits', ...single.reasons] };
  };
  // Multi-star (or moon, or barycentric host): sample the physical ephemeris.
  let span = 0;
  for (let id: number | null = bodyId, guard = 0; id !== null && guard < 32; guard++) {
    const n = tree.nodes.get(id);
    if (!n) break;
    const p = n.orbit.elements?.periodSec;
    if (p && p > span) span = p;
    id = n.parentId;
  }
  if (!(span > 0)) return hostOnly(['No recorded orbital period with phase in this body\'s chain']);
  const reasons: string[] = [];
  if (span > EXPOSURE_MAX_SPAN_SEC) { span = EXPOSURE_MAX_SPAN_SEC; reasons.push('Span limited to 100 years'); }
  const fractions = emptyFractions(), transitions: ZoneTransition[] = [];
  let classified = 0, min = Infinity, max = -Infinity, previous: ZoneClass | null = null;
  const reasonCounts = new Map<string, number>();
  for (let i = 0; i < samples; i++) {
    const utc = startUtcMs + span * 1000 * i / samples;
    const zone = bodyZoneAt(tree, bodyId, utc);
    if (zone.status !== 'known' || !zone.zone) {
      if (zone.reason) reasonCounts.set(zone.reason.replace(/^\d+/, 'N'), (reasonCounts.get(zone.reason.replace(/^\d+/, 'N')) ?? 0) + 1);
      previous = null;
      continue;
    }
    classified++;
    fractions[zone.zone]++;
    min = Math.min(min, zone.flux.earthFluxes); max = Math.max(max, zone.flux.earthFluxes);
    if (previous !== null && previous !== zone.zone) transitions.push({ utcMs: utc, meanAnomalyDeg: NaN, from: previous, to: zone.zone });
    previous = zone.zone;
  }
  for (const [reason, count] of reasonCounts) reasons.push(reason + ' (' + count + ' of ' + samples + ' samples)');
  if (!classified) {
    const fallback = hostOnly(reasons.length ? reasons : ['No sample could be classified']);
    return fallback.status === 'unavailable' ? { ...fallback, method: 'sampled-ephemeris', spanSec: span, samples, startUtcMs } : fallback;
  }
  for (const k of Object.keys(fractions) as ZoneClass[]) fractions[k] /= classified;
  return { bodyId, method: 'sampled-ephemeris', status: classified === samples ? 'ok' : 'partial', fractions, coverage: classified / samples,
    minEarthFluxes: min, maxEarthFluxes: max, spanSec: span, samples, startUtcMs, transitions, reasons };
}

// ---------------------------------------------------------------------------
// Overlay contours
// ---------------------------------------------------------------------------

/**
 * Bodies whose planets an HZ contour describes: stars, and barycentres with
 * at least one star below them, that have a planet child with recorded
 * orbit geometry (the contour lies in that orbit's plane).
 */
export function habitableZoneHosts(tree: BodyTree): number[] {
  const hasStarBelow = (id: number, depth = 0): boolean => {
    const n = tree.nodes.get(id);
    if (!n || depth > 32) return false;
    return n.kind === 'Star' || n.children.some(c => hasStarBelow(c, depth + 1));
  };
  return [...tree.nodes.values()].filter(n => (n.kind === 'Star' || (n.kind === 'Barycentre' && hasStarBelow(n.id)))
    && n.children.some(c => { const child = tree.nodes.get(c); return child?.kind === 'Planet' && !!child.orbit.geometry; }))
    .map(n => n.id).sort((a, b) => a - b);
}

export type ContourStatus = 'ok' | 'lower-bound' | 'unavailable';
export interface ZoneContour {
  hostId: number;
  status: ContourStatus;
  /** Per boundary, one physical offset from the host (m) per azimuth, or null where undefined. */
  boundaries: Readonly<Record<HzBoundary, readonly (Vector3 | null)[]>>;
  /** Stars without resolvable light or position: drawn boundaries are inner bounds. */
  gaps: number;
  /** Azimuth samples dropped because out-of-model stars supply more than 1 % of the light there. */
  outOfModelSamples: number;
  reasons: string[];
}

const CONTOUR_GROWTH = 1.25;
const CONTOUR_MAX_M = 1e16;

/**
 * Instantaneous, spectrally weighted HZ boundaries around `hostId` in the
 * plane of its first planet's orbit (lowest BodyID with geometry): for each
 * azimuth the first radius beyond the host's own stars where W_b = 1 (march
 * outward, then bisect in log radius). Geometric flux contours from every
 * star with recorded Radius, SurfaceTemperature and physical position; the
 * 1 Earth-mass fits (no planet is implied). `positions` must be physical
 * (`positionsAt(..., 'linear', 1)`).
 */
export function habitableZoneContours(tree: BodyTree, hostId: number, positions: ReadonlyMap<number, Vector3 | null>, samples = 96): ZoneContour {
  const empty = { recentVenus: [], runawayGreenhouse: [], maximumGreenhouse: [], earlyMars: [] };
  const fail = (reason: string): ZoneContour => ({ hostId, status: 'unavailable', boundaries: empty, gaps: 0, outOfModelSamples: 0, reasons: [reason] });
  const host = tree.nodes.get(hostId);
  let centre = positions.get(hostId) ?? null;
  if (!host) return fail('Host not in this system');
  if (!centre) {
    // A star whose place relative to the others is unknown: draw its own zone
    // as a lower bound (other stars can only add light) at its own origin.
    if (host.kind !== 'Star') return fail('Host position unknown');
    centre = { x: 0, y: 0, z: 0 };
    positions = new Map([[hostId, centre]]);
  }
  const planet = host.children.map(id => tree.nodes.get(id)).filter(n => n?.kind === 'Planet' && n.orbit.geometry).sort((a, b) => a!.id - b!.id)[0];
  const normal = planet ? orbitPlaneNormal(planet.orbit.geometry!) : null;
  if (!normal) return fail('No planet orbit to define the plane');
  // Per star: inverse boundary fluxes 1 / (S_earth S_eff,b(T)), constant for the whole contour.
  const lit: { pos: Vector3; exitance: number; r: number; k: Record<HzBoundary, number> | null }[] = [];
  let gaps = 0;
  for (const source of systemSources(tree)) {
    if (source.kind === 'black-hole') continue;
    const pos = positions.get(source.id) ?? null;
    if (source.kind !== 'luminous' || !pos) { gaps++; continue; }
    const t = source.temperatureK!;
    const k = boundaryFlux('recentVenus', t) === null ? null : {
      recentVenus: 1 / (EARTH_FLUX_WM2 * boundaryFlux('recentVenus', t)!), runawayGreenhouse: 1 / (EARTH_FLUX_WM2 * boundaryFlux('runawayGreenhouse', t)!),
      maximumGreenhouse: 1 / (EARTH_FLUX_WM2 * boundaryFlux('maximumGreenhouse', t)!), earlyMars: 1 / (EARTH_FLUX_WM2 * boundaryFlux('earlyMars', t)!) };
    lit.push({ pos, exitance: source.exitanceWm2!, r: source.radiusM!, k });
  }
  if (!lit.some(s => s.k)) return fail('No star in the model range (' + HZ_TEFF_MIN_K + '–' + HZ_TEFF_MAX_K + ' K) with recorded light');
  // Start beyond every star belonging to this host (its own photosphere for a star).
  const below = new Set<number>();
  const collect = (id: number, depth = 0) => { if (depth > 32) return; below.add(id); for (const c of tree.nodes.get(id)?.children ?? []) collect(c, depth + 1); };
  collect(hostId);
  let r0 = 0;
  for (const source of systemSources(tree)) {
    if (!below.has(source.id)) continue;
    const pos = positions.get(source.id);
    if (!pos) continue;
    const reach = Math.hypot(pos.x - centre.x, pos.y - centre.y, pos.z - centre.z) * 1.05 + 2 * (source.radiusM ?? 0);
    r0 = Math.max(r0, reach);
  }
  if (!(r0 > 0)) r0 = 1e6;
  // In-plane basis.
  const ref = Math.abs(normal.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  let u = { x: normal.y * ref.z - normal.z * ref.y, y: normal.z * ref.x - normal.x * ref.z, z: normal.x * ref.y - normal.y * ref.x };
  const ul = Math.hypot(u.x, u.y, u.z);
  u = { x: u.x / ul, y: u.y / ul, z: u.z / ul };
  const v = { x: normal.y * u.z - normal.z * u.y, y: normal.z * u.x - normal.x * u.z, z: normal.x * u.y - normal.y * u.x };
  /** W_b at radius r along dir; NaN inside a photosphere. `outside` receives the out-of-model share. */
  let outsideShare = 0;
  const weight = (dir: Vector3, r: number, b: HzBoundary): number => {
    const px = centre.x + dir.x * r, py = centre.y + dir.y * r, pz = centre.z + dir.z * r;
    let w = 0, outside = 0, total = 0;
    for (const s of lit) {
      const dx = s.pos.x - px, dy = s.pos.y - py, dz = s.pos.z - pz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (!(d2 > s.r * s.r)) return NaN;
      const f = s.exitance * s.r * s.r / d2;
      total += f;
      if (s.k) w += f * s.k[b]; else outside += f;
    }
    outsideShare = total > 0 ? outside / total : 0;
    return w;
  };
  const boundaries: Record<HzBoundary, (Vector3 | null)[]> = { recentVenus: [], runawayGreenhouse: [], maximumGreenhouse: [], earlyMars: [] };
  let outOfModelSamples = 0;
  for (let i = 0; i < samples; i++) {
    const a = 2 * Math.PI * i / samples, c = Math.cos(a), sn = Math.sin(a);
    const dir = { x: u.x * c + v.x * sn, y: u.y * c + v.y * sn, z: u.z * c + v.z * sn };
    let dropped = false;
    // Boundaries lie at increasing radii (recent Venus innermost): each march starts where the previous one ended.
    let start = r0;
    for (const b of HZ_BOUNDARIES) {
      let lo = start, w = weight(dir, lo, b);
      // Inside a photosphere at the start: step out until defined.
      for (let k = 0; Number.isNaN(w) && k < 200 && lo < CONTOUR_MAX_M; k++) { lo *= CONTOUR_GROWTH; w = weight(dir, lo, b); }
      if (Number.isNaN(w) || w < 1) { boundaries[b].push(null); continue; }
      let hi = lo * CONTOUR_GROWTH, wHi = weight(dir, hi, b);
      while (wHi >= 1 && hi < CONTOUR_MAX_M) { lo = hi; hi *= CONTOUR_GROWTH; wHi = weight(dir, hi, b); }
      if (Number.isNaN(wHi) || hi >= CONTOUR_MAX_M) { boundaries[b].push(null); continue; }
      // 20 halvings of a 1.25x log bracket: relative precision ~2e-7.
      for (let k = 0; k < 20; k++) {
        const mid = Math.sqrt(lo * hi), m = weight(dir, mid, b);
        if (m >= 1) lo = mid; else hi = mid;
      }
      const r = Math.sqrt(lo * hi);
      weight(dir, r, b);
      start = lo;
      if (outsideShare > OUT_OF_MODEL_FLUX_LIMIT) { dropped = true; boundaries[b].push(null); continue; }
      boundaries[b].push({ x: dir.x * r, y: dir.y * r, z: dir.z * r });
    }
    if (dropped) outOfModelSamples++;
  }
  const reasons: string[] = [];
  if (gaps) reasons.push(gaps + ' star(s) without recorded light or position: boundaries could lie farther out');
  if (outOfModelSamples) reasons.push(outOfModelSamples + ' of ' + samples + ' directions dominated by stars outside the model range');
  return { hostId, status: gaps ? 'lower-bound' : 'ok', boundaries, gaps, outOfModelSamples, reasons };
}

// ---------------------------------------------------------------------------
// Elite's own record, kept apart
// ---------------------------------------------------------------------------

/** Elite's recorded TerraformState ('' or absent = not terraformable), never inferred from zones. */
export function recordedTerraformState(tree: BodyTree, bodyId: number): string | null {
  const node = tree.nodes.get(bodyId);
  if (!node || node.kind !== 'Planet') return null;
  const state = textField(node.scan, 'TerraformState');
  return state === null ? null : state === '' ? 'Not terraformable' : state;
}
