import * as THREE from 'three';
import type { BodyTree } from '../domain/types.ts';
import { crwShellProfile, dustSpiralEligibility, physicalOffset, shockAberration, windCollisionAt, windCollisionGate, windPartnerPairs, WIND_COLLISION_VERSION } from '../domain/windCollision.ts';
import type { DustSpiralEligibility, WindCollisionState, WindPartnerPair } from '../domain/windCollision.ts';
import { OPAQUE_SPHERES_GLSL, opaqueSphereUniforms, prepareOpaqueSpheres, STELLAR_DITHER_GLSL } from './stellarGlow.ts';


/**
 * ILLUSTRATIVE colliding-wind shocks
 * and WC dust spirals for ELIGIBLE actual pairs (domain/windCollision.ts screens them), drawn only
 * under the existing default-OFF Stellar interactions control.
 *  - Shock: a soft, translucent, limb-brightened thin-shell surface with the analytic Canto, Raga &
 *    Wilkin (1996) colliding-wind shape for the pair's momentum ratio, apex at the stagnation point
 *    (wrapping the weaker star when the stronger wind reaches its photosphere), tilted by orbital
 *    aberration and bent along the orbit further out. Built once per pair; per frame only a matrix
 *    and a few uniforms change.
 *  - WC dust spiral: one continuous, optically thin soft tube (eighth pass A2; was a camera-facing ribbon) along the Archimedean pinwheel of
 *    material launched at the emission-time orbital phase, arm spacing = wind speed x period, dust
 *    weight following the collision screen at emission (episodic for eccentric orbits).
 * Nothing implies measured winds, momentum ratios, dust masses or chemistry. Positions follow the
 * displayed bodies; outside REAL distance + REAL size the extent is schematic.
 */
// wind-interactions-3: shock shell and dust ribbon are pure emission
// (alpha 0 under premultiplied blending): seen end-on they no longer darken the sky.
// wind-interactions-8 (seventh pass A1): the shell is an optically thin VOLUME of finite thickness, ray
// marched inside a bounding sphere, instead of a surface with fixed opacity (close up that read as a
// flat, solid fill with a hard bright outline where the surface's silhouette stopped).
// wind-interactions-9 (eighth pass): A2, the dust spiral is an optically thin Gaussian tube (no camera-facing ribbon, no
// orientation singularity), dithered; A1, the shell march's step is capped near the weaker star (no skipped wall).
// wind-interactions-10 (ninth pass): the shell march and the dust tube end at the first displayed opaque body
// (shared opaque spheres, stellarGlow.ts).
export const WIND_INTERACTIONS_VERSION = 'wind-interactions-10';
const SHELL_SAMPLES = 56, SPIRAL_POINTS = 192, SPIRAL_TURNS = 3;
const SHELL_REACH = 1.2; // separations
/** Polar table of the shell's mid-surface, uniform in the polar angle from the weaker-wind star. */
export const SHELL_TABLE = 64;
/** Gaussian half-thickness (sigma) of the shocked layer as a fraction of its distance from the weaker star. */
export const SHELL_THICKNESS = 0.05;
/** Emissivity scale along the shell from the apex (fraction of the shell's reach): j ~ (l / (l + s))^2. */
export const SHELL_FALLOFF = 0.25;
const SHELL_STEPS = 128;
/** Ray-march step inside the shell, in Gaussian half-thicknesses (sigma): a Gaussian integrates to < 1 % at this
 * spacing with the jittered start. */
const SHELL_STEP_IN = 0.75;

const SHELL_VERTEX = `
  uniform float uBound;
  varying vec3 vLocal, vView;
  #include <common>
  #include <logdepthbuf_pars_vertex>
  void main() {
    // Bounding sphere of the shell volume (shell frame: weaker-wind star at the origin, separation units).
    vLocal = position * uBound;
    vec4 mv = modelViewMatrix * vec4(vLocal, 1.0);
    vView = mv.xyz;
    gl_Position = projectionMatrix * mv;
    #include <logdepthbuf_vertex>
  }`;
