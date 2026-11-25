import { orbitingBands } from './orbitingBands.ts';
import { ringComposition } from './planetaryRings.ts';
import type { RingComposition } from './planetaryRings.ts';
import { numberField, textField } from './types.ts';
import type { BodyKind, RawScan } from './types.ts';
import { fnv1a32, mulberry32 } from './seededRandom.ts';

/**
 * M3 Priority 8 — procedural asteroid-belt model (pure domain; no Three.js).
 *
 * RECORDED (journal Scan.Rings entries named "... Belt"): Name, RingClass,
 * InnerRad, OuterRad (metres from the host centre) and MassMT (megatonnes).
 * Nothing else about a belt is recorded: no asteroid positions, counts,
 * sizes, thickness, inclination, eccentricity or radial structure.
 *  - recorded InnerRad/OuterRad bound every drawn particle EXACTLY (in the
 *    active display mapping, see asteroidBeltPlaceholder.ts);
 *  - the mean surface density Sigma = M / (pi (Ro^2 - Ri^2)) is DERIVED;
 *  - a PRESENTATION density factor (how populated the belt looks) follows
 *    log10 Sigma with a small, bounded, order-preserving slope. Recorded mass
 *    cannot determine real asteroid counts or size distributions, so it is
 *    never presented as one;
 *  - every particle (position, size, brightness, thickness, clumping,
 *    sparse regions) is ILLUSTRATIVE and seeded deterministically from the
 *    exact decimal-string SystemAddress, the system-scoped BodyID, the belt
 *    identity (name + record index) and this versioned recipe;
 *  - the belt plane is the existing inferred-plane rule (beltOrientation.ts,
 *    ADR-0005) with its provenance; thickness is a restrained, labelled
 *    illustration.
 * Missing or malformed records are flagged, never invented: a belt without
 * valid recorded radii is not drawn.
 *
 * MOTION (illustrative orbital assumption): every particle keeps one fixed
 * PHYSICAL orbital radius r = sqrt(Ri^2 + q (Ro^2 - Ri^2)) inside the
 * recorded bounds (its REAL-scale position; LOG/EXAG re-place it at the same
 * area fraction of the displayed annulus) and moves on a circular, prograde
 * Keplerian orbit in the inferred plane, omega = sqrt(GM / r^3), with GM from
 * the host's RECORDED mass (StellarMass or MassEM). Phases are a pure
 * function of the shared simulated UTC and the seeded initial angle,
 * evaluated in exact fixed-point revolutions (see `beltClock`). Without a
 * valid recorded host mass the belt is stationary: no mass or period is
 * invented. Eccentricities, inclinations and true phases are not recorded.
 */
export const BELT_RECIPE_VERSION = 'belt-recipe-1';

export type BeltComposition = RingComposition;

export interface BeltPopulation {
  /** Share of particles (weights of one composition sum to 1). */
  weight: number;
  /** Illustrative Lambert albedo of a representative body. */
  albedo: number;
  /** Illustrative sRGB tint (0-255). */
  tintSrgb: readonly [number, number, number];
  /** Log-normal sigma of per-particle brightness (facets, regolith, size). */
  spread: number;
  /** 0..1 strength of a sharp specular glint (metal surfaces). */
  glint: number;
}

export interface BeltCompositionSpec {
  label: string;
  populations: readonly BeltPopulation[];
}

/**
 * Original, scientifically informed looks (not calibrated to Elite art).
 * Asteroid albedos follow taxonomic ranges: S-type silicates ~0.2, dark
 * C-type ~0.06-0.08, M-type metallic ~0.15-0.2 with high facet contrast,
 * icy bodies ~0.4-0.6. Tints share the P6 ring palette family.
 */
