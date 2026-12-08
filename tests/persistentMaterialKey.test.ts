import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalMaterialRecipe, persistentMaterialKey } from '../src/domain/persistentMaterialKey.ts';
import type { GasBakeSpec } from '../src/domain/gasAppearance.ts';
import type { TerrestrialRecipe } from '../src/domain/terrestrialRecipe.ts';

const spec: GasBakeSpec = {
  study: 'heliumRich', noiseSeed: 123, storms: 4, jets: 1.1, filaments: 0.9, stormSize: 1,
  polarOnsetDeg: 60, contrast: 1, saturation: 1, lightness: 1, bloom: 0.3, bloomColor: [10, 20, 30],
};
const gas = { family: 'gas', spec } as const;
const dims = { width: 2048, height: 1024 };

test('every GasBakeSpec key changes the digest and field order is canonical', async () => {
  const first = await persistentMaterialKey(gas);
  const reordered = Object.fromEntries(Object.entries(spec).reverse()) as unknown as GasBakeSpec;
  assert.equal(first, await persistentMaterialKey({ ...gas, spec: reordered, dimensions: dims }));
  for (const [key, value] of Object.entries(spec)) {
    const changed = typeof value === 'number' ? value + 1 : typeof value === 'string' ? 'classI' : null;
    assert.notEqual(await persistentMaterialKey({ ...gas, spec: { ...spec, [key]: changed } }), first, key);
  }
  assert.notEqual(await persistentMaterialKey({ ...gas, dimensions: { width: 512, height: 256 } }), first);
  assert.notEqual(await persistentMaterialKey(gas, { generationBackend: 'gpu-1', shaderVersion: 'draft-1' }), first);
  assert.notEqual(await persistentMaterialKey(gas, { quality: 'high' }), first);
  assert.throws(() => canonicalMaterialRecipe({ ...gas, spec: { ...spec, lightness: Infinity } }));
});

test('exact addresses survive as decimal text and distinguish adjacent large values', async () => {
  const identity = { systemAddress: '18446744073709551615', bodyId: 3 };
  const first = await persistentMaterialKey(gas, { identity });
  assert.match(canonicalMaterialRecipe(gas, { identity }), /"18446744073709551615"/);
  assert.notEqual(await persistentMaterialKey(gas, { identity: { ...identity, systemAddress: '18446744073709551614' } }), first);
  for (const systemAddress of ['01', '18446744073709551616', '1e5', Number(identity.systemAddress)]) {
    assert.throws(() => canonicalMaterialRecipe(gas, { identity: { ...identity, systemAddress: systemAddress as string } }));
  }
});

test('stellar photospheres share by family and variant and key dimensions', async () => {
  const entry = { family: 'stellar', stellarFamily: 'G', variant: 2 } as const;
  const first = await persistentMaterialKey(entry);
  assert.match(canonicalMaterialRecipe(entry), /photosphere-packed-linear/);
  assert.equal(await persistentMaterialKey({ ...entry, dimensions: dims }), first);
  assert.notEqual(await persistentMaterialKey({ ...entry, variant: 3 }), first);
  assert.notEqual(await persistentMaterialKey({ ...entry, stellarFamily: 'M' }), first);
});

test('terrestrial surfaces key resolved maps, ordered layers and tile fallback', async () => {
  const digest = 'a'.repeat(64);
  const recipe = {
    version: 'terrestrial-s4-2', mode: 'overlay', planetClass: 'rocky', seed: 256,
    key: 'transient', overlays: [{ kind: 'lava', amount: 0.2, materials: ['tile'] }], craters: null,
  } as unknown as TerrestrialRecipe;
  const input = { family: 'terrestrial', dimensions: dims, recipe, base: [digest, digest, digest], tiles: { tile: null } } as const;
  const first = await persistentMaterialKey(input);
  assert.equal(await persistentMaterialKey({ ...input, recipe: { ...recipe, key: 'another', seed: 1024 } }), first);
  assert.notEqual(await persistentMaterialKey({ ...input, recipe: { ...recipe, seed: 512 } }), first);
  assert.notEqual(await persistentMaterialKey({ ...input, recipe: { ...recipe, overlays: [] } }), first);
  assert.notEqual(await persistentMaterialKey({ ...input, base: [digest, digest, 'b'.repeat(64)] }), first);
  assert.notEqual(await persistentMaterialKey({ ...input, tiles: { tile: digest } }), first);
  assert.throws(() => canonicalMaterialRecipe({ ...input, tiles: {} }));
  assert.throws(() => canonicalMaterialRecipe({ ...input, base: null }));
  const compose = { ...recipe, mode: 'compose', geography: { seaLevel: 0.4 }, zones: { land: ['tile'], forest: ['tile2'] } } as unknown as TerrestrialRecipe;
  const composeInput = { ...input, recipe: compose, base: null, tiles: { tile: digest, tile2: digest } };
  assert.notEqual(await persistentMaterialKey({ ...composeInput, recipe: { ...compose, zones: Object.fromEntries(Object.entries(compose.zones).reverse()) } }),
    await persistentMaterialKey(composeInput));
});
