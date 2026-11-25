import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  BELT_COMPOSITIONS, BELT_DENSITY, BELT_LOD, BELT_PARTICLES, BELT_RECIPE_VERSION, BELT_SIZES, BELT_THICKNESS,
  applySystemParticleBudget, beltDensityFactor, beltParticleRadius, beltParticles, beltSeed, beltStructure,
  beltSystemModel, beltThicknessSigma, beltVisibleCount
} from '../src/domain/asteroidBelts.ts';
import type { ResolvedBelt } from '../src/domain/asteroidBelts.ts';
import { beltDisplayMapping } from '../src/domain/asteroidBeltPlaceholder.ts';
import type { BeltScaleContext } from '../src/domain/asteroidBeltPlaceholder.ts';
import { beltPlaneForHost } from '../src/domain/beltOrientation.ts';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { buildBodyReport } from '../src/domain/bodyKnowledge.ts';
import { computeSystemIllumination } from '../src/domain/stellarRadiometry.ts';
import type { RawScan, SystemSnapshot } from '../src/domain/types.ts';
import { DEMO_SYSTEM } from '../src/domain/demo.ts';
import { displayKey, systemLightingExposure } from '../src/rendering/lightingDisplay.ts';
import { visibilityStrength } from '../src/rendering/planetVisibility.ts';
import {
  BELT_DISPLAY_CONSTANTS, BELT_SHADING, beltLightInputs, beltParticleRadiance, lambertSpherePhase
} from '../src/rendering/asteroidBeltShading.ts';
import type { BeltLightInputs } from '../src/rendering/asteroidBeltShading.ts';
import {
  BELT_FRAGMENT_SHADER, BELT_PROGRAM, BELT_SPRITE_PX, BELT_VERTEX_SHADER, createBeltBoundsGeometry, createBeltView, populationAlbedos
} from '../src/rendering/asteroidBeltView.ts';

const AU = 149_597_870_700, RSUN = 695_700_000;
const EPOCH = '2026-11-19T00:00:00Z';
const ADDRESS = '9007199254740993'; // > 2^53: must stay exact decimal text

function belt(name: string, ringClass: string | undefined, inner: unknown, outer: unknown, mass: unknown): RawScan {
  const record: RawScan = { Name: name };
  if (ringClass !== undefined) record.RingClass = ringClass;
  if (inner !== undefined) record.InnerRad = inner;
  if (outer !== undefined) record.OuterRad = outer;
  if (mass !== undefined) record.MassMT = mass;
  return record;
}
const orbit = (axis: number, inc: number, node: number, parent: number): RawScan => ({ Parents: [{ Star: parent }], SemiMajorAxis: axis,
  OrbitalPeriod: 3e7, Eccentricity: 0.02, OrbitalInclination: inc, AscendingNode: node, Periapsis: 10, MeanAnomaly: 20, timestamp: EPOCH });

/** SYNTHETIC: a G star with a narrow metallic A belt and a very wide rocky B
 * belt (shaped like real journal records), a genuine ring kept separate,
 * plus hosts exercising missing data. Never a journal observation. */
function system(extraBelts: RawScan[] = []): SystemSnapshot {
  return { address: ADDRESS, name: 'Belt Test · SYNTHETIC', bodies: [
    { id: 0, name: 'Belt Test A', kind: 'Star', scan: { StarType: 'G', Radius: RSUN, SurfaceTemperature: 5772, StellarMass: 1,
      Rings: [belt('Belt Test A A Belt', 'eRingClass_Metalic', 1.0965e9, 2.44e9, 9.7528e13),
        { Name: 'Belt Test A A Ring', RingClass: 'eRingClass_Icy', InnerRad: 3e9, OuterRad: 4e9, MassMT: 1e9 },
        belt('Belt Test A B Belt', 'eRingClass_Rocky', 8.7414e9, 3.4738e11, 3.829e15), ...extraBelts] } },
    { id: 1, name: 'Belt Test A 1', kind: 'Planet', scan: { PlanetClass: 'Rocky body', Radius: 3e6, ...orbit(0.05 * AU, 6, 30, 0) } },
    { id: 2, name: 'Belt Test A 2', kind: 'Planet', scan: { PlanetClass: 'Icy body', Radius: 4e6, ...orbit(3 * AU, 10, 50, 0) } },
    { id: 3, name: 'Belt Test A B Belt Cluster 1', kind: 'Unknown', scan: { Parents: [{ Ring: 9 }, { Star: 0 }] } }
  ] };
}
const model = (snapshot = system()) => beltSystemModel(snapshot.bodies[0].scan, 'Star', snapshot.address, 0)!;

