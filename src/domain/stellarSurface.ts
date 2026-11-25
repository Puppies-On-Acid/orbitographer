import { STELLAR_PROFILES } from './materialCatalog.ts';
import type { StellarFamily } from './materialCatalog.ts';

export const STELLAR_MAP_WIDTH = 2048;
export const STELLAR_MAP_HEIGHT = 1024;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp = (t: number) => Math.max(0, Math.min(1, t));
function hash(x: number, y: number, z: number, seed: number) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ seed;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function noise(x: number, y: number, z: number, seed: number) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = smooth(x - ix), fy = smooth(y - iy), fz = smooth(z - iz);
  const row = (dy: number, dz: number) => mix(hash(ix, iy + dy, iz + dz, seed), hash(ix + 1, iy + dy, iz + dz, seed), fx);
  return mix(mix(row(0, 0), row(1, 0), fy), mix(row(0, 1), row(1, 1), fy), fz);
}
/** Original 3D cellular granules; angular rather than stretched UV cells.
 * Nearest/second-nearest distance separates bright interiors from narrow
 * intergranular lanes rather than stamping identical round spots. */
function granule(x: number, y: number, z: number, seed: number, sharpness = 4.2) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  let d = 4, second = 4;
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const a = ix + dx, b = iy + dy, c = iz + dz;
    const px = a + 0.15 + 0.7 * hash(a, b, c, seed) - x;
    const py = b + 0.15 + 0.7 * hash(a, b, c, seed + 19) - y;
    const pz = c + 0.15 + 0.7 * hash(a, b, c, seed + 43) - z;
    const distance = px * px + py * py + pz * pz;
    if (distance < d) { second = d; d = distance; }
    else second = Math.min(second, distance);
  }
  return smooth(clamp((Math.sqrt(second) - Math.sqrt(d)) * sharpness));
}

/** Spherical coordinates make seam and pole limits identical. Patterns are
 * illustrations of family structure, not measured convection or copied pixels. */
export function stellarPixel(family: StellarFamily, variant: number, u: number, v: number): number {
  return stellarSample(family, variant, u, v)[0];
}

/** R: cloud/emission structure; G: regional mask; B: finer structure.
 * Brown A packs subsurface heat, not transparency. All channels are linear data. */
export function stellarSample(family: StellarFamily, variant: number, u: number, v: number): number[] {
  return sampleField(family, variant, u, v, null);
}

/** `lClumps`: the L condensate-clump field when the full bake has already
 * evaluated it on a coarse grid (null = evaluate exactly here). */
function sampleField(family: StellarFamily, variant: number, u: number, v: number, lClumps: number | null): number[] {
  const p = STELLAR_PROFILES[family];
  if (!p || !Number.isInteger(variant) || variant < 0 || variant > 2) throw new RangeError('Invalid stellar pattern');
  if (family === 'N') return [255, 0, 255];
  // No photosphere exists for a black hole; nothing is baked for it.
  if (family === 'H' || family === 'SupermassiveBlackHole') return [0, 0, 0];
  const lat = (v - 0.5) * Math.PI, lon = u * 2 * Math.PI;
  const c = Math.abs(v) < 1e-12 || Math.abs(v - 1) < 1e-12 ? 0 : Math.cos(lat);
  const x = c * Math.cos(lon), y = Math.sin(lat), z = c * Math.sin(lon);
  // TTS shares T's first character; the young-star salt keeps their
  // noise fields independent. Existing families keep their original seeds.
  const seed = 41719 + variant * 7919 + family.charCodeAt(0) * 101 + (family === 'TTS' ? 5003 : family === 'AeBe' ? 7001 : 0)
    + batch3Salt(family) + supergiantSalt(family) + coolGiantSalt(family) + batch6Salt(family);
  if (family in DWARF_STYLE) {
    const style = DWARF_STYLE[family as keyof typeof DWARF_STYLE];
    return dwarfPhotosphere(style, x, y, z, seed, dwarfLarge(style, x, y, z, seed));
  }
  const n = (f: number, off = 0) => noise(x * f, y * f, z * f, seed + off);
  const broad = n(4), medium = n(15, 71), fine = n(220, 149);
  if (family === 'L' || family === 'T' || family === 'Y') {
    // Independent spherical cloud fields, never gas-giant maps or image inputs.
    // Low-frequency advection and softly overlapping decks give atmospheric
    // depth without the stretched fine ridges that read as etched wood grain.
    const shear = (n(2.5, 19) - 0.5) * 1.2;
    const qx = x * Math.cos(shear) - z * Math.sin(shear);
    const qz = x * Math.sin(shear) + z * Math.cos(shear);
    const width = family === 'L' ? 6 : family === 'T' ? 4.5 : 2.8;
    const wx = (n(3, 43) - 0.5) * 1.7, wy = (n(3, 91) - 0.5) * 1.7, wz = (n(3, 137) - 0.5) * 1.7;
    const layer = (scale: number, off: number) => noise(qx * width * scale + wx,
      y * width * scale * 1.15 + wy, qz * width * scale + wz, seed + off);
    const deep = layer(1, 301), upper = layer(2.2, 311), veil = layer(4.1, 331);
    const flow = deep * 0.68 + upper * 0.25 + veil * 0.07;
    const deck = smooth(clamp((flow - 0.22) * 1.8));
    const windows = smooth(clamp((deep * 0.8 + upper * 0.2 - 0.36) * 2.6));
    const value = family === 'L' ? 0.27 + 0.49 * deck + (upper - 0.5) * 0.13
      : family === 'T' ? 0.24 + 0.57 * windows + (veil - 0.5) * 0.035
      : 0.48 + (deep - 0.5) * 0.32 + (upper - 0.5) * 0.055;
    const opacity = family === 'Y' ? 0.5 + (deep - 0.5) * 0.12 : family === 'T' ? windows : deck;
    // Feathered, interrupted contours in the existing cloud field, plus small
    // pockets: atmospheric heat glimpses, never a connected lava-crack network.
    const strandWidth = family === 'T' ? 0.045 : 0.065;
    const strand = 1 - smooth(clamp(Math.abs(upper - 0.5) / strandWidth));
    const gate = smooth(clamp((veil - (family === 'L' ? 0.44 : family === 'T' ? 0.51 : 0.57)) * 4));
    const pocket = smooth(clamp((upper - 0.57) * 4)) * smooth(clamp((deep - 0.4) * 3));
    const transmission = family === 'T' ? windows : family === 'L' ? deck : deep;
    if (family === 'L') {
      // M5 Package D: patchy iron/silicate condensate clumps break the deck
      // (rounded soft cells, not lanes). Heat glimpses now come mainly
      // through the CLEARINGS between clumps, where thinner condensate shows
      // deeper, warmer layers, with only faint residual strands: no connected
      // glowing crack network. Illustrative; no cloud map is recorded.
      const clumps = lClumps ?? lCondensateClumps(n, qx, y, qz, wx, wy, wz, seed);
      const patchy = clamp(deck * (1 + 0.7 * (clumps - 0.43)));
      const clearing = smooth(clamp((0.26 - patchy) * 3.6));
      const lValue = 0.27 + 0.49 * patchy + 0.05 * (clumps - 0.5) + (upper - 0.5) * 0.13;
      const lHeat = clamp(clearing * (0.45 + 0.55 * smooth(clamp((upper - 0.42) * 3))) * (0.35 + 0.65 * gate) * 0.85 + strand * 0.1 * gate);
      return [Math.round(255 * clamp(lValue)), Math.round(255 * patchy), Math.round(255 * upper), Math.round(255 * lHeat)];
    }
    const heat = clamp((strand * (family === 'Y' ? 0.25 : 0.6) + pocket * 0.75) * gate * (0.25 + 0.75 * transmission));
    return [Math.round(255 * clamp(value)), Math.round(255 * opacity), Math.round(255 * upper), Math.round(255 * heat)];
  }
  if (family === 'MS' || family === 'S') return sTypePhotosphere(family, p.scale, x, y, z, seed, n, fine);
  if (family === 'W' || family === 'WN' || family === 'WNC' || family === 'WC' || family === 'WO')
    return wolfRayetPhotosphere(family, n, fine);
  if (family === 'CS' || family === 'C' || family === 'CN' || family === 'CJ' || family === 'CH' || family === 'CHd')
    return carbonPhotosphere(family, p.scale, x, y, z, seed, n, fine);
  if (family === 'A_BlueWhiteSuperGiant') return aSupergiantPhotosphere(x, y, z, seed, n, fine);
  if (family === 'B_BlueWhiteSuperGiant') return bSupergiantPhotosphere(x, y, z, seed, n, fine);
  if (family === 'F_WhiteSuperGiant') return fSupergiantPhotosphere(p.scale, x, y, z, seed, n, fine);
  if (family === 'K_OrangeGiant') return kGiantPhotosphere(p.scale, x, y, z, seed, fine);
  if (family === 'M_RedGiant') return mGiantPhotosphere(p.scale, x, y, z, seed, n, fine);
  if (family === 'M_RedSuperGiant') return redSupergiantPhotosphere(p.scale, x, y, z, seed, n, fine);
  if (family === 'O') return oPhotosphere(x, y, z, seed, n, fine);
  if (WHITE_DWARF_STYLE[family as keyof typeof WHITE_DWARF_STYLE]) return whiteDwarfPhotosphere(WHITE_DWARF_STYLE[family as keyof typeof WHITE_DWARF_STYLE], n, fine);
  if (family === 'TTS' || family === 'AeBe') return youngPhotosphere(family, variant, p.scale, p.network, x, y, z, seed, n, broad, medium, fine);
  throw new RangeError('No stellar pattern for ' + family);
}

