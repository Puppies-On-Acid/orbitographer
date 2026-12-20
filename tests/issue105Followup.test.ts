// Regression tests per review item.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { StellarActivityRuntime } from '../src/domain/stellarActivityRuntime.ts';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { createStellarEffects } from '../src/rendering/stellarEffects.ts';
import { plasmaLayerPlan } from '../src/domain/stellarPlasmaPlan.ts';
import { PLASMA_RIBBON_VERSION } from '../src/rendering/stellarPlasmaRibbons.ts';
import { STELLAR_EFFECT_PROFILES } from '../src/domain/materialCatalog.ts';
import type { StellarFamily } from '../src/domain/materialCatalog.ts';

const ADDRESS = '900000000000000105';
const R_SUN = 695700; // km (journal Radius is metres; built below)

function star(family: string, scan: Record<string, unknown>, id = 1) {
  const body = { id, name: 'Followup ' + family + ' ' + id, kind: 'Star' as const, scan: { StarType: family, ...scan } };
  const recipe = stellarRecipe(body, ADDRESS)!;
  const runtime = new StellarActivityRuntime(recipe.family, recipe.facts, recipe.identity);
  return { recipe, runtime };
}
function layers(fx: ReturnType<typeof createStellarEffects>) {
  let shells = 0, ribbons = 0, legacyLoops = 0;
  fx.group.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    // Fourth pass A2/A4: shells blend premultiplied (One/One), so they are identified by program key.
    if (o.geometry instanceof THREE.SphereGeometry && (o.material as THREE.Material).customProgramCacheKey().includes(':corona:')) shells++;
    else if ((o.material as THREE.Material).userData?.noLens && (o.material as THREE.ShaderMaterial).customProgramCacheKey?.() === PLASMA_RIBBON_VERSION) ribbons++;
    else if (o.parent === fx.group.children[0] && !(o.material as THREE.Material).userData?.noLens) legacyLoops++;
  });
  return { shells, ribbons, legacyLoops };
}

test('item 12: with a runtime, the runtime decides the plasma layers (no legacy arcade; regime/profile shells)', () => {
  const cases: [string, Record<string, unknown>, (l: ReturnType<typeof layers>) => boolean, string][] = [
    ['G', { Subclass: 2, SurfaceTemperature: 5800, Radius: 1.0 * R_SUN * 1000, StellarMass: 1, RotationPeriod: 25 * 86400 }, l => l.shells === 3 && l.legacyLoops === 0 && l.ribbons === 1, 'convective G (chromosphere, corona, Enhanced-gated wind): chromosphere + corona, ribbons only from regions'],
    ['A', { SurfaceTemperature: 9000, Radius: 1.8 * R_SUN * 1000, StellarMass: 2 }, l => l.shells === 0 && l.legacyLoops === 0 && l.ribbons === 0, 'quiet radiative A: none'],
    ['O', { SurfaceTemperature: 38000, Radius: 9 * R_SUN * 1000, StellarMass: 30 }, l => l.shells === 0 && l.legacyLoops === 0 && l.ribbons === 0, 'radiative O: none'],
    ['L', { SurfaceTemperature: 1700, Radius: 0.1 * R_SUN * 1000, StellarMass: 0.07 }, l => l.shells === 0 && l.legacyLoops === 0 && l.ribbons === 0, 'ultracool: none'],
    ['DA', { SurfaceTemperature: 13000, Radius: 0.012 * R_SUN * 1000, StellarMass: 0.6 }, l => l.shells === 0 && l.legacyLoops === 0 && l.ribbons === 0, 'degenerate: none'],
    ['TTS', { SurfaceTemperature: 2161, Radius: 0.44 * R_SUN * 1000, StellarMass: 0.24 }, l => l.shells === 0 && l.legacyLoops === 0 && l.ribbons === 0, 'ultracool TTS (ST-TT-01): none'],
    ['WC', { SurfaceTemperature: 58000, Radius: 9.6 * R_SUN * 1000, StellarMass: 54 }, l => l.shells === 0 && l.legacyLoops === 0, 'wind: no shells'],
    ['F', { Subclass: 0, SurfaceTemperature: 7200, Radius: 1.6 * R_SUN * 1000, StellarMass: 1.6 }, l => l.legacyLoops === 0, 'hot F: never the legacy arcade'],
  ];
  for (const [family, scan, expect, label] of cases) {
    const { recipe, runtime } = star(family, scan);
    const got = layers(createStellarEffects(recipe, { plasma: true, activity: runtime }));
    assert.ok(expect(got), label + ' ' + JSON.stringify(got));
  }
  // Quiet stars with a runtime but no regions never fall back to the seeded arcade.
  for (const family of Object.keys(STELLAR_EFFECT_PROFILES) as StellarFamily[]) {
    const plan = plasmaLayerPlan(STELLAR_EFFECT_PROFILES[family], family, { ...star('G', { SurfaceTemperature: 5800 }).runtime.profile, magnetic: { ...star('G', { SurfaceTemperature: 5800 }).runtime.profile.magnetic, strands: 0 } }, null);
    assert.notEqual(plan.loops, 'legacy', family);
  }
  // Legacy callers without a runtime keep M5 behaviour.
  const { recipe } = star('G', { SurfaceTemperature: 5800 });
  assert.equal(plasmaLayerPlan(STELLAR_EFFECT_PROFILES.G, 'G', null, null).loops, 'legacy');
  assert.ok(layers(createStellarEffects(recipe, { plasma: true })).legacyLoops > 0);
});