test('belt model keeps only named belts with exact recorded bounds, identity and composition', () => {
  const m = model();
  assert.equal(m.version, BELT_RECIPE_VERSION);
  assert.deepEqual(m.belts.map(b => b.name), ['Belt Test A A Belt', 'Belt Test A B Belt']);
  // Index refers to the ORIGINAL Scan.Rings position (the ring is interleaved).
  assert.deepEqual(m.belts.map(b => b.index), [0, 2]);
  assert.deepEqual(m.belts.map(b => b.composition), ['metallic', 'rocky']);
  assert.equal(m.belts[0].innerM, 1.0965e9);
  assert.equal(m.belts[1].outerM, 3.4738e11);
  assert.deepEqual(m.belts.map(b => b.archetype), ['moderate', 'broad']);
  const sigma = 3.829e15 * 1e9 / (Math.PI * (3.4738e11 ** 2 - 8.7414e9 ** 2));
  assert.ok(Math.abs(m.belts[1].surfaceDensityKgM2! - sigma) < 1e-12 * sigma);
  assert.equal(m.belts[1].densityProvenance, 'mass-derived');
  assert.deepEqual(m.issues, []);
  // Every surveyed real belt is star-hosted; a planet with only rings has none.
  assert.equal(beltSystemModel({ Rings: [{ Name: 'X 1 A Ring', InnerRad: 1, OuterRad: 2 }] }, 'Planet', ADDRESS, 4), null);
  assert.equal(beltSystemModel({}, 'Star', ADDRESS, 4), null);
});

test('malformed and incomplete belt records are flagged, never invented', () => {
  const m = model(system([
    belt('Belt Test A C Belt', 'eRingClass_Icy', undefined, 5e11, 1e12),
    belt('Belt Test A D Belt', 'eRingClass_Icy', 6e11, 5e11, 1e12),
    belt('Belt Test A E Belt', 'eRingClass_Icy', 'x', 7e11, 1e12),
    belt('Belt Test A F Belt', undefined, 3e11, 4.5e11, undefined),
    belt('Belt Test A G Belt', 'eRingClass_Glass', 5e11, 6e11, -3),
    belt('Belt Test A H Belt', 'eRingClass_MetalRich', 3e8, 9e8, 1e12),
    belt('Belt Test A H Belt', 'eRingClass_MetalRich', 3e8, 9e8, 1e12)
  ]));
  const kinds = (name: string) => m.issues.filter(i => i.belt === name).map(i => i.kind).sort();
  assert.deepEqual(kinds('Belt Test A C Belt'), ['missing-radius']);
  assert.deepEqual(kinds('Belt Test A D Belt'), ['invalid-radius']);
  assert.deepEqual(kinds('Belt Test A E Belt'), ['invalid-radius']);
  assert.deepEqual(kinds('Belt Test A F Belt').filter(k => k !== 'overlap'), ['missing-class', 'missing-mass']);
  assert.deepEqual(kinds('Belt Test A G Belt').filter(k => k !== 'overlap'), ['invalid-mass', 'unknown-class']);
  assert.ok(kinds('Belt Test A H Belt').includes('inside-host') && kinds('Belt Test A H Belt').includes('duplicate'));
  assert.ok(m.issues.some(i => i.kind === 'overlap'));
  for (const name of ['C', 'D', 'E']) assert.ok(!m.belts.some(b => b.name === 'Belt Test A ' + name + ' Belt'));
  assert.equal(m.belts.filter(b => b.name === 'Belt Test A H Belt').length, 1);
  const f = m.belts.find(b => b.name === 'Belt Test A F Belt')!;
  assert.equal(f.composition, 'unknown');
  assert.equal(f.densityFactor, 1);
  assert.equal(f.densityProvenance, 'illustrative-default');
  assert.equal(m.belts.find(b => b.name === 'Belt Test A G Belt')!.massMT, null);
  for (const issue of m.issues) assert.equal(issue.excluded, ['missing-radius', 'invalid-radius', 'duplicate'].includes(issue.kind));
});

test('seeds use the exact decimal SystemAddress, BodyID, belt identity and recipe version', () => {
  // These two addresses are the SAME JavaScript number; the text differs.
  assert.equal(Number('9007199254740993'), Number('9007199254740992'));
  assert.notEqual(beltSeed('9007199254740993', 0, 'A Belt', 0), beltSeed('9007199254740992', 0, 'A Belt', 0));
  assert.notEqual(beltSeed(ADDRESS, 0, 'A Belt', 0), beltSeed(ADDRESS, 1, 'A Belt', 0));
  assert.notEqual(beltSeed(ADDRESS, 0, 'A Belt', 0), beltSeed(ADDRESS, 0, 'B Belt', 0));
  assert.notEqual(beltSeed(ADDRESS, 0, 'A Belt', 0), beltSeed(ADDRESS, 0, 'A Belt', 1));
  assert.equal(beltSeed(ADDRESS, 0, 'A Belt', 0), beltSeed(ADDRESS, 0, 'A Belt', 0));
  const other = beltSystemModel(system().bodies[0].scan, 'Star', '9007199254740992', 0)!;
  assert.notEqual(other.belts[0].seed, model().belts[0].seed);
});

test('particle generation is deterministic, seeded per belt and bounded in its parameters', () => {
  const [a, b] = model().belts;
  const first = beltParticles(a);
  const regenerated = beltParticles({ ...a, key: a.key + '|uncached' });
  assert.notEqual(first, regenerated); // independent generation, not the cache
  assert.deepEqual(regenerated.position, first.position);
  assert.deepEqual(regenerated.look, first.look);
  assert.notDeepEqual(beltParticles(b).position.slice(0, 300), first.position.slice(0, 300));
  const populations = BELT_COMPOSITIONS[a.composition].populations.length;
  assert.equal(first.count, a.particles);
  for (let i = 0; i < first.count; i++) {
    const q = first.position[i * 3], theta = first.position[i * 3 + 1], h = first.position[i * 3 + 2];
    const size = first.look[i * 4], brightness = first.look[i * 4 + 1], population = first.look[i * 4 + 2], shape = first.look[i * 4 + 3];
    assert.ok(q >= 0 && q <= 1 && theta >= 0 && theta < 2 * Math.PI + 1e-6, 'q/theta ' + i);
    assert.ok(Math.abs(h) <= BELT_THICKNESS.clip + 1e-6);
    assert.ok(size >= 1 - 1e-6 && size <= BELT_SIZES.sMax + 1e-4);
    assert.ok(brightness > 0 && Number.isFinite(brightness));
    assert.ok(Number.isInteger(population) && population >= 0 && population < populations);
    assert.ok(shape >= 0 && shape < 1);
  }
});

