import { useEffect, useRef, useState } from 'react';
import { useBrownDwarfView } from './brownDwarfView.ts';
import { useYoungStarEnvironment } from './youngStarView.ts';
import { useEvolvedStarEnvironment } from './evolvedStarView.ts';
import { useCompactStarEffects } from './compactStarView.ts';
import { useTerrestrialLibrary } from './terrestrialView.ts';
import { useRenderFeatures } from './renderFeatureView.ts';
import { renderPlan } from '../domain/renderFeatures.ts';
import { atmospherePhysicalRadius } from '../domain/atmosphereOptics.ts';
import { applyTerrestrialComposition, createTerrestrialShells, createTerrestrialTextures, needsTerrestrialBake } from './terrestrialMaterial.ts';
import { createBlackHoleLens, createLensSky, prepareLensSkyPrograms, releaseLensSkyKit } from './blackHoleLens.ts';
import type { BlackHoleLens, LensSky } from './blackHoleLens.ts';
import { LEGACY_SCENE_BACKGROUND, previewStarField } from './backgroundStars.ts';
import { LENS_SHADER_CONSTANTS } from '../domain/blackHoleLens.ts';
import type { EnvironmentFit } from '../domain/youngStarEnvironment.ts';
import * as THREE from 'three';
import { releaseWebGLRenderer, resetSceneDiagnostics } from './webglLifecycle.ts';
import { BAKE_PRIORITY, BAKE_RANK } from './bakeScheduler.ts';
import type { BakePolicy } from './bakeScheduler.ts';
import { createRetirement, prepareSceneAsync } from './scenePreparation.ts';
import type { Retirement } from './scenePreparation.ts';
import { loadDecodedTexture, noteAuthoredUploadDraw, registerAuthoredResidencyProbe, uploadTexturesWithinBudget } from './uploadBudget.ts';
import { observeRenderVisibility } from './renderVisibility.ts';
import { createRenderDiagnostics } from './renderDiagnostics.ts';
import { observeDecodedBaseRenderer } from './terrestrialTextureCache.ts';
import { classifyAppearance } from '../domain/appearance.ts';
import { ringModel } from '../domain/planetaryRings.ts';
import { createRingSystem, ringShadowAtmosphere, starRingLights } from './ringMaterial.ts';
import { spinAt } from '../domain/spin.ts';
import { advanceSimulationClock } from '../domain/clock.ts';
import { numberField } from '../domain/types.ts';
import type { BodyNode } from '../domain/types.ts';
import { bindGasMap, configureGasMaterial, gasEmissionColor, gasReliefOf, createGasTexture } from './gasMaterial.ts';
import { gasLimbOptics } from '../domain/gasLimbHaze.ts';
import { registerGasGpuView, releaseLiveGasRenderer } from './gasGpuLive.ts';
import { configureStellarMaterial, createStellarTexture, createStellarEffects } from './stellarMaterial.ts';
import { computeSystemIllumination } from '../domain/stellarRadiometry.ts';
import { LIGHTING_DISPLAY, displayLightSet, meanLightDirection, systemLightingExposure, withEclipses } from './lightingDisplay.ts';
import { eclipseBodies, eclipseBodiesFor, eclipseEvents } from '../domain/eclipses.ts';
import { lightingGeometryAt } from '../domain/illuminationGeometry.ts';
import { useAtmosphericDetail } from './atmosphericDetailView.ts';
import { currentStellarDisplay, useStellarDetail } from './stellarDetailView.ts';
import { usePlanetDisplayMode } from './planetDisplayView.ts';
import { planetaryDisplay } from './planetVisibility.ts';
import { ultracoolLighting, ultracoolSummary } from './ultracoolLighting.ts';
import type { UltracoolFamily } from '../domain/ultracoolIllumination.ts';
import type { DisplayLightSet } from './lightingDisplay.ts';
import { configurePhysicalLighting } from './physicalLightMaterial.ts';
import { configureAtmosphericLighting, createAtmosphereShell } from './atmosphereMaterial.ts';
import { createAtmosphereRingCompositor } from './atmosphereRingCompositing.ts';
import { inspectorFromScene, sceneSpinFrame } from './bodySpin.ts';
import type { BodyTree } from '../domain/types.ts';
import { surfaceRecipe } from './materials.ts';
import { isPreviewFocusClick } from '../domain/bodySelection.ts';
import type { SurfaceViewMode } from './materials.ts';
import { useBodyModelNotes, type BodyModelNote, type BodyModelNoteId } from './bodyModelNotes.ts';

type Props = {
  body: BodyNode;
  lightingTree?: BodyTree;
  /** Allow the labelled illustrative lighting estimate in Exploration
   * (false under Recorded Data Only). Default true; Physical never uses it. */
  estimatedLighting?: boolean;
  reviewAngle?: number;
  /** DEV review only: force the terrestrial library off/on (legacy before/after). */
  terrestrialLibraryOverride?: boolean;
  /** DEV review only: false disables the Priority 5 atmosphere (in-build A/B cost and look). */
  reviewAtmosphere?: boolean;
  reviewOcclusion?: boolean;
  reviewCloseup?: boolean;
  /** DEV review only: camera elevation (degrees) above a young star's equator. */
  reviewElevation?: number;
  /** DEV review only: add one synthetic background star exactly behind the hole. */
  reviewLensSource?: boolean;
  /** DEV review only (M3 P6): camera elevation above the RING plane
   * (positive = the sunlit face, negative = the unlit face) and azimuth from
   * the projected mean light direction, in degrees. */
  reviewRingView?: { elevationDeg: number; phaseDeg: number };
  /** DEV review only (M3 P6): false draws no rings and no ring shadows. */
  reviewRings?: boolean;
  /** How the orrery currently fits this star's illustrative environment. */
  orreryEnvironmentFit?: EnvironmentFit;
  /** The inspector panel is collapsed. Drawing pauses (the
   * persistent renderer, scene and caches are kept) and resumes on restore. */
  suspended?: boolean;
  systemAddress: string;
  surfaceMode: SurfaceViewMode;
  simTime: number;
  warp: number;
  onFocusBody: () => void;
  /** Accessible label for the focus control (a barycentre frames its group). */
  focusLabel?: string;
  /** DEV review pages only: show the former one-line notes above the model. */
  inlineModelNotes?: boolean;
};

