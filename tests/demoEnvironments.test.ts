import test from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_SYSTEMS, DEMO_ENVIRONMENT_REPRESENTATIVES } from '../src/domain/demoGallery.ts';
import { buildHierarchy, positionsAt } from '../src/domain/hierarchy.ts';
import { stellarRecipe } from '../src/domain/stellarAppearance.ts';
import { evolvedStarEnvironment } from '../src/domain/evolvedStarEnvironment.ts';
import { youngStarEnvironment, fitEnvironmentInDisplay, environmentFitText, type EnvironmentFit } from '../src/domain/youngStarEnvironment.ts';
import { buildSystemDisplayScaleContext } from '../src/domain/visualScaleV2.ts';
import { bodyRadiusInScene, metresPerLinearUnit, type BodySizeMode, type DistanceMode } from '../src/domain/displayScale.ts';
import { environmentOrbitLimits, environmentRoom } from '../src/domain/environmentRoom.ts';
import type { BodyNode, SystemSnapshot } from '../src/domain/types.ts';

const morphologyOf = (system: SystemSnapshot, node: BodyNode) => {
  const recipe = stellarRecipe(node, system.address, false, true, true);
  if (!recipe) return null;
  const env = recipe.youngStar ? youngStarEnvironment(recipe) : evolvedStarEnvironment(recipe);
  return env?.morphology ?? null;
};
const byName = (name: string) => DEMO_SYSTEMS.find(s => s.name.startsWith(name))!;

test('demo environment morphologies are curated, deterministic and keep legitimate star-only variants', () => {
  const expected: Record<string, Record<string, string | null>> = {
    'Pelagic Spectrum': { MS: 'thin-dust', B: null, A: null, F: null, N: null, L: null, T: null, Y: null },
    'Ember Atlas': { CS: 'detached-shell', S: 'none', C: 'detached-shell', CN: 'dusty-envelope', CJ: 'thin-dust', CH: 'none', CHd: 'dust-puffs' },
    'Quiet Horizon': { TTS: 'classical-disk', AeBe: 'spiral-shadow' },
    // No ejecta-nebula / dust-arcs presets on Wolf-Rayet codes.
    'Radiant Maelstrom': { W: 'none', WN: 'none', WNC: 'none', WC: 'none', WO: 'none', M: null, H: null, SupermassiveBlackHole: null },
    'Lucent Crown': { B_BlueWhiteSuperGiant: 'radiative-wind', A_BlueWhiteSuperGiant: 'extended-atmosphere', F_WhiteSuperGiant: 'atmospheric-haze' },
    'Vermilion Reach': { M_RedSuperGiant: 'plumes-dust', M_RedGiant: 'molecular-dust', K_OrangeGiant: 'sparse-outflow' },
    'Cobalt Throne': { O: 'o-wind', B: null },
    'Pale Lanterns': { DA: null, D: null, DAB: null, DAO: null, DAZ: null, DAV: null },
    'Ash Meridian': { DB: null, DBZ: null, DBV: null, DO: null, DOV: null, DQ: null, DC: null, DCV: null, DX: null }
  };
  for (const [name, codes] of Object.entries(expected)) {
    const system = byName(name), tree = buildHierarchy(system);
    const actual = Object.fromEntries([...tree.nodes.values()].filter(n => n.kind === 'Star')
      .map(n => [String(n.scan.StarType), morphologyOf(system, n)]));
    assert.deepEqual(actual, codes, name);
    // Same inputs, same result (identity-seeded, no randomness).
    assert.deepEqual(Object.fromEntries([...buildHierarchy(system).nodes.values()].filter(n => n.kind === 'Star')
      .map(n => [String(n.scan.StarType), morphologyOf(system, n)])), actual);
  }
  for (const rep of DEMO_ENVIRONMENT_REPRESENTATIVES) {
    const system = DEMO_SYSTEMS.find(s => s.address === rep.address)!;
    const node = buildHierarchy(system).nodes.get(rep.bodyId)!;
    assert.equal(node.scan.StarType, rep.code); assert.equal(morphologyOf(system, node), rep.morphology);
  }
  // MS and CS each have a dust example in the demos.
  assert.ok(DEMO_ENVIRONMENT_REPRESENTATIVES.some(r => r.code === 'MS' && r.morphology !== 'none'));
  assert.ok(DEMO_ENVIRONMENT_REPRESENTATIVES.some(r => r.code === 'CS' && r.morphology !== 'none'));
});

test('curation is identity-only: no demo override, toggle OFF and real journal identities unaffected', () => {
  // The same literal at another (journal-like) identity follows its own seed;
  // nothing forces an environment onto non-demo data.
  const seen = new Set<string>();
  for (let id = 1; id < 40; id++) {
    const recipe = stellarRecipe({ id, name: 'x', kind: 'Star', scan: { StarType: 'MS' } } as never, '18446744073709551615', false, false, true)!;
    seen.add(evolvedStarEnvironment(recipe)!.morphology);
  }
  assert.ok(seen.has('none') && seen.has('thin-dust'));
  for (const system of DEMO_SYSTEMS) for (const node of buildHierarchy(system).nodes.values()) {
    if (node.kind !== 'Star') continue;
    const off = stellarRecipe(node, system.address, false, false, false);
    if (off) assert.equal(off.environment, false, 'default OFF in demos too');
  }
});

