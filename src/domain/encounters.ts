import { isSupportedSimulationTime } from './eliteTime.ts';
import { positionsAt } from './hierarchy.ts';
import { offsetAtTime } from './kepler.ts';
import { conservativeContactWindows } from './encounterWindows.ts';
import { conservativeSeparationChangeBoundM } from './intervalBounds.ts';
import type { RelativeSample } from './intervalBounds.ts';
import { numberField } from './types.ts';
import type { BodyNode, BodyTree, OrbitalElements } from './types.ts';

const DAY_MS = 86_400_000;
const MAX_BODIES = 120;
const MAX_HORIZON_DAYS = 3650; // 10 nominal years of 365 days
const MAX_PAIR_EVALUATIONS = 90_000;
const MAX_TOTAL_EVALUATIONS = 300_000;
// The adaptive search must refine close intervals below the public one-second
// time accuracy: stopping at 1 s left many physically safe slivers unresolved.
const CONTACT_SEARCH_INTERVAL_MS = 1;
const CONTACT_REPORT_TOLERANCE_MS = 1_000;
const TAU = 2 * Math.PI;

export interface PredictedOverlap {
  firstContactUtcMs: number;
  bodyAId: number;
  bodyBId: number;
  bodyA: string;
  bodyB: string;
  ongoingAtStart: boolean;
  /** True when earlier sub-intervals could not be ruled out; time is tentative. */
  partialCoverage: boolean;
  combinedRadiiM: number;
}

export interface EncounterForecast {
  startUtcMs: number;
  endUtcMs: number;
  examinedBodies: number;
  physicalBodies: number;
  eligibleBodies: number;
  candidatePairs: number;
  completePairs: number;
  incompletePairs: number;
  /** Actual pairwise distance evaluations, not fixed global clock samples. */
  samples: number;
  cappedBodies: boolean;
  cappedSamples: boolean;
  events: PredictedOverlap[];
}

type OrbitSegment = { id: number; orbit: OrbitalElements };
type CandidateBody = { node: BodyNode; radiusM: number; chain: OrbitSegment[] };
type CandidatePair = { a: CandidateBody; b: CandidateBody; sumR: number };

type Interval = {
  left: number; right: number;
  leftSample: RelativeSample; rightSample: RelativeSample;
};
type PairResult = { firstUtcMs: number | null; ongoing: boolean; evaluations: number; complete: boolean };

function motionChain(tree: BodyTree, start: BodyNode): OrbitSegment[] | null {
  const seen = new Set<number>();
  const chain: OrbitSegment[] = [];
  let current: BodyNode | undefined = start;
  while (current && current.parentId !== null) {
    if (seen.has(current.id) || !current.orbit.elements) return null;
    seen.add(current.id);
    chain.unshift({ id: current.id, orbit: current.orbit.elements });
    current = tree.nodes.get(current.parentId);
  }
  return current ? chain : null;
}

/** Constant-speed upper bound for the derivative of a Keplerian position. */
function maximumOrbitalSpeed(orbit: OrbitalElements): number {
  return TAU * orbit.semiMajorAxis / orbit.periodSec *
    Math.sqrt((1 + orbit.eccentricity) / (1 - orbit.eccentricity));
}

/** Maximum Kepler acceleration occurs at periapsis for fixed elements. */
function maximumOrbitalAcceleration(orbit: OrbitalElements): number {
  const n = TAU / orbit.periodSec;
  return n * n * orbit.semiMajorAxis /
    ((1 - orbit.eccentricity) * (1 - orbit.eccentricity));
}

/**
 * Compare only divergent parts of each worldline. Shared parent motion
 * cancels exactly, including for two moons orbiting the same planet.
 */