/**
 * M5 Package D: main-sequence photosphere fields for B/A/F/G/K/M, packed for
 * the dwarf shading branch (`stellarKind == 4`, CPU reference in
 * `photosphereShading.ts`). Channels (linear data, not colour):
 *   R  convective granulation: bright cell interiors, dark narrow lanes. The
 *      SHADER weights it by the recorded temperature (no granulation for
 *      radiative B and early-A envelopes; weak in late A, strongest F/G).
 *   G  large-scale field: the supergranular magnetic network where faculae
 *      brighten toward the limb (convective stars), or soft broad patches of a
 *      radiative surface (B/A).
 *   B  fine mottling.
 *   A  starspot coverage (umbra ~1, penumbra ~0.35); zero for B/A/F.
 * Cell scale is ILLUSTRATIVE macro-granulation (real granules, ~1/700 of the
 * solar radius, are far below texture resolution). Ordering follows the
 * physics: hotter dwarfs have larger cells (pressure scale height ~ T/g),
 * cooler ones smaller, lower-contrast cells. Spot coverage and latitudes are
 * illustrations of typical activity (solar-like belts for G, wider for K,
 * any latitude including polar for active M dwarfs), never a measured spot
 * map; the journal records no activity, magnetism or spot filling factor.
 * Convection lattices are evaluated in a seeded rotated frame so cell rows
 * never align with the spin axis, equator or texture seam.
 */
/** L condensate clumps (rounded soft cells, ~7.5 per radius). Low frequency:
 * the full bake evaluates it on a 3x coarser grid (`bakeStellarMap`). */
function lCondensateClumps(n: (f: number, off?: number) => number, qx: number, y: number, qz: number, wx: number, wy: number, wz: number, seed: number) {
  const s = 7.5 * (0.85 + 0.3 * n(1.7, 347));
  return 1 - smooth(clamp(nearestCell(qx * s + wx * 2, y * s + wy * 2, qz * s + wz * 2, seed + 349) * 1.25));
}
/** The same clump field from a unit-sphere point (coarse-grid evaluation);
 * repeats the brown-dwarf frame (shear and advection) of `sampleField`. */
function lClumpsAt(x: number, y: number, z: number, seed: number) {
  const n = (f: number, off = 0) => noise(x * f, y * f, z * f, seed + off);
  const shear = (n(2.5, 19) - 0.5) * 1.2;
  const qx = x * Math.cos(shear) - z * Math.sin(shear), qz = x * Math.sin(shear) + z * Math.cos(shear);
  const wx = (n(3, 43) - 0.5) * 1.7, wy = (n(3, 91) - 0.5) * 1.7, wz = (n(3, 137) - 0.5) * 1.7;
  return lCondensateClumps(n, qx, y, qz, wx, wy, wz, seed);
}

const DWARF_STYLE = {
  B: { cells: 0, network: 0, patches: 3.2, spots: null },
  A: { cells: 118, network: 0, patches: 2.4, spots: null },
  F: { cells: 64, network: 5.5, patches: 0, spots: null },
  G: { cells: 80, network: 6.5, patches: 0, spots: { lattice: 3.4, chance: 0.3, size: [0.016, 0.042], belt: [0.06, 0.55] } },
  K: { cells: 92, network: 7.5, patches: 0, spots: { lattice: 3.0, chance: 0.42, size: [0.024, 0.07], belt: [0.04, 0.8] } },
  M: { cells: 100, network: 8.5, patches: 0, spots: { lattice: 2.6, chance: 0.55, size: [0.035, 0.1], belt: [0, 1] } }
} as const;
type DwarfStyle = typeof DWARF_STYLE[keyof typeof DWARF_STYLE];

const frames = new Map<number, (x: number, y: number, z: number) => [number, number, number]>();
/** Seeded rotation (three hashed Euler angles) applied before any lattice. */
function seededFrame(seed: number): (x: number, y: number, z: number) => [number, number, number] {
  const cached = frames.get(seed);
  if (cached) return cached;
  const a = hash(1, 2, 3, seed + 2101) * Math.PI * 2, b = Math.acos(2 * hash(4, 5, 6, seed + 2103) - 1), c = hash(7, 8, 9, seed + 2107) * Math.PI * 2;
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  // R = Rz(a) Rx(b) Rz(c)
  const m = [
    ca * cc - sa * cb * sc, -ca * sc - sa * cb * cc, sa * sb,
    sa * cc + ca * cb * sc, -sa * sc + ca * cb * cc, -ca * sb,
    sb * sc, sb * cc, cb
  ];
  const frame = (x: number, y: number, z: number): [number, number, number] =>
    [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
  if (frames.size > 64) frames.clear();
  frames.set(seed, frame);
  return frame;
}

/** Worley cells with nearly full jitter (less lattice regularity than the
 * shared `granule`): F2 - F1 for lanes, F1 for rounded cell bodies. */
function cellField(x: number, y: number, z: number, seed: number): { lane: number; body: number } {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  let d = 9, second = 9;
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const a = ix + dx, b = iy + dy, c = iz + dz;
    const px = a + 0.04 + 0.92 * hash(a, b, c, seed) - x;
    const py = b + 0.04 + 0.92 * hash(a, b, c, seed + 19) - y;
    const pz = c + 0.04 + 0.92 * hash(a, b, c, seed + 43) - z;
    const distance = px * px + py * py + pz * pz;
    if (distance < d) { second = d; d = distance; }
    else if (distance < second) second = distance;
  }
  const f1 = Math.sqrt(d), f2 = Math.sqrt(second);
  return { lane: f2 - f1, body: f1 };
}

