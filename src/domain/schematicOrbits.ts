/**
 * Historical journal illustration. This module supplies display positions only.
 * The journal tree and strict Kepler/lighting/forecast inputs stay independent.
 */
import { displayOffset, type DistanceMode } from './displayScale.ts';
import { positionsAt, systemAnchorId } from './hierarchy.ts';
import { finitePosition, offsetAtE, offsetAtTime, safeOrbitalMagnitude, solveKepler, wrapRadians } from './kepler.ts';
import { isAsteroidBeltCluster } from './orbitingBands.ts';
import { isUnresolved, orbitResolution } from './orbitResolution.ts';
import { fnv1a32, mulberry32 } from './seededRandom.ts';
import { numberField, type BodyTree, type OrbitalGeometry, type RawScan, type Vector3 } from './types.ts';
import { mapParentOffset, type SystemDisplayScaleContext } from './visualScaleV2.ts';

const ANGLE = Math.PI / 180;
const ILLUSTRATIVE_EPOCH = Date.UTC(2000, 0, 1, 12);
const FIELDS = {
  SemiMajorAxis: 'semi-major axis',
  Eccentricity: 'eccentricity',
  OrbitalInclination: 'inclination',
  Periapsis: 'argument of periapsis',
  AscendingNode: 'ascending node',
  OrbitalPeriod: 'orbital period',
  MeanAnomaly: 'orbital phase',
  MeanAnomalyTimestamp: 'phase observation time'
} as const;
type Field = keyof typeof FIELDS;
type Evidence = { status: 'recorded'; value: number } | { status: 'missing' | 'invalid' };

export function orbitalEvidence(scan: RawScan): Record<Field, Evidence> {
  return Object.fromEntries(Object.keys(FIELDS).map(key => {
    const raw = key === 'MeanAnomalyTimestamp' && !Object.hasOwn(scan, key) ? scan.timestamp : scan[key];
    const value = key === 'MeanAnomalyTimestamp'
      ? typeof raw === 'string' ? Date.parse(raw) : NaN : numberField(scan, key);
    const valid = value !== null && Number.isFinite(value) &&
      (key !== 'SemiMajorAxis' && key !== 'OrbitalPeriod' || safeOrbitalMagnitude(value)) &&
      (key !== 'Eccentricity' || value >= 0 && value < 1);
    return [key, valid ? { status: 'recorded', value } : { status: raw == null ? 'missing' : 'invalid' }];
  })) as Record<Field, Evidence>;
}

/**
 * Stable illustrative angles for one body (exact decimal SystemAddress +
 * BodyID). The node and phase come from `seedId` (the body's own id unless it
 * belongs to a supported pair); the static-slot angle is always its own.
 */
function seededAngles(address: string, id: number, seedId = id): { nodeAngle: number; phaseAngle: number; slotAngle: number } {
  const stream = (n: number) => mulberry32(fnv1a32('historical-orbit:' + address + ':' + n));
  const shared = stream(seedId);
  const nodeAngle = shared() * 360;
  const phaseAngle = shared() * 360;
  const own = stream(id);
  own(); own();
  const slotAngle = own() * Math.PI * 2;
  return { nodeAngle, phaseAngle, slotAngle };
}

type OrbitEvidence = ReturnType<typeof orbitalEvidence>;
function measured(evidence: OrbitEvidence, field: Field): number | null {
  const entry = evidence[field];
  return entry.status === 'recorded' ? entry.value : null;
}

const angleDistance = (a: number, b: number) => Math.abs((((a - b) % 360) + 540) % 360 - 180);