function relativeMotion(pair: CandidatePair): {
  sampleAt: (utcMs: number) => RelativeSample;
  maxDistanceRateMps: number;
  maxRelativeAccelerationMps2: number;
} {
  let shared = 0;
  while (shared < pair.a.chain.length && shared < pair.b.chain.length &&
    pair.a.chain[shared].id === pair.b.chain[shared].id) shared += 1;
  const orbitA = pair.a.chain.slice(shared).map(item => item.orbit);
  const orbitB = pair.b.chain.slice(shared).map(item => item.orbit);
  const divergent = [...orbitA, ...orbitB];
  let speed = divergent.reduce(
    (sum, orbit) => sum + maximumOrbitalSpeed(orbit), 0);
  // For coplanar circular siblings, the derivative of scalar separation
  // depends only on relative phase speed, even for unequal orbit radii.
  if (pair.a.node.parentId !== null &&
      pair.a.node.parentId === pair.b.node.parentId &&
      orbitA.length === 1 && orbitB.length === 1 &&
      orbitA[0].eccentricity === 0 && orbitB[0].eccentricity === 0 &&
      orbitA[0].inclinationDeg === orbitB[0].inclinationDeg &&
      orbitA[0].ascendingNodeDeg === orbitB[0].ascendingNodeDeg) {
    speed = Math.min(orbitA[0].semiMajorAxis, orbitB[0].semiMajorAxis) * TAU *
      Math.abs(1 / orbitA[0].periodSec - 1 / orbitB[0].periodSec);
  }

  // Triangle inequality applies to acceleration vectors of divergent
  // Kepler contributions. It remains safe for moons around moving parents.
  const maxRelativeAccelerationMps2 = divergent.reduce(
    (sum, orbit) => sum + maximumOrbitalAcceleration(orbit), 0);
  const sampleAt = (utcMs: number): RelativeSample => {
    let x = 0, y = 0, z = 0;
    for (const orbit of orbitA) {
      const p = offsetAtTime(orbit, utcMs);
      x += p.x; y += p.y; z += p.z;
    }
    for (const orbit of orbitB) {
      const p = offsetAtTime(orbit, utcMs);
      x -= p.x; y -= p.y; z -= p.z;
    }
    return { x, y, z, distanceM: Math.hypot(x, y, z) };
  };
  return { sampleAt, maxDistanceRateMps: speed, maxRelativeAccelerationMps2 };
}

/** A radial-band rejection is safe only in a shared orbital reference frame. */
function disjointRadialBands(pair: CandidatePair): boolean {
  const a = pair.a.node;
  const b = pair.b.node;
  const sumR = pair.sumR;
  const ao = a.orbit.geometry;
  const bo = b.orbit.geometry;
  if (a.parentId === b.id && ao) return ao.semiMajorAxis * (1 - ao.eccentricity) > sumR;
  if (b.parentId === a.id && bo) return bo.semiMajorAxis * (1 - bo.eccentricity) > sumR;
  if (a.parentId !== null && a.parentId === b.parentId && ao && bo) {
    const aMin = ao.semiMajorAxis * (1 - ao.eccentricity);
    const aMax = ao.semiMajorAxis * (1 + ao.eccentricity);
    const bMin = bo.semiMajorAxis * (1 - bo.eccentricity);
    const bMax = bo.semiMajorAxis * (1 + bo.eccentricity);
    return aMin > bMax + sumR || bMin > aMax + sumR;
  }
  return false;
}

/**
 * For two circular, coplanar siblings the centre distance depends only on
 * their relative mean longitudes. Solve the first contact analytically;
 * there is no need to sample a 10-year span or approximate conjunctions.
 * Other orbits use the conservative adaptive search below.
 */
function circularSiblingContact(
  pair: CandidatePair, startUtcMs: number, endUtcMs: number
): PairResult | null {
  const a = pair.a.node.orbit.elements;
  const b = pair.b.node.orbit.elements;
  if (!a || !b || pair.a.node.parentId === null ||
      pair.a.node.parentId !== pair.b.node.parentId ||
      a.eccentricity !== 0 || b.eccentricity !== 0 ||
      a.inclinationDeg !== b.inclinationDeg ||
      a.ascendingNodeDeg !== b.ascendingNodeDeg) return null;

  const radiusA = a.semiMajorAxis, radiusB = b.semiMajorAxis;
  const contact = pair.sumR;
  const cosLimit = (radiusA * radiusA + radiusB * radiusB - contact * contact) /
    (2 * radiusA * radiusB);
  if (!Number.isFinite(cosLimit) || cosLimit > 1) {
    return { firstUtcMs: null, ongoing: false, evaluations: 1, complete: true };
  }
  const critical = Math.acos(Math.max(-1, Math.min(1, cosLimit)));
  const meanLongitude = (orbit: OrbitalElements): number => {
    const elapsed = ((startUtcMs - orbit.epochMs) / 1000) % orbit.periodSec;
    return ((orbit.meanAnomalyDeg - orbit.periapsisDeg) * Math.PI / 180 +
      TAU * elapsed / orbit.periodSec);
  };
  // A common ascending-node rotation cancels in the relative angle.
  const delta = ((meanLongitude(a) - meanLongitude(b)) % TAU + TAU) % TAU;
  if (Math.min(delta, TAU - delta) <= critical) {
    return { firstUtcMs: startUtcMs, ongoing: true, evaluations: 1, complete: true };
  }
  const relativeRate = TAU * (1 / a.periodSec - 1 / b.periodSec);
  if (relativeRate === 0) {
    return { firstUtcMs: null, ongoing: false, evaluations: 1, complete: true };
  }
  const entry = relativeRate > 0 ? TAU - critical : critical;
  const advance = relativeRate > 0
    ? ((entry - delta) % TAU + TAU) % TAU
    : ((delta - entry) % TAU + TAU) % TAU;
  const firstUtcMs = startUtcMs + advance / Math.abs(relativeRate) * 1000;
  return { firstUtcMs: firstUtcMs <= endUtcMs ? firstUtcMs : null,
    ongoing: false, evaluations: 1, complete: true };
}