type Combo = [DistanceMode, BodySizeMode];
const COMBOS: Combo[] = [['logarithmic', 'exaggerated'], ['linear', 'exaggerated'], ['linear', 'real'], ['logarithmic', 'real']];
/** Worst (smallest drawn) orrery fit over one full cycle of the slowest stellar orbit. */
function worstFits(system: SystemSnapshot, samples = 64) {
  const tree = buildHierarchy(system), context = buildSystemDisplayScaleContext(tree), mpu = metresPerLinearUnit(tree);
  const stars = [...tree.nodes.values()].filter(n => n.kind === 'Star');
  const period = Math.max(...stars.map(s => (s.orbit.elements?.periodSec ?? 0) * 1000));
  const out = new Map<string, Map<string, EnvironmentFit>>();
  for (const star of stars) {
    const recipe = stellarRecipe(star, system.address, false, true, true);
    const env = recipe && (recipe.youngStar ? youngStarEnvironment(recipe) : evolvedStarEnvironment(recipe));
    if (!env || !(env.innerRadius > 0)) continue;
    const limits = environmentOrbitLimits(tree, star, context, mpu);
    const perCombo = new Map<string, EnvironmentFit>();
    for (const [distance, size] of COMBOS) {
      const displayed = bodyRadiusInScene(Number(star.scan.Radius), 'Star', size, mpu)!;
      let worst: EnvironmentFit | null = null;
      for (let i = 0; i < samples; i++) {
        const positions = positionsAt(tree, Date.UTC(2026, 10, 18) + period * i / samples, distance, mpu, context);
        const fit = fitEnvironmentInDisplay(env, environmentRoom(tree, star.id, displayed, distance, limits, positions),
          distance === 'logarithmic' && size === 'exaggerated');
        if (!worst || fit.visibleOuter < worst.visibleOuter) worst = fit;
      }
      perCombo.set(distance + '/' + size, worst!);
    }
    out.set(String(star.scan.StarType), perCombo);
  }
  return out;
}

test('representative TTS, AeBe, MS and CS environments have orrery room in every distance/size mode, all orbital phases', () => {
  for (const name of ['Quiet Horizon', 'Pelagic Spectrum', 'Ember Atlas']) {
    const fits = worstFits(byName(name));
    for (const rep of DEMO_ENVIRONMENT_REPRESENTATIVES.filter(r => r.address === byName(name).address)) {
      for (const [combo, fit] of fits.get(rep.code)!) {
        assert.ok(['full', 'compressed', 'trimmed'].includes(fit.status), `${rep.code} ${combo} ${fit.status}`);
        // EXAG sizes: at least ~3.5 displayed radii of material, never a sliver.
        assert.ok(fit.visibleOuter >= 3.5, `${rep.code} ${combo} visible to ${fit.visibleOuter.toFixed(2)} R`);
        if (combo.endsWith('/real')) assert.equal(fit.status, 'full', `${rep.code} ${combo}`);
      }
    }
  }
});

test('Lucent Crown supergiant layers are drawn in every distance/size mode at every orbital phase', () => {
  const fits = worstFits(byName('Lucent Crown'), 96);
  assert.equal(fits.size, 3);
  for (const [code, perCombo] of fits) for (const [combo, fit] of perCombo) {
    assert.ok(['full', 'trimmed'].includes(fit.status), `${code} ${combo} ${fit.status}`);
    assert.equal(fit.scale, 1, 'attached layers are never compressed');
    // At least ~2.3 displayed radii of atmosphere/wind even beside EXAG neighbours.
    assert.ok(fit.visibleOuter >= 2.3, `${code} ${combo} visible to ${fit.visibleOuter.toFixed(2)} R`);
    if (combo.endsWith('/real')) assert.equal(fit.status, 'full', `${code} ${combo}`);
  }
  // A true Lagrange triple: the three separations stay equal and constant.
  const tree = buildHierarchy(byName('Lucent Crown')), mpu = metresPerLinearUnit(tree);
  for (const t of [0, 1e9, 3.3e10]) {
    const p = positionsAt(tree, Date.UTC(2026, 10, 18) + t, 'linear', mpu, buildSystemDisplayScaleContext(tree));
    const d = (a: number, b: number) => Math.hypot(p.get(a)!.x - p.get(b)!.x, p.get(a)!.y - p.get(b)!.y, p.get(a)!.z - p.get(b)!.z);
    assert.ok(Math.abs(d(1, 2) / d(2, 3) - 1) < 1e-6 && Math.abs(d(1, 3) / d(2, 3) - 1) < 1e-6, 'equilateral at ' + t);
  }
});

