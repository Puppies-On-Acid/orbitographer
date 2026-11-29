/**
 * M3 Priority 9 Phase B: location-aware Milky Way sky, pure CPU reference.
 *
 * Nothing here touches Three.js, orbits, LOG/REAL/EXAG scaling or lighting.
 * `src/rendering/galacticSky.ts` contains the GLSL bake that MUST mirror this
 * file (same constants, hash, noise, densities, march and display curve);
 * change both together and bump GALACTIC_SKY_MODEL_VERSION.
 *
 * ## Display convention (owner-approved, NOT journal data)
 * IAU Galactic longitude 0 -> Three.js +Z, longitude 90 -> +X, north Galactic
 * pole -> +Y. Journals record no orientation of a system's orbital plane
 * relative to the Galaxy, so this fixed mapping is a labelled display choice
 * shared by every system; it is never claimed to be physical.
 * With Elite StarPos (left-handed) that is: display = (-x, y, z).
 *
 * ## Galaxy model (plausible illustrative approximation)
 * Line-of-sight integration of an analytic stellar emissivity with dust
 * extinction, from the observer's journal position:
 * - thin disk (scale length 2.6 kpc = 8,500 ly, height 300 pc = 980 ly) and
 *   thick disk (6,900 ly / 2,950 ly, 12 % local density), Bland-Hawthorn &
 *   Gerhard 2016 (ARA&A 54, 529) values; truncated near R = 47,000 ly so
 *   Elite's far rim (Beagle Point, ~39,400 ly from the core) stays inside;
 * - a boxy bar/bulge at ~27 deg to the Sun-core line plus a compact nucleus;
 * - four logarithmic spiral arms (pitch 12.5 deg) that are ILLUSTRATIVE, not
 *   a map of Elite's named arms, with spiral-aligned star clouds (v2);
 * - dust: exponential disk (11,500 ly / 330 ly), ~0.7 mag/kpc at the Sun's
 *   radius, depleted inside the bar region, concentrated on the inner edges
 *   of the arms and organised by seeded value noise in SPIRAL-ALIGNED
 *   coordinates into long coherent lanes with irregular breaks (v2); lanes
 *   shift with parallax. Absorption only: no emission clouds or nebulae.
 * - v2 display: each location's near-isotropic diffuse floor is removed
 *   (the surrounding light is carried by a denser star population), then an
 *   ABSOLUTE log curve and ceiling are applied, so empty directions stay
 *   black and inner-Galaxy skies get brighter structure, not a gray veil.
 * Densities, dust lanes, arm placement and every individual star are
 * plausible approximations, not observations or a reconstruction of the
 * real or in-game sky. The core reference is Elite's Sagittarius A*.
 */
import {
  SAGITTARIUS_A_STAR_POSITION, eliteToIauGalactic,
  type EliteGalacticVector, type GalacticContext, type IauGalacticVector
} from './galacticCoordinates.ts';
import { fnv1a32, mulberry32 } from './seededRandom.ts';

export const GALACTIC_SKY_MODEL_VERSION = 2;
export const GALACTIC_DISPLAY_CONVENTION = 'iau-l0:+Z,l90:+X,north:+Y';

export type SkyMode = 'galactic' | 'classic' | 'off';
export type SkyQuality = 'basic' | 'enhanced';
export interface Vec3 { readonly x: number; readonly y: number; readonly z: number }

// ---------------------------------------------------------------------------
// Display convention
// ---------------------------------------------------------------------------
/** IAU Galactic Cartesian -> Three.js display frame (a proper rotation). */
export function iauToDisplay(v: IauGalacticVector): Vec3 { return { x: v.y, y: v.z, z: v.x }; }
/** Three.js display frame -> IAU Galactic Cartesian. */
export function displayToIau(v: Vec3): IauGalacticVector { return { x: v.z, y: v.x, z: v.y }; }
/** Elite StarPos direction -> display frame. */
export function eliteToDisplay(v: EliteGalacticVector): Vec3 { return iauToDisplay(eliteToIauGalactic(v)); }
/** Display direction for a Galactic longitude/latitude (degrees). */
export function displayDirection(longitudeDeg: number, latitudeDeg: number): Vec3 {
  const l = longitudeDeg * Math.PI / 180, b = latitudeDeg * Math.PI / 180;
  return iauToDisplay({ x: Math.cos(b) * Math.cos(l), y: Math.cos(b) * Math.sin(l), z: Math.sin(b) });
}