const SHELL_FRAGMENT = `
  uniform vec3 uColor; uniform float uOpacity, uReach, uTwist, uApex, uBound, uThetaMax, uWeakR, uOffStar, uInside, uStepMin;
  uniform vec3 uCamLocal; uniform vec4 uStrong; uniform vec3 uTable[${SHELL_TABLE}]; uniform int uSteps;
  ${STELLAR_DITHER_GLSL}
  ${OPAQUE_SPHERES_GLSL}
  varying vec3 vLocal, vView;
  float shellHash(vec3 c) { return fract(sin(dot(c, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
  float shellNoise(vec3 x) {
    vec3 i = floor(x), f = x - i; f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(shellHash(i), shellHash(i + vec3(1, 0, 0)), f.x), mix(shellHash(i + vec3(0, 1, 0)), shellHash(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(shellHash(i + vec3(0, 0, 1)), shellHash(i + vec3(1, 0, 1)), f.x), mix(shellHash(i + vec3(0, 1, 1)), shellHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  // Entry distance of a ray into a sphere (1e30 when missed or behind).
  float shellSphereHit(vec3 ro, vec3 rd, vec3 c, float r) {
    vec3 oc = ro - c; float b = dot(oc, rd), q = dot(oc, oc) - r * r, h = b * b - q;
    if (r <= 0.0 || h < 0.0) return 1e30;
    float t = -b - sqrt(h);
    return t > 0.0 ? t : (q < 0.0 ? 0.0 : 1e30);
  }
  // Mid-surface lookup at polar angle th: (radius R, cos of the radial-to-normal angle, arc from the apex).
  vec3 shellAt(float th) {
    float f = clamp(th / uThetaMax, 0.0, 1.0) * ${(SHELL_TABLE - 1).toFixed(1)};
    int i = int(min(floor(f), ${(SHELL_TABLE - 2).toFixed(1)}));
    return mix(uTable[i], uTable[i + 1], f - float(i));
  }
  #include <logdepthbuf_pars_fragment>
  void main() {
    #include <logdepthbuf_fragment>
    // One fragment per ray: the bounding sphere's front face from outside, its back face from inside.
    if ((uInside > 0.5) == gl_FrontFacing) discard;
    vec3 ro = uCamLocal, rd = normalize(vLocal - uCamLocal);
    float bq = dot(ro, rd), disc = bq * bq - (dot(ro, ro) - uBound * uBound);
    if (disc <= 0.0) discard;
    float sq = sqrt(disc), t = max(-bq - sq, 0.0), tEnd = -bq + sq;
    // The displayed stars are opaque: the ray ends at the first one it meets.
    tEnd = min(tEnd, min(shellSphereHit(ro, rd, vec3(0.0), uWeakR), shellSphereHit(ro, rd, uStrong.xyz, uStrong.w)));
    // Ninth pass: so is every other displayed body (shared opaque spheres, view space, scaled to this frame). A third
    // star in front of the weaker star, inside the bound, got the shell light from behind it added on top of it.
    tEnd = min(tEnd, opaqueSphereHit(vec3(0.0), normalize(vView), vec3(1e18)) * length(vLocal - uCamLocal) / max(length(vView), 1e-30));
    // Sixth pass B4 kept: no shell light over the weaker star's disc in front of it (it never greys that star).
    float tWeak = -dot(ro, rd), offStar = 1.0;
    if (uOffStar > 0.5 && tWeak > 0.0) offStar = smoothstep(1.0, 1.3, length(ro + rd * tWeak) / uWeakR);
    // Optically thin emission: brightness = integral of emissivity along the ray through a shell of finite
    // (Gaussian) thickness. Face-on the path is short (faint), grazing it is long (limb brightening), and the
    // bright edge falls softly to zero over the thickness; the same integral holds from inside and does not
    // depend on the camera distance (surface brightness is conserved). Adaptive steps: large far from the
    // shell, 0.75 sigma inside it; the first step is randomly shortened per pixel (white noise, no bands).
    uvec2 q = uvec2(gl_FragCoord.xy);
    uint hsh = stellarPcg(q.x + stellarPcg(q.y + 7919u));
    float jitter = float(hsh & 65535u) / 65535.0;
    float sum = 0.0, l = ${SHELL_FALLOFF.toFixed(3)} * uReach;
    for (int k = 0; k < uSteps; k++) {
      if (t >= tEnd) break;
      vec3 p = ro + rd * t;
      float rho = length(p);
      // Undo the orbital bending of the arms (a rotation about the orbit normal growing beyond the apex).
      float a = uTwist * max(rho - uApex, 0.0), ca = cos(a), sa = sin(a);
      vec3 s = vec3(ca * p.x - sa * p.y, sa * p.x + ca * p.y, p.z);
      float th = atan(length(s.yz), s.x);
      vec3 m = shellAt(th);
      float sigma = ${SHELL_THICKNESS.toFixed(3)} * m.x;
      float d = (rho - m.x) * m.y;
      float h = max(0.8 * (abs(d) - 3.0 * sigma), ${SHELL_STEP_IN.toFixed(2)} * sigma);
      // Eighth pass A1: the step estimate holds only while the polar angle barely changes within a step. Close to
      // the weaker star (a camera there, at true size) one step swept across the cone's back, where the table's
      // layer is thick, onto its side, where the wall is thin and near: the step jumped over the wall, and the
      // jittered first step made that a grainy dark trail. A step never exceeds half the distance from the star
      // (at most ~0.5 rad of polar angle), nor less than the thinnest layer's step.
      h = min(h, max(0.5 * rho, uStepMin));
      if (k == 0) h *= jitter;
      h = min(h, tEnd - t);
      if (abs(d) < 4.0 * sigma && th <= uThetaMax) {
        float dens = l / (l + m.z); dens *= dens;
        float ends = 1.0 - smoothstep(0.5 * uReach, uReach, m.z);
        float patchy = 0.55 + 0.9 * shellNoise(s * 9.0 + 3.1) * (0.6 + 0.4 * shellNoise(s * 23.0 + 7.7));
        float w = (t < tWeak) ? offStar : 1.0;
        sum += exp(-0.5 * d * d / (sigma * sigma)) / sigma * dens * ends * patchy * w * h;
      }
      t += max(h, 1e-5);
    }
    // Normalised so one face-on crossing near the apex gives 0.2 x uOpacity (a Gaussian layer integrates to
    // sigma sqrt(2 pi) / cos).
    float a = uOpacity * 0.2 * sum / 2.5066283;
    gl_FragColor = vec4(stellarDither(uColor * a), 0.0);
  }`;

// Eighth pass A2: the dust spiral is an optically thin soft TUBE (Gaussian cross-section) along the pinwheel,
// one straight piece per pair of spiral points. Each piece is drawn on a quad covering the screen box of its
// two end spheres (radius 3.5 sigma), aligned with the screen axes, so nothing depends on the arm's direction
// relative to the camera (the camera-facing ribbon's side vector, cross(tangent, view), was undefined where the
// arm points at the camera: the ribbon folded into crossed fans there). Per pixel the brightness is the exact
// integral of the emissivity along the sight line through that piece (erf form, cut at the piece's two end
// planes), so face-on it is the ribbon's former Gaussian profile and seen lengthwise it brightens smoothly.
/** Eighth pass A2: each tube piece's weight ramps linearly to zero over this fraction of its length on either side of
 * each end, so pieces meeting at a joint add up to exactly 1 there (no seam at a bend). */
export const DUST_RAMP = 0.4;
/** Eighth pass A2: spiral points per tube piece. */
const DUST_PIECE_STEP = 2;
/** Ninth pass: light (linear output) below which a tube pixel is not drawn: 1.5e-5 is ~0.05 of an 8-bit display level
 * (sRGB slope 12.92 near black). The screen box, the side-plane cull and the per-pixel early-out all bound the
 * INTEGRATED column (path length x profile) against it, so no cut leaves a visible edge (a fixed 3.5 sigma cut did:
 * seen end-on, a piece's long column made the 0.2 % profile there a hard-edged circle). */
export const DUST_LIGHT_FLOOR = 1.5e-5;
/** Ninth pass: at true scale (true distances and sizes, adaptive off) the tube fades out between these fractions of the
 * camera's far distance, so the far plane never cuts it with a hard edge. */
export const DUST_FAR_FADE = [0.6, 0.9] as const;