test('every particle stays inside the recorded bounds in all four scale combinations', () => {
  const snapshot = system();
  const family = (metres: number) => 8 + 6 * Math.asinh(metres / 3e10);
  for (const b of model(snapshot).belts) {
    const particles = beltParticles(b);
    for (const distanceMode of ['logarithmic', 'linear'] as const) for (const sizeMode of ['exaggerated', 'real'] as const) {
      const context: BeltScaleContext = { hostKind: 'Star', distanceMode, sizeMode, hostDisplayRadius: 3, metresPerUnit: 4e9, hostRadiusM: RSUN, familyRadius: family };
      const mapping = beltDisplayMapping(b.innerM, b.outerM, context)!;
      assert.ok(Math.abs(mapping.radius(b.innerM) - mapping.inner) < 1e-12 && Math.abs(mapping.radius(b.outerM) - mapping.outer) < 1e-12);
      let lowest = Infinity, highest = -Infinity, tallest = 0;
      for (let i = 0; i < particles.count; i++) {
        const r = beltParticleRadius(particles.position[i * 3], mapping.inner, mapping.outer);
        lowest = Math.min(lowest, r); highest = Math.max(highest, r);
        tallest = Math.max(tallest, Math.abs(particles.position[i * 3 + 2]) * beltThicknessSigma(r, b.thicknessAspect, mapping.inner, mapping.outer));
      }
      const tolerance = 1e-9 * mapping.outer;
      assert.ok(lowest >= mapping.inner - tolerance && highest <= mapping.outer + tolerance, distanceMode + '/' + sizeMode);
      // The soft edges still reach close to both recorded bounds.
      assert.ok(lowest < mapping.inner + 0.15 * (mapping.outer - mapping.inner));
      assert.ok(highest > mapping.outer - 0.05 * (mapping.outer - mapping.inner));
      // Restrained illustrative thickness: never a wall taller than the belt is wide.
      assert.ok(tallest <= BELT_THICKNESS.clip * BELT_THICKNESS.widthCap * (mapping.outer - mapping.inner) + tolerance);
    }
  }
});

test('distribution is irregular but natural: clumped, never empty, no fully empty sparse regions; prefixes are representative', () => {
  const b = model().belts[1];
  const particles = beltParticles(b);
  const bins = new Array(72).fill(0);
  for (let i = 0; i < particles.count; i++) bins[Math.floor(particles.position[i * 3 + 1] / (2 * Math.PI) * 72) % 72]++;
  const mean = particles.count / 72;
  const cv = Math.sqrt(bins.reduce((s, n) => s + (n - mean) ** 2, 0) / 72) / mean;
  assert.ok(Math.min(...bins) > 0.3 * mean, 'no empty azimuth');
  assert.ok(cv > 0.06 && cv < 0.5, 'azimuthal clumping cv ' + cv.toFixed(3));
  const structure = beltStructure(b.seed, b.archetype);
  assert.ok(structure.sparse.length >= 2);
  for (const [centre, , depth] of structure.sparse) {
    assert.ok(depth < 0.9);
    assert.ok(structure.radial(centre) > 0);
  }
  assert.equal(structure.radial(-0.01), 0);
  assert.equal(structure.radial(1.01), 0);
  // A drawn prefix (level of detail) has the same radial statistics.
  const meanQ = (n: number) => { let s = 0; for (let i = 0; i < n; i++) s += particles.position[i * 3]; return s / n; };
  assert.ok(Math.abs(meanQ(1000) - meanQ(particles.count)) < 0.04);
});

test('particle pools, the system budget and the level of detail are bounded', () => {
  const belts = model().belts;
  for (const b of belts) assert.ok(b.particles >= BELT_PARTICLES.min && b.particles <= BELT_PARTICLES.max);
  const many: ResolvedBelt[] = Array.from({ length: 12 }, (_, i) => ({ ...belts[1], key: belts[1].key + i, particles: BELT_PARTICLES.max }));
  const capped = applySystemParticleBudget(many);
  assert.ok(capped.reduce((s, b) => s + b.particles, 0) <= BELT_PARTICLES.systemMax);
  assert.deepEqual(applySystemParticleBudget(belts).map(b => b.particles), belts.map(b => b.particles));
  assert.equal(beltVisibleCount(20000, 0, 1), BELT_LOD.minCount);
  assert.equal(beltVisibleCount(300, 0, 1), 300);
  assert.equal(beltVisibleCount(20000, 1e12, 1), 20000);
  assert.equal(beltVisibleCount(0, 1e6, 1), 0);
  let previous = 0;
  for (const area of [1e3, 1e4, 1e5, 3e5, 1e6]) {
    const n = beltVisibleCount(20000, area, 1);
    assert.ok(n >= previous); previous = n;
  }
  assert.ok(beltVisibleCount(20000, 1e5, 0.6) < beltVisibleCount(20000, 1e5, 1.2));
});

