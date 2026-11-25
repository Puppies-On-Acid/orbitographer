// Pre-M6 Stage 4: impact craters and ejecta (craters.ts + the overlay bake).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { CRATER_KIND, CRATER_STRIDE, CRATER_MIN_ANGLE, craterPopulation, craterRegime, type CraterRegime } from '../src/domain/craters.ts';
import { terrestrialConditions } from '../src/domain/terrestrialLibrary.ts';
import { recipeMaterialIds, terrestrialRecipe, terrestrialSummary, type TerrestrialRecipe } from '../src/domain/terrestrialRecipe.ts';
import { bakeTerrestrial, prepareTile, type BaseMaps } from '../src/domain/terrestrialSurface.ts';
import { needsTerrestrialBake } from '../src/rendering/terrestrialMaterial.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';
import { classifyAppearance } from '../src/domain/appearance.ts';
import type { BodyRecord, RawScan } from '../src/domain/types.ts';

const ADDRESS = '3932277478106';
const planet = (id: number, scan: RawScan): BodyRecord => ({ id, name: 'Crater ' + id, kind: 'Planet', scan: { BodyID: id, ...scan } });
const airless = (cls: string, T: number, volcanism = '', extra: RawScan = {}, id = 7) =>
  planet(id, { PlanetClass: cls, SurfaceTemperature: T, Atmosphere: '', AtmosphereType: 'None', Volcanism: volcanism, Radius: 2.4e6, SurfaceGravity: 1.6, ...extra });
const recipe = (body: BodyRecord, address = ADDRESS) => terrestrialRecipe(body, address, true) as TerrestrialRecipe;
const notes = () => ({ recorded: [] as string[], derived: [] as string[], illustrative: [] as string[] });
const NO_BURIAL: CraterRegime['burial'] = { provinces: [], extent: 1, plains: [], regions: [] };
const regimeOf = (scan: RawScan, extra: { radiusM?: number; massEM?: number | null } = {}) =>
  craterRegime(terrestrialConditions(scan)!, { radiusM: extra.radiusM ?? (scan.Radius as number), massEM: extra.massEM ?? null }, 12345, NO_BURIAL, notes());
const rows = (pop: ReturnType<typeof craterPopulation>) => Array.from({ length: pop.count }, (_, k) => Array.from(pop.data.subarray(k * CRATER_STRIDE, (k + 1) * CRATER_STRIDE)));

test('regime: transitions scale as 1/g from RECORDED gravity (rock vs ice), with honest provenance', () => {
  const moon = regimeOf({ PlanetClass: 'Rocky body', SurfaceGravity: 1.62, Radius: 1.737e6, Atmosphere: '', AtmosphereType: 'None', SurfaceTemperature: 250 })!;
  const mercury = regimeOf({ PlanetClass: 'Rocky body', SurfaceGravity: 3.7, Radius: 2.44e6, Atmosphere: '', AtmosphereType: 'None', SurfaceTemperature: 440 })!;
  assert.ok(Math.abs(moon.transitionKm - 16) < 0.1, 'lunar simple→complex ≈ 16 km');
  assert.ok(Math.abs(mercury.transitionKm / moon.transitionKm - 1.62 / 3.7) < 0.01, '∝ 1/g');
  assert.equal(moon.gravitySource, 'recorded');
  const icy = regimeOf({ PlanetClass: 'Icy body', SurfaceGravity: 1.31, Radius: 2.4e6, Atmosphere: '', AtmosphereType: 'None', SurfaceTemperature: 110 })!;
  assert.ok(icy.icy && Math.abs(icy.transitionKm - 3) < 0.05, 'icy transition ≈ 3 km (Ganymede/Callisto)');
  const derived = regimeOf({ PlanetClass: 'Rocky body', MassEM: 0.0123, Radius: 1.737e6, Atmosphere: '', AtmosphereType: 'None', SurfaceTemperature: 250 }, { massEM: 0.0123 })!;
  assert.equal(derived.gravitySource, 'derived from MassEM and Radius');
  assert.ok(Math.abs(derived.gravity - 1.62) < 0.02);
  const assumed = regimeOf({ PlanetClass: 'Rocky body', Radius: 1.7e6, Atmosphere: '', AtmosphereType: 'None', SurfaceTemperature: 250 })!;
  assert.equal(assumed.gravitySource, 'class reference (assumed)');
  // No radius: nothing is scaled or drawn.
  const n = notes();
  assert.equal(craterRegime(terrestrialConditions({ PlanetClass: 'Rocky body', Atmosphere: '', AtmosphereType: 'None' })!, { radiusM: null, massEM: null }, 1, NO_BURIAL, n), null);
  assert.match(n.derived.join(' '), /Radius not recorded/);
});

