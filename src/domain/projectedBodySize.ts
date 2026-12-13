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
