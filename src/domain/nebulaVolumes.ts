/**
 * M3 Priority 9 Phase C3: catalogued nebula VOLUMES, seen from wherever the
 * selected system is. Pure CPU reference; no Three.js.
 *
 * One bounded 3D emission/dust field per catalogued nebula, in light-years
 * around its EDAstro catalogue position, is ray-marched at sky-bake time from
 * the observer's journal StarPos. Exterior views, boundary crossings and
 * interior skies therefore all come from the SAME field marched from the
 * actual position: apparent size follows distance geometrically, surface
 * brightness does not dim with distance (emissivity integrated along a ray in
 * physical units is distance-independent for a resolved source) and the
 * transition across a boundary is continuous by construction. Nearby systems
 * see the same object from consistent, slightly different angles.
 *
 * `src/rendering/nebulaVolumeLayer.ts` holds the GLSL that MUST mirror this
 * file (field, march, enhanced mapping, composite). Change both together and
 * bump NEBULA_VOLUME_RECIPE_VERSION.
 *
 * ## What is and is not data
 * - Identity and position: EDAstro catalogue (credit EDAstro, CMDR Orvidius
 *   and CMDR Marx) + validated journal StarPos (C1).
 * - Extent bounds and optics for the 7 reviewed objects: cited research in
 *   nebulaExtents.ts. The field's support always lies inside the reviewed
 *   OUTER bound and is solid well inside the INNER bound, so what is drawn can
 *   never contradict an established inside/outside membership.
 * - Brightness: the mean projected surface brightness SEEN FROM SOL (where the
 *   published values were measured) equals the profile's mean surface
 *   brightness (or mean optical depth for dark clouds).
 * - Shape, sub-structure, orientation in 3D and colour: ILLUSTRATIVE ART,
 *   informed by published structure (e.g. Orion's ionised blister on the
 *   near face of OMC-1) and by in-game appearance, never copied or traced.
 *   Orientation conventions are labelled (`toward-sol`, `seeded`).
 * - Elite-generated `procgen` and `planetary` objects (and reviewed objects
 *   whose optics are illustrative) can only be ILLUSTRATIVE PREVIEWS: their
 *   size and appearance are not recorded anywhere.
 *
 * ## Evidence (never promoted)
 * - `established`: reviewed `inside` membership (interior) or reviewed
 *   `visible` (exterior). Only these are authoritative.
 * - `boundary`: a reviewed extent's uncertain band; drawn from the same field
 *   (partly enveloping) and disclosed as uncertain.
 * - `preview`: `predicted-visible` or `unknown` (insufficient data) objects
 *   drawn from illustrative art sizes. Optional (View Settings), labelled,
 *   never counted as visible.
 * Obscured and below-resolution objects (established or predicted) are never
 * drawn, whatever the setting.
 */
import { SKY_MODEL, SKY_QUALITY, eliteToDisplay, fbm, valueNoise, type SkyQuality, type Vec3 } from './galacticSky.ts';
import type { EliteGalacticVector } from './galacticCoordinates.ts';
import { luminanceForSurfaceBrightness, sightLine, skyResolutionRad, type NebulaEnvironment, type NebulaRef, type Visibility } from './nebulaEnvironment.ts';
import { REVIEWED_NEBULAE, type SourceRef } from './nebulaExtents.ts';
import { ENHANCED_VISIBILITY, planetaryInteriorRecipe, type NebulaVisibility } from './planetaryNebulaInterior.ts';
import { fnv1a32, mulberry32 } from './seededRandom.ts';

/** Appearance version: part of every cache key and the disclosure. */
export const NEBULA_VOLUME_RECIPE_VERSION = 2;
export type VolumeFamily = 'emission' | 'reflection' | 'dark' | 'cloud' | 'planetary';
const FAMILY_INDEX: Record<VolumeFamily, number> = { emission: 0, reflection: 1, dark: 2, cloud: 3, planetary: 4 };
export const volumeFamilyIndex = (f: VolumeFamily) => FAMILY_INDEX[f];
export type VolumeEvidence = 'established' | 'boundary' | 'preview';
export type NebulaPreviewMode = 'illustrative' | 'established';

/** Bounded work per bake. */
export const VOLUME_LIMITS = Object.freeze({ total: 8, previews: 4 });
/** Ray-march steps per quality (one shader program; steps is a uniform). */
export const VOLUME_MARCH = Object.freeze({ steps: { basic: 32, enhanced: 48 } as Record<SkyQuality, number> });
/** Accumulation cube per quality: the sky cube's own resolution. */
export const VOLUME_CUBE_SIZE: Readonly<Record<SkyQuality, number>> = Object.freeze({ basic: SKY_QUALITY.basic.cubeSize, enhanced: SKY_QUALITY.enhanced.cubeSize });
/** Edge noise amplitude: q*(1 +/- EDGE/2), so the support ends at q = 1/(1 - EDGE/2). */
export const VOLUME_EDGE_NOISE = 0.36;
/** Normalised radius beyond which the field is exactly zero (edge noise e: q < 1 / (1 - e/2)). */
export const supportQ = (shape: Pick<VolumeShape, 'edgeNoise'>) => 1 / (1 - shape.edgeNoise / 2);
/**
 * Radius (ly) within which the envelope is non-zero under ANY noise value
 * (q < 1 / (1 + e/2) along the shortest semi-axis). For reviewed objects this
 * must cover the reviewed INNER bound, and the support must stay within the
 * OUTER bound, so the drawn field never contradicts an established membership.
 */
export function guaranteedInsideRadius(rec: Pick<NebulaVolumeRecipe, 'family' | 'shape'>): number {
  if (rec.family === 'planetary') return rec.shape.planetary.radius * PLANETARY_SUPPORT * 0.8;
  return Math.min(...rec.shape.semiAxes) / (1 + rec.shape.edgeNoise / 2);
}
/** Planetary family: field is zero beyond this many art radii. */
export const PLANETARY_SUPPORT = 2.0;
/** Emission is stored in units of the 22 mag/arcsec^2 luminance (keeps half-float values small). */
export const VOLUME_LUMINANCE_UNIT_MAG = 22;
/** Disc rays used to normalise brightness (orthographic, from the canonical viewpoint). */
export const NORMALISATION_RAYS = 192;

type Rgb = readonly [number, number, number];
export interface VolumePalette { readonly id: string; readonly primary: Rgb; readonly secondary: Rgb; readonly core: Rgb }