test('recorded mass informs a bounded, order-preserving presentation density only', () => {
  assert.equal(beltDensityFactor(null), 1);
  assert.equal(beltDensityFactor(-1), 1);
  assert.equal(beltDensityFactor(BELT_DENSITY.referenceKgM2), 1);
  let previous = 0;
  for (const sigma of [1e-9, 1e-3, 1, 1e3, 3e3, 1e4, 1e8]) {
    const f = beltDensityFactor(sigma);
    assert.ok(f >= previous && f >= BELT_DENSITY.min && f <= BELT_DENSITY.max); previous = f;
  }
});

test('compositions look distinct: icy bright and cool, rocky warm with dark bodies, metallic glints', () => {
  const albedo = (key: keyof typeof BELT_COMPOSITIONS) => BELT_COMPOSITIONS[key].populations.reduce((s, p) => s + p.weight * p.albedo, 0);
  assert.ok(albedo('icy') > 2 * albedo('rocky'));
  assert.ok(BELT_COMPOSITIONS.rocky.populations.some(p => p.albedo < 0.1));
  assert.ok(BELT_COMPOSITIONS.metallic.populations[0].glint > 0.5);
  assert.ok(BELT_COMPOSITIONS.rocky.populations.every(p => p.glint === 0));
  for (const key of Object.keys(BELT_COMPOSITIONS) as (keyof typeof BELT_COMPOSITIONS)[]) {
    assert.ok(Math.abs(BELT_COMPOSITIONS[key].populations.reduce((s, p) => s + p.weight, 0) - 1) < 1e-9, key);
  }
  const icyTint = BELT_COMPOSITIONS.icy.populations[0].tintSrgb, rockyTint = BELT_COMPOSITIONS.rocky.populations[0].tintSrgb;
  assert.ok(icyTint[2] > icyTint[0] && rockyTint[0] > rockyTint[2]);
  // Shader albedo colours keep the stated luminance albedo.
  const [b] = model().belts;
  const colours = populationAlbedos(b).albedo;
  const luma = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  assert.ok(Math.abs(luma(colours[0]) - BELT_COMPOSITIONS.metallic.populations[0].albedo) < 1e-9);
});

test('belts orient onto the inferred ADR-0005 plane and keep its provenance', () => {
  const tree = buildHierarchy(system());
  const record = (tree.nodes.get(0)!.scan.Rings as RawScan[])[2];
  const plane = beltPlaneForHost(tree, 0, record);
  assert.equal(plane.basis, 'planetary-mean');
  assert.equal(plane.planetCount, 2);
  const view = createBeltView(model().belts[1], beltParticles(model().belts[1]), 1024, createBeltBoundsGeometry(), plane.normal);
  const up = new THREE.Vector3(0, 0, 1).applyQuaternion(view.group.quaternion);
  assert.ok(Math.abs(up.x - plane.normal.x) < 1e-9 && Math.abs(up.y - plane.normal.y) < 1e-9 && Math.abs(up.z - plane.normal.z) < 1e-9);
  const report = buildBodyReport(tree.nodes.get(0)!, tree);
  const belts = report.sections.find(s => s.title === 'ASTEROID BELTS')!.facts;
  assert.ok(belts.some(f => f.label.endsWith('placeholder plane') && /Estimated from 2 planet orbits/.test(f.value)));
  assert.ok(belts.some(f => f.label === 'Belt rendering' && /Illustrative/.test(f.value)));
  assert.ok(belts.some(f => f.label === '  Belt Test A B Belt surface density (derived)'));
  assert.ok(belts.some(f => f.label === '  Belt Test A A Belt look' && /Metallic/.test(f.value)));
  view.dispose();
});

test('the Asterion Reach B demo belt and its cluster resolve with an exact identity', () => {
  const tree = buildHierarchy(DEMO_SYSTEM);
  const host = tree.nodes.get(2)!;
  const m = beltSystemModel(host.scan, host.kind, tree.address, host.id)!;
  assert.equal(m.belts.length, 1);
  assert.equal(m.belts[0].name, 'Asterion Reach B A Belt');
  assert.equal(m.belts[0].seed, beltSeed('9007199254741999', 2, 'Asterion Reach B A Belt', 0));
  assert.equal(beltPlaneForHost(tree, 2, (host.scan.Rings as RawScan[])[0]).basis, 'planetary-mean');
});

// --- Lighting -------------------------------------------------------------------

test('Lambert-sphere phase function: full, quarter and new phase', () => {
  assert.ok(Math.abs(lambertSpherePhase(0) - 1) < 1e-12);
  assert.ok(Math.abs(lambertSpherePhase(Math.PI / 2) - 1 / Math.PI) < 1e-12);
  assert.ok(Math.abs(lambertSpherePhase(Math.PI)) < 1e-12);
});

function lights(): BeltLightInputs {
  const tree = buildHierarchy(system());
  const physical = positionsAt(tree, Date.parse(EPOCH), 'linear', 1);
  const illumination = computeSystemIllumination(tree, Date.parse(EPOCH), 0, physical);
  return beltLightInputs(tree, illumination, 0, systemLightingExposure(tree), Math.sqrt(8.7414e9 * 3.4738e11));
}

