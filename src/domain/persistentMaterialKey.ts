import { GAS_MAP_HEIGHT, GAS_MAP_WIDTH, gasSpecArtVersion } from './gasAppearance.ts';
import type { GasBakeSpec } from './gasAppearance.ts';
import { STELLAR_MATERIAL_VERSION } from './materialCatalog.ts';
import type { StellarFamily } from './materialCatalog.ts';
import { STELLAR_MAP_HEIGHT, STELLAR_MAP_WIDTH } from './stellarSurface.ts';
import type { TerrestrialRecipe } from './terrestrialRecipe.ts';

type Dimensions = { width: number; height: number };
type Fingerprint = string;
type Identity = { systemAddress: string; bodyId: number };

type MaterialInput =
  | { family: 'gas'; spec: GasBakeSpec; dimensions?: Dimensions }
  | { family: 'stellar'; stellarFamily: StellarFamily; variant: number; dimensions?: Dimensions }
  | { family: 'terrestrial'; recipe: TerrestrialRecipe; dimensions: Dimensions;
      base: readonly [Fingerprint, Fingerprint, Fingerprint] | null;
      tiles: Readonly<Record<string, Fingerprint | null>> };

interface IdentityOptions {
  generationBackend?: string;
  shaderVersion?: string;
  /** Include only when the selected evaluator consumes an exact identity. */
  identity?: Identity;
  quality?: string;
}

function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return Object.is(value, -0) ? '-0' : JSON.stringify(value);
  if (Array.isArray(value)) return '[' + Array.from(value, canonical).join(',') + ']';
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    return '{' + Object.keys(record).sort().filter(key => record[key] !== undefined)
      .map(key => JSON.stringify(key) + ':' + canonical(record[key])).join(',') + '}';
  }
  throw new Error('Unsupported canonical recipe value');
}

function exactIdentity(identity: Identity | undefined): Identity | undefined {
  if (!identity) return undefined;
  if (typeof identity.systemAddress !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(identity.systemAddress) ||
      BigInt(identity.systemAddress) > 0xffffffffffffffffn || !Number.isSafeInteger(identity.bodyId) || identity.bodyId < 0) {
    throw new Error('Invalid exact material identity');
  }
  return identity;
}

function fingerprints(input: Extract<MaterialInput, { family: 'terrestrial' }>) {
  const digest = (value: string) => /^[a-f0-9]{64}$/.test(value);
  if (input.recipe.mode === 'overlay' && (!input.base || !input.base.every(digest))) {
    throw new Error('Overlay requires the three resolved base-map fingerprints');
  }
  const { recipe } = input;
  const used = recipe.mode === 'compose' ? Object.values(recipe.zones).flatMap(ids => ids ?? [])
    : [...recipe.overlays.flatMap(layer => layer.materials), ...(recipe.craters?.materials ?? [])];
  const tiles = [...new Set(used)].sort().map(id => {
    if (!Object.hasOwn(input.tiles, id)) throw new Error('Unresolved tile fingerprint');
    const fingerprint = input.tiles[id];
    if (fingerprint !== null && !digest(fingerprint)) throw new Error('Invalid tile fingerprint');
    return [id, fingerprint];
  });
  return { base: recipe.mode === 'overlay' ? input.base : null, tiles };
}

function recipeEnvelope(input: MaterialInput) {
  switch (input.family) {
    case 'gas': {
      // Issue #102: a spec without layers keeps its exact gas-families-4 key
      // (no `layers` field); layered specs use gas-layers-2 and declare the
      // packed emission alpha plane, so neither namespace reads the other.
      const { layers, ...legacy } = input.spec;
      return { version: gasSpecArtVersion(input.spec), inputs: layers ? input.spec : legacy,
        dimensions: input.dimensions ?? { width: GAS_MAP_WIDTH, height: GAS_MAP_HEIGHT },
        planes: layers ? ['albedo-srgb', 'emission-alpha-inverted'] : ['albedo-srgb'] };
    }
    case 'stellar':
      return { version: STELLAR_MATERIAL_VERSION, inputs: [input.stellarFamily, input.variant],
        dimensions: input.dimensions ?? { width: STELLAR_MAP_WIDTH, height: STELLAR_MAP_HEIGHT }, planes: ['photosphere-packed-linear'] };
    case 'terrestrial': {
      const { recipe, dimensions } = input;
      const inputs = recipe.mode === 'compose' ? {
        mode: recipe.mode, planetClass: recipe.planetClass, seed: recipe.seed,
        geography: recipe.geography, zones: Object.entries(recipe.zones),
      } : {
        mode: recipe.mode, variant: (recipe.seed >>> 8) % 3, overlays: recipe.overlays, craters: recipe.craters,
      };
      return { version: recipe.version, inputs, dimensions, assets: fingerprints(input),
        planes: ['albedo-srgb', 'tangent-normal-linear', 'roughness-linear'] };
    }
  }
}

/** Callers provide resolved immutable asset digests and miss on unavailable inputs. */
export function canonicalMaterialRecipe(input: MaterialInput, options: IdentityOptions = {}): string {
  const envelope = recipeEnvelope(input);
  const { width, height } = envelope.dimensions;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      width > 4096 || height > 4096 || width * height * envelope.planes.length * 4 > 24 * 1024 * 1024) {
    throw new Error('Invalid material dimensions');
  }
  return canonical({
    schema: 1, encoder: 1, codec: 'raw-rgba8', family: input.family,
    backend: options.generationBackend ?? 'cpu-v1', shader: options.shaderVersion,
    identity: exactIdentity(options.identity), quality: options.quality,
    ...envelope,
  });
}

export async function persistentMaterialKey(input: MaterialInput, options?: IdentityOptions): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto SubtleCrypto is unavailable in this context');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalMaterialRecipe(input, options)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
