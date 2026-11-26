import { prewarmNebulaPrograms, type NebulaPrewarm } from './nebulaPrewarm.ts';
import * as THREE from 'three';
import type { GalacticContext } from '../domain/galacticCoordinates.ts';
import { diffuseFloor, galacticSkyRequest, skyEnvironmentKey, skyStars, type GalacticSkyRequest } from '../domain/galacticSky.ts';
import { backgroundStarPositions, SCENE_STAR_COLOR, SCENE_STAR_OPACITY, SCENE_STAR_SIZE_PX } from './backgroundStars.ts';
import { createLensSky, type LensSky } from './blackHoleLens.ts';
import { createGalacticSky, type GalacticSky, type GalacticSkyStats, type SkyBakeLayer } from './galacticSky.ts';
import type { SkyView } from './skyView.ts';

/** Lens cube face size: unchanged from the pre-Phase-B starfield lens. */
export const LENS_SKY_SIZE = 1024;

export interface SceneSkyState {
  readonly mode: SkyView['mode'];
  readonly quality: SkyView['quality'];
  readonly galactic: GalacticSkyStats | null;
  readonly lensBytes: number;
  readonly lensMs: number;
  readonly rebuilds: number;
  /** `id@cacheKey` of the layers in the CURRENT bake (Galactic mode only). */
  readonly layerKeys: readonly string[];
  /** Times the lens cube was (re)built from the current background. */
  readonly lensBuilds: number;
  /**
   * Phase D: ids of `requiresPrewarm` layers left out of the current bake
   * because their programs were still compiling (first-ever compile in this
   * session); they are added by an automatic rebuild when ready.
   */
  readonly deferredLayers: readonly string[];
}

export interface SceneSky {
  /** Reparent the same sky resources for another camera projection. */
  setScene(next: THREE.Scene): void;
  /**
   * Package E performance correction: compute (and cache) the CPU-only parts
   * of a Galactic sky for `view` (star population, diffuse floor; ~50 ms at
   * an unseen position) WITHOUT touching the GPU or the scene, so the caller
   * can run it in a separate task before `apply` bakes. Results are the
   * same cached values `apply` would compute itself.
   */
  warm(view: SkyView): void;
  /** Apply a background view; returns true if anything was rebuilt. A rebuild
   * bakes synchronously on the shared renderer and disposes the lens cube, so
   * callers must refresh lens users (`lensSky()`) when it returns true. */
  apply(view: SkyView): boolean;
  /**
   * Replace the Phase C bake layers. Returns true if the Galactic background
   * was rebuilt (its key includes every layer's cache key); the caller must
   * then refresh lens users, because the lens cube was invalidated with it.
   */
  setLayers(layers: readonly SkyBakeLayer[]): boolean;
  /** Lens source for the current mode (null in Off mode). Built lazily. */
  lensSky(): LensSky | null;
  state(): SceneSkyState;
  dispose(): void;
}

/**
 * Owns the orrery background for ONE scene/renderer: the Galactic sky,
 * the Classic legacy points, or nothing (Off), plus the matching lens cube.
 * Rebuilds only when the mode, quality, galactic location key or a Phase C
 * layer cache key changes, never per frame, warp, seek or scale-mode change.
 * Layers apply to the Galactic bake only (Classic stays the original field).
 * The lens cube is always rendered from the CURRENT Galactic sky, so any
 * rebuild disposes it and the next `lensSky()` recreates it to match.
 *
 * Phase D: layers marked `requiresPrewarm` are baked only once the
 * background-compiled nebula programs are ready (see nebulaPrewarm.ts).
 * Until then the sky bakes without them and rebuilds itself when the
 * programs finish, calling `onAsyncRebuild` so the caller refreshes lens
 * users and redraws. In practice this happens only on a first-ever compile;
 * once the programs are cached every bake includes the layers immediately.
 */
