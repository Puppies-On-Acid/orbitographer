/**
 * M3 Priority 9 Phase C2: planetary-nebula INTERIOR skies, pure CPU reference.
 *
 * Applies only to a validated C1 `planetary-host` (exact catalogue System +
 * StarPos cross-check). The host star sits at the nebula's centre, and a
 * planetary system (light-hours) is negligible against a planetary nebula
 * (~0.3-3 ly, illustrative), so the nebula is seen as a direction-only,
 * camera-centred 360 degree sky that surrounds the whole orrery and never
 * moves while navigating inside the system.
 *
 * `src/rendering/planetaryNebulaLayer.ts` contains the GLSL bake that MUST
 * mirror this file (same hash, noise, fields, march and composite); change
 * both together and bump PLANETARY_INTERIOR_RECIPE_VERSION.
 *
 * ## What is and is not data
 * - Identity and position: EDAstro catalogue + journal StarPos (C1).
 * - EVERYTHING ELSE IS ILLUSTRATIVE ART: family, shape, size ratios,
 *   orientation, colours and brightness are seeded from the exact catalogue
 *   Name/System and the recipe version. Elite does not record them, and no
 *   observational image is copied or traced.
 * - Families are informed by published planetary-nebula morphology: round
 *   and elliptical shells are most common, bipolar forms rarer, and
 *   point-symmetric outflows cut across shapes (Stanghellini et al.,
 *   astro-ph/0002073); NGC 7027 shows a bright elliptical core, a dusty
 *   equatorial belt, point-symmetric collimated outflows and faint concentric
 *   shells (HST/WFC3, arXiv:2210.01859); the Helix shows cometary knots.
 * - Palettes follow emission-line physics only loosely: high-ionisation
 *   [O III]/He II light (teal/blue) concentrates inside, lower-ionisation
 *   [N II]/H-alpha (red) outside. They are restrained artistic choices, not
 *   measured colours.
 *
 * ## Display contract (unchanged from Phase B)
 * The nebula's surface brightness is expressed in Phase B luminance units via
 * C1's calibration and ADDED to the galaxy's luminance reconstructed from the
 * baked cube; the sum goes through Phase B's own absolute display curve. Dust
 * in the nebula dims the galaxy behind it (and field stars, via the cube's
 * alpha). No visibility enhancement and no tint: directions without nebular
 * structure keep the galaxy's (mostly black) sky.
 */
import { SKY_MODEL, SKY_QUALITY, fbm, hash3, valueNoise, type SkyQuality, type Vec3 } from './galacticSky.ts';
import { luminanceForSurfaceBrightness } from './nebulaEnvironment.ts';
import type { NebulaEntry } from './nebulaCatalogue.ts';
import type { NebulaEnvironment } from './nebulaEnvironment.ts';
import { fnv1a32, mulberry32 } from './seededRandom.ts';

/**
 * Appearance version (cache keys, disclosure). v2: C2 refinement (waist,
 * cometary knots, sharper detail, Enhanced visibility). v3: irregular,
 * fragmented filaments (no lattice-scale loop network).
 */
export const PLANETARY_INTERIOR_RECIPE_VERSION = 3;
/**
 * Seed epoch: part of every identity seed. Kept at 1 so a refinement never
 * reshuffles which family/palette/orientation a catalogued nebula has.
 */
export const IDENTITY_SEED_EPOCH = 1;

/** Nebula visibility: Natural keeps Phase B's display contract; Enhanced is an opt-in presentation aid (not physical). */
export type NebulaVisibility = 'natural' | 'enhanced';
/**
 * Enhanced visibility (interiors only): the nebula's own luminance, relative
 * to its illustrative peak, is raised with a contrast power so bright
 * structure gains far more than faint emission (no uniform fog), and nebular
 * dust lanes deepen. Physical lighting and the galaxy are untouched.
 */
export const ENHANCED_VISIBILITY = Object.freeze({ gain: 6, power: 1.6, floor: 0.04, dustPower: 1.6, maxRelative: 8, saturation: 1 });