/** Shape and component parameters (units: light-years unless noted). */
export interface VolumeShape {
  /** Outer ellipsoid semi-axes along (u, v, w). */
  readonly semiAxes: readonly [number, number, number];
  /** Fraction of the normalised radius that is solid (full envelope). */
  readonly inner: number;
  /** Edge noise amplitude (see supportQ / guaranteedInsideRadius). */
  readonly edgeNoise: number;
  /** Noise frequency per light-year. */
  readonly noiseScale: number;
  readonly cloudGain: number; readonly filamentGain: number;
  /**
   * Large-scale structure mask thresholds on a low-frequency fbm: emission
   * (and dark-cloud dust) concentrates into a few big sheets and clumps with
   * real voids between them. Without it, long rays through a volume average
   * the small-scale noise into a uniform fog (worst from inside).
   */
  readonly maskLo: number; readonly maskHi: number;
  readonly coreGain: number; readonly coreRadius: number;
  /** Bright compact region offset in (u, v, w). */
  readonly coreOffset: readonly [number, number, number];
  /** Ionised blister: front gain, depth behind the core, curvature (1/ly), layer width, molecular dust behind it (tau/ly). */
  readonly bowlGain: number; readonly bowlDepth: number; readonly bowlCurv: number; readonly bowlWidth: number; readonly molDust: number;
  /** Bright-region waist (v2): emission dimmed by `depth` (0..1) within `halfWidth` ly of the core's v plane (two lobes). */
  readonly coreWaist: readonly [number, number];
  /** Fine clumping of the bright region and ionisation front (v2): noise frequency multiplier (0 = off). */
  readonly coreDetail: number;
  /** Ionised cavity (v2): local (u, v, w) centre ly and radius ly; diffuse cloud/filament light fades to zero inside 0.55 radius. */
  readonly cavity: readonly [number, number, number, number];
  /** Extra compact emission knots (v2), primary colour: local (u, v, w) offset ly, radius ly, gain. */
  readonly knots: readonly (readonly [number, number, number, number, number])[];
  /** Ridged dust lanes (tau/ly) and their frequency multiplier. */
  readonly laneGain: number; readonly laneScale: number;
  /**
   * Dark lane RIBBON (v2): long along v, Gaussian half-thickness `slabWidth` (ly) along u and
   * `slabDepth` along w, centred at local `slabOffset`, bowed along u by slabBend * dv^2 / semi_v.
   */
  readonly slabGain: number; readonly slabWidth: number; readonly slabDepth: number;
  readonly slabOffset: readonly [number, number, number]; readonly slabBend: number;
  /** Compact dark globules (v2): local (u, v, w) centre ly, Gaussian radius ly; peak dust tau/ly. */
  readonly globules: readonly (readonly [number, number, number, number])[]; readonly globuleGain: number;
  /** Dust per unit density (reflection/dark/cloud), striation stretch along w, illumination radius. */
  readonly dustGain: number; readonly streak: number; readonly illumRadius: number;
  /** Cloud family: up to 4 blobs (centre in normalised (u,v,w), radius in normalised units). */
  readonly blobs: readonly (readonly [number, number, number, number])[];
  /** Planetary family (units of artRadius): shape 0 shell, 1 bipolar. */
  readonly planetary: {
    readonly radius: number; readonly shape: 0 | 1; readonly shellRadius: number; readonly shellWidth: number;
    readonly ellipticity: number; readonly innerRatio: number; readonly innerGain: number; readonly haloGain: number;
    readonly lobeLength: number; readonly lobeWidth: number;
  };
}

export interface NebulaVolumeRecipe {
  readonly version: number;
  readonly id: string; readonly name: string; readonly system: string; readonly type: NebulaRef['type'];
  readonly seed: number;
  readonly family: VolumeFamily;
  readonly palette: VolumePalette;
  /** Catalogue position (Elite frame, ly). */
  readonly center: EliteGalacticVector;
  /** Orthonormal display-frame basis; w is the primary axis. */
  readonly u: Vec3; readonly v: Vec3; readonly w: Vec3;
  readonly orientation: 'toward-sol' | 'seeded';
  readonly shape: VolumeShape;
  /** Bounding sphere (ly): the field is exactly zero beyond it. */
  readonly boundRadius: number;
  /** Representative radius for visibility/LOD and the on-sky normalisation disc. */
  readonly nominalRadius: number;
  /** Mean projected surface brightness (mag/arcsec^2) or mean optical depth (dark) it is normalised to. */
  readonly target: { readonly kind: 'surface-brightness'; readonly mag: number } | { readonly kind: 'optical-depth'; readonly tau: number };
  readonly noiseOffset: Vec3;
  /** Chroma retained for the nebula's own light. */
  readonly saturation: number;
  /** What the art is based on (curated objects) and whether it is a curated profile. */
  readonly curated: boolean;
  readonly basis: string;
  readonly references: readonly SourceRef[];
}

// ---------------------------------------------------------------------------
// Vector helpers and deterministic seeding
// ---------------------------------------------------------------------------
const sq = (x: number) => x * x;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const sstep = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
const norm = (a: Vec3): Vec3 => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; };
const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const mul = (a: Vec3, k: number): Vec3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });

export function volumeSeed(name: string, system: string): number {
  const text = `${name}\u0000${system}\u0000nv-v1`;
  return fnv1a32(text);
}
const rng = mulberry32;
const between = (r: () => number, a: number, b: number) => a + (b - a) * r();

