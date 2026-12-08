/**
 * CPU reference of the Stage A atmosphere shader (src/rendering/atmosphereShader.ts).
 *
 * Same algorithm, same constants, same sample placement, in double precision:
 * used by deterministic tests (energy bounds, monotonicity, airless = zero,
 * LOG/REAL independence) and for numeric calibration without screenshots.
 * The dense kernel has a GLSL mirror. This reference uses the mean aerosol
 * albedo, while the GPU can illustrate spatial variation in that albedo.
 *
 * Geometry: units of the planet radius, origin at the planet centre. The
 * atmosphere has two exponential density profiles (gas, aerosol) with the
 * display scale heights of `AtmosphereOptics`. Optical depth along any ray
 * from a point to infinity uses the Chapman grazing-incidence function
 * (Schüler-style closed-form fit, extended below the horizon through the
 * tangent point). In-scattering is single scattering (Rayleigh + Cornette–
 * Shanks aerosol phase) integrated with quadratic sampling at small
 * optical depths and transmittance-weighted cells for dense columns, plus
 * planet shadow and the documented isotropic multiple-scattering factor.
 */
import type { AtmosphereOptics } from './atmosphereOptics.ts';
import { atmospherePhysicalRadius, twoStreamTransmittance } from './atmosphereOptics.ts';
import { eclipseVisibleFraction } from './eclipses.ts';
import type { EclipseGeometry } from './eclipses.ts';

export type Vec3 = [number, number, number];
export const ATMOSPHERE_SAMPLES = 12;
/** Discard only when every visible channel transmits less than exp(-16). */
export const DENSE_CUTOFF_TAU = 16;
export const DENSE_CLIP_STEPS = 8;
export const DENSE_CHORD_MIN_TRANSITION = .018;
export const DENSE_CHORD_TRANSITION_SCALE = 3;
/** Width (in display scale heights) of the soft planet-shadow edge (anti-aliasing). */
export const SHADOW_SOFTNESS = 0.6;
/** Optical depth cap before exp() (keeps values finite on extreme grazing paths). */
export const TAU_CAP = 60;
const SQRT_HALF_PI = 1.2533141373155;
/** float32-safe exponent cap for the below-horizon Chapman branch. */
export const EXP_CAP = 80;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.sqrt(dot(a, a));
const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const smoothstep = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/**
 * Relative column (∫ρ ds / (ρ0 H)) from altitude h (scale heights) to
 * infinity along a direction with cos(zenith) mu, for a planet of X = R/H.
 * Upward: Ch = c / ((c - 1) mu + 1), c = sqrt(pi (X+h) / 2) — exact at mu = 1
 * (vertical) and mu = 0 (grazing). Downward: twice the tangent-point column
 * minus the reversed upward column.
 */
export function chapman(X: number, h: number, mu: number): number {
  const c = SQRT_HALF_PI * Math.sqrt(X + h);
  if (mu >= 0) return Math.exp(-h) * c / ((c - 1) * mu + 1);
  const x0 = Math.sqrt(Math.max(0, 1 - mu * mu)) * (X + h);
  const c0 = SQRT_HALF_PI * Math.sqrt(x0);
  return 2 * c0 * Math.exp(Math.min(X - x0, EXP_CAP)) - Math.exp(-h) * c / ((c - 1) * -mu + 1);
}

/** Extinction optical depth (R,G,B) from point at radius r to infinity along cos-zenith mu. */
export function opticalDepthToSpace(o: AtmosphereOptics, r: number, mu: number): Vec3 {
  const h = Math.max(r, 1) - 1;
  const gas = chapman(1 / o.displayScaleHeight, h / o.displayScaleHeight, mu);
  const aer = chapman(1 / o.hazeScaleHeight, h / o.hazeScaleHeight, mu);
  return [0, 1, 2].map(c => (o.rayleighTau[c] + o.absorptionTau[c]) * gas + o.hazeTau[c] * aer) as Vec3;
}

/** Fraction of the stellar disk direction not blocked by the planet (soft edge). */
export function planetLit(o: AtmosphereOptics, p: Vec3, towardStar: Vec3): number {
  const r = len(p), mu = dot(p, towardStar) / r;
  if (mu >= 0) return 1;
  const tangent = r * Math.sqrt(Math.max(0, 1 - mu * mu));
  const soft = SHADOW_SOFTNESS * o.displayScaleHeight;
  return smoothstep(1 - soft, 1 + soft, tangent);
}