export type InteriorFamily = 'shell' | 'knotted' | 'bipolar' | 'jets';
export const INTERIOR_FAMILIES: readonly InteriorFamily[] = ['shell', 'knotted', 'bipolar', 'jets'];
/** Illustrative family weights: shells most common (as in observed samples), every family represented. */
export const FAMILY_WEIGHTS: Readonly<Record<InteriorFamily, number>> = Object.freeze({ shell: 0.34, knotted: 0.22, bipolar: 0.24, jets: 0.2 });

type Rgb = readonly [number, number, number];
export interface InteriorPalette { readonly id: string; readonly inner: Rgb; readonly outer: Rgb; readonly halo: Rgb }
/** Restrained, line-informed palettes (linear RGB chroma; luminance is normalised away). Artistic. */
export const INTERIOR_PALETTES: readonly InteriorPalette[] = Object.freeze([
  { id: 'oxygen-core', inner: [0.18, 0.84, 0.76], outer: [0.95, 0.2, 0.24], halo: [0.6, 0.28, 0.48] },
  { id: 'helium-blue', inner: [0.32, 0.54, 1.0], outer: [0.9, 0.24, 0.56], halo: [0.44, 0.32, 0.64] },
  { id: 'nitrogen-rim', inner: [0.36, 0.9, 0.58], outer: [1.0, 0.15, 0.16], halo: [0.7, 0.26, 0.3] },
  { id: 'low-excitation', inner: [0.6, 0.86, 0.96], outer: [1.0, 0.36, 0.24], halo: [0.66, 0.38, 0.42] }
]);

/** March length (units of the nominal shell radius) and steps per quality. */
export const INTERIOR_MARCH = Object.freeze({ extent: 2.0, steps: { basic: 40, enhanced: 64 } as Record<SkyQuality, number> });
/**
 * The nebula field is marched into its own lower-resolution half-float cube
 * (its structure is smooth on these scales) and composited at full sky
 * resolution (Enhanced matches the 512 px sky cube; Basic stays at 128).
 */
export const INTERIOR_CUBE_SIZE: Readonly<Record<SkyQuality, number>> = Object.freeze({ basic: 128, enhanced: 512 });
/** Directions used to normalise brightness (98th percentile -> peakMag). */
export const NORMALISATION_SAMPLES = 256;

export interface PlanetaryInteriorRecipe {
  readonly version: number;
  readonly id: string;
  readonly name: string;
  readonly system: string;
  readonly seed: number;
  readonly family: InteriorFamily;
  readonly palette: InteriorPalette;
  /** Symmetry axis and perpendicular basis in the Galactic DISPLAY frame (a convention, not data). */
  readonly axis: Vec3; readonly e1: Vec3; readonly e2: Vec3;
  readonly shellRadius: number; readonly ellipticity: number; readonly shellWidth: number;
  readonly innerRatio: number; readonly innerGain: number;
  readonly haloGain: number; readonly ringPeriod: number;
  readonly patchScale: number; readonly patchThreshold: number;
  readonly filamentScale: number; readonly filamentGain: number;
  /** Cometary knots: cells per unit, head gain, tail dust, tail length (cells), tangential sweep, occupancy. */
  readonly knotScale: number; readonly knotGain: number; readonly knotDust: number;
  readonly knotTail: number; readonly knotSwirl: number; readonly knotDensity: number;
  readonly lobeLength: number; readonly lobeWidth: number; readonly torusRadius: number; readonly torusDust: number;
  /**
   * Point-symmetric outflows: base directions, perpendiculars and a precession
   * curl (radians per shell radius). Seen from the central star a straight jet
   * is end-on (a spot); a precessing, S-shaped outflow projects to an arc.
   */
  readonly jetAxes: readonly Vec3[]; readonly jetPerps: readonly Vec3[]; readonly jetCurl: number; readonly jetGain: number;
  readonly shellDust: number;
  readonly noiseOffset: Vec3;
  /** 98th-percentile interior surface brightness (V mag/arcsec^2). Illustrative. */
  readonly peakMag: number;
  /** Chroma retained for the nebula's own light (Phase B's galaxy uses 0.42). */
  readonly saturation: number;
}

