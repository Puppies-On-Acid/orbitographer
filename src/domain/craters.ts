/**
 * Pre-M6 Stage 4 — impact craters and ejecta (pure, worker-safe).
 *
 * Two parts:
 *
 * 1. REGIME (`craterRegime`): derived constraints from RECORDED facts —
 *    radius, gravity (or mass + radius), class/ice, temperature, atmosphere
 *    and volcanism — plus the body's existing Stage 1–3 geology (magma
 *    provinces, ice-tectonic regions, smooth plains) for burial.
 *    Planetary scaling used (documented model choices, not measurements):
 *    - simple→complex transition D_t ∝ 1/g: 16 km × (1.62 / g) for rock
 *      (Moon ≈ 16–20, Mercury/Mars ≈ 7–10 km; Pike 1977/1980), 3 km × (1.31/g)
 *      for ice (Ganymede/Callisto ≈ 2–3 km; Schenk 2002);
 *    - peak-ring basins above ≈ 9 D_t, multi-ring basins above ≈ 25 D_t
 *      (Moon: ≈ 150 km and ≈ 400 km);
 *    - fresh depth/diameter 0.2 for simple bowls, falling as (D/D_t)^-0.6
 *      for complex craters (Pike's d ≈ 1.04 D^0.3 km trend);
 *    - icy viscous relaxation grows with temperature (warmer ice flows):
 *      shallower large craters, central pits instead of peaks, flat
 *      palimpsests for the oldest large craters (Ganymede/Callisto);
 *    - atmospheres screen small impactors (Venus: none below ≈ 3 km) and
 *      erode/degrade craters; liquid-surface classes (Earth-like, Water,
 *      Ammonia) retain none (handled by the recipe: no crater regime).
 *    Retention (a relative surface age) is ILLUSTRATIVE: Elite records no
 *    cratering record or surface age.
 *
 * 2. POPULATION (`craterPopulation`): deterministic craters from the geology
 *    seed. Cumulative size-frequency N(>D) ∝ D^-2 (Hartmann; each size octave
 *    covers a similar area fraction, large craters rarer), retention-scaled,
 *    modulated by a regional density field (no uniform distribution), buried
 *    or flooded inside resurfaced provinces, with ages that set degradation,
 *    rays on only the freshest larger craters, and secondary crater
 *    chains/clusters around fresh large craters. Locations, sizes, ages and
 *    the relative history are illustrative.
 */
import { featureRandom, provinceFrame, type Province } from './terrestrialGeology.ts';
import type { TerrestrialClass, TerrestrialConditions } from './terrestrialLibrary.ts';

export const CRATER_MODEL_VERSION = 'craters-1';

export interface CraterRegime {
  version: typeof CRATER_MODEL_VERSION;
  /** Geology seed (exact decimal SystemAddress + BodyID). */
  seed: number;
  /** Recorded radius (km). */
  radiusKm: number;
  /** Surface gravity (m/s²) and its provenance. */
  gravity: number;
  gravitySource: 'recorded' | 'derived from MassEM and Radius' | 'class reference (assumed)';
  icy: boolean;
  /** Simple→complex, peak-ring and multi-ring transition diameters (km). */
  transitionKm: number;
  peakRingKm: number;
  multiRingKm: number;
  /** 0..1 relative crater retention (illustrative surface age). */
  retention: number;
  /** 0..1 icy viscous relaxation. */
  relaxation: number;
  /** 0..1 extra degradation by a recorded atmosphere. */
  erosion: number;
  /** Craters smaller than this (km) are screened by the recorded atmosphere. */
  minDiameterKm: number;
  /** Fresh-ejecta brightening (immature regolith / clean ice), class dependent. */
  freshGain: number;
  /** Existing geology used for burial (from the body's Stage 1–3 layers). */
  burial: { provinces: Province[]; extent: number; plains: Province[]; regions: Province[] };
  /** Library 'ejecta' zone material(s) for brecciated ejecta (substance-eligible). */
  materials: string[];
}

const G = 6.674e-11, EARTH_MASS = 5.9722e24, G0 = 9.80665;
/** Class reference gravity, used ONLY when neither gravity nor mass+radius is recorded (flagged). */
const CLASS_GRAVITY: Partial<Record<TerrestrialClass, number>> = { rocky: 3.0, hmc: 5.0, metalRich: 6.0, icy: 1.3, rockyIce: 1.8 };
const ICY: ReadonlySet<TerrestrialClass> = new Set(['icy', 'rockyIce']);
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Recorded facts the regime needs beyond TerrestrialConditions. */
export interface CraterFacts { radiusM: number | null; massEM: number | null }