test('belt particles use the Priority 3.5 per-star contract: host light at the physical radius, planet display key', () => {
  const input = lights();
  assert.ok(input.host && input.host.y > 0);
  assert.equal(input.status, 'known');
  assert.equal(input.others.length, 0);
  const albedo: [number, number, number] = [0.2, 0.18, 0.15];
  const toward = { x: 1, y: 0, z: 0 };
  const shade = (rho: number, mode: 'physical' | 'exploration' = 'physical') =>
    beltParticleRadiance(input, { albedo, rho, toHost: toward, toViewer: toward, mode });
  // Full phase, physical mode: (2/3) A E gain / pi with the planet display key.
  const at = shade(1);
  const key = displayKey(input.host!.y, input.referenceY);
  assert.ok(Math.abs(at.key - key) < 1e-12);
  const expected = BELT_SHADING.discFactor * albedo[1] * input.host!.rgb[1] * (key / input.host!.y) / Math.PI;
  assert.ok(Math.abs(at.rgb[1] - expected) < 1e-9 * expected);
  assert.equal(at.cue, 0);
  // Brighter physical irradiance is always brighter on screen (inner > outer).
  assert.ok(shade(0.2).rgb[1] > shade(1).rgb[1] && shade(1).rgb[1] > shade(5).rgb[1]);
  // Phase: lit from behind the viewer vs. toward the viewer (new phase).
  const back = beltParticleRadiance(input, { albedo, rho: 1, toHost: toward, toViewer: { x: -1, y: 0, z: 0 }, mode: 'physical' });
  assert.ok(back.rgb[1] < 1e-9 * at.rgb[1]);
});

test('Exploration assistance is neutral, illustrative, zero in Physical and fades out in daylight', () => {
  // A faint, red source (e.g. a Y dwarf) must not become red daylight.
  const dim: BeltLightInputs = { status: 'known', referenceY: 1, merged: 0, others: [],
    host: { rgb: [3e-6, 4e-7, 1e-8], y: 5e-7, referenceRadiusM: 1e9 }, othersY: 0 };
  const albedo: [number, number, number] = [0.1, 0.1, 0.1];
  const args = { albedo, rho: 1, toHost: { x: 0, y: 0, z: 1 }, toViewer: { x: 1, y: 0, z: 0 } };
  const physical = beltParticleRadiance(dim, { ...args, mode: 'physical' });
  const exploration = beltParticleRadiance(dim, { ...args, mode: 'exploration' });
  assert.equal(physical.cue, 0);
  assert.ok(exploration.cue > 0);
  const extra = exploration.rgb.map((c, i) => c - physical.rgb[i]);
  assert.ok(Math.abs(extra[0] - extra[2]) < 1e-12 * Math.max(1, extra[0]) && extra[0] > 0, 'neutral cue');
  assert.ok(Math.abs(exploration.cue - visibilityStrength(exploration.key, 'exploration') * (BELT_SHADING.cueFloor + BELT_SHADING.cueSlope * BELT_SHADING.discFactor * lambertSpherePhase(Math.PI / 2))
    - BELT_SHADING.locator * exploration.key * BELT_SHADING.discFactor - BELT_SHADING.floor) < 1e-12);
  // Daylight: the planet-style cue is gone; only the night-side locator
  // remains, a fixed neutral fraction of the particle's own full-phase key.
  const bright: BeltLightInputs = { ...dim, host: { rgb: [400, 400, 400], y: 400, referenceRadiusM: 1e9 } };
  const day = beltParticleRadiance(bright, { ...args, mode: 'exploration' });
  assert.ok(Math.abs(day.cue - BELT_SHADING.locator * day.key * BELT_SHADING.discFactor - BELT_SHADING.floor) < 1e-12);
  assert.equal(beltParticleRadiance(bright, { ...args, mode: 'physical' }).cue, 0);
  // Brighter environments stay brighter with the locator included (new phase).
  const away = { ...args, toHost: { x: -1, y: 0, z: 0 } };
  assert.ok(beltParticleRadiance(bright, { ...away, mode: 'exploration' }).rgb[1] > beltParticleRadiance(dim, { ...away, mode: 'exploration' }).rgb[1]);
  // Unknown light: shape-only cue, never a stellar colour.
  const unknown: BeltLightInputs = { status: 'unknown', referenceY: null, merged: 0, others: [], host: null, othersY: 0 };
  const shapeOnly = beltParticleRadiance(unknown, { ...args, mode: 'exploration' });
  assert.ok(shapeOnly.rgb[0] > 0 && Math.abs(shapeOnly.rgb[0] - shapeOnly.rgb[1]) < 1e-15);
  assert.deepEqual(beltParticleRadiance(unknown, { ...args, mode: 'physical' }).rgb, [0, 0, 0]);
});

test('belts around black holes or stars without radius/temperature get no invented host light', () => {
  const snapshot = system();
  const hole: SystemSnapshot = { ...snapshot, bodies: [{ ...snapshot.bodies[0], scan: { ...snapshot.bodies[0].scan, StarType: 'H', SurfaceTemperature: 0 } }, ...snapshot.bodies.slice(1)] };
  const missing: SystemSnapshot = { ...snapshot, bodies: [{ ...snapshot.bodies[0], scan: { ...snapshot.bodies[0].scan, SurfaceTemperature: undefined } }, ...snapshot.bodies.slice(1)] };
  for (const s of [hole, missing]) {
    const tree = buildHierarchy(s);
    const illumination = computeSystemIllumination(tree, Date.parse(EPOCH), 0);
    const input = beltLightInputs(tree, illumination, 0, systemLightingExposure(tree), 1e10);
    assert.equal(input.host, null);
    assert.equal(input.others.length, 0);
  }
});

