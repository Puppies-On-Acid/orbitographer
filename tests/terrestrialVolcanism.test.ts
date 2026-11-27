// Pre-M6 Stage 1: recorded volcanism and volatile deposit stability
// (docs/development/pre-m6-terrestrial-geology-design.md, Stage 1 section).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  VACUUM_STABLE_PA, VACUUM_UNSTABLE_PA, VOLATILES, parseVolcanism, sublimationPressurePa,
  sublimationTemperatureK, volatileDepositStability
} from '../src/domain/volcanism.ts';
import type { Volatile } from '../src/domain/volcanism.ts';
import { materialSuitability, terrestrialConditions, terrestrialMaterial } from '../src/domain/terrestrialLibrary.ts';
import type { TerrestrialConditions } from '../src/domain/terrestrialLibrary.ts';
import { TERRESTRIAL_ART_VERSION, recipeMaterialIds, seeded, terrestrialRecipe, terrestrialSummary } from '../src/domain/terrestrialRecipe.ts';
import type { Overlay, TerrestrialRecipe } from '../src/domain/terrestrialRecipe.ts';
import { bakeTerrestrial, prepareTile } from '../src/domain/terrestrialSurface.ts';
import type { BaseMaps, DetailTile } from '../src/domain/terrestrialSurface.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';
import { buildBodyModelNotes } from '../src/rendering/bodyModelNotes.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { TERRESTRIAL_REVIEW_ADDRESS, terrestrialReviewSystem } from '../src/ui/terrestrialReviewFixture.ts';
import type { BodyRecord } from '../src/domain/types.ts';

const ADDRESS = '3932277478106';
const planet = (id: number, scan: Record<string, unknown>): BodyRecord => ({ id, name: 'P' + id, kind: 'Planet', scan: { BodyID: id, ...scan } });
const airless = (cls: string, T: number | undefined, volcanism: unknown, id = 7) =>
  planet(id, { PlanetClass: cls, ...(T === undefined ? {} : { SurfaceTemperature: T }), Atmosphere: '', AtmosphereType: 'None',
    ...(volcanism === undefined ? {} : { Volcanism: volcanism }) });
const recipe = (body: BodyRecord) => terrestrialRecipe(body, ADDRESS, true) as TerrestrialRecipe;
/** The phase-gated deposit or resurfacing layer (Stage 1 semantics); Stage 3 tectonic/geology layers are separate. */
const DEPOSIT_KINDS = new Set(['volcanicRock', 'vent', 'cryovolcanic', 'resurfacing']);
const volcanicOverlay = (r: TerrestrialRecipe): Overlay | undefined => r.overlays.find(o => DEPOSIT_KINDS.has(o.kind));
const MAGMA_KINDS = new Set(['lavaFlow', 'mafic', 'tephra', 'volcanicRock']);
const allNotes = (r: TerrestrialRecipe) => [...r.notes.recorded, ...r.notes.derived, ...r.notes.illustrative].join('\n');
const substances = (ids: string[]) => ids.map(id => terrestrialMaterial(id).substance);

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