/**
 * Derived cratering regime for an overlay-class body, or null when nothing can
 * be drawn honestly (no recorded radius) or the surface retains no craters.
 * `notes` receives recorded / derived / illustrative lines.
 */
export function craterRegime(c: TerrestrialConditions, facts: CraterFacts, seed: number, burial: CraterRegime['burial'],
  notes: { recorded: string[]; derived: string[]; illustrative: string[] }): CraterRegime | null {
  if (!(facts.radiusM && facts.radiusM > 0)) {
    notes.derived.push('No impact craters drawn: Radius not recorded, so crater sizes and morphology cannot be scaled.');
    return null;
  }
  const radiusKm = facts.radiusM / 1000;
  let gravity: number, gravitySource: CraterRegime['gravitySource'];
  if (c.gravityG !== null && c.gravityG > 0) { gravity = c.gravityG * G0; gravitySource = 'recorded'; }
  else if (facts.massEM && facts.massEM > 0) { gravity = G * facts.massEM * EARTH_MASS / (facts.radiusM * facts.radiusM); gravitySource = 'derived from MassEM and Radius'; }
  else { gravity = CLASS_GRAVITY[c.planetClass] ?? 3; gravitySource = 'class reference (assumed)'; }
  const icy = ICY.has(c.planetClass);
  const transitionKm = icy ? 3 * (1.31 / gravity) : 16 * (1.62 / gravity);
  // Retention: active resurfacing and atmospheres erase craters (illustrative relative age).
  let retention = icy ? 0.9 : 1;
  const v = c.volcanism;
  const reasons: string[] = [];
  if (v.status === 'present') {
    const factor = v.mechanism === 'magma' ? { minor: 0.85, unspecified: 0.7, major: 0.5 }[v.intensity!]
      : { minor: 0.85, unspecified: 0.7, major: 0.55 }[v.intensity!];
    retention *= factor;
    reasons.push('recorded ' + (v.intensity === 'unspecified' ? '' : v.intensity + ' ') + v.substance + ' ' + v.mechanism + ' (active resurfacing)');
  }
  const P = c.pressurePa ?? 0;
  // Erosion rises with log pressure: none below ≈100 Pa, Mars (600 Pa) moderate, ≥1 MPa complete.
  const erosion = c.atmosphere && c.atmosphere !== 'none' && P > 100 ? Math.pow(Math.min(1, (Math.log10(P) - 2) / 4), 0.7) : 0;
  if (erosion > 0) { retention *= 1 - 0.75 * erosion; reasons.push('recorded ' + (P / 101325).toPrecision(2) + ' atm atmosphere (erosion, impactor screening)'); }
  // Atmospheric screening of small impactors (Venus ≈ 3 km at 9.2 MPa).
  const minDiameterKm = P > 0 ? 3 * Math.pow(P / 9.2e6, 0.6) : 0;
  const T = c.temperatureK ?? 0;
  const relaxation = icy ? 0.15 + 0.7 * smooth(80, 150, T) : 0;
  const freshGain = icy ? 0.32 : c.planetClass === 'metalRich' ? 0.14 : 0.3;
  notes.recorded.push('Radius ' + Math.round(radiusKm) + ' km' + (gravitySource === 'recorded' ? '; SurfaceGravity ' + (gravity / G0).toFixed(3) + ' g' : '') + '.');
  notes.derived.push('Impact morphology from ' + (gravitySource === 'recorded' ? 'recorded gravity' : gravitySource) + ' (' + gravity.toFixed(2) + ' m/s²): simple bowls below ≈' +
    transitionKm.toPrecision(2) + ' km, complex craters with terraces and ' + (icy ? 'central pits' : 'central peaks') + ' above, peak-ring basins above ≈' +
    (9 * transitionKm).toPrecision(2) + ' km, multi-ring basins above ≈' + (25 * transitionKm).toPrecision(2) + ' km (' + (icy ? 'ice' : 'rock') + ' scaling ∝ 1/g).');
  if (icy) notes.derived.push('Icy crust: large craters viscously relaxed (' + Math.round(relaxation * 100) + '% from the ' + (T > 0 ? 'recorded ' + Math.round(T) + ' K' : 'unrecorded') + ' surface temperature), oldest large craters flattened to palimpsests.');
  if (minDiameterKm >= 0.5) notes.derived.push('Craters below ≈' + minDiameterKm.toPrecision(2) + ' km screened by the recorded atmosphere.');
  notes.derived.push('Crater retention ' + Math.round(retention * 100) + '%' + (reasons.length ? ' (' + reasons.join('; ') + ')' : ' (airless, no recorded resurfacing)') +
    (burial.provinces.length || burial.plains.length || burial.regions.length ? '; craters buried or flooded inside the resurfaced provinces' : '') + '.');
  notes.illustrative.push('Crater locations, sizes, ages, rays, secondaries and the relative surface history are illustrative (seeded by SystemAddress and BodyID); Elite records no cratering record or surface age.');
  return { version: CRATER_MODEL_VERSION, seed, radiusKm: Math.round(radiusKm * 10) / 10, gravity: Math.round(gravity * 1000) / 1000, gravitySource, icy,
    transitionKm: round(transitionKm), peakRingKm: round(9 * transitionKm), multiRingKm: round(25 * transitionKm), retention: round(retention),
    relaxation: round(relaxation), erosion: round(erosion), minDiameterKm: round(minDiameterKm), freshGain, burial, materials: [] };
}
const round = (x: number) => Math.round(x * 1e4) / 1e4;

