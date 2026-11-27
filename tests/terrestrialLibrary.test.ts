import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import {
  TERRESTRIAL_LIBRARY_CATALOG, TERRESTRIAL_MATERIALS, TERRESTRIAL_MATERIAL_IDS, TERRESTRIAL_COMPOSITES, hasCompleteTerrestrialLibrary,
  materialSuitability, suitableMaterials, terrestrialConditions, terrestrialMaterial
} from '../src/domain/terrestrialLibrary.ts';
import type { TerrestrialConditions } from '../src/domain/terrestrialLibrary.ts';
import { assessAtmosphere } from '../src/domain/atmosphereOptics.ts';
import {
  ammoniaVapourPressurePa, coldLatitudeDeg, equatorPoleContrastK, liquidAmmoniaPossible, recipeMaterialIds,
  surfaceWaterSupported, terrestrialRecipe, waterBoilingK, zonalTemperatureK
} from '../src/domain/terrestrialRecipe.ts';
import { bakeTerrestrial, prepareTile } from '../src/domain/terrestrialSurface.ts';
import type { BaseMaps, DetailTile } from '../src/domain/terrestrialSurface.ts';
import { decodePng } from '../src/domain/png.ts';
import { M3_PREVIEW_VARIANTS, reviewMaterialId } from '../src/domain/m3Preview.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { DEMO_SYSTEMS } from '../src/domain/demoGallery.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const ADDRESS = '3932277478106';
const planet = (id: number, scan: Record<string, unknown>): BodyRecord => ({ id, name: 'P' + id, kind: 'Planet', scan: { BodyID: id, ...scan } });
const ELW = (extra: Record<string, unknown> = {}) => planet(11, { PlanetClass: 'Earthlike body', SurfaceTemperature: 288, SurfacePressure: 101325,
  Atmosphere: 'Suitable for water-based life', AtmosphereType: 'EarthLike', SurfaceGravity: 9.8, Volcanism: '', ...extra });
const WW = (extra: Record<string, unknown> = {}) => planet(21, { PlanetClass: 'Water world', SurfaceTemperature: 292, SurfacePressure: 180000,
  Atmosphere: 'Carbon dioxide atmosphere', AtmosphereType: 'CarbonDioxide', Volcanism: '', ...extra });
const AW = (extra: Record<string, unknown> = {}) => planet(31, { PlanetClass: 'Ammonia world', SurfaceTemperature: 225, SurfacePressure: 400000,
  Atmosphere: 'Ammonia atmosphere', AtmosphereType: 'Ammonia', Volcanism: '', ...extra });
const conditions = (body: BodyRecord) => terrestrialConditions(body.scan) as TerrestrialConditions;

/** Synthetic RGBA tile (no licensed pixels): smooth pattern + flat normal. */
function syntheticTile(id: string, size = 32): DetailTile {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data.set([110 + ((i * 37) % 36), 160, 128 + ((i * 13) % 20) - 10, 128 + ((i * 7) % 20) - 10], i * 4);
  }
  return prepareTile(id, size, size, data);
}
const tilesFor = (ids: string[]) => new Map(ids.map(id => [id, syntheticTile(id)] as const));

test('library registry matches the committed builder recipe exactly (29 shared materials, catalog v2)', () => {
  const recipe = JSON.parse(readFileSync(new URL('../scripts/m3/terrestrial-library-recipes.json', import.meta.url), 'utf8'));
  assert.deepEqual(new Set(recipe.materials.map((m: { id: string }) => m.id)), new Set(TERRESTRIAL_MATERIAL_IDS));
  assert.equal(TERRESTRIAL_MATERIALS.length, 29);
  assert.equal(recipe.id, TERRESTRIAL_LIBRARY_CATALOG);
  for (const material of recipe.materials) assert.equal(terrestrialMaterial(material.id).acquiredFor, material.acquired_for);
  // 2:1 Quixel source keeps a 2:1 tile.
  assert.equal(terrestrialMaterial('dry_cracked_mud_xccibi1').aspect, 2);
});

