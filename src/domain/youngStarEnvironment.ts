import { GM_SUN } from './blackHoleLens.ts';
import type { StellarRecipe } from './stellarAppearance.ts';

/**
 * OPTIONAL, ILLUSTRATIVE circumstellar environments for young stars.
 *
 * The Elite journal records `StarType=TTS|AeBe` but no disk existence, size,
 * orientation, structure, accretion rate or outflow. Every value below is an
 * original artistic model chosen deterministically from the body identity so
 * a revisit is reproducible. Nothing here may be presented as detected.
 * Dimensions are SCHEMATIC stellar radii, not AU: real disks span thousands
 * of stellar radii and would be invisible beside an orrery-scale star.
 */
export type YoungMorphology =
  | 'classical-disk' | 'weak-disk' | 'diskless'
  | 'flared-rim' | 'ring-gap' | 'spiral-shadow' | 'cleared';

export interface YoungStarEnvironment {
  family: 'TTS' | 'AeBe';
  morphology: YoungMorphology;
  label: string;
  illustrative: true;
  /** Schematic radii in display stellar radii. 0 means no disk component. */
  innerRadius: number;
  /** Item 11: magnetospheric truncation radius (stellar radii, schematic): the GAS inner edge. */
  truncationRadius: number;
  /** Item 11: display brightness of disk emission/scattering from the host's recorded R and T
   * (display only; luminosity and irradiance untouched) and whether an inner-rim glow is allowed by
   * the dust-sublimation estimate R_sub = 0.5 R_star (T_star / 1500 K)^2. */
  hostLight: number;
  /** Third pass E1: cap on the disk's display radiance, as the host's displayed surface brightness
   * (a dim ultracool host gets a dim disk; the disk never outshines its star). */
  hostSurface: number;
  rimGlow: boolean;
  outerRadius: number;
  /** Surface height / radius at the inner rim; grows outward (flaring). */
  flare: number;
  density: number;
  rimBrightness: number;
  spiralArms: 0 | 2;
  gap: { center: number; width: number; depth: number } | null;
  shadowLanes: number;
  funnels: number;
  outflow: boolean;
  /** Keplerian inner-rim period. Physical only for the schematic rim radius. */
  innerPeriodSec: number;
  periodBasis: 'kepler-at-schematic-rim' | 'illustrative-default';
  /** Rotation sense about the recorded stellar pole (local +Y): +1 is
   * right-handed (prograde), like the photosphere for a positive
   * RotationPeriod and like asteroid-belt particles about their normal.
   * Disk rotation is NEVER recorded: an aligned disk is assumed to co-rotate
   * with its star, so a recorded negative (retrograde) RotationPeriod is
   * respected and an unrecorded one defaults to prograde. */
  spinSense: 1 | -1;
  spinSenseBasis: 'recorded-stellar-rotation' | 'default-prograde';
  colors: { rim: number; surface: number; outer: number; midplane: number };
  seed: number;
}

const TTS_MORPHOLOGIES: readonly YoungMorphology[] = [
  'classical-disk', 'classical-disk', 'classical-disk', 'classical-disk', 'classical-disk',
  'weak-disk', 'weak-disk', 'weak-disk', 'diskless', 'diskless'];
const AEBE_MORPHOLOGIES: readonly YoungMorphology[] = [
  'flared-rim', 'flared-rim', 'flared-rim', 'ring-gap', 'ring-gap',
  'spiral-shadow', 'spiral-shadow', 'spiral-shadow', 'cleared', 'cleared'];
const LABELS: Record<YoungMorphology, string> = {
  'classical-disk': 'accreting dusty disk with magnetospheric funnels',
  'weak-disk': 'thin weak remnant disk, no accretion streams',
  diskless: 'diskless (weak-lined) — star only',
  'flared-rim': 'flared disk with bright irradiated inner rim',
  'ring-gap': 'ring-and-gap disk',
  'spiral-shadow': 'spiral arms with radial shadow lanes',
  cleared: 'faint cleared disk remnant'
};
const DEFAULT_INNER_PERIOD = 3 * 86400;

