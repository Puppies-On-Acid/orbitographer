import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FAMILY_WEIGHTS, INTERIOR_FAMILIES, PLANETARY_INTERIOR_RECIPE_VERSION, compositeInterior, describeInterior, identitySeed,
  interiorHost, interiorLuminanceScale, interiorSteps, marchInterior, planetaryInteriorRecipe, type PlanetaryInteriorRecipe
} from '../src/domain/planetaryNebulaInterior.ts';
import { SKY_MODEL } from '../src/domain/galacticSky.ts';
import { buildNebulaIndex, catalogueFromRuntime } from '../src/domain/nebulaCatalogue.ts';
import { evaluateNebulaEnvironment } from '../src/domain/nebulaEnvironment.ts';
import { galacticContextFor, type EliteGalacticVector } from '../src/domain/galacticCoordinates.ts';
import { RUNTIME_JSON } from '../scripts/m3/runtime-nebula-path.ts';

const doc = JSON.parse(readFileSync(RUNTIME_JSON, 'utf8'));
const index = buildNebulaIndex(catalogueFromRuntime(doc));
const planetary = index.catalogue.entries.filter(e => e.type === 'planetary');
/** Prototype hosts (exact catalogue Name/System), one per family. */
export const PROTOTYPES = [
  ['Aemonz WZ-Y e6771 (Lazurite Nebula)', 'Aemonz WZ-Y e6771', 'jets'],
  ['Braisaa RN-T e3-3679 (Smoky Emerald Nebula)', 'Braisaa RN-T e3-3679', 'shell'],
  ['Brairee KD-S e4-2776 (Forgotten Twins Nebula)', 'Brairee KD-S e4-2776', 'bipolar'],
  ['Agnairy JH-U e3-2113 (Lexx Nebula)', 'Agnairy JH-U e3-2113', 'knotted']
] as const;
const recipeOf = (name: string, system: string) => planetaryInteriorRecipe({ name, system, type: 'planetary' });
const known = (p: EliteGalacticVector) => galacticContextFor({ address: '1', galacticPosition:
  { ...p, sourceEvent: 'FSDJump', observedAt: 't', journalFile: 'j', conflictDetected: false } });
const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** Displayed 8-bit levels of the nebula alone over a black galaxy, on a coarse equirect grid. */
function levels(rec: PlanetaryInteriorRecipe, w = 48, h = 24, quality: 'basic' | 'enhanced' = 'basic'): number[] {
  const k = interiorLuminanceScale(rec, quality), steps = interiorSteps(quality), out: number[] = [];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const lat = (0.5 - (j + 0.5) / h) * Math.PI, lon = (i + 0.5) / w * 2 * Math.PI;
    const d = { x: Math.cos(lat) * Math.sin(lon), y: Math.sin(lat), z: Math.cos(lat) * Math.cos(lon) };
    out.push(255 * lum(compositeInterior([0, 0, 0], 1, marchInterior(rec, d, steps), k, rec.saturation).rgb));
  }
  return out;
}

test('recipes are deterministic, versioned, catalogue-anchored and only for planetary entries', () => {
  for (const [name, system, family] of PROTOTYPES) {
    assert.ok(index.byId(name), `${name} is catalogued`);
    assert.equal(index.byId(name)!.system, system);
    const a = recipeOf(name, system), b = recipeOf(name, system);
    assert.deepEqual(a, b);
    assert.equal(a.family, family);
    assert.equal(a.version, PLANETARY_INTERIOR_RECIPE_VERSION);
    assert.equal(a.seed, identitySeed(name, system));
    assert.ok(Math.abs(Math.hypot(a.axis.x, a.axis.y, a.axis.z) - 1) < 1e-12);
  }
  assert.notEqual(identitySeed('A', 'B'), identitySeed('A', 'C'), 'System is part of the identity');
  assert.throws(() => planetaryInteriorRecipe({ name: 'Orion Nebula', system: 'PMD2009 48', type: 'real' }), /only for EDAstro `planetary`/);
});

test('every family is represented across the 5,527 catalogued planetary nebulae, weighted toward shells', () => {
  const counts = Object.fromEntries(INTERIOR_FAMILIES.map(f => [f, 0])) as Record<string, number>;
  for (const e of planetary) counts[planetaryInteriorRecipe(e).family]++;
  assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), 5527);
  for (const f of INTERIOR_FAMILIES) {
    const share = counts[f] / 5527;
    assert.ok(Math.abs(share - FAMILY_WEIGHTS[f]) < 0.03, `${f}: ${share.toFixed(3)} vs ${FAMILY_WEIGHTS[f]}`);
  }
  assert.ok(counts.shell > counts.bipolar && counts.shell > counts.jets);
});