test('item 12: neutron glow shells only for non-quiescent profiles', () => {
  let quiet = 0, glowing = 0;
  for (let id = 0; id < 60; id++) {
    const { recipe, runtime } = star('N', { SurfaceTemperature: 9e5, Radius: 12000, StellarMass: 1.4, RotationPeriod: 1.6 }, id);
    const l = layers(createStellarEffects(recipe, { plasma: true, activity: runtime }));
    if (runtime.neutron!.kind === 'quiescent') { quiet++; assert.equal(l.shells, 0, 'quiescent: no glow shells'); }
    else { glowing++; assert.equal(l.shells, 3); }
  }
  assert.ok(quiet > 0 && glowing > 0);
});

test('item 18: period formatting keeps precision from microseconds to days', async () => {
  const { formatPeriod } = await import('../src/domain/periodFormat.ts');
  assert.equal(formatPeriod(0.003655), '3.655 ms');
  assert.equal(formatPeriod(0.939), '939.0 ms');
  assert.equal(formatPeriod(-1.651), '1.651 seconds');
  assert.equal(formatPeriod(6.437), '6.437 seconds');
  assert.equal(formatPeriod(4.2e-4), '420.0 µs');
  assert.equal(formatPeriod(1234.56), '1,234.6 seconds');
  assert.equal(formatPeriod(7200), '2 hours');
  assert.equal(formatPeriod(368385.496), '4.264 days');
  assert.notEqual(formatPeriod(0.0037), '0 seconds');
});

test('item 18: neutron profile badge, note and drawn effects agree for all four profiles', async () => {
  const { neutronProfileBadge, neutronProfileNotice } = await import('../src/domain/stellarActivityNotes.ts');
  const seen = new Set<string>();
  for (let id = 0; id < 400 && seen.size < 4; id++) {
    for (const P of [0.003, 0.05, 1.6, 6.4]) {
      const body = { id, name: 'N ' + id, kind: 'Star' as const, scan: { StarType: 'N', SurfaceTemperature: 9e5, Radius: 12000, StellarMass: 1.4, RotationPeriod: P } };
      const recipe = stellarRecipe(body, ADDRESS, false, false, false, true)!;
      const runtime = new StellarActivityRuntime('N', recipe.facts, recipe.identity);
      const n = runtime.neutron!;
      if (seen.has(n.kind)) continue;
      seen.add(n.kind);
      const badge = neutronProfileBadge(recipe)!, note = neutronProfileNotice(recipe, true)!;
      const label = badge.replace(' (illustrative)', '');
      assert.ok(note.includes('Activity profile: ' + label + ' (illustrative)'), n.kind);
      const fx = createStellarEffects(recipe, { plasma: true, activity: runtime });
      const state = fx.neutronState()!;
      assert.equal(state.beamStatus !== 'off', n.beams, n.kind + ' beams drawn iff profile has beams');
      assert.equal(/no beams/.test(note), !n.beams, n.kind + ' note beams');
      assert.equal(/material jet along/.test(note), n.jets, n.kind + ' note jets');
      let jetMeshes = 0; fx.group.traverse(o => { if (o instanceof THREE.Mesh && o.parent?.type === 'Group' && /jet/i.test((o.material as THREE.Material).type + (o.material as THREE.ShaderMaterial).customProgramCacheKey?.() )) jetMeshes++; });
      assert.equal(/bursts and outbursts/.test(note), !!n.magnetar, n.kind + ' bursts');
    }
  }
  assert.equal(seen.size, 4, 'all four profiles exercised');
});

test('item 18: Rossby number only for convective regimes', async () => {
  const { stellarActivityNotice } = await import('../src/domain/stellarActivityNotes.ts');
  const hot = stellarRecipe({ id: 3, name: 'A dwarf', kind: 'Star', scan: { StarType: 'A', SurfaceTemperature: 8400, Radius: 1.7 * R_SUN * 1000, StellarMass: 1.8, RotationPeriod: 1.2 * 86400 } }, ADDRESS)!;
  const wd = stellarRecipe({ id: 5, name: 'DA', kind: 'Star', scan: { StarType: 'DA', SurfaceTemperature: 13000, Radius: 0.012 * R_SUN * 1000, StellarMass: 0.6, RotationPeriod: 3600 } }, ADDRESS)!;
  const dwarf = stellarRecipe({ id: 4, name: 'G dwarf', kind: 'Star', scan: { StarType: 'G', SurfaceTemperature: 5700, Radius: R_SUN * 1000, StellarMass: 1, RotationPeriod: 25 * 86400 } }, ADDRESS)!;
  assert.ok(!/Rossby/.test(stellarActivityNotice(hot)), 'radiative A: no Rossby');
  assert.ok(!/Rossby/.test(stellarActivityNotice(wd)), 'degenerate: no Rossby');
  assert.ok(/Rossby/.test(stellarActivityNotice(dwarf)));
});

