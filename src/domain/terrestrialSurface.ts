/**
 * M3 Priority 4 — deterministic terrestrial surface bake (pure, worker-safe).
 *
 * Output maps are equirectangular, ROW 0 = SOUTH POLE (Three.js DataTexture,
 * flipY false: v = 0 at the bottom of SphereGeometry), column 0 at longitude 0.
 * Every field is evaluated on the unit-sphere direction, so there is no UV
 * seam at the date line and no pinching at the poles.
 *
 * Library detail is TRIPLANAR on the sphere direction at two scales with
 * seeded per-plane rotation/offset and mip selection by texel density, which
 * hides the 512-px tile repeat. Tiles carry structure only (luminance ratio,
 * roughness, normal): colour comes from authored zone palettes in linear light.
 * The tile normal is applied as an orientation-free perturbation in the local
 * east/north frame (scan detail has no meaningful heading at planet scale);
 * macro relief adds a height-gradient normal. Normals fade within a few
 * degrees of the poles, where the UV-derived tangent frame of the shader
 * degenerates.
 */
import type { Zone } from './terrestrialLibrary.ts';
import { ByteBudgetLru } from './byteBudgetCache.ts';
import type { CloudBakeRecipe, ChemistryCloudBake } from './atmosphericClouds.ts';
import type { Geography, Rgb, TerrestrialRecipe } from './terrestrialRecipe.ts';
import type { LayerPattern, Lineaments } from './terrestrialGeology.ts';
import { LINEAMENT_KIND, LINEAMENT_STRIDE, iceLineaments, lavaFlowLobes, provinceFrame } from './terrestrialGeology.ts';
import { CRATER_KIND, CRATER_STRIDE, craterPopulation, type CraterPopulation, type CraterRegime } from './craters.ts';
import { seeded, zonalTemperatureK } from './terrestrialRecipe.ts';

export const TERRESTRIAL_MAP_WIDTH = 2048;
export const TERRESTRIAL_MAP_HEIGHT = 1024;

// --- Tiles ------------------------------------------------------------------

interface Mip { width: number; height: number; data: Uint8Array }
export interface DetailTile { id: string; mips: Mip[] }

/** Box-filtered mip chain of an RGBA tile (down to 16 px on the short edge). */
export function prepareTile(id: string, width: number, height: number, data: Uint8Array): DetailTile {
  if (data.length !== width * height * 4) throw new RangeError('Tile must be RGBA');
  const mips: Mip[] = [{ width, height, data }];
  while (Math.min(mips[mips.length - 1].width, mips[mips.length - 1].height) > 16) {
    const src = mips[mips.length - 1], w = src.width >> 1, h = src.height >> 1;
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
      const a = ((2 * y) * src.width + 2 * x) * 4 + c, b = a + src.width * 4;
      out[(y * w + x) * 4 + c] = (src.data[a] + src.data[a + 4] + src.data[b] + src.data[b + 4] + 2) >> 2;
    }
    mips.push({ width: w, height: h, data: out });
  }
  return { id, mips };
}

/** Decoded approved composite (PNG order: TOP row = north). */
export interface BaseMaps {
  width: number;
  height: number;
  albedo: Uint8Array; albedoChannels: number;
  normal: Uint8Array; normalChannels: number;
  roughness: Uint8Array; roughnessChannels: number;
}

/** Issue #149: approved input maps, not completed body bakes. Exact decoded
 * byte accounting; a worker's serial bake owns the input until it finishes.
 * The arrays are read-only by convention: bakeOverlay allocates its outputs.
 */
export const decodedBaseBytes = (maps: BaseMaps) =>
  maps.albedo.byteLength + maps.normal.byteLength + maps.roughness.byteLength;

export class DecodedBaseCache {
  private readonly lru: ByteBudgetLru<string, BaseMaps>;
  private generation = -1;
  constructor(budgetBytes: number) {
    this.lru = new ByteBudgetLru(budgetBytes, decodedBaseBytes);
  }
  get bytes(): number { return this.lru.bytes; }
  get entries(): number { return this.lru.size; }
  /** A newer Low-clear epoch invalidates prior inputs. A demoted/stale job
   * can still finish, but cannot populate or reuse the newer epoch's cache. */
  advance(generation: number): void {
    if (generation > this.generation) {
      this.lru.clear();
      this.generation = generation;
    }
  }
  async load(key: string, generation: number, decode: () => Promise<BaseMaps>):
    Promise<{ maps: BaseMaps; hit: boolean; retained: boolean }> {
    this.advance(generation);
    const cached = generation === this.generation ? this.lru.get(key) : undefined;
    if (cached) return { maps: cached, hit: true, retained: true };
    const maps = await decode();
    // Never retain a partial/malformed triple or one from an old epoch.
    const { width, height, albedo, normal, roughness, albedoChannels, normalChannels, roughnessChannels } = maps;
    const valid = Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0 &&
      [albedoChannels, normalChannels].every(n => n === 3 || n === 4) &&
      [1, 2, 3, 4].includes(roughnessChannels) &&
      albedo.byteLength === width * height * albedoChannels &&
      normal.byteLength === width * height * normalChannels &&
      roughness.byteLength === width * height * roughnessChannels;
    if (!valid) throw new Error('Invalid decoded composite maps');
    const retained = generation === this.generation && this.lru.set(key, maps);
    return { maps, hit: false, retained };
  }
}

export interface TerrestrialBake {
  width: number;
  height: number;
  /** sRGB RGBA. */
  albedo: Uint8Array;
  /** Linear RGBA tangent normal (OpenGL, R = +u east, G = +v north). */
  normal: Uint8Array;
  /** Linear roughness in every colour channel (Three reads G). */
  roughness: Uint8Array;
  cloudWidth: number;
  cloudHeight: number;
  /** sRGB cloud colour + linear coverage alpha, or null without clouds. */
  cloud: Uint8Array | null;
  stats: { liquidFraction: number; iceFraction: number; landFraction: number; cloudFraction: number; overlayFraction: number };
}

// --- Noise --------------------------------------------------------------------

type Noise3 = (x: number, y: number, z: number) => number;
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
// Improved-Perlin gradient set (12 cube edges + 4 repeats), as lookup tables.
const GX = new Float64Array([1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0, 1, 0, -1, 0]);
const GY = new Float64Array([1, 1, -1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1]);
const GZ = new Float64Array([0, 0, 0, 0, 1, 1, -1, -1, 1, 1, -1, -1, 0, 1, 0, -1]);
/** Seeded improved-Perlin gradient noise, roughly −1..1. */
export function gradientNoise(seed: number): Noise3 {
  const perm = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(seeded(seed, i) * (i + 1));
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  const p = new Uint8Array(512);
  for (let i = 0; i < 512; i++) p[i] = perm[i & 255];
  const g = (hash: number, x: number, y: number, z: number) => { const h = hash & 15; return GX[h] * x + GY[h] * y + GZ[h] * z; };
  return (x, y, z) => {
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    x -= X; y -= Y; z -= Z;
    const xi = X & 255, yi = Y & 255, zi = Z & 255;
    const u = fade(x), v = fade(y), w = fade(z);
    const A = p[xi] + yi, AA = p[A] + zi, AB = p[A + 1] + zi;
    const B = p[xi + 1] + yi, BA = p[B] + zi, BB = p[B + 1] + zi;
    const a0 = g(p[AA], x, y, z), b0 = g(p[BA], x - 1, y, z);
    const a1 = g(p[AB], x, y - 1, z), b1 = g(p[BB], x - 1, y - 1, z);
    const a2 = g(p[AA + 1], x, y, z - 1), b2 = g(p[BA + 1], x - 1, y, z - 1);
    const a3 = g(p[AB + 1], x, y - 1, z - 1), b3 = g(p[BB + 1], x - 1, y - 1, z - 1);
    const l1 = a0 + u * (b0 - a0), l2 = a1 + u * (b1 - a1), l3 = a2 + u * (b2 - a2), l4 = a3 + u * (b3 - a3);
    const m1 = l1 + v * (l2 - l1), m2 = l3 + v * (l4 - l3);
    return m1 + w * (m2 - m1);
  };
}
function fbm(noise: Noise3, x: number, y: number, z: number, octaves: number): number {
  let sum = 0, amplitude = 1, total = 0, f = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amplitude * noise(x * f + i * 17.3, y * f - i * 9.1, z * f + i * 5.7);
    total += amplitude; amplitude *= 0.5; f *= 2.03;
  }
  return sum / total;
}

const clamp01 = (x: number) => x < 0 ? 0 : x > 1 ? 1 : x;
const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const bump = (lo: number, peak: number, hi: number, x: number) => x <= peak ? smooth(lo, peak, x) : 1 - smooth(peak, hi, x);

// --- Colour -------------------------------------------------------------------

const toLinear = (c: number) => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
const SRGB_LUT = new Uint8Array(4096);
for (let i = 0; i < 4096; i++) {
  const l = i / 4095;
  SRGB_LUT[i] = Math.round(255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055));
}
const encodeSrgb = (linear: number) => SRGB_LUT[Math.round(clamp01(linear) * 4095)];
const LINEAR_FROM_BYTE = Float32Array.from({ length: 256 }, (_, i) => toLinear(i / 255));
type Lin = [number, number, number];
const hex = (value: number): Lin => [toLinear(((value >> 16) & 255) / 255), toLinear(((value >> 8) & 255) / 255), toLinear((value & 255) / 255)];
const rgbLin = (c: Rgb): Lin => [toLinear(c[0]), toLinear(c[1]), toLinear(c[2])];
const mixLin = (a: Lin, b: Lin, t: number): Lin => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** Small hue rotation (degrees) about the grey axis: seeded vegetation variety. */
function hueRotate(c: Lin, degrees: number): Lin {
  const a = degrees * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), k = (1 - cos) / 3, s = Math.sqrt(1 / 3) * sin;
  return [
    c[0] * (cos + k) + c[1] * (k - s) + c[2] * (k + s),
    c[0] * (k + s) + c[1] * (cos + k) + c[2] * (k - s),
    c[0] * (k - s) + c[1] * (k + s) + c[2] * (cos + k)
  ].map(v => Math.max(0, v)) as Lin;
}

/**
 * Authored zone palettes (sRGB hex), chosen to read as each surface seen from
 * orbit — e.g. forest canopy dark green, not the ground-level forest floor.
 * Ammonia-world colours are an authored umber/ochre family, not scan colour.
 */
const PALETTE = {
  forestTropical: hex(0x1f3d1a), forestTemperate: hex(0x2c4724), forestBoreal: hex(0x2a3a29),
  grassland: hex(0x5a6c33), savanna: hex(0x9a8955), desert: hex(0xc9a974), rockyDesert: hex(0xa48462),
  beach: hex(0xd6c59a), wetland: hex(0x394629), tundra: hex(0x7a7865), highland: hex(0x857257),
  // Snow ~0.8, glacier ice ~0.65, sea ice ~0.6 linear albedo (fresh snow is
  // the brightest natural surface; older ice is greyer).
  mountain: hex(0x6c6258), volcanic: hex(0x353130), snow: hex(0xe6eaed), glacier: hex(0xd0dbe2),
  seaIce: hex(0xcfd8de), evaporite: hex(0xd9d0bd),
  // Contradictory airless "water" world: neutral frozen crust + fracture lineae
  // (no composition is implied by the darker fracture tone).
  crust: hex(0xb6bfc5), lineae: hex(0x7d8790),
  oceanDeep: hex(0x0a1d36), oceanMid: hex(0x123a5c), oceanShelf: hex(0x1f6079),
  nh3Lowland: hex(0x4e3c2a), nh3Highland: hex(0x6b5236), nh3Sediment: hex(0x7d6446), nh3Evaporite: hex(0x8f7f65),
  nh3Mountain: hex(0x5b4636), nh3Frost: hex(0xc9c1ad), nh3Sea: hex(0x14181b),
  // Frozen ammonia plains (cream-grey) and phase-unknown basin floors (neutral).
  nh3IcePlain: hex(0xb0aea4), nh3Basin: hex(0x5f4b38)
} as const;

interface ZoneStyle { color: Lin; rough: number; contrast: number; normal: number }

// --- Detail sampling ------------------------------------------------------------