function compatiblePair(a: OrbitEvidence, b: OrbitEvidence): boolean {
  const required = ['SemiMajorAxis', 'OrbitalPeriod', 'Eccentricity', 'OrbitalInclination', 'Periapsis'] as const;
  const [axisA, periodA, eccA, incA, periA] = required.map(field => measured(a, field));
  const [axisB, periodB, eccB, incB, periB] = required.map(field => measured(b, field));
  if (axisA === null || axisB === null || periodA === null || periodB === null ||
      eccA === null || eccB === null || incA === null || incB === null || periA === null || periB === null ||
      Math.abs(periodA - periodB) > 1e-9 * Math.min(periodA, periodB) ||
      Math.abs(eccA - eccB) > 1e-6 || Math.abs(incA - incB) > 1e-4 ||
      angleDistance(periA, periB + 180) > 1e-3) return false;

  const nodeA = measured(a, 'AscendingNode'), nodeB = measured(b, 'AscendingNode');
  if (nodeA !== null && nodeB !== null && angleDistance(nodeA, nodeB) > 1e-3) return false;
  const phaseA = measured(a, 'MeanAnomaly'), phaseB = measured(b, 'MeanAnomaly');
  const epochA = measured(a, 'MeanAnomalyTimestamp'), epochB = measured(b, 'MeanAnomalyTimestamp');
  if (phaseA === null || phaseB === null)
    return (phaseA === null || epochA !== null) && (phaseB === null || epochB !== null);
  if (epochA === null || epochB === null) return false;
  const delta = (epochB - epochA) / 1000;
  return angleDistance(phaseA + 360 * (delta % periodA) / periodA, phaseB) <= 1e-3 &&
    angleDistance(phaseB - 360 * (delta % periodB) / periodB, phaseA) <= 1e-3;
}

/** Require an unambiguous pair under a recorded barycentric parent relationship. */
function orbitCompanion(tree: BodyTree, id: number, evidence: OrbitEvidence) {
  const body = tree.nodes.get(id)!;
  const parent = body.parentId === null ? undefined : tree.nodes.get(body.parentId);
  if (parent?.kind !== 'Barycentre') return null;
  const children = parent.children.map(child => ({
    id: child, evidence: orbitalEvidence(tree.nodes.get(child)!.scan)
  }));
  const matches = children.filter(other => other.id !== id && compatiblePair(evidence, other.evidence));
  if (matches.length !== 1) return null;
  const match = matches[0];
  return children.some(other => other.id !== id && other.id !== match.id &&
    compatiblePair(match.evidence, other.evidence)) ? null : match;
}


/**
 * The orbit a body is ILLUSTRATED on when its journal orbit is incomplete
 * (ADR-0045): recorded size and shape where present, a seeded node/phase
 * where absent. The lighting fallback for unscanned barycentres reuses it for the labelled Exploration lighting
 * estimate so the drawn and the lit geometry agree. Null without a recorded
 * semi-major axis: there is then no physical scale at all.
 */
export interface IllustrativeOrbit {
  geometry: OrbitalGeometry;
  /** Recorded period, or null (static illustration). */
  periodSec: number | null;
  meanAnomalyDeg: number;
  epochMs: number;
}

export function illustrativeOrbitFor(tree: BodyTree, id: number, evidence = orbitalEvidence(tree.nodes.get(id)!.scan)): IllustrativeOrbit | null {
  const value = (key: Field) => measured(evidence, key);
  const semiMajorAxis = value('SemiMajorAxis');
  if (semiMajorAxis === null) return null;
  const node = value('AscendingNode'), phase = value('MeanAnomaly');
  const companion = node === null || phase === null ? orbitCompanion(tree, id, evidence) : null;
  const { nodeAngle, phaseAngle } = seededAngles(tree.address, id, Math.min(id, companion?.id ?? id));
  const companionValue = (key: Field) => companion ? measured(companion.evidence, key) : null;
  const borrowedPhase = phase === null ? companionValue('MeanAnomaly') : null;
  return {
    geometry: {
      semiMajorAxis, eccentricity: value('Eccentricity') ?? 0,
      inclinationDeg: value('OrbitalInclination') ?? 0, periapsisDeg: value('Periapsis') ?? 0,
      ascendingNodeDeg: node ?? companionValue('AscendingNode') ?? nodeAngle
    },
    periodSec: value('OrbitalPeriod'),
    meanAnomalyDeg: phase ?? borrowedPhase ?? phaseAngle,
    epochMs: (phase !== null ? value('MeanAnomalyTimestamp') :
      borrowedPhase !== null ? companionValue('MeanAnomalyTimestamp') : null) ?? ILLUSTRATIVE_EPOCH
  };
}

