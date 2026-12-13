import type { GalacticPositionRecord } from './galacticCoordinates.ts';
import type { DiscoveryEvidence } from './discoveryEvidence.ts';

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
  /** Native indexed discoveries; absent in synthetic previews. */
  discoveryMatches?: BodyMatch[];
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
  /** Issue #102: the user's own local giant observations (desktop catalog only). */
  gasObservations?: GasObservation[];
  /** Issue #102: EDGGG catalogue entries matched to bodies of this system (desktop catalog only). */
  gasCatalogue?: GasCatalogueMatch[];
}
/** Issue #102: one bundled EDGGG catalogue entry matched natively to an exact
 * scanned body (name + StarPos + class corroboration); see gasGiantEvidence.ts. */
export interface GasCatalogueMatch {
  bodyId: number;
  number: number;
  system: string;
  body: string;
  page: string;
  /** `confirmed` (name, recorded StarPos and class corroborate), `unverified`
   * (no recorded StarPos: shown, not counted) or `conflict` (contradictory or ambiguous). */
  status: 'confirmed' | 'unverified' | 'conflict';
  notes: string[];
  attribution: string;
}
/** Issue #102: one local, editable Green Gas Giant observation of an exact
 * body. User data, never a journal fact; see domain/gasGiantEvidence.ts. */
export interface GasObservation {
  bodyId: number;
  bodyName: string | null;
  observation: 'green' | 'notGreen';
  note: string | null;
  createdAt: string;
  updatedAt: string;
  /** The observed body is missing, renamed or no longer a giant. */
  identityConflict: boolean;
}
/** A cached body that satisfied a contents filter (exact journal facet). */
export interface BodyMatch {
  bodyId: number;
  bodyName: string;
  facet: string;
  evidence?: DiscoveryEvidence[];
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
  discoveryIndexRebuilt: boolean;
  /** Versioned import changed catalog data, even without new journal events. */
  catalogMigrationChanged?: boolean;
  /** Present only when the one-time historical coordinate backfill ran. */
  coordinateBackfill?: CoordinateBackfillReport;
  /** Issue #178: the latest eligible planet/moon Scan read from appended
   * journal lines (never from a replay or a re-read file). Committed when
   * the report arrives; whether it is live activity is decided by the caller. */
  latestPlanetScan?: LiveBodyScan;
  /** #199: latest committed live Scan of a newly catalogued physical star or world. */
  latestDiscoveryScan?: LiveBodyScan;
}

/** Exact scanned-body identity; the 64-bit address stays decimal text. */
export interface LiveBodyScan {
  systemAddress: string;
  bodyId: number;
  /** The event's journal timestamp text as recorded (UTC; empty if absent). */
  timestamp: string;
  /** `Scan`, or `SAAScanComplete` (a completed surface mapping). */
  event: 'Scan' | 'SAAScanComplete';
}

export type StartupRecoveryReason =
  | 'missing'
  | 'disconnected'
  | 'inaccessible'
  | 'locked'
  | 'corrupted'
  | 'invalidConfig';

export type RecoveryMode = 'existing' | 'new';

export interface StartupRecovery {
  reason: StartupRecoveryReason;
  message: string;
  savedDatabasePath: string;
  savedDatabaseDirectory: string;
  defaultDatabaseDirectory: string;
  savedCatalogPresent: boolean;
}

export function recoveryTitle(reason: StartupRecoveryReason): string {
  switch (reason) {
    case 'missing': return 'Saved catalog not found';
    case 'disconnected': return 'Saved catalog drive or location is disconnected';
    case 'inaccessible': return 'Saved catalog cannot be accessed';
    case 'locked': return 'Saved catalog is currently in use';
    case 'corrupted': return 'Saved catalog appears corrupted or unrecognized';
    case 'invalidConfig': return 'Saved connection configuration is invalid';
  }
}

export function recoveryGuidance(recovery: StartupRecovery): string {
  switch (recovery.reason) {
    case 'disconnected':
      return 'Reconnect the drive or network share and click Try again, or explicitly choose another catalog below.';
    case 'locked':
      return 'Close any other Orbitographer window or program using this file and click Try again, or choose another catalog.';
    case 'inaccessible':
      return 'Check folder and file permissions (including read-only attributes) and click Try again, or choose another catalog.';
    case 'corrupted':
      return 'Back up the existing file before changing your connection. Creating a new catalog requires an unused folder and will not overwrite the existing file.';
    case 'invalidConfig':
      return 'Your saved connection file could not be read. Locate your existing catalog or create a new one to replace the invalid configuration.';
    case 'missing':
      return 'Restore the original file and click Try again, locate the catalog if you moved it, or create a new catalog.';
  }
}

export function initialRecoveryDatabaseDirectory(recovery: StartupRecovery, mode: RecoveryMode): string {
  if (mode === 'existing') {
    return recovery.reason === 'invalidConfig' ? recovery.defaultDatabaseDirectory : recovery.savedDatabaseDirectory;
  }
  return recovery.defaultDatabaseDirectory;
}

export function canSubmitConnection(options: {
  processing: boolean;
  recoveryMode: RecoveryMode | null;
  confirmReplace: boolean;
  journalDirectory: string;
  databaseDirectory: string;
}): boolean {
  if (options.processing) return false;
  if (!options.journalDirectory.trim() || !options.databaseDirectory.trim()) return false;
  if (options.recoveryMode !== null && !options.confirmReplace) return false;
  return true;
}

export interface StartupProgress {
  phase: string;
  upgrading: boolean;
  completed: number | null;
  total: number | null;
}

export interface DataConnection {
  configured: boolean;
  journalDirectory: string;
  databaseDirectory: string;
  databasePath: string;
  effectiveJournalDirectory: string;
  databaseOverride: boolean;
  journalCandidates?: string[];
  recovery?: StartupRecovery;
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
  /** Issue #102: the user's local giant observations (desktop catalog only). */
  gasObservations?: readonly GasObservation[];
  /** Issue #102: catalogue matches of this system (desktop catalog only). */
  gasCatalogue?: readonly GasCatalogueMatch[];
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

/** Native installed capacities; null means unavailable, never estimated. */
export interface GraphicsCapacity {
  vendorId: number;
  deviceId: number;
  dedicatedVideoBytes: number;
}
export interface HardwareCapacity {
  installedRamBytes: number | null;
  adapters: GraphicsCapacity[] | null;
}
