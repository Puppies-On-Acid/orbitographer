// Pre-M6 Stage 3: terrestrial geology (docs/development/pre-m6-terrestrial-geology-design.md §10).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  COMPOSITION_DEADBAND, COMPOSITION_LIMITS, COMPOSITION_REFERENCE, LINEAMENT_KIND, LINEAMENT_STRIDE, compositionVariation, geologySeed,
  iceLineaments, lavaFlowLobes, provinceCount, provinces
} from '../src/domain/terrestrialGeology.ts';
import type { Lineaments } from '../src/domain/terrestrialGeology.ts';
import { TERRESTRIAL_MATERIALS, materialSuitability, terrestrialConditions } from '../src/domain/terrestrialLibrary.ts';
import type { TerrestrialConditions, Zone } from '../src/domain/terrestrialLibrary.ts';
import { ICE_TECTONICS_MAX_K, OXIDISED_CRUST_MAX_K, recipeMaterialIds, terrestrialRecipe, decodedBaseBudget, productionDecodedBaseBudget, dedicatedRendererBytes } from '../src/domain/terrestrialRecipe.ts';
import type { TerrestrialRecipe } from '../src/domain/terrestrialRecipe.ts';
import {
  MAX_DECODED_TILES, bakeTerrestrial, boundTileCache, makeAntiTileSampler, makeDetailSampler, prepareTile, DecodedBaseCache, decodedBaseBytes
} from '../src/domain/terrestrialSurface.ts';
import type { BaseMaps, DetailSample, DetailTile } from '../src/domain/terrestrialSurface.ts';
import { applyTerrestrialComposition } from '../src/rendering/terrestrialMaterial.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';
import { buildBodyModelNotes } from '../src/rendering/bodyModelNotes.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { TERRESTRIAL_REVIEW_ADDRESS, terrestrialReviewSystem } from '../src/ui/terrestrialReviewFixture.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const ADDRESS = '3932277478106';
const planet = (id: number, scan: Record<string, unknown>): BodyRecord => ({ id, name: 'P' + id, kind: 'Planet', scan: { BodyID: id, ...scan } });
const airless = (cls: string, T: number, volcanism: string, extra: Record<string, unknown> = {}, id = 7) =>
  planet(id, { PlanetClass: cls, SurfaceTemperature: T, Atmosphere: '', AtmosphereType: 'None', Volcanism: volcanism, ...extra });
const recipe = (body: BodyRecord, address = ADDRESS) => terrestrialRecipe(body, address, true) as TerrestrialRecipe;
const kinds = (r: TerrestrialRecipe) => r.overlays.map(o => o.kind);
const notes = (r: TerrestrialRecipe) => [...r.notes.recorded, ...r.notes.derived, ...r.notes.illustrative].join('\n');
const comp = (ice: number, rock: number, metal: number) => ({ Composition: { Ice: ice, Rock: rock, Metal: metal } });
const MAGMA_LAYERS = ['lavaFlow', 'mafic', 'tephra'];
const V2 = TERRESTRIAL_MATERIALS.filter(m => m.acquiredFor === 'Fab-Approved-2026-11-22');
const CLASSES = ['Earthlike body', 'Water world', 'Ammonia world', 'Rocky body', 'Rocky ice body', 'Icy body', 'High metal content body', 'Metal rich body'];

// ---------------------------------------------------------------------------
// Composition (Option A)
// ---------------------------------------------------------------------------

test('composition variation is bounded, centred on the class reference and absent without a recorded Composition', () => {
  // Class median and missing data: no change.
  assert.equal(compositionVariation('hmc', { ice: 0, rock: 0.67, metal: COMPOSITION_REFERENCE.hmc.median }), null);
  assert.equal(compositionVariation('hmc', null), null);
  assert.equal(compositionVariation('metalRich', { ice: 0, rock: 0, metal: 1 }), null, 'the Metal-Rich mode (1.0) is the reference');
  for (const klass of ['earth', 'water', 'ammonia']) assert.equal(compositionVariation(klass, { ice: 0.1, rock: 0.6, metal: 0.3 }), null);
  // Inside the dead band: unchanged.
  const hmc = COMPOSITION_REFERENCE.hmc;
  assert.equal(compositionVariation('hmc', { ice: 0, rock: 0.67, metal: hmc.median + hmc.spread / 2 * COMPOSITION_DEADBAND * 0.9 }), null);
  // Extremes stay inside the documented limits.
  const L = COMPOSITION_LIMITS;
  const metalRich = compositionVariation('hmc', { ice: 0, rock: 0.6, metal: 0.39 })!;
  assert.ok(Math.abs(metalRich.albedo - (1 - L.metalDarken)) < 1e-12 && metalRich.albedo < 1, 'high metal darkens');
  assert.ok(metalRich.roughness < 1 && metalRich.roughness >= 1 - L.metalSmooth);
  const metalPoor = compositionVariation('hmc', { ice: 0, rock: 0.73, metal: 0.27 })!;
  assert.ok(metalPoor.albedo > 1 && metalPoor.albedo <= 1 + L.metalLighten && metalPoor.roughness === 1);
  const iceRich = compositionVariation('icy', { ice: 0.99, rock: 0.01, metal: 0 })!;
  assert.ok(iceRich.albedo > 1 && iceRich.albedo <= 1 + L.iceBrighten);
  const icePoor = compositionVariation('rockyIce', { ice: 0.11, rock: 0.7, metal: 0.19 })!;
  assert.ok(icePoor.albedo < 1 && icePoor.albedo >= 1 - L.iceDim);
});