/** Low-frequency G channel (network or radiative patches). Separate so the
 * full bake can evaluate it on a coarse grid (see `bakeStellarMap`). */
function dwarfLarge(style: DwarfStyle, x0: number, y0: number, z0: number, seed: number): number {
  const [x, y, z] = seededFrame(seed)(x0, y0, z0);
  const n = (f: number, off: number) => noise(x * f, y * f, z * f, seed + off);
  if (style.network > 0) {
    // Supergranular network: thin, broken boundaries of much larger cells.
    const s = style.network * (0.85 + 0.3 * n(2.2, 2141));
    const w = (off: number) => (n(4, off) - 0.5) * 0.9;
    const cell = cellField(x * s + w(2143), y * s + w(2147), z * s + w(2153), seed + 2157);
    // Boundary half-width ~0.3 network cell: broad enough for the coarse bake
    // grid to represent faithfully (faculae are diffuse at display scale).
    const boundary = 1 - smooth(clamp(cell.lane * 3.2));
    const broken = smooth(clamp((n(11, 2161) - 0.36) * 2.4));
    return clamp(boundary * broken * (0.55 + 0.45 * n(24, 2163)));
  }
  if (style.patches > 0) {
    // Radiative surface: soft, rounded broad patches (no lanes or cells).
    const s = style.patches * (0.85 + 0.3 * n(1.6, 2167));
    const w = (off: number) => (n(2.2, off) - 0.5) * 1.1;
    const blob = 1 - smooth(clamp(nearestCell(x * s + w(2171), y * s + w(2173), z * s + w(2179), seed + 2181) * 1.2));
    return clamp(0.5 + 0.55 * (blob - 0.5) + 0.25 * (n(6, 2183) - 0.5));
  }
  return 0.5;
}

function dwarfPhotosphere(style: DwarfStyle, x0: number, y0: number, z0: number, seed: number, large: number,
  spots: readonly Spot[] = dwarfSpots(style, seed)): number[] {
  const [x, y, z] = seededFrame(seed)(x0, y0, z0);
  const n = (f: number, off: number) => noise(x * f, y * f, z * f, seed + off);
  const fine = n(260, 2111);
  let convective = 0.5;
  if (style.cells > 0) {
    // Mesogranular size variation and a gentle domain warp keep cells irregular.
    const s = style.cells * (0.78 + 0.44 * n(3.5, 2117));
    const w = (off: number) => (n(9, off) - 0.5) * 1.6;
    const cell = cellField(x * s + w(2119), y * s + w(2123), z * s + w(2129), seed + 2131);
    // Narrow dark lanes (F2 - F1 small) around broad bright interiors, with a
    // per-cell brightness spread from the F1 profile.
    const lanes = smooth(clamp(cell.lane * 2.6));
    const dome = 1 - smooth(clamp(cell.body * 1.15));
    convective = clamp(0.12 + 0.62 * lanes + 0.22 * dome + (n(28, 2137) - 0.5) * 0.12);
  }
  return [Math.round(255 * convective), Math.round(255 * clamp(large)), Math.round(255 * clamp(fine)),
    Math.round(255 * clamp(spotCoverage(spots, x0, y0, z0, seed)))];
}

type Spot = { x: number; y: number; z: number; radius: number };
const spotCatalogues = new Map<string, Spot[]>();
/**
 * Every spot of one (style, seed): the occupied lattice cells whose seeded
 * point lies near the unit sphere (radial 0.82-1.18, so the projected spot
 * stays inside the 3x3x3 neighbourhood of every surface point it reaches),
 * within the style's latitude belt. Spots live in the BODY frame, so belts
 * follow the spin axis. Deterministic; cached per style/seed.
 */
function dwarfSpots(style: DwarfStyle, seed: number): Spot[] {
  const sp = style.spots;
  if (!sp) return [];
  const key = sp.lattice + ':' + seed;
  const cached = spotCatalogues.get(key);
  if (cached) return cached;
  const spots: Spot[] = [];
  const reach = Math.ceil(sp.lattice * 1.2) + 1;
  for (let c = -reach; c <= reach; c++) for (let b = -reach; b <= reach; b++) for (let a = -reach; a <= reach; a++) {
    if (hash(a, b, c, seed + 2189) > sp.chance) continue;
    let cx = a + 0.15 + 0.7 * hash(a, b, c, seed + 2191), cy = b + 0.15 + 0.7 * hash(a, b, c, seed + 2193), cz = c + 0.15 + 0.7 * hash(a, b, c, seed + 2197);
    const length = Math.hypot(cx, cy, cz);
    if (length < 1e-6) continue;
    const radial = length / sp.lattice;
    if (radial < 0.82 || radial > 1.18) continue;
    cx /= length; cy /= length; cz /= length;
    const latitude = Math.abs(cy);
    if (latitude < sp.belt[0] || latitude > sp.belt[1]) continue;
    spots.push({ x: cx, y: cy, z: cz, radius: sp.size[0] + (sp.size[1] - sp.size[0]) * hash(a, b, c, seed + 2203) ** 2 });
  }
  if (spotCatalogues.size > 32) spotCatalogues.clear();
  spotCatalogues.set(key, spots);
  return spots;
}

/** Umbra (~1) / penumbra (~0.35) coverage at a unit-sphere point from the
 * given candidate spots, with a noisy edge evaluated only when a spot is near. */
function spotCoverage(spots: readonly Spot[], x: number, y: number, z: number, seed: number): number {
  let spot = 0, edge = 0;
  for (const s of spots) {
    const cos = x * s.x + y * s.y + z * s.z;
    // Max edge factor 1.25: skip spots that cannot reach this point.
    if (cos < Math.cos(Math.min(Math.PI, s.radius * 1.3))) continue;
    if (edge === 0) edge = 1 + (noise(x * 19, y * 19, z * 19, seed + 2187) - 0.5) * 0.5;
    const d = Math.acos(Math.max(-1, Math.min(1, cos))) * edge;
    const umbra = smooth(clamp((s.radius * 0.45 - d) / (s.radius * 0.25)));
    const penumbra = smooth(clamp((s.radius - d) / (s.radius * 0.35)));
    spot = Math.max(spot, umbra * 0.65 + penumbra * 0.35);
  }
  return spot;
}

/** Original young-star photospheres. TTS: convective granulation broken by
 * large cool starspots (Doppler-imaged young active stars often carry big
 * high-latitude spots) with bright plage around them. AeBe: hot radiative
 * surface, deliberately low-contrast mottling and no spots. Placement and
 * coverage are illustrations, never a measured spot map or filling factor. */
