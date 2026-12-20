import type { StellarRecipe } from './stellarAppearance.ts';
import { unusualStellarClass } from './unusualStellarFamilies.ts';
import { hotSupergiantClass } from './hotSupergiants.ts';
import { coolGiantClass } from './coolGiants.ts';

/**
 * OPTIONAL, ILLUSTRATIVE circumstellar environments for S-type, Carbon and
 * Wolf–Rayet stars (separate default-OFF display toggle).
 *
 * The journal records no dust shell, envelope, wind, nebula, mass-loss rate,
 * chemistry or companion. Every morphology is an original artistic model
 * chosen deterministically from the body identity; several deliberately draw
 * nothing (most S stars, most CH stars, many Wolf–Rayet stars). Dimensions
 * are SCHEMATIC stellar radii: real dust shells span thousands of stellar
 * radii and Wolf–Rayet ejecta nebulae light-years, so they are compressed and
 * labelled, never presented as measured sizes. No companion is ever inferred.
 */
export type EvolvedMorphology =
  | 'none' | 'thin-dust' | 'detached-shell' | 'dusty-envelope' | 'dust-puffs' | 'ejecta-nebula' | 'dust-arcs'
  | 'extended-atmosphere' | 'radiative-wind' | 'atmospheric-haze'
  | 'sparse-outflow' | 'molecular-atmosphere' | 'molecular-dust' | 'supergiant-plumes' | 'plumes-dust'
  | 'o-wind';

export interface EvolvedStarEnvironment {
  morphology: EvolvedMorphology;
  label: string;
  illustrative: true;
  /** Schematic radii in displayed stellar radii; 0 when nothing is drawn. */
  innerRadius: number;
  outerRadius: number;
  /** Optical depth scale; dust layers absorb, nebulae emit. */
  density: number;
  emission: boolean;
  colors: { inner: number; outer: number };
  seed: number;
}

const POOLS: Record<string, readonly EvolvedMorphology[]> = {
  // Carbon AGB-like giants: carbon dust is common but not universal.
  C: ['dusty-envelope', 'dusty-envelope', 'detached-shell', 'thin-dust', 'none'],
  CN: ['dusty-envelope', 'dusty-envelope', 'detached-shell', 'thin-dust', 'none'],
  CJ: ['detached-shell', 'dusty-envelope', 'thin-dust', 'none', 'none'],
  CS: ['thin-dust', 'detached-shell', 'none', 'none', 'none'],
  // CH: often binary-enriched, not dusty AGB stars. CHd: occasional clouds.
  CH: ['none', 'none', 'none', 'none', 'thin-dust'],
  CHd: ['dust-puffs', 'dust-puffs', 'none', 'none', 'none'],
  // S stars: sparse oxygen-rich/mixed dust at most.
  MS: ['none', 'none', 'none', 'thin-dust', 'thin-dust'],
  S: ['none', 'none', 'none', 'thin-dust', 'thin-dust'],
  // Wolf–Rayet: wind only, or an ejecta nebula; WC may show illustrative
  // colliding-wind-style dust arcs (no companion inferred).
  // The M3 ejecta-nebula and dust-arcs presets are
  // removed from every Wolf-Rayet code. Large circumstellar nebulae -> separate work; binary-shaped WC
  // dust comes only from actual eligible companions (windInteractions.ts). The WR wind itself is the
  // star's own wind volume (wolfRayetWind.ts), not an environment.
  W: ['none', 'none', 'none', 'none', 'none'],
  WN: ['none', 'none', 'none', 'none', 'none'],
  WNC: ['none', 'none', 'none', 'none', 'none'],
  WC: ['none', 'none', 'none', 'none', 'none'],
  WO: ['none', 'none', 'none', 'none', 'none']
};