test('composition never changes the bake: the overlay key and layers are identical, only the material factor differs', () => {
  const base = airless('High metal content body', 300, 'major rocky magma volcanism');
  const a = recipe(planet(7, { ...base.scan, ...comp(0, 0.67, COMPOSITION_REFERENCE.hmc.median) }));
  const b = recipe(planet(7, { ...base.scan, ...comp(0, 0.6, 0.39) }));
  assert.equal(a.key, b.key);
  assert.deepEqual(a.overlays, b.overlays);
  assert.equal(a.composition, null);
  assert.ok(b.composition && b.composition.albedo < 1);
  assert.match(notes(b), /Composition metal fraction 39\.0%.*class reference median 32\.9%/s);
  assert.doesNotMatch(notes(b), /Materials\[\] (is|are) used/);
  // Composed classes never carry a composition factor.
  assert.equal(recipe(planet(8, { PlanetClass: 'Earthlike body', SurfaceTemperature: 288, SurfacePressure: 101325,
    Atmosphere: 'Suitable for water-based life', AtmosphereType: 'EarthLike', Volcanism: '', ...comp(0, 0.5, 0.5) })).composition, null);
});

test('orrery and inspector apply the same material factor; unchanged bodies stay white', () => {
  const material = new THREE.MeshStandardMaterial();
  applyTerrestrialComposition(material, recipe(airless('Rocky body', 300, '', comp(0, 0.9, COMPOSITION_REFERENCE.rocky.median))), 1);
  assert.equal(material.color.getHex(), 0xffffff);
  assert.equal(material.roughness, 1);
  const tinted = recipe(airless('Rocky body', 300, '', comp(0, 0.75, 0.2)));
  applyTerrestrialComposition(material, tinted, 1);
  assert.ok(Math.abs(material.color.r - tinted.composition!.albedo) < 1e-6, 'linear factor');
  assert.ok(Math.abs(material.roughness - tinted.composition!.roughness) < 1e-12);
  // Both views read the factor from the one shared recipe.
  const system = terrestrialReviewSystem();
  const body = system.bodies.find(x => x.id === 73)!;
  const orrery = surfaceRecipe(body, classifyAppearance(body), TERRESTRIAL_REVIEW_ADDRESS, 'm3-preview', false, false, false, false, true).terrestrial!;
  assert.deepEqual(orrery.composition, terrestrialRecipe(body, TERRESTRIAL_REVIEW_ADDRESS, true)!.composition);
  assert.ok(orrery.composition, 'the review fixture includes a composition-varied body');
});

// ---------------------------------------------------------------------------
// Substance-based eligibility of the seven v2 materials, all eight classes
// ---------------------------------------------------------------------------