test('catalog v2 additions are registered and serve Stage 3 geology zones', () => {
  const recipe = JSON.parse(readFileSync(new URL('../scripts/m3/terrestrial-library-recipes.json', import.meta.url), 'utf8'));
  const added = TERRESTRIAL_MATERIALS.filter(m => m.acquiredFor === 'Fab-Approved-2026-11-22');
  assert.equal(added.length, 7);
  assert.deepEqual(added.map(m => m.id), recipe.materials.slice(22).map((m: { id: string }) => m.id));
  for (const m of added) assert.ok(m.zones.length > 0, m.id + ' serves a geology zone');
});

test('materials are shared across classes by recorded conditions, not acquisition folder', () => {
  const earth = conditions(ELW({ Volcanism: 'minor rocky magma volcanism' }));
  const earthZones = new Set(['mountain', 'tundra', 'iceSheet', 'seaIce', 'volcanic', 'desert', 'evaporite'] as const);
  const usedFolders = new Set<string>();
  for (const zone of earthZones) for (const m of suitableMaterials(zone, earth)) usedFolders.add(m.acquiredFor);
  for (const folder of ['Rocky Barren', 'Icy Rocky', 'Dark Volcanic', 'Ammonia World', 'Earthlike', 'Water World']) {
    assert.ok(usedFolders.has(folder), 'Earth-like world can use ' + folder + ' materials');
  }
  // Ammonia worlds draw on rocky/icy/Earthlike materials too ...
  const ammonia = conditions(AW());
  const ammoniaFolders = new Set(['highland', 'mountain', 'frost', 'sediment'].flatMap(z => suitableMaterials(z as never, ammonia).map(m => m.acquiredFor)));
  assert.ok(ammoniaFolders.has('Rocky Barren') && ammoniaFolders.has('Icy Rocky') && ammoniaFolders.has('Earthlike'));
  // ... but never vegetation, and neither do Water worlds or airless rocks.
  for (const body of [AW(), WW(), planet(41, { PlanetClass: 'Rocky body', SurfaceTemperature: 300, Atmosphere: '' })]) {
    for (const zone of ['forest', 'grassland', 'savanna', 'wetland', 'tundra'] as const) {
      assert.ok(!suitableMaterials(zone, conditions(body)).some(m => m.substance === 'vegetation' || m.substance === 'grass'));
    }
  }
});

test('suitability rules: volcanic needs recorded silicate magma/heat; sediments need a fluid; unknown is not recorded', () => {
  const volcanic = terrestrialMaterial('volcanic_yh5pdjega'), clay = terrestrialMaterial('hard_clay_ground_vbwpeabo');
  assert.equal(materialSuitability(volcanic, 'volcanic', conditions(ELW())).ok, false);
  assert.equal(materialSuitability(volcanic, 'volcanic', conditions(ELW({ Volcanism: 'major rocky magma volcanism' }))).ok, true);
  // Stage 1: silicate vapour geysers and volatile volcanism are not volcanic rock.
  assert.equal(materialSuitability(volcanic, 'volcanic', conditions(ELW({ Volcanism: 'major silicate vapour geysers volcanism' }))).ok, false);
  assert.equal(materialSuitability(volcanic, 'volcanic', conditions(ELW({ Volcanism: 'major water geysers volcanism' }))).ok, false);
  assert.equal(materialSuitability(volcanic, 'mountain', conditions(planet(5, { PlanetClass: 'High metal content body', SurfaceTemperature: 300 }))).ok, true);
  const airless = conditions(planet(6, { PlanetClass: 'Rocky body', SurfaceTemperature: 300, Atmosphere: '' }));
  const unknown = conditions(planet(7, { PlanetClass: 'Rocky body', SurfaceTemperature: 300 }));
  const thin = conditions(planet(8, { PlanetClass: 'Rocky body', SurfaceTemperature: 300, Atmosphere: 'Thin carbon dioxide atmosphere' }));
  assert.equal(materialSuitability(clay, 'sediment', airless).ok, false);
  assert.equal(materialSuitability(clay, 'sediment', unknown).ok, false, 'missing atmosphere is not an atmosphere');
  assert.equal(materialSuitability(clay, 'sediment', thin).ok, true);
});

