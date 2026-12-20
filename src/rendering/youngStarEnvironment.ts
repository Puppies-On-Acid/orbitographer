import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { youngDiskPhase } from '../domain/youngStarEnvironment.ts';
import type { EnvironmentFit, YoungStarEnvironment } from '../domain/youngStarEnvironment.ts';
import { stellarRandom } from './stellarFilaments.ts';
import { GLSL_SMOOTH_NOISE_FN, volumeNoiseTexture } from './volumetric.ts';

// young-environment-2: prograde disk rotation about the recorded pole and a
// spin-sense-aware spiral winding (see DISK_AZIMUTH_PER_POLE_TURN).
// young-environment-3 (M5 Package C, ORR-082): outflow knots and funnel
// streaks are advected smooth noise instead of perfectly periodic sines; the
// outflow tube is rounder and tapers smoothly. Disk art is unchanged.
// young-environment-4: the inner gas sheet absorbs then emits (no additive
// band across the star seen edge-on). young-environment-5: truncation-radius gas edge, host-scaled
// brightness, sublimation-gated rim glow, UX Ori clumps as line-of-sight density.
// young-environment-6: every layer is premultiplied EMISSION plus an
// absorption that applies ONLY where the sight line crosses the star or its inner cavity (in front
// of the centre), so no layer can darken the sky or the disk around it; the funnels, hotspots, gas,
// rim and outflow are drawn BEFORE the sheets, so the near side of an edge-on disk hides them.
// young-environment-7 (third pass E1-E4): host-tinted, host-capped disk light; thinner cleared
// remnants; bowl-shaped flaring; patchy funnels; flat surface hotspots.
export const YOUNG_ENVIRONMENT_VERSION = 'young-environment-11';
const NO_LIMIT = 1e6;
/** Funnels, hotspots, cavity gas, inner rim and outflow: drawn before the disk sheets (2-4) and the
 * edge-on wall (6), so disk material in front of them absorbs them (third pass A1/E3). */
const EMITTER_ORDER = 1;
/** Opacity multiplier while a LOG/EXAG disk is drawn across orbit paths. */
export const ORBIT_CROSSING_VEIL = 0.6;

/** Flared sheet in the equatorial XZ plane. side -1/+1 = lower/upper scattering
 * surface, 0 = absorbing midplane. Log radial spacing resolves the inner rim. */
