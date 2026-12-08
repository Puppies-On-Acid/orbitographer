/**
 * Elite Dangerous galactic coordinate foundation (M3 Priority 9 Phase A).
 *
 * Pure functions only: no rendering, no Three.js, no orbital/scene state.
 * The Galactic frame here is COMPLETELY INDEPENDENT of Orbitographer's local
 * orbital frame (Kepler elements, LOG/REAL/EXAG display scaling). Journals do
 * not record how a system's orbital reference plane is oriented relative to
 * the Galaxy, so any later mapping of these directions onto the orrery scene
 * is a display convention that must be labelled as such, never physics.
 *
 * ## The Elite frame (journal `StarPos`)
 * - Units: light years. Origin: Sol at (0, 0, 0).
 * - +z points from Sol toward Sagittarius A* (IAU Galactic longitude l ~ 0).
 * - +y points toward the north Galactic pole (IAU b = +90 deg).
 * - +x points toward IAU Galactic longitude l = 270 deg.
 * - Therefore Elite (x, y, z) = (-Y, Z, X) of the right-handed IAU
 *   heliocentric Galactic Cartesian frame (X -> l=0,b=0; Y -> l=90; Z -> NGP),
 *   and the Elite axes form a LEFT-handed set (e_x x e_y = -e_z).
 *
 * Verified (tests/galacticCoordinates.test.ts) by converting the Elite
 * positions of Sagittarius A*, Sirius and Alpha Centauri into Galactic
 * longitude/latitude and comparing with their independently published ICRS
 * positions transformed by the IAU/Hipparcos Galactic pole definition.
 *
 * ## Galactic plane
 * The coordinate reference plane is Elite y = 0, i.e. the IAU b = 0 plane
 * through Sol. It is NOT the physical Galactic mid-plane: Sol lies roughly
 * 20 pc (~65 ly) above the mid-plane and Elite's Sagittarius A* sits at
 * y = -20.9 ly. Phase A reports heights relative to both the reference plane
 * and Sagittarius A* and makes no further mid-plane model claim.
 *
 * ## Core reference
 * The Galactic core reference is the in-game Sagittarius A* system position
 * (journal/EDSM-locked StarPos), ~25,900 ly from Sol. This is Elite's own
 * value (real-world R0 is ~26,670 ly, GRAVITY 2019); since every journal
 * position lives in Elite's galaxy, Elite's value is the correct one here.
 */

export const GALACTIC_FRAME_VERSION = 1;

/** Elite journal StarPos, light years, Sol origin, LEFT-handed (see above). */
export interface EliteGalacticVector { readonly x: number; readonly y: number; readonly z: number }
/** Right-handed IAU heliocentric Galactic Cartesian axes, light years. */
export interface IauGalacticVector { readonly x: number; readonly y: number; readonly z: number }

export const SOL_POSITION: EliteGalacticVector = Object.freeze({ x: 0, y: 0, z: 0 });
/**
 * In-game "Sagittarius A*" (SystemAddress 20578934), StarPos
 * [25.21875, -20.90625, 25899.96875] (EDSM coordinates, locked; queried
 * 2026-11-19). This is a fixed reference constant, not a journal observation.
 */
export const SAGITTARIUS_A_STAR_POSITION: EliteGalacticVector =
  Object.freeze({ x: 25.21875, y: -20.90625, z: 25899.96875 });
export const SAGITTARIUS_A_STAR_SYSTEM_ADDRESS = '20578934';

/** Matches the Rust ingestion sanity bound (catalog.rs MAX_STAR_POS_ABS_LY). */
export const MAX_STAR_POS_ABS_LY = 100_000;
/**
 * Inside this distance the direction to the core reference is not meaningful
 * (Elite positions are quantised to 1/32 ly and the "core" is a point).
 */
export const CORE_DIRECTION_MIN_DISTANCE_LY = 1;

const DEG = 180 / Math.PI;

export function isValidEliteComponent(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_STAR_POS_ABS_LY;
}

/** Elite (left-handed) -> IAU heliocentric Galactic Cartesian (right-handed). */
export function eliteToIauGalactic(v: EliteGalacticVector): IauGalacticVector {
  // `0 - x` (not `-x`) so a zero component never becomes -0.
  return { x: v.z, y: 0 - v.x, z: v.y };
}
/** IAU heliocentric Galactic Cartesian -> Elite StarPos axes. */
export function iauGalacticToElite(v: IauGalacticVector): EliteGalacticVector {
  return { x: 0 - v.y, y: v.z, z: v.x };
}

