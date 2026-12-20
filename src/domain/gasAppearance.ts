import type { Appearance } from './appearance.ts';
import type { BodyRecord } from './types.ts';
import { fnv1a32, mulberry32 } from './seededRandom.ts';
import { GAS_CLASS_PHYSICS, gasGiantModel } from './gasGiantPhysics.ts';
import type { GasClassKey, GasColumnOptics, GasGiantModel } from './gasGiantPhysics.ts';
import { fitOpticsToAlbedo } from './gasColumnShading.ts';
import { withGasLimbGeometry } from './gasLimbHaze.ts';
import { coldTrappedAbsorbers, gasDeckModel } from './gasAtmosphereLayers.ts';
import type { GasDeckModel } from './gasAtmosphereLayers.ts';
import { gggEvidence } from './gasGiantEvidence.ts';
import type { GggEvidence } from './gasGiantEvidence.ts';
import type { GasCatalogueMatch, GasObservation } from './types.ts';
import { gasStyle, gasStyleKey } from './gasStyle.ts';
import type { GasStyleSpec } from './gasStyle.ts';

/**
 * Original atmospheric studies, independent of Quixel and reference image pixels.
 *
 * gas-families-4 (pre-M6 refinement): each giant gets its OWN map. The
 * twelve authored families keep their circulation styles, and recorded
 * journal data now sets each body's band scale, vortex size, polar onset,
 * storm activity and colour tone (`gasGiantPhysics.ts`); a per-body seed
 * (exact decimal SystemAddress + BodyID + this version) sets storm layout,
 * band contrast and the illustrative life-class bloom. The neutral spec
 * (`legacyGasSpec`) reproduces the gas-families-3 maps bit for bit for the
 * unchanged families, so the approved art is the centre of the new space.
 */
/** gas-layers-3: per-body style (EDGGG band colour
 * groups, class appearance regions, hidden structure variables) and the
 * morphology-specific GGG emission correction. gas-layers-2 (Package B) maps
 * remain reproducible for specs whose layers carry no `style`. */
export const GAS_ART_VERSION = 'gas-layers-4';
/** Package B layered namespace (layers without a style), kept for A/B. */
export const GAS_LAYERS2_ART_VERSION = 'gas-layers-2';
/** Art version of specs WITHOUT `layers` (the approved gas-families-4 maps,
 * kept bit for bit; texture and persistent keys stay in that namespace). */
export const GAS_LEGACY_ART_VERSION = 'gas-families-4';
/** Texture/persistent namespace of one spec: layered specs never share keys
 * with gas-families-4 payloads. */
export const gasSpecArtVersion = (spec: Pick<GasBakeSpec, 'layers'>) =>
  spec.layers ? (spec.layers.style ? GAS_ART_VERSION : GAS_LAYERS2_ART_VERSION) : GAS_LEGACY_ART_VERSION;
export type { GasStudy } from './gasCatalog.ts';
import { GAS_PROFILES, GAS_CLASS_STUDIES, GAS_REFERENCE_STUDIES } from './gasCatalog.ts';
import type { GasStudy } from './gasCatalog.ts';

/** Everything one 2K bake depends on (the bake cache key). */
export interface GasBakeSpec {
  study: GasStudy;
  /** Lattice-noise seed (uint32 for bodies; legacy formula for neutral specs). */
  noiseSeed: number;
  /** Number of elliptical vortices. */
  storms: number;
  /** Multipliers on the family's jet count, filament frequency and vortex size. */
  jets: number;
  filaments: number;
  stormSize: number;
  /** Polar-turbulence onset latitude (degrees); null = no polar region (legacy). */
  polarOnsetDeg: number | null;
  /** Band contrast about mid value (1 = authored). */
  contrast: number;
  /** Colour tone: saturation and lightness multipliers (1 = authored). */
  saturation: number;
  lightness: number;
  /** Illustrative life-class bloom strength (0 = none) and colour. */
  bloom: number;
  bloomColor: readonly [number, number, number] | null;
  /** Multilayer composition (null/absent = gas-families-4 map). */
  layers?: GasLayerSpec | null;
  /** 'flow' = polar weather from ONE continuous flow field (ultracool
   * atmospheres only): the zonal pattern is evaluated through a sum of smooth vortex warps (a central
   * polar vortex, a ring of circumpolar cyclones and a few eddies, each a rotation whose angle falls
   * off as a Gaussian), and the bands narrow toward the pole. Absent = the approved gas-giant polar
   * hood, unchanged. (The fifth pass's 'vortices' style is retired: its sign-switched cores drew
   * hard-edged patches.) */
  polarStyle?: 'flow';
}

/**
 * Seven logical Elite-style appearance layers and
 * the scientific deck model's visible consequences, composed in LINEAR light
 * into ONE bounded RGBA map. Alpha packs an illustrative emission mask
 * (alpha = 255 - 255 * emission; 255 = no emission, so every legacy map is
 * non-emissive). sRGB colours are 0-255 codes; all numbers are quantised so
 * keys are stable. See docs/development/issue-102-multilayer-gas-giants.md.
 */
export interface GasLayerSpec {
  /** uint32 noise seed for the new structures (drawn after the legacy draws). */
  seed: number;
  /** Brightness offset of each of the seven logical layers (illustrative). */
  tones: readonly number[];
  /** Upper haze opacity 0..0.45 and its colour (deck model + class haze). */
  haze: number;
  hazeColor: readonly [number, number, number];
  /** Strength 0..0.8 of windows onto the deeper deck and its colour. */
  deep: number;
  deepColor: readonly [number, number, number];
  /** Green Gas Giant structure strength (0 = none), morphology 0..5, logical layer 0..6, coverage, colour. */
  green: number;
  greenMode: number;
  greenLayer: number;
  greenCoverage: number;
  greenColor: readonly [number, number, number];
  /** Fraction 0..1 of green structure that is (illustratively) emissive. */
  emission: number;
  /** Non-emissive companion tint of other layers (GGG references) and strength. */
  companion: number;
  companionColor: readonly [number, number, number];
  /** gas-layers-3 appearance style (absent/null = gas-layers-2 Package B map). */
  style?: GasStyleSpec | null;
}
/** Green morphologies (illustrative; owner references): broad masses,
 * turbulent belts/vortices, extensive coverage, narrow filaments, a selective
 * band, subtle storm centres. */
export const GGG_MODES = ['masses', 'belts', 'extensive', 'filaments', 'selective', 'storm-centres'] as const;
const GGG_MODE_STRENGTH = [0.85, 0.8, 0.9, 0.75, 0.8, 0.35];
/**
 * gas-layers-4 emission ramp per morphology, applied to the radioplankton
 * concentration p (0..1) and scaled by the local cloud density: [low, high].
 * Soft ramps on band-limited fields (owner aliasing finding): no thin
 * threshold lines in the source map.
 */
export const GGG_EMISSION_THRESHOLDS: readonly (readonly [number, number])[] = [
  [0.55, 0.95], [0.25, 0.9], [0.56, 1], [0.3, 0.85], [0.15, 0.95], [0.3, 0.9]
];

/** Modes plausible for a green logical layer k (deep rungs show through windows). */
const GGG_MODES_BY_LAYER: readonly (readonly number[])[] = [[5, 3], [5, 3, 4], [4, 1, 3], [1, 4, 0], [1, 0, 4], [0, 2, 1], [2, 0]];

export interface GasRecipe {
  study: GasStudy;
  /** Green Gas Giant evidence and candidate condensate decks. */
  ggg: GggEvidence | null;
  decks: GasDeckModel | null;
  /** Per-body identity seed (fnv1a32 of version + address + BodyID). */
  seed: number;
  reference: string | null;
  bake: GasBakeSpec;
  model: GasGiantModel;
  /** Column optics actually drawn: the model's, fitted to the family's cloud
   * albedo (`fitOpticsToAlbedo`); null = no layer. */
  optics: GasColumnOptics | null;
  /** Uniform optical-depth factor applied by that fit (1 = unchanged). */
  layerScale: number;
}

/** ILLUSTRATIVE bloom tints for life-bearing classes. A life classification
 * does not establish a measured pigment; these are subtle original accents. */
const LIFE_BLOOM: Partial<Record<GasClassKey, readonly [number, number, number]>> = {
  ammoniaLife: [82, 108, 70], waterLife: [170, 116, 70], waterGiantLife: [128, 168, 150]
};

const q = (x: number) => Math.round(x * 1000) / 1000;

/** The gas-families-3 map of `study`/`variant` as a spec (tests, A/B tooling). */
export function legacyGasSpec(study: GasStudy, variant: number): GasBakeSpec {
  if (!Object.hasOwn(GAS_PROFILES, study) || !Number.isInteger(variant) || variant < 0 || variant > 2) throw new RangeError('Invalid gas recipe');
  return { study, noiseSeed: 7919 + variant * 104729 + GAS_PROFILES[study].salt, storms: GAS_PROFILES[study].storms,
    jets: 1, filaments: 1, stormSize: 1, polarOnsetDeg: null, contrast: 1, saturation: 1, lightness: 1, bloom: 0, bloomColor: null, layers: null };
}

