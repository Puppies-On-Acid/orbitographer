import * as THREE from 'three';
import { stellarActivity, stellarEffectLod, stellarEffectRecipe, STELLAR_EFFECTS_VERSION } from '../domain/stellarEffects.ts';
import { spinAt } from '../domain/spin.ts';
import { prominenceGeometry, filamentMaterial } from './stellarFilaments.ts';
import { createPulsarBeams, neutronJetGeometry, neutronJetMaterial, NEUTRON_VISIBLE_EXTENT } from './neutronJets.ts';
import { jetFlowFrame, pulsarBeamFrame, pulsarBeamModel } from '../domain/neutronEmission.ts';
import type { StellarRecipe } from '../domain/stellarAppearance.ts';
import { youngStarEnvironment } from '../domain/youngStarEnvironment.ts';
import { ENVIRONMENT_MIN_PIXELS, type EnvironmentFit } from '../domain/youngStarEnvironment.ts';
import { createYoungEnvironment } from './youngStarEnvironment.ts';
import { WOLF_RAYET_WIND_EXTENT, createWolfRayetWind } from './wolfRayetWind.ts';
import { evolvedStarEnvironment } from '../domain/evolvedStarEnvironment.ts';
import { createEvolvedEnvironment } from './evolvedStarEnvironment.ts';
import { WOLF_RAYET_FAMILIES } from '../domain/materialCatalog.ts';

/** v0.5.6 View Settings: `plasma: false` (Stellar plasma switched off) creates
 * NO chromosphere/corona shells, prominence loops, neutron jets/pulsar beams
 * or Wolf-Rayet wind: no geometry, materials, programs or per-frame work.
 * Illustrative environments keep their own switches. */
export interface StellarEffectOptions { readonly plasma?: boolean }

/** Geometric plasma layers share the opaque scene's depth encoding. No
 * fullscreen bloom, oversized sprite, scene light or sampled reference art. */