/**
 * Seek earliest contact in time order by bisecting only intervals that
 * cannot be excluded by conservative local velocity and acceleration bounds.
 * Unlike fixed 768-point sampling, a brief contact between two samples
 * lasting >=1 ms cannot be silently rejected when the scan finishes
 * within its budget. Sub-millisecond micro-grazes are outside resolution.
 */
async function firstContact(
  pair: CandidatePair, startUtcMs: number, endUtcMs: number,
  budget: number, cancelled: () => boolean
): Promise<PairResult> {
  const circular = circularSiblingContact(pair, startUtcMs, endUtcMs);
  if (circular) return circular;
  const { sampleAt, maxDistanceRateMps, maxRelativeAccelerationMps2 } =
    relativeMotion(pair);
  let evaluations = 1;
  const initial = sampleAt(startUtcMs);
  if (initial.distanceM <= pair.sumR) {
    return { firstUtcMs: startUtcMs, ongoing: true, evaluations, complete: true };
  }
  if (!Number.isFinite(initial.distanceM) ||
      !Number.isFinite(maxDistanceRateMps) || budget < 2) {
    return { firstUtcMs: null, ongoing: false, evaluations, complete: false };
  }
  const final = sampleAt(endUtcMs);
  evaluations++;
  if (!Number.isFinite(final.distanceM)) {
    return { firstUtcMs: null, ongoing: false, evaluations, complete: false };
  }
  const stack: Interval[] = [{
    left: startUtcMs, right: endUtcMs,
    leftSample: initial, rightSample: final
  }];
  while (stack.length > 0) {
    if (cancelled()) throw new Error('Forecast cancelled');
    const current = stack.pop()!;
    const dtMs = current.right - current.left;
    const boundM = conservativeSeparationChangeBoundM(
      current.leftSample, current.rightSample, dtMs / 1000,
      maxDistanceRateMps, maxRelativeAccelerationMps2);
    // Each instant is at most half an interval from an endpoint. Both
    // endpoint positions and a rigorous acceleration bound certify this
    // WHOLE interval as outside the combined physical radius.
    if (Math.min(current.leftSample.distanceM,
        current.rightSample.distanceM) - boundM > pair.sumR) continue;
    if (current.leftSample.distanceM <= pair.sumR) {
      return { firstUtcMs: current.left, ongoing: false, evaluations, complete: true };
    }
    if (dtMs <= CONTACT_SEARCH_INTERVAL_MS) {
      if (current.rightSample.distanceM <= pair.sumR) {
        let left = current.left, right = current.right;
        for (let i = 0; i < 24; i++) {
          const mid = (left + right) / 2;
          const dMid = sampleAt(mid).distanceM;
          evaluations++;
          if (dMid <= pair.sumR) right = mid;
          else left = mid;
        }
        return { firstUtcMs: right, ongoing: false, evaluations, complete: true };
      }
      // If both endpoints are outside, an entire hidden overlap must last
      // <1 ms. Our event count is explicitly complete only for >=1 ms
      // episodes; this cannot exclude instantaneous/submillisecond grazes.
      continue;
    }
    if (evaluations >= budget) {
      return { firstUtcMs: null, ongoing: false, evaluations, complete: false };
    }
    const mid = (current.left + current.right) / 2;
    const middle = sampleAt(mid);
    evaluations++;
    if (!Number.isFinite(middle.distanceM)) {
      return { firstUtcMs: null, ongoing: false, evaluations, complete: false };
    }
    stack.push({ left: mid, right: current.right,
      leftSample: middle, rightSample: current.rightSample });
    stack.push({ left: current.left, right: mid,
      leftSample: current.leftSample, rightSample: middle });
    if (evaluations % 256 === 0) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  }
  return { firstUtcMs: null, ongoing: false, evaluations, complete: true };
}

/**
 * On-demand physical-radius screening; never uses LOG/EXAG coordinates.
 * A completed zero-result search has bounded numerical coverage under
 * fixed Keplerian elements; unresolved intervals are counted explicitly.
 * No N-body perturbations or literal Elite Dangerous collisions are modeled.
 */
