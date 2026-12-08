import { fnv1a32, mulberry32 } from './seededRandom.ts';
import type { GasClassKey } from './gasGiantPhysics.ts';
import { gggCracks } from './greenGasGiant.ts';
import type { GggPrediction } from './greenGasGiant.ts';

/**
 * Issue #102 Package C (gas-layers-3): per-body appearance STYLE of a gas
 * giant: colour groups, storm/polar/haze colours and the hidden structure
 * variables of the original procedural generator.
 *
 * What is game-derived, what is seeded (docs/development/gas-giant-research/
 * appearance-relationships.md):
 *  - Colour-group COUNT: for supported classes with complete inputs, each of
 *    the seven logical layers takes the published EDGGG temperature band of its
 *    nominal rung (credit EDGGG, https://ed-ggg.github.io/edggg/); layers in
 *    one band share a colour group (at most three, display cap). Otherwise a
 *    seeded class prior. Rung 0 (coldest) is treated as the highest layer and
 *    later rungs as deeper ones: an illustrative interpretation.
 *  - Colours: drawn inside class APPEARANCE REGIONS (weighted OKLCH sectors)
 *    written from the owner's visual register descriptions. They are not
 *    sampled from screenshots, not per-body presets and not calibrated
 *    reflectance; the game publishes no colour chart.
 *  - Structure (contrast, sharpness, turbulence, storms, mottling, towers,
 *    filaments, grouping, asymmetry, equatorial and polar character, a
 *    "calm" draw): hidden per-body variables with class priors.
 * The stream is its own: mulberry32(fnv1a32(GAS_STYLE_EPOCH + identity seed)),
 * so no earlier Package B draw (storms, GGG layer/mode/coverage) moves.
 * Never change GAS_STYLE_EPOCH; bump GAS_ART_VERSION for appearance changes
 * and append new draws after the existing ones.
 */
export const GAS_STYLE_EPOCH = 'gas-style-1';

type Rgb = readonly [number, number, number];
/** OKLCH sector: weight, hue range (deg, may wrap past 360), chroma range, lightness range. */
type Sector = readonly [w: number, h0: number, h1: number, c0: number, c1: number, l0: number, l1: number];
type Range = readonly [number, number];

interface ClassRegion {
  /** Primary (top-layer) colour sectors. */
  primary: readonly Sector[];
  /** Optional companion sectors for deeper groups (null = shift of the primary). */
  companion: readonly Sector[] | null;
  /** Probability a deeper group uses a contrasting sector instead of a shift. */
  contrastGroup: number;
  /** Seeded colour-group prior when no ladder applies (weights of 1, 2, 3 groups). */
  groupPrior: readonly [number, number, number];
  /** Probability of a calm, nearly featureless atmosphere. */
  calm: number;
  contrast: Range; turbulence: Range; storms: Range; mottle: Range; towers: Range;
  filaments: Range; sharpness: Range; grouping: Range; equator: Range; polar: Range; waves: Range; billows: Range;
  /** Illustrative relief strength (clear Class III and absorbing IV/V columns are lower). */
  relief?: Range;
  /** Probability storms are tinted with a third (accent) hue. */
  stormAccent: number;
}

const N = (...s: Sector[]) => s;
const WATER_GIANT: ClassRegion = {
    primary: N([3, 80, 110, 0.005, 0.025, 0.78, 0.9], [2, 210, 240, 0.01, 0.035, 0.68, 0.84], [1, 0, 360, 0, 0.01, 0.62, 0.76]),
    companion: N([2.5, 95, 112, 0.015, 0.04, 0.3, 0.46], [1, 200, 235, 0.02, 0.05, 0.5, 0.64]), contrastGroup: 0.6, groupPrior: [0.2, 0.5, 0.3], calm: 0.2,
    contrast: [0.3, 1], turbulence: [0.2, 0.9], storms: [0.5, 2], mottle: [0, 0.5], towers: [0.2, 0.9], filaments: [0.3, 1],
    sharpness: [0, 0.8], grouping: [0, 0.7], equator: [0, 0.6], polar: [0.2, 0.8], waves: [0, 0.8], billows: [0.45, 1], stormAccent: 0.4
  };


/**
 * Appearance regions (display OKLCH, illustrative, uncalibrated). Narrow
 * families stay narrow (Class II/IV/V); broad ones (I, III, life, helium) span
 * several sectors. Population frequencies are NOT implied by the weights.
 */