test('GLSL mirrors the CPU reference and the display contract (pinned constants, no glow)', () => {
  assert.ok(BELT_VERTEX_SHADER.includes('#define DISPLAY_KEY ' + BELT_DISPLAY_CONSTANTS.key.toFixed(1)));
  assert.ok(BELT_VERTEX_SHADER.includes('#define KEY_P 0.5') && BELT_VERTEX_SHADER.includes('#define KEY_Q 0.35'));
  assert.ok(BELT_VERTEX_SHADER.includes('#define MAX_GAIN ' + BELT_DISPLAY_CONSTANTS.maxGain.toExponential(9)));
  assert.ok(BELT_VERTEX_SHADER.includes('#define CUE_FLOOR 0.08') && BELT_VERTEX_SHADER.includes('#define CUE_SLOPE 0.92'));
  assert.ok(BELT_VERTEX_SHADER.includes('#define CUE_MIN_ALBEDO ' + BELT_SHADING.cueMinAlbedo));
  assert.ok(BELT_VERTEX_SHADER.includes('#define LOCATOR ' + BELT_SHADING.locator));
  assert.ok(BELT_VERTEX_SHADER.includes('float locator = beltExploration > 0.5 ? LOCATOR * key : 0.0;'));
  assert.ok(BELT_VERTEX_SHADER.includes('#define EXPLORATION_FLOOR ' + BELT_SHADING.floor.toFixed(1)));
  assert.ok(BELT_VERTEX_SHADER.includes('log( 1e-18 + absoluteKey ) / log( 10.0 ) + 18.0'));
  assert.ok(BELT_VERTEX_SHADER.includes('float absoluteKey = min( k / max( beltObserverGain, 1.0 ), k );'));
  assert.ok(BELT_VERTEX_SHADER.includes('( sin( a ) + ( PI - a ) * cos( a ) ) / PI'));
  assert.ok(BELT_VERTEX_SHADER.includes(BELT_SPRITE_PX.min.toString()));
  assert.ok(BELT_FRAGMENT_SHADER.includes('#include <tonemapping_fragment>'));
  assert.ok(!/emissive|Additive/i.test(BELT_VERTEX_SHADER + BELT_FRAGMENT_SHADER));
});

test('the GPU view: one non-pickable, non-additive draw; mode changes rewrite uniforms only; LOD is bounded', () => {
  const b = model().belts[1];
  const particles = beltParticles(b);
  const view = createBeltView(b, particles, 1024, createBeltBoundsGeometry(), { x: 0, y: 0, z: 1 });
  const material = view.points.material as THREE.ShaderMaterial;
  assert.equal(material.blending, THREE.NormalBlending);
  assert.equal(material.depthWrite, false);
  assert.equal(material.customProgramCacheKey(), BELT_PROGRAM);
  const hits: THREE.Intersection[] = [];
  view.points.raycast(new THREE.Raycaster(), hits);
  assert.equal(hits.length, 0);
  const attribute = view.points.geometry.getAttribute('position') as THREE.BufferAttribute;
  const family = (metres: number) => 8 + 6 * Math.asinh(metres / 3e10);
  const base: BeltScaleContext = { hostKind: 'Star', distanceMode: 'logarithmic', sizeMode: 'exaggerated', hostDisplayRadius: 3, metresPerUnit: 4e9, hostRadiusM: RSUN, familyRadius: family };
  view.setDisplay(beltDisplayMapping(b.innerM, b.outerM, base)!, 0.012);
  assert.equal(view.outerDisplayRadius(), family(b.outerM));
  view.setDisplay(beltDisplayMapping(b.innerM, b.outerM, { ...base, sizeMode: 'real' })!, 0.012);
  assert.equal(view.outerDisplayRadius(), b.outerM / 4e9);
  assert.equal(view.points.geometry.getAttribute('position'), attribute);
  assert.equal(attribute.version, 0); // never re-uploaded
  assert.ok(view.points.geometry.boundingSphere!.radius >= view.outerDisplayRadius());
  const camera = new THREE.PerspectiveCamera(45, 1.6, 0.01, 1e6);
  const far = (distance: number) => {
    camera.position.set(0, -distance * 0.6, distance * 0.8); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(); camera.updateProjectionMatrix();
    view.group.updateMatrixWorld(true);
    return view.updateLod(camera, 1000, 1);
  };
  const distant = far(view.outerDisplayRadius() * 40), mid = far(view.outerDisplayRadius() * 3), near = far(view.outerDisplayRadius() * 1.2);
  assert.ok(distant >= Math.min(particles.count, BELT_LOD.minCount) && distant < mid && mid <= near);
  assert.equal(near, particles.count);
  assert.equal(view.points.geometry.drawRange.count, near);
  view.setSelected(true);
  assert.equal(view.group.children.filter(c => c.visible).length, 3);
  view.setSelected(false);
  assert.equal(view.group.children.filter(c => c.visible).length, 1);
  view.dispose();
});

