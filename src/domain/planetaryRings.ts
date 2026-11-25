import { orbitingBands } from './orbitingBands.ts';
import { numberField, textField } from './types.ts';
import type { BodyKind, RawScan } from './types.ts';
import { fnv1a32, mulberry32 } from './seededRandom.ts';

/**
 * M3 Priority 6 — planetary ring model (pure domain; no Three.js).
 *
 * RECORDED (journal Scan.Rings): Name, RingClass, InnerRad, OuterRad (metres),
 * MassMT (megatonnes = 1e9 kg). Nothing else about a ring is recorded: no
 * gap positions, particle sizes, optical depth, thickness, inclination or
 * pole azimuth. Therefore:
 *  - recorded inner/outer radii bound every drawn ring EXACTLY (structure is
 *    shaped strictly inside them; nothing is drawn outside a recorded band);
 *  - the mean surface density Sigma = M / (pi (Ro^2 - Ri^2)) is DERIVED;
 *  - the mean normal optical depth tau_est = 3 Sigma / (4 rho_p a) is an
 *    ILLUSTRATIVE ESTIMATE under an ASSUMED particle bulk density rho_p per
 *    composition and an ASSUMED effective particle radius a = 1 m. Because a
 *    is unknown by about an order of magnitude, the drawn mean optical depth
 *    compresses that estimate around a reference, tau = tau_ref (tau_est /
 *    tau_ref)^k (order-preserving: more mass per area is always more
 *    opaque), then bounds it. It is never presented as a measured optical
 *    depth;
 *  - all radial structure (dense bands, ringlets, sparse regions, gaps) is
 *    ILLUSTRATIVE, seeded deterministically from the exact decimal-string
 *    SystemAddress, the system-scoped BodyID, the ring identity and this
 *    versioned recipe. Structure redistributes material only: each ring's
 *    area-weighted mean optical depth equals its mass-derived mean;
 *  - rings are assumed equatorial (host spin axis), per the existing
 *    documented orientation convention (bodySpin.ts).
 *
 * Shading (mirrored by the GLSL in rendering/ringMaterial.ts; the constants
 * are pinned by tests): a plane-parallel slab of macroscopic particles in
 * the single-scattering approximation (Chandrasekhar 1960; the classical
 * planetary-ring reflection/transmission law), with a macroscopic
 * Lambert-sphere particle phase function blended toward a forward-scattering
 * dust phase function in optically thin regions. Direct transmittance of the
 * background is exp(-tau / mu): rings thicken toward edge-on and thin face-on.
 */
export const RING_RECIPE_VERSION = 'ring-recipe-1';

export type RingComposition = 'icy' | 'rocky' | 'metal-rich' | 'metallic' | 'unknown';

interface CompositionSpec {
  label: string;
  /** Effective single-scattering albedo of the ring-particle ensemble (illustrative). */
  albedo: number;
  /** Display tint, sRGB 0..255 (illustrative). */
  tintSrgb: readonly [number, number, number];
  /** ASSUMED particle bulk density (kg/m^3) for the mass -> optical depth estimate. */
  particleDensity: number;
}

/** Original, scientifically informed composition looks. Icy rings are bright
 * and slightly warm (water ice with trace contaminants); rocky rings are
 * dark brown-grey; metal-rich and metallic rings are darker neutral greys,
 * the metallic class slightly cooler and more reflective. */
export const RING_COMPOSITIONS: Readonly<Record<RingComposition, CompositionSpec>> = Object.freeze({
  icy: { label: 'Icy', albedo: 0.86, tintSrgb: [240, 230, 212], particleDensity: 900 },
  rocky: { label: 'Rocky', albedo: 0.5, tintSrgb: [200, 168, 136], particleDensity: 2600 },
  'metal-rich': { label: 'Metal-rich', albedo: 0.45, tintSrgb: [180, 172, 162], particleDensity: 4500 },
  metallic: { label: 'Metallic', albedo: 0.5, tintSrgb: [178, 182, 190], particleDensity: 6000 },
  unknown: { label: 'Composition not recorded', albedo: 0.45, tintSrgb: [182, 182, 182], particleDensity: 2000 }
});

/** ASSUMED effective particle radius (m) for tau = 3 Sigma / (4 rho_p a). */
export const RING_ASSUMED_PARTICLE_RADIUS_M = 1;
/** Mean optical depth used when MassMT is missing/invalid (illustrative default). */
export const RING_DEFAULT_TAU = 0.5;
/** Order-preserving compression of the mass-derived estimate (display choice). */
export const RING_TAU_REFERENCE = 0.5;
export const RING_TAU_EXPONENT = 0.5;
/** Visibility floor and opacity ceiling for the drawn mean optical depth. */
export const RING_TAU_MIN = 0.02;
export const RING_TAU_MAX = 4;