export const GAS_REGIONS: Readonly<Record<GasClassKey, ClassRegion>> = {
  gas1: {
    primary: N([3, 60, 85, 0.03, 0.075, 0.48, 0.72], [2, 85, 100, 0.02, 0.05, 0.66, 0.84], [2, 105, 135, 0.01, 0.035, 0.62, 0.8],
      [1.5, 350, 395, 0.04, 0.085, 0.6, 0.78], [1, 300, 330, 0.03, 0.07, 0.42, 0.6], [1, 268, 290, 0.08, 0.17, 0.32, 0.5],
      [1.2, 75, 95, 0.005, 0.02, 0.78, 0.9]),
    companion: null, contrastGroup: 0.5, groupPrior: [0.3, 0.45, 0.25], calm: 0.28,
    contrast: [0.25, 1], turbulence: [0.15, 1], storms: [0.3, 2.2], mottle: [0, 0.6], towers: [0, 0.4], filaments: [0.2, 1],
    sharpness: [0, 0.9], grouping: [0, 0.8], equator: [0, 0.7], polar: [0.1, 0.8], waves: [0, 1], billows: [0.25, 0.8], stormAccent: 0.3
  },
  gas2: {
    primary: N([3, 70, 100, 0.005, 0.03, 0.68, 0.84], [2.5, 0, 360, 0, 0.008, 0.62, 0.82], [2, 230, 265, 0.006, 0.022, 0.62, 0.78],
      [1, 60, 75, 0.025, 0.045, 0.6, 0.72]),
    companion: N([1, 70, 95, 0.015, 0.04, 0.72, 0.86], [1, 0, 360, 0, 0.01, 0.5, 0.66]), contrastGroup: 0.35, groupPrior: [0.4, 0.45, 0.15], calm: 0.3,
    contrast: [0.2, 0.8], turbulence: [0.1, 0.8], storms: [0.3, 1.8], mottle: [0, 0.5], towers: [0, 0.5], filaments: [0.2, 1],
    sharpness: [0, 0.7], grouping: [0, 0.8], equator: [0, 0.6], polar: [0.1, 0.6], waves: [0, 0.8], billows: [0.3, 0.9], stormAccent: 0.15
  },
  gas3: {
    primary: N([2, 235, 262, 0.012, 0.045, 0.72, 0.88], [1.6, 255, 268, 0.05, 0.1, 0.24, 0.4], [1.6, 262, 280, 0.1, 0.18, 0.32, 0.5],
      [1.2, 282, 298, 0.07, 0.13, 0.38, 0.55], [1.3, 310, 340, 0.035, 0.08, 0.55, 0.74], [1, 345, 375, 0.035, 0.07, 0.62, 0.78],
      [1, 230, 290, 0.008, 0.03, 0.22, 0.34]),
    companion: null, contrastGroup: 0.45, groupPrior: [0.4, 0.45, 0.15], calm: 0.42,
    contrast: [0.12, 0.75], turbulence: [0.05, 0.75], storms: [0.1, 1.1], mottle: [0.1, 0.9], towers: [0, 0.25], filaments: [0.1, 0.8],
    sharpness: [0, 0.5], grouping: [0, 0.7], equator: [0, 0.5], polar: [0.1, 0.7], waves: [0, 0.6], billows: [0.05, 0.45], relief: [0.15, 0.6], stormAccent: 0.15
  },
  gas4: {
    primary: N([3, 22, 36, 0.075, 0.12, 0.38, 0.5], [2.5, 8, 22, 0.06, 0.1, 0.24, 0.37], [1.5, 38, 55, 0.035, 0.07, 0.28, 0.4]),
    companion: N([2, 250, 290, 0, 0.02, 0.22, 0.34], [1.5, 230, 270, 0.005, 0.02, 0.36, 0.48], [1, 20, 50, 0.02, 0.05, 0.2, 0.3]),
    contrastGroup: 0.75, groupPrior: [0.25, 0.6, 0.15], calm: 0.22,
    contrast: [0.2, 1], turbulence: [0.15, 1], storms: [0.2, 1.8], mottle: [0, 0.5], towers: [0, 0.4], filaments: [0.2, 1],
    sharpness: [0, 0.9], grouping: [0, 0.9], equator: [0, 0.6], polar: [0.1, 0.7], waves: [0, 1], billows: [0.2, 0.7], relief: [0.25, 0.8], stormAccent: 0.1
  },
  gas5: {
    primary: N([3, 215, 245, 0.012, 0.035, 0.36, 0.55], [2, 190, 212, 0.018, 0.04, 0.3, 0.46], [1, 275, 305, 0.01, 0.03, 0.36, 0.52]),
    companion: null, contrastGroup: 0.2, groupPrior: [0.6, 0.3, 0.1], calm: 0.25,
    contrast: [0.25, 1], turbulence: [0.1, 0.8], storms: [0.1, 1], mottle: [0, 0.4], towers: [0, 0.3], filaments: [0.3, 1],
    sharpness: [0, 0.9], grouping: [0.2, 1], equator: [0, 0.6], polar: [0.1, 0.6], waves: [0, 0.8], billows: [0.1, 0.5], relief: [0.25, 0.8], stormAccent: 0.05
  },
  waterLife: {
    primary: N([3, 55, 75, 0.05, 0.095, 0.42, 0.62], [1.5, 42, 55, 0.09, 0.135, 0.48, 0.62], [2, 82, 98, 0.015, 0.04, 0.78, 0.9],
      [1.2, 0, 360, 0, 0.01, 0.58, 0.72]),
    companion: N([2, 82, 98, 0.015, 0.04, 0.78, 0.9], [1.5, 50, 70, 0.04, 0.08, 0.3, 0.42], [1, 0, 360, 0, 0.01, 0.6, 0.74]),
    contrastGroup: 0.7, groupPrior: [0.15, 0.45, 0.4], calm: 0.12,
    contrast: [0.35, 1], turbulence: [0.3, 1], storms: [0.6, 2.4], mottle: [0, 0.8], towers: [0, 0.4], filaments: [0.4, 1],
    sharpness: [0, 0.9], grouping: [0, 0.8], equator: [0, 0.7], polar: [0.1, 0.8], waves: [0.2, 1], billows: [0.4, 1], stormAccent: 0.45
  },
  ammoniaLife: {
    primary: N([3, 100, 118, 0.03, 0.065, 0.45, 0.66], [2, 88, 102, 0.04, 0.075, 0.68, 0.8], [1.5, 45, 62, 0.05, 0.09, 0.3, 0.5],
      [1, 85, 95, 0.012, 0.03, 0.82, 0.9]),
    companion: N([1.5, 0, 360, 0, 0.012, 0.18, 0.3], [1.5, 32, 48, 0.045, 0.08, 0.24, 0.36], [1.5, 88, 100, 0.03, 0.06, 0.72, 0.86],
      [1, 100, 118, 0.03, 0.06, 0.34, 0.46]),
    contrastGroup: 0.65, groupPrior: [0.2, 0.45, 0.35], calm: 0.22,
    contrast: [0.2, 1], turbulence: [0.2, 1], storms: [0.4, 2.2], mottle: [0, 0.7], towers: [0, 0.4], filaments: [0.3, 1],
    sharpness: [0, 0.9], grouping: [0, 0.8], equator: [0, 0.7], polar: [0.1, 0.8], waves: [0.1, 1], billows: [0.3, 0.9], stormAccent: 0.3
  },
  heliumRich: {
    primary: N([2, 330, 400, 0.01, 0.04, 0.24, 0.4], [2, 62, 85, 0.03, 0.07, 0.56, 0.84], [2, 0, 360, 0, 0.014, 0.78, 0.9],
      [1.5, 230, 260, 0.01, 0.03, 0.6, 0.76]),
    companion: null, contrastGroup: 0.5, groupPrior: [0.3, 0.45, 0.25], calm: 0.25,
    contrast: [0.15, 1], turbulence: [0.1, 1], storms: [0.2, 2], mottle: [0, 0.7], towers: [0, 0.4], filaments: [0.2, 1],
    sharpness: [0, 0.8], grouping: [0, 0.8], equator: [0, 0.6], polar: [0.1, 0.7], waves: [0, 1], billows: [0.15, 0.7], stormAccent: 0.25
  },
  helium: {
    primary: N([1.5, 330, 355, 0.02, 0.045, 0.28, 0.42], [1.5, 298, 315, 0.03, 0.055, 0.62, 0.76], [1.2, 278, 292, 0.11, 0.17, 0.34, 0.5],
      [1.2, 78, 92, 0.045, 0.08, 0.68, 0.8], [1.2, 48, 62, 0.055, 0.09, 0.42, 0.56]),
    companion: null, contrastGroup: 0.5, groupPrior: [0.35, 0.45, 0.2], calm: 0.2,
    contrast: [0.2, 0.9], turbulence: [0.15, 1], storms: [0.2, 1.4], mottle: [0, 0.5], towers: [0, 0.2], filaments: [0.4, 1],
    sharpness: [0, 0.8], grouping: [0, 0.9], equator: [0, 0.5], polar: [0.1, 0.6], waves: [0.2, 1], billows: [0.1, 0.5], stormAccent: 0.15
  },
  waterGiant: WATER_GIANT,
  // Defensive only: "Water giant with life" is not an observed Elite class. A
  // stray record keeps its recorded class and the water-giant region.
  waterGiantLife: WATER_GIANT
};