const SHAPES: Record<EvolvedMorphology, { inner: number; outer: number; density: number; label: string }> = {
  none: { inner: 0, outer: 0, density: 0, label: 'no circumstellar environment drawn (star only)' },
  'thin-dust': { inner: 1.8, outer: 6.5, density: 0.25, label: 'sparse thin dusty outflow' },
  'detached-shell': { inner: 3.6, outer: 5.2, density: 0.9, label: 'thin detached dust shell' },
  'dusty-envelope': { inner: 1.4, outer: 6.5, density: 0.8, label: 'clumpy dusty envelope partly obscuring the star' },
  'dust-puffs': { inner: 1.5, outer: 4.2, density: 0.9, label: 'patchy dust clouds near the star' },
  'ejecta-nebula': { inner: 3.2, outer: 11, density: 0.6, label: 'clumpy ejecta nebula (compressed from light-year scale)' },
  'dust-arcs': { inner: 3, outer: 10, density: 0.7, label: 'partial dust arcs (illustrative; no companion is recorded or inferred)' },
  // Batch-4 supergiants: ATTACHED layers (inner radius = the photosphere).
  'extended-atmosphere': { inner: 1, outer: 2.4, density: 0.06, label: 'very faint extended low-gravity atmosphere (schematic scale height; no wind or mass-loss rate is recorded)' },
  'radiative-wind': { inner: 1, outer: 3.4, density: 0.17, label: 'diffuse, clumpy radiatively driven wind (schematic extent, thinner than a Wolf–Rayet wind; no mass-loss rate or velocity is recorded)' },
  'atmospheric-haze': { inner: 1, outer: 2.6, density: 0.12, label: 'weak atmospheric haze with sparse outflow wisps (schematic; no mass-loss rate or pulsation is recorded)' },
  // Batch-5 cool giants: also ATTACHED layers starting at the photosphere.
  'sparse-outflow': { inner: 1, outer: 2.2, density: 0.1, label: 'very sparse, diffuse outflow above a thin chromosphere (schematic; no wind speed or mass-loss rate is recorded; no dust)' },
  'molecular-atmosphere': { inner: 1, outer: 2.2, density: 0.14, label: 'extended molecular atmosphere (schematic, oxygen-rich; no chemistry, pulsation or mass-loss rate is recorded; no dust drawn)' },
  'molecular-dust': { inner: 1, outer: 3.2, density: 0.14, label: 'extended molecular atmosphere with subdued, irregular AGB-like dust outflow (schematic; no dust detection, chemistry, pulsation or mass-loss rate is recorded)' },
  'supergiant-plumes': { inner: 1, outer: 2.8, density: 0.12, label: 'extended, asymmetric atmospheric plumes (schematic; no eruption, pulsation or mass-loss rate is recorded or implied)' },
  // Batch-6 O star: attached, optically thin radiation-driven wind.
  'o-wind': { inner: 1, outer: 3.2, density: 0.12, label: 'faint, clumpy radiation-driven wind (schematic, mostly transparent and thinner than a Wolf\u2013Rayet wind; no wind speed, mass-loss rate, magnetic field or nebula is recorded)' },
  'plumes-dust': { inner: 1, outer: 3.6, density: 0.12, label: 'asymmetric atmospheric plumes with occasional clumpy dust (schematic; no dust detection, eruption, mass-loss rate or supernova timing is recorded or implied)' }
};

/**
 * K/M giants (batch 5): chosen deterministically per identity, and NOT every
 * star draws dust (several draw nothing at all). K giants: a sparse outflow or
 * nothing (no obligatory dust; not carbon-rich AGB chemistry). M giants: an
 * extended molecular atmosphere, sometimes with subdued AGB-like dust, or
 * nothing (thin/no-envelope giants are valid). Red supergiants: always an
 * extended plume-bearing atmosphere; dust only occasionally (no eruption is
 * assumed). Strength is a seeded 0.75-1.25x artistic variation.
 */
const COOL_GIANT_POOLS: Record<'K_OrangeGiant' | 'M_RedGiant' | 'M_RedSuperGiant', readonly EvolvedMorphology[]> = {
  K_OrangeGiant: ['sparse-outflow', 'sparse-outflow', 'sparse-outflow', 'none', 'none'],
  M_RedGiant: ['molecular-atmosphere', 'molecular-atmosphere', 'molecular-dust', 'molecular-dust', 'none'],
  M_RedSuperGiant: ['supergiant-plumes', 'supergiant-plumes', 'supergiant-plumes', 'plumes-dust', 'plumes-dust']
};
/** Outer tint of each cool-giant layer: warm chromospheric/outflow glow,
 * molecular red-brown, oxygen-rich (silicate-like) dust dusky tan. */
const COOL_GIANT_OUTER: Record<string, number> = {
  // Third pass B3: a saturated warm orange (the pale peach washed the K giant to beige).
  'sparse-outflow': 0xe07c38, 'molecular-atmosphere': 0x9a4a32, 'molecular-dust': 0x7a5a48,
  'supergiant-plumes': 0xb0452c, 'plumes-dust': 0x7c5444
};

/**
 * A/B/F supergiants: every luminous supergiant has an extended atmosphere
 * and some outflow, so the illustration is always drawn when enabled; its
 * strength is a seeded artistic variation (0.75–1.25x), never a measured
 * mass-loss rate. Wind/haze colour starts from the star's temperature-led
 * display colour and fades to a restrained accent.
 */
const SUPERGIANT_ENVIRONMENTS = {
  A: { morphology: 'extended-atmosphere', outer: 0xb8ccff },
  B: { morphology: 'radiative-wind', outer: 0x9fb8ff },
  F: { morphology: 'atmospheric-haze', outer: 0xe6c49a }
} as const;

const pickHash = (seed: number, salt: number) => {
  let h = Math.imul(seed ^ salt, 2654435761) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
};

