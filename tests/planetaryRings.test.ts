import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  RING_DEFAULT_TAU, RING_DUST_G, RING_DUST_MAX, RING_DUST_MIN, RING_DUST_TAU_THICK, RING_DUST_TAU_THIN, RING_EXP_CAP,
  RING_MU_MIN, RING_PENUMBRA_ANGLE, RING_RECIPE_VERSION, RING_TAU_MAX, RING_TAU_MIN,
  displayedMeanTau, hapkeH, planetShadowOnRing, profileTauAt, ringArchetype, ringComposition, ringDustFraction,
  ringModel, ringPhase, ringScatter, ringSeed, ringShadowOnPlanet, ringSlabFactor, ringTransmittance, starRingGrazingFactor
} from '../src/domain/planetaryRings.ts';
import type { RingModel } from '../src/domain/planetaryRings.ts';
import { ringDisplayMapping, ringRadiiInScene } from '../src/domain/displayScale.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { buildBodyReport } from '../src/domain/bodyKnowledge.ts';
import { computeSystemIllumination } from '../src/domain/stellarRadiometry.ts';
import { MAX_OBSERVER_GAIN, MAX_VISIBLE_DISPLAY_GAIN, observerAdaptation, displayLightSet, systemLightingExposure } from '../src/rendering/lightingDisplay.ts';
import { RING_SHADOW_FRAGMENT, createRingProfileTexture, patchRingShadow, ringShadowSource } from '../src/rendering/ringShadow.ts';
import {
  RING_FRAGMENT_LIBRARY, RING_PROGRAM, RING_RENDER_ORDER, createRingGeometry, createRingSystem, ringShadowAtmosphere, starRingLights
} from '../src/rendering/ringMaterial.ts';
import { PHYSICAL_LIGHT_PROGRAM, configurePhysicalLighting } from '../src/rendering/physicalLightMaterial.ts';
import { configureGasMaterial } from '../src/rendering/gasMaterial.ts';
import { configureAtmosphericLighting } from '../src/rendering/atmosphereMaterial.ts';
import { assessAtmosphere } from '../src/domain/atmosphereOptics.ts';
import { inspectorFromScene, sceneRingQuaternion, sceneSpinFrame } from '../src/rendering/bodySpin.ts';
import { RING_REVIEW_GROUPS, ringReviewBinary, ringReviewSingle } from '../src/ui/ringReviewFixture.ts';
import type { RawScan } from '../src/domain/types.ts';

const ADDRESS = '18446744073709551615';
const ICY = 'eRingClass_Icy';
const ring = (name: string, ringClass: string | undefined, inner: unknown, outer: unknown, mass?: unknown): RawScan => {
  const r: RawScan = { Name: name, InnerRad: inner, OuterRad: outer };
  if (ringClass !== undefined) r.RingClass = ringClass;
  if (mass !== undefined) r.MassMT = mass;
  return r;
};
const SATURNISH: RawScan = { Radius: 6e7, Rings: [
  ring('X 1 A Ring', ICY, 7.0e7, 1.05e8, 1.5e11), ring('X 1 B Ring', ICY, 1.05e8, 1.4e8, 6e10), ring('X 1 A Belt', 'eRingClass_Rocky', 9e8, 1e9, 1e12)] };
const model = (scan: RawScan, id = 7, address = ADDRESS, kind: 'Planet' | 'Star' = 'Planet') => ringModel(scan, kind, address, id)!;
const close = (a: number, b: number, tolerance: number, label = '') => assert.ok(Math.abs(a - b) <= tolerance, `${label} ${a} vs ${b} (±${tolerance})`);
const meanOver = (m: RingModel, inner: number, outer: number) => {
  let s = 0, w = 0;
  for (let k = 0; k < 40000; k++) { const r = inner + (outer - inner) * (k + 0.5) / 40000; s += profileTauAt(m.profile!, r) * r; w += r; }
  return s / w;
};

// ---- 1. Recorded fields, classification and identity -----------------------
test('only genuine named rings are modelled; belts and unlabelled records never become rings', () => {
  const m = model(SATURNISH);
  assert.deepEqual(m.rings.map(r => r.name), ['X 1 A Ring', 'X 1 B Ring']);
  assert.equal(ringModel({ Radius: 6e7, Rings: [ring('X A Belt', 'eRingClass_Rocky', 1e8, 2e8, 1e9)] }, 'Planet', ADDRESS, 1), null);
  assert.equal(ringModel({ Radius: 6e7, Rings: [{ RingClass: ICY, InnerRad: 1e8, OuterRad: 2e8 }] }, 'Planet', ADDRESS, 1), null);
  assert.equal(ringModel({ Radius: 6e7 }, 'Planet', ADDRESS, 1), null);
  // Explicitly named rings around a star are accepted.
  const star = model({ StarType: 'L', Radius: 7e7, Rings: [ring('S A Ring', 'eRingClass_Rocky', 3e8, 6e8, 5e11)] }, 3, ADDRESS, 'Star');
  assert.equal(star.hostKind, 'Star');
  assert.equal(star.rings.length, 1);
});