export interface DetailSample { d: number; r: number; nx: number; ny: number }
const PIXEL_ANGLE = 2 * Math.PI / TERRESTRIAL_MAP_WIDTH;

function fetchBilinear(mip: Mip, u: number, v: number, out: Float64Array) {
  const fx = (u - Math.floor(u)) * mip.width - 0.5, fy = (v - Math.floor(v)) * mip.height - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
  const w = mip.width, h = mip.height, d = mip.data;
  const xa = ((x0 % w) + w) % w, xb = (xa + 1) % w, ya = ((y0 % h) + h) % h, yb = (ya + 1) % h;
  const i00 = (ya * w + xa) * 4, i10 = (ya * w + xb) * 4, i01 = (yb * w + xa) * 4, i11 = (yb * w + xb) * 4;
  for (let c = 0; c < 4; c++) {
    const top = d[i00 + c] + (d[i10 + c] - d[i00 + c]) * tx;
    const bottom = d[i01 + c] + (d[i11 + c] - d[i01 + c]) * tx;
    out[c] += (top + (bottom - top) * ty) * out[4];
  }
}

/** Two-scale triplanar sample of one tile at unit direction (x, y, z). */
export function makeDetailSampler(tile: DetailTile, salt: number) {
  const base = tile.mips[0], aspect = base.width / base.height;
  const scales = [2.3 + seeded(salt, 1) * 0.6, 7.1 + seeded(salt, 2) * 1.6];
  const mipFor = scales.map(s => {
    const texelsPerPixel = s * base.width * PIXEL_ANGLE;
    return tile.mips[Math.max(0, Math.min(tile.mips.length - 1, Math.round(Math.log2(Math.max(1, texelsPerPixel)))))];
  });
  // Seeded rotation and offset per scale and projection plane.
  const frames = Array.from({ length: 6 }, (_, i) => {
    const a = seeded(salt, 10 + i) * Math.PI * 2;
    return { cos: Math.cos(a), sin: Math.sin(a), du: seeded(salt, 20 + i), dv: seeded(salt, 30 + i) };
  });
  const acc = new Float64Array(5);
  const plane = (s: number, p: number, weight: number, a: number, b: number) => {
    if (weight < 0.04) return 0;
    const f = frames[s * 3 + p], scale = scales[s];
    acc[4] = weight;
    fetchBilinear(mipFor[s], (a * f.cos - b * f.sin) * scale + f.du, (a * f.sin + b * f.cos) * scale * aspect + f.dv, acc);
    return weight;
  };
  return (x: number, y: number, z: number, out: DetailSample) => {
    // Sharp (4th-power) triplanar weights keep most pixels on one plane.
    let wx = x * x, wy = y * y, wz = z * z;
    wx *= wx; wy *= wy; wz *= wz;
    const total = wx + wy + wz;
    wx /= total; wy /= total; wz /= total;
    out.d = 0; out.r = 0; out.nx = 0; out.ny = 0;
    for (let s = 0; s < 2; s++) {
      acc.fill(0);
      const used = plane(s, 0, wx, y, z) + plane(s, 1, wy, z, x) + plane(s, 2, wz, x, y);
      const share = s === 0 ? 0.55 : 0.45, k = share / used;
      out.d += k * acc[0] / 127.5;
      out.r += k * acc[1] / 255;
      out.nx += k * acc[2] / 127.5 - share;
      out.ny += k * acc[3] / 127.5 - share;
    }
  };
}

// --- Fields on a coarse grid ----------------------------------------------------

/**
 * A field on an equirectangular grid. Optional Stage 3 channels: `height`
 * (relief, same grid), `minus` (subtracted from `data` for relief, e.g.
 * troughs below ridges) and `shade` (lava-flow age).
 */