/**
 * Item 4 (owner review): the dust inner radius follows the radiative-equilibrium condensation radius
 * r_c = 0.5 R* (T* / T_c)^2.5 (T_c 1300 K carbon, 1400 K oxide; the wind model's reference) from the
 * RECORDED temperature, bounded to the preset's shape (at most +1.2 R*) so the accepted carbon dust
 * cocoon keeps its character. Without a recorded temperature the preset inner radius stays.
 */
function dustInnerRadius(preset: number, outer: number, temperatureK: number | null | undefined, carbon: boolean): number {
  if (!temperatureK || !(temperatureK > 0)) return preset;
  const rc = 0.5 * Math.pow(temperatureK / (carbon ? 1300 : 1400), 2.5);
  return Math.min(Math.max(rc, preset), preset + 1.2, outer * 0.6);
}

export function evolvedStarEnvironment(recipe: Pick<StellarRecipe, 'family' | 'seed'> & Partial<Pick<StellarRecipe, 'color' | 'facts'>> & { windStrength?: number }): EvolvedStarEnvironment | null {
  const supergiant = hotSupergiantClass(recipe.family);
  if (supergiant) {
    const choice = SUPERGIANT_ENVIRONMENTS[supergiant.spectral], shape = SHAPES[choice.morphology];
    const strength = 0.75 + 0.5 * (pickHash(recipe.seed, 0xb4a7) % 1000) / 1000;
    return {
      morphology: choice.morphology, label: shape.label, illustrative: true,
      innerRadius: shape.inner, outerRadius: shape.outer, density: shape.density * strength,
      emission: choice.morphology === 'radiative-wind',
      colors: { inner: recipe.color ?? 0xffffff, outer: choice.outer }, seed: recipe.seed
    };
  }
  if (recipe.family === 'O' || recipe.family === 'B') {
    // Every O star gets the same restrained morphology when enabled; strength
    // and clump placement are seeded per identity (0.75-1.25x), never a rate.
    const shape = SHAPES['o-wind'];
    // B dwarfs share the hot-wind architecture at their own (fainter) strength;
    // late-B winds are absent or extremely faint (temperature-led, wind model).
    const bScale = recipe.family === 'B' ? (recipe.windStrength ?? 0) : 1;
    const strength = (0.75 + 0.5 * (pickHash(recipe.seed, 0xb4a7) % 1000) / 1000) * bScale;
    if (strength <= 0) return null;
    return {
      morphology: 'o-wind', label: shape.label, illustrative: true,
      innerRadius: shape.inner, outerRadius: shape.outer, density: shape.density * strength, emission: true,
      colors: { inner: recipe.color ?? 0xffffff, outer: 0xa8c0ff }, seed: recipe.seed
    };
  }
  const giant = coolGiantClass(recipe.family);
  if (giant) {
    const pool = COOL_GIANT_POOLS[giant.code];
    const morphology = pool[pickHash(recipe.seed, 0xc5d3) % pool.length];
    const shape = SHAPES[morphology];
    const strength = 0.75 + 0.5 * (pickHash(recipe.seed, 0xb4a7) % 1000) / 1000;
    return {
      morphology, label: shape.label, illustrative: true,
      innerRadius: shape.inner, outerRadius: shape.outer, density: morphology === 'none' ? 0 : shape.density * strength,
      emission: morphology === 'sparse-outflow',
      colors: { inner: recipe.color ?? 0xffffff, outer: COOL_GIANT_OUTER[morphology] ?? 0x000000 }, seed: recipe.seed
    };
  }
  const unusual = unusualStellarClass(recipe.family);
  if (!unusual) return null;
  const pool = POOLS[unusual.code];
  const morphology = pool[pickHash(recipe.seed, 0xe701) % pool.length];
  const shape = SHAPES[morphology];
  const wolfRayet = unusual.group === 'Wolf-Rayet', carbon = unusual.group === 'Carbon';
  const dust = morphology === 'thin-dust' || morphology === 'dusty-envelope' || morphology === 'dust-puffs' || morphology === 'detached-shell';
  return {
    morphology, label: shape.label, illustrative: true,
    innerRadius: dust ? dustInnerRadius(shape.inner, shape.outer, recipe.facts?.temperatureK, carbon) : shape.inner,
    outerRadius: shape.outer, density: shape.density,
    emission: morphology === 'ejecta-nebula',
    // Original palettes: soot is brown-black with warm scattered rims; S-star
    // oxide dust paler; WR ejecta faint rose/pale emission; WC arcs warm dust.
    colors: morphology === 'ejecta-nebula' ? { inner: 0xffd8d0, outer: 0xc86a78 }
      : wolfRayet ? { inner: 0xd8a070, outer: 0x6a4a3a }
      : carbon ? { inner: 0xb05a34, outer: 0x2a140c } : { inner: 0xc49a78, outer: 0x5a4a40 },
    seed: recipe.seed
  };
}
