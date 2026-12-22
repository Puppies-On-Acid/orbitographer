import { exaggeratedSpacingRadii } from '../domain/exaggeratedSpacing.ts';
import { useEffect, useRef, useState } from 'react';
import { useBrownDwarfView } from './brownDwarfView.ts';
import { useYoungStarEnvironment } from './youngStarView.ts';
import { useEvolvedStarEnvironment } from './evolvedStarView.ts';
import { useCompactStarEffects } from './compactStarView.ts';
import { useStellarInteractions } from './stellarInteractionView.ts';
import { createInteractionOverlay } from './stellarInteractions.ts';
import { createScienceOverlays, type OverlayReport } from './scienceOverlays.ts';
import { useScienceOverlays } from './scienceOverlayView.ts';
import { setOpaqueSpheres } from './stellarGlow.ts';
import { screenSystemInteractions } from '../domain/binaryInteraction.ts';
import { useTerrestrialLibrary } from './terrestrialView.ts';
import { useRenderFeatures } from './renderFeatureView.ts';
import { currentStellarDisplay, useStellarDetail } from './stellarDetailView.ts';
import { renderPlan } from '../domain/renderFeatures.ts';
import { CRATER_MODEL_VERSION } from '../domain/craters.ts';
import { atmospherePhysicalRadius } from '../domain/atmosphereOptics.ts';
import { clearCloudCache, cloudCacheUsage, observeDecodedBaseRenderer, trimTerrestrialCache } from './terrestrialTextureCache.ts';
import { canLookUpMaterials, setTerrestrialPersistenceSuspended, terrainResearch } from './terrestrialPersistence.ts';
import { applyTerrestrialComposition, createTerrestrialShells, createTerrestrialTextures, needsTerrestrialBake } from './terrestrialMaterial.ts';
import type { TerrestrialShells, TerrestrialTextures } from './terrestrialMaterial.ts';
import { configureAtmosphericLighting, createAtmosphereShell } from './atmosphereMaterial.ts';
import { createAtmosphereRingCompositor } from './atmosphereRingCompositing.ts';
import { createAtmosphereOverlap } from './atmosphereOverlap.ts';
import type { AtmosphereShell } from './atmosphereMaterial.ts';
import type { TerrestrialRecipe } from '../domain/terrestrialRecipe.ts';
import { SCENE_BACKGROUND } from './backgroundStars.ts';
import { createBlackHoleLens, lensZoneSelection } from './blackHoleLens.ts';
import { createWindInteractionOverlay } from './windInteractions.ts';
import type { BlackHoleLens, LensBodyInput, LensSky } from './blackHoleLens.ts';
import { createSceneSky } from './sceneSky.ts';
import { BAKE_PRIORITY, BAKE_RANK } from './bakeScheduler.ts';
import type { BakePolicy } from './bakeScheduler.ts';
import { releaseGalacticSkyKit } from './galacticSky.ts';
import { releaseLensSkyKit } from './blackHoleLens.ts';
import { nextRenderDue } from './renderPacing.ts';
import type { SkyBakeLayer } from './galacticSky.ts';
import { useSkyView, type SkyView } from './skyView.ts';
import type { GalacticContext } from '../domain/galacticCoordinates.ts';
import { ENVIRONMENT_MIN_PIXELS, fitEnvironmentInDisplay } from '../domain/youngStarEnvironment.ts';
import { attachedRoomFraction, environmentOrbitLimits, environmentRoom, type EnvironmentOrbitLimits } from '../domain/environmentRoom.ts';
import type { EnvironmentFit } from '../domain/youngStarEnvironment.ts';
import * as THREE from 'three';
import { createRenderDiagnostics } from './renderDiagnostics.ts';
import { releaseWebGLRenderer, resetSceneDiagnostics } from './webglLifecycle.ts';
import { clearIdleAuthoredTextures, createAuthoredEvictionProbe, loadDecodedTexture, noteAuthoredUploadDraw, registerAuthoredResidencyProbe, retainIdleAuthoredTexture, takeIdleAuthoredTexture, uploadsDrained, uploadTexturesWithinBudget } from './uploadBudget.ts';
import { compileSubmissionsDrained, createRetirement, prepareSceneAsync } from './scenePreparation.ts';
import type { Retirement } from './scenePreparation.ts';
import { observeRenderVisibility } from './renderVisibility.ts';
import { installOrbitGestures } from './orbitGestures.ts';
import { createOrientationGizmo } from './orientationGizmo.ts';
import { classifyAppearance } from '../domain/appearance.ts';
import { bindGasMap, configureGasMaterial, gasEmissionColor, gasReliefOf, createGasTexture, gasTextureKey } from './gasMaterial.ts';
import { gasLimbOptics } from '../domain/gasLimbHaze.ts';
import { registerGasGpuView, releaseLiveGasRenderer } from './gasGpuLive.ts';
import { gasGpuSubmissionPending } from './gasGpuPrototype.ts';
import { configureStellarMaterial, createStellarTexture, createStellarEffects } from './stellarMaterial.ts';
import type { StellarMaterialUpdate } from './stellarMaterial.ts';
import { ultracoolLighting, ultracoolSummary } from './ultracoolLighting.ts';
import type { UltracoolFamily } from '../domain/ultracoolIllumination.ts';
import { stellarTextureKey } from '../domain/stellarAppearance.ts';
import { computeSystemIllumination } from '../domain/stellarRadiometry.ts';
import { lightingGeometryAt } from '../domain/illuminationGeometry.ts';
import { LIGHTING_DISPLAY, displayLightSet, orientDisplayLightSet, systemLightingExposure, withEclipses } from './lightingDisplay.ts';
import { eclipseBodies, eclipseBodiesFor, eclipseEvents } from '../domain/eclipses.ts';
import { systemOrientation } from '../domain/systemOrientation.ts';
import {
  CAMERA_BACK, CAMERA_UP, DEFAULT_CAMERA_OFFSET, defaultCameraOrientation,
  dragCamera, dragRadians, interpolateRestrictedCamera, restrictCamera, transportCamera, type CameraRotationMode
} from '../domain/orbitNavigation.ts';
import { useAtmosphericDetail } from './atmosphericDetailView.ts';
import { usePlanetDisplayMode } from './planetDisplayView.ts';
import { planetaryDisplay } from './planetVisibility.ts';
import type { DisplayLightSet } from './lightingDisplay.ts';
import { configurePhysicalLighting } from './physicalLightMaterial.ts';
import { sceneSpinFrame, setSceneSpin, sceneRingQuaternion } from './bodySpin.ts';
import { createRingSystem, ringShadowAtmosphere, starRingLights } from './ringMaterial.ts';
import type { RingSystemView } from './ringMaterial.ts';
import { ringModel } from '../domain/planetaryRings.ts';
import type { RingModel } from '../domain/planetaryRings.ts';
import { surfaceRecipe } from './materials.ts';
import type { SurfaceViewMode } from './materials.ts';
import { isMoonBody } from '../domain/bodyKnowledge.ts';
import { beltNameForCluster, isAsteroidBeltCluster } from '../domain/orbitingBands.ts';
import { beltClearance, beltDisplayMapping, beltSpriteRadius } from '../domain/asteroidBeltPlaceholder.ts';
import { applySystemParticleBudget, beltParticles, beltSystemModel } from '../domain/asteroidBelts.ts';
import type { ResolvedBelt } from '../domain/asteroidBelts.ts';
import { createBeltView } from './asteroidBeltView.ts';
import type { BeltView } from './asteroidBeltView.ts';
import { beltLightInputs } from './asteroidBeltShading.ts';
import { beltPlaneForHost } from '../domain/beltOrientation.ts';
import { offsetAtE } from '../domain/kepler.ts';
import { buildSystemDisplayScaleContext, mapParentOffset, type SystemDisplayScaleContext } from '../domain/visualScaleV2.ts';
import { advanceSimulationClock } from '../domain/clock.ts';
import { isSupportedSimulationTime } from '../domain/eliteTime.ts';
import {
  LAYOUT_EASE_MS, blendHierarchyPositions, blendPathVertices,
  cameraFlightDuration, cameraFlightPose,
  motionEase, fitProjectedOverview, scaleContextChanged, type OverviewPoint,
  scanOverviewFlightDuration
} from '../domain/layoutMotion.ts';
import { orbitPathSegments } from '../domain/orbitPrecision.ts';
import {
  bodyRadiusInScene, displayOffset, metresPerLinearUnit, ringDisplayMapping,
  type BodySizeMode, type DistanceMode
} from '../domain/displayScale.ts';
import { followAfterInspect, inspectCancelsFlight, SceneCommandQueue } from '../domain/bodySelection.ts';
import { barycentreMemberBodies, groupCameraDistance, groupFrame } from '../domain/groupFraming.ts';
import { bodyDesignation } from '../domain/barycentreName.ts';
import type { CameraIntent } from '../domain/bodySelection.ts';
import { isManualPanDrag, isSceneBodyPick, labelActivation, nearestTinyBodyPick, panSpeedForCloseView } from '../domain/cameraInteraction.ts';
import { layoutSceneLabels } from '../domain/sceneLabels.ts';
import { sphereOccludesBody } from '../domain/sceneOcclusion.ts';
import { adaptiveRadiusFactor, adaptiveCameraLimit, spaciousRadiusFactor, spaciousClearanceFactors, adaptiveScaleCalibration, DEFAULT_ADAPTIVE_STRENGTH, MAX_ADAPTIVE_BODIES, type SpaciousExtent } from '../domain/adaptiveBodyScale.ts';
import { focalLengthPx, projectedRadiusPx, SPHERE_LEVELS, sphereLevelFor } from '../domain/projectedBodySize.ts';
import { chooseSceneDepthMode } from './depthPolicy.ts';
import type { SceneLabelBounds, SceneLabelCandidate } from '../domain/sceneLabels.ts';
import { numberField } from '../domain/types.ts';
import type { BodyNode, BodyTree, OrbitalGeometry, Vector3 } from '../domain/types.ts';

import { buildSystemMap, systemMapLabel, systemMapName, systemMapMark, systemMapSourceNote, type SystemMapPose, type WorkspaceView } from '../domain/systemMap.ts';
import { createSystemMapView, mapPortraitAxis, mapPortraitLighting } from './systemMapView.ts';
import { displayPositionsAt, type SchematicLayout } from '../domain/schematicOrbits.ts';

/** Opacity gain for orbit paths crossed by a LOG/EXAG illustrative disk. */
const ORBIT_CROSSING_LINE_GAIN = 1.75;

const NO_SKY_LAYERS: readonly SkyBakeLayer[] = Object.freeze([]);

type SceneProps = {
  workspaceView?: WorkspaceView;
  schematicLayout?: SchematicLayout;
  /** Allow the labelled illustrative lighting estimate in Exploration
   * (false under Recorded Data Only). Default true; Physical never uses it. */
  estimatedLighting?: boolean;
  tree: BodyTree;
  selectedId: number | null;
  warp: number;
  distanceMode: DistanceMode;
  bodySizeMode: BodySizeMode;
  adaptiveBodyScaling?: boolean;
  adaptiveStrength?: number;
  showOrbitLines: boolean;
  showBodyLabels: boolean;
  surfaceMode: SurfaceViewMode;
  precisionPair: { bodyAId: number; bodyBId: number } | null;
  focusToken: number;
  /** How a selection/focusToken change moves the camera (default 'focus'):
   * 'inspect' selects without moving the camera and releases a follow of a
   * different body in place. See src/domain/bodySelection.ts. */
  cameraIntent?: CameraIntent;
  resetTimeToken: number;
  /** M5 Package E (ORR-086): each increment flies the camera to the
   * whole-system overview (camera only: selection, clock and warp unchanged). */
  fitSystemToken?: number;
  onCameraInteraction?: () => void;
  cameraRotation?: CameraRotationMode;
  resetOrientationToken?: number;
  seekRequest: { utcMs: number; revision: number } | null;
  onSelect: (id: number) => void;
  /** A barycentre focus framed `framed` of its `total` member bodies. */
  onGroupFrame?: (barycentreId: number, result: { framed: number; total: number }) => void;
  onTime: (utcMs: number) => void;
  onTimeLimit?: () => void;
  /** Orrery room for each enabled young-star environment (inspector notice). */
  onEnvironmentFit?: (fits: Record<number, EnvironmentFit>) => void;
  /** What the science overlays drew (on change only). */
  /** Journal-only tree for the science overlays (community-only bodies are drawn, never analysed). */
  analysisTree?: BodyTree;
  onOverlayReport?: (report: OverlayReport) => void;
  /**
   * M3 P9 Phase B: validated Galactic location of the selected system (from
   * journal StarPos only). Null/unknown selects the non-positional sky.
   */
  galacticContext?: GalacticContext | null;
  /**
   * M3 P9 Phase C: layers composited into the Galactic sky bake (and thus the
   * lens cube). A change of any layer cache key rebuilds both; same keys never
   * rebuild. Must belong to the CURRENT system.
   */
  skyLayers?: readonly SkyBakeLayer[];
  /** SystemAddress the `skyLayers` belong to; they are never applied to another system's scene. */
  skyLayersFor?: string;
  /** DEV review only: false disables the Priority 5 atmosphere (in-build A/B cost and look). */
  reviewAtmosphere?: boolean;
  /** DEV review only: false draws no rings and no ring shadows (in-build A/B GPU cost). */
  reviewRings?: boolean;
  /** DEV review only: false draws no asteroid belts (in-build A/B GPU cost). */
  reviewBelts?: boolean;
  /** DEV review only: frame these bodies from a fixed elevation/azimuth
   * (degrees, scene XY = reference orbital plane). Applied when `token` changes. */
  reviewView?: { elevationDeg: number; azimuthDeg: number; fitIds: number[]; margin?: number; token: number;
    /** M3 P6 A/B: frame from body radii only (as builds before rings were framed). */
    bodyOnly?: boolean };
};
type SceneObject = {
  group: THREE.Group;
  body: THREE.Mesh;
  sourceRadiusMetres: number | null;
  /** Unadapted display radius; navigation and fitting must not feed back from NLIPS. */
  baselineRadius: number;
  isMoon: boolean;
  siblingMoons: number;
  /** M3 Priority 6: this host's ring system (at most one view per host). */
  rings: RingSystemView[];
  /** M3 Priority 8: this host's asteroid belts (one point draw each). */
  belts: BeltView[];
  glow?: THREE.Sprite;
  /** Display body radius multiplier: black-hole shadow / journal radius. */
  radiusFactor: number;
  symbolic?: boolean;
  /** An approximate-geometry construction marker (a
   * barycentre or inferred node placed by the schematic), not a body. It is
   * shown with the orbit lines and hidden with them. */
  geometryMarker?: boolean;
};
type OrbitLine = { line: THREE.LineLoop; parentId: number | null };

/** Source-only projection snapshots can be nested if two scans arrive mid-ease. */
type DisplayProjection = {
  tree: BodyTree;
  mode: DistanceMode;
  schematic?: SchematicLayout;
  scale: SystemDisplayScaleContext;
  metresPerUnit: number;
  from?: DisplayProjection;
  blend?: number;
};
type CameraFlight = {
  // Null means a camera flight to the system-wide overview, not a body.
  bodyId: number | null;
  elapsedMs: number;
  durationMs: number;
  fromPosition: THREE.Vector3;
  fromTarget: THREE.Vector3;
  direction: THREE.Vector3;
  standoff: number;
  /** A barycentre group flight eases towards the CURRENT
   * centre of these member bodies (bodyId is null). */
  group?: number[];
  overviewTarget?: THREE.Vector3;
  overviewOrientation?: THREE.Quaternion;
  fromOrientation?: THREE.Quaternion;
};
type OrientationMotion = {
  from: THREE.Quaternion;
  to: THREE.Quaternion;
  elapsedMs: number;
  reason: 'reset' | 'restriction';
  uprightPath: boolean;
};
type SceneContinuity = {
  address: string;
  mapPose?: SystemMapPose;
  /** The map was still in its managed whole-system fit (never panned or zoomed). */
  mapFitted?: boolean;
  mode: DistanceMode;
  projection: DisplayProjection;
  cameraPosition: THREE.Vector3;
  cameraTarget: THREE.Vector3;
  near: number;
  far: number;
  minDistance: number;
  maxDistance: number;
  trackedId: number | null;
  /** The barycentre group the camera follows (members' centre). */
  trackedGroup?: { id: number; members: number[] } | null;
  cameraFlight: CameraFlight | null;
  cameraQuaternion: THREE.Quaternion;
  cameraRotation: CameraRotationMode;
  orientationMotion: OrientationMotion | null;
  overviewManaged?: boolean;
  overviewFitAspect?: number;
};
type OrbitMorph = { from: Float32Array; to: Float32Array };

/** Evaluate the same UTC through a previously visible, possibly interrupted blend. */
function projectedPositions(projection: DisplayProjection, utcMs: number): Map<number, Vector3 | null> {
  const result = displayPositionsAt(projection.tree, utcMs, projection.mode,
    projection.metresPerUnit, projection.scale, projection.schematic);
  if (!projection.from) return result;
  const old = projectedPositions(projection.from, utcMs);
  return blendHierarchyPositions(projection.tree, old, result, projection.blend ?? 1);
}

/** Orbit-line samples are local to their parent, just like the Kepler body offsets. */
function projectedOrbitVertices(
  projection: DisplayProjection, id: number, steps: number
): Float32Array | null {
  const node = projection.tree.nodes.get(id);
  if (!node) return null;
  const path = orbitPath(node, projection.schematic);
  if (!path.geometry) return null;
  const geometry = makeOrbitGeometry(path.geometry, projection.mode,
    projection.metresPerUnit, steps, path.parentId, projection.scale);
  const current = new Float32Array(geometry.getAttribute('position').array as Float32Array);
  geometry.dispose();
  if (!projection.from) return current;
  const old = projectedOrbitVertices(projection.from, id, steps);
  if (old && old.length === current.length) {
    blendPathVertices(old, current, projection.blend ?? 1, current);
  }
  return current;
}

/** Compact DEV diagnostic: physical values per source plus the display gain. */
function lightingSummary(illumination: ReturnType<typeof computeSystemIllumination>, set: DisplayLightSet) {
  return {
    id: illumination.targetId, status: illumination.status, basis: illumination.basis, estimated: illumination.estimated,
    bolometricWm2: illumination.totalBolometricWm2, displayBolometricWm2: illumination.displayBolometricWm2,
    visibleY: illumination.totalVisibleXyzWm2[1], key: set.key, gain: set.gain, observerGain: set.observerGain,
    visibility: set.visibility?.strength ?? 0, merged: set.merged.sources,
    sources: illumination.contributions.map(c => ({ id: c.sourceId, status: c.status, basis: c.basis, bolometricWm2: c.bolometricWm2,
      distanceM: c.distanceM, direction: c.directionToSource }))
  };
}

function addVec(target: THREE.Vector3, point: Vector3): void {
  target.set(point.x, point.y, point.z);
}

/** Shorten long journal names without losing the body's actual identity. */
function sceneBodyName(full: string, system: string): string {
  const prefix = system.replace(/ · DEMO$/, '') + ' ';
  return full.startsWith(prefix) ? full.slice(prefix.length) : full;
}
function glowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d');
  if (context) {
    const gradient = context.createRadialGradient(64, 64, 2, 64, 64, 64);
    gradient.addColorStop(0, 'rgba(255,255,255,0.7)');
    gradient.addColorStop(0.2, 'rgba(255,255,255,0.35)');
    gradient.addColorStop(0.52, 'rgba(255,255,255,0.09)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 128, 128);
  }
  return new THREE.CanvasTexture(canvas);
}

/**
 * Orbit paths and body positions must use the same projection; otherwise
 * a drawn orbit will diverge from the moving planet in linear mode.
 */
function makeOrbitGeometry(
  orbit: OrbitalGeometry, mode: DistanceMode, linearMetresPerUnit: number,
  steps: number, parentId: number | null, scaleContext: SystemDisplayScaleContext
): THREE.BufferGeometry {
  const points: THREE.Vector3[] = [];
  for (let i = 0; i < steps; i++) {
    const physical = offsetAtE(orbit, i / steps * 2 * Math.PI);
    const offset = mode === 'logarithmic'
      ? mapParentOffset(parentId, physical, scaleContext)
      : displayOffset(physical, mode, linearMetresPerUnit);
    points.push(new THREE.Vector3(offset.x, offset.y, offset.z));
  }
  return new THREE.BufferGeometry().setFromPoints(points);
}

function orbitPath(node: BodyNode, schematic?: SchematicLayout) {
  const entry = schematic?.entries.get(node.id);
  return entry
    ? { geometry: entry.geometry, parentId: entry.parentId }
    : { geometry: node.orbit.geometry, parentId: node.parentId };
}

function makeOrbit(
  node: BodyNode, mode: DistanceMode, linearMetresPerUnit: number,
  detailed: boolean, scaleContext: SystemDisplayScaleContext, schematic?: SchematicLayout
): THREE.LineLoop | null {
  const { geometry, parentId } = orbitPath(node, schematic);
  const dashed = schematic?.entries.has(node.id) === true;
  if (!geometry) return null;
  const line = new THREE.LineLoop(
    makeOrbitGeometry(geometry, mode, linearMetresPerUnit,
      orbitPathSegments(geometry, numberField(node.scan, 'Radius'), detailed),
      parentId, scaleContext),
    dashed ? new THREE.LineDashedMaterial({
      color: 0xe0ad72, dashSize: 0.48, gapSize: 0.35, transparent: true, opacity: 0.43, depthWrite: false
    }) : new THREE.LineBasicMaterial({
      color: node.kind === 'Star' ? 0x7692c9 : 0x47667b,
      transparent: true, opacity: node.orbit.quality === 'geometryOnly' ? 0.28 : 0.48,
      depthWrite: false
    })
  );
  line.userData.bodyId = node.id;
  return line;
}

function updateDashDistances(line: THREE.LineLoop): void {
  const vertices = line.geometry.getAttribute('position');
  let distances = line.geometry.getAttribute('lineDistance') as THREE.BufferAttribute | undefined;
  if (!distances) {
    distances = new THREE.BufferAttribute(new Float32Array(vertices.count), 1);
    line.geometry.setAttribute('lineDistance', distances);
  }
  let length = 0;
  for (let i = 1; i < vertices.count; i++) {
    length += Math.hypot(vertices.getX(i) - vertices.getX(i - 1),
      vertices.getY(i) - vertices.getY(i - 1), vertices.getZ(i) - vertices.getZ(i - 1));
    distances.setX(i, length);
  }
  distances.needsUpdate = true;
  // Keep even small projected moon orbits visibly dashed in either scale.
  const material = line.material as THREE.LineDashedMaterial;
  material.scale = length > 0 ? Math.max(1, 9 * (material.dashSize + material.gapSize) / length) : 1;
}

/** Package E performance correction: the orrery's persistent WebGL surface. */
interface OrrerySurface {
  renderer: THREE.WebGLRenderer;
  /** webglGeneration it was created for (a context loss replaces it). */
  generation: number;
  /** Package B-R (BR-F01): previous scenes' disposers, kept (at most two) until the
   * current scene is prepared and then released without deleting programs mid-link. */
  retirement: Retirement;
}
function releaseRetired(surface: OrrerySurface | null, renderer: THREE.WebGLRenderer) {
  if (!surface || surface.renderer !== renderer) return;
  surface.retirement.releaseRetained();
}
/**
 * Package B-R: ALIASED_POINT_SIZE_RANGE is a constant of the context, but
 * `getParameter` is a synchronous round trip to the GPU process. Queried on
 * every scene construction, it waited 580-700 ms behind a busy GPU-process
 * main thread (e.g. the inspector's compile submission during the dense
 * route's switch to High; baseline and remediation alike). Ask once per
 * renderer, when its context is created.
 */