export function subtract(a: EliteGalacticVector, b: EliteGalacticVector): EliteGalacticVector {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
export function length(v: { x: number; y: number; z: number }): number {
  return Math.hypot(v.x, v.y, v.z);
}
export function distanceLy(a: EliteGalacticVector, b: EliteGalacticVector): number {
  return length(subtract(a, b));
}

/**
 * Galactic longitude/latitude (degrees) of a direction expressed in IAU
 * Galactic axes: l in [0, 360), b in [-90, 90]. Null for a zero vector.
 */
export function longitudeLatitude(v: IauGalacticVector): { longitudeDeg: number; latitudeDeg: number } | null {
  const r = length(v);
  if (!(r > 0)) return null;
  let longitudeDeg = Math.atan2(v.y, v.x) * DEG;
  if (longitudeDeg < 0) longitudeDeg += 360;
  if (longitudeDeg >= 360) longitudeDeg -= 360;
  const latitudeDeg = Math.asin(Math.max(-1, Math.min(1, v.z / r))) * DEG;
  return { longitudeDeg, latitudeDeg };
}

/**
 * Unit direction (IAU Galactic axes) for a Galactic longitude/latitude.
 * Inverse of `longitudeLatitude`.
 */
export function directionFromLongitudeLatitude(longitudeDeg: number, latitudeDeg: number): IauGalacticVector {
  const l = longitudeDeg / DEG;
  const b = latitudeDeg / DEG;
  return { x: Math.cos(b) * Math.cos(l), y: Math.cos(b) * Math.sin(l), z: Math.sin(b) };
}

export interface CoreDirection {
  /** Straight-line distance to the core reference (ly). */
  readonly distanceLy: number;
  /** Unit vector toward the core in Elite axes; null within CORE_DIRECTION_MIN_DISTANCE_LY (1 ly) of it. */
  readonly eliteDirection: EliteGalacticVector | null;
  /** The same unit vector in right-handed IAU Galactic axes; null within 1 ly of the core. */
  readonly iauDirection: IauGalacticVector | null;
  /**
   * Where the core appears on the sky of an observer at this system, as
   * Galactic l/b measured on axes PARALLEL to the IAU heliocentric axes
   * (not a re-centred galactocentric system). From Sol: l ~ 359.94, b ~ -0.05.
   */
  readonly apparentLongitudeDeg: number | null;
  readonly apparentLatitudeDeg: number | null;
  /** Distance from the core measured parallel to the reference plane (ly). */
  readonly inPlaneDistanceLy: number;
  /** Elite y: height above (+) / below (-) the Sol-based reference plane. */
  readonly heightAboveReferencePlaneLy: number;
  /** Elite y minus Sagittarius A*'s y: height relative to the core reference. */
  readonly heightRelativeToCoreLy: number;
}

/**
 * Direction and distance from any system with a known Elite position to the
 * Galactic core reference. Pure; works for any location including the far
 * side of the core and well above/below the plane.
 */
export function coreDirectionFrom(
  position: EliteGalacticVector, core: EliteGalacticVector = SAGITTARIUS_A_STAR_POSITION
): CoreDirection {
  const delta = subtract(core, position);
  const distance = length(delta);
  const inPlaneDistanceLy = Math.hypot(delta.x, delta.z);
  const heightAboveReferencePlaneLy = position.y;
  const heightRelativeToCoreLy = position.y - core.y;
  if (!(distance >= CORE_DIRECTION_MIN_DISTANCE_LY)) {
    return {
      distanceLy: distance, eliteDirection: null, iauDirection: null,
      apparentLongitudeDeg: null, apparentLatitudeDeg: null,
      inPlaneDistanceLy, heightAboveReferencePlaneLy, heightRelativeToCoreLy
    };
  }
  const eliteDirection = { x: delta.x / distance, y: delta.y / distance, z: delta.z / distance };
  const iauDirection = eliteToIauGalactic(eliteDirection);
  const sky = longitudeLatitude(iauDirection);
  return {
    distanceLy: distance, eliteDirection, iauDirection,
    apparentLongitudeDeg: sky?.longitudeDeg ?? null,
    apparentLatitudeDeg: sky?.latitudeDeg ?? null,
    inPlaneDistanceLy, heightAboveReferencePlaneLy, heightRelativeToCoreLy
  };
}

/**
 * Angle (degrees) between the directions to the core seen from two systems.
 * Used to demonstrate that the apparent core direction genuinely changes with
 * location. Null if either direction is undefined.
 */
export function coreDirectionSeparationDeg(a: CoreDirection, b: CoreDirection): number | null {
  if (!a.iauDirection || !b.iauDirection) return null;
  const dot = a.iauDirection.x * b.iauDirection.x + a.iauDirection.y * b.iauDirection.y
    + a.iauDirection.z * b.iauDirection.z;
  return Math.acos(Math.max(-1, Math.min(1, dot))) * DEG;
}

// ---------------------------------------------------------------------------
// Journal-recorded positions crossing the Tauri boundary.
// ---------------------------------------------------------------------------

/** Exactly what Rust `catalog::GalacticPosition` serializes. */
export interface GalacticPositionRecord {
  x: number;
  y: number;
  z: number;
  sourceEvent: string;
  observedAt: string;
  journalFile: string;
  conflictDetected: boolean;
}

export type GalacticUnknownReason =
  /** No valid StarPos has been recorded for this system (or a synthetic demo). */
  | 'not-recorded'
  /** A record arrived but failed validation; treated as unknown, not repaired. */
  | 'invalid-record';

export type GalacticContext =
  | {
    readonly status: 'known';
    readonly frameVersion: number;
    readonly address: string;
    readonly position: EliteGalacticVector;
    readonly provenance: {
      readonly sourceEvent: string;
      readonly observedAt: string;
      readonly journalFile: string;
      readonly conflictDetected: boolean;
    };
    readonly core: CoreDirection;
  }
  | {
    readonly status: 'unknown';
    readonly frameVersion: number;
    readonly address: string;
    readonly reason: GalacticUnknownReason;
  };

/**
 * Validate the IPC record and derive the location context later rendering
 * phases consume. The position comes ONLY from the journal record: nothing
 * is ever derived from the system name or the SystemAddress bits, and an
 * absent or malformed record yields an explicit `unknown` fallback.
 */
export function galacticContextFor(
  system: { address: string; galacticPosition?: GalacticPositionRecord | null }
): GalacticContext {
  const record = system.galacticPosition;
  if (record === undefined || record === null) {
    return { status: 'unknown', frameVersion: GALACTIC_FRAME_VERSION, address: system.address, reason: 'not-recorded' };
  }
  const valid = typeof record === 'object'
    && isValidEliteComponent(record.x) && isValidEliteComponent(record.y) && isValidEliteComponent(record.z)
    && typeof record.sourceEvent === 'string' && typeof record.observedAt === 'string'
    && typeof record.journalFile === 'string' && typeof record.conflictDetected === 'boolean';
  if (!valid) {
    return { status: 'unknown', frameVersion: GALACTIC_FRAME_VERSION, address: system.address, reason: 'invalid-record' };
  }
  const position = Object.freeze({ x: record.x, y: record.y, z: record.z });
  return {
    status: 'known',
    frameVersion: GALACTIC_FRAME_VERSION,
    address: system.address,
    position,
    provenance: Object.freeze({
      sourceEvent: record.sourceEvent,
      observedAt: record.observedAt,
      journalFile: record.journalFile,
      conflictDetected: record.conflictDetected
    }),
    core: coreDirectionFrom(position)
  };
}

/**
 * Issue #162 (UI-07): what System Details shows about a system's position.
 * Coordinates are the RECORDED journal StarPos (validated by
 * `galacticContextFor`); distances are DERIVED from them. When the journal
 * recorded conflicting positions, the newest StarPos is shown but derived
 * distances are withheld (not established), matching the records rule that
 * excludes conflicted positions. Nothing is inferred from names or addresses.
 */
export type CoordinateSummary =
  | { status: 'recorded'; x: number; y: number; z: number; triplet: string; solLy: number; sagittariusLy: number;
      sourceEvent: string; observedAt: string }
  | { status: 'conflicting'; x: number; y: number; z: number; triplet: string; sourceEvent: string; observedAt: string }
  | { status: 'not-recorded' | 'invalid-record' };

export function coordinateSummary(
  system: { address: string; galacticPosition?: GalacticPositionRecord | null }
): CoordinateSummary {
  const context = galacticContextFor(system);
  if (context.status === 'unknown') return { status: context.reason };
  const { x, y, z } = context.position;
  // Full precision: the exact recorded numbers, Elite StarPos order X, Y, Z.
  const triplet = [x, y, z].map(value => String(value)).join(', ');
  const base = { x, y, z, triplet, sourceEvent: context.provenance.sourceEvent, observedAt: context.provenance.observedAt };
  if (context.provenance.conflictDetected) return { status: 'conflicting', ...base };
  return { status: 'recorded', ...base, solLy: distanceLy(context.position, SOL_POSITION),
    sagittariusLy: distanceLy(context.position, SAGITTARIUS_A_STAR_POSITION) };
}
