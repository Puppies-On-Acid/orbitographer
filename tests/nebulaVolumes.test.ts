import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildNebulaIndex, catalogueFromRuntime } from '../src/domain/nebulaCatalogue.ts';
import { evaluateNebulaEnvironment, type NebulaEnvironment } from '../src/domain/nebulaEnvironment.ts';
import { galacticContextFor, type EliteGalacticVector } from '../src/domain/galacticCoordinates.ts';
import { eliteToDisplay } from '../src/domain/galacticSky.ts';
import { REVIEWED_NEBULAE } from '../src/domain/nebulaExtents.ts';
import {
  CURATED_VOLUMES, EMPTY_VOLUME_PLAN, NEBULA_VOLUME_RECIPE_VERSION, VOLUME_LIMITS, centerFromObserver, compositeVolumes, describeVolumes,
  guaranteedInsideRadius, marchVolumeLocal, nebulaVolumeRecipe, planNebulaVolumes, volumeField, volumePixel, volumeScale, volumeSeed,
  type PlannedVolume
} from '../src/domain/nebulaVolumes.ts';
import { RUNTIME_JSON } from '../scripts/m3/runtime-nebula-path.ts';

const index = buildNebulaIndex(catalogueFromRuntime(JSON.parse(readFileSync(RUNTIME_JSON, 'utf8'))));
const known = (p: EliteGalacticVector) => galacticContextFor({ address: '1', galacticPosition:
  { ...p, sourceEvent: 'FSDJump', observedAt: 't', journalFile: 'j', conflictDetected: false } });
const env = (name: string, p: EliteGalacticVector, quality: 'basic' | 'enhanced' = 'enhanced') =>
  evaluateNebulaEnvironment(index, { name, context: known(p) }, { quality });
const plan = (e: NebulaEnvironment, previews: 'illustrative' | 'established' = 'illustrative', quality: 'basic' | 'enhanced' = 'enhanced') =>
  planNebulaVolumes(e, { quality, previews });
const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const byName = (p: { volumes: readonly PlannedVolume[] }, name: string) => p.volumes.find(v => v.recipe.name === name);
const entry = (name: string) => { const e = index.byId(name); if (!e) throw new Error(name); return e; };

/** EDSM journal positions used by native QA (scripts/m3/nebula-exterior-qa-journal.mjs). */
const P = {
  sol: { x: 0, y: 0, z: 0 },
  v1332: { x: 593.625, y: -430.84375, z: -1071.78125 },
  v2003: { x: 581.875, y: -427.15625, z: -1070.21875 },
  v353: { x: 575.9375, y: -429.5, z: -1076.71875 },
  hr1950: { x: 605, y: -386.6875, z: -1160.5625 },
  bleia: { x: -461.5, y: -91.5625, z: 4603.375 },
  musca: { x: 417.71875, y: -1.96875, z: 275.375 },
  hip17125: { x: -95.875, y: -128.75, z: -316.5625 },
  merope: { x: -78.59375, y: -149.625, z: -340.53125 },
  kayNear: { x: -8276, y: -1218.5625, z: 13368.65625 },
  lazHost: { x: 3886.78125, y: -660.6875, z: 33718.8125 },
  lazNear: { x: 3934.1875, y: -649.5625, z: 33715.03125 }
};

test('recipes are deterministic, versioned, seeded from exact identity; unreviewed real objects are never drawn', () => {
  const orion = entry('Orion Nebula');
  const a = nebulaVolumeRecipe(orion), b = nebulaVolumeRecipe(orion);
  assert.deepEqual(a, b);
  assert.equal(a?.version, NEBULA_VOLUME_RECIPE_VERSION);
  assert.equal(a?.seed, volumeSeed('Orion Nebula', 'PMD2009 48'));
  // Pinned seeds of the reference set (identity, not appearance).
  assert.deepEqual(['Orion Nebula', 'Lagoon Nebula', 'Coalsack', 'Pleiades', "Dr. Kay's Soul"].map(n => volumeSeed(n, entry(n).system).toString(16)),
    ['Orion Nebula', 'Lagoon Nebula', 'Coalsack', 'Pleiades', "Dr. Kay's Soul"].map(n => nebulaVolumeRecipe(entry(n))!.seed.toString(16)));
  // An unreviewed `real` object (its real shape is known) has no generic stand-in.
  assert.equal(nebulaVolumeRecipe(entry('Horsehead Nebula')), null);
  // Planetary exteriors reuse the C2 identity (axis/palette) of the same entry.
  const laz = nebulaVolumeRecipe(entry('Aemonz WZ-Y e6771 (Lazurite Nebula)'))!;
  assert.equal(laz.family, 'planetary'); assert.equal(laz.curated, false);
});