test('journal "magma" cryovolcanism is not lava', () => {
  assert.equal(conditions(ELW({ Volcanism: 'minor nitrogen magma volcanism' })).volcanism.substance, 'nitrogen');
  assert.equal(conditions(ELW({ Volcanism: 'major water magma volcanism' })).volcanism.family, 'volatile');
  assert.equal(conditions(ELW({ Volcanism: 'rocky magma volcanism' })).volcanism.family, 'silicateMagma');
  assert.equal(conditions(ELW({ Volcanism: '' })).volcanism.status, 'none');
  assert.equal(conditions(planet(9, { PlanetClass: 'Earthlike body' })).volcanism.status, 'absent');
});

test('phase and climate helpers follow their stated physics', () => {
  assert.ok(Math.abs(waterBoilingK(101325) - 373.15) < 1e-9);
  assert.ok(waterBoilingK(2 * 101325) > 390 && waterBoilingK(2 * 101325) < 396);
  assert.ok(Math.abs(ammoniaVapourPressurePa(239.82) - 101325) < 1e-6);
  assert.equal(liquidAmmoniaPossible(225, 4e5), true);
  assert.equal(liquidAmmoniaPossible(180, 4e5), false, 'below the triple point');
  assert.equal(liquidAmmoniaPossible(250, 5e4), false, 'boils at low pressure');
  assert.equal(liquidAmmoniaPossible(250, null), null, 'unknown pressure: no claim');
  // The zonal model preserves the recorded area-weighted mean.
  const A = equatorPoleContrastK(101325);
  let sum = 0, weight = 0;
  for (let i = 0; i < 2000; i++) { const lat = ((i + 0.5) / 2000 - 0.5) * Math.PI; sum += zonalTemperatureK(288, A, lat) * Math.cos(lat); weight += Math.cos(lat); }
  assert.ok(Math.abs(sum / weight - 288) < 0.01);
  assert.ok(equatorPoleContrastK(9e6) < A && equatorPoleContrastK(1e3) > A, 'denser air, smaller contrast');
  const edge = coldLatitudeDeg(288, A, 268)!;
  assert.ok(edge > 60 && edge < 75, 'Earth-like sea-ice edge ~67°, got ' + edge);
});

test('recipes state recorded vs illustrative facts and never invent missing ones', () => {
  const noTemp = terrestrialRecipe(planet(12, { PlanetClass: 'Earthlike body', Atmosphere: 'Suitable for water-based life' }), ADDRESS, true)!;
  assert.equal(noTemp.geography!.landIceK, null);
  assert.ok(noTemp.notes.recorded.some(n => /not recorded/.test(n)));
  const dryAmmonia = terrestrialRecipe(AW({ SurfacePressure: undefined }), ADDRESS, true)!;
  assert.equal(dryAmmonia.geography!.liquid, null);
  assert.ok(dryAmmonia.notes.derived.some(n => /phase UNKNOWN/.test(n)));
  assert.equal(dryAmmonia.geography!.ammoniaState, 'unknown');
  const wetAmmonia = terrestrialRecipe(AW(), ADDRESS, true)!;
  assert.equal(wetAmmonia.geography!.liquid, 'ammonia');
  const airlessWater = terrestrialRecipe(WW({ Atmosphere: 'No atmosphere', AtmosphereType: 'None' }), ADDRESS, true)!;
  assert.equal(airlessWater.clouds, null);
  // The atmosphere (scattering/limb) moved to M3 Priority 5: recorded airless -> none.
  assert.equal(assessAtmosphere(WW({ Atmosphere: 'No atmosphere', AtmosphereType: 'None' }).scan)!.optics, null);
  const ocean = terrestrialRecipe(WW(), ADDRESS, true)!;
  assert.equal(ocean.geography!.islandFraction, 0, 'no landmass without recorded evidence');
  assert.ok(terrestrialRecipe(WW({ Volcanism: 'minor rocky magma volcanism' }), ADDRESS, true)!.geography!.islandFraction > 0);
  // Stage 1: geysers (silicate vapour or volatile) build no landmass.
  assert.equal(terrestrialRecipe(WW({ Volcanism: 'minor silicate vapour geysers volcanism' }), ADDRESS, true)!.geography!.islandFraction, 0);
  assert.equal(terrestrialRecipe(WW({ Volcanism: 'major water geysers volcanism' }), ADDRESS, true)!.geography!.islandFraction, 0);
  assert.ok(Object.values(ocean.zones).flat().every(id => terrestrialMaterial(id!).substance !== 'vegetation'));
});