export async function forecastPotentialOverlaps(
  tree: BodyTree, startUtcMs: number, horizonDays: number,
  cancelled: () => boolean = () => false
): Promise<EncounterForecast> {
  if (!Number.isFinite(startUtcMs) || !Number.isFinite(horizonDays) ||
      horizonDays <= 0 || horizonDays > MAX_HORIZON_DAYS) {
    throw new RangeError('Unsupported forecast horizon');
  }
  const endUtcMs = startUtcMs + horizonDays * DAY_MS;
  if (!isSupportedSimulationTime(startUtcMs) || !isSupportedSimulationTime(endUtcMs)) {
    throw new RangeError('Forecast exceeds the supported Elite calendar range (0000–99999)');
  }
  const all = [...tree.nodes.values()].filter(
    // Forecasts are journal-only, whichever tree is passed.
    node => !node.inferred && !node.communityOnly && (node.kind === 'Star' || node.kind === 'Planet')
  );
  const atStart = positionsAt(tree, startUtcMs, 'linear', 1);
  const eligible: CandidateBody[] = all.flatMap(node => {
    const radiusM = numberField(node.scan, 'Radius');
    const chain = motionChain(tree, node);
    return radiusM !== null && radiusM > 0 && atStart.get(node.id) && chain
      ? [{ node, radiusM, chain }] : [];
  });
  const bodies = eligible.slice(0, MAX_BODIES);
  const pairs: CandidatePair[] = [];
  for (let i = 0; i < bodies.length; i++) {
    for (let j = i + 1; j < bodies.length; j++) {
      const pair = { a: bodies[i], b: bodies[j],
        sumR: bodies[i].radiusM + bodies[j].radiusM };
      if (!disjointRadialBands(pair)) pairs.push(pair);
    }
  }
  // Same-parent siblings receive priority because they have a clear
  // physical reference frame and are the common class of moon collisions.
  pairs.sort((p, q) =>
    Number(q.a.node.parentId !== null &&
      q.a.node.parentId === q.b.node.parentId) -
    Number(p.a.node.parentId !== null &&
      p.a.node.parentId === p.b.node.parentId));
  const output: EncounterForecast = {
    startUtcMs, endUtcMs, examinedBodies: bodies.length,
    physicalBodies: all.length, eligibleBodies: eligible.length,
    candidatePairs: pairs.length, completePairs: 0, incompletePairs: 0,
    samples: 0, cappedBodies: eligible.length > MAX_BODIES,
    cappedSamples: false, events: []
  };
  for (let i = 0; i < pairs.length; i++) {
    if (cancelled()) throw new Error('Forecast cancelled');
    const budget = Math.min(MAX_PAIR_EVALUATIONS, MAX_TOTAL_EVALUATIONS - output.samples);
    if (budget < 2) {
      output.incompletePairs += pairs.length - i;
      break;
    }
    const pair = pairs[i];
    const result = await firstContact(pair, startUtcMs, endUtcMs, budget, cancelled);
    output.samples += result.evaluations;
    if (result.complete) output.completePairs++;
    else output.incompletePairs++;
    // Preserve a modeled contact even if an earlier interval was too
    // expensive to certify. Label it provisional; never silently suppress
    // a useful detected encounter simply because timing coverage is partial.
    if (result.firstUtcMs !== null) {
      output.events.push({
        firstContactUtcMs: result.firstUtcMs,
        bodyAId: pair.a.node.id, bodyBId: pair.b.node.id,
        bodyA: pair.a.node.name, bodyB: pair.b.node.name,
        ongoingAtStart: result.ongoing,
        partialCoverage: !result.complete,
        combinedRadiiM: pair.sumR
      });
    }
  }
  output.cappedSamples = output.incompletePairs > 0;
  output.events.sort((a, b) => a.firstContactUtcMs - b.firstContactUtcMs);
  return output;
}

/** A candidate geometric overlap interval with unchanged Keplerian orbits. */
export interface RecurringOverlap {
  firstContactUtcMs: number;
  /** Null means still overlapping at the end of the requested horizon. */
  lastContactUtcMs: number | null;
  ongoingAtStart: boolean;
  /** Incomplete time coverage makes this event provisional. */
  provisional: boolean;
}

