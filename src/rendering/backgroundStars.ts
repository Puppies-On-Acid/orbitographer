/**
 * The orrery's original fixed decorative background starfield, kept as the
 * optional 'Classic' background mode (M3 P9 Phase B). Shared so the black-hole
 * lens can deflect an exact copy of the same star directions rather than an
 * unrelated texture. Positions are unchanged from the original scene code.
 */
export const SCENE_STAR_COLOR = 0x91a8c8;
export const SCENE_STAR_OPACITY = 0.7;
export const SCENE_STAR_SIZE_PX = 1.45;
/** Neutral black since M3 P9 Phase B (was navy 0x060c17). Every background
 * mode (Galactic, Classic, Off) and the lens fallback share it. */
export const SCENE_BACKGROUND = 0x000000;
/** The pre-Phase-B navy, kept ONLY for the inspector's black-hole studio
 * preview so its separately reviewed synthetic sky is unchanged. */
export const LEGACY_SCENE_BACKGROUND = 0x060c17;

export function backgroundStarPositions(count = 2200, initialSeed = 123456): Float32Array {
  const positions = new Float32Array(count * 3);
  let seed = initialSeed;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let i = 0; i < positions.length; i += 3) {
    const phi = 2 * Math.PI * random();
    const z = 2 * random() - 1;
    const radial = Math.sqrt(1 - z * z);
    const r = 500 + 500 * random();
    positions[i] = r * radial * Math.cos(phi);
    positions[i + 1] = r * radial * Math.sin(phi);
    positions[i + 2] = r * z;
  }
  return positions;
}

/** Original synthetic inspector backdrop: the same generator with another
 * seed plus a sparse brighter population. NOT an observed sky. An optional
 * test source lies exactly on -Z, i.e. directly behind a lens viewed from +Z. */
export function previewStarField(alignedSource = false) {
  const base = backgroundStarPositions(2600, 987654);
  const bright = backgroundStarPositions(70, 24680);
  const extra = alignedSource ? 1 : 0;
  const positions = new Float32Array(base.length + bright.length + extra * 3);
  positions.set(base); positions.set(bright, base.length);
  if (alignedSource) positions.set([0, 0, -750], base.length + bright.length);
  const weights = new Float32Array(positions.length / 3);
  weights.fill(1, 0, base.length / 3);
  weights.fill(2.2, base.length / 3, (base.length + bright.length) / 3);
  if (alignedSource) weights[weights.length - 1] = 3.2;
  return { positions, weights };
}