test('parser: the documented journal vocabulary keeps intensity, mechanism and substance', () => {
  const cases: Array<[string, string, string, string, string]> = [
    // raw, intensity, mechanism, substance, family
    ['major silicate vapour geysers volcanism', 'major', 'geysers', 'silicate', 'silicateVapour'],
    ['minor silicate vapour geysers volcanism', 'minor', 'geysers', 'silicate', 'silicateVapour'],
    ['silicate vapour geysers volcanism', 'unspecified', 'geysers', 'silicate', 'silicateVapour'],
    ['major rocky magma volcanism', 'major', 'magma', 'rocky', 'silicateMagma'],
    ['minor metallic magma volcanism', 'minor', 'magma', 'metallic', 'silicateMagma'],
    ['silicate magma volcanism', 'unspecified', 'magma', 'silicate', 'silicateMagma'],
    ['major water geysers volcanism', 'major', 'geysers', 'water', 'volatile'],
    ['water magma volcanism', 'unspecified', 'magma', 'water', 'volatile'],
    ['minor carbon dioxide geysers volcanism', 'minor', 'geysers', 'carbonDioxide', 'volatile'],
    ['minor nitrogen magma volcanism', 'minor', 'magma', 'nitrogen', 'volatile'],
    ['minor methane magma volcanism', 'minor', 'magma', 'methane', 'volatile'],
    ['minor ammonia magma volcanism', 'minor', 'magma', 'ammonia', 'volatile'],
    ['ammonia geysers volcanism', 'unspecified', 'geysers', 'ammonia', 'volatile'],
    ['methane geysers volcanism', 'unspecified', 'geysers', 'methane', 'volatile'],
    ['nitrogen geysers volcanism', 'unspecified', 'geysers', 'nitrogen', 'volatile'],
    ['sulphur dioxide magma volcanism', 'unspecified', 'magma', 'sulphurDioxide', 'volatile'],
    ['helium geysers volcanism', 'unspecified', 'geysers', 'helium', 'noDeposit'],
    // Case and suffix variants (the original Asterion demo writes this form).
    ['Minor Silicate Vapour Geysers', 'minor', 'geysers', 'silicate', 'silicateVapour'],
    ['  MAJOR  Rocky   Magma Volcanism ', 'major', 'magma', 'rocky', 'silicateMagma'],
    ['sulfur dioxide magma volcanism', 'unspecified', 'magma', 'sulphurDioxide', 'volatile']
  ];
  for (const [raw, intensity, mechanism, substance, family] of cases) {
    const v = parseVolcanism(raw);
    assert.deepEqual([v.status, v.intensity, v.mechanism, v.substance, v.family], ['present', intensity, mechanism, substance, family], raw);
    assert.equal(v.raw, raw, 'original string preserved');
  }
  // Unspecified intensity is not minor.
  assert.notEqual(parseVolcanism('water geysers volcanism').intensity, parseVolcanism('minor water geysers volcanism').intensity);
});

test('parser: absent, explicit none and unrecognised are distinct; nothing defaults to rocky magma', () => {
  assert.equal(parseVolcanism(undefined).status, 'absent');
  assert.equal(parseVolcanism(42).status, 'absent');
  for (const none of ['', 'No volcanism', '  none ']) assert.equal(parseVolcanism(none).status, 'none', JSON.stringify(none));
  for (const odd of ['major quartz geysers volcanism', 'rocky geysers volcanism', 'helium magma volcanism', 'volcanism',
    'major silicate vapour magma volcanism', 'magma volcanism', 'major water volcanism']) {
    const v = parseVolcanism(odd);
    assert.equal(v.status, 'unrecognised', odd);
    assert.equal(v.family, null, odd + ' has no deposit family');
    assert.equal(v.raw, odd);
  }
  const partial = parseVolcanism('major water volcanism');
  assert.deepEqual([partial.intensity, partial.mechanism, partial.substance], ['major', 'unknown', 'water']);
});

// ---------------------------------------------------------------------------
// Volatile stability model
// ---------------------------------------------------------------------------