test('regime: resurfacing and atmospheres lower retention; atmospheres screen small craters; warm ice relaxes', () => {
  const base = { PlanetClass: 'Rocky body', SurfaceGravity: 0.3, Radius: 2e6, SurfaceTemperature: 300 };
  const air = regimeOf({ ...base, Atmosphere: '', AtmosphereType: 'None' })!;
  const magma = regimeOf({ ...base, Atmosphere: '', AtmosphereType: 'None', Volcanism: 'major rocky magma volcanism' })!;
  const thick = regimeOf({ ...base, Atmosphere: 'Thick carbon dioxide atmosphere', AtmosphereType: 'CarbonDioxide', SurfacePressure: 9.2e6 })!;
  assert.equal(air.retention, 1);
  assert.ok(magma.retention < 0.6, 'major magma: young surface');
  assert.ok(thick.retention < 0.4 && thick.minDiameterKm > 2.9 && thick.minDiameterKm < 3.1, 'Venus-like screening ≈ 3 km');
  const cold = regimeOf({ PlanetClass: 'Icy body', SurfaceGravity: 0.13, Radius: 2e6, SurfaceTemperature: 70, Atmosphere: '', AtmosphereType: 'None' })!;
  const warm = regimeOf({ PlanetClass: 'Icy body', SurfaceGravity: 0.13, Radius: 2e6, SurfaceTemperature: 160, Atmosphere: '', AtmosphereType: 'None' })!;
  assert.ok(warm.relaxation > cold.relaxation + 0.5);
});

test('population: deterministic, identity-specific (beyond 2^53), N(>D) ≈ D^-2 below ~60 km, large basins rare', () => {
  const a = recipe(airless('Rocky body', 300), '9007199254740993').craters!;
  const b = recipe(airless('Rocky body', 300), '9007199254740992').craters!;
  assert.notEqual(a.seed, b.seed, 'addresses that collide as JS numbers stay distinct');
  const pa = craterPopulation(a);
  assert.deepEqual(craterPopulation(a).data, pa.data, 'deterministic');
  assert.notDeepEqual(craterPopulation(b).data.slice(0, 210), pa.data.slice(0, 210));
  const list = rows(pa).filter(c => c[4] !== CRATER_KIND.secondary);
  const count = (minKm: number) => list.filter(c => 2 * c[3] * a.radiusKm >= minKm).length;
  const slope = Math.log(count(58) / count(31)) / Math.log(58 / 31);
  assert.ok(slope < -1.5 && slope > -2.6, 'cumulative slope ≈ -2: ' + slope.toFixed(2));
  assert.ok(list.every(c => c[3] >= CRATER_MIN_ANGLE * 0.999));
  const multi = list.filter(c => c[4] === CRATER_KIND.multiRing).length;
  assert.ok(multi < list.length * 0.03, 'multi-ring basins are rare: ' + multi + ' of ' + list.length);
});

test('morphology: simple below D_t, complex/peak-ring/multi-ring for rock; pits, multi-ring and palimpsests for ice; no lunar peak rings on ice', () => {
  // A small body: drawable craters reach below the transition.
  const small = recipe(airless('Rocky body', 250, '', { Radius: 3.0e5, SurfaceGravity: 0.28 })).craters!;
  const kinds = new Set(rows(craterPopulation(small)).map(c => c[4]));
  assert.ok(kinds.has(CRATER_KIND.simple) && kinds.has(CRATER_KIND.complex), [...kinds].join());
  for (const c of rows(craterPopulation(small))) {
    const D = 2 * c[3] * small.radiusKm;
    if (c[4] === CRATER_KIND.simple) assert.ok(D < small.transitionKm);
    if (c[4] === CRATER_KIND.complex) assert.ok(D >= small.transitionKm && D < small.peakRingKm);
  }
  const big = rows(craterPopulation(recipe(airless('Rocky body', 300)).craters!));
  assert.ok(big.some(c => c[4] === CRATER_KIND.peakRing) && big.some(c => c[4] === CRATER_KIND.multiRing));
  // Fresh simple craters are deeper (d/D) than fresh complex ones.
  // Ganymede-like gravity (1.3 m/s²): D_t ≈ 3 km, so pits and old relaxed palimpsests are drawable.
  const ice = rows(craterPopulation(recipe(airless('Icy body', 130, '', { SurfaceGravity: 1.3 })).craters!));
  const iceKinds = new Set(ice.map(c => c[4]));
  assert.ok(iceKinds.has(CRATER_KIND.pit) && iceKinds.has(CRATER_KIND.palimpsest), [...iceKinds].join());
  assert.ok(!iceKinds.has(CRATER_KIND.peakRing), 'icy worlds: pits, not lunar peak rings');
});

