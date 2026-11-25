/**
 * M3 Priority 9 Phase C1: reviewed nebula extents and class priors.
 *
 * The EDAstro catalogue gives reference POINTS only. Four different things
 * must never be confused:
 * - MEASURED extent (`sourced`): a per-object physical size published by an
 *   astronomy source, with its uncertainty range;
 * - INFERRED extent (`inferred`): a per-object size derived from sourced
 *   quantities (e.g. angular size x distance), labelled as such;
 * - ILLUSTRATIVE PRIOR (`illustrative`): a class-wide assumption with no
 *   measurement behind it, used only to bound computation. It may PREDICT
 *   (`predicted-outside`, `predicted-below-resolution`) but never establish;
 * - COMPUTATIONAL CULLING: skipping entries for efficiency (reported under
 *   `computation` in nebulaEnvironment.ts). Culling is not a conclusion.
 * Reviewed per-object profiles describe THAT object only; their dimensions,
 * brightness and morphology are never generalised to other catalogue entries.
 * Nothing in this file is journal data.
 *
 * ## Extent model
 * Orientation and 3D shape are unknown for every object (an Earth-facing
 * photograph does not fix depth), so an extent is a pair of BOUNDS around the
 * catalogue reference point:
 * - `radiusLy.min`: positions closer than this are inside under any
 *   plausible orientation/shape of the reviewed size (e.g. the minor
 *   semi-axis of an elongated cloud);
 * - `radiusLy.max`: positions farther than this are outside;
 * - between them membership is `uncertain`, with a smooth weight.
 * `nominal` is a representative radius for visibility estimates.
 *
 * ## Optics
 * V-band surface brightness (mag/arcsec^2) as {min: brightest-region
 * estimate, nominal: mean over the extent, max: faint-extent value}, or V-band
 * optical depth for absorption (dark) nebulae (min/nominal/max). Values marked `inferred` are
 * computed from catalogued integrated V magnitude and apparent dimensions
 * (mu = m + 2.5 log10(area in arcsec^2)); ranges are deliberately wide.
 *
 * Positions are Elite's catalogue positions. Where Elite's distance from Sol
 * differs from the literature distance (e.g. Crab 7,000 vs ~6,500 ly) the
 * literature PHYSICAL size is used, not the angular size, and the difference
 * is recorded as a caveat.
 */
import type { NebulaEntry, NebulaType } from './nebulaCatalogue.ts';

/** v2 (C3, 2026-11-20): Coalsack optical depth inferred from published extinction; Pleiades bright-region anchor. */
export const NEBULA_EXTENT_TABLE_VERSION = 2;

export type ExtentConfidence = 'sourced' | 'inferred' | 'illustrative' | 'unknown';
export type NebulaKind = 'emission' | 'reflection' | 'dark' | 'supernova-remnant' | 'planetary' | 'unclassified';
export interface ValueRange { readonly min: number; readonly nominal: number; readonly max: number }
export interface SourceRef { readonly label: string; readonly url: string }

export interface NebulaExtent {
  readonly radiusLy: ValueRange;
  readonly confidence: ExtentConfidence;
  /** True only for per-object entries that were researched and reviewed. */
  readonly reviewed: boolean;
  readonly basis: string;
  readonly sources: readonly SourceRef[];
}
export interface NebulaOptics {
  readonly kind: NebulaKind;
  /** Mean V surface brightness, mag/arcsec^2 (emission/reflection/SNR/PN). */
  readonly surfaceBrightness?: ValueRange;
  /** V optical depth through the cloud (dark nebulae). */
  readonly opticalDepth?: ValueRange;
  readonly confidence: ExtentConfidence;
  readonly basis: string;
  readonly sources?: readonly SourceRef[];
}
export interface NebulaProfile {
  /** Catalogue identity (exact Name) or a class-prior id. */
  readonly id: string;
  readonly extent: NebulaExtent;
  readonly optics: NebulaOptics;
  readonly caveats: readonly string[];
}

const range = (min: number, nominal: number, max: number): ValueRange => Object.freeze({ min, nominal, max });

const WIKI = (title: string): SourceRef => ({ label: `Wikipedia: ${title.replace(/_/g, ' ')}`, url: `https://en.wikipedia.org/wiki/${title}` });
const SEDS = (m: number): SourceRef => ({ label: `SEDS Messier M${m}`, url: `http://www.messier.seds.org/m/m${String(m).padStart(3, '0')}.html` });
const NASA_MESSIER = (m: number): SourceRef => ({ label: `NASA Hubble Messier catalog M${m}`,
  url: `https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-messier-catalog/messier-${m}/` });

/**
 * Per-object reviewed profiles, keyed by EXACT catalogue Name. Reviewed
 * 2026-11-19 for Phase C1 (research summary in
 * docs/development/m3-p9-nebula-foundation-review.md).
 */
