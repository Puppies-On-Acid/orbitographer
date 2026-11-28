import type { GalacticPositionRecord } from './galacticCoordinates.ts';

export type BodyKind = 'Star' | 'Planet' | 'Barycentre' | 'Unknown';
export type OrbitalQuality = 'full' | 'geometryOnly' | 'unknown';
export type Vector3 = { x: number; y: number; z: number };
export type RawScan = Record<string, unknown>;

export interface BodyRecord {
  id: number;
  name: string;
  kind: BodyKind;
  scan: RawScan;
}
export interface SystemSnapshot {
  address: string; // decimal string; never coerce a 64-bit system address to JS number
  name: string;
  bodies: BodyRecord[];
  /**
   * Journal-recorded Elite galactic StarPos (desktop catalog only). `null`
   * means no valid StarPos was recorded; synthetic demos omit it. Never
   * derived from names or addresses; see domain/galacticCoordinates.ts.
   */
  galacticPosition?: GalacticPositionRecord | null;
  /** Earliest available valid journal body Scan; not a first-discovery claim. */
  firstScanAt?: string | null;
  /** Latest observed Location/FSDJump visit; distinct from later Scan events. */
  lastVisitedAt?: string | null;
}
/** A cached body that satisfied a contents filter (exact journal facet). */
export interface BodyMatch {
  bodyId: number;
  bodyName: string;
  facet: string;
}
export interface SystemSummary {
  /** 64-bit SystemAddress as a decimal string; never convert to a JS number. */
  address: string;
  name: string;
  bodyCount: number;
  updatedAt: string;
  /** Contents-filtered searches only: first matching bodies and their total. */
  matches?: BodyMatch[];
  matchCount?: number;
}
export interface SystemSearchPage {
  items: SystemSummary[];
  total: number;
  nextOffset: number | null;
}
export interface ImportReport {
  journalDirectory: string;
  processedEvents: number;
  bodyUpdates: number;
  systemCount: number;
  /** Valid StarPos observations / rejected malformed StarPos in this import. */
  coordinateUpdates?: number;
  invalidCoordinates?: number;
  skippedJournalRecords?: number;
  deferredJournalFiles?: number;
  restartedJournalFiles?: number;
  /** Present only when the one-time historical coordinate backfill ran. */
  coordinateBackfill?: CoordinateBackfillReport;
}

export interface DataConnection {
  configured: boolean;
  journalDirectory: string;
  databaseDirectory: string;
  databasePath: string;
  effectiveJournalDirectory: string;
  databaseOverride: boolean;
}
export interface CoordinateBackfillReport {
  filesScanned: number;
  bytesScanned: number;
  travelEvents: number;
  validPositions: number;
  invalidPositions: number;
  missingPositions: number;
  elapsedMs: number;
}
/** Journal orbit shape/orientation. Units: metres and DEGREES (journal values,
 * read without inventing missing fields; see kepler.ts readOrbit). */
export interface OrbitalGeometry {
  /** Metres. */
  semiMajorAxis: number;
  eccentricity: number;
  inclinationDeg: number;
  periapsisDeg: number;
  ascendingNodeDeg: number;
}
/** Full phase: present only when period, mean anomaly and its epoch are recorded. */
export interface OrbitalElements extends OrbitalGeometry {
  /** Orbital period, seconds. */
  periodSec: number;
  meanAnomalyDeg: number;
  /** Unix ms when MeanAnomaly was OBSERVED (MeanAnomalyTimestamp), not the latest Scan time. */
  epochMs: number;
}
export interface OrbitalState {
  /** Recorded geometry is drawable, but its rates exceed finite solver bounds. */
  numericalLimit?: true;
  quality: OrbitalQuality;
  geometry: OrbitalGeometry | null;
  elements: OrbitalElements | null;
  reason?: string;
}
export interface BodyNode extends BodyRecord {
  /** Irreconcilable parent evidence. This detached node cannot anchor physics. */
  parentConflict?: boolean;
  parentId: number | null;
  children: number[];
  orbit: OrbitalState;
  /** True when the body exists only because another body's `Parents` names it
   * (no cached Scan): its `scan` is empty and its orbit quality is 'unknown'. */
  inferred: boolean;
}
export interface BodyTree {
  /** 64-bit SystemAddress as a decimal string; never convert to a JS number. */
  address: string;
  name: string;
  nodes: Map<number, BodyNode>;
}
export const EMPTY: Vector3 = { x: 0, y: 0, z: 0 };

export function numberField(scan: RawScan, key: string): number | null {
  const n = scan[key];
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}
export function textField(scan: RawScan, key: string): string | null {
  const value = scan[key];
  return typeof value === 'string' && value.trim() ? value : null;
}