function youngPhotosphere(family: 'TTS' | 'AeBe', variant: number, profileScale: number, profileNetwork: number,
  x: number, y: number, z: number, seed: number, n: (f: number, off?: number) => number,
  broad: number, medium: number, fine: number): number[] {
  const scale = profileScale * (0.78 + broad * 0.4);
  const cell = granule(x * scale + (n(11, 21) - 0.5) * 2, y * scale + (medium - 0.5) * 2, z * scale + (n(13, 91) - 0.5) * 2, seed);
  const network = smooth(clamp((n(7, 117) * 0.65 + medium * 0.35 - 0.36) * 2.8));
  if (family === 'AeBe') {
    const mottling = n(3, 211);
    const value = 0.58 + 0.26 * cell + (fine - 0.5) * 0.06 + (mottling - 0.5) * 0.14;
    return [Math.round(255 * clamp(value)), Math.round(255 * network * 0.45), Math.round(255 * fine)];
  }
  // Discrete seeded spots on a coarse 3D lattice: each occupied cell holds at
  // most one spot of random angular radius with a noisy edge, umbra/penumbra
  // gradient and a bright plage halo. Some variants add an irregular polar spot.
  let umbra = 0, penumbra = 0, plage = 0;
  const edge = 1 + (n(19, 631) - 0.5) * 0.55;
  const lattice = 2.3, gx = x * lattice, gy = y * lattice, gz = z * lattice;
  const ix = Math.floor(gx), iy = Math.floor(gy), iz = Math.floor(gz);
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const a = ix + dx, b = iy + dy, c = iz + dz;
    let cx = a + 0.2 + 0.6 * hash(a, b, c, seed + 607), cy = b + 0.2 + 0.6 * hash(a, b, c, seed + 611), cz = c + 0.2 + 0.6 * hash(a, b, c, seed + 617);
    const length = Math.hypot(cx, cy, cz);
    if (length < 1e-6) continue;
    cx /= length; cy /= length; cz /= length;
    // Mid/high-latitude preference, as often reported for young rapid rotators.
    if (hash(a, b, c, seed + 601) > 0.1 + 0.32 * smooth(clamp((Math.abs(cy) - 0.2) / 0.6))) continue;
    // Reach (1.6 r x noisy edge) stays below one lattice cell: no seams.
    const radius = 0.05 + 0.1 * hash(a, b, c, seed + 613) ** 2;
    const d = Math.acos(Math.max(-1, Math.min(1, x * cx + y * cy + z * cz))) * edge;
    umbra = Math.max(umbra, smooth(clamp((radius * 0.5 - d) / (radius * 0.3))));
    penumbra = Math.max(penumbra, smooth(clamp((radius - d) / (radius * 0.4))));
    plage = Math.max(plage, smooth(clamp((radius * 1.6 - d) / (radius * 0.6))));
  }
  if (hash(variant, 3, 5, seed + 641) < 0.67) {
    const fromPole = Math.acos(Math.max(-1, Math.min(1, y))) * edge, cap = 0.3 + 0.08 * n(5, 643);
    umbra = Math.max(umbra, smooth(clamp((cap * 0.55 - fromPole) / (cap * 0.25))));
    penumbra = Math.max(penumbra, smooth(clamp((cap - fromPole) / (cap * 0.35))));
    plage = Math.max(plage, smooth(clamp((cap * 1.6 - fromPole) / (cap * 0.6))));
  }
  plage *= 1 - penumbra;
  const base = 0.43 + 0.47 * cell + (fine - 0.5) * 0.1 + profileNetwork * 0.16 * network;
  const value = base * (1 - 0.4 * penumbra - 0.42 * umbra) + 0.05 * plage;
  const regional = Math.max(network * 0.55, plage * 0.8) * (1 - penumbra);
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(regional)), Math.round(255 * fine)];
}

/** Batch-3 families share first letters with accepted ones (C, W, S/M): a
 * whole-code salt keeps their noise independent. Zero for earlier families. */
function batch3Salt(family: string): number {
  if (!['MS', 'S', 'CS', 'C', 'CN', 'CJ', 'CH', 'CHd', 'W', 'WN', 'WNC', 'WC', 'WO'].includes(family)) return 0;
  let h = 0;
  for (const c of family) h = (h * 131 + c.charCodeAt(0)) % 1000003;
  return 11003 + h;
}

/** Original cool S-type giant photospheres: a few enormous convective cells
 * (giant surfaces carry far fewer, larger cells than dwarfs), sub-cells, and
 * broad uneven molecular-opacity patches evoking TiO/ZrO band absorption.
 * MS (M/S transition) has deeper, TiO-like patches; S has softer ones.
 * Patch placement is illustrative; the journal measures no band strength. */
function sTypePhotosphere(family: 'MS' | 'S', profileScale: number, x: number, y: number, z: number, seed: number,
  n: (f: number, off?: number) => number, fine: number): number[] {
  const warp = (f: number, off: number) => (n(f, off) - 0.5) * 1.6;
  // Soft lanes (sharpness 1.3): broad bright cell interiors, wide dim lanes.
  const giant = granule(x * profileScale + warp(2.5, 701), y * profileScale + warp(2.5, 709), z * profileScale + warp(2.5, 719), seed, 1.3);
  const sub = n(24, 727) * 0.6 + n(55, 733) * 0.4;
  const patch = n(2.4, 739) * 0.62 + n(6.2, 743) * 0.38;
  const absorb = smooth(clamp((patch - (family === 'MS' ? 0.5 : 0.54)) * 5)) * (family === 'MS' ? 0.42 : 0.3);
  const veil = (n(14, 751) - 0.5) * 0.08;
  const value = (0.42 + 0.42 * giant + 0.14 * (sub - 0.5) + (fine - 0.5) * 0.05 + veil) * (1 - absorb);
  // Regional mask: hot rising plumes at giant-cell centres, not in absorbers.
  const plume = smooth(clamp((giant - 0.72) * 4)) * (1 - absorb * 1.5);
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(plume)), Math.round(255 * fine)];
}

/** Carbon-star absorption strength (C2/CN molecular haze) and texture by code.
 * Artistic profiles inspired by the literature, not measured band depths. */
const CARBON_STYLE = {
  CS: { haze: 0.24, smog: 0.18, threshold: 0.55 },
  C: { haze: 0.32, smog: 0.24, threshold: 0.52 },
  CN: { haze: 0.4, smog: 0.3, threshold: 0.49 },
  CJ: { haze: 0.34, smog: 0.2, threshold: 0.5 },
  CH: { haze: 0.2, smog: 0.12, threshold: 0.56 },
  CHd: { haze: 0.1, smog: 0.06, threshold: 0.6 }
} as const;

/** Original carbon-star photospheres. Soft giant convection (smaller cells
 * for the more compact CH/CHd) under a carbon-molecule 'smog': broad, uneven,
 * streaky absorption that darkens regions rather than drawing literal bands.
 * CJ uses a ridged variant of the haze so it is not a recoloured CN. */
function carbonPhotosphere(family: keyof typeof CARBON_STYLE, profileScale: number, x: number, y: number, z: number, seed: number,
  n: (f: number, off?: number) => number, fine: number): number[] {
  const style = CARBON_STYLE[family];
  if (family === 'CH' || family === 'CHd') return softCarbonPhotosphere(profileScale, x, y, z, seed, n, fine, style);
  const warp = (f: number, off: number) => (n(f, off) - 0.5) * 1.8;
  const cells = granule(x * profileScale + warp(2.2, 811), y * profileScale + warp(2.2, 821), z * profileScale + warp(2.2, 823), seed, 1.2);
  const mottle = n(20, 827) * 0.55 + n(48, 829) * 0.45;
  // Streaky smog: anisotropically stretched noise (sheared in latitude).
  const streak = n(3.2, 839) * 0.62 + latitudeStreak(y, n) * 0.38;
  const ridged = family === 'CJ' ? 1 - Math.abs(streak * 2 - 1) : streak;
  const haze = smooth(clamp((ridged - style.threshold) * 4.5)) * style.haze;
  const smog = (n(7, 859) - 0.5) * style.smog;
  const value = (0.42 + 0.42 * cells + 0.12 * (mottle - 0.5) + (fine - 0.5) * 0.05) * (1 - haze) * (1 - Math.max(0, smog));
  const plume = smooth(clamp((cells - 0.74) * 4)) * (1 - haze * 2);
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(plume)), Math.round(255 * fine)];
}
/** Original Wolf–Rayet wind-base pseudo-photospheres: smooth and bright with
 * fine clumping (wind clumps form close to the hydrostatic core), no
 * granulation cells. WN is clumpier, WC more filamentary, WO smoothest,
 * WNC intermediate, W generic. Texture only; colour follows temperature. */