/**
 * Fixed identity-seed epoch, frozen at the string the seed was introduced
 * with. Deliberately NOT `GAS_ART_VERSION`: an art bump must not reshuffle
 * every giant's storms, contrast and bloom (same rule as the nebula
 * IDENTITY_SEED_EPOCH). Never change it; add new draws after the existing ones.
 */
export const GAS_IDENTITY_EPOCH = 'gas-families-4';
/** Deterministic per-body identity seed for gas art (pinned in tests). */
export function gasIdentitySeed(address: string, bodyId: number): number {
  return fnv1a32(GAS_IDENTITY_EPOCH + ':' + address + ':' + bodyId);
}

export function gasRecipe(body: BodyRecord, appearance: Appearance, address: string,
  observations: readonly GasObservation[] | null = null, catalogue: readonly GasCatalogueMatch[] | null = null): GasRecipe | null {
  const selection = appearance.environment;
  if (body.kind !== 'Planet' || appearance.family !== 'gas' || !selection ||
      !/^\d+$/.test(address) || !Number.isSafeInteger(body.id) || body.id < 0) return null;
  const kind = selection.environment.planetClass;
  const fallback = kind ? GAS_CLASS_STUDIES[kind] : undefined;
  if (!fallback) return null;
  if (selection.reference && !GAS_REFERENCE_STUDIES.get(selection.reference)) return null;
  const base = gasGiantModel(body.scan);
  if (!base) return null;
  // The candidate deck model sets the reflecting level and cold
  // trap; rebuilding the model keeps its optics and notes consistent with it.
  const decks = gasDeckModel(base.facts, GAS_CLASS_PHYSICS[base.facts.kind].deckBar);
  const model = decks ? gasGiantModel(body.scan, { deckBar: decks.reflectingLevelBar, source: decks.reflectingSource, absorbers: coldTrappedAbsorbers(decks, base.facts) }) ?? base : base;
  // Missing temperature/composition retains null reference and existing missing
  // fields. Family art is illustrative, never an invented classified subtype.
  const study = kind === 'heliumRich' ? 'heliumRich'
    : selection.reference ? GAS_REFERENCE_STUDIES.get(selection.reference)! : fallback;
  const seed = gasIdentitySeed(address, body.id);
  const random = mulberry32(seed);
  const activityDraw = random(), contrastDraw = random(), bloomDraw = random();
  const profile = GAS_PROFILES[study], circulation = model.circulation, tone = GAS_CLASS_PHYSICS[model.facts.kind].tone;
  // Warmer (within class) giants are more convectively active; the seeded
  // factor keeps neighbours with equal data from sharing a storm count.
  const activity = (0.8 + 0.2 * (circulation.tone + 1)) * (0.85 + 0.3 * activityDraw);
  const bloomColor = LIFE_BLOOM[model.facts.kind] ?? null;
  const bake: GasBakeSpec = {
    study, noiseSeed: seed, storms: Math.max(1, Math.round(profile.storms * activity)),
    jets: q(circulation.jetRatio), filaments: q(Math.sqrt(circulation.jetRatio)), stormSize: q(circulation.vortexRatio),
    polarOnsetDeg: q(circulation.polarOnsetDeg), contrast: q(0.88 + 0.24 * contrastDraw),
    saturation: q(1 + circulation.tone * tone.saturation), lightness: q(1 + circulation.tone * tone.lightness),
    bloom: bloomColor ? q(0.7 + 0.3 * bloomDraw) : 0, bloomColor
  };
  // New draws strictly AFTER the three gas-families-4 draws.
  const layerSeed = Math.floor(random() * 4294967296) >>> 0;
  const tones = Array.from({ length: 7 }, () => q((random() - 0.5) * 0.16));
  const modeDraw = random(), layerDraw = random(), coverageDraw = random(), hueDraw = random(), emissionDraw = random();
  const companionDraw = random(), companionPick = random();
  const physics = GAS_CLASS_PHYSICS[model.facts.kind];
  // The disc's limb airmass uses the display geometry of
  // the shared limb shell (gasLimbHaze.ts), fitted with it.
  const opticsInput = model.optics ? withGasLimbGeometry(model.optics, model.facts) : null;
  const observation = observations?.find(item => item.bodyId === body.id) ?? null;
  const ggg = gggEvidence(body, observation, catalogue?.find(item => item.bodyId === body.id) ?? null);
  const thin = decks ? decks.decks.slice(0, decks.topDeck < 0 ? decks.decks.length : decks.topDeck).reduce((sum, d) => sum + d.tau550, 0) : 0;
  const haze = q(0.4 * (1 - Math.exp(-(2 * physics.haze.tau + Math.min(thin, 5)))));
  const top = decks && decks.topDeck >= 0 ? decks.decks[decks.topDeck] : null;
  const below = decks && decks.topDeck >= 0 ? decks.decks[decks.topDeck + 1] ?? null : null;
  const deep = q(top ? Math.min(0.8, Math.max(0.1, 1.1 - 0.45 * Math.log10(Math.max(top.tau550, 1)))) * (below ? 1 : 0.5) : 0.6);
  const light = profile.palette[2], dark = profile.palette[0];
  const hazeColor = [0, 1, 2].map(i => Math.round(light[i] * physics.haze.albedo[i])) as unknown as [number, number, number];
  const deepAlbedo = below?.albedo ?? top?.albedo ?? [1, 1, 1];
  const deepColor = [0, 1, 2].map(i => Math.round(dark[i] * (0.8 + 0.2 * deepAlbedo[i]))) as unknown as [number, number, number];
  let green = 0, greenMode = 0, greenLayer = 0, greenCoverage = 0, emission = 0, companion = 0;
  let greenColor: [number, number, number] = [0, 0, 0], companionColor: [number, number, number] = [0, 0, 0];
  if (ggg.renderGreen) {
    // A predicted crack rung names the green logical layer; otherwise seeded.
    greenLayer = ggg.prediction.hit?.rung ?? Math.min(6, Math.floor(layerDraw * 7));
    const modes = GGG_MODES_BY_LAYER[greenLayer];
    greenMode = modes[Math.min(modes.length - 1, Math.floor(modeDraw * modes.length))];
    green = GGG_MODE_STRENGTH[greenMode];
    greenCoverage = q(0.15 + 0.7 * coverageDraw);
    greenColor = [Math.round(55 + 45 * hueDraw), Math.round(195 + 40 * (1 - hueDraw)), Math.round(80 + 50 * hueDraw)];
    emission = q(0.35 + 0.65 * emissionDraw);
    if (companionDraw < 0.6) {
      const options: [number, number, number][] = [[150, 70, 140], [112, 62, 150], [172, 92, 112]];
      companionColor = options[Math.min(2, Math.floor(companionPick * 3))];
      companion = q(0.25 + 0.35 * companionDraw / 0.6);
    }
  }
  // gas-layers-3: per-body style from its own salted stream; every Package B
  // field above keeps its value (stripping `style` reproduces the gas-layers-2
  // MAP bit for bit; the column optics below are fitted to the style's albedo).
  const style = gasStyle(model.facts.kind, seed, ggg.prediction,
    { baseStorms: bake.storms, hazeAlbedo: physics.haze.albedo, deepAlbedo, greenMode: green > 0 ? greenMode : null });
  bake.layers = { seed: layerSeed, tones, haze, hazeColor, deep, deepColor, green, greenMode, greenLayer, greenCoverage, greenColor,
    emission, companion, companionColor, style };
  // gas-layers-3: fit the column to this body's own mean layer albedo
  // (nadir anchoring per body), not the family's fixed mid tone.
  const mean = [0, 1, 2].map(c => style.groups.reduce((sum, grp) => sum + gasDecodeSrgb(style.groupColors[grp][c]), 0) / 7) as [number, number, number];
  const fit = opticsInput ? fitOpticsToAlbedo(opticsInput, mean) : null;
  return { study, seed, reference: selection.reference, bake, model, optics: fit?.optics ?? null, layerScale: fit?.scale ?? 1, ggg, decks };
}