// ---------------------------------------------------------------------------
// Population
// ---------------------------------------------------------------------------

/** Crater kinds (rasteriser profiles). */
export const CRATER_KIND = { simple: 0, complex: 1, peakRing: 2, multiRing: 3, pit: 4, palimpsest: 5, secondary: 6, ghost: 7 } as const;
/**
 * Per crater: x y z (unit centre), angular radius (rad), kind, depth/D, rim/D,
 * age (0 fresh … 1 old), floor fraction, peak (or pit) height / depth,
 * terrace count, ray count, phase, elongation, axis x y z (tangent), ejecta
 * strength, albedo gain at fresh, flood (0..1).
 */
export const CRATER_STRIDE = 21;
export interface CraterPopulation { data: Float64Array; count: number }

/** Smallest crater drawn (angular radius, rad): ≈ 2 texels of a 2048-wide map. */
export const CRATER_MIN_ANGLE = 0.0062;
/** Area fraction one size octave of craters covers at full retention (saturation-lite). */
const OCTAVE_AREA = 0.085;
const MAX_CRATERS = 16000;
/** At most this many fresh craters keep visible ray systems per body. */
const MAX_RAYED = 6;

/** Cheap deterministic value noise on the sphere (regional density). */
function valueNoise(seed: number) {
  const hash = (x: number, y: number, z: number) => {
    let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f) ^ seed;
    h = Math.imul(h ^ (h >>> 13), 0x5bd1e995); return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  };
  const sm = (t: number) => t * t * (3 - 2 * t);
  return (x: number, y: number, z: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = sm(x - xi), yf = sm(y - yi), zf = sm(z - zi);
    let out = 0;
    for (let k = 0; k < 8; k++) {
      const dx = k & 1, dy = (k >> 1) & 1, dz = (k >> 2) & 1;
      out += hash(xi + dx, yi + dy, zi + dz) * (dx ? xf : 1 - xf) * (dy ? yf : 1 - yf) * (dz ? zf : 1 - zf);
    }
    return out;
  };
}
const angleTo = (x: number, y: number, z: number, p: Province) => Math.acos(Math.max(-1, Math.min(1, (x * p.x + y * p.y + z * p.z) / Math.hypot(p.x, p.y, p.z))));