function wolfRayetPhotosphere(family: 'W' | 'WN' | 'WNC' | 'WC' | 'WO',
  n: (f: number, off?: number) => number, fine: number): number[] {
  const style = { W: [0.1, 0.06], WN: [0.15, 0.05], WNC: [0.12, 0.08], WC: [0.08, 0.12], WO: [0.06, 0.04] }[family];
  const clumps = n(34, 901) * 0.6 + n(80, 907) * 0.4;
  const filaments = 1 - Math.abs(n(9, 911) * 2 - 1);
  const broad = n(2.5, 919);
  const value = 0.7 + style[0] * (clumps - 0.5) * 2 + style[1] * (filaments - 0.5) * 2 + (broad - 0.5) * 0.06 + (fine - 0.5) * 0.03;
  const bright = smooth(clamp((clumps - 0.62) * 5));
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(bright * 0.7)), Math.round(255 * fine)];
}

/** Smooth-minimum distance to jittered lattice points (soft Worley F1).
 * Unlike the shared granule() lane term (F2 - F1) — and unlike a hard F1,
 * which still creases along cell borders — the soft minimum has no thin
 * boundary lines: it yields rounded, softly merging convective blobs. */
function nearestCell(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const k = 7;
  let sum = 0;
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const a = ix + dx, b = iy + dy, c = iz + dz;
    const px = a + 0.15 + 0.7 * hash(a, b, c, seed) - x;
    const py = b + 0.15 + 0.7 * hash(a, b, c, seed + 19) - y;
    const pz = c + 0.15 + 0.7 * hash(a, b, c, seed + 43) - z;
    sum += Math.exp(-k * Math.sqrt(px * px + py * py + pz * pz));
  }
  return Math.max(0, -Math.log(sum) / k);
}

/** CH / CHd: soft, irregular convection without a lattice. Two blob scales
 * (varied cell sizes via a low-frequency scale warp), strongly domain-warped,
 * plus mottled molecular haze. CHd keeps a lighter, smoother haze. */
function softCarbonPhotosphere(profileScale: number, x: number, y: number, z: number, seed: number,
  n: (f: number, off?: number) => number, fine: number, style: { haze: number; smog: number; threshold: number }): number[] {
  const sizeWarp = 0.7 + 0.6 * n(1.6, 951);
  const warp = (f: number, off: number) => (n(f, off) - 0.5) * 1.1;
  const s1 = profileScale * sizeWarp, s2 = s1 * 2.3;
  const wx = warp(2.6, 953), wy = warp(2.6, 957), wz = warp(2.6, 961);
  const big = 1 - smooth(clamp(nearestCell(x * s1 + wx, y * s1 + wy, z * s1 + wz, seed) * 1.35));
  const small = 1 - smooth(clamp(nearestCell(x * s2 + wx * 1.7, y * s2 + wy * 1.7, z * s2 + wz * 1.7, seed + 71) * 1.25));
  const mottle = n(18, 967) * 0.5 + n(41, 971) * 0.3 + n(90, 977) * 0.2;
  const hazeField = n(3, 983) * 0.6 + n(7.5, 991) * 0.4;
  const haze = smooth(clamp((hazeField - style.threshold) * 3.5)) * style.haze;
  const value = (0.44 + 0.3 * big + 0.14 * small + 0.16 * (mottle - 0.5) + (fine - 0.5) * 0.04) * (1 - haze);
  const plume = smooth(clamp((big - 0.6) * 3)) * (1 - haze * 2);
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(plume)), Math.round(255 * fine)];
}

/** Batch-4 supergiants share first letters with the accepted A/B/F dwarfs; a
 * whole-code salt keeps their noise fields independent. Zero for every
 * earlier family (their seeds are unchanged). */
function supergiantSalt(family: string): number {
  if (family !== 'A_BlueWhiteSuperGiant' && family !== 'B_BlueWhiteSuperGiant' && family !== 'F_WhiteSuperGiant') return 0;
  let h = 0;
  for (const c of family) h = (h * 131 + c.charCodeAt(0)) % 1000003;
  return 23011 + h;
}

/** Unit direction from three hashes (uniform enough for illustrative lobes). */
function seededDirection(seed: number, k: number): [number, number, number] {
  const u = hash(k, 3, 7, seed) * 2 - 1, phi = hash(k, 5, 11, seed) * Math.PI * 2, s = Math.sqrt(1 - u * u);
  return [s * Math.cos(phi), u, s * Math.sin(phi)];
}

/** Original A-supergiant photosphere. Low surface gravity puts the visible
 * surface in a tall, extended atmosphere: brightness varies over a few BROAD
 * regions (low-frequency, domain-warped), with soft standing lobes evoking
 * low-order non-radial pulsation, two translucent stratified veils drifting
 * over the lower layer, and only restrained microturbulent texture. No
 * granulation cells and no spots. Illustration, not a measured surface. */
function aSupergiantPhotosphere(x: number, y: number, z: number, seed: number,
  n: (f: number, off?: number) => number, fine: number): number[] {
  const wx = (n(1.6, 1201) - 0.5) * 1.4, wy = (n(1.6, 1203) - 0.5) * 1.4, wz = (n(1.6, 1207) - 0.5) * 1.4;
  const broad = noise((x + wx) * 2.2, (y + wy) * 2.2, (z + wz) * 2.2, seed + 1211);
  let lobes = 0;
  for (let k = 0; k < 3; k++) {
    const [dx, dy, dz] = seededDirection(seed + 1213, k);
    lobes += Math.sin((x * dx + y * dy + z * dz) * (2.2 + k * 0.9) * Math.PI + hash(k, 1, 2, seed + 1217) * 6.283);
  }
  lobes /= 3;
  // Stratified veils: soft sheets in a gently sheared frame (never contour lines).
  const shear = (n(2, 1219) - 0.5) * 0.9;
  const sx = x * Math.cos(shear) - z * Math.sin(shear), sz = x * Math.sin(shear) + z * Math.cos(shear);
  const veilA = noise(sx * 5, y * 6.5, sz * 5, seed + 1223), veilB = noise(sx * 9, y * 11, sz * 9, seed + 1229);
  const strata = smooth(clamp((veilA * 0.7 + veilB * 0.3 - 0.4) * 2));
  const micro = n(38, 1231) * 0.6 + n(90, 1237) * 0.4;
  const value = 0.62 + 0.3 * (broad - 0.5) + 0.06 * lobes + 0.08 * (strata - 0.5) + 0.04 * (micro - 0.5) + 0.015 * (fine - 0.5);
  const regional = smooth(clamp((broad - 0.55) * 3)) * 0.6;
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(regional)), Math.round(255 * fine)];
}