test('stability model: Clausius-Clapeyron anchors and documented thresholds', () => {
  for (const volatile of Object.keys(VOLATILES) as Volatile[]) {
    const c = VOLATILES[volatile];
    assert.ok(Math.abs(sublimationPressurePa(volatile, c.tripleK) / c.triplePa - 1) < 1e-12, volatile + ' passes its triple point');
    assert.ok(Math.abs(sublimationPressurePa(volatile, sublimationTemperatureK(volatile, 1e-9)) / 1e-9 - 1) < 1e-9);
  }
  // CO2 sublimes at ~194.7 K under 1 atm (check of the enthalpy choice).
  assert.ok(Math.abs(sublimationTemperatureK('carbonDioxide', 101325) - 194.7) < 1.5);
  // Water ice: vacuum-stable at the lunar cold-trap scale (~110 K), unstable well before 150 K.
  const stableK = sublimationTemperatureK('water', VACUUM_STABLE_PA), unstableK = sublimationTemperatureK('water', VACUUM_UNSTABLE_PA);
  assert.ok(stableK > 108 && stableK < 118, 'water stable threshold ' + stableK);
  assert.ok(unstableK > 130 && unstableK < 142, 'water unstable threshold ' + unstableK);
  const airlessAt = (volatile: Volatile, T: number | null) =>
    volatileDepositStability(volatile, { temperatureK: T, pressurePa: null, atmosphere: 'none', coldestK: null }).state;
  assert.equal(airlessAt('water', 90), 'stable');
  assert.equal(airlessAt('water', 125), 'uncertain');
  assert.equal(airlessAt('water', 160), 'unstable');
  assert.equal(airlessAt('water', 300), 'unstable', 'above the triple point');
  assert.equal(airlessAt('water', null), 'unknown');
  assert.equal(airlessAt('nitrogen', 85), 'unstable', 'above the 63 K N2 triple point');
  // A matching atmosphere: frost condenses when p_sat(T) <= recorded pressure.
  const n2 = (P: number) => volatileDepositStability('nitrogen', { temperatureK: 40, pressurePa: P, atmosphere: 'nitrogen', coldestK: 30 }).state;
  assert.equal(n2(10), 'stable');
  assert.equal(n2(0.5), 'uncertain', 'only the coldest zonal latitude condenses');
  assert.equal(n2(1e-4), 'unstable');
  const co2 = volatileDepositStability('carbonDioxide', { temperatureK: 150, pressurePa: 100000, atmosphere: 'carbonDioxide', coldestK: 124 });
  assert.equal(co2.state, 'stable');
  // Another atmosphere: partial pressure unknown -> uncertain, never invented stable.
  assert.equal(volatileDepositStability('water', { temperatureK: 200, pressurePa: 100000, atmosphere: 'nitrogen', coldestK: 174 }).state, 'uncertain');
  // Atmosphere not recorded: an unstable vacuum result is only uncertain.
  assert.equal(volatileDepositStability('water', { temperatureK: 160, pressurePa: null, atmosphere: null, coldestK: null }).state, 'uncertain');
});

// ---------------------------------------------------------------------------
// Deposit selection on the approved composites
// ---------------------------------------------------------------------------

test('silicate vapour geysers: clustered vent deposits, never lava, field count follows recorded intensity', () => {
  const minor = recipe(airless('High metal content body', 400, 'minor silicate vapour geysers volcanism'));
  const plain = recipe(airless('High metal content body', 400, 'silicate vapour geysers volcanism'));
  const major = recipe(airless('High metal content body', 400, 'major silicate vapour geysers volcanism'));
  for (const r of [minor, plain, major]) {
    const o = volcanicOverlay(r)!;
    assert.equal(o.kind, 'vent');
    assert.ok(r.overlays.every(x => !MAGMA_KINDS.has(x.kind) && x.kind !== 'altered'), 'no flows, mafic plains, ash or sulphur');
    assert.equal(o.pattern?.type, 'ventField');
    assert.ok(!substances(o.materials).includes('volcanic'), 'vent deposits do not reuse the volcanic-rock tiles');
    assert.ok(o.color[0] > 0.5 && Math.abs(o.color[0] - o.color[2]) < 0.1, 'pale, neutral: no sulphur yellow');
    assert.doesNotMatch(allNotes(r), /sulphur deposit|active eruption is|erupting/i);
    assert.match(allNotes(r), /not lava/);
    assert.match(allNotes(r), /no vent locations, flow outlines, eruption rates or current activity/);
  }
  const fields = (r: TerrestrialRecipe) => (volcanicOverlay(r)!.pattern as { provinces: unknown[] }).provinces.length;
  assert.ok(fields(minor) >= 1 && fields(minor) <= 2);
  assert.ok(fields(plain) >= 2 && fields(plain) <= 3);
  assert.ok(fields(major) >= 3 && fields(major) <= 5);
  // The ex-lava volcanic tiles are not eligible from silicate vapour geysers alone.
  const rockyVapour = recipe(airless('Rocky body', 300, 'major silicate vapour geysers volcanism'));
  assert.equal(materialSuitability(terrestrialMaterial('volcanic_yh5pdjega'), 'volcanic', rockyVapour.conditions).ok, false);
});