const DUST_VERTEX = `
  uniform float uNear, uFar, uFarFade, uOpacity; uniform vec3 uColor;
  attribute vec3 aB; attribute vec2 aSig; attribute vec2 aWeight; attribute vec2 aCorner;
  varying vec3 vView, vA, vB; varying vec2 vSig, vWeight; varying float vBright;
  #include <common>
  #include <logdepthbuf_pars_vertex>
  // Conservative NDC box (x0, y0, x1, y1) of a view-space sphere; the whole screen when it reaches the near plane.
  vec4 dustBounds(vec3 c, float r) {
    float depth = -c.z;
    if (depth - r <= uNear * 1.5) return vec4(-1.0, -1.0, 1.0, 1.0);
    float px = projectionMatrix[0][0], py = projectionMatrix[1][1];
    float x0 = px * (c.x - r) / (c.x - r <= 0.0 ? depth - r : depth + r), x1 = px * (c.x + r) / (c.x + r >= 0.0 ? depth - r : depth + r);
    float y0 = py * (c.y - r) / (c.y - r <= 0.0 ? depth - r : depth + r), y1 = py * (c.y + r) / (c.y + r >= 0.0 ? depth - r : depth + r);
    return vec4(x0 - projectionMatrix[2][0], y0 - projectionMatrix[2][1], x1 - projectionMatrix[2][0], y1 - projectionMatrix[2][1]);
  }
  // True when both end spheres lie wholly outside the frustum side plane n . p <= 0 (view space).
  bool dustOutside(vec3 a, vec3 b, vec3 n, float r) { float k = 1.0 / length(n); return dot(n, a) * k > r && dot(n, b) * k > r; }
  void main() {
    float s = length(modelViewMatrix[0].xyz);
    vec3 a = (modelViewMatrix * vec4(position, 1.0)).xyz, b = (modelViewMatrix * vec4(aB, 1.0)).xyz;
    vec2 sig = aSig * s;
    // Ninth pass: the piece is drawn out to where its brightest possible column falls below DUST_LIGHT_FLOOR (was a
    // fixed 3.5 sigma). Per sight line the column is at most min(1 / sin, L / cos) face-on units (L: the piece with its
    // ramps over the face-on path), whose largest value over all angles is sqrt(1 + L^2).
    float sigma = max(0.5 * (sig.x + sig.y), 1e-30), len = length(b - a);
    vBright = uOpacity * max(aWeight.x, aWeight.y) * 0.7 * max(uColor.r, max(uColor.g, uColor.b));
    float lengthwise = len * ${(1 + 2 * DUST_RAMP).toFixed(3)} / (2.5066283 * sigma), column = sqrt(1.0 + lengthwise * lengthwise);
    float r = sigma * sqrt(2.0 * log(max(column * vBright / ${DUST_LIGHT_FLOOR.toExponential(2)}, 1.0001)));
    vA = a; vB = b; vSig = sig; vWeight = aWeight;
    // The piece's weight ramps over DUST_RAMP of its length beyond each end (seamless joints): cover that too.
    vec3 ext = (b - a) * ${DUST_RAMP.toFixed(3)};
    vec3 ea = a - ext, eb = b + ext;
    vec4 ba = dustBounds(ea, r), bb = dustBounds(eb, r);
    vec4 box = clamp(vec4(min(ba.xy, bb.xy), max(ba.zw, bb.zw)), -1.0, 1.0);
    // Off to a side of the view (else a piece whose sphere crosses the camera plane beside or behind the camera
    // would take the whole-screen bound: the main cost where fat outer arms surround the camera).
    float p00 = projectionMatrix[0][0], p11 = projectionMatrix[1][1], p20 = projectionMatrix[2][0], p21 = projectionMatrix[2][1];
    bool aside = dustOutside(ea, eb, vec3(p00, 0.0, 1.0 + p20), r) || dustOutside(ea, eb, vec3(-p00, 0.0, 1.0 - p20), r)
      || dustOutside(ea, eb, vec3(0.0, p11, 1.0 + p21), r) || dustOutside(ea, eb, vec3(0.0, -p11, 1.0 - p21), r);
    // Ninth pass: at true scale, wholly beyond the far fade.
    bool faded = uFarFade > 0.5 && min(-ea.z, -eb.z) - r > ${DUST_FAR_FADE[1].toFixed(2)} * uFar;
    // Nothing to draw: no dust, the piece wholly behind the camera, beside the view, faded, or off screen.
    if (max(aWeight.x, aWeight.y) <= 0.0 || (-ea.z + r < uNear && -eb.z + r < uNear) || aside || faded || box.x >= box.z || box.y >= box.w) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    vec2 ndc = mix(box.xy, box.zw, aCorner * 0.5 + 0.5);
    // The quad lies at the depth of the piece's nearest point (in front of the near plane) for the depth test.
    float zq = min(-uNear * 1.01, max(a.z, b.z) + r);
    vec4 clip = projectionMatrix * vec4(0.0, 0.0, zq, 1.0);
    gl_Position = vec4(ndc * clip.w, clip.z, clip.w);
    vView = vec3((ndc.x + projectionMatrix[2][0]) * -zq / projectionMatrix[0][0], (ndc.y + projectionMatrix[2][1]) * -zq / projectionMatrix[1][1], zq);
    #include <logdepthbuf_vertex>
  }`;