/** Original B-supergiant photosphere. A hot radiative envelope has no
 * convective granulation; its visible structure is subtle: a few soft,
 * rounded macroturbulent patches (soft-minimum cells, no boundary lines), a
 * faint sectoral standing pattern in a seeded tilted frame, and very fine
 * low-amplitude scattering mottling. Smoother and larger-featured than the
 * B dwarf's granules, and without the Wolf–Rayet wind base's fine clumps and
 * filaments. Illustration, not a measured surface. */
function bSupergiantPhotosphere(x: number, y: number, z: number, seed: number,
  n: (f: number, off?: number) => number, fine: number): number[] {
  const s = 2.7 * (0.8 + 0.4 * n(1.4, 1301));
  const w = (f: number, off: number) => (n(f, off) - 0.5) * 0.9;
  const blobs = 1 - smooth(clamp(nearestCell(x * s + w(2, 1303), y * s + w(2, 1307), z * s + w(2, 1311), seed + 1313) * 1.2));
  const tilt = hash(1, 2, 3, seed + 1317) * Math.PI;
  const ty = y * Math.cos(tilt) - z * Math.sin(tilt), tz = y * Math.sin(tilt) + z * Math.cos(tilt);
  const order = 3 + Math.floor(hash(4, 5, 6, seed + 1319) * 3);
  const lon = Math.atan2(tz, x), colat = Math.sqrt(Math.max(0, 1 - ty * ty));
  const sectoral = Math.cos(order * lon) * colat ** order;
  const mottle = n(22, 1321) * 0.6 + n(55, 1327) * 0.4;
  const value = 0.64 + 0.18 * (blobs - 0.5) + 0.05 * sectoral + 0.04 * (mottle - 0.5) + 0.02 * (fine - 0.5);
  const regional = smooth(clamp((blobs - 0.6) * 3)) * 0.5;
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(regional)), Math.round(255 * fine)];
}

/** Original F-supergiant photosphere. Supergiant convection is far larger
 * than an F dwarf's: a modest number of big cells (`profileScale` per
 * radius, size-warped) with GENTLE lanes (low sharpness) rather than a dark
 * intergranular network, softly merging secondary cells and mild plume
 * mottling. No spots, no molecular-absorption patches (unlike S-type giants).
 * Illustration, not measured convection. */
function fSupergiantPhotosphere(profileScale: number, x: number, y: number, z: number, seed: number,
  n: (f: number, off?: number) => number, fine: number): number[] {
  const s = profileScale * (0.75 + 0.5 * n(1.5, 1401));
  const warp = (f: number, off: number) => (n(f, off) - 0.5) * 1.2;
  const wx = warp(2.4, 1403), wy = warp(2.4, 1409), wz = warp(2.4, 1411);
  // Rounded cell bodies (soft minimum) with only a faint lane term, so the
  // boundaries stay gentle rather than a dark network.
  const body = 1 - smooth(clamp(nearestCell(x * s + wx, y * s + wy, z * s + wz, seed + 1413) * 1.5));
  const lanes = granule(x * s + wx, y * s + wy, z * s + wz, seed + 1413, 0.9);
  const cells = body * 0.75 + lanes * 0.25;
  const soft = 1 - smooth(clamp(nearestCell(x * s * 2.6 + wx * 1.5, y * s * 2.6 + wy * 1.5, z * s * 2.6 + wz * 1.5, seed + 1417) * 1.3));
  const plumes = n(16, 1419) * 0.55 + n(37, 1423) * 0.45;
  const value = 0.6 + 0.18 * (cells - 0.5) + 0.07 * (soft - 0.5) + 0.06 * (plumes - 0.5) + 0.02 * (fine - 0.5);
  const regional = smooth(clamp((cells - 0.62) * 3)) * 0.6;
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(regional)), Math.round(255 * fine)];
}

/** Batch-5 cool giants share first letters with the accepted K/M dwarfs (and
 * M with MS); a whole-code salt keeps their noise fields independent. Zero for
 * every earlier family (their seeds are unchanged). */
function coolGiantSalt(family: string): number {
  if (family !== 'K_OrangeGiant' && family !== 'M_RedGiant' && family !== 'M_RedSuperGiant') return 0;
  let h = 0;
  for (const c of family) h = (h * 131 + c.charCodeAt(0)) % 1000003;
  return 31013 + h;
}

/** Original K-giant photosphere. A low-gravity convective envelope carries
 * far fewer, larger cells than a K dwarf: medium/coarse irregular cells
 * (size-warped, softer lanes than a dwarf's granulation), grouped into larger
 * coherent patterns, with a few restrained brighter regions. Not the
 * enormous handful of cells of a red supergiant, no spots, no bands.
 * Illustration, not measured convection. */
function kGiantPhotosphere(profileScale: number, x0: number, y0: number, z0: number, seed: number,
  fine: number): number[] {
  // M5 Package D (deferred batch-5 item 1): the K giant's cells read slightly
  // regular/pebbled. Cells now come from full-jitter Worley points in a
  // seeded rotated frame with stronger size variation, so no lattice rows or
  // even spacing remain; the field recipe (bodies + soft lanes + groupings)
  // and its tone ranges are unchanged.
  const [x, y, z] = seededFrame(seed + 1500)(x0, y0, z0);
  const n = (f: number, off = 0) => noise(x * f, y * f, z * f, seed + off);
  const s = profileScale * (0.62 + 0.76 * n(1.8, 1501));
  const warp = (f: number, off: number) => (n(f, off) - 0.5) * 1.5;
  const wx = warp(3, 1503), wy = warp(3, 1507), wz = warp(3, 1509);
  // Rounded cell bodies plus only a soft lane term, so boundaries read as
  // dim gaps between cells rather than a dark crackle network.
  const cell = cellField(x * s + wx, y * s + wy, z * s + wz, seed + 1511);
  const body = 1 - smooth(clamp(cell.body * 0.95));
  const lanes = smooth(clamp(cell.lane * 1.6));
  const cells = body * 0.45 + lanes * 0.55;
  // Per-cell brightness differences and larger coherent groupings.
  const coarse = n(s * 0.35, 1513);
  const bright = smooth(clamp((n(3.2, 1517) - 0.56) * 3.5));
  const mottle = n(45, 1519) * 0.6 + n(90, 1523) * 0.4;
  const value = 0.69 + 0.42 * (cells - 0.5) + 0.16 * (coarse - 0.5) + 0.09 * (bright - 0.3) + 0.03 * (mottle - 0.5) + 0.012 * (fine - 0.5);
  const regional = bright * smooth(clamp((cells - 0.5) * 3)) * 0.7;
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(regional)), Math.round(255 * fine)];
}

/** Original M-giant photosphere. Large, SOFT convective islands (soft-minimum
 * cells: no lanes, cracks or sharp granulation) with gentle sub-islands, under
 * broad, uneven oxygen-rich molecular opacity (TiO-like absorbing regions,
 * not S-star ZrO patches or carbon-star streaky smog). Fine detail is
 * subdued. Placement and depth are illustrative; the journal measures no
 * band strength or chemistry. */