test('item 8: colour follows the recorded temperature (smooth, monotonic, class-independent, referenced)', async () => {
  const { blackbodyChromaticity, stellarDisplayColor, temperatureAtypical, ATYPICAL_TEMPERATURE_NOTE } = await import('../src/domain/stellarColor.ts');
  const { BLACKBODY_COLOR_MANIFEST, BLACKBODY_COLOR_TABLE } = await import('../src/domain/blackbodyColorTable.ts');
  const { createHash } = await import('node:crypto');
  // Table matches its manifest (checksum) and its reference check passed when generated.
  assert.equal(createHash('sha256').update(JSON.stringify(BLACKBODY_COLOR_TABLE)).digest('hex'), BLACKBODY_COLOR_MANIFEST.checksumSha256);
  assert.ok(BLACKBODY_COLOR_MANIFEST.maxLocusDeviationXY < 0.003);
  // Smooth and monotonic: blue/red never decreases with temperature; no jumps between neighbours.
  let previous = blackbodyChromaticity(1000);
  for (let T = 1010; T <= 150000; T *= 1.01) {
    const c = blackbodyChromaticity(T);
    assert.ok(c[2] / c[0] >= previous[2] / previous[0] - 1e-9, 'monotonic at ' + T);
    assert.ok(Math.max(...c.map((v, i) => Math.abs(v - previous[i]))) < 0.03, 'smooth at ' + T);
    previous = c;
  }
  // Known blackbody chromaticities (linear sRGB, max 1): ~6500 K is near-white, 3000 K orange, 20000 K blue-white.
  const w = blackbodyChromaticity(6504);
  assert.ok(Math.min(...w) > 0.93, 'D65-like near white ' + w);
  const o = blackbodyChromaticity(3000);
  assert.ok(o[0] === 1 && o[2] < 0.3, 'orange at 3000 K');
  const b = blackbodyChromaticity(20000);
  assert.ok(b[2] === 1 && b[0] < 0.8, 'blue-white at 20 kK');
  // Equal temperature, equal colour, regardless of class (no spectral adjustment classes).
  for (const T of [3600, 5000, 9000, 25000])
    assert.equal(stellarDisplayColor('K', T, 0).hex, stellarDisplayColor('M_RedGiant', T, 0xffffff).hex);
  // K9 (3723 K) and M0 (3570 K) come out nearly the same.
  const k9 = stellarDisplayColor('K', 3723, 0).hex, m0 = stellarDisplayColor('M', 3570, 0).hex;
  for (const shift of [16, 8, 0]) assert.ok(Math.abs(((k9 >> shift) & 255) - ((m0 >> shift) & 255)) <= 16, 'K9 ~ M0');
  // Fallback and exceptions are labelled.
  assert.equal(stellarDisplayColor('G', null, 0x123456).basis, 'class-palette-fallback');
  assert.equal(stellarDisplayColor('T', 1000, 0x9f7658).basis, 'molecular-palette');
  assert.equal(stellarDisplayColor('TTS', 2161, 0xc77a49, true).basis, 'molecular-palette');
  // Atypical-temperature note fixtures: AeBe at 3727 K and WO at 25653 K carry it; typical ones do not.
  assert.ok(temperatureAtypical('AeBe', 3727) && temperatureAtypical('WO', 25653));
  assert.ok(!temperatureAtypical('G', 5772) && !temperatureAtypical('WO', 150000));
  assert.match(ATYPICAL_TEMPERATURE_NOTE, /colour follows the recorded value/);
  // AeBe at 3727 K looks light orange (red > green > blue).
  const aebe = stellarDisplayColor('AeBe', 3727, 0).hex;
  assert.ok(((aebe >> 16) & 255) > ((aebe >> 8) & 255) && ((aebe >> 8) & 255) > (aebe & 255));
});

test('item 10: no family draws two spot systems (live regions replace every baked spot channel)', async () => {
  const { stellarSample } = await import('../src/domain/stellarSurface.ts');
  const { stellarTextureKey } = await import('../src/domain/stellarAppearance.ts');
  const { configureStellarMaterial } = await import('../src/rendering/stellarMaterial.ts');
  // T Tauri map: no baked spots (no umbra-dark texels anywhere), own namespace.
  assert.match(stellarTextureKey({ family: 'TTS', variant: 0 }), /^young-star-2:/);
  for (let variant = 0; variant < 3; variant++) {
    let min = 255;
    for (let i = 0; i < 4000; i++) min = Math.min(min, stellarSample('TTS', variant, (i * 0.61803) % 1, ((i * 0.41421) % 0.96) + 0.02)[0]);
    assert.ok(min > 0.3 * 255, 'TTS variant ' + variant + ' darkest texel ' + min + ' (baked umbrae removed)');
  }
  // Convective dwarfs: the shader drops the baked spot channel when live regions exist.
  const shaderOf = (family: string, scan: Record<string, unknown>) => {
    const recipe = stellarRecipe({ id: 7, name: family, kind: 'Star', scan: { StarType: family, ...scan } }, ADDRESS)!;
    const material = new THREE.MeshBasicMaterial();
    configureStellarMaterial(material, recipe);
    const shader = { uniforms: {} as Record<string, unknown>, vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader, defines: {} };
    (material.onBeforeCompile as (s: typeof shader, r: unknown) => void)(shader, null);
    return shader.fragmentShader;
  };
  for (const family of ['F', 'G', 'K', 'M']) {
    const fs = shaderOf(family, { SurfaceTemperature: family === 'M' ? 3200 : 5000, Radius: 6e8, StellarMass: 0.8 });
    assert.ok(fs.includes('float dwarfSpot = 0.0;') && !fs.includes('(1.0 - dwarfShape.w * buriedHeat)'), family + ' baked spots replaced');
    assert.ok(fs.includes('actFeatures('), family + ' live regions present');
  }
});