export function createSceneSky(
  renderer: THREE.WebGLRenderer, scene: THREE.Scene, context: GalacticContext | null,
  options: {
    lensWanted: boolean; layers?: readonly SkyBakeLayer[];
    /** Called after a rebuild that happened outside `apply`/`setLayers` (deferred layers became ready). */
    onAsyncRebuild?: () => void;
    /**
     * Test seam: replaces the GPU factories (unit tests run without WebGL).
     * With a fake `galactic` and no `prewarm`, no prewarm runs and layers are never deferred.
     */
    factories?: { galactic?: typeof createGalacticSky; legacyLens?: typeof createLensSky; prewarm?: typeof prewarmNebulaPrograms };
  }
): SceneSky {
  const makeGalactic = options.factories?.galactic ?? createGalacticSky;
  const makeLegacyLens = options.factories?.legacyLens ?? createLensSky;
  const makePrewarm = options.factories?.prewarm ?? (options.factories?.galactic ? null : prewarmNebulaPrograms);
  let current: SkyView | null = null;
  let layers: readonly SkyBakeLayer[] = [...(options.layers ?? [])];
  let galactic: GalacticSky | null = null;
  let galacticKey = '';
  let classic: THREE.Points | null = null;
  let lens: LensSky | null = null;
  let lensMs = 0, rebuilds = 0, lensBuilds = 0;
  // C3: background compile of the nebula bake programs (after the first positional Galactic sky,
  // or at once when a nebula layer needs them; Phase D).
  let prewarm: NebulaPrewarm | null = null, prewarmTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false, waitingForPrograms = false;
  const startPrewarm = () => {
    if (prewarmTimer) { clearTimeout(prewarmTimer); prewarmTimer = null; }
    if (!prewarm && makePrewarm) prewarm = makePrewarm(renderer);
    return prewarm;
  };
  /**
   * Layers for a Galactic bake now: `requiresPrewarm` layers only once their
   * programs are ready; otherwise wait (once) and rebuild when they are.
   */
  const bakeLayers = (): readonly SkyBakeLayer[] => {
    if (!makePrewarm || !layers.some(layer => layer.requiresPrewarm)) return layers;
    const warm = startPrewarm();
    if (!warm || warm.ready()) return layers;
    if (!waitingForPrograms) {
      waitingForPrograms = true;
      void warm.done.then(() => {
        waitingForPrograms = false;
        if (disposed || !current || current.mode !== 'galactic') return;
        if (apply(current)) options.onAsyncRebuild?.();
      });
    }
    return layers.filter(layer => !layer.requiresPrewarm);
  };
  let bakedLayers: readonly SkyBakeLayer[] = [], deferred: readonly string[] = [];

  const disposeLens = () => { lens?.dispose(); lens = null; lensMs = 0; };
  let target = scene;
  const disposeGalactic = () => {
    if (!galactic) return;
    galactic.group.removeFromParent(); galactic.dispose(); galactic = null; galacticKey = '';
  };
  const disposeClassic = () => {
    if (!classic) return;
    classic.removeFromParent(); classic.geometry.dispose(); (classic.material as THREE.Material).dispose(); classic = null;
  };
  const request = (view: SkyView): GalacticSkyRequest => galacticSkyRequest(context, view.quality);
  const keyFor = (view: SkyView, baked: readonly SkyBakeLayer[]) => view.mode === 'galactic'
    ? skyEnvironmentKey(request(view), baked.map(layer => layer.descriptor)) : '';

  const apply = (view: SkyView): boolean => {
    const baked = view.mode === 'galactic' ? bakeLayers() : layers;
    const wantedKey = keyFor(view, baked);
    const pending = view.mode === 'galactic' ? layers.filter(layer => !baked.includes(layer)).map(layer => layer.descriptor.id) : [];
    if (current && current.mode === view.mode && (view.mode !== 'galactic' || wantedKey === galacticKey)) {
      current = view;
      deferred = pending;
      return false;
    }
    rebuilds++;
    disposeLens();
    if (view.mode !== 'galactic') disposeGalactic();
    if (view.mode !== 'classic') disposeClassic();
    if (view.mode === 'galactic') {
      disposeGalactic();
      galactic = makeGalactic(renderer, request(view), baked);
      galacticKey = wantedKey;
      bakedLayers = baked;
      target.add(galactic.group);
      if (makePrewarm && galactic.stats.positional && !prewarm && !prewarmTimer) {
        prewarmTimer = setTimeout(() => { prewarmTimer = null; startPrewarm(); }, 0);
      }
    } else if (view.mode === 'classic' && !classic) {
      // The original fixed field, positions and material unchanged.
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(backgroundStarPositions(), 3));
      classic = new THREE.Points(geometry, new THREE.PointsMaterial({
        color: SCENE_STAR_COLOR, size: SCENE_STAR_SIZE_PX, sizeAttenuation: false,
        transparent: true, opacity: SCENE_STAR_OPACITY, depthWrite: false
      }));
      // Before the lens pass (-1) when a black hole is present, as before.
      if (options.lensWanted) classic.renderOrder = -2;
      target.add(classic);
    }
    current = view;
    deferred = pending;
    return true;
  };

  return {
    setScene(next: THREE.Scene) {
      if (target === next) return;
      target = next;
      if (galactic) target.add(galactic.group);
      if (classic) target.add(classic);
    },
    apply,
    warm(view) {
      if (disposed || view.mode !== 'galactic') return;
      const wanted = request(view);
      skyStars(wanted);
      if (wanted.observer) diffuseFloor(wanted.observer);
    },
    setLayers(next) {
      layers = [...next];
      // Not yet applied: the first apply() bakes with these layers.
      return current ? apply(current) : false;
    },
    lensSky() {
      if (!options.lensWanted || !current || current.mode === 'off') return null;
      if (lens) return lens;
      const started = performance.now();
      lens = current.mode === 'galactic' && galactic
        ? galactic.renderLensSky(LENS_SKY_SIZE)
        : makeLegacyLens(renderer, backgroundStarPositions(), null, LENS_SKY_SIZE);
      lensMs = performance.now() - started;
      lensBuilds++;
      return lens;
    },
    state() {
      return { mode: current?.mode ?? 'off', quality: current?.quality ?? 'enhanced',
        galactic: galactic?.stats ?? null, lensBytes: lens?.bytes ?? 0, lensMs, rebuilds, lensBuilds,
        layerKeys: galactic ? bakedLayers.map(layer => `${layer.descriptor.id}@${layer.descriptor.cacheKey}`) : [],
        deferredLayers: galactic ? deferred : [] };
    },
    dispose() {
      disposed = true;
      if (prewarmTimer) clearTimeout(prewarmTimer);
      prewarm?.dispose();
      disposeLens(); disposeGalactic(); disposeClassic();
    }
  };
}