const DUST_FRAGMENT = `
  uniform vec3 uColor; uniform float uOpacity, uFar, uFarFade;
  ${OPAQUE_SPHERES_GLSL}
  varying vec3 vView, vA, vB; varying vec2 vSig, vWeight; varying float vBright;
  ${STELLAR_DITHER_GLSL}
  #include <logdepthbuf_pars_fragment>
  // Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7).
  float dustErf(float x) {
    float t = 1.0 / (1.0 + 0.3275911 * abs(x));
    float y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-x * x);
    return sign(x) * y;
  }
  void main() {
    #include <logdepthbuf_fragment>
    // Sight line t * d (t >= 0, view space) against the piece A + s u (0 <= s <= len). The piece's weight along
    // its axis is 1 inside and ramps linearly to 0 over [-h, h] and [len - h, len + h], so the weights of two
    // pieces meeting at a joint add up to 1 there (no seam, no wedge gap or overlap at a bend).
    vec3 d = normalize(vView), ab = vB - vA;
    float len = length(ab);
    if (len <= 0.0) discard;
    vec3 u = ab / len;
    float c = dot(d, u), e = dot(vA, u), h = ${DUST_RAMP.toFixed(3)} * len;
    float sigma = 0.5 * (vSig.x + vSig.y), s2 = 1.0 - c * c, total = 0.0, tw;
    // Axial segments [sa, sb] with weight p + q s: ramp up, flat, ramp down.
    vec4 seg[3];
    seg[0] = vec4(-h, h, 0.5, 0.5 / h); seg[1] = vec4(h, len - h, 1.0, 0.0); seg[2] = vec4(len - h, len + h, (len + h) * 0.5 / h, -0.5 / h);
    // In front of the camera: t = (s + e) / c >= 0.
    float sLimit = -e;
    // Ninth pass: and in front of the first opaque body on the sight line (shared spheres; view space, camera at the
    // origin): a piece passing behind a star added its light on top of the star.
    float tEnd = opaqueSphereHit(vec3(0.0), d, vec3(1e18));
    if (tEnd <= 0.0) discard;
    if (s2 > 1e-3) {
      float t0 = (dot(d, vA) - c * e) / s2;
      vec3 gap = t0 * d - vA - (t0 * c - e) * u;
      // Cost: the fat outer arms near the camera cover the whole screen. Ninth pass: a pixel stops here, before the
      // integral, when even its largest possible column (the whole Gaussian across, or the whole piece with its ramps
      // along the sight line) stays below DUST_LIGHT_FLOOR (a fixed 3.5 sigma cut left a hard-edged circle end-on).
      float b2 = dot(gap, gap);
      float k = sqrt(s2) / (1.4142136 * sigma), g0 = exp(-0.5 * b2 / (sigma * sigma));
      float nMax = g0 * min(inversesqrt(s2), (len + 2.0 * h) / (max(abs(c), 1e-6) * 2.5066283 * sigma));
      if (nMax * vBright < ${DUST_LIGHT_FLOOR.toExponential(2)}) discard;
      for (int i = 0; i < 3; i++) {
        float sa = seg[i].x, sb = seg[i].y;
        if (abs(c) > 1e-6) { if (c > 0.0) sa = max(sa, sLimit); else sb = min(sb, sLimit); }
        else if (sLimit < sa || sLimit > sb) continue;
        if (sb <= sa) continue;
        // In t: weight alpha + beta t over [ta, tb] (sorted); along the axis s = c t - e.
        float alpha = seg[i].z - seg[i].w * e, beta = seg[i].w * c, ta, tb;
        if (abs(c) > 1e-6) { ta = (sa + e) / c; tb = (sb + e) / c; if (ta > tb) { float x = ta; ta = tb; tb = x; } }
        else { alpha = seg[i].z + seg[i].w * sLimit; beta = 0.0; ta = 0.0; tb = t0 + 8.0 / k; }
        tb = min(tb, tEnd);
        if (tb <= ta) continue;
        float ua = ta - t0, ub = tb - t0;
        total += (alpha + beta * t0) * 0.8862269 / k * (dustErf(k * ub) - dustErf(k * ua)) - beta / (2.0 * k * k) * (exp(-k * k * ub * ub) - exp(-k * k * ua * ua));
      }
      total *= g0;
      tw = clamp(t0, 0.0, 1e30);
    } else {
      // Nearly along the axis (the closed form loses float precision): the profile changes slowly along the path,
      // so Simpson's rule per segment (in s; dt = ds / |c|).
      tw = max((0.5 * len + e) / c, 0.0);
      for (int i = 0; i < 3; i++) {
        float sa = seg[i].x, sb = seg[i].y;
        if (c > 0.0) { sa = max(sa, sLimit); sb = min(sb, c * tEnd - e); } else { sb = min(sb, sLimit); sa = max(sa, c * tEnd - e); }
        if (sb <= sa) continue;
        float acc = 0.0;
        for (int j = 0; j < 3; j++) {
          float sj = mix(sa, sb, 0.5 * float(j));
          vec3 p = (sj + e) / c * d - vA;
          float along = dot(p, u);
          acc += (j == 1 ? 4.0 : 1.0) * (seg[i].z + seg[i].w * sj) * exp(-0.5 * max(dot(p, p) - along * along, 0.0) / (sigma * sigma));
        }
        total += acc * (sb - sa) / (6.0 * abs(c));
      }
    }
    // Normalised so a face-on crossing through the axis gives the former ribbon's centre value (1); lengthwise
    // views brighten, softly limited per piece (slope 1 at 1, at most 3).
    float n = total / (2.5066283 * sigma);
    if (n <= 1e-6) discard;
    n = n <= 1.0 ? n : 1.0 + 2.0 * (1.0 - exp(-0.5 * (n - 1.0)));
    float w = mix(vWeight.x, vWeight.y, clamp((tw * c - e) / len, 0.0, 1.0));
    // Ninth pass: at true scale the spiral spans light-years; it fades out before the far plane (no hard cut).
    if (uFarFade > 0.5) w *= 1.0 - smoothstep(${DUST_FAR_FADE[0].toFixed(2)} * uFar, ${DUST_FAR_FADE[1].toFixed(2)} * uFar, tw);
    // Warm thermal dust emission only (alpha 0: it never darkens what lies behind it); white-noise dither.
    gl_FragColor = vec4(stellarDither(uColor * uOpacity * w * n * 0.7), 0.0);
  }`;

/** Ribbon half-width to the tube's Gaussian sigma: the ribbon's profile exp(-3 (x / w)^2) is exp(-x^2 / (2 sigma^2)). */
export const DUST_TUBE_SIGMA_PER_WIDTH = 1 / Math.sqrt(6);

/**
 * Eighth pass A2: CPU reference of DUST_FRAGMENT's normalised column for one straight piece from `a` to `b`
 * (view space: camera at the origin) with Gaussian sigma `sigma`, seen along direction `dir`, before the soft
 * limit and the colour. Change it together with the GLSL. Ninth pass: no early-out here (the GLSL's only skips pixels
 * whose largest possible light stays below DUST_LIGHT_FLOOR; see dustTubeLightBound).
 */