test('Exploration assistance never inverts physical brightness ordering (sweep of irradiance, all phases)', () => {
  const albedo: [number, number, number] = [0.075, 0.07, 0.065]; // darkest rocky population
  for (const toViewer of [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: -1, y: 0, z: 0 }]) {
    for (const mode of ['exploration', 'physical'] as const) {
      let previous = -1;
      for (let e = -14; e <= 4; e += 0.05) {
        const y = 10 ** e;
        const input: BeltLightInputs = { status: 'known', referenceY: 100, merged: 0, others: [], host: { rgb: [y, y, y], y, referenceRadiusM: 1e9 }, othersY: 0 };
        const value = beltParticleRadiance(input, { albedo, rho: 1, toHost: { x: 1, y: 0, z: 0 }, toViewer, mode }).rgb[1];
        assert.ok(value >= previous - 1e-15, mode + ' ' + JSON.stringify(toViewer) + ' at 1e' + e.toFixed(2));
        previous = value;
      }
    }
  }
});

// --- Keplerian particle motion (illustrative circular orbits) ---------------------
import {
  BELT_MOTION, beltClock, beltHostGravity, beltMotion, beltParticleOrbitRho, beltParticleRate, beltParticleRevolutions, keplerPeriodSeconds
} from '../src/domain/asteroidBelts.ts';
const DAY = 86400e3;
const effectivePeriod = (motion: NonNullable<ReturnType<typeof beltMotion>>, rho: number) =>
  motion.tickSeconds * BELT_MOTION.phaseUnits / beltParticleRate(motion, rho);

test('Keplerian rates: recorded mass, omega = sqrt(GM/r^3), period ratios (Ro/Ri)^1.5, inner faster', () => {
  const [a, b] = model().belts;
  assert.ok(Math.abs(keplerPeriodSeconds(AU, BELT_MOTION.gmSun) / 86400 - 365.25) < 0.3);
  for (const belt of [a, b]) {
    const m = belt.motion!;
    assert.equal(m.gm, 1 * BELT_MOTION.gmSun); // StellarMass 1 recorded
    const inner = beltParticleOrbitRho(0, belt.innerM, belt.outerM, m.referenceRadiusM);
    const outer = beltParticleOrbitRho(1, belt.innerM, belt.outerM, m.referenceRadiusM);
    assert.ok(Math.abs(effectivePeriod(m, inner) / keplerPeriodSeconds(belt.innerM, m.gm) - 1) < 1e-6);
    assert.ok(Math.abs(effectivePeriod(m, outer) / keplerPeriodSeconds(belt.outerM, m.gm) - 1) < 5e-5, 'outer ' + belt.name);
    const ratio = effectivePeriod(m, outer) / effectivePeriod(m, inner);
    assert.ok(Math.abs(ratio / (belt.outerM / belt.innerM) ** 1.5 - 1) < 5e-5);
    // Differential rotation: strictly decreasing rate outward (never rigid).
    let previous = Infinity;
    for (let q = 0; q <= 1; q += 0.05) {
      const rate = beltParticleRate(m, beltParticleOrbitRho(q, belt.innerM, belt.outerM, m.referenceRadiusM));
      assert.ok(rate < previous); previous = rate;
    }
    assert.ok(beltParticleRate(m, inner) <= BELT_MOTION.maxRevPerTick * BELT_MOTION.phaseUnits);
  }
});

test('phases are a pure function of simulated UTC: deterministic, seek/backward/pause consistent', () => {
  const m = model().belts[1].motion!;
  const rho = 0.73;
  const at = (utc: number) => beltParticleRevolutions(m, rho, beltClock(m, utc));
  const t0 = Date.parse('2026-11-19T00:00:00Z');
  assert.equal(at(t0), at(t0));
  // Stepping forward in small increments (playback) reaches the same phase as a direct seek.
  let stepped = at(t0);
  const rate = beltParticleRate(m, rho) / BELT_MOTION.phaseUnits / m.tickSeconds; // rev per second
  for (let k = 0; k < 1000; k++) stepped = (stepped + rate * 3600) % 1;
  const direct = at(t0 + 1000 * 3600e3);
  assert.ok(Math.min(Math.abs(direct - stepped), 1 - Math.abs(direct - stepped)) < 1e-6);
  // Backward seek and NOW: the same UTC always gives the same phase.
  const before = at(t0 - 400 * DAY);
  at(t0 + 9000 * DAY);
  assert.equal(at(t0 - 400 * DAY), before);
  // Pause: no UTC change, no phase change.
  assert.equal(at(t0 + 123456), at(t0 + 123456));
  // Times before the epoch wrap exactly.
  const early = beltClock(m, BELT_MOTION.epochMs - 5 * m.tickSeconds * 1000);
  assert.equal(early.ticks, BELT_MOTION.phaseUnits - 5);
  assert.ok(early.fraction < 1e-6);
});