export function craterPopulation(regime: CraterRegime): CraterPopulation {
  const next = featureRandom(regime.seed, 'craters:' + CRATER_MODEL_VERSION);
  const noise = valueNoise(Math.floor(next() * 2 ** 31));
  const out: number[] = [];
  const R = regime.radiusKm;
  const maxAngle = Math.min(0.5, 1300 / R);
  const minAngle = Math.max(CRATER_MIN_ANGLE, regime.minDiameterKm / (2 * R));
  /** Regional density 0.35..1.25: older highlands vs younger lowlands (illustrative). */
  const density = (x: number, y: number, z: number) => {
    const n = 0.6 * noise(x * 1.7 + 11, y * 1.7, z * 1.7) + 0.4 * noise(x * 4.1, y * 4.1 + 7, z * 4.1);
    return 0.35 + 0.9 * smooth(0.3, 0.7, n);
  };
  /** Burial: 1 = retained, else the share kept and whether pre-flood craters become ghosts. */
  const burial = (x: number, y: number, z: number) => {
    let keep = 1, flooded = 0;
    for (const p of regime.burial.provinces) {
      const t = angleTo(x, y, z, p) / (p.radius * regime.burial.extent);
      if (t < 1) { keep = Math.min(keep, 0.2 + 0.8 * smooth(0.75, 1, t)); flooded = Math.max(flooded, 1 - smooth(0.75, 1, t)); }
    }
    for (const p of regime.burial.plains) { const t = angleTo(x, y, z, p) / p.radius; if (t < 1.05) keep = Math.min(keep, 0.08 + 0.92 * smooth(0.85, 1.05, t)); }
    for (const p of regime.burial.regions) { const t = angleTo(x, y, z, p) / p.radius; if (t < 1) keep = Math.min(keep, 0.55 + 0.45 * smooth(0.6, 1, t)); }
    return { keep, flooded };
  };
  const randomDir = () => { const z = next() * 2 - 1, a = next() * Math.PI * 2, r = Math.sqrt(1 - z * z); return [r * Math.cos(a), z, r * Math.sin(a)] as const; };
  type Crater = number[];
  const primaries: Crater[] = [];
  for (let theta = minAngle; theta < maxAngle && primaries.length < MAX_CRATERS; theta *= 2) {
    // Each octave covers a similar area up to ≈ 60 km; larger craters fall off
    // steeply, so peak-ring and multi-ring basins stay rare (physical size).
    const D = 2 * theta * R;
    const area = OCTAVE_AREA * Math.min(1, Math.pow(D / 60, -1.1));
    const expected = 4 * area / (theta * theta) * regime.retention;
    let n = Math.floor(expected) + (next() < expected % 1 ? 1 : 0);
    while (n-- > 0 && primaries.length < MAX_CRATERS) {
      const [x, y, z] = randomDir();
      if (next() > density(x, y, z) / 1.25) continue;
      const size = Math.min(maxAngle, theta * Math.pow(2, next()));
      let age = Math.pow(next(), 0.8);
      const b = burial(x, y, z);
      let flood = 0;
      if (b.keep < 1) {
        if (next() > b.keep) {
          // Pre-resurfacing crater: a large one survives as a flooded ghost rim, small ones vanish.
          if (b.flooded > 0.5 && size > 0.03 && next() < 0.5) flood = 1; else continue;
        } else age *= 0.35 + 0.65 * b.keep; // post-resurfacing craters are younger
      }
      primaries.push(craterOf(regime, x, y, z, size, age, flood, next));
    }
  }
  // Secondary chains and clusters around fresh larger craters (rays share their azimuths).
  const all: Crater[] = [];
  for (const p of primaries) {
    all.push(p);
    const [x, y, z, theta, , , , age] = p;
    if (age > 0.25 || theta < 0.02 || theta > 0.12 || all.length > MAX_CRATERS + 4000) continue;
    const { e1, e2 } = provinceFrame({ x, y, z });
    const chains = 3 + Math.floor(next() * 5);
    for (let k = 0; k < chains; k++) {
      const az = next() * Math.PI * 2, d0 = theta * (2 + next() * 3.5), links = 2 + Math.floor(next() * 5);
      for (let j = 0; j < links; j++) {
        const dist = d0 + j * theta * (0.25 + next() * 0.2), a = az + (next() - 0.5) * 0.08;
        const tx = e1[0] * Math.cos(a) + e2[0] * Math.sin(a), ty = e1[1] * Math.cos(a) + e2[1] * Math.sin(a), tz = e1[2] * Math.cos(a) + e2[2] * Math.sin(a);
        const cx = x * Math.cos(dist) + tx * Math.sin(dist), cy = y * Math.cos(dist) + ty * Math.sin(dist), cz = z * Math.cos(dist) + tz * Math.sin(dist);
        const s = theta * (0.03 + next() * 0.04);
        if (s < CRATER_MIN_ANGLE * 0.7) continue;
        // Radial axis at the secondary: elongated along the line from the primary.
        const sec = craterOf(regime, cx, cy, cz, s, age * 0.9, 0, next);
        sec[4] = CRATER_KIND.secondary; sec[5] = 0.1; sec[6] = 0.02; sec[11] = 0;
        sec[13] = 1.5 + next() * 1.2; sec[14] = tx; sec[15] = ty; sec[16] = tz; sec[17] = 0.3;
        all.push(sec);
      }
    }
  }
  // Only the freshest few keep rays (prominent ray systems are rare).
  const rayed = all.filter(c => c[11] > 0).sort((a, b) => a[7] - b[7]);
  for (const c of rayed.slice(MAX_RAYED)) c[11] = 0;
  // Oldest first: younger craters overprint older ones.
  all.sort((a, b) => b[7] - a[7]);
  for (const c of all) out.push(...c);
  return { data: Float64Array.from(out), count: all.length };
}

