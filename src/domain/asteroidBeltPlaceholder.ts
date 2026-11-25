import { ringDisplayMapping, type BodySizeMode, type DistanceMode } from './displayScale.ts';
import type { BodyKind } from './types.ts';

/**
 * Display-space radial mapping for asteroid belts (M3 Priority 8).
 *
 * The journal records each belt's InnerRad / OuterRad (metres from the host
 * centre). Those recorded bounds always constrain the drawn belt EXACTLY in
 * the active scale mode; nothing is drawn outside them. Which display curve
 * applies depends on the four LOG/REAL distance x EXAG/REAL size modes:
 *
 *  - REAL size (any distance): the uniform metres-per-scene-unit conversion,
 *    as for every physical radius (ADR-0004, ORR-019). Unchanged.
 *  - EXAG size, star host, LOG distance: the star's own planetary-family
 *    radial map, so a belt stays between the same planet orbits it lies
 *    between physically (visual scale V2). Close-in belts (half of 5133
 *    surveyed real records have InnerRad <= 1.1e9 m) can fall INSIDE the
 *    exaggerated star sphere there, hiding most of the belt. A host-wide,
 *    monotone EXAG CLEARANCE remap (see `beltClearance`) then lifts only the
 *    part below 1.15 x the displayed star radius outward, below the innermost
 *    planet orbit; belt order, the outer belts and every REAL mode are
 *    untouched (same precedent as the legacy ring bound max(1.15 R, ...)).
 *  - EXAG size, star host, REAL distance: the same uniform conversion as
 *    the star's planet orbits in that mode. (Before P8 this fell through
 *    to the pre-V2 `compressDistance` illustration, which did not match the
 *    linear orbit paths of the same star.)
 *  - EXAG size, non-star host (no current journal example; every surveyed
 *    belt is star-hosted): the P6 host-relative ring curve when the host
 *    radius is recorded, else the legacy illustrative bounds.
 *
 * Display only; never feeds orbital or physical calculations.
 */
export type BeltDisplayBasis = 'physical' | 'host-family' | 'host-family-clearance' | 'host-relative' | 'legacy-illustrative';

/** LOG/EXAG star-belt clearance: display radii below `to` are remapped
 * linearly from [from, to] onto [minimum, to] (monotone, continuous). */
export interface BeltClearance {
  minimum: number;
  from: number;
  to: number;
}

/** Fraction of the displayed star radius a belt must clear; ceiling factor. */
export const BELT_CLEARANCE = Object.freeze({ star: 1.15, ceiling: 1.6, orbitMargin: 0.95 });

/**
 * Host-wide clearance for one star's belts in LOG/EXAG, or null when no
 * belt reaches inside the displayed star (or there is no room below the
 * innermost planet orbit). `innerDisplay` = family-mapped InnerRad of every
 * belt of the host; `firstOrbitDisplay` = family-mapped periapsis of the
 * innermost direct orbit (null if none).
 */
export function beltClearance(hostDisplayRadius: number, innerDisplay: readonly number[], firstOrbitDisplay: number | null): BeltClearance | null {
  if (!(hostDisplayRadius > 0) || !innerDisplay.length) return null;
  const minimum = BELT_CLEARANCE.star * hostDisplayRadius;
  const from = Math.min(...innerDisplay);
  if (!(from < minimum)) return null;
  let to = BELT_CLEARANCE.ceiling * minimum;
  if (firstOrbitDisplay !== null && Number.isFinite(firstOrbitDisplay)) to = Math.min(to, BELT_CLEARANCE.orbitMargin * firstOrbitDisplay);
  return to > minimum && to > from ? { minimum, from, to } : null;
}