test('only a validated planetary host triggers an interior', () => {
  const host = { x: 3886.78125, y: -660.6875, z: 33718.8125 };
  const yes = interiorHost(evaluateNebulaEnvironment(index, { name: 'Aemonz WZ-Y e6771', context: known(host) }));
  assert.deepEqual(yes, { name: 'Aemonz WZ-Y e6771 (Lazurite Nebula)', system: 'Aemonz WZ-Y e6771', type: 'planetary' });
  // Mismatched position, case-only name, another name at the host position, unknown position: none.
  assert.equal(interiorHost(evaluateNebulaEnvironment(index, { name: 'Aemonz WZ-Y e6771', context: known({ ...host, x: host.x + 5 }) })), null);
  assert.equal(interiorHost(evaluateNebulaEnvironment(index, { name: 'aemonz wz-y e6771', context: known(host) })), null);
  assert.equal(interiorHost(evaluateNebulaEnvironment(index, { name: 'Other', context: known(host) })), null);
  assert.equal(interiorHost(evaluateNebulaEnvironment(index, { name: 'Aemonz WZ-Y e6771', context: galacticContextFor({ address: '1', galacticPosition: null }) })), null);
  // Inside a REVIEWED real nebula (Orion) is not a planetary interior (C2 scope).
  assert.equal(interiorHost(evaluateNebulaEnvironment(index, { name: 'V1332 Orionis', context: known({ x: 593.625, y: -430.84375, z: -1071.78125 }) })), null);
  assert.equal(interiorHost(null), null);
});

test('interiors keep dark space between structures (no uniform tint) within the Phase B display contract', () => {
  const maxLevel = 255 * (1.055 * Math.pow(SKY_MODEL.displayMax, 1 / 2.4) - 0.055);
  for (const [name, system] of PROTOTYPES) {
    const rec = recipeOf(name, system);
    const v = levels(rec);
    const dark = v.filter(x => x < 3).length / v.length;
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    const cv = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) / mean;
    const peak = Math.max(...v);
    assert.ok(dark >= 0.3, `${rec.family}: dark fraction ${dark.toFixed(2)}`);
    assert.ok(cv >= 0.8, `${rec.family}: structure (cv ${cv.toFixed(2)})`);
    assert.ok(peak > 15, `${rec.family}: visible structure (peak ${peak.toFixed(1)})`);
    assert.ok(peak <= maxLevel + 1e-9, `${rec.family}: never brighter than Phase B's display maximum`);
  }
});

test('appearance families differ (not recoloured copies of one sphere)', () => {
  const maps = PROTOTYPES.map(([name, system]) => levels(recipeOf(name, system), 36, 18));
  const corr = (a: number[], b: number[]) => {
    const ma = a.reduce((s, x) => s + x, 0) / a.length, mb = b.reduce((s, x) => s + x, 0) / b.length;
    let n = 0, da = 0, db = 0;
    for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
    return n / Math.sqrt(da * db);
  };
  for (let i = 0; i < maps.length; i++) for (let j = i + 1; j < maps.length; j++) {
    assert.ok(Math.abs(corr(maps[i], maps[j])) < 0.5, `${PROTOTYPES[i][2]} vs ${PROTOTYPES[j][2]}: ${corr(maps[i], maps[j]).toFixed(2)}`);
  }
  const palettes = new Set(PROTOTYPES.map(([n, s]) => recipeOf(n, s).palette.id));
  assert.equal(palettes.size, 4, 'prototype palettes differ');
});

test('composite: identity without nebula, dust only dims, additions compress over bright galaxy (display contract)', () => {
  const none = { rgb: [0, 0, 0] as const, transmittance: 1 };
  for (const base of [[0, 0, 0], [0.05, 0.06, 0.07], [0.2, 0.18, 0.15]] as const) {
    const c = compositeInterior(base, 0.8, none, 1e5, 0.72);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(c.rgb[k] - base[k]) < 1.5 / 255, `round trip ${base} -> ${c.rgb}`);
    assert.equal(c.alpha, 0.8);
  }
  const dusty = compositeInterior([0.2, 0.18, 0.15], 0.9, { rgb: [0, 0, 0], transmittance: 0.3 }, 1e5, 0.72);
  assert.ok(lum(dusty.rgb) < lum([0.2, 0.18, 0.15])); assert.ok(Math.abs(dusty.alpha - 0.27) < 1e-12);
  const glow = { rgb: [1, 1, 1] as const, transmittance: 1 };
  const onBlack = lum(compositeInterior([0, 0, 0], 1, glow, 4e4, 0.72).rgb);
  const onBright = lum(compositeInterior([0.3, 0.3, 0.3], 1, glow, 4e4, 0.72).rgb) - 0.3;
  assert.ok(onBlack > 0 && onBright < onBlack, 'same nebula light is less distinguishable over a bright background');
});