export const REVIEWED_NEBULAE: Readonly<Record<string, NebulaProfile>> = Object.freeze({
  'Orion Nebula': {
    id: 'Orion Nebula',
    extent: { radiusLy: range(11.5, 12, 15), confidence: 'sourced', reviewed: true,
      basis: 'M42 is commonly given as ~24 ly across (range 23-30 ly) at 1,344 +/- 20 ly; Elite places it 1,300 ly from Sol.',
      sources: [WIKI('Orion_Nebula'), SEDS(42), NASA_MESSIER(42)] },
    optics: { kind: 'emission', surfaceBrightness: range(17, 21.6, 22.6), confidence: 'inferred',
      basis: 'Integrated V ~4.0 over ~65 x 60 arcmin gives a mean of ~21.6 mag/arcsec^2; the Trapezium region is ~17 (bright-region estimate, illustrative).' },
    caveats: ['Earth-facing extent only; depth and back side unobserved.']
  },
  'Lagoon Nebula': {
    id: 'Lagoon Nebula',
    extent: { radiusLy: range(25, 37, 55), confidence: 'sourced', reviewed: true,
      basis: '~110 x 50 ly (90 x 40 arcmin at ~4,100-5,200 ly); orientation unknown, so inside only within the 25 ly minor semi-axis.',
      sources: [WIKI('Lagoon_Nebula'), SEDS(8), NASA_MESSIER(8)] },
    optics: { kind: 'emission', surfaceBrightness: range(20, 23.5, 24.5), confidence: 'inferred',
      basis: 'Integrated V ~6.0 over 90 x 40 arcmin gives ~23.5 mag/arcsec^2 mean; the Hourglass core region is ~20 (bright-region estimate, illustrative).' },
    caveats: ['Distance estimates span 4,000-6,000 ly; Elite places it 4,500 ly from Sol.']
  },
  'Crab Nebula': {
    id: 'Crab Nebula',
    extent: { radiusLy: range(3, 4.5, 5.5), confidence: 'sourced', reviewed: true,
      basis: 'Supernova remnant ~11 ly across (420 x 290 arcsec at ~6,500 ly); some NASA text gives 6 ly wide, so the inner bound is 3 ly.',
      sources: [WIKI('Crab_Nebula'), NASA_MESSIER(1)] },
    optics: { kind: 'supernova-remnant', surfaceBrightness: range(19.5, 20.9, 22), confidence: 'inferred',
      basis: 'Integrated V ~8.4 over 7 x 5 arcmin gives ~20.9 mag/arcsec^2.' },
    caveats: ['Elite places it 7,000 ly from Sol vs ~6,500 ly in the literature.']
  },
  'Ring Nebula': {
    id: 'Ring Nebula',
    extent: { radiusLy: range(0.3, 0.5, 1.3), confidence: 'sourced', reviewed: true,
      basis: 'Planetary nebula about 0.6-1 ly across (main ring); the faint halo extends farther, hence the 1.3 ly outer bound.',
      sources: [WIKI('Ring_Nebula'), NASA_MESSIER(57)] },
    optics: { kind: 'planetary', surfaceBrightness: range(17, 18, 19.5), confidence: 'inferred',
      basis: 'Integrated V ~8.8 over ~1.4 x 1.0 arcmin gives ~17.8 mag/arcsec^2.' },
    caveats: ['Elite places it 2,291 ly from Sol vs ~2,000-2,570 ly in the literature.']
  },
  'Helix Nebula': {
    id: 'Helix Nebula',
    extent: { radiusLy: range(1.25, 1.45, 2.7), confidence: 'sourced', reviewed: true,
      basis: 'Main ring ~2.5-2.9 ly across at ~650 ly; the faint outer ring reaches ~5.3 ly across.',
      sources: [WIKI('Helix_Nebula'), { label: 'NASA/JPL PIA18164 (Helix Nebula)', url: 'https://www.jpl.nasa.gov/images/pia18164-iridescent-glory-of-nearby-helix-nebula/' }] },
    optics: { kind: 'planetary', surfaceBrightness: range(21, 22.7, 23.7), confidence: 'inferred',
      basis: 'Integrated V ~7.6 over ~25 x 16 arcmin gives ~22.7 mag/arcsec^2.' },
    caveats: ['Elite places it 700 ly from Sol vs ~650 ly in the literature.']
  },
  'Pleiades': {
    id: 'Pleiades',
    extent: { radiusLy: range(2, 4, 7.7), confidence: 'inferred', reviewed: true,
      basis: 'Reflection nebulosity around the bright members: the Merope Nebula alone is ~30 arcmin (~4 ly); nebulosity across the bright members spans ~1-2 deg (7.7-15 ly at ~444 ly). The catalogue point is Maia.',
      sources: [NASA_MESSIER(45), { label: 'NGC/IC Project: NGC 1435', url: 'https://ngcicproject.observers.org/NGC/NGC_14xx/NGC_1435.htm' }] },
    optics: { kind: 'reflection', surfaceBrightness: range(18.5, 22.5, 24), confidence: 'illustrative',
      basis: 'Bright-region anchor only: NASA/HST gives ~18.5 V mag/arcsec^2 for a small field near Merope (IC 349). The mean and faint-extent values remain a class prior for reflection nebulosity; no integrated magnitude of the nebulosity alone was found.' },
    caveats: ['The dust is a cloud the cluster is passing through; its depth along the line of sight is unknown.']
  },
  'Coalsack': {
    id: 'Coalsack',
    extent: { radiusLy: range(10, 17.5, 50), confidence: 'sourced', reviewed: true,
      basis: '~7 x 5 deg at ~600 ly; published physical sizes range 20-100 ly across.',
      sources: [WIKI('Coalsack_Nebula'), { label: 'NASA Hubble Caldwell 99', url: 'https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-caldwell-catalog/caldwell-99/' }] },
    optics: { kind: 'dark', opticalDepth: range(0.92, 1.84, 4.6), confidence: 'inferred',
      basis: 'Absorption-only dark cloud. Published visual extinction across most of the cloud is low, A_V ~1-3 mag (near-IR maps; denser knots reach 6-10+ mag and Globule 2 ~20 mag), and star counts give a cloud average up to A_V ~5. V optical depth tau = A_V / 1.0857 over A_V 1 / 2 / 5 mag (min / nominal / max). Inferred from those published ranges, not fitted.',
      sources: [{ label: 'Lada et al. 2004, dusty ring in Coalsack Globule 2 (arXiv:astro-ph/0404054)', url: 'https://arxiv.org/abs/astro-ph/0404054' },
        { label: 'Beuther et al. 2011, The Coalsack near and far (arXiv:1107.2298)', url: 'https://arxiv.org/abs/1107.2298' },
        { label: 'Coalsack extinction law, Gaia/2MASS/WISE (arXiv:2502.08956)', url: 'https://arxiv.org/abs/2502.08956' }] },
    caveats: ['Possibly two overlapping clouds at ~610 and ~790 ly.', 'Optical depth is a cloud-wide range; dense globules are far more opaque than the range.']
  }
} satisfies Record<string, NebulaProfile>);

