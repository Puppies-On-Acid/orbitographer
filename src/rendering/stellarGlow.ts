import * as THREE from 'three';
import { STELLAR_GLOW_VERSION, type StellarGlowSpec } from '../domain/stellarGlow.ts';

/**
 * Fourth pass A4: display dither for smooth, dark additive gradients (glows, coronae, winds, the
 * colliding-wind cone). Per-pixel WHITE noise from an integer PCG hash (no ordered/Bayer or
 * interleaved-gradient structure: the pass-two cross-hatch must not return), triangular in +/- one
 * 8-bit step, added AFTER tone mapping and sRGB encoding (the last fragment step). Its amplitude is
 * scaled by the layer's own encoded value, so it is exactly zero where the layer adds nothing (no
 * noise floor on the sky, and no positive bias from negative values clamped at zero).
 */
export const STELLAR_DITHER_GLSL = `
  uint stellarPcg(uint v) { uint s = v * 747796405u + 2891336453u; uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
  vec3 stellarDither(vec3 c) {
    uvec2 q = uvec2(gl_FragCoord.xy);
    uint h = stellarPcg(q.x + stellarPcg(q.y));
    float n = (float(h & 65535u) + float(h >> 16u)) / 65535.0 - 1.0;
    return c + n / 255.0 * min(vec3(1.0), max(c, vec3(0.0)) * 255.0);
  }`;

/**
 * The displayed OPAQUE bodies (stars, planets, moons) as spheres, shared by every layer that is
 * drawn on a proxy (a bounding sphere or a screen quad) and integrates light along the sight line: the colliding-wind
 * shell, the WC dust tube and the ray-marched volumes (winds, envelopes, decretion disks). The proxy's surface can lie in
 * front of a body inside its bound, where the depth test passes; those layers end each sight line at the first opaque
 * sphere on it, so no light from behind a body is added on top of it. The scene sets the list once per frame (the
 * OPAQUE_SPHERES bodies largest on screen, world space); each consumer moves it to its own camera's view space per draw.
 */
export const OPAQUE_SPHERES = 8;
export const OPAQUE_SPHERES_GLSL = `
  uniform vec4 opaqueSpheres[${OPAQUE_SPHERES}]; uniform int opaqueSphereCount;
  // Distance (view units) from o along the unit direction d to the first opaque surface ahead: 0 when o lies inside a
  // body, 1e30 when there is none. A body whose centre lies within half its radius of 'self' is the layer's own star
  // (which the layer treats itself) and is skipped.
  float opaqueSphereHit(vec3 o, vec3 d, vec3 self) {
    float t = 1e30;
    for (int i = 0; i < ${OPAQUE_SPHERES}; i++) {
      if (i >= opaqueSphereCount) break;
      vec4 s = opaqueSpheres[i];
      vec3 oc = o - s.xyz;
      if (length(s.xyz - self) < 0.5 * s.w) continue;
      float b = dot(oc, d), q = dot(oc, oc) - s.w * s.w, h = b * b - q;
      if (q < 0.0) return 0.0;
      if (h < 0.0 || b > 0.0) continue;
      t = min(t, -b - sqrt(h));
    }
    return t;
  }`;
export const opaqueSphereUniforms = {
  opaqueSpheres: { value: Array.from({ length: OPAQUE_SPHERES }, () => new THREE.Vector4()) },
  opaqueSphereCount: { value: 0 }
};
type OpaqueWorld = { x: number; y: number; z: number; r: number }[];
/** Per scene: an inspector preview (its own scene) never sees the orrery's bodies. */
const opaqueByScene = new WeakMap<THREE.Object3D, OpaqueWorld>();
/** Per frame (scene): the displayed opaque bodies, world space; the OPAQUE_SPHERES largest on screen are kept. */
export function setOpaqueSpheres(scene: THREE.Object3D, bodies: readonly { position: THREE.Vector3; radius: number }[], camera: THREE.Camera) {
  let opaqueWorld = opaqueByScene.get(scene);
  if (!opaqueWorld) opaqueByScene.set(scene, opaqueWorld = []);
  const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const ranked = bodies.filter(b => b.radius > 0 && Number.isFinite(b.radius))
    .map(b => ({ b, size: b.radius / Math.max(b.position.distanceTo(eye) - b.radius, 1e-30) }))
    .sort((m, n) => n.size - m.size).slice(0, OPAQUE_SPHERES);
  opaqueWorld.length = 0;
  for (const { b } of ranked) opaqueWorld.push({ x: b.position.x, y: b.position.y, z: b.position.z, r: b.radius });
}
const opaqueAt = new THREE.Vector3();
/** Per draw (consumer's onBeforeRender): the list of the scene being drawn, in this camera's view space. */
export function prepareOpaqueSpheres(scene: THREE.Object3D, camera: THREE.Camera) {
  const opaqueWorld = opaqueByScene.get(scene) ?? [];
  const view = camera.matrixWorldInverse, scale = Math.cbrt(Math.abs(view.determinant())) || 1;
  opaqueWorld.forEach((o, i) => {
    opaqueAt.set(o.x, o.y, o.z).applyMatrix4(view);
    opaqueSphereUniforms.opaqueSpheres.value[i].set(opaqueAt.x, opaqueAt.y, opaqueAt.z, o.r * scale);
  });
  opaqueSphereUniforms.opaqueSphereCount.value = opaqueWorld.length;
}