test('disclosure names the catalogue, credits EDAstro and labels everything else illustrative', () => {
  const d = describeInterior(recipeOf(PROTOTYPES[0][0], PROTOTYPES[0][1]));
  assert.equal(d.legend, 'INSIDE LAZURITE NEBULA (ILLUSTRATIVE)');
  assert.match(d.note, /EDAstro, CMDR Orvidius and CMDR Marx/);
  assert.match(d.note, /illustrative art/);
  assert.match(d.note, /not measurements/);
});

// ---- C2 visual refinement (recipe v2) ----
import { ENHANCED_VISIBILITY, IDENTITY_SEED_EPOCH, cometKnot, cometKnotCell, describeInterior as describeV2 } from '../src/domain/planetaryNebulaInterior.ts';
import { luminanceForSurfaceBrightness } from '../src/domain/nebulaEnvironment.ts';

test('refinement keeps every identity: seeds and families unchanged (seed epoch separate from recipe version)', () => {
  assert.equal(IDENTITY_SEED_EPOCH, 1);
  assert.equal(PLANETARY_INTERIOR_RECIPE_VERSION, 3);
  const seeds = PROTOTYPES.map(([n, s]) => recipeOf(n, s).seed.toString(16));
  assert.deepEqual(seeds, ['abfe926a', '360fdcad', '7243f811', 'ee3e035b']);
});

function enhancedLevels(rec: PlanetaryInteriorRecipe, w = 48, h = 24) {
  const k = interiorLuminanceScale(rec, 'basic'), steps = interiorSteps('basic'), peak = luminanceForSurfaceBrightness(rec.peakMag);
  const nat: number[] = [], enh: number[] = [], trN: number[] = [], trE: number[] = [];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const lat = (0.5 - (j + 0.5) / h) * Math.PI, lon = (i + 0.5) / w * 2 * Math.PI;
    const ray = marchInterior(rec, { x: Math.cos(lat) * Math.sin(lon), y: Math.sin(lat), z: Math.cos(lat) * Math.cos(lon) }, steps);
    const a = compositeInterior([0, 0, 0], 1, ray, k, rec.saturation), b = compositeInterior([0, 0, 0], 1, ray, k, rec.saturation, { peakLuminance: peak });
    nat.push(255 * lum(a.rgb)); enh.push(255 * lum(b.rgb)); trN.push(a.alpha); trE.push(b.alpha);
  }
  return { nat, enh, trN, trE };
}

test('Enhanced visibility: brighter structure, never dimmer, dark gaps kept, within the display maximum', () => {
  const maxLevel = 255 * (1.055 * Math.pow(SKY_MODEL.displayMax, 1 / 2.4) - 0.055);
  for (const [name, system] of PROTOTYPES) {
    const rec = recipeOf(name, system);
    const { nat, enh, trN, trE } = enhancedLevels(rec);
    const dark = (v: number[]) => v.filter(x => x < 3).length / v.length;
    // Emission is never reduced; the 0.5-level tolerance covers the slightly higher chroma (sRGB-domain luminance).
    nat.forEach((v, i) => assert.ok(enh[i] >= v - 0.5, `never dimmer than Natural (${v.toFixed(2)} -> ${enh[i].toFixed(2)})`));
    trN.forEach((t, i) => assert.ok(trE[i] <= t + 1e-12, 'dust lanes only deepen'));
    assert.ok(Math.abs(dark(enh) - dark(nat)) < 0.01, `${rec.family}: dark fraction kept (${dark(nat).toFixed(2)} -> ${dark(enh).toFixed(2)})`);
    assert.ok(Math.max(...enh) > Math.max(...nat) + 8, `${rec.family}: visibly enhanced peak`);
    assert.ok(Math.max(...enh) <= maxLevel + 1e-9);
  }
  assert.ok(ENHANCED_VISIBILITY.floor > 0, 'faint emission below the floor is never lifted');
  assert.match(describeV2(recipeOf(PROTOTYPES[0][0], PROTOTYPES[0][1]), 'enhanced').legend, /ENHANCED VISIBILITY/);
  assert.match(describeV2(recipeOf(PROTOTYPES[0][0], PROTOTYPES[0][1]), 'enhanced').note, /not its natural brightness/);
});

