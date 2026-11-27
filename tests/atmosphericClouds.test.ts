import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyAppearance } from '../src/domain/appearance.ts';
import { assessAtmosphere } from '../src/domain/atmosphereOptics.ts';
import { atmosphericAerosol, cloudCirculation } from '../src/domain/atmosphericClouds.ts';
import { interpretAtmosphere } from '../src/domain/atmosphericInterpretation.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { bakeCloudDeck } from '../src/domain/terrestrialSurface.ts';
import type { BodyRecord, RawScan } from '../src/domain/types.ts';
import { decodeViewPreferences, encodeViewPreferences } from '../src/domain/viewPreferences.ts';
import { buildBodyModelNotes } from '../src/rendering/bodyModelNotes.ts';
import { surfaceRecipe } from '../src/rendering/materials.ts';

const address = '18446744073709551610';
const epoch = Date.parse('2026-11-26T00:00:00Z');
const orbital = { timestamp: new Date(epoch).toISOString(), MeanAnomaly: 15, AscendingNode: 0,
  Eccentricity: .05, OrbitalPeriod: 1e7, OrbitalInclination: 3, Periapsis: 30, SemiMajorAxis: 1e11 };
const star: BodyRecord = { id: 0, kind: 'Star', name: 'A', scan: { Radius: 7e8, SurfaceTemperature: 5700 } };
function planet(klass: string, scan: RawScan = {}): BodyRecord {
  return { id: 4, name: 'A 4', kind: 'Planet', scan: {
    ...orbital, Parents: [{ Star: 0 }], PlanetClass: klass, AtmosphereType: 'MethaneRich',
    AtmosphereComposition: [{ Name: 'Methane', Percent: 100 }], SurfaceGravity: 4,
    SurfaceTemperature: 116, SurfacePressure: 50_000, Radius: 5e6, RotationPeriod: 32_000, ...scan
  }};
}
const treeOf = (...bodies: BodyRecord[]) => buildHierarchy({ address, name: 'Synthetic test', bodies });
const recipeFor = (body: BodyRecord, where = address, mode = 'm3-preview' as Parameters<typeof surfaceRecipe>[3], clouds = true) =>
  surfaceRecipe(body, classifyAppearance(body), where, mode, false, false, false, false, false, { clouds, tree: treeOf(star, body) });

test('all eight terrestrial classes use the right deck path and skip all deck work at lower quality or when disabled', () => {
  const legacy = ['Earthlike body', 'Water world', 'Ammonia world'];
  const overlays = ['Metal rich body', 'High metal content body', 'Rocky body', 'Rocky ice body', 'Icy body'];
  for (const [i, label] of [...legacy, ...overlays].entries()) {
    const body = planet(label);
    const high = recipeFor(body), standard = recipeFor(body, address, 'm3-standard');
    assert.ok(high.atmosphere?.optics);
    assert.equal(high.cloudDeck?.bake.kind, i < legacy.length ? 'legacy' : 'chemistry', label);
    assert.equal(standard.cloudDeck, null);
    assert.equal(recipeFor(body, address, 'minimal').cloudDeck, null);
    const off = recipeFor(body, address, 'm3-preview', false);
    assert.equal(off.cloudDeck, null);
    assert.equal(off.aerosol, null);
    const surfaceKey = (r: typeof high) => r.terrestrial!.surfaceKey ?? r.terrestrial!.key;
    assert.equal(surfaceKey(high), surfaceKey(off), 'toggling clouds changes no terrain cache identity');
  }
});

test('cloud maps vary by exact identity and chemistry, with finite bounded alpha and continuous seam', () => {
  const body = planet('Icy body');
  const methane = recipeFor(body).cloudDeck!;
  const another = recipeFor(body, '18446744073709551611').cloudDeck!;
  assert.notEqual(methane.key, another.key);
  assert.notEqual(methane.key, recipeFor({ ...body, id: 9 }).cloudDeck?.key);
  const water = recipeFor(planet('Icy body', {
    AtmosphereType: 'Helium', SurfaceTemperature: 350, SurfacePressure: 2_200,
    AtmosphereComposition: [{ Name: 'Water', Percent: 80 }, { Name: 'Nitrogen', Percent: 20 }]
  })).cloudDeck!;
  assert.equal(water.bake.kind, 'chemistry');
  assert.equal(water.bake.species, 'water');
  const a = bakeCloudDeck(methane.bake);
  const b = bakeCloudDeck(water.bake);
  const sha = (x: Uint8Array) => createHash('sha256').update(x).digest('hex');
  assert.equal(sha(a.data), sha(bakeCloudDeck(methane.bake).data));
  assert.notEqual(sha(a.data), sha(bakeCloudDeck(another.bake).data));
  let alphaDifference = 0, seam = 0, nearby = 0, nonzero = 0, maxAlpha = 0;
  for (let row = 0; row < a.height; row++) {
    const first = row * a.width * 4 + 3;
    seam += Math.abs(a.data[first] - a.data[first + (a.width - 1) * 4]);
    nearby += Math.abs(a.data[first] - a.data[first + 4]);
    for (let col = 0; col < a.width; col++) {
      const i = first + col * 4;
      alphaDifference += Math.abs(a.data[i] - b.data[i]);
      nonzero += Number(a.data[i] > 0);
      maxAlpha = Math.max(maxAlpha, a.data[i]);
    }
  }
  assert.ok(alphaDifference / (a.width * a.height) > 5, 'density differs independently from color');
  assert.ok(seam < 2 * nearby + a.height, 'date-line cells are continuous');
  assert.ok(nonzero > 1000 && nonzero < a.width * a.height * .8 && maxAlpha < 175);
});