function flaredSheet(env: YoungStarEnvironment, side: -1 | 0 | 1) {
  const radial = 48, angular = 160, positions: number[] = [], index: number[] = [];
  for (let i = 0; i <= radial; i++) {
    const r = env.innerRadius * Math.pow(env.outerRadius / env.innerRadius, i / radial);
    // Third pass E3: a more strongly flared, bowl-shaped surface (h ~ r^1.45): edge-on the two
    // scattering surfaces read as curved lobes, not flat wedges.
    // Fifth pass D2 (measured: the drawn disks span only ~4 inner radii, trimmed to the orbit room, over
    // which r^1.45 is nearly straight, so true edge-on views still showed wedges): h ~ r^1.8 near the
    // inner edge, flattening outward so the total height is unchanged at the outer edge (a bowl).
    const span = Math.log(env.outerRadius / env.innerRadius), u = Math.log(r / env.innerRadius) / Math.max(span, 1e-6);
    const h = side * env.flare * r * Math.pow(r / env.innerRadius, 0.45) * (0.55 + 0.45 * u * u);
    for (let j = 0; j <= angular; j++) {
      const phi = j / angular * Math.PI * 2;
      positions.push(r * Math.cos(phi), h, r * Math.sin(phi));
    }
  }
  for (let i = 0; i < radial; i++) for (let j = 0; j < angular; j++) {
    const a = i * (angular + 1) + j, b = a + angular + 1;
    index.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  return geometry;
}

const hex = (value: number) => new THREE.Color(value);
const NOISE = `
  float youngHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float youngNoise(vec3 x) {
    vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(youngHash(i), youngHash(i + vec3(1,0,0)), f.x), mix(youngHash(i + vec3(0,1,0)), youngHash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(youngHash(i + vec3(0,0,1)), youngHash(i + vec3(1,0,1)), f.x), mix(youngHash(i + vec3(0,1,1)), youngHash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  vec2 youngRotate(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
  float youngClumps(vec2 p, float seed) {
    vec3 q = vec3(p, seed);
    return youngNoise(q * 1.35) * 0.62 + youngNoise(q * 3.3 + 7.1) * 0.38;
  }`;

type Shared = Record<string, { value: unknown }>;

function diskMaterial(shared: Shared, layer: 'mid' | 'upper' | 'lower' | 'rim' | 'gas' | 'wall') {
  const material = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthTest: true, depthWrite: false,
    side: layer === 'wall' ? THREE.FrontSide : THREE.DoubleSide, toneMapped: false,
    // Third pass A1: premultiplied "emit + absorb" for every layer except the purely additive rim.
    // rgb = emitted light, alpha = absorbed fraction (zero away from the star and its cavity).
    blending: layer === 'rim' ? THREE.AdditiveBlending : THREE.CustomBlending,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, shared);
    shader.uniforms.diskSide = { value: layer === 'upper' ? 1 : layer === 'lower' ? -1 : 0 };
    shader.uniforms.diskLayer = { value: layer === 'wall' ? 4 : layer === 'gas' ? 3 : layer === 'rim' ? 2 : layer === 'mid' ? 0 : 1 };
    // modelMatrix exists only in Three's vertex stage: pass world-space data.
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 diskLocal; varying vec3 diskWorld; varying vec3 diskInward;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ndiskLocal = position; diskWorld = (modelMatrix * vec4(position, 1.0)).xyz;\n'
        + 'diskInward = -(mat3(modelMatrix) * vec3(position.x, 0.0, position.z));');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 diskLocal; varying vec3 diskWorld; varying vec3 diskInward;
      uniform float diskTrunc, diskInner, diskOuter, diskLimit, diskFlare, diskDensity, diskRim, diskArms, diskShadows,
        diskPattern, diskShearCycle, diskShearSpan, diskSeed, diskSide, diskLayer, diskVeil, diskWinding, diskClump;
      uniform vec3 diskHost;
      uniform vec3 diskGap, diskCenter, diskNormal, diskRimColor, diskSurfaceColor, diskOuterColor, diskMidColor, diskCameraLocal;
      ${NOISE}`)
      .replace('#include <opaque_fragment>', `
        float r = length(diskLocal.xz);
        float t = clamp(log(max(r, 1e-4) / diskInner) / log(diskOuter / diskInner), 0.0, 1.0);
        float phi = atan(diskLocal.z, diskLocal.x);
        // Schematic radial envelope; fades before any known orbit (diskLimit).
        // Third pass A1: a wider inner fade (t 0-0.24) so the cavity edge is soft, not a hard ellipse.
        // Fifth pass D1: the inner fade is 0-0.08 (was 0-0.24): the dimmed band between the lit cavity and
        // the sheets read as a dark rim; now the irradiated inner edge is the sheets' brightest part.
        float envelope = (diskLayer > 1.5 ? 1.0 : smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.62, 1.0, t)))
          * (1.0 - smoothstep(diskLimit * 0.85, diskLimit, r));
        // Faint concentric dust rings (common in resolved disks; placement illustrative).
        float rings = 1.0 - 0.14 * (0.5 + 0.5 * sin(t * 38.0 + diskSeed * 3.0)) * smoothstep(0.1, 0.3, t);
        if (diskGap.z > 0.0) envelope *= 1.0 - diskGap.z * exp(-pow((t - diskGap.x) / diskGap.y, 2.0));
        // phi grows about -Y; diskPattern carries the (signed) rotation sense.
        float pa = phi - diskPattern;
        // Rigid pattern-speed structures: trailing two-arm spiral, radial shadow lanes.
        // diskWinding = spinSense keeps the arms trailing for either sense
        // (+1 reproduces the original prograde arms exactly).
        float spiral = diskArms > 0.5 ? 0.12 + 0.88 * pow(0.5 + 0.5 * cos(2.0 * (pa - 2.4 * diskWinding * log(max(r, 1e-4) / diskInner))), 2.0) : 1.0;
        float lane = 0.0;
        if (diskShadows > 0.5) lane = pow(max(0.0, cos(pa - 0.7)), 10.0) + (diskShadows > 1.5 ? pow(max(0.0, cos(pa - 0.7 - 3.14159)), 10.0) : 0.0);
        float lanes = 1.0 - 0.85 * min(lane, 1.0) * smoothstep(0.02, 0.18, t);
        // Keplerian-sheared dust clumps, bounded by a two-phase crossfade.
        float omega = pow(diskInner / max(r, diskInner), 1.5);
        float c2 = fract(diskShearCycle + 0.5), blend = abs(diskShearCycle - 0.5) * 2.0;
        vec2 base = youngRotate(diskLocal.xz, -diskPattern);
        float clumps = mix(youngClumps(youngRotate(base, -diskShearSpan * diskShearCycle * omega), diskSeed),
          youngClumps(youngRotate(base, -diskShearSpan * c2 * omega), diskSeed + 17.0), blend);
        float dustTexture = (0.78 + 0.55 * (clumps - 0.5)) * rings;
        vec3 toCam = normalize(cameraPosition - diskWorld);
        vec3 fromStar = normalize(diskWorld - diskCenter);
        float cosView = abs(dot(toCam, diskNormal));
        // Normalized Henyey-Greenstein (g = 0.45), restrained: dust forward-scatters starlight.
        float cosScatter = dot(fromStar, toCam);
        float hg = (1.0 - 0.2025) / pow(1.2025 - 0.9 * cosScatter, 1.5);
        float phase = mix(1.0, hg, 0.55);
        float illum = pow(diskInner / max(r, diskInner), 1.05);
        float rimBoost = 1.0 + diskRim * 0.55 * (1.0 - smoothstep(0.0, 0.35, t));
        vec3 radiance;
        float tau;
        // Issue #105 item 11 (the owner's "hard line"): is this fragment IN FRONT of the photosphere
        // (local units: stellar radii)? Then disk material absorbs the star behind it and adds only
        // its own, fainter light; it is never brighter than the photosphere it covers.
        vec3 sightRay = diskLocal - diskCameraLocal;
        float sightLen = length(sightRay);
        vec3 sightDir = sightRay / max(sightLen, 1e-6);
        float along = -dot(diskCameraLocal, sightDir);
        float miss = length(diskCameraLocal + sightDir * along);
        float occulting = (1.0 - smoothstep(0.92, 1.08, miss)) * step(sightLen, along);
        // Third pass A1: absorption is allowed only where this fragment lies in FRONT of the star or
        // of its inner cavity (funnels, hot gas, inner rim). Elsewhere a layer only adds light, so
        // the sky and the disk around it are never darkened. The gas absorbs only over the star.
        // Over the whole cavity only near edge-on (where the near disk must hide funnels and cavity
        // gas); otherwise only over the star itself, so the inner sheets never cut a dark ring out of
        // the star's glow (reviewer finding, third pass A1).
        // Sixth pass B2 (edge-on cleanup; the real edge-on disk is #246): absorption only over the star
        // itself at every inclination. Near edge-on it used to cover a sphere the size of the cavity,
        // which drew a hard-edged translucent circle around the star.
        float occR = 1.0;
        // Near edge-on the flared sheets only lightly dim the star (they would black out its whole disc:
        // surfaces, not a volume); the soft dust lane of the wall layer below carries the edge-on dimming.
        float edgeOn = 1.0 - smoothstep(0.12, 0.35, abs(sightDir.y));
        // Fourth pass D1: the mask ends at the photosphere, not outside it (no dark ring hugging the star).
        float absorbMask = (1.0 - smoothstep(occR * 0.85, occR * 1.0, miss)) * smoothstep(-0.05 * occR, 0.05 * occR, along - sightLen);
        float coverage = 0.0;
        // Third pass A3: absorption over the star uses a CAPPED view amplification for the thin
        // sheets (min mu 0.25): near edge-on, tau / mu amplified the soft inner-edge envelope ~30x
        // and drew a crisp line across the star. The wall (smooth vertical profile) occults there.
        float absorbCoverage = -1.0;
        if (diskLayer > 3.5) {
          // Outer slab wall, faded in only near edge-on where thin sheets have
          // no projected area: opacity is the optical depth along the view
          // chord through the dusty annulus, so the midplane lane can occult
          // the star exactly as an edge-on disk does. Elsewhere sheets suffice.
          vec3 dir = normalize(diskLocal - diskCameraLocal);
          float horizontal = max(length(dir.xz), 1e-6);
          vec2 d2 = dir.xz / horizontal;
          float p = abs(diskCameraLocal.x * d2.y - diskCameraLocal.z * d2.x);
          float outerEff = min(diskOuter * 0.9, diskLimit);
          float chord = max(2.0 * sqrt(max(outerEff * outerEff - p * p, 0.0)) - 2.0 * sqrt(max(diskInner * diskInner - p * p, 0.0)), 0.0);
          // Fourth pass D2: a thin dust lane (the 0.6 scale made a dark soft-edged rectangle above and
          // below the disk over the star).
          // Fifth pass D2: thinner again (0.25 -> 0.14): a thin dust lane over the star, not a dark band.
          // Sixth pass B2: a soft Gaussian lane at least ~0.3 stellar radii wide (local units are stellar
          // radii): the former 0.14 x flare x outer scale drew a thin, hard-looking line.
          float vertical = exp(-2.5 * pow(diskLocal.y / max(diskFlare * diskOuter * 0.14, 0.3), 2.0));
          // Sixth pass B2: the Gaussian shapes the lane's OPACITY (outside the exponent), so its edges stay
          // soft instead of saturating into a flat dark band.
          tau = 0.32 * diskDensity * chord * (0.8 + 0.4 * clumps) * (1.0 + diskClump * 2.0 * clumps);
          // Silhouette dust: near-black, with a whisper of forward-scattered light.
          radiance = diskMidColor * 0.4 + diskSurfaceColor * 0.004;
          coverage = (1.0 - smoothstep(0.05, 0.28, abs(dir.y))) * 0.9 * (1.0 - exp(-tau)) * vertical * smoothstep(outerEff, outerEff * 0.55, p);
          // Sixth pass B2: only a thin, soft lane over the star (fading out across its limb): the full
          // cylinder drew a dark rectangle across the star and straight-edged slabs either side.
          coverage *= 1.0 - smoothstep(0.7, 1.15, miss);
        } else if (diskLayer > 2.5) {
          // Optically thin hot gas inside the dust-sublimation rim, so the cavity is not a
          // black-hole-like void. Issue #105 item 11 (the owner's "hard line"): it was drawn
          // ADDITIVELY, so edge-on the sheet painted a bright band across the star. Now it is
          // absorb-then-emit (Kirchhoff): opacity a = 1 - exp(-tau / mu) along the view, emission
          // = S * a with a source function S below the photosphere's, composited premultiplied,
          // so gas seen in front of the star can only dim it toward S, never brighten it.
          // Third pass A3: measured from the ring's own inner edge (the magnetospheric truncation radius,
          // diskTrunc), not from the photosphere; otherwise the gas was already bright where the mesh
          // starts and its boundary drew a hard line across the star.
          float s = clamp((r - diskTrunc) / max(diskInner - diskTrunc, 1.5), 0.0, 1.0);
          // Third pass A1: falls as r^-1.2 (was r^-2) and fades only in the last 15 % before the dust
          // rim, so the cavity glow meets the illuminated inner rim instead of leaving a black band.
          // Third pass A3: rises over the first 35 % above the truncation radius (was 10 %), so the flat
          // ring's start right above the photosphere is never a crisp edge on the disc.
          // Fifth pass D1: fades only over the last 5 % (was 15 %), so it meets the rim without a gap.
          // Sixth pass B3: brightens toward the irradiated rim (0.6 -> 1.6) and falls more gently (r^-0.6), so
          // the faintly lit cavity meets the bright inner rim without a dark step (Herbig and T Tauri alike).
          // It keeps ~40 % at the rim itself (the sheets start there): fading it to zero drew a thin dark ring.
          float profile = smoothstep(0.0, 0.35, s) * (1.0 - 0.6 * smoothstep(0.9, 1.0, s)) * (0.55 + 0.45 * clumps)
            * (0.6 + 1.0 * s * s) / pow(max(r, 1.0), 0.6);
          // Third pass A1: denser (0.12 -> 0.3) so the cavity glows warmly between star and rim.
          // Fourth pass D1: the cavity is faintly LIT (0.3 -> 0.75), never a dark gap between the star and
          // the irradiated rim; still capped below the rim and the photosphere (diskCap below).
          // Fifth pass D1: 0.75 -> 1.2, faintly lit throughout (still capped below rim and photosphere).
          float gasTau = 1.2 * diskDensity * profile * envelope;
          // Sixth pass B3: a floor so a thin or weak disk's cavity is still faintly lit (scaled to the host below).
          float gasAlpha = max(1.0 - exp(-gasTau / max(cosView, 0.05)), 0.3 * profile * pow(max(r, 1.0), 0.6) * envelope);
          // Third pass A3: over the star, the near-edge-on amplification is capped (as for the sheets).
          absorbCoverage = 1.0 - exp(-gasTau / max(cosView, 0.25));
          vec3 source = mix(diskRimColor, diskSurfaceColor, 0.45) * 0.8 * min(diskHost.x, 1.0);
          // Source function S: emitted light is S * a through the shared shoulder below.
          radiance = -log(max(vec3(1.0) - source, vec3(1e-4)));
          coverage = gasAlpha;
        } else if (diskLayer > 1.5) {
          // Inner rim wall: only its star-facing inner face is irradiated.
          float lit = smoothstep(0.1, 0.8, dot(toCam, normalize(diskInward)));
          float height = 1.0 - smoothstep(0.0, 1.0, abs(diskLocal.y) / (diskFlare * diskInner * 1.15));
          height *= height; // softer top and bottom (third pass A1: no bright hard ellipse at the cavity)
          // Fourth pass D1: the directly irradiated inner rim is the disk's brightest edge (0.16 -> 0.4).
          radiance = diskRimColor * diskRim * 0.4 * lit * height * (0.35 + 0.9 * clumps) * lanes * diskDensity * (1.0 - occulting) * diskHost.x * diskHost.y;
          coverage = envelope;
        } else if (diskLayer < 0.5) {
          // Absorbing midplane: dark dust, opaque only when seen edge-on.
          radiance = diskMidColor * 0.4 + diskSurfaceColor * 0.02 * illum * phase;
          // Item 11: UX Ori-like clumps are DENSITY (inner disk), so the star dims per pixel along the sight line.
          tau = 0.5 * diskDensity * envelope * dustTexture * (1.0 + diskClump * 3.0 * clumps * (1.0 - smoothstep(0.0, 0.35, t)));
          coverage = 1.0 - exp(-tau / max(cosView, 0.035));
          absorbCoverage = 1.0 - exp(-tau / max(cosView, 0.25));
        } else {
          float facing = sign(dot(toCam, diskNormal)) * diskSide > 0.0 ? 1.0 : 0.32;
          vec3 tint = mix(mix(diskRimColor, diskSurfaceColor, smoothstep(0.0, 0.22, t)), diskOuterColor, smoothstep(0.35, 1.0, t));
          radiance = tint * (0.07 + 1.9 * illum * phase * rimBoost) * facing * spiral * lanes * dustTexture;
          // Single scattering saturates at the dust's source function: forward scattering at grazing
          // incidence no longer drives a seen-edge-on sheet to white (item 11). Over the star the
          // sheet keeps at most a dim forward-scattered glow on top of its absorption.
          radiance = min(radiance * diskHost.x, tint * mix(1.4, 0.45, occulting));
          tau = 0.6 * diskDensity * envelope * spiral * dustTexture;
          coverage = 1.0 - exp(-tau / max(cosView, 0.08));
          absorbCoverage = 1.0 - exp(-tau / max(cosView, 0.25));
        }
        // Third pass E1: never brighter than the host's displayed surface (max channel <= 0.6 x host).
        float diskPeak = max(max(radiance.r, radiance.g), radiance.b);
        // Fourth pass D1/D3: the rim may reach 0.35 x the host's surface, the sheets 0.25 x (the rim is the
        // brightest edge), both scaled by the host's luminosity (hostLight: 0.4 for a 0.0076 Lsun Herbig),
        // so a dim host's disk never outshines it.
        float diskCap = (diskLayer > 1.5 && diskLayer < 2.5 ? 0.35 : 0.25) * clamp(diskHost.x, 0.25, 1.0);
        radiance *= min(1.0, diskCap * diskHost.z / max(diskPeak, 1e-4));
        // Restrained veil (1 normally) keeps crossed orbit paths readable.
        coverage *= diffuseColor.a * diskVeil;
        absorbCoverage = absorbCoverage < 0.0 ? coverage : absorbCoverage * diffuseColor.a * diskVeil;
        // Over the star the capped coverage also limits the sheet's own light (no crisp bright step);
        // the thin cavity gas adds no light over the photosphere (its source function is below it)
        // and only dims it modestly.
        if (diskLayer < 1.5) absorbCoverage *= 1.0 - 0.85 * edgeOn;
        float emitCoverage = diskLayer > 2.5 && diskLayer < 3.5 ? coverage * (1.0 - absorbMask) : mix(coverage, absorbCoverage, absorbMask);
        if (diskLayer > 2.5 && diskLayer < 3.5) absorbCoverage *= 0.5;
        // Premultiplied: emitted light scales with the layer's coverage; the rim (additive) ignores alpha.
        outgoingLight = (vec3(1.0) - exp(-radiance)) * (diskLayer > 1.5 && diskLayer < 2.5 ? 1.0 : emitCoverage);
        // Outside the star/cavity mask a sheet may still hide what lies behind it, but only in
        // proportion to its own light (alpha <= 4 x emitted luminance): bright dust occludes the far
        // side (e.g. belt particles behind the disk), while a dim sheet can never make the sky
        // darker (any sky below 0.25 linear stays at least as bright). Third pass A1.
        float emittedLum = dot(outgoingLight, vec3(0.2126, 0.7152, 0.0722));
        float selfOcclusion = diskLayer < 1.5 || diskLayer > 3.5 ? min(coverage, 4.0 * emittedLum) : 0.0;
        diffuseColor.a = diskLayer > 1.5 && diskLayer < 2.5 ? coverage : max(absorbCoverage * absorbMask, selfOcclusion);
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => YOUNG_ENVIRONMENT_VERSION + ':' + layer;
  return material;
}