// ---------------------------------------------------------------------------
// Model constants (light years). Mirrored in the GLSL bake.
// ---------------------------------------------------------------------------
export const SKY_MODEL = Object.freeze({
  thinScaleLength: 8500, thinScaleHeight: 980,
  thickScaleLength: 6900, thickScaleHeight: 2950, thickWeight: 0.12,
  diskEdge: 47000, diskEdgeWidth: 5000,
  barAngleDeg: 153, barA: 5500, barB: 2200, barC: 1700, barWeight: 30,
  nucleusScale: 350, nucleusWeight: 1000,
  armPitchDeg: 12.5, armWidth: 1900, majorArmGain: 1.3, minorArmGain: 0.55,
  /** A major arm passes this far OUTSIDE the Sun's radius at the Sun's azimuth. */
  majorArmOffsetFromSun: 6500,
  dustScaleLength: 11500, dustScaleHeight: 330,
  /** Extinction (V optical depth per ly) in the mid-plane at the Sun's radius. */
  dustTauPerLy: 1.95e-4,
  /**
   * v2 dust lanes: value noise in SPIRAL-ALIGNED coordinates (arm phase xi,
   * ln R, z), periodic in xi, so lanes are long and coherent ALONG the arms
   * and narrow across them; a second isotropic low-frequency field breaks
   * them irregularly. Dust is concentrated on the inner (concave) edge of
   * each arm, as in observed spiral galaxies. Absorption only.
   */
  dustLaneCells: 48, dustLaneLnCell: 0.055, dustLaneHeight: 260,
  dustLaneLow: 0.47, dustLaneHigh: 0.7, dustLaneGain: 2.7, dustLaneBase: 0.12,
  dustBreakScale: 2600, dustBreakLow: 0.32, dustBreakHigh: 0.6,
  dustArmGain: 1.6, dustArmWidth: 1000, dustArmInnerOffset: 750,
  /** v2 star clouds: spiral-aligned modulation of the thin disk (mean ~1). */
  cloudCells: 32, cloudLnCell: 0.09, cloudHeight: 700, cloudLow: 0.36, cloudHigh: 0.74, cloudBase: 0.45, cloudGain: 1.15,
  /**
   * Spiral-aligned coordinates degenerate toward R = 0 (cells shrink and
   * swirl), so inside the bar region lanes and clouds fade to isotropic 3D
   * noise: isotropic at R <= SPIRAL_R0, fully spiral-aligned at R >= SPIRAL_R1.
   */
  spiralR0: 3000, spiralR1: 8000, isoDustScale: 1400, isoCloudScale: 2200,
  /**
   * v2 diffuse floor: the near-isotropic part of the unresolved light (the
   * FLOOR_PERCENTILE of a coarse map of the same light, times FLOOR_FRACTION)
   * is not drawn as glow. In dense inner-Galaxy skies that surround the
   * observer it is represented by the larger star population instead, so
   * luminosity concentrates in structure while empty directions stay black.
   * The display ceiling and curve stay absolute (no per-location exposure).
   * The percentile rises from FLOOR_PERCENTILE to FLOOR_PERCENTILE_DENSE as
   * log10(local density / Sol) goes from DENSE_LOG_LOW to DENSE_LOG_HIGH: an
   * observer deep in the bulge is surrounded by stars on every side.
   */
  floorPercentile: 0.3, floorPercentileDense: 0.6, floorDenseLogLow: 1.0, floorDenseLogHigh: 2.8, floorFraction: 0.95, floorGridWidth: 24, floorGridHeight: 12, floorSteps: 32, floorOctaves: 2,
  /** Inner dust depletion inside the bar region (dust fraction rises from DUST_HOLE_MIN at r<=R0 to 1 at R1). */
  dustHoleR0: 2500, dustHoleR1: 9000, dustHoleMin: 0.45,
  marchStart: 8, marchEnd: 130000,
  /**
   * Light from stars nearer than ~RESOLVED_NEAR is seen as individual
   * (resolved) stars, not glow; only light from beyond ~RESOLVED_FAR forms the
   * diffuse Milky Way. Without this an observer inside the bulge sees a
   * uniform wash instead of a star-filled sky with distant structure.
   */
  resolvedNear: 300, resolvedFar: 2500,
  /** Per-channel extinction relative to V (R, G, B), giving reddening. */
  reddening: [0.78, 1.0, 1.3] as const,
  diskColor: [0.86, 0.9, 1.0] as const,
  bulgeColor: [1.0, 0.84, 0.64] as const,
  /**
   * Display curve on log10 of the integrated luminance I: linear sky =
   * MAX * clamp((log10 I - BLACK) / (WHITE - BLACK))^GAMMA. Sol's Galactic
   * poles fall below BLACK (black sky); only an observer deep in the bulge
   * approaches MAX, which is kept low so the core is never blinding.
   */
  displayMax: 0.08, displayLogBlack: 3.4, displayLogWhite: 7.6, displayGamma: 1.5, displaySaturation: 0.42
});

export const SKY_QUALITY = Object.freeze({
  basic: { cubeSize: 256, steps: 40, octaves: 3, fieldStars: 7000, brightStars: 500 },
  enhanced: { cubeSize: 512, steps: 72, octaves: 4, fieldStars: 20000, brightStars: 1200 }
} as const);
/** v2 star field: apparent magnitude ranges and count growth per magnitude. */
export const SKY_STARS = Object.freeze({
  brightMin: 0.5, brightMax: 5.5, fieldMin: 3.5, fieldMax: 8.5,
  /** Linear intensity = min(1, SCALE x 10^(-0.4 (m - 1))). */
  intensityScale: 5.0,
  /** Isotropic acceptance floor for field stars away from the band (v1: 0.08). */
  fieldFloor: 0.25,
  /** dN/dm proportional to 10^(slope*m): many faint stars, few bright ones. */
  countSlope: 0.3,
  /** Field-star count scales with local density^exp, clamped (Sol = 1). */
  fieldDensityExponent: 0.2, fieldScaleMin: 0.6, fieldScaleMax: 1.6
});

