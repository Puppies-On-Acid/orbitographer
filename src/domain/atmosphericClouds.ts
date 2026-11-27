import { systemAnchorId } from './hierarchy.ts';
import { orbitResolution } from './orbitResolution.ts';
import { appearanceSeed } from './materialCatalog.ts';
import { numberField } from './types.ts';
import type { BodyRecord, BodyTree, RawScan } from './types.ts';
import { systemSources } from './stellarRadiometry.ts';
import { seeded, TERRESTRIAL_CLOUD_VERSION } from './terrestrialRecipe.ts';
import type { CloudModel, TerrestrialRecipe } from './terrestrialRecipe.ts';
import { multipleScatteringFactor } from './atmosphereOptics.ts';
import type { AtmosphereOptics, Rgb } from './atmosphereOptics.ts';
import { ATMOSPHERIC_INTERPRETATION_VERSION, cloudDisplayRadius } from './atmosphericInterpretation.ts';
import type { AerosolFamily, AtmosphericInterpretation } from './atmosphericInterpretation.ts';
import { upperAtmosphere } from './atmosphericUpperLayer.ts';
import type { UpperFamily } from './atmosphericUpperLayer.ts';
import type { Condensable } from './atmosphericCondensation.ts';

export type AtmosphericDetail = 'natural' | 'enhanced';
export const DEFAULT_ATMOSPHERIC_DETAIL: AtmosphericDetail = 'enhanced';
export const CHEMISTRY_CLOUD_VERSION = 'cloud-chemistry-v1';

export interface CloudCirculation {
  /** Bounded zonal anisotropy proxy from the recorded absolute spin period. */
  zonal: number;
  retrograde: boolean;
  regime: 'single-star-lock' | 'satellite-lock' | 'multiple-sources' | 'unresolved-lock' | 'rotating';
}

export function cloudCirculation(body: BodyRecord, tree?: BodyTree | null): CloudCirculation {
  const rotation = numberField(body.scan, 'RotationPeriod');
  const zonal = rotation ? Math.max(0.1, Math.min(1, Math.log2(1 + 86_400 / Math.abs(rotation)) * .68)) : .4;
  const node = tree?.nodes.get(body.id);
  const parent = node && node.parentId !== null ? tree?.nodes.get(node.parentId) : null;
  const sources = tree ? systemSources(tree) : [];
  const luminous = sources.filter(source => source.kind === 'luminous');
  const anchor = tree ? systemAnchorId(tree) : null;
  const resolved = (id: number) => {
    const kind = tree && orbitResolution(tree, id, anchor)?.kind;
    return kind === 'anchor' || kind === 'resolved';
  };
  const regime = body.scan.TidalLock === true && parent?.kind === 'Planet' && !parent.inferred ? 'satellite-lock'
    : body.scan.TidalLock === true && parent?.kind === 'Star' && parent.id === anchor && resolved(body.id) &&
      sources.length === 1 && luminous[0]?.id === parent.id ? 'single-star-lock'
    : luminous.length > 1 && resolved(body.id) && luminous.every(source => resolved(source.id)) ? 'multiple-sources'
    : body.scan.TidalLock === true ? 'unresolved-lock' : 'rotating';
  return { zonal, retrograde: (rotation ?? 0) < 0, regime };
}

interface LegacyCloudBake {
  kind: 'legacy';
  planetClass: TerrestrialRecipe['planetClass'];
  seed: number;
  clouds: CloudModel;
}
export interface ChemistryCloudBake {
  kind: 'chemistry';
  species: Condensable;
  phase: 'ice' | 'liquid';
  seed: number;
  circulation: CloudCirculation;
  coverage: number;
  opacity: number;
}
export type CloudBakeRecipe = LegacyCloudBake | ChemistryCloudBake;
export interface CloudDeck {
  key: string;
  radius: number;
  bake: CloudBakeRecipe;
}