test('legacy classes keep the approved composite and only add recorded-condition overlays', () => {
  const warmAirless = terrestrialRecipe(planet(41, { PlanetClass: 'Rocky body', SurfaceTemperature: 300, Atmosphere: '', Volcanism: '' }), ADDRESS, true)!;
  assert.equal(warmAirless.mode, 'overlay');
  assert.equal(warmAirless.overlays.length, 0, 'no qualifying condition: unchanged composite');
  const cold = terrestrialRecipe(planet(41, { PlanetClass: 'Rocky body', SurfaceTemperature: 110, Atmosphere: '', Volcanism: '' }), ADDRESS, true)!;
  assert.deepEqual(cold.overlays.map(o => o.kind), ['frost']);
  assert.ok(cold.overlays[0].materials.every(id => ['snow', 'wetSnow', 'ice', 'frostDebris'].includes(terrestrialMaterial(id).substance)));
  const hmc = terrestrialRecipe(planet(42, { PlanetClass: 'High metal content body', SurfaceTemperature: 420, Atmosphere: 'Thin carbon dioxide atmosphere', AtmosphereType: 'CarbonDioxide', Volcanism: '' }), ADDRESS, true)!;
  // Stage 3: a recorded oxidising (CO2) atmosphere over rock below 500 K adds oxidised crust.
  assert.deepEqual(hmc.overlays.map(o => o.kind), ['sediment', 'oxidised']);
  // Clay/mud acquired for Ammonia worlds serve High Metal Content sediment.
  assert.ok(hmc.overlays[0].materials.some(id => ['clay', 'mud', 'soil', 'sand'].includes(terrestrialMaterial(id).substance)));
  const icy = terrestrialRecipe(planet(43, { PlanetClass: 'Icy body', SurfaceTemperature: 85, Atmosphere: 'Thin nitrogen atmosphere', AtmosphereType: 'Nitrogen', Volcanism: 'minor nitrogen magma volcanism' }), ADDRESS, true)!;
  // Nitrogen magma at 85 K: above N2's 63 K triple point, so no frost (Stage 1); on an
  // ice-crust body below 273 K the cryomagma resurfaces and fractures the crust (Stage 3).
  assert.deepEqual(icy.overlays.map(o => o.kind), ['sediment', 'smoothIce', 'fracture', 'ridge']);
  // Without the library nothing changes for legacy classes.
  assert.equal(terrestrialRecipe(planet(41, { PlanetClass: 'Rocky body', SurfaceTemperature: 110, Atmosphere: '' }), ADDRESS, false)!.overlays.length, 0);
});

test('approved composite selection is unchanged and comes from the shared registry', () => {
  assert.equal(M3_PREVIEW_VARIANTS, TERRESTRIAL_COMPOSITES);
  assert.deepEqual([...M3_PREVIEW_VARIANTS.hmc], ['hmc_charcoal_quixel_v01', 'hmc_copper_quixel_v01', 'hmc_slate_quixel_v01', 'hmc_ivory_quixel_v01']);
  assert.deepEqual([...M3_PREVIEW_VARIANTS.icy], ['icy_pale_quixel_v03', 'icy_dirty_quixel_v01']);
  for (let id = 0; id < 40; id++) {
    const body = planet(id, { PlanetClass: 'High metal content body', SurfaceTemperature: 400 });
    assert.equal(terrestrialRecipe(body, ADDRESS, true)!.composite, reviewMaterialId(body, ADDRESS));
  }
});

