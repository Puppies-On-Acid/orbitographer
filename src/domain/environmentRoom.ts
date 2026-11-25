import type { SystemDisplayScaleContext } from './visualScaleV2.ts';
import type { BodyNode, BodyTree, Vector3 } from './types.ts';
import type { DistanceMode } from './displayScale.ts';
import type { EnvironmentRoom } from './youngStarEnvironment.ts';

/**
 * Display room for an OPTIONAL, illustrative stellar environment in the
 * orrery (shared by the scene and tests). Pure display geometry: physical
 * orbits, radii and journal values are never changed.
 */
export interface EnvironmentOrbitLimits {
  /** Scene units: LOG family inner slot x0.8, REAL innermost child periapsis x0.9. */
  log: number | null;
  linear: number | null;
  /** Label of the child whose orbit bounds the room. */
  child: string | null;
}

export function environmentOrbitLimits(tree: BodyTree, host: BodyNode, scaleContext: SystemDisplayScaleContext,
  linearMetresPerUnit: number, name: (node: BodyNode) => string = node => node.name): EnvironmentOrbitLimits {
  // Illustrative environments must stay inside every known child orbit.
  let periapsis = Infinity, child: string | null = null;
  for (const childId of host.children) {
    const childNode = tree.nodes.get(childId), orbit = childNode?.orbit.geometry;
    if (orbit && orbit.semiMajorAxis * (1 - orbit.eccentricity) < periapsis) {
      periapsis = orbit.semiMajorAxis * (1 - orbit.eccentricity);
      child = name(childNode!) + '’s orbit';
    }
  }
  const inner = scaleContext.families.get(host.id)?.innerScene;
  return {
    log: inner !== undefined && Number.isFinite(inner) ? inner * 0.8 : null,
    linear: Number.isFinite(periapsis) ? periapsis * 0.9 / linearMetresPerUnit : null, child
  };
}

/** Companion margin: an environment never reaches past 45% of the way to another displayed star. */
export const COMPANION_ROOM_FRACTION = 0.45;

/**
 * Room in DISPLAYED stellar radii (the environment scales with the drawn star,
 * so EXAG radii beside REAL orbits can leave little room).
 */
export function environmentRoom(tree: BodyTree, hostId: number, displayedRadius: number, mode: DistanceMode,
  limits: EnvironmentOrbitLimits, positions: ReadonlyMap<number, Vector3 | null>,
  name: (node: BodyNode) => string = node => node.name): EnvironmentRoom {
  const displayed = Math.max(displayedRadius, 1e-12);
  const orbitLimit = mode === 'logarithmic' ? limits.log : limits.linear;
  const centre = positions.get(hostId);
  let companion = Infinity, companionBody: string | null = null;
  if (centre) for (const [otherId, point] of positions) {
    const other = tree.nodes.get(otherId);
    if (otherId === hostId || !point || other?.kind !== 'Star') continue;
    const room = COMPANION_ROOM_FRACTION * Math.hypot(point.x - centre.x, point.y - centre.y, point.z - centre.z);
    if (room < companion) { companion = room; companionBody = 'the separation from ' + name(other); }
  }
  return {
    orbit: orbitLimit === null ? null : orbitLimit / displayed, orbitBody: limits.child,
    companion: Number.isFinite(companion) ? companion / displayed : null, companionBody
  };
}