/** Direct starlight transmittance (R,G,B) reaching point p from direction towardStar. */
export function sunTransmittance(o: AtmosphereOptics, p: Vec3, towardStar: Vec3): Vec3 {
  const lit = planetLit(o, p, towardStar);
  if (lit <= 0) return [0, 0, 0];
  const r = len(p);
  const tau = opticalDepthToSpace(o, r, dot(p, towardStar) / r);
  return tau.map(t => lit * Math.exp(-Math.min(TAU_CAP, t))) as Vec3;
}

/**
 * Diffuse skylight reaching a horizontal surface (or cloud top) at p from one
 * star, as a fraction of that star's top-of-atmosphere irradiance on the
 * horizontal (so it multiplies E, and already includes the cos(zenith)).
 * Light scattered out of the direct beam is not lost: the two-stream total
 * transmittance of the slant column minus the direct beam reaches the ground
 * as sky light (Rayleigh-blue under clear air, haze-coloured under haze).
 * Single-scattering albedo and asymmetry use the vertical column mix.
 */
export function skylight(o: AtmosphereOptics, p: Vec3, towardStar: Vec3): Vec3 {
  const r = len(p), mu = dot(p, towardStar) / r;
  if (mu <= 0) return [0, 0, 0];
  const slant = opticalDepthToSpace(o, r, mu);
  return [0, 1, 2].map(c => {
    const scatter = o.rayleighTau[c] + o.hazeTau[c] * o.hazeAlbedo[c];
    const extinction = o.rayleighTau[c] + o.absorptionTau[c] + o.hazeTau[c];
    if (!(extinction > 0)) return 0;
    const g = scatter > 0 ? o.hazeTau[c] * o.hazeAlbedo[c] * o.hazeG / scatter : 0;
    const tau = Math.min(TAU_CAP, slant[c]);
    const diffuse = Math.max(0, twoStreamTransmittance(tau * scatter / extinction, tau, g) - Math.exp(-tau));
    return mu * diffuse;
  }) as Vec3;
}

export const rayleighPhase = (cosTheta: number) => 3 / (16 * Math.PI) * (1 + cosTheta * cosTheta);
/** Cornette–Shanks (normalised Henyey–Greenstein variant with Rayleigh-like (1+cos²)). */
export function aerosolPhase(cosTheta: number, g: number): number {
  const g2 = g * g;
  return 3 / (8 * Math.PI) * (1 - g2) * (1 + cosTheta * cosTheta) / ((2 + g2) * Math.pow(Math.max(1e-6, 1 + g2 - 2 * g * cosTheta), 1.5));
}

export interface StarLight {
  towardStar: Vec3;
  irradiance: Vec3;
  eclipse?: { geometry: EclipseGeometry; slot: number };
}
export interface SegmentResult { inscatter: Vec3; transmittance: Vec3 }

function sampleVisibility(o: AtmosphereOptics, light: StarLight, p: Vec3, r: number): number {
  const eclipse = light.eclipse;
  if (!eclipse?.geometry.masks[eclipse.slot]) return 1;
  const altitude = (atmospherePhysicalRadius(o, r) - 1) * (eclipse.geometry.atmosphereScale ?? 1);
  const ratio = (1 + altitude) / r;
  return eclipseVisibleFraction(eclipse.geometry, eclipse.slot, { x: p[0] * ratio, y: p[1] * ratio, z: p[2] * ratio });
}

/**
 * Integrate the source function against cell transmittance differences.
 * Unlike rho × ds midpoint sums this stays bounded for optically thick cells.
 * Keep the numerical exponential cap at the final conversion to transmission.
 */