/** Bake-cache identity of a spec (stable text; part of the texture key). */
export function gasSpecKey(spec: GasBakeSpec): string {
  const base = [spec.study, spec.noiseSeed, spec.storms, spec.jets, spec.filaments, spec.stormSize, spec.polarOnsetDeg ?? 'none',
    spec.contrast, spec.saturation, spec.lightness, spec.bloom, spec.bloomColor?.join('/') ?? 'none'].join(',');
  const l = spec.layers;
  const polar = spec.polarStyle ? ';polar=' + spec.polarStyle : '';
  if (!l) return base + polar;
  return base + ';' + [l.seed, l.tones.join('/'), l.haze, l.hazeColor.join('/'), l.deep, l.deepColor.join('/'), l.green, l.greenMode,
    l.greenLayer, l.greenCoverage, l.greenColor.join('/'), l.emission, l.companion, l.companionColor.join('/')].join(',')
    + (l.style ? ';' + gasStyleKey(l.style) : '') + polar;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (x: number) => x * x * (3 - 2 * x);
function hash(x: number, y: number, z: number, seed: number) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ seed;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
/** Trilinear value noise. Same arithmetic as gas-families-3, without the
 * per-call closure (the bake evaluates ~10-15 of these per pixel). */
function noise(x: number, y: number, z: number, seed: number) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = smooth(x - ix), fy = smooth(y - iy), fz = smooth(z - iz);
  const x1 = ix + 1, y1 = iy + 1, z1 = iz + 1;
  const r00 = mix(hash(ix, iy, iz, seed), hash(x1, iy, iz, seed), fx);
  const r10 = mix(hash(ix, y1, iz, seed), hash(x1, y1, iz, seed), fx);
  const r01 = mix(hash(ix, iy, z1, seed), hash(x1, iy, z1, seed), fx);
  const r11 = mix(hash(ix, y1, z1, seed), hash(x1, y1, z1, seed), fx);
  return mix(mix(r00, r10, fy), mix(r01, r11, fy), fz);
}

export const GAS_MAP_WIDTH = 2048;
export const GAS_MAP_HEIGHT = 1024;
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const smoothstep = (a: number, b: number, x: number) => smooth(clamp((x - a) / (b - a)));

/** Original families differ in circulation, not only palette. All frequencies
 * are evaluated on spherical coordinates: no UV-edge blend or pole pinching. */
export function gasPixel(spec: GasBakeSpec, u: number, v: number): number[] {
  const out = new Uint8Array(4);
  gasSampler(spec)(u, v, out, 0);
  return [out[0], out[1], out[2]];
}
/** RGBA including the packed emission alpha (tests, QA). */
export function gasPixelRgba(spec: GasBakeSpec, u: number, v: number): number[] {
  const out = new Uint8Array(4);
  gasSampler(spec)(u, v, out, 0);
  return [...out];
}

const colour = (c: unknown) => Array.isArray(c) && c.length === 3 && c.every(x => Number.isInteger(x) && x >= 0 && x <= 255);
function validLayers(l: GasLayerSpec): boolean {
  const unit = (x: number, hi = 1) => Number.isFinite(x) && x >= 0 && x <= hi;
  return Number.isInteger(l.seed) && l.seed >= 0 && l.seed <= 0xffffffff && Array.isArray(l.tones) && l.tones.length === 7 &&
    l.tones.every(t => Number.isFinite(t) && Math.abs(t) <= 0.5) && unit(l.haze, 0.45) && unit(l.deep, 0.8) && unit(l.green) &&
    Number.isInteger(l.greenMode) && l.greenMode >= 0 && l.greenMode < GGG_MODES.length && Number.isInteger(l.greenLayer) &&
    l.greenLayer >= 0 && l.greenLayer <= 6 && unit(l.greenCoverage) && unit(l.emission) && unit(l.companion) &&
    colour(l.hazeColor) && colour(l.deepColor) && colour(l.greenColor) && colour(l.companionColor) &&
    (l.style === undefined || l.style === null || validStyle(l.style));
}

function validStyle(st: GasStyleSpec): boolean {
  const unit = (x: number, lo = 0, hi = 1) => Number.isFinite(x) && x >= lo && x <= hi;
  return Array.isArray(st.groups) && st.groups.length === 7 && st.groups.every(g => Number.isInteger(g) && g >= 0 && g <= 2) &&
    Array.isArray(st.groupColors) && st.groupColors.length === 3 && st.groupColors.every(colour) &&
    [st.stormLight, st.stormDark, st.stormAccent, st.polarColor, st.hazeColor].every(colour) &&
    [st.contrast, st.turbulence, st.mottle, st.towers, st.filaments, st.sharpness, st.grouping, st.equator, st.polar, st.waves,
      st.stormDarkShare, st.stormAccentShare, st.stormProminence].every(x => unit(x)) &&
    (st.equatorSign === 1 || st.equatorSign === -1) && Number.isInteger(st.waveK) && st.waveK >= 1 && st.waveK <= 64 &&
    unit(st.asymmetry, -1, 1) && unit(st.relief) && unit(st.greenStrength) && unit(st.billows) && Number.isInteger(st.storms) && st.storms >= 0 &&
    st.storms <= 64 && colour(st.layerHaze) && colour(st.layerDeep) && unit(st.stormScale, 0.1, 4) && unit(st.stormAspect, 0.1, 6) && typeof st.calm === 'boolean' &&
    (st.groupSource === 'ladder' || st.groupSource === 'seeded');
}

function validSpec(spec: GasBakeSpec): boolean {
  const finite = [spec.noiseSeed, spec.jets, spec.filaments, spec.stormSize, spec.contrast, spec.saturation, spec.lightness, spec.bloom].every(Number.isFinite);
  return Object.hasOwn(GAS_PROFILES, spec.study) && finite && Number.isInteger(spec.storms) && spec.storms >= 0 && spec.storms <= 64 &&
    spec.jets > 0 && spec.filaments > 0 && spec.stormSize > 0 && spec.contrast > 0 && spec.bloom >= 0 && spec.bloom <= 1 &&
    (spec.polarOnsetDeg === null || (spec.polarOnsetDeg > 0 && spec.polarOnsetDeg < 90)) && (spec.bloom === 0 || spec.bloomColor !== null) &&
    (spec.layers === undefined || spec.layers === null || validLayers(spec.layers));
}

/** sRGB code (0-255, unrounded) <-> linear light; the GLSL baker mirrors these. */
export function gasDecodeSrgb(code: number): number {
  const s = Math.max(0, Math.min(1, code / 255));
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
export function gasEncodeSrgb(linear: number): number {
  const c = Math.max(0, Math.min(1, linear));
  return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
}
// Bake-speed tables (linear interpolation of the exact curves above; error
// < 0.01 sRGB code, far below the CPU/GPU parity gate). GPU uses exact maths.
const DECODE_STEPS = 1020, ENCODE_STEPS = 8192;
const DECODE_LUT = Float64Array.from({ length: DECODE_STEPS + 1 }, (_, i) => gasDecodeSrgb(i * 255 / DECODE_STEPS));
const ENCODE_LUT = Float64Array.from({ length: ENCODE_STEPS + 1 }, (_, i) => gasEncodeSrgb(i / ENCODE_STEPS));
function fastDecode(code: number): number {
  const t = Math.max(0, Math.min(DECODE_STEPS, code * (DECODE_STEPS / 255))), i = Math.min(DECODE_STEPS - 1, Math.floor(t));
  return DECODE_LUT[i] + (DECODE_LUT[i + 1] - DECODE_LUT[i]) * (t - i);
}
function fastEncode(linear: number): number {
  const t = Math.max(0, Math.min(ENCODE_STEPS, linear * ENCODE_STEPS)), i = Math.min(ENCODE_STEPS - 1, Math.floor(t));
  return ENCODE_LUT[i] + (ENCODE_LUT[i + 1] - ENCODE_LUT[i]) * (t - i);
}

type Sampler = (u: number, v: number, out: Uint8Array, offset: number) => void;

/**
 * Vortex geometry of a spec, shared by the CPU sampler and the GPU inputs.
 * Without a style this is exactly the gas-families-4 / gas-layers-2 geometry.
 * gas-layers-3 scales size and elongation and gives each vortex a tint
 * (-1 dark, +1 light, 2 accent colour) and a prominence (illustrative).
 */
export function gasStormGeometry(spec: GasBakeSpec) {
  const profile = GAS_PROFILES[spec.study], seed = spec.noiseSeed, style = spec.layers?.style ?? null;
  const n = style ? style.storms : spec.storms;
  const lon = new Float64Array(n), lat = new Float64Array(n), width = new Float64Array(n), height = new Float64Array(n);
  const tint = new Float64Array(n), weight = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    lat[i] = (hash(i, 93, 0, seed) - 0.5) * 2.05;
    let w = profile.width * spec.stormSize * (0.65 + hash(i, 3, 0, seed)) * (style ? style.stormScale : 1);
    // gas-layers-3: keep r2 > 12 at |dlon| = pi (else the swirl tears along the antipodal meridian).
    if (style) w = Math.min(w, 0.85 * Math.cos(lat[i]));
    lon[i] = hash(i, 71, 0, seed) * Math.PI * 2; width[i] = w; height[i] = w * profile.aspect / (style ? style.stormAspect : 1);
    if (style) {
      const kind = hash(i, 101, 0, seed), accent = hash(i, 103, 0, seed);
      tint[i] = accent < style.stormAccentShare ? 2 : kind < style.stormDarkShare ? -1 : 1;
      weight[i] = style.stormProminence * (0.45 + 0.55 * hash(i, 107, 0, seed));
    }
  }
  return { lon, lat, width, height, tint, weight };
}