/** Offset from the parent in METRES at `utcMs` on an illustrative orbit. */
export function illustrativeOffset(orbit: IllustrativeOrbit, utcMs: number): Vector3 {
  const { geometry, periodSec, meanAnomalyDeg, epochMs } = orbit;
  return periodSec === null
    ? offsetAtE(geometry, solveKepler(wrapRadians(meanAnomalyDeg * ANGLE), geometry.eccentricity))
    : offsetAtTime({ ...geometry, periodSec, meanAnomalyDeg, epochMs }, utcMs);
}

export type SchematicOrbit = {
  id: number;
  parentId: number | null;
  geometry: OrbitalGeometry | null;
  periodSec: number | null;
  meanAnomalyDeg: number;
  epochMs: number;
  offset: Vector3;
  evidence: Record<Field, Evidence>;
  cycle: boolean;
  unscannedAncestor: { kind: string; id: number } | null;
};
export type SchematicLayout = {
  entries: ReadonlyMap<number, SchematicOrbit>;
  anchors: ReadonlySet<number>;
  linearMetresPerUnit: number;
};

export function buildSchematicLayout(tree: BodyTree): SchematicLayout | undefined {
  const anchor = systemAnchorId(tree);
  const entries = new Map<number, SchematicOrbit>();
  const anchors = new Set<number>();
  const parents = new Map<number, number | null>();
  const ids = [...tree.nodes.keys()].sort((a, b) => a - b);
  for (const id of ids) {
    const node = tree.nodes.get(id)!;
    // Existing belt clusters already focus their host's recorded belt envelope.
    if (!isAsteroidBeltCluster(node) && isUnresolved(orbitResolution(tree, id, anchor))) {
      parents.set(id, node.parentId !== null && tree.nodes.has(node.parentId) ? node.parentId : null);
    }
  }
  if (!parents.size) return undefined;

  // Break one edge per malformed display cycle. Keep the actual Parents evidence.
  const cycleRoots = new Set<number>();
  const visited = new Set<number>();
  for (const id of parents.keys()) {
    const chain = new Set<number>();
    for (let next: number | null = id; next !== null && parents.has(next) && !visited.has(next); next = parents.get(next) ?? null) {
      if (chain.has(next)) {
        parents.set(next, null);
        cycleRoots.add(next);
        break;
      }
      chain.add(next);
    }
    for (const complete of chain) visited.add(complete);
  }

  const staticSiblings = new Map<number | null, number>();
  let maxExtent = 0;
  for (const [id, parentId] of parents) {
    const node = tree.nodes.get(id)!;
    const evidence = orbitalEvidence(node.scan);
    const { phaseAngle, slotAngle } = seededAngles(tree.address, id);
    const orbit = parentId === null ? null : illustrativeOrbitFor(tree, id, evidence);
    const geometry = orbit?.geometry ?? null;
    if (geometry) maxExtent = Math.max(maxExtent, geometry.semiMajorAxis / 80 * (1 + geometry.eccentricity));
    let unscannedAncestor: SchematicOrbit['unscannedAncestor'] = null;
    for (let ancestorId = parentId; ancestorId !== null;) {
      const ancestor = tree.nodes.get(ancestorId)!;
      if (ancestor.inferred) {
        unscannedAncestor = { kind: ancestor.kind.toLowerCase(), id: ancestorId };
        break;
      }
      ancestorId = parents.get(ancestorId) ?? null;
    }
    if (parentId !== null && tree.nodes.get(parentId)?.inferred) anchors.add(parentId);
    const slot = staticSiblings.get(parentId) ?? 0;
    if (!geometry) staticSiblings.set(parentId, slot + 1);
    // Unlocated objects are grouped in scene units. These offsets have no distance in metres.
    const radius = (parentId === null ? 12 : 4) * Math.sqrt(slot + 1);
    const angle = slotAngle + slot * 2.399963229728653;
    entries.set(id, {
      id, parentId, geometry, periodSec: orbit?.periodSec ?? measured(evidence, 'OrbitalPeriod'),
      meanAnomalyDeg: orbit?.meanAnomalyDeg ?? measured(evidence, 'MeanAnomaly') ?? phaseAngle,
      epochMs: orbit?.epochMs ?? (measured(evidence, 'MeanAnomaly') === null ? null : measured(evidence, 'MeanAnomalyTimestamp')) ?? ILLUSTRATIVE_EPOCH,
      offset: { x: radius * Math.cos(angle), y: radius * Math.sin(angle), z: 0 },
      evidence, cycle: cycleRoots.has(id), unscannedAncestor
    });
  }
  const hasRecordedOrbit = ids.some(id => {
    const node = tree.nodes.get(id)!;
    return !entries.has(id) && node.parentId !== null && node.orbit.elements !== null;
  });
  return { entries, anchors, linearMetresPerUnit: hasRecordedOrbit ? 0 : maxExtent };
}

