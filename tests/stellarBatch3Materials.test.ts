import test from 'node:test';
import assert from 'node:assert/strict';
import { stellarRecipe, stellarTextureKey } from '../src/domain/stellarAppearance.ts';
import { bakeStellarMap, stellarPixel, stellarSample } from '../src/domain/stellarSurface.ts';
import { stellarEffectRecipe } from '../src/domain/stellarEffects.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const ADDRESS = '18446744073709551615';
const star = (StarType: string, scan: Record<string, unknown> = {}, id = 1): BodyRecord => ({ id, name: 'Synthetic', kind: 'Star', scan: { StarType, ...scan } });
const tones = (map: Uint8Array) => Array.from(map.filter((_, i) => i % 4 === 0)).sort((a, b) => a - b);
const pct = (sorted: number[], p: number) => sorted[Math.floor(sorted.length * p)];

test('S-type: exact MS/S recipes in their own texture namespace, facts preserved', () => {
  for (const code of ['MS', 'S']) {
    const source = star(code, { SurfaceTemperature: 3150, Subclass: 4, Luminosity: 'III' }), before = structuredClone(source);
    const recipe = stellarRecipe(source, ADDRESS)!;
    assert.equal(recipe.family, code); assert.deepEqual(source, before);
    assert.equal(recipe.brownDwarf || recipe.youngStar || recipe.blackHole, false);
    assert.equal(recipe.facts.spectralDesignation, null);
    assert.equal(stellarTextureKey(recipe), 's-type-1:' + code + ':' + recipe.variant);
    assert.notEqual(recipe.seed, stellarRecipe(source, '18446744073709551614')!.seed);
    assert.notEqual(recipe.color, stellarRecipe(star(code, { SurfaceTemperature: 2600 }), ADDRESS)!.color, 'temperature-led');
    assert.equal(stellarRecipe(star(code), ADDRESS)!.facts.temperatureK, null);
    assert.equal(stellarEffectRecipe(recipe).loops, 0, 'no compact loop arcade on an extended giant');
  }
  assert.equal(stellarRecipe(star('SC'), ADDRESS), null, 'unsupported literal keeps legacy art');
});

test('S-type photospheres: seamless, deterministic, giant-celled and distinct from M and each other', () => {
  for (const code of ['MS', 'S'] as const) for (let variant = 0; variant < 3; variant++) {
    for (const v of [0, 0.3, 0.5, 0.77, 1]) assert.equal(stellarPixel(code, variant, 0, v), stellarPixel(code, variant, 1, v));
    for (const u of [0, 0.45]) for (const v of [0, 1]) assert.deepEqual(stellarSample(code, variant, u, v), stellarSample(code, variant, 0, v));
  }
  const ms = bakeStellarMap('MS', 0, 128, 64), s = bakeStellarMap('S', 0, 128, 64), m = bakeStellarMap('M', 0, 128, 64);
  assert.deepEqual(ms, bakeStellarMap('MS', 0, 128, 64));
  assert.notDeepEqual(ms, s); assert.notDeepEqual(ms, m); assert.notDeepEqual(ms, bakeStellarMap('MS', 1, 128, 64));
  assert.ok(ms.every((n, i) => i % 4 !== 3 || n === 255));
  // Giant convection: neighbouring texels are far more correlated than the M
  // dwarf's fine granulation (few large cells rather than many small ones).
  const roughness = (map: Uint8Array) => { let d = 0; for (let i = 0; i < map.length - 4; i += 4) d += Math.abs(map[i] - map[i + 4]); return d / (map.length / 4); };
  assert.ok(roughness(ms) < roughness(m) * 0.6, 'MS cells are much larger than M granules');
  // MS carries deeper molecular-opacity patches than S.
  assert.ok(pct(tones(ms), 0.1) < pct(tones(s), 0.1), 'MS absorption is deeper');
});

test('Carbon: six exact codes, own namespace, never confused with WC or M', () => {
  for (const code of ['CS', 'C', 'CN', 'CJ', 'CH', 'CHd']) {
    const source = star(code, { SurfaceTemperature: 2800 }), before = structuredClone(source);
    const recipe = stellarRecipe(source, ADDRESS)!;
    assert.equal(recipe.family, code); assert.deepEqual(source, before);
    assert.equal(stellarTextureKey(recipe), 'carbon-1:' + code + ':' + recipe.variant);
    assert.equal(recipe.facts.spectralDesignation, null);
    assert.equal(stellarEffectRecipe(recipe).loops, 0);
  }
  assert.equal(stellarRecipe(star('chd'), ADDRESS)!.family, 'CHd');
  assert.notEqual(stellarRecipe(star('WC'), ADDRESS)?.family, 'C', 'WC is not a carbon giant');
  // At the same recorded temperature, carbon chemistry still reads redder than M.
  const c = stellarRecipe(star('C', { SurfaceTemperature: 3000 }), ADDRESS)!.color, m = stellarRecipe(star('M', { SurfaceTemperature: 3000 }), ADDRESS)!.color;
  assert.ok(((c >> 8) & 255) < ((m >> 8) & 255), 'carbon suppresses green relative to M');
});