/** Drawn mean optical depth for a mass-derived estimate (see module notes). */
export function displayedMeanTau(estimate: number): number {
  const compressed = RING_TAU_REFERENCE * Math.pow(Math.max(estimate, 0) / RING_TAU_REFERENCE, RING_TAU_EXPONENT);
  return Math.min(RING_TAU_MAX, Math.max(RING_TAU_MIN, compressed));
}
const MEGATONNE_KG = 1e9;

export function ringComposition(ringClass: string | null): RingComposition {
  if (!ringClass) return 'unknown';
  const key = ringClass.replace(/^eRingClass_/i, '').replace(/[\s_-]/g, '').toLowerCase();
  if (key === 'icy') return 'icy';
  if (key === 'rocky') return 'rocky';
  if (key === 'metalrich') return 'metal-rich';
  if (key === 'metalic' || key === 'metallic') return 'metallic';
  return 'unknown';
}

export type RingIssueKind =
  | 'missing-radius' | 'invalid-radius' | 'duplicate' | 'inside-host' | 'overlap'
  | 'missing-class' | 'unknown-class' | 'missing-mass' | 'invalid-mass' | 'tau-clamped' | 'unknown-host-radius';

export interface RingIssue {
  kind: RingIssueKind;
  ring: string | null;
  /** True when the issue prevents the record from being drawn. */
  excluded: boolean;
  text: string;
}

export type RingArchetype = 'narrow' | 'moderate' | 'broad';

export interface ResolvedRing {
  index: number;
  name: string;
  ringClass: string | null;
  composition: RingComposition;
  innerM: number;
  outerM: number;
  massMT: number | null;
  /** Derived mean surface density (kg/m^2); null without a valid MassMT. */
  surfaceDensityKgM2: number | null;
  /** Mass-derived optical-depth estimate before display compression (null without mass). */
  tauEstimate: number | null;
  /** Area-weighted mean normal optical depth actually drawn. */
  meanTau: number;
  tauProvenance: 'mass-estimate' | 'illustrative-default';
  /** Linear-light albedo colour (single-scattering albedo x tint). */
  albedoLinear: readonly [number, number, number];
  archetype: RingArchetype;
  seed: number;
}

export interface RingProfile {
  /** Physical metres at texel 0 / at the far edge of the last texel. */
  innerM: number;
  outerM: number;
  samples: number;
  /** Normal optical depth per texel (box-filtered). */
  tau: Float32Array;
  /** Linear albedo colour per texel (rgb interleaved); gap texels carry the
   * nearest ring colour so texture filtering never darkens a ring edge. */
  albedo: Float32Array;
}

export interface RingModel {
  version: typeof RING_RECIPE_VERSION;
  key: string;
  hostId: number;
  hostKind: BodyKind;
  /** Recorded host Radius (m), or null (no physical shadow geometry then). */
  hostRadiusM: number | null;
  rings: ResolvedRing[];
  issues: RingIssue[];
  profile: RingProfile | null;
  notes: { recorded: string[]; derived: string[]; illustrative: string[]; unknown: string[]; checks: string[] };
  summary: string;
}

// --- Deterministic seeding ---------------------------------------------------

/** FNV-1a over UTF-16 code units: stable across sessions and platforms. */
export function ringSeed(address: string, bodyId: number, ringName: string, index: number): number {
  const text = RING_RECIPE_VERSION + '|' + address + '|' + bodyId + '|' + ringName + '|' + index;
  return fnv1a32(text) || 0x9e3779b9;
}


/** Lattice hash in [0, 1) for 1D value noise. */
function lattice(seed: number, k: number): number {
  let h = Math.imul(seed ^ Math.imul(k | 0, 0x27d4eb2d), 0x165667b1) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x85ebca77) >>> 0; h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}
function valueNoise(seed: number, x: number): number {
  const k = Math.floor(x), f = x - k, s = f * f * (3 - 2 * f);
  return lattice(seed, k) * (1 - s) + lattice(seed, k + 1) * s;
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const srgbToLinear = (c: number) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };

// --- Illustrative radial structure --------------------------------------------

interface RingShape {
  /** Relative optical depth at normalised position x in [0, 1] (>= 0). */
  tau(x: number): number;
  /** Multiplicative albedo modulation at x (about 0.8..1.05). */
  shade(x: number): number;
}

/** Archetype from the recorded relative width (outer - inner) / inner. */
export function ringArchetype(innerM: number, outerM: number): RingArchetype {
  const relative = (outerM - innerM) / innerM;
  return relative < 0.06 ? 'narrow' : relative < 0.35 ? 'moderate' : 'broad';
}