test('library-v2 materials follow substance rules across all eight classes', () => {
  const zoneOf: Record<string, Zone> = { mafic: 'mafic', ash: 'tephra', lavaFlow: 'lavaFlow', altered: 'altered', oxidisedCrust: 'oxidised', smoothIce: 'smoothIce' };
  const ok = (m: (typeof V2)[number], c: TerrestrialConditions) => materialSuitability(m, zoneOf[m.substance], c).ok;
  for (const cls of CLASSES) {
    const at = (scan: Record<string, unknown>) => terrestrialConditions({ PlanetClass: cls, SurfaceTemperature: 300, ...scan })!;
    const magma = at({ Volcanism: 'rocky magma volcanism' });
    const geysers = at({ Volcanism: 'major silicate vapour geysers volcanism', Atmosphere: 'Thin sulfur dioxide atmosphere', AtmosphereType: 'SulphurDioxide' });
    const none = at({ Volcanism: '', Atmosphere: '', AtmosphereType: 'None' });
    for (const m of V2) {
      if (m.substance === 'lavaFlow' || m.substance === 'ash') {
        assert.equal(ok(m, magma), true, cls + ' ' + m.id + ' with magma');
        assert.equal(ok(m, geysers), false, cls + ' ' + m.id + ': geysers are never magma or ash');
        assert.equal(ok(m, none), false);
      }
      if (m.substance === 'altered') {
        assert.equal(ok(m, magma), false, 'no sulphur without recorded sulphur evidence');
        assert.equal(ok(m, geysers), true, 'recorded SO2 atmosphere is sulphur evidence');
        assert.equal(ok(m, at({ Volcanism: 'sulphur dioxide magma volcanism' })), true);
      }
      if (m.substance === 'smoothIce') assert.equal(ok(m, none), cls === 'Icy body' || cls === 'Rocky ice body', cls);
      if (m.substance === 'oxidisedCrust') {
        assert.equal(ok(m, at({ Atmosphere: 'Thin oxygen atmosphere', AtmosphereType: 'Oxygen' })), true, cls);
        assert.equal(ok(m, none), cls === 'Earthlike body' || cls === 'Water world', cls + ' airless');
      }
      if (m.substance === 'mafic') assert.equal(ok(m, magma), true);
    }
  }
});

test('geology appears only from recorded conditions; unchanged controls bake nothing new', () => {
  // No volcanism, no atmosphere, no cold trap: still no overlay at all (approved composite).
  for (const cls of ['Rocky body', 'High metal content body', 'Metal rich body', 'Rocky ice body', 'Icy body']) {
    const r = recipe(airless(cls, 300, ''));
    assert.deepEqual(kinds(r), [], cls);
  }
  // Silicate vapour geysers: vents only (Stage 1 semantics), even with recorded sulphur dioxide.
  const vents = recipe(airless('Rocky body', 300, 'major silicate vapour geysers volcanism',
    { Atmosphere: 'Thin sulfur dioxide atmosphere', AtmosphereType: 'SulphurDioxide', SurfacePressure: 500 }));
  assert.ok(kinds(vents).includes('vent') && kinds(vents).every(k => !MAGMA_LAYERS.includes(k) && k !== 'altered'));
  // Magma with a recorded SO2 atmosphere: sparse altered ground; without it, none.
  assert.ok(kinds(recipe(airless('Rocky body', 400, 'rocky magma volcanism', { Atmosphere: 'Thin sulfur dioxide atmosphere',
    AtmosphereType: 'SulphurDioxide', SurfacePressure: 2000 }))).includes('altered'));
  assert.ok(!kinds(recipe(airless('Rocky body', 400, 'rocky magma volcanism'))).includes('altered'));
  // Nothing claims an eruption in progress.
  for (const r of [vents, recipe(airless('Metal rich body', 900, 'major metallic magma volcanism'))]) {
    assert.match(notes(r), /no vent locations, flow outlines, eruption rates or current activity/);
    assert.doesNotMatch(notes(r), /\b(erupting|active lava|molten surface)\b/i);
  }
});

test('ice-crust tectonics need an ice class, recorded volatile volcanism and a recorded mean below 273.16 K', () => {
  assert.deepEqual(kinds(recipe(airless('Icy body', 100, 'major water magma volcanism'))).slice(0, 3), ['smoothIce', 'fracture', 'ridge']);
  assert.deepEqual(kinds(recipe(airless('Rocky ice body', 150, 'water geysers volcanism'))).slice(0, 2), ['fracture', 'ridge']);
  assert.ok(!kinds(recipe(airless('Icy body', ICE_TECTONICS_MAX_K + 10, 'major water geysers volcanism'))).includes('fracture'), 'too warm');
  assert.ok(!kinds(recipe(airless('Rocky body', 120, 'minor water magma volcanism'))).includes('fracture'), 'not an ice class');
  assert.ok(!kinds(recipe(airless('Icy body', 100, ''))).includes('fracture'), 'no recorded volcanism');
  // Geysers never make smooth resurfaced plains.
  assert.ok(!kinds(recipe(airless('Icy body', 100, 'major water geysers volcanism'))).includes('smoothIce'));
});