// ---------------------------------------------------------------------------
// Deterministic seeding from the exact catalogue identity.
// ---------------------------------------------------------------------------
export function identitySeed(name: string, system: string): number {
  const text = `${name}\u0000${system}\u0000pni-v${IDENTITY_SEED_EPOCH}`;
  return fnv1a32(text);
}
const rng = mulberry32;
const range = (r: () => number, a: number, b: number) => a + (b - a) * r();
const normalize = (v: Vec3): Vec3 => { const l = Math.hypot(v.x, v.y, v.z) || 1; return { x: v.x / l, y: v.y / l, z: v.z / l }; };
const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const scale = (a: Vec3, k: number): Vec3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });

function pickWeighted<T extends string>(r: () => number, weights: Readonly<Record<T, number>>): T {
  const keys = Object.keys(weights) as T[];
  const total = keys.reduce((s, k) => s + weights[k], 0);
  let u = r() * total;
  for (const k of keys) { u -= weights[k]; if (u <= 0) return k; }
  return keys[keys.length - 1];
}

/** The seeded, versioned recipe for one catalogued planetary nebula (only ever called for a validated host). */
export function planetaryInteriorRecipe(entry: Pick<NebulaEntry, 'name' | 'system' | 'type'>): PlanetaryInteriorRecipe {
  if (entry.type !== 'planetary') throw new Error('Planetary interiors exist only for EDAstro `planetary` entries');
  const seed = identitySeed(entry.name, entry.system);
  const r = rng(seed);
  const family = pickWeighted(r, FAMILY_WEIGHTS);
  const palette = INTERIOR_PALETTES[Math.floor(r() * INTERIOR_PALETTES.length) % INTERIOR_PALETTES.length];
  const zr = 2 * r() - 1, phi = 2 * Math.PI * r();
  const axis = normalize({ x: Math.sqrt(1 - zr * zr) * Math.cos(phi), y: zr, z: Math.sqrt(1 - zr * zr) * Math.sin(phi) });
  const helper = Math.abs(axis.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const twist = 2 * Math.PI * r();
  const u = normalize(cross(axis, helper)), v = cross(axis, u);
  const e1 = add(scale(u, Math.cos(twist)), scale(v, Math.sin(twist))), e2 = cross(axis, e1);
  const jetCount = family === 'jets' ? 2 + Math.floor(r() * 2) : 0;
  const precession = range(r, 0.12, 0.32);
  const jetAxes: Vec3[] = [];
  for (let k = 0; k < jetCount; k++) {
    const a = precession * (k + 1) / jetCount, b = twist + k * 2.1;
    jetAxes.push(normalize(add(scale(axis, Math.cos(a)), add(scale(e1, Math.sin(a) * Math.cos(b)), scale(e2, Math.sin(a) * Math.sin(b))))));
  }
  const jetPerps = jetAxes.map((j, k) => normalize(cross(j, k % 2 ? e2 : e1)));
  const jetCurl = family === 'jets' ? range(r, 0.9, 1.6) * (r() < 0.5 ? -1 : 1) : 0;
  return {
    version: PLANETARY_INTERIOR_RECIPE_VERSION, id: entry.name, name: entry.name, system: entry.system, seed, family, palette,
    axis, e1, e2,
    shellRadius: range(r, 0.62, 0.82),
    ellipticity: family === 'shell' ? range(r, 0.0, 0.55) : range(r, 0.2, 0.7),
    shellWidth: range(r, 0.05, 0.1),
    innerRatio: range(r, 0.42, 0.62), innerGain: range(r, 0.2, 0.5),
    haloGain: range(r, 0.025, 0.07), ringPeriod: range(r, 0.09, 0.16),
    patchScale: range(r, 2.6, 4.4),
    // Closed shells surround the viewer twice (inner + outer): sparser patches keep dark sky between them.
    patchThreshold: family === 'shell' ? range(r, 0.615, 0.655) : range(r, 0.575, 0.625),
    filamentScale: range(r, 11, 17), filamentGain: range(r, 1.5, 3.5),
    knotScale: family === 'knotted' ? range(r, 6.5, 9) : 8, knotGain: family === 'knotted' ? range(r, 1.6, 3.0) : 0,
    knotDust: family === 'knotted' ? range(r, 6, 14) : 0,
    lobeLength: range(r, 1.2, 1.7), lobeWidth: range(r, 0.45, 0.7), torusRadius: range(r, 0.2, 0.32),
    torusDust: family === 'bipolar' ? range(r, 18, 34) : 0,
    jetAxes, jetPerps, jetCurl, jetGain: family === 'jets' ? range(r, 0.9, 1.6) : 0,
    shellDust: range(r, 0.6, 2.0),
    noiseOffset: { x: range(r, -500, 500), y: range(r, -500, 500), z: range(r, -500, 500) },
    peakMag: range(r, 18.2, 19.4),
    saturation: 0.95,
    // v2 parameters: drawn AFTER every v1 draw so earlier values are unchanged.
    knotTail: range(r, 0.36, 0.48), knotSwirl: range(r, 0.7, 1.3) * (r() < 0.5 ? -1 : 1), knotDensity: range(r, 0.32, 0.48)
  };
}

// ---------------------------------------------------------------------------
// The 3D emission/dust field in nebula-local coordinates (mirrored in GLSL).
// ---------------------------------------------------------------------------
const sq = (x: number) => x * x;
const smoothstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const shellProfile = (r: number, radius: number, width: number) => Math.exp(-sq((r - radius) / width));
const FAMILY_INDEX: Record<InteriorFamily, number> = { shell: 0, knotted: 1, bipolar: 2, jets: 3 };
export const familyIndex = (f: InteriorFamily) => FAMILY_INDEX[f];

/** Emission per colour component (inner = high-ionisation, outer = low-ionisation, halo) and dust optical depth per unit. */
export interface FieldSample { readonly inner: number; readonly outer: number; readonly halo: number; readonly dust: number }

/** Below this noise-free envelope a sample cannot contribute visibly: noise is skipped (CPU and GPU alike). */
export const FIELD_SKIP_ENVELOPE = 1e-4;

/**
 * Cometary knot in the grid cell containing p: a compact bright head and a
 * tail streaming downstream. Real tails point radially away from the star,
 * which from the star itself would hide them behind their heads; the tail is
 * therefore swept by a tangential swirl (ARTISTIC, so it reads in projection).
 * Head jitter plus tail length stay inside the cell (no neighbour lookups).
 */
/** The knot (head centre and tail direction) of the cell containing p, or null if the cell is empty. */
export function cometKnotCell(rec: PlanetaryInteriorRecipe, p: Vec3): { center: Vec3; dir: Vec3 } | null {
  const ks = rec.knotScale, o = rec.noiseOffset;
  const ix = Math.floor(p.x * ks), iy = Math.floor(p.y * ks), iz = Math.floor(p.z * ks);
  const ox = Math.floor(o.x), oy = Math.floor(o.y), oz = Math.floor(o.z);
  if (hash3(ix + ox, iy + oy, iz + oz) > rec.knotDensity) return null;
  const c = {
    x: (ix + 0.5 + 0.34 * (hash3(ix + ox + 101, iy + oy, iz + oz) - 0.5)) / ks,
    y: (iy + 0.5 + 0.34 * (hash3(ix + ox, iy + oy + 101, iz + oz) - 0.5)) / ks,
    z: (iz + 0.5 + 0.34 * (hash3(ix + ox, iy + oy, iz + oz + 101) - 0.5)) / ks
  };
  const rh = normalize(c);
  const tang = normalize(cross(rec.axis, rh));
  return { center: c, dir: normalize(add(rh, scale(tang, rec.knotSwirl))) };
}

export function cometKnot(rec: PlanetaryInteriorRecipe, p: Vec3): { head: number; tail: number } {
  const cell = cometKnotCell(rec, p);
  if (!cell) return { head: 0, tail: 0 };
  const ks = rec.knotScale, c = cell.center, dir = cell.dir;
  const d = { x: p.x - c.x, y: p.y - c.y, z: p.z - c.z };
  const u = dot(d, dir), d2 = dot(d, d), perp2 = Math.max(0, d2 - u * u);
  const hr = 0.07 / ks, len = rec.knotTail / ks;
  const head = Math.exp(-d2 / (hr * hr));
  const tw = (0.05 + 0.08 * Math.min(1, Math.max(0, u / len))) / ks;
  const tail = u > 0 && u < len ? Math.exp(-perp2 / (tw * tw)) * (1 - u / len) : 0;
  return { head, tail };
}

/**
 * Filament strength at p (shared by every family). v3 replaces the 0.5 level
 * set of ONE value-noise octave, which drew closed, rounded loops repeating
 * at the lattice scale (a procedural web), with:
 * 1. a low-frequency domain warp that bends and stretches contours
 *    asymmetrically;
 * 2. two-octave primary ridges (structure at two scales);
 * 3. variable ridge sharpness (thickness changes along and between strands);
 * 4. fragmentation gaps that break strands irregularly;
 * 5. weaker fine branches at 1.9x frequency, near the main strands.
 * Uses only the recipe's existing scale and noise offset (no new seed draws).
 */
export const FILAMENT_MAX = 1.25;
export function filamentField(rec: PlanetaryInteriorRecipe, p: Vec3): number {
  const o = rec.noiseOffset, s = rec.filamentScale, wf = 0.31;
  const qx = p.x * s + o.y, qy = p.y * s + o.z, qz = p.z * s + o.x;
  const wx = fbm(qx * wf + 13.7, qy * wf + 2.1, qz * wf + 7.9, 2) - 0.5;
  const wy = fbm(qx * wf + 41.3, qy * wf + 19.4, qz * wf + 3.3, 2) - 0.5;
  const wz = fbm(qx * wf + 77.1, qy * wf + 5.6, qz * wf + 29.8, 2) - 0.5;
  const ax = qx + 1.7 * wx, ay = qy + 1.7 * wy, az = qz + 1.7 * wz;
  const r1 = Math.max(0, 1 - Math.abs(fbm(ax, ay, az, 2) - 0.5) * 4.2);
  const sharp = 5 + 9 * valueNoise(ax * 0.23 + 5.5, ay * 0.23 + 1.7, az * 0.23 + 9.1);
  const frag = smoothstep(0.32, 0.62, valueNoise(ax * 0.47 + 91.7, ay * 0.47 + 23.9, az * 0.47 + 61.3));
  const r2 = Math.pow(1 - Math.abs(2 * valueNoise(ax * 1.9 + 33.3, ay * 1.9 + 8.8, az * 1.9 + 17.4) - 1), 14);
  return frag * (Math.pow(r1, sharp) + 0.25 * r2 * (0.2 + 0.8 * r1 * r1));
}

/** Emission components and dust at point p (display frame, shell-radius units). */
export function interiorField(rec: PlanetaryInteriorRecipe, p: Vec3): FieldSample {
  const r = Math.hypot(p.x, p.y, p.z);
  if (r < 1e-6) return { inner: 0, outer: 0, halo: 0, dust: 0 };
  const z = dot(p, rec.axis), mu = z / r, rho = Math.sqrt(Math.max(0, r * r - z * z));
  const a = rec.shellRadius, w = rec.shellWidth;
  // 1. Noise-free geometry. Outer (low-ionisation) structures: shell rims,
  // lobe walls, knots. Inner (high-ionisation): inner shell, core, jets.
  let outerBody = 0, innerBody = 0, halo = 0, exactDust = 0, noisyDust = 0, knotEnv = 0, knotDustEnv = 0, jetEnv = 0, radius = a;
  if (rec.family === 'bipolar') {
    const t = Math.abs(z) / rec.lobeLength;
    const lobe = t < 1 ? rec.lobeWidth * 2.2 * Math.sqrt(t) * Math.pow(1 - t, 0.7) : 0;
    // v2: lobes start away from the star and the waist is pinched, so the
    // equatorial band stays dark between two distinguishable lobes.
    const waist = smoothstep(0.12, 0.38, Math.abs(mu));
    const wall = t < 1 ? shellProfile(rho, lobe, w) / (0.35 + t) * smoothstep(0.06, 0.22, t) : 0;
    const core = 1.4 * shellProfile(r, a * 0.38, w * 0.6) * sq(1 / (1 + 0.6 * mu * mu));
    outerBody = wall * waist; innerBody = 0.6 * core * waist;
    halo = rec.haloGain * 0.6 * Math.exp(-Math.max(0, r - rec.lobeLength) / 0.35) * (r > 0.5 * rec.lobeLength ? 1 : 0);
    exactDust = rec.torusDust * Math.exp(-sq((rho - rec.torusRadius) / 0.1)) * Math.exp(-sq(z / 0.08));
  } else {
    radius = a * (1 + rec.ellipticity * mu * mu);
    const dilution = sq(a / radius);
    outerBody = shellProfile(r, radius, w) * dilution;
    innerBody = rec.innerGain * shellProfile(r, radius * rec.innerRatio, w * 0.7) * dilution;
    halo = r > radius ? rec.haloGain * Math.exp(-(r - radius) / 0.35) * (0.55 + 0.45 * Math.cos(2 * Math.PI * (r - radius) / rec.ringPeriod)) : 0;
    noisyDust = rec.shellDust * shellProfile(r, radius * 1.05, w * 1.3);
    if (rec.family === 'knotted') {
      knotEnv = rec.knotGain * shellProfile(r, radius * 0.97, w * 1.6);
      knotDustEnv = rec.knotDust * shellProfile(r, radius, w * 2);
    }
    if (rec.family === 'jets') {
      rec.jetAxes.forEach((j, k) => {
        // Centreline direction at radius r precesses about the base axis.
        const u = rec.jetPerps[k], c = Math.cos(rec.jetCurl * r), sn = Math.sin(rec.jetCurl * r);
        const dx = j.x * c + u.x * sn, dy = j.y * c + u.y * sn, dz = j.z * c + u.z * sn;
        const off = Math.min(Math.hypot(p.x - dx * r, p.y - dy * r, p.z - dz * r), Math.hypot(p.x + dx * r, p.y + dy * r, p.z + dz * r));
        const along = smoothstep(0.12, 0.3, r) * smoothstep(1.75, 1.3, r);
        jetEnv += rec.jetGain * Math.exp(-sq(off / (0.007 + 0.018 * r))) * along;
        jetEnv += rec.jetGain * 0.9 * Math.exp(-sq(off / 0.035) - sq((r - 1.45) / 0.09)); // bow shocks
      });
    }
  }
  // 2. Early out: nothing noise-modulated can contribute here.
  if ((outerBody + innerBody) * (0.12 + FILAMENT_MAX * rec.filamentGain) + halo + knotEnv + noisyDust + knotDustEnv + jetEnv < FIELD_SKIP_ENVELOPE) {
    return { inner: 0, outer: 0, halo: 0, dust: exactDust };
  }
  // 3. Noise: gaps between structures are genuinely empty (a viewer at the
  // centre would otherwise see a closed shell in every direction: a tint).
  const o = rec.noiseOffset;
  const mask = smoothstep(rec.patchThreshold - 0.045, rec.patchThreshold + 0.045,
    fbm(p.x * rec.patchScale + o.x, p.y * rec.patchScale + o.y, p.z * rec.patchScale + o.z, 3));
  // Independent patches for the inner zone, so inner and outer light vary
  // by direction instead of always summing to one mixed colour.
  const innerMask = innerBody > 0 ? smoothstep(rec.patchThreshold - 0.03, rec.patchThreshold + 0.09,
    fbm(p.x * rec.patchScale + o.x + 37.1, p.y * rec.patchScale + o.y + 11.9, p.z * rec.patchScale + o.z + 23.3, 3)) : 0;
  const filament = filamentField(rec, p);
  let dust = exactDust, knots = 0, jets = 0;
  // Outflows are clumpy (knots along the flow), not smooth tubes.
  if (jetEnv > 0) jets = jetEnv * (0.3 + 0.7 * smoothstep(0.3, 0.75, valueNoise(p.x * 6 + o.y * 1.3, p.y * 6 + o.z * 1.3, p.z * 6 + o.x * 1.3)));
  if (noisyDust > 0) dust += noisyDust * smoothstep(0.5, 0.75, valueNoise(p.x * 5 + o.z, p.y * 5 + o.x, p.z * 5 + o.y));
  if (knotEnv > 0) {
    const k = cometKnot(rec, p);
    knots = knotEnv * (2.2 * k.head + 1.2 * k.tail);
    dust += knotDustEnv * 0.25 * k.tail;
  }
  // Filaments carry most of the light inside the patches (sheets and threads, not clouds).
  const fil = 0.12 + rec.filamentGain * filament;
  return {
    inner: innerBody * (0.02 + 0.98 * innerMask) * fil + jets,
    outer: outerBody * (0.02 + 0.98 * mask) * fil + knots,
    halo: halo * mask,
    dust
  };
}

export interface InteriorRay { readonly rgb: readonly [number, number, number]; readonly transmittance: number }

/** Front-to-back march from the central star along a display direction (un-normalised emission units). */
export function marchInterior(rec: PlanetaryInteriorRecipe, dir: Vec3, steps: number): InteriorRay {
  const d = normalize(dir);
  const ds = INTERIOR_MARCH.extent / steps;
  let tau = 0, cr = 0, cg = 0, cb = 0;
  const { inner, outer, halo } = rec.palette;
  for (let i = 0; i < steps; i++) {
    const s = (i + 0.5) * ds;
    const f = interiorField(rec, scale(d, s));
    const att = Math.exp(-tau) * ds;
    cr += att * (f.inner * inner[0] + f.outer * outer[0] + f.halo * halo[0]);
    cg += att * (f.inner * inner[1] + f.outer * outer[1] + f.halo * halo[1]);
    cb += att * (f.inner * inner[2] + f.outer * outer[2] + f.halo * halo[2]);
    tau += f.dust * ds;
  }
  return { rgb: [cr, cg, cb], transmittance: Math.exp(-tau) };
}

const luminance = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** Fibonacci-sphere directions (deterministic). */
export function fibonacciDirections(n: number): Vec3[] {
  const out: Vec3[] = [];
  const g = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - 2 * (i + 0.5) / n, rr = Math.sqrt(1 - y * y);
    out.push({ x: rr * Math.cos(g * i), y, z: rr * Math.sin(g * i) });
  }
  return out;
}