/** Third pass E1: disk colours from the host colour: rim = host light, surface and outer dust
 * progressively reddened (forward-scattering silicate dust is red-ish); dark midplane. */
export function hostTintedDiskColors(host: number, tts: boolean): { rim: number; surface: number; outer: number; midplane: number } {
  const r = (host >> 16 & 255) / 255, g = (host >> 8 & 255) / 255, b = (host & 255) / 255;
  const peak = Math.max(r, g, b, 1e-3);
  const at = (k: readonly [number, number, number], level: number) => {
    const c = [r, g, b].map((v, i) => Math.round(255 * Math.min(1, v / peak * k[i] * level)));
    return (c[0] << 16) | (c[1] << 8) | c[2];
  };
  return { rim: at([1, 0.97, 0.92], 1), surface: at([1, 0.86, 0.72], tts ? 0.85 : 0.9), outer: at([0.9, 0.68, 0.55], 0.45), midplane: at([0.6, 0.4, 0.3], 0.08) };
}

const mix = (seed: number, salt: number) => {
  let h = Math.imul(seed ^ salt, 2654435761) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
};

export function youngStarEnvironment(recipe: Pick<StellarRecipe, 'family' | 'seed' | 'facts'> & Partial<Pick<StellarRecipe, 'brownDwarf' | 'displayEmission' | 'color'>>): YoungStarEnvironment | null {
  if (recipe.family !== 'TTS' && recipe.family !== 'AeBe') return null;
  const tts = recipe.family === 'TTS';
  const pick = mix(recipe.seed, tts ? 0x7175 : 0xaebe);
  const morphology = (tts ? TTS_MORPHOLOGIES : AEBE_MORPHOLOGIES)[pick % 10];
  const weak = morphology === 'weak-disk' || morphology === 'cleared';
  const none = morphology === 'diskless';
  // Herbig dust-sublimation rims sit farther out (hotter, more luminous star).
  const innerRadius = none ? 0 : tts ? 2.6 : 3.6;
  const outerRadius = none ? 0 : weak ? (tts ? 7 : 9) : tts ? 10 : 12;
  const mass = recipe.facts.massSolar, radius = recipe.facts.radiusMetres;
  const known = mass !== null && radius !== null && innerRadius > 0;
  const rimMetres = innerRadius * (radius ?? 0);
  const innerPeriodSec = known ? 2 * Math.PI * Math.sqrt(rimMetres ** 3 / (GM_SUN * mass!)) : DEFAULT_INNER_PERIOD;
  const rotation = recipe.facts.rotationPeriodSec;
  const recordedSpin = rotation !== null && Number.isFinite(rotation) && rotation !== 0;
  // Item 11: host-scaled display brightness (L ~ R^2 T^4 from RECORDED values, else a class prior),
  // AeBe -> TTS -> ultracool TTS; the inner-rim glow needs room for a sublimation front.
  const T = recipe.facts.temperatureK, Rs = radius !== null ? radius / 6.957e8 : null;
  const luminosity = T !== null && Rs !== null ? Rs * Rs * (T / 5772) ** 4 : tts ? 1 : 30;
  const hostLight = Math.min(2.2, Math.max(0.2, Math.pow(luminosity / 0.8, 0.2)));
  const sublimation = T !== null ? 0.5 * (T / 1500) ** 2 : tts ? 3.5 : 18;
  return {
    family: recipe.family, morphology, label: LABELS[morphology], illustrative: true,
    innerRadius, outerRadius,
    truncationRadius: none ? 0 : Math.min(innerRadius * 0.75, tts ? 1.6 : 1.3),
    hostLight, rimGlow: sublimation > 1.5,
    // Brown-dwarf-like hosts (ultracool TTS) show a dim photosphere: the disk follows it.
    hostSurface: recipe.brownDwarf ? Math.max(0.01, (recipe.displayEmission ?? 0.03) * 0.8) : 1.2,
    // Thicker than a literal H/r so the compressed schematic disk can still
    // shadow its star edge-on (real rims lie hundreds of stellar radii out).
    // Third pass E2: a cleared remnant is visibly thinner and fainter than ring-gap / spiral disks.
    flare: morphology === 'cleared' ? 0.06 : tts ? 0.11 : 0.13,
    density: none ? 0 : morphology === 'cleared' ? 0.12 : weak ? 0.32 : 1,
    rimBrightness: morphology === 'cleared' ? 0.35 : tts ? 0.8 : 1.15,
    spiralArms: morphology === 'spiral-shadow' ? 2 : 0,
    gap: morphology === 'ring-gap' ? { center: 0.42 + (mix(pick, 3) % 1000) / 1000 * 0.16, width: 0.07, depth: 0.85 } : null,
    shadowLanes: morphology === 'spiral-shadow' ? 2 : morphology === 'flared-rim' ? (mix(pick, 5) % 2) : 0,
    funnels: morphology === 'classical-disk' ? 2 + mix(pick, 7) % 3 : 0,
    // Collimated outflows are only an occasional illustration for accreting TTS.
    outflow: morphology === 'classical-disk' && mix(pick, 11) % 5 < 2,
    innerPeriodSec: Number.isFinite(innerPeriodSec) && innerPeriodSec > 0 ? innerPeriodSec : DEFAULT_INNER_PERIOD,
    periodBasis: known ? 'kepler-at-schematic-rim' : 'illustrative-default',
    spinSense: recordedSpin && rotation! < 0 ? -1 : 1,
    spinSenseBasis: recordedSpin ? 'recorded-stellar-rotation' : 'default-prograde',
    // Third pass E1: disk light is scattered / reprocessed HOST light: colours from the host's display
    // colour, dust-reddened outward (illustrative dust colours).
    colors: hostTintedDiskColors(recipe.color ?? (tts ? 0xffc27a : 0xfff3e0), tts),
    seed: recipe.seed
  };
}