test('BASE mode is untouched; 2K mode routes Earth-like/Water/Ammonia to the composer', () => {
  for (const body of [ELW(), WW(), AW()]) {
    const appearance = classifyAppearance(body);
    assert.equal(surfaceRecipe(body, appearance, ADDRESS, 'original').terrestrial, null);
    const preview = surfaceRecipe(body, appearance, ADDRESS, 'm3-preview', false, false, false, false, true);
    assert.equal(preview.terrestrial?.mode, 'compose');
    assert.equal(preview.reviewMaterialId, null);
  }
});

test('bake is deterministic per identity, varies between bodies and honours coverage targets', () => {
  const recipe = terrestrialRecipe(ELW(), ADDRESS, true)!;
  const tiles = tilesFor(recipeMaterialIds(recipe));
  const a = bakeTerrestrial(recipe, tiles, null, { width: 128, height: 64 });
  const b = bakeTerrestrial(recipe, tiles, null, { width: 128, height: 64 });
  assert.deepEqual(a.albedo, b.albedo);
  assert.deepEqual(a.cloud, b.cloud);
  const other = bakeTerrestrial(terrestrialRecipe({ ...ELW(), id: 12 }, ADDRESS, true)!, tiles, null, { width: 128, height: 64 });
  assert.notDeepEqual(a.albedo, other.albedo, 'different BodyID, different world');
  // Liquid + sea ice covers ~the illustrative ocean fraction.
  const target = recipe.geography!.oceanFraction;
  assert.ok(Math.abs(a.stats.landFraction - (1 - target)) < 0.08, 'land ' + a.stats.landFraction + ' vs ' + (1 - target));
  for (const map of [a.albedo, a.normal, a.roughness]) assert.ok(map.every(v => Number.isFinite(v)));
  // Water world without recorded volcanism: no land at all.
  const ww = bakeTerrestrial(terrestrialRecipe(WW(), ADDRESS, true)!, new Map(), null, { width: 128, height: 64 });
  assert.equal(ww.stats.landFraction, 0);
});

test('no date-line seam: the first and last columns are as close as ordinary neighbours', () => {
  const recipe = terrestrialRecipe(AW(), ADDRESS, true)!;
  const width = 256, height = 128;
  const bake = bakeTerrestrial(recipe, tilesFor(recipeMaterialIds(recipe)), null, { width, height });
  let seam = 0, interior = 0;
  for (let row = 0; row < height; row++) for (let c = 0; c < 3; c++) {
    seam += Math.abs(bake.albedo[(row * width) * 4 + c] - bake.albedo[(row * width + width - 1) * 4 + c]);
    interior += Math.abs(bake.albedo[(row * width + 100) * 4 + c] - bake.albedo[(row * width + 101) * 4 + c]);
  }
  assert.ok(seam <= interior * 1.6 + height, 'seam ' + seam + ' vs interior ' + interior);
});

test('overlay bake reproduces the approved composite byte-for-byte outside overlay areas', () => {
  const recipe = terrestrialRecipe(planet(41, { PlanetClass: 'Rocky body', SurfaceTemperature: 100, Atmosphere: '', Volcanism: '' }), ADDRESS, true)!;
  const width = 128, height = 64;
  const rgb = new Uint8Array(width * height * 3).map((_, i) => (i * 29) % 251);
  const grey = new Uint8Array(width * height).map((_, i) => (i * 7) % 200);
  const base: BaseMaps = { width, height, albedo: rgb, albedoChannels: 3, normal: rgb.map(v => 100 + (v % 50)), normalChannels: 3, roughness: grey, roughnessChannels: 1 };
  const bake = bakeTerrestrial(recipe, tilesFor(recipeMaterialIds(recipe)), base, { width, height });
  assert.ok(bake.stats.overlayFraction > 0.01 && bake.stats.overlayFraction < 0.5);
  // Equatorial rows are far from the frost latitude: identical to the base (rows flipped).
  for (const row of [30, 31, 32, 33]) for (let col = 0; col < width; col++) {
    const baseIndex = (height - 1 - row) * width + col;
    for (let c = 0; c < 3; c++) assert.equal(bake.albedo[(row * width + col) * 4 + c], rgb[baseIndex * 3 + c]);
    assert.equal(bake.roughness[(row * width + col) * 4 + 1], grey[baseIndex]);
  }
});