/**
 * Original, deterministic radial structure of one ring in normalised
 * coordinates. Restrained: zone contrasts, subtle (rarely empty) gaps, fine
 * ringlets of 10-25 % amplitude, and smooth edges that lie INSIDE the
 * recorded radii. Not a copy of any real ring system.
 */
export function ringShape(seed: number, archetype: RingArchetype): RingShape {
  const random = mulberry32(seed);
  const between = (a: number, b: number) => a + (b - a) * random();
  const logBetween = (a: number, b: number) => Math.exp(between(Math.log(a), Math.log(b)));

  // Dense / moderate / sparse zones with individually soft or sharp boundaries.
  const zoneCount = archetype === 'narrow' ? 1 : archetype === 'moderate' ? 1 + Math.floor(random() * 3) : 2 + Math.floor(random() * 4);
  const cuts: number[] = [];
  for (let i = 0; i < zoneCount - 1; i++) cuts.push(between(0.12, 0.88));
  cuts.sort((a, b) => a - b);
  for (let i = 1; i < cuts.length; i++) if (cuts[i] - cuts[i - 1] < 0.08) cuts[i] = Math.min(0.92, cuts[i - 1] + 0.08);
  const levels = Array.from({ length: zoneCount }, () => logBetween(0.35, 1.6));
  const densest = levels.indexOf(Math.max(...levels));
  levels[densest] = Math.max(levels[densest], 1.15);
  const softness = cuts.map(() => random() < 0.45 ? between(0.002, 0.006) : between(0.01, 0.035));
  // Darker zones tend to be the optically thinner (dustier) ones.
  const darkness = levels.map(level => Math.min(0.34, Math.max(0, 0.2 - 0.14 * Math.log(level) + between(-0.06, 0.06))));

  // Edges: sharp outer edge, softer inner edge with an occasional ramp.
  const outerSoft = archetype === 'narrow' ? between(0.03, 0.08) : between(0.002, 0.008);
  const innerSoft = archetype === 'narrow' ? between(0.03, 0.08) : between(0.004, 0.02);
  const ramp = archetype === 'narrow' ? 0 : random() < 0.6 ? between(0.03, 0.13) : 0;
  const rampFloor = between(0.2, 0.45);

  // Gaps: subtle density minima, occasionally at a zone boundary.
  const gapCount = archetype === 'narrow' ? 0 : archetype === 'moderate' ? Math.floor(random() * 2) : 1 + Math.floor(random() * 3);
  const gaps = Array.from({ length: gapCount }, () => ({
    centre: cuts.length && random() < 0.4 ? cuts[Math.floor(random() * cuts.length)] : between(0.1, 0.9),
    width: between(0.004, 0.025), residual: between(0.06, 0.45)
  }));
  // One broad sparse region on some broad rings.
  const sparse = archetype === 'broad' && random() < 0.5 ? { centre: between(0.15, 0.85), width: between(0.04, 0.12), factor: between(0.35, 0.6) } : null;

  // Fine ringlets: smooth noise plus sharper ridged noise (bright ringlets).
  const ringletAmp = archetype === 'narrow' ? between(0.05, 0.12) : between(0.1, 0.22);
  const ringletFreq = archetype === 'narrow' ? between(6, 18) : between(40, 120);
  const ridgeAmp = archetype === 'narrow' ? between(0, 0.08) : between(0.05, 0.18);
  const noiseSeed = (seed ^ 0x5bd1e995) >>> 0, ridgeSeed = (seed ^ 0x1b873593) >>> 0, shadeSeed = (seed ^ 0xcc9e2d51) >>> 0;

  const zoneMix = (x: number, values: number[]) => {
    let v = values[0];
    for (let i = 0; i < cuts.length; i++) v += (values[i + 1] - values[i]) * smoothstep(cuts[i] - softness[i], cuts[i] + softness[i], x);
    return v;
  };
  return {
    tau(x) {
      if (x < 0 || x > 1) return 0;
      let t = zoneMix(x, levels);
      t *= smoothstep(0, innerSoft, x) * smoothstep(0, outerSoft, 1 - x);
      if (ramp > 0) t *= rampFloor + (1 - rampFloor) * smoothstep(0, ramp, x);
      for (const gap of gaps) {
        const d = Math.abs(x - gap.centre) / gap.width;
        t *= 1 - (1 - gap.residual) * (1 - smoothstep(0.55, 1, d));
      }
      if (sparse) t *= 1 - (1 - sparse.factor) * (1 - smoothstep(0.5, 1, Math.abs(x - sparse.centre) / sparse.width));
      let fine = 0, amp = 1, norm = 0;
      for (let o = 0; o < 4; o++) { fine += amp * (valueNoise(noiseSeed + o, x * ringletFreq * 2 ** o) - 0.5); norm += amp; amp *= 0.55; }
      const ridge = 1 - Math.abs(2 * valueNoise(ridgeSeed, x * ringletFreq * 2.7) - 1);
      t *= Math.max(0.2, 1 + ringletAmp * 2 * fine / norm + ridgeAmp * (ridge * ridge - 0.33));
      return Math.max(0, t);
    },
    shade(x) {
      // Albedo banding: zones, plus ringlet brightness correlated with the
      // fine optical-depth structure (dense rings show structure mainly in
      // reflected brightness, not transparency).
      const c = Math.min(1, Math.max(0, x));
      const zone = 1 - zoneMix(c, darkness);
      let fine = 0, amp = 1, norm = 0;
      for (let o = 0; o < 3; o++) { fine += amp * (valueNoise(noiseSeed + o, c * ringletFreq * 2 ** o) - 0.5); norm += amp; amp *= 0.55; }
      const ridge = 1 - Math.abs(2 * valueNoise(ridgeSeed, c * ringletFreq * 2.7) - 1);
      return zone * (1 + 0.08 * (valueNoise(shadeSeed, c * 9) - 0.5) + 0.22 * fine / norm + 0.1 * (ridge * ridge - 0.33));
    }
  };
}