export function dustTubeColumnReference(a: readonly number[], b: readonly number[], sigma: number, dir: readonly number[]): number {
  const dn = Math.hypot(dir[0], dir[1], dir[2]), d = [dir[0] / dn, dir[1] / dn, dir[2] / dn];
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], len = Math.hypot(ab[0], ab[1], ab[2]);
  if (!(len > 0)) return 0;
  const u = ab.map(v => v / len), dot = (p: readonly number[], q: readonly number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const c = dot(d, u), e = dot(a, u), h = DUST_RAMP * len, s2 = 1 - c * c, sLimit = -e;
  const seg = [[-h, h, 0.5, 0.5 / h], [h, len - h, 1, 0], [len - h, len + h, (len + h) * 0.5 / h, -0.5 / h]];
  let total = 0;
  if (s2 > 1e-3) {
    const t0 = (dot(d, a) - c * e) / s2, s0 = t0 * c - e;
    const gap = [0, 1, 2].map(i => t0 * d[i] - a[i] - s0 * u[i]);
    const k = Math.sqrt(s2) / (Math.SQRT2 * sigma), g0 = Math.exp(-0.5 * dot(gap, gap) / (sigma * sigma));
    for (const [sa0, sb0, p, q] of seg) {
      let sa = sa0, sb = sb0, alpha = p - q * e, beta = q * c, ta: number, tb: number;
      if (Math.abs(c) > 1e-6) { if (c > 0) sa = Math.max(sa, sLimit); else sb = Math.min(sb, sLimit); }
      else if (sLimit < sa || sLimit > sb) continue;
      if (sb <= sa) continue;
      if (Math.abs(c) > 1e-6) { ta = (sa + e) / c; tb = (sb + e) / c; if (ta > tb) [ta, tb] = [tb, ta]; }
      else { alpha = p + q * sLimit; beta = 0; ta = 0; tb = t0 + 8 / k; }
      const ua = ta - t0, ub = tb - t0;
      total += (alpha + beta * t0) * 0.8862269 / k * (erf(k * ub) - erf(k * ua)) - beta / (2 * k * k) * (Math.exp(-k * k * ub * ub) - Math.exp(-k * k * ua * ua));
    }
    total *= g0;
  } else {
    for (const [sa0, sb0, pp, q] of seg) {
      let sa = sa0, sb = sb0;
      if (c > 0) sa = Math.max(sa, sLimit); else sb = Math.min(sb, sLimit);
      if (sb <= sa) continue;
      let acc = 0;
      for (let j = 0; j < 3; j++) {
        const sj = sa + (sb - sa) * 0.5 * j, p = [0, 1, 2].map(i => (sj + e) / c * d[i] - a[i]), along = dot(p, u);
        acc += (j === 1 ? 4 : 1) * (pp + q * sj) * Math.exp(-0.5 * Math.max(dot(p, p) - along * along, 0) / (sigma * sigma));
      }
      total += acc * (sb - sa) / (6 * Math.abs(c));
    }
  }
  return total / (Math.sqrt(2 * Math.PI) * sigma);
}
/**
 * Ninth pass: CPU mirror of DUST_FRAGMENT's early-out bound for one piece: the largest normalised column a sight line
 * passing `b` from the axis at angle cosine `c` can collect (whole Gaussian across, or the whole piece with its ramps
 * along it), and DUST_VERTEX's drawn radius for a piece of length `len` and brightness `bright`.
 */
export function dustTubeLightBound(b: number, c: number, len: number, sigma: number): number {
  const s2 = Math.max(1 - c * c, 1e-12), h = DUST_RAMP * len;
  return Math.exp(-0.5 * b * b / (sigma * sigma)) * Math.min(1 / Math.sqrt(s2), (len + 2 * h) / (Math.max(Math.abs(c), 1e-6) * Math.sqrt(2 * Math.PI) * sigma));
}
export function dustTubeDrawRadius(len: number, sigma: number, bright: number): number {
  const lengthwise = len * (1 + 2 * DUST_RAMP) / (Math.sqrt(2 * Math.PI) * sigma), column = Math.sqrt(1 + lengthwise * lengthwise);
  return sigma * Math.sqrt(2 * Math.log(Math.max(column * bright / DUST_LIGHT_FLOOR, 1.0001)));
}
function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return Math.sign(x) * y;
}

interface Overlay {
  pair: WindPartnerPair;
  dust: DustSpiralEligibility;
  shell: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null;
  spiral: { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; centre: Float32Array; width: Float32Array; weight: Float32Array;
    commit(): void; builtUtc: number; builtScale: number } | null;
  state: WindCollisionState | null;
  apex: number;
  reach: number;
  shellTable: ShellTable;
  capTable: ShellTable;
}

/** Seventh pass A1: the mid-surface of a shell of revolution about +x, as a polar table (see SHELL_FRAGMENT). Eighth pass
 * A1: `stepMin`, the in-shell step of the thinnest part of the layer (the floor of the march's near-star step cap). */
export interface ShellTable { values: THREE.Vector3[]; thetaMax: number; apex: number; reach: number; bound: number; stepMin: number }

/** Polar points (radius, angle) of a surface of revolution -> uniform table of (R, cos psi, arc from the apex). */
export function shellTableFromPolar(radius: ArrayLike<number>, theta: ArrayLike<number>, count: number): ShellTable {
  const n = Math.max(2, count);
  const thetaMax = theta[n - 1];
  const R = new Float64Array(SHELL_TABLE);
  for (let k = 0, i = 0; k < SHELL_TABLE; k++) {
    const th = thetaMax * k / (SHELL_TABLE - 1);
    while (i < n - 2 && theta[i + 1] < th) i++;
    const w = Math.min(1, Math.max(0, (th - theta[i]) / Math.max(theta[i + 1] - theta[i], 1e-12)));
    R[k] = radius[i] + (radius[i + 1] - radius[i]) * w;
  }
  const dTh = thetaMax / (SHELL_TABLE - 1);
  const values: THREE.Vector3[] = [];
  let arc = 0, maxR = 0;
  for (let k = 0; k < SHELL_TABLE; k++) {
    if (k > 0) arc += Math.hypot(R[k] * Math.cos(k * dTh) - R[k - 1] * Math.cos((k - 1) * dTh), R[k] * Math.sin(k * dTh) - R[k - 1] * Math.sin((k - 1) * dTh));
    const dR = (R[Math.min(k + 1, SHELL_TABLE - 1)] - R[Math.max(k - 1, 0)]) / (dTh * (k > 0 && k < SHELL_TABLE - 1 ? 2 : 1));
    values.push(new THREE.Vector3(R[k], R[k] / Math.hypot(R[k], dR), arc));
    maxR = Math.max(maxR, R[k]);
  }
  const minR = Math.min(...values.map(v => v.x));
  return { values, thetaMax, apex: R[0], reach: Math.max(arc, 1e-9), bound: maxR * (1 + 4 * SHELL_THICKNESS) * 1.02, stepMin: SHELL_STEP_IN * SHELL_THICKNESS * minR };
}

/**
 * Seventh pass A1: CPU reference of SHELL_FRAGMENT's column (without its turbulence factor, dither and the
 * weaker-star cut-off; otherwise the same steps; `jitter` scales the first step as the shader's per-pixel noise does): the emission integrated along a ray from `ro` (shell frame, separations)
 * in direction `rd`, through the shell `t` with orbital bending `twist`, ending at `tEnd`. Change it together
 * with the GLSL. Returns the value multiplied by uOpacity in the shader.
 */