function glowMaterial(color: number, opacity: number, shared: Shared, kind: 'funnel' | 'spot' | 'outflow') {
  const material = new THREE.MeshBasicMaterial({ color, opacity, transparent: true, blending: THREE.AdditiveBlending,
    depthTest: true, depthWrite: false, toneMapped: false });
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, shared);
    shader.uniforms.glowKind = { value: kind === 'funnel' ? 0 : kind === 'spot' ? 1 : 2 };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 glowUv; varying vec3 glowNormal; varying vec3 glowView; varying vec3 glowLocal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nglowUv = uv; glowLocal = position; glowNormal = normalize(normalMatrix * normal); glowView = -(modelViewMatrix * vec4(position, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec2 glowUv; varying vec3 glowNormal; varying vec3 glowView; varying vec3 glowLocal;
      uniform float glowKind, diskLimit, envPhase, diskSeed;
      uniform highp sampler3D volNoiseTex;
      ${GLSL_SMOOTH_NOISE_FN}`)
      .replace('#include <opaque_fragment>', `
        // Third pass E4: soft-edged, patchy glowing gas (a steeper view profile, no glossy tube rim).
        // Fourth pass D3: softer across the width (no tube look) and patchier along it (gas parcels).
        float edge = pow(max(dot(normalize(glowNormal), normalize(glowView)), 0.0), glowKind < 0.5 ? 1.2 : 2.2);
        float strength = edge;
        if (glowKind < 0.5) {
          // Infall brightens toward the stellar surface where gas shocks; clumpy
          // streaks drift down the funnel (one activity cycle moves the
          // pattern exactly one 32-unit noise period: seamless).
          // Sixth pass B1: smooth, continuous density STRETCHED ALONG THE FLOW (streaks), sampled periodically
          // around the tube (cos/sin of the angle: no seam), with no threshold. The fourth pass's hard on/off
          // cut of a coarse pattern across a 7-sided tube drew blocky, square fragments.
          float t = glowUv.x, around = glowUv.y * 6.2831853;
          vec2 ring = vec2(cos(around), sin(around));
          float streak = volNoiseS(vec3(t * 3.0 - envPhase * 5.0929582, ring * 1.3 + diskSeed));
          float fine = volNoiseS(vec3(t * 6.0 - envPhase * 10.1859164, ring * 3.2 + diskSeed * 1.7));
          strength *= (0.35 + 1.2 * t * t) * (0.2 + 1.2 * streak * streak) * (0.6 + 0.6 * fine);
          strength *= 1.0 - smoothstep(diskLimit * 0.85, diskLimit, length(glowLocal));
        } else if (glowKind > 1.5) {
          // Knots move OUTWARD along the outflow: irregular (smooth noise), not a
          // periodic train; a full activity cycle advances 32 noise units.
          float t = glowUv.x, around = glowUv.y * 6.2831853;
          float along = t * 8.0 - envPhase * 5.0929582;
          float k = volNoiseS(vec3(along, diskSeed * 0.7, 3.1));
          float strand = volNoiseS(vec3(cos(around) * 1.4, sin(around) * 1.4, along * 0.5 + diskSeed));
          float knots = (0.3 + 0.95 * smoothstep(0.42, 0.85, k)) * (0.7 + 0.5 * smoothstep(0.3, 0.85, strand));
          strength *= knots * (1.0 - smoothstep(0.55, 1.0, t)) * smoothstep(0.0, 0.05, t);
          strength *= 1.0 - smoothstep(diskLimit * 0.85, diskLimit, abs(glowLocal.y));
        }
        diffuseColor.a *= strength;
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => YOUNG_ENVIRONMENT_VERSION + ':' + kind;
  return material;
}

/** Dipole field line r = L sin^2(theta) from the inner disk to the stellar surface. */
function funnelGeometry(env: YoungStarEnvironment) {
  const random = stellarRandom(env.seed + 4049), pieces: THREE.BufferGeometry[] = [], spots: THREE.BufferGeometry[] = [];
  const L = env.innerRadius, thetaSurface = Math.asin(Math.sqrt(Math.min(1, 1.02 / L)));
  for (let k = 0; k < env.funnels; k++) {
    const azimuth = (k + 0.25 * random()) / env.funnels * Math.PI * 2;
    for (const sign of [1, -1]) {
      if (sign === -1 && random() < 0.35) continue; // tilted dipoles often feed one pole more
      const points = Array.from({ length: 33 }, (_, i) => {
        const theta = Math.PI / 2 - (Math.PI / 2 - thetaSurface) * (i / 32);
        const r = L * Math.sin(theta) ** 2;
        return new THREE.Vector3(r * Math.sin(theta) * Math.cos(azimuth), sign * r * Math.cos(theta), r * Math.sin(theta) * Math.sin(azimuth));
      });
      const path = new THREE.CatmullRomCurve3(points);
      const tube = new THREE.TubeGeometry(path, 40, 1, 7, false);
      const position = tube.getAttribute('position'), uv = tube.getAttribute('uv');
      for (let i = 0; i < position.count; i++) {
        const t = uv.getX(i), center = path.getPointAt(t), width = 0.18 * (1 - 0.5 * t);
        position.setXYZ(i, center.x + (position.getX(i) - center.x) * width, center.y + (position.getY(i) - center.y) * width,
          center.z + (position.getZ(i) - center.z) * width);
      }
      tube.computeVertexNormals(); pieces.push(tube);
      // Third pass E4: a flat patch lying ON the surface (squashed along the normal, centred on the
      // photosphere), not a ball protruding past the limb.
      const spot = new THREE.SphereGeometry(0.075, 14, 10);
      const foot = points[points.length - 1].clone().normalize();
      spot.scale(1, 0.12, 1);
      spot.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), foot));
      spot.translate(foot.x * 1.003, foot.y * 1.003, foot.z * 1.003); spots.push(spot);
    }
  }
  const funnels = mergeGeometries(pieces)!, hotspots = mergeGeometries(spots)!;
  [...pieces, ...spots].forEach(piece => piece.dispose());
  return { funnels, hotspots };
}