export interface PairRecurrenceForecast {
  startUtcMs: number;
  endUtcMs: number;
  bodyAId: number;
  bodyBId: number;
  bodyA: string;
  bodyB: string;
  /** Approximate cycle of relative mean orbital phase, NOT collision cadence. */
  synodicDays: number | null;
  /** Intervals between *detected modeled overlaps*, if at least two occur. */
  observedIntervalsDays: number[];
  episodes: RecurringOverlap[];
  evaluations: number;
  /** False when the search budget, episode cap, wall-clock limit (`terminationReason: 'time'`) or an uncertain segment is reached. */
  complete: boolean;
  maxEpisodes: number;
  truncated: boolean;
  terminationReason: 'time' | 'work' | 'episode' | 'precision' | null;
}

const MAX_RECURRENCE_HORIZON_DAYS = 50 * 365;
const RECURRENCE_MAX_EVALUATIONS = 300_000;
const RECURRENCE_PAIR_EVALUATIONS = 90_000;
const RECURRENCE_MAX_EPISODES = 48;
const RECURRENCE_MAX_WALL_MS = 12_000;

export function siblingSynodicDays(
  tree: BodyTree, bodyAId: number, bodyBId: number
): number | null {
  const a = tree.nodes.get(bodyAId);
  const b = tree.nodes.get(bodyBId);
  if (!a || !b || a.parentId === null || a.parentId !== b.parentId ||
      !a.orbit.elements || !b.orbit.elements) return null;
  const p = a.orbit.elements.periodSec, q = b.orbit.elements.periodSec;
  const delta = Math.abs(p - q);
  if (!Number.isFinite(p) || !Number.isFinite(q) ||
      p <= 0 || q <= 0 || delta <= Math.max(p, q) * 1e-12) return null;
  const days = p * q / delta / (DAY_MS / 1000);
  return Number.isFinite(days) && days > 0 ? days : null;
}

interface ExitResult {
  exitUtcMs: number | null;
  evaluations: number;
  complete: boolean;
}

/** Circular siblings have an exact exit phase as well as an exact entry. */
function circularSiblingExit(
  pair: CandidatePair, startUtcMs: number, endUtcMs: number
): ExitResult | null {
  const a = pair.a.node.orbit.elements;
  const b = pair.b.node.orbit.elements;
  if (!a || !b || pair.a.node.parentId === null ||
      pair.a.node.parentId !== pair.b.node.parentId ||
      a.eccentricity !== 0 || b.eccentricity !== 0 ||
      a.inclinationDeg !== b.inclinationDeg ||
      a.ascendingNodeDeg !== b.ascendingNodeDeg) return null;

  const radiusA = a.semiMajorAxis;
  const radiusB = b.semiMajorAxis;
  const cosine = (radiusA * radiusA + radiusB * radiusB - pair.sumR ** 2) /
    (2 * radiusA * radiusB);
  if (!Number.isFinite(cosine) || cosine > 1) return null;
  const critical = Math.acos(Math.max(-1, Math.min(1, cosine)));
  const phase = (orbit: OrbitalElements): number => {
    const elapsed = ((startUtcMs - orbit.epochMs) / 1000) % orbit.periodSec;
    return (orbit.meanAnomalyDeg - orbit.periapsisDeg) * Math.PI / 180 +
      TAU * elapsed / orbit.periodSec;
  };
  const delta = ((phase(a) - phase(b)) % TAU + TAU) % TAU;
  // Unwrap around conjunction at 0. Negative means approaching from below.
  const signed = delta > Math.PI ? delta - TAU : delta;
  const rate = TAU * (1 / a.periodSec - 1 / b.periodSec);
  // firstExit is called with firstContact's analytically computed entry
  // timestamp. At present-day UTC magnitudes (~1.8e12 ms, between 2^40 and
  // 2^41) a double's spacing is 2^-12 ms (~0.24 us), so the stored entry time
  // can round enough to nudge the recomputed phase just outside the exact
  // contact angle. One millisecond of angular tolerance is a generous margin
  // for this handoff; the physical radii are never widened.
  const entryPhaseTolerance = Math.max(1e-11, Math.abs(rate) * 0.001);
  if (Math.abs(signed) > critical + entryPhaseTolerance) return null;
  if (rate === 0 || critical >= Math.PI) {
    // Already intersecting with no evolving relative phase, or permanently
    // intersecting spherical shells; no exit in the requested window.
    return { exitUtcMs: null, evaluations: 1, complete: true };
  }
  const clamped = Math.max(-critical, Math.min(critical, signed));
  const seconds = rate > 0
    ? (critical - clamped) / rate
    : (clamped + critical) / Math.abs(rate);
  const exitUtcMs = startUtcMs + seconds * 1000;
  return { exitUtcMs: exitUtcMs <= endUtcMs ? exitUtcMs : null,
    evaluations: 1, complete: true };
}