const pointSizeLimits = new WeakMap<THREE.WebGLRenderer, number>();
function maxPointSizeOf(renderer: THREE.WebGLRenderer): number {
  let limit = pointSizeLimits.get(renderer);
  if (limit === undefined) {
    const gl = renderer.getContext();
    limit = Math.max(1, (gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array | null)?.[1] ?? 64);
    pointSizeLimits.set(renderer, limit);
  }
  return limit;
}
function releaseOrrerySurface(surface: OrrerySurface) {
  const { renderer } = surface;
  renderer.domElement.remove();
  // Package B-R (BR-F01): every pending retirement runs exactly once, then the
  // renderer-owned sky/lens bake programs and the context slot go (disposing
  // Three resources alone can strand contexts across rebuilds). With a live
  // context this waits (bounded) for programs still linking; after context
  // loss it runs at once.
  surface.retirement.teardown(() => {
    clearIdleAuthoredTextures(renderer, true);
    releaseGalacticSkyKit(renderer);
    releaseLensSkyKit(renderer);
    void releaseLiveGasRenderer(renderer).finally(() => releaseWebGLRenderer(renderer));
  });
}

function buildSceneInSlices(
  build: (onAbandon: (release: () => void) => void) => Generator<void, (() => void) | undefined>,
) {
  let release: (() => void) | undefined;
  const steps = build(rollback => { release = rollback; });
  const step = () => {
    const deadline = performance.now() + 12;
    do {
      const next = steps.next();
      if (next.done) {
        release = next.value;
        return;
      }
    } while (performance.now() < deadline);
    task = window.setTimeout(step, 0);
  };
  // Leave the React commit before constructing models so input and layout
  // work do not share a task with orbit geometry and ring profiles.
  let task = window.setTimeout(step, 0);
  return () => {
    window.clearTimeout(task);
    steps.return(undefined);
    release?.();
  };
}