test('item 15: class-inconsistent recorded gravity uses class priors for appearance only', async () => {
  const { stellarActivityProfile, activityIdentity } = await import('../src/domain/stellarActivityProfile.ts');
  const { stellarScanFacts } = await import('../src/domain/stellarScan.ts');
  const dwarfLike = stellarScanFacts({ StarType: 'M_RedGiant', SurfaceTemperature: 2316, Radius: 0.46 * 6.957e8, StellarMass: 0.25 });
  const p = stellarActivityProfile('M_RedGiant', dwarfLike, activityIdentity(ADDRESS, 6));
  assert.equal(p.classConsistency.status, 'gravity-atypical');
  assert.match(p.classConsistency.note!, /Recorded radius implies dwarf-like gravity, atypical for this class; surface appearance uses class-typical giant values \(illustrative\)\./);
  assert.ok(p.recorded.loggCgs! > 4 && p.derived.loggCgs! < 2, 'recorded kept for disclosure; appearance uses the giant prior');
  assert.ok(p.convection.cellsPerRadius < 40, 'few large cells like a giant');
  // Plausible values keep their derived inputs (K giant ~35 Rsun; a real M supergiant).
  const kGiant = stellarActivityProfile('K_OrangeGiant', stellarScanFacts({ StarType: 'K_OrangeGiant', SurfaceTemperature: 3720, Radius: 35 * 6.957e8, StellarMass: 1.49 }), activityIdentity(ADDRESS, 0));
  assert.equal(kGiant.classConsistency.status, 'consistent');
  assert.deepEqual(kGiant.derived, kGiant.recorded);
  // Implausible Wolf-Rayet mass (104 Msun) -> class-typical wind mass, disclosed.
  const wo = stellarActivityProfile('WO', stellarScanFacts({ StarType: 'WO', SurfaceTemperature: 12555, Radius: 3.5 * 6.957e8, StellarMass: 104 }), activityIdentity(ADDRESS, 2));
  assert.equal(wo.classConsistency.status, 'mass-atypical');
});

test('item 17: white-dwarf limb law, visible pulsation amplitudes, subtle family differences', async () => {
  const { eddingtonBarbierLimb, whiteDwarfLimbCoefficient, WD_LIMB_FALLBACK } = await import('../src/domain/whiteDwarfLimb.ts');
  const { whiteDwarfAtmosphere } = await import('../src/domain/compactObjectScreens.ts');
  const { stellarActivityProfile, activityIdentity } = await import('../src/domain/stellarActivityProfile.ts');
  const { variabilityProfile, pulsationBrightness, modePhase } = await import('../src/domain/stellarVariability.ts');
  const { stellarScanFacts } = await import('../src/domain/stellarScan.ts');
  const { WHITE_DWARF_FAMILIES } = await import('../src/domain/materialCatalog.ts');
  // Independent re-evaluation of the grey Eddington-Barbier law (trapezoid ratio at mu = 0 and 0.5).
  const B = (T: number) => 1 / Math.expm1(6.62607015e-34 * 299792458 / (550e-9 * 1.380649e-23 * T));
  for (const T of [8000, 13000, 25000, 60000]) {
    const I = (mu: number) => B(T * Math.pow(0.75 * (mu + 2 / 3), 0.25)) / B(T * Math.pow(0.75 * (1 + 2 / 3), 0.25));
    const u = eddingtonBarbierLimb(T);
    assert.ok(Math.abs((1 - u * 0.5) - I(0.5)) < 0.03, 'linear law tracks the profile at mu 0.5, T ' + T);
    assert.ok(u > 0.15 && u < 0.7, 'plausible coefficient ' + u);
  }
  assert.ok(eddingtonBarbierLimb(8000) > eddingtonBarbierLimb(40000), 'cooler white dwarfs darken more toward the limb');
  assert.equal(whiteDwarfLimbCoefficient('DC', 9000), WD_LIMB_FALLBACK);
  // A high-amplitude DAV near the red edge changes measurably within one period at 1x.
  let largest = 0;
  for (let id = 0; id < 40; id++) {
    const p = stellarActivityProfile('DAV', stellarScanFacts({ StarType: 'DAV', SurfaceTemperature: 11000, Radius: 0.013 * 6.957e8, StellarMass: 0.6 }), activityIdentity(ADDRESS, id));
    const v = variabilityProfile(p);
    const t0 = Date.UTC(2026, 11, 13), d: [number, number, number] = [0, 0.3, Math.sqrt(1 - 0.09)];
    const P = v.modes[0].periodMs;
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < 16; k++) { const t = t0 + P * k / 16; const b = pulsationBrightness(v.modes, v.modes.map(m => modePhase(m, t)), d); lo = Math.min(lo, b); hi = Math.max(hi, b); }
    largest = Math.max(largest, hi - lo);
    assert.ok(v.modes.every(m => m.amplitude <= 0.3), 'amplitudes within ~1-30 %');
  }
  assert.ok(largest > 0.1, 'a red-edge DAV varies by more than 10 % within one period (was ~2-7 %): ' + largest);
  // All 15 white-dwarf codes stay within subtle-difference bounds at one temperature.
  const tints = WHITE_DWARF_FAMILIES.map(f => whiteDwarfAtmosphere(stellarActivityProfile(f, stellarScanFacts({ StarType: f, SurfaceTemperature: 15000, Radius: 0.013 * 6.957e8, StellarMass: 0.6 }), activityIdentity(ADDRESS, 1)))!.tint);
  for (const t of tints) for (const c of t) assert.ok(c > 0.9 && c <= 1, 'subtle family tint ' + t);
});