test('oxidised crust needs rock, a recorded oxidising atmosphere and a recorded mean below 500 K', () => {
  const atm = (cls: string, T: number, type: string) => recipe(planet(9, { PlanetClass: cls, SurfaceTemperature: T, SurfacePressure: 1000,
    Atmosphere: 'Thin atmosphere', AtmosphereType: type, Volcanism: '' }));
  assert.ok(kinds(atm('High metal content body', 220, 'CarbonDioxide')).includes('oxidised'));
  assert.ok(kinds(atm('Rocky body', 260, 'Oxygen')).includes('oxidised'));
  assert.ok(!kinds(atm('Rocky body', OXIDISED_CRUST_MAX_K + 50, 'CarbonDioxide')).includes('oxidised'), 'hot basaltic surface');
  assert.ok(!kinds(atm('Rocky body', 260, 'Nitrogen')).includes('oxidised'), 'not an oxidant');
  assert.ok(!kinds(atm('Icy body', 200, 'CarbonDioxide')).includes('oxidised'), 'ice class');
  const o = atm('Rocky body', 260, 'Oxygen').overlays.find(x => x.kind === 'oxidised')!;
  assert.ok(o.color[0] > o.color[2] * 2, 'authored rust palette');
  assert.ok(o.antiTile);
});

// ---------------------------------------------------------------------------
// Determinism and identity
// ---------------------------------------------------------------------------

test('geology is deterministic from the exact decimal SystemAddress + BodyID (beyond 2^53)', () => {
  const body = airless('Rocky body', 350, 'major rocky magma volcanism', {}, 12);
  const big = '18446744073709551615', bigNext = '18446744073709551614';
  assert.deepEqual(recipe(body, big).overlays, recipe(structuredClone(body), big).overlays);
  assert.notDeepEqual(recipe(body, big).overlays, recipe(body, bigNext).overlays, 'adjacent 64-bit addresses differ');
  assert.notEqual(geologySeed(big, 12), geologySeed(bigNext, 12));
  assert.throws(() => geologySeed('1.5e19', 1));
  for (const [intensity, lo, hi] of [['minor', 1, 2], ['unspecified', 2, 3], ['major', 3, 5]] as const) {
    for (let s = 0; s < 40; s++) {
      const n = provinceCount(intensity, s * 7919, 'magma');
      assert.ok(n >= lo && n <= hi, intensity + ' ' + n);
    }
  }
  const caps = provinces(geologySeed(ADDRESS, 3), 'magma', 5, 12, 22);
  for (const p of caps) {
    assert.ok(Math.abs(Math.hypot(p.x, p.y, p.z) - 1) < 1e-5);
    assert.ok(Math.abs(p.y) <= Math.sin(70 * Math.PI / 180) + 1e-6, 'kept off the poles');
    assert.ok(p.radius >= 12 * Math.PI / 180 - 1e-6 && p.radius <= 22 * Math.PI / 180 + 1e-6);
  }
});

// ---------------------------------------------------------------------------
// Bake: relief, preservation, anti-tiling, tile memory
// ---------------------------------------------------------------------------

function syntheticTile(id: string, size = 32): DetailTile {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) data.set([110 + ((i * 37) % 36), 160, 128 + ((i * 13) % 20) - 10, 128 + ((i * 7) % 20) - 10], i * 4);
  return prepareTile(id, size, size, data);
}
const W = 256, H = 128;
const BASE: BaseMaps = { width: W, height: H, albedoChannels: 3, normalChannels: 3, roughnessChannels: 1,
  albedo: Uint8Array.from({ length: W * H * 3 }, (_, i) => 60 + ((i * 29) % 120)),
  normal: Uint8Array.from({ length: W * H * 3 }, (_, i) => (i % 3 === 2 ? 250 : 118 + ((i * 11) % 20))),
  roughness: Uint8Array.from({ length: W * H }, (_, i) => 150 + ((i * 7) % 80)) };

test('geology bakes keep untouched pixels byte-identical to the approved composite and add relief only inside layers', () => {
  for (const body of [airless('Rocky body', 350, 'major rocky magma volcanism'), airless('Icy body', 100, 'major water magma volcanism')]) {
    const r = recipe(body);
    const tiles = new Map(recipeMaterialIds(r).map(id => [id, syntheticTile(id)] as const));
    const bake = bakeTerrestrial(r, tiles, BASE, { width: W, height: H });
    let untouched = 0, changed = 0;
    for (let row = 0; row < H; row++) for (let col = 0; col < W; col++) {
      const o = (row * W + col) * 4, bi = ((H - 1 - row) * W + col) * 3;
      const same = bake.albedo[o] === BASE.albedo[bi] && bake.albedo[o + 1] === BASE.albedo[bi + 1] && bake.normal[o] === BASE.normal[bi];
      same ? untouched++ : changed++;
    }
    assert.ok(untouched > 0.3 * W * H && changed > 0.02 * W * H, r.planetClass + ' ' + untouched + '/' + changed);
    assert.ok(bake.stats.overlayFraction > 0.02 && bake.stats.overlayFraction < 0.9);
  }
});

