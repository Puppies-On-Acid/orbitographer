/**
 * M3 Priority 4 — per-body terrestrial surface recipes.
 *
 * A recipe turns RECORDED journal conditions into the parameters of one
 * deterministic surface bake (terrestrialSurface.ts), and states which parts
 * are recorded, which are derived from recorded values under a stated model,
 * and which are purely illustrative. The game records no continents, oceans,
 * biomes, clouds or weather for a body: all geography is illustrative,
 * seeded by the exact decimal SystemAddress + BodyID, never by guesswork
 * about unrecorded measurements.
 *
 * Two recipe modes share the same material library:
 * - 'compose'  Earth-like, Water and Ammonia worlds: procedural geography with
 *              library detail, temperature-placed ice, liquid seas where the
 *              class or a recorded phase calculation justifies them, and
 *              clouds. (The atmosphere itself — scattering, haze, limb — is
 *              M3 Priority 5: src/domain/atmosphereOptics.ts.)
 * - 'overlay'  Rocky, Rocky-Ice, Icy, HMC and Metal-Rich: the owner-approved
 *              2K composite is the base; library materials are added ONLY
 *              where a recorded condition justifies it (cold-trap frost,
 *              atmosphere-transported sediment, recorded (cryo)volcanism).
 *              Without such a condition no overlay is produced and the
 *              approved composite renders exactly as before.
 */
import { craterRegime, type CraterRegime } from './craters.ts';
import type { BodyRecord, HardwareCapacity } from './types.ts';
import { appearanceSeed } from './materialCatalog.ts';
import type { TerrestrialClass, TerrestrialConditions, Zone } from './terrestrialLibrary.ts';
import {
  TERRESTRIAL_COMPOSITES, TERRESTRIAL_MATERIALS, hasRecordedAtmosphere, suitableMaterials, terrestrialConditions
} from './terrestrialLibrary.ts';
import {
  INTENSITY_EXTENT, VOLATILES, VOLCANISM_SUBSTANCE_LABEL, describeRecordedVolcanism, isSilicateMagma, volatileDepositStability
} from './volcanism.ts';
import type { DepositStability, RecordedVolcanism, Volatile } from './volcanism.ts';
import {
  compositionVariation, featureRandom, geologySeed, provinceArea, provinceCount, provinces
} from './terrestrialGeology.ts';
import type { CompositionVariation, LayerPattern, Province } from './terrestrialGeology.ts';

/**
 * Bake/cache identity of the terrestrial art.
 * - 'terrestrial-s1-2' (pre-M6 Stage 1): volcanism keeps intensity, mechanism
 *   and substance; silicate vapour geysers are vent deposits, not lava;
 *   volatile deposits are phase-gated.
 * - 'terrestrial-s3-3' (pre-M6 Stage 3): structured geology layers (lava-flow
 *   provinces, mafic plains, tephra mantles, vent fields, oxidised crust, ice
 *   fractures, ridge belts, smooth resurfaced ice) using the library-v2
 *   materials. Bodies whose layers did not change bake byte-identically to
 *   'terrestrial-s1-2'. No seed depends on this string.
 * - 'terrestrial-s3-4' (Stage 3 owner-review refinement): lava flows are
 *   overlapping, fissure-fed lobe fields with fronts and age shading on
 *   embayed mafic plains under a darker tephra mantle (class palettes); ice
 *   tectonics are irregular branching ridge/trough/fissure lineament networks
 *   instead of ridge belts and a Voronoi grid. Province positions unchanged.
 * - 'terrestrial-s4-1' (pre-M6 Stage 4): impact craters and ejecta
 *   (craters.ts) applied beneath the Stage 1-3 layers on overlay classes.
 *   With `craters` removed every bake is byte-identical to s3-4.
 * - 'terrestrial-s4-2': crater bakes soft-cap the normal tilt (28° knee,
 *   45° asymptote; CRATER_TILT_* in terrestrialSurface.ts) so steep
 *   exaggerated walls no longer light up on the night side.
 */
export const TERRESTRIAL_ART_VERSION = 'terrestrial-s4-2';

// Cloud morphology revision, independent of surface art.
export const TERRESTRIAL_CLOUD_VERSION = 'cloud-morphology-v1';
export type Rgb = readonly [number, number, number];

// --- Recorded-value physics used by the recipe (documented approximations) --

const R_GAS = 8.314462618; // J/(mol K)
const ATM = 101325;        // Pa
/** Clausius–Clapeyron boiling point of water at pressure P (ΔHvap 40.65 kJ/mol). */
export function waterBoilingK(pressurePa: number): number {
  return 1 / (1 / 373.15 - (R_GAS / 40650) * Math.log(pressurePa / ATM));
}
export const AMMONIA_TRIPLE_K = 195.4;
export const AMMONIA_CRITICAL_K = 405.5;
/** Clausius–Clapeyron vapour pressure of ammonia (ΔHvap 23.35 kJ/mol, Tb 239.82 K). */
export function ammoniaVapourPressurePa(temperatureK: number): number {
  return ATM * Math.exp(-(23350 / R_GAS) * (1 / temperatureK - 1 / 239.82));
}
/** Liquid ammonia is possible only between the triple and critical points and
 * when the recorded surface pressure exceeds its vapour pressure. Unknown
 * temperature or pressure returns null (no liquid is drawn). */
/** Water's triple-point pressure: below it no liquid water exists at any temperature. */
export const WATER_TRIPLE_PA = 611.657;
/**
 * Whether recorded conditions SUPPORT stable surface liquid water. An
 * explicitly recorded airless body, or a recorded surface pressure below
 * water's triple point, cannot hold liquid water at any temperature. Unknown
 * pressure with a recorded atmosphere defers to the game's own water-bearing
 * classification (true).
 */
export function surfaceWaterSupported(atmosphere: string | null, pressurePa: number | null): boolean {
  if (atmosphere === 'none') return false;
  return pressurePa === null || pressurePa >= WATER_TRIPLE_PA;
}
export function liquidAmmoniaPossible(temperatureK: number | null, pressurePa: number | null): boolean | null {
  if (temperatureK === null || pressurePa === null) return null;
  return temperatureK >= AMMONIA_TRIPLE_K && temperatureK < AMMONIA_CRITICAL_K &&
    pressurePa >= ammoniaVapourPressurePa(temperatureK);
}

/**
 * Illustrative zonal-mean temperature model: T(φ) = T̄ + A·(1 − 3 sin²φ)/2,
 * whose area-weighted mean equals the RECORDED mean T̄ (equator T̄ + A/2,
 * pole T̄ − A). The equator–pole contrast A shrinks with recorded pressure
 * (denser atmospheres transport heat): A = 26 K·P_atm^-0.18, clamped 6–70 K;
 * 26 K when pressure is unrecorded. A = 26 K puts a 288 K, 1 atm world's
 * annual-mean sea-ice edge near 67° and its land-ice line near 81° (before
 * the relief lapse rate), close to Earth's. Not a climate simulation.
 */