test('drawn fields respect reviewed extents: support inside the outer bound, envelope present inside the inner bound', () => {
  for (const [name, profile] of Object.entries(REVIEWED_NEBULAE)) {
    const rec = nebulaVolumeRecipe(entry(name));
    assert.ok(rec && CURATED_VOLUMES[name], name);
    assert.ok(rec.boundRadius <= profile.extent.radiusLy.max + 1e-9, `${name}: support ${rec.boundRadius} > ${profile.extent.radiusLy.max}`);
    assert.ok(guaranteedInsideRadius(rec) >= profile.extent.radiusLy.min, `${name}: inside ${guaranteedInsideRadius(rec)} < ${profile.extent.radiusLy.min}`);
    // The field is exactly zero just beyond the bounding sphere, in every direction.
    for (const d of [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0.6, y: -0.48, z: 0.64 }]) {
      const s = volumeField(rec, { x: d.x * rec.boundRadius * 1.001, y: d.y * rec.boundRadius * 1.001, z: d.z * rec.boundRadius * 1.001 });
      assert.equal(s.primary + s.secondary + s.core + s.dust, 0, name);
    }
  }
});

test('exterior direction and apparent size follow the catalogue position and the observer distance', () => {
  const sol = plan(env('Sol', P.sol));
  const orion = byName(sol, 'Orion Nebula')!;
  assert.equal(orion.evidence, 'established'); assert.equal(orion.presentation, 'exterior');
  const want = eliteToDisplay({ x: 594.906, y: -431.438, z: -1071.78 });
  assert.ok(Math.abs(orion.center.x - want.x) + Math.abs(orion.center.y - want.y) + Math.abs(orion.center.z - want.z) < 1e-6);
  assert.ok(Math.abs(orion.angularRadiusDeg - Math.asin(12 / orion.distanceLy) * 180 / Math.PI) < 1e-9);
  // Same line of sight at twice the distance: half the angular size (small angles).
  const rec = orion.recipe;
  const c = rec.center, far = { x: c.x * -1, y: c.y * -1, z: c.z * -1 }; // the mirror point: 2x distance from the nebula is Sol->Orion doubled
  const d1 = Math.hypot(c.x, c.y, c.z), d2 = Math.hypot(c.x - far.x, c.y - far.y, c.z - far.z);
  const th = (d: number) => Math.asin(rec.nominalRadius / d);
  assert.ok(Math.abs(th(d1) / th(d2) - d2 / d1) < 1e-3);
  assert.ok(Math.abs(centerFromObserver(rec, far).x / centerFromObserver(rec, P.sol).x - 2) < 1e-9);
});

test('resolved surface brightness does not fall with distance (no inverse-square dimming)', () => {
  const rec = nebulaVolumeRecipe(entry('Orion Nebula'))!;
  const scale = volumeScale(rec);
  const view = { x: 0.48, y: 0.6, z: 0.64 };
  const through = (d: number) => {
    const draw = { recipe: rec, scale, center: { x: view.x * d, y: view.y * d, z: view.z * d }, tauFront: 0, behindFraction: 1, weight: 1 };
    return lum(volumePixel(draw, view, 96).rgb);
  };
  const near = through(60), far = through(6000);
  assert.ok(near > 0);
  assert.ok(Math.abs(near / far - 1) < 0.02, `${near} vs ${far}`);
});