/** Area-weighted mean of a ring shape over [inner, outer] (mass ~ integral of Sigma 2 pi r dr). */
export function areaWeightedMean(shape: (x: number) => number, innerM: number, outerM: number, samples = 8192): number {
  let sum = 0, weight = 0;
  for (let i = 0; i < samples; i++) {
    const x = (i + 0.5) / samples, r = innerM + x * (outerM - innerM);
    sum += shape(x) * r; weight += r;
  }
  return weight > 0 ? sum / weight : 0;
}

// --- Model construction ------------------------------------------------------

const fmt = (value: number, digits = 3) => Math.abs(value) >= 1000 || Math.abs(value) < 0.01
  ? value.toExponential(2) : value.toPrecision(digits);
const km = (m: number) => Math.round(m / 1000).toLocaleString('en-US') + ' km';
const modelCache = new Map<string, RingModel>();

/**
 * Resolve, validate and model every genuine ring (named "... Ring") of one
 * host Scan. Asteroid belts and unclassified Scan.Rings records are never
 * treated as rings. Returns null when the host has no ring record at all.
 */
export function ringModel(scan: RawScan, hostKind: BodyKind, address: string, bodyId: number): RingModel | null {
  const records = orbitingBands(scan).rings;
  if (!records.length) return null;
  const hostRadiusRaw = numberField(scan, 'Radius');
  const hostRadiusM = hostRadiusRaw !== null && hostRadiusRaw > 0 ? hostRadiusRaw : null;
  const key = [RING_RECIPE_VERSION, address, bodyId, hostKind, hostRadiusM ?? '-',
    ...records.map(r => [textField(r, 'Name'), textField(r, 'RingClass'), r.InnerRad, r.OuterRad, r.MassMT].join(','))].join('|');
  const cached = modelCache.get(key);
  if (cached) return cached;

  const issues: RingIssue[] = [];
  const notes: RingModel['notes'] = { recorded: [], derived: [], illustrative: [], unknown: [], checks: [] };
  const rings: ResolvedRing[] = [];
  const seen = new Set<string>();
  records.forEach((record, index) => {
    const name = textField(record, 'Name') ?? 'Ring ' + (index + 1);
    const inner = numberField(record, 'InnerRad'), outer = numberField(record, 'OuterRad');
    const ringClass = textField(record, 'RingClass');
    if (record.InnerRad === undefined || record.InnerRad === null || record.OuterRad === undefined || record.OuterRad === null) {
      issues.push({ kind: 'missing-radius', ring: name, excluded: true, text: name + ': InnerRad/OuterRad not recorded; ring not drawn (no radii invented).' });
      return;
    }
    if (inner === null || outer === null || !(inner > 0) || !(outer > inner)) {
      issues.push({ kind: 'invalid-radius', ring: name, excluded: true, text: name + ': recorded radii invalid (InnerRad ' + String(record.InnerRad) + ', OuterRad ' + String(record.OuterRad) + '); ring not drawn.' });
      return;
    }
    const identity = [name, inner, outer, ringClass, record.MassMT].join('|');
    if (seen.has(identity)) {
      issues.push({ kind: 'duplicate', ring: name, excluded: true, text: name + ': duplicate record ignored (identical name, class, radii and mass).' });
      return;
    }
    seen.add(identity);
    const composition = ringComposition(ringClass);
    if (!ringClass) issues.push({ kind: 'missing-class', ring: name, excluded: false, text: name + ': RingClass not recorded; neutral grey illustrative material.' });
    else if (composition === 'unknown') issues.push({ kind: 'unknown-class', ring: name, excluded: false, text: name + ': unrecognised RingClass "' + ringClass + '"; neutral grey illustrative material.' });
    if (hostRadiusM !== null && inner < hostRadiusM) {
      issues.push({ kind: 'inside-host', ring: name, excluded: false, text: name + ': recorded InnerRad (' + km(inner) + ') is inside the recorded host Radius (' + km(hostRadiusM) + '); contradictory record drawn as recorded (the body hides the overlap).' });
    }
    const spec = RING_COMPOSITIONS[composition];
    const massRaw = record.MassMT;
    const mass = numberField(record, 'MassMT');
    const area = Math.PI * (outer * outer - inner * inner);
    let surfaceDensity: number | null = null, meanTau = RING_DEFAULT_TAU, tauEstimate: number | null = null, provenance: ResolvedRing['tauProvenance'] = 'illustrative-default';
    if (massRaw === undefined || massRaw === null) {
      issues.push({ kind: 'missing-mass', ring: name, excluded: false, text: name + ': MassMT not recorded; mean optical depth is an illustrative default (' + RING_DEFAULT_TAU + ').' });
    } else if (mass === null || !(mass > 0)) {
      issues.push({ kind: 'invalid-mass', ring: name, excluded: false, text: name + ': MassMT invalid (' + String(massRaw) + '); mean optical depth is an illustrative default (' + RING_DEFAULT_TAU + ').' });
    } else {
      surfaceDensity = mass * MEGATONNE_KG / area;
      const estimate = 3 * surfaceDensity / (4 * spec.particleDensity * RING_ASSUMED_PARTICLE_RADIUS_M);
      meanTau = displayedMeanTau(estimate);
      tauEstimate = estimate;
      provenance = 'mass-estimate';
      const compressed = RING_TAU_REFERENCE * Math.pow(estimate / RING_TAU_REFERENCE, RING_TAU_EXPONENT);
      if (meanTau !== compressed) issues.push({ kind: 'tau-clamped', ring: name, excluded: false,
        text: name + ': drawn mean optical depth limited to ' + fmt(meanTau) + (compressed < RING_TAU_MIN ? ' (visibility floor).' : ' (effectively opaque beyond this).') });
    }
    const seed = ringSeed(address, bodyId, name, index);
    const jitter = mulberry32(seed ^ 0x2545f491);
    const albedo = spec.albedo * (0.9 + 0.2 * jitter());
    const tint = spec.tintSrgb.map(c => srgbToLinear(c) * (0.96 + 0.08 * jitter())) as unknown as [number, number, number];
    rings.push({ index, name, ringClass, composition, innerM: inner, outerM: outer, massMT: mass !== null && mass > 0 ? mass : null,
      surfaceDensityKgM2: surfaceDensity, tauEstimate, meanTau, tauProvenance: provenance,
      albedoLinear: [albedo * tint[0], albedo * tint[1], albedo * tint[2]], archetype: ringArchetype(inner, outer), seed });
  });
  rings.sort((a, b) => a.innerM - b.innerM || a.index - b.index);
  for (let i = 0; i < rings.length; i++) for (let j = i + 1; j < rings.length; j++) {
    if (rings[j].innerM < rings[i].outerM) issues.push({ kind: 'overlap', ring: rings[j].name, excluded: false,
      text: rings[i].name + ' and ' + rings[j].name + ': recorded radial ranges overlap by ' + km(Math.min(rings[i].outerM, rings[j].outerM) - rings[j].innerM) + '; optical depths add there (one surface, no z-fighting).' });
  }
  if (hostRadiusM === null && rings.length) issues.push({ kind: 'unknown-host-radius', ring: null, excluded: false,
    text: 'Host Radius not recorded: planet/ring shadows cannot be placed physically and are not drawn; ring radii stay as recorded.' });

  // Notes: recorded / derived / illustrative / unknown.
  for (const ring of rings) {
    notes.recorded.push(ring.name + ': ' + (ring.ringClass ?? 'RingClass not recorded') + ', ' + km(ring.innerM) + '–' + km(ring.outerM)
      + (ring.massMT !== null ? ', ' + fmt(ring.massMT) + ' MT' : ', mass not recorded') + '.');
    if (ring.surfaceDensityKgM2 !== null) notes.derived.push(ring.name + ': mean surface density Σ = M/(π(Ro²−Ri²)) ≈ ' + fmt(ring.surfaceDensityKgM2) + ' kg/m².');
    notes.illustrative.push(ring.name + ': drawn mean optical depth ' + fmt(ring.meanTau) + (ring.tauEstimate !== null
      ? ' from an estimate of ' + fmt(ring.tauEstimate) + ' (Σ with assumed ' + RING_COMPOSITIONS[ring.composition].particleDensity + ' kg/m³ particles of ~' + RING_ASSUMED_PARTICLE_RADIUS_M
        + ' m), compressed τ = ' + RING_TAU_REFERENCE + '(τ_est/' + RING_TAU_REFERENCE + ')^' + RING_TAU_EXPONENT + '; not a measured optical depth.'
      : ' (illustrative default; no valid mass).') + ' ' + ring.archetype + ' ' + RING_COMPOSITIONS[ring.composition].label.toLowerCase() + ' material.');
  }
  if (rings.length) {
    notes.illustrative.push('Radial structure (bands, ringlets, sparse regions, gaps) is original illustrative detail seeded from SystemAddress, BodyID and ring identity (' + RING_RECIPE_VERSION + '); it preserves each ring’s recorded radii and mass-derived mean.');
    notes.illustrative.push('Rings assumed equatorial (host spin axis); pole azimuth is not recorded.');
    notes.unknown.push('Gap locations, particle sizes, thickness, measured optical depth and ring inclination are not recorded by the journal.');
  }
  for (const issue of issues) notes.checks.push(issue.text);

  const profile = rings.length ? buildProfile(rings) : null;
  const drawn = rings.length, excluded = issues.filter(i => i.excluded).length;
  const summary = drawn
    ? 'Rings: ' + drawn + ' recorded' + (excluded ? ' (+' + excluded + ' not drawn)' : '') + ' · physically lit · structure illustrative'
      + (issues.some(i => !i.excluded && i.kind !== 'tau-clamped') ? ' · data notes' : '')
    : 'Rings: ' + records.length + ' record(s), none drawable (see data checks)';
  const model: RingModel = { version: RING_RECIPE_VERSION, key, hostId: bodyId, hostKind, hostRadiusM, rings, issues, profile, notes, summary };
  if (modelCache.size > 64) modelCache.delete(modelCache.keys().next().value!);
  modelCache.set(key, model);
  return model;
}