/** Morphology of one crater from its physical diameter, age and the regime. */
function craterOf(regime: CraterRegime, x: number, y: number, z: number, theta: number, age: number, flood: number, next: () => number): number[] {
  const D = 2 * theta * regime.radiusKm, ratio = D / regime.transitionKm;
  let kind: number = CRATER_KIND.simple, depth = 0.2, rim = 0.04, floor = 0, peak = 0, terraces = 0;
  if (regime.icy && ratio >= 4) {
    // Icy craters (Schenk 2002): central pits above ≈ 4 D_t, multi-ring
    // structures above ≈ 40 D_t (Valhalla-like) instead of lunar peak rings.
    if (ratio >= 40) { kind = CRATER_KIND.multiRing; depth = 0.01; rim = 0.003; floor = 0.75; }
    else { kind = CRATER_KIND.pit; depth = 0.2 * Math.pow(ratio, -0.6); rim = 0.035 * Math.pow(ratio, -0.5); floor = 0.35 + 0.2 * smooth(4, 20, ratio); peak = 0.5; terraces = ratio > 6 ? 3 : 0; }
  }
  else if (D >= regime.multiRingKm) { kind = CRATER_KIND.multiRing; depth = 0.012; rim = 0.004; floor = 0.75; }
  else if (D >= regime.peakRingKm) { kind = CRATER_KIND.peakRing; depth = 0.035; rim = 0.008; floor = 0.62; peak = 0.35; terraces = 3; }
  else if (ratio >= 1) {
    kind = CRATER_KIND.complex;
    depth = 0.2 * Math.pow(ratio, -0.6); rim = 0.035 * Math.pow(ratio, -0.5);
    floor = 0.3 + 0.25 * smooth(1, 6, ratio); peak = 0.25 + 0.3 * smooth(1, 4, ratio);
    terraces = ratio > 1.5 ? 3 + Math.floor(next() * 3) : 0;
  }
  // Icy viscous relaxation: large craters flatten; the oldest become palimpsests.
  if (regime.icy && ratio > 3) {
    const relax = regime.relaxation * smooth(8, 50, ratio);
    depth *= 1 - 0.8 * relax; rim *= 1 - 0.6 * relax; peak *= 1 - relax;
    if (age > 0.75 && relax > 0.2) kind = CRATER_KIND.palimpsest;
  }
  // Natural scatter between craters of one size (target layering, impact angle, speed).
  depth *= 0.75 + 0.5 * next(); rim *= 0.7 + 0.6 * next(); peak *= 0.7 + 0.6 * next();
  // Degradation with age (and atmospheric erosion).
  const a = 1 - (1 - age) * (1 - 0.6 * regime.erosion);
  depth *= 1 - 0.55 * a; rim *= 1 - 0.7 * a; peak *= 1 - 0.5 * a;
  if (a > 0.45) terraces = 0;
  if (flood) { kind = CRATER_KIND.ghost; depth = 0; peak = 0; terraces = 0; }
  // Rays only on the freshest larger craters (a handful per body, like Tycho or Copernicus).
  const rays = a < 0.06 && theta > 0.012 && theta < 0.05 && !flood ? 6 + Math.floor(next() * 8) : 0;
  const ejecta = (1 - a) * (1 - a) * (flood ? 0 : 1);
  const elong = 1 + (next() < 0.05 ? 0.4 + next() * 0.8 : next() * 0.08); // a few oblique impacts
  const { e1, e2 } = provinceFrame({ x, y, z });
  const ax = next() * Math.PI;
  return [x, y, z, theta, kind, depth, rim, a, floor, peak, terraces, rays, next() * 1e4, elong,
    e1[0] * Math.cos(ax) + e2[0] * Math.sin(ax), e1[1] * Math.cos(ax) + e2[1] * Math.sin(ax), e1[2] * Math.cos(ax) + e2[2] * Math.sin(ax),
    ejecta, regime.freshGain * Math.max(0, 1 - a / 0.6), flood, 0];
}