/** Inverse of the entry search: find the first exit from physical overlap. */
async function firstExit(
  pair: CandidatePair, startUtcMs: number, endUtcMs: number,
  budget: number, cancelled: () => boolean
): Promise<ExitResult> {
  const circular = circularSiblingExit(pair, startUtcMs, endUtcMs);
  if (circular) return circular;
  const { sampleAt, maxDistanceRateMps, maxRelativeAccelerationMps2 } =
    relativeMotion(pair);
  let initial = sampleAt(startUtcMs);
  let evaluations = 1;
  if (!Number.isFinite(initial.distanceM) ||
      !Number.isFinite(maxDistanceRateMps) || budget < 2) {
    return { exitUtcMs: null, evaluations, complete: false };
  }
  if (initial.distanceM > pair.sumR) {
    // A rounded first-contact timestamp can be just outside the sphere.
    // Check at most one second forward; do not invent a missing overlap.
    const insideUtcMs = Math.min(endUtcMs, startUtcMs + CONTACT_REPORT_TOLERANCE_MS);
    const inside = sampleAt(insideUtcMs);
    evaluations++;
    if (inside.distanceM > pair.sumR || !Number.isFinite(inside.distanceM)) {
      return { exitUtcMs: startUtcMs, evaluations, complete: false };
    }
    startUtcMs = insideUtcMs;
    initial = inside;
  }
  const final = sampleAt(endUtcMs);
  evaluations++;
  if (!Number.isFinite(final.distanceM)) {
    return { exitUtcMs: null, evaluations, complete: false };
  }
  const stack: Interval[] = [{
    left: startUtcMs, right: endUtcMs,
    leftSample: initial, rightSample: final
  }];
  while (stack.length > 0) {
    if (cancelled()) throw new Error('Recurrence forecast cancelled');
    const current = stack.pop()!;
    const dtMs = current.right - current.left;
    const boundM = conservativeSeparationChangeBoundM(
      current.leftSample, current.rightSample, dtMs / 1000,
      maxDistanceRateMps, maxRelativeAccelerationMps2);
    // True inside-certification for an entire interval, not an assumption
    // that a visually close trajectory implies physical intersection.
    if (Math.max(current.leftSample.distanceM,
        current.rightSample.distanceM) + boundM < pair.sumR) continue;

    if (current.leftSample.distanceM > pair.sumR) {
      return { exitUtcMs: current.left, evaluations, complete: true };
    }
    if (dtMs <= CONTACT_SEARCH_INTERVAL_MS) {
      if (current.rightSample.distanceM > pair.sumR) {
        let left = current.left, right = current.right;
        for (let i = 0; i < 24; i++) {
          const mid = (left + right) / 2;
          const dMid = sampleAt(mid).distanceM;
          evaluations++;
          if (dMid > pair.sumR) right = mid;
          else left = mid;
        }
        return { exitUtcMs: right, evaluations, complete: true };
      }
      // A gap wholly inside <=1 ms cannot split two resolvable episodes.
      // Submillisecond interruptions remain outside the forecast guarantee.
      continue;
    }
    if (evaluations >= budget) {
      return { exitUtcMs: null, evaluations, complete: false };
    }
    const mid = (current.left + current.right) / 2;
    const middle = sampleAt(mid);
    evaluations++;
    if (!Number.isFinite(middle.distanceM)) {
      return { exitUtcMs: null, evaluations, complete: false };
    }
    stack.push({ left: mid, right: current.right,
      leftSample: middle, rightSample: current.rightSample });
    stack.push({ left: current.left, right: mid,
      leftSample: current.leftSample, rightSample: middle });
    if (evaluations % 256 === 0) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  }
  return { exitUtcMs: null, evaluations, complete: true };
}

/**
 * Predict repeated geometric surface overlaps for one selected physical pair,
 * assuming *unchanged* independent Keplerian trajectories after every event.
 *
 * Each detected interval has a separate entry and exit; no event is inferred
 * merely from synodic alignment. The search has strict work/event limits and
 * exposes incomplete coverage instead of claiming a definitive frequency.
 */