export function createStellarEffects(recipe: StellarRecipe, options: StellarEffectOptions = {}) {
  const profile = stellarEffectRecipe(recipe);
  const plasmaLayers = options.plasma !== false;
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [], materials: THREE.Material[] = [];
  const detail: THREE.Object3D[] = [], distant: THREE.Object3D[] = [];
  const phase = { value: 0 }, activity = { value: 1 }, pulse = { value: 0 };
  const rotating = new THREE.Group();
  group.add(rotating);
  // Generic photospheric plasma (loops, chromosphere/corona shells) is drawn
  // in BOTH body-size modes (M5 Package D, owner decision: all stellar effects
  // on at REAL size). The group is scaled by the displayed radius, which is the
  // physical radius at REAL size, so layers keep their multiples of R; the
  // projected-pixel LOD below hides them when the photosphere is too small to
  // resolve, exactly as at EXAG. Neutron corona/jets, Wolf–Rayet winds and
  // illustrative environments are gated by their OWN projected size, so a 2 px
  // REAL-size star still shows a resolvable wind/disk.
  const plasma: THREE.Object3D[] = [];
  const environmentMeshes: THREE.Object3D[] = [];
  if (plasmaLayers && profile.loops) {
    const geometry = prominenceGeometry(recipe.seed, profile.loops, profile.height);
    const material = filamentMaterial(profile.color, 0.65, phase, activity, pulse);
    const loops = new THREE.Mesh(geometry, material);
    rotating.add(loops); detail.push(rotating); plasma.push(loops);
    geometries.push(geometry); materials.push(material);
  } else rotating.visible = false;
  // Optional, explicitly illustrative young-star environment (display toggle).
  const youngModel = recipe.environment && recipe.youngStar ? youngStarEnvironment(recipe) : null;
  // Optional, explicitly illustrative S-type/Carbon/Wolf–Rayet environment.
  const evolvedModel = recipe.environment && !recipe.youngStar ? evolvedStarEnvironment(recipe) : null;
  const evolved = evolvedModel && evolvedModel.innerRadius > 0 ? createEvolvedEnvironment(evolvedModel) : null;
  const evolvedFrame = new THREE.Group();
  if (evolved) {
    evolvedFrame.add(evolved.group); group.add(evolvedFrame);
    environmentMeshes.push(...evolved.meshes); geometries.push(...evolved.geometries); materials.push(...evolved.materials);
  }
  const young = youngModel ? createYoungEnvironment(youngModel) : null;
  if (young) {
    group.add(young.equator); rotating.add(young.spinning);
    if (young.spinning.children.length) rotating.visible = true;
    // Disk reads at modest sizes; funnels/hotspots/outflow only in close views.
    environmentMeshes.push(...young.distant); detail.push(...young.detail);
    geometries.push(...young.geometries); materials.push(...young.materials);
  }
  const shells = !plasmaLayers ? [] : recipe.family === 'N'
    ? [[1.045, profile.chroma, 38], [2.5, 0.8, 1], [8, 0.7, 0.5]]
    : [[1.045, profile.chroma * 0.5, 38], [1.32, profile.corona, 11]];
  const sphere = shells.some(([, strength]) => strength !== 0) ? new THREE.SphereGeometry(1, 56, 36) : null;
  if (sphere) geometries.push(sphere);
  for (const [radius, strength, sharpness] of shells) {
    if (strength === 0) continue;
    const material = new THREE.MeshBasicMaterial({ color: profile.color, transparent: true,
      blending: THREE.AdditiveBlending, depthTest: true, depthWrite: false, toneMapped: false });
    material.onBeforeCompile = shader => {
      shader.uniforms.plasmaShell = { value: radius };
      shader.uniforms.plasmaStrength = { value: strength };
      shader.uniforms.plasmaFalloff = { value: sharpness };
      shader.uniforms.plasmaSeed = { value: (recipe.seed % 10007) / 10007 * 30 };
      shader.uniforms.plasmaPhase = phase;
      shader.uniforms.plasmaActivity = activity;
      shader.uniforms.plasmaFilaments = { value: recipe.family === 'N' ? 0 : 1 };
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 plasmaNormal; varying vec3 plasmaView; varying vec3 plasmaLocal;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nplasmaNormal = normalize(normalMatrix * normal); plasmaView = -(modelViewMatrix * vec4(position, 1.0)).xyz; plasmaLocal = normal;');
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
        varying vec3 plasmaNormal; varying vec3 plasmaView; varying vec3 plasmaLocal;
        uniform float plasmaShell, plasmaStrength, plasmaFalloff, plasmaSeed, plasmaPhase, plasmaActivity, plasmaFilaments;`)
        .replace('#include <opaque_fragment>', `
          float mu = max(dot(normalize(plasmaNormal), normalize(plasmaView)), 0.0);
          float impact = plasmaShell * sqrt(max(0.0, 1.0 - mu * mu));
          vec3 p = normalize(plasmaLocal);
          float filaments = 0.55 + 0.22 * sin(p.x * 81.0 + sin(p.y * 55.0 + plasmaSeed) * 2.0 + sin(plasmaPhase) * plasmaActivity)
            + 0.15 * sin(p.z * 137.0 + p.y * 91.0 + plasmaSeed);
          float radial = exp(-max(impact - 1.0, 0.0) * plasmaFalloff);
          diffuseColor.a *= plasmaStrength * radial * smoothstep(0.93, 1.01, impact)
            * smoothstep(0.0, 0.1, mu) * mix(1.0, 0.55 + filaments, plasmaFilaments);
          if (plasmaShell > 1.5) diffuseColor.a *= 1.0 - smoothstep(plasmaShell * 0.4, plasmaShell * 0.95, impact);
          #include <opaque_fragment>`);
    };
    material.customProgramCacheKey = () => STELLAR_EFFECTS_VERSION + ':corona';
    const mesh = new THREE.Mesh(sphere!, material); mesh.scale.setScalar(radius); group.add(mesh);
    materials.push(material); (radius > 1.1 ? detail : distant).push(mesh);
    if (recipe.family !== 'N') plasma.push(mesh);
  }
  // Wolf–Rayet: one ray-marched, clumpy, outflowing wind volume (the
  // defining dense wind). Unlike generic coronae it is the class's defining
  // feature, so it stays visible at REAL body size too, at the same schematic
  // WOLF_RAYET_WIND_EXTENT around the physical photosphere (the photosphere
  // radius itself is never changed).
  const wolfRayet = plasmaLayers && WOLF_RAYET_FAMILIES.includes(recipe.family);
  const wind = wolfRayet ? createWolfRayetWind(recipe, profile.color) : null;
  if (wind) {
    group.add(wind.mesh);
    geometries.push(wind.geometry); materials.push(wind.material);
  }
  // M5 Package C (ORR-085): neutron jets lie along the RECORDED spin axis
  // (the photosphere's pole: tilt about local Z, no spin) and stay there; their
  // knots advect outward on simulated time. Optional illustrative pulsar beams
  // are carried round that axis at the recorded RotationPeriod. Unknown tilt
  // uses the same untilted pole as the photosphere (never invented).
  const neutron = plasmaLayers && recipe.family === 'N';
  const spinAxis = new THREE.Group();
  const jetUniforms = { flow: { value: 0 }, detail: { value: 1 } };
  const beamModel = neutron && recipe.pulsarBeam ? pulsarBeamModel(recipe.facts.rotationPeriodSec, recipe.seed) : null;
  const beams = beamModel ? createPulsarBeams(beamModel) : null;
  if (neutron) {
    group.add(spinAxis);
    for (let layer = 0; layer < 3; layer++) {
      const geometry = neutronJetGeometry(recipe.seed, layer);
      const material = neutronJetMaterial(layer, recipe.seed, jetUniforms);
      const mesh = new THREE.Mesh(geometry, material); spinAxis.add(mesh); detail.push(mesh);
      geometries.push(geometry); materials.push(material);
    }
    if (beams) { spinAxis.add(beams.group); geometries.push(...beams.geometries); materials.push(...beams.materials); }
  }
  const position = new THREE.Vector3(), scale = new THREE.Vector3(), cameraPosition = new THREE.Vector3();
  const fading = (objects: THREE.Object3D[]) => {
    const entries: { material: THREE.MeshBasicMaterial; opacity: number }[] = [];
    objects.forEach(object => object.traverse(child => {
      if (child instanceof THREE.Mesh) entries.push({ material: child.material, opacity: child.material.opacity });
    }));
    return entries;
  };
  const distantMaterials = fading(distant), detailMaterials = fading(detail), environmentMaterials = fading(environmentMeshes);
  let lastPixels = 0, environmentPixels = 0, beamFade = 0;
  let fit: EnvironmentFit | null = null;
  /** Drawn environment outer radius in body radii (0 when nothing is drawn). */
  const environmentOuter = () => {
    const environment = young ?? evolved;
    if (!environment || fit?.status === 'no-room' || fit?.status === 'diskless') return 0;
    return fit && fit.status !== 'full' ? fit.visibleOuter : (youngModel ?? evolvedModel)!.outerRadius;
  };
  const setDetail = (pixels: number) => {
    lastPixels = pixels;
    const projected = Number.isFinite(pixels) ? (recipe.family === 'N' ? pixels * 10 : pixels) : 0;
    const lod = stellarEffectLod(projected);
    distant.forEach(mesh => { mesh.visible = lod >= 1; });
    detail.forEach(mesh => { mesh.visible = lod >= 2; });
    // Wind and environments: own projected outer radius (>= 3 px to draw,
    // fading in to 6 px), independent of how small the photosphere is.
    const windPixels = Number.isFinite(pixels) ? pixels * WOLF_RAYET_WIND_EXTENT : 0;
    if (wind) wind.mesh.visible = windPixels >= ENVIRONMENT_MIN_PIXELS;
    environmentPixels = Number.isFinite(pixels) ? pixels * environmentOuter() : 0;
    environmentMeshes.forEach(mesh => { mesh.visible = environmentPixels >= ENVIRONMENT_MIN_PIXELS; });
    for (const entry of environmentMaterials) entry.material.opacity = entry.opacity * Math.max(0, Math.min(1, (environmentPixels - ENVIRONMENT_MIN_PIXELS) / 3));
    // Shells keep their LOD visibility above; loops sit inside the LOD-gated
    // rotating group and are otherwise always on.
    for (const object of plasma) if (!detail.includes(object) && !distant.includes(object)) object.visible = true;
    for (const entry of distantMaterials) entry.material.opacity = entry.opacity * Math.max(0, Math.min(1, (projected - 3) / 3));
    for (const entry of detailMaterials) entry.material.opacity = entry.opacity * Math.max(0, Math.min(1, (projected - 18) / 12));
    // Pulsar beams share the jets' detail LOD (both are close-view layers).
    beamFade = lod >= 2 ? Math.max(0, Math.min(1, (projected - 18) / 12)) : 0;
    if (beams) beams.group.visible = beamFade > 0;
    return lod;
  };
  return {
    group, setDetail,
    /** Visible extent in body radii, following the current environment fit. */
    get extent() {
      if (neutron) return NEUTRON_VISIBLE_EXTENT;
      const base = wolfRayet ? WOLF_RAYET_WIND_EXTENT : plasmaLayers ? 1.32 : 1;
      const environment = young ?? evolved;
      if (!environment || fit?.status === 'no-room') return base;
      return Math.max(base, fit && fit.status !== 'full' ? fit.visibleOuter * 1.05 : environment.extent);
    },
    environment: youngModel ?? evolvedModel,
    /** Projected outer radius (px) of the drawn environment in the last frame. */
    get environmentPixels() { return environmentPixels; },
    /** Orrery room for the environment; never applied in the inspector. */
    setEnvironmentFit: (next: EnvironmentFit | null) => { fit = next; young?.setFit(next); evolved?.setFit(next); setDetail(lastPixels); },
    update: (utcMs: number, warp: number, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, viewportHeight: number, meridian = 0) => {
      const state = stellarActivity(recipe.seed, utcMs, warp);
      phase.value = state.phase; activity.value = state.strength; pulse.value = state.pulse * profile.activity;

      const pose = spinAt({ RotationPeriod: recipe.facts.rotationPeriodSec, AxialTilt: recipe.facts.axialTiltRad }, utcMs);
      rotating.rotation.set(0, pose.angleRad + meridian, pose.tiltRad ?? 0, 'ZYX');
      group.getWorldPosition(position); group.getWorldScale(scale); camera.getWorldPosition(cameraPosition);
      if (young) {
        // Same pole and tilt as the photosphere, but the dust never spins rigidly with it.
        young.equator.rotation.set(0, 0, pose.tiltRad ?? 0, 'ZYX');
        young.update(utcMs, state.strength, state.phase, camera);
      }
      const depth = camera instanceof THREE.OrthographicCamera ? 1 : Math.max(1e-9, position.distanceTo(cameraPosition));
      const pixels = scale.x * viewportHeight * camera.projectionMatrix.elements[5] / (2 * depth);
      if (evolved) {
        // Environment follows the recorded pole/tilt, never the photospheric spin.
        evolvedFrame.rotation.set(0, 0, pose.tiltRad ?? 0, 'ZYX');
        evolved.update(utcMs, camera, scale.x, pixels, state.strength);
      }
      // Wind clumps flow outward; at extreme warp the flow settles (no flicker).
      wind?.update(camera, scale.x, pixels * WOLF_RAYET_WIND_EXTENT, utcMs, state.strength);
      setDetail(pixels);
      if (neutron) {
        spinAxis.rotation.set(0, 0, pose.tiltRad ?? 0);
        const flow = jetFlowFrame(utcMs, warp, recipe.seed);
        jetUniforms.flow.value = flow.flow; jetUniforms.detail.value = flow.detail;
        if (beams && beamModel) beams.update(pulsarBeamFrame(beamModel, pose.angleRad + meridian, warp), beamFade);
      }
    },
    /** M5 Package C QA hook: neutron jet flow and pulsar-beam state (null otherwise). */
    neutronState: () => neutron ? { flow: jetUniforms.flow.value, detail: jetUniforms.detail.value, beamStatus: beamModel?.status ?? 'off',
      beams: beams?.state() ?? null, beamVisible: !!beams?.group.visible,
      jetVisible: spinAxis.children.some(c => c instanceof THREE.Mesh && c.visible) } : null,
    dispose: () => { geometries.splice(0).forEach(g => g.dispose()); materials.splice(0).forEach(m => m.dispose()); }
  };
}