const scaleCache = new Map<string, number>();
/**
 * Factor from raw march emission to Phase B luminance units: the 98th
 * percentile over NORMALISATION_SAMPLES directions maps to the recipe's
 * (illustrative) peak interior surface brightness. Cached per recipe+quality.
 */
export function interiorLuminanceScale(rec: PlanetaryInteriorRecipe, quality: SkyQuality): number {
  const key = `${rec.id}|${rec.seed}|${rec.version}|${quality}`;
  const cached = scaleCache.get(key);
  if (cached !== undefined) return cached;
  const steps = INTERIOR_MARCH.steps[quality];
  const values = fibonacciDirections(NORMALISATION_SAMPLES).map(d => luminance(marchInterior(rec, d, steps).rgb)).sort((a, b) => a - b);
  const p98 = values[Math.floor(values.length * 0.98)] || 1;
  const k = luminanceForSurfaceBrightness(rec.peakMag) / p98;
  scaleCache.set(key, k);
  if (scaleCache.size > 16) scaleCache.delete(scaleCache.keys().next().value as string);
  return k;
}

// ---------------------------------------------------------------------------
// Composite with the baked galaxy (Phase B display contract), mirrored in GLSL.
// ---------------------------------------------------------------------------
const srgbDecode = (c: number) => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
const srgbEncode = (c: number) => c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
function shown(L: number): number {
  const m = SKY_MODEL;
  if (!(L > 0)) return 0;
  const x = Math.min(1, Math.max(0, (Math.log10(L) - m.displayLogBlack) / (m.displayLogWhite - m.displayLogBlack)));
  return m.displayMax * Math.pow(x, m.displayGamma);
}