test('Galactic dust in front dims a nebula by exp(-tau); Enhanced never lifts light hidden by heavy extinction', () => {
  const rec = nebulaVolumeRecipe(entry('Orion Nebula'))!;
  const scale = volumeScale(rec);
  const c = { x: 0, y: 0, z: 300 }, dir = { x: 0, y: 0, z: 1 };
  const px = (tauFront: number, vis: 'natural' | 'enhanced') => lum(volumePixel({ recipe: rec, scale, center: c, tauFront, behindFraction: 1, weight: 1 }, dir, 64, vis).rgb);
  const clear = px(0, 'natural'), dusty = px(1.5, 'natural');
  assert.ok(Math.abs(dusty / clear - Math.exp(-1.5)) < 1e-6);
  // Enhanced lifts a clear view...
  assert.ok(px(0, 'enhanced') >= clear);
  // ...but behind tau = 6 the light stays below the floor of its own peak: not lifted.
  assert.ok(Math.abs(px(6, 'enhanced') / px(6, 'natural') - 1) < 1e-9);
});

test('reviewed vs predicted: established only with reviewed evidence; previews are optional, labelled and never promoted', () => {
  const sol = plan(env('Sol', P.sol));
  assert.equal(byName(sol, 'Orion Nebula')?.evidence, 'established');
  assert.equal(byName(sol, 'Coalsack')?.evidence, 'established'); // optical depth inferred from published extinction
  assert.equal(byName(sol, 'Pleiades')?.evidence, 'preview');     // illustrative optics: visibility unknown
  assert.equal(byName(sol, 'Lagoon Nebula'), undefined);           // obscured from Sol: never drawn
  const strict = plan(env('Sol', P.sol), 'established');
  assert.equal(strict.counts.preview, 0);
  assert.deepEqual(strict.volumes.map(v => v.recipe.name).sort(), ['Coalsack', 'Orion Nebula']);
  // Elite-generated objects can only ever be previews, even from inside their illustrative size.
  for (const p of [P.kayNear, { x: -8241.25, y: -1236.28125, z: 13439.1875 }]) {
    const k = byName(plan(env('k', p)), "Dr. Kay's Soul")!;
    assert.equal(k.evidence, 'preview');
    assert.notEqual(k.presentation, 'interior');
  }
  for (const v of plan(env('Greae Hypa UH-M c7-3', P.kayNear)).volumes) assert.equal(v.evidence, 'preview');
  const d = describeVolumes(sol)!;
  assert.match(d.legend, /2 NEBULAE IN VIEW/); assert.match(d.legend, /1 ILLUSTRATIVE PREVIEW/);
  assert.match(d.note, /EDAstro/); assert.match(d.note, /CMDR Orvidius and CMDR Marx/);
  assert.match(d.note, /Pleiades: illustrative preview \(visibility unknown; not established\)/);
});

test('Orion: interior (V1332 Orionis), reviewed boundary (V2003), just outside (V353), exterior (HR 1950)', () => {
  const inside = byName(plan(env('V1332 Orionis', P.v1332)), 'Orion Nebula')!;
  assert.equal(inside.evidence, 'established'); assert.equal(inside.presentation, 'interior'); assert.equal(inside.tauFront, 0);
  assert.match(describeVolumes(plan(env('V1332 Orionis', P.v1332)))!.legend, /INSIDE ORION NEBULA/);
  const boundary = byName(plan(env('V2003 Orionis', P.v2003)), 'Orion Nebula')!;
  assert.equal(boundary.evidence, 'boundary'); assert.equal(boundary.presentation, 'boundary');
  assert.match(describeVolumes(plan(env('V2003 Orionis', P.v2003)))!.legend, /ORION NEBULA BOUNDARY \(UNCERTAIN\)/);
  const outside = byName(plan(env('V353 Orionis', P.v353)), 'Orion Nebula')!;
  assert.equal(outside.evidence, 'established'); assert.equal(outside.presentation, 'exterior');
  assert.ok(outside.angularRadiusDeg > 30);
  const ext = byName(plan(env('HR 1950', P.hr1950)), 'Orion Nebula')!;
  assert.ok(ext.angularRadiusDeg > 6 && ext.angularRadiusDeg < 8);
});

