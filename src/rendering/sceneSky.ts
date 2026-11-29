import { prewarmNebulaPrograms, type NebulaPrewarm } from './nebulaPrewarm.ts';
import * as THREE from 'three';
import type { GalacticContext } from '../domain/galacticCoordinates.ts';
import { galacticSkyRequest, skyEnvironmentKey, skyInputsCached, type GalacticSkyRequest } from '../domain/galacticSky.ts';
import { backgroundStarPositions, SCENE_STAR_COLOR, SCENE_STAR_OPACITY, SCENE_STAR_SIZE_PX } from './backgroundStars.ts';
import { createLensSky, lensSkyProgramsReady, prepareLensSkyPrograms, type LensSky } from './blackHoleLens.ts';
import {
  createGalacticSky, galacticSkyProgramsReady, prepareGalacticSkyPrograms,
  type GalacticSky, type GalacticSkyProgramNeeds, type GalacticSkyStats, type SkyBakeLayer
} from './galacticSky.ts';
import { prepareSkyInputs } from './skyInputs.ts';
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
   * Package B-R (BRA-B-001): get everything a rebuild for `view` needs ready
   * WITHOUT blocking the main thread: the CPU inputs (star population and
   * diffuse floor, computed in a Web Worker) and the GPU programs of the cube
   * bake, the layer copy pass and the lens cube (compiled asynchronously on
   * this renderer). `layers` previews a pending `setLayers`. Resolves (never
   * rejects) when done or when `cancelled()` holds. Nothing visible changes:
   * the current sky stays on screen until `apply`/`setLayers` commits.
   */
  prepare(view: SkyView, cancelled: () => boolean, layers?: readonly SkyBakeLayer[]): Promise<void>;
  /** True when committing `view` (with `layers`) would do no CPU sky work and link no unprepared bake program. */
  ready(view: SkyView, layers?: readonly SkyBakeLayer[]): boolean;
  /**
   * Prepare, then commit `view` in the SAME task as the final readiness check
   * (repeating if layers or the view changed meanwhile). Resolves true when a
   * rebuild was committed (refresh lens users and re-prepare the scene's
   * materials), false when nothing changed or `cancelled()` held first.
   */
  commitWhenReady(view: () => SkyView, cancelled: () => boolean): Promise<boolean>;
  /** Apply a background view; returns true if anything was rebuilt. A rebuild
   * bakes synchronously on the shared renderer and disposes the lens cube, so
   * callers must refresh lens users (`lensSky()`) when it returns true.
   * Call it after `prepare` (or use `commitWhenReady`) to avoid first-use links. */
  apply(view: SkyView): boolean;
  /**
   * Replace the Phase C bake layers. With `applyNow` (default) returns true if
   * the Galactic background was rebuilt (its key includes every layer's cache
   * key); the caller must then refresh lens users, because the lens cube was
   * invalidated with it. With `applyNow = false` the layers are only stored
   * (the next `apply`/`commitWhenReady` bakes them) and the result says
   * whether that would rebuild.
   */
  setLayers(layers: readonly SkyBakeLayer[], applyNow?: boolean): boolean;
  /** Lens source for the current mode (null in Off mode). Built lazily. */
  lensSky(): LensSky | null;
  state(): SceneSkyState;
  /**
   * Package B-R: the scene was replaced. Stop every asynchronous sky action
   * (pending prepares/commits, the nebula prewarm start, async rebuilds and
   * their `onAsyncRebuild` reports) at once; GPU objects stay until `dispose`,
   * which the viewer's compilation-aware retirement calls later.
   */
  retire(): void;
  dispose(): void;
}

/**
 * Package B-R: how the controller learns that a commit would do no main-thread
 * CPU sky work and link no unprepared program (and how to get there). The
 * GPU implementation uses the sky-input worker and the renderer's prepared
 * bake kit; unit tests with fake factories use ALWAYS_READY.
 */