export function equatorPoleContrastK(pressurePa: number | null): number {
  if (pressurePa === null || pressurePa <= 0) return 26;
  return Math.min(70, Math.max(6, 26 * Math.pow(pressurePa / ATM, -0.18)));
}
export function zonalTemperatureK(meanK: number, contrastK: number, latitudeRad: number): number {
  const s = Math.sin(latitudeRad);
  return meanK + contrastK * (1 - 3 * s * s) / 2;
}
/** Latitude (deg) poleward of which T(φ) < threshold; 0 = everywhere, null = nowhere. */
export function coldLatitudeDeg(meanK: number, contrastK: number, thresholdK: number): number | null {
  const s2 = (1 - 2 * (thresholdK - meanK) / contrastK) / 3;
  if (s2 >= 1) return null;
  if (s2 <= 0) return 0;
  return Math.asin(Math.sqrt(s2)) * 180 / Math.PI;
}

// --- Recipe -----------------------------------------------------------------

/** Ammonia-world surface phase from RECORDED temperature and pressure:
 * liquid seas possible; dry (recorded T/P forbid liquid); frozen (even the
 * warmest zonal temperature is below the 195.4 K triple point); unknown
 * (pressure or temperature not recorded: no phase is claimed). */
export type AmmoniaState = 'liquid' | 'dry' | 'frozen' | 'unknown';
export interface Geography {
  liquid: 'water' | 'ammonia' | null;
  /** Earth-like/Water: 'crust' when recorded conditions cannot hold liquid water. */
  waterState: 'liquid' | 'crust' | null;
  ammoniaState: AmmoniaState | null;
  /** Liquid-covered fraction target (illustrative; not recorded). */
  oceanFraction: number;
  /** Ammonia worlds without a justified liquid: dry basin (sediment/evaporite) fraction. */
  basinFraction: number;
  /** Water worlds: island land fraction (only with recorded volcanism). */
  islandFraction: number;
  meanK: number | null;
  contrastK: number;
  /** Below these zonal temperatures the surface is drawn frozen (null = never). */
  landIceK: number | null;
  seaIceK: number | null;
  tundraK: number | null;
  /** Relief exaggeration factor from recorded gravity (illustrative). */
  relief: number;
  aridity: number;
  volcanic: boolean;
  cryovolcanic: boolean;
  /** Small seeded vegetation hue variation (degrees). */
  hueShift: number;
}

export interface CloudModel {
  coverage: number;
  /** Cloud albedo colour (sRGB 0..1). */
  color: Rgb;
  /** Secondary (lane) colour for banded hazes (sRGB 0..1). */
  laneColor: Rgb;
  /** 0 = cellular/frontal weather, 1 = strongly zonal haze bands. */
  banding: number;
  /** Number of illustrative cyclonic swirls. */
  swirls: number;
  opacity: number;
}

/**
 * - frost         cold-trap frost (recorded low mean temperature)
 * - sediment      atmosphere-transported fines / evaporites
 * - volcanicRock  solidified volcanic rock from recorded rocky/silicate/metallic MAGMA (formerly 'lava')
 * - vent          small vent-associated mineral deposits from recorded silicate vapour GEYSERS (never lava)
 * - cryovolcanic  frozen volatile deposits where the recorded conditions let them persist
 * - resurfacing   smoothed resurfaced terrain from recorded volatile magma whose frost cannot persist
 */
export type OverlayKind = 'frost' | 'sediment' | 'volcanicRock' | 'vent' | 'cryovolcanic' | 'resurfacing' |
  /** Stage 3 geology layers (illustrative placement, recorded-condition gates). */
  'lavaFlow' | 'mafic' | 'tephra' | 'altered' | 'oxidised' | 'fracture' | 'ridge' | 'smoothIce';
export interface Overlay {
  kind: OverlayKind;
  materials: string[];
  /** Area fraction for patch overlays; for frost, the poleward latitude (deg). */
  coverage: number;
  latitudeDeg: number | null;
  /** sRGB 0..1 colour, mixed with the composite's own local colour. */
  color: Rgb;
  /** 0 = overlay colour only, 1 = keep the composite colour. */
  baseTint: number;
  /** Volatile deposits only: the derived persistence class that shaped this overlay. */
  stability?: DepositStability;
  /** Stage 3: mask geometry (absent = the original noise patches). */
  pattern?: LayerPattern;
  /** Stage 3: relative relief written into the baked normals (+ raised, − lowered); absent = none. */
  relief?: number;
  /** Stage 3: stochastic anti-tiling for distinctive tiles. */
  antiTile?: boolean;
  /** Stage 3: second palette colour mixed by low-frequency noise (sRGB 0..1). */
  color2?: Rgb;
  /** Stage 3: multiplier on the layer's roughness (1 = tile roughness). */
  roughness?: number;
  /** Stage 3: tile detail contrast (default 0.4, the original overlay value). */
  contrast?: number;
}

export interface TerrestrialNotes {
  recorded: string[];
  derived: string[];
  illustrative: string[];
}

export interface TerrestrialRecipe {
  version: typeof TERRESTRIAL_ART_VERSION;
  mode: 'compose' | 'overlay';
  planetClass: TerrestrialClass;
  seed: number;
  /** Bake cache key: identical keys produce identical maps. */
  key: string;
  /** The terrain cache excludes the independent cloud disk. */
  surfaceKey?: string;
  conditions: TerrestrialConditions;
  /** Quixel library tiles used (false: original procedural detail only). */
  library: boolean;
  composite: string | null;
  geography: Geography | null;
  overlays: Overlay[];
  zones: Partial<Record<Zone, string[]>>;
  clouds: CloudModel | null;
  /** Stage 3 (Option A): bounded material variation from recorded Composition;
   * applied as a material colour/roughness factor in both views, never baked.
   * null = unchanged (composed classes, no Composition, or near the class median). */
  composition: CompositionVariation | null;
  /** Stage 4 impact-crater regime (overlay classes with a recorded radius); null = no craters. */
  craters: CraterRegime | null;
  notes: TerrestrialNotes;
}