test('every synthetic demo Earth-like, Water and Ammonia world gets a composed surface', () => {
  let count = 0;
  for (const system of DEMO_SYSTEMS) for (const body of system.bodies) {
    const klass = body.scan.PlanetClass;
    if (klass !== 'Earthlike body' && klass !== 'Water world' && klass !== 'Ammonia world') continue;
    const recipe = terrestrialRecipe(body, system.address, true);
    assert.equal(recipe?.mode, 'compose', body.name);
    count++;
  }
  assert.ok(count >= 3);
});

test('install-manifest gate requires every library material', () => {
  const materials = TERRESTRIAL_MATERIAL_IDS.map(id => ({ id }));
  assert.equal(hasCompleteTerrestrialLibrary({ schema: 1, catalog: 'm3-terrestrial-library-v2', materials }), true);
  assert.equal(hasCompleteTerrestrialLibrary({ schema: 1, catalog: 'm3-terrestrial-library-v2', materials: materials.slice(1) }), false);
  // A v1 install (the 22) is not a complete v2 library: reinstall falls back to procedural detail until then.
  assert.equal(hasCompleteTerrestrialLibrary({ schema: 1, catalog: 'm3-terrestrial-library-v1', materials: materials.slice(0, 22) }), false);
  assert.equal(hasCompleteTerrestrialLibrary({ schema: 1, catalog: 'other', materials }), false);
});

// --- PNG decoder (all five filter types, grey and RGBA) ----------------------

function encodePng(width: number, height: number, channels: 1 | 4, pixels: Uint8Array): Uint8Array {
  const stride = width * channels, raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const filter = y % 5;
    raw[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const v = pixels[y * stride + x];
      const a = x >= channels ? pixels[y * stride + x - channels] : 0, b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const predictor = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      raw[y * (stride + 1) + 1 + x] = (v - predictor) & 255;
    }
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); Buffer.from(data).copy(out, 8);
    return out; // CRC is not verified by the decoder.
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = channels === 4 ? 6 : 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())]);
}

test('PNG decoder is exact for every filter type (no premultiplication or colour management)', async () => {
  for (const channels of [1, 4] as const) {
    const width = 13, height = 11;
    const pixels = new Uint8Array(width * height * channels).map((_, i) => (i * 97 + (i >> 3) * 31) % 256);
    if (channels === 4) for (let i = 3; i < pixels.length; i += 4) pixels[i] = i % 7 === 0 ? 0 : pixels[i];
    const decoded = await decodePng(encodePng(width, height, channels, pixels));
    assert.equal(decoded.channels, channels);
    assert.deepEqual(decoded.data, pixels);
  }
  await assert.rejects(decodePng(new Uint8Array(40)), /Not a PNG/);
});

test('physically implausible pairings are excluded: ice never fills rock, soil or vegetation zones', () => {
  const warmZones = new Set(['mountain', 'highland', 'island', 'desert', 'forest', 'grassland', 'savanna', 'beach', 'lowland', 'sediment', 'volcanic']);
  for (const material of TERRESTRIAL_MATERIALS) {
    if (!['snow', 'wetSnow', 'ice'].includes(material.substance)) continue;
    assert.ok(material.zones.every(zone => !warmZones.has(zone)), material.id + ' zones ' + material.zones.join(','));
  }
});

test('ammonia worlds resolve four distinct recorded phase states', () => {
  const state = (extra: Record<string, unknown>) => terrestrialRecipe(AW(extra), ADDRESS, true)!.geography!.ammoniaState;
  assert.equal(state({}), 'liquid');                                       // 225 K, 4 atm
  assert.equal(state({ SurfaceTemperature: 290, SurfacePressure: 150000 }), 'dry'); // would boil
  assert.equal(state({ SurfaceTemperature: 182, SurfacePressure: 200000 }), 'frozen'); // warmest zone < 195.4 K
  assert.equal(state({ SurfaceTemperature: 182, SurfacePressure: undefined }), 'frozen', 'below the triple point no pressure is needed');
  assert.equal(state({ SurfacePressure: undefined }), 'unknown');
  assert.equal(state({ SurfaceTemperature: undefined }), 'unknown');
  // Only the liquid state draws liquid; the frozen state draws ice plains.
  const bake = (extra: Record<string, unknown>) => {
    const recipe = terrestrialRecipe(AW(extra), ADDRESS, true)!;
    return bakeTerrestrial(recipe, tilesFor(recipeMaterialIds(recipe)), null, { width: 128, height: 64 }).stats;
  };
  assert.ok(bake({}).liquidFraction > 0.05);
  for (const extra of [{ SurfaceTemperature: 290, SurfacePressure: 150000 }, { SurfacePressure: undefined }]) assert.equal(bake(extra).liquidFraction, 0);
  assert.ok(bake({ SurfaceTemperature: 182, SurfacePressure: 200000 }).iceFraction > 0.2);
});