test('long spans and high warp: exact fixed-point phase (BigInt reference), smooth sub-second motion', () => {
  const first = model().belts[0];
  const inner = first.motion!; // fastest: hour-scale periods
  const rho = beltParticleOrbitRho(0, first.innerM, first.outerM, inner.referenceRadiusM);
  const n = BigInt(beltParticleRate(inner, rho));
  for (const utc of [Date.parse('2026-11-19T00:00:00Z'), Date.parse('2300-01-01T00:00:00Z'), Date.parse('3312-11-19T12:00:00Z')]) {
    const clock = beltClock(inner, utc);
    const totalTicks = BigInt(Math.floor((utc - BELT_MOTION.epochMs) / 1000 / inner.tickSeconds));
    const exact = Number((n * totalTicks) % 4294967296n) / 4294967296;
    const got = beltParticleRevolutions(inner, rho, { ticks: clock.ticks, fraction: 0 });
    assert.ok(Math.abs(got - exact) < 1e-9, 'exact at ' + new Date(utc).toISOString());
    // One simulated second later (a high-warp frame step): the expected small advance, no jitter.
    const step = beltParticleRevolutions(inner, rho, beltClock(inner, utc + 1000)) - beltParticleRevolutions(inner, rho, clock);
    const expected = Number(n) / 4294967296 / inner.tickSeconds;
    assert.ok(Math.abs(((step % 1) + 1) % 1 - expected) < 1e-6, 'step at ' + new Date(utc).toISOString());
  }
  // Revolutions stay inside [0, 1): no growth, no NaN at any date.
  for (const years of [0, 1, 10, 100, 1286, -50]) {
    const value = beltParticleRevolutions(inner, rho, beltClock(inner, BELT_MOTION.epochMs + years * 365.25 * DAY));
    assert.ok(value >= 0 && value < 1);
  }
});

test('missing or invalid host mass: stationary belt, explained, no invented period', () => {
  const snapshot = system();
  for (const [mass, pattern] of [[undefined, /not recorded/], [0, /invalid/], ['heavy', /invalid/], [-1, /invalid/]] as const) {
    const scan = { ...snapshot.bodies[0].scan, StellarMass: mass };
    const m = beltSystemModel(scan, 'Star', snapshot.address, 0)!;
    assert.equal(m.gravity.gm, null);
    assert.match(m.gravity.reason!, pattern);
    assert.ok(m.belts.every(b => b.motion === null));
    const tree = buildHierarchy({ ...snapshot, bodies: [{ ...snapshot.bodies[0], scan }, ...snapshot.bodies.slice(1)] });
    const facts = buildBodyReport(tree.nodes.get(0)!, tree).sections.find(s => s.title === 'ASTEROID BELTS')!.facts;
    assert.ok(facts.some(f => f.label === '  Particle motion' && f.value === 'Stationary'));
  }
  assert.equal(beltHostGravity({ MassEM: 2 }, 'Planet').gm, 2 * BELT_MOTION.gmEarth);
  assert.equal(beltMotion(1e9, 2e9, Number.NaN), null);
  const tree = buildHierarchy(system());
  const facts = buildBodyReport(tree.nodes.get(0)!, tree).sections.find(s => s.title === 'ASTEROID BELTS')!.facts;
  assert.ok(facts.some(f => /particle periods \(illustrative\)/.test(f.label) && /inner/.test(f.value)));
});

test('motion never changes radial bounds or depends on scale mode; GPU path is uniforms only', () => {
  const b = model().belts[1];
  const view = createBeltView(b, beltParticles(b), 1024, createBeltBoundsGeometry(), { x: 0, y: 0, z: 1 });
  const uniforms = (view.points.material as THREE.ShaderMaterial).uniforms;
  const family = (metres: number) => 8 + 6 * Math.asinh(metres / 3e10);
  const base: BeltScaleContext = { hostKind: 'Star', distanceMode: 'logarithmic', sizeMode: 'exaggerated', hostDisplayRadius: 3, metresPerUnit: 4e9, hostRadiusM: RSUN, familyRadius: family };
  const physical = () => [uniforms.beltInnerRel.value, uniforms.beltOuterRel.value, uniforms.beltRevPerTick.value];
  const before = physical();
  view.setDisplay(beltDisplayMapping(b.innerM, b.outerM, { ...base, sizeMode: 'real' })!, 0.012);
  view.setDisplay(beltDisplayMapping(b.innerM, b.outerM, { ...base, distanceMode: 'linear' })!, 0.012);
  assert.deepEqual(physical(), before); // mode-independent physical orbit radii and rate
  const quaternion = view.group.quaternion.clone(), attribute = view.points.geometry.getAttribute('position') as THREE.BufferAttribute;
  view.updateTime(Date.parse('2026-11-19T00:00:00Z'));
  const ticks = uniforms.beltTicks.value;
  view.updateTime(Date.parse('2027-01-01T00:00:00Z'));
  assert.notEqual(uniforms.beltTicks.value, ticks);
  assert.ok(view.group.quaternion.equals(quaternion), 'the belt is never rotated as a rigid body');
  assert.equal(attribute.version, 0, 'no buffer upload for time');
  // Rho spans exactly the recorded bounds.
  assert.ok(Math.abs(Number(before[0]) * b.motion!.referenceRadiusM - b.innerM) < 1e-3 * b.innerM);
  assert.ok(Math.abs(Number(before[1]) * b.motion!.referenceRadiusM - b.outerM) < 1e-3 * b.outerM);
  assert.ok(BELT_VERTEX_SHADER.includes('uint whole = n * beltTicks;'));
  assert.ok(BELT_VERTEX_SHADER.includes('pow( rho, -1.5 )'));
  assert.ok(!/beltRadial\[/.test(BELT_VERTEX_SHADER));
  view.dispose();
});