/**
 * The disk shader measures azimuth as atan2(z, x) in the equatorial XZ plane,
 * which INCREASES under rotation about -Y. A right-handed (prograde) turn about
 * the +Y pole therefore DECREASES that local azimuth. (Before
 * young-environment-2 the phases increased it, so every aligned disk turned
 * opposite to its star's spin and to the surrounding asteroid belts.)
 */
export const DISK_AZIMUTH_PER_POLE_TURN = -1;

/** Deterministic angular phases from absolute simulation time (no accumulated
 * frame state). Large structures rotate rigidly at the mid-disk Kepler rate;
 * small clumps use a bounded two-phase crossfade so differential shear never
 * winds indefinitely. At extreme warp the clump shear settles to rest.
 * `pattern` and `shearSpan` are SIGNED advances of the shader's local
 * azimuth: both carry DISK_AZIMUTH_PER_POLE_TURN * spinSense. */
export function youngDiskPhase(env: YoungStarEnvironment, utcMs: number, motion: number) {
  const seconds = Number.isFinite(utcMs) ? (utcMs - Date.UTC(2014, 11, 16)) / 1000 : 0;
  const mid = Math.sqrt(env.innerRadius * Math.max(env.outerRadius, env.innerRadius));
  const patternPeriod = env.innerPeriodSec * Math.pow(mid / Math.max(env.innerRadius, 1e-9), 1.5);
  const sense = DISK_AZIMUTH_PER_POLE_TURN * env.spinSense;
  // `|| 0` keeps an exact +0 (never -0) for a stationary phase.
  const pattern = sense * (((seconds / patternPeriod) % 1 + 1) % 1) * Math.PI * 2 || 0;
  const cycle = env.innerPeriodSec * 0.5;
  const shearCycle = ((seconds / cycle) % 1 + 1) % 1;
  const shearSpan = sense * cycle * 2 * Math.PI / env.innerPeriodSec * Math.max(0, Math.min(1, motion)) || 0;
  return { pattern, shearCycle, shearSpan };
}