test('Carbon photospheres: seamless, deterministic, subtype-distinct (not recoloured copies)', () => {
  const codes = ['CS', 'C', 'CN', 'CJ', 'CH', 'CHd'] as const;
  for (const code of codes) for (let variant = 0; variant < 3; variant++) {
    for (const v of [0, 0.2, 0.5, 0.81, 1]) assert.equal(stellarPixel(code, variant, 0, v), stellarPixel(code, variant, 1, v));
    for (const v of [0, 1]) assert.deepEqual(stellarSample(code, variant, 0.6, v), stellarSample(code, variant, 0, v));
  }
  const maps = Object.fromEntries(codes.map(code => [code, bakeStellarMap(code, 0, 128, 64)]));
  for (let i = 0; i < codes.length; i++) for (let j = i + 1; j < codes.length; j++) assert.notDeepEqual(maps[codes[i]], maps[codes[j]], codes[i] + ' vs ' + codes[j]);
  assert.deepEqual(maps.CN, bakeStellarMap('CN', 0, 128, 64));
  assert.notDeepEqual(maps.C, bakeStellarMap('M', 0, 128, 64));
  // Molecular haze strength ordering: CN darkest, CHd lightest.
  const median = (code: string) => pct(tones(maps[code]), 0.5);
  assert.ok(median('CN') < median('C') && median('C') < median('CH') && median('CH') <= median('CHd') + 8);
  assert.ok(median('CS') > median('CN'));
});

test('Wolf–Rayet: five exact codes, own namespace, temperature-led blue-white, low-contrast wind base', async () => {
  const { WOLF_RAYET_WIND_EXTENT } = await import('../src/rendering/wolfRayetWind.ts');
  const { createStellarEffects } = await import('../src/rendering/stellarMaterial.ts');
  const THREE = await import('three');
  for (const code of ['W', 'WN', 'WNC', 'WC', 'WO']) {
    const source = star(code, { SurfaceTemperature: 60000, RotationPeriod: 2e5 }), before = structuredClone(source);
    const recipe = stellarRecipe(source, ADDRESS)!;
    assert.equal(recipe.family, code); assert.deepEqual(source, before);
    assert.equal(stellarTextureKey(recipe), 'wolf-rayet-1:' + code + ':' + recipe.variant);
    assert.ok((recipe.color & 255) >= ((recipe.color >> 16) & 255) - 10, code + ' is blue-white');
    const effects = createStellarEffects(recipe);
    assert.equal(effects.extent, WOLF_RAYET_WIND_EXTENT);
    const winds: InstanceType<typeof THREE.Mesh>[] = [];
    // Third pass B2: the display glow billboard is not a shell; exclude it here.
    effects.group.traverse(o => { if (o instanceof THREE.Mesh && !(o.material as InstanceType<typeof THREE.Material>).customProgramCacheKey().startsWith('stellar-glow')) winds.push(o); });
    assert.equal(winds.length, 1, 'one ray-marched wind volume: no nested shells, no generic corona');
    for (const mesh of winds) {
      const m = mesh.material as InstanceType<typeof THREE.MeshBasicMaterial>;
      assert.equal(m.depthTest, true); assert.equal(m.depthWrite, false);
      assert.equal(m.blending, THREE.CustomBlending); assert.equal(m.blendSrc, THREE.OneFactor); assert.equal(m.blendDst, THREE.OneMinusSrcAlphaFactor);
    }
    effects.setDetail(60);
    assert.ok(winds.every(w => w.visible));
    // Gated by the wind's OWN projected radius (2.6 R), not the photosphere's:
    // a 1.5 px REAL-size star still shows a ~4 px wind; below 3 px it hides.
    effects.setDetail(1.5); assert.ok(winds.every(w => w.visible), 'resolvable wind around a sub-LOD photosphere');
    effects.setDetail(0.5); assert.ok(winds.every(w => !w.visible), 'unresolvable wind is not drawn');
    effects.setDetail(60);
    let freed = 0; const owned = new Set<unknown>();
    for (const w of winds) { owned.add(w.material); owned.add(w.geometry); }
    for (const r of owned) (r as { addEventListener: (e: string, f: () => void) => void }).addEventListener('dispose', () => freed++);
    effects.dispose(); assert.equal(freed, owned.size);
  }
  // Wind flow phase: repeatable on seek, advancing in time, settled at extreme warp.
  const { createWolfRayetWind } = await import('../src/rendering/wolfRayetWind.ts');
  const wind = createWolfRayetWind(stellarRecipe(star('WN'), ADDRESS)!, 0xb2c0ff);
  const cam = new THREE.PerspectiveCamera(); cam.position.set(0, 0, 30); cam.updateMatrixWorld();
  const phaseAt = (utc: number, motion = 1) => { wind.update(cam, 1, 400, utc, motion); return wind.uniforms.volCycle.value; };
  assert.equal(phaseAt(1.7e12), phaseAt(1.7e12)); assert.notEqual(phaseAt(1.7e12), phaseAt(1.7e12 + 3.6e6));
  assert.equal(phaseAt(1.7e12, 0), 0); assert.ok(Number.isFinite(phaseAt(NaN)));
  // M5 Package C: the fine-grained winds sample more densely when large on screen (36); LOD below unchanged.
  assert.equal(wind.uniforms.volSteps.value, 36); wind.update(cam, 1, 8, 1.7e12); assert.equal(wind.uniforms.volSteps.value, 8, 'step LOD');
  cam.position.set(0, 0, 1.5); cam.updateMatrixWorld(); wind.update(cam, 1, 400, 1.7e12);
  // One DoubleSide program; inside the volume only back faces march (no program switch).
  assert.equal(wind.material.side, THREE.DoubleSide);
  assert.equal(wind.uniforms.volInsideView.value, 1, 'camera inside the wind volume still renders it');
  wind.dispose();
  const hot = stellarRecipe(star('WO', { SurfaceTemperature: 150000 }), ADDRESS)!.color, cooler = stellarRecipe(star('WO', { SurfaceTemperature: 30000 }), ADDRESS)!.color;
  assert.notEqual(hot, cooler, 'temperature-led');
});

