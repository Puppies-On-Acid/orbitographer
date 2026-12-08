/**
 * Issue #102 Package C: depth-aware gas giant cloud shading (`gas-relief-1`).
 * CPU reference of the GLSL in `src/rendering/gasMaterial.ts` (change together).
 *
 * Bounded hybrid, no extra texture: the relative cloud-top HEIGHT is derived
 * from the baked map's own luminance against its local mean (a coarser mip).
 * Physical motivation: on Jupiter-like giants bright zones and white ovals are
 * high, cold condensate clouds, while dark belts and dark ovals are deeper or
 * clearer columns (upwelling vs downwelling). This is an ILLUSTRATIVE display
 * height, not a measured cloud altitude, and never solid terrain. Uses:
 *  - a gently tilted shading normal (soft slopes, capped at TILT_CAP);
 *  - directional cloud-on-cloud shadows: three taps along each REAL star's
 *    projected direction; a tap higher than the ray from the sun shadows the
 *    point (multi-star, eclipses and ring shadows still apply per star);
 *  - slant-path attenuation of deep regions: the overlying column dims deeper
 *    material toward the terminator and limb but leaves the nadir view
 *    unchanged (the baked map stays the nadir appearance).
 * Nothing is baked into the albedo, so shading follows the lights.
 */
export const GAS_RELIEF_VERSION = 'gas-relief-1';
/** Maximum normal tilt (tan 10 deg): gas, not rock. */
export const GAS_RELIEF_TILT_CAP = 0.176;
/** Shadow tap distances in FIXED sphere radians (about 3, 8 and 16 equatorial
 * texels of a 2K map), sampled two mips down against the centre at the same
 * mip (soft, no crevice self-shadowing). Independent of zoom and latitude;
 * shadows fade when the pixel footprint outgrows the taps. */
export const GAS_RELIEF_TAPS_RAD: readonly number[] = [0.0092, 0.0245, 0.049];
/** Weight of the fine slope; the broad (3 mips coarser) slope gets the rest. */
export const GAS_RELIEF_FINE_WEIGHT = 0.35;
/** Softness (radians of sphere) of the shadow onset. */
export const GAS_RELIEF_SOFTNESS = 0.012;

export interface GasReliefParams {
  /** Normal tilt gain (per unit height gradient). */
  tilt: number;
  /** Height scale: radians of sphere per unit relative height. */
  height: number;
  /** Shadow darkness 0..1. */
  shadow: number;
  /** Extra optical depth over the deepest regions (slant attenuation). */
  depthTau: number;
}

/** Per-body parameters from the style's illustrative `relief` (0.2..1). */
export function gasReliefParams(relief: number | null | undefined): GasReliefParams | null {
  if (typeof relief !== 'number' || !Number.isFinite(relief) || relief <= 0) return null;
  const r = Math.min(1, relief);
  return { tilt: 0.14 * r, height: 0.12 * r, shadow: 0.3 + 0.25 * r, depthTau: 0.2 * r };
}

/** Relief fade toward the poles from |east| = cos(latitude) of the tangent frame (shader gasPoleFade). */
export function gasReliefPoleFade(cosLatitude: number): number {
  return smoothstep(0.02, 0.12, cosLatitude);
}
/** Shadow fade when the pixel footprint (radians) outgrows the taps (shader gasShadowFade). */
export function gasReliefShadowFade(footprintRad: number): number {
  return 1 - smoothstep(GAS_RELIEF_TAPS_RAD[1], GAS_RELIEF_TAPS_RAD[2], footprintRad);
}

/** Display height of a LINEAR colour: perceptual lightness, sqrt of luminance. */
export function gasReliefHeight(linear: readonly [number, number, number]): number {
  return Math.sqrt(Math.max(0, 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]));
}

const smoothstep = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Shadow factor (1 = lit) for a star at elevation sine `mu0` and horizontal
 * length `horizontal` (= |projected light|), given the height at the point and
 * at the three taps (all at the same coarse mip). `fade` (0..1) is the
 * footprint fade of the shader.
 */
export function gasCloudShadow(params: GasReliefParams, center: number, mu0: number, horizontal: number,
  tapHeights: readonly number[], fade = 1): number {
  if (!(mu0 > 0) || !(horizontal > 1e-3) || !(fade > 0) || tapHeights.length < GAS_RELIEF_TAPS_RAD.length) return 1;
  const slope = mu0 / horizontal;
  let occ = 0;
  GAS_RELIEF_TAPS_RAD.forEach((s, j) => {
    occ = Math.max(occ, smoothstep(0, GAS_RELIEF_SOFTNESS, (tapHeights[j] - center) * params.height - s * slope));
  });
  // Shadows fade into the terminator (shader: x smoothstep(0, TWILIGHT_MU0, mu0)).
  return 1 - params.shadow * occ * fade * smoothstep(0, 0.02, mu0);
}

/**
 * Terminator gate of the direct deck term: 1 in daylight, 0 below the
 * horizon, except that an elevated cloud (relative height > 0, display height
 * z = rel x height) stays lit to a solar depression of about sqrt(2 z).
 */
export function gasTerminatorGate(params: GasReliefParams, muRaw: number, relativeHeight: number, twilight: number): number {
  const lift = Math.sqrt(2 * Math.max(relativeHeight, 0) * params.height);
  return smoothstep(-lift, twilight, muRaw);
}

/** Depth (0 at or above the local mean .. 1 deep) of a point from its relative height. */
export function gasReliefDepth(relativeHeight: number): number {
  return Math.max(0, Math.min(1, -relativeHeight * 4));
}

/** Slant-path attenuation: 1 at nadir (m0 = m = 1), < 1 toward terminator/limb for deep regions. */
export function gasSlantAttenuation(params: GasReliefParams, depth: number, airmassIn: number, airmassOut: number): number {
  return Math.exp(-params.depthTau * depth * Math.max(airmassIn + airmassOut - 2, 0));
}

/** Tilt (east, north components) applied to the normal, capped. */
/**
 * Normal tilt from central height differences, exactly as the shader: fine
 * differences over +/-2 steps (span 4 steps) and broad ones over +/-8 steps
 * (span 16 steps, 3 mips coarser), blended FINE_WEIGHT : 1 - FINE_WEIGHT.
 */
export function gasReliefTilt(params: GasReliefParams, fine: readonly [number, number], broad: readonly [number, number], stepRad: number): [number, number] {
  if (!(stepRad > 0)) return [0, 0];
  const w = GAS_RELIEF_FINE_WEIGHT;
  let gx = (w * fine[0] / (4 * stepRad) + (1 - w) * broad[0] / (16 * stepRad)) * params.tilt;
  let gy = (w * fine[1] / (4 * stepRad) + (1 - w) * broad[1] / (16 * stepRad)) * params.tilt;
  const len = Math.hypot(gx, gy);
  if (len > GAS_RELIEF_TILT_CAP) { gx *= GAS_RELIEF_TILT_CAP / len; gy *= GAS_RELIEF_TILT_CAP / len; }
  return [gx, gy];
}