export const BELT_COMPOSITIONS: Readonly<Record<BeltComposition, BeltCompositionSpec>> = Object.freeze({
  icy: { label: 'Icy', populations: [
    { weight: 0.76, albedo: 0.52, tintSrgb: [226, 233, 242], spread: 0.22, glint: 0.15 },
    { weight: 0.24, albedo: 0.26, tintSrgb: [196, 188, 178], spread: 0.25, glint: 0 }] },
  rocky: { label: 'Rocky', populations: [
    { weight: 0.62, albedo: 0.21, tintSrgb: [204, 168, 130], spread: 0.22, glint: 0 },
    { weight: 0.38, albedo: 0.075, tintSrgb: [156, 142, 128], spread: 0.25, glint: 0 }] },
  'metal-rich': { label: 'Metal-rich', populations: [
    { weight: 0.48, albedo: 0.17, tintSrgb: [182, 170, 156], spread: 0.3, glint: 0.35 },
    { weight: 0.32, albedo: 0.2, tintSrgb: [198, 164, 128], spread: 0.22, glint: 0 },
    { weight: 0.2, albedo: 0.08, tintSrgb: [146, 138, 130], spread: 0.25, glint: 0 }] },
  metallic: { label: 'Metallic', populations: [
    { weight: 0.82, albedo: 0.19, tintSrgb: [184, 190, 200], spread: 0.38, glint: 0.8 },
    { weight: 0.18, albedo: 0.14, tintSrgb: [176, 166, 154], spread: 0.28, glint: 0.3 }] },
  unknown: { label: 'Composition not recorded', populations: [
    { weight: 1, albedo: 0.15, tintSrgb: [176, 176, 176], spread: 0.25, glint: 0 }] }
});
export const BELT_MAX_POPULATIONS = 3;

/** Particle pool sizes. The renderer draws a camera-dependent prefix. */
export const BELT_PARTICLES = Object.freeze({ base: 14000, min: 4000, max: 30000, systemMax: 160000 });

/** Presentation density: f = clamp(1 + slope log10(Sigma / reference)). */
export const BELT_DENSITY = Object.freeze({
  /** ~ median derived Sigma of 5133 surveyed real belt records (kg/m^2). */
  referenceKgM2: 3000, slope: 0.12, min: 0.55, max: 1.25
});

/** Restrained illustrative thickness: Gaussian sigma_z = aspect x display
 * radius, capped at a fraction of the displayed radial width. */
export const BELT_THICKNESS = Object.freeze({ aspectMin: 0.022, aspectMax: 0.038, widthCap: 0.3, clip: 2.5 });

/** Size-frequency: truncated power law N(>s) ~ s^-alpha, s in [1, sMax]. */
export const BELT_SIZES = Object.freeze({ alpha: 2.2, sMax: 6 });

export type BeltIssueKind = 'missing-radius' | 'invalid-radius' | 'duplicate' | 'inside-host' | 'overlap'
  | 'missing-class' | 'unknown-class' | 'missing-mass' | 'invalid-mass';

export interface BeltIssue {
  kind: BeltIssueKind;
  belt: string | null;
  /** True when the issue prevents the record from being drawn. */
  excluded: boolean;
  text: string;
}

export type BeltArchetype = 'narrow' | 'moderate' | 'broad';

export interface ResolvedBelt {
  /** Index of the record within the host's Scan.Rings array. */
  index: number;
  name: string;
  ringClass: string | null;
  composition: BeltComposition;
  innerM: number;
  outerM: number;
  massMT: number | null;
  /** Derived mean surface density (kg/m^2); null without valid MassMT. */
  surfaceDensityKgM2: number | null;
  /** Illustrative relative population (1 = typical); mass-informed or default. */
  densityFactor: number;
  densityProvenance: 'mass-derived' | 'illustrative-default';
  archetype: BeltArchetype;
  /** Illustrative vertical aspect sigma_z / r. */
  thicknessAspect: number;
  /** Particle pool size (after the per-system budget). */
  particles: number;
  /** Illustrative circular Keplerian motion; null = stationary (no valid host mass). */
  motion: BeltMotion | null;
  seed: number;
  /** Stable identity of this belt's generated particle set. */
  key: string;
}

export interface BeltSystemModel {
  version: typeof BELT_RECIPE_VERSION;
  hostId: number;
  hostKind: BodyKind;
  hostRadiusM: number | null;
  /** Recorded host mass as GM (m^3/s^2), or why particles are stationary. */
  gravity: BeltHostGravity;
  belts: ResolvedBelt[];
  issues: BeltIssue[];
}

const MEGATONNE_KG = 1e9;
const km = (m: number) => (m / 1000).toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' km';

// --- Deterministic seeding ---------------------------------------------------