/** Texel count: >= 24 texels across the narrowest ring where possible. */
export function profileSamples(rings: readonly ResolvedRing[]): number {
  const inner = Math.min(...rings.map(r => r.innerM)), outer = Math.max(...rings.map(r => r.outerM));
  const narrowest = Math.min(...rings.map(r => r.outerM - r.innerM));
  const wanted = Math.ceil(24 * (outer - inner) / narrowest);
  return Math.min(4096, Math.max(1024, 2 ** Math.ceil(Math.log2(wanted))));
}

function buildProfile(rings: readonly ResolvedRing[]): RingProfile {
  const innerM = Math.min(...rings.map(r => r.innerM)), outerM = Math.max(...rings.map(r => r.outerM));
  const samples = profileSamples(rings);
  const shapes = rings.map(ring => {
    const shape = ringShape(ring.seed, ring.archetype);
    const mean = areaWeightedMean(x => shape.tau(x), ring.innerM, ring.outerM);
    return { ring, shape, scale: mean > 0 ? ring.meanTau / mean : 0 };
  });
  const tau = new Float32Array(samples), albedo = new Float32Array(samples * 3);
  const filled = new Uint8Array(samples);
  const SUB = 4, span = outerM - innerM;
  for (let j = 0; j < samples; j++) {
    let t = 0, cr = 0, cg = 0, cb = 0, weight = 0;
    for (let s = 0; s < SUB; s++) {
      const r = innerM + span * (j + (s + 0.5) / SUB) / samples;
      for (const { ring, shape, scale } of shapes) {
        if (r < ring.innerM || r > ring.outerM) continue;
        const x = (r - ring.innerM) / (ring.outerM - ring.innerM);
        const value = shape.tau(x) * scale, shade = shape.shade(x);
        t += value;
        const w = Math.max(value, 1e-6);
        cr += w * ring.albedoLinear[0] * shade; cg += w * ring.albedoLinear[1] * shade; cb += w * ring.albedoLinear[2] * shade;
        weight += w;
      }
    }
    tau[j] = t / SUB;
    if (weight > 0) { albedo[j * 3] = cr / weight; albedo[j * 3 + 1] = cg / weight; albedo[j * 3 + 2] = cb / weight; filled[j] = 1; }
  }
  // Gap texels between separate rings take the nearest ring colour.
  for (let j = 0; j < samples; j++) {
    if (filled[j]) continue;
    let k = 1;
    while (k < samples && !(j - k >= 0 && filled[j - k]) && !(j + k < samples && filled[j + k])) k++;
    const from = j - k >= 0 && filled[j - k] ? j - k : j + k;
    if (from >= 0 && from < samples) for (let c = 0; c < 3; c++) albedo[j * 3 + c] = albedo[from * 3 + c];
  }
  return { innerM, outerM, samples, tau, albedo };
}

