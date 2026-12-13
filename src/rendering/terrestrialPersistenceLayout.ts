import { TERRESTRIAL_MAP_HEIGHT, TERRESTRIAL_MAP_WIDTH } from '../domain/terrestrialSurface.ts';
import type { TerrestrialBake } from '../domain/terrestrialSurface.ts';
import { GAS_MAP_HEIGHT, GAS_MAP_WIDTH } from '../domain/gasAppearance.ts';
import { STELLAR_MAP_HEIGHT, STELLAR_MAP_WIDTH } from '../domain/stellarSurface.ts';
import type { GasBakeSpec } from '../domain/gasAppearance.ts';
import type { StellarFamily } from '../domain/materialCatalog.ts';
import type { TerrestrialRecipe } from '../domain/terrestrialRecipe.ts';

export type TerrainPixels = Pick<TerrestrialBake, 'width' | 'height' | 'albedo' | 'normal' | 'roughness'>;
export const TERRAIN_DIMENSIONS = { width: TERRESTRIAL_MAP_WIDTH, height: TERRESTRIAL_MAP_HEIGHT };
export const TERRAIN_PLANE_BYTES = TERRAIN_DIMENSIONS.width * TERRAIN_DIMENSIONS.height * 4;
export const TERRAIN_BYTES = TERRAIN_PLANE_BYTES * 3;
export const terrainPlanes = (pixels: TerrainPixels) => [pixels.albedo, pixels.normal, pixels.roughness] as const;
export type PersistentInput = { family: 'terrestrial'; recipe: TerrestrialRecipe }
  | { family: 'gas'; spec: GasBakeSpec }
  | { family: 'stellar'; stellarFamily: StellarFamily; variant: number };
export type PersistentFamily = PersistentInput['family'];
export const persistentBytes: Record<PersistentFamily, number> = {
  terrestrial: TERRAIN_BYTES, gas: GAS_MAP_WIDTH * GAS_MAP_HEIGHT * 4, stellar: STELLAR_MAP_WIDTH * STELLAR_MAP_HEIGHT * 4,
};

export function unpackTerrain(bytes: ArrayBuffer): TerrainPixels {
  if (bytes.byteLength !== TERRAIN_BYTES) throw new RangeError('Invalid terrestrial payload size');
  return { ...TERRAIN_DIMENSIONS, albedo: new Uint8Array(bytes, 0, TERRAIN_PLANE_BYTES),
    normal: new Uint8Array(bytes, TERRAIN_PLANE_BYTES, TERRAIN_PLANE_BYTES),
    roughness: new Uint8Array(bytes, TERRAIN_PLANE_BYTES * 2, TERRAIN_PLANE_BYTES) };
}

export async function sha256(bytes: BufferSource): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto SubtleCrypto is unavailable in this context');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