/** The polar vortex table of the 'flow' style, per hemisphere: one central
 * polar vortex (Saturn-like), a ring of 4-7 circumpolar cyclones of uneven size and spacing (Jupiter-like), each winding the bands
 * into a spiral, and four smaller eddies
 * of either sense between them (five). Each entry: unit centre (x, y, z), Gaussian width (radians), twist
 * (radians at the centre; cyclonic sense by hemisphere). Seeded from the spec seed (own hash salts, so
 * no existing draw moves). Illustrative weather, not a measured flow. */
function polarVortexField(seed: number, onset: number): Float64Array {
  const cap = Math.PI / 2 - onset, rows: number[] = [];
  const push = (colat: number, azimuth: number, hemisphere: number, sigma: number, twist: number) => {
    const lat = hemisphere * (Math.PI / 2 - colat);
    rows.push(Math.cos(lat) * Math.cos(azimuth), Math.sin(lat), Math.cos(lat) * Math.sin(azimuth), sigma, twist);
  };
  for (const hemisphere of [1, -1]) {
    const salt = hemisphere > 0 ? 401 : 503, h = (i: number, k: number) => hash(i, salt + k, 7, seed);
    push((0.1 + 0.15 * h(0, 0)) * cap, Math.PI * 2 * h(0, 1), hemisphere, 0.38 * cap, hemisphere * (1.1 + 0.5 * h(0, 2)));
    const ring = 4 + Math.floor(4 * h(1, 0)), ringColat = (0.52 + 0.1 * h(1, 1)) * cap, phase = Math.PI * 2 * h(1, 2);
    for (let i = 0; i < ring; i++) {
      push(ringColat * (0.8 + 0.4 * h(10 + i, 0)), phase + (i + 0.4 * (h(10 + i, 1) - 0.5)) * Math.PI * 2 / ring, hemisphere,
        (0.15 + 0.09 * h(10 + i, 2)) * cap, hemisphere * (2.0 + 1.2 * h(10 + i, 3)));
    }
    for (let i = 0; i < 5; i++) {
      push((0.3 + 0.8 * h(30 + i, 0)) * cap, Math.PI * 2 * h(30 + i, 1), hemisphere, 0.14 * cap,
        (h(30 + i, 2) < 0.5 ? -1 : 1) * (1.0 + 0.8 * h(30 + i, 3)));
    }
  }
  return Float64Array.from(rows);
}

/** Apply every vortex of the table in turn: a rotation of the point about the vortex centre whose
 * angle is twist x exp(-(d / sigma)^2) (d: chord distance), so the warp is smooth everywhere and
 * exactly the identity far from every vortex. Returns the warped [longitude, latitude]. */
function warpPolar(table: Float64Array, lon: number, lat: number): [number, number] {
  const cl = Math.cos(lat);
  let px = cl * Math.cos(lon), py = Math.sin(lat), pz = cl * Math.sin(lon), moved = false;
  for (let i = 0; i < table.length; i += 5) {
    const cx = table[i], cy = table[i + 1], cz = table[i + 2], sigma = table[i + 3];
    const dot = cx * px + cy * py + cz * pz, d2 = 2 * (1 - dot) / (sigma * sigma);
    if (d2 > 16) continue;
    const angle = table[i + 4] * Math.exp(-d2), cs = Math.cos(angle), sn = Math.sin(angle);
    const qx = cy * pz - cz * py, qy = cz * px - cx * pz, qz = cx * py - cy * px, k = dot * (1 - cs);
    px = px * cs + qx * sn + cx * k; py = py * cs + qy * sn + cy * k; pz = pz * cs + qz * sn + cz * k;
    moved = true;
  }
  if (!moved) return [lon, lat];
  return [Math.atan2(pz, px), Math.asin(Math.max(-1, Math.min(1, py)))];
}