/** Optical depth of a profile at physical radius r (metres), linear filtering like the GPU. */
export function profileTauAt(profile: RingProfile, radiusM: number): number {
  const u = (radiusM - profile.innerM) / (profile.outerM - profile.innerM);
  if (!(u >= 0 && u <= 1)) return 0;
  const x = Math.min(profile.samples - 1, Math.max(0, u * profile.samples - 0.5));
  const i = Math.floor(x), f = x - i;
  return profile.tau[i] * (1 - f) + profile.tau[Math.min(profile.samples - 1, i + 1)] * f;
}

// --- Shading reference (mirrored in GLSL; tests pin the constants) -----------

/** Forward-scattering dust asymmetry and the optical-depth range over which
 * rings change from dust-dominated (faint) to macroscopic-particle dominated. */
export const RING_DUST_G = 0.7;
export const RING_DUST_TAU_THIN = 0.01;
export const RING_DUST_TAU_THICK = 0.2;
export const RING_DUST_MAX = 0.85;
export const RING_DUST_MIN = 0.03;
/** Minimum |cos| of view and light angles (numerical guard only). */
export const RING_MU_MIN = 1e-3;
/** Approximate angular radius (rad) for the planet-shadow penumbra width. */
export const RING_PENUMBRA_ANGLE = 0.005;
/** Cap for any exp(-x) argument. */
export const RING_EXP_CAP = 40;