/**
 * Combine one baked galaxy texel (sRGB-encoded display colour + transmittance)
 * with the nebula ray: the galaxy's above-floor luminance is reconstructed by
 * inverting Phase B's curve (texels at black are treated as zero), dimmed by
 * nebular dust, the nebula's luminance is added and the sum re-displayed.
 */
export function compositeInterior(base: readonly [number, number, number], baseAlpha: number, ray: InteriorRay,
  luminanceScale: number, saturation: number,
  enhanced: { readonly peakLuminance: number } | null = null): { rgb: [number, number, number]; alpha: number } {
  const m = SKY_MODEL;
  const D = base.map(srgbDecode);
  const S = luminance(D);
  const Lg = S > 0 ? Math.pow(10, m.displayLogBlack + Math.pow(Math.min(1, S / m.displayMax), 1 / m.displayGamma) * (m.displayLogWhite - m.displayLogBlack)) : 0;
  const natural = luminanceScale * luminance(ray.rgb);
  let Ln = natural, transmittance = ray.transmittance;
  if (enhanced) {
    // Opt-in presentation aid: relative-to-peak luminance raised with a contrast power.
    // Emission below FLOOR of the peak stays where it was (dark gaps never fill in).
    const e = ENHANCED_VISIBILITY, x = Math.min(e.maxRelative, natural / enhanced.peakLuminance);
    const lifted = x > e.floor ? enhanced.peakLuminance * e.gain * Math.pow((x - e.floor) / (1 - e.floor), e.power) : 0;
    Ln = Math.max(natural, lifted);
    transmittance = Math.pow(transmittance, e.dustPower);
    saturation = e.saturation;
  }
  const Lgt = Lg * transmittance;
  const L = Lgt + Ln;
  const out = shown(L);
  const rgb: [number, number, number] = [0, 0, 0];
  if (L > 0 && out > 0) {
    for (let c = 0; c < 3; c++) {
      const bg = S > 0 ? D[c] / S : 1;
      const neb = natural > 0 ? 1 + (luminanceScale * ray.rgb[c] / natural - 1) * saturation : 1;
      rgb[c] = srgbEncode(Math.max(0, out * (bg * Lgt + neb * Ln) / L));
    }
  }
  return { rgb, alpha: baseAlpha * transmittance };
}