test('Vermilion Reach cool-giant layers are drawn in every distance/size mode at every orbital phase', () => {
  const fits = worstFits(byName('Vermilion Reach'), 96);
  assert.equal(fits.size, 3);
  for (const [code, perCombo] of fits) for (const [combo, fit] of perCombo) {
    assert.ok(['full', 'trimmed'].includes(fit.status), `${code} ${combo} ${fit.status}`);
    assert.equal(fit.scale, 1, 'attached layers are never compressed');
    // Trimmed layers keep at least ~2.3 displayed radii (the K outflow's full extent is 2.2).
    assert.ok(fit.status === 'full' || fit.visibleOuter >= 2.3, `${code} ${combo} visible to ${fit.visibleOuter.toFixed(2)} R`);
    if (combo.endsWith('/real')) assert.equal(fit.status, 'full', `${code} ${combo}`);
  }
  // Same Lagrange equilateral construction as Lucent Crown, despite the 16:1.7:1.4 masses.
  const tree = buildHierarchy(byName('Vermilion Reach')), mpu = metresPerLinearUnit(tree);
  for (const t of [0, 1e9, 9e10]) {
    const p = positionsAt(tree, Date.UTC(2026, 10, 18) + t, 'linear', mpu, buildSystemDisplayScaleContext(tree));
    const d = (a: number, b: number) => Math.hypot(p.get(a)!.x - p.get(b)!.x, p.get(a)!.y - p.get(b)!.y, p.get(a)!.z - p.get(b)!.z);
    assert.ok(Math.abs(d(1, 2) / d(2, 3) - 1) < 1e-6 && Math.abs(d(1, 3) / d(2, 3) - 1) < 1e-6, 'equilateral at ' + t);
  }
});

test('Cobalt Throne O wind is drawn in every mode; white-dwarf demos never touch at any size or phase', () => {
  const fits = worstFits(byName('Cobalt Throne'), 96);
  assert.deepEqual([...fits.keys()], ['O']);
  for (const [combo, fit] of fits.get('O')!) {
    assert.ok(['full', 'trimmed'].includes(fit.status), `O ${combo} ${fit.status}`);
    assert.equal(fit.scale, 1, 'attached wind is never compressed');
    assert.ok(fit.status === 'full' || fit.visibleOuter >= 2.2, `O ${combo} visible to ${fit.visibleOuter.toFixed(2)} R`);
    if (combo.endsWith('/real')) assert.equal(fit.status, 'full');
  }
  for (const name of ['Cobalt Throne', 'Pale Lanterns', 'Ash Meridian']) {
    const tree = buildHierarchy(byName(name)), context = buildSystemDisplayScaleContext(tree), mpu = metresPerLinearUnit(tree);
    const stars = [...tree.nodes.values()].filter(n => n.kind === 'Star');
    const period = Math.max(...stars.map(s => (s.orbit.elements?.periodSec ?? 0) * 1000));
    for (const [distance, size] of COMBOS) for (let i = 0; i < 48; i++) {
      const p = positionsAt(tree, Date.UTC(2026, 10, 18) + period * i / 48, distance, mpu, context);
      for (let a = 0; a < stars.length; a++) for (let b = a + 1; b < stars.length; b++) {
        const pa = p.get(stars[a].id)!, pb = p.get(stars[b].id)!;
        const reach = bodyRadiusInScene(Number(stars[a].scan.Radius), 'Star', size, mpu)! + bodyRadiusInScene(Number(stars[b].scan.Radius), 'Star', size, mpu)!;
        assert.ok(Math.hypot(pa.x - pb.x, pa.y - pb.y, pa.z - pb.z) > reach * 2, `${name} ${distance}/${size} stars ${stars[a].id}/${stars[b].id} separated`);
      }
    }
    // Physical data unchanged by display: white-dwarf radii stay Earth-sized.
    for (const s of stars) if (String(s.scan.StarType).startsWith('D')) assert.ok(Number(s.scan.Radius) < 2e7 && Number(s.scan.Radius) > 5e6);
  }
});

test('crowded non-representative demo dust is explicit no-room at EXAG yet drawn at REAL body size', () => {
  const fits = worstFits(byName('Ember Atlas'));
  for (const code of ['C', 'CN', 'CJ', 'CHd']) {
    const perCombo = fits.get(code)!;
    for (const combo of ['linear/real', 'logarithmic/real']) assert.notEqual(perCombo.get(combo)!.status, 'no-room', code + ' ' + combo);
    const exag = perCombo.get('linear/exaggerated')!;
    if (exag.status === 'no-room') assert.match(environmentFitText(exag), /no room for the illustrative environment/);
  }
});

test('missing-environment causes are distinguishable in text', () => {
  const noRoom: EnvironmentFit = { status: 'no-room', scale: 0, outerLimit: null, visibleOuter: 0, limitedBy: 'World 1’s orbit' };
  const tiny: EnvironmentFit = { status: 'full', scale: 1, outerLimit: null, visibleOuter: 6.5, limitedBy: null, unresolved: true };
  assert.match(environmentFitText(noRoom), /no room .* inside World 1’s orbit/);
  assert.match(environmentFitText(tiny), /smaller than a few pixels/);
  assert.doesNotMatch(environmentFitText(noRoom), /pixels/);
  assert.equal(environmentFitText({ ...tiny, unresolved: false }), '');
});
