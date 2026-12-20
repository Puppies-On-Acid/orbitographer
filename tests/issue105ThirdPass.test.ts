import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { SOLAR_RADIUS_M, screenSystemInteractions } from '../src/domain/binaryInteraction.ts';
import { barycentreRecord, syntheticPairBodies } from '../src/domain/binaryDemo.ts';
import type { SyntheticPair } from '../src/domain/binaryDemo.ts';
import type { SystemSnapshot } from '../src/domain/types.ts';
import { windCollisionGate, windCollisionPanelText, windPartnerPairs } from '../src/domain/windCollision.ts';
import { createWindInteractionOverlay } from '../src/rendering/windInteractions.ts';
import { LIMB_TABLE_DWARF, LIMB_TABLE_GIANT, LIMB_TABLE_SOURCE } from '../src/domain/limbDarkeningTable.ts';
import { limbIntensity, quadraticLimb, recordedLogG } from '../src/domain/limbDarkening.ts';
import { stellarGlowProfile, stellarGlowSpec } from '../src/domain/stellarGlow.ts';

/** Enhanced stellar rendering, third pass (owner review 2026-12-13 evening). */

function system(pair: Partial<SyntheticPair> & Pick<SyntheticPair, 'stars' | 'separation'>, address = '9007199254991999'): SystemSnapshot {
  const full: SyntheticPair = { barycentreId: 0, above: [], ids: [1, 2], ...pair };
  return { address, name: 'Third pass · TEST', bodies: [barycentreRecord(address, 'Third pass', 0, []), ...syntheticPairBodies(address, 'Third pass', full, ['A', 'B'])] };
}

test('F4: the colliding-wind panel status and the renderer use one gate (Sluemaei-like contact pair draws nothing)', () => {
  // A Wolf-Rayet (WO) star and a B hypergiant that overfills its Roche lobe (cf. Sluemaei AA-A h0 A + B).
  const contact = buildHierarchy(system({
    stars: [{ code: 'WO', mass: 104, radius: 3.5, temperature: 12555, luminosity: 'I' },
      { code: 'B_BlueWhiteSuperGiant', mass: 55, radius: 453, temperature: 13770, luminosity: 'Ia0' }],
    separation: { donor: 1, fill: 1.6 }
  }));
  assert.equal(screenSystemInteractions(contact).assessments[0].regime, 'contact-or-unsupported');
  const pairs = windPartnerPairs(contact);
  assert.equal(pairs.length, 1, 'both stars have modelled winds');
  assert.deepEqual(windCollisionGate(contact, pairs[0]), { drawable: false, reason: 'contact-or-unsupported' });
  assert.equal(createWindInteractionOverlay(contact), null, 'renderer draws nothing');
  assert.match(windCollisionPanelText(contact, [1, 2])!, /^nothing — screening: contact or unsupported/);

  // A wide, detached WC + O pair: drawable, and the panel says so.
  const wide = buildHierarchy(system({
    stars: [{ code: 'WC', mass: 20, radius: 5, temperature: 70000, luminosity: 'I' }, { code: 'O', mass: 30, radius: 9, temperature: 38000, luminosity: 'V' }],
    separation: 600 * SOLAR_RADIUS_M
  }));
  const widePairs = windPartnerPairs(wide);
  assert.equal(widePairs.length, 1);
  assert.equal(windCollisionGate(wide, widePairs[0]).drawable, true);
  const overlay = createWindInteractionOverlay(wide);
  assert.ok(overlay && overlay.pairs === 1, 'renderer builds the shell');
  assert.match(windCollisionPanelText(wide, [1, 2])!, /^wind-collision shock/);
  overlay!.dispose();
});

test('B1: limb-darkening table is the published Claret & Bloemen (2011) data, interpolated by T and log g', () => {
  assert.match(LIMB_TABLE_SOURCE, /Claret & Bloemen 2011/);
  assert.ok(LIMB_TABLE_DWARF.length > 60 && LIMB_TABLE_GIANT.length > 20);
  // Spot checks against the catalogue rows (log g 4.5, [M/H] 0, xi 2, ATLAS, L): solar V a = 0.4650, b = 0.2565.
  const sun = LIMB_TABLE_DWARF.find(r => r[0] === 5750)!;
  assert.deepEqual([sun[3], sun[4]], [0.465, 0.2565]);
  const sunLimb = quadraticLimb(5750, 4.5);
  assert.ok(Math.abs(sunLimb.a[1] - 0.465) < 1e-9 && Math.abs(sunLimb.b[1] - 0.2565) < 1e-9);
  // Edge brightness rises with temperature (owner targets: M dwarfs strong, G ~0.3-0.5, B/O weak).
  const edge = (T: number) => limbIntensity(quadraticLimb(T, 4.5), 1, 0);
  assert.ok(edge(3500) < edge(5750) && edge(5750) < edge(7500) && edge(7500) < edge(20000) && edge(20000) < edge(40000));
  assert.ok(edge(5750) > 0.25 && edge(5750) < 0.35, 'solar V edge ~0.28');
  assert.ok(edge(37904) > 0.6, 'O dwarf edge weakly darkened');
  // Limb reddens: at mu = 0.2 the red band keeps more light than the blue for every family temperature.
  for (const T of [3500, 4500, 5255, 6834, 7563, 13770, 26000]) {
    const l = quadraticLimb(T, 4.5);
    assert.ok(limbIntensity(l, 0, 0.2) > limbIntensity(l, 2, 0.2), String(T));
  }
  // Never negative at the extreme limb (coolest PHOENIX fits are clamped to >= 2 %).
  for (const T of [2000, 2300, 2512]) for (const band of [0, 1, 2] as const) assert.ok(limbIntensity(quadraticLimb(T, 4.5), band, 0) >= 0.0199);
  // Gravity: recorded mass/radius -> log g; giants interpolate toward the log g 2.0 table.
  assert.ok(Math.abs(recordedLogG(1, 6.957e8)! - 4.438) < 0.01);
  assert.equal(recordedLogG(null, 6.957e8), null);
  assert.notDeepEqual(quadraticLimb(4000, 2.0), quadraticLimb(4000, 4.5));
});

test('B2/G1: every luminous star has a glow that fades to exactly zero (no shell edge), dimmer than its limb', () => {
  for (const [family, T] of [['M', 2512], ['G', 5255], ['F', 6834], ['A', 7563], ['B', 13770], ['O', 37904], ['K_OrangeGiant', 3720], ['N', 5e6], ['DA', 20000], ['WC', 58507]] as const) {
    const spec = stellarGlowSpec({ family, temperatureK: T, blackHole: false })!;
    assert.ok(spec, family);
    assert.equal(stellarGlowProfile(spec, spec.outer), 0, family);
    assert.ok(stellarGlowProfile(spec, spec.outer - 1e-3) < 1e-6, family + ' smooth to zero');
    let previous = Infinity;
    // Monotonic outside the hand-over (r >= 1.03); full from 0.995 R (facet gap); fill below 0.985.
    for (let r = 1.015; r < spec.outer; r += 0.05) { const v = stellarGlowProfile(spec, r); assert.ok(v <= previous + 1e-12); previous = v; }
    assert.ok(stellarGlowProfile(spec, 0.97) === 0 && stellarGlowProfile(spec, 0.9) === 0, family + ' none over the disc (hidden by the photosphere)');
    if (family === 'N' || family === 'DA' || family === 'WC') assert.equal(spec.limbFill, 0, family + ' flat limb: no fill');
  }
  assert.equal(stellarGlowSpec({ family: 'H', temperatureK: null, blackHole: true }), null, 'black holes emit no glow');
  assert.equal(stellarGlowSpec({ family: 'T', temperatureK: 1059, blackHole: false }), null, 'T dwarfs: no glow');
  // Hotter stars glow wider and brighter.
  const m = stellarGlowSpec({ family: 'M', temperatureK: 2512, blackHole: false })!, o = stellarGlowSpec({ family: 'O', temperatureK: 37904, blackHole: false })!;
  assert.ok(o.outer > m.outer && o.amplitude > m.amplitude);
});

