import type { StellarScanFacts } from './stellarScan.ts';

/**
 * M5 Package D (ORR-083): main-sequence photosphere shading for the B, A, F,
 * G, K and M dwarfs (`stellarKind == 4` in `stellarMaterial.ts`).
 *
 * This file is the CPU REFERENCE of that GLSL branch: change both together
 * and bump `DWARF_SHADING_VERSION` (it is part of the stellar program key).
 * Every parameter is a deterministic function of recorded journal facts; an
 * unrecorded value never becomes a measurement.
 *
 * Display radiance at one surface point (linear, before the shared stellar
 * shoulder 1 - exp(-x)):
 *   I = level x colour x [1 + g (R - 0.5) 2 + r (G - 0.5) 2 + f G F(mu)
 *       + fine (B - 0.5)] x (1 - s A) x (1 - e cos^2 lat) x LD_c(mu)
 * with the packed bake channels R (granulation), G (network or radiative
 * patches), B (fine) and A (spot coverage) from `stellarSurface.ts`.
 *
 *  - g, convective granulation amplitude: temperature-led. Radiative B and
 *    early-A envelopes have no surface convection, so g = 0 there; the thin
 *    late-A envelope gives weak granulation and F/G the strongest (simulated
 *    intensity contrast rises with Teff along the main sequence, e.g. Magic
 *    et al. 2013, A&A 557, A26). K and M cells are lower contrast. The
 *    amplitudes are ILLUSTRATIVE (several times the real rms, chosen so the
 *    G-dwarf disc keeps the approved M3 granulation contrast and macro-cells
 *    read at display scale); only their ordering is physical.
 *  - r, radiative patches: B/A only, a few percent. Illustrative.
 *  - f, faculae: the magnetic network brightens toward the limb (F(mu) peaks
 *    near mu ~ 0.25), as solar faculae do; convective stars only.
 *  - s, spot depth: G/K/M. Spot coverage/placement is illustrative (no
 *    activity is recorded); the visible umbral contrast ~0.25 of the
 *    photosphere is solar-like.
 *  - e, gravity darkening: von Zeipel (radiative, beta = 0.25) to Lucy
 *    (convective, beta = 0.08) from the RECORDED RotationPeriod, Radius and
 *    StellarMass: q = omega^2 R^3 / (G M) (equatorial centrifugal-to-gravity
 *    ratio, spherical approximation), T_eff^4 ~ g_eff^(4 beta), and the
 *    visible intensity ~ T^gamma with gamma = d ln B_550 / d ln T. Zero unless
 *    all three facts are recorded. No oblateness is drawn (geometry stays
 *    the recorded spherical Radius).
 *  - LD_c(mu) = 1 - u_c (1 - mu): linear limb darkening per display band
 *    (680/550/440 nm), stronger in the blue so the limb reddens. u_V follows
 *    the trend of tabulated model-atmosphere coefficients (e.g. Claret 2000,
 *    A&A 363, 1081): ~0.7 for K/M, ~0.6 solar, ~0.45 at 9000 K, ~0.3 for B.
 *    Approximate trend values, not a fit to any specific star.
 */
export const DWARF_SHADING_VERSION = 'dwarf-shading-1';
export const DWARF_FAMILIES = ['B', 'A', 'F', 'G', 'K', 'M'] as const;
export type DwarfFamily = typeof DWARF_FAMILIES[number];
export const isDwarfFamily = (family: string): family is DwarfFamily => (DWARF_FAMILIES as readonly string[]).includes(family);

/** Class-typical temperature, used ONLY to choose morphology/limb darkening
 * when SurfaceTemperature is not recorded. Never used in radiometry. */
export const DWARF_ASSUMED_TEMPERATURE_K: Readonly<Record<DwarfFamily, number>> = { B: 18000, A: 8800, F: 6700, G: 5700, K: 4600, M: 3300 };

const G_SI = 6.674e-11, SOLAR_MASS_KG = 1.98847e30;
const smoothstep = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const interpolate = (table: readonly (readonly [number, number])[], x: number) => {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) if (x <= table[i][0]) {
    const [x0, y0] = table[i - 1], [x1, y1] = table[i];
    return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
  }
  return table[table.length - 1][1];
};

const LIMB_V: readonly (readonly [number, number])[] = [
  [3000, 0.7], [3500, 0.72], [4000, 0.73], [5000, 0.67], [5800, 0.61], [6500, 0.56], [7500, 0.51], [9000, 0.45], [12000, 0.4], [20000, 0.33], [30000, 0.28]
];
const GRANULATION: readonly (readonly [number, number])[] = [
  [3000, 0.3], [4000, 0.44], [5000, 0.56], [5800, 0.64], [6500, 0.7], [7500, 0.72]
];
const RADIATIVE_PATCHES: Readonly<Record<DwarfFamily, number>> = { B: 0.12, A: 0.07, F: 0, G: 0, K: 0, M: 0 };
const SPOT_DEPTH: Readonly<Record<DwarfFamily, number>> = { B: 0, A: 0, F: 0, G: 0.72, K: 0.72, M: 0.72 };

export interface DwarfShading {
  family: DwarfFamily;
  /** Temperature used for morphology; 'recorded' or class 'assumed'. */
  temperatureK: number;
  temperatureBasis: 'recorded' | 'assumed-class';
  /** Fraction of a convective surface, 0 (radiative) to 1. */
  convection: number;
  granulation: number;
  radiative: number;
  faculae: number;
  spotDepth: number;
  fine: number;
  /** Linear limb-darkening coefficients for the R, G, B display bands. */
  limb: readonly [number, number, number];
  /** Equatorial gravity-darkening depth e (0 unless P, R and M recorded). */
  gravityDarkening: number;
  /** omega^2 R^3 / (G M) from recorded facts, or null. */
  rotationRatio: number | null;
  /** Display radiance level (shared shoulder input at mu = 1). */
  level: number;
}