test('anti-tiling keeps detail contrast and breaks the repeat', () => {
  const tile = syntheticTile('t', 64);
  const plain = makeDetailSampler(tile, 5), anti = makeAntiTileSampler(tile, 5);
  const s: DetailSample = { d: 1, r: 0, nx: 0, ny: 0 };
  const stats = (fn: typeof plain) => {
    let sum = 0, sq = 0, n = 0;
    for (let i = 0; i < 4000; i++) {
      const lat = Math.asin(((i * 0.6180339) % 1) * 2 - 1), lon = (i * 0.7548776 % 1) * Math.PI * 2;
      fn(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon), s);
      sum += s.d; sq += s.d * s.d; n++;
    }
    return Math.sqrt(sq / n - (sum / n) ** 2);
  };
  const ratio = stats(anti) / stats(plain);
  assert.ok(ratio > 0.8 && ratio < 1.25, 'variance-preserving blend, ratio ' + ratio);
});

test('worker tile memory is bounded LRU and never evicts the bake in flight', () => {
  const cache = new Map(Array.from({ length: 24 }, (_, i) => ['t' + i, i] as const));
  const keep = new Set(['t0', 't1', 't2']);
  const evicted = boundTileCache(cache, keep);
  assert.equal(cache.size, MAX_DECODED_TILES);
  assert.ok(['t0', 't1', 't2'].every(id => cache.has(id)), 'current recipe tiles kept');
  assert.deepEqual(evicted, ['t3', 't4', 't5', 't6', 't7', 't8', 't9', 't10']);
  // A recipe larger than the bound keeps all of its tiles.
  const big = new Map(Array.from({ length: 20 }, (_, i) => ['b' + i, i] as const));
  boundTileCache(big, new Set([...big.keys()]));
  assert.equal(big.size, 20);
});

// ---------------------------------------------------------------------------
// Inspector provenance
// ---------------------------------------------------------------------------

test('inspector notes keep recorded, derived and illustrative separate for every Stage 3 review body', () => {
  const system = terrestrialReviewSystem();
  const tree = buildHierarchy(system);
  const ids = system.bodies.filter(b => b.kind === 'Planet' && b.id >= 60).map(b => b.id);
  assert.ok(ids.length >= 16, 'Stage 3 review bodies present');
  const seen = new Set<string>();
  for (const id of ids) {
    const body = system.bodies.find(b => b.id === id)!;
    const r = terrestrialRecipe(body, TERRESTRIAL_REVIEW_ADDRESS, true)!;
    kinds(r).forEach(k => seen.add(k));
    assert.ok(r.notes.recorded.every(line => !/illustrative|extent|placement|province/i.test(line)), 'recorded lines are journal facts: ' + id);
    const note = buildBodyModelNotes({ body: tree.nodes.get(id)!, lightingTree: tree, systemAddress: TERRESTRIAL_REVIEW_ADDRESS, surfaceMode: 'm3-preview',
      simTime: Date.parse('2026-11-22T00:00:00Z'), planetDisplayMode: 'exploration', brownEnhanced: false, youngEnvironment: false,
      evolvedEnvironment: false, compactEffects: false, terrestrialLibrary: true }).find(n => n.id === 'terrain')!;
    for (const line of r.notes.derived) assert.ok(note.detail.includes('Derived: ' + line));
  }
  for (const k of ['lavaFlow', 'mafic', 'tephra', 'altered', 'oxidised', 'fracture', 'ridge', 'smoothIce', 'vent']) assert.ok(seen.has(k), 'gallery shows ' + k);
});

// ---------------------------------------------------------------------------
// Owner-review refinement: feature geometry (terrestrial-s3-4)
// ---------------------------------------------------------------------------