/** Precompute immutable storm centres once per map, not two million times. */
function gasSampler(spec: GasBakeSpec, width = GAS_MAP_WIDTH): Sampler {
  if (!validSpec(spec)) throw new RangeError('Invalid gas recipe');
  if (spec.layers?.style) return styleSampler(spec, width);
  const profile = GAS_PROFILES[spec.study];
  const seed = spec.noiseSeed;
  const eyeDepth = spec.study === 'olive' ? -0.19 : 0.1;
  const stormCount = spec.storms;
  const centers = new Float64Array(stormCount), centerLats = new Float64Array(stormCount), cosLats = new Float64Array(stormCount);
  const widths = new Float64Array(stormCount), heights = new Float64Array(stormCount), signs = new Float64Array(stormCount);
  for (let i = 0; i < stormCount; i++) {
    const centerLat = (hash(i, 93, 0, seed) - 0.5) * 2.05;
    const width = profile.width * spec.stormSize * (0.65 + hash(i, 3, 0, seed));
    centers[i] = hash(i, 71, 0, seed) * Math.PI * 2; centerLats[i] = centerLat;
    cosLats[i] = Math.cos(centerLat); widths[i] = width; heights[i] = width * profile.aspect; signs[i] = i % 2 ? -1 : 1;
  }
  const jetsFrequency = profile.jets * spec.jets, filamentFrequency = profile.filaments * spec.filaments;
  const twist = profile.twist, displacement = profile.warp, mode = profile.mode, colors = profile.palette;
  const polarOnset = spec.polarOnsetDeg === null ? null : spec.polarOnsetDeg * Math.PI / 180;
  const hood = profile.hood, hoodStrength = profile.hoodStrength;
  const polarFlow = spec.polarStyle === 'flow';
  const vortices = polarFlow && polarOnset !== null ? polarVortexField(seed, polarOnset) : null;
  const contrast = spec.contrast, saturation = spec.saturation, lightness = spec.lightness;
  const bloom = spec.bloom, bloomColor = spec.bloomColor;
  const layers = spec.layers ?? null;
  const lin = (c: readonly number[]) => [gasDecodeSrgb(c[0]), gasDecodeSrgb(c[1]), gasDecodeSrgb(c[2])];
  const hazeLin = layers ? lin(layers.hazeColor) : null, deepLin = layers ? lin(layers.deepColor) : null;
  const greenLin = layers ? lin(layers.greenColor) : null, companionLin = layers ? lin(layers.companionColor) : null;
  return (u, v, out, offset) => {
    const lat0 = (v - 0.5) * Math.PI;
    let lon = u * Math.PI * 2, lat = lat0;
    if (vortices !== null) {
      // Sixth pass A1: one continuous polar flow field. Every warp is a smooth rotation that fades to
      // the identity away from its vortex, so the zonal pattern below bends into spirals with every
      // streak connected to its neighbours (no tiles, cut-offs or sign switches).
      const warped = warpPolar(vortices, lon, lat);
      lon = warped[0]; lat = warped[1];
      // Bands narrow toward the pole (C1-smooth latitude stretch inside the cap, identity outside).
      const s = Math.max(0, Math.abs(lat) - (polarOnset! - 0.12)), cap = Math.PI / 2 - polarOnset! + 0.12;
      lat += Math.sign(lat) * 0.5 * s * s / cap;
    }
    const polar = Math.cos(lat);
    let eye = 0, rim = 0;
    // Rotate local coordinates inside elliptical vortices. Their spiralling
    // flow bends all subsequent cloud scales rather than painting circles on top.
    for (let i = 0; i < stormCount; i++) {
      const width = widths[i], height = heights[i], cosLat = cosLats[i];
      const dy = lat - centerLats[i], yy = dy / height;
      // Exact early out: r2 >= yy^2, so this skips the same vortices as the
      // r2 test below without the longitude trigonometry.
      if (yy * yy > 12) continue;
      const dx = Math.atan2(Math.sin(lon - centers[i]), Math.cos(lon - centers[i])) * cosLat;
      const xx = dx / width, r2 = xx * xx + yy * yy;
      if (r2 > 12) continue;
      const angle = signs[i] * twist * Math.exp(-r2 * 0.65) * polar;
      const cs = Math.cos(angle), sn = Math.sin(angle);
      lon += ((xx * cs - yy * sn) * width - dx) / cosLat * polar;
      lat += ((xx * sn + yy * cs) * height - dy) * polar;
      eye += Math.exp(-r2 * 7) * eyeDepth;
      rim += Math.exp(-Math.pow(Math.sqrt(r2) - 0.9, 2) * 24) * 0.065;
    }
    const c = Math.cos(lat), x = c * Math.cos(lon), y = Math.sin(lat), z = c * Math.sin(lon);
    const broad = noise(x * 3.2, y * 3.2 * 1, z * 3.2, seed + 0) - 0.5;
    const medium = noise(x * 11, y * 11 * 1.5, z * 11, seed + 19) - 0.5;
    const small = noise(x * 33, y * 33 * 2, z * 33, seed + 31) - 0.5;
    // Domain-warp the jet latitude at multiple independent scales.
    // Sixth pass A1 ('flow' style): inside the polar cap the bands also meander (smooth 3-D noise, so
    // seamless at the pole) instead of closing into perfect concentric rings.
    const capMeander = vortices !== null ? smoothstep(polarOnset! - 0.25, polarOnset! + 0.1, Math.abs(lat0)) * (broad * 0.16 + medium * 0.05) : 0;
    const flow = lat + polar * (broad * displacement + medium * 0.046 + small * 0.012) + capMeander;
    const wy = Math.sin(flow);
    const wisps = (noise(x * 22, wy * 22 * 5, z * 22, seed + 79) - 0.5) * 0.17
      + (noise(x * 55, wy * 55 * 3, z * 55, seed + 83) - 0.5) * 0.095
      + (noise(x * 130, wy * 130 * 1.5, z * 130, seed + 89) - 0.5) * 0.045;
    const filaments = Math.sin(flow * filamentFrequency + medium * 12 + small * 4) * 0.035 * polar;
    // Irregular jet widths come from a nonperiodic latitude field, avoiding
    // the identical sine-wave rings of the first prototype.
    const jets = noise(0, flow * jetsFrequency, 0, seed + 107);
    let value: number;
    if (mode === 'ribbons') {
      // Fine, fast zonal ribbons, thin rust lanes and occasional compact eddies.
      const lanes = Math.pow(clamp(1 - Math.abs(jets - 0.43) * 9), 2);
      value = 0.66 - lanes * 0.27 + (jets - 0.5) * 0.35 + wisps + filaments + eye + rim;
    } else if (mode === 'plumes') {
      // Broad broken hot plumes, curled shear fronts and smoky cellular interiors.
      const plumes = (noise(x * 8, wy * 8 * 2, z * 8, seed + 131) - 0.5) * 0.35 + (noise(x * 18, y * 18 * 1, z * 18, seed + 137) - 0.5) * 0.16;
      const fronts = Math.pow(clamp(1 - Math.abs(jets + medium * 0.4 - 0.5) * 6), 3);
      value = 0.42 + (jets - 0.5) * 0.42 + plumes + fronts * 0.22 + wisps * 1.2 + filaments * 0.6 + eye + rim;
    } else if (mode === 'billows') {
      const deck = smooth(clamp((jets + medium * 0.22 - 0.25) * 2.6));
      value = 0.55 + deck * 0.23 + (noise(x * 13, wy * 13 * 2.5, z * 13, seed + 157) - 0.5) * 0.25 + wisps * 0.8 + filaments + eye + rim;
    } else if (mode === 'veils' && polarFlow) {
      // Subtle zonal organisation. Cloud features are
      // streaked along latitude (the broad term stretched 4x in latitude) and the jets, whose count
      // is the recorded-rotation band number, carry the contrast; no isotropic blotches over them. The
      // field sits a little higher in the palette (~0.5-0.7): the shader reads deck thickness from luminance
      // above ~0.12 linear, and the former 0.48 mean left a Y deck uniformly "clear" (bands invisible).
      const broadZ = noise(x * 3.2, wy * 3.2 * 4, z * 3.2, seed + 0) - 0.5;
      value = 0.58 + (jets - 0.5) * 0.8 + broadZ * 0.12 + wisps * 0.7 + filaments * 0.9 + eye + rim * 0.6;
    } else if (mode === 'veils') {
      value = 0.48 + (jets - 0.5) * 0.25 + broad * 0.13 + wisps * 0.65 + filaments * 0.55 + eye + rim * 0.6;
    } else if (mode === 'cells') {
      const convection = Math.abs(noise(x * 16, y * 16 * 1.8, z * 16, seed + 163) - 0.5) * 0.55;
      value = 0.58 + (jets - 0.5) * 0.3 + convection + (noise(x * 7, wy * 7 * 2, z * 7, seed + 167) - 0.5) * 0.3 + wisps + filaments + eye + rim;
    } else if (mode === 'decks') {
      // Water giant: broad soft zones of bright convective towers (rounded
      // blobs, brightest inside zones) over a darker water-vapour deck.
      const zone = smooth(clamp((jets + broad * 0.3 - 0.3) * 2));
      const towers = smooth(clamp((noise(x * 13, wy * 13 * 1.6, z * 13, seed + 173) - 0.45) * 2.2));
      const puffs = noise(x * 40, wy * 40 * 1.5, z * 40, seed + 179) - 0.5;
      value = 0.42 + zone * 0.2 + towers * (0.1 + zone * 0.12) + puffs * 0.05 + (noise(x * 9, wy * 9 * 2.2, z * 9, seed + 181) - 0.5) * 0.16
        + wisps * 0.55 + filaments * 0.45 + eye + rim * 0.7;
    } else if (mode === 'strata') {
      // Helium giant: smooth laminar strata with a few thin, sharp shear
      // lines and little turbulence (a weakly scattering, clear column).
      const layers = noise(0, flow * jetsFrequency * 0.5, 0, seed + 191);
      const shear = Math.pow(clamp(1 - Math.abs(jets - 0.5) * 14), 4);
      value = 0.53 + (layers - 0.5) * 0.34 + (jets - 0.5) * 0.12 - shear * 0.14 + wisps * 0.35 + filaments * 0.3 + eye * 0.6 + rim * 0.4;
    } else {
      // Cream decks with broad olive belts, dense feathering and many dark ovals.
      const belts = smooth(clamp((jets - 0.36) * 3.5));
      const feathers = Math.abs(noise(x * 38, wy * 38 * 4, z * 38, seed + 151) - 0.5) * 0.28;
      value = 0.77 - belts * 0.44 + wisps * 1.3 + filaments - feathers + eye + rim;
    }
    if (vortices !== null) {
      // Sixth pass A1: turbulent structure inside the cap, sampled at the WARPED position, so the vortices
      // wind it into spirals (the narrowed zonal bands alone leave a uniform band at the pole that a
      // rotation cannot structure: it read as a flat, rounded blob).
      const capW = smoothstep(polarOnset! - 0.2, polarOnset! + 0.15, Math.abs(lat0));
      if (capW > 0) value += capW * ((noise(x * 5, y * 5, z * 5, seed + 245) - 0.5) * 0.3 + (noise(x * 11, y * 11, z * 11, seed + 241) - 0.5) * 0.3
        + (noise(x * 27, y * 27, z * 27, seed + 243) - 0.5) * 0.08);
      // Sixth pass A1: polar-cap contrast matched to the class (very low for Y, whose deck reading in the
      // shader is steep; damped about the Y deck's own centre so the cap keeps the surrounding mean); L and T
      // keep their full contrast (damping T toward a fixed mid-value drew a darker polar disc).
      const damp = spec.study === 'ultracoolY' ? 0.65 : 1;
      if (damp !== 1) {
        const centre = mode === 'veils' ? 0.58 : 0.5, w = smoothstep(polarOnset! - 0.15, polarOnset! + 0.15, Math.abs(lat0));
        value = centre + (value - centre) * (1 - w * (1 - damp));
      }
    }
    if (contrast !== 1) value = 0.5 + (value - 0.5) * contrast;
    // Polar regions: zonal banding gives way to isotropic turbulence and
    // packed small cyclones above the body's onset latitude (Jupiter's
    // banding ends near 60-65°). Spherical noise keeps the poles seamless.
    let hoodWeight = 0;
    if (polarOnset !== null) {
      hoodWeight = smoothstep(polarOnset - 0.1, polarOnset + 0.1, Math.abs(lat0));
      if (polarFlow) {
        // Sixth pass A1: the polar pattern IS the warped zonal field above (no separate texture and no
        // hood tint: a tinted cap drew a pale disc with an edge once the shader mapped it to cloud cover).
        hoodWeight = 0;
      } else if (hoodWeight > 0) {
        const eddies = noise(x * 8, y * 8, z * 8, seed + 211) - 0.5;
        const cyclones = Math.pow(clamp(1 - Math.abs(noise(x * 21, y * 21, z * 21, seed + 223) - 0.5) * 4.5), 3);
        const fine = noise(x * 47, y * 47, z * 47, seed + 227) - 0.5;
        const polarValue = 0.5 + (value - 0.5) * 0.3 + eddies * 0.38 + cyclones * 0.16 + fine * 0.12;
        value += (polarValue - value) * hoodWeight;
      }
    }
    value = clamp(value);
    const lower = value < 0.5, a = lower ? colors[0] : colors[1], b = lower ? colors[1] : colors[2];
    const t = lower ? value * 2 : value * 2 - 1;
    let r = mix(a[0], b[0], t), g = mix(a[1], b[1], t), bl = mix(a[2], b[2], t);
    if (hoodWeight > 0) {
      const w = hoodWeight * hoodStrength;
      r += (hood[0] - r) * w; g += (hood[1] - g) * w; bl += (hood[2] - bl) * w;
    }
    if (bloom > 0 && bloomColor) {
      // Illustrative life-class accents: patchy tinted streaks concentrated
      // along band boundaries (not a measured pigment).
      const patches = smoothstep(0.55, 0.75, noise(x * 7, wy * 7 * 1.7, z * 7, seed + 229));
      const edge = clamp(1 - Math.abs(jets - 0.5) * 3);
      const w = bloom * patches * (0.35 + 0.65 * edge) * 0.4;
      r += (bloomColor[0] - r) * w; g += (bloomColor[1] - g) * w; bl += (bloomColor[2] - bl) * w;
    }
    if (saturation !== 1 || lightness !== 1) {
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
      r = (luminance + (r - luminance) * saturation) * lightness;
      g = (luminance + (g - luminance) * saturation) * lightness;
      bl = (luminance + (bl - luminance) * saturation) * lightness;
    }
    if (layers) {
      // gas-layers-1: compose the logical layers in LINEAR light.
      const s2 = layers.seed;
      let lr = fastDecode(r), lg = fastDecode(g), lb = fastDecode(bl);
      // Seven logical layers along a correlated zonal coordinate 0..6.
      const L = clamp(jets * 0.7 + value * 0.3) * 6;
      const i0 = Math.min(5, Math.floor(L)), tf = smooth(L - i0);
      const k = 1 + layers.tones[i0] + (layers.tones[i0 + 1] - layers.tones[i0]) * tf;
      lr *= k; lg *= k; lb *= k;
      if (layers.deep > 0) {
        // Windows through the visible deck onto the deeper candidate deck.
        const w = layers.deep * 0.55 * smoothstep(0.58, 0.8, noise(x * 5, wy * 9, z * 5, s2 + 5)) * (1 - hoodWeight);
        lr += (deepLin![0] - lr) * w; lg += (deepLin![1] - lg) * w; lb += (deepLin![2] - lb) * w;
      }
      let m = 0;
      if (layers.green > 0) {
        const c = layers.greenCoverage, mode = layers.greenMode, band = clamp(1 - Math.abs(L - layers.greenLayer) * 1.2);
        if (layers.companion > 0) {
          // Non-emissive companion colour of other layers (e.g. magenta/purple).
          const t = layers.companion * smoothstep(0.35, 0.65, noise(x * 3, wy * 5, z * 3, s2 + 7)) * (1 - band);
          lr += (companionLin![0] - lr) * t; lg += (companionLin![1] - lg) * t; lb += (companionLin![2] - lb) * t;
        }
        if (mode === 0) m = smoothstep(0.62 - c * 0.3, 0.74 - c * 0.3, noise(x * 2.6, wy * 4, z * 2.6, s2 + 11));
        else if (mode === 1) m = smoothstep(0.25, 0.75, band * (0.6 + 0.8 * noise(x * 9, wy * 14, z * 9, s2 + 13)) + Math.abs(eye) * 2 * c);
        else if (mode === 2) m = smoothstep(0.15, 0.45, noise(x * 1.8, wy * 3, z * 1.8, s2 + 17) + c * 0.4 - 0.2);
        else if (mode === 3) {
          const f = clamp(1 - Math.abs(Math.sin(flow * filamentFrequency * 0.3 + medium * 9 + small * 3)));
          const f2 = f * f, f4 = f2 * f2;
          m = f4 * f4 * f2 * smoothstep(0.55 - c * 0.4, 0.75 - c * 0.4, noise(x * 4, wy * 6, z * 4, s2 + 17));
        } else if (mode === 4) m = clamp(1 - Math.abs(L - layers.greenLayer) * 2.2) * (0.7 + 0.3 * c);
        else m = clamp(Math.abs(eye) * 6);
        m = clamp(m) * layers.green;
        lr += (greenLin![0] - lr) * m; lg += (greenLin![1] - lg) * m; lb += (greenLin![2] - lb) * m;
      }
      let hz = 0;
      if (layers.haze > 0) {
        // Upper haze overlies everything, including green structures.
        hz = layers.haze * (0.6 + 0.4 * noise(x * 2, wy * 5, z * 2, s2 + 23));
        lr += (hazeLin![0] - lr) * hz; lg += (hazeLin![1] - lg) * hz; lb += (hazeLin![2] - lb) * hz;
      }
      // Localized, bounded emission (illustrative lore): only the densest
      // green cores within sparse patches, attenuated by the haze above.
      const core = smoothstep(0.55, 0.9, m);
      const e = core > 0 ? clamp(core * layers.emission * smoothstep(0.66, 0.88, noise(x * 6, wy * 8, z * 6, s2 + 19)) * (1 - hz * 0.8)) : 0;
      out[offset] = Math.max(0, Math.min(255, Math.round(fastEncode(lr))));
      out[offset + 1] = Math.max(0, Math.min(255, Math.round(fastEncode(lg))));
      out[offset + 2] = Math.max(0, Math.min(255, Math.round(fastEncode(lb))));
      out[offset + 3] = 255 - Math.round(255 * e);
      return;
    }
    out[offset] = Math.max(0, Math.min(255, Math.round(r)));
    out[offset + 1] = Math.max(0, Math.min(255, Math.round(g)));
    out[offset + 2] = Math.max(0, Math.min(255, Math.round(bl)));
    out[offset + 3] = 255;
  };
}