test('RingClass maps to icy, rocky, metal-rich and metallic (journal spelling), unknown otherwise', () => {
  assert.equal(ringComposition('eRingClass_Icy'), 'icy');
  assert.equal(ringComposition('eRingClass_Rocky'), 'rocky');
  assert.equal(ringComposition('eRingClass_MetalRich'), 'metal-rich');
  assert.equal(ringComposition('eRingClass_Metalic'), 'metallic');
  assert.equal(ringComposition('eRingClass_Metallic'), 'metallic');
  assert.equal(ringComposition('eRingClass_Glassy'), 'unknown');
  assert.equal(ringComposition(null), 'unknown');
  const m = model({ Radius: 6e6, Rings: [ring('A Ring', 'eRingClass_Rocky', 9e6, 1.2e7, 1e9), ring('B Ring', 'eRingClass_Metalic', 1.3e7, 1.4e7, 1e9),
    ring('C Ring', ICY, 1.5e7, 1.8e7, 1e9), ring('D Ring', 'eRingClass_MetalRich', 1.9e7, 2.2e7, 1e9)] });
  const albedo = Object.fromEntries(m.rings.map(r => [r.composition, (r.albedoLinear[0] + r.albedoLinear[1] + r.albedoLinear[2]) / 3]));
  assert.ok(albedo.icy > albedo.metallic && albedo.icy > albedo.rocky && albedo.icy > albedo['metal-rich'], 'icy rings are the brightest');
  const rocky = m.rings.find(r => r.composition === 'rocky')!.albedoLinear;
  assert.ok(rocky[0] > rocky[2] * 1.3, 'rocky rings are brownish (red > blue)');
});

test('seeds use the exact decimal SystemAddress, BodyID, ring identity and recipe version', () => {
  // Two addresses that are the same IEEE double but different journal identities.
  const a = '9007199254740993', b = '9007199254740992';
  assert.equal(Number(a), Number(b));
  assert.notEqual(ringSeed(a, 7, 'X A Ring', 0), ringSeed(b, 7, 'X A Ring', 0));
  assert.notEqual(ringSeed(a, 7, 'X A Ring', 0), ringSeed(a, 8, 'X A Ring', 0));
  assert.notEqual(ringSeed(a, 7, 'X A Ring', 0), ringSeed(a, 7, 'X B Ring', 0));
  assert.equal(ringSeed(a, 7, 'X A Ring', 0), ringSeed(a, 7, 'X A Ring', 0));
  assert.match(RING_RECIPE_VERSION, /^ring-recipe-\d+$/);
  // Deterministic profiles, different per identity.
  const p1 = model(SATURNISH, 7, a).profile!, p2 = model({ ...SATURNISH }, 7, a).profile!, p3 = model(SATURNISH, 7, b).profile!;
  assert.deepEqual(Array.from(p1.tau), Array.from(p2.tau));
  assert.notDeepEqual(Array.from(p1.tau), Array.from(p3.tau));
});

// ---- 2. Radii, mass and optical depth ----------------------------------------
test('recorded radii bound the drawn rings exactly; structure stays inside', () => {
  const m = model({ Radius: 6e7, Rings: [ring('A Ring', ICY, 7e7, 1e8, 8e10), ring('B Ring', 'eRingClass_Rocky', 1.1e8, 1.25e8, 5e9)] });
  const p = m.profile!;
  assert.equal(p.innerM, 7e7);
  assert.equal(p.outerM, 1.25e8);
  assert.equal(m.rings[0].innerM, 7e7);
  assert.equal(m.rings[1].outerM, 1.25e8);
  // The recorded gap between the rings carries no material.
  for (let r = 1.002e8; r < 1.098e8; r += 1e5) assert.ok(profileTauAt(p, r) < 1e-3, 'gap at ' + r);
  assert.equal(profileTauAt(p, 6.9e7), 0);
  assert.equal(profileTauAt(p, 1.26e8), 0);
});

test('illustrative structure conserves each ring’s mass-derived mean optical depth', () => {
  const m = model(SATURNISH);
  for (const r of m.rings) close(meanOver(m, r.innerM, r.outerM), r.meanTau, 0.02 * r.meanTau, r.name);
  // Narrow ring too.
  const narrow = model({ Radius: 2.5e6, Rings: [ring('N Ring', 'eRingClass_Rocky', 5e6, 5.15e6, 1e7)] });
  close(meanOver(narrow, 5e6, 5.15e6), narrow.rings[0].meanTau, 0.03 * narrow.rings[0].meanTau, 'narrow');
  assert.equal(narrow.rings[0].archetype, 'narrow');
});

test('surface density is derived from MassMT and radii; optical depth is an order-preserving, labelled estimate', () => {
  const m = model(SATURNISH);
  const a = m.rings[0];
  const sigma = 1.5e11 * 1e9 / (Math.PI * (1.05e8 ** 2 - 7e7 ** 2));
  close(a.surfaceDensityKgM2!, sigma, sigma * 1e-12);
  close(a.tauEstimate!, 3 * sigma / (4 * 900 * 1), 1e-9, 'tau estimate');
  assert.equal(a.tauProvenance, 'mass-estimate');
  assert.ok(m.notes.derived.some(n => /surface density/.test(n)));
  assert.ok(m.notes.illustrative.some(n => /not a measured optical depth/.test(n)));
  // Monotone: more mass per area is never less opaque; bounded.
  let previous = 0;
  for (const estimate of [1e-6, 1e-3, 0.01, 0.1, 0.5, 1, 4, 30, 1e4]) {
    const shown = displayedMeanTau(estimate);
    assert.ok(shown >= previous);
    assert.ok(shown >= RING_TAU_MIN && shown <= RING_TAU_MAX);
    previous = shown;
  }
  close(displayedMeanTau(0.5), 0.5, 1e-12, 'reference is a fixed point');
});