/** Steps for a quality (exported for the GLSL bake and tests). */
export const interiorSteps = (quality: SkyQuality) => INTERIOR_MARCH.steps[quality] ?? SKY_QUALITY.basic.steps;

// ---------------------------------------------------------------------------
// Which environment triggers an interior (only validated planetary hosts).
// ---------------------------------------------------------------------------
/**
 * The single C1 membership that triggers a C2 interior: `planetary-host` with
 * `identity` evidence (exact System + StarPos within tolerance). Uncertain,
 * predicted, reviewed-`inside` (real nebulae) and unknown-position results
 * never trigger one. System values are unique, so at most one host exists.
 */
export function interiorHost(env: NebulaEnvironment | null): { name: string; system: string; type: 'planetary' } | null {
  if (!env || env.observer.status !== 'known') return null;
  const m = env.memberships.find(item => item.state === 'planetary-host' && item.evidence === 'identity');
  return m && m.nebula.type === 'planetary' ? { name: m.nebula.name, system: m.nebula.system, type: 'planetary' } : null;
}

/** UI disclosure for an active interior (legend + View Settings note). */
export function describeInterior(recipe: PlanetaryInteriorRecipe, visibility: NebulaVisibility = 'natural'): { legend: string; note: string } {
  const label = recipe.name.match(/\(([^)]+)\)\s*$/)?.[1] ?? recipe.name;
  return {
    legend: `INSIDE ${label.toUpperCase()} (ILLUSTRATIVE${visibility === 'enhanced' ? ', ENHANCED VISIBILITY' : ''})`,
    note: `Inside the catalogued planetary nebula ${recipe.name} (host ${recipe.system}; EDAstro catalogue, credit EDAstro, `
      + `CMDR Orvidius and CMDR Marx). Its ${recipe.family} form, colours, size and brightness are illustrative art seeded from the `
      + `catalogue identity (recipe v${recipe.version}), not measurements.`
      + (visibility === 'enhanced' ? ' Enhanced visibility raises its contrast for viewing; it is not its natural brightness.' : '')
  };
}