test('boundary transition is continuous: brightness toward the centre changes smoothly across the support', () => {
  const rec = nebulaVolumeRecipe(entry('Orion Nebula'))!;
  const scale = volumeScale(rec);
  const axis = { x: 0.6, y: 0.0, z: 0.8 };
  const values: number[] = [];
  for (let k = 0; k <= 60; k++) {
    const d = rec.boundRadius * (0.7 + 0.6 * k / 60); // 0.7..1.3 x support radius
    const draw = { recipe: rec, scale, center: { x: axis.x * d, y: axis.y * d, z: axis.z * d }, tauFront: 0, behindFraction: 1, weight: 1 };
    values.push(lum(volumePixel(draw, axis, 96).rgb));
  }
  const peak = Math.max(...values);
  for (let k = 1; k < values.length; k++) assert.ok(Math.abs(values[k] - values[k - 1]) < 0.12 * peak, `jump at ${k}: ${values[k - 1]} -> ${values[k]}`);
});

test('overlaps blend deterministically and boundedly: additive light, summed optical depth, order-independent', () => {
  const plans = [plan(env('Greae Hypa DF-R d4-23', { x: -8241.25, y: -1236.28125, z: 13439.1875 })), plan(env('Sol', P.sol)), plan(env('V1332 Orionis', P.v1332))];
  for (const p of plans) {
    assert.ok(p.volumes.length <= VOLUME_LIMITS.total);
    assert.ok(p.counts.preview <= VOLUME_LIMITS.previews);
  }
  const p = plans[0];
  assert.ok(p.dropped > 0, 'the DF-R neighbourhood has more candidates than the bounded limit');
  const dir = { x: 0.3, y: 0.1, z: -0.95 };
  const parts = p.volumes.map(v => volumePixel(v, dir, 32));
  const sum = (arr: typeof parts) => arr.reduce((a, b) => ({ rgb: [a.rgb[0] + b.rgb[0], a.rgb[1] + b.rgb[1], a.rgb[2] + b.rgb[2]] as [number, number, number], tauEff: a.tauEff + b.tauEff }));
  const f = sum(parts), r = sum([...parts].reverse());
  const base: [number, number, number] = [0.2, 0.18, 0.15];
  const A = compositeVolumes(base, 1, f.rgb, f.tauEff), B = compositeVolumes(base, 1, r.rgb, r.tauEff);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(A.rgb[c] - B.rgb[c]) < 1e-12);
  // Same environment -> same plan key; another observer -> another key (stale results can never match).
  assert.equal(plan(env('Sol', P.sol)).key, plan(env('Sol', P.sol)).key);
  assert.notEqual(plan(env('Sol', P.sol)).key, plan(env('HR 1950', P.hr1950)).key);
});

test('unknown position, null environment and planetary hosts: nothing new is drawn (C2 keeps the host interior)', () => {
  const unknown = evaluateNebulaEnvironment(index, { name: 'Aemonz EQ-Y e1899', context: null });
  assert.equal(planNebulaVolumes(unknown, { quality: 'enhanced', previews: 'illustrative' }), EMPTY_VOLUME_PLAN);
  assert.equal(planNebulaVolumes(null, { quality: 'enhanced', previews: 'illustrative' }), EMPTY_VOLUME_PLAN);
  const host = plan(env('Aemonz WZ-Y e6771', P.lazHost));
  assert.equal(byName(host, 'Aemonz WZ-Y e6771 (Lazurite Nebula)'), undefined);
  // From a neighbour the same planetary nebula is a labelled exterior preview.
  const near = byName(plan(env('Aemonz TZ-X d1-2653', P.lazNear)), 'Aemonz WZ-Y e6771 (Lazurite Nebula)')!;
  assert.equal(near.evidence, 'preview'); assert.equal(near.presentation, 'exterior');
  assert.ok(near.angularRadiusDeg > 1 && near.angularRadiusDeg < 1.4);
});

