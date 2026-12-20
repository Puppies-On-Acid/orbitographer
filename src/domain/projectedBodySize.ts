/** Screen-space size in CSS pixels, shared by adaptive display scaling and LOD.
 * Perspective approximation uses positive camera-space depth (not Euclidean
 * distance). Never use these display values for physical calculations. */
export function projectedRadiusPx(radius: number, depth: number, focalPixels: number): number {
  if (!(radius > 0 && depth > 0 && focalPixels > 0) ||
      !(Number.isFinite(radius) && Number.isFinite(depth) && Number.isFinite(focalPixels))) return 0;
  const px = radius / depth * focalPixels;
  return Number.isFinite(px) ? px : 0;
}

/** CSS-pixel focal length from the actual perspective projection matrix. */
export function focalLengthPx(projectionY: number, viewportHeight: number): number {
  const focal = Math.abs(projectionY) * viewportHeight * 0.5;
  return Number.isFinite(focal) && focal > 0 ? focal : 0;
}

/**
 * Shared sphere tessellation levels chosen by
 * on-screen size, for every body (stars and planets). Coarse for dots, dense (128 x 64) when a body
 * fills the view. Display geometry only (the planned body-geometry overhaul owns final mesh and silhouette work). The
 * silhouette's worst sagitta of a level with `w` longitude segments is r (1 - cos(pi / w)): at the
 * upper bound of each level it stays well under one pixel (128 seg at 2,000 px: 0.6 px).
 */
export const SPHERE_LEVELS: readonly { readonly width: number; readonly height: number; readonly maxRadiusPx: number }[] = [
  { width: 16, height: 12, maxRadiusPx: 6 },
  { width: 40, height: 24, maxRadiusPx: 40 },
  { width: 80, height: 48, maxRadiusPx: 220 },
  { width: 128, height: 64, maxRadiusPx: Infinity }
];
/** Level index for a projected radius (CSS px), with 15 % hysteresis around the boundaries so a
 * body hovering at a threshold does not swap geometry every frame. */
export function sphereLevelFor(radiusPx: number, previous: number | null = null): number {
  const r = Number.isFinite(radiusPx) && radiusPx > 0 ? radiusPx : 0;
  let level = SPHERE_LEVELS.findIndex(entry => r <= entry.maxRadiusPx);
  if (level < 0) level = SPHERE_LEVELS.length - 1;
  if (previous !== null && previous !== level) {
    // Keep the previous level unless the radius left it by more than 15 %.
    const lower = previous > 0 ? SPHERE_LEVELS[previous - 1].maxRadiusPx * 0.85 : 0;
    const upper = SPHERE_LEVELS[previous].maxRadiusPx * 1.15;
    if (r > lower && r <= upper) return previous;
  }
  return level;
}
