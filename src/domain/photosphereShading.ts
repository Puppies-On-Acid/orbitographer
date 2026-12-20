import type { StellarScanFacts } from './stellarScan.ts';
import { quadraticLimb, recordedLogG } from './limbDarkening.ts';
import { planckSlope } from './starspots.ts';
import { convectionTaper } from './stellarActivityProfile.ts';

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
 *  - LD_c(mu) = 1 - a_c (1 - mu) - b_c (1 - mu)^2: quadratic limb darkening
 *    per display band (Johnson R/V/B), from the published Claret & Bloemen
 *    (2011) model-atmosphere coefficients at the recorded temperature and
 *    log g (limbDarkening.ts). Stronger in the blue,
 *    so the limb reddens.
 */
// dwarf-shading-3: limb darkening from the published Claret & Bloemen
// (2011) quadratic coefficients (limbDarkening.ts) at the recorded temperature and log g, replacing
// LIMB_V; display level 1.9 -> 1.5 so the disc centre no longer sits on the shoulder's flat top.
export const DWARF_SHADING_VERSION = 'dwarf-shading-3';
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
  /** Quadratic limb-darkening coefficients (a, b) for the R, G, B display bands (Claret & Bloemen 2011). */
  limbA: readonly [number, number, number];
  limbB: readonly [number, number, number];
  /** Equatorial gravity-darkening depth e (0 unless P, R and M recorded). */
  gravityDarkening: number;
  /** omega^2 R^3 / (G M) from recorded facts, or null. */
  rotationRatio: number | null;
  /** Display radiance level (shared shoulder input at mu = 1). */
  level: number;
}

export function dwarfShading(family: DwarfFamily, facts: Pick<StellarScanFacts, 'temperatureK' | 'rotationPeriodSec' | 'radiusMetres' | 'massSolar'>): DwarfShading {
  // (B1) log g from the RECORDED mass and radius, else the main-sequence 4.5.
  const recorded = facts.temperatureK !== null && Number.isFinite(facts.temperatureK) && facts.temperatureK > 0;
  const T = recorded ? facts.temperatureK! : DWARF_ASSUMED_TEMPERATURE_K[family];
  // Surface convection: none above ~8300 K, fully convective surface below ~6700 K.
  // Third pass B4: the shared convection taper (full through F, weak late A, none above 8,000 K).
  const convection = convectionTaper(T);
  const granulation = convection * interpolate(GRANULATION, T);
  const radiative = RADIATIVE_PATCHES[family] * (1 - convection);
  const quadratic = quadraticLimb(T, recordedLogG(facts.massSolar, facts.radiusMetres) ?? 4.5);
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
    // (B1) no uniform facular ring at the limb (it read as a bright rim line); faculae come only
    // from active regions in the activity overlay (C2).
    granulation, radiative, faculae: 0, spotDepth: SPOT_DEPTH[family], fine: 0.04,
    // Third pass B3: hotter dwarfs read as bright white / blue-white light sources (1.5 at <= 6000 K
    // up to 1.9 at >= 9000 K), still below the shoulder's flat top so the limb gradient shows.
    limbA: quadratic.a, limbB: quadratic.b, gravityDarkening, rotationRatio, level: 2.0 + 0.25 * smoothstep(6000, 9000, T)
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
  // Third pass A5: the intensity variation is a temperature variation (per-band Planck slope).
  const slope = planckSlope(shading.temperatureK);
  const radiance = [0, 1, 2].map(c => {
    const limb = Math.max(0, 1 - shading.limbA[c] * (1 - m) - shading.limbB[c] * (1 - m) * (1 - m));
    const i = Math.max(0, intensity);
    return diffuse[c] * tint[c] * emission * shading.level * i * Math.pow(Math.max(i, 1e-3), slope[c] - 1) * gravity * limb;
  });
  return stellarShoulder(radiance as [number, number, number]);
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

/**
 * HUE-PRESERVING display shoulder for stellar self-emission. The brightest channel
 * follows 1 - exp(-m); the others keep their ratio to it, so the temperature chromaticity survives
 * the shoulder (a per-channel 1 - exp(-x) drove every bright star toward white). Weakly saturated
 * (near-white) light blends toward the per-channel result so hot stars stay brilliant. Mirrors the GLSL.
 */
export function stellarShoulder(radiance: readonly [number, number, number]): [number, number, number] {
  const r = radiance.map(v => Math.max(v, 0));
  const m = Math.max(r[0], r[1], r[2]);
  if (!(m > 1e-6)) return [r[0], r[1], r[2]];
  const k = (1 - Math.exp(-m)) / m;
  // Near-white light stays brilliant: blend toward the per-channel shoulder by (1 - saturation).
  const w = (Math.min(r[0], r[1], r[2]) / m) ** 2;
  return [0, 1, 2].map(c => r[c] * k + (1 - Math.exp(-r[c]) - r[c] * k) * w) as [number, number, number];
}