test('Forgotten Twins: two lobes with a dark equatorial waist', () => {
  const rec = recipeOf(PROTOTYPES[2][0], PROTOTYPES[2][1]);
  const k = interiorLuminanceScale(rec, 'basic');
  let waist = 0, nw = 0, lobes = 0, nl = 0;
  for (let j = 0; j < 36; j++) for (let i = 0; i < 72; i++) {
    const lat = (0.5 - (j + 0.5) / 36) * Math.PI, lon = (i + 0.5) / 72 * 2 * Math.PI;
    const d = { x: Math.cos(lat) * Math.sin(lon), y: Math.sin(lat), z: Math.cos(lat) * Math.cos(lon) };
    const v = 255 * lum(compositeInterior([0, 0, 0], 1, marchInterior(rec, d, interiorSteps('basic')), k, rec.saturation).rgb);
    const mu = Math.abs(d.x * rec.axis.x + d.y * rec.axis.y + d.z * rec.axis.z);
    if (mu < 0.12) { waist += v; nw++; } else if (mu > 0.35 && mu < 0.9) { lobes += v; nl++; }
  }
  assert.ok(waist / nw < 0.15 * (lobes / nl), `waist ${(waist / nw).toFixed(1)} vs lobes ${(lobes / nl).toFixed(1)}`);
});

test('Lexx: cometary knots have a compact bright head and a directional tail', () => {
  const rec = recipeOf(PROTOTYPES[3][0], PROTOTYPES[3][1]);
  let found = 0;
  for (let i = 0; i < 4000 && found < 20; i++) {
    const t = i * 2.399963, y = 1 - 2 * (i + 0.5) / 4000, rr = Math.sqrt(1 - y * y);
    const p = { x: rr * Math.cos(t) * rec.shellRadius, y: y * rec.shellRadius, z: rr * Math.sin(t) * rec.shellRadius };
    const cell = cometKnotCell(rec, p);
    if (!cell) continue;
    const len = rec.knotTail / rec.knotScale, c = cell.center, dir = cell.dir;
    const at = (s: number) => cometKnot(rec, { x: c.x + dir.x * s, y: c.y + dir.y * s, z: c.z + dir.z * s });
    const head = at(0), down = at(0.45 * len), up = at(-0.45 * len);
    assert.ok(head.head > 0.99, 'head peaks at the knot centre');
    assert.ok(down.tail > 0.3 && up.tail === 0, 'tail lies only downstream');
    assert.ok(down.head < 0.2, 'head is compact');
    // The tail is swept (not purely radial), so it is visible from the central star.
    const radial = Math.hypot(c.x, c.y, c.z), cos = (c.x * dir.x + c.y * dir.y + c.z * dir.z) / radial;
    assert.ok(cos < 0.95, `tail sweep ${cos.toFixed(2)}`);
    found++;
  }
  assert.ok(found >= 10, `knots found: ${found}`);
});

// ---- C2 filament refinement (recipe v3) ----
import { FILAMENT_MAX, filamentField } from '../src/domain/planetaryNebulaInterior.ts';
import { valueNoise } from '../src/domain/galacticSky.ts';

/** Gaps between successive bright-ridge crossings along straight lines through the shell. */
function ridgeGaps(f: (x: number, y: number, z: number) => number) {
  const gaps: number[] = [];
  let peak = -1;
  for (let line = 0; line < 24; line++) {
    const y = 0.13 + 0.031 * line, z = 0.71 - 0.027 * line;
    let last = NaN, above = false;
    for (let i = 0; i < 4000; i++) {
      const x = -1 + i / 2000, v = f(x, y, z);
      peak = Math.max(peak, v);
      if (v > 0.5 && !above) { if (!Number.isNaN(last)) gaps.push(x - last); last = x; }
      above = v > 0.5;
    }
  }
  const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  const cv = Math.sqrt(gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length) / mean;
  return { n: gaps.length, cv, peak };
}

test('v3 filaments: bounded by the early-out envelope and irregularly spaced (no lattice loop network)', () => {
  for (const [n, s] of PROTOTYPES) {
    const rec = recipeOf(n, s), o = rec.noiseOffset, k = rec.filamentScale;
    const v3 = ridgeGaps((x, y, z) => filamentField(rec, { x, y, z }));
    // The former single-octave level set, for comparison only.
    const v2 = ridgeGaps((x, y, z) => Math.pow(1 - Math.abs(2 * valueNoise(x * k + o.y, y * k + o.z, z * k + o.x) - 1), 12));
    assert.ok(v3.peak <= FILAMENT_MAX, `${n}: peak ${v3.peak}`);
    assert.ok(v3.n >= 40, `${n}: only ${v3.n} strand crossings`);
    assert.ok(v3.cv > v2.cv * 1.25, `${n}: gap CV ${v3.cv.toFixed(2)} vs v2 ${v2.cv.toFixed(2)}`);
  }
});