/** Quantised appearance style (part of the bake key). Colours are sRGB codes. */
export interface GasStyleSpec {
  /** Colour group (0..2) of each logical layer k = 0..6 (0 = highest/coldest). */
  groups: readonly number[];
  /** Display sRGB codes (0-255, gamma-encoded) of each group. */
  groupColors: readonly Rgb[];
  /** 'ladder' = EDGGG rung bands; 'seeded' = class prior. */
  groupSource: 'ladder' | 'seeded';
  stormLight: Rgb; stormDark: Rgb; stormAccent: Rgb;
  polarColor: Rgb; hazeColor: Rgb;
  /** 0..1 structure variables (contrast etc. are bounded multipliers). */
  contrast: number; turbulence: number; mottle: number; towers: number; filaments: number;
  sharpness: number; grouping: number; equator: number; equatorSign: number; polar: number; waves: number; waveK: number;
  asymmetry: number; stormScale: number; stormAspect: number; stormDarkShare: number; stormAccentShare: number; stormProminence: number;
  calm: boolean;
  /** Illustrative apparent vertical structure, shading only: about 0.075 (calm, Class III) to 1 (pronounced). */
  relief: number;
  /** gas-layers-3 vortex count (the Package B `storms` field stays untouched). */
  storms: number;
  /** Baked haze and deep-window colours (Package B layer colours stay untouched). */
  layerHaze: Rgb; layerDeep: Rgb;
  /** Green structure strength of this style (0 = no green). */
  greenStrength: number;
  /** Convective billow texture 0..1 (puffy cloud cells; feeds the relief shading). */
  billows: number;
}