test('missing, invalid, duplicate, overlapping and contradictory records are handled without invention', () => {
  const m = model({ Radius: 3e6, Rings: [
    ring('A Ring', ICY, undefined, 6e6, 1e8),
    ring('B Ring', 'eRingClass_Rocky', 8e6, 7e6, 1e8),
    ring('C Ring', ICY, 5e6, 6e6, 2e8),
    ring('C Ring', ICY, 5e6, 6e6, 2e8),
    ring('D Ring', 'eRingClass_Glassy', 5.8e6, 7e6, 2e8),
    ring('E Ring', undefined, 7.4e6, 8.2e6, -5),
    ring('F Ring', 'eRingClass_Rocky', 2.5e6, 3.6e6, 1e8),
    ring('G Ring', 'eRingClass_Metalic', 8.6e6, 9.4e6),
    ring('H Ring', ICY, 'abc', 9e6, 1e8)] });
  const kinds = (name: string) => m.issues.filter(i => i.ring === name || i.text.includes(name)).map(i => i.kind);
  assert.deepEqual(kinds('A Ring'), ['missing-radius']);
  assert.deepEqual(kinds('B Ring'), ['invalid-radius']);
  assert.ok(kinds('H Ring').includes('invalid-radius'));
  assert.equal(m.issues.filter(i => i.kind === 'duplicate').length, 1);
  assert.ok(kinds('D Ring').includes('unknown-class') && kinds('D Ring').includes('overlap'));
  assert.ok(kinds('E Ring').includes('missing-class') && kinds('E Ring').includes('invalid-mass'));
  assert.ok(kinds('F Ring').includes('inside-host'));
  assert.ok(kinds('G Ring').includes('missing-mass'));
  assert.deepEqual(m.rings.map(r => r.name).sort(), ['C Ring', 'D Ring', 'E Ring', 'F Ring', 'G Ring']);
  for (const issue of m.issues.filter(i => ['missing-radius', 'invalid-radius', 'duplicate'].includes(i.kind))) assert.equal(issue.excluded, true);
  // No radii invented: the excluded rings contribute nothing anywhere.
  const g = m.rings.find(r => r.name === 'G Ring')!;
  assert.equal(g.tauProvenance, 'illustrative-default');
  assert.equal(g.meanTau, RING_DEFAULT_TAU);
  assert.equal(g.surfaceDensityKgM2, null);
  // Overlap: optical depths add on ONE surface.
  const c = m.rings.find(r => r.name === 'C Ring')!, d = m.rings.find(r => r.name === 'D Ring')!;
  assert.ok(profileTauAt(m.profile!, 5.9e6) > 0.5 * (c.meanTau + d.meanTau) * 0.3);
  assert.ok(m.notes.checks.length === m.issues.length);
  // Host radius unknown: rings modelled at recorded radii, no shadow source.
  const unknown = model({ PlanetClass: 'Class II gas giant', Rings: [ring('U Ring', ICY, 7e7, 1e8, 1e10)] });
  assert.equal(unknown.hostRadiusM, null);
  assert.ok(unknown.issues.some(i => i.kind === 'unknown-host-radius'));
  const texture = createRingProfileTexture(unknown.profile!);
  assert.equal(ringShadowSource(unknown, texture), null);
  texture.dispose();
});

test('narrow, moderate and broad archetypes follow the recorded relative width', () => {
  assert.equal(ringArchetype(1e8, 1.04e8), 'narrow');
  assert.equal(ringArchetype(1e8, 1.2e8), 'moderate');
  assert.equal(ringArchetype(1e8, 2e8), 'broad');
});

// ---- 3. Shading physics (CPU reference mirrored by the GLSL) -----------------
test('phase functions are normalised; dust scatters forward, macroscopic particles backward', () => {
  for (const dust of [0, 1]) {
    let integral = 0;
    const n = 20000;
    for (let k = 0; k < n; k++) {
      const theta = Math.PI * (k + 0.5) / n; // phase angle
      integral += ringPhase(Math.cos(theta), dust) * Math.sin(theta) * Math.PI / n;
    }
    close(integral / 2, 1, 0.01, 'phase normalisation dust=' + dust);
  }
  assert.ok(ringPhase(1, 0) > ringPhase(-0.9, 0), 'macroscopic: bright toward opposition');
  assert.ok(ringPhase(-0.95, 1) > ringPhase(1, 1), 'dust: bright when backlit');
  close(ringDustFraction(1e-4), RING_DUST_MAX, 1e-12);
  close(ringDustFraction(5), RING_DUST_MIN, 1e-12);
  assert.ok(ringDustFraction(0.05) < ringDustFraction(0.02));
});

test('slab law: energy-bounded, opaque toward edge-on, transparent face-on, continuous at mu = mu0', () => {
  for (const tau of [0.01, 0.1, 1, 4]) for (const mu of [1, 0.5, 0.1, 0.01]) for (const mu0 of [1, 0.4, 0.05]) {
    for (const lit of [true, false]) {
      const value = ringScatter(tau, mu, mu0, lit, lit ? 0.9 : -0.6, 0.9) * Math.PI;
      assert.ok(value >= 0 && Number.isFinite(value));
      assert.ok(value < 1.5, `bounded I/F (${tau}, ${mu}, ${mu0}, ${lit}) = ${value}`);
    }
  }
  // Transmittance decreases from face-on to edge-on; a dense ring is not a solid disk face-on.
  assert.ok(ringTransmittance(0.5, 1) > ringTransmittance(0.5, 0.2));
  assert.ok(ringTransmittance(0.5, 1) > 0.5);
  assert.ok(ringTransmittance(0.5, RING_MU_MIN) < 1e-10);
  assert.ok(ringTransmittance(0.02, 1) > 0.97, 'faint ring nearly transparent face-on');
  // Edge-on brightening of thin rings.
  assert.ok(ringScatter(0.02, 0.05, 0.5, true, 0.8, 0.8) > 3 * ringScatter(0.02, 1, 0.5, true, 0.8, 0.8));
  // Diffuse transmission limit is continuous across mu = mu0.
  close(ringSlabFactor(0.4, 0.5, 0.5 + 2e-3, false), ringSlabFactor(0.4, 0.5, 0.5, false), 2e-3, 'continuity');
  // Unlit face of a dense ring is much darker than its lit face (macroscopic particles).
  assert.ok(ringScatter(3, 0.5, 0.5, true, 0.5, 0.8) > 10 * ringScatter(3, 0.5, 0.5, false, -0.5, 0.8));
  // Hapke multiple scattering: H >= 1, grows with albedo, absent at zero albedo.
  assert.ok(hapkeH(0.5, 0.9) > hapkeH(0.5, 0.3) && hapkeH(0.5, 0.3) >= 1);
  assert.equal(ringScatter(1, 0.5, 0.5, true, 0.5, 0), 0);
  // No light at grazing incidence or with zero optical depth.
  assert.equal(ringScatter(1, 0.5, 0, true, 0.5, 0.8), 0);
  assert.equal(ringScatter(0, 0.5, 0.5, true, 0.5, 0.8), 0);
});