/**
 * Additive camera-facing halo around a star (CPU reference:
 * stellarGlowProfile in domain/stellarGlow.ts; change both together). The quad sits at the star's
 * centre, so the opaque photosphere hides its inner part; outside the limb it fades smoothly to
 * exactly zero at `outer` displayed radii. `color` is the star's display colour; the halo uses its
 * hue at full value (saturated, like the owner's reference red giant).
 */
export function createStellarGlow(spec: StellarGlowSpec, color: number) {
  const geometry = new THREE.PlaneGeometry(2, 2);
  const base = new THREE.Color(color);
  const peak = Math.max(base.r, base.g, base.b, 1e-4);
  // Fourth pass A2: additive LIGHT with a premultiplied alpha equal to the glow's own intensity.
  // AdditiveBlending also added the fragment's alpha (1) to the target, so over a transparent
  // canvas (the inspector preview) the whole quad turned opaque and showed as a hard black disc.
  // Colour: src + dst (pure additive light); alpha: src + dst * (1 - src), with src alpha = the
  // emitted intensity (<= 1), so the glow fades by transparency and never to black.
  const material = new THREE.MeshBasicMaterial({ color: base.multiplyScalar(1 / peak), transparent: true,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    depthTest: true, depthWrite: false, toneMapped: false });
  const uniforms = { glowOuter: { value: spec.outer }, glowAmplitude: { value: spec.amplitude }, glowFill: { value: spec.limbFill }, glowGain: { value: 1 } };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float glowOuter; varying vec3 glowView; varying vec4 glowStar;')
      .replace('#include <project_vertex>', `
        // Billboard: the quad always faces the camera, sized in units of the (scaled) group.
        float glowScale = length(modelViewMatrix[0].xyz);
        // Fourth pass B4: the quad lies one radius BEHIND the star's centre, so no part of the sphere
        // is ever behind it: at the centre plane, an off-axis star at close range (camera panned) had
        // its far silhouette behind the plane, and the glow drew a bright 1-2 px line over the disc
        // edge. The halo's radius comes from the exact per-pixel impact parameter (fragment stage),
        // and the quad is enlarged for the extra distance (perspective) with margin.
        vec4 glowCentre = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        glowStar = vec4(glowCentre.xyz, glowScale);
        vec4 mvPosition = glowCentre;
        mvPosition.z -= glowScale;
        float glowGrow = isOrthographic ? 1.0 : (-glowCentre.z + glowScale) / max(-glowCentre.z, 1e-9);
        mvPosition.xy += position.xy * glowOuter * glowScale * min(glowGrow, 4.0) * 1.15;
        glowView = mvPosition.xyz;
        gl_Position = projectionMatrix * mvPosition;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float glowOuter, glowAmplitude, glowFill, glowGain; varying vec3 glowView; varying vec4 glowStar;' + STELLAR_DITHER_GLSL)
      .replace('#include <dithering_fragment>', 'gl_FragColor.rgb = stellarDither(gl_FragColor.rgb);')
      .replace('#include <opaque_fragment>', `
        // Exact impact parameter of this pixel's ray from the star centre, in displayed radii.
        vec3 glowRay = isOrthographic ? vec3(0.0, 0.0, -1.0) : normalize(glowView);
        vec3 glowOc = isOrthographic ? vec3(glowStar.xy - glowView.xy, 0.0) : glowStar.xyz;
        float glowR = isOrthographic ? length(glowOc.xy) / glowStar.w : length(glowOc - dot(glowOc, glowRay) * glowRay) / glowStar.w;
        float glowX = clamp((glowR - 1.0) / max(glowOuter - 1.0, 1e-3), 0.0, 1.0);
        float glowW = 1.0 - glowX * glowX;
        float glowI = glowAmplitude * glowGain * (0.75 * exp(-7.0 * glowX) + 0.25 * exp(-2.2 * glowX)) * glowW * glowW;
        // Over the disc only the outermost 4 % of the radius, at most half the halo's limb value (it
        // fills the darkest extreme limb without a bright rim), handing over smoothly at the limb.
        // Full from 0.985 R so it fills the facet gap; the photosphere hides it over the disc.
        glowI *= smoothstep(0.975, 0.985, glowR);
        if (glowR >= glowOuter || glowI < 1e-4) discard;
        // Premultiplied light: diffuseColor.a carries the LOD fade-in opacity; alpha = intensity.
        float glowA = glowI * diffuseColor.a;
        gl_FragColor = vec4(diffuseColor.rgb * glowA, min(glowA, 1.0));`);
  };
  material.customProgramCacheKey = () => STELLAR_GLOW_VERSION + ':premultiplied:dither-1:behind-1';
  const mesh = new THREE.Mesh(geometry, material);
  // Drawn with the other additive stellar layers; frustum culling uses the billboard's own radius.
  mesh.frustumCulled = false;
  mesh.userData.noLens = true;
  return { mesh, geometry, material, uniforms };
}