/**
 * Orrery fit of an illustrative environment inside the room the DISPLAY
 * leaves before the nearest known orbit or companion. The environment's size
 * is a schematic multiple of the displayed star radius (never a measured
 * disk size). When LOG/REAL distances and EXAG/REAL radii leave less room:
 *  1. compress the whole environment uniformly while its inner rim stays at
 *     least MIN_DISPLAY_RIM displayed radii from the centre;
 *  2. beyond that, hold the rim at that floor and trim the outer edge (soft
 *     fade) to the available room;
 *  3. if not even a minimal annulus fits, report `no-room` explicitly — the
 *     orrery omits it and the inspector (unconstrained) still shows it.
 */
export type EnvironmentFitStatus = 'full' | 'compressed' | 'trimmed' | 'no-room' | 'diskless';
export interface EnvironmentFit {
  status: EnvironmentFitStatus;
  /** Uniform display scale applied to the environment. */
  scale: number;
  /** Soft outer cut in environment-local schematic radii, or null. */
  outerLimit: number | null;
  /** Visible outer edge in displayed stellar radii (framing). */
  visibleOuter: number;
  limitedBy: string | null;
  /** LOG/EXAG display convention: drawn across planetary orbit paths. */
  crossesOrbits?: boolean;
  /** Drawn, but its projected outer radius is below ~3 px at the current
   * orrery zoom, so it is not resolvable (not hidden for lack of room). */
  unresolved?: boolean;
  /** Attached layer (atmosphere/wind starting at the photosphere): there is
   * no rim to compress, so a constrained fit only trims the outer edge. */
  attached?: boolean;
}
/** Smallest projected outer radius (px) at which an environment is drawn. */
export const ENVIRONMENT_MIN_PIXELS = 3;
/** Inner rim may not shrink below this many displayed stellar radii. */
export const MIN_DISPLAY_RIM = 1.3;
/** A trimmed disk must still span at least this outer/rim ratio. */
export const MIN_ANNULUS_RATIO = 1.35;
const FIT_MARGIN = 0.95;
/** An attached atmosphere/wind (inner radius at the photosphere) must show at
 * least this many displayed stellar radii of material, or it is no-room. */
export const ATTACHED_MIN_OUTER = 1.5;
/** Item 13: the smallest attached layer kept (a soft limb, in displayed stellar radii). */
export const ATTACHED_LIMB_OUTER = 1.12;
export function fitYoungEnvironment(env: Pick<YoungStarEnvironment, 'innerRadius' | 'outerRadius'>,
  availableStellarRadii: number | null, limitedBy: string | null = null): EnvironmentFit {
  if (!(env.innerRadius > 0)) return { status: 'diskless', scale: 1, outerLimit: null, visibleOuter: 0, limitedBy: null };
  const full: EnvironmentFit = { status: 'full', scale: 1, outerLimit: null, visibleOuter: env.outerRadius, limitedBy: null };
  if (availableStellarRadii === null || !Number.isFinite(availableStellarRadii)) return full;
  const room = Math.max(0, availableStellarRadii) * FIT_MARGIN;
  if (room >= env.outerRadius) return full;
  if (env.innerRadius <= 1) {
    // Attached: compressing would push material inside the photosphere, so
    // keep its true scale and trim the outer edge (soft fade) to the room.
    if (room >= ATTACHED_MIN_OUTER) return { status: 'trimmed', scale: 1, outerLimit: room, visibleOuter: room, limitedBy, attached: true };
    // Item 13: an attached atmosphere is part of the star; it is never withheld, only trimmed to a
    // soft limb (at least ATTACHED_LIMB_OUTER) where the companion leaves little room.
    const limb = Math.max(room, ATTACHED_LIMB_OUTER);
    return { status: 'trimmed', scale: 1, outerLimit: limb, visibleOuter: limb, limitedBy, attached: true };
  }
  const scale = room / env.outerRadius;
  if (env.innerRadius * scale >= MIN_DISPLAY_RIM) return { status: 'compressed', scale, outerLimit: null, visibleOuter: room, limitedBy };
  if (room >= MIN_DISPLAY_RIM * MIN_ANNULUS_RATIO) {
    const rimScale = MIN_DISPLAY_RIM / env.innerRadius;
    return { status: 'trimmed', scale: rimScale, outerLimit: room / rimScale, visibleOuter: room, limitedBy };
  }
  return { status: 'no-room', scale: 0, outerLimit: null, visibleOuter: 0, limitedBy };
}