function mGiantPhotosphere(profileScale: number, x: number, y: number, z: number, seed: number,
  n: (f: number, off?: number) => number, fine: number): number[] {
  const s = profileScale * (0.75 + 0.5 * n(1.5, 1601));
  const warp = (f: number, off: number) => (n(f, off) - 0.5) * 1.4;
  const wx = warp(2.6, 1603), wy = warp(2.6, 1607), wz = warp(2.6, 1609);
  const islands = 1 - smooth(clamp(nearestCell(x * s + wx, y * s + wy, z * s + wz, seed + 1611) * 0.75));
  const sub = 1 - smooth(clamp(nearestCell(x * s * 2.2 + wx * 1.6, y * s * 2.2 + wy * 1.6, z * s * 2.2 + wz * 1.6, seed + 1613) * 0.9));
  const molecular = n(1.9, 1617) * 0.6 + n(4.6, 1619) * 0.4;
  const absorb = smooth(clamp((molecular - 0.46) * 2.6)) * 0.4;
  const value = (0.62 + 0.5 * (islands - 0.6) + 0.1 * (sub - 0.6) + 0.012 * (fine - 0.5)) * (1 - absorb);
  const regional = smooth(clamp((islands - 0.62) * 3)) * (1 - absorb * 1.8) * 0.8;
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(regional)), Math.round(255 * fine)];
}

/** Original red-supergiant photosphere, inspired by the published behaviour of
 * stars such as Betelgeuse and Antares but copying no observed map: a small
 * number of ENORMOUS convective structures (a couple of cells per radius,
 * strongly warped), one or two asymmetric hot regions spanning a large part
 * of the disc, soft boundaries and nonuniform molecular/atmospheric opacity.
 * Not K-giant mottling magnified and not S-star lanes. Illustration only. */
function redSupergiantPhotosphere(profileScale: number, x: number, y: number, z: number, seed: number,
  n: (f: number, off?: number) => number, fine: number): number[] {
  const s = profileScale * (0.8 + 0.4 * n(1.2, 1701));
  const warp = (f: number, off: number) => (n(f, off) - 0.5) * 1.6;
  const wx = warp(1.8, 1703), wy = warp(1.8, 1707), wz = warp(1.8, 1709);
  const giant = 1 - smooth(clamp(nearestCell(x * s + wx, y * s + wy, z * s + wz, seed + 1711) * 0.7));
  const medium = 1 - smooth(clamp(nearestCell(x * s * 3 + wx * 2, y * s * 3 + wy * 2, z * s * 3 + wz * 2, seed + 1713) * 0.9));
  let hot = 0;
  for (let k = 0; k < 2; k++) {
    const [dx, dy, dz] = seededDirection(seed + 1717, k);
    const reach = 0.45 + 0.25 * hash(k, 7, 9, seed + 1719);
    hot = Math.max(hot, smooth(clamp(((x + wx * 0.3) * dx + (y + wy * 0.3) * dy + (z + wz * 0.3) * dz - reach) / 0.45)) * (1 - 0.4 * k));
  }
  const opacity = n(2.6, 1721) * 0.6 + n(6, 1723) * 0.4;
  const veil = smooth(clamp((opacity - 0.5) * 2.2)) * 0.26;
  // M5 Package D (deferred batch-5 item 2): somewhat stronger broad-scale
  // contrast from the enormous cells and asymmetric hot regions.
  const value = (0.457 + 1.05 * (giant - 0.6) + 0.14 * (medium - 0.6) + 0.4 * hot + 0.01 * (fine - 0.5)) * (1 - veil);
  const regional = smooth(clamp((giant * 0.6 + hot * 0.6 - 0.55) * 2.5)) * (1 - veil) * 0.8;
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(regional)), Math.round(255 * fine)];
}

/** Batch 6: O shares nothing with an earlier family, but every white dwarf
 * starts with D; a whole-code salt keeps each code's field independent.
 * Zero for every earlier family (their seeds are unchanged). */
function batch6Salt(family: string): number {
  if (family !== 'O' && !(family in WHITE_DWARF_STYLE)) return 0;
  let h = 0;
  for (const c of family) h = (h * 131 + c.charCodeAt(0)) % 1000003;
  return 47017 + h;
}

/** Original O-star photosphere. A very hot, mostly ionised radiative
 * atmosphere: no convective granulation, spots or lanes. Visible structure is
 * deliberately restrained: soft, broad wave-like brightness (a few seeded
 * low-order standing waves), very fine SPARSE turbulent/opacity flecks and a
 * gentle anisotropy (texture stretched along a seeded axis, evoking
 * line-driven flow near the surface). Unlike the B dwarf's granules, the B
 * supergiant's soft macroturbulent patches or the Wolf-Rayet wind base's
 * dense clumps and filaments. Illustration only; no measured surface. */
function oPhotosphere(x: number, y: number, z: number, seed: number,
  n: (f: number, off?: number) => number, fine: number): number[] {
  let waves = 0;
  for (let k = 0; k < 3; k++) {
    const [dx, dy, dz] = seededDirection(seed + 1801, k);
    waves += Math.sin((x * dx + y * dy + z * dz) * (1.6 + k * 0.7) * Math.PI + hash(k, 3, 5, seed + 1803) * 6.283);
  }
  waves /= 3;
  const [ax, ay, az] = seededDirection(seed + 1807, 0);
  const along = x * ax + y * ay + z * az;
  // Anisotropic turbulence: compressed along the seeded axis.
  const sx = x + ax * along * 1.8, sy = y + ay * along * 1.8, sz = z + az * along * 1.8;
  const streak = noise(sx * 9, sy * 9, sz * 9, seed + 1811);
  const flecks = smooth(clamp((n(70, 1813) * 0.6 + n(150, 1817) * 0.4 - 0.62) * 4));
  const value = 0.64 + 0.1 * waves + 0.09 * (streak - 0.5) + 0.07 * (flecks - 0.2) + 0.015 * (fine - 0.5);
  const regional = smooth(clamp((waves - 0.2) * 1.5)) * 0.4;
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(regional)), Math.round(255 * fine)];
}

/** Approximate, spectrally motivated white-dwarf opacity styles (art only):
 * `broad` low-frequency brightness variation, `fine` restrained small-scale
 * opacity texture, `patch` soft broad regions (DQ carbon opacity), `metal`
 * very faint fine mottling for Z (metal-line) classes. Every amplitude is a
 * few percent: a high-gravity photosphere is very smooth in visible light, and
 * spectral lines never become visible stripes or spots. DA/DB/DC at the same
 * temperature are expected to look nearly the same. */
const WHITE_DWARF_STYLE = {
  D: { broad: 0.02, fine: 0.012, patch: 0, metal: 0 },
  DA: { broad: 0.025, fine: 0.012, patch: 0, metal: 0 },
  DAB: { broad: 0.025, fine: 0.015, patch: 0, metal: 0 },
  DAO: { broad: 0.022, fine: 0.01, patch: 0, metal: 0 },
  DAZ: { broad: 0.025, fine: 0.012, patch: 0, metal: 0.012 },
  DAV: { broad: 0.025, fine: 0.012, patch: 0, metal: 0 },
  DB: { broad: 0.022, fine: 0.018, patch: 0, metal: 0 },
  DBZ: { broad: 0.022, fine: 0.018, patch: 0, metal: 0.012 },
  DBV: { broad: 0.022, fine: 0.018, patch: 0, metal: 0 },
  DO: { broad: 0.018, fine: 0.008, patch: 0, metal: 0 },
  DOV: { broad: 0.018, fine: 0.008, patch: 0, metal: 0 },
  DQ: { broad: 0.02, fine: 0.012, patch: 0.035, metal: 0 },
  DC: { broad: 0.015, fine: 0.008, patch: 0, metal: 0 },
  DCV: { broad: 0.015, fine: 0.008, patch: 0, metal: 0 },
  DX: { broad: 0.02, fine: 0.012, patch: 0, metal: 0 }
} as const;