/** Dust fraction of the scattering: faint rings are dust-dominated. */
export function ringDustFraction(tau: number): number {
  return RING_DUST_MAX + (RING_DUST_MIN - RING_DUST_MAX) * smoothstep(RING_DUST_TAU_THIN, RING_DUST_TAU_THICK, tau);
}

/**
 * Normalised phase function (4 pi-average 1). `cosPhase` = cos of the phase
 * angle alpha between the directions to the light and to the observer.
 * Macroscopic particles: Lambert sphere, P = 8/(3pi) (sin a + (pi - a) cos a)
 * (bright toward opposition, dark when backlit). Dust: Henyey-Greenstein
 * with forward asymmetry g (bright when backlit).
 */
export function ringPhase(cosPhase: number, dust: number): number {
  const c = Math.min(1, Math.max(-1, cosPhase)), a = Math.acos(c);
  const macro = 8 / (3 * Math.PI) * (Math.sin(a) + (Math.PI - a) * c);
  const g = RING_DUST_G, cosScatter = -c;
  const hg = (1 - g * g) / Math.pow(1 + g * g - 2 * g * cosScatter, 1.5);
  return macro * (1 - dust) + hg * dust;
}

/**
 * Single-scattering slab geometry factor. `lit` = the observer sees the
 * illuminated face (reflection); otherwise diffuse transmission:
 *   R = mu0/(mu+mu0) (1 - exp(-tau (1/mu + 1/mu0)))
 *   T = mu0/(mu0-mu) (exp(-tau/mu0) - exp(-tau/mu)),  -> (tau/mu) exp(-tau/mu) at mu = mu0.
 * Radiance = E/pi * albedo * P/4 * factor (E = normal-incidence irradiance).
 */
export function ringSlabFactor(tau: number, mu: number, mu0: number, lit: boolean): number {
  const m = Math.max(mu, RING_MU_MIN), m0 = Math.max(mu0, RING_MU_MIN);
  if (lit) return m0 / (m + m0) * (1 - Math.exp(-Math.min(RING_EXP_CAP, tau * (1 / m + 1 / m0))));
  if (Math.abs(m0 - m) < 1e-3) return tau / m * Math.exp(-Math.min(RING_EXP_CAP, tau / m));
  return m0 / (m0 - m) * (Math.exp(-Math.min(RING_EXP_CAP, tau / m0)) - Math.exp(-Math.min(RING_EXP_CAP, tau / m)));
}

/** Chandrasekhar H-function for isotropic scattering, Hapke's approximation
 * H(mu) = (1 + 2 mu) / (1 + 2 gamma mu), gamma = sqrt(1 - albedo). */
export function hapkeH(mu: number, albedo: number): number {
  const gamma = Math.sqrt(Math.max(0, 1 - Math.min(albedo, 0.999)));
  return (1 + 2 * mu) / (1 + 2 * gamma * mu);
}

