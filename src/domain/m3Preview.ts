import { appearanceSeed } from './materialCatalog.ts';
import { TERRESTRIAL_COMPOSITES } from './terrestrialLibrary.ts';
import { textField } from './types.ts';
import type { BodyRecord } from './types.ts';

/** Private 2K material review: these are approved art studies, not EDD IDs. */
export const M3_PREVIEW_CATALOG = 'm3-quixel-terrestrial-2k-v01';
export const M3_PREVIEW_ROOT = '/textures/m3-preview/';

// Single definition shared with the M3 Priority 4 terrestrial library.
export const M3_PREVIEW_VARIANTS = TERRESTRIAL_COMPOSITES;

export const ALL_M3_PREVIEW_VARIANTS: readonly string[] =
  Object.values(M3_PREVIEW_VARIANTS).flat();

/**
 * Assign one sample per body with an exact-decimal system seed.
 * This is an illustrative visual comparison, not the finished 212-rule EDD selector.
 */
export function reviewMaterialId(body: BodyRecord, systemAddress: string): string | null {
  if (body.kind !== 'Planet') return null;
  const klass = (textField(body.scan, 'PlanetClass') ?? '')
    .toLowerCase().replace(/-/g, ' ');
  const variants =
    klass.includes('rocky ice') ? M3_PREVIEW_VARIANTS.rockyIce
    : klass.includes('high metal') ? M3_PREVIEW_VARIANTS.hmc
    : klass.includes('metal rich') ? M3_PREVIEW_VARIANTS.metalRich
    : klass.includes('icy') ? M3_PREVIEW_VARIANTS.icy
    : klass.includes('rocky') ? M3_PREVIEW_VARIANTS.rocky
    : null;
  if (!variants || !/^\d+$/.test(systemAddress)) return null;
  return variants[appearanceSeed(systemAddress, body.id) % variants.length];
}

export function reviewMaterialPaths(id: string) {
  if (!ALL_M3_PREVIEW_VARIANTS.includes(id)) {
    throw new Error('Unknown local M3 preview material: ' + id);
  }
  const path = M3_PREVIEW_ROOT + id + '_2k_';
  return {
    albedo: path + 'albedo.png',
    normal: path + 'normal.png',
    roughness: path + 'roughness.png'
  };
}

/** Availability is confirmed by the local install manifest, never by Git LFS metadata. */
export function hasCompleteM3PreviewManifest(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const manifest = value as { catalog?: unknown; installedProfiles?: unknown };
  if (manifest.catalog !== M3_PREVIEW_CATALOG ||
      !Array.isArray(manifest.installedProfiles)) return false;
  const profiles = manifest.installedProfiles;
  return profiles.length === ALL_M3_PREVIEW_VARIANTS.length &&
    new Set(profiles).size === profiles.length &&
    ALL_M3_PREVIEW_VARIANTS.every(id => profiles.includes(id));
}