/**
 * Illustrative asteroid sprite radius per size class (size classes 1..6 come
 * from the seeded particle pool). Journals record no asteroid sizes, so this
 * is never a measurement. It depends ONLY on the active SIZE mode and the
 * system's metres-per-unit conversion, never on a belt's displayed radius,
 * width or orbital distance: the same size class has the same world size in
 * every belt of a system, so perspective alone makes distant particles look
 * smaller. (Before this fix the radius was 0.0006 x the belt's displayed
 * outer radius, so a wide outer belt got ~100x larger sprites in REAL size.)
 *  - EXAG size: 0.006 scene units per class (largest class 0.036, under a
 *    third of the smallest exaggerated planet radius, 0.12). This is about the
 *    geometric middle of what the old rule gave the owner-approved LOG/EXAG
 *    belts (0.0006 x displayed outer radius ~5 for inner, ~36 for outer
 *    belts), so the approved default look changes least.
 *  - REAL size: 25 km per class (<= 150 km, large-asteroid scale) converted
 *    with the same metres-per-unit as real body radii; such particles are
 *    normally sub-pixel and rely on the shader's restrained screen floor.
 */
export const BELT_SPRITE = Object.freeze({ exaggeratedUnits: 0.006, realMetres: 25_000 });

export function beltSpriteRadius(sizeMode: BodySizeMode, metresPerUnit: number): number {
  if (sizeMode === 'exaggerated') return BELT_SPRITE.exaggeratedUnits;
  return Number.isFinite(metresPerUnit) && metresPerUnit > 0 ? BELT_SPRITE.realMetres / metresPerUnit : 0;
}

export function applyBeltClearance(x: number, clearance: BeltClearance): number {
  return x >= clearance.to ? x : clearance.minimum + (x - clearance.from) * (clearance.to - clearance.minimum) / (clearance.to - clearance.from);
}

export interface BeltScaleContext {
  hostKind: BodyKind;
  distanceMode: DistanceMode;
  sizeMode: BodySizeMode;
  /** Displayed host radius (scene units) in the active size mode. */
  hostDisplayRadius: number;
  metresPerUnit: number;
  /** Recorded host Radius (m), or null. */
  hostRadiusM: number | null;
  /** The star's LOG planetary-family map (metres -> scene units). */
  familyRadius?: (metres: number) => number;
  /** LOG/EXAG star clearance shared by all belts of the host (beltClearance). */
  clearance?: BeltClearance | null;
}

export interface BeltDisplayMapping {
  inner: number;
  outer: number;
  /** Monotonic physical radius (m) -> display radius (scene units). */
  radius: (metres: number) => number;
  basis: BeltDisplayBasis;
}

const valid = (inner: number, outer: number) =>
  Number.isFinite(inner) && Number.isFinite(outer) && inner > 0 && outer > inner;

/** Null for missing/invalid recorded bounds: a belt is never placed at invented radii. */
export function beltDisplayMapping(innerM: number, outerM: number, context: BeltScaleContext): BeltDisplayMapping | null {
  if (!valid(innerM, outerM)) return null;
  const { sizeMode, distanceMode, hostKind, metresPerUnit } = context;
  let radius: (metres: number) => number;
  let basis: BeltDisplayBasis;
  if (sizeMode === 'real' || (hostKind === 'Star' && distanceMode === 'linear')) {
    if (!Number.isFinite(metresPerUnit) || metresPerUnit <= 0) return null;
    radius = metres => metres / metresPerUnit;
    basis = 'physical';
  } else if (hostKind === 'Star' && context.familyRadius) {
    const family = context.familyRadius, clearance = context.clearance ?? null;
    radius = clearance ? metres => applyBeltClearance(family(metres), clearance) : family;
    basis = clearance && family(innerM) < clearance.to ? 'host-family-clearance' : 'host-family';
  } else {
    const map = ringDisplayMapping(innerM, outerM, context.hostDisplayRadius, sizeMode, metresPerUnit, context.hostRadiusM);
    if (!map) return null;
    radius = map;
    basis = context.hostRadiusM !== null && context.hostRadiusM > 0 ? 'host-relative' : 'legacy-illustrative';
  }
  const inner = radius(innerM), outer = radius(outerM);
  if (!valid(inner, outer)) return null;
  return { inner, outer, radius, basis };
}