/** Recipe inputs a style needs from the rest of the recipe (Package B values). */
export interface GasStyleContext {
  /** Package B vortex count of the family/body. */
  baseStorms: number;
  /** Class haze albedo (deck model) and deep-deck albedo, per channel. */
  hazeAlbedo: readonly number[]; deepAlbedo: readonly number[];
  /** Green morphology (0..5) when the body renders green, else null. */
  greenMode: number | null;
}
/** gas-layers-4 green strengths (mix of the structured green pigment at full
 * concentration). The concentration fields carry the morphology; storm-centre
 * green is recognisable but limited to the swirling vortex cloud. */
export const GGG_MODE_STRENGTH_V3: readonly number[] = [0.68, 0.8, 0.85, 0.85, 0.85, 0.7];
/** Minimum vortex count of a storm-centre GGG (its morphology needs storms). */
export const GGG_STORM_CENTRE_MIN_STORMS = 8;

// ---- OKLCH -> sRGB (display codes 0-255) -----------------------------------
function oklchToSrgb(l: number, c: number, hDeg: number): Rgb {
  const h = hDeg * Math.PI / 180, a = c * Math.cos(h), b = c * Math.sin(h);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b, m_ = l - 0.1055613458 * a - 0.0638541728 * b, s_ = l - 0.0894841775 * a - 1.291485548 * b;
  const L = l_ ** 3, M = m_ ** 3, S = s_ ** 3;
  const lin = [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S];
  return lin.map(v => { const x = Math.max(0, Math.min(1, v)); return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)); }) as unknown as Rgb;
}
type Lch = { l: number; c: number; h: number };
const toRgb = (x: Lch) => oklchToSrgb(Math.max(0, Math.min(1, x.l)), Math.max(0, x.c), ((x.h % 360) + 360) % 360);
const q3 = (x: number) => Math.round(x * 1000) / 1000;

function pickSector(sectors: readonly Sector[], r: number): Sector {
  const total = sectors.reduce((n, s) => n + s[0], 0);
  let t = r * total;
  for (const s of sectors) { if ((t -= s[0]) <= 0) return s; }
  return sectors[sectors.length - 1];
}
function inSector(s: Sector, r: () => number): Lch {
  return { h: s[1] + (s[2] - s[1]) * r(), c: s[3] + (s[4] - s[3]) * r(), l: s[5] + (s[6] - s[5]) * r() };
}