test('distinct behaviours: dark clouds only absorb (light behind them), reflection is blue and illuminated, emission glows', () => {
  const coal = byName(plan(env('Sol', P.sol)), 'Coalsack')!;
  const toward = { x: coal.center.x, y: coal.center.y, z: coal.center.z };
  const px = volumePixel(coal, toward, 48);
  assert.equal(lum(px.rgb), 0);
  assert.ok(px.tauEff > 0.5);
  // A dark cloud removes nothing when no light lies behind it.
  assert.equal(Math.abs(volumePixel({ ...coal, behindFraction: 0 }, toward, 48).tauEff), 0);
  const ple = byName(plan(env('HIP 17125', P.hip17125)), 'Pleiades')!;
  const ray = marchVolumeLocal(ple.recipe, { x: -ple.center.x, y: -ple.center.y, z: -ple.center.z }, (() => { const d = Math.hypot(ple.center.x, ple.center.y, ple.center.z); return { x: ple.center.x / d, y: ple.center.y / d, z: ple.center.z / d }; })(), 64);
  assert.ok(ray.rgb[2] > ray.rgb[0], 'reflection nebulosity is blue');
  // Mean optical depth from Sol equals the inferred nominal (normalisation).
  assert.ok(Math.abs(volumeScale(coal.recipe).achievedMean - REVIEWED_NEBULAE.Coalsack.optics.opticalDepth!.nominal) < 1e-9);
});