const DEG = Math.PI / 180;
const CORE_IAU = eliteToIauGalactic(SAGITTARIUS_A_STAR_POSITION);
/** Sun in the galactocentric (IAU axes, origin at core) frame. */
const SUN_G = { x: -CORE_IAU.x, y: -CORE_IAU.y, z: -CORE_IAU.z };
const SUN_R = Math.hypot(SUN_G.x, SUN_G.y);
const SUN_PHI = Math.atan2(SUN_G.y, SUN_G.x);
const ARM_K = Math.tan(SKY_MODEL.armPitchDeg * DEG);
const ARM_R0 = 10000;
/** Phase of arm 0 (major); arms at +pi/2 (minor), +pi (major), +3pi/2 (minor). */
export const ARM_PHASE0 = SUN_PHI - Math.log((SUN_R + SKY_MODEL.majorArmOffsetFromSun) / ARM_R0) / ARM_K;
const BAR_COS = Math.cos(SKY_MODEL.barAngleDeg * DEG), BAR_SIN = Math.sin(SKY_MODEL.barAngleDeg * DEG);
const THIN_NORM = Math.exp(SUN_R / SKY_MODEL.thinScaleLength);
const THICK_NORM = Math.exp(SUN_R / SKY_MODEL.thickScaleLength);

/** Exposed for the GLSL bake so both use identical derived constants. */
export const SKY_DERIVED = Object.freeze({
  coreIau: CORE_IAU, sunR: SUN_R, armK: ARM_K, armR0: ARM_R0, armPhase0: ARM_PHASE0,
  barCos: BAR_COS, barSin: BAR_SIN, thinNorm: THIN_NORM, thickNorm: THICK_NORM
});