test('H1: Age_MY 0 reads "< 1 million years" with a note; impossible mass-radius pairs get a class-sanity note', async () => {
  const { buildBodyReport } = await import('../src/domain/bodyKnowledge.ts');
  const { stellarActivityProfile } = await import('../src/domain/stellarActivityProfile.ts');
  const { stellarScanFacts } = await import('../src/domain/stellarScan.ts');
  const herbig = system({ stars: [{ code: 'AeBe', mass: 9.7, radius: 0.21, temperature: 3727, luminosity: 'VI' }, { code: 'B', mass: 12, radius: 4.3, temperature: 26524 }],
    separation: 400 * SOLAR_RADIUS_M });
  herbig.bodies[1].scan.Age_MY = 0;
  const tree = buildHierarchy(herbig);
  const node = tree.nodes.get(1)!;
  const age = buildBodyReport(node, tree).sections.flatMap(s => s.facts).find(f => f.label === 'Stellar age')!;
  assert.equal(age.value, '< 1 million years');
  assert.match(age.note!, /recorded Age_MY = 0/);
  const facts = stellarScanFacts(node.scan!);
  const profile = stellarActivityProfile('AeBe', facts, '9007199254991999:1');
  assert.equal(profile.classConsistency.status, 'mass-radius-atypical');
  assert.match(profile.classConsistency.note!, /log g 6\.\d, outside the range of young stars/);
  // Rendering keeps the recorded values (no class prior substituted).
  assert.equal(profile.derived.radiusSolar, profile.recorded.radiusSolar);
  // An ordinary G dwarf stays consistent.
  const g = stellarActivityProfile('G', stellarScanFacts({ StarType: 'G', StellarMass: 1, Radius: 6.957e8, SurfaceTemperature: 5772 }), null);
  assert.equal(g.classConsistency.status, 'consistent');
});

test('C1: spot contrast follows the photosphere temperature (Berdyugina 2005 trend, Planck ratio per band)', async () => {
  const { spotContrast, spotTemperatureDelta, planckSlope } = await import('../src/domain/starspots.ts');
  // dT anchors from the owner's brief: ~2000 K at 6000 K, ~1500 K at 5000 K, ~500 K at 4000 K, 200-400 K at 3000-3500 K.
  assert.equal(spotTemperatureDelta(6000), 2000); assert.equal(spotTemperatureDelta(5000), 1500); assert.equal(spotTemperatureDelta(4000), 500);
  for (const T of [3000, 3250, 3500]) assert.ok(spotTemperatureDelta(T) >= 200 && spotTemperatureDelta(T) <= 400, String(T));
  // Spots are darker AND redder than the photosphere at every temperature.
  for (const T of [2500, 3156, 4000, 5255, 5772, 6834]) {
    const c = spotContrast(T, false);
    assert.ok(c.umbra[1] < 1 && c.umbra[2] < c.umbra[1] && c.umbra[1] < c.umbra[0], String(T));
  }
  // G/K umbrae are much darker than M-dwarf spots (larger dT), penumbra only where requested.
  assert.ok(spotContrast(5772, true).umbra[1] < 0.2 && spotContrast(3000, false).umbra[1] > 0.35);
  assert.equal(spotContrast(3000, false).penumbraDrawn, false);
  const g = spotContrast(5772, true); assert.ok(g.penumbra[1] > g.umbra[1] && g.penumbra[1] < 1);
  // T Tauri: the accepted V-band contrast 0.4 is kept, with a blackbody colour.
  assert.ok(Math.abs(spotContrast(3156, false, 0.4).umbra[1] - 0.4) < 1e-6);
  // A5: per-band temperature slope (blue varies most, red least), neutral without a temperature.
  const s = planckSlope(6834); assert.ok(s[0] < 1 && s[2] > 1); assert.deepEqual(planckSlope(null), [1, 1, 1]);
});

test('B4: convection tapers with temperature (full through F, weak late A, none above 8000 K); granule mean preserved', async () => {
  const { convectionTaper, stellarRegime } = await import('../src/domain/stellarActivityProfile.ts');
  assert.equal(convectionTaper(6834), 1, 'F4 full');
  assert.ok(convectionTaper(7563) > 0.2 && convectionTaper(7563) < 0.5, 'A9 weak');
  assert.equal(convectionTaper(8000), 0); assert.equal(convectionTaper(9000), 0);
  assert.equal(stellarRegime('A', { temperatureK: 7563, temperatureBasis: 'recorded' }), 'convective');
  assert.equal(stellarRegime('A', { temperatureK: 9000, temperatureBasis: 'recorded' }), 'radiative');
  const { fieldCellular, GRANULE_REFERENCE } = await import('../src/domain/stellarSurfaceField.ts');
  // The field's mean minus the reference keeps the former offset (0.162 - 0.265 = -0.103 +/- 0.03).
  let sum = 0; const n = 6000;
  for (let i = 0; i < n; i++) { const r = (k: number) => { const x = Math.sin((i + k) * 12.9898) * 43758.5453; return x - Math.floor(x); }; sum += fieldCellular(12345, [r(0) * 40, r(0.3) * 40, r(0.7) * 40], 0, 100, 0); }
  assert.ok(Math.abs(sum / n - GRANULE_REFERENCE + 0.103) < 0.03, 'mean offset ' + (sum / n - GRANULE_REFERENCE).toFixed(3));
});

test('F3: the colliding-wind cone wraps the WEAKER-momentum star (WC + B like Huemou AA-A h3), apex near it', async () => {
  const THREE = await import('three');
  const { windCollisionAt, physicalOffset } = await import('../src/domain/windCollision.ts');
  const tree = buildHierarchy(system({
    stars: [{ code: 'WC', mass: 54, radius: 9.6, temperature: 58507, luminosity: 'I' }, { code: 'B', mass: 12.6, radius: 4.7, temperature: 28433, luminosity: 'Vz' }],
    separation: 17000 * SOLAR_RADIUS_M
  }, '9007199254992999'));
  const pair = windPartnerPairs(tree)[0];
  const t = Date.parse('2026-12-13T12:00:00Z');
  const off = physicalOffset(tree, 1, 2, t)!;
  const state = windCollisionAt(pair, Math.hypot(off.x, off.y, off.z));
  const [wc, b] = pair.stars.map(s => s.massLoss.msunPerYear * s.massLoss.vinfKms);
  assert.ok(wc > 100 * b, 'WC momentum rate dominates (eta << 1)');
  assert.equal(state.stronger, 0, 'the WC is the stronger wind');
  assert.ok(state.eta < 0.01 && !state.onSurface);
  const overlay = createWindInteractionOverlay(tree)!;
  const positions = new Map([[1, new THREE.Vector3(0, 0, 0)], [2, new THREE.Vector3(10, 0, 0)]]);
  overlay.update({ enabled: true, utcMs: t, warp: 0, physicalScale: false, bodies: id => ({ position: positions.get(id)!, radius: 0.1, visible: true }) });
  const at = overlay.state()[0].at as number[];
  assert.deepEqual(at.map(v => Math.round(v * 1000) / 1000), [10, 0, 0], 'shell anchored on the weaker-wind (B) star');
  overlay.dispose();
});

test('G2: magnetar-like + combined neutron profiles stay rare (a few percent) for a cache-like period mix', async () => {
  const { neutronProfile } = await import('../src/domain/neutronProfiles.ts');
  const { stellarActivityProfile } = await import('../src/domain/stellarActivityProfile.ts');
  const { stellarScanFacts } = await import('../src/domain/stellarScan.ts');
  // Period mix of the owner's 1,221 cached neutron stars (follow-up report): 983 at 1-10 s, 135 at 0.15-1 s,
  // 65 at >= 10 s, 38 below 0.03 s.
  const bins: [number, number, number][] = [[983, 1, 10], [135, 0.15, 1], [65, 10, 30], [38, 0.002, 0.03]];
  let n = 0, magnetar = 0;
  for (const [count, lo, hi] of bins) for (let i = 0; i < count; i++) {
    const P = lo * (hi / lo) ** ((i + 0.5) / count);
    const facts = stellarScanFacts({ StarType: 'N', StellarMass: 1.4, Radius: 12000, SurfaceTemperature: 5e6, RotationPeriod: P });
    const id = '9007199254' + String(700000 + n) + ':' + (n % 7 + 1);
    const profile = neutronProfile(stellarActivityProfile('N', facts, id), P, 12000);
    if (profile.kind === 'magnetar-like' || profile.kind === 'combined') magnetar++;
    n++;
  }
  const share = magnetar / n;
  assert.ok(share > 0.005 && share < 0.05, 'magnetar-like + combined share ' + (share * 100).toFixed(1) + ' %');
});

// ---- Fourth pass (owner review 2026-12-15) ----------------------------------------------------
import { blackbodyChromaticity, INFINITE_TEMPERATURE_RGB, SPECTRAL_ADJUSTMENT, stellarDisplayColor } from '../src/domain/stellarColor.ts';
import { STELLAR_FIRST_PASS_FAMILIES as FP4, STELLAR_BATCH3_FAMILIES as B3F, STELLAR_BATCH4_FAMILIES as B4F } from '../src/domain/materialCatalog.ts';

