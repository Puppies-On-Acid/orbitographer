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
  /** Scan keys filled or disputed by community data (only while it is enabled). */
  community?: BodyCommunity;
}
/** Per-body provenance of community (Spansh) data. Journal values always win. */
export interface BodyCommunity {
  /** Scan keys (plus `@name`/`@kind`) whose values came from community data. */
  filled: string[];
  /** Journal values kept where the community value disagrees. */
  conflicts: CommunityConflict[];
  /** P2b: the whole body is known only from community data (absent = false). */
  communityOnly?: boolean;
}
export interface CommunityConflict {
  key: string;
  journal: unknown;
  community: unknown;
}
export interface CommunityIdentityConflict {
  bodyId: number;
  journalName: string;
  communityName: string;
  journalKind: string;
  communityKind: string;
}
/** Community-data status of one system (present only while enabled). */
export interface SystemCommunity {
  provider: string;
  status: 'stored' | 'notFound' | 'none';
  retrievedAt: string | null;
  sourceUpdatedAt: string | null;
  filledFields: number;
  conflicts: number;
  /** Bodies only the stored record lists; counted, not drawn. */
  communityOnlyBodies: number;
  identityConflicts: CommunityIdentityConflict[];
  missingInfo: boolean;
  /** What is missing, grouped by kind with body counts. */
  missing: MissingSummary;
  /** P4: the journals never recorded this system; everything comes from community data (absent = false). */
  communityOnlySystem?: boolean;
}
/** The missing-info test's findings, grouped (sizes do not grow with the system). */
export interface MissingSummary {
  bodyCountUnknown: boolean;
  bodiesMissing?: MissingBodies;
  parentsMissing: number;
  unscannedBodies: number;
  /** Most frequent first. */
  fields: MissingField[];
}
export interface MissingBodies {
  recorded: number;
  known: number;
}
export interface MissingField {
  field: string;
  bodies: number;
}
/** Native community-data setting and store usage. */
export interface CommunityStatus {
  enabled: boolean;
  /** 0 = no limit. */
  limitMib: number;
  systems: number;
  bytes: number;
  location: string | null;
  /** P4: the user chose the folder (otherwise beside the journal catalogue). */
  customLocation: boolean;
  lastError: string | null;
}
/** P4: `choose` opens a folder dialog; `default` returns the store beside the catalogue. */
export type CommunityLocationChange = 'choose' | 'default';
export interface CommunityChange {
  enabled?: boolean;
  limitMib?: number;
}
export interface CommunityImport {
  imported: CommunityImportedSystem[];
  rejected: string[];
  evicted: number;
}
export interface CommunityImportedSystem {
  address: string; // decimal string
  name: string;
  bodies: number;
}
/**
 * One fetch attempt. `off`, `stored`, `skipped` and
 * `rateLimited` sent nothing; `fetched`/`notFound` stored an answer.
 */
export type CommunityFetchOutcome = 'off' | 'stored' | 'skipped' | 'rateLimited' | 'fetched' | 'notFound' | 'failed';
export interface CommunityFetch {
  outcome: CommunityFetchOutcome;
  retryAfterMs?: number;
  message?: string;
}
/** One Spansh search; `off`, `invalid` and `rateLimited` sent nothing. */
export type CommunitySearchOutcome = 'off' | 'invalid' | 'rateLimited' | 'found' | 'failed';
export interface CommunitySearch {
  outcome: CommunitySearchOutcome;
  /** Spansh's total match count (stops at 10,000). */
  count: number;
  /** At most ten, best first. */
  results: CommunitySearchResult[];
  retryAfterMs?: number;
  message?: string;
}
export interface CommunitySearchResult {
  address: string; // exact decimal id64
  name: string;
  /** Light years, Elite galactic frame. */
  x: number;
  y: number;
  z: number;
  /** In the journal catalogue: opens the normal view. */
  inCatalogue: boolean;
  /** A Spansh answer is stored: opening sends nothing. */
  stored: boolean;
}
/** A stored community system for the picker's offline search. */
export interface CommunityStoredSystem {
  address: string; // decimal string
  name: string;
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
  /** The user's own local giant observations (desktop catalog only). */
  gasObservations?: GasObservation[];
  /** EDGGG catalogue entries matched to bodies of this system (desktop catalog only). */
  gasCatalogue?: GasCatalogueMatch[];
  /** Stars and planets per the newest journal FSS honk; absent when never recorded. */
  recordedBodyCount?: number;
  /** Present only while community data is enabled. */
  community?: SystemCommunity;
  /**
   * Bodies known only from community data (journal Scan shape,
   * no `event`). Kept apart from `bodies`: only `buildHierarchy(system,
   * { community: true })` reads them, for drawing. Absent while disabled.
   */
  communityBodies?: BodyRecord[];
}
/** One bundled EDGGG catalogue entry matched natively to an exact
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
/** One local, editable Green Gas Giant observation of an exact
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
/** Native event sent as soon as a journal file grows or a new one appears (no payload);
 * mirrors `journal_watch::EVENT` in src-tauri/src/main.rs. */
export const JOURNAL_CHANGED_EVENT = 'journal-changed';
/** The interface's fallback refresh while journals are watched natively (was every 6 s). */
export const JOURNAL_FALLBACK_REFRESH_MS = 30_000;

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
  /** The latest eligible planet/moon Scan read from appended
   * journal lines (never from a replay or a re-read file). Committed when
   * the report arrives; whether it is live activity is decided by the caller. */
  latestPlanetScan?: LiveBodyScan;
  /** Latest committed live Scan of a newly catalogued physical star or world. */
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
  /** Known only from community data (Spansh); drawn and
   * inspectable, never counted, recorded or forecast. */
  communityOnly?: true;
}
export interface BodyTree {
  /** 64-bit SystemAddress as a decimal string; never convert to a JS number. */
  address: string;
  name: string;
  nodes: Map<number, BodyNode>;
  /** The user's local giant observations (desktop catalog only). */
  gasObservations?: readonly GasObservation[];
  /** Catalogue matches of this system (desktop catalog only). */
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
