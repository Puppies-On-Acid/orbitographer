import type { OrbitalElements, OrbitalGeometry, OrbitalState, RawScan, Vector3 } from './types.ts';
import { numberField } from './types.ts';

const TAU = 2 * Math.PI;
const TO_RAD = Math.PI / 180;

// Leave headroom for cubed orbital lengths and squared velocities in encounter
// bounds. This numerical envelope is far outside any galactic orbit or period.
export function safeOrbitalMagnitude(value: number): boolean {
  return value >= 1e-100 && value <= 1e100;
}

export function finitePosition(v: Vector3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function nearParabolicAnomaly(m: number, e: number): number {
  if (m === 0) return 0;
  let lo = 0, hi = Math.min(1, m / (1 - e));
  for (let i = 0; i < 100; i++) {
    const x = (lo + hi) * 0.5;
    const x2 = x * x;
    // x - sin(x) loses nearly every bit near zero anomaly.
    const tail = x < 0.05
      ? x * x2 * (1 / 6 - x2 * (1 / 120 - x2 * (1 / 5040 - x2 / 362880)))
      : x - Math.sin(x);
    if ((1 - e) * x + e * tail > m) hi = x;
    else lo = x;
    if (hi - lo <= 2 * Number.EPSILON * hi) break;
  }
  return (lo + hi) * 0.5;
}

export function wrapRadians(value: number): number {
  return ((value % TAU) + TAU) % TAU;
}

/** Safeguarded monotonic solve of E - e*sin(E) = M for elliptical orbits. */
export function solveKepler(meanAnomaly: number, eccentricity: number): number {
  if (!Number.isFinite(meanAnomaly) || !Number.isFinite(eccentricity) ||
      eccentricity < 0 || eccentricity >= 1) {
    throw new RangeError('Invalid elliptical elements');
  }
  if (eccentricity > 0.9999) {
    const remainder = meanAnomaly % TAU;
    const principal = remainder > Math.PI ? remainder - TAU : remainder < -Math.PI ? remainder + TAU : remainder;
    if (Math.abs(principal) < 0.01) {
      const anomaly = nearParabolicAnomaly(Math.abs(principal), eccentricity);
      return principal < 0 ? TAU - anomaly : anomaly;
    }
  }
  const m = wrapRadians(meanAnomaly);
  let lo = 0;
  let hi = TAU;
  let value = eccentricity < 0.8 ? m : Math.PI;
  for (let iteration = 0; iteration < 80; iteration++) {
    const f = value - eccentricity * Math.sin(value) - m;
    if (Math.abs(f) < 1e-13) return value;
    if (f > 0) hi = value;
    else lo = value;
    const slope = 1 - eccentricity * Math.cos(value);
    const candidate = value - f / slope;
    value = Number.isFinite(candidate) && candidate > lo && candidate < hi
      ? candidate : 0.5 * (lo + hi);
  }
  return value;
}

/** Read journal fields, refusing to invent absent orientation/phase/period values. */
export function readOrbit(scan: RawScan): OrbitalState {
  const semiMajorAxis = numberField(scan, 'SemiMajorAxis');
  const eccentricity = numberField(scan, 'Eccentricity');
  const inclinationDeg = numberField(scan, 'OrbitalInclination');
  const periapsisDeg = numberField(scan, 'Periapsis');
  const ascendingNodeDeg = numberField(scan, 'AscendingNode');
  if (semiMajorAxis === null || !safeOrbitalMagnitude(semiMajorAxis) || eccentricity === null ||
      eccentricity < 0 || eccentricity >= 1 || inclinationDeg === null ||
      periapsisDeg === null || ascendingNodeDeg === null) {
    return { quality: 'unknown', geometry: null, elements: null, reason: 'Missing or invalid orbital geometry' };
  }
  const geometry: OrbitalGeometry = {
    semiMajorAxis, eccentricity, inclinationDeg, periapsisDeg, ascendingNodeDeg
  };
  const periodSec = numberField(scan, 'OrbitalPeriod');
  const meanAnomalyDeg = numberField(scan, 'MeanAnomaly');
  // A later sparse Scan may update the cached event timestamp without
  // supplying a new MeanAnomaly. Pair the phase with its own observation
  // timestamp when the importer has recorded one.
  const anomalyStamp = Object.hasOwn(scan, 'MeanAnomalyTimestamp') ? scan.MeanAnomalyTimestamp : scan.timestamp;
  const timestamp = typeof anomalyStamp === 'string' ? Date.parse(anomalyStamp) : Number.NaN;
  if (periodSec === null || !safeOrbitalMagnitude(periodSec) || meanAnomalyDeg === null ||
      !Number.isFinite(timestamp)) {
    return { quality: 'geometryOnly', geometry, elements: null, reason: 'Orbital path known; instantaneous phase unavailable' };
  }
  const meanMotion = TAU / periodSec;
  const maximumAcceleration = meanMotion * meanMotion * semiMajorAxis / (1 - eccentricity) ** 2;
  // Keep headroom for adding many legs and integrating encounter bounds in time.
  if (!(maximumAcceleration <= 1e280)) {
    return { quality: 'geometryOnly', geometry, elements: null, numericalLimit: true, reason: 'Orbital rates exceed finite numerical limits' };
  }
  return {
    quality: 'full', geometry,
    elements: { ...geometry, periodSec, meanAnomalyDeg, epochMs: timestamp }
  };
}

function rotate(radius: number, angle: number, geometry: OrbitalGeometry): Vector3 {
  // Elite Dangerous/Spansh report the argument of periapsis and ascending
  // node with the opposite sign to the astronomical 3-1-3 reference frame.
  // This matches the independently documented Canonn Signals convention;
  // absolute orientation still needs real-game empirical validation.
  const omega = -geometry.periapsisDeg * TO_RAD;
  const node = -geometry.ascendingNodeDeg * TO_RAD;
  const incl = geometry.inclinationDeg * TO_RAD;
  const theta = omega + angle;
  return {
    x: radius * (Math.cos(node) * Math.cos(theta) - Math.sin(node) * Math.sin(theta) * Math.cos(incl)),
    y: radius * (Math.sin(node) * Math.cos(theta) + Math.cos(node) * Math.sin(theta) * Math.cos(incl)),
    z: radius * Math.sin(theta) * Math.sin(incl)
  };
}

export function offsetAtE(geometry: OrbitalGeometry, eccentricAnomaly: number): Vector3 {
  const e = geometry.eccentricity;
  const radialFactor = e > 0.9999
    ? (1 - e) + 2 * e * Math.sin(eccentricAnomaly / 2) ** 2
    : 1 - e * Math.cos(eccentricAnomaly);
  const radius = geometry.semiMajorAxis * radialFactor;
  const trueAnomaly = 2 * Math.atan2(
    Math.sqrt(1 + e) * Math.sin(eccentricAnomaly / 2),
    Math.sqrt(1 - e) * Math.cos(eccentricAnomaly / 2)
  );
  return rotate(radius, trueAnomaly, geometry);
}
/**
 * Offset from the parent in METRES at `utcMs` (Unix epoch milliseconds), in
 * the local right-handed orbital frame (reference plane XY, normal +Z).
 * The mean anomaly advances from `elements.epochMs`, the time MeanAnomaly
 * was observed (not the Scan event time). Angles in `elements` are degrees.
 */
export function offsetAtTime(elements: OrbitalElements, utcMs: number): Vector3 {
  const dtSec = (utcMs - elements.epochMs) / 1000;
  const phase = elements.meanAnomalyDeg * TO_RAD + (TAU * (dtSec % elements.periodSec)) / elements.periodSec;
  const meanAnomaly = elements.eccentricity > 0.9999 ? phase : wrapRadians(phase);
  return offsetAtE(elements, solveKepler(meanAnomaly, elements.eccentricity));
}

/**
 * Compresses each parent-relative orbital distance into scene units.
 *
 * A smooth, saturating near-orbit allowance keeps small moons legible without
 * the former 1.7-unit jump at zero. Beyond ~1e9 metres the result stays nearly
 * identical to the existing logarithmic layout. This is a display transform,
 * not a physical distance or a replacement for the Keplerian orbit.
 */
export function compressDistance(metres: number): number {
  if (!Number.isFinite(metres) || metres < 0) throw new RangeError('Invalid distance');
  const nearOrbitAllowance = -1.7 * Math.expm1(-metres / 1e8);
  const logarithmicDistance = 8.0 * Math.log1p(metres / 1e9) / Math.LN10;
  return nearOrbitAllowance + logarithmicDistance;
}
export function compressOffset(v: Vector3): Vector3 {
  const d = Math.hypot(v.x, v.y, v.z);
  if (d === 0) return { x: 0, y: 0, z: 0 };
  const factor = compressDistance(d) / d;
  return { x: v.x * factor, y: v.y * factor, z: v.z * factor };
}
export function visibleRadius(metres: number | null, kind: string): number {
  if (metres === null || metres <= 0) return kind === 'Star' ? 1.15 : 0.36;
  if (kind === 'Star') return Math.max(0.9, Math.min(3.8, 1.0 + 0.55 * Math.log10(1 + metres / 1e7)));
  return Math.max(0.25, Math.min(1.8, 0.29 + 0.37 * Math.log10(1 + metres / 1e6)));
}