const encode4 = (c: number) => { c = Math.min(Math.max(c, 0), 1); return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055); };
const decode4 = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
/** Display chromaticity of a hex colour, as sRGB normalised to a peak of 255. */
const peak255 = (hex: number) => { const lin = [hex >> 16, (hex >> 8) & 255, hex & 255].map(decode4); const p = Math.max(...lin); return lin.map(c => encode4(c / p)); };

test('fourth pass A1: display colour is the plain blackbody of the recorded temperature (no saturation boost)', () => {
  // [temperature, owner's expected colour (sRGB, peak 255, +/- 10), exact value from the committed blackbody table]
  const table: [number, readonly number[] | null, readonly number[]][] = [
    [111153, [160, 185, 255], [152, 179, 255]],
    [13770, [185, 205, 255], [185, 203, 255]],
    [5842, null, [255, 242, 236]],   // near-white, faint warm tint
    [3720, null, [255, 206, 152]],   // pale orange ("apricot", correct for the K giant)
    [2512, null, [255, 166, 75]]     // deeper orange
  ];
  for (const [t, owner, exact] of table) {
    const raw = blackbodyChromaticity(t), p = Math.max(...raw);
    const srgb = raw.map(c => encode4(c / p));
    srgb.forEach((v, i) => assert.ok(Math.abs(v - exact[i]) <= 1, `${t} K channel ${i}: ${v.toFixed(1)} vs ${exact[i]}`));
    if (owner) srgb.forEach((v, i) => assert.ok(Math.abs(v - owner[i]) <= 10, `${t} K vs owner ${owner}: ${srgb.map(Math.round)}`));
    // The displayed colour has exactly this chromaticity (brightness is the exposure's job).
    const shown = peak255(stellarDisplayColor('G', t, 0).hex);
    shown.forEach((v, i) => assert.ok(Math.abs(v - exact[i]) <= 3, `${t} K display ${shown.map(Math.round)} vs ${exact}`));
  }
  // Order of warmth: 5842 K is near-white (blue within 8 % of red), 3720 K clearly orange, 2512 K deeper.
  const b = (t: number) => { const r = blackbodyChromaticity(t); return r[2] / r[0]; };
  assert.ok(b(5842) > 0.8 && b(3720) < 0.35 && b(2512) < b(3720));
});

test('fourth pass A1: no display colour is bluer than an infinitely hot blackbody', () => {
  // Rayleigh-Jeans limit (CIE xy 0.2399, 0.2342) in linear sRGB relative to blue.
  assert.ok(Math.abs(INFINITE_TEMPERATURE_RGB[0] - 0.2976) < 0.003 && Math.abs(INFINITE_TEMPERATURE_RGB[1] - 0.4386) < 0.003, String(INFINITE_TEMPERATURE_RGB));
  const families = [...FP4, ...B3F, ...B4F, 'O', 'TTS', 'AeBe'] as const;
  for (const family of families) for (let t = 2000; t <= 250000; t *= 1.15) {
    const hex = stellarDisplayColor(family as never, t, 0x808080).hex;
    const lin = [hex >> 16, (hex >> 8) & 255, hex & 255].map(decode4);
    if (lin[2] < Math.max(lin[0], lin[1])) continue;
    // One 8-bit step of tolerance for the encoding.
    assert.ok(lin[0] / lin[2] >= INFINITE_TEMPERATURE_RGB[0] - 0.01 && lin[1] / lin[2] >= INFINITE_TEMPERATURE_RGB[1] - 0.01,
      `${family} ${Math.round(t)} K: ${lin.map(v => v.toFixed(3))}`);
  }
  // The Wolf-Rayet accents are the only blue-shifting adjustments; they are clamped, not removed.
  assert.ok(SPECTRAL_ADJUSTMENT.WO![0] < 1);
});

import { SPHERE_LEVELS, sphereLevelFor } from '../src/domain/projectedBodySize.ts';
test('fourth pass B1: sphere levels by on-screen size, dense when a body fills the view, with hysteresis', () => {
  assert.deepEqual(SPHERE_LEVELS.map(l => [l.width, l.height]), [[16, 12], [40, 24], [80, 48], [128, 64]]);
  assert.equal(sphereLevelFor(2), 0); assert.equal(sphereLevelFor(20), 1); assert.equal(sphereLevelFor(120), 2); assert.equal(sphereLevelFor(600), 3);
  assert.equal(sphereLevelFor(0), 0); assert.equal(sphereLevelFor(Number.NaN), 0);
  // Hysteresis: a body just past a boundary keeps its level; well past it, it changes.
  assert.equal(sphereLevelFor(44, 1), 1); assert.equal(sphereLevelFor(50, 1), 2);
  assert.equal(sphereLevelFor(36, 2), 2); assert.equal(sphereLevelFor(30, 2), 1);
  // Worst silhouette sagitta at each level's upper bound stays under a pixel (2,000 px for the last).
  SPHERE_LEVELS.forEach(l => { const r = Number.isFinite(l.maxRadiusPx) ? l.maxRadiusPx : 2000; assert.ok(r * (1 - Math.cos(Math.PI / l.width)) < 1, String(l.width)); });
});

import { MULTISCALE_PAIRS, multiScaleWeights, GRANULE_AMPLITUDE } from '../src/domain/stellarSurfaceField.ts';
import { ACTIVITY_CLASS_CUTS, rotationActivity, stellarActivityProfile, activityIdentity } from '../src/domain/stellarActivityProfile.ts';
import { stellarScanFacts } from '../src/domain/stellarScan.ts';
test('fourth pass C1: nested multi-scale field — parts never fade when zooming in; constant total once resolved', () => {
  let previous = multiScaleWeights(0.01);
  for (let px = 0.01; px <= 64; px *= 1.04) {
    const w = multiScaleWeights(px);
    w.pairs.forEach((v, i) => assert.ok(v >= previous.pairs[i] - 1e-12, `pair ${MULTISCALE_PAIRS[i].scale} faded in at ${px.toFixed(3)} px`));
    assert.ok(w.granule >= previous.granule - 1e-12, 'granules never fade when zooming in');
    // Normalised RMS: <= 1 always; exactly 1 once at least one unit of amplitude is resolved.
    const rms = Math.sqrt(w.pairs.reduce((a, v) => a + v * v, 0) + w.granule * w.granule) / w.norm;
    assert.ok(rms <= 1 + 1e-9 && (w.norm > 1 ? Math.abs(rms - 1) < 1e-9 : true), String(px));
    previous = w;
  }
  // Up close the physical granules carry most of the contrast; the large blotches persist inside it.
  const close = multiScaleWeights(10);
  assert.ok(close.granule / close.norm > 0.85 && close.pairs[0] / close.norm > 0.1, JSON.stringify(close));
  assert.equal(GRANULE_AMPLITUDE, 3);
});

test('fourth pass C3: activity classes on the Wright et al. (2011) Rossby scale', () => {
  // Index at the class cuts: saturated (Ro <= 0.13) = 1; Ro 0.45 well below the highly-active cut.
  assert.equal(rotationActivity(0.1), 1);
  assert.ok(rotationActivity(0.45) < ACTIVITY_CLASS_CUTS.highly - 0.06, 'Ro 0.45 cannot reach highly active, even with +0.06 scatter');
  assert.ok(rotationActivity(0.8) > ACTIVITY_CLASS_CUTS.active - 0.06 && rotationActivity(2) < ACTIVITY_CLASS_CUTS.active - 0.06);
  // The owner's G1 (5,842 K, 1.215 Msun, 1.15 Rsun, P 4.9 d -> Ro ~0.45): active, not highly active.
  const scan = { StarType: 'G', Subclass: 1, SurfaceTemperature: 5842, StellarMass: 1.214844, Radius: 1.15 * 6.957e8, RotationPeriod: 4.9 * 86400 };
  for (let id = 0; id < 40; id++) {
    const p = stellarActivityProfile('G', stellarScanFacts(scan), activityIdentity('2276005518035', id));
    assert.equal(p.magnetic.activityClass, 'active', `id ${id}: Ro ${p.derived.rossby?.toFixed(2)}`);
  }
  // A Sun-like rotator (P 25.4 d) is quiet; a saturated fast rotator (P 0.5 d) is highly active.
  const sun = stellarActivityProfile('G', stellarScanFacts({ ...scan, StellarMass: 1, Radius: 6.957e8, SurfaceTemperature: 5772, RotationPeriod: 25.4 * 86400 }), activityIdentity('1', 1));
  const fast = stellarActivityProfile('G', stellarScanFacts({ ...scan, StellarMass: 1, Radius: 6.957e8, SurfaceTemperature: 5772, RotationPeriod: 0.5 * 86400 }), activityIdentity('1', 2));
  assert.equal(sun.magnetic.activityClass, 'quiet'); assert.equal(fast.magnetic.activityClass, 'highly-active');
});