test('item 16: Wolf-Rayet codes: no nebula presets, distinct per-code wind profiles, non-dusty winds barely absorb', async () => {
  const { evolvedStarEnvironment } = await import('../src/domain/evolvedStarEnvironment.ts');
  const { createWolfRayetWind, WOLF_RAYET_WIND_STYLE } = await import('../src/rendering/wolfRayetWind.ts');
  const codes = ['W', 'WN', 'WNC', 'WC', 'WO'] as const;
  for (const code of codes) for (let id = 0; id < 60; id++) {
    const recipe = stellarRecipe({ id, name: code, kind: 'Star', scan: { StarType: code, SurfaceTemperature: 60000, Radius: 3 * 6.957e8, StellarMass: 20 } }, ADDRESS, false, false, true)!;
    const env = evolvedStarEnvironment(recipe);
    assert.ok(!env || (env.morphology !== 'ejecta-nebula' && env.morphology !== 'dust-arcs'), code + ' never draws the removed presets');
  }
  const signature = (code: typeof codes[number]) => {
    const wind = createWolfRayetWind({ family: code, seed: 7, color: 0xccd8ff }, 0xb0c0ff);
    const u = wind.uniforms;
    const sig = [u.volDensity.value, u.volClump.value, u.volExtinction.value, u.volDisk.value.x, u.volDisk.value.y].join(',');
    wind.dispose?.();
    return sig;
  };
  assert.equal(new Set(codes.map(signature)).size, 5, 'density, clumping, edge softness and acceleration differ per code');
  for (const code of codes) if (code !== 'WC') assert.ok(WOLF_RAYET_WIND_STYLE[code].extinction <= 0.5, code + ': no dark clumps against empty sky');
});

test('item 3: photosphere LOD is band-limited, Natural and Enhanced differ at every zoom, Natural stays restrained', async () => {
  const { photosphereLod, APPEARANCE_GAINS, fieldCellular, MESO_AMPLITUDE, SUPER_AMPLITUDE, NATURAL_COARSE_GAIN } = await import('../src/domain/stellarSurfaceField.ts');
  // Zoom sweep: fine cells carry no weight below 4 px per cell (no sub-pixel lattice to alias), and
  // the weights change smoothly with zoom (no popping).
  let previous = photosphereLod(0.5);
  for (let px = 0.5; px <= 64; px *= 1.05) {
    const lod = photosphereLod(px);
    if (px < 4) assert.equal(lod.fine, 0, 'no fine cells below 4 px/cell');
    assert.ok(Math.abs(lod.fine - previous.fine) < 0.12 && Math.abs(lod.meso - previous.meso) < 0.15, 'smooth at ' + px.toFixed(2));
    assert.ok(lod.fine + lod.meso + lod.super > 0.2 || px < 0.2, 'some resolved structure at ' + px.toFixed(2));
    previous = lod;
  }
  // Lanes widen with the pixel footprint: high-frequency energy of the field along a line drops
  // when the lane term is widened for a small footprint.
  const hf = (lane: number) => { let e = 0, last = fieldCellular(7, [0, 0, 0], 0, 0, lane);
    for (let i = 1; i < 400; i++) { const v = fieldCellular(7, [i * 0.05, i * 0.013, 0.3], 0, 0, lane); e += (v - last) ** 2; last = v; } return e; };
  assert.ok(hf(0.5) < hf(0), 'footprint-widened lanes carry less high-frequency energy');
  // Natural vs Enhanced differ at three zooms (same structure weights, different display gains).
  for (const px of [1, 6, 30]) {
    const lod = photosphereLod(px), structure = lod.fine + lod.meso + lod.super;
    assert.notEqual(structure * APPEARANCE_GAINS.natural[0], structure * APPEARANCE_GAINS.enhanced[0]);
  }
  // Natural full-disc mottling bound: soft-layer amplitudes x Natural gain x granule law.
  // Third pass B4 (owner review 2026-12-13 evening): meso/supergranular structure must READ at mid
  // zoom (it was a blur at the former < 5 % bound; still too faint for the reviewer at 1.6); below ~25 %.
  const full = photosphereLod(0.8);
  const peak = 1.0 * (full.super * SUPER_AMPLITUDE + full.meso * MESO_AMPLITUDE) * NATURAL_COARSE_GAIN * APPEARANCE_GAINS.natural[0] / 0.79;
  // (This is an upper bound: family contrast 1 and the soft field's full +/-0.5 swing; measured
  // standard deviations on real discs are several times smaller.)
  // Measured on real discs (third pass, Natural, central 50 % of the disc, sRGB levels): G9 mid std 10.9,
  // M6 mid 5.0, M6 close 5.2, A9 1.6. The formula's soft field swings +/-0.5; the real one ~+/-0.1.
  assert.ok(peak > 0.06 && peak < 2.5, 'Natural full-disc contrast ' + peak.toFixed(3));
});