/**
 * Radiance per unit normal-incidence irradiance for ONE colour channel of
 * single-scattering albedo `albedo`: E/pi x albedo x [P x slab + MS] / 4.
 * MS (lit face only) is Hapke's isotropic multiple-scattering correction
 * H(mu) H(mu0) - 1 for a semi-infinite particulate layer, weighted by
 * (1 - exp(-tau (1/mu + 1/mu0)))^2 so it vanishes as tau^2 for thin rings.
 */
export function ringScatter(tau: number, mu: number, mu0: number, lit: boolean, cosPhase: number, albedo: number): number {
  if (!(mu0 > 0) || !(tau > 0) || !(albedo > 0)) return 0;
  const m = Math.max(mu, RING_MU_MIN), m0 = Math.max(mu0, RING_MU_MIN);
  const phase = ringPhase(cosPhase, ringDustFraction(tau));
  let value = phase * ringSlabFactor(tau, m, m0, lit);
  if (lit) {
    const cover = 1 - Math.exp(-Math.min(RING_EXP_CAP, tau * (1 / m + 1 / m0)));
    value += m0 / (m + m0) * (hapkeH(m, albedo) * hapkeH(m0, albedo) - 1) * cover * cover;
  }
  return albedo * value / (4 * Math.PI);
}

/** Direct transmittance of the background through the ring. */
export function ringTransmittance(tau: number, mu: number): number {
  return Math.exp(-Math.min(RING_EXP_CAP, tau / Math.max(mu, RING_MU_MIN)));
}

type V3 = readonly [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export interface ShadowAtmosphere {
  /** Vertical extinction optical depth per R/G/B channel. */
  tau: V3;
  /** Scale height in planet radii (physical when derivable). */
  scaleHeight: number;
}

/**
 * Planet shadow at a ring point `q` (planet radii, planet centre at origin)
 * for unit direction `towardLight`. 0 = umbra, 1 = lit. With an atmosphere,
 * light grazing at impact parameter b > 1 is reddened by the Chapman
 * tangent-path optical depth tau_v sqrt(2 pi / h) exp(-(b - 1)/h)
 * (refraction not modelled).
 */
export function planetShadowOnRing(q: V3, towardLight: V3, atmosphere: ShadowAtmosphere | null = null): [number, number, number] {
  const t = dot(q, towardLight);
  if (t >= 0) return [1, 1, 1];
  const b = Math.sqrt(Math.max(0, dot(q, q) - t * t));
  const soft = Math.max(0.003, RING_PENUMBRA_ANGLE * -t);
  const lit = smoothstep(1 - soft, 1 + soft, b);
  if (!atmosphere) return [lit, lit, lit];
  const h = atmosphere.scaleHeight, path = Math.sqrt(2 * Math.PI / h) * Math.exp(-Math.max(b - 1, 0) / h);
  return atmosphere.tau.map(tv => lit * Math.exp(-Math.min(RING_EXP_CAP, tv * path))) as [number, number, number];
}

/**
 * Ring shadow on the host at surface point `s` (planet radii) for unit
 * direction `towardLight` and unit ring normal `n`: exp(-tau(rho)/|L.n|)
 * where the ray from s toward the light crosses the ring plane at radius
 * rho (planet radii). `tauAtRho` returns the profile optical depth.
 * Point-sample reference: the GPU (rendering/ringShadow.ts) additionally
 * averages the transmittance over the pixel footprint and the stellar
 * penumbra (RING_PENUMBRA_ANGLE x distance to the ring plane / |L.n|).
 */
export function ringShadowOnPlanet(s: V3, towardLight: V3, n: V3, tauAtRho: (rho: number) => number): number {
  const ln = dot(towardLight, n);
  if (Math.abs(ln) < 1e-5) return 1;
  const t = -dot(s, n) / ln;
  if (t <= 0) return 1;
  const h: V3 = [s[0] + t * towardLight[0], s[1] + t * towardLight[1], s[2] + t * towardLight[2]];
  return Math.exp(-Math.min(RING_EXP_CAP, tauAtRho(Math.sqrt(dot(h, h))) / Math.abs(ln)));
}

/**
 * Horizontal-plane irradiance factor for a ring around a STAR, relative to
 * the normal flux at that radius: the ring plane passes through the stellar
 * centre, so only the upper half of the stellar disc (angular radius alpha =
 * R_star / r) illuminates its face: E/F = 2 alpha / (3 pi) (small-angle limit).
 */
export function starRingGrazingFactor(radiusInStellarRadii: number): number {
  const alpha = Math.min(0.9, 1 / Math.max(radiusInStellarRadii, 1));
  return 2 * alpha / (3 * Math.PI);
}
