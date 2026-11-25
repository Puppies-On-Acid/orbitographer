import test from 'node:test';
import assert from 'node:assert/strict';
import { bakeGas, gasPixel, gasRecipe, legacyGasSpec, GAS_MAP_WIDTH, GAS_MAP_HEIGHT } from '../src/domain/gasAppearance.ts';
import { GAS_STUDIES } from '../src/domain/gasCatalog.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';
import { gasStellarTint } from '../src/domain/gasLighting.ts';
import { computeSystemIllumination } from '../src/domain/stellarRadiometry.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import type { BodyRecord, SystemSnapshot } from '../src/domain/types.ts';

const planet = (klass = 'Class III gas giant', temperature: unknown = 637): BodyRecord => ({
  id: 4, name: 'Synthetic', kind: 'Planet', scan: { PlanetClass: klass, SurfaceTemperature: temperature }
});
const address = '9007199254741999';
test('approved prototypes retain their original environmental routing', () => {
  for (const [klass, t, expected] of [['Class III gas giant', 637, 'rose'], ['Class IV gas giant', 1117, 'maroon'], ['Gas giant with ammonia based life', 123, 'olive']] as const) {
    const body = planet(klass, t);
    assert.equal(gasRecipe(body, classifyAppearance(body), address)?.study, expected);
  }
  for (const body of [planet('Rocky body', 637), planet('Mystery giant', 637)]) {
    assert.equal(gasRecipe(body, classifyAppearance(body), address), null);
  }
});
test('recipe identity is stable, exact-address scoped, and shared by both art modes', () => {
  const body = planet(), appearance = classifyAppearance(body);
  const before = JSON.stringify(body);
  const a = surfaceRecipe(body, appearance, address, 'original').gas;
  assert.deepEqual(a, surfaceRecipe(body, appearance, address, 'm3-preview').gas);
  assert.deepEqual(a, gasRecipe(body, appearance, address));
  assert.notEqual(a?.seed, gasRecipe(body, appearance, '9007199254742000')?.seed);
  assert.equal(gasRecipe(body, appearance, ''), null);
  assert.equal(gasRecipe({ ...body, id: NaN }, appearance, address), null);
  assert.equal(JSON.stringify(body), before);
});
test('original gas maps wrap in longitude and collapse cleanly at both poles', () => {
  for (const study of GAS_STUDIES) for (let variant = 0; variant < 3; variant++) {
    const spec = legacyGasSpec(study, variant);
    for (const v of [0, 0.1, 0.45, 0.7, 1]) assert.deepEqual(gasPixel(spec, 0, v), gasPixel(spec, 1, v));
    for (const v of [0, 1]) for (const u of [0.1, 0.4, 0.9]) assert.deepEqual(gasPixel(spec, 0, v), gasPixel(spec, u, v));
  }
});
test('bakes are deterministic opaque maps with distinct palettes and weather variants', () => {
  const a = bakeGas(legacyGasSpec('rose', 0), 64, 32);
  assert.deepEqual(a, bakeGas(legacyGasSpec('rose', 0), 64, 32));
  assert.notDeepEqual(a, bakeGas(legacyGasSpec('rose', 1), 64, 32));
  assert.notDeepEqual(a, bakeGas(legacyGasSpec('maroon', 0), 64, 32));
  assert.equal(a.length, 64 * 32 * 4);
  assert.ok(a.every((v, i) => i % 4 !== 3 || v === 255));
  assert.throws(() => bakeGas(legacyGasSpec('rose', 0), 4096, 2048), RangeError);
});
test('2K output has the full pixel payload and distinct family structure beyond recoloring', () => {
  assert.equal(GAS_MAP_WIDTH, 2048);
  assert.equal(GAS_MAP_HEIGHT, 1024);
  const map = bakeGas(legacyGasSpec('rose', 0));
  assert.equal(map.length, 2048 * 1024 * 4);
  // Rank order is preserved by any monotone palette change. Each family must
  // reorder features substantially, proving independent cloud morphology.
  const samples = ['rose', 'maroon', 'olive'].map(study => Array.from({ length: 256 }, (_, i) =>
    gasPixel(legacyGasSpec(study as 'rose' | 'maroon' | 'olive', 0), (i % 32) / 32, (Math.floor(i / 32) + 0.5) / 8)[0]));
  for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) {
    let reversals = 0;
    for (let i = 1; i < 256; i++) if ((samples[a][i] - samples[a][i - 1]) * (samples[b][i] - samples[b][i - 1]) < 0) reversals++;
    assert.ok(reversals > 65, `families ${a}/${b} need independently arranged clouds`);
  }
});
const epoch = Date.parse('2026-11-15T12:00:00Z');
test('stellar tint uses a neutral reference sun and finite warm/cool approximations', () => {
  assert.equal(gasStellarTint(5772), 0xffffff);
  for (const t of [null, NaN, -1, 0]) assert.equal(gasStellarTint(t), 0xffffff);
  const cold = gasStellarTint(3000), hot = gasStellarTint(15000);
  assert.ok((cold >> 16) > (cold & 255));
  assert.ok((hot & 255) > (hot >> 16));
  assert.equal(gasStellarTint(100000), gasStellarTint(40000));
});
function system(): SystemSnapshot {
  return { address, name: 'Synthetic light test', bodies: [
    { id: 0, name: 'Sun', kind: 'Star', scan: { StarType: 'G', Radius: 695700000, SurfaceTemperature: 5772 } },
    { ...planet(), scan: { ...planet().scan, Parents: [{ Star: 0 }], SemiMajorAxis: 1e11, OrbitalPeriod: 100000,
      Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0, AscendingNode: 0, MeanAnomaly: 0, timestamp: new Date(epoch).toISOString() } }
  ] };
}
test('stellar direction follows physical orbital phase, with no invented unknown sun', () => {
  // Gas giants now use the shared physical multi-star solution (M3 P3.5).
  const light = (tree: ReturnType<typeof buildHierarchy>, id: number, utc: number) => computeSystemIllumination(tree, utc, id);
  let tree = buildHierarchy(system());
  const a = light(tree, 4, epoch).contributions[0].directionToSource!, b = light(tree, 4, epoch + 50000 * 1000).contributions[0].directionToSource!;
  assert.equal(light(tree, 4, epoch).status, 'known');
  assert.ok(Math.abs(Math.hypot(a.x, a.y, a.z) - 1) < 1e-12);
  assert.ok(a.x * b.x + a.y * b.y + a.z * b.z < -0.999);
  assert.equal(light(tree, 999, epoch).status, 'unknown');
  // Source facts are cached per immutable tree revision: mutate a fresh tree.
  tree = buildHierarchy(system());
  tree.nodes.get(0)!.inferred = true;
  assert.equal(light(tree, 4, epoch).status, 'unknown');
  assert.equal(light(tree, 4, epoch).contributing, 0);
  tree = buildHierarchy(system());
  tree.nodes.get(0)!.scan.StarType = 'H';
  assert.equal(light(tree, 4, epoch).contributing, 0);
  assert.equal(light(tree, 4, epoch).totalBolometricWm2, 0);
});
