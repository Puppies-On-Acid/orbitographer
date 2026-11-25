import type { OrbitalElements } from './types.ts';

const TAU = 2 * Math.PI;
const RAD = Math.PI / 180;

export interface ContactSearchWindow { startUtcMs: number; endUtcMs: number }

/**
 * Conservatively bracket possible sphere-overlaps between two bodies orbiting
 * the SAME parent. Return null when the geometry cannot be safely pruned,
 * [] when no physical overlap is possible, otherwise all candidate windows.
 *
 * The journal/Kepler position differs from a coplanar mean-anomaly circle by
 * at most a(2e + 1 - sqrt(1-e^2)) in its orbital plane:
 * |E-M| = |e sin E| <= e, plus -ae and the elliptical minor-axis correction.
 * Inclination rotates the resulting vector by at most 2a|sin(i/2)|.
 * The triangle inequality bounds each body's distance from its reference
 * circle, so we may skip any relative-phase interval whose two reference
 * circles are farther apart than sum(radii) + both deviation bounds.
 *
 * This IS a geometric exclusion, not a conjunction=collision assumption.
 * It is deliberately loose for high-eccentricity/high-inclination systems;
 * those fall back to the general physical-distance search.
 */
export function conservativeContactWindows(
  a: OrbitalElements, b: OrbitalElements,
  combinedRadiiM: number, startUtcMs: number, endUtcMs: number
): ContactSearchWindow[] | null {
  if (!Number.isFinite(combinedRadiiM) || combinedRadiiM <= 0 ||
      !Number.isFinite(startUtcMs) || !Number.isFinite(endUtcMs) ||
      endUtcMs <= startUtcMs) return null;

  const valid = (o: OrbitalElements) =>
    Number.isFinite(o.semiMajorAxis) && o.semiMajorAxis > 0 &&
    Number.isFinite(o.eccentricity) && o.eccentricity >= 0 && o.eccentricity < 1 &&
    Number.isFinite(o.inclinationDeg) && Number.isFinite(o.ascendingNodeDeg) &&
    Number.isFinite(o.periapsisDeg) && Number.isFinite(o.meanAnomalyDeg) &&
    Number.isFinite(o.periodSec) && o.periodSec > 0 && Number.isFinite(o.epochMs);
  if (!valid(a) || !valid(b)) return null;

  const deviation = (o: OrbitalElements) =>
    o.semiMajorAxis * (2 * o.eccentricity +
      (1 - Math.sqrt(1 - o.eccentricity * o.eccentricity)) +
      2 * Math.abs(Math.sin(o.inclinationDeg * RAD / 2)));
  const allowance = combinedRadiiM + deviation(a) + deviation(b) +
    Math.max(1, (a.semiMajorAxis + b.semiMajorAxis) * 1e-11);
  const r = a.semiMajorAxis, s = b.semiMajorAxis;
  if (!Number.isFinite(allowance) || !Number.isFinite(r * s)) return null;
  if (allowance < Math.abs(r - s)) return []; // Provably disjoint radial bands.
  if (allowance >= r + s) return null; // Cannot usefully exclude any phases.

  const cosine = (r * r + s * s - allowance * allowance) / (2 * r * s);
  if (!Number.isFinite(cosine)) return null;
  const halfAngle = Math.acos(Math.max(-1, Math.min(1, cosine)));
  const rate = TAU * (1 / a.periodSec - 1 / b.periodSec); // radians / second
  if (!Number.isFinite(rate) || Math.abs(rate) < 1e-16) return null;

  const phaseAt = (o: OrbitalElements): number =>
    (o.meanAnomalyDeg - o.periapsisDeg - o.ascendingNodeDeg) * RAD +
    TAU * (((startUtcMs - o.epochMs) / 1000) % o.periodSec) / o.periodSec;
  const deltaStart = phaseAt(a) - phaseAt(b);
  const deltaEnd = deltaStart + rate * (endUtcMs - startUtcMs) / 1000;
  const bottom = Math.min(deltaStart, deltaEnd);
  const top = Math.max(deltaStart, deltaEnd);
  const firstIndex = Math.ceil((bottom - halfAngle) / TAU);
  const lastIndex = Math.floor((top + halfAngle) / TAU);
  if (lastIndex - firstIndex > 10_000) return null;
  const halfSpanMs = halfAngle / Math.abs(rate) * 1000;
  const windows: ContactSearchWindow[] = [];
  for (let index = firstIndex; index <= lastIndex; index++) {
    const centreUtcMs = startUtcMs + (index * TAU - deltaStart) / rate * 1000;
    // A two-second guard absorbs time conversion and boundary roundoff.
    const start = Math.max(startUtcMs, centreUtcMs - halfSpanMs - 2_000);
    const end = Math.min(endUtcMs, centreUtcMs + halfSpanMs + 2_000);
    if (start >= end) continue;
    windows.push({ startUtcMs: start, endUtcMs: end });
  }
  // When relative phase DECREASES, centre UTC times enumerate backwards;
  // merge again in chronological order, keeping a strict nonoverlap contract.
  windows.sort((x, y) => x.startUtcMs - y.startUtcMs);
  const ordered: ContactSearchWindow[] = [];
  for (const win of windows) {
    const previous = ordered[ordered.length - 1];
    if (previous && previous.endUtcMs >= win.startUtcMs) {
      previous.endUtcMs = Math.max(previous.endUtcMs, win.endUtcMs);
    } else ordered.push({ ...win });
  }
  return ordered;
}