export function displayPositionsAt(
  tree: BodyTree, utcMs: number, mode: DistanceMode, metresPerUnit: number,
  context: SystemDisplayScaleContext, layout?: SchematicLayout
): Map<number, Vector3 | null> {
  const positions = positionsAt(tree, utcMs, mode, metresPerUnit, context);
  if (!layout || !Number.isFinite(utcMs)) return positions;
  function place(id: number): Vector3 | null {
    const position = positions.get(id);
    if (position) return position;
    const entry = layout?.entries.get(id);
    if (!entry) return null;
    const parent = entry.parentId === null ? null : place(entry.parentId);
    const { geometry, periodSec, meanAnomalyDeg, epochMs } = entry;
    let delta = entry.offset;
    if (geometry) {
      const offset = illustrativeOffset({ geometry, periodSec, meanAnomalyDeg, epochMs }, utcMs);
      if (!finitePosition(offset)) return null;
      delta = mode === 'logarithmic' ? mapParentOffset(entry.parentId, offset, context)
        : displayOffset(offset, mode, metresPerUnit);
    }
    const result = parent ? { x: parent.x + delta.x, y: parent.y + delta.y, z: parent.z + delta.z } : delta;
    const finite = finitePosition(result) ? result : null;
    positions.set(id, finite);
    return finite;
  }
  for (const id of layout.entries.keys()) place(id);
  return positions;
}

export function schematicProvenance(entry: SchematicOrbit): string {
  const { evidence, geometry, periodSec, unscannedAncestor } = entry;
  const fields = Object.entries(evidence).filter(([key, field]) =>
    field.status !== 'recorded' && (key !== 'MeanAnomalyTimestamp' || evidence.MeanAnomaly.status === 'recorded'))
    .map(([key, field]) => FIELDS[key as Field] + ' ' + field.status);
  const placement = !geometry
    ? entry.cycle ? 'Symbolic placement because the recorded ancestry forms a loop.' : 'Symbolic placement in the system layout.'
    : periodSec === null ? 'Static orbit illustration without a usable recorded period.'
    : 'Illustration animated using the recorded orbital period.';
  const incomplete = fields.join(', ');
  const missing = incomplete ? incomplete[0].toUpperCase() + incomplete.slice(1) + '.' : '';
  const assumption = geometry && evidence.MeanAnomaly.status !== 'recorded'
    ? ' The starting phase is illustrative.' : geometry && periodSec !== null && evidence.MeanAnomalyTimestamp.status !== 'recorded'
      ? ' The recorded phase uses an illustrative reference time.' : '';
  const ancestry = unscannedAncestor
    ? ' Unscanned ' + unscannedAncestor.kind + ' ' + unscannedAncestor.id + ' is indicated by a diamond.' : '';
  return [placement + assumption, missing, ancestry.trim()].filter(Boolean).join(' ');
}