/** Distinct-band colour groups of the nominal EDGGG ladder (null = not applicable). */
export function ladderGroups(prediction: GggPrediction | null): number[] | null {
  const ladder = prediction?.ladder, rule = prediction?.ruleClass;
  if (!ladder || !rule || ladder.rungs.length !== 7 || !ladder.rungs.every(Number.isFinite)) return null;
  const cracks = gggCracks(rule);
  const bands = ladder.rungs.map(t => cracks.filter(c => t >= c).length);
  const distinct = [...new Set(bands)].sort((a, b) => a - b);
  // Display cap of three groups (rank-compressed, order preserved).
  return bands.map(b => Math.min(2, Math.floor(distinct.indexOf(b) * 3 / Math.max(3, distinct.length))));
}

/** Deterministic style of one giant (pure). `identitySeed` = gasIdentitySeed. */
export function gasStyle(kind: GasClassKey, identitySeed: number, prediction: GggPrediction | null, context: GasStyleContext): GasStyleSpec {
  const region = GAS_REGIONS[kind];
  const r = mulberry32(fnv1a32(GAS_STYLE_EPOCH + ':' + (identitySeed >>> 0)));
  const range = (x: Range) => x[0] + (x[1] - x[0]) * r();
  // Fixed draw order (append only).
  const calmDraw = r(), groupDraw = r(), splitA = r(), splitB = r();
  const ladder = ladderGroups(prediction);
  let groups: number[];
  if (ladder) groups = ladder;
  else {
    const [p1, p2] = region.groupPrior;
    const n = groupDraw < p1 ? 1 : groupDraw < p1 + p2 ? 2 : 3;
    const a = 2 + Math.floor(splitA * 4); // first deeper layer index 2..5
    const b = Math.min(6, a + 1 + Math.floor(splitB * (6 - a)));
    groups = Array.from({ length: 7 }, (_, k) => n === 1 ? 0 : n === 2 ? (k >= a ? 1 : 0) : k >= b ? 2 : k >= a ? 1 : 0);
  }
  const count = Math.max(...groups) + 1;
  const primary = inSector(pickSector(region.primary, r()), r);
  const colors: Lch[] = [primary];
  for (let g = 1; g < 3; g++) {
    const useContrast = r() < region.contrastGroup, sector = r();
    const shiftL = 0.08 + 0.16 * r(), shiftC = 0.7 + 0.6 * r(), shiftH = (r() - 0.5) * 24;
    // Always drawn (fixed-length stream), used only for a contrasting group.
    const pick = inSector(pickSector(region.companion ?? region.primary, sector), r);
    if (useContrast) {
      // Strongly different hues pair with a muted partner (as in the register:
      // red + slate, olive + cream, pink + violet), never two vivid hues.
      const dh = Math.abs(((pick.h - primary.h) % 360 + 540) % 360 - 180);
      if (dh > 60) pick.c = Math.min(pick.c, Math.max(0.025, Math.min(0.05, primary.c * 0.35)));
      colors.push(pick);
    } else {
      // Deeper groups default darker (more overlying absorber), never invented chemistry.
      const prev = colors[g - 1], l = Math.max(0.1, prev.l - shiftL);
      colors.push({ l, c: Math.min(prev.c * shiftC, 0.35 * l + 0.01), h: prev.h + shiftH });
    }
  }
  const lightness = range([0.12, 0.3]), darkness = range([0.1, 0.25]), accentPick = r();
  const stormLight: Lch = { l: Math.min(0.95, primary.l + lightness), c: primary.c * 0.45, h: primary.h };
  const deepest = colors[count - 1];
  const stormDark: Lch = { l: Math.max(0.08, Math.min(primary.l, deepest.l) - darkness), c: Math.max(primary.c, deepest.c) * 0.9, h: deepest.h };
  const accent = inSector(pickSector(region.companion ?? region.primary, accentPick), r);
  const polarShift = range([0.03, 0.12]), polarChroma = range([0.6, 1.1]), polarHue = (r() - 0.5) * 40;
  const polarColor: Lch = { l: primary.l - polarShift, c: primary.c * polarChroma, h: primary.h + polarHue };
  const hazeColor: Lch = { l: Math.min(0.95, Math.max(...colors.slice(0, count).map(c => c.l)) + 0.06), c: primary.c * 0.4, h: primary.h };
  const calm = calmDraw < region.calm;
  // Every draw below is unconditional (fixed-length stream; C-R4).
  const accentGate = r(), accentShare = range([0.2, 0.7]);
  const stormFactor = styleStormFactor(kind, identitySeed);
  let storms = Math.max(1, Math.min(64, Math.round(context.baseStorms * stormFactor)));
  if (context.greenMode === 5) storms = Math.max(storms, GGG_STORM_CENTRE_MIN_STORMS);
  const deepestRgb = toRgb(colors[count - 1]);
  const hazeRgb = toRgb(hazeColor);
  const quiet = (x: number) => calm ? x * 0.3 : x;
  const style: GasStyleSpec = {
    groups, groupColors: colors.map(toRgb), groupSource: ladder ? 'ladder' : 'seeded',
    stormLight: toRgb(stormLight), stormDark: toRgb(stormDark), stormAccent: toRgb(accent),
    polarColor: toRgb(polarColor), hazeColor: toRgb(hazeColor),
    contrast: q3(calm ? range([0.08, 0.3]) : range(region.contrast)),
    turbulence: q3(quiet(range(region.turbulence))), mottle: q3(range(region.mottle)), towers: q3(quiet(range(region.towers))),
    filaments: q3(quiet(range(region.filaments))), sharpness: q3((calm ? 0.4 : 1) * range(region.sharpness)), grouping: q3(range(region.grouping)),
    equator: q3((calm ? 0.4 : 1) * range(region.equator)), equatorSign: r() < 0.5 ? -1 : 1, polar: q3(range(region.polar)), waves: q3(quiet(range(region.waves))),
    waveK: 6 + Math.floor(r() * 19), asymmetry: q3((r() - 0.5) * 2), stormScale: q3(range([0.6, 1.35])), stormAspect: q3(range([0.8, 1.6])),
    stormDarkShare: q3(range([0.15, 0.85])), stormAccentShare: q3(accentGate < region.stormAccent ? accentShare : 0),
    stormProminence: q3(quiet(range([0.25, 1]))), calm,
    relief: q3((calm ? 0.5 : 1) * range(region.relief ?? [0.35, 1])),
    storms,
    layerHaze: [0, 1, 2].map(i => Math.max(0, Math.min(255, Math.round(hazeRgb[i] * context.hazeAlbedo[i])))) as unknown as Rgb,
    layerDeep: [0, 1, 2].map(i => Math.max(0, Math.min(255, Math.round(deepestRgb[i] * 0.75 * (0.8 + 0.2 * context.deepAlbedo[i]))))) as unknown as Rgb,
    greenStrength: context.greenMode === null ? 0 : GGG_MODE_STRENGTH_V3[context.greenMode] ?? 0,
    billows: q3((calm ? 0.35 : 1) * range(region.billows))
  };
  return style;
}