// ---------------------------------------------------------------------------
// Hash + value noise (bit-identical integer hash to the GLSL version).
// ---------------------------------------------------------------------------
export function hash3(x: number, y: number, z: number): number {
  let h = (Math.imul(x | 0, 0x8da6b343) ^ Math.imul(y | 0, 0xd8163841) ^ Math.imul(z | 0, 0xcb1ab31f)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export function valueNoise(px: number, py: number, pz: number): number {
  const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
  const fx = px - ix, fy = py - iy, fz = pz - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const x00 = lerp(hash3(ix, iy, iz), hash3(ix + 1, iy, iz), ux);
  const x10 = lerp(hash3(ix, iy + 1, iz), hash3(ix + 1, iy + 1, iz), ux);
  const x01 = lerp(hash3(ix, iy, iz + 1), hash3(ix + 1, iy, iz + 1), ux);
  const x11 = lerp(hash3(ix, iy + 1, iz + 1), hash3(ix + 1, iy + 1, iz + 1), ux);
  return lerp(lerp(x00, x10, uy), lerp(x01, x11, uy), uz);
}
export function fbm(px: number, py: number, pz: number, octaves: number): number {
  let value = 0, amplitude = 0.5, total = 0;
  for (let i = 0; i < octaves; i++) {
    value += amplitude * valueNoise(px, py, pz);
    total += amplitude;
    px = px * 2.03 + 17.1; py = py * 2.03 + 9.3; pz = pz * 2.03 + 4.7;
    amplitude *= 0.5;
  }
  return value / total;
}
/** Integer modulo that is also correct for negative values (mirrored in GLSL). */
const wrap = (i: number, period: number) => i - period * Math.floor(i / period);
/** Value noise periodic in x with an integer period (lattice wraps). */
export function periodicNoise(px: number, py: number, pz: number, period: number): number {
  const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
  const fx = px - ix, fy = py - iy, fz = pz - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  const x0 = wrap(ix, period), x1 = wrap(ix + 1, period);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const x00 = lerp(hash3(x0, iy, iz), hash3(x1, iy, iz), ux);
  const x10 = lerp(hash3(x0, iy + 1, iz), hash3(x1, iy + 1, iz), ux);
  const x01 = lerp(hash3(x0, iy, iz + 1), hash3(x1, iy, iz + 1), ux);
  const x11 = lerp(hash3(x0, iy + 1, iz + 1), hash3(x1, iy + 1, iz + 1), ux);
  return lerp(lerp(x00, x10, uy), lerp(x01, x11, uy), uz);
}
/** fbm periodic in x (exact x2 frequency per octave keeps the period integral). */
export function periodicFbm(px: number, py: number, pz: number, period: number, octaves: number): number {
  let value = 0, amplitude = 0.5, total = 0;
  for (let i = 0; i < octaves; i++) {
    value += amplitude * periodicNoise(px, py, pz, period);
    total += amplitude;
    px *= 2; py = py * 2 + 9.3; pz = pz * 2 + 4.7; period *= 2;
    amplitude *= 0.5;
  }
  return value / total;
}
const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const sech2 = (x: number) => { const c = Math.cosh(Math.min(Math.abs(x), 40)); return 1 / (c * c); };

// ---------------------------------------------------------------------------
// Densities in the galactocentric frame (IAU axes, origin at Elite Sgr A*).
// ---------------------------------------------------------------------------
/**
 * Arm strengths at a galactocentric point: [major, minor, dustLane] in 0..1.
 * `dustLane` peaks ARM_INNER_OFFSET inside each arm's centre line (the
 * concave side) with a narrower width. One pass shares the angle math.
 */
export function armFactors(gx: number, gy: number): [number, number, number] {
  const m = SKY_MODEL;
  const r = Math.max(Math.hypot(gx, gy), 1);
  const phi = Math.atan2(gy, gx);
  const base = ARM_PHASE0 + Math.log(r / ARM_R0) / ARM_K;
  const sinPitch = Math.sin(m.armPitchDeg * DEG);
  let major = 0, minor = 0, lane = 0;
  for (let j = 0; j < 4; j++) {
    let d = phi - (base + j * Math.PI / 2);
    d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
    const across = r * d * sinPitch;
    const value = Math.exp(-(across * across) / (2 * m.armWidth * m.armWidth));
    if (j % 2 === 0) major = Math.max(major, value); else minor = Math.max(minor, value);
    // Positive `across` lies at larger phase = larger radius along the arm
    // family; the inner edge is therefore at negative across.
    const inner = across + m.dustArmInnerOffset;
    const laneValue = Math.exp(-(inner * inner) / (2 * m.dustArmWidth * m.dustArmWidth)) * (j % 2 === 0 ? 1 : 0.6);
    lane = Math.max(lane, laneValue);
  }
  return [major, minor, lane];
}
/** Spiral-aligned coordinates: arm phase xi (radians, constant along an arm) and ln R. */
export function spiralCoordinates(gx: number, gy: number): [number, number] {
  const r = Math.max(Math.hypot(gx, gy), 1);
  return [Math.atan2(gy, gx) - Math.log(r / ARM_R0) / ARM_K, Math.log(r)];
}

export interface Emissivity { disk: number; bulge: number }
/** Stellar emissivity relative to the local thin-disk density at the Sun. */
export function emissivity(gx: number, gy: number, gz: number, clouds = true): Emissivity {
  const m = SKY_MODEL;
  const r = Math.hypot(gx, gy);
  const edge = smoothstep(m.diskEdge + m.diskEdgeWidth, m.diskEdge - m.diskEdgeWidth, r);
  const [major, minor] = armFactors(gx, gy);
  const thin = Math.exp(-r / m.thinScaleLength) * THIN_NORM * sech2(gz / m.thinScaleHeight)
    * (1 + m.majorArmGain * major + m.minorArmGain * minor) * (clouds ? starClouds(gx, gy, gz) : 1);
  const thick = m.thickWeight * Math.exp(-r / m.thickScaleLength) * THICK_NORM * sech2(gz / m.thickScaleHeight);
  const bx = gx * BAR_COS + gy * BAR_SIN, by = -gx * BAR_SIN + gy * BAR_COS;
  const bar = m.barWeight * Math.exp(-Math.hypot(bx / m.barA, by / m.barB, gz / m.barC));
  const nucleus = m.nucleusWeight * Math.exp(-Math.hypot(gx, gy, gz) / m.nucleusScale);
  return { disk: (thin + thick) * edge, bulge: bar + nucleus };
}

/** Spiral-aligned star-cloud modulation of the thin disk (illustrative, mean ~1). */
export function starClouds(gx: number, gy: number, gz: number): number {
  const m = SKY_MODEL;
  const [xi, lnR] = spiralCoordinates(gx, gy);
  const spiral = periodicFbm(xi * m.cloudCells / (2 * Math.PI), lnR / m.cloudLnCell + 31.7, gz / m.cloudHeight + 5.3, m.cloudCells, 2);
  const c = 1 / m.isoCloudScale;
  const iso = fbm(gx * c + 11.3, gy * c + 2.9, gz * c + 6.1, 2);
  const n = iso + (spiral - iso) * smoothstep(m.spiralR0, m.spiralR1, Math.hypot(gx, gy));
  return m.cloudBase + m.cloudGain * smoothstep(m.cloudLow, m.cloudHigh, n);
}

/** V-band optical depth per light year (v2: coherent spiral lanes with breaks). */
export function dustDensity(gx: number, gy: number, gz: number, octaves: number): number {
  const m = SKY_MODEL;
  const r = Math.hypot(gx, gy);
  const edge = smoothstep(m.diskEdge + m.diskEdgeWidth, m.diskEdge - m.diskEdgeWidth, r);
  const lane = armFactors(gx, gy)[2];
  const [xi, lnR] = spiralCoordinates(gx, gy);
  // One octave fewer than the quality setting: long coherent lanes, not fine streaks.
  const laneOctaves = Math.max(2, octaves - 1);
  const spiral = periodicFbm(xi * m.dustLaneCells / (2 * Math.PI), lnR / m.dustLaneLnCell, gz / m.dustLaneHeight, m.dustLaneCells, laneOctaves);
  const i = 1 / m.isoDustScale;
  const iso = fbm(gx * i, gy * i, gz * i, laneOctaves);
  const n = iso + (spiral - iso) * smoothstep(m.spiralR0, m.spiralR1, r);
  const b = 1 / m.dustBreakScale;
  const breaks = smoothstep(m.dustBreakLow, m.dustBreakHigh, fbm(gx * b + 3.1, gy * b + 7.7, gz * b * 2.5, 2));
  const lanes = m.dustLaneBase + m.dustLaneGain * smoothstep(m.dustLaneLow, m.dustLaneHigh, n) * breaks;
  const hole = m.dustHoleMin + (1 - m.dustHoleMin) * smoothstep(m.dustHoleR0, m.dustHoleR1, r);
  return m.dustTauPerLy * Math.exp(-(r - SUN_R) / m.dustScaleLength) * sech2(gz / m.dustScaleHeight)
    * (1 + m.dustArmGain * lane) * lanes * edge * hole;
}

// ---------------------------------------------------------------------------
// Line-of-sight integration (the bake's reference).
// ---------------------------------------------------------------------------
export interface SkySample {
  /** Linear display radiance written to the sky texture (pre-sRGB). */
  readonly rgb: readonly [number, number, number];
  /** Emission-weighted V transmittance: how much field starlight survives dust. */
  readonly transmittance: number;
  /** Undisplayed integrated luminance (local density x ly), for tests. */
  readonly integrated: number;
}

/** Observer in the galactocentric frame for an Elite position. */
export function observerGalactocentric(observer: EliteGalacticVector): Vec3 {
  const p = eliteToIauGalactic(observer);
  return { x: p.x - CORE_IAU.x, y: p.y - CORE_IAU.y, z: p.z - CORE_IAU.z };
}

export function integrateSky(observer: EliteGalacticVector, displayDir: Vec3, quality: SkyQuality,
  floor = diffuseFloor(observer)): SkySample {
  const q = SKY_QUALITY[quality];
  const len = Math.hypot(displayDir.x, displayDir.y, displayDir.z) || 1;
  const d = displayToIau({ x: displayDir.x / len, y: displayDir.y / len, z: displayDir.z / len });
  const [lr, lg, lb, emitted, transmitted] = march(observerGalactocentric(observer), d, q.steps, q.octaves);
  return { rgb: displayCurve(lr, lg, lb, floor), transmittance: emitted > 0 ? transmitted / emitted : 1, integrated: 0.2126 * lr + 0.7152 * lg + 0.0722 * lb };
}

/** The line-of-sight march (mirrored by the GLSL bake loop). */
function march(o: Vec3, d: IauGalacticVector, steps: number, octaves: number): [number, number, number, number, number] {
  const m = SKY_MODEL;
  const ratio = Math.pow(m.marchEnd / m.marchStart, 1 / steps);
  let s0 = 0, s1 = m.marchStart, tau = 0;
  let lr = 0, lg = 0, lb = 0, emitted = 0, transmitted = 0;
  for (let i = 0; i < steps; i++) {
    const ds = s1 - s0, s = 0.5 * (s0 + s1);
    const gx = o.x + d.x * s, gy = o.y + d.y * s, gz = o.z + d.z * s;
    const e = emissivity(gx, gy, gz);
    const dust = dustDensity(gx, gy, gz, octaves);
    const tauMid = tau + 0.5 * dust * ds;
    const tr = Math.exp(-tauMid * m.reddening[0]), tg = Math.exp(-tauMid * m.reddening[1]), tb = Math.exp(-tauMid * m.reddening[2]);
    const ed = e.disk * ds, eb = e.bulge * ds;
    const unresolved = smoothstep(m.resolvedNear, m.resolvedFar, s);
    lr += (ed * m.diskColor[0] + eb * m.bulgeColor[0]) * tr * unresolved;
    lg += (ed * m.diskColor[1] + eb * m.bulgeColor[1]) * tg * unresolved;
    lb += (ed * m.diskColor[2] + eb * m.bulgeColor[2]) * tb * unresolved;
    emitted += ed + eb; transmitted += (ed + eb) * tg;
    tau += dust * ds;
    s0 = s1; s1 *= ratio;
  }
  return [lr, lg, lb, emitted, transmitted];
}

/**
 * Compressive, restrained display mapping shared with the GLSL bake. `floor`
 * (integrated luminance) is removed first; the remaining structure keeps the
 * colour of the full light and an ABSOLUTE log curve and ceiling.
 */
export function displayCurve(r: number, g: number, b: number, floor = 0): [number, number, number] {
  const m = SKY_MODEL;
  const full = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (!(full > 0)) return [0, 0, 0];
  const lum = full - floor;
  if (!(lum > 0)) return [0, 0, 0];
  r *= lum / full; g *= lum / full; b *= lum / full;
  const x = Math.min(1, Math.max(0, (Math.log10(lum) - m.displayLogBlack) / (m.displayLogWhite - m.displayLogBlack)));
  const shown = m.displayMax * Math.pow(x, m.displayGamma);
  if (!(shown > 0)) return [0, 0, 0];
  const k = shown / lum;
  const mix = (c: number) => shown + (c * k - shown) * m.displaySaturation;
  return [mix(r), mix(g), mix(b)];
}

/** Undimmed stellar column (no dust, no noise): drives star-count statistics. */
export function stellarColumn(observer: EliteGalacticVector, displayDir: Vec3, steps = 32): number {
  const m = SKY_MODEL;
  const o = observerGalactocentric(observer);
  const d = displayToIau(displayDir);
  const ratio = Math.pow(m.marchEnd / m.marchStart, 1 / steps);
  let s0 = 0, s1 = m.marchStart, total = 0;
  for (let i = 0; i < steps; i++) {
    const s = 0.5 * (s0 + s1);
    // Star-count statistics only: smooth (cloud-free) emissivity is enough.
    const e = emissivity(o.x + d.x * s, o.y + d.y * s, o.z + d.z * s, false);
    total += (e.disk + e.bulge) * (s1 - s0);
    s0 = s1; s1 *= ratio;
  }
  return total;
}

const floorCache = new Map<string, number>();
/**
 * Near-isotropic diffuse floor (integrated luminance) for an observer: the
 * area-weighted FLOOR_PERCENTILE of the same dimmed, unresolved light on a
 * coarse grid (fewer steps/octaves), times FLOOR_FRACTION. Computed once per position and
 * passed to the GLSL bake as a uniform, so CPU and GPU subtract the same value.
 */
export function diffuseFloor(observer: EliteGalacticVector): number {
  const key = `${observer.x},${observer.y},${observer.z}`;
  const cached = floorCache.get(key);
  if (cached !== undefined) return cached;
  const m = SKY_MODEL;
  const o = observerGalactocentric(observer);
  const samples: Array<[number, number]> = [];
  for (let j = 0; j < m.floorGridHeight; j++) {
    const lat = (0.5 - (j + 0.5) / m.floorGridHeight) * 180;
    const weight = Math.cos(lat * DEG);
    for (let i = 0; i < m.floorGridWidth; i++) {
      const d = displayToIau(displayDirection((i + 0.5) / m.floorGridWidth * 360, lat));
      const [r, g, b] = march(o, d, m.floorSteps, m.floorOctaves);
      samples.push([0.2126 * r + 0.7152 * g + 0.0722 * b, weight]);
    }
  }
  samples.sort((a, b) => a[0] - b[0]);
  const totalWeight = samples.reduce((sum, [, w]) => sum + w, 0);
  let acc = 0, value = samples[samples.length - 1][0];
  const dense = smoothstep(m.floorDenseLogLow, m.floorDenseLogHigh, Math.log10(Math.max(1e-6, localDensityRatio(observer))));
  const percentile = m.floorPercentile + (m.floorPercentileDense - m.floorPercentile) * dense;
  for (const [v, w] of samples) { acc += w; if (acc >= percentile * totalWeight) { value = v; break; } }
  const floor = m.floorFraction * value;
  primeDiffuseFloor(observer, floor);
  return floor;
}

const floorKey = (observer: EliteGalacticVector) => `${observer.x},${observer.y},${observer.z}`;
/** True when `diffuseFloor(observer)` would return a cached value (no CPU work). */
export function diffuseFloorCached(observer: EliteGalacticVector): boolean {
  return floorCache.has(floorKey(observer));
}
/**
 * Package B-R: store a floor computed elsewhere (the sky-input Web Worker runs
 * this same pure function on the same engine, so the value is identical).
 * Same 16-entry bound as a local computation.
 */
export function primeDiffuseFloor(observer: EliteGalacticVector, floor: number): void {
  const key = floorKey(observer);
  floorCache.delete(key);
  floorCache.set(key, floor);
  if (floorCache.size > 16) floorCache.delete(floorCache.keys().next().value as string);
}

// ---------------------------------------------------------------------------
// Sky request: what the renderer should build for a selected system.
// ---------------------------------------------------------------------------
export interface GalacticSkyRequest {
  readonly positional: boolean;
  readonly observer: EliteGalacticVector | null;
  readonly quality: SkyQuality;
  /** Rebuild key: model version + quality + quantized position (or fallback). */
  readonly key: string;
  readonly reason: 'journal-starpos' | 'position-not-recorded' | 'invalid-record';
}

/**
 * Position comes ONLY from a validated Phase A context. Unknown positions get
 * an explicitly non-positional fallback (isotropic stars, no Milky Way band);
 * nothing is ever inferred from names or addresses.
 */
export function galacticSkyRequest(context: GalacticContext | null, quality: SkyQuality): GalacticSkyRequest {
  if (context && context.status === 'known') {
    const p = context.position;
    const q = (v: number) => Math.round(v * 32);
    return { positional: true, observer: p, quality, reason: 'journal-starpos',
      key: `sky${GALACTIC_SKY_MODEL_VERSION}:${quality}:${q(p.x)},${q(p.y)},${q(p.z)}` };
  }
  return { positional: false, observer: null, quality,
    reason: context?.status === 'unknown' && context.reason === 'invalid-record' ? 'invalid-record' : 'position-not-recorded',
    key: `sky${GALACTIC_SKY_MODEL_VERSION}:${quality}:non-positional` };
}

// ---------------------------------------------------------------------------
// Star populations (deterministic, seeded from the quantized position only).
// ---------------------------------------------------------------------------
export interface SkyStars {
  /** Unit display directions, xyz per star. */
  readonly directions: Float32Array;
  /** Linear RGB intensity per star (restrained, desaturated tints). */
  readonly colors: Float32Array;
  /** Point size in CSS pixels. */
  readonly sizes: Float32Array;
  /** 0 = nearby bright star (barely extincted), 1 = distant field star. */
  readonly depth: Float32Array;
  readonly count: number;
}

function seededRandom(text: string): () => number {
  return mulberry32(fnv1a32(text));
}

/** Approximate blackbody tint (relative R,G,B at 610/550/465 nm), max = 1. */
export function starTint(kelvin: number): [number, number, number] {
  const planck = (nm: number) => { const l = nm * 1e-9; return 1 / (Math.pow(l, 5) * (Math.exp(0.0143877735 / (l * kelvin)) - 1)); };
  const r = planck(610), g = planck(550), b = planck(465);
  const max = Math.max(r, g, b);
  return [r / max, g / max, b / max];
}

const STAR_SATURATION = 0.55;
function sampleTemperature(random: () => number, bright: boolean): number {
  const u = random();
  // Naked-eye-bright stars are over-represented by luminous B/A/K giants; the
  // faint field is dominated by K/M stars. Illustrative mixtures only.
  if (bright) {
    if (u < 0.22) return 10000 + random() * 14000;
    if (u < 0.42) return 7000 + random() * 3000;
    if (u < 0.6) return 5500 + random() * 1500;
    return 3300 + random() * 1900;
  }
  if (u < 0.06) return 9000 + random() * 12000;
  if (u < 0.22) return 6000 + random() * 3000;
  if (u < 0.45) return 4800 + random() * 1200;
  return 2900 + random() * 1900;
}

function randomDirection(random: () => number): Vec3 {
  const z = 2 * random() - 1, phi = 2 * Math.PI * random(), r = Math.sqrt(1 - z * z);
  return { x: r * Math.cos(phi), y: r * Math.sin(phi), z };
}

/** Coarse equirectangular stellar-column map in display directions. */
function columnMap(observer: EliteGalacticVector, width = 96, height = 48) {
  const values = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    const lat = (0.5 - (j + 0.5) / height) * 180;
    for (let i = 0; i < width; i++) {
      const lon = (i + 0.5) / width * 360;
      const v = stellarColumn(observer, displayDirection(lon, lat), 28);
      values[j * width + i] = v;
    }
  }
  // Normalise by the 95th percentile (area-weighted enough at this
  // resolution) so a compact bulge does not starve the disk band of stars.
  const sorted = Float32Array.from(values).sort();
  const max = sorted[Math.floor(sorted.length * 0.95)] || 1;
  return { width, height, values, max };
}
function sampleMap(map: ReturnType<typeof columnMap>, dir: Vec3): number {
  const iau = displayToIau(dir);
  let lon = Math.atan2(iau.y, iau.x) / DEG; if (lon < 0) lon += 360;
  const lat = Math.asin(Math.max(-1, Math.min(1, iau.z))) / DEG;
  // Bilinear (wrapping in longitude): nearest-cell lookup produced visibly
  // blocky star-density steps in the v1 panoramas.
  const fx = lon / 360 * map.width - 0.5, fy = Math.min(map.height - 1, Math.max(0, (0.5 - lat / 180) * map.height - 0.5));
  const i0 = Math.floor(fx), j0 = Math.floor(fy), tx = fx - i0, ty = fy - j0;
  const at = (i: number, j: number) => map.values[Math.min(map.height - 1, j) * map.width + wrap(i, map.width)];
  const top = at(i0, j0) + (at(i0 + 1, j0) - at(i0, j0)) * tx;
  const bottom = at(i0, j0 + 1) + (at(i0 + 1, j0 + 1) - at(i0, j0 + 1)) * tx;
  return top + (bottom - top) * ty;
}

/** Local stellar density at the observer relative to the Sun (thin + thick + bulge). */
export function localDensityRatio(observer: EliteGalacticVector): number {
  const o = observerGalactocentric(observer);
  const e = emissivity(o.x, o.y, o.z), sun = emissivity(SUN_G.x, SUN_G.y, SUN_G.z);
  return (e.disk + e.bulge) / (sun.disk + sun.bulge);
}

const starCache = new Map<string, SkyStars>();
/**
 * Deterministic star population for a request. Positional skies place field
 * stars by the undimmed stellar column (band + bulge) over an isotropic
 * floor, and scale the nearby bright population by the local density.
 * Non-positional skies are isotropic with a fixed seed and no band.
 * Cached by request key (small LRU) so scene rebuilds do not regenerate.
 */
export function skyStars(request: GalacticSkyRequest): SkyStars {
  const cached = starCache.get(request.key);
  if (cached) return cached;
  const q = SKY_QUALITY[request.quality];
  const random = seededRandom(request.key);
  const map = request.observer ? columnMap(request.observer) : null;
  const brightCount = request.observer
    ? Math.round(q.brightStars * Math.min(4, Math.max(0.3, Math.sqrt(localDensityRatio(request.observer)))))
    : q.brightStars;
  const st = SKY_STARS;
  const fieldCount = request.observer
    ? Math.round(q.fieldStars * Math.min(st.fieldScaleMax, Math.max(st.fieldScaleMin, Math.pow(localDensityRatio(request.observer), st.fieldDensityExponent))))
    : q.fieldStars;
  const total = brightCount + fieldCount;
  const directions = new Float32Array(total * 3), colors = new Float32Array(total * 3);
  const sizes = new Float32Array(total), depth = new Float32Array(total);
  const floor = st.fieldFloor;
  for (let n = 0; n < total; n++) {
    const bright = n < brightCount;
    let dir = randomDirection(random);
    if (map && !bright) {
      // Rejection sampling against the column map (bounded attempts).
      for (let attempt = 0; attempt < 24; attempt++) {
        const accept = floor + (1 - floor) * Math.pow(Math.min(1, sampleMap(map, dir) / map.max), 0.8);
        if (random() < accept) break;
        dir = randomDirection(random);
      }
    }
    directions.set([dir.x, dir.y, dir.z], n * 3);
    // Apparent brightness (v2): truncated exponential magnitude distribution
    // (dN/dm ~ 10^(0.3 m), i.e. counts grow toward faint magnitudes) and
    // intensity LINEAR in flux, so most field stars are faint texture and only
    // a few compete for attention; no constant brightness floor.
    const u = random();
    const [m0, m1] = bright ? [st.brightMin, st.brightMax] : [st.fieldMin, st.fieldMax];
    const a = st.countSlope * Math.LN10;
    const magnitude = m0 + Math.log(1 + u * (Math.exp(a * (m1 - m0)) - 1)) / a;
    const intensity = Math.min(1, st.intensityScale * Math.pow(10, -0.4 * (magnitude - 1)));
    const tint = starTint(sampleTemperature(random, bright));
    for (let c = 0; c < 3; c++) colors[n * 3 + c] = intensity * (1 + (tint[c] - 1) * STAR_SATURATION);
    sizes[n] = bright ? Math.min(2.6, 1.2 + 1.4 * Math.sqrt(intensity)) : 1.0;
    depth[n] = bright ? 0.15 : 1;
  }
  const stars = { directions, colors, sizes, depth, count: total };
  primeSkyStars(request.key, stars);
  return stars;
}

/** True when `skyStars` has this request key cached (no CPU work). */
export function skyStarsCached(key: string): boolean {
  return starCache.has(key);
}
/**
 * Package B-R: store a star population computed elsewhere (the sky-input Web
 * Worker runs `skyStars` itself, so the arrays are bit-identical). Same
 * 4-entry bound as a local computation.
 */
export function primeSkyStars(key: string, stars: SkyStars): void {
  starCache.delete(key);
  starCache.set(key, stars);
  if (starCache.size > 4) starCache.delete(starCache.keys().next().value as string);
}

/** Everything a Galactic sky needs from the CPU before its GPU bake. */
export interface SkyInputs { readonly key: string; readonly stars: SkyStars; readonly floor: number | null }
/**
 * Package B-R: the CPU-only Galactic sky inputs for one request (star
 * population and, for positional skies, the diffuse floor). Pure: the Web
 * Worker and the main-thread fallback call this one function, so both produce
 * exactly what `skyStars`/`diffuseFloor` produce for the bake.
 */
export function computeSkyInputs(request: GalacticSkyRequest): SkyInputs {
  return { key: request.key, stars: skyStars(request), floor: request.observer ? diffuseFloor(request.observer) : null };
}
/** True when both inputs of `request` are cached (the bake does no CPU sky work). */
export function skyInputsCached(request: GalacticSkyRequest): boolean {
  return skyStarsCached(request.key) && (!request.observer || diffuseFloorCached(request.observer));
}

// ---------------------------------------------------------------------------
// Phase C extension point.
// ---------------------------------------------------------------------------
/**
 * A sky contribution (e.g. a catalogued nebula interior) composited into the
 * SAME baked sky texture so the background and black-hole lensing stay
 * identical. Phase C1 adds membership/visibility (`nebulaEnvironment.ts`) and
 * a DEV-only diagnostic layer; no nebula artwork exists yet.
 */
export interface SkyEnvironmentLayerDescriptor {
  readonly id: string;
  /** `diagnostic`: DEV-only Phase C1 markers, never shipped as artwork. */
  readonly kind: 'nebula-interior' | 'nebula-exterior' | 'diagnostic';
  /** Must change whenever the layer's appearance changes (forces a rebake). */
  readonly cacheKey: string;
  /** observed / inferred / illustrative / unknown, disclosed in the UI. */
  readonly confidence: 'observed' | 'inferred' | 'illustrative' | 'unknown';
}
export function skyEnvironmentKey(request: GalacticSkyRequest, layers: readonly SkyEnvironmentLayerDescriptor[] = []): string {
  return [request.key, ...layers.map(layer => `${layer.id}@${layer.cacheKey}`)].join('|');
}

// ---------------------------------------------------------------------------
// User-facing disclosure (View Settings note and map legend).
// ---------------------------------------------------------------------------
export interface SkyDisclosure { readonly legend: string; readonly note: string }
export function describeSky(mode: SkyMode, context: GalacticContext | null): SkyDisclosure {
  if (mode === 'off') return { legend: 'SKY OFF', note: 'Black background; no decorative sky.' };
  if (mode === 'classic') return { legend: 'CLASSIC SKY', note: 'Original fixed decorative starfield; not location-aware.' };
  if (context?.status === 'known') {
    const p = context.position;
    const ly = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 0 });
    return {
      legend: 'GALACTIC SKY',
      note: `Positioned from journal StarPos (${ly(p.x)}, ${ly(p.y)}, ${ly(p.z)} ly). Disk, dust lanes and stars are plausible `
        + 'illustrative approximations. Orientation is a fixed display convention (Galactic north up); journals do not record it. '
        + 'Planetary-nebula hosts: EDAstro Nebulae Coordinates Catalogue (credit EDAstro, CMDR Orvidius and CMDR Marx).'
    };
  }
  return {
    legend: 'NON-POSITIONAL SKY',
    note: context?.status === 'unknown' && context.reason === 'invalid-record'
      ? 'Recorded Galactic position failed validation: generic starfield, no Milky Way band.'
      : 'No journal StarPos for this system: generic starfield, no Milky Way band (position not inferred).'
  };
}