export async function forecastPairRecurrences(
  tree: BodyTree, bodyAId: number, bodyBId: number,
  startUtcMs: number, horizonDays: number,
  cancelled: () => boolean = () => false
): Promise<PairRecurrenceForecast> {
  if (!Number.isSafeInteger(bodyAId) || !Number.isSafeInteger(bodyBId) ||
      bodyAId === bodyBId || !Number.isFinite(startUtcMs) ||
      !Number.isFinite(horizonDays) ||
      horizonDays <= 0 || horizonDays > MAX_RECURRENCE_HORIZON_DAYS) {
    throw new RangeError('Invalid recurrence query');
  }
  const endUtcMs = startUtcMs + horizonDays * DAY_MS;
  if (!isSupportedSimulationTime(startUtcMs) || !isSupportedSimulationTime(endUtcMs)) {
    throw new RangeError('Recurrence forecast exceeds the supported Elite calendar range (0000–99999)');
  }
  const a = tree.nodes.get(bodyAId), b = tree.nodes.get(bodyBId);
  if (!a || !b || a.inferred || b.inferred || a.communityOnly || b.communityOnly ||
      (a.kind !== 'Star' && a.kind !== 'Planet') ||
      (b.kind !== 'Star' && b.kind !== 'Planet')) {
    throw new RangeError('Both physical bodies must be known');
  }
  const radiusA = numberField(a.scan, 'Radius');
  const radiusB = numberField(b.scan, 'Radius');
  const chainA = motionChain(tree, a), chainB = motionChain(tree, b);
  const atStart = positionsAt(tree, startUtcMs, 'linear', 1);
  if (radiusA === null || radiusA <= 0 || radiusB === null || radiusB <= 0 ||
      !chainA || !chainB || !atStart.get(bodyAId) || !atStart.get(bodyBId)) {
    throw new RangeError('Physical radii and orbital phases are required');
  }
  const pair: CandidatePair = {
    a: { node: a, radiusM: radiusA, chain: chainA },
    b: { node: b, radiusM: radiusB, chain: chainB },
    sumR: radiusA + radiusB
  };
  const report: PairRecurrenceForecast = {
    startUtcMs, endUtcMs, bodyAId, bodyBId,
    bodyA: a.name, bodyB: b.name,
    synodicDays: siblingSynodicDays(tree, bodyAId, bodyBId),
    observedIntervalsDays: [], episodes: [],
    evaluations: 0, complete: true,
    maxEpisodes: RECURRENCE_MAX_EPISODES, truncated: false,
    terminationReason: null
  };
  if (disjointRadialBands(pair)) return report;
  // Only siblings (bodies orbiting the same parent: moons, planets or stars)
  // share a common physical reference frame. For those,
  // conservative deviation bounds permit skipping conjunction-impossible
  // years WITHOUT ever assuming an alignment is a collision. More complex
  // hierarchies retain the general (slower) physical distance search.
  const orbitalA = a.orbit.elements, orbitalB = b.orbit.elements;
  const windows = a.parentId !== null && a.parentId === b.parentId &&
    orbitalA && orbitalB
    ? conservativeContactWindows(orbitalA, orbitalB, pair.sumR, startUtcMs, endUtcMs)
    : null;
  const searchWindows = windows ?? [{ startUtcMs, endUtcMs }];
  const beganAt = performance.now();
  const timedOut = () => performance.now() - beganAt >= RECURRENCE_MAX_WALL_MS;
  const stopping = () => cancelled() || timedOut();
  for (const window of searchWindows) {
    let cursor = window.startUtcMs;
    while (cursor < window.endUtcMs) {
    if (cancelled()) throw new Error('Recurrence forecast cancelled');
    if (timedOut()) {
      report.truncated = true;
      report.complete = false;
      report.terminationReason = 'time';
      break;
    }
    if (report.episodes.length >= RECURRENCE_MAX_EPISODES) {
      report.truncated = true;
      report.complete = false;
      report.terminationReason = 'episode';
      break;
    }
    const budget = Math.min(
      RECURRENCE_PAIR_EVALUATIONS, RECURRENCE_MAX_EVALUATIONS - report.evaluations
    );
    if (budget < 2) {
      report.truncated = true;
      report.complete = false;
      report.terminationReason = 'work';
      break;
    }
    let entry: PairResult;
    try {
      entry = await firstContact(pair, cursor, window.endUtcMs, budget, stopping);
    } catch (error) {
      if (cancelled()) throw error;
      if (!timedOut()) throw error;
      report.truncated = true;
      report.complete = false;
      report.terminationReason = 'time';
      break;
    }
    report.evaluations += entry.evaluations;
    if (!entry.complete) report.complete = false;
    if (entry.firstUtcMs === null) {
      if (!entry.complete) {
        report.truncated = true;
        report.terminationReason = entry.evaluations >= budget ? 'work' : 'precision';
      }
      break;
    }
    const remainingBudget = Math.min(
      RECURRENCE_PAIR_EVALUATIONS, RECURRENCE_MAX_EVALUATIONS - report.evaluations
    );
    if (remainingBudget < 2) {
      report.episodes.push({
        firstContactUtcMs: entry.firstUtcMs, lastContactUtcMs: null,
        ongoingAtStart: report.episodes.length === 0 && entry.ongoing,
        provisional: true
      });
      report.complete = false;
      report.truncated = true;
      report.terminationReason = 'work';
      break;
    }
    let exit: ExitResult;
    try {
      exit = await firstExit(
        pair, entry.firstUtcMs, window.endUtcMs, remainingBudget, stopping
      );
    } catch (error) {
      if (cancelled()) throw error;
      if (!timedOut()) throw error;
      report.complete = false;
      report.truncated = true;
      report.terminationReason = 'time';
      break;
    }
    report.evaluations += exit.evaluations;
    if (!exit.complete) report.complete = false;
    report.episodes.push({
      firstContactUtcMs: entry.firstUtcMs,
      lastContactUtcMs: exit.exitUtcMs,
      ongoingAtStart: report.episodes.length === 0 && entry.ongoing,
      provisional: !entry.complete || !exit.complete
    });
    if (exit.exitUtcMs === null) {
      if (!exit.complete) {
        report.truncated = true;
        report.terminationReason = exit.evaluations >= remainingBudget ? 'work' : 'precision';
      }
      break;
    }
    if (exit.exitUtcMs >= window.endUtcMs) break;
    // Step one millisecond beyond exit so a boundary cannot generate the
    // same episode twice. Distinct episodes closer than 1 ms remain unresolved.
    cursor = Math.max(cursor + 1, exit.exitUtcMs + 1);
    }
    if (report.truncated) break;
  }
  if (!report.complete && report.terminationReason === null) {
    report.terminationReason = 'precision';
  }
  report.observedIntervalsDays = report.episodes.slice(1).map(
    (item, index) => (item.firstContactUtcMs -
      report.episodes[index].firstContactUtcMs) / DAY_MS
  );
  return report;
}

