import { LightingGeometry, lightingGeometryAt } from './illuminationGeometry.ts';
import { isBlackHoleStarType } from './materialCatalog.ts';
import { STEFAN_BOLTZMANN } from './physicalConstants.ts';
import { numberField, textField } from './types.ts';
import type { BodyNode, BodyTree, Vector3 } from './types.ts';

/**
 * M3 Priority 3.5 physical stellar radiometry (pure, renderer-independent).
 *
 * Units: metres, kelvin, watts, W/m^2. Positions are the orbital solver's
 * PHYSICAL positions in metres relative to the system anchor (see
 * `positionsAt`: body 0 or the sole parentless star) at one simulated UTC
 * (`positionsAt(tree, utcMs, 'linear', 1)`); never LOG-compressed display
 * positions, exaggerated radii, camera position or scene units.
 *
 * Model: each star with a valid journal `Radius` (m) and `SurfaceTemperature`
 * (K) is treated as an approximate spherical blackbody:
 *   exitance   M = sigma T^4                       [W m^-2]
 *   luminosity L = 4 pi R^2 sigma T^4              [W]
 *   irradiance F = L / (4 pi d^2) = sigma T^4 (R/d)^2   [W m^-2]
 * at a target centre distance d > R. For a uniformly radiating sphere this
 * is exact outside the photosphere (normal-incidence irradiance), so no
 * arbitrary minimum distance is imposed; d <= R is reported as outside the
 * model instead. The result is BOLOMETRIC: it is not visible light.
 * `Luminosity` in a Scan is a spectral luminosity CLASS (e.g. "Vab"), not
 * watts, and `AbsoluteMagnitude` is never used as a substitute for R or T.
 * Missing values are never replaced with solar defaults.
 */

/** Stefan-Boltzmann constant (CODATA 2018), W m^-2 K^-4; defined in `physicalConstants.ts`. */
export { STEFAN_BOLTZMANN } from './physicalConstants.ts';
/** Nominal solar values for tests and the display white point ONLY (IAU 2015
 * B3 nominal radius, effective temperature, exact astronomical unit). They
 * are never substituted for a star's missing journal data. */
export const SOLAR_REFERENCE = Object.freeze({
  radiusM: 695_700_000, temperatureK: 5772, astronomicalUnitM: 149_597_870_700
});

// ---------------------------------------------------------------------------
// Approximate visible spectrum of a blackbody
// ---------------------------------------------------------------------------

/** Second radiation constant hc/k (m K). */
const C2 = 1.438776877e-2;
/** First radiation constant for spectral exitance, 2 pi h c^2 (W m^2). */
const C1 = 3.741771852e-16;
const LAMBDA_MIN_NM = 360, LAMBDA_MAX_NM = 830;

/** CIE 1931 2-degree colour-matching functions, multi-lobe piecewise-Gaussian
 * fit of Wyman, Sloan & Shirley (2013), "Simple Analytic Approximations to
 * the CIE XYZ Color Matching Functions", JCGT 2(2). Accurate to roughly 1%
 * of the tabulated functions; documented approximation, not CIE tables. */
function lobe(lambda: number, mu: number, below: number, above: number): number {
  const t = (lambda - mu) / (lambda < mu ? below : above);
  return Math.exp(-0.5 * t * t);
}
export function cieXyzBar(lambdaNm: number): [number, number, number] {
  return [
    1.056 * lobe(lambdaNm, 599.8, 37.9, 31.0) + 0.362 * lobe(lambdaNm, 442.0, 16.0, 26.7) - 0.065 * lobe(lambdaNm, 501.1, 20.4, 26.2),
    0.821 * lobe(lambdaNm, 568.8, 46.9, 40.5) + 0.286 * lobe(lambdaNm, 530.9, 16.3, 31.1),
    1.217 * lobe(lambdaNm, 437.0, 11.8, 36.0) + 0.681 * lobe(lambdaNm, 459.0, 26.0, 13.8)
  ];
}
// Precomputed once: the response is integrated on a fixed 1 nm grid.
const GRID = Array.from({ length: LAMBDA_MAX_NM - LAMBDA_MIN_NM + 1 }, (_, i) => {
  const nm = LAMBDA_MIN_NM + i;
  return { metres: nm * 1e-9, bar: cieXyzBar(nm), visible: nm >= 380 && nm <= 780, weight: i === 0 || nm === LAMBDA_MAX_NM ? 0.5 : 1 };
});