test('rocky, silicate and metallic magma keep solidified volcanic rock (Stage 3: flow provinces on mafic plains)', () => {
  for (const v of ['rocky magma volcanism', 'metallic magma volcanism', 'silicate magma volcanism']) {
    const r = recipe(airless('Rocky body', 320, v, 31));
    const kinds = r.overlays.map(o => o.kind);
    assert.ok(kinds.includes('lavaFlow') && kinds.includes('mafic'), v);
    assert.equal(kinds.includes('tephra'), !v.startsWith('metallic'), v + ': tephra only for rocky/silicate magma');
    const flows = r.overlays.find(o => o.kind === 'lavaFlow')!;
    assert.ok(substances(flows.materials).every(s => s === 'lavaFlow'));
    assert.match(allNotes(r), /not an active eruption/);
  }
  const count = (v: string) => (recipe(airless('Metal rich body', 600, v, 33)).overlays.find(o => o.kind === 'lavaFlow')!.pattern as { provinces: unknown[] }).provinces.length;
  assert.ok(count('minor metallic magma volcanism') <= 2 && count('major metallic magma volcanism') >= 3);
});

test('water magma and geysers: bright frost only where water ice persists', () => {
  const icyColdRecipe = recipe(airless('Icy body', 90, 'major water geysers volcanism'));
  const icyCold = volcanicOverlay(icyColdRecipe)!;
  assert.deepEqual([icyCold.kind, icyCold.stability, icyCold.baseTint], ['cryovolcanic', 'stable', 0.15]);
  // Stage 3: geysers fracture the ice crust but never resurface it with plains.
  assert.deepEqual(icyColdRecipe.overlays.map(o => o.kind), ['fracture', 'ridge', 'cryovolcanic']);
  const icyMid = recipe(airless('Icy body', 125, 'water geysers volcanism'));
  const mid = volcanicOverlay(icyMid)!;
  assert.deepEqual([mid.kind, mid.stability], ['cryovolcanic', 'uncertain']);
  assert.ok(mid.baseTint >= 0.5, 'uncertain deposits are muted');
  assert.equal(mid.coverage, (0.08 + seeded(icyMid.seed, 322) * 0.08) * 0.5, 'uncertain deposits are sparse');
  assert.match(allNotes(icyMid), /persistence uncertain/);
  // 300 K rocky planet with water volcanism: no fresh white ice.
  const warmMagma = recipe(airless('Rocky body', 300, 'minor water magma volcanism'));
  const resurfaced = volcanicOverlay(warmMagma)!;
  assert.equal(resurfaced.kind, 'resurfacing');
  assert.ok(!substances(resurfaced.materials).some(s => s === 'snow' || s === 'ice' || s === 'frostDebris'), 'no ice structure on a warm rocky world');
  assert.ok(resurfaced.baseTint >= 0.8, 'resurfacing keeps the composite colour (no white deposit)');
  assert.match(allNotes(warmMagma), /No fresh frost/);
  assert.match(allNotes(warmMagma), /triple point/);
  const warmGeysers = recipe(airless('Rocky body', 300, 'major water geysers volcanism'));
  assert.equal(volcanicOverlay(warmGeysers), undefined, 'geysers on a warm world leave no condensate');
  assert.match(allNotes(warmGeysers), /No condensate deposit drawn/);
  // Temperature not recorded: nothing claimed.
  const unknownT = recipe(airless('Icy body', undefined, 'major water geysers volcanism'));
  assert.equal(volcanicOverlay(unknownT), undefined);
  assert.match(allNotes(unknownT), /without a recorded temperature/);
  // Ice-bearing class with water magma above the unstable threshold (still below 273 K):
  // Stage 3 smooth resurfaced ice + crust tectonics, no fresh frost.
  const icyWarm = recipe(airless('Icy body', 160, 'water magma volcanism'));
  assert.deepEqual(icyWarm.overlays.map(o => o.kind), ['smoothIce', 'fracture', 'ridge']);
  assert.match(allNotes(icyWarm), /No fresh frost/);
});