function outflowGeometry(env: YoungStarEnvironment) {
  const random = stellarRandom(env.seed + 9173), pieces: THREE.BufferGeometry[] = [];
  const length = env.outerRadius * 1.25;
  for (const sign of [1, -1]) {
    const bend = random() * 6;
    const points = Array.from({ length: 25 }, (_, j) => {
      const t = j / 24;
      return new THREE.Vector3(0.12 * t * Math.sin(t * 5 + bend), sign * (1.15 + t * length), 0.12 * t * Math.cos(t * 4 + bend));
    });
    const path = new THREE.CatmullRomCurve3(points);
    const tube = new THREE.TubeGeometry(path, 64, 1, 14, false);
    const position = tube.getAttribute('position'), uv = tube.getAttribute('uv');
    for (let i = 0; i < position.count; i++) {
      // Collimated, slowly opening; rounded where it leaves the star.
      const t = uv.getX(i), center = path.getPointAt(t), width = (0.05 + 0.32 * Math.pow(t, 0.85)) * (0.55 + 0.45 * Math.sin(Math.min(1, t * 8) * Math.PI / 2));
      position.setXYZ(i, center.x + (position.getX(i) - center.x) * width, center.y + (position.getY(i) - center.y) * width,
        center.z + (position.getZ(i) - center.z) * width);
    }
    tube.computeVertexNormals(); pieces.push(tube);
  }
  const merged = mergeGeometries(pieces)!; pieces.forEach(piece => piece.dispose()); return merged;
}