export function shellColumnReference(t: ShellTable, twist: number, ro: readonly number[], rd: readonly number[], tEnd = Infinity, steps = SHELL_STEPS, jitter = 1): number {
  const n = Math.hypot(rd[0], rd[1], rd[2]), d = [rd[0] / n, rd[1] / n, rd[2] / n];
  const bq = ro[0] * d[0] + ro[1] * d[1] + ro[2] * d[2], disc = bq * bq - (ro[0] ** 2 + ro[1] ** 2 + ro[2] ** 2 - t.bound * t.bound);
  if (disc <= 0) return 0;
  let s = Math.max(-bq - Math.sqrt(disc), 0);
  const end = Math.min(-bq + Math.sqrt(disc), tEnd);
  const at = (th: number) => {
    const f = Math.min(Math.max(th / t.thetaMax, 0), 1) * (SHELL_TABLE - 1), i = Math.min(Math.floor(f), SHELL_TABLE - 2), w = f - i;
    const a = t.values[i], b = t.values[i + 1];
    return [a.x + (b.x - a.x) * w, a.y + (b.y - a.y) * w, a.z + (b.z - a.z) * w];
  };
  const l = SHELL_FALLOFF * t.reach;
  let sum = 0;
  for (let k = 0; k < steps && s < end; k++) {
    const p = [ro[0] + d[0] * s, ro[1] + d[1] * s, ro[2] + d[2] * s], rho = Math.hypot(p[0], p[1], p[2]);
    const a = twist * Math.max(rho - t.apex, 0), ca = Math.cos(a), sa = Math.sin(a);
    const q = [ca * p[0] - sa * p[1], sa * p[0] + ca * p[1], p[2]];
    const th = Math.atan2(Math.hypot(q[1], q[2]), q[0]);
    const m = at(th), sigma = SHELL_THICKNESS * m[0], dist = (rho - m[0]) * m[1];
    let h = Math.max(0.8 * (Math.abs(dist) - 3 * sigma), SHELL_STEP_IN * sigma);
    h = Math.min(h, Math.max(0.5 * rho, t.stepMin));
    if (k === 0) h *= jitter;
    h = Math.min(h, end - s);
    if (Math.abs(dist) < 4 * sigma && th <= t.thetaMax) {
      const dens = (l / (l + m[2])) ** 2, ends = 1 - smooth(0.5 * t.reach, t.reach, m[2]);
      sum += Math.exp(-0.5 * dist * dist / (sigma * sigma)) / sigma * dens * ends * h;
    }
    s += Math.max(h, 1e-5);
  }
  return 0.2 * sum / Math.sqrt(2 * Math.PI);
}
const smooth = (a: number, b: number, x: number) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
/** Seventh pass A1: the colliding-wind shell table for momentum ratio `eta` (tests and the overlay). */
export function windShellTable(eta: number): ShellTable { return shellTable(eta); }

function shellTable(eta: number): ShellTable {
  const profile = new Float64Array(SHELL_SAMPLES * 2);
  const n = Math.max(2, crwShellProfile(eta, SHELL_SAMPLES, SHELL_REACH, profile));
  const radius = new Float64Array(n), theta = new Float64Array(n);
  for (let i = 0; i < n; i++) { radius[i] = Math.hypot(profile[i * 2], profile[i * 2 + 1]); theta[i] = Math.atan2(profile[i * 2 + 1], profile[i * 2]); }
  return shellTableFromPolar(radius, theta, n);
}

/**
 * Wind-photosphere collision: the stronger wind is stopped AT the weaker star's surface, so the
 * shocked layer is a bow cap wrapping that star on the side facing the stronger star (unit sphere
 * around the weak star, polar angle up to 1.35 rad), fading toward its rim.
 */
function capTable(): ShellTable {
  const t = shellTableFromPolar([1, 1], [0, 1.35], 2);
  // Arc in "reach" units (uReach = 1 for the cap), as before.
  for (const v of t.values) v.z /= 1.35;
  return { ...t, reach: 1 };
}