/** FNV-1a over UTF-16 code units of recipe|address|BodyID|name|index. The
 * SystemAddress stays exact decimal TEXT (never a JS number). */
export function beltSeed(address: string, bodyId: number, beltName: string, index: number): number {
  const text = BELT_RECIPE_VERSION + '|' + address + '|' + bodyId + '|' + beltName + '|' + index;
  return fnv1a32(text) || 0x9e3779b9;
}


function hash2(seed: number, i: number, j: number): number {
  let h = Math.imul(seed ^ Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(j | 0, 0x165667b1), 0x9e3779b1) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x85ebca77) >>> 0; h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae3d) >>> 0; h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
const fade = (t: number) => t * t * (3 - 2 * t);
/** 1D value noise in [0, 1). */
function noise1(seed: number, x: number): number {
  const k = Math.floor(x), f = fade(x - k);
  return hash2(seed, k, 0) * (1 - f) + hash2(seed, k + 1, 0) * f;
}
/** 2D value noise in [0, 1), periodic with `period` cells along x (angle). */
function noise2(seed: number, x: number, y: number, period: number): number {
  const i = Math.floor(x), j = Math.floor(y), fx = fade(x - i), fy = fade(y - j);
  const i0 = ((i % period) + period) % period, i1 = (i0 + 1) % period;
  const a = hash2(seed, i0, j), b = hash2(seed, i1, j), c = hash2(seed, i0, j + 1), d = hash2(seed, i1, j + 1);
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}
function gauss(random: () => number): number {
  const u = Math.max(1e-12, random()), v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

// --- Model ------------------------------------------------------------------

export function beltComposition(ringClass: string | null): BeltComposition {
  return ringComposition(ringClass);
}

export function beltArchetype(innerM: number, outerM: number): BeltArchetype {
  const ratio = outerM / innerM;
  return ratio < 1.6 ? 'narrow' : ratio < 4 ? 'moderate' : 'broad';
}

/** Bounded, order-preserving presentation factor from the derived Sigma. */
export function beltDensityFactor(surfaceDensityKgM2: number | null): number {
  if (surfaceDensityKgM2 === null || !(surfaceDensityKgM2 > 0) || !Number.isFinite(surfaceDensityKgM2)) return 1;
  const f = 1 + BELT_DENSITY.slope * Math.log10(surfaceDensityKgM2 / BELT_DENSITY.referenceKgM2);
  return clamp(f, BELT_DENSITY.min, BELT_DENSITY.max);
}

/** Pool size before the per-system cap: more for populated, very wide belts. */
export function beltParticleBudget(densityFactor: number, innerM: number, outerM: number): number {
  const widthFactor = 1 + 0.18 * Math.log2(Math.max(1, outerM / innerM / 2));
  return Math.round(clamp(BELT_PARTICLES.base * densityFactor * Math.min(widthFactor, 1.8), BELT_PARTICLES.min, BELT_PARTICLES.max));
}

const modelCache = new Map<string, BeltSystemModel>();
const MODEL_CACHE_LIMIT = 64;

/**
 * Resolve, validate and model every asteroid belt (named "... Belt") of one
 * host Scan. Genuine rings and unclassified records are never treated as
 * belts. Returns null when the host records no belt.
 */
export function beltSystemModel(scan: RawScan, hostKind: BodyKind, address: string, bodyId: number): BeltSystemModel | null {
  if (!Array.isArray(scan.Rings)) return null;
  // Index within the ORIGINAL Scan.Rings array: stable identity even when
  // genuine rings are interleaved with belts.
  const records: { record: Record<string, unknown>; index: number }[] = [];
  const beltSet = new Set(orbitingBands(scan).asteroidBelts);
  scan.Rings.forEach((record, index) => { if (beltSet.has(record as Record<string, unknown>)) records.push({ record: record as Record<string, unknown>, index }); });
  if (!records.length) return null;
  const hostRadiusRaw = numberField(scan, 'Radius');
  const hostRadiusM = hostRadiusRaw !== null && hostRadiusRaw > 0 ? hostRadiusRaw : null;
  const gravity = beltHostGravity(scan, hostKind);
  const key = [BELT_RECIPE_VERSION, address, bodyId, hostKind, hostRadiusM ?? '-', gravity.gm ?? gravity.reason,
    ...records.map(({ record: r, index }) => [index, textField(r, 'Name'), textField(r, 'RingClass'), r.InnerRad, r.OuterRad, r.MassMT].join(','))].join('|');
  const cached = modelCache.get(key);
  if (cached) return cached;

  const issues: BeltIssue[] = [];
  const belts: ResolvedBelt[] = [];
  const seen = new Set<string>();
  for (const { record, index } of records) {
    const name = textField(record, 'Name') ?? 'Belt ' + (index + 1);
    const inner = numberField(record, 'InnerRad'), outer = numberField(record, 'OuterRad');
    const ringClass = textField(record, 'RingClass');
    if (record.InnerRad === undefined || record.InnerRad === null || record.OuterRad === undefined || record.OuterRad === null) {
      issues.push({ kind: 'missing-radius', belt: name, excluded: true, text: name + ': InnerRad/OuterRad not recorded; belt not drawn (no radii invented).' });
      continue;
    }
    if (inner === null || outer === null || !(inner > 0) || !(outer > inner) || !Number.isFinite(outer)) {
      issues.push({ kind: 'invalid-radius', belt: name, excluded: true, text: name + ': recorded radii invalid (InnerRad ' + String(record.InnerRad) + ', OuterRad ' + String(record.OuterRad) + '); belt not drawn.' });
      continue;
    }
    const identity = [name, inner, outer, ringClass, record.MassMT].join('|');
    if (seen.has(identity)) {
      issues.push({ kind: 'duplicate', belt: name, excluded: true, text: name + ': duplicate record ignored (identical name, class, radii and mass).' });
      continue;
    }
    seen.add(identity);
    const composition = beltComposition(ringClass);
    if (!ringClass) issues.push({ kind: 'missing-class', belt: name, excluded: false, text: name + ': RingClass not recorded; neutral grey illustrative material.' });
    else if (composition === 'unknown') issues.push({ kind: 'unknown-class', belt: name, excluded: false, text: name + ': unrecognised RingClass "' + ringClass + '"; neutral grey illustrative material.' });
    if (hostRadiusM !== null && inner < hostRadiusM) issues.push({ kind: 'inside-host', belt: name, excluded: false,
      text: name + ': recorded InnerRad (' + km(inner) + ') is inside the recorded host Radius (' + km(hostRadiusM) + '); drawn as recorded.' });
    const massRaw = record.MassMT, mass = numberField(record, 'MassMT');
    let surfaceDensity: number | null = null;
    if (massRaw === undefined || massRaw === null) {
      issues.push({ kind: 'missing-mass', belt: name, excluded: false, text: name + ': MassMT not recorded; typical illustrative population density used.' });
    } else if (mass === null || !(mass > 0) || !Number.isFinite(mass)) {
      issues.push({ kind: 'invalid-mass', belt: name, excluded: false, text: name + ': MassMT invalid (' + String(massRaw) + '); typical illustrative population density used.' });
    } else {
      surfaceDensity = mass * MEGATONNE_KG / (Math.PI * (outer * outer - inner * inner));
    }
    const seed = beltSeed(address, bodyId, name, index);
    const densityFactor = beltDensityFactor(surfaceDensity);
    const jitter = mulberry32(seed ^ 0x2545f491);
    belts.push({ index, name, ringClass, composition, innerM: inner, outerM: outer,
      massMT: surfaceDensity !== null ? mass : null, surfaceDensityKgM2: surfaceDensity,
      densityFactor, densityProvenance: surfaceDensity !== null ? 'mass-derived' : 'illustrative-default',
      archetype: beltArchetype(inner, outer),
      thicknessAspect: BELT_THICKNESS.aspectMin + (BELT_THICKNESS.aspectMax - BELT_THICKNESS.aspectMin) * jitter(),
      particles: beltParticleBudget(densityFactor, inner, outer), seed,
      motion: gravity.gm !== null ? beltMotion(inner, outer, gravity.gm) : null,
      key: [BELT_RECIPE_VERSION, address, bodyId, index, name, inner, outer, composition, densityFactor].join('|') });
  }
  belts.sort((a, b) => a.innerM - b.innerM || a.index - b.index);
  for (let i = 0; i < belts.length; i++) for (let j = i + 1; j < belts.length; j++) {
    if (belts[j].innerM < belts[i].outerM) issues.push({ kind: 'overlap', belt: belts[j].name, excluded: false,
      text: belts[i].name + ' and ' + belts[j].name + ': recorded radial ranges overlap by ' + km(Math.min(belts[i].outerM, belts[j].outerM) - belts[j].innerM) + '; both drawn as recorded.' });
  }
  const model: BeltSystemModel = { version: BELT_RECIPE_VERSION, hostId: bodyId, hostKind, hostRadiusM, gravity, belts, issues };
  if (modelCache.size >= MODEL_CACHE_LIMIT) modelCache.delete(modelCache.keys().next().value!);
  modelCache.set(key, model);
  return model;
}

/** Scale every belt pool down proportionally if a system would exceed the cap. */
export function applySystemParticleBudget(belts: readonly ResolvedBelt[]): ResolvedBelt[] {
  const total = belts.reduce((sum, b) => sum + b.particles, 0);
  if (total <= BELT_PARTICLES.systemMax) return [...belts];
  const scale = BELT_PARTICLES.systemMax / total;
  return belts.map(b => ({ ...b, particles: Math.max(1, Math.floor(b.particles * scale)) }));
}

// --- Illustrative structure ---------------------------------------------------

export interface BeltFamily {
  /** Centre in normalised display-area radius q and angle (rad). */
  q: number;
  theta: number;
  sigmaQ: number;
  sigmaTheta: number;
  /** Brightness multiplier shared by family members. */
  shade: number;
}

export interface BeltStructure {
  /** Relative radial density at q in [0, 1] (soft edges, sparse regions). */
  radial(q: number): number;
  /** Relative angular x radial clumping at (theta, q); mean about 1. */
  azimuthal(theta: number, q: number): number;
  families: BeltFamily[];
  /** Fraction of particles belonging to families. */
  familyFraction: number;
  /** Sparse regions as [centre q, half-width q, depth 0..1]. */
  sparse: [number, number, number][];
}

/**
 * Seeded, deterministic radial and azimuthal structure. Coordinates are in
 * the normalised DISPLAY annulus: q = fraction of displayed annulus area,
 * so the same particle set fills any scale mode's displayed bounds evenly.
 * Sparse regions deplete (never fully empty) a narrow radial band; soft
 * edges stay strictly inside the recorded bounds.
 */
export function beltStructure(seed: number, archetype: BeltArchetype): BeltStructure {
  const random = mulberry32(seed ^ 0x51ed270b);
  const edge = archetype === 'narrow' ? 0.14 : archetype === 'moderate' ? 0.09 : 0.06;
  const sparseCount = (archetype === 'narrow' ? 0 : archetype === 'moderate' ? 1 : 2) + (random() < 0.5 ? 1 : 0);
  const sparse: [number, number, number][] = [];
  for (let i = 0; i < sparseCount; i++) {
    sparse.push([0.18 + 0.64 * random(), 0.012 + 0.03 * random(), 0.45 + 0.4 * random()]);
  }
  const radialSeed = (seed ^ 0x68e31da4) >>> 0, clumpSeed = (seed ^ 0xb5297a4d) >>> 0;
  const radialFreq = 2.5 + 3 * random();
  const harmonics = [1, 2, 3, 5].map(k => ({ k, amp: (0.25 + 0.75 * random()) / k ** 0.6, phase: 2 * Math.PI * random(), twist: (random() - 0.5) * 1.6 }));
  const harmonicNorm = harmonics.reduce((s, h) => s + h.amp, 0);
  const clumpCells = 24 + Math.floor(random() * 16);
  const familyCount = 3 + Math.floor(random() * 5);
  const families: BeltFamily[] = [];
  for (let i = 0; i < familyCount; i++) {
    families.push({ q: 0.1 + 0.8 * random(), theta: 2 * Math.PI * random(),
      sigmaQ: 0.006 + 0.02 * random(), sigmaTheta: 0.015 + 0.07 * random(), shade: 0.8 + 0.4 * random() });
  }
  const radial = (q: number) => {
    if (!(q >= 0 && q <= 1)) return 0;
    let d = fade(clamp(q / edge, 0, 1)) * fade(clamp((1 - q) / edge, 0, 1));
    let broad = 0, amp = 1, norm = 0;
    for (let o = 0; o < 3; o++) { broad += amp * noise1(radialSeed + o, q * radialFreq * 2 ** o); norm += amp; amp *= 0.5; }
    d *= 0.62 + 0.76 * (broad / norm);
    for (const [c, w, depth] of sparse) d *= 1 - depth * Math.exp(-0.5 * ((q - c) / w) ** 2);
    return d;
  };
  const azimuthal = (theta: number, q: number) => {
    let wave = 0;
    for (const h of harmonics) wave += h.amp * Math.sin(h.k * theta + h.phase + 2 * Math.PI * h.twist * q);
    const x = theta / (2 * Math.PI) * clumpCells;
    const patch = noise2(clumpSeed, x, q * 9, clumpCells) * 0.65 + noise2(clumpSeed + 7, x * 2.3, q * 21, Math.round(clumpCells * 2.3)) * 0.35;
    return Math.max(0, 1 + 0.2 * wave / harmonicNorm + 0.55 * (patch - 0.5));
  };
  return { radial, azimuthal, families, familyFraction: 0.04 + 0.05 * random(), sparse };
}

// --- Particles -----------------------------------------------------------------

export interface BeltParticles {
  count: number;
  /** Per particle: q (display-area fraction), theta (rad), h (vertical, in sigma). */
  position: Float32Array;
  /** Per particle: size (>= 1), brightness multiplier, population index, shape seed. */
  look: Float32Array;
}

const particleCache = new Map<string, BeltParticles>();
const PARTICLE_CACHE_LIMIT = 24;

/**
 * Deterministic particle pool, in RANDOM order: any prefix is a
 * representative subsample (the renderer's level of detail draws a prefix).
 * Pure function of the belt's seed, archetype, composition and pool size.
 */
export function beltParticles(belt: ResolvedBelt): BeltParticles {
  const cacheKey = belt.key + '|' + belt.particles;
  const cached = particleCache.get(cacheKey);
  if (cached) return cached;
  const count = Math.max(0, Math.min(BELT_PARTICLES.max, Math.floor(belt.particles)));
  const structure = beltStructure(belt.seed, belt.archetype);
  const populations = BELT_COMPOSITIONS[belt.composition].populations;
  const random = mulberry32(belt.seed);
  const position = new Float32Array(count * 3), look = new Float32Array(count * 4);
  // Rejection bound: radial <= 1.38, azimuthal <= 1 + 0.2 + 0.275.
  const bound = 1.38 * 1.48;
  const sizeTail = 1 - BELT_SIZES.sMax ** -BELT_SIZES.alpha;
  for (let i = 0; i < count; i++) {
    let q: number, theta: number, shade = 1;
    if (random() < structure.familyFraction) {
      const family = structure.families[Math.floor(random() * structure.families.length)];
      q = family.q + family.sigmaQ * gauss(random);
      q = q < 0 ? -q : q > 1 ? 2 - q : q;
      q = clamp(q, 0, 1);
      theta = family.theta + family.sigmaTheta * gauss(random);
      shade = family.shade;
    } else {
      // Bounded rejection sampling; the fallback keeps generation finite.
      q = random(); theta = 2 * Math.PI * random();
      for (let attempt = 0; attempt < 64; attempt++) {
        if (random() * bound <= structure.radial(q) * structure.azimuthal(theta, q)) break;
        q = random(); theta = 2 * Math.PI * random();
      }
    }
    theta = ((theta % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const h = clamp(gauss(random), -BELT_THICKNESS.clip, BELT_THICKNESS.clip);
    let pick = random(), population = 0;
    for (; population < populations.length - 1; population++) {
      pick -= populations[population].weight;
      if (pick < 0) break;
    }
    const size = (1 - random() * sizeTail) ** (-1 / BELT_SIZES.alpha);
    const brightness = shade * Math.exp(populations[population].spread * clamp(gauss(random), -2.5, 2.5));
    position[i * 3] = q; position[i * 3 + 1] = theta; position[i * 3 + 2] = h;
    look[i * 4] = size; look[i * 4 + 1] = brightness; look[i * 4 + 2] = population; look[i * 4 + 3] = random();
  }
  const particles = { count, position, look };
  if (particleCache.size >= PARTICLE_CACHE_LIMIT) particleCache.delete(particleCache.keys().next().value!);
  particleCache.set(cacheKey, particles);
  return particles;
}

/** Display radius of a particle with display-area fraction q. */
export function beltParticleRadius(q: number, innerDisplay: number, outerDisplay: number): number {
  return Math.sqrt(innerDisplay * innerDisplay + q * (outerDisplay * outerDisplay - innerDisplay * innerDisplay));
}

/** Illustrative vertical sigma (display units) at display radius r. */
export function beltThicknessSigma(r: number, aspect: number, innerDisplay: number, outerDisplay: number): number {
  return Math.min(aspect * r, BELT_THICKNESS.widthCap * (outerDisplay - innerDisplay));
}

// --- Level of detail ---------------------------------------------------------------

/** Screen coverage the drawn subset aims for (times the density factor). */
export const BELT_LOD = Object.freeze({ coverage: 0.16, spriteAreaPx: 2.6, minCount: 600, nearReach: 1.6 });

/**
 * Number of particles to draw (a prefix of the pool): enough to cover the
 * projected annulus at a restrained target coverage, never more than the
 * pool. The renderer passes the projected annulus area in device pixels.
 */
export function beltVisibleCount(pool: number, projectedAreaPx: number, densityFactor: number): number {
  if (!(pool > 0)) return 0;
  if (!Number.isFinite(projectedAreaPx)) return pool;
  const wanted = BELT_LOD.coverage * densityFactor * Math.max(0, projectedAreaPx) / BELT_LOD.spriteAreaPx;
  return Math.round(clamp(wanted, Math.min(pool, BELT_LOD.minCount), pool));
}

// --- Motion (illustrative circular Keplerian orbits) -----------------------------

export const BELT_MOTION = Object.freeze({
  /** Fixed phase origin (UTC ms); phases are pure functions of UTC - epoch. */
  epochMs: Date.UTC(2014, 11, 16),
  /** IAU nominal G M_sun and G M_earth (m^3 s^-2). */
  gmSun: 1.32712440018e20,
  gmEarth: 3.986004418e14,
  /** The fastest particle advances at most this many revolutions per tick. */
  maxRevPerTick: 0.25,
  /** Fixed-point resolution: 2^32 phase units per revolution. */
  phaseUnits: 4294967296
});

export interface BeltHostGravity {
  gm: number | null;
  source: 'StellarMass' | 'MassEM' | null;
  /** Why the belt is stationary (null when gm is known). */
  reason: string | null;
}

/** GM from the host's RECORDED mass only; never a class default. */
export function beltHostGravity(scan: RawScan, hostKind: BodyKind): BeltHostGravity {
  const field = hostKind === 'Star' ? 'StellarMass' : hostKind === 'Planet' ? 'MassEM' : null;
  if (!field) return { gm: null, source: null, reason: 'Host is not a star or planet; no mass to orbit' };
  const raw = scan[field], value = numberField(scan, field);
  if (raw === undefined || raw === null) return { gm: null, source: null, reason: field + ' not recorded; particles shown stationary (no orbital period invented)' };
  if (value === null || !(value > 0) || !Number.isFinite(value)) return { gm: null, source: null, reason: field + ' invalid (' + String(raw) + '); particles shown stationary' };
  const gm = value * (field === 'StellarMass' ? BELT_MOTION.gmSun : BELT_MOTION.gmEarth);
  return Number.isFinite(gm) ? { gm, source: field, reason: null } : { gm: null, source: null, reason: field + ' overflow; particles shown stationary' };
}

export interface BeltMotion {
  gm: number;
  /** sqrt(Ri Ro): the radius unit of the shader's rho. */
  referenceRadiusM: number;
  /** Power-of-two tick (s): the fastest (inner) particle moves <= maxRevPerTick per tick. */
  tickSeconds: number;
  /** Revolutions per tick at the reference radius. */
  revPerTickAtReference: number;
  innerPeriodS: number;
  outerPeriodS: number;
}

export function keplerPeriodSeconds(radiusM: number, gm: number): number {
  return 2 * Math.PI * Math.sqrt(radiusM ** 3 / gm);
}

export function beltMotion(innerM: number, outerM: number, gm: number): BeltMotion | null {
  if (!(gm > 0) || !Number.isFinite(gm) || !(innerM > 0) || !(outerM > innerM) || !Number.isFinite(outerM)) return null;
  const referenceRadiusM = Math.sqrt(innerM * outerM);
  const fastest = 1 / keplerPeriodSeconds(innerM, gm);
  const tickSeconds = 2 ** Math.floor(Math.log2(BELT_MOTION.maxRevPerTick / fastest));
  if (!Number.isFinite(tickSeconds) || !(tickSeconds > 0)) return null;
  return { gm, referenceRadiusM, tickSeconds, revPerTickAtReference: tickSeconds / keplerPeriodSeconds(referenceRadiusM, gm),
    innerPeriodS: keplerPeriodSeconds(innerM, gm), outerPeriodS: keplerPeriodSeconds(outerM, gm) };
}

/** Physical orbital radius of a particle / reference radius (mode independent). */
export function beltParticleOrbitRho(q: number, innerM: number, outerM: number, referenceRadiusM: number): number {
  return Math.sqrt(innerM * innerM + q * (outerM * outerM - innerM * innerM)) / referenceRadiusM;
}

export interface BeltClock {
  /** Whole ticks since the epoch, reduced modulo 2^32 (exact; negative times wrap). */
  ticks: number;
  /** Fraction of the current tick, [0, 1). */
  fraction: number;
}

/** Exact clock for the GPU: integer ticks mod 2^32 plus a fraction (double precision). */
export function beltClock(motion: BeltMotion, utcMs: number): BeltClock {
  const x = (utcMs - BELT_MOTION.epochMs) / 1000 / motion.tickSeconds;
  const whole = Math.floor(x);
  const ticks = whole - BELT_MOTION.phaseUnits * Math.floor(whole / BELT_MOTION.phaseUnits);
  return { ticks, fraction: x - whole };
}

/** Fixed-point revolutions per tick of a particle at rho (GPU: float32, then uint). */
export function beltParticleRate(motion: BeltMotion, rho: number): number {
  const value = Math.fround(Math.fround(motion.revPerTickAtReference) * Math.fround(rho ** -1.5) * BELT_MOTION.phaseUnits);
  return Math.min(4294967040, Math.floor(value));
}

/**
 * Orbital phase advance in revolutions [0, 1) at the clock (CPU mirror of
 * the GLSL): (n * ticks mod 2^32 + n * fraction) / 2^32. Integer
 * multiplication wraps modulo 2^32, so the fractional revolution stays exact
 * for any time span; the quantised n is a fixed, deterministic rate.
 */
export function beltParticleRevolutions(motion: BeltMotion, rho: number, clock: BeltClock): number {
  const n = beltParticleRate(motion, rho);
  const whole = Math.imul(n | 0, clock.ticks | 0) >>> 0;
  const revolutions = (whole + n * clock.fraction) / BELT_MOTION.phaseUnits;
  return revolutions - Math.floor(revolutions);
}

// --- Provenance -------------------------------------------------------------------

/** Inspector lines: recorded / derived / illustrative / data checks. */
export function beltProvenanceFacts(belt: ResolvedBelt): { label: string; value: string; note: string }[] {
  const facts = [
    { label: '  ' + belt.name + ' look', value: BELT_COMPOSITIONS[belt.composition].label + ' asteroids (from RingClass)',
      note: 'Illustrative colours/albedos per recorded composition; not a measured spectrum.' }
  ];
  if (belt.surfaceDensityKgM2 !== null) facts.push({ label: '  ' + belt.name + ' surface density (derived)', value: belt.surfaceDensityKgM2.toPrecision(3) + ' kg/m²',
    note: 'Derived: MassMT / (π (OuterRad² − InnerRad²)). Not an asteroid count.' });
  facts.push({ label: '  ' + belt.name + ' displayed population', value: (belt.densityProvenance === 'mass-derived' ? 'Mass-informed ×' : 'Typical (no valid mass) ×') + belt.densityFactor.toFixed(2),
    note: 'Illustrative, bounded presentation density. Particle positions, sizes, clumps, sparse regions and thickness are seeded illustrations, not measurements.' });
  return facts;
}