/** Summary metrics deliberately omit dates: modelled recurrence frequency,
 * not a schedule or a claim of observed in-game impacts. */
export interface PairRecurrenceSummary {
  modeledOverlapCount: number;
  horizonDays: number;
  /** Null when incomplete/provisional coverage would bias the rate. */
  modeledOverlapsPerYear: number | null;
  /** Reciprocal within-horizon count rate; not a constant periodicity. */
  modeledYearsPerOverlap: number | null;
  /** Null without two contacts or when any search interval is unresolved. */
  meanIntervalDays: number | null;
  coverageComplete: boolean;
}

export function summarizePairRecurrences(
  report: PairRecurrenceForecast
): PairRecurrenceSummary {
  const horizonDays = (report.endUtcMs - report.startUtcMs) / DAY_MS;
  const complete = report.complete && !report.truncated &&
    report.episodes.every(item => !item.provisional) &&
    Number.isFinite(horizonDays) && horizonDays > 0;
  // The first episode may already be overlapping at scan start. Its
  // actual entry is then unknown, so exclude that partial gap from the
  // mean interval between fully observed contact onsets.
  const intervals = report.episodes[0]?.ongoingAtStart
    ? report.observedIntervalsDays.slice(1)
    : report.observedIntervalsDays;
  return {
    modeledOverlapCount: report.episodes.length,
    horizonDays,
    modeledOverlapsPerYear: complete
      ? report.episodes.length * 365 / horizonDays : null,
    modeledYearsPerOverlap: complete && report.episodes.length > 0
      ? horizonDays / (365 * report.episodes.length) : null,
    meanIntervalDays: complete && intervals.length > 0
      ? intervals.reduce((sum, days) => sum + days, 0) / intervals.length
      : null,
    coverageComplete: complete
  };
}

/**
 * Return the first *future* confirmed contact for this pair in an already
 * COMPLETED recurrence search. No new simulation work is required.
 *
 * Incomplete searches cannot certify that an earlier event was not missed;
 * an 'up next' control must not silently present a provisional candidate
 * as the first upcoming collision.
 */
export function nextConfirmedRecurringOverlap(
  report: PairRecurrenceForecast, afterUtcMs: number
): RecurringOverlap | null {
  if (!report.complete || report.truncated ||
      report.episodes.some(episode => episode.provisional) ||
      !Number.isFinite(afterUtcMs)) return null;
  let next: RecurringOverlap | null = null;
  for (const episode of report.episodes) {
    if (episode.provisional || episode.ongoingAtStart ||
        !Number.isFinite(episode.firstContactUtcMs) ||
        episode.firstContactUtcMs <= afterUtcMs + 1) continue;
    if (next === null || episode.firstContactUtcMs < next.firstContactUtcMs) {
      next = episode;
    }
  }
  return next;
}