/** Shared original white-dwarf photosphere: smooth, compact, opaque. */
function whiteDwarfPhotosphere(style: { broad: number; fine: number; patch: number; metal: number },
  n: (f: number, off?: number) => number, fine: number): number[] {
  const broad = n(1.8, 1901) * 0.6 + n(3.6, 1903) * 0.4;
  const small = n(28, 1907) * 0.6 + n(64, 1909) * 0.4;
  const patch = smooth(clamp((n(2.4, 1913) - 0.5) * 2.5));
  const metal = n(110, 1917);
  const value = 0.72 + style.broad * 2 * (broad - 0.5) + style.fine * 2 * (small - 0.5) - style.patch * patch
    + style.metal * 2 * (metal - 0.5) + 0.004 * (fine - 0.5);
  const regional = smooth(clamp((broad - 0.6) * 3)) * 0.25;
  return [Math.round(255 * clamp(value)), Math.round(255 * clamp(regional)), Math.round(255 * fine)];
}

/** Streaky molecular haze: latitude bands bent by low-frequency noise. Uses
 * only y and the 3D noise field, so seams and poles stay consistent. */
function latitudeStreak(y: number, n: (f: number, off?: number) => number): number {
  return 0.5 + 0.5 * Math.sin(y * 9 + (n(2, 871) - 0.5) * 6);
}

export function bakeStellarMap(family: StellarFamily, variant: number, width = STELLAR_MAP_WIDTH, height = STELLAR_MAP_HEIGHT): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 || width > 2048 || height > 1024) throw new RangeError('Invalid stellar map dimensions');
  const pixels = new Uint8Array(width * height * 4);
  if (family in DWARF_STYLE) {
    bakeDwarfMap(family as keyof typeof DWARF_STYLE, variant, width, height, pixels);
    return pixels;
  }
  // L: the low-frequency condensate clumps on a 3x coarser grid (bake cost).
  const clumps = family === 'L' ? coarseField(width, height, 3, (x, y, z) => lClumpsAt(x, y, z, 41719 + variant * 7919 + 'L'.charCodeAt(0) * 101)) : null;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = sampleField(family, variant, (x + 0.5) / width, (y + 0.5) / height, clumps ? clumps((x + 0.5) / width, (y + 0.5) / height) : null);
    const offset = (y * width + x) * 4;
    pixels[offset] = value[0]; pixels[offset + 1] = value[1]; pixels[offset + 2] = value[2];
    pixels[offset + 3] = value[3] ?? 255;
  }
  return pixels;
}

/**
 * Dwarf bake with the low-frequency G field (network cells 5-9 per radius or
 * radiative patches 2-4 per radius) evaluated on a 3x coarser grid and
 * interpolated bilinearly (wrapping in longitude), removing a second
 * full-resolution Worley pass. R, B and A are bit-identical to
 * `stellarSample`; G is its band-limited version (tested bound), and spots
 * are tested against per-bucket candidate lists, not the whole catalogue.
 */
function bakeDwarfMap(family: keyof typeof DWARF_STYLE, variant: number, width: number, height: number, pixels: Uint8Array) {
  if (!Number.isInteger(variant) || variant < 0 || variant > 2) throw new RangeError('Invalid stellar pattern');
  const style = DWARF_STYLE[family];
  const seed = 41719 + variant * 7919 + family.charCodeAt(0) * 101;
  // Spot buckets on a 64 x 32 lat/lon grid: each pixel tests only the spots
  // that can reach its bucket (identical coverage values to stellarSample).
  const spots = dwarfSpots(style, seed), BW = 64, BH = 32;
  const buckets: Spot[][] = Array.from({ length: BW * BH }, () => []);
  for (const spot of spots) {
    const lat = Math.asin(Math.max(-1, Math.min(1, spot.y))), lon = Math.atan2(spot.z, spot.x);
    const r = spot.radius * 1.3 + Math.PI / BH; // reach plus one bucket of margin
    const j0 = Math.max(0, Math.floor(((lat - r) / Math.PI + 0.5) * BH)), j1 = Math.min(BH - 1, Math.floor(((lat + r) / Math.PI + 0.5) * BH));
    for (let j = j0; j <= j1; j++) {
      const rowLat = Math.min(Math.abs((j / BH - 0.5) * Math.PI), Math.abs(((j + 1) / BH - 0.5) * Math.PI));
      const span = Math.cos(rowLat) < r ? Math.PI : Math.min(Math.PI, r / Math.cos(rowLat) + Math.PI / BW * 2);
      const lonCentre = ((lon / (2 * Math.PI)) % 1 + 1) % 1 * BW;
      const width = Math.ceil(span / (2 * Math.PI) * BW) + 1;
      for (let k = -width; k <= width; k++) {
        const i = ((Math.floor(lonCentre) + k) % BW + BW) % BW;
        const bucket = buckets[j * BW + i];
        if (!bucket.includes(spot)) bucket.push(spot);
      }
    }
  }
  // Radiative patches (2-4 per radius) tolerate an 8x coarser grid; the
  // network (5-9 per radius, broad boundaries) uses 3x.
  const largeAt = coarseField(width, height, style.network > 0 ? 3 : 8, (x, y, z) => dwarfLarge(style, x, y, z, seed));
  for (let py = 0; py < height; py++) {
    const v = (py + 0.5) / height;
    for (let px = 0; px < width; px++) {
      const u = (px + 0.5) / width;
      const large = largeAt(u, v);
      const [x, y, z] = spherePoint(u, v);
      const value = dwarfPhotosphere(style, x, y, z, seed, large, buckets[Math.min(BH - 1, Math.floor(v * BH)) * BW + Math.min(BW - 1, Math.floor(u * BW))]);
      const offset = (py * width + px) * 4;
      pixels[offset] = value[0]; pixels[offset + 1] = value[1]; pixels[offset + 2] = value[2]; pixels[offset + 3] = value[3];
    }
  }
}

function spherePoint(u: number, v: number): [number, number, number] {
  const lat = (v - 0.5) * Math.PI, lon = u * 2 * Math.PI, c = Math.cos(lat);
  return [c * Math.cos(lon), Math.sin(lat), c * Math.sin(lon)];
}

/** Evaluate a low-frequency spherical field on a grid `factor` times coarser
 * than the bake and return a bilinear lookup (wrapping in longitude, clamped
 * at the poles). Bake-cost optimisation for smooth fields only. */
function coarseField(width: number, height: number, factor: number, field: (x: number, y: number, z: number) => number): (u: number, v: number) => number {
  const cw = Math.max(16, Math.ceil(width / factor)), ch = Math.max(8, Math.ceil(height / factor));
  const grid = new Float32Array(cw * ch);
  for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) grid[j * cw + i] = field(...spherePoint((i + 0.5) / cw, (j + 0.5) / ch));
  return (u, v) => {
    const fy = Math.max(0, Math.min(ch - 1, v * ch - 0.5)), j0 = Math.floor(fy), j1 = Math.min(ch - 1, j0 + 1), ty = fy - j0;
    const fx = u * cw - 0.5, i0 = Math.floor(fx), tx = fx - i0;
    const a = ((i0 % cw) + cw) % cw, b = (a + 1) % cw;
    return (grid[j0 * cw + a] * (1 - tx) + grid[j0 * cw + b] * tx) * (1 - ty) + (grid[j1 * cw + a] * (1 - tx) + grid[j1 * cw + b] * tx) * ty;
  };
}