/** Former note classes, kept as stable QA hooks on the chips / review lines. */
const LEGACY_NOTE_CLASS: Record<BodyModelNoteId, string> = {
  lighting: 'physical-light-notice', display: 'planet-visibility-notice', quality: 'low-quality-notice', terrain: 'terrestrial-model-notice',
  atmosphere: 'atmosphere-model-notice', rings: 'ring-model-notice', stellar: 'stellar-model-notice',
  'brown-dwarf': 'brown-dwarf-model-notice', 'companion-light': 'companion-light-notice', 'gas-subtype': 'gas-subtype-notice',
  'gas-model': 'gas-model-notice', 'gas-decks': 'gas-decks-notice', ggg: 'ggg-evidence-notice'
};
const dataAttributes = (n: BodyModelNote) =>
  Object.fromEntries(Object.entries(n.data ?? {}).map(([key, value]) => ['data-' + key, value]));

/** Camera swing past the mean light direction (radians); viewpoint only. */
const INSPECTOR_PHASE_OFFSET = 50 * Math.PI / 180;
/** Missing sources remain unlit, identical to the orrery. No studio/solar
 * fallback: the inspector's designation identifies a physically dark body. */
const UNLIT_INSPECTION: DisplayLightSet = {
  status: 'unknown', basis: 'none', estimatedSourceIds: [], floor: LIGHTING_DISPLAY.floorIrradiance, key: 0, gain: 0, observerGain: 1,
  lights: [],
  merged: { sources: 0, visibleFraction: 0, directionalError: 0 }
};

// M5 Package B: starlight/exposure notes moved to bodyModelNotes.ts (re-exported).
export { observerExposureStops, planetLightingNotice } from './bodyModelNotes.ts';

/** Release a preview's persistent context: retired resources first, then
 * the explicit context slot (disposing Three resources alone can strand
 * contexts across many previews). */
function releasePreviewSurface(surface: { renderer: THREE.WebGLRenderer; retirement: Retirement }) {
  const { renderer } = surface;
  renderer.domElement.remove();
  // Package B-R (BR-F01): pending retirements exactly once, then the retained
  // lens-cube programs and the context slot (bounded wait for linking programs
  // with a live context; at once after context loss).
  surface.retirement.teardown(() => {
    releaseLensSkyKit(renderer);
    void releaseLiveGasRenderer(renderer).finally(() => releaseWebGLRenderer(renderer));
  });
}

/**
 * Independent low-resolution preview; reads the SAME UTC clock as the orrery,
 * never advances the application's clock or changes any orbital geometry.
 * The spin's meridian phase and the tilt-axis azimuth are illustrative.
 */