/** Blackbody spectral exitance M_lambda (W m^-2 per metre of wavelength).
 * Uses expm1 so hot (Rayleigh-Jeans) and cold (Wien) limits stay finite. */
export function planckSpectralExitance(wavelengthM: number, temperatureK: number): number {
  const x = C2 / (wavelengthM * temperatureK);
  if (!(x > 0) || x > 700) return 0; // exp overflow: exitance underflows to 0
  return C1 / (wavelengthM ** 5 * Math.expm1(x));
}

export interface VisibleResponse {
  temperatureK: number;
  /** CIE 1931 tristimulus weights per watt of bolometric flux (dimensionless;
   * Y x 683 lm/W is the luminous efficacy of the blackbody). */
  xyzPerWatt: readonly [number, number, number];
  /** Linear sRGB/Rec.709 (D65) per watt of bolometric flux. Out-of-gamut
   * negative components (very cool blackbodies) are clipped to zero. */
  linearRgbPerWatt: readonly [number, number, number];
  /** Unweighted fraction of bolometric exitance between 380 and 780 nm. */
  visibleBandFraction: number;
}

const XYZ_TO_LINEAR_SRGB = [
  [3.2404542, -1.5371385, -0.4985314],
  [-0.9692660, 1.8760108, 0.0415560],
  [0.0556434, -0.2040259, 1.0572252]
] as const;
const responses = new Map<number, VisibleResponse>();

/** Approximate visible response of a blackbody at T, by numerical (1 nm
 * trapezoid) integration of Planck's law against the CIE fit above, divided
 * by the bolometric exitance sigma T^4. Deterministic, finite and
 * nonnegative for any positive finite T (zero where it underflows). */
export function blackbodyVisibleResponse(temperatureK: number): VisibleResponse {
  if (!(temperatureK > 0) || !Number.isFinite(temperatureK)) {
    throw new RangeError('Blackbody temperature must be positive and finite');
  }
  const cached = responses.get(temperatureK);
  if (cached) return cached;
  let x = 0, y = 0, z = 0, band = 0;
  for (const sample of GRID) {
    const m = planckSpectralExitance(sample.metres, temperatureK) * sample.weight;
    x += m * sample.bar[0]; y += m * sample.bar[1]; z += m * sample.bar[2];
    if (sample.visible) band += m;
  }
  // Grid spacing is 1 nm; divide by the bolometric exitance.
  const exitance = STEFAN_BOLTZMANN * temperatureK ** 4;
  const scale = Number.isFinite(exitance) && exitance > 0 ? 1e-9 / exitance : 0;
  const xyz = [x * scale, y * scale, z * scale] as const;
  const rawRgb = XYZ_TO_LINEAR_SRGB.map(row => row[0] * xyz[0] + row[1] * xyz[1] + row[2] * xyz[2]);
  const rgb = rawRgb.map(v => Math.max(0, v)) as [number, number, number];
  // Clipping an out-of-gamut cool spectrum must not create photopic energy.
  // Preserve CIE-Y after projection into the nonnegative sRGB gamut. Ordinary
  // in-gamut spectra keep the existing conversion (no chromaticity retuning).
  if (rawRgb.some(v => v < 0)) {
    const clippedY = 0.2126729 * rgb[0] + 0.7151522 * rgb[1] + 0.0721750 * rgb[2];
    const gain = clippedY > 0 ? xyz[1] / clippedY : 0;
    for (let c = 0; c < 3; c++) rgb[c] *= gain;
  }
  const finite = (v: number) => Number.isFinite(v) && v > 0 ? v : 0;
  const response: VisibleResponse = {
    temperatureK,
    xyzPerWatt: [finite(xyz[0]), finite(xyz[1]), finite(xyz[2])],
    linearRgbPerWatt: [finite(rgb[0]), finite(rgb[1]), finite(rgb[2])],
    visibleBandFraction: finite(band * scale)
  };
  if (responses.size > 1024) responses.clear();
  responses.set(temperatureK, response);
  return response;
}

