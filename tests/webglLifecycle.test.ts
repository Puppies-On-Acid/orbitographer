import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { releaseWebGLRenderer } from '../src/rendering/webglLifecycle.ts';

test('WebGL teardown disposes Three-managed resources before releasing the context', () => {
  const order: string[] = [];
  releaseWebGLRenderer({
    getContext: () => ({ isContextLost: () => false }),
    dispose: () => { order.push('dispose'); },
    forceContextLoss: () => { order.push('lose-context'); }
  });
  assert.deepEqual(order, ['dispose', 'lose-context']);
});

test('browser context is explicitly released even if renderer disposal fails', () => {
  const order: string[] = [];
  assert.throws(() => releaseWebGLRenderer({
    getContext: () => ({ isContextLost: () => false }),
    dispose: () => {
      order.push('dispose');
      throw new Error('simulated dispose failure');
    },
    forceContextLoss: () => { order.push('lose-context'); }
  }), /simulated dispose failure/);
  assert.deepEqual(order, ['dispose', 'lose-context']);
});

test('already-lost context still disposes Three resources without a second loss, even on dispose failure', () => {
  for (const fails of [false, true]) {
    const order: string[] = [];
    const renderer = {
      getContext: () => ({ isContextLost: () => true }),
      dispose() { order.push('dispose'); if (fails) throw new Error('dispose failed'); },
      forceContextLoss() { order.push('duplicate loss'); }
    };
    if (fails) assert.throws(() => releaseWebGLRenderer(renderer), /dispose failed/);
    else releaseWebGLRenderer(renderer);
    assert.deepEqual(order, ['dispose']);
  }
});

test('context lost during disposal is not lost again', () => {
  let lost = false;
  const order: string[] = [];
  releaseWebGLRenderer({
    getContext: () => ({ isContextLost: () => lost }),
    dispose() { order.push('dispose'); lost = true; },
    forceContextLoss() { order.push('duplicate loss'); }
  });
  assert.deepEqual(order, ['dispose']);
});

test('many consecutive inspector replacements do not accumulate mock WebGL contexts', () => {
  let active = 1; // Long-lived orrery renderer.
  let peak = active;
  for (let selection = 0; selection < 128; selection++) {
    // The inspector can create a new temporary renderer per selection.
    active++;
    peak = Math.max(peak, active);
    releaseWebGLRenderer({
      getContext: () => ({ isContextLost: () => false }),
      dispose() { /* Three resources disposed; context is still allocated. */ },
      forceContextLoss() { active--; }
    });
    assert.equal(active, 1, 'only the main orrery context should remain');
  }
  assert.equal(peak, 2);
});

test('both Three.js viewers keep ONE persistent context and release it explicitly', () => {
  const read = (path: string) => readFileSync(
    new URL(path, import.meta.url), 'utf8');
  const preview = read('../src/rendering/BodyPreview3D.tsx');
  const orrery = read('../src/rendering/OrreryScene.tsx');
  // M5 Package E performance correction: scene/body rebuilds reuse the
  // renderer (programs survive) and compile asynchronously before drawing;
  // the context is still released explicitly on unmount or context loss.
  for (const source of [preview, orrery]) {
    assert.match(source, /surface\.retirement\.teardown\(\(\) => \{[^}]*releaseLiveGasRenderer\(renderer\)\.finally\(\(\) => releaseWebGLRenderer\(renderer\)\);/);
    assert.match(source, /held\.generation === webglGeneration && !held\.renderer\.getContext\(\)\.isContextLost\(\)/);
    assert.match(source, /surface\.retirement\.retire\(retire\)/);
    assert.doesNotMatch(source, /\brenderer\.dispose\(\)/);
  }
  assert.match(preview, /prepareSceneAsync\(renderer, scene, camera, \(\) => disposed \|\| renderer\.getContext\(\)\.isContextLost\(\)\)/);
  assert.match(orrery, /const cancelled = \(\) => disposed \|\| renderer\.getContext\(\)\.isContextLost\(\)/);
  assert.match(orrery, /prepareSceneAsync\(renderer, scene, active\?\.camera \?\? camera, cancelled\)/);
});

test('orrery can rebuild the same system automatically after context loss', () => {
  const orrery = readFileSync(
    new URL('../src/rendering/OrreryScene.tsx', import.meta.url), 'utf8');
  assert.match(orrery, /addEventListener\('webglcontextlost', onWebglContextLost\)/);
  assert.match(orrery, /removeEventListener\('webglcontextlost', onWebglContextLost\)/);
  assert.match(orrery, /setWebglGeneration\(current => current \+ 1\)/);
  // Texture-view changes rebuild the scene too, without breaking context recovery.
  // (reviewAtmosphere: DEV-only Priority 5 A/B switch; production always passes the default.)
  // v0.5.6: render features that change what the scene creates also rebuild it (never per frame).
  assert.match(orrery, /\}\), \[tree, schematicLayout, webglGeneration, surfaceMode, brownEnhanced, youngEnvironment, evolvedEnvironment, compactEffects, terrestrialLibrary, reviewAtmosphere, reviewRings, reviewBelts,\s*featureCraters, featureAtmospheres, featurePlasma, featureLensing, featureBelts\]\)/);
  assert.match(orrery, /onAbandon\(\(\) => \{\s*stopModelWork\(\);\s*disposeModels\(\);/);
  assert.match(orrery, /continuityRef\.current = \{/);
});

test('persistent canvases drop per-scene diagnostics on rebuild, keeping canvas-level keys', async () => {
  const { resetSceneDiagnostics } = await import('../src/rendering/webglLifecycle.ts');
  const dataset: Record<string, string> = { engine: 'three.js r181', eclipseReview: 'off', neutronEmission: '[]', renderStats: '{}' };
  resetSceneDiagnostics({ dataset } as unknown as HTMLElement);
  assert.deepEqual(Object.keys(dataset).sort(), ['eclipseReview', 'engine']);
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  for (const source of [read('../src/rendering/OrreryScene.tsx'), read('../src/rendering/BodyPreview3D.tsx')])
    assert.match(source, /className = '(orbit|body-preview)-canvas';\n\s*resetSceneDiagnostics\(renderer\.domElement\);/);
});