export function BodyPreview3D({ body, lightingTree, estimatedLighting = true, reviewAngle, terrestrialLibraryOverride, reviewAtmosphere = true, reviewOcclusion = false, reviewCloseup = false, reviewElevation, reviewLensSource = false, reviewRingView, reviewRings = true, orreryEnvironmentFit, suspended = false, systemAddress, surfaceMode, simTime, warp, onFocusBody, focusLabel, inlineModelNotes = false }: Props) {
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  const brownEnhanced = useBrownDwarfView();
  const planetDisplayMode = usePlanetDisplayMode();
  const atmosphericDetail = useAtmosphericDetail();
  const planetDisplayRef = useRef(planetDisplayMode);
  const estimatedLightingRef = useRef(estimatedLighting);
  const installedLibrary = useTerrestrialLibrary();
  const terrestrialLibrary = terrestrialLibraryOverride ?? installedLibrary;
  const youngEnvironment = useYoungStarEnvironment();
  const evolvedEnvironment = useEvolvedStarEnvironment();
  const compactEffects = useCompactStarEffects();
  // v0.5.6: the same render features as the orrery (rebuild on change).
  const { craters: featureCraters, atmospheres: featureAtmospheres, stellarPlasma: featurePlasma,
    lensing: featureLensing, stellarTransients: featureTransients } = useRenderFeatures();
  const host = useRef<HTMLButtonElement>(null);
  // A press that travels (a drag over the preview) must not fly the orrery camera.
  const pressRef = useRef<{ x: number; y: number } | null>(null);
  const diagnostics = useRef<HTMLOutputElement>(null);
  const timeline = useRef({ utcMs: simTime, sampledAtMs: 0, warp });
  const updateRef = useRef<(() => void) | null>(null);
  const [webglGeneration, setWebglGeneration] = useState(0);
  // Package E performance correction: one persistent renderer/canvas per
  // preview (not one WebGL context per selected body). Programs survive body
  // changes; the previous body's resources are retired until the new body's
  // programs are compiled (prepareSceneAsync), with its last frame left on screen.
  const surfaceRef = useRef<{ renderer: THREE.WebGLRenderer; generation: number; retirement: Retirement } | null>(null);

  useEffect(() => {
    planetDisplayRef.current = planetDisplayMode;
    estimatedLightingRef.current = estimatedLighting;
    updateRef.current?.();
  }, [planetDisplayMode, estimatedLighting]);
  useEffect(() => { updateRef.current?.(); }, [atmosphericDetail]);
  // Per-frame display inputs; repaint without rebuilding.
  const stellarDetail = useStellarDetail();
  useEffect(() => { updateRef.current?.(); }, [stellarDetail, featureTransients]);
  // Repaint once when the inspector is restored (nothing was drawn meanwhile).
  useEffect(() => { if (!suspended) updateRef.current?.(); }, [suspended]);

  useEffect(() => {
    timeline.current = { utcMs: simTime, sampledAtMs: performance.now(), warp };
    updateRef.current?.();
  }, [simTime, warp]);

  useEffect(() => {
    const hostElement = host.current;
    if (!hostElement || (body.kind !== 'Star' && body.kind !== 'Planet')) return;
    let renderer: THREE.WebGLRenderer;
    const held = surfaceRef.current;
    if (held && held.generation === webglGeneration && !held.renderer.getContext().isContextLost()) {
      renderer = held.renderer;
    } else {
      if (held) releasePreviewSurface(held);
      surfaceRef.current = null;
      try {
        renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
      } catch {
        hostElement.textContent = '3D body preview unavailable (WebGL is disabled).';
        return;
      }
      surfaceRef.current = { renderer, generation: webglGeneration, retirement: createRetirement(renderer) };
      observeDecodedBaseRenderer('preview', renderer.getContext() as WebGL2RenderingContext);
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, reviewAngle === undefined ? 1.5 : 2));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.3;
    renderer.domElement.className = 'body-preview-canvas';
    resetSceneDiagnostics(renderer.domElement);
    if (renderer.domElement.parentElement !== hostElement) hostElement.appendChild(renderer.domElement);
    const profiler = import.meta.env.DEV ? createRenderDiagnostics(renderer) : null;

    const appearance = classifyAppearance(body);
    // v0.5.6: Low (`minimal`) is the lightweight SVG path; see renderFeatures.ts.
    const plan = renderPlan(surfaceMode, { craters: featureCraters, atmospheres: featureAtmospheres,
      stellarPlasma: featurePlasma, lensing: featureLensing, belts: true, nebulae: true, stellarTransients: true });
    const atmosphereOn = reviewAtmosphere && plan.atmospheres;
    const surface = surfaceRecipe(body, appearance, systemAddress, surfaceMode, brownEnhanced, youngEnvironment, evolvedEnvironment, compactEffects, terrestrialLibrary,
      { craters: plan.craters, clouds: plan.clouds && atmosphereOn, tree: lightingTree });
    const planet = body.kind === 'Planet';
    // Planets share the orrery's physical lighting display contract.
    if (planet) renderer.toneMappingExposure = LIGHTING_DISPLAY.toneMappingExposure;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 60);
    if (!planet) {
      // Stellar photospheres replace their lit output entirely; these legacy
      // studio lights are kept only so the approved stellar shader path is
      // unchanged. Planets receive NO studio key/fill (physical light only).
      scene.add(new THREE.AmbientLight(0x9fb7d2, 0.55));
      const keyLight = new THREE.DirectionalLight(0xffead0, 2.7);
      keyLight.position.set(-3, 3, 6);
      scene.add(keyLight);
      const fillLight = new THREE.DirectionalLight(0x668dbd, 0.4);
      fillLight.position.set(3, -2, -3);
      scene.add(fillLight);
    }

    const axis = new THREE.Group();
    scene.add(axis);
    // Fourth pass B1: the inspector's body fills its view: the densest shared level (128 x 64).
    const geometry = new THREE.SphereGeometry(1, 128, reviewAngle === undefined ? 64 : 96);
    const material = new THREE.MeshStandardMaterial({
      color: surface.low?.tint ?? appearance.color,
      roughness: surface.roughness, metalness: surface.metalness,
      normalScale: new THREE.Vector2(0.7, 0.7),
      emissive: body.kind === 'Star' ? surface.low?.tint ?? appearance.color : 0x000000,
      emissiveIntensity: body.kind === 'Star' ? 0.22 : 0
    });
    // M3 Priority 5: the same recorded atmospheric optics as the orrery.
    const optics = planet && !surface.gas && atmosphereOn ? surface.atmosphere?.optics ?? null : null;
    // M3 Priority 6: the same ring model, profile and shading as the orrery,
    // drawn to PHYSICAL scale around the unit-radius body (no truncation).
    // A body without a recorded Radius cannot place its rings here.
    const sourceRadius = numberField(body.scan, 'Radius');
    const rings = reviewRings ? ringModel(body.scan, body.kind, systemAddress, body.id) : null;
    const hostFacts = surface.atmosphere?.facts;
    const ringView = sourceRadius !== null && sourceRadius > 0
      ? createRingSystem(rings, metres => metres / sourceRadius, ringShadowAtmosphere(optics,
        hostFacts?.scaleHeightM && hostFacts.radiusM ? hostFacts.scaleHeightM / hostFacts.radiusM : null)) : null;
    // Low: the ring is drawn but casts no shadow on its host (no extra program variant).
    const ringShadow = planet && plan.ringShadows ? ringView?.shadow ?? null : null;
    const writeSurfaceLight = !planet ? null : surface.gas ? configureGasMaterial(material, ringShadow, atmosphereOn ? surface.gas.optics : null, gasEmissionColor(surface.gas), gasReliefOf(surface.gas))
      : optics ? configureAtmosphericLighting(material, optics, 'surface', 1, ringShadow, surface.aerosol) : configurePhysicalLighting(material, ringShadow);
    // M3 Priority 4: same recipe, bake (shared cache) and shells as the orrery.
    const terrestrial = needsTerrestrialBake(surface.terrestrial) ? surface.terrestrial : null;
    // Package B-R (BRA-B-002): the inspected body is the selected body, so its
    // bakes rank first (a duplicate of the orrery's request is promoted); a
    // replaced inspector body's queued bakes drop to background at cleanup.
    const bakeDemotion = new AbortController();
    const bakePolicy: BakePolicy = { priority: BAKE_PRIORITY.inspector, rank: BAKE_RANK.selected, demote: bakeDemotion.signal };
    const terrain = terrestrial ? createTerrestrialTextures(terrestrial, renderer.capabilities.getMaxAnisotropy(), bakePolicy) : null;
    const shells = createTerrestrialShells(surface.cloudDeck, optics, ringShadow, surface.aerosol,
      renderer.capabilities.getMaxAnisotropy(), () => { dirty = true; }, bakePolicy);
    // Gas giants get the same limb shell, fed by their own column.
    const skyOptics = optics ?? (planet && surface.gas && atmosphereOn ? gasLimbOptics(surface.gas) : null);
    const sky = skyOptics ? createAtmosphereShell(skyOptics, optics ? surface.aerosol : null) : null;
    const updatePhysicalLight = !writeSurfaceLight ? null : shells || sky || ringView
      ? (set: DisplayLightSet | null, rotation: THREE.Quaternion | null = null) => {
        writeSurfaceLight(set, rotation); shells?.updateLights(set, rotation); sky?.updateLights(set, rotation); ringView?.updateLights(set, rotation);
      }
      : writeSurfaceLight;
    // Physical (orrery) frame -> inspector frame; spin and tilt cancel.
    const inspectorRotation = inspectorFromScene(sceneSpinFrame(body.scan));
    const exposureOf = (estimates: boolean) => lightingTree ? systemLightingExposure(lightingTree, estimates) : null;
    const updateStellar = surface.stellar ? configureStellarMaterial(material, surface.stellar) : null;
    const model = new THREE.Mesh(geometry, material);
    axis.add(model);
    if (shells) model.add(shells.group);
    if (sky) model.add(sky.mesh);
    const stellarEffects = surface.stellar && (plan.stellarPlasma || surface.stellar.environment)
      ? createStellarEffects(surface.stellar, { plasma: plan.stellarPlasma, activity: updateStellar?.activity ?? null }) : null;
    if (stellarEffects) scene.add(stellarEffects.group);
    // Black-hole studio preview: an ORIGINAL synthetic starfield (not the
    // observed sky) lensed by the same shader and deflection law as the orrery.
    const lensModel = plan.lensing ? surface.stellar?.lens ?? null : null;
    const previewField = lensModel ? previewStarField(reviewLensSource) : null;
    // Package B-R (BRA-B-001): the studio lens cube is rendered only after its
    // two programs compiled asynchronously (below), never during this
    // construction task; the first paint waits for it as for every program.
    let lensSky: LensSky | null = null;
    let lens: BlackHoleLens | null = null;
    const buildLens = () => {
      if (!previewField || lens) return;
      lensSky = createLensSky(renderer, previewField.positions, previewField.weights, 768, { nebula: true });
      lens = createBlackHoleLens(lensSky, { fullscreen: true, reversedDepth: false, background: LEGACY_SCENE_BACKGROUND });
      scene.add(lens.mesh);
    };
    const lensOrigin = new THREE.Vector3();
    renderer.domElement.dataset.renderWork = JSON.stringify({ source: plan.source, low: surface.low?.id ?? null,
      stellarMap: !!surface.stellar, gasMap: !!surface.gas, terrestrialBake: !!terrestrial, craters: !!terrestrial?.craters,
      cloudShell: !!shells, atmosphereShell: !!sky, stellarEffects: !!stellarEffects, lens: !!previewField });
    const bandGeometries: THREE.BufferGeometry[] = [];
    const bandMaterials: THREE.Material[] = [];
    if (import.meta.env.DEV && reviewOcclusion && surface.stellar) {
      const testGeometry = new THREE.SphereGeometry(0.60, 48, 32);
      const testMaterial = new THREE.MeshBasicMaterial({ color: 0x162e39, toneMapped: false });
      const occluder = new THREE.Mesh(testGeometry, testMaterial);
      occluder.position.set(0.45, 0, 1.7);
      if (surface.stellar.family === 'N') { occluder.position.set(2, 1, 45); occluder.scale.setScalar(6); }
      if (surface.stellar.blackHole) { occluder.position.set(2.2, 0.8, 9); occluder.scale.setScalar(1.5); }
      scene.add(occluder); bandGeometries.push(testGeometry); bandMaterials.push(testMaterial);
    }
    // Rings lie in the equatorial frame (local +Z of the ring group -> the
    // spin axis), exactly as the orrery's sceneRingQuaternion.
    const ringOuter = ringView ? ringView.outerDisplayRadius() : 0;
    if (ringView) {
      ringView.group.rotation.x = -Math.PI / 2;
      axis.add(ringView.group);
    }
    const atmosphereRingCompositor = ringView && sky ? createAtmosphereRingCompositor([ringView], [sky],
      shells ? new Map([[sky, shells.mesh]]) : undefined) : null;
    const maxRadius = Math.max(1, ringOuter);
    // M5 Package E (ORR-089): shaded extent in body radii for eclipse culling
    // (same rule as the orrery: surface, cloud deck, atmosphere top, rings).
    const atmosphereBound = skyOptics ? atmospherePhysicalRadius(skyOptics, Math.max(1 + skyOptics.topAltitude, shells?.radius ?? 1)) : 1;
    const eclipseBound = Math.max(ringOuter, optics ? 1 : shells?.radius ?? 1);
    // An elevated view shows ringless bodies as before; ringed bodies are
    // framed from the same elevation so their complete rings fit (below).
    const cameraDistance = Math.max(2.9, maxRadius * 2.5);
    /** Distance at which a sphere of `radius` fits the narrower field. */
    const fitDistance = (radius: number) => radius / Math.sin(Math.atan(Math.tan(21 * Math.PI / 180) * Math.min(1, camera.aspect)));
    /** A preview taller than it is wide (the resizable
     * preview in a narrow inspector) pulls the default viewpoint back so the
     * body still fits the narrower horizontal field. Exactly 1 for aspect >= 1,
     * so every previously approved framing is unchanged. Viewpoint only. */
    const narrowScale = () => Math.sin(21 * Math.PI / 180) / Math.sin(Math.atan(Math.tan(21 * Math.PI / 180) * Math.min(1, camera.aspect)));
    camera.position.set(0, 1.05, cameraDistance);
    camera.lookAt(0, 0, 0);
    const texturePath = surface.texturePath;
    let texture: THREE.Texture | null = null;
    let normalTexture: THREE.Texture | null = null;
    let roughnessTexture: THREE.Texture | null = null;
    let terrainApplied = false;
    let dirty = true;
    // A shader variant changed after preparation (a map arrived): compile it
    // asynchronously before the next paint instead of inside a frame.
    let needsPrepare = false;
    const renderVisibility = observeRenderVisibility(() => { dirty = true; });
    let disposed = false;
    const gasGpuView = registerGasGpuView(renderer);
    let gasFirstDraw = false;
    if (surface.stellar) {
      texture = createStellarTexture(surface.stellar, () => { dirty = true; }, renderer.capabilities.getMaxAnisotropy(), bakePolicy);
      material.map = texture;
    } else if (surface.gas) {
      texture = createGasTexture(surface.gas, () => { dirty = true; }, renderer.capabilities.getMaxAnisotropy(), bakePolicy, undefined, gasGpuView);
      bindGasMap(texture, material);
    } else if (terrain && terrestrial?.mode === 'compose') {
      material.map = terrain.map; material.normalMap = terrain.normalMap; material.roughnessMap = terrain.roughnessMap;
      applyTerrestrialComposition(material, surface.terrestrial, surface.roughness);
      terrain.onSettled(() => { if (!disposed) dirty = true; });
    } else if (texturePath) {
      // Package B-R: decoded off the main thread before it is marked for upload.
      texture = loadDecodedTexture(texturePath, () => {
        if (texture) texture.userData.authoredState = 'ready';
        dirty = true;
        if (disposed || terrainApplied) return;
        material.map = texture;
        // Keep stellar subtype tint while illuminating a neutral original
        // photosphere; terrestrial textures are authored in sRGB colors.
        // Low: every lightweight SVG keeps its class tint.
        if (surface.low) material.color.setHex(surface.low.tint);
        else if (body.kind === 'Star') material.color.setHex(appearance.color);
        else applyTerrestrialComposition(material, surface.terrestrial, surface.roughness);
        material.needsUpdate = true;
        needsPrepare = true;
        dirty = true;
      }, () => { if (texture) texture.userData.authoredState = 'failed'; dirty = true; });
      texture.userData.authoredState ??= 'loading';
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    }
    // Preserve scan-derived bump and microsurface data in their linear space.
    const loadDataTexture = (path: string, apply: (map: THREE.Texture) => void) => {
      const map = loadDecodedTexture(path, () => {
        if (disposed) return;
        apply(map);
        material.needsUpdate = true;
        needsPrepare = true;
        dirty = true;
      }, () => { if (!disposed) dirty = true; });
      map.colorSpace = THREE.NoColorSpace;
      map.wrapS = THREE.RepeatWrapping;
      map.wrapT = THREE.ClampToEdgeWrapping;
      map.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
      return map;
    };
    if (surface.normalTexturePath && terrestrial?.mode !== 'compose') {
      normalTexture = loadDataTexture(surface.normalTexturePath, map => {
        if (!terrainApplied) material.normalMap = map;
      });
    }
    if (surface.roughnessTexturePath && terrestrial?.mode !== 'compose') {
      roughnessTexture = loadDataTexture(surface.roughnessTexturePath, map => {
        if (!terrainApplied) material.roughnessMap = map;
      });
    }
    if (terrain && terrestrial?.mode === 'overlay') {
      // Approved composite first; its recorded-condition overlay replaces it
      // once baked (a failed bake keeps the composite).
      terrain.onSettled(state => {
        if (disposed || state !== 'ready') return;
        terrainApplied = true;
        material.map = terrain.map; material.normalMap = terrain.normalMap; material.roughnessMap = terrain.roughnessMap;
        applyTerrestrialComposition(material, surface.terrestrial, surface.roughness);
        material.needsUpdate = true;
        needsPrepare = true;
        dirty = true;
      });
    }

    const stopResidencyProbe = registerAuthoredResidencyProbe('preview', renderer, scene, () => [texture, normalTexture, roughnessTexture], () => {
      const held = surfaceRef.current;
      return held?.renderer === renderer ? held.retirement.pending() : null;
    });
    let raf = 0;
    let latestRender = 0;
    let submittedFrames = 0;
    // Set once this body's programs are compiled (see prepareSceneAsync below).
    let ready = false;
    const paint = (now: number) => {
      if (disposed) return;
      if (ready && needsPrepare) {
        needsPrepare = false;
        ready = false;
        prepareSceneAsync(renderer, scene, camera, () => disposed || renderer.getContext().isContextLost()).then(markReady, markReady);
      }
      // Package E performance correction: like the orrery, new/changed
      // textures upload within a per-frame budget; the paint waits until done.
      const canPaint = ready && !suspendedRef.current && renderVisibility.visible() && uploadTexturesWithinBudget(renderer, scene);
      if (canPaint) {
        const time = timeline.current;
        // App publishes clock samples every ~500 ms; interpolate only over
        // that short gap rather than running a second autonomous clock.
        const elapsed = Math.max(0, Math.min(now - time.sampledAtMs, 750));
        const previewUtcMs = advanceSimulationClock(time.utcMs, elapsed, time.warp).utcMs;
        const pose = spinAt(body.scan, previewUtcMs);
        model.rotation.y = pose.angleRad + (surface.stellar ? (reviewAngle ?? 0) * Math.PI / 180 : 0);
        axis.rotation.z = pose.tiltRad ?? 0;
        // Planets re-light while time runs even without a recorded spin
        // period: their starlight and eclipse shadows move with UTC.
        if ((dirty || (time.warp > 0 && (pose.periodSec !== null || surface.stellar || planet))) &&
            now - latestRender >= 1000 / 24) {
          let lightSet: DisplayLightSet | null = null;
          // The same exact relative frames and (Exploration only,
          // never Recorded Data Only) labelled estimates as the orrery, at
          // the same UTC. `geometry.physical` is the strict absolute solution.
          const estimates = planetDisplayRef.current === 'exploration' && estimatedLightingRef.current;
          const exposure = exposureOf(estimates);
          const geometry = lightingTree ? lightingGeometryAt(lightingTree, previewUtcMs, { estimates }) : null;
          if (ringView && !planet) {
            // Ring around a star: the host's own grazing light plus the others.
            const illumination = lightingTree && exposure && geometry ? computeSystemIllumination(lightingTree, previewUtcMs, body.id, geometry) : null;
            const lit = illumination && exposure && lightingTree ? starRingLights(lightingTree, illumination, ringView.model, exposure) : null;
            ringView.updateLights(lit ? planetaryDisplay(lit.set, planetDisplayRef.current) : null, inspectorRotation, lit?.hostLight ?? null);
          }
          if (updatePhysicalLight) {
            // One physical solve shared by illumination and eclipses (same UTC as the orrery).
            const utc = previewUtcMs;
            const physical = geometry?.physical ?? null;
            const illumination = lightingTree && exposure && geometry ? computeSystemIllumination(lightingTree, utc, body.id, geometry) : null;
            lightSet = illumination && exposure ? displayLightSet(illumination, exposure) : null;
            if (lightSet?.lights.length) {
              const eclipsed = withEclipses(planetaryDisplay(lightSet, planetDisplayRef.current), body.id,
                plan.eclipses && lightingTree && physical && geometry && !(import.meta.env.DEV && renderer.domElement.dataset.eclipseReview === 'off')
                  ? (physical.get(body.id) ? eclipseBodies(lightingTree, physical) : eclipseBodiesFor(lightingTree, geometry, body.id)) : null,
                eclipseBound, atmosphereBound);
              updatePhysicalLight(eclipsed, inspectorRotation);
              if (import.meta.env.DEV) renderer.domElement.dataset.eclipses = JSON.stringify({ utcMs: utc, id: body.id,
                occluders: eclipsed.eclipse?.occluders.map(o => o.id) ?? [], events: eclipseEvents(eclipsed.eclipse ?? null) });
            }
            // No known starlight: retain empty physical sources. Exploration
            // may add its separate neutral material cue, as in the orrery.
            else updatePhysicalLight(planetaryDisplay(UNLIT_INSPECTION, planetDisplayRef.current), null);
            if (import.meta.env.DEV) renderer.domElement.dataset.planetDisplayMode = planetDisplayRef.current;
          }
          // M5 Package D: the SAME companion-starlight calculation as the
          // orrery, rotated into the inspector frame (spin and tilt cancel,
          // exactly as for planets). No studio lamp: unknown light stays dark.
          const ultracool = surface.stellar?.brownDwarf && lightingTree && exposure
            ? ultracoolLighting(lightingTree, previewUtcMs, body.id, surface.stellar.family as UltracoolFamily,
              surface.stellar.facts.temperatureK, exposure, geometry ?? undefined) : null;
          if (surface.stellar?.brownDwarf) {
            updateStellar?.updateLights(ultracool?.set ?? null, inspectorRotation);
            if (import.meta.env.DEV) renderer.domElement.dataset.ultracoolLighting = JSON.stringify(ultracool ? ultracoolSummary(body.id, ultracool) : null);
          }
          if (ultracool?.set.lights.length) lightSet = ultracool.set;
          const towardLight = lightSet ? meanLightDirection(lightSet) : null;
          const lightView = towardLight ? new THREE.Vector3(towardLight.x, towardLight.y, towardLight.z).applyQuaternion(inspectorRotation) : null;
          if (surface.stellar) {
            const halfFov = Math.atan(Math.tan(21 * Math.PI / 180) * Math.min(1, camera.aspect));
            const extent = stellarEffects?.extent ?? 1;
            if (surface.stellar.blackHole) {
              // Place the Einstein radius (if a lens is known) at half the
              // field; otherwise frame the unlensed dark proxy directly.
              camera.position.set(0, 0, lensModel?.lensing
                ? LENS_SHADER_CONSTANTS.WEAK_FIRST / (0.25 * halfFov * halfFov) : 3.2 / Math.sin(halfFov));
            } else if (extent > 1.32 && surface.stellar.family !== 'N') {
              // Illustrative young-star environment: elevated view of the disk.
              const elevation = (reviewElevation ?? 24) * Math.PI / 180, distance = extent * 1.04 / Math.sin(halfFov);
              camera.position.set(0, Math.sin(elevation) * distance, Math.cos(elevation) * distance);
            } else if (ringOuter > 0) {
              // Ringed star: an elevated view that fits the complete rings.
              const elevation = (reviewElevation ?? 22) * Math.PI / 180, distance = Math.max(extent, ringOuter) * 1.06 / Math.sin(halfFov);
              camera.position.set(0, Math.sin(elevation) * distance, Math.cos(elevation) * distance);
            } else if (surface.stellar.brownDwarf && lightView && reviewAngle === undefined) {
              // M5 Package D, viewpoint only (as for planets): swing toward the
              // companion-lit side, 50 deg off the mean light, so the real
              // terminator/phase is visible. Lighting geometry is unchanged.
              const azimuth = Math.atan2(lightView.x, lightView.z) - INSPECTOR_PHASE_OFFSET, distance = 1.26 / Math.sin(halfFov);
              camera.position.set(Math.sin(azimuth) * distance, 0.1 * distance, Math.cos(azimuth) * distance);
            } else camera.position.set(0, 0, (surface.stellar.family === 'N' ? extent * (import.meta.env.DEV && reviewCloseup ? 0.22 : 0.82) : 1.26) / Math.sin(halfFov));
            camera.far = Math.max(60, camera.position.length() + Math.max(extent, ringOuter) * 2);
            camera.updateProjectionMatrix();
            camera.lookAt(0, 0, 0);
            // Fourth pass A2: the glow fades out before the frame edge (95 % of the narrower half-field
            // at the star's distance), never clipped by the preview's border.
            stellarEffects?.limitGlow(0.95 * camera.position.length() * Math.tan(halfFov));
          } else if (import.meta.env.DEV && reviewRingView && ringView) {
            // Ring-plane review framing: n = equatorial normal (tilted +Y),
            // flipped toward the light: +elevation = SUNLIT face, - = unlit.
            const tilt = axis.rotation.z, n = new THREE.Vector3(-Math.sin(tilt), Math.cos(tilt), 0);
            if (lightView && lightView.dot(n) < 0) n.negate();
            const toward = (lightView ?? new THREE.Vector3(0, 0, 1)).clone();
            const e1 = toward.addScaledVector(n, -toward.dot(n));
            if (e1.lengthSq() < 1e-8) e1.set(1, 0, 0).addScaledVector(n, -n.x);
            e1.normalize();
            const e2 = new THREE.Vector3().crossVectors(n, e1);
            const el = reviewRingView.elevationDeg * Math.PI / 180, ph = reviewRingView.phaseDeg * Math.PI / 180;
            const direction = e1.multiplyScalar(Math.cos(el) * Math.cos(ph)).addScaledVector(e2, Math.cos(el) * Math.sin(ph)).addScaledVector(n, Math.sin(el));
            const distance = fitDistance(Math.max(1.1, ringOuter * 1.06));
            camera.position.copy(direction.multiplyScalar(distance));
            camera.up.copy(n);
            camera.far = Math.max(60, distance + maxRadius * 2);
            camera.updateProjectionMatrix();
            camera.lookAt(0, 0, 0);
          } else if (reviewAngle !== undefined && lightingTree) {
            if (lightView) {
              const view = lightView.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), reviewAngle * Math.PI / 180);
              // Fit a complete disk, including at narrow viewport aspect ratios.
              const halfFov = Math.atan(Math.tan(21 * Math.PI / 180) * Math.min(1, camera.aspect));
              camera.position.copy(view.multiplyScalar(Math.max(1.1, ringOuter * 1.06) / Math.sin(halfFov)));
              camera.far = Math.max(60, camera.position.length() + maxRadius * 2);
              camera.updateProjectionMatrix();
              camera.lookAt(0, 0, 0);
            }
          } else if (planet) {
            // Viewpoint only: swing the camera about the inspector's vertical
            // axis toward the lit side (50 degrees off the mean light) so the
            // terminator stays visible. Lighting geometry is unchanged.
            const azimuth = lightView ? Math.atan2(lightView.x, lightView.z) - INSPECTOR_PHASE_OFFSET : 0;
            if (ringView) {
              // Same ~20 degree elevation as ringless bodies, at a distance
              // that fits the complete ring system in the narrower field.
              const elevation = (reviewElevation ?? 20) * Math.PI / 180, distance = fitDistance(Math.max(1.1, ringOuter * 1.06));
              camera.position.set(Math.sin(azimuth) * Math.cos(elevation) * distance, Math.sin(elevation) * distance, Math.cos(azimuth) * Math.cos(elevation) * distance);
              // Viewpoint only: look at the SUNLIT face of the ring plane
              // (mirror the camera across it when it starts on the unlit side).
              const tilt = axis.rotation.z, n = new THREE.Vector3(-Math.sin(tilt), Math.cos(tilt), 0);
              const side = lightView ? lightView.dot(n) : 0;
              if (Math.abs(side) > 0.02 && Math.sign(side) !== Math.sign(camera.position.dot(n))) camera.position.addScaledVector(n, -2 * camera.position.dot(n));
              camera.far = Math.max(60, distance + maxRadius * 2);
              camera.updateProjectionMatrix();
            } else {
              const distance = cameraDistance * narrowScale();
              camera.position.set(Math.sin(azimuth) * distance, 1.05 * narrowScale(), Math.cos(azimuth) * distance);
            }
            camera.lookAt(0, 0, 0);
          }
          const submitStart = performance.now();
          const stellarDisplay = currentStellarDisplay();
          updateStellar?.(previewUtcMs, time.warp, stellarDisplay);
          stellarEffects?.update(previewUtcMs, time.warp, camera, renderer.domElement.height / renderer.getPixelRatio(), (reviewAngle ?? 0) * Math.PI / 180, stellarDisplay, updateStellar?.activity ?? null);
          // M5 Package C QA (DEV): same neutron state hook as the orrery canvas.
          if (import.meta.env.DEV && stellarEffects) { const n = stellarEffects.neutronState(); if (n) renderer.domElement.dataset.neutronEmission = JSON.stringify(n); }
          lens?.update(camera, lensOrigin, 1, renderer.domElement.height / renderer.getPixelRatio(), renderer.toneMappingExposure,
            { skyRotation: (reviewAngle ?? 0) * Math.PI / 180, strength: lensModel?.lensing ? 1 : 0 });
          atmosphereRingCompositor?.update(camera, true);
          if (profiler) profiler.render(scene, camera); else renderer.render(scene, camera);
          gasFirstDraw = true;
          if (import.meta.env.DEV) renderer.domElement.dataset.gasBackend = surface.gas && texture ? JSON.stringify({state:texture.userData.gasState,backend:texture.userData.gasBackend ?? 'pending',preview:!!texture.userData.gasPreview}) : '';
          noteAuthoredUploadDraw(renderer, scene);
          if (import.meta.env.DEV) renderer.domElement.dataset.submittedFrames = String(++submittedFrames);
          if (profiler) {
            renderer.domElement.dataset.cloudBakeMs = String(shells?.bakeMs() ?? 0);
            renderer.domElement.dataset.cloudBakesPending = String(shells?.generating() ? 1 : 0);
          }
          if (diagnostics.current && terrain) {
            diagnostics.current.textContent = terrain.state() === 'ready'
              ? `${(terrain.map.image as { width: number }).width} × ${(terrain.map.image as { height: number }).height} terrestrial bake ${Math.round(terrain.bakeMs())} ms · submit ${(performance.now() - submitStart).toFixed(1)} ms (CPU) · draws ${renderer.info.render.calls} · textures ${renderer.info.memory.textures}`
              : terrain.state() === 'failed' ? 'Terrestrial bake failed — see console' : 'Generating terrestrial surface in background…';
          } else if (diagnostics.current && texture) {
            const state = texture.userData.stellarState ?? texture.userData.gasState;
            const dimensions = (material.map ?? texture).image as { width: number; height: number };
            diagnostics.current.textContent = state === 'ready'
              ? `${dimensions.width} × ${dimensions.height} · trilinear mipmaps · ${texture.anisotropy}× AF · bake ${Math.round(texture.userData.bakeMs)} ms · submit ${(performance.now() - submitStart).toFixed(1)} ms (CPU) · draws ${renderer.info.render.calls} · textures ${renderer.info.memory.textures}`
              : state === 'failed' ? 'Texture generation failed — see console'
              : state !== undefined ? 'Generating 2K surface in background…'
              // Authored (unbaked) map, e.g. an approved composite with no overlay.
              : texture.userData.authoredState === 'ready' ? 'Approved authored texture loaded · no bake required'
              : texture.userData.authoredState === 'failed' ? 'Authored texture failed to load — see console' : 'Loading authored texture…';
          }
          latestRender = now;
          dirty = false;
        }
      }
      gasGpuView.frame(gasFirstDraw && canPaint && !needsPrepare);
      raf = requestAnimationFrame(paint);
    };
    updateRef.current = () => { dirty = true; };
    const resize = () => {
      const width = Math.max(1, hostElement.clientWidth);
      const height = Math.max(1, hostElement.clientHeight);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      // Default (non-review) stars keep their initial viewpoint direction; only
      // its distance follows a narrow aspect (UI-02). Planets do this per frame.
      if (!planet && reviewAngle === undefined && !reviewCloseup) {
        camera.position.set(0, 1.05, cameraDistance).multiplyScalar(narrowScale());
        camera.lookAt(0, 0, 0);
      }
      renderer.setSize(width, height, false);
      dirty = true;
    };
    const observer = new ResizeObserver(resize);
    const onContextLost = (event: Event) => {
      event.preventDefault();
      if (!disposed) setWebglGeneration(value => value + 1);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    observer.observe(hostElement);
    resize();
    timeline.current = { utcMs: simTime, sampledAtMs: performance.now(), warp };
    // Compile this body's programs without blocking (KHR_parallel_shader_compile
    // via prepareSceneAsync) before its first paint; then release the previous body.
    const markReady = () => {
      if (disposed) return;
      ready = true;
      const surface = surfaceRef.current;
      // Package B-R (BR-F01): never delete a program mid-link (scenePreparation.ts).
      if (surface?.renderer === renderer) surface.retirement.releaseRetained();
      dirty = true;
    };
    const cancelled = () => disposed || renderer.getContext().isContextLost();
    // Lens programs compile in parallel with the body's; the lens mesh built
    // afterwards is compiled by the re-preparation before the first paint.
    const lensReady = previewField ? prepareLensSkyPrograms(renderer, { nebula: true }, cancelled).then(() => {
      if (cancelled()) return;
      buildLens();
      needsPrepare = true;
    }) : Promise.resolve();
    Promise.all([prepareSceneAsync(renderer, scene, camera, cancelled), lensReady]).then(() => markReady(), () => markReady());
    // The body's programs are submitted; the gas bake program may follow.
    gasGpuView.allowPreparation();
    raf = requestAnimationFrame(paint);
    return () => {
      disposed = true;
      gasGpuView.stop();
      stopResidencyProbe();
      bakeDemotion.abort(); // this body's queued bakes become background work
      updateRef.current = null;
      cancelAnimationFrame(raf);
      observer.disconnect();
      renderVisibility.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      const retire = () => {
        stellarEffects?.dispose();
        lens?.dispose();
        lensSky?.dispose();
        for (const geo of bandGeometries) geo.dispose();
        for (const mat of bandMaterials) mat.dispose();
        atmosphereRingCompositor?.dispose();
        ringView?.dispose();
        geometry.dispose();
        material.dispose();
        texture?.dispose();
        normalTexture?.dispose();
        roughnessTexture?.dispose();
        shells?.dispose();
        sky?.dispose();
        terrain?.dispose();
      };
      profiler?.dispose();
      const surface = surfaceRef.current;
      if (surface && surface.renderer === renderer) {
        surface.retirement.retire(retire); // at most two kept (BR-F01)
      } else retire();
    };
  }, [body, body.id, body.scan, lightingTree, reviewAngle, reviewOcclusion, reviewCloseup, reviewElevation, reviewLensSource, reviewRingView?.elevationDeg, reviewRingView?.phaseDeg, reviewRings, systemAddress, surfaceMode, brownEnhanced, youngEnvironment, evolvedEnvironment, compactEffects, terrestrialLibrary, reviewAtmosphere, webglGeneration,
    featureCraters, featureAtmospheres, featurePlasma, featureLensing]);
  // After the scene effect: on unmount its cleanup has retired its resources
  // first; then the persistent context is released.
  useEffect(() => () => {
    if (surfaceRef.current) releasePreviewSurface(surfaceRef.current);
    surfaceRef.current = null;
  }, []);

  const pose = spinAt(body.scan, simTime);
  const spherical = body.kind === 'Star' || body.kind === 'Planet';
  const spin = pose.periodSec === null ? 'Spin not recorded'
    : (Math.abs(pose.periodSec) / 3600).toLocaleString('en-US',
        { maximumFractionDigits: 1 }) + 'h' + (pose.periodSec < 0 ? ' retrograde' : '');
  const tilt = pose.tiltRad === null ? 'Tilt not recorded'
    : (pose.tiltRad * 180 / Math.PI).toFixed(1) + '° tilt';
  const concise = spherical ? spin + ' · ' + tilt : 'No separate 3D surface model';
  const note = 'The period and tilt are from the journal when present. ' +
    'Surface longitude and axial azimuth remain illustrative.';
  // M5 Package B (ORR-084): the model/data notes no longer sit above the
  // model. Full text lives in the inspector's MODEL & DATA NOTES group; only
  // short status chips (warnings first) appear in one row under the model.
  const notes = useBodyModelNotes({ body, lightingTree, systemAddress, surfaceMode, simTime, orreryEnvironmentFit,
    rings: reviewRings, terrestrialLibraryOverride, estimatedLighting });
  const lighting = notes.find(n => n.id === 'lighting');
  const chips = [...notes.filter(n => n.warning), ...notes.filter(n => !n.warning)].filter(n => n.chip !== null);
  const illumination = lighting?.illumination ?? null;
  return <div className="body-preview-frame" data-physical-lighting={illumination ? JSON.stringify({
    utcMs: simTime, status: illumination.status, basis: illumination.basis, estimated: illumination.estimated,
    bolometricWm2: illumination.totalBolometricWm2, displayBolometricWm2: illumination.displayBolometricWm2,
    sources: illumination.contributions.map(c => ({ id: c.sourceId, status: c.status, basis: c.basis, bolometricWm2: c.bolometricWm2, distanceM: c.distanceM, direction: c.directionToSource }))
  }) : undefined}>
    {/* DEV review pages keep the former inline lines (their QA drivers read them). */}
    {inlineModelNotes && notes.map(n => <small key={n.id} className={LEGACY_NOTE_CLASS[n.id]} title={n.id === 'stellar' || n.id === 'brown-dwarf' || n.id === 'gas-subtype' ? undefined : n.detail}
      {...dataAttributes(n)}>{n.id === 'stellar' || n.id === 'brown-dwarf' ? n.detail : n.summary}</small>)}
    <button ref={host} type="button"
      className={'body-hero-art body-preview-host body-preview-focus' +
        (spherical ? '' : ' is-empty')}
      onPointerDown={event => { pressRef.current = event.button === 0 ? { x: event.clientX, y: event.clientY } : null; }}
      onClick={event => {
        const press = pressRef.current;
        pressRef.current = null;
        // detail === 0: keyboard (Enter/Space) activation, never a drag.
        if (isPreviewFocusClick(press, { x: event.clientX, y: event.clientY }, event.detail === 0)) onFocusBody();
      }}
      title={focusLabel ?? 'Center camera and follow ' + body.name}
      aria-label={focusLabel ? focusLabel + ' in the orrery' : 'Center camera and follow ' + body.name + ' in the orrery'}>
      {!spherical && <span className="body-preview-empty">{focusLabel ? 'Barycentre · click to frame its bodies' : 'No 3D surface model'}</span>}
    </button>
    <div className="body-preview-meta" title={note}>{concise}</div>
    {!inlineModelNotes && chips.length > 0 && <ul className="body-preview-status" aria-label="Model and data status (details under Model and data notes)">
      {chips.map(n => <li key={n.id} className={'body-status-chip' + (n.warning ? ' warning' : '') + ' ' + LEGACY_NOTE_CLASS[n.id]}
        title={n.detail} {...dataAttributes(n)}>{n.chip}</li>)}
    </ul>}
    {reviewAngle !== undefined && <output ref={diagnostics} style={{ display: 'block', color: '#aab9ce', fontSize: 12 }} />}
  </div>;
}