// ---------------------------------------------------------------------------
// Source facts (time-independent, per system data revision)
// ---------------------------------------------------------------------------

/** luminous: valid R and T. black-hole: known zero photospheric emission.
 * Others are stars whose light is unknown and can never be invented. */
export type SourceKind = 'luminous' | 'black-hole' | 'missing-data' | 'invalid-data' | 'unscanned';

export interface StellarSourceFacts {
  id: number;
  name: string;
  starType: string | null;
  kind: SourceKind;
  radiusM: number | null;
  temperatureK: number | null;
  /** sigma T^4 (W/m^2); null unless luminous. */
  exitanceWm2: number | null;
  /** 4 pi R^2 sigma T^4 (W); null unless luminous. */
  luminosityW: number | null;
  visible: VisibleResponse | null;
  reason: string | null;
}

function fieldState(scan: Record<string, unknown>, key: string): { value: number | null; present: boolean } {
  const value = numberField(scan, key);
  return { value: value !== null && value > 0 ? value : null, present: scan[key] !== undefined && scan[key] !== null };
}

/** Facts for one star node, or null when the node is not a star. */
export function stellarSourceFacts(node: BodyNode): StellarSourceFacts | null {
  if (node.kind !== 'Star') return null;
  const starType = textField(node.scan, 'StarType');
  const base = { id: node.id, name: node.name, starType, exitanceWm2: null, luminosityW: null, visible: null };
  const radius = fieldState(node.scan, 'Radius'), temperature = fieldState(node.scan, 'SurfaceTemperature');
  const facts = { radiusM: radius.value, temperatureK: temperature.value };
  if (isBlackHoleStarType(starType)) {
    return { ...base, ...facts, kind: 'black-hole', reason: 'Black hole: no modelled photospheric emission' };
  }
  if (node.inferred) {
    return { ...base, ...facts, kind: 'unscanned', reason: 'Star known only from Parents; no Scan measurements' };
  }
  if (radius.value === null || temperature.value === null) {
    const missing = [radius.value === null && !radius.present ? 'Radius' : null,
      temperature.value === null && !temperature.present ? 'SurfaceTemperature' : null].filter(Boolean);
    const invalid = [radius.value === null && radius.present ? 'Radius' : null,
      temperature.value === null && temperature.present ? 'SurfaceTemperature' : null].filter(Boolean);
    return { ...base, ...facts, kind: invalid.length ? 'invalid-data' : 'missing-data',
      reason: (missing.length ? 'Missing ' + missing.join(' and ') : '')
        + (missing.length && invalid.length ? '; ' : '') + (invalid.length ? 'Invalid ' + invalid.join(' and ') : '') };
  }
  const exitance = STEFAN_BOLTZMANN * temperature.value ** 4;
  const luminosity = 4 * Math.PI * radius.value * radius.value * exitance;
  if (!Number.isFinite(exitance) || !Number.isFinite(luminosity)) {
    return { ...base, ...facts, kind: 'invalid-data', reason: 'Recorded R/T overflow the blackbody calculation' };
  }
  return { ...base, ...facts, kind: 'luminous', exitanceWm2: exitance, luminosityW: luminosity,
    visible: blackbodyVisibleResponse(temperature.value), reason: null };
}

const sourceCache = new WeakMap<BodyTree, readonly StellarSourceFacts[]>();
/** Every star in the system in ascending BodyID order (deterministic sums,
 * independent of journal/Map insertion order). Cached per tree revision. */