interface Grid { w: number; h: number; data: Float32Array; height?: Float32Array; minus?: Float32Array; shade?: Float32Array }
function coarseField(w: number, h: number, fn: (x: number, y: number, z: number) => number): Grid {
  const data = new Float32Array(w * h);
  for (let j = 0; j < h; j++) {
    const lat = ((j + 0.5) / h - 0.5) * Math.PI, cl = Math.cos(lat), sl = Math.sin(lat);
    for (let i = 0; i < w; i++) {
      const lon = (i + 0.5) / w * Math.PI * 2;
      data[j * w + i] = fn(cl * Math.cos(lon), sl, cl * Math.sin(lon));
    }
  }
  return { w, h, data };
}
/** Bilinear, longitude-wrapped, latitude-clamped sample at full-res (u, v). */
function sampleGrid(g: Grid, u: number, v: number): number {
  return sampleArray(g, g.data, u, v);
}
/** sampleGrid for one of a grid's channels. */
function sampleArray(g: Grid, d: Float32Array, u: number, v: number): number {
  const fx = u * g.w - 0.5, fy = Math.min(g.h - 1, Math.max(0, v * g.h - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
  const xa = ((x0 % g.w) + g.w) % g.w, xb = (xa + 1) % g.w, yb = Math.min(g.h - 1, y0 + 1);
  const w = g.w;
  const top = d[y0 * w + xa] + (d[y0 * w + xb] - d[y0 * w + xa]) * tx;
  const bottom = d[yb * w + xa] + (d[yb * w + xb] - d[yb * w + xa]) * tx;
  return top + (bottom - top) * ty;
}
/** Area-weighted quantile (cos-latitude weights): the level below which
 * `fraction` of the sphere lies. Histogram with linear in-bin interpolation;
 * 8192 bins resolve the target fraction to well under 0.1%. */
function areaQuantile(g: Grid, fraction: number): number {
  let lo = Infinity, hi = -Infinity;
  for (const value of g.data) { if (value < lo) lo = value; if (value > hi) hi = value; }
  if (!(hi > lo)) return lo;
  const bins = new Float64Array(8192), scale = (bins.length - 1) / (hi - lo);
  let total = 0;
  for (let j = 0; j < g.h; j++) {
    const weight = Math.cos(((j + 0.5) / g.h - 0.5) * Math.PI);
    for (let i = 0; i < g.w; i++) bins[Math.floor((g.data[j * g.w + i] - lo) * scale)] += weight;
    total += weight * g.w;
  }
  const target = fraction * total;
  let acc = 0;
  for (let b = 0; b < bins.length; b++) {
    if (acc + bins[b] >= target) return lo + (b + (bins[b] > 0 ? (target - acc) / bins[b] : 0)) / scale;
    acc += bins[b];
  }
  return hi;
}

// --- Bake -----------------------------------------------------------------------

export interface BakeOptions { width?: number; height?: number }

function encodeNormal(out: Uint8Array, i: number, nx: number, ny: number) {
  const nz = 1, inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
  out[i] = Math.round((nx * inv * 0.5 + 0.5) * 255);
  out[i + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
  out[i + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
  out[i + 3] = 255;
}

/** Bake one recipe. `tiles` holds every tile the recipe names that is available. */
export function bakeTerrestrial(recipe: TerrestrialRecipe, tiles: ReadonlyMap<string, DetailTile>, base: BaseMaps | null,
  options: BakeOptions = {}): TerrestrialBake {
  const width = options.width ?? TERRESTRIAL_MAP_WIDTH, height = options.height ?? TERRESTRIAL_MAP_HEIGHT;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 8 || height < 4 || width !== height * 2 || width > 4096) {
    throw new RangeError('Invalid terrestrial map size');
  }
  if (recipe.mode === 'overlay') {
    if (!base) throw new Error('Overlay recipe needs its approved composite maps');
    return bakeOverlay(recipe, tiles, base, width, height);
  }
  return bakeCompose(recipe, tiles, width, height);
}

function bakeCompose(recipe: TerrestrialRecipe, tiles: ReadonlyMap<string, DetailTile>, width: number, height: number): TerrestrialBake {
  const g = recipe.geography as Geography;
  const klass = recipe.planetClass as 'earth' | 'water' | 'ammonia';
  const seed = recipe.seed;
  const noise = gradientNoise(seed), noise2 = gradientNoise(seed ^ 0x5bd1e995), noise3 = gradientNoise(seed ^ 0x27d4eb2f);
  // Coarse geography (quarter resolution, bilinearly upsampled).
  const cw = Math.max(8, width >> 2), ch = Math.max(4, height >> 2);
  // Ammonia worlds: a few large seeded basins (irregular rims) dominate the
  // terrain instead of latitude bands; the basin floors become seas, salt
  // pans, ice plains or neutral sediment by the RECORDED phase state.
  const basins = klass !== 'ammonia' ? [] : Array.from({ length: 6 + (seed % 4) }, (_, i) => {
    const lat = Math.asin(seeded(seed, 900 + i) * 2 - 1), lon = seeded(seed, 920 + i) * Math.PI * 2;
    return { x: Math.cos(lat) * Math.cos(lon), y: Math.sin(lat), z: Math.cos(lat) * Math.sin(lon),
      radius: 0.2 + seeded(seed, 940 + i) * 0.3, depth: 0.3 + seeded(seed, 960 + i) * 0.45 };
  });
  const continent = coarseField(cw, ch, (x, y, z) => {
    const q = 1.35;
    const wx = fbm(noise2, x * q + 3.1, y * q, z * q, 3) * 0.6;
    const wy = fbm(noise2, x * q, y * q + 7.7, z * q, 3) * 0.6;
    const wz = fbm(noise2, x * q, y * q, z * q - 4.2, 3) * 0.6;
    const c = 0.85 * fbm(noise, x * 0.95 + wx, y * 0.95 + wy, z * 0.95 + wz, 5) + 0.55 * fbm(noise3, x * 0.55, y * 0.55, z * 0.55, 2);
    if (klass === 'ammonia') {
      // Sinuous ridge belts (tectonic/wrinkle ridges), not zonal stripes.
      const belt = 1 - Math.abs(fbm(noise2, x * 2.4 + wx * 0.5 + 7, y * 2.4 + wy * 0.5, z * 2.4 + wz * 0.5, 4));
      let value = 0.65 * c + 0.4 * belt ** 4;
      for (let i = 0; i < basins.length; i++) {
        const b = basins[i];
        const d = Math.acos(Math.max(-1, Math.min(1, x * b.x + y * b.y + z * b.z)));
        if (d > b.radius * 1.6) continue;
        const r = b.radius * (1 + 0.2 * fbm(noise3, x * 3 + i * 1.7, y * 3, z * 3, 2));
        if (d < r) value -= b.depth * (1 - (d / r) ** 2) ** 1.5;
        value += 0.14 * b.depth * Math.exp(-(((d - r) / (0.12 * r)) ** 2));
      }
      return value;
    }
    if (klass !== 'water') return c;
    // Water worlds: island chains are narrow ridges of a separate field.
    return 1 - Math.abs(fbm(noise3, x * 2.6 + wx, y * 2.6 + wy, z * 2.6 + wz, 4)) * 2;
  });
  const ridge = coarseField(cw, ch, (x, y, z) => {
    const r = 1 - Math.abs(fbm(noise3, x * 2.1 + 11, y * 2.1, z * 2.1 - 5, 4)) * 1.6;
    return clamp01(r) ** 3;
  });
  const moisture = coarseField(cw, ch, (x, y, z) => 0.5 + 0.55 * fbm(noise2, x * 1.9 - 13, y * 1.9 + 2, z * 1.9, 4));
  const patches = coarseField(cw, ch, (x, y, z) => 0.5 + 0.7 * fbm(noise3, x * 3.4 + 21, y * 3.4, z * 3.4 + 9, 3));
  // Water worlds: separate bathymetry so the open ocean is mostly deep.
  const bathymetry = klass === 'water' ? coarseField(cw, ch, (x, y, z) => fbm(noise, x * 1.3, y * 1.3, z * 1.3, 5)) : null;
  const bathyLow = bathymetry ? areaQuantile(bathymetry, 0.02) : 0, bathyHigh = bathymetry ? areaQuantile(bathymetry, 0.98) : 1;
  const noLand = klass === 'water' && g.islandFraction <= 0;
  const coveredFraction = klass === 'water' ? 1 - g.islandFraction : g.liquid ? g.oceanFraction : g.basinFraction;
  const level = areaQuantile(continent, coveredFraction);
  const top = areaQuantile(continent, 0.998), bottom = areaQuantile(continent, 0.002);
  const landRange = Math.max(1e-3, top - level), depthRange = Math.max(1e-3, level - bottom);

  // Zone styles.
  const veg = (c: Lin) => hueRotate(c, g.hueShift);
  const style = (color: Lin, rough: number, contrast: number, normal: number): ZoneStyle => ({ color, rough, contrast, normal });
  const S = {
    forestT: style(veg(PALETTE.forestTropical), 0.9, 0.5, 0.55), forest: style(veg(PALETTE.forestTemperate), 0.9, 0.5, 0.55),
    forestB: style(veg(PALETTE.forestBoreal), 0.9, 0.45, 0.5), grassland: style(veg(PALETTE.grassland), 0.88, 0.45, 0.45),
    savanna: style(veg(PALETTE.savanna), 0.88, 0.4, 0.45), desert: style(PALETTE.desert, 0.85, 0.35, 0.5),
    rockyDesert: style(PALETTE.rockyDesert, 0.88, 0.45, 0.65), beach: style(PALETTE.beach, 0.8, 0.3, 0.4),
    wetland: style(veg(PALETTE.wetland), 0.7, 0.45, 0.4), tundra: style(PALETTE.tundra, 0.85, 0.5, 0.55),
    highland: style(PALETTE.highland, 0.88, 0.5, 0.7), mountain: style(PALETTE.mountain, 0.9, 0.55, 0.9),
    volcanic: style(PALETTE.volcanic, 0.86, 0.55, 0.9), snow: style(PALETTE.snow, 0.55, 0.12, 0.35),
    glacier: style(PALETTE.glacier, 0.45, 0.15, 0.4), seaIce: style(PALETTE.seaIce, 0.5, 0.18, 0.3),
    evaporite: style(PALETTE.evaporite, 0.7, 0.25, 0.35),
    nLow: style(PALETTE.nh3Lowland, 0.82, 0.45, 0.55), nHigh: style(PALETTE.nh3Highland, 0.86, 0.45, 0.65),
    nSed: style(PALETTE.nh3Sediment, 0.8, 0.4, 0.5), nEvap: style(PALETTE.nh3Evaporite, 0.72, 0.3, 0.4),
    nMount: style(PALETTE.nh3Mountain, 0.9, 0.5, 0.85), nFrost: style(PALETTE.nh3Frost, 0.55, 0.15, 0.35),
    nIce: style(PALETTE.nh3IcePlain, 0.5, 0.15, 0.3), nBasin: style(PALETTE.nh3Basin, 0.86, 0.4, 0.45),
    crust: style(PALETTE.crust, 0.62, 0.2, 0.35), lineae: style(PALETTE.lineae, 0.75, 0.2, 0.35)
  };
  // Zone -> library samplers (two materials per zone mixed by a patch field).
  const samplers = new Map<Zone, Array<(x: number, y: number, z: number, out: DetailSample) => void>>();
  let salt = seed;
  for (const [zone, ids] of Object.entries(recipe.zones) as Array<[Zone, string[]]>) {
    const list = ids.map(id => tiles.get(id)).filter((t): t is DetailTile => !!t).map(tile => (DISTINCTIVE_TILES.has(tile.id) ? makeAntiTileSampler : makeDetailSampler)(tile, (salt = (salt * 1664525 + 1013904223) >>> 0)));
    if (list.length) samplers.set(zone, list);
  }

  const albedo = new Uint8Array(width * height * 4);
  const normal = new Uint8Array(width * height * 4);
  const roughness = new Uint8Array(width * height * 4);
  const elevation = new Float32Array(width * height);
  const detailN = new Float32Array(width * height * 2);
  const sample: DetailSample = { d: 1, r: 0.5, nx: 0, ny: 0 };
  const other: DetailSample = { d: 1, r: 0.5, nx: 0, ny: 0 };
  let liquidArea = 0, iceArea = 0, landArea = 0, totalArea = 0;
  const zoneW: Array<[ZoneStyle, Zone | null, number]> = [];

  for (let row = 0; row < height; row++) {
    const v = (row + 0.5) / height, lat = (v - 0.5) * Math.PI, cl = Math.cos(lat), sl = Math.sin(lat);
    const absLatDeg = Math.abs(lat) * 180 / Math.PI;
    const zonalT = g.meanK === null ? null : zonalTemperatureK(g.meanK, g.contrastK, lat);
    // Hadley-cell moisture: wet equator, dry subtropics, wetter storm tracks.
    const circulation = 0.2 * Math.exp(-((absLatDeg / 11) ** 2)) - 0.24 * Math.exp(-(((absLatDeg - 27) / 9) ** 2)) + 0.08 * Math.exp(-(((absLatDeg - 52) / 12) ** 2));
    for (let col = 0; col < width; col++) {
      const u = (col + 0.5) / width, lon = u * Math.PI * 2;
      const x = cl * Math.cos(lon), y = sl, z = cl * Math.sin(lon);
      const index = row * width + col, o = index * 4;
      const fine = fbm(noise, x * 19 + 40, y * 19, z * 19 - 40, 3);
      const e = sampleGrid(continent, u, v) + fine * (klass === 'water' ? 0.05 : 0.035);
      const h = noLand ? -1 : e - level;
      const patch = sampleGrid(patches, u, v) + fine * 0.3;
      // Temperature at this point (zonal model, lapse with relief).
      zoneW.length = 0;
      let liquidWeight = 0, liquidRough = 0;
      const color: Lin = [0, 0, 0];
      let elev = 0;
      // Ragged, not ruler-straight, ice edges: about 3 K of noise on the zonal mean.
      const temp = (lapse: number) => zonalT === null ? null : zonalT - lapse + fine * 6;
      if (h <= 0) {
        // Liquid or dry basin.
        const depth = bathymetry
          // Shoals only near islands or high bathymetry; mostly open deep ocean.
          ? Math.min(0.15 + 0.85 * clamp01((bathyHigh - sampleGrid(bathymetry, u, v)) / (bathyHigh - bathyLow)), noLand ? 1 : clamp01(-h / 0.08))
          : clamp01(-h / depthRange);
        const t = temp(0);
        if (klass === 'ammonia' && !g.liquid) {
          if (g.ammoniaState === 'dry') {
            // Dried basin: pale evaporite pan, cracked-mud margins.
            const evap = smooth(0.12, 0.45, depth) * (0.75 + 0.25 * smooth(0.3, 0.7, patch));
            zoneW.push([S.nEvap, 'evaporite', evap], [S.nSed, 'sediment', 1 - evap]);
          } else if (g.ammoniaState === 'frozen') {
            // Frozen ammonia plain with a little wind-blown sediment.
            const ice = 0.75 + 0.2 * smooth(0.3, 0.7, patch);
            zoneW.push([S.nIce, 'frost', ice], [S.nSed, 'sediment', 1 - ice]);
            iceArea += cl * ice;
          } else {
            // Phase unknown: a neutral sediment floor; neither liquid nor salt is claimed.
            zoneW.push([S.nBasin, 'sediment', 1]);
          }
          elev = -depth * 0.12;
          landArea += cl;
        } else {
          const iceK = klass === 'ammonia' ? g.landIceK : g.seaIceK;
          const crust = g.waterState === 'crust';
          const frozen = crust ? 1 : t === null || iceK === null ? 0 : smooth(iceK + 1.5, iceK - 1.5, t);
          if (frozen < 1) {
            const liquidColor = klass === 'ammonia' ? PALETTE.nh3Sea
              : depth < 0.05 ? mixLin(PALETTE.oceanShelf, PALETTE.oceanMid, smooth(0, 0.05, depth))
              : mixLin(PALETTE.oceanMid, PALETTE.oceanDeep, smooth(0.05, 0.4, depth));
            liquidWeight = 1 - frozen;
            color[0] = liquidColor[0] * liquidWeight; color[1] = liquidColor[1] * liquidWeight; color[2] = liquidColor[2] * liquidWeight;
            // Low roughness gives each star its own specular glint (GGX);
            // liquid ammonia under haze: broader, dimmer glint (no clipping).
            liquidRough = (klass === 'ammonia' ? 0.21 : 0.15) + 0.06 * clamp01(fine + 0.5);
            liquidArea += cl * liquidWeight;
          }
          if (crust) {
            // Fracture lineae on an illustrative frozen crust (no liquid drawn).
            const lineae = 0.6 * smooth(0.93, 0.985, 1 - Math.abs(fbm(noise2, x * 5 + 31, y * 5, z * 5, 3)));
            zoneW.push([S.crust, 'seaIce', 1 - lineae], [S.lineae, 'seaIce', lineae]);
            iceArea += cl;
          } else if (frozen > 0) {
            zoneW.push([klass === 'ammonia' ? S.nFrost : S.seaIce, klass === 'ammonia' ? 'frost' : 'seaIce', frozen]);
            iceArea += cl * frozen;
          }
          elev = 0;
        }
      } else {
        landArea += cl;
        const hn = clamp01(h / landRange);
        const mountain = smooth(0.42, 0.8, sampleGrid(ridge, u, v)) * smooth(0.0, 0.18, hn);
        elev = (hn * 0.4 + mountain * 0.75) * g.relief;
        const t = temp((hn * 0.3 + mountain * 0.7) * 25);
        let cold = 0, tundra = 0;
        if (t !== null && g.landIceK !== null) {
          cold = smooth(g.landIceK + 3, g.landIceK - 3, t);
          if (g.tundraK !== null) tundra = (1 - cold) * smooth(g.tundraK + 7, g.tundraK - 1, t);
        }
        if (cold > 0) iceArea += cl * cold;
        const warm = 1 - cold - tundra;
        if (klass === 'earth') {
          if (cold > 0) zoneW.push([mountain > 0.4 ? S.snow : S.glacier, mountain > 0.4 ? 'snow' : 'iceSheet', cold]);
          if (tundra > 0) zoneW.push([S.tundra, 'tundra', tundra]);
          const rock = warm * mountain;
          if (rock > 0) zoneW.push([g.volcanic && patch > 0.45 ? S.volcanic : S.mountain, g.volcanic && patch > 0.45 ? 'volcanic' : 'mountain', rock]);
          const lowWarm = warm * (1 - mountain);
          const beach = lowWarm * smooth(0.035, 0.0, hn);
          if (beach > 0) zoneW.push([S.beach, 'beach', beach]);
          const rest = lowWarm - beach;
          if (rest > 0) {
            const m = clamp01(sampleGrid(moisture, u, v) + circulation + 0.14 * Math.exp(-hn / 0.06) + g.aridity - hn * 0.15);
            const tv = t ?? 288;
            const forest = smooth(0.56, 0.7, m), desert = smooth(0.34, 0.2, m);
            const savanna = bump(0.2, 0.36, 0.5, m), grass = bump(0.38, 0.52, 0.66, m);
            const wet = forest * smooth(0.82, 0.95, m) * smooth(0.05, 0.0, hn);
            const sum = forest + desert + savanna + grass || 1;
            const forestStyle = tv > 296 ? S.forestT : tv < 280 ? S.forestB : S.forest;
            if (forest - wet > 0) zoneW.push([forestStyle, 'forest', rest * (forest - wet) / sum]);
            if (wet > 0) zoneW.push([S.wetland, 'wetland', rest * wet / sum]);
            if (grass > 0) zoneW.push([S.grassland, 'grassland', rest * grass / sum]);
            if (savanna > 0) zoneW.push([S.savanna, 'savanna', rest * savanna / sum]);
            if (desert > 0) {
              const saltFlat = desert * smooth(0.06, 0.0, hn) * smooth(0.55, 0.8, patch);
              zoneW.push([patch > 0.5 ? S.rockyDesert : S.desert, 'desert', rest * (desert - saltFlat) / sum]);
              if (saltFlat > 0) zoneW.push([S.evaporite, 'evaporite', rest * saltFlat / sum]);
            }
          }
        } else if (klass === 'water') {
          if (cold > 0) zoneW.push([S.glacier, 'iceSheet', cold]);
          const rest = 1 - cold;
          const shore = rest * smooth(0.12, 0.0, hn);
          zoneW.push([g.volcanic ? S.volcanic : S.mountain, g.volcanic ? 'volcanic' : 'island', rest - shore]);
          if (shore > 0) zoneW.push([S.beach, 'beach', shore]);
        } else {
          // Frost dusting keeps the underlying geology readable.
          if (cold > 0) zoneW.push([S.nFrost, 'frost', cold * 0.65]);
          if (cold > 0) zoneW.push([S.nHigh, 'highland', cold * 0.35]);
          const rest = 1 - cold;
          const rock = rest * mountain;
          if (rock > 0) zoneW.push([g.volcanic && patch > 0.5 ? S.volcanic : S.nMount, g.volcanic && patch > 0.5 ? 'volcanic' : 'mountain', rock]);
          const low = (rest - rock) * smooth(0.35, 0.1, hn);
          const high = rest - rock - low;
          if (high > 0) zoneW.push([S.nHigh, 'highland', high]);
          if (low > 0) zoneW.push([patch > 0.55 ? S.nSed : S.nLow, patch > 0.55 ? 'sediment' : 'lowland', low]);
        }
      }
      totalArea += cl;
      // Accumulate zone contributions (colour in linear light).
      let nx = 0, ny = 0, wsum = liquidWeight, roughSum = liquidRough * liquidWeight;
      if (liquidWeight > 0) {
        // Wind-wave micro-normals break the glint into a realistic sheen.
        nx = 0.035 * noise3(x * 70, y * 70, z * 70) * liquidWeight;
        ny = 0.035 * noise3(x * 70 + 9.5, y * 70, z * 70) * liquidWeight;
      }
      for (const [zs, zone, weight] of zoneW) {
        if (weight <= 0.002) continue;
        const list = zone ? samplers.get(zone) : undefined;
        let d = 1, r = zs.rough, dnx = 0, dny = 0;
        if (list) {
          list[0](x, y, z, sample);
          if (list.length > 1) {
            const mix = smooth(0.4, 0.6, patch);
            if (mix > 0.01) {
              list[1](x, y, z, other);
              sample.d += (other.d - sample.d) * mix; sample.r += (other.r - sample.r) * mix;
              sample.nx += (other.nx - sample.nx) * mix; sample.ny += (other.ny - sample.ny) * mix;
            }
          }
          d = sample.d; r = zs.rough * 0.55 + sample.r * 0.45; dnx = sample.nx; dny = sample.ny;
        } else {
          d = 1 + 0.35 * fine; dnx = 0; dny = 0;
        }
        const k = 1 + zs.contrast * (d - 1);
        color[0] += zs.color[0] * k * weight; color[1] += zs.color[1] * k * weight; color[2] += zs.color[2] * k * weight;
        nx += dnx * zs.normal * weight; ny += dny * zs.normal * weight;
        roughSum += r * weight; wsum += weight;
      }
      const rough = wsum > 0 ? roughSum / wsum : 0.85;
      // Gentle large-scale albedo variation breaks up uniform zones.
      const vary = 1 + 0.07 * fine + 0.05 * (patch - 0.5);
      albedo[o] = encodeSrgb(color[0] * vary); albedo[o + 1] = encodeSrgb(color[1] * vary); albedo[o + 2] = encodeSrgb(color[2] * vary); albedo[o + 3] = 255;
      const r8 = Math.round(clamp01(rough) * 255);
      roughness[o] = r8; roughness[o + 1] = r8; roughness[o + 2] = r8; roughness[o + 3] = 255;
      elevation[index] = elev;
      detailN[index * 2] = nx;
      detailN[index * 2 + 1] = ny;
    }
  }
  writeNormals(normal, elevation, detailN, width, height, 0.55);
  const cloud = recipe.clouds ? bakeClouds(recipe, width >> 1, height >> 1) : null;
  return {
    width, height, albedo, normal, roughness,
    cloudWidth: width >> 1, cloudHeight: height >> 1, cloud: cloud?.data ?? null,
    stats: {
      liquidFraction: liquidArea / totalArea, iceFraction: iceArea / totalArea, landFraction: landArea / totalArea,
      cloudFraction: cloud?.fraction ?? 0, overlayFraction: 0
    }
  };
}

/** Height-gradient relief + detail perturbation, faded near the poles. */
function writeNormals(out: Uint8Array, elevation: Float32Array, detail: Float32Array, width: number, height: number, strength: number) {
  const dLon = 2 * Math.PI / width, dLat = Math.PI / height;
  for (let row = 0; row < height; row++) {
    const lat = ((row + 0.5) / height - 0.5) * Math.PI, cl = Math.cos(lat);
    const fadePole = smooth(0.0, 0.07, cl);
    const up = Math.min(height - 1, row + 1), down = Math.max(0, row - 1);
    for (let col = 0; col < width; col++) {
      const right = (col + 1) % width, left = (col - 1 + width) % width, i = row * width + col;
      // Elevation is in units of ~1% of the radius per 1.0, for display relief.
      const dx = (elevation[row * width + right] - elevation[row * width + left]) / (2 * dLon * Math.max(cl, 0.05)) * 0.01;
      const dy = (elevation[up * width + col] - elevation[down * width + col]) / ((up - down) * dLat) * 0.01;
      const nx = (-dx * strength * 6 + detail[i * 2]) * fadePole;
      const ny = (-dy * strength * 6 + detail[i * 2 + 1]) * fadePole;
      encodeNormal(out, i * 4, nx, ny);
    }
  }
}

/**
 * Half-resolution cloud/haze layer (sRGB colour + coverage alpha).
 *
 * Multiscale structure instead of one thresholded field:
 * - weather systems: warped low-frequency noise + Hadley/storm-track belts
 *   + gentle cyclonic swirls decide WHERE cloud is;
 * - latitude regimes shape HOW it looks: clumped convective cells in the
 *   tropics, zonally stretched frontal streaks at mid-latitudes, finer open
 *   cells over the subtropics;
 * - feathered margins: a high-frequency erosion field eats into the edges;
 * - opacity follows an optical-depth proxy (distance into the cloud), so most
 *   cloud is translucent and only system cores approach full opacity;
 * - a thin, sparse cirrus veil at mid/high latitudes (Earth-like/Water only).
 * Ammonia haze uses the same machinery with weak banding, no cirrus and a
 * tan photochemical-haze tint. All terms are seeded: fully deterministic.
 */
function bakeClouds(recipe: Pick<TerrestrialRecipe, 'clouds' | 'planetClass' | 'seed'>, width: number, height: number): { data: Uint8Array; fraction: number } {
  const model = recipe.clouds!;
  const ammonia = recipe.planetClass === 'ammonia';
  const water = recipe.planetClass === 'water';

  // Illustrative, class-specific weather morphology.
  const systemScale = water ? 2.2 : 1.6;
  const cellScale = ammonia ? 8 : water ? 13 : 11;
  const cellContrast = ammonia ? 0.60 : water ? 1.10 : 0.80;
  const cellOctaves = ammonia ? 2 : 3;
  const noise = gradientNoise(recipe.seed ^ 0x68e31da4), warpNoise = gradientNoise(recipe.seed ^ 0x1b873593);
  const meso = gradientNoise(recipe.seed ^ 0x7f4a7c15), fineNoise = gradientNoise(recipe.seed ^ 0x2545f491);
  const banded = model.banding, stretch = 1 + banded * 3;
  const swirls = Array.from({ length: model.swirls }, (_, i) => {
    const hemisphere = i % 2 ? 1 : -1;
    const latDeg = ammonia ? (seeded(recipe.seed, 500 + i) - 0.5) * 120 : hemisphere * (25 + seeded(recipe.seed, 500 + i) * 40);
    const lon = seeded(recipe.seed, 600 + i) * Math.PI * 2, lat = latDeg * Math.PI / 180;
    return { x: Math.cos(lat) * Math.cos(lon), y: Math.sin(lat), z: Math.cos(lat) * Math.sin(lon),
      // Gentle twist over a broad radius bends existing cloud structure into
      // a cyclone rather than drawing a thin painted spiral.
      radius: 0.16 + seeded(recipe.seed, 700 + i) * 0.14, twist: (lat >= 0 ? 1 : -1) * (1.0 + seeded(recipe.seed, 800 + i) * 1.1) };
  });
  const n = width * height;
  const density = new Float32Array(n), cells = new Float32Array(n), erosion = new Float32Array(n), cirrus = new Float32Array(n);
  const grid: Grid = { w: width, h: height, data: density };
  const qw = Math.max(8, width >> 2), qh = Math.max(4, height >> 2);
  // Large-scale warp varies slowly: evaluate it on a quarter grid.
  const warpU = coarseField(qw, qh, (x, y, z) => fbm(warpNoise, x * 1.7, y * 1.7 * stretch, z * 1.7, 3) * 0.8);
  const warpV = coarseField(qw, qh, (x, y, z) => fbm(warpNoise, x * 1.7 + 5, y * 1.7 * stretch, z * 1.7 - 5, 3) * 0.8);
  for (let row = 0; row < height; row++) {
    const lat = ((row + 0.5) / height - 0.5) * Math.PI, cl = Math.cos(lat), latDeg = Math.abs(lat) * 180 / Math.PI;
    const belts = ammonia ? 0
      : 0.16 * Math.exp(-((latDeg / 8) ** 2)) - 0.16 * Math.exp(-(((latDeg - 25) / 8) ** 2)) + 0.12 * Math.exp(-(((latDeg - 55) / 13) ** 2));
    const tropical = ammonia ? 0.5 : Math.exp(-((latDeg / 18) ** 2));
    const frontal = ammonia ? 0.3 : Math.exp(-(((latDeg - 50) / 16) ** 2));
    const open = Math.max(0, 1 - tropical - frontal);
    for (let col = 0; col < width; col++) {
      const lon = (col + 0.5) / width * Math.PI * 2;
      let x = cl * Math.cos(lon), y = Math.sin(lat), z = cl * Math.sin(lon);
      for (const sw of swirls) {
        const dot = x * sw.x + y * sw.y + z * sw.z, dist = Math.acos(Math.max(-1, Math.min(1, dot)));
        if (dist > sw.radius * 2.5) continue;
        const angle = sw.twist * Math.exp(-((dist / sw.radius) ** 2));
        const c = Math.cos(angle), sn = Math.sin(angle);
        // Rodrigues rotation about the swirl axis.
        const cx = sw.y * z - sw.z * y, cy = sw.z * x - sw.x * z, cz = sw.x * y - sw.y * x;
        x = x * c + cx * sn + sw.x * dot * (1 - c); y = y * c + cy * sn + sw.y * dot * (1 - c); z = z * c + cz * sn + sw.z * dot * (1 - c);
      }
      const cu = (col + 0.5) / width, cv = (row + 0.5) / height;
      const wx = sampleGrid(warpU, cu, cv), wz = sampleGrid(warpV, cu, cv);
      const i = row * width + col;
      // Weather systems (where).
      const systems = fbm(
        noise,
        x * systemScale + wx,
        y * systemScale * stretch,
        z * systemScale + wz,
        3
      );

      // Class-specific clustered cloud morphology.
      // Use signed FBM peaks instead of inverted absolute-value noise:
      // zero-contour ridges produced unnatural branching cloud filaments.
      const cellNoise = fbm(
        meso,
        x * cellScale + wx,
        y * cellScale,
        z * cellScale + wz,
        cellOctaves
      );

      const cell = clamp01(0.75 + cellNoise * cellContrast);

      const streak = fbm(meso, x * 6 + wx * 2, y * 20, z * 6 + wz * 2, 2);
      density[i] = systems + belts + tropical * (cell - 0.45) * 0.45 + frontal * streak * 0.5 + open * (cell - 0.45) * 0.25;
      cells[i] = cell;
      erosion[i] = fbm(fineNoise, x * 38, y * 38, z * 38, 2);
      cirrus[i] = ammonia ? 0 : smooth(0.16, 0.42, fbm(fineNoise, x * 4 + wx, y * 16, z * 4 + wz, 3)) * (0.3 + 0.7 * frontal) * (0.25 + 0.75 * smooth(15, 45, latDeg));
    }
  }
  const threshold = areaQuantile(grid, 1 - model.coverage);
  const data = new Uint8Array(n * 4);
  const color = model.color, lane = model.laneColor;
  let covered = 0, total = 0;
  for (let row = 0; row < height; row++) {
    const cl = Math.cos(((row + 0.5) / height - 0.5) * Math.PI);
    for (let col = 0; col < width; col++) {
      const i = row * width + col;
      const m = density[i] - threshold;
      // Feathered, eroded margins; opacity from an optical-depth proxy.
      const edge = smooth(-0.07, 0.15, m + 0.08 * erosion[i]);
      const thickness = smooth(0.0, 0.38, m);
      const body = edge * (0.25 + 0.75 * thickness) * (0.82 + 0.18 * clamp01(cells[i]));
      const veil = cirrus[i] * 0.22;
      const alpha = clamp01(1 - (1 - body * model.opacity) * (1 - veil));
      const tone = clamp01(0.35 + 0.65 * thickness);
      const o = i * 4;
      data[o] = Math.round(255 * (lane[0] + (color[0] - lane[0]) * tone));
      data[o + 1] = Math.round(255 * (lane[1] + (color[1] - lane[1]) * tone));
      data[o + 2] = Math.round(255 * (lane[2] + (color[2] - lane[2]) * tone));
      data[o + 3] = Math.round(255 * alpha);
      covered += alpha * cl; total += cl;
    }
  }
  return { data, fraction: covered / total };
}

/** The worker calls this separately from the surface bake. Legacy decks retain
 * the exact Issue #79 generator, resolution, palette and alpha. */
export function bakeCloudDeck(recipe: CloudBakeRecipe): { width: number; height: number; data: Uint8Array } {
  if (recipe.kind === 'legacy') {
    const width = TERRESTRIAL_MAP_WIDTH >> 1, height = TERRESTRIAL_MAP_HEIGHT >> 1;
    return { width, height, data: bakeClouds(recipe, width, height).data };
  }
  return bakeChemistryClouds(recipe, 512, 256);
}

type DeckStyle = {
  color: readonly [number, number, number]; scale: number; stretch: number;
  detail: number; erosion: number; feather: number; density: number;
};
const DECK_STYLES: Readonly<Record<ChemistryCloudBake['species'], DeckStyle>> = {
  water: { color: [.91, .93, .96], scale: 2.1, stretch: 2.2, detail: .48, erosion: .12, feather: .19, density: 1.9 },
  methane: { color: [.91, .88, .79], scale: 4.8, stretch: 1.05, detail: .9, erosion: .08, feather: .1, density: 2.1 },
  ammonia: { color: [.95, .91, .79], scale: 2.4, stretch: 2.8, detail: .28, erosion: .1, feather: .29, density: 1.65 },
  carbondioxide: { color: [.88, .91, .96], scale: 3.4, stretch: 3.8, detail: .34, erosion: .22, feather: .22, density: 1.15 },
  sulphurdioxide: { color: [.91, .86, .75], scale: 1.9, stretch: 1.65, detail: .38, erosion: .19, feather: .24, density: 1.55 },
  nitrogen: { color: [.86, .89, .94], scale: 5.2, stretch: 2.1, detail: .48, erosion: .22, feather: .33, density: 1.1 },
  oxygen: { color: [.85, .91, .95], scale: 4.6, stretch: 1.9, detail: .5, erosion: .20, feather: .30, density: 1.18 },
  argon: { color: [.9, .9, .94], scale: 4.2, stretch: 1.15, detail: .56, erosion: .29, feather: .34, density: 1.05 }
};

function bakeChemistryClouds(recipe: ChemistryCloudBake, width: number, height: number) {
  const style = DECK_STYLES[recipe.species];
  const { zonal, regime, retrograde } = recipe.circulation;
  const noise = gradientNoise(recipe.seed ^ 0x15d31781);
  const cells = gradientNoise(recipe.seed ^ 0x37565921);
  const warp = gradientNoise(recipe.seed ^ 0x724c76cf);
  const field = new Float32Array(width * height);
  const variation = new Float32Array(field.length);
  const stretch = style.stretch * (.78 + .66 * zonal);
  const ice = recipe.phase === 'ice';
  for (let row = 0; row < height; row++) {
    const lat = ((row + .5) / height - .5) * Math.PI;
    const y = Math.sin(lat), cl = Math.cos(lat);
    const latWeight = recipe.species === 'methane' ? -.12 * (1 - y * y)
      : recipe.species === 'water' ? .12 * Math.exp(-15 * y * y) : ice ? .13 * y * y : 0;
    for (let col = 0; col < width; col++) {
      const lambda = ((col + .5) / width) * Math.PI * 2;
      const angle = lambda + (retrograde ? -1 : 1) * y * (.35 + .45 * zonal);
      const x = cl * Math.cos(angle), z = cl * Math.sin(angle);
      const bend = .65 * warp(x * 2, y * 2, z * 2);
      const base = fbm(noise, x * style.scale + bend, y * style.scale * stretch, z * style.scale - bend, 3);
      const cell = fbm(cells, x * 13 - bend, y * (ice ? 18 : 13), z * 13 + bend, 2);
      const regionality = regime === 'single-star-lock' ? .26 * warp(1.4 * x, 1.4 * y, 1.4 * z)
        : regime === 'multiple-sources' ? .1 * warp(3 * x, 3 * y, 3 * z) : 0;
      const i = row * width + col;
      field[i] = base + latWeight + cell * style.detail + regionality;
      variation[i] = warp(x * 28, y * 28, z * 28);
    }
  }
  const threshold = areaQuantile({ w: width, h: height, data: field }, 1 - recipe.coverage);
  const data = new Uint8Array(field.length * 4);
  for (let i = 0; i < field.length; i++) {
    const margin = field[i] - threshold + variation[i] * style.erosion;
    const edge = smooth(-style.feather * .35, style.feather, margin);
    const core = smooth(0, .45, margin);
    const alpha = (1 - Math.exp(-style.density * edge * (.24 + .76 * core))) * recipe.opacity;
    const tone = .78 + .22 * core;
    data[i * 4] = Math.round(255 * style.color[0] * tone);
    data[i * 4 + 1] = Math.round(255 * style.color[1] * tone);
    data[i * 4 + 2] = Math.round(255 * style.color[2] * tone);
    data[i * 4 + 3] = Math.round(255 * alpha);
  }
  return { width, height, data };
}

// --- Worker tile memory (Stage 3) -------------------------------------------------

/**
 * Decoded library tiles a bake worker keeps between bakes. Catalog v2 has 29
 * tiles (≈ 1.4 MiB each with mips); without a bound a long session decodes
 * all of them in every worker. 16 covers the largest single recipe.
 */
export const MAX_DECODED_TILES = 16;
/**
 * Least-recently-used bound on a decoded-tile map (insertion order =
 * recency; callers re-insert on use). Tiles of the bake in flight (`keep`)
 * are never evicted, so one recipe always has all its tiles.
 */
export function boundTileCache<T>(cache: Map<string, T>, keep: ReadonlySet<string>, max = MAX_DECODED_TILES): string[] {
  const evicted: string[] = [];
  for (const id of [...cache.keys()]) {
    if (cache.size <= max) break;
    if (keep.has(id)) continue;
    cache.delete(id);
    evicted.push(id);
  }
  return evicted;
}

// --- Stage 3 geology fields -------------------------------------------------------

/** Library-v2 tiles with large distinctive features: always sampled with anti-tiling. */
export const DISTINCTIVE_TILES: ReadonlySet<string> = new Set([
  'icelandic_lava_flow_rock_tbhoebfp', 'rippled_lava_rock_vlzheg0n', 'sulphur_rock_vmijee1g', 'desert_outback_rocky06_xiqgafr'
]);

/**
 * Stochastic anti-tiling: two independently rotated/offset triplanar samples
 * of the same tile, blended by a low-frequency field with a variance-preserving
 * weight (detail and normal contrast are kept, not averaged away). Used for
 * distinctive tiles whose large features would otherwise repeat visibly.
 */
export function makeAntiTileSampler(tile: DetailTile, salt: number) {
  const a = makeDetailSampler(tile, salt), b = makeDetailSampler(tile, (salt ^ 0x5f3759df) >>> 0);
  const field = gradientNoise((salt ^ 0x1b873593) >>> 0);
  const sa: DetailSample = { d: 1, r: 0.5, nx: 0, ny: 0 }, sb: DetailSample = { d: 1, r: 0.5, nx: 0, ny: 0 };
  return (x: number, y: number, z: number, out: DetailSample) => {
    const w = clamp01(0.5 + 1.8 * fbm(field, x * 3.1, y * 3.1, z * 3.1, 3));
    // Outside the blend zones one sample is exact (and half the cost).
    if (w <= 0) { a(x, y, z, out); return; }
    if (w >= 1) { b(x, y, z, out); return; }
    a(x, y, z, sa); b(x, y, z, sb);
    const wa = 1 - w, wb = w, norm = 1 / Math.sqrt(wa * wa + wb * wb);
    out.d = 1 + ((sa.d - 1) * wa + (sb.d - 1) * wb) * norm;
    out.r = sa.r * wa + sb.r * wb;
    out.nx = (sa.nx * wa + sb.nx * wb) * norm;
    out.ny = (sa.ny * wa + sb.ny * wb) * norm;
  };
}

const dot3 = (x: number, y: number, z: number, p: { x: number; y: number; z: number }) => x * p.x + y * p.y + z * p.z;
const angle = (cos: number) => Math.acos(Math.max(-1, Math.min(1, cos)));
/** Smooth compact ridge profile: 1 at x = 0, 0 (with zero slope) at |x| >= 1. */
const ridgeProfile = (x: number) => { if (x >= 1) return 0; const q = 1 - x * x; return q * q; };

/** Rasterised ice lineaments shared by a body's 'ridge' and 'trough' layers (full bake resolution). */
interface LineamentRaster { ridge: Float32Array; trough: Float32Array }

/**
 * Mask grid (0..1) of a Stage 3 layer pattern, with optional relief and age
 * channels. Geometry comes from terrestrialGeology.ts; noise only perturbs
 * outlines. Broad fields use a quarter-resolution grid, lava flows half
 * resolution, and lineaments are splatted at full resolution (thin and
 * sparse, so cheap); all are bilinearly sampled at full resolution.
 */
function patternGrid(pattern: LayerPattern, width: number, height: number, salt: number, networks: Map<string, LineamentRaster>): Grid {
  const noise = gradientNoise((salt ^ 0x68e31da4) >>> 0);
  const quarter = [Math.max(8, width >> 2), Math.max(4, height >> 2)] as const;
  const half = [Math.max(8, width >> 1), Math.max(4, height >> 1)] as const;
  switch (pattern.type) {
    case 'lavaFlows':
      return flowGrid(pattern, half[0], half[1], noise);
    case 'maficPlains':
      // Low-lying plains whose margins embay the surrounding terrain: broad
      // lobes plus finer embayments, so neighbouring provinces merge naturally.
      return coarseField(quarter[0], quarter[1], (x, y, z) => {
        let best = 0;
        for (const p of pattern.provinces) {
          const t0 = angle(dot3(x, y, z, p)) / (p.radius * pattern.extent);
          if (t0 > 1.6) continue;
          const t = t0 + 0.3 * fbm(noise, x * 3.5, y * 3.5, z * 3.5, 4) + 0.08 * fbm(noise, x * 13 + 7, y * 13, z * 13, 3);
          best = Math.max(best, 1 - smooth(0.78, 0.95, t));
        }
        // Interior mottling baked into the coarse grid (no per-pixel breakup).
        return best > 0 ? best * (0.72 + 0.28 * smooth(-0.3, 0.3, fbm(noise, x * 6 + 2, y * 6, z * 6, 2))) : 0;
      });
    case 'mantle':
      // Fine pyroclastics thinning outward from the vents (a gradient, not a ring).
      return coarseField(quarter[0], quarter[1], (x, y, z) => {
        let best = 0;
        for (const p of pattern.provinces) {
          const t0 = angle(dot3(x, y, z, p)) / (p.radius * pattern.extent);
          if (t0 > 1.5) continue;
          const t = t0 + 0.2 * fbm(noise, x * 4.5 + 11, y * 4.5, z * 4.5, 3);
          best = Math.max(best, 0.8 * (1 - smooth(0.25, 1, t)));
        }
        return best > 0 ? best * (0.72 + 0.28 * smooth(-0.3, 0.3, fbm(noise, x * 6 - 4, y * 6, z * 6, 2))) : 0;
      });
    case 'smoothPlains':
      return coarseField(quarter[0], quarter[1], (x, y, z) => {
        let best = 0;
        for (const p of pattern.provinces) {
          const t0 = angle(dot3(x, y, z, p)) / p.radius;
          if (t0 > 1.6) continue;
          const t = t0 + 0.22 * fbm(noise, x * 3.2, y * 3.2, z * 3.2, 3);
          best = Math.max(best, 1 - smooth(0.85, 1, t));
        }
        return best;
      });
    case 'ventField': {
      const spots = coarseField(quarter[0], quarter[1], (x, y, z) => fbm(noise, x * 14, y * 14, z * 14, 3));
      const level = areaQuantile(spots, 0.6);
      for (let j = 0; j < spots.h; j++) {
        const lat = ((j + 0.5) / spots.h - 0.5) * Math.PI, cl = Math.cos(lat), sl = Math.sin(lat);
        for (let i = 0; i < spots.w; i++) {
          const lon = (i + 0.5) / spots.w * Math.PI * 2, x = cl * Math.cos(lon), y = sl, z = cl * Math.sin(lon);
          let zone = 0;
          for (const p of pattern.provinces) zone = Math.max(zone, 1 - smooth(0.7, 1, angle(dot3(x, y, z, p)) / p.radius));
          const k = j * spots.w + i;
          spots.data[k] = zone * smooth(level - 0.04, level + 0.08, spots.data[k]);
        }
      }
      return spots;
    }
    case 'regional':
      return coarseField(Math.max(8, width >> 3), Math.max(4, height >> 3),
        (x, y, z) => fbm(noise, x * pattern.frequency, y * pattern.frequency, z * pattern.frequency, 5));
    case 'lineaments': {
      const key = JSON.stringify([pattern.seed, pattern.style, pattern.regions, pattern.plains]);
      let raster = networks.get(key);
      if (!raster) {
        raster = rasterLineaments(iceLineaments(pattern.seed, pattern.style, pattern.regions, pattern.plains), width, height);
        networks.set(key, raster);
      }
      // The ridge channel carries the network's relief (ridges minus troughs).
      return pattern.channel === 'ridge' ? { w: width, h: height, data: raster.ridge, minus: raster.trough } : { w: width, h: height, data: raster.trough };
    }
  }
}

/**
 * Solidified flow lobes (lavaFlowLobes) on a half-resolution grid:
 * `data` = coverage, `height` = stacked lobe thickness with steep fronts and
 * faint transverse pressure ridges (convex downflow), `shade` = age of the
 * uppermost lobe (0 oldest … 1 youngest).
 */
function flowGrid(pattern: Extract<LayerPattern, { type: 'lavaFlows' }>, w: number, h: number, noise: Noise3): Grid {
  const lobes = lavaFlowLobes(pattern.seed, pattern.provinces, pattern.metallic);
  const frames = pattern.provinces.map(p => provinceFrame(p));
  const own = frames.map((_, index) => lobes.filter(l => l.province === index));
  const cosReach = own.map(list => Math.cos(Math.min(1.4, Math.atan(list.reduce((r, l) =>
    Math.max(r, Math.hypot(l.ox, l.oy) + l.length * 1.3 + l.width * 2), 0)))));
  const data = new Float32Array(w * h), heights = new Float32Array(w * h), shade = new Float32Array(w * h);
  for (let j = 0; j < h; j++) {
    const lat = ((j + 0.5) / h - 0.5) * Math.PI, cl = Math.cos(lat), y = Math.sin(lat);
    for (let i = 0; i < w; i++) {
      const lon = (i + 0.5) / w * Math.PI * 2, x = cl * Math.cos(lon), z = cl * Math.sin(lon);
      let cover = 0, thickness = 0, age = 0, n1 = NaN, n2 = 0, n3 = 0;
      for (let p = 0; p < frames.length; p++) {
        const { c, e1, e2 } = frames[p];
        const cd = x * c[0] + y * c[1] + z * c[2];
        if (cd < cosReach[p]) continue;
        const qx = (x * e1[0] + y * e1[1] + z * e1[2]) / cd, qy = (x * e2[0] + y * e2[1] + z * e2[2]) / cd;
        for (const l of own[p]) {
          const rx = qx - l.ox, ry = qy - l.oy, s = rx * l.dx + ry * l.dy;
          if (s < -l.width || s > l.length * 1.3) continue;
          const cp = Math.cos(l.phase), sp = Math.sin(l.phase);
          // Gentle bend plus a meander of ~0.35 lobe widths along the flow.
          const across = ry * l.dx - rx * l.dy - 0.5 * l.bend * s * s - 0.35 * l.width * Math.sin(s / l.length * 7 + l.phase);
          if (Math.abs(across) > l.width * 1.8) continue;
          // Margin noise only where a lobe can be (lazy: most of the reach cap is bare).
          if (Number.isNaN(n1)) {
            n1 = fbm(noise, x * 11, y * 11, z * 11, 3);
            n2 = fbm(noise, x * 11 + 31, y * 11 + 17, z * 11 - 5, 3);
            n3 = fbm(noise, x * 34 + 3, y * 34 - 9, z * 34 + 13, 2);
          }
          // Irregular margins and a lobate, digitate front.
          // Narrower near the vent, a lobate toe near the front.
          const half = l.width * (0.6 + 0.4 * smooth(-0.05 * l.length, 0.35 * l.length, s) + 0.3 * smooth(0.65 * l.length, 0.95 * l.length, s)) *
            (1 + 0.28 * (n1 * cp + n2 * sp) + 0.22 * n3);
          // Rounded tongue tip and source end; noise adds toes to the front.
          const r2 = (across / l.width) * (across / l.width);
          const front = l.length * (1 + 0.14 * (n2 * cp - n1 * sp)) + l.width * (0.35 * n3 - 0.8 * r2);
          const edge = Math.min(half - Math.abs(across), front - s, s + l.width * (0.5 - 0.5 * r2)) / l.width;
          if (edge <= 0) continue;
          const m = smooth(0, 0.2, edge);
          const ripple = 0.1 * smooth(0.3 * l.length, 0.75 * l.length, s) *
            Math.cos((s + 0.9 * across * across / l.width) / (0.45 * l.width) * Math.PI * 2);
          cover = Math.max(cover, m * (1 - l.mantle));
          thickness += m * l.thickness * (0.6 + ripple);
          if (m > 0.5) age = l.age; // lobes are in emplacement order: the last one on top
        }
      }
      const k = j * w + i;
      data[k] = cover; heights[k] = thickness; shade[k] = age;
    }
  }
  return { w, h, data, height: heights, shade };
}

/**
 * Splat the lineament segments into full-resolution ridge and trough
 * channels. Each texel near a segment takes the profile of its distance to
 * the segment's chord; channels combine by maximum (idempotent, so joints
 * between consecutive segments do not double up, and crossings stay clean).
 */
function rasterLineaments(network: Lineaments, width: number, height: number): LineamentRaster {
  const ridge = new Float32Array(width * height), trough = new Float32Array(width * height);
  const cosLon = new Float64Array(width), sinLon = new Float64Array(width);
  for (let i = 0; i < width; i++) { const lon = (i + 0.5) / width * Math.PI * 2; cosLon[i] = Math.cos(lon); sinLon[i] = Math.sin(lon); }
  const rowScale = height / Math.PI, colScale = width / (Math.PI * 2), d = network.data;
  // Band limit: no profile (or ridge core) narrower than ~1.5 texels, so thin
  // lines do not alias into serrated relief at any bake resolution.
  const texel = Math.PI * 2 / width, minHalf = 2.2 * texel, minCore = 1.5 * texel;
  for (let k = 0; k < network.count; k++) {
    const o = k * LINEAMENT_STRIDE;
    const ax = d[o], ay = d[o + 1], az = d[o + 2], bx = d[o + 3], by = d[o + 4], bz = d[o + 5];
    const wa = d[o + 6], wb = d[o + 7], ha = d[o + 8], hb = d[o + 9], kind = d[o + 10];
    if (ha <= 0 && hb <= 0) continue;
    const support = Math.max(wa, wb, minHalf) * (kind === LINEAMENT_KIND.fissure ? 1.25 : 1.02);
    const latA = Math.asin(ay), latB = Math.asin(by);
    const lonA = Math.atan2(az, ax);
    let lonB = Math.atan2(bz, bx);
    if (lonB - lonA > Math.PI) lonB -= Math.PI * 2; else if (lonA - lonB > Math.PI) lonB += Math.PI * 2;
    const latMin = Math.min(latA, latB) - support, latMax = Math.max(latA, latB) + support;
    const polar = Math.max(Math.abs(latMin), Math.abs(latMax));
    const lonPad = polar > 1.45 ? Math.PI : support / Math.max(0.05, Math.cos(polar));
    const rowMin = Math.max(0, Math.floor((latMin + Math.PI / 2) * rowScale - 0.5));
    const rowMax = Math.min(height - 1, Math.ceil((latMax + Math.PI / 2) * rowScale - 0.5));
    let colMin = Math.floor((Math.min(lonA, lonB) - lonPad) * colScale - 0.5), colMax = Math.ceil((Math.max(lonA, lonB) + lonPad) * colScale - 0.5);
    if (colMax - colMin >= width) { colMin = 0; colMax = width - 1; }
    const ex = bx - ax, ey = by - ay, ez = bz - az, len2 = ex * ex + ey * ey + ez * ez || 1e-12;
    for (let row = rowMin; row <= rowMax; row++) {
      const lat = ((row + 0.5) / height - 0.5) * Math.PI, cl = Math.cos(lat), py = Math.sin(lat);
      for (let col = colMin; col <= colMax; col++) {
        const wrapped = ((col % width) + width) % width;
        const px = cl * cosLon[wrapped], pz = cl * sinLon[wrapped];
        const t = Math.max(0, Math.min(1, ((px - ax) * ex + (py - ay) * ey + (pz - az) * ez) / len2));
        const dx = px - ax - ex * t, dy = py - ay - ey * t, dz = pz - az - ez * t;
        const half = Math.max(minHalf, wa + (wb - wa) * t), dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist >= half * 1.25) continue;
        const lift = ha + (hb - ha) * t;
        if (lift <= 0) continue;
        const x = dist / half;
        let up = 0, down = 0;
        if (kind === LINEAMENT_KIND.ridge) up = lift * ridgeProfile(x);
        else if (kind === LINEAMENT_KIND.doubleRidge) { up = lift * ridgeProfile(dist / Math.max(minCore, 0.42 * half)); down = 0.55 * lift * ridgeProfile(x); } // bright core, dark margins (triple band)
        else if (kind === LINEAMENT_KIND.trough) down = lift * ridgeProfile(x);
        else { down = lift * ridgeProfile(dist / Math.max(minCore, 0.5 * half)); up = 0.45 * lift * ridgeProfile(Math.abs(x - 0.78) / 0.42); }
        const idx = row * width + wrapped;
        if (up > ridge[idx]) ridge[idx] = up;
        if (down > trough[idx]) trough[idx] = down;
      }
    }
  }
  return { ridge, trough };
}

/** Approved composite + recorded-condition overlays. */
function bakeOverlay(recipe: TerrestrialRecipe, tiles: ReadonlyMap<string, DetailTile>, base: BaseMaps, width: number, height: number): TerrestrialBake {
  const variant = (recipe.seed >>> 8) % 3;
  const albedo = new Uint8Array(width * height * 4), normal = new Uint8Array(width * height * 4), roughness = new Uint8Array(width * height * 4);
  const networks = new Map<string, LineamentRaster>();
  const layers = recipe.overlays.map((overlay, index) => {
    const salt = 9001 + variant * 31 + index * 7;
    const field = gradientNoise(salt), breakup = gradientNoise(salt ^ 0x3c6ef372);
    const pattern = overlay.pattern;
    let grid: Grid, level = 0;
    if (!pattern || pattern.type === 'regional') {
      // Original noise patches (Stage 1 vents used a higher frequency); a
      // Stage 3 'regional' pattern is the same patch logic at its own frequency.
      const frequency = pattern ? pattern.frequency : overlay.kind === 'vent' ? 6.5 : 2.4;
      grid = pattern ? patternGrid(pattern, width, height, salt, networks)
        : coarseField(Math.max(8, width >> 3), Math.max(4, height >> 3), (x, y, z) => fbm(field, x * frequency, y * frequency, z * frequency, 5));
      level = overlay.kind === 'frost' ? 0 : areaQuantile(grid, 1 - overlay.coverage);
    } else grid = patternGrid(pattern, width, height, salt, networks);
    const make = overlay.antiTile ? makeAntiTileSampler : makeDetailSampler;
    const samplers = overlay.materials.map(id => tiles.get(id)).filter((t): t is DetailTile => !!t).map((t, k) => make(t, salt + k));
    return { overlay, grid, level, breakup, samplers, color: rgbLin(overlay.color), color2: overlay.color2 ? rgbLin(overlay.color2) : null,
      structured: !!pattern && pattern.type !== 'regional',
      // Layers whose grid already carries its own interior variation skip the per-pixel breakup.
      mottled: !!pattern && (pattern.type === 'maficPlains' || pattern.type === 'mantle') };
  });
  // Stage 4 craters: rasterised first and applied to the composite BEFORE
  // the Stage 1-3 layers, so lava flows, mafic plains and resurfaced ice
  // overprint them. Their relief seeds the shared height field.
  const craters = recipe.craters ? rasterCraters(craterPopulation(recipe.craters), recipe.craters, width, height) : null;
  const craterSampler = craters && recipe.craters!.materials.length
    ? (() => { const t = tiles.get(recipe.craters!.materials[0]); return t ? makeDetailSampler(t, 7717 + variant) : null; })() : null;
  const craterSample: DetailSample = { d: 1, r: 0.5, nx: 0, ny: 0 };
  // Stage 3 relief: a full-resolution height field from the structured
  // layers, turned into a normal perturbation below. Recipes without relief
  // layers or craters skip it entirely (their bake is unchanged).
  const relief = layers.filter(layer => layer.overlay.relief);
  let heights: Float32Array | null = craters ? craters.relief : null;
  if (relief.length) {
    heights ??= new Float32Array(width * height);
    for (let row = 0; row < height; row++) {
      const v = (row + 0.5) / height;
      for (let col = 0; col < width; col++) {
        const u = (col + 0.5) / width;
        let h = 0;
        for (const layer of relief) {
          const g = layer.grid, i = row * width + col, exact = g.w === width && g.h === height;
          const value = g.height ? (exact ? g.height[i] : sampleArray(g, g.height, u, v))
            : g.minus ? (exact ? g.data[i] - g.minus[i] : sampleGrid(g, u, v) - sampleArray(g, g.minus, u, v))
            : exact ? g.data[i] : sampleGrid(g, u, v);
          h += value * layer.overlay.relief!;
        }
        heights[row * width + col] += h;
      }
    }
  }
  // Relief slope per texel scaled to the 2048-wide reference, so a feature
  // tilts normals equally at every bake resolution.
  const RELIEF_NORMAL = 1.6 * width / 2048;
  const sample: DetailSample = { d: 1, r: 0.5, nx: 0, ny: 0 };
  let covered = 0, total = 0;
  const sx = base.width / width, sy = base.height / height;
  for (let row = 0; row < height; row++) {
    const v = (row + 0.5) / height, lat = (v - 0.5) * Math.PI, cl = Math.cos(lat), sl = Math.sin(lat), absLat = Math.abs(lat) * 180 / Math.PI;
    // PNG rows are stored north-first; output rows are south-first.
    const baseRow = Math.min(base.height - 1, Math.floor((height - 1 - row) * sy));
    const poleFade = 1 - smooth(82, 88, absLat), eastScale = 1 / Math.max(0.2, cl);
    for (let col = 0; col < width; col++) {
      const u = (col + 0.5) / width, lon = u * Math.PI * 2;
      const x = cl * Math.cos(lon), y = sl, z = cl * Math.sin(lon);
      const bi = baseRow * base.width + Math.min(base.width - 1, Math.floor(col * sx));
      let r = LINEAR_FROM_BYTE[base.albedo[bi * base.albedoChannels]];
      let gch = LINEAR_FROM_BYTE[base.albedo[bi * base.albedoChannels + 1]];
      let b = LINEAR_FROM_BYTE[base.albedo[bi * base.albedoChannels + 2]];
      let nx = base.normal[bi * base.normalChannels] / 127.5 - 1, ny = base.normal[bi * base.normalChannels + 1] / 127.5 - 1;
      let rough = base.roughness[bi * base.roughnessChannels] / 255;
      let any = 0;
      if (craters) {
        const ci = row * width + col, g = craters.gain[ci], e = craters.ejecta[ci] / 255;
        if (g !== 1) { r *= g; gch *= g; b *= g; any = 0.003; }
        if (e > 0) {
          // Brecciated ejecta: coarse rubble detail and roughness (library tile, colourless).
          // Breccia detail only where the blanket is visible (thin fringes need no tile sample).
          if (craterSampler && e >= 0.08) {
            craterSampler(x, y, z, craterSample);
            const k = 1 + 0.55 * e * (craterSample.d - 1);
            r *= k; gch *= k; b *= k;
            nx += craterSample.nx * 0.5 * e; ny += craterSample.ny * 0.5 * e;
          }
          rough = Math.min(1, rough + 0.12 * e);
          any = 0.003;
        }
      }
      for (const layer of layers) {
        const o = layer.overlay;
        let mask: number;
        if (o.kind === 'frost') {
          const edge = (o.latitudeDeg ?? 90) - 6 * fbm(layer.breakup, x * 3, y * 3, z * 3, 3);
          mask = smooth(edge - 3, edge + 5, absLat) * (0.55 + 0.45 * smooth(-0.2, 0.3, fbm(layer.breakup, x * 9, y * 9, z * 9, 3)));
        } else if (layer.structured) {
          mask = Math.min(1, sampleGrid(layer.grid, u, v));
          if (mask <= 0.002) continue;
          if (!layer.mottled && o.kind !== 'fracture' && o.kind !== 'ridge' && o.kind !== 'lavaFlow') mask *= 0.7 + 0.3 * smooth(-0.3, 0.3, fbm(layer.breakup, x * 6, y * 6, z * 6, 2));
        } else {
          const coarse = sampleGrid(layer.grid, u, v);
          // Exact early-out: |fbm| <= ~1.04 for this improved-Perlin noise, so
          // below this the mask is exactly 0 (Stage 3 performance; output unchanged).
          if (coarse + 0.066 < layer.level - 0.05) continue;
          const field = coarse + 0.06 * fbm(layer.breakup, x * 14, y * 14, z * 14, 3);
          mask = smooth(layer.level - 0.05, layer.level + 0.1, field) * (0.5 + 0.35 * smooth(-0.3, 0.3, fbm(layer.breakup, x * 6, y * 6, z * 6, 2)));
        }
        if (mask <= 0.002) continue;
        any = Math.max(any, mask);
        let d = 1, tr = rough, tnx = 0, tny = 0;
        if (layer.samplers.length) {
          layer.samplers[0](x, y, z, sample);
          d = sample.d; tr = sample.r; tnx = sample.nx; tny = sample.ny;
        }
        if (o.roughness !== undefined) tr *= o.roughness;
        let k = 1 + (o.contrast ?? 0.4) * (d - 1);
        if (layer.grid.shade) {
          // Lava-flow age: younger lobes darker and rougher, older ones paler and smoother.
          const age = sampleArray(layer.grid, layer.grid.shade, u, v);
          k *= 1.12 - 0.26 * age;
          tr *= 0.9 + 0.2 * age;
        }
        const tint = o.baseTint;
        let lr = layer.color[0], lg = layer.color[1], lb = layer.color[2];
        if (layer.color2) {
          const m2 = smooth(-0.25, 0.25, fbm(layer.breakup, x * 2.2 + 5, y * 2.2, z * 2.2, 3));
          lr += (layer.color2[0] - lr) * m2; lg += (layer.color2[1] - lg) * m2; lb += (layer.color2[2] - lb) * m2;
        }
        const cr = (lr * (1 - tint) + r * tint) * k, cg = (lg * (1 - tint) + gch * tint) * k, cb = (lb * (1 - tint) + b * tint) * k;
        r += (cr - r) * mask; gch += (cg - gch) * mask; b += (cb - b) * mask;
        rough += (tr - rough) * mask;
        nx += (tnx * 0.6 - nx) * mask * 0.7; ny += (tny * 0.6 - ny) * mask * 0.7;
      }
      if (heights) {
        // Height gradient (east/north per radian of arc) tilts the normal away from the slope.
        const east = heights[row * width + (col + 1) % width] - heights[row * width + (col + width - 1) % width];
        const north = heights[Math.min(height - 1, row + 1) * width + col] - heights[Math.max(0, row - 1) * width + col];
        const gx = east * 0.5 * eastScale * RELIEF_NORMAL * poleFade, gy = north * 0.5 * RELIEF_NORMAL * poleFade;
        if (Math.abs(gx) + Math.abs(gy) > 1e-4) {
          nx -= gx; ny -= gy;
          any = Math.max(any, 0.003);
        }
      }
      covered += any * cl; total += cl;
      const oi = (row * width + col) * 4;
      if (any <= 0.002) {
        // No recorded-condition overlay here: the approved composite, byte for byte.
        for (let c = 0; c < 3; c++) {
          albedo[oi + c] = base.albedo[bi * base.albedoChannels + c];
          normal[oi + c] = base.normal[bi * base.normalChannels + c];
          roughness[oi + c] = base.roughness[bi * base.roughnessChannels];
        }
        albedo[oi + 3] = 255; normal[oi + 3] = 255; roughness[oi + 3] = 255;
        continue;
      }
      albedo[oi] = encodeSrgb(r); albedo[oi + 1] = encodeSrgb(gch); albedo[oi + 2] = encodeSrgb(b); albedo[oi + 3] = 255;
      if (craters) {
        // Stage 4 (terrestrial-s4-2): the ×3.5 crater relief pushed wall normals
        // past 60° (tangent sums >= 1 saturate at 90°), and without
        // self-shadowing such walls light up deep in the night side. A soft
        // knee keeps tilts below CRATER_TILT_KNEE unchanged (all Stage 3 relief
        // p99.9 ≈ 29°) and approaches CRATER_TILT_CAP; only crater bakes.
        const m = Math.hypot(nx, ny);
        if (m > TILT_KNEE) {
          const t = TILT_KNEE + (TILT_CAP - TILT_KNEE) * Math.tanh((m - TILT_KNEE) / (TILT_CAP - TILT_KNEE));
          nx *= t / m; ny *= t / m;
        }
      }
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)) || 1;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      normal[oi] = Math.round((nx * inv * 0.5 + 0.5) * 255); normal[oi + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      normal[oi + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255); normal[oi + 3] = 255;
      const r8 = Math.round(clamp01(rough) * 255);
      roughness[oi] = r8; roughness[oi + 1] = r8; roughness[oi + 2] = r8; roughness[oi + 3] = 255;
    }
  }
  return { width, height, albedo, normal, roughness, cloudWidth: 0, cloudHeight: 0, cloud: null,
    stats: { liquidFraction: 0, iceFraction: 0, landFraction: 1, cloudFraction: 0, overlayFraction: covered / total } };
}

// --- Stage 4 impact craters -------------------------------------------------------

/** Normal tilt (degrees) below which crater bakes keep the summed relief unchanged. */
export const CRATER_TILT_KNEE = 28;
/** Asymptotic normal tilt (degrees) of crater bakes: limits night-side wall glints. */
export const CRATER_TILT_CAP = 45;
const TILT_KNEE = Math.sin(CRATER_TILT_KNEE * Math.PI / 180), TILT_CAP = Math.sin(CRATER_TILT_CAP * Math.PI / 180);

/** Rasterised craters: relief (shared heights units), albedo gain, ejecta/breccia mask. */
interface CraterRaster { relief: Float32Array; gain: Float32Array; ejecta: Uint8Array }

/** Reference texel angle: crater relief is stored as (z / body radius) / REF_TEXEL. */
const REF_TEXEL = Math.PI * 2 / 2048;
/**
 * Illustrative vertical exaggeration of crater relief: craters of a few
 * texels would otherwise be invisible at planetary scale (documented display
 * choice; crater geometry ratios are unchanged).
 */
export const CRATER_RELIEF_EXAGGERATION = 3.5;
const hash01 = (a: number, b: number) => {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + 0x632be5ab, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); return ((h ^ (h >>> 12)) >>> 0) / 4294967296;
};