test('planet shadow on rings: cylinder umbra, lit sunward, reddened atmospheric fringe', () => {
  const L: [number, number, number] = [1, 0, 0];
  assert.deepEqual(planetShadowOnRing([-2, 0, 0], L), [0, 0, 0], 'directly behind');
  assert.deepEqual(planetShadowOnRing([2, 0.2, 0], L), [1, 1, 1], 'sunward side');
  assert.deepEqual(planetShadowOnRing([-2, 1.3, 0], L), [1, 1, 1], 'outside the shadow cylinder');
  const fringe = planetShadowOnRing([-2, 1.012, 0], L, { tau: [0.05, 0.1, 0.2], scaleHeight: 0.0015 });
  assert.ok(fringe[0] > fringe[2], 'grazing light through air is reddened');
  const clear = planetShadowOnRing([-2, 1.5, 0], L, { tau: [0.05, 0.1, 0.2], scaleHeight: 0.0015 });
  for (const c of clear) close(c, 1, 1e-6, 'far outside: unattenuated');
  close(RING_PENUMBRA_ANGLE, 0.005, 0);
});

test('ring shadow on the planet: exp(-tau/|L.n|) where the ray to the star crosses the ring, nothing sunward', () => {
  const n: [number, number, number] = [0, 0, 1];
  const L = [Math.cos(0.3), 0, Math.sin(0.3)] as [number, number, number];
  const tau = (rho: number) => rho > 1.2 && rho < 3 ? 0.8 : 0;
  // Southern hemisphere point whose sunward ray crosses the ring plane.
  const s: [number, number, number] = [0.8, 0, -0.6];
  const t = 0.6 / L[2], hit = Math.hypot(s[0] + t * L[0], s[2] + t * L[2]);
  assert.ok(hit > 1.2 && hit < 3);
  close(ringShadowOnPlanet(s, L, n, tau), Math.exp(-0.8 / L[2]), 1e-12);
  assert.equal(ringShadowOnPlanet([0.8, 0, 0.6], L, n, tau), 1, 'sunward hemisphere is never ring-shadowed');
  assert.equal(ringShadowOnPlanet([0.8, 0, -0.6], [1, 0, 0], n, tau), 1, 'light in the ring plane: no crossing');
});

test('rings around stars receive grazing light 2 alpha / (3 pi)', () => {
  close(starRingGrazingFactor(10), 2 * 0.1 / (3 * Math.PI), 1e-15);
  assert.ok(starRingGrazingFactor(4) > starRingGrazingFactor(8));
  assert.ok(starRingGrazingFactor(0.5) <= 2 * 0.9 / (3 * Math.PI));
});

// ---- 4. Display independence -------------------------------------------------
test('ring physics never depends on LOG/REAL distance or EXAG/REAL size; display mapping matches the established radii', () => {
  // The model takes no display arguments at all.
  assert.equal(ringModel.length, 4);
  const mpu = 3e6, body = 0.8;
  const real = ringDisplayMapping(7e7, 1.4e8, body, 'real', mpu, 6e7)!;
  close(real(7e7), 7e7 / mpu, 1e-12); close(real(1.4e8), 1.4e8 / mpu, 1e-12);
  const exag = ringDisplayMapping(7e7, 1.4e8, body, 'exaggerated', mpu, 6e7)!;
  const bounds = ringRadiiInScene(7e7, 1.4e8, body, 'exaggerated', mpu, 6e7)!;
  close(exag(7e7), bounds.inner, 1e-12); close(exag(1.4e8), bounds.outer, 1e-12);
  // Monotone over the span.
  let last = -Infinity;
  for (let m = 7e7; m <= 1.4e8; m += 1e6) { assert.ok(exag(m) > last); last = exag(m); }
  // Unknown host radius: legacy bounds at the span ends, linear between.
  const legacy = ringDisplayMapping(7e7, 1.4e8, 0.24, 'exaggerated', mpu, null)!;
  const legacyBounds = ringRadiiInScene(7e7, 1.4e8, 0.24, 'exaggerated', mpu, null)!;
  close(legacy(7e7), legacyBounds.inner, 1e-12); close(legacy(1.4e8), legacyBounds.outer, 1e-12);
  assert.equal(ringDisplayMapping(1e8, 1e8, body, 'real', mpu, 6e7), null);
});