export function systemSources(tree: BodyTree): readonly StellarSourceFacts[] {
  const cached = sourceCache.get(tree);
  if (cached) return cached;
  const list = [...tree.nodes.values()].map(stellarSourceFacts)
    .filter((facts): facts is StellarSourceFacts => facts !== null)
    .sort((a, b) => a.id - b.id);
  sourceCache.set(tree, list);
  return list;
}

// ---------------------------------------------------------------------------
// Time-dependent irradiance at one target
// ---------------------------------------------------------------------------

export type ContributionStatus =
  | 'contributing'            // counted in the physical sums (recorded geometry)
  | 'estimated'               // Exploration-only illustrative geometry; never in physical sums
  | 'black-hole'              // known zero photospheric emission
  | 'source-data-unavailable' // missing/invalid R or T, or unscanned star
  | 'source-unpositioned'     // no recorded geometry relates star and target
  | 'inside-photosphere'      // d <= R: outside the point/sphere model
  | 'overlapping-target'      // target sphere intersects the photosphere
  | 'non-finite';             // numerical overflow; never clipped silently

/** Where a contribution's displacement comes from. */
export type ContributionBasis = 'recorded' | 'estimated';

export interface SourceContribution {
  sourceId: number;
  status: ContributionStatus;
  /** `recorded`: strict journal geometry (absolute, or relative inside a
   * common frame of complete orbits). `estimated`: illustrative Exploration
   * geometry. Null when no displacement exists. */
  basis: ContributionBasis | null;
  /** Unit vector from the target centre toward the star, physical frame. */
  directionToSource: Vector3 | null;
  distanceM: number | null;
  /** Angular radius of the stellar disc seen from the target centre. */
  angularRadiusRad: number | null;
  /** Bolometric irradiance (W/m^2); 0 unless `contributing` or `estimated`. */
  bolometricWm2: number;
  /** CIE-weighted visible irradiance (W/m^2 x CMF); zero unless `contributing` or `estimated`. */
  visibleXyzWm2: readonly [number, number, number];
  /** Linear sRGB (D65) visible irradiance; zero unless `contributing` or `estimated`. */
  visibleLinearRgbWm2: readonly [number, number, number];
  reason: string | null;
}

/** known: every luminous star contributes (zero is known only for black
 * holes). partial: some contribute, others are unavailable. unknown: no
 * physically resolved contribution exists. Estimated contributions are NOT
 * physical: they leave this status and the `total*` fields unchanged. */
export type IlluminationStatus = 'known' | 'partial' | 'unknown';

/** What the light shown on the body is made of. */
export type IlluminationBasis = 'recorded' | 'mixed' | 'estimated' | 'none';

export interface TargetIllumination {
  targetId: number;
  utcMs: number;
  status: IlluminationStatus;
  reason: string | null;
  contributions: readonly SourceContribution[];
  contributing: number;
  unavailable: number;
  /** Physical totals: recorded geometry only, never any estimate. */
  totalBolometricWm2: number;
  totalVisibleXyzWm2: readonly [number, number, number];
  totalVisibleLinearRgbWm2: readonly [number, number, number];
  /** Number of `estimated` contributions (0 unless estimates were enabled). */
  estimated: number;
  basis: IlluminationBasis;
  /** DISPLAY totals: recorded + estimated. Only display code reads these. */
  displayBolometricWm2: number;
  displayVisibleXyzWm2: readonly [number, number, number];
  displayVisibleLinearRgbWm2: readonly [number, number, number];
}

const ZERO3 = Object.freeze([0, 0, 0] as const);

function emptyIllumination(targetId: number, utcMs: number, reason: string): TargetIllumination {
  return { targetId, utcMs, status: 'unknown', reason, contributions: [], contributing: 0, unavailable: 0,
    totalBolometricWm2: 0, totalVisibleXyzWm2: ZERO3, totalVisibleLinearRgbWm2: ZERO3,
    estimated: 0, basis: 'none', displayBolometricWm2: 0, displayVisibleXyzWm2: ZERO3, displayVisibleLinearRgbWm2: ZERO3 };
}