// ---- Fifth pass (owner review 2026-12-15 evening) ------------------------------------------------
import { glowDiscLevel, GLOW_WOLF_RAYET_LEVEL } from '../src/domain/stellarGlow.ts';
import { facularDisplayContrast, FACULA_MAX_CONTRAST, regionFeatures } from '../src/domain/stellarSurfaceField.ts';
import { PLASMA_RIBBON_VERSION } from '../src/rendering/stellarPlasmaRibbons.ts';
test('fifth pass A1: prominences are the pass-three version (the fourth pass sheets were rejected)', () => {
  assert.equal(PLASMA_RIBBON_VERSION, 'plasma-ribbon-3');
});
test('fifth pass A2/B3: the glow is referenced to the measured disc level (never brighter than the limb next to it)', () => {
  // Main-sequence O-K dwarfs and white dwarfs keep their accepted glow; dim discs get a fainter one.
  for (const [family, T] of [['G', 5842], ['K', 4125], ['B', 14497], ['O', 37904], ['DA', 13258]] as const) assert.equal(glowDiscLevel(family, T), 1, family);
  assert.ok(glowDiscLevel('CN', 2833) < glowDiscLevel('S', 3218) && glowDiscLevel('S', 3218) < glowDiscLevel('K_OrangeGiant', 3720));
  assert.ok(glowDiscLevel('M', 2512) < glowDiscLevel('M', 3334) && glowDiscLevel('M', 3334) < 1 && glowDiscLevel('M', 4000) === 1);
  const cn = stellarGlowSpec({ family: 'CN', temperatureK: 2833, blackHole: false })!, g = stellarGlowSpec({ family: 'G', temperatureK: 5842, blackHole: false })!;
  assert.ok(cn.amplitude < 0.3 * g.amplitude);
  assert.ok(stellarGlowSpec({ family: 'WC', temperatureK: 58507, blackHole: false })!.amplitude <= 0.35 * GLOW_WOLF_RAYET_LEVEL + 1e-12);
});
test('fifth pass A3: faculae fill the plage around a region; nearly invisible at disc centre, ~10 % toward the limb', () => {
  const region = { center: [1, 0, 0], width: 0.12, footA: [0.995, 0, 0.0998], strength: 1, footB: [0.995, 0, -0.0998], flare: 0, asymmetry: 0.6, shapeSeed: 0.3 };
  // The plage spreads well beyond the spots (around the whole group).
  const at = (deg: number) => regionFeatures([Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180), 0], [region], 1)[2];
  assert.ok(at(0) > 0.7 && at(12) > 0.3 && at(40) < 0.05);
  // Limb law at a Natural plage core (weight ~0.15 x pattern ~0.58).
  const w = 0.15 * 0.58;
  assert.ok(facularDisplayContrast(0.95, w) < 0.005, 'disc centre');
  assert.ok(facularDisplayContrast(0.6, w) < facularDisplayContrast(0.3, w) && facularDisplayContrast(0.3, w) < facularDisplayContrast(0.12, w));
  const edge = facularDisplayContrast(0.15, w); assert.ok(edge > 0.07 && edge < 0.13, String(edge));
  assert.ok(facularDisplayContrast(0.15, 1) <= FACULA_MAX_CONTRAST && facularDisplayContrast(0.15, w, false) < 0.5 * edge, 'fainter on M dwarfs');
});
import { limbLightBendingDeg } from '../src/domain/whiteDwarfs.ts';
import { whiteDwarfLensText } from '../src/rendering/bodyModelNotes.ts';
test('fifth pass E1: white-dwarf limb light bending is 4GM/(Rc^2) (GR) from recorded mass and radius, and is never drawn', () => {
  // Huemou QF-L d9-279 A-like: 0.414 solar masses, 0.0180 solar radii -> ~0.011 deg.
  const deg = limbLightBendingDeg(0.414063, 0.018 * 6.957e8)!;
  assert.ok(deg > 0.009 && deg < 0.013, String(deg));
  // The Sun: 1.75 arcsec = 4.9e-4 deg (Eddington 1919).
  assert.ok(Math.abs(limbLightBendingDeg(1, 6.957e8)! * 3600 - 1.75) < 0.01);
  assert.equal(limbLightBendingDeg(null, 1e7), null); assert.equal(limbLightBendingDeg(0.6, null), null);
  assert.match(whiteDwarfLensText(0.414063, 0.018 * 6.957e8), /about 0\.011° .*no lens is drawn/);
  assert.match(whiteDwarfLensText(null, null), /not computed .*no lens is drawn/);
});
import { ultracoolCloudEmission } from '../src/domain/ultracoolAtmosphere.ts';
import { gasPixel, gasSpecKey } from '../src/domain/gasAppearance.ts';
import { ultracoolGasSpec } from '../src/domain/ultracoolGas.ts';
test('sixth pass A1: ultracool poles come from one continuous flow field (opt-in; bands outside the cap unchanged)', () => {
  for (const regimeClass of ['L', 'T', 'Y']) {
    const atmosphere = { regimeClass, bands: 8, windows: 0.3 } as unknown as Parameters<typeof ultracoolGasSpec>[0];
    const spec = ultracoolGasSpec(atmosphere, '43662843003', 4)!;
    assert.equal(spec.polarStyle, 'flow');
    assert.ok(gasSpecKey(spec).endsWith(';polar=flow'));
    const { polarStyle: _p, ...plain } = spec;
    assert.ok(!gasSpecKey(plain).includes('polar='), 'a spec without the style keeps its former key');
    // Identity away from the cap: every warp fades to zero, so low latitudes are the zonal map without a cap.
    const capless = { ...spec, polarOnsetDeg: null };
    for (const v of [0.35, 0.5, 0.65]) for (const u of [0.1, 0.43, 0.77]) assert.deepEqual(gasPixel(spec, u, v), gasPixel(capless, u, v));
    // Single-valued at the poles (no pinch or tile edge where every meridian meets).
    for (const v of [0, 1]) {
      const ring = [0, 0.13, 0.29, 0.5, 0.71, 0.9].map(u => gasPixel(spec, u, v));
      for (const c of ring) for (let k = 0; k < 3; k++) assert.ok(Math.abs(c[k] - ring[0][k]) <= 2, 'pole value ' + regimeClass + ' v=' + v);
    }
    // Continuous inside the cap: small steps between neighbouring samples along a meridian and a parallel.
    let worst = 0;
    for (let i = 0; i < 160; i++) {
      const a = gasPixel(spec, 0.37, 0.02 + i * 0.0006), b = gasPixel(spec, 0.37, 0.02 + (i + 1) * 0.0006);
      const c = gasPixel(spec, 0.2 + i * 0.002, 0.06), d = gasPixel(spec, 0.2 + (i + 1) * 0.002, 0.06);
      worst = Math.max(worst, ...[0, 1, 2].map(k => Math.abs(a[k] - b[k])), ...[0, 1, 2].map(k => Math.abs(c[k] - d[k])));
    }
    assert.ok(worst <= 24, regimeClass + ' largest step between neighbouring polar samples ' + worst);
  }
});
test('sixth pass A2: brown-dwarf cloud emission follows recorded temperature (L strongest, late T faint, Y none)', () => {
  const e = ultracoolCloudEmission;
  assert.equal(e(399).strength, 0, 'Y: no cloud-driven glow');
  assert.ok(e(1757).strength >= e(1200).strength && e(1200).strength > e(783).strength && e(783).strength > 0);
  for (const T of [783, 1059, 1757]) assert.ok(e(T).topK < T && e(T).deepK > T, 'tops cooler, gaps hotter');
  assert.ok(e(783).deepK < e(1757).deepK, 'late T deeper red');
  assert.ok(e(1200).gapLow > e(1757).gapLow && e(1200).gapLow > e(800).gapLow, 'L/T transition patchiest');
  assert.equal(e(null).strength, 0, 'missing temperature: nothing invented');
});
import { neutronLensDisplay } from '../src/domain/neutronProfiles.ts';
import { NEUTRON_GLARE_AMPLITUDE } from '../src/domain/stellarGlow.ts';
test('fifth pass F1-F3: neutron glare, apparent disc and lens from recorded mass and radius', () => {
  // Ploea Chraei GH-D d12-5 A: 0.605 solar masses, 11.9 km.
  const n = neutronLensDisplay(0.605469, 11900)!;
  assert.ok(Math.abs(n.compactness - 0.150) < 0.005 && Math.abs(n.apparentRatio - 1 / Math.sqrt(1 - n.compactness)) < 1e-12);
  assert.ok(n.criticalToApparent < 1, 'the critical impact lies inside the apparent disc: no shadow');
  assert.ok(n.visibleFraction > 0.5 && n.visibleFraction < 0.7, 'more than a hemisphere visible');
  // A canonical 1.4 solar-mass, 12 km star shows ~75-85 % of its surface.
  const canonical = neutronLensDisplay(1.4, 12000)!;
  assert.ok(canonical.visibleFraction > 0.75 && canonical.visibleFraction < 0.86, String(canonical.visibleFraction));
  assert.equal(neutronLensDisplay(null, 12000), null); assert.equal(neutronLensDisplay(1.4, null), null);
  const nGlow = stellarGlowSpec({ family: 'N', temperatureK: 5e6, blackHole: false })!, wd = stellarGlowSpec({ family: 'DA', temperatureK: 15000, blackHole: false })!;
  assert.ok(nGlow.amplitude === NEUTRON_GLARE_AMPLITUDE && nGlow.amplitude > 3 * wd.amplitude, 'glare: far brighter bloom than a white dwarf');
});

