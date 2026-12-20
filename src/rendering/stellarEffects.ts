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
import type { StellarActivityRuntime } from '../domain/stellarActivityRuntime.ts';
import { createPlasmaRibbons } from './stellarPlasmaRibbons.ts';
import { MAX_ACTIVE_REGIONS } from '../domain/stellarActivitySchedule.ts';
import { REGION_VEC4 } from '../domain/stellarActivityRuntime.ts';
import { PLASMA_GAINS } from '../domain/stellarAppearanceMode.ts';
import { decretionDisk, windProfile } from '../domain/stellarWindModel.ts';
import { createVolume } from './volumetric.ts';
import { ACTIVITY_EPOCH_MS, positiveMod, retention } from '../domain/stellarActivityTime.ts';
import { R_SUN_M, activityDraw } from '../domain/stellarActivityProfile.ts';
import { EJECTION_WINDOW_MS, ejectionAt, ejectionRecipe, ejectionSpecs } from '../domain/stellarEvolvedEvents.ts';
import type { EjectionSpec } from '../domain/stellarEvolvedEvents.ts';
import { windowIndex } from '../domain/stellarActivityTime.ts';
import { modePhase } from '../domain/stellarVariability.ts';
import { plasmaLayerPlan } from '../domain/stellarPlasmaPlan.ts';
import { stellarGlowSpec } from '../domain/stellarGlow.ts';
import { createStellarGlow, STELLAR_DITHER_GLSL } from './stellarGlow.ts';
import { createTwistedMagnetosphere } from './neutronMagnetosphere.ts';

/** v0.5.6 View Settings: `plasma: false` (Stellar plasma switched off) creates
 * NO chromosphere/corona shells, prominence loops, neutron jets/pulsar beams
 * or Wolf-Rayet wind: no geometry, materials, programs or per-frame work.
 * Illustrative environments keep their own switches. */
export interface StellarEffectOptions {
  readonly plasma?: boolean;
  /** The star's shared activity runtime (anchored filaments/eruptions follow its regions). */
  readonly activity?: StellarActivityRuntime | null;
}

/** Geometric plasma layers share the opaque scene's depth encoding. No fullscreen bloom, scene
 * light or sampled reference art; the only halo is the display glow (third pass B2), sized in
 * displayed stellar radii and fading to zero at its own edge. */
/** Third pass B1: projected photosphere radius (px) above which the spicule fringe is drawn. */
const CLOSE_PIXELS = 240;

