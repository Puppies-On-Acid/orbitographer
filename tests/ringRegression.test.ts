import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { DEMO_SYSTEM } from '../src/domain/demo.ts';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { ringModel } from '../src/domain/planetaryRings.ts';
import { computeSystemIllumination } from '../src/domain/stellarRadiometry.ts';
import { displayLightSet, systemLightingExposure } from '../src/rendering/lightingDisplay.ts';
import { planetaryDisplay } from '../src/rendering/planetVisibility.ts';
import { RING_FRAGMENT_LIBRARY, RING_PROGRAM, createRingSystem } from '../src/rendering/ringMaterial.ts';
import { RING_SHADOW_PROGRAM } from '../src/rendering/ringShadow.ts';

/**
 * Regression (2026-11-19, owner report "rings completely black, no shadows"):
 * ADR-0022 (9836e8c) bounded the display gain by absolute visible radiometry
 * and removed the 0.08 display floor; c3b10cb then gave planets an
 * Exploration cue but not their rings. An outer ringed giant's rings were
 * left with ~1/27 of their P6 display light (5 AU from a Sun-like star) and
 * the planet's cue ignored ring shadows. Fix: rings receive their host's
 * cue through the same slab law and planet shadow; the planet cue is
 * ring-shadowed. Physical mode is unchanged.
 */
const tree = buildHierarchy(DEMO_SYSTEM);
const UTC = Date.parse('2026-11-19T00:00:00Z');
const luma = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
function ringLight(id: number, mode: 'exploration' | 'physical') {
  const illumination = computeSystemIllumination(tree, UTC, id, positionsAt(tree, UTC, 'linear', 1));
  return planetaryDisplay(displayLightSet(illumination, systemLightingExposure(tree)), mode);
}
function compiledRingFragment() {
  const node = tree.nodes.get(6)!;
  const view = createRingSystem(ringModel(node.scan, node.kind, tree.address, node.id), m => m / 6.3e7)!;
  const material = (view.group.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial;
  const source = THREE.ShaderLib.basic;
  const shader = { uniforms: {}, vertexShader: source.vertexShader, fragmentShader: source.fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  return { view, material, shader };
}

test('root cause guard: an outer ringed giant (Asterion A 3) gets its planet cue in Exploration, none in Physical', () => {
  const exploration = ringLight(6, 'exploration'), physical = ringLight(6, 'physical');
  const direct = exploration.lights.reduce((s, l) => s + luma(l.color), 0);
  assert.ok(direct > 0, 'A 3 is physically lit');
  assert.ok(exploration.key < 1, 'absolute visible bound leaves the 5 AU giant dim (ADR-0022): key ' + exploration.key);
  const cue = exploration.visibility!.strength * (0.08 + 0.92 * exploration.visibility!.weights.reduce((s, w) => s + w, 0));
  assert.ok(cue > 2 * direct, 'the cue the rings now receive dominates the dim physical light');
  assert.equal(physical.visibility!.strength, 0);
  // Direct stellar light is identical in both modes (no fictitious energy).
  assert.deepEqual(exploration.lights, physical.lights);
});

test('ring program reads the host cue as an albedo reveal: shadowed per star, transmitted fraction on the unlit face', () => {
  const { view, material, shader } = compiledRingFragment();
  assert.equal(material.customProgramCacheKey(), RING_PROGRAM);
  // rings-3 (M5 Package E): same scattering law, corrected display-encoded blending.
  assert.match(RING_PROGRAM, /^rings-3:/);
  assert.match(RING_FRAGMENT_LIBRARY, /uniform float planetVisibilityStrength;/);
  assert.match(RING_FRAGMENT_LIBRARY, /uniform float planetVisibilityWeights\[PHYSICAL_LIGHT_MAX\];/);
  const fragment = shader.fragmentShader;
  // Physical light: unchanged slab law, shadowed by the planet.
  assert.match(fragment, /float eclipse = eclipseVis\[ i \];\s*vec3 E = physicalLightColor\[ i \] \* eclipse;\s*vec3 shadow = ringHasHost > 0\.5 \? ringPlanetShadow\( q, L \) : vec3\( 1\.0 \);\s*E \*= shadow;\s*radiance \+= E \* ringScatter\(/);
  // Exploration reveal: per-star weight x planet shadow x (lit face 1 | unlit face transmitted fraction).
  assert.match(fragment, /float through = ln \* vn > 0\.0 \? 1\.0 : exp\( -min\( RING_EXP_CAP, tau \/ max\( abs\( ln \), RING_MU_MIN \) \) \);/);
  assert.match(fragment, /cuePhase \+= planetVisibilityWeights\[ i \] \* shadow\.g \* through \* eclipse;/);
  assert.match(fragment, /radiance \+= planetVisibilityStrength \* \( 0\.08 \+ 0\.92 \* cuePhase \) \* albedo \* cover \* RECIPROCAL_PI;/);
  // The uniforms the cue needs are bound to the ring program.
  assert.ok('planetVisibilityStrength' in shader.uniforms && 'planetVisibilityWeights' in shader.uniforms);
  // updateLights writes the cue from the host's set; Physical writes exactly zero.
  view.updateLights(ringLight(6, 'exploration'));
  const uniforms = shader.uniforms as unknown as Record<string, { value: unknown }>;
  assert.ok((uniforms.planetVisibilityStrength.value as number) > 0);
  view.updateLights(ringLight(6, 'physical'));
  assert.equal(uniforms.planetVisibilityStrength.value, 0);
  view.dispose();
});

test('both views pass the Exploration/Physical set to planet- AND star-hosted rings; ring shadow program bumped', () => {
  const orrery = readFileSync(new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  const inspector = readFileSync(new URL('../src/rendering/BodyPreview3D.tsx', import.meta.url), 'utf8');
  // M5 Package A: the same set, re-expressed in the rotated system frame.
  assert.match(orrery, /view\.updateLights\(sceneLightSet\(planetaryDisplay\(lit\.set, ringMode\)\), null, lit\.hostLight\);/);
  assert.match(orrery, /if \(!showingMap \|\| !set\.lights\.length\) return orientDisplayLightSet\(set, toWorld\);/);
  assert.match(orrery, /const ringMode = schematicLayout\?\.entries\.has\(id\) \? 'exploration' : planetDisplayRef\.current;/);
  assert.match(orrery, /ringView\?\.updateLights\(set\)/);
  assert.match(inspector, /ringView\.updateLights\(lit \? planetaryDisplay\(lit\.set, planetDisplayRef\.current\) : null, inspectorRotation, lit\?\.hostLight \?\? null\);/);
  assert.match(inspector, /ringView\?\.updateLights\(set, rotation\)/);
  assert.equal(RING_SHADOW_PROGRAM, 'ring-shadow-2');
});