test('aerosol transport preserves gas coefficients and has an independent bounded seed', () => {
  const scan = planet('Metal rich body', { SurfaceTemperature: 3450, SurfacePressure: 911_925_000,
    AtmosphereComposition: [{ Name: 'Silicates', Percent: 93 }, { Name: 'Iron', Percent: 7 }]
  }).scan;
  const base = assessAtmosphere(scan)!.optics!;
  const science = interpretAtmosphere(scan);
  const { optics, aerosol } = atmosphericAerosol(base, science, address, 4, scan);
  assert.equal(science.layer, null);
  assert.equal(aerosol?.family, 'silicate condensate');
  assert.equal(optics!.rayleighTau, base.rayleighTau);
  assert.equal(optics!.absorptionTau, base.absorptionTau);
  assert.ok(optics!.displayScaleHeight <= base.displayScaleHeight);
  assert.ok(optics!.hazeTau[1] > base.hazeTau[1]);
  assert.ok(optics!.hazeTau[1] < 24 && aerosol!.modulation < 1);
  assert.notDeepEqual(aerosol!.axis, atmosphericAerosol(base, science, '18446744073709551611', 4, scan).aerosol?.axis);
});

test('recorded spin and resolved star/parent paths distinguish circulation regimes', () => {
  const locked = planet('Icy body', { TidalLock: true });
  const tree = treeOf(star, locked);
  assert.equal(cloudCirculation(locked, tree).regime, 'single-star-lock');
  assert.equal(cloudCirculation(locked).regime, 'unresolved-lock');
  const moon = { ...locked, id: 5, scan: { ...locked.scan, Parents: [{ Planet: 4 }, { Star: 0 }] } };
  assert.equal(cloudCirculation(moon, treeOf(star, locked, moon)).regime, 'satellite-lock');
  const companion = { ...star, id: 1, scan: { ...star.scan, ...orbital, Parents: [{ Star: 0 }] } };
  assert.equal(cloudCirculation(locked, treeOf(star, companion, locked)).regime, 'multiple-sources');
  const retro = planet('Icy body', { RotationPeriod: -340_000 });
  assert.equal(cloudCirculation(retro).retrograde, true);
  assert.ok(cloudCirculation(retro).zonal < cloudCirculation(locked).zonal);
});

test('circulation uses the physical system anchor for inferred barycentres and disconnected stars', () => {
  const locked = planet('Icy body', { TidalLock: true, Parents: [{ Star: 1 }, { Null: 0 }] });
  const a = { ...star, id: 1, scan: { ...star.scan, ...orbital, Parents: [{ Null: 0 }] } };
  const b = { ...a, id: 2 };
  const connected = treeOf(a, b, locked);
  assert.equal(connected.nodes.get(0)?.inferred, true);
  assert.equal(cloudCirculation(locked, connected).regime, 'multiple-sources');

  const detachedPlanet = { ...locked, scan: { ...locked.scan, Parents: [{ Star: 1 }] } };
  const disconnected = treeOf({ ...a, scan: star.scan }, { ...b, scan: star.scan }, detachedPlanet);
  assert.equal(cloudCirculation(detachedPlanet, disconnected).regime, 'unresolved-lock');
});

test('inspector reports the base column separately from the active aerosol scenario', () => {
  const body = planet('Metal rich body', { SurfaceTemperature: 3450, SurfacePressure: 911_925_000,
    AtmosphereComposition: [{ Name: 'Silicates', Percent: 93 }, { Name: 'Iron', Percent: 7 }] });
  const tree = treeOf(star, body);
  const entry = buildBodyModelNotes({
    body: tree.nodes.get(4)!, lightingTree: tree, systemAddress: address, surfaceMode: 'm3-preview', simTime: epoch,
    planetDisplayMode: 'physical', brownEnhanced: false, youngEnvironment: false, evolvedEnvironment: false,
    compactEffects: false, terrestrialLibrary: false
  }).find(note => note.id === 'atmosphere')!;
  assert.match(entry.summary, /^Base Atmosphere .*additional illustrative aerosol/);
  assert.match(entry.detail, /Scenario aerosol τ₅₅₀ ≈ /);
});

test('inspector and preferences distinguish interpretation, uncertainty, and display choice', () => {
  assert.equal(decodeViewPreferences(null).atmosphericDetail, 'enhanced');
  const custom = { ...decodeViewPreferences(null), atmosphericDetail: 'natural', planetDisplayMode: 'physical' } as const;
  assert.deepEqual(decodeViewPreferences(encodeViewPreferences(custom)), custom);
  const tree = treeOf(star, planet('Icy body'));
  const entry = buildBodyModelNotes({
    body: tree.nodes.get(4)!, lightingTree: tree, systemAddress: address, surfaceMode: 'm3-preview', simTime: epoch,
    planetDisplayMode: 'physical', brownEnhanced: false, youngEnvironment: false, evolvedEnvironment: false,
    compactEffects: false, terrestrialLibrary: false
  }).find(note => note.id === 'atmosphere')!;
  assert.match(entry.detail, /Recorded composition: Methane 100%/);
  assert.match(entry.detail, /Illustrative: CH₄ .*candidate at/);
  assert.match(entry.detail, /contains no cloud, weather, or aerosol observations/);
});