test('item 9: ultracool atmospheres use an independent recipe on the multilayer gas pipeline (Rhines bands, L/T/Y chemistry)', async () => {
  const { ultracoolGasSpec } = await import('../src/domain/ultracoolGas.ts');
  const { gasIdentitySeed } = await import('../src/domain/gasAppearance.ts');
  const { bakeGas } = await import('../src/domain/gasAppearance.ts');
  const spec = (family: string, T: number, P: number | null) => {
    const { recipe, runtime } = star(family, { SurfaceTemperature: T, Radius: 0.1 * 6.957e8, StellarMass: 0.06, ...(P ? { RotationPeriod: P } : {}) });
    return { spec: ultracoolGasSpec(runtime.atmosphere!, ADDRESS, 1)!, atmosphere: runtime.atmosphere!, recipe };
  };
  const l = spec('L', 1800, 5 * 3600), t = spec('T', 1000, 5 * 3600), y = spec('Y', 400, 5 * 3600), fast = spec('T', 1000, 2 * 3600);
  assert.deepEqual([l.spec.study, t.spec.study, y.spec.study], ['ultracoolL', 'ultracoolT', 'ultracoolY'], 'chemistry-led studies');
  assert.ok(fast.atmosphere.bands > t.atmosphere.bands && fast.spec.jets > t.spec.jets, 'faster recorded rotation -> more Rhines bands');
  assert.notEqual(l.spec.noiseSeed, gasIdentitySeed(ADDRESS, 1), 'own salted seed, not the gas-giant stream');
  const ultracoolTts = spec('TTS', 2161, 5 * 3600);
  assert.ok(ultracoolTts.spec && ultracoolTts.atmosphere.regimeClass !== undefined, 'ultracool TTS (ST-TT-01) uses the same recipe');
  const small = bakeGas(l.spec, 64, 32);
  assert.deepEqual(small, bakeGas(l.spec, 64, 32), 'deterministic bake');
});

test('items 11 and 13: host-scaled disks, truncation gas edge, attached layers end at stagnation/Roche', async () => {
  const { youngStarEnvironment, fitYoungEnvironment } = await import('../src/domain/youngStarEnvironment.ts');
  const { attachedRoomFraction } = await import('../src/domain/environmentRoom.ts');
  const { buildHierarchy } = await import('../src/domain/hierarchy.ts');
  const env = (family: string, T: number, R: number) => {
    for (let id = 0; id < 60; id++) {
      const e = youngStarEnvironment(stellarRecipe({ id, name: family, kind: 'Star', scan: { StarType: family, SurfaceTemperature: T, Radius: R * 6.957e8, StellarMass: 1 } }, ADDRESS)!);
      if (e && e.innerRadius > 0) return e;
    }
    throw new Error('no disk');
  };
  const aebe = env('AeBe', 9500, 2.5), tts = env('TTS', 4000, 1.6), cold = env('TTS', 2161, 0.44);
  assert.ok(aebe.hostLight > tts.hostLight && tts.hostLight > cold.hostLight, 'disk brightness tracks host luminosity (AeBe > TTS > ultracool TTS)');
  assert.equal(cold.rimGlow, false, 'no inner-rim glow without room for a sublimation front');
  assert.ok(tts.truncationRadius > 1 && tts.truncationRadius < tts.innerRadius, 'gas inner edge at the magnetospheric truncation radius');
  // Attached atmospheres are never withheld.
  const fit = fitYoungEnvironment({ innerRadius: 1, outerRadius: 2.4 }, 0.5, 'companion');
  assert.equal(fit.status, 'trimmed'); assert.ok(fit.visibleOuter >= 1.12);
  // A close pair with recorded masses: the room fraction follows the Roche lobe (Eggleton), not 45 %.
  const system = { address: ADDRESS, name: 'Pair', bodies: [
    { id: 0, name: 'Pair', kind: 'Barycentre' as const, scan: {} },
    { id: 1, name: 'Pair A', kind: 'Star' as const, scan: { StarType: 'K_OrangeGiant', StellarMass: 3, Radius: 20 * 6.957e8, SurfaceTemperature: 4300, SemiMajorAxis: 1e11, Eccentricity: 0, OrbitalInclination: 0, Periapsis: 0, OrbitalPeriod: 3e7, MeanAnomaly: 0, Parents: [{ Null: 0 }] } },
    { id: 2, name: 'Pair B', kind: 'Star' as const, scan: { StarType: 'M', StellarMass: 0.5, Radius: 0.5 * 6.957e8, SurfaceTemperature: 3500, SemiMajorAxis: 6e11, Eccentricity: 0, OrbitalInclination: 0, Periapsis: 180, OrbitalPeriod: 3e7, MeanAnomaly: 0, Parents: [{ Null: 0 }] } }] };
  const fraction = attachedRoomFraction(buildHierarchy(system as never), 1, 2, Date.UTC(2026, 11, 13));
  assert.ok(fraction > 0.5 && fraction < 0.7, 'Roche fraction of the more massive star (q = 6): ' + fraction);
});

