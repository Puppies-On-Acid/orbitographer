import type { PairRecurrenceForecast, PredictedOverlap } from './encounters.ts';

/** The single physical contact currently being inspected for a forecast pair. */
export interface ActivePairContact {
  bodyAId: number;
  bodyBId: number;
  firstContactUtcMs: number;
}

function matchesPair(
  a: { bodyAId: number; bodyBId: number },
  b: { bodyAId: number; bodyBId: number }
): boolean {
  return a.bodyAId === b.bodyAId && a.bodyBId === b.bodyBId;
}

/**
 * Make all forecast action buttons operate on the selected recurring event
 * rather than silently reverting to the initial system-wide contact.
 */
export function activeEncounterForPair(
  original: PredictedOverlap,
  active: ActivePairContact | null
): PredictedOverlap {
  if (!active || !matchesPair(original, active) ||
      !Number.isFinite(active.firstContactUtcMs)) return original;
  return {
    ...original,
    firstContactUtcMs: active.firstContactUtcMs,
    ongoingAtStart: false,
    partialCoverage: false
  };
}

/**
 * NEXT COLLISION must move forward from the last selected contact, even when
 * REPLAY moves the simulation clock 15 minutes earlier than that contact.
 * A new pair or an absent selection starts from the current simulation UTC.
 */
export function nextContactCursor(
  report: PairRecurrenceForecast,
  simulationUtcMs: number,
  active: ActivePairContact | null
): number {
  if (!active || !matchesPair(report, active) ||
      !Number.isFinite(active.firstContactUtcMs)) return simulationUtcMs;
  return Math.max(simulationUtcMs, active.firstContactUtcMs);
}