const segments = (net: Lineaments) => Array.from({ length: net.count }, (_, k) => Array.from(net.data.subarray(k * LINEAMENT_STRIDE, (k + 1) * LINEAMENT_STRIDE)));
/** Length-weighted axial alignment (0 = all orientations, 1 = all parallel) of segments relative to local east. */
function alignment(list: number[][]): number {
  let c = 0, s = 0, total = 0;
  for (const g of list) {
    const mx = (g[0] + g[3]) / 2, my = (g[1] + g[4]) / 2, mz = (g[2] + g[5]) / 2;
    const lat = Math.asin(my / Math.hypot(mx, my, mz)), lon = Math.atan2(mz, mx);
    const ex = g[3] - g[0], ey = g[4] - g[1], ez = g[5] - g[2], len = Math.hypot(ex, ey, ez);
    const e = -Math.sin(lon) * ex + Math.cos(lon) * ez;
    const n = -Math.sin(lat) * Math.cos(lon) * ex + Math.cos(lat) * ey - Math.sin(lat) * Math.sin(lon) * ez;
    const a = 2 * Math.atan2(n, e);
    c += Math.cos(a) * len; s += Math.sin(a) * len; total += len;
  }
  return Math.hypot(c, s) / total;
}

test('cryomagma ice tectonics are irregular branching networks, not a repeating global pattern', () => {
  const seed = geologySeed(ADDRESS, 9);
  const regions = provinces(seed, 'tectonicRegions', 3, 22, 42);
  const net = iceLineaments(seed, 'cryomagma', regions, []);
  assert.deepEqual(iceLineaments(seed, 'cryomagma', regions, []).data, net.data, 'deterministic');
  const list = segments(net);
  const kindsSeen = new Set(list.map(g => g[10]));
  for (const k of [LINEAMENT_KIND.ridge, LINEAMENT_KIND.doubleRidge, LINEAMENT_KIND.trough]) assert.ok(kindsSeen.has(k), 'kind ' + k);
  assert.ok(!kindsSeen.has(LINEAMENT_KIND.fissure), 'fissures belong to geysers');
  const widths = list.map(g => g[6]), heights = list.map(g => g[8]).filter(h => h > 0);
  assert.ok(Math.max(...widths) / Math.min(...widths) > 3, 'widths vary');
  assert.ok(Math.max(...heights) / Math.min(...heights) > 2, 'elevations vary');
  assert.ok(list.some(g => (g[8] > 0) !== (g[9] > 0)), 'broken (discontinuous) segments exist');
  assert.ok(alignment(list) < 0.5, 'no single global orientation: ' + alignment(list).toFixed(2));
  // Different regions deform differently: their own orientation statistics differ.
  const inRegion = (r: (typeof regions)[number]) => list.filter(g => Math.acos(Math.min(1, ((g[0] + g[3]) * r.x + (g[1] + g[4]) * r.y + (g[2] + g[5]) * r.z) /
    Math.hypot(g[0] + g[3], g[1] + g[4], g[2] + g[5]))) < r.radius * 0.6);
  const perRegion = regions.map(r => alignment(inRegion(r)));
  assert.ok(Math.max(...perRegion) - Math.min(...perRegion) > 0.05 || perRegion.some(a => a > alignment(list) + 0.1), 'regions differ: ' + perRegion.map(a => a.toFixed(2)));
});

test('geyser tectonics are fissure systems cutting older ridges; resurfaced plains bury cryomagma lineaments', () => {
  const seed = geologySeed(ADDRESS, 10);
  const regions = provinces(seed, 'tectonicRegions', 2, 22, 42);
  const geysers = segments(iceLineaments(seed, 'geysers', regions, []));
  const kindsSeen = new Set(geysers.map(g => g[10]));
  assert.ok(kindsSeen.has(LINEAMENT_KIND.fissure) && kindsSeen.has(LINEAMENT_KIND.ridge) && kindsSeen.has(LINEAMENT_KIND.trough));
  assert.ok(!kindsSeen.has(LINEAMENT_KIND.doubleRidge), 'no cryomagma double ridges');
  const plains = provinces(seed, 'smoothIce', 3, 10, 20);
  const buried = segments(iceLineaments(seed, 'cryomagma', regions, plains)).filter(g => plains.some(p =>
    Math.acos(Math.min(1, (g[0] * p.x + g[1] * p.y + g[2] * p.z) / Math.hypot(p.x, p.y, p.z))) < p.radius * 0.75));
  assert.ok(buried.every(g => g[8] === 0), 'no exposed lineament deep inside a resurfaced plain');
});

