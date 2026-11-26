import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createSceneSky } from '../src/rendering/sceneSky.ts';
import type { GalacticSky, SkyBakeLayer } from '../src/rendering/galacticSky.ts';
import type { LensSky } from '../src/rendering/blackHoleLens.ts';
import { skyEnvironmentKey, type GalacticSkyRequest } from '../src/domain/galacticSky.ts';
import { galacticContextFor } from '../src/domain/galacticCoordinates.ts';

/** Fake GPU factories: record bakes, layer builds/disposals and lens lifetimes (no WebGL). */
function harness() {
  const log = { bakes: [] as string[], skyDisposed: 0, lensBuilt: 0, lensDisposed: 0, layerBuilds: 0, layerDisposes: 0 };
  const galactic = (_r: THREE.WebGLRenderer, request: GalacticSkyRequest, layers: readonly SkyBakeLayer[] = []): GalacticSky => {
    // Mirror the real bake's layer ownership: build per bake, dispose after it.
    for (const layer of layers) { const instance = layer.build({ renderer: {} as THREE.WebGLRenderer, base: new THREE.CubeTexture(), quality: request.quality, cubeSize: 512 }); instance.dispose(); }
    const key = skyEnvironmentKey(request, layers.map(l => l.descriptor));
    log.bakes.push(key);
    let lensAlive = 0;
    return {
      group: new THREE.Group(), cube: new THREE.CubeTexture(),
      stats: { key } as GalacticSky['stats'],
      renderLensSky: () => {
        log.lensBuilt++; lensAlive++;
        return { texture: new THREE.CubeTexture(), bytes: 1, encoding: 'display', dispose: () => { log.lensDisposed++; lensAlive--; } } as LensSky;
      },
      dispose: () => { log.skyDisposed++; }
    };
  };
  const legacyLens = () => ({ texture: new THREE.CubeTexture(), bytes: 1, dispose: () => { log.lensDisposed++; } }) as unknown as LensSky;
  const layer = (cacheKey: string): SkyBakeLayer => ({
    descriptor: { id: 'nebula-diagnostic', kind: 'diagnostic', cacheKey, confidence: 'illustrative' },
    build: () => { log.layerBuilds++; return { object: new THREE.Group(), dispose: () => { log.layerDisposes++; } }; }
  });
  const context = galacticContextFor({ address: '1', galacticPosition:
    { x: 3886.78125, y: -660.6875, z: 33718.8125, sourceEvent: 'FSDJump', observedAt: 't', journalFile: 'j', conflictDetected: false } });
  const scene = new THREE.Scene();
  const sky = createSceneSky({} as THREE.WebGLRenderer, scene, context, { lensWanted: true, factories: { galactic, legacyLens } });
  return { log, sky, layer, scene };
}
const galactic = { mode: 'galactic', quality: 'enhanced', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative' } as const;

test('a map backdrop reuses the baked Galactic sky across view and layer changes', () => {
  const { log, sky, layer, scene } = harness();
  sky.apply(galactic);
  const map = new THREE.Scene();
  const baked = scene.children[0];
  sky.setScene(map);
  assert.equal(scene.children.length, 0);
  assert.equal(map.children[0], baked);
  assert.equal(log.bakes.length, 1);
  sky.setLayers([layer('map-overlay')]);
  assert.equal(map.children.length, 1);
  assert.notEqual(map.children[0], baked);
  assert.equal(log.bakes.length, 2);
  sky.setScene(scene);
  assert.equal(map.children.length, 0);
  assert.equal(scene.children.length, 1);
  assert.equal(log.bakes.length, 2);
  sky.dispose();
  assert.equal(scene.children.length, 0);
  assert.equal(log.skyDisposed, 2);
});

test('a layer cache-key change rebuilds the background AND the matching lens; equal keys do not', () => {
  const { log, sky, layer } = harness();
  assert.equal(sky.apply(galactic), true);
  const lens1 = sky.lensSky();
  assert.ok(lens1); assert.equal(log.lensBuilt, 1);
  assert.equal(sky.setLayers([layer('env-a')]), true, 'new layer rebuilds');
  assert.equal(log.bakes.length, 2); assert.match(log.bakes[1], /nebula-diagnostic@env-a$/);
  assert.equal(log.skyDisposed, 1); assert.equal(log.lensDisposed, 1, 'stale lens cube disposed with its sky');
  const lens2 = sky.lensSky();
  assert.ok(lens2 && lens2 !== lens1); assert.equal(log.lensBuilt, 2, 'lens rebuilt from the new sky');
  assert.equal(sky.setLayers([layer('env-a')]), false, 'same cache key: no rebuild');
  assert.equal(sky.lensSky(), lens2);
  assert.equal(sky.setLayers([layer('env-b')]), true);
  assert.equal(sky.setLayers([]), true, 'removing layers rebuilds');
  assert.equal(log.bakes.length, 4);
  assert.deepEqual(sky.state().layerKeys, []);
});

test('layer GPU instances live for one bake only, and a source survives repeated rebuilds', () => {
  const { log, sky, layer } = harness();
  const source = layer('env-a');
  sky.setLayers([source]);
  assert.equal(log.layerBuilds, 0, 'nothing baked before the first apply');
  sky.apply(galactic);
  sky.apply({ mode: 'off', quality: 'enhanced', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative' });
  sky.apply(galactic);
  assert.equal(log.layerBuilds, 2);
  assert.equal(log.layerDisposes, log.layerBuilds);
  assert.deepEqual(sky.state().layerKeys, ['nebula-diagnostic@env-a']);
});

test('Classic and Off ignore layers; returning to Galactic bakes them; dispose releases everything', () => {
  const { log, sky, layer } = harness();
  sky.apply({ mode: 'classic', quality: 'enhanced', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative' });
  assert.equal(sky.setLayers([layer('env-a')]), false, 'Classic is the original field, unaffected');
  assert.deepEqual(sky.state().layerKeys, []);
  sky.apply({ mode: 'off', quality: 'enhanced', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative' });
  assert.equal(sky.lensSky(), null);
  assert.equal(sky.apply(galactic), true);
  assert.match(log.bakes.at(-1)!, /env-a$/);
  sky.lensSky();
  sky.dispose();
  assert.equal(log.lensDisposed, log.lensBuilt);
  assert.equal(log.skyDisposed, log.bakes.length);
});

test('quality and mode changes still behave as in Phase B (no rebuild on identical view)', () => {
  const { log, sky } = harness();
  sky.apply(galactic);
  assert.equal(sky.apply({ ...galactic }), false);
  assert.equal(sky.apply({ mode: 'galactic', quality: 'basic', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative' }), true);
  assert.equal(log.bakes.length, 2);
  assert.equal(sky.state().rebuilds, 2);
});

/** Phase D: harness with a controllable nebula-program prewarm. */
function prewarmHarness(readyAtStart: boolean) {
  const base = harness();
  let release!: (ms: number) => void;
  const prewarmState = { ready: readyAtStart, started: 0, disposed: 0 };
  const done = new Promise<number>(resolve => { release = ms => { prewarmState.ready = true; resolve(ms); }; });
  const prewarm = () => { prewarmState.started++; return { done, ready: () => prewarmState.ready, dispose: () => { prewarmState.disposed++; } }; };
  const asyncRebuilds: number[] = [];
  const context = galacticContextFor({ address: '1', galacticPosition:
    { x: 3886.78125, y: -660.6875, z: 33718.8125, sourceEvent: 'FSDJump', observedAt: 't', journalFile: 'j', conflictDetected: false } });
  const fakeGalactic = (_r: THREE.WebGLRenderer, request: GalacticSkyRequest, layers: readonly SkyBakeLayer[] = []): GalacticSky => {
    const key = skyEnvironmentKey(request, layers.map(l => l.descriptor));
    base.log.bakes.push(key);
    return { group: new THREE.Group(), cube: new THREE.CubeTexture(), stats: { key, positional: true } as GalacticSky['stats'],
      renderLensSky: () => ({ texture: new THREE.CubeTexture(), bytes: 1, encoding: 'display', dispose: () => {} }) as LensSky, dispose: () => {} };
  };
  const sky = createSceneSky({} as THREE.WebGLRenderer, new THREE.Scene(), context, {
    lensWanted: true, onAsyncRebuild: () => { asyncRebuilds.push(base.log.bakes.length); },
    factories: { galactic: fakeGalactic, prewarm }
  });
  const nebula = (cacheKey: string): SkyBakeLayer => ({
    descriptor: { id: 'nebula-volumes', kind: 'nebula-exterior', cacheKey, confidence: 'illustrative' }, composite: true, requiresPrewarm: true,
    build: () => ({ object: new THREE.Group(), dispose: () => {} })
  });
  return { ...base, sky, nebula, release, prewarmState, asyncRebuilds };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('Phase D: nebula layers wait for their background-compiled programs, then rebuild sky and lens once', async () => {
  const h = prewarmHarness(false);
  h.sky.apply(galactic);
  assert.equal(h.sky.setLayers([h.nebula('v1'), h.layer('diag')]), true, 'the non-prewarm layer bakes at once');
  assert.match(h.log.bakes.at(-1)!, /nebula-diagnostic@diag$/);
  assert.doesNotMatch(h.log.bakes.at(-1)!, /nebula-volumes/, 'no blocking compile: volumes left out');
  assert.deepEqual(h.sky.state().deferredLayers, ['nebula-volumes']);
  assert.deepEqual(h.sky.state().layerKeys, ['nebula-diagnostic@diag'], 'layerKeys report the CURRENT bake only');
  assert.equal(h.prewarmState.started, 1);
  const lensBefore = h.sky.lensSky();
  h.release(500); await settle();
  assert.equal(h.asyncRebuilds.length, 1, 'exactly one automatic rebuild');
  assert.match(h.log.bakes.at(-1)!, /nebula-volumes@v1\|nebula-diagnostic@diag$/, 'original layer order kept');
  assert.deepEqual(h.sky.state().deferredLayers, []);
  assert.notEqual(h.sky.lensSky(), lensBefore, 'lens rebuilt from the new sky');
  assert.equal(h.sky.setLayers([h.nebula('v1'), h.layer('diag')]), false, 'ready programs: same keys, no rebuild');
});

test('Phase D: once the programs are warm (cache), layers bake immediately with no extra rebuild', async () => {
  const h = prewarmHarness(true);
  h.sky.setLayers([h.nebula('v1')]);
  assert.equal(h.sky.apply(galactic), true);
  assert.equal(h.log.bakes.length, 1);
  assert.match(h.log.bakes[0], /nebula-volumes@v1$/);
  assert.deepEqual(h.sky.state().deferredLayers, []);
  h.release(5); await settle();
  assert.equal(h.asyncRebuilds.length, 0);
  assert.equal(h.log.bakes.length, 1);
});

test('Phase D: no deferred rebuild after dispose, or after leaving Galactic mode', async () => {
  const h = prewarmHarness(false);
  h.sky.apply(galactic); h.sky.setLayers([h.nebula('v1')]);
  h.sky.apply({ mode: 'off', quality: 'enhanced', nebulaVisibility: 'natural', nebulaPreviews: 'illustrative' });
  const bakes = h.log.bakes.length;
  h.release(500); await settle();
  assert.equal(h.log.bakes.length, bakes, 'Off: nothing baked');
  assert.equal(h.asyncRebuilds.length, 0);
  assert.equal(h.sky.apply(galactic), true, 'back to Galactic: programs ready, volumes included');
  assert.match(h.log.bakes.at(-1)!, /nebula-volumes@v1$/);
  const g = prewarmHarness(false);
  g.sky.apply(galactic); g.sky.setLayers([g.nebula('v2')]);
  g.sky.dispose();
  g.release(500); await settle();
  assert.equal(g.asyncRebuilds.length, 0);
  assert.equal(g.prewarmState.disposed, 1);
});