export function createStellarEffects(recipe: StellarRecipe, options: StellarEffectOptions = {}) {
  const profile = stellarEffectRecipe(recipe);
  const plasmaLayers = options.plasma !== false;
  const group = new THREE.Group();
  // Item 2: every LOD-hidden layer is compiled during scene preparation (scenePreparation.ts).
  group.userData.prepareHidden = true;
  const geometries: THREE.BufferGeometry[] = [], materials: THREE.Material[] = [];
  const detail: THREE.Object3D[] = [], distant: THREE.Object3D[] = [];
  /** Third pass B1: layers shown only in close views (photosphere radius >= CLOSE_PIXELS). */
  const close: THREE.Object3D[] = [];
  const phase = { value: 0 }, activity = { value: 1 }, pulse = { value: 0 };
  const rotating = new THREE.Group();
  group.add(rotating);
  // Third pass B2/G1: soft display glow on every luminous star (Natural and Enhanced alike).
  const glowSpec = stellarGlowSpec({ family: recipe.family, temperatureK: recipe.facts.temperatureK, blackHole: recipe.blackHole });
  // Created with the plasma layers (removed with them when Stellar plasma is off) and shown by the
  // same projected-size LOD as the distant layers (fading in from 3 px).
  const glow = glowSpec && plasmaLayers ? createStellarGlow(glowSpec, recipe.color) : null;
  if (glow) { group.add(glow.mesh); geometries.push(glow.geometry); materials.push(glow.material); distant.push(glow.mesh); }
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
  // Stars with a living magnetic photosphere draw GPU ribbons anchored to their
  // modeled active regions instead of the former static seeded loop arcade.
  // Owner review item 12: with a runtime, the runtime decides (no regions = no loops); the seeded
  // M5 arcade is only the legacy path for callers without a runtime.
  const layerPlan = plasmaLayerPlan(profile, recipe.family, options.activity?.profile ?? null, options.activity?.neutron ?? null);
  const ribbons = plasmaLayers && options.activity && layerPlan.loops === 'ribbons' ? createPlasmaRibbons(options.activity) : null;
  if (ribbons) {
    rotating.add(ribbons.mesh); detail.push(rotating); plasma.push(ribbons.mesh);
  } else if (plasmaLayers && layerPlan.loops === 'legacy') {
    const geometry = prominenceGeometry(recipe.seed, profile.loops, profile.height);
    const material = filamentMaterial(profile.color, 0.65, phase, activity, pulse);
    const loops = new THREE.Mesh(geometry, material);
    rotating.add(loops); detail.push(rotating); plasma.push(loops);
    geometries.push(geometry); materials.push(material);
  } else rotating.visible = false;
  // Optional, explicitly illustrative young-star environment (display toggle).
  const youngModel = recipe.environment && recipe.youngStar ? youngStarEnvironment(recipe) : null;
  // Optional, explicitly illustrative S-type/Carbon/Wolf–Rayet environment.
  // Hot-star wind model (beta law, CIRs, confinement) and conditional Be disk.
  const hotWind = options.activity && (recipe.family === 'O' || recipe.family === 'B') ? windProfile(options.activity.profile) : null;
  // Wolf-Rayet wind transport, evolved-star ejections and Mira-like shocks.
  const wrWind = options.activity && WOLF_RAYET_FAMILIES.includes(recipe.family) ? windProfile(options.activity.profile) : null;
  const ejection = options.activity && recipe.environment ? ejectionRecipe(options.activity.profile) : null;
  const mira = options.activity && recipe.environment && options.activity.variability.kind === 'mira' ? options.activity.variability.modes[0] : null;
  let ejectionWindow = Number.NaN, ejectionList: EjectionSpec[] = [];
  // Conditional UX Ori-like dimming. A seeded subset of disk-bearing young
  // stars has clumpy inner-rim material; when the view is close to edge-on, clumps orbiting at the
  // rim cross the sight line. Display-only (photosphere brightness via the shared runtime).
  const uxOri = options.activity && recipe.youngStar && options.activity.profile.identity !== null
    && activityDraw(options.activity.profile.identity, 'ux-ori', 'eligible') < 0.35 ? {
      depth: 0.3 + 0.5 * activityDraw(options.activity.profile.identity, 'ux-ori', 'depth'),
      p1: (2 + 6 * activityDraw(options.activity.profile.identity, 'ux-ori', 'p1')) * 86400000,
      p2: (5 + 20 * activityDraw(options.activity.profile.identity, 'ux-ori', 'p2')) * 86400000,
      phase: activityDraw(options.activity.profile.identity, 'ux-ori', 'phase') } : null;
  const viewLocal = new THREE.Vector3(), diskAxis = new THREE.Vector3(), diskQuat = new THREE.Quaternion();
  const beDisk = options.activity && recipe.family === 'B' && recipe.environment ? decretionDisk(options.activity.profile) : null;
  const evolvedModel = recipe.environment && !recipe.youngStar ? evolvedStarEnvironment({ ...recipe, windStrength: hotWind?.density ?? 0 }) : null;
  const rcb = recipe.family === 'CHd' && evolvedModel?.morphology === 'dust-puffs' && options.activity?.profile.identity ? true : false;
  const evolved = evolvedModel && evolvedModel.innerRadius > 0 ? createEvolvedEnvironment(evolvedModel) : null;
  const evolvedFrame = new THREE.Group();
  if (evolved) {
    evolvedFrame.add(evolved.group); group.add(evolvedFrame);
    environmentMeshes.push(...evolved.meshes); geometries.push(...evolved.geometries); materials.push(...evolved.materials);
  }
  const disk = beDisk?.eligible ? createVolume({ kind: 'decretion-disk', outer: beDisk.outerRadius, inner: 1, seed: recipe.seed, density: 0.9,
    emission: 1, extinction: 0.6, clump: 0, filament: 0, turbulence: 0.3, anisotropy: 0, colorInner: recipe.color, colorOuter: 0xc8d4ff }) : null;
  if (disk && beDisk) {
    disk.uniforms.volDisk.value.set(beDisk.densityIndex, beDisk.opening, beDisk.outerRadius, 0);
    if (!evolved) group.add(evolvedFrame);
    evolvedFrame.add(disk.mesh); environmentMeshes.push(disk.mesh); geometries.push(disk.geometry); materials.push(disk.material);
  }
  // Retarded-time transport scale: R / vinf in ms (recorded radius, else an illustrative prior).
  const flowMs = hotWind && hotWind.terminalKms > 0 ? ((options.activity!.profile.derived.radiusSolar ?? 8) * R_SUN_M) / (hotWind.terminalKms * 1000) * 1000 : 0;
  const young = youngModel ? createYoungEnvironment(youngModel) : null;
  if (young) {
    group.add(young.equator); rotating.add(young.spinning);
    if (young.spinning.children.length) rotating.visible = true;
    // Disk reads at modest sizes; funnels/hotspots/outflow only in close views.
    environmentMeshes.push(...young.distant); detail.push(...young.detail);
    geometries.push(...young.geometries); materials.push(...young.materials);
  }
  const shells = !plasmaLayers ? [] : recipe.family === 'N'
    // Third pass G1: the compact halo is dimmer than the surface it comes off (was 0.8/0.7, brighter
    // than the disc in Enhanced) and is drawn in BOTH modes.
    ? (layerPlan.neutronShells ? [[1.045, layerPlan.chromosphere * 0.15, 38], [2.5, 0.15, 1], [8, 0.1, 0.5]] : [])
    : [[1.06, layerPlan.chromosphere, 38], [1.32, layerPlan.corona, 11],
      // Item 4 (ST-G): a faint solar-type wind, drawn ONLY in Enhanced (gated per frame by plasmaWindGate).
      ...(recipe.family === 'G' && layerPlan.corona > 0 ? [[3.2, 0.05, 1.1]] : [])];
  const sphere = shells.some(([, strength]) => strength !== 0) ? new THREE.SphereGeometry(1, 56, 36) : null;
  if (sphere) geometries.push(sphere);
  // chromosphere/corona coupled to the shared active regions (streamers above
  // regions, plage-brightened spicule network, quiet coronal holes elsewhere), animated on
  // simulation time with 5F retention. Shells stay unrotated; regions are rotated into them.
  const coupled = !!options.activity && options.activity.profile.magnetic.corona > 0 && recipe.family !== 'N';
  const shellCoupling = {
    actRegions: { value: options.activity?.regions ?? new Float32Array(MAX_ACTIVE_REGIONS * REGION_VEC4 * 4) }, actRegionCount: { value: 0 },
    plasmaBodyFromShell: { value: new THREE.Matrix3() }, plasmaSeconds: { value: 0 },
    plasmaCoupling: { value: new THREE.Vector4(coupled ? 1 : 0, 1, 1, options.activity?.profile.magnetic.corona ?? 0) },
    // Magnetar-like bursts / giant flares brighten the compact magnetosphere glow (display only).
    plasmaBurst: { value: 1 },
    // Item 6: chromospheric (spicule) strength from the individual magnetic profile (faint or none for
    // hot F past the Kraft break and quiet stars); seeded tilted dipole axis + polar-hole size.
    plasmaChromo: { value: options.activity ? (coupled ? Math.max(0, options.activity.profile.magnetic.chromosphere) : 0.6) : 1 },
    plasmaDipole: { value: new THREE.Vector4(0, 1, 0, 0) },
    plasmaSmooth: { value: recipe.family === 'N' ? 1 : 0 },
    plasmaWindGate: { value: 0 },
    // Item 19: the neutron magnetosphere glow is non-visible radiation, drawn only in Enhanced.
    plasmaMagnetosphereGate: { value: 0 }
  };
  if (options.activity && options.activity.profile.identity !== null) {
    const id = options.activity.profile.identity;
    const tilt = 0.35 * activityDraw(id, 'corona', 'dipole-tilt'), az = 2 * Math.PI * activityDraw(id, 'corona', 'dipole-azimuth');
    shellCoupling.plasmaDipole.value.set(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az), 0.6);
  }
  const shellRotation = new THREE.Matrix4();
  for (const [radius, strength, sharpness] of shells) {
    if (strength === 0) continue;
    const material = new THREE.MeshBasicMaterial({ color: profile.color, transparent: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      depthTest: true, depthWrite: false, toneMapped: false });
    material.onBeforeCompile = shader => {
      shader.uniforms.plasmaShell = { value: radius };
      shader.uniforms.plasmaStrength = { value: strength };
      shader.uniforms.plasmaFalloff = { value: sharpness };
      shader.uniforms.plasmaSeed = { value: (recipe.seed % 10007) / 10007 * 30 };
      shader.uniforms.plasmaPhase = phase;
      shader.uniforms.plasmaActivity = activity;
      Object.assign(shader.uniforms, shellCoupling);
      // Fourth pass A3/B3: the star's view-space centre and radius, for an exact per-pixel impact
      // parameter (the shell's own faceted normals misplaced the limb by ~1 px and lit a rim).
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nuniform float plasmaShell; varying vec3 plasmaNormal; varying vec3 plasmaView; varying vec3 plasmaLocal; varying vec4 plasmaStar;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nplasmaNormal = normalize(normalMatrix * normal); plasmaView = -(modelViewMatrix * vec4(position, 1.0)).xyz; plasmaLocal = normal;'
          + '\nplasmaStar = vec4((modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz, length((modelViewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz) / plasmaShell);');
      // Fourth pass A4: white-noise dither after tone mapping and encoding (STELLAR_DITHER_GLSL).
      // The contribution is premultiplied here (blend One/One) so the dither is one step of the light
      // actually added; alpha is left untouched (A2: never opaque in a transparent canvas).
      shader.fragmentShader = shader.fragmentShader.replace('#include <dithering_fragment>', 'gl_FragColor.rgb = stellarDither(gl_FragColor.rgb * gl_FragColor.a); gl_FragColor.a = 0.0;');
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
        ${STELLAR_DITHER_GLSL}
        varying vec3 plasmaNormal; varying vec3 plasmaView; varying vec3 plasmaLocal; varying vec4 plasmaStar;
        uniform float plasmaShell, plasmaStrength, plasmaFalloff, plasmaSeed, plasmaPhase, plasmaActivity;
        uniform vec4 actRegions[${MAX_ACTIVE_REGIONS * REGION_VEC4}]; uniform int actRegionCount; uniform mat3 plasmaBodyFromShell;
        uniform float plasmaSeconds; uniform vec4 plasmaCoupling; // enabled, spicule retention, display gain, corona strength
        uniform float plasmaBurst, plasmaChromo, plasmaSmooth, plasmaWindGate, plasmaMagnetosphereGate; uniform vec4 plasmaDipole;
        float plasmaHash(vec3 c) { return fract(sin(dot(c, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float plasmaNoise(vec3 x) {
          vec3 i = floor(x), f = x - i; f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(plasmaHash(i), plasmaHash(i + vec3(1, 0, 0)), f.x), mix(plasmaHash(i + vec3(0, 1, 0)), plasmaHash(i + vec3(1, 1, 0)), f.x), f.y),
            mix(mix(plasmaHash(i + vec3(0, 0, 1)), plasmaHash(i + vec3(1, 0, 1)), f.x), mix(plasmaHash(i + vec3(0, 1, 1)), plasmaHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
        }`)
        .replace('#include <opaque_fragment>', `
          // Issue #105 item 6 (owner review): no sine-wave textures (the former "filaments" and
          // spicule striations made a comb and a slanted ripple). Emission depends on the height
          // above the projected limb (impact - 1, in stellar radii) and on soft, seeded value-noise
          // fields evaluated in the BODY frame (they rotate with the star and evolve on UTC).
          // Exact impact parameter of this pixel's ray from the star centre, in stellar radii.
          vec3 plasmaRay = isOrthographic ? vec3(0.0, 0.0, -1.0) : normalize(-plasmaView);
          vec3 plasmaOc = isOrthographic ? vec3(plasmaStar.xy + plasmaView.xy, 0.0) : plasmaStar.xyz;
          float impact = isOrthographic ? length(plasmaOc.xy) / plasmaStar.w
            : length(plasmaOc - dot(plasmaOc, plasmaRay) * plasmaRay) / plasmaStar.w;
          float h = impact - 1.0;
          vec3 p = normalize(plasmaLocal);
          vec3 b = plasmaCoupling.x > 0.5 ? plasmaBodyFromShell * p : p;
          float t = plasmaSeconds;
          float regions = 0.0;
          if (plasmaCoupling.x > 0.5) {
            for (int i = 0; i < actRegionCount; i++) {
              vec4 cw = actRegions[i * ${REGION_VEC4}], fa = actRegions[i * ${REGION_VEC4} + 1];
              regions += fa.w * exp(-max(0.0, 1.0 - dot(b, cw.xyz)) / (cw.w * cw.w * (plasmaShell > 1.1 ? 9.0 : 2.5)));
            }
          }
          float alpha;
          if (plasmaShell < 1.1) {
            // Chromosphere: a thin, irregular spicule fringe right at the limb, rooted on the
            // supergranular network (~18 cells per radius), with seeded height and slow renewal.
            // Never a bright ring: it sits off-limb, fades into the disc and stays faint.
            // Neutron stars (plasmaSmooth = 1): a smooth compact glow outside the limb instead.
            float net = mix(plasmaNoise(b * 18.0 + plasmaSeed + vec3(0.0, 0.0, t / 600.0)), 0.75, plasmaSmooth);
            float tall = mix(plasmaNoise(b * 41.0 - plasmaSeed + vec3(t / 300.0, 0.0, 0.0)), 0.75, plasmaSmooth);
            float height = 0.006 + 0.022 * net * net * (0.6 + 0.8 * tall);
            // Fourth pass B4 (reviewer: a bright 1-2 px rim line on the G1/F4 limbs at close range): the
            // fringe starts just OUTSIDE the limb (no light over the disc) and stays faint, well below
            // the extreme limb it sits on (the white-light chromosphere is barely visible).
            float aaChromo = max(fwidth(h), 1e-4);
            float fringe = exp(-max(h, 0.0) / height) * smoothstep(0.0, max(2.0 * aaChromo, 0.004), h);
            alpha = 0.35 * plasmaStrength * fringe * (0.35 + 0.65 * plasmaCoupling.y) * (0.75 + 1.1 * regions) * plasmaChromo;
          } else {
            // Corona: the soft, irregular base glow (0.8.0 character) plus broad streamers over
            // active regions that taper radially, and darker polar coronal holes from a seeded
            // low-order (tilted dipole) field whose size follows the activity cycle.
            float irregular = 0.75 + 0.5 * plasmaNoise(b * 2.6 + plasmaSeed);
            float hole = smoothstep(0.55, 0.9, abs(dot(b, plasmaDipole.xyz))) * plasmaDipole.w;
            float streamer = clamp(regions, 0.0, 1.5);
            float falloff = plasmaFalloff * (1.0 - 0.45 * min(streamer, 1.0));
            // Third pass B1: a soft start (no line at the limb) and a broader decay; the white-light
            // corona is faint, so Natural keeps it well below the limb's brightness.
            // Fourth pass A3: ONE continuous falloff from the limb outward (no peak above the limb and
            // no slope break where the shell ends). The light starts at the limb (an antialiased step just
            // outside it, so it never adds a rim over the disc) and decays to exactly zero, with zero
            // slope, at the shell radius: the former soft start peaked ~0.03 R above the limb and the
            // shell-edge cut bent the decay near 1.18 R (two of the B hypergiant's "bullseye" rings).
            float hMax = max(plasmaShell * 0.998 - 1.0, 1e-3);
            float aaH = max(fwidth(h), 1e-4);
            float window = 1.0 - min(max(h, 0.0) / hMax, 1.0) * min(max(h, 0.0) / hMax, 1.0);
            // Fifth pass A2: continuous ACROSS the limb. The fourth pass started it from zero over 2 px
            // outside the limb, which left a 1-2 px dark gap between the limb-darkened disc edge and the
            // corona (Sluemaei B: -5 levels at 1.01 R). Over the disc the front half of the shell adds
            // half the limb value (the back half is hidden by the star), fading in over the outermost
            // 12 % of the radius; outside, the full value from the limb on. Not for the smooth compact
            // neutron-star magnetosphere (it drew a +8-level rim over the bright disc's edge).
            float overDisc = 0.5 * (1.0 - plasmaSmooth) * smoothstep(-0.12, 0.0, h);
            float radial = exp(-max(h, 0.0) * falloff * 0.5) * mix(overDisc, 1.0, smoothstep(-aaH, aaH, h)) * window * window;
            float coupling = plasmaCoupling.x > 0.5 ? (0.35 + 0.65 * plasmaCoupling.w) * (0.7 + 1.3 * streamer) * (1.0 - 0.65 * hole) : 1.0;
            alpha = min(plasmaStrength * radial * irregular * coupling * plasmaCoupling.z, plasmaStrength * 1.6);
          }
          // Third pass A1: every shell fades to exactly zero before its own geometric edge (the
          // former mu-only fade left a ~3 % step at the corona's 1.32 R silhouette: a hard shell).
          // The corona (above) already reaches zero with zero slope at its shell (fourth pass A3).
          float shellEdge = plasmaShell < 1.1 ? 1.0 - smoothstep(1.0 + 0.55 * (plasmaShell - 1.0), plasmaShell * 0.998, impact) : 1.0;
          diffuseColor.a *= alpha * shellEdge * plasmaBurst;
          if (plasmaShell > 1.5) diffuseColor.a *= 1.0 - smoothstep(plasmaShell * 0.4, plasmaShell * 0.95, impact);
          if (plasmaShell > 3.0 && plasmaSmooth < 0.5) diffuseColor.a *= plasmaWindGate;
          if (plasmaShell > 1.5 && plasmaSmooth > 0.5) diffuseColor.a *= plasmaMagnetosphereGate;
          #include <opaque_fragment>`);
    };
    material.customProgramCacheKey = () => STELLAR_EFFECTS_VERSION + ':corona:coupled-8';
    const mesh = new THREE.Mesh(sphere!, material); mesh.scale.setScalar(radius); group.add(mesh);
    // Third pass B1: the spicule fringe (1.06) is a close-view layer too; at overview and mid zoom it
    // drew a thin bright rim line (spicules are not visible in white light at those scales).
    materials.push(material); (radius > 1.1 ? detail : recipe.family !== 'N' ? close : distant).push(mesh);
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
  // Beams only for pulsar-like profiles (and the Hot & compact toggle); material
  // jets only when independently eligible (no longer unconditional, audit finding).
  // Both viewers always pass the runtime; the legacy no-runtime API keeps its M5 behaviour.
  const nsProfile = options.activity ? options.activity.neutron : undefined;
  const beamModel = neutron && recipe.pulsarBeam && (nsProfile === undefined || nsProfile?.beams) ? pulsarBeamModel(recipe.facts.rotationPeriodSec, recipe.seed) : null;
  const beams = beamModel ? createPulsarBeams(beamModel) : null;
  if (neutron) {
    group.add(spinAxis);
    for (let layer = 0; layer < (nsProfile === undefined || nsProfile?.jets ? 3 : 0); layer++) {
      const geometry = neutronJetGeometry(recipe.seed, layer);
      const material = neutronJetMaterial(layer, recipe.seed, jetUniforms);
      const mesh = new THREE.Mesh(geometry, material); spinAxis.add(mesh); detail.push(mesh);
      geometries.push(geometry); materials.push(material);
    }
    if (beams) { spinAxis.add(beams.group); geometries.push(...beams.geometries); materials.push(...beams.materials); }
  }
  // Third pass G3: twisted magnetosphere for magnetar-like / combined profiles, Enhanced only (see update).
  const magnetosphere = neutron && nsProfile?.magnetar ? createTwistedMagnetosphere(recipe.seed, nsProfile.magnetar.twist) : null;
  const corotation = new THREE.Group();
  if (magnetosphere) {
    spinAxis.add(corotation); corotation.add(magnetosphere.frame); detail.push(magnetosphere.mesh);
    geometries.push(magnetosphere.geometry); materials.push(magnetosphere.material);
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
    close.forEach(mesh => { mesh.visible = projected >= CLOSE_PIXELS; });
    // Wind and environments: own projected outer radius (>= 3 px to draw,
    // fading in to 6 px), independent of how small the photosphere is.
    const windPixels = Number.isFinite(pixels) ? pixels * WOLF_RAYET_WIND_EXTENT : 0;
    if (wind) wind.mesh.visible = windPixels >= ENVIRONMENT_MIN_PIXELS;
    environmentPixels = Number.isFinite(pixels) ? pixels * environmentOuter() : 0;
    environmentMeshes.forEach(mesh => { mesh.visible = environmentPixels >= ENVIRONMENT_MIN_PIXELS; });
    for (const entry of environmentMaterials) entry.material.opacity = entry.opacity * Math.max(0, Math.min(1, (environmentPixels - ENVIRONMENT_MIN_PIXELS) / 3));
    // Shells keep their LOD visibility above; loops sit inside the LOD-gated
    // rotating group and are otherwise always on.
    for (const object of plasma) if (!detail.includes(object) && !distant.includes(object) && !close.includes(object)) object.visible = true;
    for (const entry of distantMaterials) entry.material.opacity = entry.opacity * Math.max(0, Math.min(1, (projected - 3) / 3));
    for (const entry of detailMaterials) entry.material.opacity = entry.opacity * Math.max(0, Math.min(1, (projected - 18) / 12));
    // Pulsar beams share the jets' detail LOD (both are close-view layers).
    beamFade = lod >= 2 ? Math.max(0, Math.min(1, (projected - 18) / 12)) : 0;
    if (beams) beams.group.visible = beamFade > 0;
    return lod;
  };
  return {
    group, setDetail,
    /** Fourth pass A2: the display glow's current outer radius (displayed radii; 0 without a glow). */
    get glowOuter() { return glow ? glow.uniforms.glowOuter.value : 0; },
    /** Fourth pass A2: a framed view (the inspector) limits the glow so it fades to zero inside the
     * frame; the profile keeps its shape over the shorter span (never a clipped edge). */
    limitGlow(maxOuter: number) { if (glow && glowSpec) glow.uniforms.glowOuter.value = Math.max(1.05, Math.min(glowSpec.outer, maxOuter)); },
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
    update: (utcMs: number, warp: number, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, viewportHeight: number, meridian = 0,
      display: { enhanced: boolean; transients: boolean } = { enhanced: false, transients: true }, _activity: StellarActivityRuntime | null = null) => {
      const state = stellarActivity(recipe.seed, utcMs, warp);
      phase.value = state.phase; activity.value = state.strength; pulse.value = state.pulse * profile.activity;

      const pose = spinAt({ RotationPeriod: recipe.facts.rotationPeriodSec, AxialTilt: recipe.facts.axialTiltRad }, utcMs);
      rotating.rotation.set(0, pose.angleRad + meridian, pose.tiltRad ?? 0, 'ZYX');
      group.getWorldPosition(position); group.getWorldScale(scale); camera.getWorldPosition(cameraPosition);
      if (young) {
        // Same pole and tilt as the photosphere, but the dust never spins rigidly with it.
        young.equator.rotation.set(0, 0, pose.tiltRad ?? 0, 'ZYX');
        // Environment motion follows analytic UTC phase; only its display weight depends on warp.
        young.update(utcMs, state.strength, state.phase, camera);
        if (uxOri && options.activity) {
          young.equator.getWorldPosition(position); camera.getWorldPosition(viewLocal);
          viewLocal.sub(position).normalize();
          diskAxis.set(0, 1, 0).applyQuaternion(young.equator.getWorldQuaternion(diskQuat));
          const c = 0.5 + 0.5 * Math.sin(2 * Math.PI * (positiveMod(utcMs - ACTIVITY_EPOCH_MS, uxOri.p1) / uxOri.p1 + uxOri.phase))
            * Math.sin(2 * Math.PI * positiveMod(utcMs - ACTIVITY_EPOCH_MS, uxOri.p2) / uxOri.p2);
          const keep = retention(Math.abs(warp) * 1000 / 30, uxOri.p1 * 0.1);
          const clumps = keep * Math.max(0, Math.min(1, (c - 0.4) / 0.5)) + (1 - keep) * 0.3;
          // Item 11: no uniform photosphere multiplier any more; the clumps are disk DENSITY, so the
          // star dims per pixel only where the disk actually lies along the sight line.
          options.activity.occultation.value = 0;
          young.setClump(uxOri.depth * clumps);
        }
      }
      const depth = camera instanceof THREE.OrthographicCamera ? 1 : Math.max(1e-9, position.distanceTo(cameraPosition));
      const pixels = scale.x * viewportHeight * camera.projectionMatrix.elements[5] / (2 * depth);
      if (evolved) {
        // Environment follows the recorded pole/tilt, never the photospheric spin.
        evolvedFrame.rotation.set(0, 0, pose.tiltRad ?? 0, 'ZYX');
        evolved.update(utcMs, camera, scale.x, pixels, state.strength);
        if (evolved.uniforms && hotWind && flowMs > 0) {
          const exposure = Math.abs(warp) * 1000 / 30;
          const u = evolved.uniforms, clumpScale = 0.6, period = 32 / clumpScale;
          const resolved = retention(exposure, flowMs * 0.3) > 0.5;
          u.volFlow.value.set(positiveMod((utcMs - ACTIVITY_EPOCH_MS) / flowMs, period), hotWind.baseKms / hotWind.terminalKms, resolved ? 1 : 0, clumpScale);
          const spin = positiveMod(pose.angleRad, 2 * Math.PI), P = options.activity!.profile.derived.rotationDays;
          u.volCir.value.set(hotWind.cirCount, spin, P === null ? 0 : (2 * Math.PI / (Math.abs(P) * 86400000)) * flowMs * Math.sign(P), 0.35);
          u.volCirAz.value.set(hotWind.cirAzimuths[0] ?? 0, hotWind.cirAzimuths[1] ?? 0, hotWind.cirAzimuths[2] ?? 0, hotWind.cirAzimuths[3] ?? 0);
          u.volConfine.value.set(hotWind.confinement.alfvenRadius, hotWind.confinement.obliquity, spin, hotWind.confinement.eligible ? 1 : 0);
        }
      }
      if (rcb && options.activity) {
        // Item 4/11 (CHd): conservative R CrB-like line-of-sight fades: a dust cloud condenses in front
        // of the star in seeded years (fast decline ~10 d, slow recovery), display only, Transients only.
        const year = 365.25 * 86400000, w = windowIndex(utcMs, year), id = options.activity.profile.identity!;
        let fade = 0;
        for (const k of [w - 1, w]) {
          if (activityDraw(id, 'rcb', 'year' + k) >= 0.3) continue;
          const start = ACTIVITY_EPOCH_MS + k * year + activityDraw(id, 'rcb', 'start' + k) * year * 0.6;
          const depth = 0.3 + 0.3 * activityDraw(id, 'rcb', 'depth' + k), recover = (60 + 140 * activityDraw(id, 'rcb', 'recover' + k)) * 86400000;
          const age = utcMs - start;
          if (age < 0 || age > 10 * 86400000 + recover) continue;
          fade = Math.max(fade, depth * (age < 10 * 86400000 ? age / (10 * 86400000) : 1 - (age - 10 * 86400000) / recover));
        }
        options.activity.occultation.value = display.transients ? fade : 0;
      }
      if (evolved?.uniforms && (ejection?.eligible || mira) && options.activity) {
        const u = evolved.uniforms;
        if (ejection?.eligible) {
          const w = windowIndex(utcMs, EJECTION_WINDOW_MS);
          if (w !== ejectionWindow) {
            ejectionWindow = w; ejectionList = [];
            for (let i = w - 8; i <= w; i++) ejectionList.push(...ejectionSpecs(options.activity.profile, ejection, i));
          }
          let k = 0;
          for (const spec of ejectionList) {
            const s = k < 2 && display.transients ? ejectionAt(spec, utcMs) : null;
            if (!s) continue;
            u.volEject.value[k].set(spec.direction[0], spec.direction[1], spec.direction[2], s.radius);
            u.volEjectShape.value[k].set(s.size, s.density, s.dust, 1);
            k++;
          }
          for (; k < 2; k++) u.volEjectShape.value[k].w = 0;
        }
        if (mira) u.volPulse.value.set(modePhase(mira, utcMs) / (2 * Math.PI), retention(Math.abs(warp) * 1000 / 30, mira.periodMs * 0.2) * 0.6, 6, 1);
      }
      if (wind && wrWind && wrWind.terminalKms > 0) {
        const flow = ((options.activity!.profile.derived.radiusSolar ?? 5) * R_SUN_M) / (wrWind.terminalKms * 1000) * 1000;
        const u = wind.uniforms, period = 32 / 0.7;
        u.volFlow.value.set(positiveMod((utcMs - ACTIVITY_EPOCH_MS) / flow, period), wrWind.baseKms / wrWind.terminalKms,
          retention(Math.abs(warp) * 1000 / 30, flow * 0.3) > 0.5 ? 1 : 0, 0.7);
        const P = options.activity!.profile.derived.rotationDays;
        u.volCir.value.set(wrWind.cirCount, positiveMod(pose.angleRad, 2 * Math.PI), P === null ? 0 : (2 * Math.PI / (Math.abs(P) * 86400000)) * flow * Math.sign(P), 0.4);
        u.volCirAz.value.set(wrWind.cirAzimuths[0] ?? 0, wrWind.cirAzimuths[1] ?? 0, 0, 0);
      }
      if (disk && beDisk) {
        disk.update(camera, scale.x, pixels * beDisk.outerRadius, utcMs, retention(Math.abs(warp) * 1000 / 30, 86400000) > 0.5 ? 1 : 0);
        disk.uniforms.volDisk.value.w = 2 * Math.PI * positiveMod((utcMs - ACTIVITY_EPOCH_MS) / (beDisk.precessionDays * 86400000), 1);
      }
      // Wind clumps flow outward; at extreme warp the flow settles (no flicker).
      wind?.update(camera, scale.x, pixels * WOLF_RAYET_WIND_EXTENT, utcMs, state.strength);
      setDetail(pixels);
      if (ribbons && rotating.visible) ribbons.update(utcMs, warp, display.enhanced, display.transients, camera, viewportHeight);
      if (coupled && options.activity) {
        shellCoupling.actRegionCount.value = options.activity.regionCount;
        shellRotation.makeRotationFromQuaternion(rotating.quaternion).invert();
        shellCoupling.plasmaBodyFromShell.value.setFromMatrix4(shellRotation);
        shellCoupling.plasmaSeconds.value = positiveMod(utcMs - ACTIVITY_EPOCH_MS, 7_200_000) / 1000;
        const gains = display.enhanced ? PLASMA_GAINS.enhanced : PLASMA_GAINS.natural;
        shellCoupling.plasmaCoupling.value.set(1, retention(Math.abs(warp) * 1000 / 30, 300000), gains.corona, options.activity.profile.magnetic.corona);
        shellCoupling.plasmaWindGate.value = display.enhanced ? 1 : 0;
      }
      if (neutron && nsProfile && options.activity) {
        const m = options.activity.magnetar;
        // Third pass G1 (owner): Natural shows the SAME surface and glow as Enhanced, without beams and
        // bursts; burst/outburst brightening and the magnetar twist stay Enhanced-only (illustrative).
        // The magnetar twist no longer brightens the glow (it made the Enhanced halo outshine the disc and
        // differ from Natural); only transient bursts do, in Enhanced.
        shellCoupling.plasmaBurst.value = display.enhanced ? 1 + 4 * Math.max(m.burst, m.giantFlare) + 0.5 * m.outburst : 1;
        shellCoupling.plasmaMagnetosphereGate.value = 1;
      }
      if (neutron) {
        spinAxis.rotation.set(0, 0, pose.tiltRad ?? 0);
        const flow = jetFlowFrame(utcMs, warp, recipe.seed);
        jetUniforms.flow.value = flow.flow; jetUniforms.detail.value = flow.detail;
        // Item 19: beams are high-energy radiation, not visible light: Enhanced only.
        if (beams && beamModel) beams.update(pulsarBeamFrame(beamModel, pose.angleRad + meridian, warp), display.enhanced ? beamFade : 0);
        if (beams) beams.group.visible = display.enhanced && beamFade > 0;
        // G3: co-rotates with the recorded spin; illustrative high-energy topology, Enhanced only.
        if (magnetosphere) { corotation.rotation.set(0, pose.angleRad + meridian, 0); corotation.visible = display.enhanced; }
      }
    },
    /** M5 Package C QA hook: neutron jet flow and pulsar-beam state (null otherwise). */
    // profileJets / profileBeams: what the star's activity profile allows (null without a runtime), so QA
    // drivers can tell an ineligible star from a missing layer.
    neutronState: () => neutron ? { flow: jetUniforms.flow.value, detail: jetUniforms.detail.value, beamStatus: beamModel?.status ?? 'off',
      profileJets: nsProfile === undefined ? null : !!nsProfile?.jets, profileBeams: nsProfile === undefined ? null : !!nsProfile?.beams,
      beams: beams?.state() ?? null, beamVisible: !!beams?.group.visible,
      jetVisible: spinAxis.children.some(c => c instanceof THREE.Mesh && c.visible) } : null,
    dispose: () => { ribbons?.dispose(); geometries.splice(0).forEach(g => g.dispose()); materials.splice(0).forEach(m => m.dispose()); }
  };
}