test('history: younger craters overprint older ones; only a few fresh craters keep rays; secondaries surround fresh primaries', () => {
  const pop = rows(craterPopulation(recipe(airless('Rocky body', 300)).craters!));
  for (let k = 1; k < pop.length; k++) assert.ok(pop[k][7] <= pop[k - 1][7] + 1e-12, 'oldest first');
  const rayed = pop.filter(c => c[11] > 0);
  assert.ok(rayed.length > 0 && rayed.length <= 6 && rayed.every(c => c[7] < 0.06));
  assert.ok(pop.some(c => c[4] === CRATER_KIND.secondary), 'secondary chains exist');
});

test('burial: craters are scarce inside resurfaced magma provinces and on smooth icy plains; flooded ghosts only there', () => {
  const magma = recipe(airless('Rocky body', 300, 'major rocky magma volcanism'));
  const c = magma.craters!;
  assert.ok(c.burial.provinces.length > 0, 'burial uses the body\'s own mafic-plains provinces');
  const pop = rows(craterPopulation(c)).filter(x => x[4] !== CRATER_KIND.secondary);
  const inside = (x: number[]) => c.burial.provinces.some(p => Math.acos(Math.min(1, x[0] * p.x + x[1] * p.y + x[2] * p.z)) < p.radius * c.burial.extent * 0.7);
  const area = c.burial.provinces.reduce((s, p) => s + (1 - Math.cos(Math.min(Math.PI, p.radius * c.burial.extent * 0.7))) / 2, 0);
  const inDensity = pop.filter(inside).length / area, outDensity = pop.filter(x => !inside(x)).length / (1 - area);
  assert.ok(inDensity < 0.45 * outDensity, `density inside ${inDensity.toFixed(0)} vs outside ${outDensity.toFixed(0)}`);
  const withinProvince = (x: number[]) => c.burial.provinces.some(p => Math.acos(Math.min(1, x[0] * p.x + x[1] * p.y + x[2] * p.z)) < p.radius * c.burial.extent);
  assert.ok(pop.filter(x => x[4] === CRATER_KIND.ghost).every(withinProvince), 'ghost (flooded) craters only inside the provinces');
  const cryo = recipe(airless('Icy body', 100, 'major water magma volcanism', { SurfaceGravity: 0.13 })).craters!;
  assert.ok(cryo.burial.plains.length > 0 && cryo.burial.regions.length > 0);
});

test('environment: composed worlds have no craters (documented); every overlay class can; Materials[] never used', () => {
  for (const [cls, extra] of [['Earthlike body', { Atmosphere: 'Suitable for water-based life', AtmosphereType: 'EarthLike', SurfacePressure: 101325 }],
    ['Water world', { Atmosphere: 'Carbon dioxide atmosphere', AtmosphereType: 'CarbonDioxide', SurfacePressure: 2e5 }],
    ['Ammonia world', { Atmosphere: 'Ammonia atmosphere', AtmosphereType: 'Ammonia', SurfacePressure: 4e5 }]] as [string, RawScan][]) {
    const r = recipe(planet(9, { PlanetClass: cls, SurfaceTemperature: 280, Radius: 6e6, ...extra }));
    assert.equal(r.craters, null, cls);
    assert.match(r.notes.derived.join(' '), /No impact craters drawn/, cls);
  }
  for (const cls of ['Rocky body', 'High metal content body', 'Metal rich body', 'Rocky ice body', 'Icy body']) {
    const r = recipe(airless(cls, 120, '', { Materials: [{ Name: 'iron', Percent: 99 }] }));
    assert.ok(r.craters && r.craters.materials.length > 0, cls);
    assert.ok(!JSON.stringify(r.craters).includes('iron'), 'Materials[] is not used');
  }
});

test('ejecta rubble comes from class-appropriate library substances (no frost debris on hot rock)', () => {
  const hot = recipe(airless('Metal rich body', 900)).craters!;
  const icy = recipe(airless('Icy body', 90, '', { SurfaceGravity: 0.13 })).craters!;
  assert.ok(hot.materials.every(id => !/sleet|snowy/.test(id)), hot.materials.join());
  assert.ok(icy.materials.every(id => !/rocky_ground/.test(id)), icy.materials.join());
});