export function cloudDeckFor(recipe: TerrestrialRecipe, body: BodyRecord, address: string,
  science: AtmosphericInterpretation | null, optics: AtmosphereOptics | null, tree?: BodyTree | null): CloudDeck | null {
  if (recipe.mode === 'compose') {
    if (!recipe.clouds) return null;
    const bake = { kind: 'legacy', planetClass: recipe.planetClass, seed: recipe.seed, clouds: recipe.clouds } as const;
    return { key: JSON.stringify([TERRESTRIAL_CLOUD_VERSION, address, body.id, bake]), radius: 1.012, bake };
  }
  const layer = science?.layer;
  if (!layer || !science.scaleHeightM || !optics) return null;
  const radius = cloudDisplayRadius(layer.altitudeM, science.scaleHeightM, optics.displayScaleHeight, optics.topAltitude);
  if (radius === null) return null;
  const strength = Math.min(1, Math.log1p(layer.availableColumn) / 7)
    * (layer.confidence === 'conditional' ? 1 : .64);
  const bake: ChemistryCloudBake = {
    kind: 'chemistry', species: layer.species, phase: layer.phase, seed: appearanceSeed(address, body.id),
    circulation: cloudCirculation(body, tree), coverage: .12 + .28 * strength, opacity: .14 + .60 * strength
  };
  return { key: JSON.stringify([ATMOSPHERIC_INTERPRETATION_VERSION, CHEMISTRY_CLOUD_VERSION, address, body.id, bake]), radius, bake };
}

const aerosolStyle: Record<AerosolFamily, { extraTau: number; tint: Rgb; order: number; g: number; heightRatio: number }> = {
  hydrocarbon: { extraTau: .035, tint: [.84, .69, .48], order: 2.0, g: .51, heightRatio: 1.15 },
  'sulfur-bearing': { extraTau: .027, tint: [.83, .76, .60], order: 3.0, g: .56, heightRatio: .83 },
  mineral: { extraTau: .019, tint: [.81, .70, .57], order: 1.4, g: .48, heightRatio: .95 }
};

export interface AerosolAppearance {
  family: AerosolFamily | UpperFamily;
  explanation?: string;
  flow?: number;
  axis: Rgb;
  modulation: number;
  order: number;
}

/** Preserve the molecular coefficients. Choose a conditional diffuse aerosol
 * scenario and fit the display geometry when the column is optically dense. */
export function atmosphericAerosol(optics: AtmosphereOptics | null, science: AtmosphericInterpretation | null,
  address: string, id: number, scan: RawScan): { optics: AtmosphereOptics | null; aerosol: AerosolAppearance | null } {
  if (!optics || !science) return { optics, aerosol: null };
  const haze = science.haze;
  const seed = appearanceSeed(address, id) ^ 0x76eab72a;
  const y = seeded(seed, 0) * 2 - 1;
  const phi = seeded(seed, 1) * Math.PI * 2, r = Math.sqrt(1 - y * y);
  const axis: Rgb = [r * Math.cos(phi), y, r * Math.sin(phi)];
  const upper = upperAtmosphere(optics, science, scan);
  if (upper) return { optics: upper.optics, aerosol: upper.appearance ? { ...upper.appearance, axis } : null };
  if (!haze) return { optics, aerosol: null };
  const style = aerosolStyle[haze.family];
  const extra = style.extraTau * haze.strength;
  const hazeTau: Rgb = [optics.hazeTau[0] + .86 * extra, optics.hazeTau[1] + extra, optics.hazeTau[2] + 1.18 * extra];
  const hazeScaleHeight = optics.displayScaleHeight * style.heightRatio;
  const multiple = (i: number) => {
    const aerosolScatter = hazeTau[i] * style.tint[i];
    const scatter = optics.rayleighTau[i] + aerosolScatter;
    return multipleScatteringFactor(scatter, optics.rayleighTau[i] + optics.absorptionTau[i] + hazeTau[i], aerosolScatter * style.g / scatter);
  };
  const hazeTop = hazeScaleHeight * Math.max(6, Math.log(hazeTau[2] * Math.sqrt(2 * Math.PI / hazeScaleHeight) / .002));
  return {
    optics: { ...optics, hazeTau, hazeG: style.g, hazeAlbedo: style.tint,
      hazeScaleHeight, topAltitude: Math.min(.4, Math.max(optics.topAltitude, hazeTop)),
      multipleScattering: [multiple(0), multiple(1), multiple(2)], hazeLabel: haze.family + ' aerosol scenario' },
    aerosol: { family: haze.family, axis,
      modulation: .13 * Math.sqrt(haze.strength), order: style.order }
  };
}
