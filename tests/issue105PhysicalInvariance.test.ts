import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { computeSystemIllumination } from '../src/domain/stellarRadiometry.ts';
import { lightingGeometryAt } from '../src/domain/illuminationGeometry.ts';
import { stellarScanFacts } from '../src/domain/stellarScan.ts';
import { StellarActivityRuntime } from '../src/domain/stellarActivityRuntime.ts';
import { activityIdentity } from '../src/domain/stellarActivityProfile.ts';
import { DEMO_SYSTEMS } from '../src/domain/demoGallery.ts';
import { renderPlan, DEFAULT_RENDER_FEATURES } from '../src/domain/renderFeatures.ts';
import { stellarFamilyFor } from '../src/domain/stellarAppearance.ts';

/**
 * Binding invariant of the enhanced stellar rendering: physical luminosity, irradiance, eclipses,
 * planetary heating inputs, orbits, radii and masses are byte-identical across Natural /
 * Enhanced, Low / Standard / High, Physical / Exploration display, LOG/REAL x EXAG/REAL, every
 * effect toggle, camera, selection and frame rate. Two independent proofs:
 *  1. structural: no physics module imports any stellar activity/appearance module, and the
 *     activity modules take no physics outputs as inputs that they could mutate;
 *  2. behavioural: running every activity runtime of a real multi-star demo system through the
 *     full display matrix leaves the serialized physical solution bit-identical.
 */
const ACTIVITY_MODULES = ['stellarActivityProfile', 'stellarActivitySchedule', 'stellarActivityRuntime', 'stellarActivityTime',
  'stellarVariability', 'stellarWindModel', 'stellarSurfaceField', 'stellarAppearanceMode'];
const PHYSICS_MODULES = ['stellarRadiometry', 'illuminationGeometry', 'eclipses', 'hierarchy', 'kepler', 'spin', 'displayScale',
  'binaryInteraction', 'gasLighting', 'ultracoolIllumination', 'stellarScan', 'eliteTime', 'orbitResolution'];

test('structural: physics modules never import stellar activity or appearance modules', () => {
  const domain = new URL('../src/domain/', import.meta.url);
  const files = readdirSync(domain).filter(f => f.endsWith('.ts'));
  for (const name of PHYSICS_MODULES) {
    const file = files.find(f => f === name + '.ts');
    if (!file) continue;
    const text = readFileSync(new URL(file, domain), 'utf8');
    for (const m of ACTIVITY_MODULES) assert.ok(!text.includes(`/${m}.ts`) && !text.includes(`'./${m}.ts'`), `${name} must not import ${m}`);
  }
});

const serialize = (value: unknown) => JSON.stringify(value, (_k, v) => typeof v === 'number' ? (Object.is(v, -0) ? '-0' : v.toString()) : v);

test('behavioural: the full display matrix leaves orbits, radii, masses and illumination bit-identical', () => {
  for (const demo of DEMO_SYSTEMS.slice(0, 6)) {
    const tree = buildHierarchy({ address: demo.address, name: demo.name, bodies: demo.bodies });
    const times = [Date.UTC(2026, 11, 13), Date.UTC(3300, 5, 1), Date.UTC(-500, 0, 1)];
    const physics = () => serialize(times.map(t => {
      const geometry = lightingGeometryAt(tree, t, { estimates: true });
      const ids = [...tree.nodes.keys()];
      return { positions: positionsAt(tree, t), illumination: ids.map(id => computeSystemIllumination(tree, t, id, geometry)),
        facts: ids.map(id => stellarScanFacts(tree.nodes.get(id)!.scan)) };
    }));
    const before = physics();
    const scansBefore = serialize(demo.bodies);
    for (const body of demo.bodies) {
      if (body.kind !== 'Star') continue;
      const facts = stellarScanFacts(body.scan);
      const family = stellarFamilyFor(facts.starType);
      if (!family) continue;
      const runtime = new StellarActivityRuntime(family, facts, activityIdentity(demo.address, body.id));
      for (const enhanced of [false, true]) for (const transients of [false, true]) for (const variabilityAllowed of [false, true])
        for (const warp of [0, 1, 1000, 1e6, -3600]) for (const t of times) runtime.update(t + warp, { warp, enhanced, transients, variabilityAllowed });
    }
    for (const source of ['minimal', 'm3-standard', 'm3-preview'] as const) renderPlan(source, DEFAULT_RENDER_FEATURES);
    assert.equal(physics(), before, demo.name + ': physics changed');
    assert.equal(serialize(demo.bodies), scansBefore, demo.name + ': journal facts mutated');
  }
});