test('each body gets its own tectonic morphology from its exact identity', () => {
  const stats = ['9007199254799101', '9007199254799102', '3932277478106', '18014398509481984'].map(address => {
    const seed = geologySeed(address, 5);
    const list = segments(iceLineaments(seed, 'cryomagma', provinces(seed, 'tectonicRegions', 3, 22, 42), []));
    const doubles = list.filter(g => g[10] === LINEAMENT_KIND.doubleRidge).length / list.length;
    return { count: list.length, doubles, meanWidth: list.reduce((sum, g) => sum + g[6], 0) / list.length };
  });
  const spread = (values: number[]) => (Math.max(...values) - Math.min(...values)) / (values.reduce((a, b) => a + b) / values.length);
  assert.ok(spread(stats.map(s => s.count)) > 0.15, 'network density differs');
  assert.ok(spread(stats.map(s => s.doubles)) > 0.3, 'double-ridge share differs');
});

test('lava-flow lobes run coherently downslope and stack in emplacement order; metallic flows are fewer, broader and longer', () => {
  const seed = geologySeed(ADDRESS, 11);
  const caps = provinces(seed, 'magma', 3, 18, 30);
  const rocky = lavaFlowLobes(seed, caps, false), metallic = lavaFlowLobes(seed, caps, true);
  assert.deepEqual(lavaFlowLobes(seed, caps, false), rocky, 'deterministic');
  caps.forEach((cap, index) => {
    const own = rocky.filter(l => l.province === index && l.mantle === 0);
    assert.ok(own.length >= 13 && own.length <= 18, 'rocky lobe count');
    const plainsLobes = rocky.filter(l => l.province === index && l.mantle > 0);
    assert.ok(plainsLobes.length >= 6 && plainsLobes.every(l => l.age < Math.min(...own.map(o => o.age))), 'older, partly mantled plains lobes come first');
    const coherence = Math.hypot(own.reduce((s, l) => s + l.dx, 0), own.reduce((s, l) => s + l.dy, 0)) / own.length;
    assert.ok(coherence > 0.75, 'one regional flow direction per province: ' + coherence.toFixed(2));
    const all = rocky.filter(l => l.province === index);
    assert.deepEqual(all.map(l => l.age), [...all.map(l => l.age)].sort((a, b) => a - b), 'emplacement order');
    const metal = metallic.filter(l => l.province === index && l.mantle === 0);
    assert.ok(metal.length >= 5 && metal.length < own.length, 'metallic: fewer lobes');
    const mean = (list: typeof own, key: 'width' | 'length') => list.reduce((s, l) => s + l[key], 0) / list.length / cap.radius;
    assert.ok(mean(metal, 'width') > mean(own, 'width') && mean(metal, 'length') > mean(own, 'length'), 'metallic: broader, longer sheets');
  });
});


test('Issue #149: opt-in byte budgets, LRU recency, oversize inputs and disabled cache', async () => {
  for (const invalid of [undefined, null, '', '0', '16', '49', 24, ' 24 ']) assert.equal(decodedBaseBudget(invalid), 0);
  assert.equal(decodedBaseBudget('24'), 24 * 1024 * 1024);
  assert.equal(decodedBaseBudget('48'), 48 * 1024 * 1024);
  const bytes = decodedBaseBytes(BASE), cache = new DecodedBaseCache(2 * bytes);
  let decodes = 0;
  const load = async () => { decodes++; return structuredClone(BASE); };
  const a = await cache.load('a', 0, load);
  assert.equal(a.hit, false); assert.equal(a.retained, true);
  await cache.load('b', 0, load);
  const again = await cache.load('a', 0, load);
  assert.equal(again.hit, true); assert.equal(again.maps, a.maps);
  await cache.load('c', 0, load);
  assert.equal(cache.bytes, 2 * bytes); assert.equal(cache.entries, 2);
  assert.equal((await cache.load('b', 0, load)).hit, false);
  assert.equal(decodes, 4);
  const disabled = new DecodedBaseCache(0);
  assert.equal((await disabled.load('a', 0, load)).retained, false);
  assert.equal((await disabled.load('a', 0, load)).hit, false);
  assert.equal(disabled.bytes, 0);
  const small = new DecodedBaseCache(bytes - 1);
  assert.equal((await small.load('a', 0, load)).retained, false);
  assert.equal(small.entries, 0);
});

