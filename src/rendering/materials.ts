import type { Appearance } from '../domain/appearance.ts';
import type { BodyRecord, BodyTree } from '../domain/types.ts';
import { gasRecipe } from '../domain/gasAppearance.ts';
import { stellarRecipe } from '../domain/stellarAppearance.ts';
import {
  surfaceMaterialFor
} from '../domain/materialCatalog.ts';
import {
  reviewMaterialId, reviewMaterialPaths
} from '../domain/m3Preview.ts';
import { terrestrialRecipe } from '../domain/terrestrialRecipe.ts';
import type { TerrestrialRecipe } from '../domain/terrestrialRecipe.ts';
import { atmosphericAerosol, cloudDeckFor } from '../domain/atmosphericClouds.ts';
import type { AerosolAppearance, CloudDeck } from '../domain/atmosphericClouds.ts';
import { interpretAtmosphere } from '../domain/atmosphericInterpretation.ts';
import { assessAtmosphere } from '../domain/atmosphereOptics.ts';
import type { AtmosphereAssessment } from '../domain/atmosphereOptics.ts';
import { lowQualityAppearance } from '../domain/lowQualityAppearance.ts';
import type { LowQualityAppearance } from '../domain/lowQualityAppearance.ts';
import type { MaterialSource } from '../domain/textureQuality.ts';

/**
 * Texture Quality material sources: `minimal` = Low (lightweight SVG),
 * `original` = missing-enhanced-asset fallback, `m3-standard` = Standard
 * (High base art without crater/cloud work), `m3-preview` = High.
 */
export type SurfaceViewMode = MaterialSource;

/** v0.5.6 render features that change a recipe (see `renderFeatures.ts`). */
export interface SurfaceRecipeOptions {
  /** High only: include Stage 4 impact craters (default true). */
  readonly craters?: boolean;
  /** High only: include cloud decks in composed terrestrial recipes (default true). */
  readonly clouds?: boolean;
  readonly tree?: BodyTree | null;
}

/**
 * Both the main orrery and rotating inspector use this single selection path.
 * M3 files must first be installed locally from the owner's approved 2K batch.
 *
 * `minimal` (Low) returns ONLY the lightweight SVG appearance: no stellar or
 * gas recipe (so no photosphere/gas bake, stellar effects, lensing or column
 * layer), no terrestrial recipe (no bake, geology, craters or clouds) and no
 * atmosphere assessment. Renderers treat `low !== null` as the cheap path.
 */
export function surfaceRecipe(
  body: BodyRecord, appearance: Appearance,
  systemAddress = '', mode: SurfaceViewMode = 'original', brownEnhanced = false, youngEnvironment = false,
  evolvedEnvironment = false, compactEffects = false, terrestrialLibrary = false, options: SurfaceRecipeOptions = {}
) {
  const original = surfaceMaterialFor(body, appearance);
  if (mode === 'minimal') {
    const low: LowQualityAppearance = lowQualityAppearance(body, appearance);
    return {
      ...original,
      texturePath: low.texturePath as string | null,
      gas: null as ReturnType<typeof gasRecipe>,
      stellar: null as ReturnType<typeof stellarRecipe>,
      normalTexturePath: null as string | null,
      roughnessTexturePath: null as string | null,
      fallbackTexturePath: low.texturePath as string | null,
      reviewMaterialId: null as string | null,
      terrestrial: null as TerrestrialRecipe | null,
      atmosphere: null as AtmosphereAssessment | null,
      aerosol: null as AerosolAppearance | null, cloudDeck: null as CloudDeck | null,
      low: low as LowQualityAppearance | null
    };
  }
  const common = {
    ...original,
    gas: gasRecipe(body, appearance, systemAddress, options.tree?.gasObservations ?? null, options.tree?.gasCatalogue ?? null),
    stellar: stellarRecipe(body, systemAddress, brownEnhanced, youngEnvironment, evolvedEnvironment, compactEffects),
    normalTexturePath: null as string | null,
    roughnessTexturePath: null as string | null,
    fallbackTexturePath: original.texturePath,
    reviewMaterialId: null as string | null,
    terrestrial: null as TerrestrialRecipe | null,
    atmosphere: null as AtmosphereAssessment | null,
    aerosol: null as AerosolAppearance | null, cloudDeck: null as CloudDeck | null,
    low: null as LowQualityAppearance | null
  };
  if (mode !== 'm3-preview' && mode !== 'm3-standard') return common;
  // M3 Priority 4: both enhanced quality tiers use the SAME material library,
  // deterministic art and colour selection; Standard only omits costly effects.
  // Earth-like/Water/Ammonia compose their surface; the five earlier classes
  // keep their approved composite (+ recorded-condition overlays, if any).
  const effectiveOptions = mode === 'm3-standard' ? { craters: false, clouds: false } : options;
  const terrestrial = terrestrialRecipe(body, systemAddress, terrestrialLibrary, effectiveOptions);
  // M3 Priority 5: atmospheric optics from recorded conditions for every
  // terrestrial class (2K art mode only; BASE mode keeps its original look).
  const assessment = terrestrial ? assessAtmosphere(body.scan) : null;
  const overlay = terrestrial?.mode === 'overlay';
  const active = mode === 'm3-preview' && options.clouds !== false;
  const science = overlay && active && assessment?.optics ? interpretAtmosphere(body.scan) : null;
  const { optics, aerosol } = atmosphericAerosol(assessment?.optics ?? null, science, systemAddress, body.id, body.scan);
  const atmosphere = assessment ? { ...assessment, optics } : null;
  const cloudDeck = terrestrial && active ? cloudDeckFor(terrestrial, body, systemAddress, science, optics, options.tree) : null;
  const id = reviewMaterialId(body, systemAddress);
  if (!id) return terrestrial ? { ...common, terrestrial, atmosphere, aerosol, cloudDeck, roughness: 1, metalness: 0 } : common;
  const paths = reviewMaterialPaths(id);
  return {
    ...common,
    texturePath: paths.albedo,
    normalTexturePath: paths.normal,
    roughnessTexturePath: paths.roughness,
    roughness: 1, // The authored 2K roughness map controls its own value.
    reviewMaterialId: id,
    terrestrial,
    atmosphere, aerosol, cloudDeck
  };
}