test('item 19: smooth jet odds, no jets for quiescent/magnetar-only, Natural shows no non-visible radiation', async () => {
  const { neutronJetOdds } = await import('../src/domain/neutronProfiles.ts');
  const ms = neutronJetOdds(0.004, false), msBinary = neutronJetOdds(0.004, true), young = neutronJetOdds(0.06, false);
  const slow = neutronJetOdds(0.5, false), verySlow = neutronJetOdds(3, false);
  assert.ok(young > 0.5 && young > ms && ms > msBinary && young > slow && slow > verySlow && verySlow < 0.05, [ms, msBinary, young, slow, verySlow].join(','));
  let previous = neutronJetOdds(0.001, false);
  for (let P = 0.0011; P < 20; P *= 1.05) { const o = neutronJetOdds(P, false); assert.ok(Math.abs(o - previous) < 0.05, 'smooth at ' + P); previous = o; }
  let checked = 0;
  for (let id = 0; id < 300; id++) {
    const { recipe, runtime } = star('N', { SurfaceTemperature: 9e5, Radius: 12000, StellarMass: 1.4, RotationPeriod: 0.06 }, id);
    const n = runtime.neutron!;
    if (n.kind === 'quiescent' || n.kind === 'magnetar-like') assert.equal(n.jets, false, n.kind + ' never has jets');
    if (!n.beams) continue;
    const compact = stellarRecipe({ id, name: 'N', kind: 'Star', scan: { StarType: 'N', SurfaceTemperature: 9e5, Radius: 12000, StellarMass: 1.4, RotationPeriod: 0.06 } }, ADDRESS, false, false, false, true)!;
    const fx = createStellarEffects(compact, { plasma: true, activity: runtime });
    const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 1e6); camera.position.set(0, 0, 0.05); camera.updateMatrixWorld();
    fx.update(Date.UTC(2026, 11, 13), 1, camera, 1000, 0, { enhanced: false, transients: true }, runtime);
    assert.equal(fx.neutronState()!.beamVisible, false, 'Natural: no high-energy beams drawn');
    fx.update(Date.UTC(2026, 11, 13), 1, camera, 1000, 0, { enhanced: true, transients: true }, runtime);
    checked++;
    void recipe;
    if (checked > 3) break;
  }
  assert.ok(checked > 0);
});

test('item 14: stream widens downstream from the L1 nozzle; disk colour follows T ~ r^-3/4 (hot inside)', async () => {
  const { diskTemperatureRamp } = await import('../src/rendering/stellarInteractions.ts');
  const source = (await import('node:fs')).readFileSync(new URL('../src/rendering/stellarInteractions.ts', import.meta.url), 'utf8');
  const m = source.match(/const STREAM_WIDTH = \{ start: ([\d.]+), end: ([\d.]+) \}/)!;
  assert.ok(Number(m[1]) < Number(m[2]), 'narrow nozzle at L1, widening downstream');
  for (const kind of ['white-dwarf', 'neutron-star', 'black-hole'] as const) {
    const ramp = diskTemperatureRamp(kind);
    assert.ok(ramp[0].z / ramp[0].x > ramp[7].z / ramp[7].x, kind + ': hot blue-white inside, cooling outward');
  }
  assert.match(source, /fwidth\(log\(r\) \* 6\.0\)/, 'band-limited disk texture (no moire)');
});

test('item 18: structured illustrative-model rows with provenance; Rossby only where activity uses it', async () => {
  const { stellarModelRows } = await import('../src/domain/stellarModelRows.ts');
  const g = stellarRecipe({ id: 4, name: 'G', kind: 'Star', scan: { StarType: 'G', SurfaceTemperature: 5700, Radius: 6.957e8, StellarMass: 1, RotationPeriod: 25 * 86400 } }, ADDRESS)!;
  const rows = stellarModelRows(g);
  for (const label of ['Rotation period', 'Rossby number', 'Activity class', 'Variability type'])
    assert.ok(rows.some(r => r.label === label), label);
  assert.ok(!rows.some(r => r.label === 'Surface gravity'), 'log g lives once, in Physical characteristics');
  for (const row of rows) assert.ok(['recorded', 'derived', 'illustrative', 'unknown'].includes(row.provenance) && row.why.length > 0, row.label);
  const a = stellarRecipe({ id: 5, name: 'A', kind: 'Star', scan: { StarType: 'A', SurfaceTemperature: 9000, Radius: 1.8 * 6.957e8, StellarMass: 2, RotationPeriod: 86400 } }, ADDRESS)!;
  assert.ok(!stellarModelRows(a).some(r => r.label === 'Rossby number'), 'no Rossby for a radiative A star');
  const ms = stellarRecipe({ id: 2, name: 'N', kind: 'Star', scan: { StarType: 'N', SurfaceTemperature: 6.6e6, Radius: 12000, StellarMass: 0.84, RotationPeriod: 0.003655, Parents: [{ Null: 1 }] } }, ADDRESS)!;
  const nRows = stellarModelRows(ms);
  assert.equal(nRows.find(r => r.label === 'Rotation period')!.value, '3.655 ms');
  // Owner review (follow-up): the illustrative tag is the row's provenance, not repeated in its value.
  const profileRow = nRows.find(r => r.label === 'Activity profile')!;
  assert.equal(profileRow.provenance, 'illustrative');
  assert.match(profileRow.value, /^(Quiescent|Pulsar-like|Magnetar-like|Pulsar- and magnetar-like \(combined\))$/);
  assert.match(profileRow.why, /not an observed pulsar or magnetar classification/);
  assert.equal(ms.binary, true, 'binary context from the recorded Parents');
});