export function dwarfShading(family: DwarfFamily, facts: Pick<StellarScanFacts, 'temperatureK' | 'rotationPeriodSec' | 'radiusMetres' | 'massSolar'>): DwarfShading {
  const recorded = facts.temperatureK !== null && Number.isFinite(facts.temperatureK) && facts.temperatureK > 0;
  const T = recorded ? facts.temperatureK! : DWARF_ASSUMED_TEMPERATURE_K[family];
  // Surface convection: none above ~8300 K, fully convective surface below ~6700 K.
  const convection = 1 - smoothstep(6700, 8300, T);
  const granulation = convection * interpolate(GRANULATION, T);
  const radiative = RADIATIVE_PATCHES[family] * (1 - convection);
  const uV = interpolate(LIMB_V, T);
  const chromatic = 1 - 0.65 * smoothstep(6000, 20000, T);
  const limb = [Math.min(0.95, uV - 0.11 * chromatic), uV, Math.min(0.95, uV + 0.14 * chromatic)] as const;
  // Gravity darkening from recorded rotation, radius and mass only.
  let rotationRatio: number | null = null, gravityDarkening = 0;
  const P = facts.rotationPeriodSec, R = facts.radiusMetres, M = facts.massSolar;
  if (P !== null && Number.isFinite(P) && P !== 0 && R !== null && R > 0 && M !== null && M > 0) {
    const omega = 2 * Math.PI / Math.abs(P);
    const q = omega * omega * R ** 3 / (G_SI * M * SOLAR_MASS_KG);
    if (Number.isFinite(q)) {
      rotationRatio = q;
      // gamma = x / (1 - e^-x), x = hc / (lambda k T) at 550 nm.
      const x = 0.01438777 / (550e-9 * T), gamma = x / -Math.expm1(-x);
      const beta = 0.25 - 0.17 * convection;
      // Bounded: q >= 1 would be beyond break-up (inconsistent data), so the
      // spherical approximation is capped rather than extrapolated.
      gravityDarkening = Math.min(0.6, beta * gamma * Math.min(q, 0.9));
    }
  }
  return {
    family, temperatureK: T, temperatureBasis: recorded ? 'recorded' : 'assumed-class', convection,
    granulation, radiative, faculae: 0.32 * convection, spotDepth: SPOT_DEPTH[family], fine: 0.04,
    limb, gravityDarkening, rotationRatio, level: 1.9
  };
}

/** Facular brightening profile: zero at disc centre, peaks near mu ~ 0.25,
 * fades at the extreme limb. GLSL: `dwarfFacular`. */
export function facularProfile(mu: number): number {
  const m = Math.max(0, Math.min(1, mu));
  return 1.6 * (1 - m) * (1 - m) * smoothstep(0, 0.15, m);
}

/**
 * CPU reference of the kind-4 GLSL: linear output (after 1 - exp(-x)) for
 * packed fields in [0, 1], mu = cos(view angle), sinLat = body-frame sine of
 * latitude, linear diffuse colour and emission. Activity modulation is not
 * included (it multiplies by 1 + small, time-dependent terms in both).
 */
export function shadeDwarf(fields: readonly [number, number, number, number], mu: number, sinLat: number,
  shading: DwarfShading, diffuse: readonly [number, number, number], emission: number): [number, number, number] {
  const m = Math.max(0, Math.min(1, mu));
  const [r, g, b, a] = fields;
  let intensity = 1 + shading.granulation * (r - 0.5) * 2 + shading.radiative * (g - 0.5) * 2
    + shading.faculae * g * facularProfile(m) + shading.fine * (b - 0.5);
  intensity *= 1 - shading.spotDepth * a;
  const gravity = 1 - shading.gravityDarkening * (1 - sinLat * sinLat);
  const spotT = Math.min(1, a * 1.2);
  const tint = [1, 1 - 0.22 * spotT, 1 - 0.38 * spotT];
  return [0, 1, 2].map(c => {
    const limb = 1 - shading.limb[c] * (1 - m);
    const radiance = diffuse[c] * tint[c] * emission * shading.level * Math.max(0, intensity) * gravity * limb;
    return 1 - Math.exp(-radiance);
  }) as [number, number, number];
}

/** Three.js r181 ACESFilmicToneMapping, for the CPU reference of the
 * ultracool reflected term (identical constants to the GLSL copy). */
export function acesFilmic(rgb: readonly [number, number, number], exposure: number): [number, number, number] {
  const c = rgb.map(v => v * exposure / 0.6);
  const input = [
    0.59719 * c[0] + 0.35458 * c[1] + 0.04823 * c[2],
    0.076 * c[0] + 0.90834 * c[1] + 0.01566 * c[2],
    0.0284 * c[0] + 0.13383 * c[1] + 0.83777 * c[2]
  ];
  const fit = input.map(v => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081));
  const out = [
    1.60475 * fit[0] - 0.53108 * fit[1] - 0.07367 * fit[2],
    -0.10208 * fit[0] + 1.10813 * fit[1] - 0.00605 * fit[2],
    -0.00327 * fit[0] - 0.07276 * fit[1] + 1.07602 * fit[2]
  ];
  return out.map(v => Math.max(0, Math.min(1, v))) as [number, number, number];
}