export function OrreryScene({
  tree, workspaceView = 'orrery', schematicLayout, estimatedLighting = true, selectedId, warp, distanceMode, bodySizeMode, adaptiveBodyScaling = false, adaptiveStrength = DEFAULT_ADAPTIVE_STRENGTH, showOrbitLines, showBodyLabels,
  surfaceMode, precisionPair, focusToken, cameraIntent = 'focus', resetTimeToken, fitSystemToken = 0,
  cameraRotation = 'unrestricted', resetOrientationToken = 0, seekRequest, onSelect, onGroupFrame, onCameraInteraction, onTime, onTimeLimit, onEnvironmentFit, onOverlayReport, analysisTree,
  galacticContext = null, skyLayers = NO_SKY_LAYERS, skyLayersFor, reviewAtmosphere = true,
  reviewRings = true, reviewBelts = true, reviewView
}: SceneProps) {
  const brownEnhanced = useBrownDwarfView();
  const planetDisplayMode = usePlanetDisplayMode();
  const atmosphericDetail = useAtmosphericDetail();
  const planetDisplayRef = useRef(planetDisplayMode);
  const estimatedLightingRef = useRef(estimatedLighting);
  const youngEnvironment = useYoungStarEnvironment();
  const evolvedEnvironment = useEvolvedStarEnvironment();
  const compactEffects = useCompactStarEffects();
  const terrestrialLibrary = useTerrestrialLibrary();
  // v0.5.6: independent render features. A change rebuilds the scene (on the
  // persistent renderer) so disabled features never create their work.
  const renderFeatures = useRenderFeatures();
  const { craters: featureCraters, atmospheres: featureAtmospheres, stellarPlasma: featurePlasma,
    lensing: featureLensing, belts: featureBelts } = renderFeatures;
  // M3 P5 Stage B: toggling never rebuilds the WebGL scene (ref + redraw).
  const stellarInteractions = useStellarInteractions();
  const interactionsRef = useRef(stellarInteractions);
  // Overlay switches never rebuild the WebGL scene (ref + redraw).
  const scienceOverlaySettings = useScienceOverlays();
  const scienceOverlaysRef = useRef(scienceOverlaySettings);
  // M3 P9 Phase B: background mode/quality never rebuild the WebGL scene.
  const skyView = useSkyView();
  const skyViewRef = useRef<SkyView>(skyView);
  // Read when the scene is (re)built; a new location arrives with a new tree.
  const galacticRef = useRef<GalacticContext | null>(galacticContext);
  galacticRef.current = galacticContext;
  const skyLayersRef = useRef<readonly SkyBakeLayer[]>(skyLayers);
  const skyLayersForRef = useRef<string | undefined>(skyLayersFor);
  /** Address of the system whose scene (and sky) currently exists. */
  const builtSkyAddressRef = useRef<string | null>(null);
  const host = useRef<HTMLDivElement>(null);
  // A WebGL context can also be lost by a driver reset or Chromium resource
  // eviction. Rebuild this *same* system automatically rather than requiring
  // navigation away and back to recover its canvas.
  const [webglGeneration, setWebglGeneration] = useState(0);
  // Package E performance correction: ONE persistent WebGL renderer/canvas for
  // the orrery. System, quality and setting changes rebuild only the scene;
  // the context (and Three's compiled-program cache) survives, so programs
  // shared by consecutive scenes are never recompiled. The previous scene's
  // resources are retired, not disposed, until the next scene's programs are
  // compiled (prepareSceneAsync), keeping the last frame on screen meanwhile.
  // Replaced only after a context loss (webglGeneration) or on unmount.
  const surfaceRef = useRef<OrrerySurface | null>(null);
  const selectedRef = useRef(selectedId);
  const sceneCommands = useRef(new SceneCommandQueue({
    address: tree.address, id: selectedId, revision: 0,
    intent: cameraIntent, fitRevision: 0, resetRevision: 0, seek: null
  }));
  const workspaceViewRef = useRef(workspaceView);
  const warpRef = useRef(warp);
  const modeRef = useRef<DistanceMode>(distanceMode);
  const sizeRef = useRef<BodySizeMode>(bodySizeMode);
  const adaptiveRef = useRef(adaptiveBodyScaling);
  const adaptiveCalibrationRef = useRef(adaptiveScaleCalibration(adaptiveStrength));
  const rotationModeRef = useRef(cameraRotation);
  const requestedDistanceMode = useRef(distanceMode);
  const requestedSizeMode = useRef(bodySizeMode);
  const requestedOrientationReset = useRef(resetOrientationToken);
  const appliedOrientationReset = useRef(0);
  const orbitLinesRef = useRef(showOrbitLines);
  const precisionPairRef = useRef(precisionPair);
  const bodyLabelsRef = useRef(showBodyLabels);
  const simulatedUtcRef = useRef(Date.now());
  const systemAddressRef = useRef(tree.address);
  // A live Scan rebuilds the scene (the persistent renderer is reused). Preserve the actual on-screen
  // camera pose and projection so that the new scene begins without a jump.
  const continuityRef = useRef<SceneContinuity | null>(null);
  const cameraInteractionRef = useRef(onCameraInteraction);
  cameraInteractionRef.current = onCameraInteraction;
  const onSelectRef = useRef(onSelect);
  const onGroupFrameRef = useRef(onGroupFrame);
  onGroupFrameRef.current = onGroupFrame;
  const onTimeRef = useRef(onTime);
  const onTimeLimitRef = useRef(onTimeLimit);
  const sceneActions = useRef<{
    select: (id: number | null, focus?: boolean) => void;
    inspect: (id: number | null) => void;
    observe: (id: number | null) => void;
    resetNow: () => void;
    fitSystem: () => void;
    resetOrientation: () => void;
    setCameraRotation: (mode: CameraRotationMode) => void;
    seekTime: (utcMs: number) => void;
    setWorkspaceView: (mode: WorkspaceView) => void;
    setMode: (mode: DistanceMode) => void;
    setSizeMode: (mode: BodySizeMode) => void;
    setOrbitLines: (visible: boolean) => void;
    setBodyLabels: (visible: boolean) => void;
    setPrecisionPair: (pair: { bodyAId: number; bodyBId: number } | null) => void;
    redraw: () => void;
    setReviewView: (view: NonNullable<SceneProps['reviewView']>) => void;
    setSky: (view: SkyView) => void;
    setSkyLayers: (layers: readonly SkyBakeLayer[]) => void;
  } | null>(null);
  // Update bake priority and the initial selection before a replacement scene is
  // built. Camera commands must instead be delivered AFTER that scene exists.
  useEffect(() => { selectedRef.current = selectedId; sceneActions.current?.redraw(); }, [selectedId]);
  // Changing playback speed only changes rate, never the simulated epoch.
  useEffect(() => { warpRef.current = warp; }, [warp]);
  useEffect(() => {
    planetDisplayRef.current = planetDisplayMode;
    estimatedLightingRef.current = estimatedLighting;
    sceneActions.current?.redraw();
  }, [planetDisplayMode, estimatedLighting]);
  useEffect(() => { sceneActions.current?.redraw(); }, [atmosphericDetail]);
  // Natural / Enhanced and Transient stellar phenomena are per-frame display inputs (no rebuild).
  const stellarDetail = useStellarDetail();
  useEffect(() => { sceneActions.current?.redraw(); }, [stellarDetail, renderFeatures.stellarTransients]);
  useEffect(() => {
    workspaceViewRef.current = workspaceView;
    sceneActions.current?.setWorkspaceView(workspaceView);
  }, [workspaceView]);
  useEffect(() => {
    requestedDistanceMode.current = distanceMode;
    sceneActions.current?.setMode(distanceMode);
  }, [distanceMode]);
  useEffect(() => {
    requestedSizeMode.current = bodySizeMode;
    sceneActions.current?.setSizeMode(bodySizeMode);
  }, [bodySizeMode]);
  useEffect(() => {
    adaptiveRef.current = adaptiveBodyScaling;
    adaptiveCalibrationRef.current = adaptiveScaleCalibration(adaptiveStrength);
    sceneActions.current?.redraw();
  }, [adaptiveBodyScaling, adaptiveStrength]);
  useEffect(() => {
    orbitLinesRef.current = showOrbitLines;
    sceneActions.current?.setOrbitLines(showOrbitLines);
  }, [showOrbitLines]);
  useEffect(() => {
    bodyLabelsRef.current = showBodyLabels;
    sceneActions.current?.setBodyLabels(showBodyLabels);
  }, [showBodyLabels]);
  useEffect(() => {
    precisionPairRef.current = precisionPair;
    sceneActions.current?.setPrecisionPair(precisionPair);
  }, [precisionPair]);
  useEffect(() => {
    if (reviewView) sceneActions.current?.setReviewView(reviewView);
  }, [reviewView]);
  useEffect(() => {
    interactionsRef.current = stellarInteractions;
    sceneActions.current?.redraw();
  }, [stellarInteractions]);
  useEffect(() => {
    scienceOverlaysRef.current = scienceOverlaySettings;
    sceneActions.current?.redraw();
  }, [scienceOverlaySettings]);
  useEffect(() => {
    skyViewRef.current = skyView;
    sceneActions.current?.setSky(skyView);
  }, [skyView]);
  useEffect(() => {
    skyLayersRef.current = skyLayers;
    skyLayersForRef.current = skyLayersFor;
    // On a system switch this effect runs BEFORE the scene rebuild in the same
    // commit: never bake the new system's layers into the outgoing scene. The
    // rebuild below picks them up from the refs instead.
    if (skyLayersFor !== undefined && skyLayersFor !== builtSkyAddressRef.current) return;
    sceneActions.current?.setSkyLayers(skyLayers);
  }, [skyLayers, skyLayersFor]);
  useEffect(() => {
    rotationModeRef.current = cameraRotation;
    sceneActions.current?.setCameraRotation(cameraRotation);
  }, [cameraRotation]);
  useEffect(() => {
    requestedOrientationReset.current = resetOrientationToken;
    if (!sceneActions.current || resetOrientationToken === appliedOrientationReset.current) return;
    sceneActions.current.resetOrientation();
    appliedOrientationReset.current = resetOrientationToken;
  }, [resetOrientationToken]);
  useEffect(() => { onSelectRef.current = onSelect; }, [onSelect]);
  useEffect(() => { onTimeRef.current = onTime; }, [onTime]);
  useEffect(() => { onTimeLimitRef.current = onTimeLimit; }, [onTimeLimit]);
  const onEnvironmentFitRef = useRef(onEnvironmentFit);
  useEffect(() => { onEnvironmentFitRef.current = onEnvironmentFit; }, [onEnvironmentFit]);
  const onOverlayReportRef = useRef(onOverlayReport);
  useEffect(() => { onOverlayReportRef.current = onOverlayReport; }, [onOverlayReport]);
  const analysisTreeRef = useRef(analysisTree);
  analysisTreeRef.current = analysisTree;

  useEffect(() => buildSceneInSlices(function* (onAbandon) {
    const element = host.current;
    if (!element) return;
    // Rebuilding the same system preserves its timeline; switching systems
    // starts a new session at current UTC independently of render timing.
    if (systemAddressRef.current !== tree.address) {
      continuityRef.current = null;
      systemAddressRef.current = tree.address;
      simulatedUtcRef.current = Date.now();
    }
    let renderer: THREE.WebGLRenderer;
    const held = surfaceRef.current;
    if (held && held.generation === webglGeneration && !held.renderer.getContext().isContextLost()) {
      renderer = held.renderer;
    } else {
      if (held) releaseOrrerySurface(held);
      surfaceRef.current = null;
    try {
      // Reverse-Z and logarithmic fragment depth are incompatible encodings.
      // Using both can cause distant bodies to draw THROUGH closer spheres.
      // Test the extension on the exact WebGL2 context given to Three.js.
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('webgl2', {
        antialias: true, alpha: false, depth: true, powerPreference: 'low-power'
      });
      if (!context) throw new Error('WebGL2 unavailable');
      const depthMode = chooseSceneDepthMode(
        context.getExtension('EXT_clip_control') !== null
      );
      renderer = new THREE.WebGLRenderer({
        canvas, context, antialias: true, alpha: false, depth: true,
        powerPreference: 'low-power', ...depthMode
      });
    } catch {
      element.textContent = '3D rendering unavailable. Enable hardware acceleration / WebGL in your browser or WebView2.';
      return;
    }
      surfaceRef.current = { renderer, generation: webglGeneration, retirement: createRetirement(renderer) };
      maxPointSizeOf(renderer); // once, with the new context (GPU process idle)
      observeDecodedBaseRenderer('orrery', renderer.getContext() as WebGL2RenderingContext);
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setClearColor(SCENE_BACKGROUND);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // Shared with the inspector's planets (physical lighting display contract).
    renderer.toneMappingExposure = LIGHTING_DISPLAY.toneMappingExposure;
    renderer.domElement.className = 'orbit-canvas';
    resetSceneDiagnostics(renderer.domElement);
    if (renderer.domElement.parentElement !== element) element.appendChild(renderer.domElement);
    const profiler = import.meta.env.DEV ? createRenderDiagnostics(renderer) : null;
    // DEV-only numeric evidence for native QA (physical W/m^2 per source).
    const lightingDiagnostics = import.meta.env.DEV;
    let lightingReportedAt = 0;

    const previousScene = continuityRef.current?.address === tree.address
      ? continuityRef.current : null;
    const scene = new THREE.Scene();
    // DEV-only QA handle (real-system checks): lets the private harness hide layers
    // by program key to attribute artefacts. Never present in production builds.
    if (import.meta.env.DEV) (window as unknown as { __orbitographerScene?: THREE.Scene }).__orbitographerScene = scene;
    const background = new THREE.Color(SCENE_BACKGROUND);
    scene.background = background;
    let mapView: ReturnType<typeof createSystemMapView> | undefined;
    let showingMap = false;
    let mapLabelsDirty = true;
    // M5 Package A: one rigid DISPLAY-ONLY rotation places this system's local
    // orbital frame (Kepler reference plane = local XY) in the Galactic display
    // frame of the sky. Sol: researched J2000 ecliptic; others: stable
    // illustrative SO(3) rotation from the exact SystemAddress. The whole
    // local hierarchy hangs under `systemFrame`; the sky, lens cubes and
    // nebulae stay fixed in the Galactic frame. Physics never sees this.
    const orientation = systemOrientation(tree.address);
    const frameQuat = new THREE.Quaternion(orientation.quaternion.x, orientation.quaternion.y,
      orientation.quaternion.z, orientation.quaternion.w);
    const frameInverse = frameQuat.clone().invert();
    const systemFrame = new THREE.Group();
    systemFrame.name = 'system-orientation-frame';
    systemFrame.quaternion.copy(frameQuat);
    scene.add(systemFrame);
    /** World (Galactic display) direction of the reference-plane pole. */
    const pole = new THREE.Vector3(0, 0, 1).applyQuaternion(frameQuat);
    const toWorld = (v: Vector3): Vector3 => {
      const w = new THREE.Vector3(v.x, v.y, v.z).applyQuaternion(frameQuat);
      return { x: w.x, y: w.y, z: w.z };
    };
    const portraitRotation = new THREE.Quaternion();
    const portraitDirection = new THREE.Vector3();
    const toPortraitWorld = (v: Vector3): Vector3 => {
      const w = portraitDirection.set(v.x, v.y, v.z).applyQuaternion(portraitRotation).applyQuaternion(frameQuat);
      return { x: w.x, y: w.y, z: w.z };
    };
    const sceneLightSet = (set: DisplayLightSet) => {
      if (!showingMap || !set.lights.length) return orientDisplayLightSet(set, toWorld);
      mapPortraitLighting(set.lights, portraitRotation, portraitDirection);
      return orientDisplayLightSet(set, toPortraitWorld);
    };
    /** World position of a local-frame object (its group sits directly under systemFrame). */
    const worldOf = (item: SceneObject, out = new THREE.Vector3()) => out.copy(item.group.position).applyQuaternion(frameQuat);
    const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 2000);
    const standardOrientation = defaultCameraOrientation(frameQuat);
    camera.position.copy(DEFAULT_CAMERA_OFFSET).applyQuaternion(frameQuat);
    camera.quaternion.copy(standardOrientation);
    const navigation = { target: new THREE.Vector3(), minDistance: 1, maxDistance: 450, panSpeed: 1 };
    const gizmo = createOrientationGizmo(element, orientation);
    let rotationMode = previousScene?.cameraRotation ?? rotationModeRef.current;
    if (previousScene) {
      camera.position.copy(previousScene.cameraPosition);
      camera.quaternion.copy(previousScene.cameraQuaternion);
      navigation.target.copy(previousScene.cameraTarget);
      camera.near = previousScene.near;
      camera.far = previousScene.far;
      camera.updateProjectionMatrix();
      navigation.minDistance = previousScene.minDistance;
      navigation.maxDistance = previousScene.maxDistance;
    }
    const cameraOffset = new THREE.Vector3();
    const placeCamera = (distance: number) => {
      camera.position.copy(navigation.target).add(cameraOffset.copy(CAMERA_BACK)
        .applyQuaternion(camera.quaternion).multiplyScalar(distance));
    };
    // M3 Priority 3.5: no Three.js scene lights. Planets are lit ONLY by the
    // physical multi-star solution (per-target uniforms below), so star
    // point lights / a global ambient can never double-count illumination.

    // v0.5.6: what this scene draws for its Texture Quality and render
    // features (Low = `minimal`: the lightweight SVG path; see renderFeatures.ts).
    const plan = renderPlan(surfaceMode, { craters: featureCraters, atmospheres: featureAtmospheres,
      stellarPlasma: featurePlasma, lensing: featureLensing, belts: featureBelts, nebulae: true, stellarTransients: true });
    const atmosphereOn = reviewAtmosphere && plan.atmospheres;
    // Low / Lightweight: no terrestrial bakes are used, so release the cached
    // 2K bake arrays (up to the 256 MiB budget) instead of holding them.
    setTerrestrialPersistenceSuspended(plan.minimal);
    if (plan.minimal) trimTerrestrialCache(0);
    if (plan.minimal) clearIdleAuthoredTextures(renderer);
    if (!plan.clouds) clearCloudCache();
    const tracker = new Map<number, SceneObject>();
    const opaqueSlots: { position: THREE.Vector3; radius: number; scale: THREE.Vector3 }[] = [];
    const opaqueBodies: { position: THREE.Vector3; radius: number }[] = [];
    // The members' displayed positions (LOCAL frame) and
    // extents; members without a known position are left out, never invented.
    const groupPoints = (members: readonly number[]) => members.flatMap(memberId => {
      const item = tracker.get(memberId);
      if (!item || !item.group.visible || item.geometryMarker) return [];
      const rings = item.rings.map(ring => ring.outerDisplayRadius());
      const extent = Math.max(item.body.visible ? item.baselineRadius : 0, ...rings);
      return [{ x: item.group.position.x, y: item.group.position.y, z: item.group.position.z, extent }];
    });
    const groupCentre = (members: readonly number[]) => {
      const frame = groupFrame(groupPoints(members));
      return frame ? new THREE.Vector3(frame.centre.x, frame.centre.y, frame.centre.z) : null;
    };
    const geometryMarkers = import.meta.env.DEV ? new Array<THREE.Group>() : null;
    let reportedMarkers = -1;
    const paths = new Map<number, OrbitLine>();
    const pickables: THREE.Mesh[] = [];
    const linearMetresPerUnit = Math.max(metresPerLinearUnit(tree), schematicLayout?.linearMetresPerUnit ?? 0);
    const scaleContext = buildSystemDisplayScaleContext(tree);
    // EXAG radii limited by orbital clearance in the current distance mode (display only).
    let exagRadii = exaggeratedSpacingRadii(tree, modeRef.current, linearMetresPerUnit, scaleContext);
    const priorProjection = previousScene?.projection;
    const schematicRescan = priorProjection?.tree !== tree && !!(priorProjection?.schematic || schematicLayout);
    const layoutSource = priorProjection && priorProjection.mode === modeRef.current &&
      (schematicRescan || modeRef.current === 'logarithmic' &&
        scaleContextChanged(priorProjection.scale, scaleContext)) ? priorProjection : null;
    let layoutElapsedMs = 0;
    let layoutAlpha = layoutSource ? 0 : 1;
    let activeLayoutSource = layoutSource;
    // DEV QA: overview flights that reached their pose, so a driver can tell an
    // arrived Fit System from one that was interrupted (both leave cameraFlight null).
    let overviewArrivals = 0;
    const morphPaths = new Map<number, OrbitMorph>();
    let cameraFlight: CameraFlight | null = previousScene?.cameraFlight
      ? {
          ...previousScene.cameraFlight,
          fromPosition: previousScene.cameraFlight.fromPosition.clone(),
          fromTarget: previousScene.cameraFlight.fromTarget.clone(),
          direction: previousScene.cameraFlight.direction.clone(),
          // A group flight follows the rebuilt tree's members (R178 M6).
          ...(previousScene.cameraFlight.group && previousScene.trackedGroup
            ? { group: barycentreMemberBodies(tree, previousScene.trackedGroup.id) } : {})
        }
      : null;
    let orientationMotion = previousScene?.orientationMotion ?? null;
    let overviewManaged = previousScene?.overviewManaged ?? !previousScene;
    let viewportAspect = element.clientWidth > 0 && element.clientHeight > 0
      ? element.clientWidth / element.clientHeight : previousScene?.overviewFitAspect ?? 1;
    let overviewFitAspect = previousScene?.overviewFitAspect ?? viewportAspect;
    let resizeTimer: number | undefined;

    const prepareMorph = (id: number, geometry: THREE.BufferGeometry, steps: number) => {
      if (!activeLayoutSource) return;
      const parentBefore = activeLayoutSource.tree.nodes.get(id);
      const parentAfter = tree.nodes.get(id);
      if (!parentBefore || !parentAfter || orbitPath(parentBefore, activeLayoutSource.schematic).parentId !==
        orbitPath(parentAfter, schematicLayout).parentId) return;
      const from = projectedOrbitVertices(activeLayoutSource, id, steps);
      if (!from) return; // Newly discovered orbit: show its real projected geometry immediately.
      const attr = geometry.getAttribute('position') as THREE.BufferAttribute;
      const dest = attr.array as Float32Array;
      if (from.length !== dest.length) return;
      const to = new Float32Array(dest);
      attr.setUsage(THREE.DynamicDrawUsage);
      blendPathVertices(from, to, layoutAlpha, dest);
      attr.needsUpdate = true;
      morphPaths.set(id, { from, to });
    };
    const haloDiameter = (hostId: number, radius: number) => Math.max(
      2.2 * radius,
      Math.min(3.5 * radius, 1.4 * (scaleContext.families.get(hostId)?.innerScene ?? 8))
    );
    let trackedId: number | null = previousScene?.trackedId ?? null;
    // Following a barycentre group keeps its members' centre
    // fixed on screen. Every path that releases a body follow releases it too.
    let trackedGroup: { id: number; members: number[] } | null = previousScene?.trackedGroup
      ? { id: previousScene.trackedGroup.id, members: barycentreMemberBodies(tree, previousScene.trackedGroup.id) } : null;
    const textures = new Map<string, THREE.Texture>();
    const gasGpuView = registerGasGpuView(renderer);
    let gasFirstDraw = false;
    const authoredEviction = createAuthoredEvictionProbe(renderer, scene, undefined, undefined,
      texture => !plan.minimal && retainIdleAuthoredTexture(renderer, texture, textures));
    let dirty = true;
    let prev = performance.now();
    // Set when a material's shader variant changes after preparation (e.g. a
    // terrestrial overlay bake swaps in its maps): the frame loop compiles the
    // new variant asynchronously before drawing again, never inside a frame.
    let needsPrepare = false;
    const renderVisibility = observeRenderVisibility(() => {
      // Native restore may not emit DOM visibilitychange. Exclude any
      // throttled RAF gap just as the existing browser visibility handler does.
      prev = performance.now();
      dirty = true;
    });
    // Load only maps visible in this system. The same authored asset is
    // shared by all matching bodies and disposed with the WebGL scene.
    const getTexture = (path: string | null, dataMap = false): THREE.Texture | null => {
      if (path === null) return null;
      const cached = textures.get(path);
      if (cached) return cached;
      const reused = !plan.minimal ? takeIdleAuthoredTexture(renderer, path, dataMap) : null;
      if (reused) {
        textures.set(path, reused); // exclusive ownership, no needsUpdate or second decode
        return reused;
      }
      // Package B-R: decoded off the main thread before it is marked for upload.
      const loaded = loadDecodedTexture(path, () => { dirty = true; }, () => { dirty = true; });
      // Normal and roughness are linear data, never sRGB albedo.
      loaded.colorSpace = dataMap ? THREE.NoColorSpace : THREE.SRGBColorSpace;
      loaded.wrapS = THREE.RepeatWrapping;
      loaded.wrapT = THREE.ClampToEdgeWrapping;
      loaded.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
      textures.set(path, loaded);
      return loaded;
    };
    // M3 Priority 4 terrestrial bakes: one texture set per bake key (bodies
    // with the same key share it), plus per-body cloud/atmosphere shells.
    const terrains = new Map<string, TerrestrialTextures>();
    const terrainShells: TerrestrialShells[] = [];
    const resolvedClouds = new Map<number, TerrestrialShells>();
    const pendingShells: TerrestrialShells[] = [];
    // M3 Priority 5: one atmosphere shell per body with recorded atmospheric optics.
    const atmosphereShells: AtmosphereShell[] = [];
    const atmosphereDecks = new Map<AtmosphereShell, TerrestrialShells['mesh']>();
    const pendingAtmospheres: AtmosphereShell[] = [];
    // Package B-R (BRA-B-002): this scene's bake requests. The selected body
    // ranks first within the scene priority; when this scene is replaced its
    // still-queued jobs drop to background (`bakeDemotion`, fired in cleanup)
    // instead of keeping scene priority until the scene is finally released.
    const bakeDemotion = new AbortController();
    const firstDraw = terrainResearch || canLookUpMaterials() ? new AbortController() : undefined;
    const bakePolicy = (id: number): BakePolicy => ({ priority: BAKE_PRIORITY.scene,
      rank: id === selectedRef.current ? BAKE_RANK.selected : BAKE_RANK.normal, demote: bakeDemotion.signal });
    const terrainFor = (recipe: TerrestrialRecipe, id: number) => {
      const key = recipe.surfaceKey ?? recipe.key;
      let terrain = terrains.get(key);
      if (!terrain) {
        terrain = createTerrestrialTextures(recipe, renderer.capabilities.getMaxAnisotropy(), bakePolicy(id), firstDraw?.signal);
        terrain.onSettled(() => { dirty = true; });
        terrains.set(key, terrain);
      }
      return terrain;
    };
    // Per-planet physical light writers (gas and solid surfaces alike).
    const physicalLights = new Map<number, (set: DisplayLightSet | null) => void>();
    // M5 Package E (ORR-089): shaded extent of each planet/moon in its own
    // radii (surface, cloud deck, atmosphere top, rings) for eclipse culling.
    const eclipseBounds = new Map<number, { solidAndRings: number; atmosphere: number }>();
    // M3 Priority 6: rings around STARS are lit by the host itself (grazing)
    // plus the other stars; ring models are kept for DEV diagnostics.
    const starRingViews = new Map<number, RingSystemView>();
    const ringModels = new Map<number, RingModel>();
    const ringSystems: RingSystemView[] = [];
    const stellarUpdates = new Map<number, StellarMaterialUpdate>();
    // M5 Package D: L/T/Y dwarfs that receive companion starlight.
    const ultracoolBodies = new Map<number, { family: UltracoolFamily; temperatureK: number | null; update: StellarMaterialUpdate }>();
    const stellarEffects = new Map<number, ReturnType<typeof createStellarEffects>>();
    const spinFrames = new Map<number, ReturnType<typeof sceneSpinFrame>>();
    const lensCandidates: number[] = [];
    // Fifth pass F3: per-lens critical impact as a multiple of the displayed radius (1 for black holes,
    // whose drawn radius is the shadow; b_c / R_apparent < 1 for neutron stars, inside their disc).
    const lensShadowScale = new Map<number, number>();
    const environmentLimits = new Map<number, EnvironmentOrbitLimits>();
    const displayName = (node: { name: string }) => sceneBodyName(node.name, tree.name);
    const environmentFits: Record<number, EnvironmentFit> = {};
    let reportedFits = '';
    const haloMap = glowTexture();
    // Shared tessellation levels chosen per body by
    // projected size (domain/projectedBodySize.ts); every body mesh starts at the former 40 x 24.
    const sphereLevels = SPHERE_LEVELS.map(level => new THREE.SphereGeometry(1, level.width, level.height));
    const sphere = sphereLevels[1];
    const sphereLevelOf = new Map<number, number>();
    const allMaterials: THREE.Material[] = [];
    const freeGeometry: THREE.BufferGeometry[] = [];
    // No persistent selection reticle.
    // The Body Inspector and the hierarchy row identify the selected body.
    // M3 Priority 8: resolve every host's recorded belts first so one
    // per-system particle budget is shared (pools are cached per belt).
    const beltPlan = new Map<number, ResolvedBelt[]>();
    if (reviewBelts && plan.belts) {
      const all: { hostId: number; belt: ResolvedBelt }[] = [];
      for (const node of tree.nodes.values()) {
        if (node.kind !== 'Star' && node.kind !== 'Planet') continue;
        for (const belt of beltSystemModel(node.scan, node.kind, tree.address, node.id)?.belts ?? []) all.push({ hostId: node.id, belt });
      }
      const budgeted = applySystemParticleBudget(all.map(entry => entry.belt));
      all.forEach((entry, index) => beltPlan.set(entry.hostId, [...(beltPlan.get(entry.hostId) ?? []), budgeted[index]]));
    }
    const maxPointSize = maxPointSizeOf(renderer);
    const beltHosts = new Map<number, BeltView[]>();
    // EXAG host radius in scene units, for the (non-star) legacy belt curve.
    const beltHostRadius = new Map<number, number>();
    const familyRadius = (hostId: number) => (metres: number) => mapParentOffset(hostId, { x: metres, y: 0, z: 0 }, scaleContext).x;
    // LOG/EXAG only: one monotone clearance per star so close-in belts are
    // not swallowed by the exaggerated star sphere (below its first orbit).
    const hostClearance = (hostId: number) => {
      const node = tree.nodes.get(hostId)!;
      if (node.kind !== 'Star' || modeRef.current !== 'logarithmic' || sizeRef.current !== 'exaggerated') return null;
      const family = familyRadius(hostId);
      let firstOrbit: number | null = null;
      for (const child of node.children) {
        const geometry = tree.nodes.get(child)?.orbit.geometry;
        if (geometry) firstOrbit = Math.min(firstOrbit ?? Infinity, family(geometry.semiMajorAxis * (1 - geometry.eccentricity)));
      }
      return beltClearance(beltHostRadius.get(hostId) ?? 0, (beltPlan.get(hostId) ?? []).map(b => family(b.innerM)), firstOrbit);
    };
    const beltMapping = (hostId: number, belt: ResolvedBelt, sourceRadiusMetres: number | null) => {
      const node = tree.nodes.get(hostId)!;
      return beltDisplayMapping(belt.innerM, belt.outerM, {
        hostKind: node.kind, distanceMode: modeRef.current, sizeMode: sizeRef.current,
        hostDisplayRadius: beltHostRadius.get(hostId) ?? 0, metresPerUnit: linearMetresPerUnit, hostRadiusM: sourceRadiusMetres,
        familyRadius: familyRadius(hostId), clearance: hostClearance(hostId)
      });
    };
    let beltReport = '';

    let symbolicGeometry: THREE.OctahedronGeometry | undefined;
    let symbolicMaterial: THREE.MeshBasicMaterial | undefined;
    const symbolicMesh = () => {
      if (!symbolicGeometry || !symbolicMaterial) {
        symbolicGeometry = new THREE.OctahedronGeometry(1);
        symbolicMaterial = new THREE.MeshBasicMaterial({ color: 0xe0ad72, wireframe: true });
        freeGeometry.push(symbolicGeometry);
        allMaterials.push(symbolicMaterial);
      }
      return new THREE.Mesh(symbolicGeometry, symbolicMaterial);
    };
    const disposeModels = () => {
      for (const geometry of sphereLevels) geometry.dispose();
      haloMap.dispose();
      for (const texture of textures.values()) texture.dispose();
      for (const terrain of terrains.values()) terrain.dispose();
      for (const shells of terrainShells) shells.dispose();
      for (const sky of atmosphereShells) sky.dispose();
      for (const item of tracker.values()) for (const ring of item.rings) ring.dispose();
      for (const views of beltHosts.values()) for (const view of views) view.dispose();
      for (const geometry of freeGeometry) geometry.dispose();
      for (const material of allMaterials) material.dispose();
      for (const effects of stellarEffects.values()) effects.dispose();
    };
    let disposed = false;
    const onWebglContextLost = (event: Event) => {
      event.preventDefault();
      if (disposed) return;
      // A renderer-specific failure must not reset system identity or UTC.
      clearIdleAuthoredTextures(renderer, true);
      console.warn('Orbitographer: WebGL orrery context lost; rebuilding this view.');
      setWebglGeneration(current => current + 1);
    };
    renderer.domElement.addEventListener('webglcontextlost', onWebglContextLost);
    const stopModelWork = () => {
      disposed = true;
      bakeDemotion.abort();
      gasGpuView.stop();
      authoredEviction.cancel();
      renderer.domElement.removeEventListener('webglcontextlost', onWebglContextLost);
      renderVisibility.dispose();
      gizmo.dispose();
      profiler?.dispose();
    };
    onAbandon(() => {
      stopModelWork();
      disposeModels();
    });
    for (const node of tree.nodes.values()) {
      yield;
      const schematic = schematicLayout?.entries.has(node.id) === true;
      const { geometry, parentId } = orbitPath(node, schematicLayout);
      if (geometry) {
        const pair = precisionPairRef.current;
        const detail = node.id === selectedRef.current ||
          node.id === pair?.bodyAId || node.id === pair?.bodyBId;
        const path = makeOrbit(node, modeRef.current, linearMetresPerUnit, detail, scaleContext, schematicLayout);
        if (path) {
          prepareMorph(node.id, path.geometry, path.geometry.getAttribute('position').count);
          if (morphPaths.has(node.id)) path.frustumCulled = false;
          systemFrame.add(path);
          paths.set(node.id, { line: path, parentId });
          if (schematic) updateDashDistances(path);
          freeGeometry.push(path.geometry);
          allMaterials.push(path.material as THREE.Material);
        }
      }
      if (node.inferred || node.kind !== 'Star' && node.kind !== 'Planet') {
        if (!schematic && !schematicLayout?.anchors.has(node.id)) continue;
        const group = new THREE.Group();
        const body = symbolicMesh();
        body.scale.setScalar(node.inferred ? 0.36 : 0.55);
        group.add(body);
        body.userData.geometryMarker = true;
        if (!node.inferred) {
          body.userData.bodyId = node.id;
          pickables.push(body);
        }
        tracker.set(node.id, { group, body, sourceRadiusMetres: null, baselineRadius: body.scale.x,
          isMoon: false, siblingMoons: 0, rings: [], belts: [], radiusFactor: 1, symbolic: true, geometryMarker: true });
        geometryMarkers?.push(group);
        systemFrame.add(group);
        continue;
      }
      // An unresolved WORLD with a recorded Radius takes the same lit
      // material path as a resolved one (atmosphere, clouds, rings, eclipse
      // bounds). Its starlight is the exact relative-frame geometry or, in
      // Exploration only, the labelled estimate; otherwise it stays physically
      // dark (plus the Exploration visibility cue). Stars and radius-less
      // bodies keep the unlit schematic material.
      const litSchematic = schematic && node.kind === 'Planet'
        && typeof node.scan.Radius === 'number' && Number.isFinite(node.scan.Radius) && node.scan.Radius > 0;
      const spinFrame = sceneSpinFrame(node.scan);
      spinFrames.set(node.id, spinFrame);
      const appearance = classifyAppearance(node);
      const surface = surfaceRecipe(node, appearance, tree.address, surfaceMode, brownEnhanced, youngEnvironment, evolvedEnvironment, compactEffects, terrestrialLibrary,
        { craters: plan.craters, clouds: plan.clouds && atmosphereOn && (!schematic || litSchematic), tree });
      let surfaceMap: THREE.Texture | null;
      if (surface.stellar) {
        const key = stellarTextureKey(surface.stellar);
        surfaceMap = textures.get(key) ?? createStellarTexture(surface.stellar, () => { dirty = true; }, renderer.capabilities.getMaxAnisotropy(), bakePolicy(node.id), firstDraw?.signal);
        textures.set(key, surfaceMap);
      } else if (surface.gas) {
        const key = gasTextureKey(surface.gas);
        surfaceMap = textures.get(key) ?? createGasTexture(surface.gas, () => { dirty = true; }, renderer.capabilities.getMaxAnisotropy(), bakePolicy(node.id), firstDraw?.signal, gasGpuView);
        textures.set(key, surfaceMap);
      } else surfaceMap = getTexture(surface.texturePath);
      let normalMap = getTexture(surface.normalTexturePath, true);
      let roughnessMap = getTexture(surface.roughnessTexturePath, true);
      const terrestrial = needsTerrestrialBake(surface.terrestrial) ? surface.terrestrial : null;
      const terrain = terrestrial ? terrainFor(terrestrial, node.id) : null;
      if (terrain && terrestrial?.mode === 'compose') {
        surfaceMap = terrain.map; normalMap = terrain.normalMap; roughnessMap = terrain.roughnessMap;
      }
      const sourceRadiusMetres = typeof node.scan.Radius === 'number' &&
        Number.isFinite(node.scan.Radius) && node.scan.Radius > 0 ? node.scan.Radius : null;
      const isMoon = node.kind === 'Planet' && isMoonBody(node, tree.nodes);
      const siblingMoons = isMoon && node.parentId !== null
        ? tree.nodes.get(node.parentId)?.children.filter(id =>
          tree.nodes.get(id)?.kind === 'Planet').length ?? 1
        : 1;
      const symbolic = schematic && sourceRadiusMetres === null;
      const shownRadius = symbolic ? 0.55 : bodyRadiusInScene(sourceRadiusMetres, node.kind,
        sizeRef.current, linearMetresPerUnit, { isMoon, siblingMoons, limit: exagRadii.get(node.id) });
      const radius = shownRadius ?? 0;
      // REAL size: a black hole's visible silhouette is its shadow (critical
      // impact radius), drawn relative to the unchanged journal radius. EXAG
      // sizes are already illustrative, so the display radius IS the shadow.
      const radiusFactor = surface.stellar?.lens?.shadowToDisplayRadius ?? 1;
      // Fifth pass F2: a neutron star is drawn at its APPARENT radius R / sqrt(1 - r_s/R) (light bending,
      // recorded mass and radius; a ratio, so it applies to any displayed size).
      const bodyRadius = radius * (sizeRef.current === 'real' ? radiusFactor : 1) * (surface.stellar?.neutronLens?.apparentRatio ?? 1);
      if (!schematic && plan.lensing && surface.stellar?.lens?.lensing) lensCandidates.push(node.id);
      // Fifth pass F3: neutron stars lens the background with the same exact deflection law (Natural too).
      if (!schematic && plan.lensing && surface.stellar?.neutronLens) { lensCandidates.push(node.id); lensShadowScale.set(node.id, surface.stellar.neutronLens.criticalToApparent); }
      // M3 Priority 6: one physically lit annulus for ALL genuine rings of
      // this host (asteroid belts stay separate point-cloud placeholders).
      // Its radial profile also shadows this body's own surface/clouds.
      const ringData = reviewRings ? ringModel(node.scan, node.kind, tree.address, node.id) : null;
      if (ringData) ringModels.set(node.id, ringData);
      const ringMap = ringData?.profile ? ringDisplayMapping(ringData.profile.innerM, ringData.profile.outerM,
        radius, sizeRef.current, linearMetresPerUnit, sourceRadiusMetres) : null;
      const hostOptics = surface.gas || !atmosphereOn ? null : surface.atmosphere?.optics ?? null;
      const hostFacts = surface.atmosphere?.facts;
      const ringView = ringMap ? createRingSystem(ringData, ringMap, ringShadowAtmosphere(hostOptics,
        hostFacts?.scaleHeightM && hostFacts.radiusM ? hostFacts.scaleHeightM / hostFacts.radiusM : null)) : null;
      // Low: no ring shadow on the host (its own program variant); the ring is still drawn.
      const ringShadow = plan.ringShadows ? ringView?.shadow ?? null : null;
      const group = new THREE.Group();
      const star = node.kind === 'Star';
      const material = star
        ? new THREE.MeshBasicMaterial({
            // Neutral photosphere art keeps the journal's stellar color
            // (Low: the class tint of its lightweight SVG).
            color: surface.low?.tint ?? appearance.color, map: surfaceMap
          })
        : schematic && !litSchematic ? new THREE.MeshBasicMaterial({
            color: surface.low?.tint ?? (surfaceMap ? 0xffffff : appearance.color), map: surfaceMap
          }) : new THREE.MeshStandardMaterial({
            color: surface.low ? surface.low.tint : surfaceMap ? 0xffffff : appearance.color,
            map: surfaceMap,
            normalMap,
            normalScale: new THREE.Vector2(0.7, 0.7),
            roughnessMap,
            roughness: surface.roughness,
            metalness: surface.metalness
          });
      if (surface.gas && surfaceMap) bindGasMap(surfaceMap,material);
      if (material instanceof THREE.MeshStandardMaterial) {
        if (surfaceMap && surface.terrestrial) applyTerrestrialComposition(material, surface.terrestrial, surface.roughness);
        const optics = surface.gas || !atmosphereOn ? null : surface.atmosphere?.optics ?? null;
        // Gas giants: journal-derived column layer (pre-M6), off with the review
        // atmosphere A/B or the Atmospheres & clouds switch. Low has no gas recipe.
        const writeSurface = surface.gas ? configureGasMaterial(material, ringShadow, atmosphereOn ? surface.gas.optics : null, gasEmissionColor(surface.gas), gasReliefOf(surface.gas))
          : optics ? configureAtmosphericLighting(material, optics, 'surface', 1, ringShadow, surface.aerosol) : configurePhysicalLighting(material, ringShadow);
        const shells = createTerrestrialShells(surface.cloudDeck, optics, ringShadow, surface.aerosol,
          renderer.capabilities.getMaxAnisotropy(), () => { dirty = true; }, bakePolicy(node.id), true);
        if (shells) {
          terrainShells.push(shells);
          if (surface.cloudDeck?.bake.kind === 'chemistry') resolvedClouds.set(node.id, shells);
        }
        // A gas giant's own column above its cloud tops is
        // drawn by the same limb shell as a terrestrial atmosphere (gasLimbHaze.ts).
        const skyOptics = optics ?? (surface.gas && atmosphereOn ? gasLimbOptics(surface.gas) : null);
        const sky = skyOptics ? createAtmosphereShell(skyOptics, optics ? surface.aerosol : null) : null;
        if (sky) {
          atmosphereShells.push(sky);
          pendingAtmospheres.push(sky);
          if (shells) atmosphereDecks.set(sky, shells.mesh);
        }
        const ringBound = ringData?.profile && sourceRadiusMetres ? ringData.profile.outerM / sourceRadiusMetres : 1;
        eclipseBounds.set(node.id, {
          solidAndRings: Math.max(ringBound, optics ? 1 : shells?.radius ?? 1),
          atmosphere: skyOptics ? atmospherePhysicalRadius(skyOptics, Math.max(1 + skyOptics.topAltitude, shells?.radius ?? 1)) : 1
        });
        physicalLights.set(node.id, shells || sky || ringView
          ? (set: DisplayLightSet | null) => { writeSurface(set); shells?.updateLights(set); sky?.updateLights(set); ringView?.updateLights(set); }
          : writeSurface);
        if (terrain && terrestrial?.mode === 'overlay') {
          // The approved composite shows until its recorded-condition overlay
          // bake is ready; a failed bake simply keeps the composite.
          terrain.onSettled(state => {
            if (state !== 'ready') return;
            authoredEviction.noteReplacement([material.map, material.normalMap, material.roughnessMap]);
            material.map = terrain.map; material.normalMap = terrain.normalMap; material.roughnessMap = terrain.roughnessMap;
            material.needsUpdate = true;
            needsPrepare = true;
            dirty = true;
          });
        }
        if (shells) pendingShells.push(shells);
      }
      if (surface.stellar) {
        const update = configureStellarMaterial(material, surface.stellar);
        stellarUpdates.set(node.id, update);
        if (surface.stellar.brownDwarf) ultracoolBodies.set(node.id, {
          family: surface.stellar.family as UltracoolFamily, temperatureK: surface.stellar.facts.temperatureK, update });
      }
      // Celestial surfaces must remain truly opaque and write foreground
      // depth, regardless of any transparent rings or decorative star halos.
      material.transparent = false;
      material.depthTest = true;
      material.depthWrite = true;
      allMaterials.push(material);
      const mesh = symbolic ? symbolicMesh() : new THREE.Mesh(sphere, material);
      mesh.scale.setScalar(symbolic ? radius : bodyRadius);
      mesh.visible = shownRadius !== null;
      mesh.userData.bodyId = node.id;
      pickables.push(mesh);
      group.add(mesh);
      // Clouds/atmosphere ride on the spinning, scaled surface mesh.
      for (const shells of pendingShells.splice(0)) mesh.add(shells.group);
      for (const sky of pendingAtmospheres.splice(0)) mesh.add(sky.mesh);

      const item: SceneObject = {
        group, body: mesh, sourceRadiusMetres, baselineRadius: mesh.scale.x,
        isMoon, siblingMoons, rings: [], belts: [], radiusFactor, symbolic
      };

      // Stellar plasma off and no illustrative environment: no effect object at all.
      if (!symbolic && surface.stellar && (plan.stellarPlasma || surface.stellar.environment)) {
        const effect = createStellarEffects(surface.stellar, { plasma: plan.stellarPlasma, activity: stellarUpdates.get(node.id)?.activity ?? null });
        // Align photospheric activity to the scene's XY orbital plane while
        // preserving the neutron jet's separate illustrative heading.
        effect.group.quaternion.premultiply(spinFrame.orbital);
        effect.group.scale.setScalar(bodyRadius);
        // Effects follow the body in both size modes (all layers, scaled by
        // the displayed radius; projected-size LOD only).
        effect.group.visible = shownRadius !== null;
        stellarEffects.set(node.id, effect);
        if (effect.environment && effect.environment.innerRadius > 0) {
          // Illustrative environments must stay inside every known child orbit.
          environmentLimits.set(node.id, environmentOrbitLimits(tree, node, scaleContext, linearMetresPerUnit, displayName));
        }
        group.add(effect.group);
      }
      if (star && !surface.stellar && !symbolic) {
        const glow = new THREE.Sprite(new THREE.SpriteMaterial({
          map: haloMap, color: appearance.color,
          transparent: true, blending: THREE.AdditiveBlending,
          depthWrite: false, depthTest: true
        }));
        glow.scale.set(haloDiameter(node.id, radius), haloDiameter(node.id, radius), 1);
        // An artistic halo would misleadingly enlarge stars in REAL size mode.
        glow.visible = sizeRef.current === 'exaggerated' && shownRadius !== null;
        item.glow = glow;
        group.add(glow);
        allMaterials.push(glow.material);
      }

      // Scan.Rings also contains asteroid belts; only actual named rings
      // are modelled and drawn as a ring surface.
      if (ringView) {
        // Equatorial rings follow the body's pole, not the XZ world plane.
        ringView.group.quaternion.copy(sceneRingQuaternion(spinFrame));
        group.add(ringView.group);
        item.rings.push(ringView);
        ringSystems.push(ringView);
        if (star || (schematic && !litSchematic)) starRingViews.set(node.id, ringView);
      }
      // M3 Priority 8: asteroid belts are GPU point fields, never a solid
      // ring surface. Recorded radii bound them exactly in every scale mode;
      // particles, thickness and structure are seeded illustrations, and
      // the plane is the inferred ADR-0005 plane (provenance in inspector).
      beltHostRadius.set(node.id, radius);
      for (const belt of beltPlan.get(node.id) ?? []) {
        const record = (node.scan.Rings as Record<string, unknown>[])[belt.index];
        const view = createBeltView(belt, beltParticles(belt), maxPointSize, beltPlaneForHost(tree, node.id, record).normal);
        const mapping = beltMapping(node.id, belt, sourceRadiusMetres);
        if (mapping) view.setDisplay(mapping, beltSpriteRadius(sizeRef.current, linearMetresPerUnit));
        view.group.visible = mapping !== null;
        group.add(view.group);
        item.belts.push(view);
      }
      if (item.belts.length) beltHosts.set(node.id, item.belts);
      systemFrame.add(group);
      tracker.set(node.id, item);
    }
    yield;

    // M3 P9 Phase B background: Galactic (default), Classic or Off. The sky
    // owns its GPU resources and the matching lens cube, so lensed and
    // unlensed background always come from the same source.
    const ownLayers = skyLayersForRef.current === undefined || skyLayersForRef.current === tree.address ? skyLayersRef.current : NO_SKY_LAYERS;
    const sceneSky = createSceneSky(renderer, scene, galacticRef.current, {
      lensWanted: lensCandidates.length > 0, layers: ownLayers,
      // Phase D: nebula layers that waited for their programs to compile have just been baked in.
      onAsyncRebuild: () => { refreshLenses(); reportSky(); needsPrepare = true; dirty = true; },
      // Package B-R: pending uploads drained and no compile submission still in the GPU process.
      gpuReady: () => !gasGpuSubmissionPending() && uploadsDrained(renderer) && compileSubmissionsDrained()
    });
    builtSkyAddressRef.current = tree.address;
    // Package E performance correction: the sky is NOT applied here. A
    // location-specific Galactic sky (CPU model + cube bake, plus a black
    // hole's lens cube) costs ~50-70 ms at an unseen StarPos; it runs in two
    // further tasks after this scene-construction task (sceneSky.warm, then
    // applySky + preparation, below) and the first draw waits for them, so no
    // task approaches 100 ms.
    // Background gravitational lensing: one shared cube copy of the CURRENT
    // background, one screen-bounded pass per black hole with a recorded mass.
    // Off mode has no background to deflect, so no lens pass is drawn.
    const lenses = new Map<number, BlackHoleLens>();
    let lensSky: LensSky | null = null;
    const refreshLenses = () => {
      lensSky = sceneSky.lensSky();
      if (!lensSky) { for (const lens of lenses.values()) lens.mesh.visible = false; return; }
      for (const id of lensCandidates) {
        const existing = lenses.get(id);
        if (existing) { existing.setSky(lensSky); continue; }
        // Actual system bodies are lensed through a scene cube (256 High, 128 Standard).
        // Seventh pass B1: the cube grows with the projected Einstein radius up to 1024 per face (minimum
        // 256 High, 128 Standard); C1: a neutron star's disc is self-luminous (no shadow is painted).
        const lens = createBlackHoleLens(lensSky, { fullscreen: false, reversedDepth: renderer.capabilities.reversedDepthBuffer,
          bodyCube: plan.source === 'm3-preview' ? 256 : 128, selfLuminous: lensShadowScale.has(id) });
        lens.mesh.userData.prepareHidden = true;
        scene.add(lens.mesh); lenses.set(id, lens);
      }
    };
    refreshLenses();
    const reportSky = () => {
      if (import.meta.env.DEV) renderer.domElement.dataset.skyState = JSON.stringify(sceneSky.state());
      // All builds: ids of the Phase C layers in the current bake (production QA evidence; no data).
      renderer.domElement.dataset.skyLayers = sceneSky.state().layerKeys.map(k => k.split('@')[0]).join(',');
    };
    reportSky();
    // M5: orientation kind + quaternion (all builds; no journal data) for QA.
    renderer.domElement.dataset.systemOrientation = JSON.stringify({ kind: orientation.kind, version: orientation.version,
      q: [orientation.quaternion.x, orientation.quaternion.y, orientation.quaternion.z, orientation.quaternion.w] });
    // M3 P5 Stage B: optional illustrative companion interactions. Screening
    // is pure and static per tree; GPU objects exist only for illustrable
    // candidates and stay hidden while the toggle is OFF.
    const interactionScreen = screenSystemInteractions(tree);
    // Low: no illustrative interaction geometry (the inspector's screening is unaffected).
    const interactionOverlay = plan.interactions ? createInteractionOverlay(interactionScreen, tree) : null;
    if (interactionOverlay) systemFrame.add(interactionOverlay.group); // local-frame positions
    // Colliding winds and binary-shaped dust spirals for eligible actual pairs (same control).
    const windOverlay = plan.interactions ? createWindInteractionOverlay(tree) : null;
    if (windOverlay) systemFrame.add(windOverlay.group);
    // Item 2: hidden overlays are compiled during preparation, never on first use.
    if (interactionOverlay) interactionOverlay.group.userData.prepareHidden = true;
    if (windOverlay) windOverlay.group.userData.prepareHidden = true;
    // Opt-in science overlays (local frame, same mapping as orbits).
    const scienceOverlay = createScienceOverlays(analysisTreeRef.current ?? tree);
    systemFrame.add(scienceOverlay.group);
    // Item 2: compiled during preparation, never on first switch-on.
    scienceOverlay.group.userData.prepareHidden = true;
    let scienceReport = '';
    const updateScienceOverlay = (positions: ReadonlyMap<number, { x: number; y: number; z: number } | null>, visible: boolean) => {
      scienceOverlay.update({
        settings: scienceOverlaysRef.current, visible, utcMs: clock, selectedId: selectedRef.current,
        displayPositions: positions,
        map: (hostId, offset) => modeRef.current === 'logarithmic' ? mapParentOffset(hostId, offset, scaleContext)
          : displayOffset(offset, modeRef.current, linearMetresPerUnit),
        bodyRadius: id => { const item = tracker.get(id); return item && item.body.visible && item.group.visible ? item.body.scale.x : 0; },
        mappingKey: modeRef.current + ':' + linearMetresPerUnit
      });
      // All builds: overlay states only (ids and enums, no journal data) for native QA.
      const report = scienceOverlay.report();
      const text = JSON.stringify(report);
      if (text !== scienceReport) {
        scienceReport = text;
        renderer.domElement.dataset.scienceOverlays = text;
        onOverlayReportRef.current?.(report);
      }
    };
    // v0.5.6 (all builds; counts only, no journal data): what this scene
    // CREATED for its Texture Quality and render features, so native QA can
    // prove a disabled feature generated no maps, bakes, meshes or passes.
    renderer.domElement.dataset.renderWork = JSON.stringify({
      source: plan.source, bodies: tracker.size,
      svgMaps: [...textures.keys()].filter(key => key.endsWith('.svg')).length,
      stellarMaps: [...textures.values()].filter(t => t.userData.stellarState !== undefined).length,
      gasMaps: [...textures.values()].filter(t => t.userData.gasState !== undefined).length,
      terrestrialBakes: terrains.size, craterBakes: [...terrains.keys()].filter(key => key.includes(CRATER_MODEL_VERSION)).length,
      cloudShells: terrainShells.length, atmosphereShells: atmosphereShells.length,
      stellarEffects: stellarEffects.size, lenses: lensCandidates.length,
      beltViews: [...beltHosts.values()].reduce((sum, views) => sum + views.length, 0),
      interactionOverlay: interactionOverlay !== null
    });
    // DEV evidence for native QA: displayed ring outer radius vs body radius.
    const reportRingDisplay = () => {
      if (!import.meta.env.DEV) return;
      renderer.domElement.dataset.ringDisplay = JSON.stringify([...tracker].filter(([, item]) => item.rings.length).map(([id, item]) => ({
        id, mode: sizeRef.current, outer: item.rings[0].outerDisplayRadius(), body: item.body.scale.x,
        outerM: item.rings[0].model.profile!.outerM, radiusM: item.sourceRadiusMetres, metresPerUnit: linearMetresPerUnit })));
    };
    reportRingDisplay();
    const atmosphereRingCompositor = createAtmosphereRingCompositor(ringSystems, atmosphereShells, atmosphereDecks);
    const atmosphereOverlap = createAtmosphereOverlap(atmosphereShells,
      [...tracker.values()].filter(item => !item.symbolic).map(item => item.body), atmosphereDecks);
    if (import.meta.env.DEV) renderer.domElement.dataset.ringSystems = JSON.stringify([...ringModels.values()].map(model => ({
      id: model.hostId, kind: model.hostKind, drawn: model.rings.length, samples: model.profile?.samples ?? 0,
      meanTau: model.rings.map(r => +r.meanTau.toFixed(4)), compositions: model.rings.map(r => r.composition),
      issues: model.issues.map(i => i.kind), view: !!tracker.get(model.hostId)?.rings.length,
      shadow: !!tracker.get(model.hostId)?.rings[0]?.shadow
    })));
    if (import.meta.env.DEV) renderer.domElement.dataset.interactionScreen = JSON.stringify(interactionScreen.assessments.map(a =>
      ({ key: a.key, regime: a.regime, confidence: a.confidence, visual: a.visual?.kind ?? null, fill: a.primary?.fillScreening ?? null })));
    let interactionReport = '';
    let windReport = '';
    // Seventh pass B1: which bodies a hole shows only through its lensed images (lensZoneSelection: real centre
    // depth, strong-lensing zone). Taken bodies are not drawn directly; the body pass shows them through the
    // lensed view. Every other body keeps its direct image and is not in that view, so no second copy appears.
    const lensHidden: SceneObject[] = [], lensZoneBodies: SceneObject[] = [];
    const lensInclude: { object: THREE.Object3D; position: THREE.Vector3; radius: number; detail: number }[] = [];
    // Eighth pass B1: magnification of each body shown only through a lens this frame (its level of detail
    // follows the size of its lensed image on screen, not of its hidden direct image).
    const lensDetail = new Map<SceneObject, number>();
    const lensCandidatesNow: SceneObject[] = [], lensInputs: LensBodyInput[] = [];
    let lensReport = '';
    const occludeCamera = new THREE.Vector3(), occludeBody = new THREE.Vector3();
    const lensClassify = (host: SceneObject, lens: BlackHoleLens) => {
      lensZoneBodies.length = 0; lensInclude.length = 0; lensCandidatesNow.length = 0; lensInputs.length = 0;
      camera.getWorldPosition(occludeCamera);
      for (const other of tracker.values()) {
        if (other === host || !other.group.visible || !other.body.visible) continue;
        other.body.getWorldPosition(occludeBody);
        lensCandidatesNow.push(other);
        lensInputs.push({ x: occludeBody.x, y: occludeBody.y, z: occludeBody.z, radius: other.body.scale.x,
          ringReach: Math.max(0, ...other.rings.map(ring => ring.outerDisplayRadius())), belts: other.belts.length > 0 });
      }
      const selection = lensZoneSelection(occludeCamera, lensCenter, lens.extent, lens.einsteinImpact, lens.shadowRadius, lensInputs);
      const focal = focalLengthPx(Math.abs(camera.projectionMatrix.elements[5]), renderer.domElement.height / renderer.getPixelRatio());
      let strongest = 1;
      selection.taken.forEach((index, k) => {
        const item = lensCandidatesNow[index], detail = selection.magnification[k] ?? 1;
        lensZoneBodies.push(item);
        lensDetail.set(item, Math.max(lensDetail.get(item) ?? 1, detail));
        strongest = Math.max(strongest, detail);
        // Before the capture, so the lensed view already has the magnified level.
        const level = applySphereLevel(item.body.userData.bodyId as number, item, camera, focal, lensDetail.get(item));
        lensInclude.push({ object: item.group, position: new THREE.Vector3(lensInputs[index].x, lensInputs[index].y, lensInputs[index].z), radius: item.body.scale.x, detail: level });
      });
      lens.setZone(selection.zone, camera, strongest);
      lens.setSourceDistance(selection.source);
    };
    const lensCenter = new THREE.Vector3(), otherStar = new THREE.Vector3(), envCenter = new THREE.Vector3(), lineCenter = new THREE.Vector3(), focusProbe = new THREE.Vector3();

    // A belt cluster is a separate journal Scan entry; it refers to the
    // parent's named belt rather than having an independently known position.
    const beltClusters = new Map<number, { hostId: number; belt: BeltView }>();
    for (const node of tree.nodes.values()) {
      if (!isAsteroidBeltCluster(node) || node.parentId === null) continue;
      const name = beltNameForCluster(node.name)?.toLowerCase();
      if (!name) continue;
      const belt = tracker.get(node.parentId)?.belts.find(
        item => item.belt.name.toLowerCase() === name);
      if (belt) beltClusters.set(node.id, { hostId: node.parentId, belt });
    }

    // Keep the timeline through a system refresh and renderer reconstruction.
    let clock = simulatedUtcRef.current;
    prev = performance.now();
    // Phase D: redraw pacing (average 30 fps on any refresh rate, see renderPacing.ts).
    let renderDue = 0;
    let latestClockReport = 0;
    let pendingMotionMs = 0;
    let rafId = 0;

    // Labels are viewport-space controls, not larger planet meshes. A known
    // orbital position stays usable even when REAL size makes the sphere tiny
    // or its physical radius is unknown. Never invent belt-cluster positions.
    const labelLayer = document.createElement('div');
    labelLayer.className = 'scene-label-layer';
    const syncLabelVisibility = () => {
      labelLayer.hidden = !showingMap && !bodyLabelsRef.current;
      labelLayer.classList.toggle('map-labels-off', showingMap && !bodyLabelsRef.current);
    };
    syncLabelVisibility();
    element.appendChild(labelLayer);
    // The label text size follows the Interface text size (the root's
    // data-text-size attribute). Re-read the computed size only when that attribute
    // changes, so the per-frame label layout does not force a style recalculation.
    let labelFontKey: string | null | undefined;
    let labelFontPx = 12;
    const currentLabelFontPx = () => {
      const key = document.documentElement.getAttribute('data-text-size');
      if (key !== labelFontKey) {
        labelFontKey = key;
        const px = Number.parseFloat(getComputedStyle(labelLayer).fontSize);
        if (Number.isFinite(px) && px > 0) labelFontPx = px;
      }
      return labelFontPx;
    };
    // Package E performance correction: subtle, non-blocking status while a
    // new view is prepared (programs/uploads; previous frame still shown) or
    // its procedural surfaces are still being generated by workers. Shown
    // only after a short delay so quick transitions never flash it.
    const statusBadge = document.createElement('div');
    statusBadge.className = 'scene-preparing';
    statusBadge.setAttribute('role', 'status');
    statusBadge.hidden = true;
    element.appendChild(statusBadge);
    let statusText = '';
    const statusSince = performance.now();
    const cloudViewPosition = new THREE.Vector3();
    const updateCloudVisibility = (view: THREE.Camera, map: boolean) => {
      if (!map) view.updateMatrixWorld();
      const [xScale, yScale] = [Math.abs(view.projectionMatrix.elements[0]), Math.abs(view.projectionMatrix.elements[5])];
      const projection = focalLengthPx(yScale, renderer.domElement.height / renderer.getPixelRatio());
      for (const [id, shell] of resolvedClouds) {
        const item = tracker.get(id)!;
        // Eighth pass B1: a body shown only through a black hole's lens (its group hidden for this draw) keeps
        // its clouds, resolved from its magnified size (it lost them before, so the next capture had none).
        const lensed = lensDetail.get(item);
        if (map || !item.body.visible || (!item.group.visible && lensed === undefined)) {
          shell.setResolved(false);
          continue;
        }
        item.body.getWorldPosition(cloudViewPosition).applyMatrix4(view.matrixWorldInverse);
        const depth = -cloudViewPosition.z;
        const radius = item.body.scale.x * shell.radius;
        const inView = Math.abs(cloudViewPosition.x) * xScale <= depth + radius * xScale &&
          Math.abs(cloudViewPosition.y) * yScale <= depth + radius * yScale;
        // Do not request expensive cloud detail solely due to visibility assistance.
        const projectedRadius = projectedRadiusPx(item.baselineRadius * shell.radius, depth, projection) * (lensed ?? 1);
        const threshold = shell.group.visible ? 7 : 10;
        shell.setResolved(inView && projectedRadius >= threshold);
      }
    };
    // Fourth pass B1: per-body sphere level from the projected radius (same projection as the cloud
    // LOD). Geometry swaps reuse the programs (identical attribute layout).
    const sphereLevelPosition = new THREE.Vector3();
    /** Level for one body; eighth pass B1: a lensed body's level follows its MAGNIFIED size (`detail`). */
    const applySphereLevel = (id: number, item: SceneObject, view: THREE.Camera, focal: number, detail = 1): number => {
      if (item.symbolic || !item.body.visible || !sphereLevels.includes(item.body.geometry as THREE.SphereGeometry)) return -1;
      item.body.getWorldPosition(sphereLevelPosition).applyMatrix4(view.matrixWorldInverse);
      const depth = Math.max(-sphereLevelPosition.z, item.body.scale.x * 1.001);
      const level = sphereLevelFor(projectedRadiusPx(item.body.scale.x, depth, focal) * detail, sphereLevelOf.get(id) ?? null);
      sphereLevelOf.set(id, level);
      if (item.body.geometry !== sphereLevels[level]) item.body.geometry = sphereLevels[level];
      return level;
    };
    const updateSphereLevels = (view: THREE.Camera) => {
      const focal = focalLengthPx(Math.abs(view.projectionMatrix.elements[5]), renderer.domElement.height / renderer.getPixelRatio());
      for (const [id, item] of tracker) applySphereLevel(id, item, view, focal, lensDetail.get(item) ?? 1);
    };
    // Closer zoom for STARS only. The closest
    // approach is set from the star's own granule size (illustrative physical cells per radius, the
    // shader's fine-cell scale) so cells reach ~10 px (the close end of the owner's 8-10 px) at the minimum altitude, never closer than 1.5 %
    // of the radius and never less approachable than the former 1.2 R limit (0.2 R altitude). Zoom
    // speed scales with the ALTITUDE above the surface, and the near plane follows the altitude, so
    // the camera never clips through the photosphere. Planets, black holes and neutron stars keep
    // their existing limits.
    const STAR_SURFACE_FLOOR = 0.015, STAR_DEFAULT_ALTITUDE = 0.2, GRANULE_TARGET_PX = 10;
    const starScale = new THREE.Vector3(), starCentre = new THREE.Vector3(), starOffset = new THREE.Vector3();
    const trackedStar = (): { id: number; radius: number; centre: THREE.Vector3; minAltitude: number } | null => {
      if (trackedId === null || showingMap) return null;
      const item = tracker.get(trackedId), node = tree.nodes.get(trackedId);
      const starType = typeof node?.scan?.StarType === 'string' ? node.scan.StarType : '';
      if (!item || item.symbolic || !item.body.visible || node?.kind !== 'Star' || ['H', 'SupermassiveBlackHole', 'N'].includes(starType)) return null;
      const radius = item.body.getWorldScale(starScale).x;
      if (!(radius > 0)) return null;
      item.body.getWorldPosition(starCentre);
      const profile = stellarUpdates.get(trackedId)?.activity?.profile ?? null;
      const cells = profile && (profile.regime === 'convective' || profile.regime === 'evolved-cool') ? profile.convection.cellsPerRadius : 0;
      const focal = focalLengthPx(camera.projectionMatrix.elements[5], renderer.domElement.height / renderer.getPixelRatio());
      const granule = cells > 0 && focal > 0 ? focal / (GRANULE_TARGET_PX * cells) : STAR_DEFAULT_ALTITUDE;
      return { id: trackedId, radius, centre: starCentre, minAltitude: radius * THREE.MathUtils.clamp(granule, STAR_SURFACE_FLOOR, STAR_DEFAULT_ALTITUDE) };
    };
    /** Keeps the camera outside a tracked star (hard floor) and the near plane inside the altitude. */
    const enforceStarSurface = () => {
      const star = trackedStar();
      if (!star) return;
      starOffset.copy(camera.position).sub(star.centre);
      const floor = star.radius * (1 + STAR_SURFACE_FLOOR);
      if (starOffset.length() < floor) camera.position.copy(star.centre).addScaledVector(starOffset.normalize(), floor);
      const altitude = camera.position.distanceTo(star.centre) - star.radius;
      const near = THREE.MathUtils.clamp(altitude * 0.25, 1e-10, 0.1);
      if (camera.near > near * 1.0001 || (camera.near < near * 0.5 && camera.near < 0.1)) { camera.near = near; camera.updateProjectionMatrix(); }
      if (import.meta.env.DEV) renderer.domElement.dataset.starApproach = JSON.stringify({ id: star.id,
        altitudeR: +(altitude / star.radius).toPrecision(4), minAltitudeR: +(star.minAltitude / star.radius).toPrecision(4), near: camera.near });
    };
    const pendingClouds = () => terrainShells.filter(shell => shell.generating()).length;
    const updateStatus = (now: number, uploadsPending: boolean) => {
      let text = '';
      if (!ready || uploadsPending) text = now - statusSince > 300 ? 'Preparing view…' : '';
      else {
        const pending = [...textures.values()].filter(t => t.userData.stellarState === 'generating' || t.userData.gasState === 'generating').length
          + [...terrains.values()].filter(t => t.state() === 'generating').length + pendingClouds();
        text = pending ? 'Generating surfaces · ' + pending : '';
      }
      if (text === statusText) return;
      statusText = text;
      statusBadge.textContent = text;
      statusBadge.hidden = text === '';
    };
    const labelButtons = new Map<number, HTMLButtonElement>();
    /** Body id of the label button under `target`, if any (never a guessed one). */
    const labelIdAt = (target: EventTarget | null): number | null => {
      if (!(target instanceof Element)) return null;
      const button = target.closest<HTMLButtonElement>('button[data-body-id]');
      if (!button || !labelLayer.contains(button)) return null;
      const id = Number(button.dataset.bodyId);
      return Number.isSafeInteger(id) ? id : null;
    };
    // M5 Package B (ORR-036): pointer presses on labels propagate to the
    // shared host like any canvas press (so a drag starting on a label still
    // rotates/pans the camera); the host's down/up handlers below activate
    // the pressed label on a short primary click (`labelActivation`). Only
    // keyboard activation (Enter/Space: a click with detail 0) is handled
    // here, so a mouse click can never select twice.
    const keyboardActivateLabel = (event: MouseEvent) => {
      if (event.detail !== 0) return;
      const id = labelIdAt(event.target);
      if (id !== null) activateBody(id);
    };
    labelLayer.addEventListener('click', keyboardActivateLabel);

    const projected = new THREE.Vector3();
    const toCamera = new THREE.Vector3();
    const mapLabelPoint = new THREE.Vector3();
    const forward = new THREE.Vector3();
    const updateBodyLabels = () => {
      if (showingMap ? !mapLabelsDirty : !bodyLabelsRef.current) return;
      mapLabelsDirty = false;
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width <= 0 || height <= 0) return;
      const labelCamera = showingMap ? mapView!.camera : camera;
      labelCamera.updateMatrixWorld();
      labelCamera.getWorldDirection(forward);
      const candidates: SceneLabelCandidate[] = [];
      const quietBrackets: SceneLabelCandidate[] = [];
      let selectedBracket: { label: SceneLabelCandidate; alternateY: number } | undefined;
      const mapEmblems: SceneLabelBounds[] = [];
      const fontPx = currentLabelFontPx();
      const disclosure = showingMap ? element.parentElement?.querySelector('#system-map-disclosure') : null;
      const note = disclosure?.getBoundingClientRect();
      const viewport = note && element.getBoundingClientRect();
      const noteBounds = note && viewport ? {
        left: note.left - viewport.left, right: note.right - viewport.left,
        top: note.top - viewport.top, bottom: note.bottom - viewport.top
      } : null;
      if (noteBounds) mapEmblems.push(noteBounds);
      const opaqueBodies = showingMap ? [] : [...tracker.entries()].filter(([, body]) =>
        !body.symbolic && body.group.visible && body.body.visible && body.body.scale.x > 0);
      // Camera-space tests need WORLD positions (the hierarchy is rotated by systemFrame).
      const world = new Map<number, THREE.Vector3>();
      if (!showingMap) for (const [id, item] of tracker) if (item.group.visible) world.set(id, worldOf(item));
      const mapUnitsToPixels = showingMap ? height / mapView!.pose().height : 0;
      const mapEntries = showingMap ? mapView!.layout.entries : undefined;
      const labelIds = mapEntries?.keys() ?? world.keys();
      for (const id of labelIds) {
        const node = tree.nodes.get(id)!;
        const mapEntry = mapEntries?.get(id);
        if (!mapEntry && node.inferred) continue;
        const position = mapEntry
          ? mapLabelPoint.set(mapEntry.x, mapEntry.y, 0).applyQuaternion(frameQuat) : world.get(id)!;
        // Body labels are DOM controls and bypass WebGL's depth buffer.
        // Avoid showing a planet name through an opaque foreground sphere.
        if (opaqueBodies.some(([otherId, other]) =>
          otherId !== id && sphereOccludesBody(
            camera.position, position, world.get(otherId)!,
            other.body.scale.x
          )
        )) continue;
        const depth = toCamera.copy(position).sub(labelCamera.position).dot(forward);
        if (depth <= labelCamera.near || depth >= labelCamera.far) continue;
        projected.copy(position).project(labelCamera);
        if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y) ||
            projected.z < -1 || projected.z > 1) continue;
        const x = (projected.x + 1) * width / 2;
        const y = (1 - projected.y) * height / 2;
        const radius = mapEntry ? mapEntry.extent * mapUnitsToPixels : 0;
        if (mapEntry && x + radius >= 0 && x - radius <= width) {
          mapEmblems.push({ left: x - radius, right: x + radius, top: y - radius, bottom: y + radius });
        }
        // Offset marker labels face away from their connector. Nested
        // planetary markers receive their incoming link from above.
        const mapParent = mapEntry?.junction && mapEntry.parentId !== null ? mapEntries?.get(mapEntry.parentId) : undefined;
        const labelAbove = mapEntry?.junction && (mapEntry.axis === 'down' || !mapParent?.junction);
        const selected = selectedRef.current === id;
        const labelOffset = mapEntry ? (labelAbove ? -1 : 1) * (radius + 1.25 * fontPx) : 0;
        const label: SceneLabelCandidate = {
          id, name: mapEntry ? systemMapLabel(node, tree.name, tree)
            : node.kind === 'Barycentre' ? bodyDesignation(tree, node).short : sceneBodyName(node.name, tree.name),
          x, y: y + labelOffset,
          centered: showingMap, depth, selected,
          star: node.kind === 'Star'
        };
        // A map label already carries the mark; the orrery's is added here,
        // before layout, so the label box estimate includes it.
        if (!mapEntry) label.name = systemMapMark(node) + label.name;
        if (mapEntry?.junction) {
          if (selected) selectedBracket = { label, alternateY: y - labelOffset };
          else quietBrackets.push(label);
        } else candidates.push(label);
      }
      if (selectedBracket) {
        // Tight tiers can leave only one side of an anchor clear of bodies.
        const { label, alternateY } = selectedBracket;
        const fits = layoutSceneLabels([label], width, height, 1, mapEmblems, fontPx).length;
        candidates.push(fits ? label : { ...label, y: alternateY });
      }
      const placements = layoutSceneLabels(candidates, width, height, undefined, mapEmblems, fontPx);
      // A bracket can receive keyboard focus without a permanent caption.
      placements.push(...layoutSceneLabels(quietBrackets, width, height, undefined, noteBounds ? [noteBounds] : [], fontPx));
      const visible = new Set(placements.map(item => item.id));
      for (const [id, button] of labelButtons) {
        if (!visible.has(id)) {
          button.remove();
          labelButtons.delete(id);
        }
      }
      for (const item of placements) {
        let button = labelButtons.get(item.id);
        if (!button) {
          button = document.createElement('button');
          button.type = 'button';
          button.className = 'scene-body-label';
          button.dataset.bodyId = String(item.id);
          const titled = tree.nodes.get(item.id);
          button.title = titled ? (titled.kind === 'Barycentre' ? bodyDesignation(tree, titled).full : titled.name) : item.name;
          if (titled) button.title += systemMapSourceNote(titled).title;
          const name = document.createElement('span');
          name.className = 'scene-body-label-text';
          name.textContent = item.name;
          button.appendChild(name);
          labelLayer.appendChild(button);
          labelButtons.set(item.id, button);
        }
        const mapIncomplete = showingMap && mapView?.layout.entries.get(item.id)?.incomplete === true;
        const node = tree.nodes.get(item.id)!;
        const spokenName = showingMap ? systemMapName(node, tree.name, tree)
          : node.kind === 'Barycentre' ? bodyDesignation(tree, node).short : node.name;
        const label = (node.inferred ? 'Focus ' : 'Select ') + spokenName +
          systemMapSourceNote(node).spoken +
          (mapIncomplete ? '. Incomplete journal data.' : '');
        if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
        button.classList.toggle('map-incomplete', mapIncomplete);
        button.classList.toggle('map-bracket-label', mapEntries?.get(item.id)?.junction != null);
        button.classList.toggle('selected', item.selected);
        button.classList.toggle('is-star', item.star);
        button.classList.toggle('to-left', item.side === 'left');
        button.classList.toggle('map-centered', item.side === 'center');
        button.style.left = item.x.toFixed(1) + 'px';
        button.style.top = item.y.toFixed(1) + 'px';
      }
    };
    // NLIPS uses existing surface/atmosphere transforms and ring-group scale.
    // The ring compositor already converts local inverse mapping to world
    // scale. No ring geometry rebuild, texture bake, or physical data change.
    const adaptiveItems = new Set<SceneObject>();
    const adaptWorldPosition = new THREE.Vector3();
    const setAdaptiveFactor = (item: SceneObject, factor: number) => {
      const radius = item.baselineRadius * factor;
      if (item.body.scale.x !== radius) item.body.scale.setScalar(radius);
      for (const ring of item.rings) if (ring.group.scale.x !== factor) ring.group.scale.setScalar(factor);
    };
    const resetAdaptiveSizes = () => {
      for (const item of adaptiveItems) setAdaptiveFactor(item, 1);
      adaptiveItems.clear();
    };
    const applyAdaptiveSizes = () => {
      if (!adaptiveRef.current || showingMap || tracker.size > MAX_ADAPTIVE_BODIES) {
        resetAdaptiveSizes();
        return;
      }
      const height = renderer.domElement.height / renderer.getPixelRatio();
      const py = Math.abs(camera.projectionMatrix.elements[5]);
      const focal = focalLengthPx(py, height);
      if (!focal) { resetAdaptiveSizes(); return; }
      const calibration = adaptiveCalibrationRef.current;
      const entries: SpaciousExtent[] = [];
      const items: SceneObject[] = [];
      for (const [id, item] of tracker) {
        if (!item.group.visible || !item.body.visible || item.geometryMarker || !(item.baselineRadius > 0)) continue;
        const atmosphere = eclipseBounds.get(id)?.atmosphere ?? 1;
        const extent = Math.max(item.baselineRadius * Math.max(1, atmosphere),
          ...item.rings.map(ring => ring.outerDisplayRadius()));
        // Radial distance is invariant under pure changes of viewing direction.
        // Include off-screen and rearward bodies in the same clearance budget.
        const distance = worldOf(item, adaptWorldPosition).distanceTo(camera.position);
        // Keep stellar effects/lensing and sparse asteroid-belt hosts at their
        // established baseline. Missing radii are locators, not evidence to
        // adapt. Eligible planets include moons and, by owner decision
        // (2026-12-16), planets at illustrative (schematic)
        // positions: size comes from the recorded radius and clearance from
        // the drawn neighbours; lighting and eclipses never read it.
        const eligible = tree.nodes.get(id)?.kind === 'Planet' && item.sourceRadiusMetres !== null &&
          !item.symbolic && !item.belts.length;
        const cameraLimit = eligible ? adaptiveCameraLimit(extent, distance, camera.near) : 1;
        const requested = eligible ? Math.min(adaptiveRadiusFactor(item.baselineRadius, distance, focal, calibration), cameraLimit) : 1;
        const maximum = eligible ? Math.min(spaciousRadiusFactor(item.baselineRadius, distance, focal, calibration), cameraLimit) : 1;
        entries.push({ x: item.group.position.x, y: item.group.position.y, z: item.group.position.z, extent, requested, maximum });
        items.push(item);
      }
      const factors = spaciousClearanceFactors(entries);
      // Restore stale scales, including hidden bodies after a seek or scan.
      // No repeated reset/reapply writes to unchanged mesh transforms.
      const next = new Set<SceneObject>();
      for (let i = 0; i < items.length; i++) {
        const factor = factors[i];
        if (factor === 1) continue;
        const item = items[i];
        setAdaptiveFactor(item, factor);
        next.add(item);
      }
      for (const item of adaptiveItems) if (!next.has(item)) setAdaptiveFactor(item, 1);
      adaptiveItems.clear();
      for (const item of next) adaptiveItems.add(item);
    };
    const draw = () => {
      applyAdaptiveSizes();
      const activeMap = showingMap ? mapView : undefined;
      const activeCamera = activeMap?.camera ?? camera;
      const stellarDisplay = currentStellarDisplay();
      for (const update of stellarUpdates.values()) update(clock, warpRef.current, stellarDisplay);
      const crossingDisks: { center: THREE.Vector3; radius: number }[] = [];
      // Displayed star positions this frame (stars only; hidden = unknown phase).
      const starPositions = new Map<number, { x: number; y: number; z: number } | null>();
      if (environmentLimits.size) for (const [otherId, other] of tracker) {
        if (tree.nodes.get(otherId)?.kind !== 'Star' || !other.group.visible) continue;
        other.group.getWorldPosition(otherStar);
        starPositions.set(otherId, { x: otherStar.x, y: otherStar.y, z: otherStar.z });
      }
      for (const [id, limits] of environmentLimits) {
        const item = tracker.get(id), effects = stellarEffects.get(id);
        if (!item || !effects?.environment) continue;
        item.group.getWorldPosition(envCenter);
        // Room in displayed stellar radii, bounded by the innermost child orbit
        // and kept well clear of every other displayed star (shared domain rule).
        // Item 13: attached atmospheres/winds end at the stagnation surface or Roche radius; disks/dust keep 45 %.
        const attached = effects.environment.innerRadius <= 1;
        const room = environmentRoom(tree, id, item.body.scale.x, modeRef.current, limits, starPositions, displayName,
          attached ? otherId => attachedRoomFraction(tree, id, otherId, clock) : undefined);
        const displayed = Math.max(item.body.scale.x, 1e-12);
        // Owner-approved LOG/EXAG convention: compressed LOG planetary spacing
        // leaves no room beside an EXAG star, so the disk may cross orbit paths.
        const allowOrbitCrossing = modeRef.current === 'logarithmic' && sizeRef.current === 'exaggerated';
        const fit = fitEnvironmentInDisplay(effects.environment, room, allowOrbitCrossing);
        // Previous frame's projected size: drawn but sub-resolution is a
        // distinct, reported cause (never a silent hide).
        const drawn = fit.status === 'full' || fit.status === 'compressed' || fit.status === 'trimmed';
        if (drawn && effects.environmentPixels < ENVIRONMENT_MIN_PIXELS) fit.unresolved = true;
        effects.setEnvironmentFit(fit);
        environmentFits[id] = fit;
        if (fit.crossesOrbits) crossingDisks.push({ center: envCenter.clone(), radius: fit.visibleOuter * displayed });
      }
      // Any orbit path whose displayed ring passes through a crossing disk
      // (the host's planets, other stars' orbits, a companion's planets) draws
      // after the disk at a stronger opacity so it stays readable: two
      // semi-transparent layers barely differ by order alone. Planets remain
      // opaque, depth-tested bodies either side of the disk.
      if (environmentLimits.size) for (const { line } of paths.values()) {
        const material = line.material as THREE.LineBasicMaterial;
        if (material instanceof THREE.LineDashedMaterial) continue;
        material.userData.baseOpacity ??= material.opacity;
        let crossed = false;
        if (crossingDisks.length && line.visible) {
          if (!line.geometry.boundingSphere) line.geometry.computeBoundingSphere();
          const ring = line.geometry.boundingSphere!;
          lineCenter.copy(ring.center).add(line.position).applyQuaternion(frameQuat);
          crossed = crossingDisks.some(disk => Math.abs(lineCenter.distanceTo(disk.center) - ring.radius) < disk.radius);
        }
        line.renderOrder = crossed ? 7 : 0;
        material.opacity = crossed ? Math.min(0.85, material.userData.baseOpacity * ORBIT_CROSSING_LINE_GAIN) : material.userData.baseOpacity;
      }
      // Report on change only (also once when empty, clearing stale notices).
      const summary = JSON.stringify(Object.entries(environmentFits).map(([id, fit]) => [id, fit.status, Math.round(fit.scale * 20), fit.limitedBy, !!fit.crossesOrbits, !!fit.unresolved]));
      if (summary !== reportedFits) {
        reportedFits = summary;
        renderer.domElement.dataset.environmentFit = JSON.stringify(environmentFits);
        onEnvironmentFitRef.current?.({ ...environmentFits });
      }
      // The displayed opaque bodies, for the proxy-drawn sight-line layers (shell, dust tube,
      // ray-marched volumes), which end each sight line at the first one (stellarGlow.ts).
      opaqueBodies.length = 0;
      for (const item of tracker.values()) {
        if (!item.group.visible || !item.body.visible || item.geometryMarker) continue;
        const slot = opaqueBodies.length;
        const entry = opaqueSlots[slot] ??= { position: new THREE.Vector3(), radius: 0, scale: new THREE.Vector3() };
        item.body.getWorldPosition(entry.position);
        entry.radius = item.body.getWorldScale(entry.scale).x;
        opaqueBodies.push(entry);
      }
      setOpaqueSpheres(scene, opaqueBodies, activeCamera);
      for (const [id, effects] of stellarEffects) effects.update(clock, warpRef.current, activeCamera, renderer.domElement.height / renderer.getPixelRatio(), 0, stellarDisplay, stellarUpdates.get(id)?.activity ?? null);
      if (import.meta.env.DEV) {
        // M5 Package C QA: neutron jet flow and pulsar-beam state per star.
        const neutrons = [...stellarEffects].map(([id, e]) => ({ id, state: e.neutronState() })).filter(n => n.state);
        if (neutrons.length) renderer.domElement.dataset.neutronEmission = JSON.stringify(neutrons);
      }
      if (windOverlay) windOverlay.update({
        enabled: !showingMap && interactionsRef.current, utcMs: clock, warp: warpRef.current, enhanced: stellarDisplay.enhanced,
        physicalScale: modeRef.current === 'linear' && sizeRef.current === 'real' && !adaptiveRef.current,
        bodies: id => {
          if (schematicLayout?.entries.has(id) || activeLayoutSource?.schematic?.entries.has(id)) return null;
          const item = tracker.get(id);
          return item ? { position: item.group.position, radius: item.body.visible ? item.body.scale.x : 0, visible: item.group.visible } : null;
        }
      });
      if (import.meta.env.DEV && windOverlay) {
        const report = JSON.stringify(windOverlay.state());
        if (report !== windReport) { windReport = report; renderer.domElement.dataset.windInteractions = report; }
      }
      if (interactionOverlay) {
        interactionOverlay.update({
          enabled: !showingMap && interactionsRef.current, utcMs: clock, warp: warpRef.current,
          physicalScale: modeRef.current === 'linear' && sizeRef.current === 'real' && !adaptiveRef.current,
          bodies: id => {
            if (schematicLayout?.entries.has(id) || activeLayoutSource?.schematic?.entries.has(id)) return null;
            const item = tracker.get(id);
            return item ? { position: item.group.position, radius: item.body.visible ? item.body.scale.x : 0, visible: item.group.visible } : null;
          }
        });
        if (import.meta.env.DEV) {
          const report = JSON.stringify(interactionOverlay.state());
          if (report !== interactionReport) { interactionReport = report; renderer.domElement.dataset.stellarInteractions = report; }
        }
      }
      lensDetail.clear();
      for (const [id, lens] of lenses) {
        const item = tracker.get(id);
        if (showingMap || !lensSky || !item || !item.group.visible || !item.body.visible ||
          schematicLayout?.entries.has(id) || activeLayoutSource?.schematic?.entries.has(id)) {
          lens.mesh.visible = false; continue;
        }
        item.body.getWorldPosition(lensCenter);
        const lensShown = lens.update(camera, lensCenter, item.body.scale.x * (lensShadowScale.get(id) ?? 1), renderer.domElement.height / renderer.getPixelRatio(), renderer.toneMappingExposure);
        // Capture only when the lens is resolved (>= 4 px Einstein radius); otherwise sky-only.
        // The cube holds only the system frame's bodies and is re-captured only when they move.
        if (lensShown && lens.einsteinPixels >= 4) {
          lensClassify(item, lens);
          const capture = () => lens.captureBodies(renderer, scene, systemFrame, camera, lensInclude);
          let bodyMode: boolean;
          // DEV QA, opt-in: a second timer query in the frame disturbs ANGLE's timing of the main pass (measured:
          // 0.05 -> 0.4 ms on an unchanged scene), so the capture is timed only when asked for.
          if (profiler && (window as unknown as { __orbitographerTimeLensCapture?: boolean }).__orbitographerTimeLensCapture) {
            bodyMode = profiler.measure(capture);
            renderer.domElement.dataset.lensCaptureFaces = String((Number(renderer.domElement.dataset.lensCaptureFaces) || 0) + lens.lastCaptureFaces);
          } else bodyMode = capture();
          if (bodyMode) for (const other of lensZoneBodies) if (!lensHidden.includes(other)) lensHidden.push(other);
        }
      }
      if (import.meta.env.DEV) {
        const report = JSON.stringify({ hidden: lensHidden.map(o => o.body.userData.bodyId), lenses: [...lenses].map(([id, l]) => ({ id, map: l.bodyMapSize, einsteinPx: +l.einsteinPixels.toFixed(1) })) });
        if (report !== lensReport) { lensReport = report; renderer.domElement.dataset.lensBodies = report; }
      }
      // Seventh pass B1: bodies behind a hole are shown only through its lensed images (restored after the draw).
      for (const hidden of lensHidden) hidden.group.visible = false;
      if (beltHosts.size) {
        const pixelRatio = renderer.getPixelRatio();
        for (const views of beltHosts.values()) for (const view of views) {
          if (view.group.visible) view.updateLod(activeCamera, renderer.domElement.height, pixelRatio);
        }
        if (import.meta.env.DEV) {
          const report = JSON.stringify([...beltHosts].map(([hostId, views]) => ({ hostId, belts: views.map(view => ({ ...view.report(), visible: view.group.visible })) })));
          if (report !== beltReport) { beltReport = report; renderer.domElement.dataset.beltSystems = report; }
        }
      }
      if (resolvedClouds.size) updateCloudVisibility(activeCamera, showingMap);
      if (!showingMap) updateSphereLevels(activeCamera);
      atmosphereOverlap?.(activeCamera, !showingMap);
      atmosphereRingCompositor?.update(activeCamera, !showingMap);
      if (activeMap) {
        // Render the existing angular sky with a perspective projection.
        // The orthographic bodies pan and zoom independently of the sky.
        renderer.render(activeMap.sky, activeMap.skyCamera);
        renderer.autoClear = false;
        renderer.clearDepth();
      }
      if (profiler) {
        profiler.render(scene, activeCamera);
        renderer.domElement.dataset.stellarReady = String([...textures.values()].every(t => t.userData.stellarState !== 'generating'));
        renderer.domElement.dataset.terrestrialReady = String([...terrains.values()].every(t => t.state() !== 'generating'));
        renderer.domElement.dataset.cloudCache = JSON.stringify(cloudCacheUsage());
        renderer.domElement.dataset.cloudBakesPending = String(pendingClouds());
        // Package E performance QA: worker bakes still outstanding for this scene.
        renderer.domElement.dataset.bakesPending = String([...textures.values()].filter(t => t.userData.stellarState === 'generating' || t.userData.gasState === 'generating').length
          + [...terrains.values()].filter(t => t.state() === 'generating').length + pendingClouds());
        // Pre-M6 QA: gas giants still showing only the flat placeholder (no preview or 2K map yet).
        renderer.domElement.dataset.gasBackends = JSON.stringify([...textures.values()].filter(t => t.userData.gasState !== undefined).map(t => ({state:t.userData.gasState,backend:t.userData.gasBackend ?? 'pending',preview:!!t.userData.gasPreview})));
        renderer.domElement.dataset.gasUnshown = String([...textures.values()].filter(t => t.userData.gasState === 'generating' && !t.userData.gasPreview).length);
      } else renderer.render(scene, activeCamera);
      for (const hidden of lensHidden) hidden.group.visible = true;
      lensHidden.length = 0;
      renderer.autoClear = true;
      updateBodyLabels();
      if (!showingMap) gizmo.draw(camera.quaternion);
      if (import.meta.env.DEV) {
        renderer.domElement.dataset.mapState = activeMap ? JSON.stringify({ ...activeMap.pose(), nodes: activeMap.layout.entries.size }) : '';
        // UI-06 QA: count only the Orrery markers and update the diagnostic when visibility changes.
        if (geometryMarkers) {
          let visible = 0;
          if (!showingMap) for (const marker of geometryMarkers) if (marker.visible) visible++;
          if (visible !== reportedMarkers) {
            renderer.domElement.dataset.geometryMarkers = JSON.stringify({ total: geometryMarkers.length, visible });
            reportedMarkers = visible;
          }
        }
        // DEV-only native QA hook (absent from production builds): the exact
        // camera pose and follow/flight state, to verify inspect-vs-focus.
        renderer.domElement.dataset.cameraState = JSON.stringify({
          position: camera.position.toArray(), target: navigation.target.toArray(), trackedId,
          trackedGroup: trackedGroup?.id ?? null,
          flight: cameraFlight ? cameraFlight.bodyId ?? 'overview' : null,
          up: new THREE.Vector3().copy(CAMERA_UP).applyQuaternion(camera.quaternion).toArray(),
          quaternion: camera.quaternion.toArray(), pole: pole.toArray(), rotationMode,
          orientationMotion: orientationMotion?.reason ?? null,
          near: camera.near, far: camera.far, fov: camera.fov, overviewArrivals,
          // M5 Package E (ORR-086) QA: normalised device coordinates of every
          // positioned body centre (Fit System framing checks).
          // Pre-M6 Stage 4 QA: world centre and displayed radius (scene units)
          // appended, for native EXAG overlap checks. Last: the drawn extent (disc, glow halo,
          // stellar effects; scene units), so sky checks can mask each body.
          bodies: [...tracker].filter(([, item]) => item.group.visible).map(([id, item]) => {
            const world = worldOf(item), ndc = world.clone().project(activeCamera);
            const halo = item.glow?.visible ? Math.max(item.glow.scale.x, item.glow.scale.y) / 2 : 0;
            const effects = stellarEffects.get(id);
            const extent = Math.max(item.body.visible ? item.body.scale.x : 0, halo,
              effects?.group.visible ? item.body.scale.x * effects.extent : 0);
            return [id, +ndc.x.toFixed(4), +ndc.y.toFixed(4), +ndc.z.toFixed(6),
              ...world.toArray().map(v => +v.toPrecision(9)), +item.body.scale.x.toPrecision(6), +extent.toPrecision(6)];
          })
        });
      }
    };
    const updatePositions = (followSelection = true) => {
      // Include every star and planet: the previous subset skipped all
      // terrestrial worlds and only spun gas giants / supported stars.
      for (const [id, item] of tracker) {
        const spin = spinFrames.get(id);
        if (spin && !item.symbolic) setSceneSpin(item.body.quaternion, spin, tree.nodes.get(id)!.scan, clock);
      }
      if (physicalLights.size || starRingViews.size || beltHosts.size || ultracoolBodies.size) {
        // PHYSICAL metre geometry at the simulated UTC: independent of
        // LOG/REAL distances, EXAG radii, layout easing and the camera.
        // Exact relative frames, plus labelled illustrative
        // estimates ONLY in Exploration and never under Recorded Data Only.
        // `physical` stays the strict absolute solution (eclipses, forecasts).
        const estimates = planetDisplayRef.current === 'exploration' && estimatedLightingRef.current;
        const geometry = lightingGeometryAt(tree, clock, { estimates });
        const physical = geometry.physical;
        const lightingExposure = systemLightingExposure(tree, estimates);
        for (const [id, view] of starRingViews) {
          const illumination = computeSystemIllumination(tree, clock, id, geometry);
          const lit = starRingLights(tree, illumination, view.model, lightingExposure);
          const ringMode = schematicLayout?.entries.has(id) ? 'exploration' : planetDisplayRef.current;
          // M5: world light directions rotate with the system frame (n.L preserved).
          view.updateLights(sceneLightSet(planetaryDisplay(lit.set, ringMode)), null, lit.hostLight);
        }
        // M3 Priority 8: belts use the same per-star physical inputs; the
        // host star is evaluated per particle at its physical radius.
        const exploration = planetDisplayRef.current === 'exploration';
        for (const [id, views] of beltHosts) {
          const illumination = computeSystemIllumination(tree, clock, id, geometry);
          for (const view of views) {
            const inputs = beltLightInputs(tree, illumination, id, lightingExposure,
              Math.sqrt(view.belt.innerM * view.belt.outerM));
            // Other-star directions are world-space uniforms; the host's own
            // light is derived per particle from modelMatrix (already rotated).
            view.updateLights({ ...inputs, others: inputs.others.map(l => ({ ...l, direction: toWorld(l.direction) })) }, exploration || schematicLayout?.entries.has(id) === true);
            // M3 P8: illustrative Keplerian particle phases from the shared UTC.
            view.updateTime(clock);
          }
        }
        // M5 Package D: companion starlight on L/T/Y dwarfs (never their own
        // light), same physical positions/UTC and world rotation as planets.
        const ultracoolReport: unknown[] = [];
        for (const [id, dwarf] of ultracoolBodies) {
          const lit = ultracoolLighting(tree, clock, id, dwarf.family, dwarf.temperatureK, lightingExposure, geometry);
          dwarf.update.updateLights(sceneLightSet(lit.set));
          if (lightingDiagnostics) ultracoolReport.push(ultracoolSummary(id, lit));
        }
        const summary: unknown[] = [];
        const eclipseReport: unknown[] = [];
        // ORR-089: occluders from the SAME physical solve (never LOG/EXAG).
        // DEV-only native A/B hook: data-eclipse-review="off" draws the same
        // frame without eclipses (absent from production builds).
        // Low: no eclipse solve (the shader term stays uniform-gated at zero occluders).
        const occluders = !plan.eclipses || (import.meta.env.DEV && renderer.domElement.dataset.eclipseReview === 'off') ? null : eclipseBodies(tree, physical);
        for (const [id, update] of physicalLights) {
          const illumination = computeSystemIllumination(tree, clock, id, geometry);
          const bounds = eclipseBounds.get(id);
          // A receiver outside the absolute frame uses the occluders of its own
          // EXACT frame; estimated geometry never casts a shadow.
          const set = withEclipses(planetaryDisplay(displayLightSet(illumination, lightingExposure), planetDisplayRef.current),
            id, occluders && !physical.get(id) ? eclipseBodiesFor(tree, geometry, id) : occluders, bounds?.solidAndRings, bounds?.atmosphere);
          update(sceneLightSet(set));
          if (lightingDiagnostics) summary.push(lightingSummary(illumination, set));
          if (lightingDiagnostics && set.eclipse) eclipseReport.push({ id, occluders: set.eclipse.occluders.map(o => o.id),
            masks: set.eclipse.masks, dropped: set.eclipse.dropped, events: eclipseEvents(set.eclipse) });
        }
        if (lightingDiagnostics && (warpRef.current === 0 || performance.now() - lightingReportedAt > 250)) {
          lightingReportedAt = performance.now();
          renderer.domElement.dataset.physicalLighting = JSON.stringify({ utcMs: clock, exposure: lightingExposure, bodies: summary });
          renderer.domElement.dataset.ultracoolLighting = JSON.stringify({ utcMs: clock, bodies: ultracoolReport });
          renderer.domElement.dataset.eclipses = JSON.stringify({ utcMs: clock, receivers: eclipseReport });
          renderer.domElement.dataset.planetDisplayMode = planetDisplayRef.current;
        }
      }
      if (showingMap) { updateScienceOverlay(new Map(), false); return; }
      const trackedBefore = followSelection && cameraFlight === null && trackedId !== null
        ? tracker.get(trackedId)?.group.position.clone() : null;
      const groupBefore = followSelection && cameraFlight === null && trackedGroup ? groupCentre(trackedGroup.members) : null;
      const finalPositions = displayPositionsAt(
        tree, clock, modeRef.current, linearMetresPerUnit, scaleContext, schematicLayout);
      const positions = activeLayoutSource
        ? blendHierarchyPositions(tree,
            projectedPositions(activeLayoutSource, clock), finalPositions, layoutAlpha)
        : finalPositions;
      for (const [id, item] of tracker) {
        const point = positions.get(id);
        if (!point) { item.group.visible = false; continue; }
        // UI-06: construction markers follow the Orbit lines setting.
        item.group.visible = !item.geometryMarker || orbitLinesRef.current;
        addVec(item.group.position, point);
      }
      if (trackedBefore && trackedId !== null) {
        const tracked = tracker.get(trackedId);
        if (tracked?.group.visible) {
          // Local-frame displacement -> world (camera) displacement.
          const shift = tracked.group.position.clone().sub(trackedBefore).applyQuaternion(frameQuat);
          camera.position.add(shift);
          navigation.target.add(shift);
        }
      }
      enforceStarSurface();
      if (groupBefore && trackedGroup) {
        const after = groupCentre(trackedGroup.members);
        if (after) {
          const shift = after.sub(groupBefore).applyQuaternion(frameQuat);
          camera.position.add(shift);
          navigation.target.add(shift);
        }
      }
      for (const { line, parentId } of paths.values()) {
        const point = parentId !== null ? positions.get(parentId) : { x: 0, y: 0, z: 0 };
        line.visible = !!point && orbitLinesRef.current;
        if (point) addVec(line.position, point);
      }
      updateScienceOverlay(positions, true);
    };
    // Only the focused body's curve is refined to the highest level. Other
    // paths remain adaptive, rather than allocating 4096 vertices per moon.
    const precisionIds = (selected: number | null) => {
      const ids = new Set<number>();
      if (selected !== null) ids.add(selected);
      const pair = precisionPairRef.current;
      if (pair) {
        ids.add(pair.bodyAId);
        ids.add(pair.bodyBId);
      }
      return ids;
    };
    let detailedOrbitIds = precisionIds(selectedRef.current);
    const rebuildOrbit = (id: number, detailed: boolean) => {
      const item = paths.get(id);
      const node = tree.nodes.get(id);
      if (!item || !node) return;
      const { geometry, parentId } = orbitPath(node, schematicLayout);
      if (!geometry) return;
      const old = item.line.geometry;
      const steps = orbitPathSegments(
        geometry, numberField(node.scan, 'Radius'), detailed);
      item.line.geometry = makeOrbitGeometry(
        geometry, modeRef.current, linearMetresPerUnit,
        steps, parentId, scaleContext
      );
      morphPaths.delete(id);
      prepareMorph(id, item.line.geometry, steps);
      if (schematicLayout?.entries.has(id)) updateDashDistances(item.line);
      item.line.frustumCulled = !morphPaths.has(id);
      const idx = freeGeometry.indexOf(old);
      if (idx !== -1) freeGeometry.splice(idx, 1);
      old.dispose();
      freeGeometry.push(item.line.geometry);
    };
    const updateDetailedOrbits = (next: Set<number>) => {
      for (const id of detailedOrbitIds) {
        if (!next.has(id)) rebuildOrbit(id, false);
      }
      for (const id of next) {
        if (!detailedOrbitIds.has(id)) rebuildOrbit(id, true);
      }
      detailedOrbitIds = next;
      dirty = true;
    };
    // Pre-M6 Stage 4: true when a body's EXAG size was limited by its
    // de-crowding clearance (exaggeratedSpacing.ts). Such a body is framed,
    // clipped and zoom-limited by its displayed radius, like REAL sizes; the
    // fixed 6.5-unit EXAG standoff would show a clamped moon as a dot.
    const exagClamped = (id: number) => {
      const item = tracker.get(id), node = tree.nodes.get(id);
      if (sizeRef.current !== 'exaggerated' || !item || !node || !item.body.visible
        || (node.kind !== 'Star' && node.kind !== 'Planet')) return false;
      const curve = bodyRadiusInScene(item.sourceRadiusMetres, node.kind, 'exaggerated', linearMetresPerUnit,
        { isMoon: item.isMoon, siblingMoons: item.siblingMoons });
      return curve !== null && item.baselineRadius > 0 && item.baselineRadius < curve * 0.999;
    };
    const select = (id: number | null, focus = true) => {
      updateDetailedOrbits(precisionIds(id));
      if (showingMap && focus) {
        if (id !== null) {
          const node = tree.nodes.get(id);
          mapView!.focus(node && isAsteroidBeltCluster(node) ? node.parentId ?? id : id);
        }
        if (trackedId !== id) { trackedId = null; cameraFlight = null; }
        trackedGroup = null;
      }
      if (showingMap) mapLabelsDirty = true;
      const cameraFocus = focus && !showingMap;
      const beltCluster = id === null ? undefined : beltClusters.get(id);
      if (cameraFocus) { trackedId = beltCluster?.hostId ?? id; trackedGroup = null; }
      if (cameraFocus) { cameraFlight = null; overviewManaged = false; }
      // Focusing a barycentre frames the bodies orbiting it
      // instead of treating it as an opaque sphere.
      if (cameraFocus && id !== null && tree.nodes.get(id)?.kind === 'Barycentre') {
        // Never follow the barycentre itself (R178 H3): framing either follows
        // the group or, with nothing positioned, leaves the camera unfollowed.
        trackedId = null;
        onGroupFrameRef.current?.(id, focusGroup(id));
        dirty = true;
        return;
      }
      if (cameraFocus && id !== null) {
        const hostId = beltCluster?.hostId ?? id;
        const item = tracker.get(hostId);
        if (item && item.group.visible) {
          // A belt cluster frames its parent belt's DISPLAYED outer bound.
          const beltRadius = beltCluster?.belt.group.visible ? beltCluster.belt.outerDisplayRadius() : undefined;
          const radius = beltRadius ?? item.baselineRadius;
          const physicalSize = sizeRef.current === 'real' && radius > 0 && (!item.symbolic || beltRadius !== undefined);
          const byRadius = physicalSize || (!beltCluster && exagClamped(hostId));
          // Preserve the current view and approach along its camera-to-body
          // direction. This works from any system position, including a deep
          // manual pan. Start a new flight from the *displayed* camera pose,
          // so a second click mid-flight does not snap back to a stale start.
          const focusEffects = stellarEffects.get(hostId);
          const effectDistance = focusEffects?.group.visible
            ? radius * focusEffects.extent / Math.sin(camera.fov * Math.PI / 360) : 0;
          // Frame a host's complete ring system, not just its sphere.
          const ringReach = beltCluster ? 0 : 2.6 * Math.max(0, ...item.rings.map(ring => ring.outerDisplayRadius()));
          const distance = beltCluster
            ? Math.max(radius * 3, physicalSize ? 1e-7 : 7)
            : byRadius ? Math.max(radius * 7.5, effectDistance, ringReach, 1e-7)
            : Math.max(6.5, radius * 7.5, effectDistance, ringReach);
          // Work in the system's LOCAL frame (orbital plane = XY) so the
          // 40 deg lift below is relative to the orbital plane; convert the
          // approach to world (systemFrame rotation) for the camera at the end.
          const cameraLocal = camera.position.clone().applyQuaternion(frameInverse);
          const approach = cameraLocal.clone().sub(item.group.position);
          if (approach.lengthSq() < 1e-12) {
            approach.copy(cameraLocal).sub(navigation.target.clone().applyQuaternion(frameInverse));
          }
          if (approach.lengthSq() < 1e-12) approach.set(1, 0.6, 1);
          approach.normalize();
          // A wide environment/wind needs a long standoff; along an in-plane
          // approach that can park the camera behind a companion star (e.g. a
          // binary partner on the opposite side). Only if another displayed
          // star (its drawn radius x effect extent) blocks the sight line, lift
          // the approach to >= 40 deg above the XY orbital plane.
          // Pre-M6 Stage 4: with EXAG sizes, de-crowded satellites may still
          // pass each other at conjunction (exaggeratedSpacing.ts SIBLING_FLOOR),
          // so a displayed planet/moon sphere on the sight line also lifts it
          // (otherwise the camera can park inside a passing sibling).
          const blockers = sizeRef.current === 'exaggerated' ? ['Star', 'Planet'] : ['Star'];
          const blocked = (dir: THREE.Vector3) => {
            const end = item.group.position.clone().addScaledVector(dir, distance);
            for (const [otherId, other] of tracker) {
              if (otherId === hostId || !other.group.visible || !other.body.visible
                || !blockers.includes(tree.nodes.get(otherId)?.kind ?? '')) continue;
              const reach = other.baselineRadius * Math.max(1, stellarEffects.get(otherId)?.extent ?? 1);
              const line = new THREE.Line3(item.group.position, end);
              if (line.closestPointToPoint(other.group.position, true, focusProbe).distanceTo(other.group.position) < reach) return true;
            }
            return false;
          };
          if (!beltCluster && blocked(approach) && Math.abs(approach.z) < Math.sin(40 * Math.PI / 180)) {
            const sign = approach.z < 0 ? -1 : 1;
            const planar = Math.hypot(approach.x, approach.y) || 1;
            const elevation = 40 * Math.PI / 180;
            approach.set(approach.x / planar * Math.cos(elevation), approach.y / planar * Math.cos(elevation), sign * Math.sin(elevation));
          }
          approach.applyQuaternion(frameQuat);
          const destination = worldOf(item).addScaledVector(approach, distance);
          cameraFlight = {
            bodyId: hostId,
            elapsedMs: 0,
            durationMs: cameraFlightDuration(camera.position.distanceTo(destination)),
            fromPosition: camera.position.clone(),
            fromTarget: navigation.target.clone(),
            direction: approach,
            standoff: distance
          };
          // Keep the starting zoom usable even when the destination is
          // the destination is a tiny REAL-radius moon.
          const currentDistance = camera.position.distanceTo(navigation.target);
          // Nor clamp the *destination*: a single-star REAL/REAL view (no
          // orbital span, 1 km/unit floor) can need a standoff far beyond the
          // default 450 units; clamping it would park the camera inside the star.
          navigation.maxDistance = Math.max(navigation.maxDistance, distance * 1.5);
          navigation.minDistance = Math.min(currentDistance,
            byRadius ? Math.max(radius * 1.2, 1e-9) : 1);
          camera.near = byRadius
            ? Math.max(1e-10, Math.min(0.1, radius * 0.02)) : 0.1;
          camera.far = Math.max(2000, currentDistance * 20,
            camera.position.distanceTo(worldOf(item)) * 20, distance * 20);
          camera.updateProjectionMatrix();
        }
      }
      dirty = true;
    };
    const systemFit = (chooseOrientation = true) => {
      const finalPositions = displayPositionsAt(tree, clock, modeRef.current, linearMetresPerUnit, scaleContext, schematicLayout);
      const points: OverviewPoint[] = [];
      const world = new THREE.Vector3();
      const addPoint = (x: number, y: number, z: number, extent = 0) => {
        world.set(x, y, z).applyQuaternion(frameQuat);
        if (Number.isFinite(world.x) && Number.isFinite(world.y) && Number.isFinite(world.z) && Number.isFinite(extent) && extent >= 0)
          points.push({ x: world.x, y: world.y, z: world.z, extent });
      };
      let dominantArea = 0;
      const dominant = pole.clone();
      for (const [id, item] of tracker) {
        const p = finalPositions.get(id);
        if (!p || item.geometryMarker) continue;
        const radius = item.body.visible ? item.baselineRadius : 0;
        const halo = item.glow?.visible ? Math.max(item.glow.scale.x, item.glow.scale.y) / 2 : 0;
        const effects = stellarEffects.get(id);
        let extent = Math.max(radius, halo, effects?.group.visible ? radius * effects.extent : 0);
        for (const belt of item.belts) if (belt.group.visible) extent = Math.max(extent, belt.outerDisplayRadius());
        for (const ring of item.rings) extent = Math.max(extent, ring.outerDisplayRadius());
        if (item.body.visible || extent > 0) addPoint(p.x, p.y, p.z, extent);
      }
      // Include the destination vertices even if lines are hidden; translate
      // each by its actual current parent position, not the parent's reach.
      for (const [id, { line, parentId }] of paths) {
        const parent = parentId === null ? { x: 0, y: 0, z: 0 } : finalPositions.get(parentId);
        if (!parent) continue;
        const vertices = morphPaths.get(id)?.to;
        const position = line.geometry.getAttribute('position');
        const count = vertices ? vertices.length / 3 : position.count;
        const vertex = (i: number) => vertices
          ? new THREE.Vector3(vertices[i * 3], vertices[i * 3 + 1], vertices[i * 3 + 2])
          : new THREE.Vector3(position.getX(i), position.getY(i), position.getZ(i));
        for (let i = 0; i < count; i++) {
          const x = vertices ? vertices[i * 3] : position.getX(i);
          const y = vertices ? vertices[i * 3 + 1] : position.getY(i);
          const z = vertices ? vertices[i * 3 + 2] : position.getZ(i);
          addPoint(parent.x + x, parent.y + y, parent.z + z);
        }
        if (count >= 3) {
          const a = vertex(0), b = vertex(Math.floor(count / 3)), c = vertex(Math.floor(2 * count / 3));
          const normal = b.sub(a).cross(c.sub(a));
          const area = normal.length();
          if (Number.isFinite(area) && area > dominantArea) {
            dominantArea = area;
            dominant.copy(normal.normalize().applyQuaternion(frameQuat));
          }
        }
      }
      if (element.clientWidth > 0 && element.clientHeight > 0) viewportAspect = element.clientWidth / element.clientHeight;
      const current = !chooseOrientation && cameraFlight?.overviewOrientation
        ? cameraFlight.overviewOrientation.clone() : camera.quaternion.clone();
      const currentBack = new THREE.Vector3(0, 0, 1).applyQuaternion(current);
      if (dominant.dot(currentBack) < 0) dominant.negate();
      const candidates = [current];
      if (chooseOrientation && dominantArea > 0) {
        const tangent = currentBack.clone().addScaledVector(dominant, -currentBack.dot(dominant));
        if (tangent.lengthSq() < 1e-12) {
          tangent.set(1, 0, 0).applyQuaternion(frameQuat);
          tangent.addScaledVector(dominant, -tangent.dot(dominant));
        }
        if (tangent.lengthSq() < 1e-12) {
          tangent.set(0, 1, 0).applyQuaternion(frameQuat);
          tangent.addScaledVector(dominant, -tangent.dot(dominant));
        }
        tangent.normalize();
        for (const azimuth of [0, Math.PI / 2, -Math.PI / 2]) {
          const horizontal = tangent.clone().applyAxisAngle(dominant, azimuth);
          for (const elevation of [55, 75]) {
            const angle = elevation * Math.PI / 180;
            const back = horizontal.clone().multiplyScalar(Math.cos(angle)).addScaledVector(dominant, Math.sin(angle));
            const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(back, new THREE.Vector3(), dominant));
            candidates.push(rotationMode === 'restricted' ? new THREE.Quaternion().copy(restrictCamera(q, pole)) : q);
          }
        }
      }
      let best: { orientation: THREE.Quaternion; target: THREE.Vector3; distance: number; score: number } | null = null;
      for (const q of candidates) {
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
        const back = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
        const fit = fitProjectedOverview(points, right, up, back, camera.fov, viewportAspect);
        if (!fit) continue;
        const score = (1 + 0.65 * (1 - Math.abs(back.dot(dominant))) + 0.25 * (1 - fit.occupancy) +
          0.20 * current.angleTo(q) / Math.PI) * (q === current ? 0.88 : 1);
        if (!best || score < best.score) best = { orientation: q, target: new THREE.Vector3(fit.target.x, fit.target.y, fit.target.z), distance: fit.distance, score };
      }
      return best ?? { orientation: current, target: new THREE.Vector3(), distance: 35, score: 0 };
    };
    const fitView = () => {
      const fit = systemFit();
      overviewManaged = true;
      overviewFitAspect = viewportAspect;
      camera.quaternion.copy(fit.orientation);
      navigation.target.copy(fit.target);
      camera.near = Math.max(1e-10, Math.min(0.1, fit.distance * 1e-3));
      camera.far = Math.max(2000, fit.distance * 8);
      camera.updateProjectionMatrix();
      navigation.minDistance = Math.min(1, fit.distance);
      navigation.maxDistance = Math.max(450, fit.distance * 4);
      placeCamera(fit.distance);
    };
    /** Frame every resolvable body orbiting a barycentre (nested members
     * included), then follow the group's centre. Returns what was framed. */
    const focusGroup = (barycentreId: number): { framed: number; total: number } => {
      const members = barycentreMemberBodies(tree, barycentreId);
      const points = groupPoints(members);
      const frame = groupFrame(points);
      if (!frame) return { framed: 0, total: members.length };
      const viewportAspect = Math.max(1, element.clientWidth) / Math.max(1, element.clientHeight);
      const distance = groupCameraDistance(frame.reach, camera.fov, viewportAspect);
      const direction = camera.position.clone().sub(navigation.target);
      if (!(direction.lengthSq() > 1e-30)) direction.set(1, 0.6, 1).applyQuaternion(frameQuat);
      direction.normalize();
      const centre = new THREE.Vector3(frame.centre.x, frame.centre.y, frame.centre.z).applyQuaternion(frameQuat);
      trackedId = null;
      trackedGroup = { id: barycentreId, members };
      cameraFlight = {
        bodyId: null, group: members, elapsedMs: 0,
        durationMs: scanOverviewFlightDuration(camera.position.distanceTo(centre.clone().addScaledVector(direction, distance))),
        fromPosition: camera.position.clone(), fromTarget: navigation.target.clone(),
        direction, standoff: distance
      };
      navigation.minDistance = Math.min(navigation.minDistance, Math.max(frame.reach * 0.05, 1e-9));
      navigation.maxDistance = Math.max(navigation.maxDistance, distance * 4);
      // Clip planes for the framed group (R178 M6): never pinned to an earlier
      // close-up's tiny near plane, and far enough from the current pose too.
      camera.near = Math.max(1e-9, Math.min(0.1, distance * 1e-3));
      camera.far = Math.max(2000, (camera.position.distanceTo(centre) + distance + frame.reach) * 8);
      camera.updateProjectionMatrix();
      dirty = true;
      return { framed: points.length, total: members.length };
    };
    const startScanOverviewFlight = (chooseOrientation = true) => {
      window.clearTimeout(resizeTimer);
      const fit = systemFit(chooseOrientation);
      overviewFitAspect = viewportAspect;
      const direction = new THREE.Vector3(0, 0, 1).applyQuaternion(fit.orientation);
      const distance = fit.distance;
      const destination = fit.target.clone().addScaledVector(direction, distance);
      trackedId = null;
      trackedGroup = null;
      overviewManaged = true;
      orientationMotion = null;
      cameraFlight = {
        bodyId: null, elapsedMs: 0,
        durationMs: scanOverviewFlightDuration(camera.position.distanceTo(destination) + navigation.target.distanceTo(fit.target)),
        fromPosition: camera.position.clone(), fromTarget: navigation.target.clone(),
        direction, standoff: distance, overviewTarget: fit.target,
        overviewOrientation: fit.orientation, fromOrientation: camera.quaternion.clone()
      };
      const currentDistance = camera.position.distanceTo(navigation.target);
      navigation.minDistance = Math.min(1, currentDistance, distance);
      navigation.maxDistance = Math.max(450, distance * 4, currentDistance * 1.05);
      camera.near = Math.max(1e-10, Math.min(camera.near, 0.1, distance * 1e-3));
      camera.far = Math.max(2000, distance * 8, camera.position.distanceTo(fit.target) * 4);
      camera.updateProjectionMatrix();
      dirty = true;
    };
    // Scale-mode changes only rewrite belt uniforms (no geometry upload).
    const refreshBelts = () => {
      for (const [hostId, views] of beltHosts) {
        const source = tracker.get(hostId)?.sourceRadiusMetres ?? null;
        for (const view of views) {
          const mapping = beltMapping(hostId, view.belt, source);
          view.group.visible = mapping !== null;
          if (mapping) view.setDisplay(mapping, beltSpriteRadius(sizeRef.current, linearMetresPerUnit));
        }
      }
    };
    const setSizeMode = (mode: BodySizeMode) => {
      if (sizeRef.current === mode) return;
      cameraFlight = null; // Manual mode changes take precedence over an in-flight focus.
      overviewManaged = false;
      sizeRef.current = mode;
      applySizes(mode);
      if (showingMap) positionMapBodies();
    };
    const applySizes = (mode: BodySizeMode) => {
      resetAdaptiveSizes();
      for (const [id, item] of tracker) {
        const node = tree.nodes.get(id);
        if (!node || item.symbolic || (node.kind !== 'Star' && node.kind !== 'Planet')) continue;
        const shownRadius = bodyRadiusInScene(item.sourceRadiusMetres, node.kind,
          mode, linearMetresPerUnit, {
            isMoon: item.isMoon, siblingMoons: item.siblingMoons, limit: exagRadii.get(id)
          });
        const radius = shownRadius ?? 0;
        item.body.visible = shownRadius !== null;
        const factor = mode === 'real' ? item.radiusFactor : 1;
        item.baselineRadius = radius * factor;
        item.body.scale.setScalar(item.baselineRadius);
        if (item.glow) {
          item.glow.visible = mode === 'exaggerated' && item.body.visible;
          item.glow.scale.set(haloDiameter(id, radius), haloDiameter(id, radius), 1);
        }
        const effects = stellarEffects.get(id);
        if (effects) {
          effects.group.visible = item.body.visible;
          effects.group.scale.setScalar(radius * factor);
        }
        // Genuine rings and belt placeholders follow the body's size scale.
        // The orbital paths and current camera framing remain unaffected.
        // Ring shading/shadows stay in physical host radii (unchanged).
        for (const ring of item.rings) {
          const span = ring.model.profile!;
          const map = ringDisplayMapping(span.innerM, span.outerM, radius, mode, linearMetresPerUnit, item.sourceRadiusMetres);
          if (map) ring.setDisplay(map);
        }
        beltHostRadius.set(id, radius);
      }
      refreshBelts();
      reportRingDisplay();
      // Resizing meshes must preserve the camera position, target, and follow
      // state. Only adjust the near plane and zoom limit for tiny real bodies.
      const cluster = selectedRef.current === null
        ? undefined : beltClusters.get(selectedRef.current);
      const selectedBody = selectedRef.current === null
        ? null : tracker.get(cluster?.hostId ?? selectedRef.current);
      const physicalRadius = (mode === 'real' || (!cluster && selectedRef.current !== null && exagClamped(selectedRef.current)))
        && selectedBody?.body.visible
        ? cluster ? cluster.belt.outerDisplayRadius() : selectedBody.baselineRadius
        : null;
      const currentZoom = camera.position.distanceTo(navigation.target);
      const preferredMinDistance = physicalRadius === null ? 1
        : Math.max(physicalRadius * 1.2, 1e-9);
      navigation.minDistance = Math.min(preferredMinDistance, currentZoom);
      camera.near = Math.max(1e-10, Math.min(
        0.1,
        physicalRadius === null ? 0.1 : physicalRadius * 0.02,
        currentZoom * 0.1
      ));
      camera.updateProjectionMatrix();
      dirty = true;
    };
    // Normalize the portrait independently of its bands. Otherwise a wide
    // ring or belt would reduce its host's disc to the size of a moon.
    const positionMapBodies = () => {
      if (!mapView) return;
      for (const [id, item] of tracker) {
        const entry = mapView.layout.entries.get(id);
        if (!entry) { item.group.visible = false; continue; }
        const scale = item.body.scale.x > 0 ? entry.radius / item.body.scale.x : 1;
        item.group.position.set(entry.x, entry.y, 0);
        item.group.scale.setScalar(scale);
        const spin = spinFrames.get(id);
        if (spin && !item.symbolic) item.group.quaternion.copy(spin.axis).invert().premultiply(mapPortraitAxis);
        for (const band of [...item.rings, ...item.belts]) {
          band.group.scale.setScalar(Math.min(1, entry.extent / (scale * band.outerDisplayRadius())));
        }
        item.group.visible = true;
      }
    };
    const setWorkspaceView = (view: WorkspaceView) => {
      if (showingMap === (view === 'system-map')) return;
      resetAdaptiveSizes();
      showingMap = view === 'system-map';
      mapLabelsDirty = true;
      pendingMotionMs = 0;
      if (showingMap) {
        if (!mapView) {
          const layout = buildSystemMap(tree);
          mapView = createSystemMapView(layout, frameQuat, id => !!tracker.get(id)?.body.visible, previousScene?.mapPose, previousScene?.mapFitted);
          mapView.sky.background = background;
          systemFrame.add(mapView.diagram);
        }
        mapView.resize(Math.max(1, element.clientWidth), Math.max(1, element.clientHeight));
        mapView.diagram.visible = true;
        mapView.setLinks(orbitLinesRef.current);
        scene.background = null;
        sceneSky.setScene(mapView.sky);
        for (const { line } of paths.values()) line.visible = false;
        positionMapBodies();
      } else {
        mapView!.diagram.visible = false;
        scene.background = background;
        sceneSky.setScene(scene);
        for (const item of tracker.values()) {
          item.group.scale.setScalar(1);
          item.group.quaternion.identity();
          for (const band of [...item.rings, ...item.belts]) band.group.scale.setScalar(1);
        }
      }
      updatePositions(false);
      syncLabelVisibility();
      labelButtons.clear();
      labelLayer.replaceChildren();
      dirty = true;
    };
    const activateBody = (id: number) => {
      if (showingMap && tree.nodes.get(id)?.inferred) {
        mapView!.focus(id);
        mapLabelsDirty = true;
        dirty = true;
      } else onSelectRef.current(id);
    };
    const setMode = (mode: DistanceMode) => {
      if (modeRef.current === mode) return;
      cameraFlight = null;
      activeLayoutSource = null; // Explicit distance-mode changes never use journal easing.
      morphPaths.clear();
      layoutAlpha = 1;
      modeRef.current = mode;
      for (const id of paths.keys()) rebuildOrbit(id, detailedOrbitIds.has(id));
      if (!showingMap) { trackedId = null; trackedGroup = null; }
      // EXAG clearances depend on the distance mapping: re-limit the sizes.
      exagRadii = exaggeratedSpacingRadii(tree, mode, linearMetresPerUnit, scaleContext);
      if (sizeRef.current === 'exaggerated') applySizes('exaggerated');
      refreshBelts();
      updatePositions(false);
      if (showingMap) positionMapBodies();
      else fitView();
      dirty = true;
    };
    const setOrbitLines = (visible: boolean) => {
      orbitLinesRef.current = visible;
      mapView?.setLinks(visible);
      // Paths are still retained for later toggles and camera fitting.
      updatePositions(false);
      dirty = true;
    };
    const setBodyLabels = (visible: boolean) => {
      bodyLabelsRef.current = visible;
      syncLabelVisibility();
      if (!visible && !showingMap) {
        labelButtons.clear();
        labelLayer.replaceChildren();
      }
      dirty = true;
    };
    const setPrecisionPair = (pair: { bodyAId: number; bodyBId: number } | null) => {
      precisionPairRef.current = pair;
      updateDetailedOrbits(precisionIds(selectedRef.current));
    };
    const inspect = (id: number | null) => {
      // Highlight and refine the orbit exactly like a focus, but never touch
      // the camera pose: only release a follow/fly-to of a different body.
      select(id, false);
      const hostId = id === null ? null : beltClusters.get(id)?.hostId ?? id;
      trackedId = followAfterInspect(trackedId, hostId);
      if (trackedGroup && trackedGroup.id !== id) trackedGroup = null;
      // A group flight towards another barycentre stops where it is (R178 H4).
      if (cameraFlight?.group && trackedGroup === null) cameraFlight = null;
      if (cameraFlight && inspectCancelsFlight(cameraFlight.bodyId, hostId)) cameraFlight = null;
      dirty = true;
    };
    // An automatic live-scan selection. Same selection effects as
    // inspect (orbit refinement, belt and label state), but the camera pose,
    // the follow target and any flight are left exactly as they are.
    const observe = (id: number | null) => {
      select(id, false);
      dirty = true;
    };
    const orientTo = (to: Readonly<THREE.QuaternionLike>, reason: OrientationMotion['reason']) => {
      orientationMotion = {
        from: camera.quaternion.clone(),
        to: new THREE.Quaternion().copy(to),
        elapsedMs: 0,
        reason,
        uprightPath: rotationMode === 'restricted' && restrictCamera(camera.quaternion, pole) === camera.quaternion
      };
      gizmo.show();
      dirty = true;
    };
    const resumeCameraFlight = () => {
      if (!cameraFlight) return;
      // The deferred flight must resume from the pose currently on screen.
      cameraFlight.durationMs = Math.max(1, cameraFlight.durationMs - cameraFlight.elapsedMs);
      cameraFlight.elapsedMs = 0;
      cameraFlight.fromPosition.copy(camera.position);
      cameraFlight.fromTarget.copy(navigation.target);
      if (cameraFlight.overviewOrientation) cameraFlight.fromOrientation = camera.quaternion.clone();
      else if (cameraFlight.bodyId === null) cameraFlight.direction.copy(CAMERA_BACK).applyQuaternion(camera.quaternion);
    };
    sceneActions.current = {
      select,
      inspect,
      observe,
      setMode,
      setSizeMode,
      setOrbitLines,
      setBodyLabels,
      setPrecisionPair,
      redraw: () => { dirty = true; },
      setSky: () => { commitSky(); },
      setSkyLayers: layers => {
        // Stored now, baked by the next prepared commit (BRA-B-001).
        sceneSky.setLayers(layers, false);
        commitSky();
      },
      setWorkspaceView,
      setReviewView: view => {
        // DEV review framing: centre the listed bodies, fixed view direction.
        updatePositions(false);
        const items = view.fitIds.map(id => tracker.get(id)).filter(item => item?.group.visible) as SceneObject[];
        if (!items.length) return;
        const centre = new THREE.Vector3();
        for (const item of items) centre.add(item.group.position);
        centre.divideScalar(items.length);
        let reach = 0;
        for (const item of items) reach = Math.max(reach, item.group.position.distanceTo(centre)
          + Math.max(item.baselineRadius, ...(view.bodyOnly ? [] : item.rings.map(ring => ring.outerDisplayRadius())), 1e-9));
        const distance = reach * (view.margin ?? 1.35) / Math.tan(camera.fov * Math.PI / 360);
        const el = view.elevationDeg * Math.PI / 180, az = view.azimuthDeg * Math.PI / 180;
        cameraFlight = null;
        overviewManaged = false;
        trackedId = view.fitIds[0];
        trackedGroup = null;
        // Elevation/azimuth stay defined in the LOCAL frame (XY = orbital
        // plane) and the review camera keeps its pre-M5 up axis (local +Y), so
        // DEV review canvases frame the system exactly as their approved
        // baselines did; only the Galactic background differs.
        navigation.target.copy(centre).applyQuaternion(frameQuat);
        camera.position.set(centre.x + distance * Math.cos(el) * Math.cos(az), centre.y + distance * Math.cos(el) * Math.sin(az), centre.z + distance * Math.sin(el)).applyQuaternion(frameQuat);
        camera.up.set(0, 1, 0).applyQuaternion(frameQuat);
        camera.lookAt(navigation.target);
        camera.near = Math.max(1e-9, distance * 1e-3);
        camera.far = Math.max(2000, distance * 200);
        camera.updateProjectionMatrix();
        navigation.minDistance = Math.min(navigation.minDistance, distance * 0.1);
        navigation.maxDistance = Math.max(navigation.maxDistance, distance * 4);
        dirty = true;
      },
      setCameraRotation: mode => {
        if (mode === rotationMode) return;
        rotationMode = mode;
        if (mode === 'unrestricted') {
          if (orientationMotion?.reason === 'restriction') {
            orientationMotion = null;
            resumeCameraFlight();
          }
        } else if (orientationMotion?.reason === 'reset') {
          orientTo(standardOrientation, 'reset');
        } else {
          const upright = restrictCamera(camera.quaternion, pole);
          if (upright !== camera.quaternion) orientTo(upright, 'restriction');
        }
        dirty = true;
      },
      resetOrientation: () => {
        cameraFlight = null;
        overviewManaged = false;
        orientTo(standardOrientation, 'reset');
      },
      fitSystem: () => {
        if (showingMap) { mapView!.fit(); mapLabelsDirty = true; }
        else startScanOverviewFlight();
        dirty = true;
      },
      resetNow: () => {
        clock = Date.now();
        simulatedUtcRef.current = clock;
        onTimeRef.current(clock);
        dirty = true;
      },
      seekTime: (utcMs: number) => {
        if (!isSupportedSimulationTime(utcMs)) return;
        clock = utcMs;
        simulatedUtcRef.current = clock;
        updatePositions(false);
        onTimeRef.current(clock);
        dirty = true;
      }
    };
    updatePositions(false);
    if (trackedId !== null && !tracker.get(trackedId)?.group.visible) trackedId = null;
    if (trackedGroup && groupCentre(trackedGroup.members) === null) trackedGroup = null;
    select(selectedRef.current, false);
    // Only committed eligible discoveries request automatic fits.
    // Unrelated scene rebuilds preserve the camera; new systems start fitted.
    if (!previousScene) fitView();
    // Preferences and the reset command may arrive in the same commit as a
    // live-scan or quality rebuild, while the old scene's actions are gone.
    sceneActions.current.setCameraRotation(rotationModeRef.current);
    if (requestedOrientationReset.current !== appliedOrientationReset.current) {
      sceneActions.current.resetOrientation();
      appliedOrientationReset.current = requestedOrientationReset.current;
    }

    const advanceVisualMotion = (elapsedMs: number) => {
      if (activeLayoutSource) {
        layoutElapsedMs += elapsedMs;
        layoutAlpha = motionEase(layoutElapsedMs, LAYOUT_EASE_MS);
        for (const [id, morph] of morphPaths) {
          const line = paths.get(id)?.line;
          if (!line) continue;
          const attribute = line.geometry.getAttribute('position') as THREE.BufferAttribute;
          blendPathVertices(morph.from, morph.to, layoutAlpha,
            attribute.array as Float32Array);
          attribute.needsUpdate = true;
          if (schematicLayout?.entries.has(id)) updateDashDistances(line);
        }
        if (layoutElapsedMs >= LAYOUT_EASE_MS) {
          activeLayoutSource = null;
          layoutAlpha = 1;
          for (const id of morphPaths.keys()) {
            const line = paths.get(id)?.line;
            if (!line) continue;
            line.geometry.computeBoundingSphere();
            line.frustumCulled = true;
          }
          morphPaths.clear();
        }
      }
    };
    const animateCameraFlight = (elapsedMs: number) => {
      if (!cameraFlight) return;
      const flight = cameraFlight;
      const body = flight.bodyId === null ? null : tracker.get(flight.bodyId);
      if (flight.bodyId !== null && !body?.group.visible) {
        cameraFlight = null;
        return;
      }
      const groupTarget = flight.group ? groupCentre(flight.group)?.applyQuaternion(frameQuat) ?? null : null;
      if (flight.group && !groupTarget) {
        cameraFlight = null;
        return;
      }
      flight.elapsedMs += elapsedMs;
      const fraction = motionEase(flight.elapsedMs, flight.durationMs);
      const arriving = flight.elapsedMs >= flight.durationMs;
      const pose = cameraFlightPose(
        flight.fromPosition, flight.fromTarget,
        body ? worldOf(body) : groupTarget ?? flight.overviewTarget ?? { x: 0, y: 0, z: 0 },
        flight.direction, flight.standoff, fraction
      );
      camera.position.set(pose.position.x, pose.position.y, pose.position.z);
      navigation.target.set(pose.target.x, pose.target.y, pose.target.z);
      const offset = cameraOffset.subVectors(camera.position, navigation.target);
      const distance = offset.length();
      if (flight.overviewOrientation && flight.fromOrientation) {
        if (rotationMode === 'restricted') {
          const from = restrictCamera(flight.fromOrientation, pole);
          const to = restrictCamera(flight.overviewOrientation, pole);
          camera.quaternion.copy(interpolateRestrictedCamera(from, to, pole, fraction));
        } else camera.quaternion.slerpQuaternions(flight.fromOrientation, flight.overviewOrientation, fraction);
        placeCamera(distance);
      } else {
        camera.quaternion.copy(transportCamera(camera.quaternion, offset));
        if (rotationMode === 'restricted') {
          camera.quaternion.copy(restrictCamera(camera.quaternion, pole));
          placeCamera(distance);
        }
      }
      gizmo.show();
      if (arriving) {
        cameraFlight = null;
        if (flight.bodyId === null && !flight.group) {
          overviewArrivals++;
          // Overview reached (ORR-086): restore the finite overview clipping
          // range. A tiny REAL-size near plane kept from a close-up would
          // otherwise waste depth precision across the whole system.
          camera.near = Math.max(1e-10, Math.min(0.1, flight.standoff * 1e-3));
          camera.far = Math.max(2000, flight.standoff * 8, camera.position.length() * 4);
          camera.updateProjectionMatrix();
          navigation.minDistance = Math.min(1, camera.position.distanceTo(navigation.target));
        }
      }
    };
    const animateOrientation = (elapsedMs: number) => {
      const motion = orientationMotion!;
      const durationMs = 400;
      motion.elapsedMs += elapsedMs;
      const distance = camera.position.distanceTo(navigation.target);
      const amount = motionEase(motion.elapsedMs, durationMs);
      if (motion.uprightPath) camera.quaternion.copy(interpolateRestrictedCamera(motion.from, motion.to, pole, amount));
      else camera.quaternion.slerpQuaternions(motion.from, motion.to, amount);
      placeCamera(distance);
      gizmo.show();
      if (motion.elapsedMs >= durationMs) {
        orientationMotion = null;
        resumeCameraFlight();
      }
    };

    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    const updatePanSpeed = () => {
      // Perspective panning scales with camera-target distance.
      // Zooming deep into a physical moon can make a 100-pixel drag move
      // only a few kilometres. Keep a bounded framing-scale pan rate.
      const chosenId = selectedRef.current;
      const selectedBody = chosenId === null ? null :
        tracker.get(beltClusters.get(chosenId)?.hostId ?? chosenId);
      if (!selectedBody || !selectedBody.group.visible) {
        navigation.panSpeed = 1;
        return;
      }
      let reference = selectedBody.body.visible ? selectedBody.baselineRadius * 7.5 : 0;
      const pair = precisionPairRef.current;
      if (pair) {
        const first = tracker.get(pair.bodyAId);
        const second = tracker.get(pair.bodyBId);
        if (first?.group.visible && second?.group.visible) {
          reference = Math.max(reference,
            first.group.position.distanceTo(second.group.position) * 3);
        }
      }
      // Free panning far away from the selected world uses normal sensitivity.
      navigation.panSpeed = navigation.target.distanceTo(worldOf(selectedBody)) >
        reference * 4
        ? 1
        : panSpeedForCloseView(camera.position.distanceTo(navigation.target), reference);
    };

    let pointerDown: { x: number; y: number; button: number; onCanvas: boolean; labelId: number | null } | null = null;
    const down = (event: PointerEvent) => {
      if (event.button === 0 || event.button === 2) {
        pointerDown = {
          x: event.clientX, y: event.clientY, button: event.button,
          onCanvas: event.target === renderer.domElement,
          // Identity is fixed at press time (labels move with their bodies).
          labelId: event.button === 0 ? labelIdAt(event.target) : null
        };
      }
    };
    const move = (event: PointerEvent) => {
      if (!pointerDown) return;
      const dx = event.clientX - pointerDown.x;
      const dy = event.clientY - pointerDown.y;
      if (!showingMap && isManualPanDrag(pointerDown.button, event.buttons, dx, dy)) {
        // A meaningful right-drag, including one starting over a label,
        // disengages camera following without changing body selection.
        trackedId = null;
        trackedGroup = null;
        pointerDown = null;
      }
    };
    const up = (event: PointerEvent) => {
      if (!pointerDown) return;
      const start = pointerDown;
      pointerDown = null;
      // ORR-036: a short primary click on a label selects, flies to and
      // follows its body (same focus action as the body list's double-click).
      const labelled = labelActivation(start.labelId, start.button, event.button,
        event.clientX - start.x, event.clientY - start.y);
      if (labelled !== null) {
        activateBody(labelled);
        return;
      }
      if (!isSceneBodyPick(start.onCanvas, start.button, event.button,
        event.clientX - start.x, event.clientY - start.y)) return;
      const pickCamera = showingMap ? mapView!.camera : camera;
      pickCamera.updateMatrixWorld();
      const rect = renderer.domElement.getBoundingClientRect();
      if (showingMap) {
        const local = new THREE.Vector3(0, 0, 0);
        const pixels: { id: number; x: number; y: number; radiusPx: number }[] = [];
        for (const entry of mapView!.layout.entries.values()) {
          local.set(entry.x, entry.y, 0).applyQuaternion(frameQuat).project(pickCamera);
          pixels.push({ id: entry.id, x: (local.x + 1) * rect.width / 2, y: (1 - local.y) * rect.height / 2, radiusPx: 0 });
        }
        const picked = nearestTinyBodyPick(pixels, event.clientX - rect.left, event.clientY - rect.top);
        if (picked !== null) { activateBody(picked); return; }
      }
      mouse.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(mouse, pickCamera);
      // Hidden construction markers (Orbit lines off, UI-06) are not pickable.
      const found = raycaster.intersectObjects(orbitLinesRef.current || showingMap ? pickables
        : pickables.filter(object => !object.userData.geometryMarker), false)[0];
      if (found && typeof found.object.userData.bodyId === 'number') {
        onSelectRef.current(found.object.userData.bodyId);
        return;
      }
      if (showingMap) return;
      // Missed every mesh: tiny bodies (e.g. a REAL-size white dwarf) are
      // picked within a few pixels of their projected centre, without
      // enlarging their physical geometry.
      const tiny: { id: number; x: number; y: number; radiusPx: number }[] = [];
      const focal = focalLengthPx(camera.projectionMatrix.elements[5], rect.height);
      for (const [bodyId, item] of tracker) {
        if (!item.group.visible || !item.body.visible) continue;
        const centre = item.group.getWorldPosition(new THREE.Vector3());
        const depth = centre.clone().applyMatrix4(camera.matrixWorldInverse).z;
        if (depth >= 0) continue;
        const ndc = centre.project(camera);
        tiny.push({ id: bodyId, x: (ndc.x + 1) / 2 * rect.width, y: (1 - ndc.y) / 2 * rect.height,
          radiusPx: projectedRadiusPx(item.body.scale.x, -depth, focal) });
      }
      const picked = nearestTinyBodyPick(tiny, event.clientX - rect.left, event.clientY - rect.top);
      if (picked !== null) onSelectRef.current(picked);
    };
    const showCameraMovement = () => {
      overviewManaged = false;
      cameraInteractionRef.current?.();
      gizmo.show();
      dirty = true;
    };
    const panMap = (dx: number, dy: number) => {
      cameraInteractionRef.current?.();
      mapView!.pan(dx, dy, element.clientHeight);
      mapLabelsDirty = true;
      dirty = true;
    };
    const zoomMap = (factor: number) => { cameraInteractionRef.current?.(); mapView!.zoom(factor); mapLabelsDirty = true; dirty = true; };
    const mapKeys = (event: KeyboardEvent) => {
      if (!showingMap || event.target !== element || event.ctrlKey || event.altKey || event.metaKey) return;
      switch (event.key) {
        case 'ArrowLeft': panMap(34, 0); break;
        case 'ArrowRight': panMap(-34, 0); break;
        case 'ArrowUp': panMap(0, 34); break;
        case 'ArrowDown': panMap(0, -34); break;
        case '+': case '=': zoomMap(0.8); break;
        case '-': zoomMap(1.25); break;
        case 'Home': mapView!.fit(); mapLabelsDirty = true; dirty = true; break;
        default: return;
      }
      event.preventDefault();
    };
    element.addEventListener('keydown', mapKeys);
    const removeOrbitGestures = installOrbitGestures(element, {
      begin: down, move, pick: up, cancelPick: () => { pointerDown = null; },
      interruptFlight: () => {
        if (showingMap) return;
        if (cameraFlight || (rotationMode === 'unrestricted' && orientationMotion)) dirty = true;
        if (cameraFlight?.overviewOrientation) overviewManaged = false;
        cameraFlight = null;
        if (rotationMode === 'unrestricted') orientationMotion = null;
      },
      rotate: (dx, dy) => {
        if (showingMap) { panMap(dx, dy); return; }
        if (orientationMotion || (dx === 0 && dy === 0)) return;
        const height = element.clientHeight;
        const distance = camera.position.distanceTo(navigation.target);
        camera.quaternion.copy(dragCamera(camera.quaternion, pole, rotationMode,
          dragRadians(dx, height), dragRadians(dy, height)));
        placeCamera(distance);
        enforceStarSurface();
        showCameraMovement();
      },
      pan: (dx, dy) => {
        if (showingMap) { panMap(dx, dy); return; }
        if ((dx === 0 && dy === 0) || element.clientHeight === 0) return;
        updatePanSpeed();
        const distance = camera.position.distanceTo(navigation.target);
        const factor = 2 * distance * Math.tan(camera.fov * Math.PI / 360) * navigation.panSpeed / element.clientHeight;
        cameraOffset.set(-dx * factor, dy * factor, 0).applyQuaternion(camera.quaternion);
        navigation.target.add(cameraOffset);
        camera.position.add(cameraOffset);
        enforceStarSurface();
        showCameraMovement();
      },
      dolly: factor => {
        if (showingMap) { zoomMap(factor); return; }
        const distance = camera.position.distanceTo(navigation.target);
        const star = trackedStar();
        if (star) {
          // E1: the wheel scales the altitude above the surface (not the distance to the centre).
          const altitude = camera.position.distanceTo(star.centre) - star.radius;
          const nextAltitude = THREE.MathUtils.clamp(Math.max(altitude, star.minAltitude) * factor, star.minAltitude,
            Math.max(star.minAltitude, navigation.maxDistance - star.radius));
          const nextDistance = Math.max(distance + nextAltitude - altitude, 1e-12);
          if (Math.abs(nextDistance - distance) <= distance * 1e-9) return;
          placeCamera(nextDistance);
          enforceStarSurface();
          showCameraMovement();
          return;
        }
        const next = THREE.MathUtils.clamp(distance * factor, navigation.minDistance, navigation.maxDistance);
        if (distance === next) return;
        placeCamera(next);
        showCameraMovement();
      }
    });

    const resize = () => {
      const width = element.clientWidth, height = element.clientHeight;
      if (!(width > 0 && height > 0)) return;
      const aspect = width / height;
      const changed = Math.abs(Math.log(aspect / overviewFitAspect)) > 0.005;
      viewportAspect = aspect;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      mapView?.resize(width, height);
      mapLabelsDirty = true;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      if (renderer.getPixelRatio() !== dpr) renderer.setPixelRatio(dpr);
      renderer.setSize(width, height, false);
      dirty = true;
      window.clearTimeout(resizeTimer);
      if (changed && overviewManaged && !showingMap) {
        resizeTimer = window.setTimeout(() => {
          if (overviewManaged && !showingMap && element.clientWidth > 0 && element.clientHeight > 0) startScanOverviewFlight(false);
        }, 120);
      }
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    window.addEventListener('resize', resize);
    const visibilityChanged = () => {
      // Hidden windows suspend playback; resuming does not jump to wall-clock now.
      prev = performance.now();
      if (renderVisibility.visible()) dirty = true;
    };
    document.addEventListener('visibilitychange', visibilityChanged);
    resize();
    setWorkspaceView(workspaceViewRef.current);
    const prepare = () => {
      const cancelled = () => disposed || renderer.getContext().isContextLost();
      const active = showingMap ? mapView : undefined;
      // Compile both sets of materials in one submission/poll on this GL
      // context. The sky uses ordinary camera uniforms, so its directional
      // perspective camera is needed only for the backdrop draw.
      if (active) sceneSky.setScene(scene);
      try {
        return prepareSceneAsync(renderer, scene, active?.camera ?? camera, cancelled);
      } finally {
        if (active) sceneSky.setScene(active.sky);
      }
    };
    // Package E performance correction: compile this scene's programs with
    // KHR_parallel_shader_compile (prepareSceneAsync polls completion instead
    // of blocking the main thread) BEFORE its first draw. Until then the
    // canvas keeps the previous scene's last frame and the UI stays live;
    // the clock still advances. Programs shared with the retired scene are
    // reused (it is released only after this). Without the extension Three
    // reports programs ready at once and the first draw links them.
    // If the window is already HIDDEN at this point the scene is marked ready
    // without preparation and its first visible draw links the programs
    // (Package F probe: minimise -> switch -> restore prepared while minimised
    // and showed no task > 50 ms; see the Package F audit, follow-up F-11).
    let ready = false, uploadsPending = false;
    let skyApplied = false;
    const applySky = () => {
      if (disposed || skyApplied) return;
      skyApplied = true;
      sceneSky.apply(skyViewRef.current); // idempotent if a view/layer action already applied it
      refreshLenses(); reportSky(); dirty = true;
    };
    // Package B-R (BRA-B-001): every later sky change (view or Phase C
    // layers) is prepared first (worker inputs, asynchronous bake/lens
    // programs) and committed together with its lens refresh in one task; the
    // previous sky stays on screen meanwhile and a newer request supersedes
    // an older one. New objects (sky group, Classic points, lens meshes) are
    // then compiled by the usual asynchronous re-preparation before drawing.
    let skyGeneration = 0;
    const commitSky = () => {
      if (!skyApplied) return; // the initial chain commits the latest view and layers itself
      const generation = ++skyGeneration;
      const stale = () => disposed || generation !== skyGeneration || renderer.getContext().isContextLost();
      void sceneSky.commitWhenReady(() => skyViewRef.current, stale).then(rebuilt => {
        if (stale()) return;
        if (rebuilt) { refreshLenses(); needsPrepare = true; }
        reportSky(); dirty = true;
      });
    };
    let preparationElapsed = 0;
    const markReady = (failed?: unknown) => {
      if (disposed) return;
      if (failed) console.warn('Orbitographer: async program preparation failed; drawing directly.', failed);
      ready = true;
      releaseRetired(surfaceRef.current, renderer);
      if (terrainResearch && !preparationElapsed) preparationElapsed = performance.now() - preparationStarted;
      if (import.meta.env.DEV) renderer.domElement.dataset.scenePreparedMs = String(Math.round(performance.now() - preparationStarted));
      dirty = true;
    };
    const stopResidencyProbe = registerAuthoredResidencyProbe('orrery', renderer, scene, () => textures.values(), () => {
      const surface = surfaceRef.current;
      return surface?.renderer === renderer ? surface.retirement.pending() : null;
    });
    const preparationStarted = performance.now();
    if (import.meta.env.DEV) { renderer.domElement.dataset.scenePreparedMs = ''; renderer.domElement.dataset.bakesPending = ''; renderer.domElement.dataset.sceneAddress = tree.address; }
    const terrainProbe = terrainResearch ? {
      first: 0, finalTerrain: 0, finalMaterials: 0, preparedMs: 0, terrains: terrains.size,
      gas: [...textures.values()].filter(texture => texture.userData.gasState !== undefined).length,
      stellar: [...textures.values()].filter(texture => texture.userData.issue130Stellar).length,
      failed: 0, failedMaterials: 0, address: tree.address,
    } : null;
    if (terrainProbe) renderer.domElement.dataset.issue130Frames = JSON.stringify(terrainProbe);
    let terrainDrawn = false, materialsDrawn = false, firstDrawn = false;
    const reportTerrainDraw = () => {
      if (!terrainProbe || materialsDrawn || showingMap || renderer.getContext().isContextLost()) return;
      const first = !firstDrawn;
      const terrainStates = [...terrains.values()].map(t => t.state());
      const finalTerrain = !terrainDrawn && terrainStates.every(state => state !== 'generating');
      const otherStates = [...textures.values()].flatMap(t => [t.userData.stellarState, t.userData.gasState]);
      const finalMaterials = (finalTerrain || terrainDrawn) && otherStates.every(state => state !== 'generating') && !pendingClouds();
      firstDrawn = true;
      terrainDrawn ||= finalTerrain;
      materialsDrawn ||= finalMaterials;
      if (!first && !finalTerrain && !finalMaterials) return;
      // The next animation callback follows the frame that submitted this
      // draw. Keep the probe separate from program preparation and upload time.
      requestAnimationFrame(() => {
        if (disposed) return;
        const visibleAt = performance.now();
        if (first) {
          terrainProbe.first = visibleAt;
          terrainProbe.preparedMs = preparationElapsed;
        }
        if (finalTerrain) {
          terrainProbe.finalTerrain = visibleAt;
          terrainProbe.failed = terrainStates.filter(state => state === 'failed').length;
        }
        if (finalMaterials) {
          terrainProbe.finalMaterials = visibleAt;
          terrainProbe.failedMaterials = otherStates.filter(state => state === 'failed').length;
        }
        renderer.domElement.dataset.issue130Frames = JSON.stringify(terrainProbe);
      });
    };
    // Package B-R (BRA-B-001): this scene-construction task ends here. The
    // Galactic sky's CPU inputs are computed in the sky-input worker and its
    // bake/lens programs compile asynchronously; only then, in a later task,
    // the cube bake, lens cube and this scene's asynchronous program
    // preparation run (`commitWhenReady` re-checks readiness in that task).
    // The first draw waits for all of it: the previous frame stays on screen
    // with the preparing badge, so a new system is never shown with another
    // system's sky coordinates.
    const skyCancelled = () => disposed || renderer.getContext().isContextLost();
    let skyTimer = window.setTimeout(() => {
      if (disposed) return;
      void sceneSky.commitWhenReady(() => skyViewRef.current, skyCancelled).then(() => {
        if (disposed) return;
        applySky();
        if (renderVisibility.visible()) {
          prepare().then(markReady, markReady);
        } else markReady();
        // This scene's programs are submitted (or it is hidden);
        // the gas bake program may now compile alongside them.
        gasGpuView.allowPreparation();
      });
    }, 0);

    function frame(now: number) {
      if (disposed) return;
      // No arbitrary two-second clock cap while visible: a slow frame
      // must not silently erase real elapsed time from the ephemeris.
      const elapsed = Math.max(0, now - prev);
      prev = now;
      // Hidden/minimized window: no GPU rendering, no simulation backlog.
      if (renderVisibility.visible() && warpRef.current > 0) {
        const advanced = advanceSimulationClock(clock, elapsed, warpRef.current);
        clock = advanced.utcMs;
        simulatedUtcRef.current = clock;
        if (advanced.reachedLimit) {
          warpRef.current = 0;
          onTimeRef.current(clock);
          onTimeLimitRef.current?.();
        }
        dirty = true;
      }
      if (renderVisibility.visible() && (activeLayoutSource || (!showingMap && (cameraFlight || orientationMotion)))) {
        pendingMotionMs += elapsed;
        dirty = true;
      } else {
        pendingMotionMs = 0;
      }
      if (ready && needsPrepare) {
        needsPrepare = false;
        ready = false;
        prepare().then(markReady, markReady);
      }
      // Package E performance correction: pending texture uploads are spread
      // over frames (uploadBudget.ts); the draw waits until none remain.
      // Package B-R: each batch goes only after the previous one drained in
      // the GPU process, so while uploads are pending they also progress on
      // animation frames between 30 fps draws (idle frames scan nothing).
      const wantsDraw = ready && renderVisibility.visible() && dirty;
      const drawDue = wantsDraw && now >= renderDue;
      if (wantsDraw && (drawDue || uploadsPending)) uploadsPending = !uploadTexturesWithinBudget(renderer, scene);
      updateStatus(now, uploadsPending);
      if (drawDue && !uploadsPending) {
        // Clear before drawing so any invalidation during this frame survives.
        dirty = false;
        // Both animations use wall-clock frame delta, not simulation warp.
        // Their shared layout fraction is applied to paths and moving bodies.
        const motionStep = pendingMotionMs;
        pendingMotionMs = 0;
        advanceVisualMotion(motionStep);
        updatePositions();
        if (!showingMap) {
          if (orientationMotion) animateOrientation(motionStep);
          else animateCameraFlight(motionStep);
        }
        draw();
        gasFirstDraw = true;
        if (!firstDraw?.signal.aborted) firstDraw?.abort();
        if (terrainProbe) reportTerrainDraw();
        noteAuthoredUploadDraw(renderer, scene);
        // After a successful orrery draw with all surface
        // replacements settled, submit a fence before any early release.
        if (authoredEviction.pending() && !showingMap && !needsPrepare &&
            [...terrains.values()].every(terrain => terrain.state() !== 'generating')) authoredEviction.afterDraw();
        renderDue = nextRenderDue(renderDue, now);
      }
      if (authoredEviction.canStep() && ready && !needsPrepare && !uploadsPending &&
          !showingMap && renderVisibility.visible() && uploadsDrained(renderer) && compileSubmissionsDrained()) {
        const pendingRetirement = surfaceRef.current?.retirement.pending();
        if (pendingRetirement?.retained === 0 && pendingRetirement.deferred === 0) authoredEviction.step();
      }
      if (now - latestClockReport > (precisionPairRef.current ? 150 : 500)) {
        onTimeRef.current(clock);
        latestClockReport = now;
      }
      gasGpuView.frame(gasFirstDraw && ready && !needsPrepare && !uploadsPending && renderVisibility.visible());
      rafId = requestAnimationFrame(frame);
    }
    setMode(requestedDistanceMode.current);
    setSizeMode(requestedSizeMode.current);
    // Consume requests only after the destination scene is fully constructed.
    sceneCommands.current.deliver(tree.address, sceneActions.current);
    rafId = requestAnimationFrame(frame);
    return () => {
      stopModelWork();
      clearTimeout(skyTimer);
      cancelAnimationFrame(rafId);
      // React reconstructs a new WebGL scene for every accepted journal
      // snapshot. Transfer the visible projection (even if mid-transition)
      // and camera pose to the next instance; different systems discard it.
      continuityRef.current = {
        address: tree.address,
        mapPose: mapView?.pose() ?? previousScene?.mapPose,
        mapFitted: mapView ? mapView.fitted() : previousScene?.mapFitted,
        mode: modeRef.current,
        projection: {
          tree, mode: modeRef.current, schematic: schematicLayout, scale: scaleContext, metresPerUnit: linearMetresPerUnit,
          ...(activeLayoutSource ? { from: activeLayoutSource, blend: layoutAlpha } : {})
        },
        cameraPosition: camera.position.clone(),
        cameraTarget: navigation.target.clone(),
        near: camera.near,
        far: camera.far,
        minDistance: navigation.minDistance,
        maxDistance: navigation.maxDistance,
        trackedId,
        trackedGroup,
        cameraQuaternion: camera.quaternion.clone(),
        cameraRotation: rotationMode,
        orientationMotion,
        overviewManaged,
        overviewFitAspect,
        cameraFlight: cameraFlight ? {
          ...cameraFlight,
          fromPosition: cameraFlight.fromPosition.clone(),
          fromTarget: cameraFlight.fromTarget.clone(),
          direction: cameraFlight.direction.clone()
        } : null
      };
      stopResidencyProbe();
      sceneActions.current = null;
      // Package B-R: a replaced scene starts no further sky work and publishes no
      // canvas state (pending commits, prewarm, async rebuilds); its GPU objects
      // are released by the retirement below.
      skyGeneration++;
      sceneSky.retire();
      // Retire (don't dispose) this scene's GPU resources: the next scene may
      // share its programs and textures' slots until its own compile is done.
      const retire = () => {
        atmosphereRingCompositor?.dispose();
        disposeModels();
        for (const lens of lenses.values()) lens.dispose();
        sceneSky.dispose();
        mapView?.dispose();
        interactionOverlay?.dispose();
        windOverlay?.dispose();
        scienceOverlay.dispose();
      };
      window.clearTimeout(resizeTimer);
      observer.disconnect();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', visibilityChanged);
      element.removeEventListener('keydown', mapKeys);
      removeOrbitGestures();
      labelLayer.removeEventListener('click', keyboardActivateLabel);
      labelButtons.clear();
      labelLayer.remove();
      statusBadge.remove();
      const surface = surfaceRef.current;
      if (surface && surface.renderer === renderer) {
        // Bounded: at most two retired scenes are kept; older ones and, when the
        // next scene is ready (markReady -> releaseRetired), all of them are
        // released without deleting programs mid-link (BR-F01).
        surface.retirement.retire(retire);
      } else retire();
    };
  }), [tree, schematicLayout, webglGeneration, surfaceMode, brownEnhanced, youngEnvironment, evolvedEnvironment, compactEffects, terrestrialLibrary, reviewAtmosphere, reviewRings, reviewBelts,
    featureCraters, featureAtmospheres, featurePlasma, featureLensing, featureBelts]);
  // Capture navigation independently of asynchronous construction.
  // The completed destination scene also drains this queue before its frame loop.
  useEffect(() => {
    sceneCommands.current.observe({
      address: tree.address, id: selectedId, revision: focusToken,
      intent: cameraIntent, fitRevision: fitSystemToken,
      resetRevision: resetTimeToken, seek: seekRequest ?? null
    });
    sceneCommands.current.deliver(tree.address, sceneActions.current);
  }, [tree.address, selectedId, focusToken, cameraIntent,
    fitSystemToken, resetTimeToken, seekRequest]);
  // Declared AFTER the scene effect so, on unmount, the scene's cleanup has
  // retired its resources before the persistent surface is released.
  useEffect(() => () => {
    if (surfaceRef.current) releaseOrrerySurface(surfaceRef.current);
    surfaceRef.current = null;
  }, []);

  const map = workspaceView === 'system-map';
  return <div ref={host} className="orbit-scene" data-workspace-view={workspaceView}
    tabIndex={map ? 0 : undefined} aria-describedby={map ? 'system-map-disclosure' : undefined}
    aria-label={map ? 'Interactive schematic system map. Arrow keys pan, plus and minus zoom, Home fits the system.' : 'Interactive three-dimensional orrery'} />;
}