test('airless or sub-triple-point "water" worlds draw no surface liquid and say why', () => {
  assert.equal(surfaceWaterSupported('none', null), false);
  assert.equal(surfaceWaterSupported('carbonDioxide', 300), false, 'below 611.657 Pa');
  assert.equal(surfaceWaterSupported('nitrogen', null), true, 'unknown pressure defers to the recorded class');
  const airless = terrestrialRecipe(WW({ SurfaceTemperature: 285, SurfacePressure: 0, Atmosphere: 'No atmosphere', AtmosphereType: 'None' }), ADDRESS, true)!;
  assert.equal(airless.geography!.waterState, 'crust');
  assert.equal(airless.geography!.liquid, null);
  assert.ok(airless.notes.derived.some(n => /CONTRADICTORY RECORD/.test(n) && /sublimate/.test(n)));
  assert.equal(airless.clouds, null);
  const stats = bakeTerrestrial(airless, new Map(), null, { width: 128, height: 64 }).stats;
  assert.equal(stats.liquidFraction, 0);
  assert.ok(stats.iceFraction > 0.99);
  assert.equal(terrestrialRecipe(WW(), ADDRESS, true)!.geography!.waterState, 'liquid');
});

test('clouds are mostly translucent with feathered margins, not opaque blocks', () => {
  const recipe = terrestrialRecipe(ELW(), ADDRESS, true)!;
  const cloud = bakeTerrestrial(recipe, new Map(), null, { width: 256, height: 128 }).cloud!;
  let thin = 0, opaque = 0, any = 0;
  for (let i = 3; i < cloud.length; i += 4) {
    const a = cloud[i] / 255;
    if (a > 0.05) any++;
    if (a > 0.05 && a < 0.6) thin++;
    if (a > 0.85) opaque++;
  }
  assert.ok(thin > opaque, 'translucent ' + thin + ' vs near-opaque ' + opaque);
  assert.ok(opaque / any < 0.35, 'near-opaque share ' + (opaque / any));
});

test('revised cloud morphology is deterministic across all three composed classes', () => {
  for (const body of [ELW(), WW(), AW()]) {
    const recipe = terrestrialRecipe(body, ADDRESS, true)!;
    const options = { width: 256, height: 128 };

    assert.ok(recipe.clouds);
    assert.ok(recipe.key.endsWith(':cloud-morphology-v1'));

    const first = bakeTerrestrial(
      recipe, new Map(), null, options
    );

    const second = bakeTerrestrial(
      recipe, new Map(), null, options
    );

    assert.ok(first.cloud);
    assert.deepEqual(first.cloud, second.cloud);

    // Different identities must produce different weather maps.
    const otherRecipe = terrestrialRecipe(
      {
        ...body,
        id: body.id + 100,
        scan: {
          ...body.scan,
          BodyID: body.id + 100
        }
      },
      ADDRESS,
      true
    )!;

    const other = bakeTerrestrial(
      otherRecipe, new Map(), null, options
    );

    assert.ok(other.cloud);
    assert.notDeepEqual(first.cloud, other.cloud);

    // Clouds retain clear gaps and translucent formations.
    let clear = 0;
    let thin = 0;
    let opaque = 0;

    for (let i = 3; i < first.cloud.length; i += 4) {
      const alpha = first.cloud[i] / 255;

      if (alpha <= 0.05) clear++;
      if (alpha > 0.05 && alpha < 0.6) thin++;
      if (alpha > 0.85) opaque++;
    }

    assert.ok(clear > 0, 'Clear atmospheric gaps');
    assert.ok(thin > opaque, 'Translucent cloud structure');

    // Disabling clouds must not change the underlying surface.
    const disabled = terrestrialRecipe(
      body, ADDRESS, true, { clouds: false }
    )!;

    assert.equal(disabled.clouds, null);
    assert.ok(!disabled.key.includes('cloud-morphology-v1'));

    const withoutClouds = bakeTerrestrial(
      disabled, new Map(), null, options
    );

    assert.equal(withoutClouds.cloud, null);
    assert.deepEqual(first.albedo, withoutClouds.albedo);
    assert.deepEqual(first.normal, withoutClouds.normal);
    assert.deepEqual(first.roughness, withoutClouds.roughness);
  }
});