test('Issue #149: failed and malformed decode never cache; newer epoch rejects stale in-flight and queued inputs', async () => {
  const cache = new DecodedBaseCache(2 * decodedBaseBytes(BASE));
  await assert.rejects(cache.load('a', 0, async () => { throw new Error('decode failed'); }), /decode failed/);
  await assert.rejects(cache.load('a', 0, async () => ({ ...BASE, normal: new Uint8Array(0) })), /Invalid decoded/);
  assert.equal(cache.entries, 0);
  const current = await cache.load('a', 0, async () => structuredClone(BASE));
  assert.equal(current.retained, true);
  let finish!: (maps: BaseMaps) => void;
  const pending = cache.load('b', 0, () => new Promise(resolve => { finish = resolve; }));
  cache.advance(1);
  finish(structuredClone(BASE));
  assert.equal((await pending).retained, false);
  assert.equal(cache.entries, 0);
  const fresh = await cache.load('a', 1, async () => structuredClone(BASE));
  assert.equal(fresh.retained, true);
  const stale = await cache.load('a', 0, async () => structuredClone(BASE));
  assert.equal(stale.hit, false); assert.equal(stale.retained, false);
  assert.equal((await cache.load('a', 1, async () => { throw new Error('unexpected miss'); })).maps, fresh.maps);
});

test('Issue #149: reused decoded inputs remain unchanged and output is byte-identical for overlay and crater recipes', async () => {
  const cache = new DecodedBaseCache(decodedBaseBytes(BASE));
  const original = structuredClone(BASE);
  const input = await cache.load('composite', 0, async () => structuredClone(original));
  for (const id of [7, 8, 9]) {
    const r = recipe(airless('High metal content body', 300, 'major rocky magma volcanism', { SurfaceGravity: 9.81, Radius: 3000000 }, id));
    assert.equal(r.mode, 'overlay');
    assert.ok(r.craters);
    const tiles = new Map(recipeMaterialIds(r).map(id => [id, syntheticTile(id)] as const));
    const hit = await cache.load('composite', 0, async () => { throw new Error('unexpected miss'); });
    const fresh = bakeTerrestrial(r, tiles, structuredClone(original), { width: W, height: H });
    const reused = bakeTerrestrial(r, tiles, hit.maps, { width: W, height: H });
    assert.deepEqual(reused, fresh);
    assert.deepEqual(input.maps, original);
    assert.notEqual(reused.albedo.buffer, input.maps.albedo.buffer);
    assert.notEqual(reused.normal.buffer, input.maps.normal.buffer);
    assert.notEqual(reused.roughness.buffer, input.maps.roughness.buffer);
  }
});

test('Issue #149: production eligibility requires exact installed RAM and matched dedicated VRAM, never shared or an unused adapter', () => {
  const GiB = 2 ** 30, budget = 48 * 2 ** 20;
  const nvidia = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 (0x00002684) Direct3D11 vs_5_0 ps_5_0, D3D11)';
  const amd = 'ANGLE (AMD, AMD Radeon Graphics (0x0000164e) Direct3D11 vs_5_0 ps_5_0, D3D11)';
  const hardware = { installedRamBytes: 32 * GiB, adapters: [
    { vendorId: 0x10de, deviceId: 0x2684, dedicatedVideoBytes: 8 * GiB },
    { vendorId: 0x1002, deviceId: 0x164e, dedicatedVideoBytes: 512 * 2 ** 20 }
  ] };
  assert.equal(dedicatedRendererBytes(hardware, nvidia), 8 * GiB);
  assert.equal(productionDecodedBaseBudget(hardware, [nvidia]), budget);
  assert.equal(productionDecodedBaseBudget(hardware, [nvidia, nvidia]), budget);
  assert.equal(productionDecodedBaseBudget({ ...hardware, installedRamBytes: 32 * GiB - 1 }, [nvidia]), 0);
  assert.equal(productionDecodedBaseBudget({ ...hardware, installedRamBytes: null }, [nvidia]), 0);
  assert.equal(productionDecodedBaseBudget(hardware, [amd]), 0);
  assert.equal(productionDecodedBaseBudget(hardware, [nvidia, amd]), 0);
  assert.equal(productionDecodedBaseBudget(hardware, [nvidia, null]), 0);
  assert.equal(productionDecodedBaseBudget(hardware, []), 0);
  assert.equal(productionDecodedBaseBudget(null, [nvidia]), 0);
  assert.equal(productionDecodedBaseBudget({ ...hardware, adapters: null }, [nvidia]), 0);
  assert.equal(productionDecodedBaseBudget(hardware, ['ANGLE (Google, SwiftShader Device (0x00002684) Direct3D11, D3D11)']), 0);
  assert.equal(productionDecodedBaseBudget(hardware, ['ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11, D3D11)']), 0);
  const below = { ...hardware.adapters[0], dedicatedVideoBytes: 8 * GiB - 1 };
  assert.equal(productionDecodedBaseBudget({ ...hardware, adapters: [below] }, [nvidia]), 0);
  assert.equal(productionDecodedBaseBudget({ ...hardware, adapters: [...hardware.adapters, below] }, [nvidia]), 0);
});