test('owner review (follow-up): no stellar model note repeats its rows, and no row value repeats its tag', async () => {
  const { DEMO_SYSTEMS } = await import('../src/domain/demoGallery.ts');
  const { buildHierarchy } = await import('../src/domain/hierarchy.ts');
  const { buildBodyModelNotes } = await import('../src/rendering/bodyModelNotes.ts');
  const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9%° ]+/g, ' ').split(/\s+/).filter(Boolean);
  let checked = 0;
  for (const system of DEMO_SYSTEMS) {
    const tree = buildHierarchy(system);
    for (const body of tree.nodes.values()) {
      if (body.kind !== 'Star') continue;
      for (const effects of [false, true]) {
        const note = buildBodyModelNotes({ body, lightingTree: tree, systemAddress: system.address, surfaceMode: 'original', simTime: Date.UTC(3312, 0, 1),
          planetDisplayMode: 'exploration', brownEnhanced: false, youngEnvironment: effects, evolvedEnvironment: effects, compactEffects: effects, terrestrialLibrary: false })
          .find(n => n.id === 'stellar');
        if (!note?.rows) continue;
        checked++;
        const where = system.name + ' / ' + body.name;
        for (const row of note.rows) assert.doesNotMatch(row.value, new RegExp('^' + row.provenance + '\\b|\\(' + row.provenance + '\\)', 'i'), where + ': ' + row.label);
        const rowWords = words(note.rows.map(row => row.value + ' ' + row.why).join(' ')).join(' ');
        const lead = words(note.lead ?? '');
        for (let i = 0; i + 6 <= lead.length; i++) {
          const phrase = lead.slice(i, i + 6).join(' ');
          assert.ok(!rowWords.includes(phrase), `${where}: the paragraph repeats "${phrase}" from its rows`);
        }
      }
    }
  }
  assert.ok(checked > 60, 'every demo star family is covered (' + checked + ')');
});

test('owner review (follow-up): the Rings model note does not repeat the inspector Rings section', async () => {
  const { DEMO_SYSTEMS } = await import('../src/domain/demoGallery.ts');
  const { buildHierarchy } = await import('../src/domain/hierarchy.ts');
  const { buildBodyModelNotes } = await import('../src/rendering/bodyModelNotes.ts');
  const { buildBodyReport } = await import('../src/domain/bodyKnowledge.ts');
  let checked = 0;
  for (const system of DEMO_SYSTEMS) {
    const tree = buildHierarchy(system);
    for (const body of tree.nodes.values()) {
      const note = buildBodyModelNotes({ body, lightingTree: tree, systemAddress: system.address, surfaceMode: 'original', simTime: Date.UTC(3312, 0, 1),
        planetDisplayMode: 'exploration', brownEnhanced: false, youngEnvironment: false, evolvedEnvironment: false, compactEffects: false, terrestrialLibrary: false })
        .find(n => n.id === 'rings');
      if (!note) continue;
      checked++;
      const section = buildBodyReport(body, tree).sections.flatMap(s => s.facts).map(f => f.label.trim() + ' ' + f.value).join('\n');
      assert.ok(section.includes(note.summary), 'the Rings section shows the ring summary');
      assert.doesNotMatch(note.lead ?? '', /^(Recorded|Derived|Data check):|Radial structure|illustrative default/m, system.name + ' / ' + body.name);
      assert.match(note.detail, /^Recorded:/m, 'the full detail text is unchanged');
    }
  }
  assert.ok(checked > 0);
});

test('owner review (follow-up): Atmosphere and Atmosphere type with the same text show one row', async () => {
  const { buildBodyReport } = await import('../src/domain/bodyKnowledge.ts');
  const { buildHierarchy } = await import('../src/domain/hierarchy.ts');
  const system = (scan: Record<string, unknown>) => ({ address: '42', name: 'Test', bodies: [{ id: 1, name: 'Test 1', kind: 'Planet', scan: { PlanetClass: 'Icy body', Radius: 1e6, ...scan } }] });
  const rows = (scan: Record<string, unknown>) => {
    const tree = buildHierarchy(system(scan) as never);
    return buildBodyReport(tree.nodes.get(1)!, tree).sections.flatMap(section => section.facts).filter(f => /^Atmosphere( type)?$/.test(f.label));
  };
  assert.deepEqual(rows({ Atmosphere: 'No atmosphere', AtmosphereType: 'No atmosphere' }).map(f => f.label), ['Atmosphere']);
  assert.deepEqual(rows({ Atmosphere: 'thin ammonia atmosphere', AtmosphereType: 'Ammonia' }).map(f => f.label), ['Atmosphere', 'Atmosphere type']);
});