/** Storm-count multiplier of a style (class prior x calm), applied to the family count.
 * Re-derives `calm` from the FIRST draw of the main style stream: keep that draw first. */
export function styleStormFactor(kind: GasClassKey, identitySeed: number): number {
  const region = GAS_REGIONS[kind];
  const r = mulberry32(fnv1a32(GAS_STYLE_EPOCH + ':storms:' + (identitySeed >>> 0)));
  const calm = mulberry32(fnv1a32(GAS_STYLE_EPOCH + ':' + (identitySeed >>> 0)))() < region.calm;
  const f = region.storms[0] + (region.storms[1] - region.storms[0]) * r();
  return q3(calm ? f * 0.25 : f);
}

/** Stable text of a style (bake-key component). */
export function gasStyleKey(s: GasStyleSpec): string {
  return [s.groups.join(''), s.groupColors.map(c => c.join('/')).join('|'), s.groupSource, s.stormLight.join('/'), s.stormDark.join('/'),
    s.stormAccent.join('/'), s.polarColor.join('/'), s.hazeColor.join('/'), s.contrast, s.turbulence, s.mottle, s.towers, s.filaments,
    s.sharpness, s.grouping, s.equator, s.equatorSign, s.polar, s.waves, s.waveK, s.asymmetry, s.stormScale, s.stormAspect,
    s.stormDarkShare, s.stormAccentShare, s.stormProminence, s.calm ? 1 : 0, s.relief, s.storms, s.layerHaze.join('/'),
    s.layerDeep.join('/'), s.greenStrength, s.billows].join(',');
}