function spiralMesh(color: number) {
  // Eighth pass A2: one screen-aligned quad per tube piece; every vertex of a piece carries both ends, both sigmas
  // and both dust weights. A piece spans two spiral steps (points 2i -> 2i + 2): the tube is about as wide as a step
  // (sigma ~ half a step), so finer pieces only multiplied the overdraw where arms pass the camera (the chord stays
  // within ~0.1 sigma of the arc, and the ramps keep the joints seamless).
  const pieces = Math.ceil((SPIRAL_POINTS - 1) / DUST_PIECE_STEP), count = pieces * 4;
  const centre = new Float32Array(SPIRAL_POINTS * 3), width = new Float32Array(SPIRAL_POINTS), weight = new Float32Array(SPIRAL_POINTS);
  const ends = new Float32Array(count * 3), next = new Float32Array(count * 3), sigma = new Float32Array(count * 2), weights = new Float32Array(count * 2), corner = new Float32Array(count * 2);
  const index: number[] = [];
  for (let i = 0; i < pieces; i++) {
    const v = i * 4;
    corner.set([-1, -1, 1, -1, 1, 1, -1, 1], v * 2);
    index.push(v, v + 1, v + 2, v, v + 2, v + 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(ends, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('aB', new THREE.BufferAttribute(next, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('aSig', new THREE.BufferAttribute(sigma, 2).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('aWeight', new THREE.BufferAttribute(weights, 2).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2));
  geometry.setIndex(index);
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e12);
  const material = new THREE.ShaderMaterial({ vertexShader: DUST_VERTEX, fragmentShader: DUST_FRAGMENT, transparent: true, depthWrite: false, depthTest: true,
    side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: 0.3 }, uNear: { value: 0.1 }, uFar: { value: 2000 }, uFarFade: { value: 0 },
      ...opaqueSphereUniforms } });
  material.customProgramCacheKey = () => WIND_INTERACTIONS_VERSION + ':dust';
  const mesh = new THREE.Mesh(geometry, material); mesh.frustumCulled = false;
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    material.uniforms.uNear.value = (camera as THREE.PerspectiveCamera).near ?? 0.1;
    material.uniforms.uFar.value = (camera as THREE.PerspectiveCamera).far ?? 2000;
    prepareOpaqueSpheres(_scene, camera);
  };
  /** Copies the spiral points (centre, ribbon half-width, dust weight) into the pieces. */
  const commit = () => {
    for (let j = 0; j < pieces; j++) for (let k = 0; k < 4; k++) {
      const v = j * 4 + k, i = j * DUST_PIECE_STEP, n = Math.min(i + DUST_PIECE_STEP, SPIRAL_POINTS - 1);
      for (let c = 0; c < 3; c++) { ends[v * 3 + c] = centre[i * 3 + c]; next[v * 3 + c] = centre[n * 3 + c]; }
      sigma[v * 2] = width[i] * DUST_TUBE_SIGMA_PER_WIDTH; sigma[v * 2 + 1] = width[n] * DUST_TUBE_SIGMA_PER_WIDTH;
      weights[v * 2] = weight[i]; weights[v * 2 + 1] = weight[n];
    }
    for (const name of ['position', 'aB', 'aSig', 'aWeight']) (geometry.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
  };
  return { mesh, centre, width, weight, commit, builtUtc: Number.NaN, builtScale: Number.NaN };
}

export interface WindOverlayFrame {
  enabled: boolean; utcMs: number; warp: number; physicalScale: boolean; enhanced?: boolean;
  bodies: (id: number) => { position: THREE.Vector3; radius: number; visible: boolean } | null;
}

export function createWindInteractionOverlay(tree: BodyTree): { group: THREE.Group; update(frame: WindOverlayFrame): void; pairs: number;
  state(): Record<string, unknown>[]; dispose(): void } | null {
  const overlays: Overlay[] = [];
  const group = new THREE.Group(); group.visible = false;
  const proxyGeometry = new THREE.SphereGeometry(1, 48, 24);
  for (const pair of windPartnerPairs(tree)) {
    // Third pass F4: the same gate the inspector reports (both winds exist; screening supports a shell).
    if (!windCollisionGate(tree, pair).drawable) continue;
    const eta0 = windCollisionAt(pair, 1).eta;
    const table = shellTable(eta0), cap = capTable();
    const { apex, reach } = table;
    const hotColor = pair.stars.some(s => s.wind.kind === 'wolf-rayet') ? 0xc9d6ff : 0xd8e4ff;
    const material = new THREE.ShaderMaterial({ vertexShader: SHELL_VERTEX, fragmentShader: SHELL_FRAGMENT, transparent: true, depthWrite: false, depthTest: true,
      side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: { uColor: { value: new THREE.Color(hotColor) }, uOpacity: { value: 0.1 }, uReach: { value: reach }, uTwist: { value: 0 }, uApex: { value: apex },
        uWeakR: { value: 0 }, uOffStar: { value: 0 }, uBound: { value: table.bound }, uStepMin: { value: table.stepMin }, uThetaMax: { value: table.thetaMax }, uTable: { value: table.values },
        uStrong: { value: new THREE.Vector4() }, uCamLocal: { value: new THREE.Vector3() }, uInside: { value: 0 }, uSteps: { value: SHELL_STEPS }, ...opaqueSphereUniforms } });
    material.customProgramCacheKey = () => WIND_INTERACTIONS_VERSION + ':shell';
    const shell = new THREE.Mesh(proxyGeometry, material); shell.frustumCulled = false; shell.matrixAutoUpdate = false;
    // Seventh pass A1: per draw, the camera in the shell frame picks the proxy's face (front from outside, back
    // from inside); from inside the proxy's far face must not be depth-tested against the stars inside it (the
    // shader ends each ray at them).
    const inverse = new THREE.Matrix4();
    shell.onBeforeRender = (_renderer, _scene, camera) => {
      const u = material.uniforms;
      u.uCamLocal.value.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inverse.copy(shell.matrixWorld).invert());
      const scale = shell.matrixWorld.getMaxScaleOnAxis();
      const nearLocal = ((camera as THREE.PerspectiveCamera).near ?? 0) / Math.max(scale, 1e-30);
      const inside = u.uCamLocal.value.length() < u.uBound.value + 2 * nearLocal;
      u.uInside.value = inside ? 1 : 0;
      material.depthTest = !inside;
      prepareOpaqueSpheres(_scene, camera);
    };
    group.add(shell);
    const dust = dustSpiralEligibility(pair);
    const spiral = dust.eligible ? spiralMesh(0xa8744c) : null;
    if (spiral) group.add(spiral.mesh);
    overlays.push({ pair, dust, shell, spiral, state: null, apex, reach, shellTable: table, capTable: cap });
  }
  if (!overlays.length) return null;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3(), p = new THREE.Vector3();
  const basis = new THREE.Matrix4(), tilt = new THREE.Matrix4(), inverseShell = new THREE.Matrix4();
  const physNormal = { x: 0, y: 0, z: 1 };
  return {
    group, pairs: overlays.length,
    state: () => overlays.map(o => ({ ids: o.pair.ids, reason: o.state?.reason ?? 'not-evaluated', visibility: +(o.state?.visibility ?? 0).toFixed(3),
      density: +(o.state?.stagnationDensity ?? 0).toPrecision(3), onSurface: !!o.state?.onSurface, dust: o.dust.basis + (o.dust.eligible ? ':eligible' : ''),
      spiral: !!o.spiral?.mesh.visible, shell: !!o.shell?.visible, opacity: +(o.shell?.material.uniforms.uOpacity.value ?? 0).toFixed(3),
      bound: +(o.shell?.material.uniforms.uBound.value ?? 0).toFixed(3), inside: o.shell?.material.uniforms.uInside.value ?? 0, scale: +(o.shell ? o.shell.matrix.getMaxScaleOnAxis() : 0).toPrecision(4),
      at: o.shell ? [o.shell.matrix.elements[12], o.shell.matrix.elements[13], o.shell.matrix.elements[14]].map(v => +v.toPrecision(4)) : null,
      vertices: o.shell?.geometry.getAttribute('position').count ?? 0 })),
    update(frame) {
      group.visible = frame.enabled;
      if (!frame.enabled) return;
      const enhanced = !!frame.enhanced;
      for (const o of overlays) {
        const [ia, ib] = o.pair.ids;
        const A = frame.bodies(ia), B = frame.bodies(ib);
        const off = physicalOffset(tree, ia, ib, frame.utcMs);
        const hide = () => { if (o.shell) o.shell.visible = false; if (o.spiral) o.spiral.mesh.visible = false; };
        if (!A?.visible || !B?.visible || !off) { hide(); continue; }
        const sepM = Math.hypot(off.x, off.y, off.z);
        const state = o.state = windCollisionAt(o.pair, sepM);
        a.copy(A.position); b.copy(B.position);
        const sepScene = a.distanceTo(b);
        if (!(sepScene > 0) || !(sepM > 0)) { hide(); continue; }
        // Orbit normal (physical; display frame preserves directions of the local hierarchy).
        const later = physicalOffset(tree, ia, ib, frame.utcMs + Math.max(1, (o.pair.periodSec ?? 86400) * 250));
        if (later) {
          physNormal.x = off.y * later.z - off.z * later.y; physNormal.y = off.z * later.x - off.x * later.z; physNormal.z = off.x * later.y - off.y * later.x;
        }
        z.set(physNormal.x, physNormal.y, physNormal.z);
        if (z.lengthSq() < 1e-30) z.set(0, 0, 1);
        z.normalize();
        if (o.shell) {
          const strong = state.stronger === 0 ? a : b, weak = state.stronger === 0 ? b : a;
          const weakRadius = (state.stronger === 0 ? B : A).radius;
          // Third pass F3: the Canto-Raga-Wilkin profile is measured from the star with the WEAKER wind
          // momentum (stand-off sqrt(eta)/(1+sqrt(eta)) of the separation from it), so the cone wraps the
          // weaker-wind star and opens away from the stronger wind (WR 140). It was anchored on the
          // stronger star, which put the WC inside its own cone.
          x.subVectors(strong, weak).normalize();
          y.crossVectors(z, x).normalize();
          const zz = p.crossVectors(x, y);
          basis.makeBasis(x, y, zz);
          // Aberration: the shock axis trails the orbital motion (rotation about the normal).
          tilt.makeRotationZ(-shockAberration(o.pair, sepM));
          const u = o.shell.material.uniforms;
          // Third pass F3: clearly visible at the zoom that frames both stars (was 0.25 / 0.7).
          // Fifth pass D3: still too faint framed (reviewer, pass four): 1.0 / 1.4. Additive and kept off the
          // weaker-wind star's disc, so it can never grey or dim that star.
          u.uOpacity.value = state.visibility * (enhanced ? 1.4 : 1.0);
          const strongRadius = (state.stronger === 0 ? A : B).radius;
          const use = (t: ShellTable) => { u.uTable.value = t.values; u.uThetaMax.value = t.thetaMax; u.uBound.value = t.bound; u.uReach.value = t.reach; u.uApex.value = t.apex; u.uStepMin.value = t.stepMin; };
          let unit: number;
          if (state.onSurface) {
            // Bow cap on the weaker star (radius 1.15 x its displayed radius), apex toward the stronger star.
            x.negate(); y.crossVectors(z, x).normalize(); basis.makeBasis(x, y, p.crossVectors(x, y));
            unit = weakRadius * 1.15;
            o.shell.matrix.copy(basis).scale(p.setScalar(unit)).setPosition(weak);
            use(o.capTable); u.uTwist.value = 0; u.uOffStar.value = 0;
          } else {
            unit = sepScene;
            o.shell.matrix.copy(basis).multiply(tilt).scale(p.setScalar(unit)).setPosition(weak);
            use(o.shellTable); u.uTwist.value = 0.6 * Math.tan(shockAberration(o.pair, sepM)); u.uOffStar.value = 1;
          }
          // Both displayed stars in the shell frame (the rays end at them).
          u.uWeakR.value = weakRadius / Math.max(unit, 1e-30);
          inverseShell.copy(o.shell.matrix).invert();
          const sl = p.copy(strong).applyMatrix4(inverseShell);
          u.uStrong.value.set(sl.x, sl.y, sl.z, strongRadius / Math.max(unit, 1e-30));
          o.shell.matrixWorldNeedsUpdate = true;
          o.shell.visible = state.visibility > 0;
        }
        if (o.spiral && o.pair.periodSec) {
          const s = o.spiral, wc = o.pair.stars[o.dust.wc!];
          const periodMs = o.pair.periodSec * 1000, windMs = wc.massLoss.vinfKms; // metres per millisecond (km/s)
          const metresToScene = sepScene / sepM;
          const scale = frame.physicalScale ? metresToScene : Math.min(metresToScene, 40 * sepScene / Math.max(windMs * periodMs * SPIRAL_TURNS, 1));
          const origin = o.dust.wc === 0 ? a : b;
          // Rebuild only when the pattern moved noticeably (pattern period = orbital period).
          if (!(Math.abs(frame.utcMs - s.builtUtc) < periodMs / 1500) || s.builtScale !== scale) {
            s.builtUtc = frame.utcMs; s.builtScale = scale;
            x.set(off.x, off.y, off.z).normalize(); if (o.dust.wc === 1) x.negate();
            y.crossVectors(z, x).normalize();
            const sx = x.clone(), sy = y.clone();
            let maxWeight = 0;
            for (let i = 0; i < SPIRAL_POINTS; i++) {
              const age = (i + 0.5) / SPIRAL_POINTS * SPIRAL_TURNS * periodMs, te = frame.utcMs - age;
              const v = physicalOffset(tree, ia, ib, te);
              let angle = 0, w = 0;
              if (v) {
                const vx = (o.dust.wc === 1 ? -1 : 1) * v.x, vy = (o.dust.wc === 1 ? -1 : 1) * v.y, vz = (o.dust.wc === 1 ? -1 : 1) * v.z;
                // The dust forms where the shock cone points away from the WC star (toward the companion).
                angle = Math.atan2(vx * sy.x + vy * sy.y + vz * sy.z, vx * sx.x + vy * sx.y + vz * sx.z);
                w = windCollisionAt(o.pair, Math.hypot(v.x, v.y, v.z)).visibility;
              }
              const r = windMs * age * scale;
              p.copy(origin).addScaledVector(sx, r * Math.cos(angle)).addScaledVector(sy, r * Math.sin(angle));
              const fade = (1 - i / SPIRAL_POINTS) * Math.min(1, i / 6);
              s.centre[i * 3] = p.x; s.centre[i * 3 + 1] = p.y; s.centre[i * 3 + 2] = p.z;
              s.width[i] = Math.max(0.12 * r, 0.02 * sepScene); s.weight[i] = w * fade;
              maxWeight = Math.max(maxWeight, w);
            }
            s.commit();
            s.mesh.userData.maxWeight = maxWeight;
          }
          s.mesh.material.uniforms.uOpacity.value = enhanced ? 0.55 : 0.28;
          s.mesh.material.uniforms.uFarFade.value = frame.physicalScale ? 1 : 0;
          s.mesh.visible = (s.mesh.userData.maxWeight ?? 0) > 0;
        }
      }
    },
    dispose() {
      proxyGeometry.dispose();
      for (const o of overlays) {
        o.shell?.material.dispose();
        o.spiral?.mesh.geometry.dispose(); o.spiral?.mesh.material.dispose();
      }
    }
  };
}
export { WIND_COLLISION_VERSION };