/**
 * Illustrative young-star environment. `equator` holds the non-spinning disk
 * and outflow (aligned with the recorded spin axis/tilt, but dust is NOT spun
 * as a rigid surface); `spinning` holds magnetospheric funnels and hotspots,
 * which co-rotate with the star because its field is anchored on the star.
 */
export function createYoungEnvironment(env: YoungStarEnvironment) {
  const equator = new THREE.Group(), spinning = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [], materials: THREE.Material[] = [];
  const distant: THREE.Object3D[] = [], detail: THREE.Object3D[] = [];
  const shared: Shared = {
    diskInner: { value: env.innerRadius }, diskOuter: { value: env.outerRadius },
    diskTrunc: { value: Math.max(1.04, env.truncationRadius) }, diskLimit: { value: NO_LIMIT },
    diskFlare: { value: env.flare }, diskDensity: { value: env.density }, diskRim: { value: env.rimBrightness },
    diskArms: { value: env.spiralArms }, diskShadows: { value: env.shadowLanes },
    diskPattern: { value: 0 }, diskShearCycle: { value: 0 }, diskShearSpan: { value: 0 },
    diskWinding: { value: env.spinSense },
    diskSeed: { value: (env.seed % 997) / 7.0 },
    diskGap: { value: new THREE.Vector3(env.gap?.center ?? 0.5, env.gap?.width ?? 1, env.gap?.depth ?? 0) },
    diskCenter: { value: new THREE.Vector3() }, diskNormal: { value: new THREE.Vector3(0, 1, 0) },
    diskRimColor: { value: hex(env.colors.rim) }, diskSurfaceColor: { value: hex(env.colors.surface) },
    diskOuterColor: { value: hex(env.colors.outer) }, diskMidColor: { value: hex(env.colors.midplane) },
    diskCameraLocal: { value: new THREE.Vector3() }, diskVeil: { value: 1 },
    envPhase: { value: 0 }, volNoiseTex: { value: volumeNoiseTexture() },
    // Item 11: host-scaled display brightness, rim-glow permission, UX Ori-like clump density.
    diskHost: { value: new THREE.Vector3(env.hostLight, env.rimGlow ? 1 : 0, env.hostSurface) }, diskClump: { value: 0 }
  };
  const sheets: { mesh: THREE.Mesh; side: number }[] = [];
  if (env.innerRadius > 0) {
    for (const [layer, side] of [['lower', -1], ['mid', 0], ['upper', 1]] as const) {
      const geometry = flaredSheet(env, side), material = diskMaterial(shared, layer);
      const mesh = new THREE.Mesh(geometry, material); equator.add(mesh); distant.push(mesh);
      sheets.push({ mesh, side }); geometries.push(geometry); materials.push(material);
    }
    // Item 11: the gas inner edge sits at the magnetospheric truncation radius.
    const gasGeometry = new THREE.RingGeometry(Math.max(1.04, env.truncationRadius), env.innerRadius * 1.02, 128, 6).rotateX(-Math.PI / 2);
    const gasMaterial = diskMaterial(shared, 'gas');
    const gas = new THREE.Mesh(gasGeometry, gasMaterial); gas.renderOrder = EMITTER_ORDER;
    equator.add(gas); distant.push(gas); geometries.push(gasGeometry); materials.push(gasMaterial);
    const wallHeight = env.flare * env.outerRadius * 2.4;
    const wallGeometry = new THREE.CylinderGeometry(env.outerRadius, env.outerRadius, wallHeight, 160, 8, true);
    const wallMaterial = diskMaterial(shared, 'wall');
    // Drawn after rim, gas, funnels and outflow so the near slab occludes them edge-on.
    const wall = new THREE.Mesh(wallGeometry, wallMaterial); wall.renderOrder = 6;
    equator.add(wall); distant.push(wall); geometries.push(wallGeometry); materials.push(wallMaterial);
    const rimHeight = env.flare * env.innerRadius * 2.3;
    const rimGeometry = new THREE.CylinderGeometry(env.innerRadius, env.innerRadius, rimHeight, 160, 1, true);
    const rimMaterial = diskMaterial(shared, 'rim');
    const rim = new THREE.Mesh(rimGeometry, rimMaterial); rim.renderOrder = EMITTER_ORDER;
    equator.add(rim); distant.push(rim); geometries.push(rimGeometry); materials.push(rimMaterial);
  }
  let funnelMesh: THREE.Mesh | null = null;
  if (env.funnels > 0) {
    const { funnels, hotspots } = funnelGeometry(env);
    for (const [geometry, material] of [[funnels, glowMaterial(0xffbf86, 0.9, shared, 'funnel')],
      [hotspots, glowMaterial(0xfff1d6, 0.95, shared, 'spot')]] as const) {
      const mesh = new THREE.Mesh(geometry, material); mesh.renderOrder = EMITTER_ORDER;
      spinning.add(mesh); distant.push(mesh); geometries.push(geometry); materials.push(material);
      if (geometry === funnels) funnelMesh = mesh;
    }
  }
  if (env.outflow) {
    const geometry = outflowGeometry(env), material = glowMaterial(0xff6f82, 0.5, shared, 'outflow');
    const mesh = new THREE.Mesh(geometry, material); mesh.renderOrder = EMITTER_ORDER;
    equator.add(mesh); distant.push(mesh); geometries.push(geometry); materials.push(material);
  }
  const center = new THREE.Vector3(), normal = new THREE.Vector3(), toCamera = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  return {
    equator, spinning, distant, detail, geometries, materials,
    extent: env.innerRadius > 0 ? Math.max(1.32, env.outerRadius * 1.05) : 1.32,
    /** Uniform display compression (dust, rim, gas, outflow and funnel
     * lengths together) or explicit omission; hotspots stay on the surface. */
    setFit(fit: EnvironmentFit | null) {
      const hidden = fit?.status === 'no-room';
      const scale = fit?.status === 'compressed' || fit?.status === 'trimmed' ? fit.scale : 1;
      equator.visible = !hidden; spinning.visible = !hidden;
      equator.scale.setScalar(scale); funnelMesh?.scale.setScalar(scale);
      shared.diskLimit.value = fit?.outerLimit ?? NO_LIMIT;
      shared.diskVeil.value = fit?.crossesOrbits ? ORBIT_CROSSING_VEIL : 1;
    },
    /** Item 11: UX Ori-like clump density (0 = none). */
    setClump(value: number) { shared.diskClump.value = value; },
    update(utcMs: number, motion: number, activityPhase: number, camera: THREE.Camera) {
      const phase = youngDiskPhase(env, utcMs, motion);
      shared.diskPattern.value = phase.pattern; shared.diskShearCycle.value = phase.shearCycle;
      shared.diskShearSpan.value = phase.shearSpan; shared.envPhase.value = activityPhase;
      equator.getWorldPosition(center); (shared.diskCenter.value as THREE.Vector3).copy(center);
      equator.getWorldQuaternion(rotation);
      normal.set(0, 1, 0).applyQuaternion(rotation); (shared.diskNormal.value as THREE.Vector3).copy(normal);
      // Transparent sheets share a centre, so order them explicitly far-to-near.
      camera.getWorldPosition(toCamera);
      (shared.diskCameraLocal.value as THREE.Vector3).copy(equator.worldToLocal(toCamera.clone()));
      toCamera.sub(center);
      const above = toCamera.dot(normal) >= 0;
      for (const sheet of sheets) sheet.mesh.renderOrder = 2 + (above ? sheet.side + 1 : 1 - sheet.side);
    }
  };
}
