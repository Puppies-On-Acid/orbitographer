import { compressDistance, compressOffset, visibleRadius } from './kepler.ts';
import type { BodyTree, Vector3 } from './types.ts';
import { exaggeratedRadius } from './visualScaleV2.ts';

export type DistanceMode = 'logarithmic' | 'linear';
export const RING_DISPLAY_EXPONENT = 0.60;

/**
 * Linear mode uses one constant metres-to-scene-unit conversion throughout
 * the system. Adapt that constant to the system's largest known orbital span,
 * without changing the ratios between physical distances.
 */
export function metresPerLinearUnit(tree: BodyTree): number {
  const spans = new Map<number, number>();
  const visiting = new Set<number>();

  function spanToRoot(id: number): number {
    if (spans.has(id)) return spans.get(id)!;
    if (visiting.has(id)) return 0; // Invalid parent cycle: never recurse indefinitely.
    const node = tree.nodes.get(id);
    if (!node) return 0;
    visiting.add(id);
    const orbit = node.orbit.geometry;
    const ownSpan = orbit ? orbit.semiMajorAxis * (1 + orbit.eccentricity) : 0;
    const parentSpan = node.parentId === null ? 0 : spanToRoot(node.parentId);
    visiting.delete(id);
    const span = ownSpan + parentSpan;
    spans.set(id, span);
    return span;
  }

  let widestSpan = 0;
  for (const node of tree.nodes.values()) {
    widestSpan = Math.max(widestSpan, spanToRoot(node.id));
  }
  // Target roughly 80 scene units to the most distant orbital apoapsis.
  return Math.max(1_000, widestSpan / 80);
}

/** Maps an orbital offset to display units; linear mode has no distance compression. */
export function displayOffset(
  offsetMetres: Vector3, mode: DistanceMode, linearMetresPerUnit: number
): Vector3 {
  if (mode === 'logarithmic') return compressOffset(offsetMetres);
  if (!Number.isFinite(linearMetresPerUnit) || linearMetresPerUnit <= 0) {
    throw new RangeError('Linear distance scale must be a positive finite number');
  }
  return {
    x: offsetMetres.x / linearMetresPerUnit,
    y: offsetMetres.y / linearMetresPerUnit,
    z: offsetMetres.z / linearMetresPerUnit
  };
}

export type BodySizeMode = 'exaggerated' | 'real';

/** Moon context for the EXAG size curve (moons and crowded moon families are drawn smaller). */
export interface ExaggeratedSizeContext {
  isMoon: boolean;
  siblingMoons: number;
  /** EXAG radius ceiling from orbital clearance (`exaggeratedSpacingRadii`); display only. */
  limit?: number;
}

/**
 * Displayed body radius in scene units.
 * - REAL: the recorded radius through the SAME system-wide metres-per-unit
 *   conversion as REAL distances, so REAL distance + REAL size share one
 *   physical scale (LOG distance + REAL size is an explicitly mixed scale).
 *   A missing radius returns null: no physical sphere is fabricated.
 * - EXAG: an illustrative curve that ignores `metresPerUnit`; unknown radii
 *   get a small labelled locator (planets 0.24 units), never a measurement.
 */
export function bodyRadiusInScene(
  radiusMetres: number | null,
  kind: 'Star' | 'Planet',
  mode: BodySizeMode,
  metresPerUnit: number,
  context?: ExaggeratedSizeContext
): number | null {
  if (mode === 'exaggerated') {
    // Unknown sizes use an explicitly illustrative locator, never a physical
    // radius measurement. Real mode still refuses to render unknown spheres.
    const measured = exaggeratedRadius(radiusMetres, kind,
      kind === 'Planet' && context?.isMoon ? context.siblingMoons : 1);
    // Unknown planetary radius: a small illustrative locator, not an
    // inferred measurement or a second, oversized EXAG planet size.
    const curve = measured ?? (kind === 'Planet' ? 0.24 : visibleRadius(null, kind));
    // De-crowding: never larger than the clearance allows (the limit already
    // respects the REAL-size floor); positions and orbits are untouched.
    return context?.limit !== undefined && Number.isFinite(context.limit) ? Math.min(curve, context.limit) : curve;
  }
  if (!Number.isFinite(metresPerUnit) || metresPerUnit <= 0) {
    throw new RangeError('Invalid linear size conversion');
  }
  if (radiusMetres === null || !Number.isFinite(radiusMetres) || radiusMetres <= 0) {
    return null;
  }
  return radiusMetres / metresPerUnit;
}

export function ringRadiiInScene(
  innerMetres: number,
  outerMetres: number,
  bodyRadius: number,
  mode: BodySizeMode,
  metresPerUnit: number,
  physicalBodyRadiusMetres?: number | null
): { inner: number; outer: number } | null {
  if (!Number.isFinite(innerMetres) || !Number.isFinite(outerMetres) ||
      innerMetres <= 0 || outerMetres <= innerMetres) return null;
  if (mode === 'real') {
    if (!Number.isFinite(metresPerUnit) || metresPerUnit <= 0) {
      throw new RangeError('Invalid linear size conversion');
    }
    return { inner: innerMetres / metresPerUnit, outer: outerMetres / metresPerUnit };
  }
  if (physicalBodyRadiusMetres !== null && physicalBodyRadiusMetres !== undefined &&
      Number.isFinite(physicalBodyRadiusMetres) && physicalBodyRadiusMetres > 0) {
    // EXAG planetary rings preserve their measured ratios to the host radius,
    // without using the star-system-scale distance transform.
    const inner = bodyRadius * Math.pow(innerMetres / physicalBodyRadiusMetres, RING_DISPLAY_EXPONENT);
    const outer = bodyRadius * Math.pow(outerMetres / physicalBodyRadiusMetres, RING_DISPLAY_EXPONENT);
    return { inner, outer };
  }
  // Older calls without a measured host radius retain the legacy illustration.
  const inner = Math.max(bodyRadius * 1.15, compressDistance(innerMetres));
  return { inner, outer: Math.max(inner + 0.06, compressDistance(outerMetres)) };
}

/**
 * M3 Priority 6: display radius for ANY physical ring radius within a host's
 * ring span [innerMetres, outerMetres], consistent with `ringRadiiInScene`
 * at both span ends. REAL: the uniform metres-per-unit conversion. EXAG with
 * a recorded host radius: the same host-relative 0.6-power curve for every
 * radius. EXAG without one: linear between the legacy span bounds (no
 * physical ratio exists to preserve). Display only; never physics.
 */
export function ringDisplayMapping(
  innerMetres: number, outerMetres: number, bodyRadius: number, mode: BodySizeMode,
  metresPerUnit: number, physicalBodyRadiusMetres?: number | null
): ((metres: number) => number) | null {
  const bounds = ringRadiiInScene(innerMetres, outerMetres, bodyRadius, mode, metresPerUnit, physicalBodyRadiusMetres);
  if (!bounds || !Number.isFinite(bounds.inner) || !Number.isFinite(bounds.outer) || !(bounds.outer > bounds.inner)) return null;
  if (mode === 'real') return metres => metres / metresPerUnit;
  const physical = physicalBodyRadiusMetres;
  if (physical !== null && physical !== undefined && Number.isFinite(physical) && physical > 0) {
    return metres => bodyRadius * Math.pow(metres / physical, RING_DISPLAY_EXPONENT);
  }
  const span = outerMetres - innerMetres;
  return metres => bounds.inner + (bounds.outer - bounds.inner) * (metres - innerMetres) / span;
}