test('CO2 geysers and other volatiles: restrained, phase-gated deposits; helium leaves none', () => {
  const co2Cold = volcanicOverlay(recipe(airless('Icy body', 55, 'minor carbon dioxide geysers volcanism')))!;
  assert.deepEqual([co2Cold.kind, co2Cold.stability], ['cryovolcanic', 'stable']);
  assert.equal(volcanicOverlay(recipe(airless('Icy body', 120, 'minor carbon dioxide geysers volcanism'))), undefined, 'CO2 frost sublimes at 120 K airless');
  // CO2 geysers under a recorded thick CO2 atmosphere: condensation.
  const co2Atm = recipe(planet(8, { PlanetClass: 'Icy body', SurfaceTemperature: 150, SurfacePressure: 100000,
    Atmosphere: 'Carbon dioxide atmosphere', AtmosphereType: 'CarbonDioxide', Volcanism: 'carbon dioxide geysers volcanism' }));
  assert.equal(volcanicOverlay(co2Atm)!.stability, 'stable');
  // Nitrogen magma: 40 K airless sublimes, under a recorded 10 Pa N2 atmosphere it condenses.
  const n2Airless = recipe(airless('Icy body', 40, 'minor nitrogen magma volcanism'));
  assert.equal(volcanicOverlay(n2Airless), undefined, 'N2 frost sublimes at 40 K airless: no deposit');
  assert.ok(n2Airless.overlays.some(o => o.kind === 'smoothIce'), 'the cryomagma still resurfaces the ice crust');
  const n2Atm = recipe(planet(9, { PlanetClass: 'Icy body', SurfaceTemperature: 40, SurfacePressure: 10,
    Atmosphere: 'Thin nitrogen atmosphere', AtmosphereType: 'Nitrogen', Volcanism: 'minor nitrogen magma volcanism' }));
  assert.equal(volcanicOverlay(n2Atm)!.stability, 'stable');
  // Methane and ammonia magma are recognised volatiles, never lava.
  for (const v of ['minor methane magma volcanism', 'minor ammonia magma volcanism', 'sulphur dioxide magma volcanism']) {
    const r = recipe(airless('Icy body', 50, v));
    assert.ok(r.overlays.some(o => o.kind === 'smoothIce' || o.kind === 'cryovolcanic'), v);
    assert.ok(r.overlays.every(o => !MAGMA_KINDS.has(o.kind)), v + ' is never lava');
  }
  const co2Color = co2Cold.color;
  assert.ok(Math.min(...co2Color) > 0.8 && Math.max(...co2Color) - Math.min(...co2Color) < 0.05, 'restrained neutral white');
  const helium = recipe(airless('Icy body', 40, 'helium geysers volcanism'));
  assert.equal(volcanicOverlay(helium), undefined);
  assert.match(allNotes(helium), /no solid phase/);
});

test('unknown, absent and no volcanism never produce lava or frost deposits', () => {
  for (const [label, value] of [['unrecognised', 'major quartz geysers volcanism'], ['absent', undefined], ['none', ''], ['none text', 'No volcanism']] as const) {
    for (const cls of ['Rocky body', 'High metal content body', 'Metal rich body', 'Rocky ice body', 'Icy body']) {
      const r = recipe(airless(cls, 300, value));
      assert.equal(volcanicOverlay(r), undefined, label + ' ' + cls);
    }
  }
  const odd = recipe(airless('Rocky body', 300, 'major quartz geysers volcanism'));
  assert.match(odd.notes.recorded.join(' '), /"major quartz geysers volcanism".*not in the known journal vocabulary/);
  assert.match(recipe(airless('Rocky body', 300, undefined)).notes.recorded.join(' '), /not recorded \(field absent\)/);
});

test('composed worlds: only silicate magma builds volcanic rock or islands', () => {
  const ww = (v: string) => planet(21, { PlanetClass: 'Water world', SurfaceTemperature: 292, SurfacePressure: 180000,
    Atmosphere: 'Carbon dioxide atmosphere', AtmosphereType: 'CarbonDioxide', Volcanism: v });
  const elw = (v: string) => planet(11, { PlanetClass: 'Earthlike body', SurfaceTemperature: 288, SurfacePressure: 101325,
    Atmosphere: 'Suitable for water-based life', AtmosphereType: 'EarthLike', SurfaceGravity: 9.8, Volcanism: v });
  assert.ok(recipe(ww('major rocky magma volcanism')).geography!.islandFraction > 0);
  for (const v of ['major silicate vapour geysers volcanism', 'major water geysers volcanism', 'minor ammonia magma volcanism', 'major quartz geysers volcanism']) {
    assert.equal(recipe(ww(v)).geography!.islandFraction, 0, v);
    const earth = recipe(elw(v));
    assert.equal(earth.geography!.volcanic, false, v);
    assert.equal(earth.zones.volcanic, undefined, v);
  }
  assert.equal(recipe(elw('minor rocky magma volcanism')).geography!.volcanic, true);
});