/**
 * Splat every crater (oldest first, so younger craters overprint older rims
 * and floors) into full-resolution channels. Profiles follow
 * terrestrialGeology-style unit geometry: ρ = angular distance / crater
 * radius, z in units of the crater diameter. Rims are irregular (harmonics
 * 3–7), ejecta blankets lobate, rays narrow and mottled; small craters are
 * band-limited to ≈ 1.3 texels so they never alias.
 */
function rasterCraters(pop: CraterPopulation, regime: CraterRegime, width: number, height: number): CraterRaster {
  const relief = new Float32Array(width * height), gain = new Float32Array(width * height).fill(1), ejecta = new Uint8Array(width * height);
  const cosLon = new Float64Array(width), sinLon = new Float64Array(width);
  for (let i = 0; i < width; i++) { const lon = (i + 0.5) / width * Math.PI * 2; cosLon[i] = Math.cos(lon); sinLon[i] = Math.sin(lon); }
  const rowScale = height / Math.PI, colScale = width / (Math.PI * 2), texel = Math.PI * 2 / width;
  const flooded = regime.burial.provinces.length > 0;
  const d = pop.data;
  const harm = new Float64Array(10), rayAz = new Float64Array(32), rayW = new Float64Array(16), rayL = new Float64Array(16);
  for (let k = 0; k < pop.count; k++) {
    const o = k * CRATER_STRIDE;
    const cx = d[o], cy = d[o + 1], cz = d[o + 2], theta = d[o + 3], kind = d[o + 4];
    const depth = d[o + 5], rim = d[o + 6], age = d[o + 7], floor = d[o + 8], peak = d[o + 9], terraces = d[o + 10];
    const rays = d[o + 11], phase = d[o + 12], elong = d[o + 13], ejectaStrength = d[o + 17], fresh = d[o + 18];
    // Band limit: never narrower than ~1.3 texels (keeps relief from aliasing at any bake size).
    const radius = Math.max(theta, 1.3 * texel), small = radius < 4 * texel;
    // Physical scale: relief in (z / body radius) / REF_TEXEL; z in crater diameters → × 2θ.
    const zScale = CRATER_RELIEF_EXAGGERATION * 2 * theta / REF_TEXEL;
    // Old craters: ejecta has decayed ((1-a)^2), so only the rim zone is evaluated.
    let reach = kind === CRATER_KIND.secondary ? 1.5 : age > 0.6 && kind !== CRATER_KIND.multiRing ? 1.3 : small ? 1.8 : kind === CRATER_KIND.multiRing ? 2.5 : 2.05;
    if (rays) {
      for (let r = 0; r < rays; r++) {
        const az = hash01(phase, r) * Math.PI * 2;
        rayAz[2 * r] = Math.cos(az); rayAz[2 * r + 1] = Math.sin(az);
        rayW[r] = 0.14 + 0.2 * hash01(phase, r + 50); rayL[r] = 5 + 6 * hash01(phase, r + 90);
        reach = Math.max(reach, 1 + rayL[r]);
      }
    }
    // Irregular rim: low harmonics (polygonal craters), weaker for tiny craters.
    // Small craters get a gentle irregularity too (no identical circular stamps).
    const roughness = (small ? 0.025 : 0.045) + 0.04 * hash01(phase, 7);
    const harmonics = small ? 4 : 7;
    for (let h = 0; h < 5; h++) { harm[2 * h] = roughness * (hash01(phase, 11 + h) - 0.5) / (1 + 0.4 * h); harm[2 * h + 1] = roughness * (hash01(phase, 21 + h) - 0.5) / (1 + 0.4 * h); }
    const lobes = 0.22 + 0.15 * hash01(phase, 31);
    // Local tangent frame at the centre.
    const ax = Math.abs(cy) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let e1x = ax[1] * cz - ax[2] * cy, e1y = ax[2] * cx - ax[0] * cz, e1z = ax[0] * cy - ax[1] * cx;
    const l1 = Math.hypot(e1x, e1y, e1z); e1x /= l1; e1y /= l1; e1z /= l1;
    const e2x = cy * e1z - cz * e1y, e2y = cz * e1x - cx * e1z, e2z = cx * e1y - cy * e1x;
    // Elongation axis in the local frame (oblique impacts, secondaries).
    const au = d[o + 14] * e1x + d[o + 15] * e1y + d[o + 16] * e1z, aw = d[o + 14] * e2x + d[o + 15] * e2y + d[o + 16] * e2z, al = Math.hypot(au, aw) || 1;
    const axU = au / al, axW = aw / al;
    // Bounding box.
    const ext = Math.min(Math.PI / 2, radius * reach), cosExt = Math.cos(ext);
    const lat = Math.asin(Math.max(-1, Math.min(1, cy))), lon = Math.atan2(cz, cx);
    const latMin = lat - ext, latMax = lat + ext, polar = Math.max(Math.abs(latMin), Math.abs(latMax));
    const lonPad = polar > 1.45 ? Math.PI : Math.min(Math.PI, ext / Math.max(0.05, Math.cos(polar)));
    const rowMin = Math.max(0, Math.floor((latMin + Math.PI / 2) * rowScale - 0.5)), rowMax = Math.min(height - 1, Math.ceil((latMax + Math.PI / 2) * rowScale - 0.5));
    let colMin = Math.floor((lon - lonPad) * colScale - 0.5), colMax = Math.ceil((lon + lonPad) * colScale - 0.5);
    if (colMax - colMin >= width) { colMin = 0; colMax = width - 1; }
    for (let row = rowMin; row <= rowMax; row++) {
      const la = ((row + 0.5) / height - 0.5) * Math.PI, cl = Math.cos(la), py = Math.sin(la);
      for (let col = colMin; col <= colMax; col++) {
        const wc = ((col % width) + width) % width;
        const px = cl * cosLon[wc], pz = cl * sinLon[wc];
        const dot = px * cx + py * cy + pz * cz;
        if (dot <= cosExt) continue;
        const u = px * e1x + py * e1y + pz * e1z, w = px * e2x + py * e2y + pz * e2z, hyp = Math.sqrt(u * u + w * w);
        // Angular distance: asin series for the usual small angles (exact enough, far cheaper than atan2).
        const h2 = hyp * hyp;
        let dist = hyp < 0.45 && dot > 0 ? hyp * (1 + h2 * (0.16666667 + h2 * 0.075)) : Math.atan2(hyp, dot);
        if (dist > radius * reach * 1.02) continue;
        const c1 = hyp > 1e-12 ? u / hyp : 1, s1 = hyp > 1e-12 ? w / hyp : 0;
        if (elong !== 1) {
          const along = (c1 * axU + s1 * axW) / elong, across = -c1 * axW + s1 * axU;
          dist *= Math.sqrt(along * along + across * across); // not Math.hypot: ~20 % of the raster in V8
        }
        // cos/sin of k·φ (k = 3..7) by recurrence: no atan2 per pixel.
        let H = 0, H2 = 0;
        if (roughness > 0) {
          let ck = c1, sk = s1;
          for (let m = 2; m <= harmonics; m++) {
            const cn = ck * c1 - sk * s1, sn = sk * c1 + ck * s1; ck = cn; sk = sn;
            if (m >= 3) { H += harm[2 * (m - 3)] * ck + harm[2 * (m - 3) + 1] * sk; H2 += (harm[2 * (m - 3) + 1] * ck - harm[2 * (m - 3)] * sk); }
          }
        }
        const rho = dist / radius / (1 + H);
        const idx = row * width + wc;
        // Profiles (z in crater diameters; negative = below the pre-impact surface).
        let zIn = 0, zOut = 0, gIn = 1, gOut = 1, eIn = 0, eOut = 0;
        if (kind === CRATER_KIND.palimpsest) {
          gIn = 1 + 0.12 * (1 - smoothX(0.8, 1.3, rho)); zIn = -0.002 * (1 - rho * rho);
        } else if (kind === CRATER_KIND.ghost) {
          zIn = rim * 0.6 * Math.exp(-(((rho - 1) / 0.08) ** 2));
        } else {
          if (rho < 1) {
            if (kind === CRATER_KIND.simple || kind === CRATER_KIND.secondary || floor <= 0) zIn = (depth + rim) * (rho * rho - 1) + rim;
            else {
              if (rho < floor) zIn = -depth;
              else {
                let t = (rho - floor) / (1 - floor);
                if (terraces > 0) { const q = t * terraces; t = (Math.floor(q) + smoothX(0.5, 1, q - Math.floor(q))) / terraces; }
                zIn = -depth + (depth + rim) * t * Math.sqrt(Math.sqrt(t));
              }
              if (kind === CRATER_KIND.complex) zIn += peak * depth * Math.exp(-((rho / 0.13) ** 2));
              else if (kind === CRATER_KIND.pit) zIn -= peak * depth * 0.7 * Math.exp(-((rho / 0.1) ** 2));
              else if (kind === CRATER_KIND.peakRing) zIn += peak * depth * Math.exp(-(((rho - 0.45) / 0.07) ** 2));
              else if (kind === CRATER_KIND.multiRing) zIn = -depth * (1 - rho * rho) + rim * rho ** 8;
            }
            // Fresh walls are bright; old icy floors gather dark lag; flooded basins are dark.
            // Faint shading for every crater (rim highlight, slightly darker floor), plus fresh bright walls.
            gIn = (1 + fresh * 0.6 * smoothX(0.55, 1, rho)) * (0.96 + 0.07 * smoothX(0.6, 1, rho));
            if (regime.icy && age > 0.6) gIn *= 1 - 0.1 * (1 - smoothX(0.6, 0.9, rho));
            if (flooded && (kind === CRATER_KIND.multiRing || kind === CRATER_KIND.peakRing) && rho < floor) gIn *= 0.82;
            eIn = ejectaStrength * 0.35 * smoothX(0.5, 1, rho);
          }
          if (rho > 0.9) {
            const r = Math.max(rho, 1);
            zOut = rim / (r * r * r);
            if (kind === CRATER_KIND.multiRing) zOut += rim * (0.6 * (1 - smoothX(1.45, 1.55, rho)) + 0.4 * (1 - smoothX(2.05, 2.15, rho))) - 0.5 * rim / (r * r * r);
            // Lobate continuous ejecta blanket (breccia), fading with age.
            const outer = 1.75 * (1 + lobes * H2 / Math.max(1e-6, roughness || 1));
            const blanket = ejectaStrength * (1 - smoothX(Math.max(1.05, outer - 0.45), outer, rho)) * smoothX(0.9, 1.02, rho);
            eOut = blanket;
            gOut = 1 + fresh * blanket * (1.2 - 0.5 * (rho - 1));
            if (rays) {
              let ray = 0;
              for (let r2 = 0; r2 < rays; r2++) {
                const along = (c1 * rayAz[2 * r2] + s1 * rayAz[2 * r2 + 1]) * rho, across = (-c1 * rayAz[2 * r2 + 1] + s1 * rayAz[2 * r2]) * rho;
                if (along <= 1) continue;
                // Rays broaden outward; never narrower than ~1.5 texels (no sub-texel aliasing).
                const widthAt = Math.max(rayW[r2] * (1 + 0.08 * along), 1.5 * texel / radius);
                const mottle = 0.55 + 0.45 * hash01(phase + r2, Math.floor(along * 2.5));
                ray = Math.max(ray, Math.exp(-((across / widthAt) ** 2)) * (1 - smoothX(rayL[r2] * 0.45, rayL[r2], along)) * mottle);
              }
              gOut += fresh * 2.4 * ray;
            }
          }
        }
        // Overprint: inside the rim the new crater replaces older relief/albedo; outside it adds.
        const mIn = 1 - smoothX(0.92, 1.06, rho);
        relief[idx] = relief[idx] * (1 - mIn) + zIn * zScale * mIn + zOut * zScale * (1 - mIn);
        gain[idx] = (gain[idx] * (1 - mIn) + gIn * mIn) * (1 + (gOut - 1) * (1 - mIn));
        const e = Math.max(eIn * mIn, eOut * (1 - mIn)) * 255;
        if (mIn > 0.5) ejecta[idx] = Math.round(e); else if (e > ejecta[idx]) ejecta[idx] = Math.round(e);
      }
    }
  }
  return { relief, gain, ejecta };
}
function smoothX(a: number, b: number, x: number) { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); }
