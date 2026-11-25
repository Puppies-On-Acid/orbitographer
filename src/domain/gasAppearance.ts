import type { Appearance } from './appearance.ts';
import type { BodyRecord } from './types.ts';
import { fnv1a32, mulberry32 } from './seededRandom.ts';
import { GAS_CLASS_PHYSICS, gasGiantModel } from './gasGiantPhysics.ts';
import type { GasClassKey, GasColumnOptics, GasGiantModel } from './gasGiantPhysics.ts';
import { fitOpticsToAlbedo } from './gasColumnShading.ts';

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
export const GAS_ART_VERSION = 'gas-families-4';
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
}

export interface GasRecipe {
  study: GasStudy;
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
    jets: 1, filaments: 1, stormSize: 1, polarOnsetDeg: null, contrast: 1, saturation: 1, lightness: 1, bloom: 0, bloomColor: null };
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

export function gasRecipe(body: BodyRecord, appearance: Appearance, address: string): GasRecipe | null {
  const selection = appearance.environment;
  if (body.kind !== 'Planet' || appearance.family !== 'gas' || !selection ||
      !/^\d+$/.test(address) || !Number.isSafeInteger(body.id) || body.id < 0) return null;
  const kind = selection.environment.planetClass;
  const fallback = kind ? GAS_CLASS_STUDIES[kind] : undefined;
  if (!fallback) return null;
  if (selection.reference && !GAS_REFERENCE_STUDIES.get(selection.reference)) return null;
  const model = gasGiantModel(body.scan);
  if (!model) return null;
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
  const toLinear = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const mid = profile.palette[1];
  const fit = model.optics ? fitOpticsToAlbedo(model.optics, [toLinear(mid[0]), toLinear(mid[1]), toLinear(mid[2])]) : null;
  return { study, seed, reference: selection.reference, bake, model, optics: fit?.optics ?? null, layerScale: fit?.scale ?? 1 };
}

/** Bake-cache identity of a spec (stable text; part of the texture key). */
export function gasSpecKey(spec: GasBakeSpec): string {
  return [spec.study, spec.noiseSeed, spec.storms, spec.jets, spec.filaments, spec.stormSize, spec.polarOnsetDeg ?? 'none',
    spec.contrast, spec.saturation, spec.lightness, spec.bloom, spec.bloomColor?.join('/') ?? 'none'].join(',');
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

function validSpec(spec: GasBakeSpec): boolean {
  const finite = [spec.noiseSeed, spec.jets, spec.filaments, spec.stormSize, spec.contrast, spec.saturation, spec.lightness, spec.bloom].every(Number.isFinite);
  return Object.hasOwn(GAS_PROFILES, spec.study) && finite && Number.isInteger(spec.storms) && spec.storms >= 0 && spec.storms <= 64 &&
    spec.jets > 0 && spec.filaments > 0 && spec.stormSize > 0 && spec.contrast > 0 && spec.bloom >= 0 && spec.bloom <= 1 &&
    (spec.polarOnsetDeg === null || (spec.polarOnsetDeg > 0 && spec.polarOnsetDeg < 90)) && (spec.bloom === 0 || spec.bloomColor !== null);
}

type Sampler = (u: number, v: number, out: Uint8Array, offset: number) => void;

/** Precompute immutable storm centres once per map, not two million times. */
function gasSampler(spec: GasBakeSpec): Sampler {
  if (!validSpec(spec)) throw new RangeError('Invalid gas recipe');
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
  const contrast = spec.contrast, saturation = spec.saturation, lightness = spec.lightness;
  const bloom = spec.bloom, bloomColor = spec.bloomColor;
  return (u, v, out, offset) => {
    const lat0 = (v - 0.5) * Math.PI;
    let lon = u * Math.PI * 2, lat = lat0;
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
    const flow = lat + polar * (broad * displacement + medium * 0.046 + small * 0.012);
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
    if (contrast !== 1) value = 0.5 + (value - 0.5) * contrast;
    // Polar regions: zonal banding gives way to isotropic turbulence and
    // packed small cyclones above the body's onset latitude (Jupiter's
    // banding ends near 60-65°). Spherical noise keeps the poles seamless.
    let hoodWeight = 0;
    if (polarOnset !== null) {
      hoodWeight = smoothstep(polarOnset - 0.1, polarOnset + 0.1, Math.abs(lat0));
      if (hoodWeight > 0) {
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
    out[offset] = Math.max(0, Math.min(255, Math.round(r)));
    out[offset + 1] = Math.max(0, Math.min(255, Math.round(g)));
    out[offset + 2] = Math.max(0, Math.min(255, Math.round(bl)));
    out[offset + 3] = 255;
  };
}

export function bakeGas(spec: GasBakeSpec, width = GAS_MAP_WIDTH, height = GAS_MAP_HEIGHT): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 || width > 2048 || height > 1024) throw new RangeError('Invalid gas map size');
  const pixels = new Uint8Array(width * height * 4);
  const sample = gasSampler(spec);
  for (let y = 0; y < height; y++) {
    const v = y / (height - 1);
    for (let x = 0; x < width; x++) sample(x / width, v, pixels, (y * width + x) * 4);
  }
  return pixels;
}