/**
 * Class priors for entries without a reviewed profile. ILLUSTRATIVE
 * COMPUTATIONAL PRIORS, not measurements: they bound plausible sizes so that
 * work can be culled and outcomes PREDICTED (`predicted-outside`,
 * `predicted-below-resolution`). They never establish inside, outside or
 * below-resolution.
 */
export const CLASS_PRIORS: Readonly<Record<NebulaType, NebulaProfile>> = Object.freeze({
  planetary: {
    id: 'prior:planetary',
    extent: { radiusLy: range(0.3, 1, 3), confidence: 'illustrative', reviewed: false,
      basis: 'EDAstro `planetary` entries are Elite-generated planetary nebulae with no recorded size; real planetary nebulae are ~0.2-1 pc (0.6-3 ly) across, old ones up to a few ly. Prior radius 0.3-3 ly.',
      sources: [WIKI('Planetary_nebula')] },
    optics: { kind: 'planetary', surfaceBrightness: range(17, 20, 23.5), confidence: 'illustrative',
      basis: 'Spans compact bright (Ring, ~18) to large faint (Helix, ~22.7) planetary nebulae.' },
    caveats: ['Illustrative prior for Elite-generated objects; in-game appearance and size are not recorded.']
  },
  procgen: {
    id: 'prior:procgen',
    extent: { radiusLy: range(5, 50, 250), confidence: 'illustrative', reviewed: false,
      basis: 'Elite-generated named nebulae have no recorded size; prior radius 5-250 ly bounds compact clouds to the largest Galactic H II complexes.',
      sources: [] },
    optics: { kind: 'unclassified', surfaceBrightness: range(20, 22.5, 25), confidence: 'illustrative',
      basis: 'Emission-like prior; actual in-game brightness is not recorded.' },
    caveats: ['Illustrative prior; the catalogue reference System need not lie at the cloud centre.']
  },
  real: {
    id: 'prior:real',
    extent: { radiusLy: range(0.3, 20, 250), confidence: 'illustrative', reviewed: false,
      basis: 'Unreviewed real object: anything from a compact planetary nebula (~0.3 ly) to a giant H II complex or loop (~250 ly radius).',
      sources: [] },
    optics: { kind: 'unclassified', surfaceBrightness: range(17, 22, 25.5), confidence: 'illustrative',
      basis: 'Unclassified prior spanning planetary nebulae to faint supernova remnants.' },
    caveats: ['Not yet reviewed; morphology and type unknown to Orbitographer.']
  }
} satisfies Record<NebulaType, NebulaProfile>);

/** Largest outer bound of any prior or reviewed extent: the membership cull radius (a computational bound, not a measurement). */
export const MAX_PRIOR_RADIUS_LY = Math.max(
  ...Object.values(CLASS_PRIORS).map(p => p.extent.radiusLy.max),
  ...Object.values(REVIEWED_NEBULAE).map(p => p.extent.radiusLy.max)
);

/** A per-object researched extent (measured or inferred) that can establish inside/outside. */
export function isReviewedExtent(profile: NebulaProfile): boolean {
  return profile.extent.reviewed && (profile.extent.confidence === 'sourced' || profile.extent.confidence === 'inferred');
}

export function profileFor(entry: NebulaEntry, reviewed: Readonly<Record<string, NebulaProfile>> = REVIEWED_NEBULAE): NebulaProfile {
  return reviewed[entry.name] ?? CLASS_PRIORS[entry.type];
}