// ---- 5. GPU resources and shader hooks -----------------------------------------
function shaderFrom(kind: 'physical' | 'basic') {
  const source = THREE.ShaderLib[kind];
  return { uniforms: {}, vertexShader: source.vertexShader, fragmentShader: source.fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
}

test('profile texture: half-float RGBA, CPU mip chain, tau in R and albedo in GBA', () => {
  const m = model(SATURNISH);
  const texture = createRingProfileTexture(m.profile!);
  assert.equal(texture.type, THREE.HalfFloatType);
  assert.equal(texture.image.width, m.profile!.samples);
  assert.equal(texture.generateMipmaps, false);
  assert.equal(texture.mipmaps.length, Math.log2(m.profile!.samples) + 1);
  assert.equal(texture.minFilter, THREE.LinearMipmapLinearFilter);
  const level0 = (texture.mipmaps[0] as unknown as { data: Uint16Array }).data;
  const j = Math.floor(m.profile!.samples / 3);
  close(THREE.DataUtils.fromHalfFloat(level0[j * 4]), m.profile!.tau[j], 2e-3 * Math.max(1, m.profile!.tau[j]));
  close(THREE.DataUtils.fromHalfFloat(level0[j * 4 + 1]), m.profile!.albedo[j * 3], 2e-3);
  const source = ringShadowSource(m, texture)!;
  close(source.rhoRange[0], 7e7 / 6e7, 1e-12); close(source.rhoRange[1], 1.4e8 / 6e7, 1e-12);
  texture.dispose();
});

test('ring shadow patches every physical light site of surface, gas, atmosphere and cloud programs; ringless programs are untouched', () => {
  const m = model({ ...SATURNISH, PlanetClass: 'Water world', SurfaceTemperature: 292, SurfacePressure: 180000, Atmosphere: 'Carbon dioxide atmosphere',
    AtmosphereType: 'CarbonDioxide', SurfaceGravity: 9.6, AtmosphereComposition: [{ Name: 'CarbonDioxide', Percent: 92 }, { Name: 'Nitrogen', Percent: 8 }] });
  const texture = createRingProfileTexture(m.profile!);
  const source = ringShadowSource(m, texture)!;
  // Standard solid surface.
  const solid = new THREE.MeshStandardMaterial();
  configurePhysicalLighting(solid, source);
  let shader = shaderFrom('physical');
  solid.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  assert.match(shader.fragmentShader, /directLight\.color = physicalLightColor\[ i \] \* eclipseVis\[ i \] \* physicalRingShadow\( directLight\.direction \);/);
  assert.match(shader.vertexShader, /vRingShadowPole = \( modelViewMatrix \* vec4\( 0\.0, 1\.0, 0\.0, 0\.0 \) \)\.xyz;/);
  assert.ok('ringShadowProfile' in shader.uniforms && 'physicalLightColor' in shader.uniforms);
  assert.match(solid.customProgramCacheKey(), /ring-shadow-2$/);
  // 2026-11-19 regression fix: the Exploration cue's per-star term is ring-shadowed too.
  assert.match(shader.fragmentShader, /phase \+= planetVisibilityWeights\[i\] \* max\( dot\( N, L \), 0\.0 \) \* eclipseVis\[i\] \* physicalRingShadow\( L \)\.g;/);
  // Gas giant (diffuse).
  const gas = new THREE.MeshStandardMaterial();
  configureGasMaterial(gas, source);
  shader = shaderFrom('physical');
  gas.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  // Pre-M6 gas column: one shadowed source term feeds both the cloud deck and the layer.
  assert.match(shader.fragmentShader, /vec3 gasSource = physicalLightColor\[ i \] \* eclipseVis\[ i \] \* physicalRingShadow\( towardSource \);/);
  // Atmospheric surface: beam AND skylight attenuated.
  const optics = assessAtmosphere({ PlanetClass: 'Water world', SurfaceTemperature: 292, SurfacePressure: 180000, Atmosphere: 'Carbon dioxide atmosphere',
    AtmosphereType: 'CarbonDioxide', SurfaceGravity: 9.6, Radius: 6.2e6, AtmosphereComposition: [{ Name: 'CarbonDioxide', Percent: 92 }, { Name: 'Nitrogen', Percent: 8 }] })!.optics!;
  for (const kind of ['surface', 'cloud'] as const) {
    const material = new THREE.MeshStandardMaterial();
    configureAtmosphericLighting(material, optics, kind, kind === 'cloud' ? 1.012 : 1, source);
    shader = shaderFrom('physical');
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    assert.match(shader.fragmentShader, /physicalLightColor\[ i \] \* eclipseVis\[ i \] \* physicalRingShadow\( directLight\.direction \) \* atmoSun\(/);
    assert.match(shader.fragmentShader, /physicalLightColor\[ i \] \* eclipseVis\[ i \] \* physicalRingShadow\( directLight\.direction \) \* atmoSkylight\(/);
    assert.equal(/physicalRingShadow\( L \) \* atmoSun\( atmoPoint, L \)/.test(shader.fragmentShader), kind === 'cloud');
    assert.equal((shader.uniforms as Record<string, { value: unknown }>).ringShadowLayer.value, kind === 'cloud' ? 1.012 : 1);
  }
  // Ringless planets: shared physical/visibility program, no ring patch.
  const plain = new THREE.MeshStandardMaterial();
  configurePhysicalLighting(plain);
  assert.equal(plain.customProgramCacheKey(), PHYSICAL_LIGHT_PROGRAM + ':standard');
  shader = shaderFrom('physical');
  plain.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  assert.doesNotMatch(shader.fragmentShader, /physicalRingShadow|ringShadow/);
  const plainGas = new THREE.MeshStandardMaterial();
  configureGasMaterial(plainGas);
  assert.doesNotMatch(plainGas.customProgramCacheKey(), /ring/);
  // The fragment reprojects onto the true sphere (no tessellation banding) and uses an explicit LOD.
  assert.match(RING_SHADOW_FRAGMENT, /normalize\( -vViewPosition - vRingShadowCenter \) \* ringShadowLayer/);
  assert.match(RING_SHADOW_FRAGMENT, /textureLod\( ringShadowProfile/);
  // Transmittance (not tau) is averaged over the pixel + stellar-penumbra footprint (no aliasing into dashed bands).
  assert.ok(RING_SHADOW_FRAGMENT.includes(String(RING_PENUMBRA_ANGLE) + ' * t * stretch'), 'stellar penumbra in the footprint');
  assert.match(RING_SHADOW_FRAGMENT, /transmitted \+= exp\( -min\( tau \/ abs\( ln \)/);
  assert.throws(() => patchRingShadow({ uniforms: {}, vertexShader: '', fragmentShader: '' } as unknown as THREE.WebGLProgramParametersWithUniforms, source));
  texture.dispose();
});

test('ring material: premultiplied, non-depth-writing, two draw halves, constants mirror the domain', () => {
  const m = model(SATURNISH);
  const view = createRingSystem(m, metres => metres / 6e7)!;
  assert.equal(view.group.children.length, 2);
  const [far, near] = view.group.children as THREE.Mesh[];
  assert.equal(far.renderOrder, RING_RENDER_ORDER.far);
  assert.equal(near.renderOrder, RING_RENDER_ORDER.near);
  assert.ok(RING_RENDER_ORDER.far > 1 && RING_RENDER_ORDER.far < 2 && RING_RENDER_ORDER.near > 2, 'far half before the limb shell (2), near half after');
  assert.equal(far.geometry, near.geometry, 'one geometry, two draws');
  for (const mesh of [far, near]) {
    const material = mesh.material as THREE.MeshBasicMaterial;
    assert.equal(material.depthWrite, false);
    assert.equal(material.depthTest, true);
    assert.equal(material.transparent, true);
    assert.equal(material.blendSrc, THREE.OneFactor);
    assert.equal(material.blendDst, THREE.OneMinusSrcAlphaFactor);
    assert.equal(material.side, THREE.DoubleSide);
    assert.equal(material.customProgramCacheKey(), RING_PROGRAM);
    assert.equal(mesh.raycast(new THREE.Raycaster(), []), undefined, 'not pickable');
    const shader = shaderFrom('basic');
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    assert.match(shader.vertexShader, /attribute float aRingU;/);
    assert.match(shader.fragmentShader, /vec3 away = isOrthographic \? vec3\( 0\.0, 0\.0, -1\.0 \) : C;/);
    assert.match(shader.fragmentShader, /if \( \( dot\( P - C, away \) > 0\.0 \) == \( ringSide > 0\.0 \) \) discard;/);
    assert.match(shader.fragmentShader, /diffuseColor\.a = cover;\s*ringTransmit = 1\.0 - cover;\s*}\s*#include <opaque_fragment>/);
    // M5 Package E (ORR-087): blend factor corrected for display-encoded blending.
    assert.match(shader.fragmentShader, /#include <colorspace_fragment>\s*gl_FragColor\.a = clamp\( 1\.0 - \( linearToOutputTexel/);
    assert.ok('ringProfile' in shader.uniforms && 'physicalLightColor' in shader.uniforms && 'ringSide' in shader.uniforms);
    assert.equal((shader.uniforms as Record<string, { value: number }>).ringSide.value, mesh === near ? 1 : -1);
  }
  for (const [name, value] of [['RING_MU_MIN', RING_MU_MIN], ['RING_EXP_CAP', RING_EXP_CAP], ['RING_DUST_G', RING_DUST_G], ['RING_PENUMBRA_ANGLE', RING_PENUMBRA_ANGLE]] as const) {
    assert.match(RING_FRAGMENT_LIBRARY, new RegExp(`#define ${name} ${Number.isInteger(value) ? value + '\\.0' : String(value).replace('.', '\\.')}\\b`));
  }
  for (const value of [RING_DUST_MAX, RING_DUST_MIN, RING_DUST_TAU_THIN, RING_DUST_TAU_THICK]) assert.ok(RING_FRAGMENT_LIBRARY.includes(String(value)), String(value));
  // 8/(3 pi), 1/(4 pi), 2/(3 pi) constants.
  for (const constant of ['0.8488263632', '0.0795774715']) assert.ok(RING_FRAGMENT_LIBRARY.includes(constant), constant);
  close(0.8488263632, 8 / (3 * Math.PI), 1e-10); close(0.0795774715, 1 / (4 * Math.PI), 1e-10); close(0.2122065908, 2 / (3 * Math.PI), 1e-10);
  view.dispose();
});

test('ring geometry carries the physical profile coordinate; display rebuilds and disposal release GPU resources', () => {
  const geometry = createRingGeometry(7e7, 1.4e8, metres => metres / 1e7, 8, 16);
  const u = geometry.getAttribute('aRingU').array as Float32Array;
  assert.equal(Math.min(...u), 0); assert.equal(Math.max(...u), 1);
  const p = geometry.getAttribute('position');
  close(Math.hypot(p.getX(0), p.getY(0)), 7, 1e-5);
  close(Math.hypot(p.getX(p.count - 1), p.getY(p.count - 1)), 14, 1e-5);
  geometry.dispose();
  const view = createRingSystem(model(SATURNISH), metres => metres / 1e7)!;
  const disposed: string[] = [];
  const first = (view.group.children[0] as THREE.Mesh).geometry;
  first.addEventListener('dispose', () => disposed.push('old geometry'));
  view.setDisplay(metres => 0.5 * Math.pow(metres / 6e7, 0.6));
  assert.deepEqual(disposed, ['old geometry']);
  close(view.outerDisplayRadius(), 0.5 * Math.pow(1.4e8 / 6e7, 0.6), 1e-12);
  const second = (view.group.children[0] as THREE.Mesh).geometry;
  assert.equal(second, (view.group.children[1] as THREE.Mesh).geometry);
  second.addEventListener('dispose', () => disposed.push('geometry'));
  for (const mesh of view.group.children as THREE.Mesh[]) (mesh.material as THREE.Material).addEventListener('dispose', () => disposed.push('material'));
  view.shadow!.texture.addEventListener('dispose', () => disposed.push('texture'));
  const parent = new THREE.Object3D(); parent.add(view.group);
  view.dispose();
  assert.deepEqual(disposed.sort(), ['geometry', 'material', 'material', 'old geometry', 'texture']);
  assert.equal(view.group.parent, null);
  assert.equal(createRingSystem(null, metres => metres), null);
});

// ---- 6. Integration and orientation --------------------------------------------
test('orrery and inspector share the ring model, material, shadows and orientation convention', () => {
  const orrery = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  const inspector = readFileSync(new URL('../src/rendering/BodyPreview3D.tsx', import.meta.url), 'utf8');
  for (const source of [orrery, inspector]) {
    assert.match(source, /ringModel\(/);
    assert.match(source, /createRingSystem\(/);
    assert.match(source, /createTerrestrialShells\(surface\.cloudDeck, optics, ringShadow, surface\.aerosol,/);
    assert.match(source, /starRingLights\(/);
    assert.doesNotMatch(source, /new THREE\.RingGeometry\(bounds|opacity: 0\.47|opacity: 0\.62/, 'old uniform translucent placeholders removed');
  }
  assert.match(orrery, /ringView\.group\.quaternion\.copy\(sceneRingQuaternion\(spinFrame\)\)/);
  assert.match(orrery, /ringView\?\.updateLights\(set\)/);
  assert.match(orrery, /for \(const item of tracker\.values\(\)\) for \(const ring of item\.rings\) ring\.dispose\(\);/);
  // Asteroid belts remain separate point fields, never ring surfaces (M3 P8).
  assert.match(orrery, /for \(const belt of beltPlan\.get\(node\.id\) \?\? \[\]\)/);
  assert.match(orrery, /createBeltView\(belt, beltParticles\(belt\)/);
  assert.doesNotMatch(orrery, /createRingSystem\([^)]*belt/i);
  // Inspector: physical scale (no 2.8 radius clamp) and the same equatorial frame.
  assert.match(inspector, /createRingSystem\(rings, metres => metres \/ sourceRadius/);
  assert.doesNotMatch(inspector, /Math\.min\(2\.8, outer/);
  assert.match(inspector, /ringView\.group\.rotation\.x = -Math\.PI \/ 2;/);
  assert.match(inspector, /ringView\?\.dispose\(\);/);
});

test('ring normal is the spin axis in the orrery and the inspector, related by the inspector rotation', () => {
  for (const scan of [{ AxialTilt: 0.47, OrbitalInclination: 25, AscendingNode: 60 }, { AxialTilt: 2.6 }, {}] as RawScan[]) {
    const frame = sceneSpinFrame(scan);
    const orreryNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(sceneRingQuaternion(frame));
    const pole = new THREE.Vector3(0, 1, 0).applyQuaternion(frame.axis);
    assert.ok(orreryNormal.distanceTo(pole) < 1e-12, 'orrery ring normal = spin axis');
    // Inspector: ring under axis (Rz(tilt)) with Rx(-pi/2).
    const axis = new THREE.Object3D(); axis.rotation.z = typeof scan.AxialTilt === 'number' ? scan.AxialTilt : 0;
    const ringGroup = new THREE.Object3D(); ringGroup.rotation.x = -Math.PI / 2; axis.add(ringGroup); axis.updateMatrixWorld(true);
    const inspectorNormal = new THREE.Vector3(0, 0, 1).transformDirection(ringGroup.matrixWorld);
    const expected = orreryNormal.clone().applyQuaternion(inspectorFromScene(frame));
    assert.ok(inspectorNormal.distanceTo(expected) < 1e-12, 'inspector normal = orrery normal in the inspector frame');
  }
});

test('star-hosted rings: host grazing light joins one display key; non-luminous hosts add none', () => {
  const tree = buildHierarchy(ringReviewBinary());
  const exposure = systemLightingExposure(tree);
  const star = tree.nodes.get(3)!;
  const m = ringModel(star.scan, 'Star', tree.address, 3)!;
  const utc = Date.parse('2026-11-18T00:00:00Z');
  const illumination = computeSystemIllumination(tree, utc, 3);
  const lit = starRingLights(tree, illumination, m, exposure);
  assert.ok(lit.hostLight && lit.hostLight[0] > 0 && lit.hostLight.every(c => c >= 0), 'L dwarf lights its own ring');
  assert.ok(lit.hostLight![0] > lit.hostLight![2], '1900 K host light is red');
  // Other stars keep their physical ratios and one shared gain. This dim
  // fixture is in the absolute-visible linear range times the system's single
  // bounded observer exposure (2026-11-19), never a per-target normalisation.
  const plain = displayLightSet(illumination, exposure);
  const observer = observerAdaptation(exposure.adaptationVisibleWm2);
  assert.ok(observer > 1 && observer <= MAX_OBSERVER_GAIN, 'dim fixture: bounded observer exposure ' + observer);
  assert.equal(lit.set.observerGain, observer); assert.equal(plain.observerGain, observer);
  assert.equal(lit.set.lights.length, plain.lights.length);
  close(lit.set.gain, MAX_VISIBLE_DISPLAY_GAIN * observer, 1e-12);
  close(plain.gain, MAX_VISIBLE_DISPLAY_GAIN * observer, 1e-12);
  for (let i=0;i<plain.lights.length;i++) assert.deepEqual(lit.set.lights[i],plain.lights[i]);
  assert.ok(displayLightSet(illumination,exposure,8,1e9).gain<plain.gain,'bright shoulder still reduces all sources together');
  // A host without known emission adds no light (never invented).
  const dark = { ...star, scan: { ...star.scan, SurfaceTemperature: undefined } };
  const darkTree = { ...tree, nodes: new Map(tree.nodes).set(3, dark) };
  assert.equal(starRingLights(darkTree, computeSystemIllumination(darkTree, utc, 3), ringModel(dark.scan, 'Star', tree.address, 3)!, systemLightingExposure(darkTree)).hostLight, null);
  // extraVisibleY = 0 reproduces the Priority 3.5 display set exactly.
  assert.deepEqual(displayLightSet(illumination, exposure, 8, 0), plain);
});

test('shadow fringe uses recorded atmospheric optics and the physical scale height when derivable', () => {
  const assessment = assessAtmosphere({ PlanetClass: 'Earthlike body', SurfaceTemperature: 288, SurfacePressure: 101325, Atmosphere: 'Suitable for water-based life',
    AtmosphereType: 'EarthLike', SurfaceGravity: 9.80665, Radius: 6.371e6,
    AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 78.1 }, { Name: 'Oxygen', Percent: 20.9 }, { Name: 'Argon', Percent: 0.93 }] })!;
  const ratio = assessment.facts.scaleHeightM! / assessment.facts.radiusM!;
  const fringe = ringShadowAtmosphere(assessment.optics, ratio)!;
  close(fringe.scaleHeight, ratio, 1e-15);
  assert.ok(fringe.tau[2] > fringe.tau[0], 'Rayleigh: blue extinction exceeds red');
  assert.equal(ringShadowAtmosphere(null, ratio), null);
  close(ringShadowAtmosphere(assessment.optics, null)!.scaleHeight, assessment.optics!.displayScaleHeight, 0);
});

test('inspector facts label derived, illustrative and data-check ring values', () => {
  const tree = buildHierarchy(ringReviewSingle());
  const report = buildBodyReport(tree.nodes.get(10)!, tree);
  const facts = report.sections.find(s => s.title === 'RINGS')!.facts;
  assert.equal(facts[0].label, 'Annulus Test 1 A Ring', 'recorded facts first, unchanged');
  assert.ok(facts.some(f => /surface density \(derived\)/.test(f.label) && /kg\/m²/.test(f.value)));
  assert.ok(facts.some(f => /optical depth \(illustrative\)/.test(f.label) && /not a measured optical depth/.test(f.note ?? '')));
  assert.ok(facts.some(f => f.label === '  Radial structure' && f.value.includes(RING_RECIPE_VERSION)));
  const malformed = buildBodyReport(tree.nodes.get(23)!, tree).sections.find(s => s.title === 'RINGS')!.facts;
  assert.ok(malformed.filter(f => f.label === '  Data check').length >= 8);
});

test('review fixtures are synthetic, decimal-addressed and cover every required ring case', () => {
  const single = ringReviewSingle(), binary = ringReviewBinary();
  for (const system of [single, binary]) {
    assert.match(system.name, /SYNTHETIC/);
    assert.ok(BigInt(system.address) > 2n ** 53n);
  }
  const all = [...single.bodies, ...binary.bodies];
  const models = all.map(b => ringModel(b.scan, b.kind, single.address, b.id)).filter(Boolean) as RingModel[];
  const compositions = new Set(models.flatMap(m => m.rings.map(r => r.composition)));
  for (const c of ['icy', 'rocky', 'metal-rich', 'metallic', 'unknown']) assert.ok(compositions.has(c as never), c);
  const archetypes = new Set(models.flatMap(m => m.rings.map(r => r.archetype)));
  for (const a of ['narrow', 'moderate', 'broad']) assert.ok(archetypes.has(a as never), a);
  assert.ok(models.some(m => m.rings.length >= 3), 'multiple rings');
  assert.ok(models.some(m => m.rings.some(r => r.meanTau < 0.05)), 'faint ring');
  assert.ok(models.some(m => m.rings.some(r => r.meanTau > 2)), 'dense ring');
  assert.ok(models.some(m => m.hostKind === 'Star'), 'star-hosted ring');
  assert.ok(models.some(m => m.hostRadiusM === null), 'missing host radius');
  assert.ok(single.bodies.some(b => /Belt/.test(JSON.stringify(b.scan.Rings ?? ''))), 'asteroid belt kept for separation');
  assert.ok(all.some(b => b.kind === 'Planet' && ringModel(b.scan, b.kind, single.address, b.id) === null), 'ringless control');
  assert.ok(RING_REVIEW_GROUPS.some(g => g.bodies.some(([, , v]) => v && v.elevationDeg < 0)), 'unlit-face view');
  assert.ok(RING_REVIEW_GROUPS.some(g => g.bodies.some(([, , v]) => v && v.elevationDeg <= 2)), 'edge-on view');
});