/**
 * gas-layers-3/4 sampler. One continuous generator for
 * every family, driven by the style: seven logical layers coloured by their
 * colour groups, band field with grouping, sharpness, hemispheric asymmetry,
 * equatorial zone and shear waves, multiscale wisps, filaments, diffuse
 * mottling and convective towers, tinted vortices, polar regions, then the
 * Package B deep windows, GGG structures, haze and emission (with the
 * morphology-specific emission thresholds). Spherical noise only: seamless
 * in longitude and at the poles. GLSL mirror: gasGpuPrototype.ts (change
 * together; native parity).
 */
const TWO_PI = Math.PI * 2;
/** Vortex terms fade out above |lat| ~75 deg, so both poles are single-valued. */
const polarFade = (polar: number) => smoothstep(0, 0.25, polar);
/** Emission-ramp widening for coarser maps (the 512 preview samples the same
 * field at 4x the texel spacing): the ramp top rises by 2x this (0 at the full
 * 2048 map, 0.6 at 512); the lower edge stays, so coverage does not grow. The
 * transient preview glow is therefore softer and dimmer than the full map. GLSL
 * mirror in gasGpuPrototype.ts (from its `size` uniform). */
export const gasEmissionRampWidening = (width: number) => Math.min(0.6, Math.max(0, 0.25 * (GAS_MAP_WIDTH / width - 1)));
function styleSampler(spec: GasBakeSpec, width = GAS_MAP_WIDTH): Sampler {
  const profile = GAS_PROFILES[spec.study], seed = spec.noiseSeed;
  const layers = spec.layers!, st = layers.style!;
  const eyeDepth = spec.study === 'olive' ? -0.19 : 0.1;
  const g = gasStormGeometry(spec), stormCount = st.storms;
  const cosLats = Float64Array.from(g.lat, Math.cos);
  const signs = Float64Array.from({ length: stormCount }, (_, i) => i % 2 ? -1 : 1);
  const jetsF = profile.jets * spec.jets, filF = profile.filaments * spec.filaments, warp = profile.warp;
  // Calmer atmospheres spin their vortices less (no marbling of quiet worlds).
  const twist = profile.twist * (0.55 + 0.45 * st.turbulence) * (st.calm ? 0.5 : 1);
  const polarOnset = spec.polarOnsetDeg === null ? null : spec.polarOnsetDeg * Math.PI / 180;
  const lin = (c: readonly number[]) => [gasDecodeSrgb(c[0]), gasDecodeSrgb(c[1]), gasDecodeSrgb(c[2])];
  const groupLin = st.groupColors.map(lin);
  // Depth order (illustrative, C-R2): the visible-layer coordinate L runs from
  // dark belts (0) to bright zones (6); belts show the deepest/hottest rung
  // and zones the top/coldest one, so visible layer j shows rung 6 - j.
  const layerLin = Array.from({ length: 7 }, (_, j) => groupLin[st.groups[6 - j]].map(c => c * (1 + layers.tones[6 - j])));
  // Green placement keeps the Package B convention (owner-accepted morphology):
  // a green rung k sits at L = k. Only ordinary colour groups use the depth order.
  const gL = layers.greenLayer;
  const lightLin = lin(st.stormLight), darkLin = lin(st.stormDark), accentLin = lin(st.stormAccent), polarLin = lin(st.polarColor);
  const hazeLin = lin(st.layerHaze), deepLin = lin(st.layerDeep), greenLin = lin(layers.greenColor), companionLin = lin(layers.companionColor);
  const greenK = st.greenStrength;
  const T = st.turbulence, sharp = 1 + st.sharpness * 1.6, edge = 1 + st.sharpness * 1.2;
  const warpK = warp * (0.35 + 1.3 * T), mediumK = 0.046 * (0.4 + 1.2 * T), smallK = 0.012 * (0.4 + 1.2 * T), wispK = 0.25 + 1.1 * T;
  const filK = 0.035 * (0.3 + 1.4 * st.filaments), contrastK = st.contrast * 1.1 * spec.contrast;
  const eqTarget = st.equatorSign > 0 ? 0.92 : 0.08;
  const satK = spec.saturation, lightK = spec.lightness;
  const [tLo0, tHi0] = GGG_EMISSION_THRESHOLDS[layers.greenMode] ?? GGG_EMISSION_THRESHOLDS[0];
  const aa = gasEmissionRampWidening(width), tLo = tLo0, tHi = tHi0 + 2 * aa;
  return (u, v, out, offset) => {
    const lat0 = (v - 0.5) * Math.PI;
    let lon = u * Math.PI * 2, lat = lat0;
    const polar = Math.cos(lat);
    let eye = 0, rim = 0, light = 0, dark = 0, accent = 0, gEnv = 0, gArm = 0;
    for (let i = 0; i < stormCount; i++) {
      const width = g.width[i], height = g.height[i], cosLat = cosLats[i];
      const dy = lat - g.lat[i], yy = dy / height;
      if (yy * yy > 12) continue;
      // Exact longitude wrap (GPU atan precision diverged with many vortices).
      const d0 = lon - g.lon[i], dx = (d0 - TWO_PI * Math.floor(d0 / TWO_PI + 0.5)) * cosLat;
      const xx = dx / width, r2 = xx * xx + yy * yy;
      if (r2 > 12) continue;
      // gas-layers-3: the rotation fades to zero at the r2 = 12 cutoff, so no
      // displacement step remains there (CPU/GPU threshold pixels agree).
      const angle = signs[i] * twist * Math.exp(-r2 * 0.65) * polar * Math.min(1, (12 - r2) * 0.25);
      const cs = Math.cos(angle), sn = Math.sin(angle);
      lon += ((xx * cs - yy * sn) * width - dx) / cosLat * polar;
      lat += ((xx * sn + yy * cs) * height - dy) * polar;
      const fade = polarFade(polar);
      eye += Math.exp(-r2 * 7) * eyeDepth * fade;
      rim += Math.exp(-Math.pow(Math.sqrt(r2) - 0.9, 2) * 24) * 0.065 * fade;
      const body = Math.exp(-r2 * 2.2) * g.weight[i] * fade, tint = g.tint[i];
      gEnv += Math.exp(-r2 * 1.1) * fade;
      // Two smooth spiral arms in vortex-local coordinates (no atan: cos/sin of
      // 2*theta from xx, yy), wound with the vortex sense; neutral at the core.
      const inv = 1 / Math.max(r2, 1e-6), ph = -3.5 * Math.sqrt(r2) * signs[i];
      const arm = ((xx * xx - yy * yy) * Math.cos(ph) - 2 * xx * yy * Math.sin(ph)) * inv;
      gArm += Math.exp(-r2 * 1.1) * fade * (0.5 + 0.5 * arm * smoothstep(0.05, 0.5, r2));
      if (tint > 1.5) accent += body; else if (tint > 0) light += body; else dark += body;
    }
    const c = Math.cos(lat), x = c * Math.cos(lon), y = Math.sin(lat), z = c * Math.sin(lon);
    const broad = noise(x * 3.2, y * 3.2, z * 3.2, seed) - 0.5;
    const medium = noise(x * 11, y * 11 * 1.5, z * 11, seed + 19) - 0.5;
    const small = noise(x * 33, y * 33 * 2, z * 33, seed + 31) - 0.5;
    let flow = lat + polar * (broad * warpK + medium * mediumK + small * smallK);
    flow += flow * st.asymmetry * 0.18 * Math.max(-1, Math.min(1, flow * 3));
    flow += polar * st.waves * 0.014 * Math.sin(lon * st.waveK + medium * 6);
    const wy = Math.sin(flow);
    // Low wisp octaves are kept separately: they drive the band-limited cloud density.
    const wispsLo = ((noise(x * 22, wy * 22 * 5, z * 22, seed + 79) - 0.5) * 0.17
      + (noise(x * 55, wy * 55 * 3, z * 55, seed + 83) - 0.5) * 0.095) * wispK;
    const wisps = wispsLo + (noise(x * 130, wy * 130 * 1.5, z * 130, seed + 89) - 0.5) * 0.045 * wispK;
    const filaments = Math.sin(flow * filF + medium * 12 + small * 4) * filK * polar;
    const jets = noise(0, flow * jetsF, 0, seed + 107);
    const group = noise(0, flow * jetsF * 0.29, 0, seed + 109);
    let band = jets + (group - jets) * st.grouping * 0.6;
    band += (eqTarget - band) * st.equator * Math.exp(-lat0 * lat0 * 20);
    const mottle = st.mottle > 0 ? ((noise(x * 6.5, wy * 6.5 * 1.4, z * 6.5, seed + 167) - 0.5) * 0.75
      + (noise(x * 17, wy * 17 * 1.2, z * 17, seed + 163) - 0.5) * 0.35) * st.mottle : 0;
    const towers = st.towers > 0 ? smooth(clamp((noise(x * 13, wy * 13 * 1.6, z * 13, seed + 173) - 0.48) * 2.4)) * st.towers : 0;
    // Convective billows: ridged noise at two cloud scales, strongest in bright zones.
    let billow = 0, billowLo = 0;
    if (st.billows > 0) {
      const b1 = 1 - Math.abs(noise(x * 38, wy * 38 * 1.2, z * 38, seed + 241) * 2 - 1), b2 = 1 - Math.abs(noise(x * 85, wy * 85 * 1.1, z * 85, seed + 251) * 2 - 1);
      const zone = st.billows * (0.5 + 0.5 * clamp((band - 0.35) * 2.5));
      billow = (b1 * b1 * 0.6 + b2 * b2 * 0.4 - 0.6) * zone;
      billowLo = (b1 * b1 * 0.6 - 0.36) * zone;
    }
    // Logical layer coordinate 0..6 (which layer is visible here).
    const L = clamp(0.5 + (band - 0.5) * sharp * 0.95 + mottle * 0.3 + wisps * 0.8) * 6;
    const i0 = Math.min(5, Math.floor(L)), tf = smooth(clamp((L - i0 - 0.5) * edge + 0.5));
    const a = layerLin[i0], b = layerLin[i0 + 1];
    let lr = a[0] + (b[0] - a[0]) * tf, lg = a[1] + (b[1] - a[1]) * tf, lb = a[2] + (b[2] - a[2]) * tf;
    // Brightness texture (contrast is a hidden per-body variable).
    const value = (band - 0.5) * 0.65 + wisps + filaments + mottle * 0.7 + towers * 0.5 + billow * 0.45 + eye + rim;
    // Soft shoulder above 1 keeps bright billows/towers from clipping flat.
    const k0 = 1 + value * contrastK, k = k0 > 1 ? 1 + (k0 - 1) / k0 : Math.max(0.35, k0);
    lr *= k; lg *= k; lb *= k;
    // Tinted vortices: light, dark and (rarely) accent-coloured ovals.
    const wl = Math.min(1, light), wd = Math.min(1, dark), wa = Math.min(1, accent);
    if (wl > 0) { lr += (lightLin[0] - lr) * wl; lg += (lightLin[1] - lg) * wl; lb += (lightLin[2] - lb) * wl; }
    if (wd > 0) { lr += (darkLin[0] - lr) * wd; lg += (darkLin[1] - lg) * wd; lb += (darkLin[2] - lb) * wd; }
    if (wa > 0) { lr += (accentLin[0] - lr) * wa; lg += (accentLin[1] - lg) * wa; lb += (accentLin[2] - lb) * wa; }
    let hoodWeight = 0;
    if (polarOnset !== null) {
      hoodWeight = smoothstep(polarOnset - 0.1, polarOnset + 0.1, Math.abs(lat0));
      if (hoodWeight > 0) {
        const eddies = noise(x * 8, y * 8, z * 8, seed + 211) - 0.5;
        const cyclones = Math.pow(clamp(1 - Math.abs(noise(x * 21, y * 21, z * 21, seed + 223) - 0.5) * 4.5), 3);
        const fine = noise(x * 47, y * 47, z * 47, seed + 227) - 0.5;
        const w = hoodWeight * st.polar;
        lr += (polarLin[0] - lr) * w; lg += (polarLin[1] - lg) * w; lb += (polarLin[2] - lb) * w;
        const kp = Math.max(0.35, 1 + (eddies * 0.38 + cyclones * 0.16 + fine * 0.12) * hoodWeight * (0.4 + contrastK * 0.6));
        lr *= kp; lg *= kp; lb *= kp;
      }
    }
    // Journal temperature tone (Package B circulation, approved), in linear light.
    if (satK !== 1 || lightK !== 1) {
      const lum = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
      lr = (lum + (lr - lum) * satK) * lightK; lg = (lum + (lg - lum) * satK) * lightK; lb = (lum + (lb - lum) * satK) * lightK;
    }
    const s2 = layers.seed;
    // Local cloud density proxy (0..1) from the shared weather fields: bands,
    // low wisp octaves, mottling, towers, billows and vortex terms. Albedo only
    // (deep clearings, green pigment brightness), where cloud-scale detail belongs.
    const density = clamp(0.5 + ((band - 0.5) * 0.65 + wispsLo + mottle * 0.7 + towers * 0.5 + billowLo * 0.45 + eye + rim) * 1.6);
    // Smoothed band position from the slow band-group field only (the jet bands
    // are ~10 texels per noise cell at 2K, so any affinity to them stepped),
    // stretched x1.5 so green layers 0 and 6 stay reachable.
    const bandLo = clamp(0.5 + (group - 0.5) * 1.5);
    // Coarse density for the radioplankton concentration and emission: no wisp,
    // billow or tower octaves (texel scale in latitude at 2K) and no signed
    // vortex-eye terms (flat or hollow storm cores); owner aliasing finding.
    const densityLo = clamp(0.5 + ((bandLo - 0.5) * 0.65 + mottle * 0.7) * 1.6);
    if (layers.deep > 0) {
      // gas-layers-4 (owner smudge finding): clearings onto the deeper deck are
      // zonally stretched along the flow, sit mainly in belts and keep the
      // cloud texture inside them (the former isotropic low-frequency blobs
      // read as smudges laid over the bands).
      const clear = smoothstep(0.52, 0.8, noise(x * 3.5, wy * 16, z * 3.5, s2 + 5));
      const belt = smoothstep(0.62, 0.32, band);
      const w = layers.deep * 0.5 * clear * (0.3 + 0.7 * belt) * (0.45 + 0.55 * density) * (1 - hoodWeight);
      const deepK = 0.7 + 0.6 * density;
      lr += (deepLin[0] * deepK - lr) * w; lg += (deepLin[1] * deepK - lg) * w; lb += (deepLin[2] * deepK - lb) * w;
    }
    let m = 0, p = 0;
    if (greenK > 0) {
      // gas-layers-4: a radioplankton CONCENTRATION field p (0..1) built from the
      // same weather fields as the clouds, so green lives inside bands,
      // vortices and billows instead of over them. Band-limited masks (no
      // thin iso-lines or high powers): no source aliasing at 2K.
      const cv = layers.greenCoverage, mode = layers.greenMode;
      // Green band position on the smoothed band coordinate (bandLo, above).
      const Ls = bandLo * 6;
      const streak = noise(x * 4, wy * 12, z * 4, s2 + 13);
      if (mode === 0) {
        // Masses: large flow-stretched patches with internal bands and billows.
        p = smoothstep(0.5 - cv * 0.25, 0.8 - cv * 0.25, noise(x * 2.2, wy * 4.5, z * 2.2, s2 + 11)) * (0.45 + 0.55 * densityLo) * (0.7 + 0.3 * streak);
      } else if (mode === 1) {
        // Belts: broad affinity to the green layer's band, streaked along the flow, entrained by vortices.
        p = smoothstep(2.0, 0.3, Math.abs(Ls - gL)) * (0.35 + 0.65 * streak) * (0.5 + 0.5 * densityLo)
          + gEnv * 0.5 * cv * smoothstep(2.5, 0.8, Math.abs(Ls - gL)) * (0.4 + 0.6 * streak);
      } else if (mode === 2) {
        // Extensive: widespread but banded and textured (never a uniform blanket).
        p = smoothstep(0.18, 0.62, noise(x * 1.6, wy * 5, z * 1.6, s2 + 17) + cv * 0.35) * (0.35 + 0.65 * densityLo)
          * (0.55 + 0.45 * smoothstep(1.8, 0.3, Math.abs(Ls - gL))) * (0.75 + 0.25 * streak);
      } else if (mode === 3) {
        // Filaments: flow-stretched ridges of varying width and density (no web/lightning network).
        // Smooth (parabolic) ridge: no cusp, so filament edges stay band-limited.
        // Smooth (parabolic) ridges, long in longitude, several texels wide at 2K;
        // the medium circulation field bends them (no lattice-aligned blocks).
        const rn = noise(x * 1.5 + medium * 0.35, wy * 9 + medium * 0.5, z * 1.5 - medium * 0.35, s2 + 37) * 2 - 1, ridge = 1 - rn * rn;
        p = smoothstep(0.62, 1.0, ridge) * smoothstep(0.6 - cv * 0.2, 0.9 - cv * 0.2, noise(x * 2, wy * 8, z * 2, s2 + 41)) * (0.5 + 0.5 * densityLo);
      } else if (mode === 4) {
        // Selective: one band only, patchy along the flow.
        p = smoothstep(1.8, 0, Math.abs(Ls - gL)) * smoothstep(0.3, 0.68, noise(x * 3, wy * 12, z * 3, s2 + 31)) * (0.55 + 0.45 * densityLo) * (0.7 + 0.3 * cv);
      } else {
        // Storm-centres: green carried by the swirling cloud inside the vortices, irregular edges.
        const swirl = noise(x * 8, wy * 8, z * 8, s2 + 43);
        // Spiral arms (gArm/gEnv: arm phase averaged over the overlapping vortices).
        p = smoothstep(0.12 + 0.2 * (swirl - 0.5), 0.75, gEnv) * (0.15 + 0.85 * smoothstep(0.3, 0.75, swirl * 0.6 + densityLo * 0.5))
          * (0.3 + 0.7 * smoothstep(0.1, 0.9, gArm / Math.max(gEnv, 1e-4)));
      }
      p = clamp(p);
      if (layers.companion > 0) {
        const t = layers.companion * smoothstep(0.35, 0.65, noise(x * 3, wy * 5, z * 3, s2 + 7)) * (1 - p);
        lr += (companionLin[0] - lr) * t; lg += (companionLin[1] - lg) * t; lb += (companionLin[2] - lb) * t;
      }
      // Green pigment keeps the local cloud brightness structure (no flat fill).
      m = p * greenK;
      const gk = 0.55 + 0.9 * density;
      lr += (greenLin[0] * gk - lr) * m; lg += (greenLin[1] * gk - lg) * m; lb += (greenLin[2] * gk - lb) * m;
    }
    let hz = 0;
    if (layers.haze > 0) {
      hz = layers.haze * (0.6 + 0.4 * noise(x * 2, wy * 5, z * 2, s2 + 23));
      lr += (hazeLin[0] - lr) * hz; lg += (hazeLin[1] - lg) * hz; lb += (hazeLin[2] - lb) * hz;
    }
    // Localized emission (illustrative lore), attenuated by the haze above;
    // thresholds per morphology (GGG_EMISSION_THRESHOLDS).
    // Only green pixels evaluate emission (C-R6: no wasted work).
    let e = 0;
    if (m > 0) {
      // Emission follows the concentration and the local cloud density (soft ramp,
      // widened on coarser maps: no aliasing in the preview).
      e = clamp(smoothstep(tLo, tHi, p) * (0.55 + 0.45 * densityLo) * layers.emission * (1 - hz * 0.8));
    }
    out[offset] = Math.max(0, Math.min(255, Math.round(fastEncode(lr))));
    out[offset + 1] = Math.max(0, Math.min(255, Math.round(fastEncode(lg))));
    out[offset + 2] = Math.max(0, Math.min(255, Math.round(fastEncode(lb))));
    out[offset + 3] = 255 - Math.round(255 * e);
  };
}

export function bakeGas(spec: GasBakeSpec, width = GAS_MAP_WIDTH, height = GAS_MAP_HEIGHT): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 || width > 2048 || height > 1024) throw new RangeError('Invalid gas map size');
  const pixels = new Uint8Array(width * height * 4);
  const sample = gasSampler(spec, width);
  for (let y = 0; y < height; y++) {
    const v = y / (height - 1);
    for (let x = 0; x < width; x++) sample(x / width, v, pixels, (y * width + x) * 4);
  }
  return pixels;
}

// Share the exact CPU validation and storm seed hash with the experimental GPU baker.
export { validSpec as validGasBakeSpec, hash as gasNoiseHash };