// ---------------------------------------------------------------------------
// Identity, caching and unchanged bodies
// ---------------------------------------------------------------------------

test('deterministic identity and a deliberately versioned cache key', () => {
  assert.equal(TERRESTRIAL_ART_VERSION, 'terrestrial-s4-2');
  const body = airless('High metal content body', 400, 'major silicate vapour geysers volcanism', 77);
  const a = recipe(body), b = recipe(structuredClone(body));
  assert.deepEqual(a, b);
  assert.ok(a.key.startsWith('terrestrial-s4-2:overlay:'));
  // Another BodyID of the same composite variant may share or differ, but the
  // seed always follows the exact decimal SystemAddress + BodyID.
  const other = recipe(airless('High metal content body', 400, 'major silicate vapour geysers volcanism', 78));
  assert.notEqual(a.seed, other.seed);
  assert.notEqual(terrestrialRecipe(body, '3932277478107', true)!.seed, a.seed);
  // Intensity changes the bake key (field count differs), the raw string alone does not.
  const minor = recipe(airless('High metal content body', 400, 'minor silicate vapour geysers volcanism', 77));
  assert.notEqual(minor.key, a.key);
  const caseVariant = recipe(airless('High metal content body', 400, 'Major Silicate Vapour Geysers', 77));
  assert.equal(caseVariant.key, a.key, 'same parsed volcanism, same overlay bake');
});

/** Synthetic RGBA tile and composite (no licensed pixels). */
function syntheticTile(id: string, size = 32): DetailTile {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) data.set([110 + ((i * 37) % 36), 160, 128 + ((i * 13) % 20) - 10, 128 + ((i * 7) % 20) - 10], i * 4);
  return prepareTile(id, size, size, data);
}
const W = 64, H = 32;
const BASE: BaseMaps = { width: W, height: H, albedoChannels: 3, normalChannels: 3, roughnessChannels: 1,
  albedo: Uint8Array.from({ length: W * H * 3 }, (_, i) => 60 + ((i * 29) % 120)),
  normal: Uint8Array.from({ length: W * H * 3 }, (_, i) => (i % 3 === 2 ? 250 : 118 + ((i * 11) % 20))),
  roughness: Uint8Array.from({ length: W * H }, (_, i) => 150 + ((i * 7) % 80)) };
function bakeDigests(r: TerrestrialRecipe): {
  surface: string;
  cloud: string | null;
} {
  const tiles = new Map(
    recipeMaterialIds(r).map(
      id => [id, syntheticTile(id)] as const
    )
  );

  const bake = bakeTerrestrial(
    r,
    tiles,
    r.mode === 'overlay' ? BASE : null,
    { width: W, height: H }
  );

  const surface = createHash('sha256')
    .update(bake.albedo)
    .update(bake.normal)
    .update(bake.roughness)
    .digest('hex');

  const cloud = bake.cloud
    ? createHash('sha256')
        .update(bake.cloud)
        .digest('hex')
    : null;

  return { surface, cloud };
}