test('Wolf–Rayet photospheres: seamless, deterministic, smooth wind base, subtype-distinct', () => {
  const codes = ['W', 'WN', 'WNC', 'WC', 'WO'] as const;
  for (const code of codes) for (let variant = 0; variant < 3; variant++) {
    for (const v of [0, 0.3, 0.5, 0.9, 1]) assert.equal(stellarPixel(code, variant, 0, v), stellarPixel(code, variant, 1, v));
  }
  const maps = Object.fromEntries(codes.map(code => [code, bakeStellarMap(code, 0, 128, 64)]));
  for (let i = 0; i < codes.length; i++) for (let j = i + 1; j < codes.length; j++) assert.notDeepEqual(maps[codes[i]], maps[codes[j]]);
  const spread = (code: string) => pct(tones(maps[code]), 0.95) - pct(tones(maps[code]), 0.05);
  const carbonSpread = pct(tones(bakeStellarMap('CN', 0, 128, 64)), 0.95) - pct(tones(bakeStellarMap('CN', 0, 128, 64)), 0.05);
  for (const code of codes) assert.ok(spread(code) < carbonSpread * 0.7, code + ' is a smooth hot wind base, not convective');
  assert.ok(spread('WO') < spread('WN'), 'WO smoothest');
});

test('CH/CHd: soft irregular convection without a lattice of thin intersecting lines', () => {
  // Fraction of texels darker than both neighbours along an axis by >10/255:
  // the signature of thin cell-boundary lines. The previous lattice measured
  // 0.0048 (CH) / 0.0024 (CHd) at this resolution.
  const lineFraction = (code: 'CH' | 'CHd') => {
    const w = 512, h = 256, m = bakeStellarMap(code, 0, w, h);
    let c = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const v = m[(y * w + x) * 4], l = m[(y * w + x - 1) * 4], r = m[(y * w + x + 1) * 4], u = m[((y - 1) * w + x) * 4], d = m[((y + 1) * w + x) * 4];
      if ((l - v > 10 && r - v > 10) || (u - v > 10 && d - v > 10)) c++;
    }
    return c / (w * h);
  };
  for (const code of ['CH', 'CHd'] as const) {
    assert.ok(lineFraction(code) < 0.0015, code + ' lattice lines removed');
    for (const v of [0, 0.4, 1]) assert.equal(stellarPixel(code, 1, 0, v), stellarPixel(code, 1, 1, v));
    assert.deepEqual(bakeStellarMap(code, 2, 64, 32), bakeStellarMap(code, 2, 64, 32));
  }
  // Temperature-led colour and identity unchanged by the surface refinement.
  assert.notEqual(stellarRecipe(star('CH', { SurfaceTemperature: 4300 }), ADDRESS)!.color, stellarRecipe(star('CHd', { SurfaceTemperature: 5800 }), ADDRESS)!.color);
});