// ---- Sixth pass (owner review 2026-12-16) -----------------------------------------------------
import { spinAt } from '../src/domain/spin.ts';
import { StellarActivityRuntime } from '../src/domain/stellarActivityRuntime.ts';
import { neutronHotspotDisplayContrast, NEUTRON_TYPICAL_MASS_MIN } from '../src/domain/neutronProfiles.ts';
import { neutronAtypicalMassNote } from '../src/domain/stellarActivityNotes.ts';
import { NEUTRON_GLARE_OUTER } from '../src/domain/stellarGlow.ts';
import { YOUNG_ENVIRONMENT_VERSION } from '../src/rendering/youngStarEnvironment.ts';
import { WIND_INTERACTIONS_VERSION } from '../src/rendering/windInteractions.ts';
test('sixth pass C2: hotspot phase follows the recorded rotation period (slow rotators move, ms pulsars smear)', () => {
  // The hotspots are fixed on the body, which turns by spinAt (recorded RotationPeriod, shared UTC phase).
  const scan = { StarType: 'N', StellarMass: 0.6055, Radius: 11855, SurfaceTemperature: 4965860, RotationPeriod: 10.5378, AxialTilt: 0.2 };
  const t0 = Date.parse('2026-12-15T12:00:00Z');
  const turn = (dtSec: number) => ((spinAt(scan, t0 + dtSec * 1000).angleRad - spinAt(scan, t0).angleRad) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  assert.ok(turn(10.5378) < 1e-6 || 2 * Math.PI - turn(10.5378) < 1e-6, 'one full turn per recorded period');
  assert.ok(Math.abs(turn(3) - 2 * Math.PI * 3 / 10.5378) < 1e-6, 'three seconds turn the caps by ~102 degrees (visible motion at 1x)');
  // Within one displayed frame (1/30 s at 1x) the slow star's caps sweep ~1 degree (no smear); a 3.7 ms pulsar's
  // sweep is capped at a full turn (a steady band at the caps' latitudes, no strobing).
  const sweep = (P: number) => {
    const facts = stellarScanFacts({ ...scan, RotationPeriod: P });
    const r = new StellarActivityRuntime('N', facts, activityIdentity('180799691883', 1));
    r.update(t0, { warp: 1, enhanced: false, transients: true, variabilityAllowed: true });
    return r.neutronSpin[0];
  };
  assert.ok(sweep(10.5378) > 0 && sweep(10.5378) < 0.05);
  assert.ok(Math.abs(sweep(0.0037) - 2 * Math.PI) < 1e-6);
  // Display contrast of the caps: visible on the shoulder, larger for pulsar-like profiles.
  assert.ok(neutronHotspotDisplayContrast(0.05) >= 0.7 && neutronHotspotDisplayContrast(0.5) > neutronHotspotDisplayContrast(0.15));
});
test('sixth pass C1/C3: tight neutron glare; atypical recorded neutron-star mass is flagged, rendering unchanged', () => {
  const ns = stellarGlowSpec({ family: 'N', temperatureK: 5e6 } as Parameters<typeof stellarGlowSpec>[0])!;
  assert.equal(ns.outer, NEUTRON_GLARE_OUTER); assert.ok(ns.outer <= 1.7, 'the halo ends within ~0.6 radii: the lensed zone shows');
  assert.ok(stellarGlowProfile(ns, 1.05) > 3 * stellarGlowProfile(ns, 1.4), 'intense next to the limb, falling quickly');
  const note = neutronAtypicalMassNote(0.6055, 11855)!;
  assert.match(note, /Atypical value: recorded StellarMass 0\.61 M☉ is below the observed range .*about 1\.1-2\.3 M☉.*about \d\d % of its surface .*about \d\d % for a typical 1\.4 M☉/);
  assert.equal(neutronAtypicalMassNote(1.4, 12000), null); assert.equal(neutronAtypicalMassNote(null, 12000), null);
  assert.equal(NEUTRON_TYPICAL_MASS_MIN, 1.1);
});
test('sixth pass B1-B4: young-star and colliding-wind programs are re-versioned with the cleanup', () => {
  assert.equal(YOUNG_ENVIRONMENT_VERSION, 'young-environment-11');
  assert.equal(WIND_INTERACTIONS_VERSION, 'wind-interactions-10', 'seventh pass A1 re-versioned the shell, eighth pass A2 the dust spiral, ninth pass the opaque-body ends');
});

// ---- Seventh pass (owner review 2026-12-16) ---------------------------------------------------
import { neutronApparentRatio, NEUTRON_BUCHDAHL_U, NEUTRON_MAPPING_MAX_U, NEUTRON_PHOTON_SPHERE_U, NEUTRON_REALISTIC_EOS_MAX_U } from '../src/domain/neutronProfiles.ts';
import { neutronCompactnessNote } from '../src/domain/stellarActivityNotes.ts';
import { shellColumnReference, windShellTable, SHELL_THICKNESS, SHELL_TABLE as SHELL_TABLE_SIZE } from '../src/rendering/windInteractions.ts';
import { BLACK_HOLE_LENS_VERSION, lensBodyMapSize, lensZoneSelection, LENS_BODY_MAP_MAX } from '../src/rendering/blackHoleLens.ts';
const RS_PER_MSUN = 2 * 1.3271244e20 / 299792458 ** 2; // m
const radiusFor = (mass: number, u: number) => RS_PER_MSUN * mass / u;
test('seventh pass C1: exact Schwarzschild apparent radius, continuous at u = 0.5 and 2/3, null at the Buchdahl limit', () => {
  // Hypua Flyoae EG-Y g0 B: 1.953 M_sun, 8.10 km.
  const ref = neutronLensDisplay(1.953125, 8097.65625)!;
  const rs = ref.compactness * 8097.65625;
  assert.ok(Math.abs(rs / 1000 - 5.77) < 0.01, String(rs));
  assert.ok(Math.abs(ref.apparentRatio * 8097.65625 / 1000 - 15.0) < 0.05, 'apparent radius = capture radius 1.5 sqrt(3) r_s ~ 15.0 km');
  assert.equal(ref.visibleFraction, 1); assert.equal(ref.criticalToApparent, 1, 'the apparent edge is b_c (no shadow: the disc is self-luminous)');
  for (const u of [0.5, NEUTRON_PHOTON_SPHERE_U]) {
    const below = neutronLensDisplay(1.4, radiusFor(1.4, u - 1e-9))!, above = neutronLensDisplay(1.4, radiusFor(1.4, u + 1e-9))!;
    assert.ok(Math.abs(below.apparentRatio * radiusFor(1.4, u - 1e-9) - above.apparentRatio * radiusFor(1.4, u + 1e-9)) < 1e-3, 'apparent radius continuous at ' + u);
    assert.ok(Math.abs(below.visibleFraction - above.visibleFraction) < 1e-6, 'visible fraction continuous at ' + u);
    assert.ok(Math.abs(below.criticalToApparent - above.criticalToApparent) < 1e-6, 'critical/apparent continuous at ' + u);
  }
  // The two branches meet at u = 2/3; R / sqrt(1 - u) is never below b_c (so max() would always pick it).
  assert.ok(Math.abs(neutronApparentRatio(2 / 3) - 1.5 * Math.sqrt(3) * (2 / 3)) < 1e-12);
  for (let u = 0.05; u < 0.88; u += 0.01) assert.ok(1 / Math.sqrt(1 - u) >= 1.5 * Math.sqrt(3) * u - 1e-12);
  assert.equal(neutronLensDisplay(1.4, radiusFor(1.4, NEUTRON_BUCHDAHL_U)), null);
  assert.equal(neutronLensDisplay(1.4, radiusFor(1.4, 0.95)), null);
  assert.ok(neutronLensDisplay(1.4, radiusFor(1.4, NEUTRON_BUCHDAHL_U - 1e-6)) !== null);
  // u < 0.5 unchanged (the pass-five law): GH-D d12-5 A.
  const gh = neutronLensDisplay(0.605469, 11851.5625)!;
  assert.ok(Math.abs(gh.apparentRatio - 1 / Math.sqrt(1 - gh.compactness)) < 1e-15);
  assert.ok(Math.abs(gh.criticalToApparent - 1.5 * Math.sqrt(3) * gh.compactness * Math.sqrt(1 - gh.compactness)) < 1e-15);
  assert.ok(Math.abs(gh.visibleFraction - (1 - (1 - 1 / (1 - gh.compactness))) / 2) < 1e-15);
});
test('seventh pass C1: surface mapping held at u = 0.5 above it (whole surface visible); u < 0.5 unchanged', () => {
  const facts = stellarScanFacts({ StarType: 'N', StellarMass: 1.953125, Radius: 8097.65625, SurfaceTemperature: 9625041, RotationPeriod: 0.002545 });
  const r = new StellarActivityRuntime('N', facts, activityIdentity('15331918', 3));
  r.update(Date.parse('2026-12-15T12:00:00Z'), { warp: 1, enhanced: false, transients: true, variabilityAllowed: true });
  assert.equal(r.neutronParams[0], NEUTRON_MAPPING_MAX_U, 'whole surface visible, no discontinuity at 0.5');
  const slow = stellarScanFacts({ StarType: 'N', StellarMass: 0.605469, Radius: 11851.5625, SurfaceTemperature: 4965860, RotationPeriod: 10.54234 });
  const r2 = new StellarActivityRuntime('N', slow, activityIdentity('180799691883', 1));
  r2.update(Date.parse('2026-12-15T12:00:00Z'), { warp: 1, enhanced: false, transients: true, variabilityAllowed: true });
  assert.ok(Math.abs(r2.neutronParams[0] - 0.151) < 0.001, 'u < 0.5 passes through unchanged');
});
test('seventh pass C1: inspector notes for atypical compactness, photon sphere and Buchdahl limit', () => {
  assert.equal(NEUTRON_REALISTIC_EOS_MAX_U, 0.6);
  const ref = neutronCompactnessNote(1.953125, 8097.65625)!;
  assert.match(ref, /^Atypical value: recorded Radius 8\.1 km is smaller than realistic neutron-star equations of state allow for StellarMass 1\.95 M☉ \(compactness r_s\/R = 0\.71/);
  assert.match(ref, /inside its own photon sphere/); assert.match(ref, /about 15\.0 km/);
  const mid = neutronCompactnessNote(1.6, radiusFor(1.6, 0.63))!;
  assert.doesNotMatch(mid, /photon sphere/); assert.match(mid, /whole surface visible/);
  assert.match(neutronCompactnessNote(2.43, 7550)!, /Buchdahl limit/);
  assert.equal(neutronCompactnessNote(0.6055, 11855), null, 'ordinary compactness: no note (the low-mass note stays separate)');
  assert.equal(neutronCompactnessNote(1.4, radiusFor(1.4, 0.59)), null);
  assert.equal(neutronCompactnessNote(null, 8000), null);
});
test('seventh pass A1: optically thin shell of finite thickness: faint face-on, limb-brightened, soft edge, distance-independent', () => {
  const t = windShellTable(0.1);
  assert.ok(t.values.length === 64 && t.thetaMax > Math.PI / 2 && t.bound > Math.max(...t.values.map(v => v.x)));
  const R0 = t.apex;
  // Face-on through the apex region along -x from outside (the ray crosses the shell twice; ~0.2 per crossing).
  const faceOn = shellColumnReference(t, 0, [2, 0, 0], [-1, 0, 0], 2 - 0.5 * R0);
  assert.ok(faceOn > 0.12 && faceOn < 0.3, 'one face-on crossing near the apex ~ 0.2: ' + faceOn);
  // A ray grazing the apex (tangent to the mid-surface) is brighter (limb brightening), and the brightness falls
  // smoothly to zero over a few shell thicknesses outside it (no hard edge).
  const graze = (off: number) => shellColumnReference(t, 0, [R0 + off, 3, 0], [0, -1, 0]);
  const g0 = graze(0);
  assert.ok(g0 > 2 * faceOn, 'grazing ' + g0 + ' vs face-on ' + faceOn);
  const sigma = SHELL_THICKNESS * R0;
  const profile = [0, 1, 2, 3, 4, 5].map(k => graze(k * sigma));
  for (let k = 1; k < profile.length; k++) assert.ok(profile[k] < profile[k - 1], 'monotonic fall-off outside the shell');
  assert.ok(profile[1] > 0.4 * g0 && profile[5] < 0.05 * g0, 'soft edge over the thickness: ' + profile.map(v => v.toFixed(3)));
  // Surface brightness does not grow as the camera approaches: same sight line from far and from near.
  const far = shellColumnReference(t, 0, [0, 3, 0.2], [0, -1, 0]);
  const near = shellColumnReference(t, 0, [0, 0.8, 0.2], [0, -1, 0]);
  assert.ok(far > 0.05 && Math.abs(far - near) < 0.02 * far, far + ' vs ' + near);
  // Emission falls along the arms from the apex.
  const along = (x: number) => shellColumnReference(t, 0, [x, 3, 0.0], [0, -1, 0]);
  assert.ok(along(-0.3) < along(0.1));
});
test('seventh pass B1: lensed-body view size and lens zone selection by real centre depth', () => {
  assert.equal(BLACK_HOLE_LENS_VERSION, 'black-hole-lens-4');
  assert.equal(lensBodyMapSize(10, 128), 128); assert.equal(lensBodyMapSize(300, 128), 512);
  assert.equal(lensBodyMapSize(5000, 128), LENS_BODY_MAP_MAX); assert.equal(LENS_BODY_MAP_MAX, 1024);
  const camera = { x: 0, y: 0, z: 0 }, hole = { x: 0, y: 0, z: -10 };
  const body = (x: number, z: number, radius = 0.2, extra: Partial<{ ringReach: number; belts: boolean }> = {}) =>
    ({ x, y: 0, z, radius, ringReach: extra.ringReach ?? 0, belts: extra.belts ?? false });
  const bodies = [
    body(0.5, -30),            // 0: behind, near the axis: lensed only
    body(0.5, -5),             // 1: in front: drawn normally
    body(0.2, -9.8, 1.0),      // 2: straddles the hole's depth, centre in front: drawn normally
    body(0.2, -10.3, 1.0),     // 3: straddles, centre behind: lensed only
    body(12, -30),             // 4: behind but far outside the zone: drawn directly
    body(0.8, -40, 0.2, { belts: true }) // 5: belt host: never taken
  ];
  const sel = lensZoneSelection(camera, hole, 40, 1, 0.3, bodies);
  assert.deepEqual(sel.taken, [0, 3]);
  assert.ok(sel.zone >= 1.6 && sel.zone < 0.85 * 40);
  assert.ok(Math.abs(sel.source - 20) < 1e-9 || Math.abs(sel.source - 0.3) < 1e-9);
  // The zone grows to contain a taken body and its primary image.
  const wide = lensZoneSelection(camera, hole, 40, 1, 0.3, [body(1.8, -20, 0.5)]);
  assert.deepEqual(wide.taken, [0]);
  const offset = 1.8 * 10 / 20, reach = 0.65 * 10 / 20;
  assert.ok(wide.zone >= offset + reach + 1 / Math.max(offset, 1) - 1e-9);
  // Nothing behind: no source distance.
  assert.deepEqual(lensZoneSelection(camera, hole, 40, 1, 0.3, [body(0, -5)]).taken, []);
});

// ---- Eighth pass (owner review 2026-12-16 night) ----------------------------------------------
import { dustTubeColumnReference, DUST_TUBE_SIGMA_PER_WIDTH } from '../src/rendering/windInteractions.ts';
test('eighth pass A2: the dust spiral is a soft tube: face-on profile kept, seamless joints, continuous and finite seen along the arm', () => {
  const sigma = 0.5, a = [-5, 0, -40], b = [5, 0, -40];
  // Face-on through the axis (inside the piece's flat part): the former ribbon's centre value; across the arm the
  // former profile exp(-3 (x / w)^2).
  assert.ok(Math.abs(dustTubeColumnReference(a, b, sigma, [0, 0, -1]) - 1) < 1e-4);
  const w = sigma / DUST_TUBE_SIGMA_PER_WIDTH;
  for (const f of [0.25, 0.5, 1]) {
    const off = dustTubeColumnReference(a, b, sigma, [0, f * w, -40]);
    assert.ok(Math.abs(off - Math.exp(-3 * f * f)) < 2e-3, `profile at ${f} w: ${off}`);
  }
  // Joints: two collinear pieces add up to exactly the straight tube everywhere around their joint, face-on and oblique.
  for (const tilt of [0, 30, 70]) {
    const v = [Math.cos(tilt * Math.PI / 180), 0, Math.sin(tilt * Math.PI / 180)], at = (k: number) => [k * v[0], k * v[1], -40 + k * v[2]];
    const pair = (dir: number[]) => dustTubeColumnReference(at(-10), at(0), sigma, dir) + dustTubeColumnReference(at(0), at(10), sigma, dir);
    const long = (dir: number[]) => dustTubeColumnReference(at(-60), at(60), sigma, dir);
    for (const x of [-2, -1, 0, 0.7, 2]) {
      const p = at(x), dir = [p[0], 0.1, p[2]];
      assert.ok(Math.abs(pair(dir) - long(dir)) < 2e-3 * long(dir), `joint x=${x} tilt=${tilt}: ${pair(dir)} vs ${long(dir)}`);
    }
  }
  // A 25-degree bend: the column across the joint changes smoothly (no step, no wedge gap or overlap line).
  const bend = 25 * Math.PI / 180, end = [10 * Math.cos(bend), 10 * Math.sin(bend), -40];
  let last = NaN, worst = 0;
  for (let x = -3; x <= 3.0001; x += 0.02) {
    const dir = [x, -0.3, -40], v = dustTubeColumnReference([-10, 0, -40], [0, 0, -40], sigma, dir) + dustTubeColumnReference([0, 0, -40], end, sigma, dir);
    if (Number.isFinite(last)) worst = Math.max(worst, Math.abs(v - last));
    last = v;
  }
  assert.ok(worst < 0.02, `largest step across a bent joint ${worst}`);
  // Turning the sight line toward the arm's own direction: finite, continuous, growing, no singularity at all.
  // A 10-unit piece centred on the sight line, `deg` from end-on.
  const at = (deg: number) => { const t = deg * Math.PI / 180, v = [Math.sin(t), 0, -Math.cos(t)];
    return dustTubeColumnReference([-5 * v[0], 0, -40 - 5 * v[2]], [5 * v[0], 0, -40 + 5 * v[2]], sigma, [0, 0, -1]); };
  let previous = 0;
  for (const deg of [90, 60, 30, 10, 3, 1, 0.3, 0.1, 0.01, 0.0]) {
    const v = at(deg);
    assert.ok(Number.isFinite(v) && v >= previous * 0.999, `column at ${deg} deg from end-on: ${v}`);
    previous = v;
  }
  assert.ok(Math.abs(previous - 10 / (Math.sqrt(2 * Math.PI) * sigma)) < 0.05 * previous, 'end-on: path length over the normalisation');
  const threshold = Math.asin(Math.sqrt(1e-3)) * 180 / Math.PI;
  assert.ok(Math.abs(at(threshold * 1.01) - at(threshold * 0.99)) < 0.01 * at(threshold), 'no jump between the two evaluation branches');
  // Only light in front of the camera; nothing far from the arm.
  assert.equal(dustTubeColumnReference([-5, 0, 40], [5, 0, 40], sigma, [0, 0, -1]), 0);
  assert.ok(dustTubeColumnReference(a, b, sigma, [0, 10 * sigma, -40]) < 1e-9);
});
import { readFileSync } from 'node:fs';
import { lensImageMagnification, LENS_DETAIL_MAX } from '../src/rendering/blackHoleLens.ts';
import { buildDrawnHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import type { BodyRecord } from '../src/domain/types.ts';
test('eighth pass B1: lensed bodies take their level of detail from their magnified image', () => {
  // Far from the hole: no stretch; right behind it: about thetaE / radius, bounded.
  assert.ok(Math.abs(lensImageMagnification(100, 0.1, 1) - 1) < 1e-3);
  assert.ok(Math.abs(lensImageMagnification(0, 0.25, 1) - (0.5 + Math.sqrt(0.25 + 16))) < 1e-9);
  assert.equal(lensImageMagnification(0, 1e-6, 1), LENS_DETAIL_MAX);
  assert.equal(lensImageMagnification(0.3, 0.1, 0), 1);
  let previous = Infinity;
  for (const offset of [0.1, 0.3, 1, 3, 10]) { const m = lensImageMagnification(offset, 0.05, 1); assert.ok(m <= previous && m >= 1); previous = m; }
  // The selection reports one magnification per taken body; the one nearer the axis is stretched more.
  const camera = { x: 0, y: 0, z: 0 }, hole = { x: 0, y: 0, z: -10 };
  const body = (x: number, z: number) => ({ x, y: 0, z, radius: 0.2, ringReach: 0, belts: false });
  const sel = lensZoneSelection(camera, hole, 40, 1, 0.3, [body(0.2, -30), body(1.2, -30)]);
  assert.deepEqual(sel.taken, [0, 1]);
  assert.equal(sel.magnification.length, 2);
  assert.ok(sel.magnification[0] > sel.magnification[1] && sel.magnification[1] >= 1);
  // Level of detail and capture follow it (source pins: OrreryScene applies the level before the capture, and
  // the capture sizes its view by device pixels times the magnification, anisotropic).
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.match(scene, /lens\.setZone\(selection\.zone, camera, strongest\)/);
  assert.match(scene, /applySphereLevel\(item\.body\.userData\.bodyId as number, item, camera, focal, lensDetail\.get\(item\)\)/);
  assert.match(scene, /lensed === undefined/);
  const lens = readFileSync(new URL('../src/rendering/blackHoleLens.ts', import.meta.url), 'utf8');
  assert.match(lens, /focalNow \* renderer\.getPixelRatio\(\) \* detailNow/);
  assert.match(lens, /anisotropy \}\)/);
});
test('eighth pass B2: bodies drawn only from Spansh enter the lens classification exactly like journal bodies', () => {
  const orbit = { Parents: [{ Star: 0 }], SemiMajorAxis: 3.0e10, Eccentricity: 0.02, OrbitalInclination: 4, Periapsis: 40,
    AscendingNode: 10, OrbitalPeriod: 4.0e6, MeanAnomaly: 120, MeanAnomalyTimestamp: '2026-12-01T00:00:00Z', PlanetClass: 'Icy body', Radius: 3e6 };
  const hole: BodyRecord = { id: 0, name: 'Hole A', kind: 'Star', scan: { event: 'Scan', StarType: 'H', Radius: 3e4, StellarMass: 8 } };
  const journal: BodyRecord = { id: 7, name: 'Hole 1', kind: 'Planet', scan: { event: 'Scan', ...orbit } };
  const spansh: BodyRecord = { id: 7, name: 'Hole 1', kind: 'Planet', scan: { ...orbit }, community: { filled: ['@name', '@kind'], conflicts: [], communityOnly: true } };
  const at = Date.parse('2026-12-16T00:00:00Z');
  const place = (system: SystemSnapshot) => {
    const tree = buildDrawnHierarchy(system);
    return { node: tree.nodes.get(7)!, p: positionsAt(tree, at, 'linear', 1e9).get(7)!, h: positionsAt(tree, at, 'linear', 1e9).get(0)! };
  };
  const a = place({ address: '1', name: 'Hole', bodies: [hole, journal] });
  const b = place({ address: '1', name: 'Hole', bodies: [hole], communityBodies: [spansh] });
  assert.equal(a.node.communityOnly, undefined); assert.equal(b.node.communityOnly, true, 'drawn from Spansh only');
  assert.deepEqual(b.p, a.p, 'the same position from the same elements');
  // Camera on the far side of the hole from the planet: the planet is behind the hole near the axis.
  const toPlanet = { x: a.p.x - a.h.x, y: a.p.y - a.h.y, z: a.p.z - a.h.z }, n = Math.hypot(toPlanet.x, toPlanet.y, toPlanet.z);
  const camera = { x: a.h.x - toPlanet.x / n * 10, y: a.h.y - toPlanet.y / n * 10 + 0.02, z: a.h.z - toPlanet.z / n * 10 };
  const input = (p: { x: number; y: number; z: number }) => [{ x: p.x, y: p.y, z: p.z, radius: 0.05, ringReach: 0, belts: false }];
  const selJournal = lensZoneSelection(camera, a.h, 20, 1, 0.3, input(a.p)), selSpansh = lensZoneSelection(camera, b.h, 20, 1, 0.3, input(b.p));
  assert.deepEqual(selJournal.taken, [0]);
  assert.deepEqual(selSpansh, selJournal);
  // The scene builds a scene object for every drawn node and classifies every visible one: no provenance filter.
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(scene, /communityOnly/);
  const classify = scene.slice(scene.indexOf('const lensClassify'), scene.indexOf('lens.setZone(selection.zone'));
  assert.match(classify, /for \(const other of tracker\.values\(\)\) \{\s*if \(other === host \|\| !other\.group\.visible \|\| !other\.body\.visible\) continue;/);
});
test('eighth pass A1: no skipped wall from a camera close to the weaker star (the true-size dark grainy trail)', () => {
  // The owner's true-distance/true-size framing at Huemou AA-A h3: the camera 24 B-star radii from B, inside the
  // shell's bound; the live table (eta ~1e-4) and twist. Pixels whose jittered first step was long enough jumped over
  // the thin near wall (0.0000 vs 0.124 of shell light): a grainy dark trail. Each must now match a fine integration.
  const t = windShellTable(1.05e-4), twist = 0.0046, ro = [-0.002745, 0.005581, 0.00192];
  const fine = (rd: number[]) => {
    const n = Math.hypot(rd[0], rd[1], rd[2]), d = rd.map(v => v / n), l = 0.25 * t.reach;
    let sum = 0;
    const bq = ro[0] * d[0] + ro[1] * d[1] + ro[2] * d[2], end = -bq + Math.sqrt(bq * bq - (ro[0] ** 2 + ro[1] ** 2 + ro[2] ** 2 - t.bound ** 2)), h = 2e-5;
    for (let s = 0.5 * h; s < end; s += h) {
      const p = ro.map((v, i) => v + d[i] * s), rho = Math.hypot(p[0], p[1], p[2]);
      const a = twist * Math.max(rho - t.apex, 0), q = [Math.cos(a) * p[0] - Math.sin(a) * p[1], Math.sin(a) * p[0] + Math.cos(a) * p[1], p[2]];
      const th = Math.atan2(Math.hypot(q[1], q[2]), q[0]);
      if (th > t.thetaMax) continue;
      const f = th / t.thetaMax * (SHELL_TABLE_SIZE - 1), i = Math.min(Math.floor(f), SHELL_TABLE_SIZE - 2), w = f - i, A = t.values[i], B = t.values[i + 1];
      const R = A.x + (B.x - A.x) * w, c = A.y + (B.y - A.y) * w, arc = A.z + (B.z - A.z) * w, sigma = SHELL_THICKNESS * R, dist = (rho - R) * c;
      if (Math.abs(dist) >= 4 * sigma) continue;
      const x = Math.min(Math.max((arc - 0.5 * t.reach) / (0.5 * t.reach), 0), 1);
      sum += Math.exp(-0.5 * dist * dist / (sigma * sigma)) / sigma * (l / (l + arc)) ** 2 * (1 - x * x * (3 - 2 * x)) * h;
    }
    return 0.2 * sum / Math.sqrt(2 * Math.PI);
  };
  let checked = 0;
  for (const dx of [-0.06, 0, 0.06]) for (const dz of [-0.06, 0, 0.06]) {
    const rd = [0.362 + dx, -0.883, -0.297 + dz], want = fine(rd);
    if (want < 0.02) continue;
    for (const jitter of [0.05, 0.5, 0.85, 0.9, 0.99]) {
      const got = shellColumnReference(t, twist, ro, rd, Infinity, 128, jitter);
      assert.ok(Math.abs(got - want) < 0.05 * want, `rd ${rd} jitter ${jitter}: ${got} vs ${want}`);
      checked++;
    }
  }
  assert.ok(checked >= 20, `${checked} rays checked`);
});

// Ninth pass: proxy-drawn sight-line layers end at the first displayed opaque body (shared opaque spheres).
import { OPAQUE_SPHERES, opaqueSphereUniforms, prepareOpaqueSpheres, setOpaqueSpheres } from '../src/rendering/stellarGlow.ts';
import * as THREE_OPAQUE from 'three';

test('ninth pass: shared opaque spheres are per scene, view space, largest on screen first', () => {
  const scene = new THREE_OPAQUE.Scene(), inspector = new THREE_OPAQUE.Scene();
  const camera = new THREE_OPAQUE.PerspectiveCamera(50, 1.6, 0.1, 1e6);
  camera.position.set(0, 0, 100); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  const bodies = Array.from({ length: OPAQUE_SPHERES + 3 }, (_, i) => ({ position: new THREE_OPAQUE.Vector3(i * 3, 0, 0), radius: 1 + i }));
  bodies.push({ position: new THREE_OPAQUE.Vector3(0, 0, 90), radius: 2 }); // tiny but close: large on screen
  setOpaqueSpheres(scene, bodies, camera);
  prepareOpaqueSpheres(scene, camera);
  const u = opaqueSphereUniforms.opaqueSpheres.value;
  assert.equal(opaqueSphereUniforms.opaqueSphereCount.value, OPAQUE_SPHERES);
  assert.deepEqual(u[0].toArray().map(v => +v.toFixed(6)), [0, 0, -10, 2], 'largest on screen first, in view space');
  assert.ok(u.slice(1, OPAQUE_SPHERES).every((s, i, all) => i === 0 || s.w <= all[i - 1].w + 1e-9));
  // An inspector preview (another scene) never sees the orrery's bodies.
  prepareOpaqueSpheres(inspector, camera);
  assert.equal(opaqueSphereUniforms.opaqueSphereCount.value, 0);
});

test('ninth pass: every proxy-drawn sight-line layer ends at the shared opaque spheres', () => {
  const wind = readFileSync(new URL('../src/rendering/windInteractions.ts', import.meta.url), 'utf8');
  const volume = readFileSync(new URL('../src/rendering/volumetric.ts', import.meta.url), 'utf8');
  const scene = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  // Shell march and dust tube (windInteractions), every createVolume kind (volumetric).
  // Shell march and dust tube, once each.
  assert.equal(wind.match(/opaqueSphereHit\(/g)?.length, 2);
  assert.equal(wind.match(/prepareOpaqueSpheres\(_scene, camera\)/g)?.length, 2);
  assert.match(volume, /bool volOccluded = volOcc < t1;/);
  assert.match(volume, /float alpha = volOccluded \? 0\.0 :/, 'no absorption of the own star disc through a body in front');
  assert.match(volume, /mesh\.onBeforeRender = \(_renderer, scene, camera\) => prepareOpaqueSpheres\(scene, camera\);/);
  assert.match(scene, /setOpaqueSpheres\(scene, opaqueBodies, activeCamera\);/);
});

import { dustTubeDrawRadius, dustTubeLightBound, DUST_LIGHT_FLOOR, DUST_RAMP as DUST_RAMP_9 } from '../src/rendering/windInteractions.ts';

test('ninth pass: the dust tube early-out bounds the integrated column (no hard-edged circle end-on)', () => {
  const sigma = 1, bright = 0.28 * 0.77 * 0.7 * 0.39; // Natural opacity, a typical dust weight, the colour's peak (linear)
  for (const len of [2, 4, 8]) {
    const r = dustTubeDrawRadius(len, sigma, bright);
    // The fixed 3.5 sigma cut left more than a display level end-on (the owner's "weird circle").
    const atOldCut = dustTubeLightBound(3.5 * sigma, 0.9999, len, sigma) * bright;
    assert.ok(atOldCut * 12.92 * 255 > 0.5, `len ${len}: ${atOldCut}`);
    for (const c of [0, 0.3, 0.7, 0.95, 0.9995]) {
      // At the drawn radius every view stays below the floor (~0.05 of a level): the box and the cull cut nothing visible.
      assert.ok(dustTubeLightBound(r, c, len, sigma) * bright <= DUST_LIGHT_FLOOR * 1.0001, `len ${len} c ${c}`);
      // The bound is never below the exact column (the early-out never removes visible light).
      for (const b of [0.5, 2, 3.5, 4.5]) {
        // Sight line: the z axis from the camera at the origin. Axis: through (0, b, 20) along u (x-z plane), so the two
        // lines pass exactly b apart.
        const u = [Math.sqrt(1 - c * c), 0, c], P = [0, b, 20];
        const A = P.map((v, i) => v - u[i] * 0.5 * len), B = P.map((v, i) => v + u[i] * 0.5 * len);
        const exact = dustTubeColumnReference(A, B, sigma, [0, 0, 1]);
        const bound = dustTubeLightBound(b, c, len, sigma);
        assert.ok(exact <= bound * 1.02 + 1e-9, `len ${len} c ${c} b ${b}: ${exact} > ${bound}`);
      }
    }
  }
  assert.equal(DUST_RAMP_9, 0.4);
});