test('historical terrestrial surface bakes remain byte-identical and revised cloud maps are pinned independently', () => {
  const air = (cls: string, T: number, v: string, id: number) =>
    planet(id, {
      PlanetClass: cls,
      SurfaceTemperature: T,
      Atmosphere: '',
      AtmosphereType: 'None',
      Volcanism: v
    });

  // Historical surface fingerprints are preserved.
  // Surface and cloud fingerprints are pinned independently.
  // Surface identity was verified against the original generator.
  // Synthetic inputs, 64x32 bake, synthetic tiles and composite.

  const GOLDEN: Array<[string, BodyRecord, string, string?]> = [
    [
      'Rocky 110 K cold-trap frost',
      air('Rocky body', 110, '', 61),
      '179ea087ad3749270e5a12519d7524c92b0de2cedb9c8c4c94c54ae03d7aba7e'
    ],
    [
      'HMC 300 K unchanged composite',
      air('High metal content body', 300, '', 62),
      '901ce71b9369efc458a848fdc2b1dc8b2e2e3d0d31d295a4f19801b96885014b'
    ],
    [
      'Metal-rich 120 K frost',
      air('Metal rich body', 120, '', 63),
      '04b30f5a341aadfcaf3c05d570fc6df61d4d76e0d5cdae7e4daff411530d469a'
    ],
    [
      'Icy 80 K unchanged composite',
      air('Icy body', 80, '', 64),
      '901ce71b9369efc458a848fdc2b1dc8b2e2e3d0d31d295a4f19801b96885014b'
    ],
    [
      'Rocky-Ice CO2 sediment',
      planet(65, {
        PlanetClass: 'Rocky ice body',
        SurfaceTemperature: 180,
        SurfacePressure: 5000,
        Atmosphere: 'Thin carbon dioxide atmosphere',
        AtmosphereType: 'CarbonDioxide',
        Volcanism: ''
      }),
      '116be1ffdf16cb67f7a279aa91f1db24c61d4fef3bf230722b94386958b3bc1c'
    ],
    [
      'Earth-like, no volcanism',
      planet(68, {
        PlanetClass: 'Earthlike body',
        SurfaceTemperature: 288,
        SurfacePressure: 101325,
        Atmosphere: 'Suitable for water-based life',
        AtmosphereType: 'EarthLike',
        SurfaceGravity: 9.8,
        Volcanism: ''
      }),
      '95c769c53b3634986a8e75bce4970f37efe75973bc970c3b13b5671181df2cc8',
      '4bd38cfc9f60abad4921c8bf996aac73e377389c92297b08916a53902959287c'
    ],
    [
      'Water world, rocky magma islands',
      planet(69, {
        PlanetClass: 'Water world',
        SurfaceTemperature: 292,
        SurfacePressure: 180000,
        Atmosphere: 'Carbon dioxide atmosphere',
        AtmosphereType: 'CarbonDioxide',
        Volcanism: 'rocky magma volcanism'
      }),
      'f02b6d6dd05edbb4727bbf5b7f39eda57509e7b97c46a6bb0811d6d6498bbce6',
      'b6b605fba6890aa4a4be85ce13f2af07be226ef892f2851ad8a2ed2ecfae00f6'
    ],
    [
      'Ammonia world, no volcanism',
      planet(70, {
        PlanetClass: 'Ammonia world',
        SurfaceTemperature: 225,
        SurfacePressure: 400000,
        Atmosphere: 'Ammonia atmosphere',
        AtmosphereType: 'Ammonia',
        Volcanism: ''
      }),
      '3bc51574adee65ca7a1aedd5aa25efd4cc37ede89ee00e58569d83a1cf19bfdd',
      '07ef75854a44a071c8e0d849c513fe05cbd6bdb8269c619ace8235925bfcc955'
    ]
  ];

  for (const [label, body, surface, cloud] of GOLDEN) {
    const actual = bakeDigests(recipe(body));

    assert.equal(
      actual.surface,
      surface,
      label + ': surface'
    );

    assert.equal(
      actual.cloud,
      cloud ?? null,
      label + ': cloud'
    );
  }

  // Intentionally changed by Stage 3 geology layers.
  // Original determinism fingerprints are preserved.

  const STAGE3: Array<[string, BodyRecord, string]> = [
    [
      'rocky magma: flow provinces on mafic plains',
      air('Rocky body', 300, 'rocky magma volcanism', 66),
      '0058ab42994f3e7dc6ccc867cb8981b452193ab238f0ecd421ee8707fecd307d'
    ],
    [
      'Icy water magma at a stable 90 K: plains + tectonics + deposits',
      air('Icy body', 90, 'water magma volcanism', 67),
      'f77e8deefbcd4b83ae1cb5d1f61a2b62402af26b9e89bc50718071b0a4268456'
    ]
  ];

  for (const [label, body, digest] of STAGE3) {
    const actual = bakeDigests(recipe(body));

    assert.equal(actual.surface, digest, label);
    assert.equal(actual.cloud, null, label + ': cloud');
  }
});