/** Room around a host in DISPLAYED stellar radii, split by what bounds it. */
export interface EnvironmentRoom {
  orbit: number | null; orbitBody: string | null;
  companion: number | null; companionBody: string | null;
}
/**
 * Orrery fit. In LOG distance + EXAG size the layout's compressed planetary
 * spacing (innermost orbit at a fixed 8 scene units) leaves no meaningful room
 * beside an exaggerated star, so the owner-approved convention lets the
 * illustrative environment extend ACROSS planetary orbit paths there
 * (`allowOrbitCrossing`). Companion stars always bound it: a disk never
 * engulfs another star. All other combinations keep planet-orbit limits.
 */
export function fitEnvironmentInDisplay(env: Pick<YoungStarEnvironment, 'innerRadius' | 'outerRadius'>,
  room: EnvironmentRoom, allowOrbitCrossing: boolean): EnvironmentFit {
  let available: number | null = null, limitedBy: string | null = null;
  if (!allowOrbitCrossing && room.orbit !== null) { available = room.orbit; limitedBy = room.orbitBody; }
  if (room.companion !== null && (available === null || room.companion < available)) { available = room.companion; limitedBy = room.companionBody; }
  const fit = fitYoungEnvironment(env, available, limitedBy);
  const drawn = fit.status === 'full' || fit.status === 'compressed' || fit.status === 'trimmed';
  return { ...fit, crossesOrbits: allowOrbitCrossing && drawn && room.orbit !== null && fit.visibleOuter > room.orbit };
}

const CROSSING_TEXT = 'Orrery (LOG distance, EXAG size): the illustrative environment is drawn across planetary orbit paths; LOG spacing is compressed, so this overlap is a display convention, not a physical relation.';
export function environmentFitText(fit: EnvironmentFit | undefined): string {
  const crossing = fit?.crossesOrbits ? CROSSING_TEXT : '';
  const unresolved = fit?.unresolved && fit.status !== 'no-room' && fit.status !== 'diskless' ? UNRESOLVED_TEXT : '';
  if (!fit || fit.status === 'full' || fit.status === 'diskless') return [unresolved, crossing].filter(Boolean).join(' ');
  return [constrainedFitText(fit), unresolved, crossing].filter(Boolean).join(' ');
}
const UNRESOLVED_TEXT = 'Orrery: the illustrative environment is drawn but smaller than a few pixels at this zoom; select or zoom to the star to see it.';
function constrainedFitText(fit: EnvironmentFit): string {
  const by = fit.limitedBy ? ' inside ' + fit.limitedBy : '';
  if (fit.status === 'compressed') return 'Orrery: illustrative environment compressed to ' + Math.round(fit.scale * 100) + '% of its schematic size to stay' + by + ' at this distance/size scale.';
  if (fit.status === 'trimmed' && fit.attached) return 'Orrery: illustrative environment trimmed at ' + fit.visibleOuter.toFixed(1) + ' displayed stellar radii to stay' + by + ' at this distance/size scale.';
  if (fit.status === 'trimmed') return 'Orrery: illustrative environment compressed to its minimum rim and trimmed at ' + fit.visibleOuter.toFixed(1) + ' displayed stellar radii to stay' + by + ' at this distance/size scale.';
  return 'Orrery: no room for the illustrative environment' + by + ' at this distance/size scale, so it is not drawn there; it remains shown in this inspector.';
}