/** Visible Y (W/m^2) a display may show: recorded plus any estimate. */
export function displayVisibleY(illumination: TargetIllumination): number {
  return illumination.displayVisibleXyzWm2[1];
}

/**
 * Physical illumination of one body at simulated UTC from EVERY star.
 * Each source keeps its own direction, distance and flux; totals are plain
 * linear sums in BodyID order (no averaging, no dominant-star selection, no
 * normalisation by star count).
 *
 * `geometry` is either a `LightingGeometry` (relative frames and,
 * only when it was built with `estimates: true`, labelled Exploration
 * estimates) or the legacy absolute map `positionsAt(tree, utcMs, 'linear',
 * 1)` for the SAME UTC (recorded geometry only). Without an argument the
 * absolute solution is computed here. A star without recorded relative
 * geometry is reported unavailable, never positioned by guesswork.
 */
export function computeSystemIllumination(
  tree: BodyTree, utcMs: number, targetBodyId: number,
  geometry: ReadonlyMap<number, Vector3 | null> | LightingGeometry | undefined = undefined
): TargetIllumination {
  const target = tree.nodes.get(targetBodyId);
  if (!target) return emptyIllumination(targetBodyId, utcMs, 'Body not in this system');
  const lighting = geometry instanceof LightingGeometry ? geometry
    : lightingGeometryAt(tree, utcMs, { physical: geometry });
  const sources = systemSources(tree).filter(source => source.id !== targetBodyId);
  if (!sources.length) return emptyIllumination(targetBodyId, utcMs, 'No star recorded in this system');
  const targetRadius = numberField(target.scan, 'Radius');
  const contributions: SourceContribution[] = [];
  let bol = 0, contributing = 0, unavailable = 0, estimated = 0, estBol = 0;
  const xyz = [0, 0, 0], rgb = [0, 0, 0], estXyz = [0, 0, 0], estRgb = [0, 0, 0];
  for (const source of sources) {
    const base = { sourceId: source.id, basis: null, directionToSource: null, distanceM: null, angularRadiusRad: null,
      bolometricWm2: 0, visibleXyzWm2: ZERO3, visibleLinearRgbWm2: ZERO3 };
    if (source.kind === 'black-hole') { contributions.push({ ...base, status: 'black-hole', reason: source.reason }); continue; }
    if (source.kind !== 'luminous') {
      unavailable++;
      contributions.push({ ...base, status: 'source-data-unavailable', reason: source.reason });
      continue;
    }
    const pair = lighting.displacement(targetBodyId, source.id);
    if (pair.basis === 'unresolved' || !pair.vector) {
      unavailable++;
      contributions.push({ ...base, status: 'source-unpositioned',
        reason: 'Star position unknown at this time' + (pair.reason ? ': ' + pair.reason : '') });
      continue;
    }
    const basis: ContributionBasis = pair.basis;
    const { x: dx, y: dy, z: dz } = pair.vector;
    const d = Math.hypot(dx, dy, dz);
    const R = source.radiusM!;
    const direction = d > 0 ? { x: dx / d, y: dy / d, z: dz / d } : null;
    const shape = { basis, directionToSource: direction, distanceM: d, angularRadiusRad: d > 0 ? Math.asin(Math.min(1, R / d)) : null };
    if (!(d > R)) {
      unavailable++;
      contributions.push({ ...base, ...shape, status: 'inside-photosphere', reason: 'Body centre at or inside the photosphere; point-source model invalid' });
      continue;
    }
    if (targetRadius !== null && targetRadius > 0 && d < R + targetRadius) {
      unavailable++;
      contributions.push({ ...base, ...shape, status: 'overlapping-target', reason: 'Body overlaps the photosphere; irradiance not modelled' });
      continue;
    }
    // F = sigma T^4 (R/d)^2: the ratio form avoids forming L and d^2 separately.
    const ratio = R / d;
    const flux = source.exitanceWm2! * ratio * ratio;
    if (!Number.isFinite(flux) || flux < 0) {
      unavailable++;
      contributions.push({ ...base, ...shape, status: 'non-finite', reason: 'Irradiance not finite' });
      continue;
    }
    const v = source.visible!;
    const sx = [v.xyzPerWatt[0] * flux, v.xyzPerWatt[1] * flux, v.xyzPerWatt[2] * flux] as const;
    const sr = [v.linearRgbPerWatt[0] * flux, v.linearRgbPerWatt[1] * flux, v.linearRgbPerWatt[2] * flux] as const;
    if (basis === 'estimated') {
      estimated++;
      estBol += flux;
      for (let k = 0; k < 3; k++) { estXyz[k] += sx[k]; estRgb[k] += sr[k]; }
      contributions.push({ ...base, ...shape, status: 'estimated', bolometricWm2: flux,
        visibleXyzWm2: sx, visibleLinearRgbWm2: sr, reason: 'Illustrative geometry: ' + pair.reason });
      continue;
    }
    bol += flux;
    for (let k = 0; k < 3; k++) { xyz[k] += sx[k]; rgb[k] += sr[k]; }
    contributing++;
    contributions.push({ ...base, ...shape, status: 'contributing', bolometricWm2: flux,
      visibleXyzWm2: sx, visibleLinearRgbWm2: sr, reason: null });
  }
  // Physical status ignores estimates: an estimated star is a gap in the
  // recorded evidence, however plausible its illustrative light looks.
  const gaps = unavailable + estimated;
  const status: IlluminationStatus = contributing > 0 ? (gaps > 0 ? 'partial' : 'known')
    : gaps > 0 ? 'unknown' : 'known';
  const targetPositioned = (lighting.physical.get(targetBodyId) ?? null) !== null;
  const reason = status === 'known' && contributing === 0 ? 'Only non-emitting black holes recorded'
    : status === 'partial' ? gaps + ' star(s) without a resolvable contribution'
    : status === 'unknown' ? (!targetPositioned && estimated === 0 ? 'Body position unknown at this time' : 'No star with a resolvable contribution') : null;
  const basisOut: IlluminationBasis = contributing > 0 ? (estimated > 0 ? 'mixed' : 'recorded') : estimated > 0 ? 'estimated' : 'none';
  return { targetId: targetBodyId, utcMs, status, reason, contributions, contributing, unavailable,
    totalBolometricWm2: bol, totalVisibleXyzWm2: [xyz[0], xyz[1], xyz[2]], totalVisibleLinearRgbWm2: [rgb[0], rgb[1], rgb[2]],
    estimated, basis: basisOut,
    displayBolometricWm2: bol + estBol,
    displayVisibleXyzWm2: [xyz[0] + estXyz[0], xyz[1] + estXyz[1], xyz[2] + estXyz[2]],
    displayVisibleLinearRgbWm2: [rgb[0] + estRgb[0], rgb[1] + estRgb[1], rgb[2] + estRgb[2]] };
}

/** Planets and moons whose illumination the renderer shades. */
export function illuminatedBodyIds(tree: BodyTree): number[] {
  return [...tree.nodes.values()].filter(node => node.kind === 'Planet').map(node => node.id).sort((a, b) => a - b);
}

/** Every planet/moon at one UTC, sharing a single geometry solve. */
export function computeAllIllumination(
  tree: BodyTree, utcMs: number,
  geometry: ReadonlyMap<number, Vector3 | null> | LightingGeometry = lightingGeometryAt(tree, utcMs)
): Map<number, TargetIllumination> {
  const result = new Map<number, TargetIllumination>();
  for (const id of illuminatedBodyIds(tree)) result.set(id, computeSystemIllumination(tree, utcMs, id, geometry));
  return result;
}