/** Deterministic 0..1 value from a seed and a salt (no Math.random). */
export function seeded(seed: number, salt: number): number {
  let h = Math.imul(seed ^ Math.imul(salt + 0x9e3779b9, 0x85ebca6b), 0xc2b2ae35) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

const COMPOSE_ZONES: Readonly<Record<'earth' | 'water' | 'ammonia', readonly Zone[]>> = {
  earth: ['forest', 'grassland', 'savanna', 'desert', 'beach', 'wetland', 'tundra', 'highland', 'mountain', 'volcanic', 'snow', 'iceSheet', 'seaIce', 'evaporite'],
  water: ['island', 'beach', 'volcanic', 'seaIce', 'iceSheet', 'snow'],
  ammonia: ['highland', 'lowland', 'sediment', 'evaporite', 'mountain', 'volcanic', 'frost', 'snow']
};

function pickZoneMaterials(zone: Zone, conditions: TerrestrialConditions, seed: number, salt: number): string[] {
  const candidates = suitableMaterials(zone, conditions);
  if (!candidates.length) return [];
  const first = Math.floor(seeded(seed, salt) * candidates.length);
  const picked = [candidates[first].id];
  if (candidates.length > 1) {
    const offset = 1 + Math.floor(seeded(seed, salt + 1) * (candidates.length - 1));
    picked.push(candidates[(first + offset) % candidates.length].id);
  }
  return picked;
}

const pressureAtm = (c: TerrestrialConditions) => c.pressurePa === null ? null : c.pressurePa / ATM;
const fmtK = (k: number) => Math.round(k) + ' K';
const fmtAtm = (pa: number) => {
  const atm = pa / ATM;
  return (atm >= 10 ? atm.toFixed(0) : atm >= 0.1 ? atm.toFixed(2) : atm.toPrecision(2)) + ' atm';
};
const THIN = 4, THICK = 2;

function cloudModel(klass: 'earth' | 'water' | 'ammonia', c: TerrestrialConditions, seed: number, notes: TerrestrialNotes): CloudModel | null {
  if (c.atmosphere === 'none') {
    notes.recorded.push('No atmosphere recorded: no clouds drawn.');
    return null;
  }
  let coverage = ({ earth: 0.5, water: 0.58, ammonia: 0.42 })[klass] + (seeded(seed, 41) - 0.5) * 0.12;
  const atm = pressureAtm(c);
  if (atm !== null && atm > 0) coverage *= Math.min(1.18, Math.max(0.3, 0.75 + 0.18 * Math.log10(atm) + 0.25));
  const mods = c.atmosphereModifiers ?? 0;
  if (mods & THIN) coverage *= 0.6;
  if (mods & THICK) coverage = Math.min(0.92, coverage * 1.2);
  if (klass === 'water' && c.temperatureK !== null && c.pressurePa !== null && c.temperatureK >= waterBoilingK(c.pressurePa)) {
    notes.illustrative.push('Recorded ' + fmtK(c.temperatureK) + ' exceeds bulk water boiling at ' + fmtAtm(c.pressurePa) +
      '; gas vapour does not establish condensed cloud abundance. No opaque deck is inferred.');
  }
  coverage = Math.min(0.92, Math.max(0.08, coverage));
  notes.illustrative.push('Cloud pattern and ' + Math.round(coverage * 100) + '% cover are illustrative' +
    (atm !== null ? ' (scaled by recorded pressure).' : ' (pressure not recorded).'));
  if (klass === 'ammonia') {
    // Ammonia itself is colourless: the tan/ochre comes from an assumed
    // photochemical haze, as on cold hydrogen/ammonia atmospheres.
    return { coverage, color: [0.74, 0.63, 0.45], laneColor: [0.52, 0.42, 0.29], banding: 0.12 + seeded(seed, 43) * 0.15, swirls: 2 + Math.floor(seeded(seed, 44) * 3), opacity: 0.62 };
  }
  // Cloud albedo ~0.9 sRGB (~0.79 linear) in thick cores; thinner cloud is
  // rendered through lower opacity (optical depth), not a whiter colour.
  return { coverage, color: [0.9, 0.905, 0.915], laneColor: [0.74, 0.77, 0.8], banding: klass === 'water' ? 0.3 : 0.25, swirls: 3 + Math.floor(seeded(seed, 45) * 4), opacity: 0.92 };
}

function composeRecipe(klass: 'earth' | 'water' | 'ammonia', c: TerrestrialConditions, seed: number, library: boolean, notes: TerrestrialNotes) {
  const t = c.temperatureK;
  const contrastK = equatorPoleContrastK(c.pressurePa);
  if (t !== null) notes.recorded.push('Surface temperature ' + fmtK(t) + '.');
  else notes.recorded.push('Surface temperature not recorded: no temperature-placed ice or climate belts.');
  if (c.pressurePa !== null) notes.recorded.push('Surface pressure ' + fmtAtm(c.pressurePa) + '.');
  const v = c.volcanism;
  if (v.status !== 'none') notes.recorded.push(describeRecordedVolcanism(v));
  // Only recorded rocky/silicate/metallic MAGMA builds volcanic rock or land.
  const volcanic = isSilicateMagma(v);
  const cryovolcanic = v.status === 'present' && v.family === 'volatile';
  if (v.status === 'present' && v.family === 'silicateVapour') {
    notes.derived.push('Silicate vapour geysers are vapour venting, not lava: no volcanic-rock terrain or landmass is inferred from them.');
  } else if (cryovolcanic) {
    notes.illustrative.push('Recorded cryovolcanism is not drawn as separate deposits on this composed world.');
  }
  const gravity = c.gravityG;
  // Lower gravity supports higher relief; purely visual exaggeration.
  const relief = gravity === null ? 1 : Math.min(1.8, Math.max(0.6, Math.pow(gravity, -0.5)));
  let liquid: Geography['liquid'] = null;
  let waterState: Geography['waterState'] = null, ammoniaState: AmmoniaState | null = null;
  let oceanFraction = 0, basinFraction = 0, islandFraction = 0;
  let landIceK: number | null = null, seaIceK: number | null = null, tundraK: number | null = null;
  if ((klass === 'earth' || klass === 'water') && !surfaceWaterSupported(c.atmosphere, c.pressurePa)) {
    // Contradictory record: a water-bearing class whose recorded conditions
    // cannot hold liquid water. Draw no liquid and invent no atmosphere.
    waterState = 'crust';
    oceanFraction = klass === 'earth' ? 0.55 + seeded(seed, 11) * 0.25 : 1;
    notes.derived.push('CONTRADICTORY RECORD: ' + (klass === 'water' ? 'Water world' : 'Earth-like world') + ' class, but ' +
      (c.atmosphere === 'none' ? 'no atmosphere is recorded' : 'the recorded ' + fmtAtm(c.pressurePa!) + ' is below water\'s triple point (611.657 Pa)') +
      ': stable surface liquid water is not physically supported at any temperature' +
      (t !== null && t > 273.15 ? ' (and exposed ice would also sublimate at the recorded ' + fmtK(t) + ')' : '') +
      '. Drawn as an illustrative frozen crust; this is not a prediction of the real surface.');
  } else if (klass === 'earth' || klass === 'water') {
    liquid = 'water';
    waterState = 'liquid';
    // Annual-mean thresholds: perennial land ice below ~263 K; sea ice where
    // the annual-mean surface stays below ~268 K (sea water freezes at 271 K,
    // but a seasonal ice edge sits at colder annual means).
    if (t !== null) { landIceK = 263; seaIceK = 268; tundraK = 273.15; }
    if (klass === 'earth') {
      oceanFraction = 0.55 + seeded(seed, 11) * 0.25;
      notes.illustrative.push('Continents, ' + Math.round(oceanFraction * 100) + '% ocean, biomes and mountains are illustrative (not recorded).');
    } else {
      oceanFraction = 1;
      if (volcanic) {
        islandFraction = 0.015 + seeded(seed, 12) * 0.02;
        notes.derived.push('Small volcanic island chains drawn because ' + v.substance + ' magma is recorded; no continents. Their placement is illustrative.');
      } else notes.illustrative.push('Global ocean; no landmass is drawn without recorded silicate magma.');
    }
    if (t !== null) {
      const sea = coldLatitudeDeg(t, contrastK, 268), land = coldLatitudeDeg(t, contrastK, 263);
      notes.derived.push(sea === 0 ? 'Recorded mean temperature is below sea-water freezing everywhere in the zonal model: ice-covered ocean.'
        : 'Ice placed by a zonal temperature model around the recorded mean (equator–pole contrast ' + Math.round(contrastK) + ' K): sea ice poleward of ' +
          (sea === null ? '—' : Math.round(sea) + '°') + (klass === 'earth' ? ', land ice poleward of ' + (land === null ? '—' : Math.round(land) + '°') : '') + '.');
    }
  } else {
    const possible = liquidAmmoniaPossible(t, c.pressurePa);
    const warmest = t === null ? null : zonalTemperatureK(t, contrastK, 0);
    ammoniaState = t === null ? 'unknown' : warmest! < AMMONIA_TRIPLE_K ? 'frozen'
      : possible === null ? 'unknown' : possible ? 'liquid' : 'dry';
    if (ammoniaState === 'liquid') {
      liquid = 'ammonia';
      oceanFraction = 0.12 + seeded(seed, 13) * 0.3;
      notes.derived.push('Liquid ammonia is stable at the recorded ' + fmtK(t!) + ' and ' + fmtAtm(c.pressurePa!) + ' (Clausius–Clapeyron): illustrative seas in basins.');
    } else {
      basinFraction = 0.2 + seeded(seed, 14) * 0.2;
      notes.derived.push(ammoniaState === 'frozen'
        ? 'Even the warmest zonal temperature (' + fmtK(warmest!) + ') is below ammonia\'s 195.4 K triple point: basins drawn as frozen ammonia plains.'
        : ammoniaState === 'dry' ? 'Recorded temperature/pressure do not allow liquid ammonia (it would boil): dry evaporite basins instead of seas.'
        : 'Temperature or pressure not recorded: ammonia phase UNKNOWN; basins drawn as neutral sediment floors (no liquid, no evaporite claimed).');
    }
    if (t !== null) {
      landIceK = AMMONIA_TRIPLE_K;
      const frost = coldLatitudeDeg(t, contrastK, AMMONIA_TRIPLE_K);
      notes.derived.push('Ammonia frost poleward of ' + (frost === null ? '— (none)' : Math.round(frost) + '°') + ' from the zonal model (freezing 195.4 K).');
    }
    notes.illustrative.push('Surface palette is authored umber/ochre; scanned mud/clay supply texture only, not ammonia colour.');
  }
  if (volcanic && klass === 'earth') notes.derived.push('Volcanic rock appears on mountains because ' + v.substance + ' magma is recorded (illustrative placement).');
  if (!library) notes.illustrative.push('Quixel detail library not installed: original procedural detail only.');
  const geography: Geography = {
    liquid, waterState, ammoniaState, oceanFraction, basinFraction, islandFraction, meanK: t, contrastK,
    landIceK, seaIceK, tundraK, relief, aridity: (seeded(seed, 15) - 0.5) * 0.3,
    volcanic, cryovolcanic, hueShift: (seeded(seed, 16) - 0.5) * 14
  };
  const zones: Partial<Record<Zone, string[]>> = {};
  if (library) COMPOSE_ZONES[klass].forEach((zone, index) => {
    if (zone === 'volcanic' && !volcanic) return;
    const ids = pickZoneMaterials(zone, c, seed, 100 + index * 7);
    if (ids.length) zones[zone] = ids;
  });
  return { geography, zones, clouds: cloudModel(klass, c, seed, notes) };
}

/** Recorded-condition overlays on an approved composite; [] keeps it unchanged. */
function legacyOverlays(c: TerrestrialConditions, seed: number, gseed: number, notes: TerrestrialNotes): Overlay[] {
  const overlays: Overlay[] = [];
  const pick = (zone: Zone, salt: number) => pickZoneMaterials(zone, c, seed, salt);
  const t = c.temperatureK;
  // Cold-trap frost on non-ice classes: water/CO2 frost is stable at high
  // latitudes when the recorded MEAN surface temperature is low.
  if (t !== null && t <= 160 && ['rocky', 'hmc', 'metalRich'].includes(c.planetClass)) {
    const latitudeDeg = Math.max(25, 90 - (160 - t) * 0.5);
    const materials = pick('frost', 300);
    if (materials.length) {
      overlays.push({ kind: 'frost', materials, coverage: 0, latitudeDeg, color: [0.8, 0.82, 0.84], baseTint: 0.25 });
      notes.derived.push('Polar frost poleward of ' + Math.round(latitudeDeg) + '° because the recorded ' + fmtK(t) + ' allows cold-trapped ices.');
    }
  }
  // Wind/fluid-transported fines settle in lowlands only with a recorded atmosphere.
  if (hasRecordedAtmosphere(c)) {
    const evaporite = c.atmosphere === 'water' || c.atmosphere === 'ammonia';
    const materials = pick(evaporite ? 'evaporite' : 'sediment', 310);
    if (materials.length) {
      const icy = c.planetClass === 'icy' || c.planetClass === 'rockyIce';
      overlays.push({ kind: 'sediment', materials, coverage: 0.14 + seeded(seed, 311) * 0.1, latitudeDeg: null,
        // Icy worlds with N2/CH4 atmospheres: dark organic-rich (tholin-like) fines.
        color: icy ? [0.42, 0.33, 0.25] : evaporite ? [0.80, 0.76, 0.68] : [0.62, 0.50, 0.38], baseTint: icy ? 0.35 : 0.55 });
      notes.derived.push((evaporite ? 'Evaporite' : 'Sediment') + ' basins because an atmosphere (' + c.atmosphere + ') is recorded.');
    }
  }
  const oxidised = oxidisedCrustOverlay(c, seed, gseed, notes);
  if (oxidised) overlays.push(oxidised);
  overlays.push(...volcanismOverlays(c, seed, gseed, notes));
  return overlays;
}

/**
 * Restrained authored deposit colours (sRGB) for frozen volatiles. All of
 * these ices are white to pale grey; no impurity colour (sulphur yellow,
 * tholin red) is inferred from the volcanism string.
 */
const VOLATILE_DEPOSIT_COLOR: Readonly<Record<Volatile, Rgb>> = {
  water: [0.90, 0.93, 0.95], ammonia: [0.88, 0.90, 0.91], methane: [0.86, 0.86, 0.84],
  nitrogen: [0.89, 0.90, 0.91], carbonDioxide: [0.87, 0.88, 0.89], sulphurDioxide: [0.85, 0.85, 0.81]
};
const pct = (x: number) => Math.round(x * 100) + '%';
const round4 = (x: number) => Math.round(x * 1e4) / 1e4;
const PLACEMENT = ' Positions, outlines and extents are illustrative; the journal records no vent locations, flow outlines, eruption rates or current activity.';
const INTENSITY_COUNTS = '(recorded intensity: minor 1–2, unspecified 2–3, major 3–5 provinces)';

/** Sulphur evidence: only a RECORDED sulphur dioxide atmosphere or SO2 magma (never geysers or Materials[]). */
const sulphurEvidence = (c: TerrestrialConditions) =>
  c.atmosphere === 'sulphurDioxide' || (c.volcanism.status === 'present' && c.volcanism.substance === 'sulphurDioxide');

/** Oxidising atmospheres for iron-bearing rock (model choice, documented). */
const OXIDANTS: ReadonlySet<string> = new Set(['oxygen', 'water', 'carbonDioxide']);
/** Above this recorded mean the oxidised-crust layer is not drawn (hot basaltic surfaces; model choice). */
export const OXIDISED_CRUST_MAX_K = 500;

/**
 * Stage 3 oxidised (rust-coloured) crust on rocky, HMC and Metal-Rich worlds
 * with a RECORDED oxidising atmosphere (O2, H2O or CO2; the Mars analogue) and
 * a recorded mean below 500 K. Authored palette (Desert Outback structure);
 * regional placement and extent illustrative, slightly larger for higher
 * recorded metal fractions.
 */
function oxidisedCrustOverlay(c: TerrestrialConditions, seed: number, gseed: number, notes: TerrestrialNotes): Overlay | null {
  if (!['rocky', 'hmc', 'metalRich'].includes(c.planetClass) || c.atmosphere === null || !OXIDANTS.has(c.atmosphere)) return null;
  if (c.temperatureK === null || c.temperatureK >= OXIDISED_CRUST_MAX_K) return null;
  const materials = pickZoneMaterials('oxidised', c, seed, 390);
  if (!materials.length) return null;
  const metal = compositionVariation(c.planetClass, c.composition)?.score ?? 0;
  const coverage = round4(0.1 + featureRandom(gseed, 'oxidised')() * 0.08 + 0.04 * Math.max(0, metal));
  notes.derived.push('Oxidised (rust-coloured) crust because an oxidising atmosphere (' + c.atmosphere + ') is recorded over rock below ' +
    OXIDISED_CRUST_MAX_K + ' K.');
  notes.illustrative.push('Rust palette is authored; regional placement and ' + pct(coverage) + ' extent are illustrative (surface mineralogy is not recorded).');
  return { kind: 'oxidised', materials, coverage, latitudeDeg: null, color: [0.55, 0.31, 0.19], color2: [0.66, 0.45, 0.27], baseTint: 0.3,
    pattern: { type: 'regional', frequency: 1.4 }, antiTile: true, contrast: 0.6 };
}

/**
 * Stage 3 magmatic geology for RECORDED rocky/silicate/metallic MAGMA:
 * illustrative provinces (count from the recorded intensity) of embayed,
 * low-lying mafic plains carrying older, partly mantled flow lobes, young
 * fissure-fed flow fields of overlapping lobes (lavaFlowLobes: one drawn
 * downslope direction per province, raised lobate fronts, age shading), and
 * a darker, smoother tephra mantle near the vents for rocky/silicate magma
 * (metallic magma: darker, smoother, broader flows, no tephra). Class
 * palettes keep Rocky, HMC and Metal-Rich distinct. Sulphur-bearing altered
 * ground only with recorded sulphur evidence. Solidified rock only.
 */
function magmaticGeology(c: TerrestrialConditions, v: RecordedVolcanism, seed: number, gseed: number, notes: TerrestrialNotes): Overlay[] {
  const pick = (zone: Zone, salt: number) => pickZoneMaterials(zone, c, seed, salt);
  const count = provinceCount(v.intensity!, gseed, 'magma');
  const caps = provinces(gseed, 'magma', count, 18, 30);
  const metallic = v.substance === 'metallic';
  const palette = MAGMA_PALETTE[metallic ? 'metallic' : c.planetClass === 'hmc' ? 'hmc' : 'rocky'];
  const scaled = (factor: number) => provinceArea(caps.map(p => ({ ...p, radius: Math.min(Math.PI / 2, p.radius * factor) })));
  const layers: Overlay[] = [];
  const mafic = pick('mafic', 350);
  if (mafic.length) layers.push({ kind: 'mafic', materials: mafic, coverage: round4(scaled(MAFIC_EXTENT)), latitudeDeg: null,
    color: palette.mafic, baseTint: 0.3, pattern: { type: 'maficPlains', provinces: caps, extent: MAFIC_EXTENT }, relief: -0.25, contrast: 0.55 });
  if (!metallic) {
    const tephra = pick('tephra', 360);
    if (tephra.length) layers.push({ kind: 'tephra', materials: tephra, coverage: round4(scaled(TEPHRA_EXTENT)), latitudeDeg: null,
      color: palette.tephra, baseTint: 0.3, pattern: { type: 'mantle', provinces: caps, extent: TEPHRA_EXTENT }, contrast: 0.2, roughness: 0.88 });
  }
  const flows = pick('lavaFlow', 370);
  if (flows.length) layers.push({ kind: 'lavaFlow', materials: flows, coverage: round4(scaled(0.85) * 0.6), latitudeDeg: null,
    color: palette.flow, baseTint: 0.3, pattern: { type: 'lavaFlows', seed: gseed, provinces: caps, metallic },
    relief: 1, antiTile: true, contrast: 0.9, ...(metallic ? { roughness: 0.85 } : {}) });
  notes.derived.push('Solidified lava flows on mafic plains' + (metallic ? '' : ' with a fine tephra mantle') + ' because ' + v.substance +
    ' magma is recorded (cooled rock, not an active eruption)' + (metallic ? '; metallic flows are drawn darker and smoother' : '') + '.');
  notes.illustrative.push(count + ' volcanic province' + (count === 1 ? '' : 's') + ' ' + INTENSITY_COUNTS +
    '; flow directions, lobes and vent positions are drawn, because the journal records no topography.' + PLACEMENT);
  layers.push(...alteredGround(c, caps, seed, notes));
  return layers;
}

/** Mafic plains and tephra mantle extents, in province radii (illustrative). */
const MAFIC_EXTENT = 1.7, TEPHRA_EXTENT = 1.3;
/**
 * Authored sRGB palettes for solidified magmatic terrain: basaltic grey for
 * Rocky, iron-rich brown-black for HMC, near-black grey for metallic flows.
 * Restrained so the approved composite still shows through (model choice).
 */
const MAGMA_PALETTE = {
  rocky: { mafic: [0.215, 0.205, 0.195], tephra: [0.19, 0.18, 0.172], flow: [0.19, 0.18, 0.171] },
  hmc: { mafic: [0.215, 0.176, 0.148], tephra: [0.19, 0.158, 0.135], flow: [0.182, 0.152, 0.132] },
  metallic: { mafic: [0.17, 0.17, 0.175], tephra: [0.16, 0.16, 0.16], flow: [0.135, 0.135, 0.141] }
} as const satisfies Record<string, Record<'mafic' | 'tephra' | 'flow', readonly [number, number, number]>>;

/** Sparse sulphur-bearing altered ground near vents, ONLY with recorded sulphur evidence. */
function alteredGround(c: TerrestrialConditions, caps: readonly Province[], seed: number, notes: TerrestrialNotes): Overlay[] {
  if (!sulphurEvidence(c)) return [];
  const materials = pickZoneMaterials('altered', c, seed, 380);
  if (!materials.length) return [];
  const vents = caps.map(p => ({ ...p, radius: round4(p.radius * 0.5) }));
  notes.derived.push('Sparse sulphur-bearing altered ground near vents because sulphur dioxide is recorded (' +
    (c.atmosphere === 'sulphurDioxide' ? 'atmosphere' : 'magma') + ').');
  return [{ kind: 'altered', materials, coverage: round4(provinceArea(vents) * 0.35), latitudeDeg: null, color: [0.70, 0.62, 0.30],
    color2: [0.56, 0.53, 0.42], baseTint: 0.4, pattern: { type: 'ventField', provinces: vents }, antiTile: true, contrast: 0.7 }];
}

/** Ice-crust tectonics are drawn only where water ice can be the solid crust (model choice). */
export const ICE_TECTONICS_MAX_K = 273.16;

/**
 * Stage 3 ice-crust geology on Icy / Rocky-Ice worlds with RECORDED volatile
 * volcanism and a recorded mean below water's triple point: one irregular
 * lineament network per body (iceLineaments), read as a raised 'ridge' and an
 * incised 'trough' layer. Cryomagma: branching single/double ridges, cycloidal
 * chains and troughs, partly buried by smooth resurfaced plains (Frozen Lake
 * structure). Geysers: a few long fissures with raised flanks cutting older
 * ridges. Deposits stay phase-gated separately (Stage 1).
 */
function iceTectonics(c: TerrestrialConditions, v: RecordedVolcanism, seed: number, gseed: number, notes: TerrestrialNotes): Overlay[] {
  const magma = v.mechanism === 'magma';
  const count = provinceCount(v.intensity!, gseed, 'ice');
  const layers: Overlay[] = [];
  const plains = magma ? provinces(gseed, 'smoothIce', count, 10, 20) : [];
  if (magma) {
    const materials = pickZoneMaterials('smoothIce', c, seed, 400);
    if (materials.length) layers.push({ kind: 'smoothIce', materials, coverage: round4(provinceArea(plains)), latitudeDeg: null,
      color: [0.80, 0.83, 0.86], baseTint: 0.45, pattern: { type: 'smoothPlains', provinces: plains }, relief: -0.35, contrast: 0.25 });
  }
  const regions = provinces(gseed, 'tectonicRegions', magma ? count : Math.min(2, count), 22, 42);
  const network = { type: 'lineaments', seed: gseed, style: magma ? 'cryomagma' : 'geysers', regions, plains } as const;
  const area = round4(provinceArea(regions));
  layers.push({ kind: 'fracture', materials: [], coverage: area, latitudeDeg: null, color: [0.30, 0.33, 0.38], baseTint: 0.22,
    pattern: { ...network, channel: 'trough' } });
  layers.push({ kind: 'ridge', materials: [], coverage: area, latitudeDeg: null, color: [0.93, 0.95, 0.97], baseTint: 0.5,
    pattern: { ...network, channel: 'ridge' }, relief: 0.6 });
  notes.derived.push((magma ? 'Branching ice ridges, troughs and cycloidal ridge chains, partly buried by smooth resurfaced plains,'
    : 'Long fissures with raised flanks cutting older ridges, with troughs,') +
    ' because ' + VOLCANISM_SUBSTANCE_LABEL[v.substance!] + ' ' + v.mechanism + ' is recorded on an ice-rich body below ' + Math.round(ICE_TECTONICS_MAX_K) + ' K.');
  notes.illustrative.push('Tectonic regions, orientations and the lineament network ' + (magma ? INTENSITY_COUNTS : '(1–2 active regions from the recorded intensity)') +
    ' are illustrative; Elite records no tectonic map.');
  return layers;
}

/**
 * The recorded-volcanism layers for an approved composite. Stage 1 rules
 * stand: geysers are never magma or ash, sulphur is never inferred without
 * recorded sulphur evidence, nothing is an active eruption, and volatile
 * deposits stay phase-gated.
 */
function volcanismOverlays(c: TerrestrialConditions, seed: number, gseed: number, notes: TerrestrialNotes): Overlay[] {
  const v = c.volcanism;
  if (v.status !== 'none') notes.recorded.push(describeRecordedVolcanism(v));
  if (v.status !== 'present') return [];
  const extent = INTENSITY_EXTENT[v.intensity!];
  const draw = seeded(seed, 322);
  const scaled = v.intensity === 'unspecified' ? '' : ' (recorded intensity ' + v.intensity + ': ×' + extent + ')';
  const placement = ' and placement are illustrative; the journal records no vent locations, eruption rates or current activity.';
  const pick = (zone: Zone, salt: number) => pickZoneMaterials(zone, c, seed, salt);
  if (v.family === 'silicateMagma') return magmaticGeology(c, v, seed, gseed, notes);
  if (v.family === 'silicateVapour') {
    const materials = pick('vent', 330);
    if (!materials.length) return [];
    const count = provinceCount(v.intensity!, gseed, 'vents');
    const fields = provinces(gseed, 'vents', count, 8, 14);
    notes.derived.push('Silicate vapour geysers are vapour venting, not lava: no lava plains, flows, ash or sulphur are drawn.');
    notes.illustrative.push('Small pale vent-associated mineral deposits (composition unspecified; no active plume) clustered in ' + count +
      ' vent field' + (count === 1 ? '' : 's') + ' ' + INTENSITY_COUNTS + '.' + PLACEMENT);
    return [{ kind: 'vent', materials, coverage: round4(provinceArea(fields) * 0.4), latitudeDeg: null, color: [0.66, 0.64, 0.60], baseTint: 0.55,
      pattern: { type: 'ventField', provinces: fields } }];
  }
  if (v.family === 'noDeposit') {
    notes.derived.push('Helium has no solid phase at planetary surface pressures: recorded helium geysers leave no deposit.');
    return [];
  }
  // Volatile (cryo)volcanism: frozen deposits only where they can persist.
  const volatile = v.substance as Volatile;
  const atmosphere = c.atmosphere;
  const coldestK = c.temperatureK !== null && atmosphere !== null && atmosphere !== 'none'
    ? c.temperatureK - equatorPoleContrastK(c.pressurePa) : null;
  const stability = volatileDepositStability(volatile, { temperatureK: c.temperatureK, pressurePa: c.pressurePa, atmosphere, coldestK });
  const what = VOLCANISM_SUBSTANCE_LABEL[volatile] + ' ' + v.mechanism;
  notes.derived.push('Recorded ' + what + ': ' + stability.reason + '.');
  const iceCrust = (c.planetClass === 'icy' || c.planetClass === 'rockyIce') && c.temperatureK !== null && c.temperatureK < ICE_TECTONICS_MAX_K;
  const layers: Overlay[] = iceCrust ? iceTectonics(c, v, seed, gseed, notes) : [];
  if (volatile === 'sulphurDioxide') {
    const count = provinceCount(v.intensity!, gseed, 'so2');
    layers.push(...alteredGround(c, provinces(gseed, 'so2', count, 6, 12), seed, notes));
  }
  if (stability.state === 'stable' || stability.state === 'uncertain') {
    const materials = pick('snow', 320);
    if (materials.length) {
      const uncertain = stability.state === 'uncertain';
      const coverage = (0.08 + draw * 0.08) * extent * (uncertain ? 0.5 : 1);
      notes.illustrative.push((uncertain ? 'Sparse, muted ' : 'Bright ') + VOLATILES[volatile].label + ' deposits' +
        (uncertain ? ' (persistence uncertain)' : '') + '. Extent ' + pct(coverage) + scaled + placement);
      layers.push({ kind: 'cryovolcanic', materials, coverage, latitudeDeg: null, color: VOLATILE_DEPOSIT_COLOR[volatile],
        baseTint: uncertain ? 0.5 : 0.15, stability: stability.state });
    }
    return layers;
  }
  if (stability.state === 'unknown') {
    notes.derived.push('No frozen deposit drawn: its persistence cannot be assessed without a recorded temperature.');
    return layers;
  }
  // Unstable: no fresh frost. Volatile magma still resurfaces the ground.
  if (v.mechanism !== 'magma') {
    notes.derived.push('No condensate deposit drawn: ' + VOLATILES[volatile].label + ' cannot persist here.');
    return layers;
  }
  if (iceCrust) {
    notes.illustrative.push('No fresh frost: recorded ' + what + ' shown as smooth resurfaced ice and crust tectonics only.');
    return layers;
  }
  const materials = pick('resurfaced', 340);
  if (!materials.length) return layers;
  const coverage = (0.08 + draw * 0.08) * extent;
  notes.illustrative.push('No fresh frost: recorded ' + what + ' shown only as smoothed resurfaced terrain. Extent ' + pct(coverage) + scaled + placement);
  layers.push({ kind: 'resurfacing', materials, coverage, latitudeDeg: null, color: [0.5, 0.5, 0.5], baseTint: 0.85, stability: 'unstable' });
  return layers;
}

/** Composite selection (unchanged from the approved preview: exact seed modulo). */
export function compositeFor(klass: TerrestrialClass, seed: number): string | null {
  const list = (TERRESTRIAL_COMPOSITES as Record<string, readonly string[]>)[klass];
  return list ? list[seed % list.length] : null;
}

/**
 * Build the recipe for one body, or null when it is not a terrestrial planet
 * with a valid exact identity. `library` = the hash-verified detail library is
 * installed locally.
 */
/**
 * v0.5.6 View Settings (display-only render features, `renderFeatures.ts`):
 * `craters: false` leaves the Stage 4 crater regime out (no crater raster in
 * the bake; the key changes accordingly), `clouds: false` leaves the cloud
 * deck out of a composed recipe (no cloud map is baked; the surface is
 * byte-identical because clouds are drawn after it). Neither changes the
 * identity seed, any other recipe draw or any recorded/derived fact.
 */
export interface TerrestrialRecipeOptions { readonly craters?: boolean; readonly clouds?: boolean }

export function terrestrialRecipe(body: BodyRecord, systemAddress: string, library: boolean,
  options: TerrestrialRecipeOptions = {}): TerrestrialRecipe | null {
  if (body.kind !== 'Planet' || !/^\d+$/.test(systemAddress) || !Number.isSafeInteger(body.id) || body.id < 0) return null;
  const conditions = terrestrialConditions(body.scan);
  if (!conditions) return null;
  const seed = appearanceSeed(systemAddress, body.id);
  const notes: TerrestrialNotes = { recorded: [], derived: [], illustrative: [] };
  const klass = conditions.planetClass;
  const conditionKey = JSON.stringify(conditions);
  if (klass === 'earth' || klass === 'water' || klass === 'ammonia') {
    const composed = composeRecipe(klass, conditions, seed, library, notes);
    const parts = options.clouds === false ? { ...composed, clouds: null } : composed;
    if (options.clouds === false && composed.clouds) notes.illustrative.push('Cloud deck not drawn (Atmospheres & clouds switched off in View Settings).');
    // Stage 4: no impact craters on composed worlds (derived, documented model choice).
    notes.derived.push('No impact craters drawn: ' + (klass === 'earth'
      ? 'recorded liquid water, an active atmosphere and weathering erase impact structures (Earth retains only a few, invisible at planetary scale).'
      : klass === 'water' ? 'the recorded global ocean holds no craters.'
      : 'the recorded ammonia surface and thick atmosphere erase or screen impact structures.'));
    return {
      version: TERRESTRIAL_ART_VERSION, mode: 'compose', planetClass: klass, seed,
      // Cloud policy participates in the cache key without changing the
      // identity seed, library choice or surface geography.
      key: [TERRESTRIAL_ART_VERSION, 'compose', systemAddress, body.id, library ? 'lib' : 'proc', conditionKey, JSON.stringify(parts.clouds), ...(parts.clouds ? [TERRESTRIAL_CLOUD_VERSION] : [])].join(':'),
      surfaceKey: [TERRESTRIAL_ART_VERSION, 'compose', systemAddress, body.id, library ? 'lib' : 'proc', conditionKey].join(':'),
      conditions, library, composite: null, overlays: [], ...parts, composition: null, craters: null, notes
    };
  }
  const composite = compositeFor(klass, seed);
  const overlays = library ? legacyOverlays(conditions, seed, geologySeed(systemAddress, body.id), notes) : [];
  if (!overlays.length) notes.illustrative.push('Owner-approved 2K composite unchanged (no recorded condition calls for a library overlay).');
  const composition = compositionVariation(klass, conditions.composition);
  if (composition) {
    notes.recorded.push('Composition ' + composition.fraction + ' fraction ' + (composition.value * 100).toFixed(1) + '% (class reference median ' +
      (composition.median * 100).toFixed(1) + '%).');
    notes.derived.push('Bounded composition variation: albedo ×' + composition.albedo.toFixed(3) + ', roughness ×' + composition.roughness.toFixed(3) +
      ' from the recorded ' + composition.fraction + ' fraction within its class (Option A; Materials[] not used).');
  }
  // Stage 4: impact craters beneath the Stage 1-3 layers (library art only),
  // buried inside the body's own resurfaced provinces.
  let craters: CraterRegime | null = null;
  if (library && options.craters !== false) {
    const burial: CraterRegime['burial'] = { provinces: [], extent: 1, plains: [], regions: [] };
    for (const o of overlays) {
      const p = o.pattern;
      if (p?.type === 'maficPlains') { burial.provinces = p.provinces; burial.extent = p.extent; }
      else if (p?.type === 'smoothPlains') burial.plains = p.provinces;
      else if (p?.type === 'lineaments' && p.channel === 'ridge') burial.regions = p.regions;
    }
    const radiusM = typeof body.scan.Radius === 'number' && Number.isFinite(body.scan.Radius) ? body.scan.Radius : null;
    const massEM = typeof body.scan.MassEM === 'number' && Number.isFinite(body.scan.MassEM) ? body.scan.MassEM : null;
    craters = craterRegime(conditions, { radiusM, massEM }, geologySeed(systemAddress, body.id), burial, notes);
    if (craters) {
      // Rubble of the crust's own kind: frost debris / gravel on ice, rock / gravel on silicate and metal worlds.
      const wanted = craters.icy ? ['frostDebris', 'gravel'] : ['rock', 'gravel'];
      const picked = pickZoneMaterials('ejecta', conditions, seed, 410).filter(id => wanted.includes(TERRESTRIAL_MATERIALS.find(m => m.id === id)?.substance ?? ''));
      craters.materials = picked;
    }
  } else if (library) notes.illustrative.push('Impact craters switched off in View Settings (not generated).');
  // Overlay placement varies over three variants per composite, so bodies
  // share bakes the way the approved composites are shared.
  const variant = (seed >>> 8) % 3;
  return {
    version: TERRESTRIAL_ART_VERSION, mode: 'overlay', planetClass: klass, seed,
    key: [TERRESTRIAL_ART_VERSION, 'overlay', composite, variant, JSON.stringify(overlays)].join(':') + (craters ? ':' + JSON.stringify(craters) : ''),
    conditions, library, composite, geography: null, overlays, zones: {}, clouds: null, composition, craters, notes
  };
}

/** Distinct library materials a recipe uses (to load only those tiles). */
export function recipeMaterialIds(recipe: TerrestrialRecipe): string[] {
  const ids = new Set<string>();
  for (const list of Object.values(recipe.zones)) list?.forEach(id => ids.add(id));
  for (const overlay of recipe.overlays) overlay.materials.forEach(id => ids.add(id));
  recipe.craters?.materials.forEach(id => ids.add(id));
  return TERRESTRIAL_MATERIALS.map(m => m.id).filter(id => ids.has(id));
}

const OVERLAY_LABEL: Readonly<Record<OverlayKind, string>> = {
  frost: 'frost', sediment: 'sediment', volcanicRock: 'volcanic rock', vent: 'vent deposit',
  cryovolcanic: 'cryovolcanic deposit', resurfacing: 'resurfacing', lavaFlow: 'lava flows', mafic: 'mafic plains',
  tephra: 'tephra', altered: 'sulphur alteration', oxidised: 'oxidised crust', fracture: 'ice fractures', ridge: 'ridges',
  smoothIce: 'smooth ice'
};

/** One-line honest disclosure for the inspector. */
export function terrestrialSummary(recipe: TerrestrialRecipe): string {
  if (recipe.mode === 'overlay') {
    const c = recipe.craters;
    // Stage 4: crater scale follows the recorded radius and the gravity source actually used.
    const craters = c ? ' + illustrative impact craters (scale from recorded radius, '
      + (c.gravitySource === 'recorded' ? 'recorded gravity)' : c.gravitySource === 'class reference (assumed)'
        ? 'class gravity assumed)' : 'gravity derived from MassEM)') : '';
    if (!recipe.overlays.length && !c) return 'Approved 2K art (no overlay: no qualifying recorded condition)';
    return 'Approved 2K art' + (recipe.overlays.length
      ? ' + recorded-condition ' + recipe.overlays.map(o => OVERLAY_LABEL[o.kind]).join(' / ') + ' overlay (illustrative placement)' : '') + craters;
  }
  const g = recipe.geography!;
  const parts = ['Illustrative geography'];
  if (g.waterState === 'crust') parts.push('NO stable liquid (contradictory record) — frozen crust');
  else if (g.meanK !== null) parts.push('ice from recorded ' + Math.round(g.meanK) + ' K');
  if (g.ammoniaState) parts.push(({ liquid: 'NH₃ seas (phase from recorded T/P)', dry: 'dry NH₃ basins (would boil)',
    frozen: 'frozen NH₃ plains', unknown: 'NH₃ phase unknown (P or T not recorded)' })[g.ammoniaState]);
  parts.push(recipe.library ? 'Quixel detail library' : 'procedural detail');
  return parts.join(' · ');
}

/** Issue #149 explicit DEV experiment: unrecognized values use zero bytes. */
export function decodedBaseBudget(value: unknown): number {
  return (value === '24' ? 24 : value === '48' ? 48 : 0) * 1024 * 1024;
}

/** Windows WebView2 ANGLE reports the adapter PCI device ID in its D3D
 * renderer description. Match that ID and vendor to DXGI, never infer
 * VRAM from a marketing name or count shared memory. Unrecognized,
 * software or ambiguous renderer descriptions fail closed.
 */
export function dedicatedRendererBytes(hardware: HardwareCapacity | null, renderer: string | null): number | null {
  if (!hardware || !Array.isArray(hardware.adapters) || hardware.adapters.length > 64 || typeof renderer !== 'string') return null;
  if (hardware.adapters.some(a => !a || !Number.isSafeInteger(a.vendorId) || !Number.isSafeInteger(a.deviceId) ||
    !Number.isSafeInteger(a.dedicatedVideoBytes) || a.dedicatedVideoBytes < 0)) return null;
  const angle = /^ANGLE \(([^,]+), .+?\(0x([0-9a-f]{4,8})\) Direct3D(?:11|12)\b/i.exec(renderer);
  if (!angle) return null;
  const vendor = angle[1].trim().toLowerCase();
  const vendorId = vendor === 'nvidia' ? 0x10de : vendor === 'amd' || vendor === 'ati' ? 0x1002 : vendor === 'intel' ? 0x8086 : null;
  if (vendorId === null) return null;
  const deviceId = Number.parseInt(angle[2], 16);
  const matches = hardware.adapters.filter(a => a.vendorId === vendorId && a.deviceId === deviceId);
  if (!matches.length) return null;
  // Identical PCI IDs can have different capacities. Only enable if every
  // possible match qualifies, using the lowest reported dedicated capacity.
  return Math.min(...matches.map(a => a.dedicatedVideoBytes));
}
export function productionDecodedBaseBudget(hardware: HardwareCapacity | null, renderers: readonly (string | null)[]): number {
  const ram = hardware?.installedRamBytes;
  return Number.isSafeInteger(ram) && ram! >= 32 * 2 ** 30 && renderers.length > 0 &&
    renderers.every(renderer => (dedicatedRendererBytes(hardware, renderer) ?? 0) >= 8 * 2 ** 30)
    ? 48 * 2 ** 20 : 0;
}