test('vent deposits stay a small, restrained share of the surface', () => {
  const r = recipe(airless('High metal content body', 400, 'major silicate vapour geysers volcanism', 80));
  const tiles = new Map(recipeMaterialIds(r).map(id => [id, syntheticTile(id)] as const));
  const bake = bakeTerrestrial(r, tiles, BASE, { width: 512, height: 256 });
  // Stage 3: deposits are confined to a few vent fields, so the cover is small but present.
  assert.ok(bake.stats.overlayFraction > 0.003 && bake.stats.overlayFraction < 0.1, 'vent cover ' + bake.stats.overlayFraction);
});

test('orrery and inspector read the same recipe; inspector separates recorded, derived and illustrative', () => {
  const system = terrestrialReviewSystem();
  const tree = buildHierarchy(system);
  for (const id of [50, 51, 52, 53, 54, 55, 56, 57, 58, 43]) {
    const body = system.bodies.find(b => b.id === id)!;
    const orrery = surfaceRecipe(body, classifyAppearance(body), TERRESTRIAL_REVIEW_ADDRESS, 'm3-preview', false, false, false, false, true).terrestrial!;
    const direct = terrestrialRecipe(body, TERRESTRIAL_REVIEW_ADDRESS, true)!;
    assert.equal(orrery.key, direct.key, 'body ' + id);
    const node = tree.nodes.get(id)!;
    const note = buildBodyModelNotes({ body: node, lightingTree: tree, systemAddress: TERRESTRIAL_REVIEW_ADDRESS, surfaceMode: 'm3-preview',
      simTime: Date.parse('2026-11-22T00:00:00Z'), planetDisplayMode: 'exploration', brownEnhanced: false, youngEnvironment: false,
      evolvedEnvironment: false, compactEffects: false, terrestrialLibrary: true }).find(n => n.id === 'terrain')!;
    assert.equal(note.summary, terrestrialSummary(direct));
    for (const line of direct.notes.recorded) assert.ok(note.detail.includes('Recorded: ' + line));
    for (const line of direct.notes.derived) assert.ok(note.detail.includes('Derived: ' + line));
    for (const line of direct.notes.illustrative) assert.ok(note.detail.includes('Illustrative: ' + line));
    // Recorded lines carry only journal facts; placement/extent is never "recorded".
    assert.ok(direct.notes.recorded.every(line => !/extent|placement/i.test(line)), 'body ' + id);
  }
});

test('every terrestrial class still produces a recipe with recorded volcanism notes', () => {
  const classes: Array<[string, Record<string, unknown>]> = [
    ['Earthlike body', { SurfacePressure: 101325, Atmosphere: 'Suitable for water-based life', AtmosphereType: 'EarthLike' }],
    ['Water world', { SurfacePressure: 180000, Atmosphere: 'Carbon dioxide atmosphere', AtmosphereType: 'CarbonDioxide' }],
    ['Ammonia world', { SurfacePressure: 400000, Atmosphere: 'Ammonia atmosphere', AtmosphereType: 'Ammonia' }],
    ['Rocky body', {}], ['Rocky ice body', {}], ['Icy body', {}], ['High metal content body', {}], ['Metal rich body', {}]
  ];
  for (const [cls, extra] of classes) {
    const r = recipe(planet(90, { PlanetClass: cls, SurfaceTemperature: 250, Volcanism: 'minor silicate vapour geysers volcanism', ...extra }));
    assert.ok(r, cls);
    assert.match(r.notes.recorded.join(' '), /silicate vapour/, cls);
    assert.ok(!r.overlays.some(o => o.kind === 'volcanicRock'), cls + ': no lava from geysers');
    const c = r.conditions as TerrestrialConditions;
    assert.equal(c.volcanism.family, 'silicateVapour');
  }
  // Conditions without a volcanic family keep their cache identity independent of the raw case.
  assert.deepEqual(terrestrialConditions({ PlanetClass: 'Rocky body', Volcanism: '' })!.volcanism.status, 'none');
});