test('cloud morphology preserves longitude continuity, latitude transitions and coverage response', () => {
  const options = { width: 512, height: 256 };

  for (const body of [ELW(), WW(), AW()]) {
    const recipe = terrestrialRecipe(body, ADDRESS, true)!;
    assert.ok(recipe.clouds);

    const baked = bakeTerrestrial(
      recipe, new Map(), null, options
    );

    assert.ok(baked.cloud);

    const cloud = baked.cloud;
    const w = baked.cloudWidth;
    const h = baked.cloudHeight;

    const alpha = (row: number, col: number) =>
      cloud[(row * w + col) * 4 + 3] / 255;

    const label = recipe.planetClass;

    assert.equal(cloud.length, w * h * 4);

    // Compare longitude wrapping against ordinary
    // horizontal pixel-to-pixel variation.
    let seam = 0;
    let interior = 0;

    let weightedAlpha = 0;
    let totalWeight = 0;

    const rowMeans: number[] = [];

    for (let row = 0; row < h; row++) {
      const latitude =
        ((row + 0.5) / h - 0.5) * Math.PI;

      const weight = Math.cos(latitude);

      seam += Math.abs(
        alpha(row, 0) - alpha(row, w - 1)
      );

      let rowSum = 0;

      for (let col = 0; col < w; col++) {
        const a = alpha(row, col);

        rowSum += a;
        weightedAlpha += a * weight;
        totalWeight += weight;

        if (col > 0) {
          interior += Math.abs(
            a - alpha(row, col - 1)
          );
        }
      }

      rowMeans.push(rowSum / w);
    }

    const seamMean = seam / h;
    const interiorMean = interior / (h * (w - 1));

    // Broad tolerance for naturally varying weather.
    assert.ok(
      seamMean <= interiorMean * 2.5 + 2 / 255,
      `${label}: longitude seam ${seamMean} vs ${interiorMean}`
    );

    // Guard against abrupt global latitude boundaries.
    // Local storms and natural latitude bands are allowed.
    for (let row = 1; row < h; row++) {
      assert.ok(
        Math.abs(rowMeans[row] - rowMeans[row - 1]) < 0.2,
        `${label}: abrupt latitude transition at row ${row}`
      );
    }

    // Reported cloud fraction is area-weighted opacity,
    // not simply the recipe's nominal coverage target.
    assert.ok(
      Math.abs(
        baked.stats.cloudFraction -
        weightedAlpha / totalWeight
      ) <= 1 / 255,
      `${label}: cloud fraction accounting`
    );

    // Increasing nominal coverage should increase
    // actual cloud opacity for the same weather field.
    const bakeCoverage = (coverage: number) =>
      bakeTerrestrial(
        {
          ...recipe,
          clouds: { ...recipe.clouds!, coverage }
        },
        new Map(),
        null,
        options
      ).stats.cloudFraction;

    const sparse = bakeCoverage(0.25);
    const extensive = bakeCoverage(0.75);

    assert.ok(
      sparse > 0 && extensive < 1,
      `${label}: bounded cloud fraction`
    );

    assert.ok(
      extensive > sparse,
      `${label}: increasing coverage increases cloud fraction`
    );
  }
});