function integrateDenseSegment(o: AtmosphereOptics, start: Vec3, dir: Vec3, length: number, toCamera: Vec3,
  cameraTau: Vec3, lights: readonly StarLight[], samples: number): Vec3 {
  const towardCamera = dot(dir, toCamera) > 0;
  const origin = towardCamera ? add(start, dir, length) : start;
  const pointAt = (s: number) => add(origin, toCamera, -s);
  const depthAt = (s: number) => {
    const p = pointAt(s), r = len(p);
    return opticalDepthToSpace(o, r, dot(p, toCamera) / r).map((v, c) => Math.max(0, v - cameraTau[c]));
  };
  const minDepthAt = (s: number) => Math.min(...depthAt(s));
  const transmission = (depth: readonly number[]) => depth.map(v => Math.exp(-Math.min(TAU_CAP, v)));
  const out: Vec3 = [0, 0, 0];
  const nearDepth = depthAt(0);
  if (Math.min(...nearDepth) >= DENSE_CUTOFF_TAU) return out;
  let extent = length;
  if (minDepthAt(extent) > DENSE_CUTOFF_TAU) {
    let low = 0, high = extent;
    for (let j = 0; j < DENSE_CLIP_STEPS; j++) {
      const middle = (low + high) * .5;
      if (minDepthAt(middle) < DENSE_CUTOFF_TAU) low = middle;
      else high = middle;
    }
    extent = high;
  }
  let previousS = 0, nearT = transmission(nearDepth);
  for (let k = 0; k < samples; k++) {
    const u = (k + 1) / samples;
    const s = extent * (towardCamera ? u * (2 - u) : u * u);
    const p = pointAt((previousS + s) * .5), r = len(p), h = Math.max(0, r - 1);
    const gas = Math.exp(-h / o.displayScaleHeight) / o.displayScaleHeight;
    const aer = Math.exp(-h / o.hazeScaleHeight) / o.hazeScaleHeight;
    const farT = transmission(depthAt(s));
    const fade = 1 - smoothstep(.85 * o.topAltitude, o.topAltitude, h);
    for (const light of lights) {
      const visible = sampleVisibility(o, light, p, r);
      if (visible <= 0) continue;
      const cosTheta = -dot(toCamera, light.towardStar);
      const pr = rayleighPhase(cosTheta), pa = aerosolPhase(cosTheta, o.hazeG);
      const sun = sunTransmittance(o, p, light.towardStar);
      const muS = dot(p, light.towardStar) / r;
      const diffuse = smoothstep(-.15, .25, muS) * Math.max(0, muS) / (4 * Math.PI);
      for (let c = 0; c < 3; c++) {
        const sR = gas * o.rayleighTau[c], sA = aer * o.hazeTau[c] * o.hazeAlbedo[c];
        const extinction = gas * (o.rayleighTau[c] + o.absorptionTau[c]) + aer * o.hazeTau[c];
        const scatter = (sR * pr + sA * pa) * sun[c] + (sR + sA) * o.multipleScattering[c] * diffuse;
        out[c] += light.irradiance[c] * visible * Math.max(0, nearT[c] - farT[c]) * fade * scatter / Math.max(extinction, 1e-30);
      }
    }
    nearT = farT;
    previousS = s;
  }
  return out;
}

/**
 * Single + approximate multiple scattering along a straight segment that
 * starts at its densest point `start` and runs `length` along `dir`. The
 * camera lies along `toCamera` (= ±dir); `cameraTau` is the optical depth
 * from the camera (if inside) to space along toCamera, 0 when outside.
 * Samples are bunched quadratically toward `start`.
 */
export function integrateSegment(o: AtmosphereOptics, start: Vec3, dir: Vec3, length: number, toCamera: Vec3,
  cameraTau: Vec3, lights: readonly StarLight[], samples = ATMOSPHERE_SAMPLES): Vec3 {
  const result: Vec3 = [0, 0, 0];
  if (!(length > 0)) return result;
  if (o.transport === 'dense') return integrateDenseSegment(o, start, dir, length, toCamera, cameraTau, lights, samples);
  const hs = o.displayScaleHeight, ha = o.hazeScaleHeight;
  for (let k = 0; k < samples; k++) {
    const u = (k + 0.5) / samples;
    const s = length * u * u, ds = length * 2 * u / samples;
    const p = add(start, dir, s);
    const r = len(p), h = Math.max(0, r - 1);
    const fade = 1 - smoothstep(0.85 * o.topAltitude, o.topAltitude, h);
    const rhoGas = Math.exp(-h / hs) / hs * fade, rhoAer = Math.exp(-h / ha) / ha * fade;
    const view = opticalDepthToSpace(o, r, dot(p, toCamera) / r);
    for (const light of lights) {
      const visible = sampleVisibility(o, light, p, r);
      if (visible <= 0) continue;
      const cosTheta = -dot(toCamera, light.towardStar);
      const pr = rayleighPhase(cosTheta), pa = aerosolPhase(cosTheta, o.hazeG);
      const sun = sunTransmittance(o, p, light.towardStar);
      const muS = dot(p, light.towardStar) / r;
      // Multiple-scattered power is fed by the star's projected incident
      // flux. A visibility-only gate incorrectly gave a grazing column the
      // same diffuse source as local noon, blowing out dense gas limbs.
      const diffuse = smoothstep(-0.15, 0.25, muS) * Math.max(0, muS);
      for (let c = 0; c < 3; c++) {
        const tView = Math.exp(-Math.min(TAU_CAP, Math.max(0, view[c] - cameraTau[c])));
        const scatterR = o.rayleighTau[c] * rhoGas, scatterA = o.hazeTau[c] * o.hazeAlbedo[c] * rhoAer;
        const single = (scatterR * pr + scatterA * pa) * sun[c];
        const multiple = (scatterR + scatterA) * o.multipleScattering[c] / (4 * Math.PI) * diffuse;
        result[c] += light.irradiance[c] * visible * (single + multiple) * tView * ds;
      }
    }
  }
  return result;
}