test('Lagoon (recipe v2): localized Hourglass/cavity structure without raising the calibrated whole-nebula mean', () => {
  const lagoon = entry('Lagoon Nebula');
  const rec = nebulaVolumeRecipe(lagoon)!;
  const scale = volumeScale(rec);
  const optics = REVIEWED_NEBULAE['Lagoon Nebula'].optics.surfaceBrightness!;
  // Independent re-measurement of the mean projected surface brightness from Sol (the calibration geometry).
  const toward = centerFromObserver(rec, P.sol);
  const dist = Math.hypot(toward.x, toward.y, toward.z);
  const view = { x: toward.x / dist, y: toward.y / dist, z: toward.z / dist };
  const a = (() => { const c = { x: view.z, y: 0, z: -view.x }; const l = Math.hypot(c.x, c.z); return { x: c.x / l, y: 0, z: c.z / l }; })();
  const b = { x: view.y * a.z - view.z * a.y, y: view.z * a.x - view.x * a.z, z: view.x * a.y - view.y * a.x };
  const R = rec.nominalRadius, far = rec.boundRadius * 1.5, N = 1500, g = Math.PI * (3 - Math.sqrt(5));
  const L: number[] = [];
  for (let i = 0; i < N; i++) {
    const rr = Math.sqrt((i + 0.5) / N), x = rr * Math.cos(g * i) * R, y = rr * Math.sin(g * i) * R;
    const o = { x: a.x * x + b.x * y - view.x * far, y: a.y * x + b.y * y - view.y * far, z: a.z * x + b.z * y - view.z * far };
    L.push(lum(marchVolumeLocal(rec, o, view, 48).rgb) * scale.emission);
  }
  const mag = (l: number) => 22 - 2.5 * Math.log10(l);
  const mean = L.reduce((s, x) => s + x, 0) / N;
  assert.equal(optics.nominal, 23.5);
  assert.ok(Math.abs(mag(mean) - 23.5) < 0.05, `mean ${mag(mean)}`);
  // Redistributed, not brightened: no column brighter than the table's bright-region estimate (20 mag/arcsec^2).
  assert.ok(mag(Math.max(...L)) >= optics.min, `brightest ${mag(Math.max(...L))}`);
  // From Herschel 36 (inside): light is localized (half of it in a small part of the sky), not a uniform fog.
  const h36 = byName(plan(env('Herschel 36', { x: -468, y: -92.1875, z: 4474.625 })), 'Lagoon Nebula')!;
  assert.equal(h36.presentation, 'interior');
  const dirs: { x: number; y: number; z: number }[] = [];
  for (let i = 0; i < 1200; i++) { const y = 1 - 2 * (i + 0.5) / 1200, r = Math.sqrt(1 - y * y); dirs.push({ x: r * Math.cos(g * i), y, z: r * Math.sin(g * i) }); }
  const nat = dirs.map(d => lum(volumePixel(h36, d, 48, 'natural').rgb)), enh = dirs.map(d => lum(volumePixel(h36, d, 48, 'enhanced').rgb));
  const halfLight = (v: number[]) => { const s = [...v].sort((p, q) => q - p), t = s.reduce((x, y) => x + y, 0); let acc = 0, k = 0; while (acc < t / 2) acc += s[k++]; return k / v.length; };
  assert.ok(halfLight(nat) < 0.2, `half the light in ${halfLight(nat)} of the sky`);
  assert.ok(Math.max(...nat) > 4 * nat.reduce((s, x) => s + x, 0) / nat.length, 'bright localized structures stand out');
  assert.ok(nat.every(x => mag(x) >= optics.min - 0.5), 'no direction far brighter than the bright-region estimate');
  // Enhanced reveals more of the structure (never less) but stays localized.
  assert.ok(enh.every((x, i) => x >= nat[i] - 1e-12));
  assert.ok(halfLight(enh) < 0.2);
  // The ionised cavity opens toward Sol (+w): that side is darker than the Hourglass side.
  const along = (u: number, v: number, w: number) => { const d = { x: rec.u.x * u + rec.v.x * v + rec.w.x * w, y: rec.u.y * u + rec.v.y * v + rec.w.y * w, z: rec.u.z * u + rec.v.z * v + rec.w.z * w }; const l = Math.hypot(d.x, d.y, d.z); return { x: d.x / l, y: d.y / l, z: d.z / l }; };
  const core = rec.shape.coreOffset;
  const cone = (axis: { x: number; y: number; z: number }, deg: number) => {
    const cos = Math.cos(deg * Math.PI / 180), hits = dirs.filter(d => d.x * axis.x + d.y * axis.y + d.z * axis.z > cos);
    return hits.reduce((sum, d) => sum + lum(volumePixel(h36, d, 48).rgb), 0) / hits.length;
  };
  const hourglassSide = cone(along(core[0], core[1], core[2]), 30), solSide = cone(along(0, 0, 1), 30);
  assert.ok(hourglassSide > 3 * solSide, `${hourglassSide} vs ${solSide}`);
  // The dark lane ribbon: rays through it from Sol carry far more dust than rays 12 ly to the west.
  const ribbon = rec.shape.slabOffset;
  const tauAt = (u: number) => { const o = { x: rec.u.x * u + rec.v.x * ribbon[1] - view.x * far, y: rec.u.y * u + rec.v.y * ribbon[1] - view.y * far, z: rec.u.z * u + rec.v.z * ribbon[1] - view.z * far }; return marchVolumeLocal(rec, o, view, 96).tau; };
  assert.ok(tauAt(ribbon[0]) > 1.5 && tauAt(ribbon[0]) > 3 * tauAt(ribbon[0] - 12), `${tauAt(ribbon[0])} vs ${tauAt(ribbon[0] - 12)}`);
  // Galactic dust still applies; Enhanced never lifts light behind heavy extinction.
  const px = (tauFront: number, vis: 'natural' | 'enhanced') => lum(volumePixel({ ...h36, tauFront }, along(core[0], core[1] + 1.6, core[2]), 48, vis).rgb);
  assert.ok(Math.abs(px(1.2, 'natural') / px(0, 'natural') - Math.exp(-1.2)) < 1e-9);
  assert.ok(Math.abs(px(6, 'enhanced') / px(6, 'natural') - 1) < 1e-9);
});

test('curated shapes fit the GLSL uniform arrays (knots, globules: 3; cloud blobs: 4)', () => {
  for (const [name, p] of Object.entries(CURATED_VOLUMES)) {
    assert.ok(p.shape.knots.length <= 3 && p.shape.globules.length <= 3 && p.shape.blobs.length <= 4, name);
    for (const k of p.shape.knots) assert.ok(k[3] > 0, name);
    for (const gl of p.shape.globules) assert.ok(gl[3] > 0, name);
  }
});