export interface SkyReadiness {
  inputsReady(request: GalacticSkyRequest): boolean;
  prepareInputs(request: GalacticSkyRequest, cancelled: () => boolean): Promise<void>;
  programsReady(renderer: THREE.WebGLRenderer, needs: GalacticSkyProgramNeeds, legacyLens: boolean): boolean;
  preparePrograms(renderer: THREE.WebGLRenderer, needs: GalacticSkyProgramNeeds, legacyLens: boolean, cancelled: () => boolean): Promise<void>;
}
const ALWAYS_READY: SkyReadiness = {
  inputsReady: () => true, prepareInputs: () => Promise.resolve(),
  programsReady: () => true, preparePrograms: () => Promise.resolve()
};
const GPU_READINESS: SkyReadiness = {
  inputsReady: skyInputsCached,
  prepareInputs: prepareSkyInputs,
  programsReady: (renderer, needs, legacyLens) => galacticSkyProgramsReady(renderer, needs)
    && (!legacyLens || lensSkyProgramsReady(renderer, { nebula: false })),
  preparePrograms: (renderer, needs, legacyLens, cancelled) => Promise.all([
    prepareGalacticSkyPrograms(renderer, needs, cancelled),
    legacyLens ? prepareLensSkyPrograms(renderer, { nebula: false }, cancelled) : Promise.resolve()
  ]).then(() => undefined)
};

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
     * Package B-R: non-blocking "the GPU process has caught up with this
     * renderer's texture uploads" (uploadBudget.ts `uploadsDrained`). A
     * prepared commit waits for it (bounded), so the bake's first-use
     * synchronous queries never queue behind an upload batch.
     */
    gpuReady?: () => boolean;
    /**
     * Test seam: replaces the GPU factories (unit tests run without WebGL).
     * With a fake `galactic` and no `prewarm`, no prewarm runs and layers are never deferred.
     * With a fake `galactic` and no `readiness`, preparation is a no-op (always ready).
     */
    factories?: {
      galactic?: typeof createGalacticSky; legacyLens?: typeof createLensSky; prewarm?: typeof prewarmNebulaPrograms;
      readiness?: SkyReadiness;
    };
  }
): SceneSky {
  const makeGalactic = options.factories?.galactic ?? createGalacticSky;
  const makeLegacyLens = options.factories?.legacyLens ?? createLensSky;
  const makePrewarm = options.factories?.prewarm ?? (options.factories?.galactic ? null : prewarmNebulaPrograms);
  const readiness: SkyReadiness = options.factories?.readiness ?? (options.factories?.galactic ? ALWAYS_READY : GPU_READINESS);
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
  let disposed = false, retired = false, waitingForPrograms = false;
  /** Disposed, or retired (replaced scene): no further asynchronous work. */
  const inactive = () => disposed || retired;
  const startPrewarm = () => {
    if (prewarmTimer) { clearTimeout(prewarmTimer); prewarmTimer = null; }
    if (inactive()) return prewarm;
    if (!prewarm && makePrewarm) prewarm = makePrewarm(renderer);
    return prewarm;
  };
  /** Layers a bake may include NOW (pure: `requiresPrewarm` layers only once their programs are ready). */
  const bakeableLayers = (list: readonly SkyBakeLayer[]): readonly SkyBakeLayer[] => {
    if (!makePrewarm || !list.some(layer => layer.requiresPrewarm)) return list;
    if (prewarm?.ready()) return list;
    return list.filter(layer => !layer.requiresPrewarm);
  };
  /**
   * Layers for a Galactic bake now: `requiresPrewarm` layers only once their
   * programs are ready; otherwise start the prewarm, wait (once) and rebuild
   * through `commitWhenReady` when they are (Package B-R: that rebuild is
   * prepared too, never a first-use link).
   */
  const bakeLayers = (list: readonly SkyBakeLayer[] = layers): readonly SkyBakeLayer[] => {
    if (!makePrewarm || !list.some(layer => layer.requiresPrewarm)) return list;
    const warm = startPrewarm();
    if (!warm || warm.ready()) return list;
    if (!waitingForPrograms) {
      waitingForPrograms = true;
      void warm.done.then(() => {
        waitingForPrograms = false;
        if (inactive() || !current || current.mode !== 'galactic') return;
        void commitWhenReady(() => current!, () => inactive() || !current || current.mode !== 'galactic').then(rebuilt => {
          if (rebuilt && !inactive()) options.onAsyncRebuild?.();
        });
      });
    }
    return list.filter(layer => !layer.requiresPrewarm);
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
  /** GPU programs and CPU inputs a commit of `view` (with `baked` layers) uses. */
  const needsFor = (view: SkyView, baked: readonly SkyBakeLayer[]) => {
    if (view.mode !== 'galactic') {
      return { request: null, programs: { quality: null, layers: false, lens: false } as GalacticSkyProgramNeeds,
        legacyLens: view.mode === 'classic' && options.lensWanted };
    }
    const wanted = request(view);
    return { request: wanted, legacyLens: false, programs: {
      quality: wanted.positional && wanted.observer ? view.quality : null, layers: baked.length > 0, lens: options.lensWanted
    } as GalacticSkyProgramNeeds };
  };
  /** Would committing `view` change nothing? (The same test as the early return in `apply`.) */
  const unchanged = (view: SkyView, list: readonly SkyBakeLayer[]) => !!current && current.mode === view.mode
    && (view.mode !== 'galactic' || keyFor(view, bakeableLayers(list)) === galacticKey);
  const readyFor = (view: SkyView, list: readonly SkyBakeLayer[] = layers): boolean => {
    if (inactive() || unchanged(view, list)) return true;
    const needs = needsFor(view, bakeableLayers(list));
    return (!needs.request || readiness.inputsReady(needs.request))
      && readiness.programsReady(renderer, needs.programs, needs.legacyLens);
  };
  const prepare = (view: SkyView, cancelled: () => boolean, list: readonly SkyBakeLayer[] = layers): Promise<void> => {
    if (inactive() || unchanged(view, list)) return Promise.resolve();
    // Starts the nebula prewarm when a pending layer needs it (as a bake would).
    const needs = needsFor(view, view.mode === 'galactic' ? bakeLayers(list) : list);
    const stop = () => inactive() || cancelled();
    return Promise.all([
      needs.request ? readiness.prepareInputs(needs.request, stop) : Promise.resolve(),
      readiness.preparePrograms(renderer, needs.programs, needs.legacyLens, stop)
    ]).then(() => undefined, () => undefined);
  };
  const gpuReady = options.gpuReady ?? (() => true);
  const commitWhenReady = async (view: () => SkyView, cancelled: () => boolean): Promise<boolean> => {
    // A few rounds absorb a layer or view change that lands while preparing;
    // up to ~0.5 s of frame-length waits let pending uploads drain first.
    for (let round = 0, gpuWaits = 0; round < 6;) {
      if (inactive() || cancelled()) return false;
      const wanted = view();
      if (!readyFor(wanted)) { round++; await prepare(wanted, cancelled); continue; }
      if (!unchanged(wanted, layers) && !gpuReady() && gpuWaits++ < 30) { await new Promise(r => setTimeout(r, 16)); continue; }
      return apply(wanted); // same task as the readiness checks
    }
    // Persistent churn: commit anyway (at worst the previous synchronous behaviour).
    return inactive() || cancelled() ? false : apply(view());
  };

  const apply = (view: SkyView): boolean => {
    if (inactive()) return false; // a replaced scene bakes nothing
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
      // Package B-R: build the replacement BEFORE disposing the old sky, so
      // the shared display programs stay referenced (never deleted and
      // re-linked by a same-scene quality or layer change). Two cubes exist
      // only for the duration of this call.
      const next = makeGalactic(renderer, request(view), baked);
      disposeGalactic();
      galactic = next;
      galacticKey = wantedKey;
      bakedLayers = baked;
      target.add(next.group);
      if (makePrewarm && next.stats.positional && !prewarm && !prewarmTimer && !inactive()) {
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
    prepare,
    ready: readyFor,
    commitWhenReady,
    setLayers(next, applyNow = true) {
      layers = [...next];
      if (!current) return false; // Not yet applied: the first apply() bakes with these layers.
      if (applyNow) return apply(current);
      return !unchanged(current, layers);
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
    retire() {
      retired = true;
      if (prewarmTimer) { clearTimeout(prewarmTimer); prewarmTimer = null; }
    },
    dispose() {
      disposed = true;
      if (prewarmTimer) clearTimeout(prewarmTimer);
      prewarm?.dispose();
      disposeLens(); disposeGalactic(); disposeClassic();
    }
  };
}