/**
 * Aerial perspective for a visible surface (or cloud-deck) point: inscatter
 * between it and the camera (or the shell top) and the view transmittance.
 * `cameraDistance` is in planet radii; the camera is inside the atmosphere
 * exactly when it is closer than the point's exit through the shell top.
 */
export function aerial(o: AtmosphereOptics, point: Vec3, toCamera: Vec3, cameraDistance: number,
  lights: readonly StarLight[]): SegmentResult {
  const top = 1 + o.topAltitude;
  const b = dot(point, toCamera), c = dot(point, point) - top * top;
  const toTop = -b + Math.sqrt(Math.max(0, b * b - c));
  const inside = cameraDistance < toTop;
  let cameraTau: Vec3 = [0, 0, 0];
  if (inside) {
    const camera = add(point, toCamera, cameraDistance), rc = len(camera);
    cameraTau = opticalDepthToSpace(o, rc, dot(camera, toCamera) / rc);
  }
  const inscatter = integrateSegment(o, point, toCamera, Math.min(cameraDistance, toTop), toCamera, cameraTau, lights);
  const r = len(point);
  const tau = opticalDepthToSpace(o, r, dot(point, toCamera) / r);
  return { inscatter, transmittance: tau.map((t, k) => Math.exp(-Math.min(TAU_CAP, Math.max(0, t - cameraTau[k])))) as Vec3 };
}

/**
 * Sky / limb seen through the shell: `q` is any point on the camera ray
 * (the shell fragment), `rd` the unit ray direction, `cameraDistance` the
 * camera's distance to q (planet radii). Rays that reach the surface are
 * treated as aerial perspective of that surface point (the GPU normally
 * lets the opaque surface handle those pixels; this covers silhouette
 * slivers of the tessellated sphere). Missed rays are split at the closest
 * approach and both halves are bunched toward it. An intervening sheet can
 * limit the ray to a signed distance from closest approach (in body radii).
 */
export function sky(o: AtmosphereOptics, q: Vec3, rd: Vec3, cameraDistance: number, lights: readonly StarLight[],
  limitFromClosestApproach = Infinity): SegmentResult {
  const top = 1 + o.topAltitude;
  const toCamera = scale(rd, -1);
  const sq = -dot(q, rd);
  const mid = add(q, rd, sq);
  const b2 = dot(mid, mid);
  const half = Math.sqrt(Math.max(0, top * top - b2));
  const sCam = -sq - cameraDistance;
  const sStart = Math.max(-half, sCam), sEnd = Math.min(half, limitFromClosestApproach);
  if (!(sEnd > sStart)) return { inscatter: [0, 0, 0], transmittance: [1, 1, 1] };
  if (b2 < 1) {
    const sHit = Math.min(sEnd, -Math.sqrt(1 - b2));
    if (sCam < sHit) return aerial(o, add(mid, rd, sHit), toCamera, sHit - sCam, lights);
  }
  const sMid = Math.min(sEnd, Math.max(sStart, 0));
  let cameraTau: Vec3 = [0, 0, 0];
  if (sCam > -half) {
    const camera = add(mid, rd, sCam), rc = len(camera);
    cameraTau = opticalDepthToSpace(o, rc, dot(camera, toCamera) / rc);
  }
  const centre = add(mid, rd, sMid);
  const inscatter = add(integrateSegment(o, centre, toCamera, sMid - sStart, toCamera, cameraTau, lights),
    integrateSegment(o, centre, rd, sEnd - sMid, toCamera, cameraTau, lights));
  const exit = add(mid, rd, sEnd), re = len(exit);
  const tau = opticalDepthToSpace(o, re, dot(exit, toCamera) / re);
  return { inscatter, transmittance: tau.map((t, k) => Math.exp(-Math.min(TAU_CAP, Math.max(0, t - cameraTau[k])))) as Vec3 };
}

/** Convenience for tests: camera position + direction -> what the GPU shows
 * (surface aerial perspective when the ray hits the planet, else the sky). */
export function traceRay(o: AtmosphereOptics, camera: Vec3, dir: Vec3, lights: readonly StarLight[]): SegmentResult & { hitSurface: boolean } {
  const b = dot(camera, dir), c = dot(camera, camera) - 1, disc = b * b - c;
  if (disc >= 0 && -b - Math.sqrt(disc) > 0) {
    const t = -b - Math.sqrt(disc);
    return { ...aerial(o, add(camera, dir, t), scale(dir, -1), t, lights), hitSurface: true };
  }
  return { ...sky(o, camera, dir, 0, lights), hitSurface: false };
}