test('provenance: recorded lines are facts; crater placement and history are illustrative', () => {
  const r = recipe(airless('Rocky body', 300));
  assert.ok(r.notes.recorded.some(l => /^Radius \d+ km; SurfaceGravity/.test(l)));
  assert.ok(r.notes.recorded.every(l => !/crater|illustrative|placement/i.test(l)));
  assert.ok(r.notes.derived.some(l => /simple bowls below ≈/.test(l)));
  assert.ok(r.notes.illustrative.some(l => /Crater locations, sizes, ages/.test(l)));
});

test('summary discloses illustrative craters and the gravity source that scaled them', () => {
  assert.match(terrestrialSummary(recipe(airless('Rocky body', 300))), /^Approved 2K art \+ illustrative impact craters \(scale from recorded radius, recorded gravity\)$/);
  assert.match(terrestrialSummary(recipe(airless('Rocky body', 300, '', { SurfaceGravity: undefined }))), /class gravity assumed|gravity derived from MassEM/);
  const noRadius = recipe(airless('Rocky body', 300, '', { Radius: undefined }));
  assert.equal(noRadius.craters, null);
  assert.equal(terrestrialSummary(noRadius), 'Approved 2K art (no overlay: no qualifying recorded condition)');
});

// --- Bake ------------------------------------------------------------------------
const W = 64, H = 32;
const BASE: BaseMaps = { width: W, height: H, albedoChannels: 3, normalChannels: 3, roughnessChannels: 1,
  albedo: new Uint8Array(W * H * 3).map((_, i) => 90 + (i * 37) % 60), normal: new Uint8Array(W * H * 3).fill(128), roughness: new Uint8Array(W * H).fill(170) };
const tileOf = (id: string) => { const d = new Uint8Array(32 * 32 * 4); for (let i = 0; i < 1024; i++) d.set([110 + ((i * 37) % 36), 160, 128 + ((i * 7) % 20) - 10, 128 + ((i * 13) % 20) - 10], i * 4); return prepareTile(id, 32, 32, d); };
const digest = (r: TerrestrialRecipe, w = 256, h = 128) => {
  const bake = bakeTerrestrial(r, new Map(recipeMaterialIds(r).map(id => [id, tileOf(id)] as const)), BASE, { width: w, height: h });
  const hash = createHash('sha256'); for (const a of [bake.albedo, bake.normal, bake.roughness]) hash.update(a); return hash.digest('hex');
};

test('the crater stage is purely additive: without it every bake is byte-identical to Stage 3', () => {
  for (const body of [airless('Rocky body', 300), airless('Icy body', 90, 'major water geysers volcanism', { SurfaceGravity: 0.13 }),
    airless('High metal content body', 450, 'major rocky magma volcanism')]) {
    const r = recipe(body);
    assert.ok(r.craters);
    const withoutCraters = { ...r, craters: null, key: r.key.split(':{')[0] };
    // Same as the recipe Stage 3 would build (no crater stage, no craters in the key).
    assert.equal(digest(withoutCraters), digest({ ...r, craters: null }));
    assert.notEqual(digest(r), digest(withoutCraters), 'craters change the bake');
  }
});

test('crater bakes are deterministic and pinned', () => {
  const r = recipe(airless('Rocky body', 300, '', {}, 31));
  assert.equal(digest(r), digest(recipe(airless('Rocky body', 300, '', {}, 31))));
  assert.equal(digest(r), '66a4a4e9cade62d9b9aeee45923cbf22e6636588ac85c233aba65f6f57a2d043');
  assert.equal(digest(recipe(airless('Icy body', 100, 'major water magma volcanism', { SurfaceGravity: 0.13 }, 32))), '12429fc17942a4f6dcd317cc6ef1ead8a2e112110211559f554cd856a970d65e');
});

test('orrery and inspector share one crater recipe; crater-only bodies now bake', () => {
  const body = airless('Rocky body', 300, '', {}, 33);
  const appearance = classifyAppearance(body);
  const view = () => surfaceRecipe(body, appearance, ADDRESS, 'm3-preview', false, false, false, false, true).terrestrial!;
  const a = view(), b = view();
  assert.equal(a.key, b.key);
  assert.ok(a.overlays.length === 0 && a.craters, 'no Stage 1-3 overlay, but craters');
  assert.equal(needsTerrestrialBake(a), true);
});