/** Basis with w toward Sol (display frame) and u in the Galactic plane, perpendicular to the line of sight. */
function towardSolBasis(center: EliteGalacticVector): { u: Vec3; v: Vec3; w: Vec3 } {
  const w = norm(eliteToDisplay({ x: -center.x, y: -center.y, z: -center.z }));
  const north = { x: 0, y: 1, z: 0 };
  const u = norm(Math.abs(dot(w, north)) > 0.98 ? cross({ x: 1, y: 0, z: 0 }, w) : cross(north, w));
  return { u, v: cross(w, u), w };
}
function seededBasis(r: () => number): { u: Vec3; v: Vec3; w: Vec3 } {
  const zr = 2 * r() - 1, phi = 2 * Math.PI * r();
  const w = norm({ x: Math.sqrt(1 - zr * zr) * Math.cos(phi), y: zr, z: Math.sqrt(1 - zr * zr) * Math.sin(phi) });
  const helper = Math.abs(w.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const twist = 2 * Math.PI * r();
  const a = norm(cross(w, helper)), b = cross(w, a);
  const u = add(mul(a, Math.cos(twist)), mul(b, Math.sin(twist)));
  return { u, v: cross(w, u), w };
}

// ---------------------------------------------------------------------------
// Curated art profiles (exact catalogue Name) and seeded fallbacks
// ---------------------------------------------------------------------------
const NO_PLANETARY: VolumeShape['planetary'] = { radius: 1, shape: 0, shellRadius: 0.7, shellWidth: 0.08, ellipticity: 0, innerRatio: 0.5, innerGain: 0.3, haloGain: 0.04, lobeLength: 1.4, lobeWidth: 0.55 };
const BASE_SHAPE: Omit<VolumeShape, 'semiAxes' | 'inner' | 'noiseScale'> = {
  edgeNoise: VOLUME_EDGE_NOISE,
  cloudGain: 1, filamentGain: 0, maskLo: -1, maskHi: 0, coreGain: 0, coreRadius: 1, coreOffset: [0, 0, 0],
  bowlGain: 0, bowlDepth: 1, bowlCurv: 0.1, bowlWidth: 0.4, molDust: 0,
  coreWaist: [0, 1], coreDetail: 0, cavity: [0, 0, 0, 0], knots: [], laneGain: 0, laneScale: 1,
  slabGain: 0, slabWidth: 1, slabDepth: 1, slabOffset: [0, 0, 0], slabBend: 0, globules: [], globuleGain: 0,
  dustGain: 0, streak: 1, illumRadius: 1, blobs: [], planetary: NO_PLANETARY
};
const WIKI_ELITE = (page: string): SourceRef => ({ label: `Elite Dangerous Wiki: ${page.replace(/_/g, ' ')} (in-game appearance; visual calibration only, no pixels used)`,
  url: `https://elite-dangerous.fandom.com/wiki/${page}` });

interface CuratedProfile {
  readonly family: VolumeFamily; readonly palette: VolumePalette; readonly orientation: 'toward-sol' | 'seeded';
  readonly shape: VolumeShape; readonly saturation: number;
  /** Preview-only objects: illustrative nominal radius and surface brightness (no reviewed profile). */
  readonly art?: { readonly nominalRadius: number; readonly mag: number };
  readonly basis: string; readonly references: readonly SourceRef[];
}

/**
 * Curated, research-informed ART for the initial reference set and the other
 * reviewed objects. Sizes respect the reviewed bounds (support = largest
 * semi-axis x supportQ <= outer bound; guaranteedInsideRadius >= inner bound); everything else is art.
 */
export const CURATED_VOLUMES: Readonly<Record<string, CuratedProfile>> = Object.freeze({
  'Orion Nebula': {
    family: 'emission', orientation: 'toward-sol', saturation: 0.9,
    palette: { id: 'orion', primary: [1.0, 0.2, 0.24], secondary: [0.86, 0.16, 0.36], core: [0.5, 0.88, 0.8] },
    shape: { ...BASE_SHAPE, semiAxes: [13.2, 13.2, 13.2], inner: 0.55, edgeNoise: 0.24, noiseScale: 0.16,
      cloudGain: 1.0, filamentGain: 1.0, maskLo: 0.45, maskHi: 0.63, coreGain: 6, coreRadius: 1.6, coreOffset: [0, 0, 2.6],
      bowlGain: 1.6, bowlDepth: 1.0, bowlCurv: 0.11, bowlWidth: 1.2, molDust: 1.2,
      laneGain: 0.18, laneScale: 1.1 },
    basis: 'Thin, concave ionised blister on the near (Sol-facing) face of the OMC-1 molecular cloud, bright compact core near the Trapezium, dense molecular dust behind the front, foreground dark lanes (Dark Bay). Elite shows a broad red emission arc around a dark core and red smudges from within. Shape, colour and orientation are illustrative.',
    references: [{ label: 'Wen & O\'Dell blister model; Huygens region structure (arXiv:1610.06595)', url: 'https://arxiv.org/abs/1610.06595' },
      { label: 'O\'Dell et al., Tearing the Veil (arXiv:1211.0470)', url: 'https://arxiv.org/abs/1211.0470' },
      { label: 'NASA Hubble Messier 42', url: 'https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-messier-catalog/messier-42/' },
      WIKI_ELITE('Orion_Nebula')]
  },
  'Lagoon Nebula': {
    family: 'emission', orientation: 'toward-sol', saturation: 0.85,
    palette: { id: 'lagoon', primary: [1.0, 0.3, 0.3], secondary: [0.72, 0.62, 0.24], core: [1.0, 0.46, 0.44] },
    shape: { ...BASE_SHAPE, semiAxes: [45, 30, 30], inner: 0.5, noiseScale: 0.07,
      cloudGain: 0.3, filamentGain: 0.5, maskLo: 0.36, maskHi: 0.58,
      // v2 Lagoon structures (illustrative geometry; u = long axis, +u taken as the eastern side by convention; w toward Sol):
      // Hourglass core + waist, cavity, ionisation front, eastern/eastern-rim/western knots, lane ribbon, globules.
      coreGain: 150, coreRadius: 3.0, coreOffset: [-2, 1, -4.5], coreWaist: [0.95, 0.9], coreDetail: 6, cavity: [0, 0, 5, 12],
      bowlGain: 6.0, bowlDepth: 5, bowlCurv: 0.05, bowlWidth: 2.4, molDust: 0.02,
      knots: [[15, -2, 0, 9, 6.0], [24, 5, -1, 7, 4.0], [-15, 3, -2, 8, 0.35]],
      laneGain: 0.03, laneScale: 1.0, slabGain: 0.4, slabWidth: 2.2, slabDepth: 3.5, slabOffset: [8, 0, 6], slabBend: 0.25,
      globules: [[-4, -5, 1, 1.8], [11, 6, 5, 2.0], [4, -9, -1, 1.6]], globuleGain: 0.7 },
    basis: 'Elongated (~110 x 50 ly) emission nebula. Recipe v2 redistributes (never raises) the calibrated light around Herschel 36 (the catalogue point): '
      + 'a compact bright two-lobed Hourglass region with a dimmed waist, an ionised cavity around the star that opens toward Sol (blister on the near face of '
      + 'molecular gas lying behind), a patchy ionisation front and faint molecular dust behind it, the eastern glowing section (NGC 6530) beyond the winding '
      + 'dark lane that splits the nebula in two, a dimmer western section and a few dark globules. Researched: overall size, mean surface brightness, that '
      + 'the Hourglass is a compact, denser ionised window powered by Herschel 36, that molecular gas lies behind the cluster, and that the lane divides two '
      + 'glowing sections. ILLUSTRATIVE: every 3D position, size and depth (the drawn Hourglass is several ly across, far larger than the ~0.5 ly funnels, so the '
      + 'bake can resolve it), the local brightness split (capped at the table ~20 mag/arcsec^2 bright-region estimate), colours, and the long axis in the '
      + 'Galactic plane perpendicular to the line of sight from Sol (a labelled convention). Elite shows an orange-red core with olive wisps and a dark lane.',
    references: [{ label: 'NASA Hubble Messier 8 (Hourglass funnels ~0.5 ly, Herschel 36)', url: 'https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-messier-catalog/messier-8/' },
      { label: 'ESO: Lagoon Nebula (VST)', url: 'https://www.eso.org/public/news/eso1403/' },
      { label: 'ESO: Lagoon Nebula (WFI; dark lane dividing two glowing sections, globules, NGC 6530 slightly in front)', url: 'https://www.eso.org/public/news/eso0936/' },
      { label: 'Tothill et al. 2008, The Lagoon Nebula and its Vicinity (arXiv:0809.3380)', url: 'https://arxiv.org/abs/0809.3380' },
      { label: 'Arias et al. 2006, The infrared Hourglass cluster in M8 (arXiv:astro-ph/0506552)', url: 'https://arxiv.org/abs/astro-ph/0506552' },
      WIKI_ELITE('Lagoon_Nebula')]
  },
  'Coalsack': {
    family: 'dark', orientation: 'toward-sol', saturation: 0,
    palette: { id: 'dark', primary: [0, 0, 0], secondary: [0, 0, 0], core: [0, 0, 0] },
    shape: { ...BASE_SHAPE, semiAxes: [30, 22, 22], inner: 0.5, noiseScale: 0.07, cloudGain: 0, dustGain: 1, maskLo: 0.45, maskHi: 0.62 },
    basis: 'Absorption-only dark cloud (~7 x 5 deg from Sol) with clumpy interior and irregular edge. No emission is added; it is seen only by what it removes from the Milky Way behind it. Elite shows a dark cloud with a faint reddish rim.',
    references: [{ label: 'NASA Hubble Caldwell 99', url: 'https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-caldwell-catalog/caldwell-99/' },
      { label: 'ESO: Coalsack (WFI)', url: 'https://www.eso.org/public/news/eso1507/' }, WIKI_ELITE('Coalsack_Nebula')]
  },
  'Pleiades': {
    family: 'reflection', orientation: 'toward-sol', saturation: 0.9,
    palette: { id: 'reflection-blue', primary: [0.3, 0.48, 1.0], secondary: [0.62, 0.78, 1.0], core: [0.75, 0.85, 1.0] },
    shape: { ...BASE_SHAPE, semiAxes: [6, 4.5, 4.5], inner: 0.3, noiseScale: 0.55,
      cloudGain: 1.0, filamentGain: 0.6, maskLo: 0.38, maskHi: 0.6, dustGain: 0.3, streak: 3.0, illumRadius: 2.5 },
    basis: 'Reflection nebulosity: dust the cluster is passing through, scattering blue starlight, with parallel striations and darker knots. Elite shows deep-blue clouds with dark knots. Striation direction is illustrative.',
    references: [{ label: 'NASA Hubble: Ghostly reflections in the Pleiades (IC 349)', url: 'https://science.nasa.gov/asset/hubble/ghostly-reflections-in-the-pleiades/' },
      { label: 'Gibson & Nordsieck 2003, Pleiades reflection nebula II', url: 'https://ui.adsabs.harvard.edu/abs/2003ApJ...589..362G' }, WIKI_ELITE('Pleiades_Nebula')]
  },
  'Crab Nebula': {
    family: 'emission', orientation: 'toward-sol', saturation: 0.85,
    palette: { id: 'snr', primary: [1.0, 0.36, 0.2], secondary: [0.95, 0.5, 0.28], core: [0.55, 0.66, 1.0] },
    shape: { ...BASE_SHAPE, semiAxes: [4.4, 3.6, 3.6], inner: 0.4, noiseScale: 1.4,
      cloudGain: 0.25, filamentGain: 2.5, coreGain: 1.4, coreRadius: 3.0 },
    basis: 'Supernova remnant: a cage of red-orange filaments around a diffuse blue-white synchrotron glow. Illustrative.',
    references: [{ label: 'NASA Hubble Messier 1', url: 'https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-messier-catalog/messier-1/' }]
  },
  'Ring Nebula': {
    family: 'planetary', orientation: 'toward-sol', saturation: 0.95,
    palette: { id: 'ring', primary: [1.0, 0.22, 0.2], secondary: [0.6, 0.3, 0.45], core: [0.25, 0.85, 0.8] },
    shape: { ...BASE_SHAPE, semiAxes: [1, 1, 1], inner: 0, noiseScale: 3,
      planetary: { radius: 0.5, shape: 0, shellRadius: 0.72, shellWidth: 0.1, ellipticity: 0.35, innerRatio: 0.55, innerGain: 0.5, haloGain: 0.05, lobeLength: 1.4, lobeWidth: 0.55 } },
    basis: 'Barrel-shaped planetary nebula seen nearly end-on from Sol: red [N II] rim around a teal [O III] interior, faint halo. Illustrative.',
    references: [{ label: 'NASA Hubble Messier 57', url: 'https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-messier-catalog/messier-57/' }]
  },
  'Helix Nebula': {
    family: 'planetary', orientation: 'toward-sol', saturation: 0.95,
    palette: { id: 'helix', primary: [1.0, 0.25, 0.22], secondary: [0.66, 0.36, 0.42], core: [0.35, 0.75, 0.95] },
    shape: { ...BASE_SHAPE, semiAxes: [1, 1, 1], inner: 0, noiseScale: 2,
      planetary: { radius: 1.3, shape: 0, shellRadius: 0.72, shellWidth: 0.12, ellipticity: 0.15, innerRatio: 0.5, innerGain: 0.4, haloGain: 0.06, lobeLength: 1.4, lobeWidth: 0.55 } },
    basis: 'Large, nearly face-on planetary nebula: red outer ring around a blue-green interior, faint outer halo. Illustrative.',
    references: [{ label: 'NASA/JPL PIA18164 (Helix Nebula)', url: 'https://www.jpl.nasa.gov/images/pia18164-iridescent-glory-of-nearby-helix-nebula/' }]
  },
  'Dr. Kay\'s Soul': {
    family: 'cloud', orientation: 'seeded', saturation: 0.8,
    palette: { id: 'kay', primary: [0.78, 0.2, 0.24], secondary: [0.6, 0.57, 0.66], core: [0.95, 0.42, 0.42] },
    shape: { ...BASE_SHAPE, semiAxes: [45, 32, 28], inner: 0.3, noiseScale: 0.06,
      cloudGain: 1.0, filamentGain: 0.8, maskLo: 0.56, maskHi: 0.7, coreGain: 0.8, coreRadius: 12, coreOffset: [16, 6, 0], dustGain: 0.025,
      blobs: [[-0.4, 0.1, 0, 0.55], [0.35, 0.15, 0.1, 0.6], [0.05, -0.25, -0.1, 0.5], [0.5, -0.3, 0.2, 0.35]] },
    art: { nominalRadius: 40, mag: 20.5 },
    basis: 'Elite-generated (procgen) nebula added by Stellar Forge developer Kay Ross. Its size, shape and brightness are not recorded: an ILLUSTRATIVE irregular maroon cloud with grey wisps, after the galaxy-map appearance.',
    references: [WIKI_ELITE('Dr._Kay%27s_Soul')]
  }
} satisfies Record<string, CuratedProfile>);

/** Elite-like palettes for seeded procgen previews (artistic). */
const CLOUD_PALETTES: readonly VolumePalette[] = Object.freeze([
  { id: 'maroon-grey', primary: [0.78, 0.2, 0.24], secondary: [0.6, 0.57, 0.66], core: [0.95, 0.42, 0.42] },
  { id: 'teal-blue', primary: [0.22, 0.62, 0.8], secondary: [0.5, 0.7, 0.9], core: [0.6, 0.9, 0.95] },
  { id: 'amber-olive', primary: [0.95, 0.5, 0.24], secondary: [0.66, 0.62, 0.3], core: [1.0, 0.7, 0.45] },
  { id: 'violet-rose', primary: [0.62, 0.3, 0.8], secondary: [0.85, 0.42, 0.6], core: [0.9, 0.6, 0.95] }
]);

function makeRecipe(ref: Pick<NebulaRef, 'name' | 'system' | 'type' | 'position'>, profile: CuratedProfile, curated: boolean, seed: number,
  extent: { nominal: number }, target: NebulaVolumeRecipe['target']): NebulaVolumeRecipe {
  const r = rng(seed);
  const basis = profile.orientation === 'toward-sol' ? towardSolBasis(ref.position) : seededBasis(r);
  const s = profile.shape;
  const boundRadius = profile.family === 'planetary'
    ? s.planetary.radius * PLANETARY_SUPPORT
    : Math.max(...s.semiAxes) * supportQ(s);
  return {
    version: NEBULA_VOLUME_RECIPE_VERSION, id: ref.name, name: ref.name, system: ref.system, type: ref.type, seed,
    family: profile.family, palette: profile.palette, center: ref.position, ...basis, orientation: profile.orientation,
    shape: s, boundRadius, nominalRadius: extent.nominal, target,
    noiseOffset: { x: between(r, -300, 300), y: between(r, -300, 300), z: between(r, -300, 300) },
    saturation: profile.saturation, curated, basis: profile.basis, references: profile.references
  };
}

/**
 * The volume recipe for a catalogued nebula, or null when Orbitographer has
 * no defensible way to draw it (unreviewed `real` objects: their real shapes
 * are known, so a generic blob would misrepresent them; they need review).
 */
export function nebulaVolumeRecipe(ref: Pick<NebulaRef, 'name' | 'system' | 'type' | 'position'>): NebulaVolumeRecipe | null {
  const seed = volumeSeed(ref.name, ref.system);
  const curated = CURATED_VOLUMES[ref.name];
  const reviewed = REVIEWED_NEBULAE[ref.name];
  if (curated && reviewed) {
    const optics = reviewed.optics;
    const target: NebulaVolumeRecipe['target'] = optics.opticalDepth
      ? { kind: 'optical-depth', tau: optics.opticalDepth.nominal }
      : { kind: 'surface-brightness', mag: optics.surfaceBrightness?.nominal ?? 22 };
    return makeRecipe(ref, curated, true, seed, { nominal: reviewed.extent.radiusLy.nominal }, target);
  }
  if (curated?.art) return makeRecipe(ref, curated, true, seed, { nominal: curated.art.nominalRadius }, { kind: 'surface-brightness', mag: curated.art.mag });
  if (ref.type === 'procgen') {
    // Seeded illustrative cloud at the procgen class prior's nominal size (50 ly) and brightness (22.5).
    const r = rng(seed ^ 0x5bd1e995);
    const k = [between(r, 0.7, 1.0), between(r, 0.55, 0.85), between(r, 0.45, 0.75)] as const;
    const blobs = [0, 1, 2, 3].map(() => [between(r, -0.5, 0.5), between(r, -0.4, 0.4), between(r, -0.3, 0.3), between(r, 0.35, 0.6)] as const);
    const palette = CLOUD_PALETTES[Math.floor(r() * CLOUD_PALETTES.length) % CLOUD_PALETTES.length];
    const profile: CuratedProfile = {
      family: 'cloud', orientation: 'seeded', saturation: 0.8, palette,
      shape: { ...BASE_SHAPE, semiAxes: [50 * k[0], 50 * k[1], 50 * k[2]], inner: 0.3, noiseScale: 0.06,
        cloudGain: 1, filamentGain: between(r, 0.4, 1.0), maskLo: 0.4, maskHi: 0.6, coreGain: between(r, 0.2, 0.8), coreRadius: 12, coreOffset: [between(r, -15, 15), between(r, -8, 8), 0], dustGain: between(r, 0.01, 0.03), blobs },
      basis: 'Elite-generated (procgen) nebula with no recorded size or appearance: seeded illustrative cloud at the class prior\'s nominal size; brightness 21 mag/arcsec^2 (illustrative, inside the prior range).',
      references: []
    };
    return makeRecipe(ref, profile, false, seed, { nominal: 50 }, { kind: 'surface-brightness', mag: 21 });
  }
  if (ref.type === 'planetary') {
    // Exterior of the SAME seeded identity C2 uses for its interior: axis, palette, family, ellipticity.
    const pni = planetaryInteriorRecipe(ref);
    const shape: VolumeShape = { ...BASE_SHAPE, semiAxes: [1, 1, 1], inner: 0, noiseScale: 3,
      planetary: { radius: 1, shape: pni.family === 'bipolar' ? 1 : 0, shellRadius: pni.shellRadius, shellWidth: pni.shellWidth,
        ellipticity: pni.ellipticity, innerRatio: pni.innerRatio, innerGain: pni.innerGain, haloGain: pni.haloGain,
        lobeLength: pni.lobeLength, lobeWidth: pni.lobeWidth } };
    const recipe = makeRecipe(ref, {
      family: 'planetary', orientation: 'seeded', saturation: pni.saturation, shape,
      palette: { id: pni.palette.id, primary: pni.palette.outer, secondary: pni.palette.halo, core: pni.palette.inner },
      basis: 'Exterior of the seeded C2 planetary-nebula identity (same family, axis and palette). Size (1 ly art radius, the planetary prior\'s nominal) and brightness are illustrative.',
      references: []
    }, false, seed, { nominal: 1 }, { kind: 'surface-brightness', mag: pni.peakMag + 1 });
    return { ...recipe, u: pni.e1, v: pni.e2, w: pni.axis };
  }
  return null;
}

// ---------------------------------------------------------------------------
// The field (mirrored in GLSL). p: display-frame offset from the centre (ly).
// Returns emission per ly for primary/secondary/core colours and dust tau/ly.
// ---------------------------------------------------------------------------
export interface VolumeSample { readonly primary: number; readonly secondary: number; readonly core: number; readonly dust: number }
const ZERO: VolumeSample = { primary: 0, secondary: 0, core: 0, dust: 0 };

function planetaryField(rec: NebulaVolumeRecipe, p: Vec3): VolumeSample {
  const pl = rec.shape.planetary;
  const pu = mul(p, 1 / pl.radius);
  const r = len(pu);
  if (r >= PLANETARY_SUPPORT || r < 1e-6) return ZERO;
  const z = dot(pu, rec.w), mu = z / r, rho = Math.sqrt(Math.max(0, r * r - z * z));
  const a = pl.shellRadius, wdt = pl.shellWidth;
  let outer: number, inner: number, halo: number;
  if (pl.shape === 1) {
    const t = Math.abs(z) / pl.lobeLength;
    const lobe = t < 1 ? pl.lobeWidth * 2.2 * Math.sqrt(t) * Math.pow(1 - t, 0.7) : 0;
    const waist = sstep(0.12, 0.38, Math.abs(mu));
    outer = t < 1 ? Math.exp(-sq((rho - lobe) / wdt)) / (0.35 + t) * sstep(0.06, 0.22, t) * waist : 0;
    inner = 0.84 * Math.exp(-sq((r - a * 0.38) / (wdt * 0.6))) * waist;
    halo = pl.haloGain * 0.6 * Math.exp(-Math.max(0, r - pl.lobeLength) / 0.35);
  } else {
    const radius = a * (1 + pl.ellipticity * mu * mu);
    const dil = sq(a / radius);
    outer = Math.exp(-sq((r - radius) / wdt)) * dil;
    inner = pl.innerGain * Math.exp(-sq((r - radius * pl.innerRatio) / (wdt * 0.7))) * dil;
    halo = r > radius ? pl.haloGain * Math.exp(-(r - radius) / 0.35) : 0;
  }
  // Fade to exactly zero at the support so the bounding sphere is exact.
  const fade = 1 - sstep(PLANETARY_SUPPORT * 0.8, PLANETARY_SUPPORT, r);
  if ((outer + inner + halo) * fade < 1e-5) return ZERO;
  const o = rec.noiseOffset, ns = rec.shape.noiseScale;
  const patch = 0.35 + 0.65 * sstep(0.3, 0.7, fbm(pu.x * ns + o.x, pu.y * ns + o.y, pu.z * ns + o.z, 2));
  return { primary: outer * patch * fade, secondary: halo * fade, core: inner * patch * fade, dust: 0 };
}

export function volumeField(rec: NebulaVolumeRecipe, p: Vec3): VolumeSample {
  if (rec.family === 'planetary') return planetaryField(rec, p);
  const s = rec.shape;
  const lu = dot(p, rec.u), lv = dot(p, rec.v), lw = dot(p, rec.w);
  const nu = lu / s.semiAxes[0], nv = lv / s.semiAxes[1], nw = lw / s.semiAxes[2];
  const q = Math.hypot(nu, nv, nw);
  const qs = supportQ(s);
  if (q >= qs) return ZERO;
  const o = rec.noiseOffset, k = s.noiseScale;
  const nx = p.x * k + o.x, ny = p.y * k + o.y, nz = p.z * k + o.z;
  const edge = fbm(nx, ny, nz, 3);
  let env: number;
  if (rec.family === 'cloud') {
    let b = 0;
    for (const blob of s.blobs) b += Math.exp(-(sq(nu - blob[0]) + sq(nv - blob[1]) + sq(nw - blob[2])) / sq(blob[3]));
    env = sstep(0.25, 0.9, b + 0.4 * (edge - 0.5)) * (1 - sstep(1, qs, q));
  } else {
    const qn = q * (1 + s.edgeNoise * (edge - 0.5));
    env = 1 - sstep(s.inner, 1, qn);
  }
  if (env <= 0) return ZERO;
  // One-octave domain warp, then the main cloud structure.
  const wx = valueNoise(nx * 0.7 + 3.1, ny * 0.7 + 7.7, nz * 0.7 + 1.3) - 0.5;
  const wy = valueNoise(nx * 0.7 + 11.9, ny * 0.7 + 2.3, nz * 0.7 + 5.1) - 0.5;
  const wz = valueNoise(nx * 0.7 + 6.7, ny * 0.7 + 13.3, nz * 0.7 + 9.7) - 0.5;
  let mx = nx + 1.6 * wx, my = ny + 1.6 * wy, mz = nz + 1.6 * wz;
  if (rec.family === 'reflection') {
    // Striations: compress the noise domain along w so structure stretches along it.
    const along = (mx * rec.w.x + my * rec.w.y + mz * rec.w.z) * (1 - 1 / s.streak);
    mx -= rec.w.x * along; my -= rec.w.y * along; mz -= rec.w.z * along;
  }
  const cloud = fbm(mx, my, mz, 3);
  const mask = sstep(s.maskLo, s.maskHi, fbm(nx * 0.45 + 71.3, ny * 0.45 + 19.7, nz * 0.45 + 43.1, 3));
  // v2: inside an ionised cavity the diffuse gas is cleared (its light comes from the walls).
  const cav = s.cavity[3] > 0 ? sstep(0.55 * s.cavity[3], s.cavity[3], Math.hypot(lu - s.cavity[0], lv - s.cavity[1], lw - s.cavity[2])) : 1;
  const body = env * mask * sq(sstep(0.3, 0.85, cloud)) * cav;
  if (rec.family === 'dark') {
    return { primary: 0, secondary: 0, core: 0, dust: s.dustGain * env * (0.05 + 0.95 * mask) * (0.5 + 0.5 * sstep(0.3, 0.8, cloud)) };
  }
  const ridge = 1 - Math.abs(2 * fbm(mx * 2.1 + 19.1, my * 2.1 + 4.3, mz * 2.1 + 8.8, 2) - 1);
  const fil = env * mask * Math.pow(ridge, 7) * cav;
  if (rec.family === 'reflection') {
    const illum = 1 / (1 + dot(p, p) / sq(s.illumRadius));
    return { primary: s.cloudGain * body * illum, secondary: s.filamentGain * fil * Math.sqrt(body) * illum, core: 0, dust: s.dustGain * body };
  }
  // Emission and Elite-style cloud families.
  const c = add(add(mul(rec.u, s.coreOffset[0]), mul(rec.v, s.coreOffset[1])), mul(rec.w, s.coreOffset[2]));
  const pc = sub(p, c);
  // Patchy bright region with COMPACT support (exactly zero beyond coreRadius): a
  // Gaussian tail around a nearby observer would tint the whole interior sky.
  // Radius distorted by the edge noise and broken by the ridges: never a round ball.
  const kc = Math.max(0, 1 - dot(pc, pc) / sq(s.coreRadius) * (0.6 + 0.8 * edge));
  const patchy = (0.1 + 0.9 * sstep(0.35, 0.8, cloud)) * (0.25 + 0.75 * ridge * ridge * ridge);
  // v2: fine clumps (a few ly) so a nearby bright region reads as gas, not a smooth glow.
  const detail = s.coreDetail > 0 ? 0.25 + 0.75 * sstep(0.35, 0.7, fbm(nx * s.coreDetail + 13.7, ny * s.coreDetail + 29.3, nz * s.coreDetail + 3.9, 2)) : 1;
  let core = s.coreGain * kc * kc * kc * patchy * detail;
  // v2: a dimmed waist across the bright region (two lobes; Lagoon's Hourglass).
  if (s.coreWaist[0] > 0) core *= 1 - s.coreWaist[0] * Math.exp(-sq((lv - s.coreOffset[1]) / s.coreWaist[1]));
  // v2: further compact knots (same patchy kernel, primary colour).
  let knot = 0;
  for (const kn of s.knots) {
    const kk = Math.max(0, 1 - (sq(lu - kn[0]) + sq(lv - kn[1]) + sq(lw - kn[2])) / sq(kn[3]) * (0.6 + 0.8 * edge));
    knot += kn[4] * kk * kk * kk * patchy;
  }
  let dust = 0, front = 0;
  if (s.bowlGain > 0) {
    // Ionised blister: a concave, patchy front opening toward +w (H-alpha light,
    // broken by the cloud noise and the structure mask), molecular dust behind it.
    const z = dot(pc, rec.w), rho2 = Math.max(0, dot(pc, pc) - z * z);
    const dz = z - (-s.bowlDepth + s.bowlCurv * rho2);
    const fall = Math.exp(-rho2 / sq(0.35 * s.semiAxes[0]));
    front = s.bowlGain * Math.exp(-sq(dz / s.bowlWidth)) * fall * sstep(0.35, 0.8, cloud) * mask * detail;
    dust += s.molDust * sstep(0, 2 * s.bowlWidth, -dz) * Math.exp(-rho2 / sq(0.6 * s.semiAxes[0])) * env * (0.4 + 0.6 * mask);
  }
  if (s.laneGain > 0) {
    const lane = Math.pow(1 - Math.abs(2 * fbm(nx * s.laneScale + 41.3, ny * s.laneScale + 7.9, nz * s.laneScale + 23.1, 2) - 1), 5);
    dust += s.laneGain * env * lane;
  }
  if (s.slabGain > 0) {
    const dv = lv - s.slabOffset[1];
    const du = lu - s.slabOffset[0] - s.slabBend * dv * dv / s.semiAxes[1], dw = lw - s.slabOffset[2];
    dust += s.slabGain * env * Math.exp(-sq(du / s.slabWidth) - sq(dw / s.slabDepth)) * (0.4 + 0.6 * valueNoise(nx * 1.3 + 5.5, ny * 1.3 + 5.5, nz * 1.3 + 5.5));
  }
  for (const g of s.globules) dust += s.globuleGain * Math.exp(-(sq(lu - g[0]) + sq(lv - g[1]) + sq(lw - g[2])) / sq(g[3]));
  if (rec.family === 'cloud') {
    // Grey wisps strongest toward the cloud's edges; dust patches inside.
    const rim = 4 * env * (1 - env);
    dust += s.dustGain * env * sstep(0.55, 0.8, cloud);
    return { primary: s.cloudGain * body, secondary: s.filamentGain * fil * (0.3 + rim), core, dust };
  }
  return { primary: s.cloudGain * body + 0.35 * s.filamentGain * fil + front + knot, secondary: s.filamentGain * fil, core, dust };
}

// ---------------------------------------------------------------------------
// March along a ray (observer at the origin of the display frame).
// ---------------------------------------------------------------------------
export interface VolumeRay { readonly rgb: readonly [number, number, number]; readonly tau: number }

/** Ray from `origin` (display frame, relative to the nebula centre) along unit `dir`, through the bounding sphere. */
export function marchVolumeLocal(rec: NebulaVolumeRecipe, origin: Vec3, dir: Vec3, steps: number, dustScale = 1): VolumeRay {
  const tc = -dot(origin, dir);
  // Squared distance of the ray from the centre via |o x d|^2 (no cancellation, as in GLSL).
  const cx = cross(origin, dir);
  const h2 = rec.boundRadius * rec.boundRadius - dot(cx, cx);
  if (h2 <= 0) return { rgb: [0, 0, 0], tau: 0 };
  const h = Math.sqrt(h2), t0 = Math.max(0, tc - h), t1 = tc + h;
  if (t1 <= 0) return { rgb: [0, 0, 0], tau: 0 };
  const ds = (t1 - t0) / steps;
  const { primary: P, secondary: S, core: C } = rec.palette;
  let tau = 0, r = 0, g = 0, b = 0;
  for (let i = 0; i < steps; i++) {
    const t = t0 + (i + 0.5) * ds;
    const f = volumeField(rec, { x: origin.x + dir.x * t, y: origin.y + dir.y * t, z: origin.z + dir.z * t });
    const att = Math.exp(-tau) * ds;
    r += att * (f.primary * P[0] + f.secondary * S[0] + f.core * C[0]);
    g += att * (f.primary * P[1] + f.secondary * S[1] + f.core * C[1]);
    b += att * (f.primary * P[2] + f.secondary * S[2] + f.core * C[2]);
    tau += f.dust * dustScale * ds;
  }
  return { rgb: [r, g, b], tau };
}

const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** Display-frame vector from an observer to the nebula centre (ly). */
export function centerFromObserver(rec: NebulaVolumeRecipe, observer: EliteGalacticVector): Vec3 {
  return eliteToDisplay({ x: rec.center.x - observer.x, y: rec.center.y - observer.y, z: rec.center.z - observer.z });
}

// ---------------------------------------------------------------------------
// Brightness normalisation (cached per recipe): orthographic disc rays from
// the canonical viewpoint (from Sol for objects whose optics were measured
// from Earth; along -w otherwise).
// ---------------------------------------------------------------------------
export interface VolumeScale {
  /** Raw emission -> units of the 22 mag/arcsec^2 luminance. */
  readonly emission: number;
  /** Multiplier on raw dust (dark clouds normalised to their mean optical depth; 1 otherwise). */
  readonly dust: number;
  /** 98th-percentile disc luminance after scaling (same units): the Enhanced reference peak. */
  readonly peak: number;
  /** Achieved mean surface brightness (mag/arcsec^2) or mean optical depth, for reports. */
  readonly achievedMean: number;
}
function discRays(n: number): [number, number][] {
  const out: [number, number][] = [];
  const g = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) { const rr = Math.sqrt((i + 0.5) / n); out.push([rr * Math.cos(g * i), rr * Math.sin(g * i)]); }
  return out;
}
const scaleCache = new Map<string, VolumeScale>();
export function volumeScale(rec: NebulaVolumeRecipe, steps = VOLUME_MARCH.steps.enhanced): VolumeScale {
  const key = `${rec.id}|${rec.seed}|${rec.version}|${steps}`;
  const hit = scaleCache.get(key);
  if (hit) return hit;
  const view = rec.type === 'real' && rec.orientation === 'toward-sol' ? norm(eliteToDisplay({ x: rec.center.x, y: rec.center.y, z: rec.center.z })) : mul(rec.w, -1);
  // view: direction of travel of the rays (from the viewer through the nebula).
  const helper = Math.abs(view.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const a = norm(cross(view, helper)), b = cross(view, a);
  const R = rec.nominalRadius, far = rec.boundRadius * 1.5;
  const lums: number[] = [], taus: number[] = [];
  for (const [x, y] of discRays(NORMALISATION_RAYS)) {
    const origin = add(add(mul(a, x * R), mul(b, y * R)), mul(view, -far));
    const ray = marchVolumeLocal(rec, origin, view, steps);
    lums.push(lum(ray.rgb)); taus.push(ray.tau);
  }
  const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
  let result: VolumeScale;
  if (rec.target.kind === 'optical-depth') {
    const t = mean(taus);
    const dust = t > 0 ? rec.target.tau / t : 0;
    result = { emission: 0, dust, peak: 0, achievedMean: t * dust };
  } else {
    const m = mean(lums);
    const emission = m > 0 ? Math.pow(10, -0.4 * (rec.target.mag - VOLUME_LUMINANCE_UNIT_MAG)) / m : 0;
    const sorted = lums.map(l => l * emission).sort((p, q) => p - q);
    const peak = sorted[Math.floor(sorted.length * 0.98)] || 0;
    result = { emission, dust: 1, peak, achievedMean: rec.target.mag };
  }
  scaleCache.set(key, result);
  if (scaleCache.size > 32) scaleCache.delete(scaleCache.keys().next().value as string);
  return result;
}

// ---------------------------------------------------------------------------
// Per-pixel output of one volume (mirrored in the GLSL volume pass).
// ---------------------------------------------------------------------------
export interface VolumeDraw {
  readonly recipe: NebulaVolumeRecipe;
  readonly scale: VolumeScale;
  /** Display-frame centre relative to the observer (ly). */
  readonly center: Vec3;
  /** V optical depth of Galactic dust in front of the nebula (Phase B, this line of sight). */
  readonly tauFront: number;
  /** Fraction of the Galactic background light that lies behind the nebula (dark clouds remove only that). */
  readonly behindFraction: number;
  /** Resolution LOD (0..1): fades sub-texel objects instead of shimmering. */
  readonly weight: number;
}
/**
 * One volume along one display direction: scaled emission (L22 units, after
 * Galactic extinction and the optional Enhanced lift) and the effective
 * optical depth it applies to the Galactic background behind it.
 */
export function volumePixel(draw: VolumeDraw, dir: Vec3, steps: number, visibility: NebulaVisibility = 'natural'): { rgb: [number, number, number]; tauEff: number } {
  const ray = marchVolumeLocal(draw.recipe, mul(draw.center, -1), norm(dir), steps, draw.scale.dust);
  const k = draw.scale.emission * Math.exp(-draw.tauFront) * draw.weight;
  let rgb: [number, number, number] = [ray.rgb[0] * k, ray.rgb[1] * k, ray.rgb[2] * k];
  let tau = ray.tau;
  const L = lum(rgb);
  if (L > 0) {
    let Ln = L;
    if (visibility === 'enhanced' && draw.scale.peak > 0) {
      // Same mapping as C2, relative to this nebula's UNEXTINGUISHED peak: heavy
      // Galactic dust keeps x below the floor, so obscured light is never lifted.
      const e = ENHANCED_VISIBILITY, x = Math.min(e.maxRelative, L / draw.scale.peak);
      const lifted = x > e.floor ? draw.scale.peak * e.gain * Math.pow((x - e.floor) / (1 - e.floor), e.power) : 0;
      Ln = Math.max(L, lifted);
    }
    const sat = visibility === 'enhanced' ? ENHANCED_VISIBILITY.saturation : draw.recipe.saturation;
    rgb = rgb.map(c => Ln * (1 + (c / L - 1) * sat)) as [number, number, number];
  }
  if (visibility === 'enhanced') tau *= ENHANCED_VISIBILITY.dustPower;
  const T = Math.exp(-tau), bf = draw.behindFraction;
  const tauEff = -Math.log(Math.max(1e-6, (1 - bf) + bf * T)) * draw.weight;
  return { rgb, tauEff };
}

// ---------------------------------------------------------------------------
// Composite with the baked sky (Phase B display contract), mirrored in GLSL.
// ---------------------------------------------------------------------------
const srgbDecode = (c: number) => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
const srgbEncode = (c: number) => c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
function shown(L: number): number {
  const m = SKY_MODEL;
  if (!(L > 0)) return 0;
  const x = clamp01((Math.log10(L) - m.displayLogBlack) / (m.displayLogWhite - m.displayLogBlack));
  return m.displayMax * Math.pow(x, m.displayGamma);
}
/** Combine one baked sky texel with the summed volumes (rgb in L22 units, summed tauEff). */
export function compositeVolumes(base: readonly [number, number, number], baseAlpha: number, rgb: readonly [number, number, number], tauEff: number,
  unit = luminanceForSurfaceBrightness(VOLUME_LUMINANCE_UNIT_MAG)): { rgb: [number, number, number]; alpha: number } {
  const m = SKY_MODEL;
  const D = base.map(srgbDecode);
  const S = lum(D);
  const Lg = S > 0 ? Math.pow(10, m.displayLogBlack + Math.pow(Math.min(1, S / m.displayMax), 1 / m.displayGamma) * (m.displayLogWhite - m.displayLogBlack)) : 0;
  const T = Math.exp(-tauEff);
  const Ln = unit * lum(rgb);
  const Lgt = Lg * T, L = Lgt + Ln, out = shown(L);
  const res: [number, number, number] = [0, 0, 0];
  if (L > 0 && out > 0) {
    for (let c = 0; c < 3; c++) {
      const bg = S > 0 ? D[c] / S : 1;
      const neb = Ln > 0 ? unit * rgb[c] / Ln : 1;
      res[c] = srgbEncode(Math.max(0, out * (bg * Lgt + neb * Ln) / L));
    }
  }
  return { rgb: res, alpha: baseAlpha * T };
}

// ---------------------------------------------------------------------------
// Selection: which catalogued nebulae this observer's sky draws (bounded,
// deterministic, never promoting evidence).
// ---------------------------------------------------------------------------
export interface PlannedVolume extends VolumeDraw {
  readonly evidence: VolumeEvidence;
  /** Geometric presentation from the observer's position against the field's support. */
  readonly presentation: 'exterior' | 'boundary' | 'interior';
  readonly distanceLy: number;
  readonly angularRadiusDeg: number;
  /** The C1 states behind the decision (for disclosure and QA). */
  readonly membershipState: string | null;
  readonly visibilityState: string | null;
}
export interface VolumePlan {
  readonly version: number;
  readonly key: string;
  readonly volumes: readonly PlannedVolume[];
  /** Candidates dropped by the bounded limits (computational, not scientific). */
  readonly dropped: number;
  readonly counts: Readonly<Record<VolumeEvidence, number>>;
}
export const EMPTY_VOLUME_PLAN: VolumePlan = Object.freeze({ version: NEBULA_VOLUME_RECIPE_VERSION, key: 'none', volumes: [], dropped: 0,
  counts: { established: 0, boundary: 0, preview: 0 } });

const EVIDENCE_RANK: Record<VolumeEvidence, number> = { established: 0, boundary: 1, preview: 2 };
const PREVIEW_STATES = new Set(['predicted-visible', 'unknown']);
/** Seeded (uncurated) procgen previews need at least this apparent radius (1 deg). */
export const PREVIEW_MIN_UNCURATED_RAD = Math.PI / 180;

/**
 * Choose and prepare the volumes for one environment. Established and
 * boundary volumes always come first; previews only when enabled. Hosts of
 * planetary nebulae are C2's (never duplicated here).
 */
export function planNebulaVolumes(env: NebulaEnvironment | null, options: { quality: SkyQuality; previews: NebulaPreviewMode }): VolumePlan {
  if (!env || env.observer.status !== 'known' || !env.observer.position) return EMPTY_VOLUME_PLAN;
  const observer = env.observer.position;
  const resolution = skyResolutionRad(options.quality);
  const candidates: { ref: NebulaRef; evidence: VolumeEvidence; membership: string | null; visibility: string | null }[] = [];
  const seen = new Set<string>();
  const hostIds = new Set(env.memberships.filter(m => m.state === 'planetary-host').map(m => m.nebula.id));
  for (const m of env.memberships) {
    if (hostIds.has(m.nebula.id) || seen.has(m.nebula.id)) continue;
    if (m.state === 'inside' && m.evidence === 'reviewed') { candidates.push({ ref: m.nebula, evidence: 'established', membership: m.state, visibility: null }); seen.add(m.nebula.id); }
    else if (m.state === 'uncertain' && m.evidence === 'reviewed' && m.reason === 'reviewed-extent-boundary') {
      candidates.push({ ref: m.nebula, evidence: 'boundary', membership: m.state, visibility: null }); seen.add(m.nebula.id);
    }
  }
  const previewPool: { ref: NebulaRef; v: Visibility }[] = [];
  for (const v of env.visibility) {
    if (hostIds.has(v.nebula.id) || seen.has(v.nebula.id)) continue;
    if (v.state === 'visible' && v.evidence === 'reviewed' && v.presentation === 'exterior') {
      candidates.push({ ref: v.nebula, evidence: 'established', membership: null, visibility: v.state }); seen.add(v.nebula.id);
    } else if (options.previews === 'illustrative' && PREVIEW_STATES.has(v.state)
      && (v.state !== 'unknown' || v.reason === 'insufficient-data' || (v.reason === 'membership-uncertain' && v.evidence === 'prior'))) {
      previewPool.push({ ref: v.nebula, v });
    }
  }
  // Phase 1 (cheap): geometry only, then the bounded, deterministic choice.
  interface Draft { recipe: NebulaVolumeRecipe; center: Vec3; d: number; theta: number; evidence: VolumeEvidence; membership: string | null; visibility: string | null }
  const drafts: Draft[] = [];
  const consider = (ref: NebulaRef, evidence: VolumeEvidence, membership: string | null, visibility: string | null) => {
    const recipe = nebulaVolumeRecipe(ref);
    if (!recipe) return;
    const center = centerFromObserver(recipe, observer);
    const d = len(center);
    const inside = d <= recipe.boundRadius;
    const theta = inside ? Math.PI / 2 : Math.asin(Math.min(1, recipe.nominalRadius / d));
    if (!inside) {
      // Nothing to draw below the sky's resolution; seeded (uncurated) previews
      // also need a clearly resolved size, so invented clouds never litter the sky.
      const minimum = evidence === 'preview' && !recipe.curated && recipe.family !== 'planetary' ? PREVIEW_MIN_UNCURATED_RAD : resolution;
      if (Math.atan2(recipe.nominalRadius, d) < minimum) return;
    }
    drafts.push({ recipe, center, d, theta, evidence, membership, visibility });
  };
  for (const c of candidates) consider(c.ref, c.evidence, c.membership, c.visibility);
  const established = drafts.length;
  for (const p of previewPool) consider(p.ref, 'preview', null, p.v.state);
  // Previews: curated art first, then planetary exteriors (continuity with C2 identities), then seeded procgen clouds.
  const tier = (x: Draft) => x.evidence !== 'preview' ? 0 : x.recipe.curated ? 0 : x.recipe.family === 'planetary' ? 1 : 2;
  const order = (a: Draft, b: Draft) => EVIDENCE_RANK[a.evidence] - EVIDENCE_RANK[b.evidence] || tier(a) - tier(b)
    || b.theta - a.theta || a.recipe.name.localeCompare(b.recipe.name);
  const kept = drafts.slice(0, established).sort(order);
  const previews = drafts.slice(established).sort(order).slice(0, VOLUME_LIMITS.previews);
  const chosen = [...kept, ...previews].sort(order).slice(0, VOLUME_LIMITS.total);
  // Phase 2 (only for chosen volumes): Phase B extinction and brightness scale.
  const volumes: PlannedVolume[] = chosen.map(({ recipe, center, d, theta, evidence, membership, visibility }) => {
    const inside = d <= recipe.boundRadius;
    const line = sightLine(observer, recipe.center, Math.max(SKY_MODEL.marchStart, d - recipe.nominalRadius));
    const total = line.front + line.behind;
    return {
      recipe, scale: volumeScale(recipe), center, tauFront: inside ? 0 : line.tauFront,
      behindFraction: total > 0 ? line.behind / total : 1,
      weight: inside ? 1 : sstep(resolution, 3 * resolution, Math.atan2(recipe.nominalRadius, d)), evidence,
      presentation: !inside ? 'exterior' : evidence === 'established' ? 'interior' : 'boundary',
      distanceLy: d, angularRadiusDeg: theta * 180 / Math.PI, membershipState: membership, visibilityState: visibility
    };
  });
  const counts = { established: 0, boundary: 0, preview: 0 } as Record<VolumeEvidence, number>;
  for (const v of volumes) counts[v.evidence]++;
  const q = (x: number, step: number) => Math.round(x / step);
  const key = `nv${NEBULA_VOLUME_RECIPE_VERSION}:${options.quality}:${options.previews}:` + volumes.map(v =>
    `${v.recipe.seed.toString(16)}@${q(v.center.x, 0.05)},${q(v.center.y, 0.05)},${q(v.center.z, 0.05)}:${v.evidence}:${q(v.tauFront, 0.01)}:${q(v.behindFraction, 0.01)}:${q(v.weight, 0.02)}`).join(';');
  return { version: NEBULA_VOLUME_RECIPE_VERSION, key, volumes, dropped: drafts.length - volumes.length, counts };
}

// ---------------------------------------------------------------------------
// Disclosure (legend + View Settings note).
// ---------------------------------------------------------------------------
const shortName = (name: string) => name.match(/\(([^)]+)\)\s*$/)?.[1] ?? name;
export function describeVolumes(plan: VolumePlan, visibility: NebulaVisibility = 'natural'): { legend: string; note: string } | null {
  if (!plan.volumes.length) return null;
  const interior = plan.volumes.find(v => v.presentation === 'interior');
  const boundary = plan.volumes.find(v => v.presentation === 'boundary' && v.evidence === 'boundary');
  const exteriors = plan.volumes.filter(v => v.presentation === 'exterior' && v.evidence === 'established').length;
  const previews = plan.counts.preview;
  const parts: string[] = [];
  if (interior) parts.push(`INSIDE ${shortName(interior.recipe.name).toUpperCase()}`);
  if (boundary) parts.push(`${shortName(boundary.recipe.name).toUpperCase()} BOUNDARY (UNCERTAIN)`);
  if (exteriors) parts.push(`${exteriors} NEBULA${exteriors === 1 ? '' : 'E'} IN VIEW`);
  if (previews) parts.push(`${previews} ILLUSTRATIVE PREVIEW${previews === 1 ? '' : 'S'}`);
  const enhanced = visibility === 'enhanced';
  const list = plan.volumes.map(v => {
    const label = v.evidence === 'established' ? (v.presentation === 'interior' ? 'inside (reviewed extent)' : 'visible (reviewed)')
      : v.evidence === 'boundary' ? 'boundary of a reviewed extent (membership uncertain)'
      : `illustrative preview (${v.visibilityState === 'predicted-visible' ? 'predicted visible' : 'visibility unknown'}; not established)`;
    return `${v.recipe.name}: ${label}`;
  });
  return {
    legend: `NEBULAE: ${parts.join(' · ')}${enhanced ? ' (ENHANCED VISIBILITY)' : ''}`,
    note: `Catalogued nebulae from the EDAstro catalogue (credit EDAstro, CMDR Orvidius and CMDR Marx), drawn from this system's position: ${list.join('; ')}. `
      + 'Positions and reviewed extents and brightness are researched; shapes, sub-structure, 3D orientation and colours are illustrative art '
      + `(volume recipe v${NEBULA_VOLUME_RECIPE_VERSION}). Previews show objects whose visibility is predicted or unknown; their size and appearance are not recorded.`
      + (enhanced ? ' Enhanced visibility raises nebula contrast for viewing; it is not natural brightness.' : '')
  };
}

/** Steps for a quality (exported for the GLSL bake and tests). */
export const volumeSteps = (quality: SkyQuality) => VOLUME_MARCH.steps[quality];
