import * as THREE from 'three';
import { blackbodyChromaticity } from '../domain/stellarColor.ts';
import { causalTransport, STREAM_HISTORY_SAMPLES } from '../domain/interactionTransport.ts';
import type { CausalTransport } from '../domain/interactionTransport.ts';
import type { AccretorKind, BinaryInteractionAssessment, InteractionVisualPlan, SystemInteractionScreen } from '../domain/binaryInteraction.ts';
import { blackbodyVisibleResponse } from '../domain/stellarRadiometry.ts';
import type { BodyTree } from '../domain/types.ts';
import { GLSL_SMOOTH_NOISE, volumeNoiseTexture } from './volumetric.ts';
import { fnv1a32 } from '../domain/seededRandom.ts';

/**
 * M3 Priority 5 Stage B: OPTIONAL, ILLUSTRATIVE companion-interaction
 * overlay (Roche/L1 stream, focused wind, schematic disk, hotspot). Nothing
 * here is journal-observed: geometry follows the pure screening in
 * domain/binaryInteraction.ts; brightness, width, colour and flow speed are
 * authored display choices. Default OFF.
 *
 * Geometry lives in the normalised co-rotating binary frame (donor centre at
 * the origin, accretor at (1,0,0), orbital angular momentum along +z, unit =
 * separation). Each frame one affine matrix maps it onto the DISPLAYED
 * stars: a uniform scale c about the accretor centre. In REAL distance +
 * REAL size c = 1 (physical geometry, L1 exactly placed). In LOG or EXAG the
 * stream is anchored at the displayed donor surface and the disk kept
 * outside the displayed accretor, so it is schematic, not to scale.
 * Depth-tested, never depth-writing, additive, not pickable; the black-hole
 * lens and shadow are untouched (the disk draws over the lensed sky and is
 * hidden behind the opaque shadow sphere).
 */
export const STELLAR_INTERACTIONS_VERSION = 'stellar-interactions-5';
/** M5 Package C: stream centreline samples after spline resampling. */
export const STREAM_SAMPLES = 200;
/** Noise units per stream length along the flow; the advection phase wraps at
 * exactly one 32-unit noise period, so it never shows a seam. */
const STREAM_NOISE_FREQUENCY = 9;

/** Authored display widths (fraction of separation); not measured stream widths. */
// Item 14 (owner review): a narrow nozzle at L1 that WIDENS downstream (never the reverse).
const STREAM_WIDTH = { start: 0.007, end: 0.024 } as const;
const WIND_WIDTH = { start: 0.11, end: 0.02 } as const;
/** Displayed disk must clear the displayed accretor by this factor. */
const DISK_CLEARANCE = 1.8;
/**
 * M5 Package C: schematic disk clearance per accretor. It must exceed the
 * accretor's own drawn inner edge (`innerFactor` radii) by a margin, or the
 * disk fails the `inner < 0.8 outer` visibility rule: with 1.8 alone the
 * black-hole (1.6 R) and neutron-star (3.0 R) disks were never drawn in
 * clearance-limited (EXAG-size) modes. White dwarfs are effectively unchanged.
 */
export function diskClearance(accretor: Exclude<AccretorKind, 'star'>): number {
  return Math.max(DISK_CLEARANCE, 1.6 * DISK_STYLE[accretor].innerFactor);
}

type DiskStyle = { hot: [number, number, number]; warm: [number, number, number]; intensity: number; innerFactor: number };
/** Distinct, restrained schematic styles: BH, NS and WD disks are not alike;
 * ordinary stars receive no disk. Temperatures are unobserved. */
const DISK_STYLE: Readonly<Record<Exclude<AccretorKind, 'star'>, DiskStyle>> = {
  'black-hole': { hot: [0.86, 0.9, 1.0], warm: [1.0, 0.56, 0.26], intensity: 0.85, innerFactor: 1.6 },
  'neutron-star': { hot: [0.74, 0.84, 1.0], warm: [0.92, 0.72, 0.62], intensity: 0.8, innerFactor: 3.0 },
  'white-dwarf': { hot: [0.95, 0.96, 1.0], warm: [1.0, 0.62, 0.36], intensity: 0.62, innerFactor: 1.15 }
};

/**
 * Item 14: display colour ramp of an accretion disk, T(r) = T_in (r / r_in)^-3/4 across the drawn
 * annulus (outer edge ~ 6 x inner), through the blackbody chromaticity table (item 8). T_in is an
 * illustrative display temperature per accretor kind (no gas temperature is recorded).
 */
export function diskTemperatureRamp(accretor: Exclude<AccretorKind, 'star'>): THREE.Vector3[] {
  const tInner = accretor === 'white-dwarf' ? 30000 : accretor === 'neutron-star' ? 40000 : 45000;
  return Array.from({ length: 8 }, (_, i) => {
    const T = tInner * Math.pow(1 + 5 * i / 7, -0.75);
    const c = blackbodyChromaticity(T);
    return new THREE.Vector3(c[0], c[1], c[2]);
  });
}

export interface InteractionBodyView { position: THREE.Vector3; radius: number; visible: boolean }
export interface InteractionFrame {
  enabled: boolean;
  utcMs: number;
  warp: number;
  /** REAL distance and REAL size: draw physical geometry (c = 1). */
  physicalScale: boolean;
  bodies: (id: number) => InteractionBodyView | null;
}
export interface InteractionOverlayState { key: string; kind: InteractionVisualPlan['kind']; visible: boolean; scale: number; envelope: number; schematic: boolean;
  /** Gap between the DISPLAYED star surfaces / separation (negative = the drawn spheres overlap). */
  room?: number }
export interface InteractionOverlay {
  group: THREE.Group;
  update(frame: InteractionFrame): void;
  state(): InteractionOverlayState[];
  dispose(): void;
}

/**
 * M5 Package C (ORR-081, owner correction): the DISPLAY centreline of a
 * stream, from the donor centre through the L1 region along the physical
 * ballistic path, resampled uniformly by arc length.
 *
 * The physical RK4 path leaves L1 about 20 degrees off the binary axis (the gas is
 * turned by the Coriolis force within ~1 % of the stream length) and is then
 * nearly straight. Drawing the donor-side nozzle along the axis made a visible
 * DOGLEG: a straight outgoing segment, an elbow at L1, then a differently
 * angled straight segment. A small Gaussian only softened the elbow's corner.
 *
 * Display-only correction (bounded, documented; the ballistic physics is
 * untouched): between a point on the axis `STREAM_BLEND.inside` before L1
 * (inside the donor's lobe tip, zero curvature) and the point on the
 * ballistic path `STREAM_BLEND.outside` past L1, the centreline is a quintic
 * Hermite curve matching position, tangent AND curvature at both ends, so
 * the ~20 degree turn is spread over ~0.35 separations with gradually varying
 * curvature. Beyond the join the physical path is followed exactly. The
 * departure from the physical path inside the blend is reported
 * (`blendDeviation`, ~0.01-0.02 separations).
 *
 * A direct-impact stream continues along its final tangent into an
 * ordinary-star accretor. A stream ending at a disk rim continues on a short,
 * display-only prograde curve into the disk (to 80 % of the rim radius) so it
 * can merge into the disk instead of stopping at the rim; `rimAlong` marks the
 * physical impact point on the centreline.
 */
export const STREAM_BLEND = Object.freeze({ inside: 0.15, outside: 0.2 });

type P2 = { x: number; y: number };
export interface StreamCentreline {
  points: { x: number; y: number; z: number }[];
  along: number[];
  /** Arc fraction of the centreline point nearest L1. */
  l1Along: number;
  /** Arc fraction of the physical stream end (disk-rim impact), or null. */
  rimAlong: number | null;
  /** Max distance (separations) between the display blend and the physical path past L1. */
  blendDeviation: number;
  /** Rotation sense of the disk flow at the impact (+1 counter-clockwise in the binary frame). */
  flowSense: 1 | -1;
}

function quinticHermite(p0: P2, v0: P2, a0: P2, p1: P2, v1: P2, a1: P2, t: number): P2 {
  const t2 = t * t, t3 = t2 * t, t4 = t3 * t, t5 = t4 * t;
  const h0 = 1 - 10 * t3 + 15 * t4 - 6 * t5, h1 = t - 6 * t3 + 8 * t4 - 3 * t5, h2 = 0.5 * t2 - 1.5 * t3 + 1.5 * t4 - 0.5 * t5;
  const h3 = 0.5 * t3 - t4 + 0.5 * t5, h4 = -4 * t3 + 7 * t4 - 3 * t5, h5 = 10 * t3 - 15 * t4 + 6 * t5;
  return { x: h0 * p0.x + h1 * v0.x + h2 * a0.x + h3 * a1.x + h4 * v1.x + h5 * p1.x,
    y: h0 * p0.y + h1 * v0.y + h2 * a0.y + h3 * a1.y + h4 * v1.y + h5 * p1.y };
}
function cubicHermite(p0: P2, v0: P2, p1: P2, v1: P2, t: number): P2 {
  const t2 = t * t, t3 = t2 * t;
  const h0 = 2 * t3 - 3 * t2 + 1, h1 = t3 - 2 * t2 + t, h2 = -2 * t3 + 3 * t2, h3 = t3 - t2;
  return { x: h0 * p0.x + h1 * v0.x + h2 * p1.x + h3 * v1.x, y: h0 * p0.y + h1 * v0.y + h2 * p1.y + h3 * v1.y };
}
const headingAt = (pts: readonly P2[], i: number) => {
  const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
  return Math.atan2(b.y - a.y, b.x - a.x);
};
function distanceToPolyline(p: P2, line: readonly P2[]): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
    const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}

export function smoothStreamCentreline(l1FromDonor: number, ballistic: readonly P2[],
  entry: { radius: number } | null, samples = STREAM_SAMPLES, disk: { outer: number } | null = null): StreamCentreline {
  // Ballistic arc length and the join point B.
  const bl = [0];
  for (let i = 1; i < ballistic.length; i++) bl.push(bl[i - 1] + Math.hypot(ballistic[i].x - ballistic[i - 1].x, ballistic[i].y - ballistic[i - 1].y));
  const total = bl[bl.length - 1] || 1;
  const outside = Math.min(STREAM_BLEND.outside, 0.6 * total);
  let jB = bl.findIndex(v => v >= outside);
  if (jB < 2) jB = Math.min(ballistic.length - 3, 2);
  const B = ballistic[jB], hB = headingAt(ballistic, jB);
  // Signed curvature at B from the heading change over neighbouring samples.
  const j0 = Math.max(1, jB - 3), j1 = Math.min(ballistic.length - 2, jB + 3);
  let dh = headingAt(ballistic, j1) - headingAt(ballistic, j0);
  dh = Math.atan2(Math.sin(dh), Math.cos(dh));
  const kB = dh / Math.max(bl[j1] - bl[j0], 1e-9);
  const A = { x: Math.max(0.05 * l1FromDonor, l1FromDonor - STREAM_BLEND.inside), y: 0 };
  const L = Math.hypot(B.x - A.x, B.y - A.y);
  const tB = { x: Math.cos(hB), y: Math.sin(hB) }, nB = { x: -tB.y, y: tB.x };
  const raw: P2[] = [];
  for (let i = 0; i < 12; i++) raw.push({ x: A.x * i / 12, y: 0 });
  for (let i = 0; i <= 96; i++) raw.push(quinticHermite(A, { x: L, y: 0 }, { x: 0, y: 0 }, B, { x: tB.x * L, y: tB.y * L },
    { x: nB.x * kB * L * L, y: nB.y * kB * L * L }, i / 96));
  for (let i = jB + 1; i < ballistic.length; i++) raw.push({ x: ballistic[i].x, y: ballistic[i].y });
  const E = ballistic[ballistic.length - 1], hE = headingAt(ballistic, ballistic.length - 1);
  const tE = { x: Math.cos(hE), y: Math.sin(hE) };
  // Disk flow sense at the impact: sign of (E - accretor) x velocity.
  const flowSense: 1 | -1 = ((E.x - 1) * tE.y - E.y * tE.x) >= 0 ? 1 : -1;
  if (entry && ballistic.length >= 2) {
    for (const k of [0.35, 0.7]) raw.push({ x: E.x + tE.x * entry.radius * k, y: E.y + tE.y * entry.radius * k });
  } else if (disk) {
    // Display-only merge: a short prograde curve from the rim to 80 % of its radius.
    const rE = Math.hypot(E.x - 1, E.y), phiE = Math.atan2(E.y, E.x - 1);
    const phiF = phiE + flowSense * 0.45, rF = 0.8 * rE;
    const F = { x: 1 + rF * Math.cos(phiF), y: rF * Math.sin(phiF) };
    const tF = { x: -Math.sin(phiF) * flowSense, y: Math.cos(phiF) * flowSense };
    const chord = Math.hypot(F.x - E.x, F.y - E.y);
    for (let i = 1; i <= 24; i++) raw.push(cubicHermite(E, { x: tE.x * chord, y: tE.y * chord }, F, { x: tF.x * chord, y: tF.y * chord }, i / 24));
  }
  // Dense resampling, a light Gaussian (sampling noise only), uniform resampling.
  const cumulative = [0];
  for (let i = 1; i < raw.length; i++) cumulative.push(cumulative[i - 1] + Math.hypot(raw[i].x - raw[i - 1].x, raw[i].y - raw[i - 1].y));
  const rawTotal = cumulative[cumulative.length - 1] || 1;
  const dense = 1600, step = rawTotal / (dense - 1);
  const resample = (values: readonly number[], positions: readonly number[], count: number, span: number) => {
    const out: number[] = [];
    let j = 0;
    for (let i = 0; i < count; i++) {
      const target = span * i / (count - 1);
      while (j < positions.length - 2 && positions[j + 1] < target) j++;
      const w = Math.min(1, Math.max(0, (target - positions[j]) / ((positions[j + 1] - positions[j]) || 1)));
      out.push(values[j] + (values[j + 1] - values[j]) * w);
    }
    return out;
  };
  let xs = resample(raw.map(p => p.x), cumulative, dense, rawTotal), ys = resample(raw.map(p => p.y), cumulative, dense, rawTotal);
  const sigma = Math.max(1, 0.008 / step), radius = Math.ceil(3 * sigma);
  const kernel = Array.from({ length: 2 * radius + 1 }, (_, k) => Math.exp(-0.5 * ((k - radius) / sigma) ** 2));
  const norm = kernel.reduce((a, b) => a + b, 0);
  const smooth = (v: number[]) => v.map((_, i) => {
    let acc = 0;
    for (let k = -radius; k <= radius; k++) {
      const m = i + k;
      acc += kernel[k + radius] * (m < 0 ? 2 * v[0] - v[-m] : m >= v.length ? 2 * v[v.length - 1] - v[2 * (v.length - 1) - m] : v[m]);
    }
    return acc / norm;
  });
  xs = smooth(xs); ys = smooth(ys);
  const sc = [0];
  for (let i = 1; i < dense; i++) sc.push(sc[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]));
  const px = resample(xs, sc, samples, sc[dense - 1] || 1), py = resample(ys, sc, samples, sc[dense - 1] || 1);
  const points = px.map((x, i) => ({ x, y: py[i], z: 0 }));
  const along = points.map((_, i) => i / (samples - 1));
  const nearest = (q: P2) => { let best = 0, d = Infinity; points.forEach((p, i) => { const e = Math.hypot(p.x - q.x, p.y - q.y); if (e < d) { d = e; best = i; } }); return best; };
  // Deviation of the display blend from the physical path between L1 and B.
  let blendDeviation = 0;
  for (let i = 0; i <= jB; i++) blendDeviation = Math.max(blendDeviation, distanceToPolyline(ballistic[i], points));
  return { points, along, l1Along: along[nearest({ x: l1FromDonor, y: 0 })], rimAlong: disk ? along[nearest(E)] : null, blendDeviation, flowSense };
}

/** Normalised cumulative arc length (0..1) along a polyline. */
export function arcLengths(points: readonly { x: number; y: number }[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++) out.push(out[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  const total = out[out.length - 1] || 1;
  return out.map(v => v / total);
}

/** Display chromaticity of a recorded temperature (peak channel 1). */
export function gasTint(temperatureK: number | null): [number, number, number] {
  if (temperatureK === null || !(temperatureK > 0)) return [0.95, 0.78, 0.64]; // neutral illustrative tint
  const rgb = blackbodyVisibleResponse(Math.min(Math.max(temperatureK, 1500), 60000)).linearRgbPerWatt;
  const peak = Math.max(rgb[0], rgb[1], rgb[2]) || 1;
  // Desaturate toward white: emission-line gas is not a blackbody.
  return [0, 1, 2].map(i => 0.45 + 0.55 * rgb[i] / peak) as [number, number, number];
}

/**
 * M5 Package C (ORR-082): disk annulus with LOG-spaced radii from 1e-7 of the
 * outer radius. The former RingGeometry left a hole of 0.1 % of the disk
 * radius, which in REAL size is far larger than a compact accretor's drawn
 * inner edge (`uInner`, a few accretor radii): the innermost, hottest disk
 * was never rasterised, so a REAL-size close-up of the accretor showed no
 * disk at all. The shader's `uInner` still defines the visible inner edge.
 */
export function diskAnnulusGeometry(outer: number, radial = 64, angular = 192): THREE.BufferGeometry {
  const inner = outer * 1e-7, positions: number[] = [], index: number[] = [];
  for (let i = 0; i <= radial; i++) {
    const r = inner * Math.pow(outer / inner, i / radial);
    for (let j = 0; j <= angular; j++) { const a = j / angular * Math.PI * 2; positions.push(r * Math.cos(a), r * Math.sin(a), 0); }
  }
  for (let i = 0; i < radial; i++) for (let j = 0; j < angular; j++) {
    const a = i * (angular + 1) + j, b = a + angular + 1;
    index.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

/** Deterministic per-pair noise offset from the exact pair key (no Math.random). */
function seedFor(key: string): number {
  return (fnv1a32(key) % 1000) / 37;
}

/** Tube around a centreline in the binary plane (z = 0). Attributes:
 * `along` (0..1 arc length) and `around` (radians). */
export function streamTubeGeometry(points: readonly { x: number; y: number; z: number }[], along: readonly number[],
  width: (s: number) => number, radial = 18, flatten: (s: number) => number = () => 1): THREE.BufferGeometry {
  const n = points.length, positions: number[] = [], normals: number[] = [], alongs: number[] = [], arounds: number[] = [], index: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = points[i], a = points[Math.max(0, i - 1)], b = points[Math.min(n - 1, i + 1)];
    let tx = b.x - a.x, ty = b.y - a.y;
    const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
    // In-plane normal (z x t) and the binary-frame z axis.
    const nx = -ty, ny = tx, w = width(along[i]), fz = flatten(along[i]);
    for (let j = 0; j <= radial; j++) {
      const theta = j / radial * 2 * Math.PI, c = Math.cos(theta), s = Math.sin(theta);
      const ox = nx * c, oy = ny * c, oz = s;
      // Flattened sections lie into the binary (disk) plane; the normal of an
      // ellipse x^2 + (z/f)^2 = 1 keeps the soft volumetric shading consistent.
      positions.push(p.x + w * ox, p.y + w * oy, p.z + w * oz * fz);
      const nl = Math.hypot(c, s / fz) || 1;
      normals.push(nx * c / nl, ny * c / nl, s / fz / nl); alongs.push(along[i]); arounds.push(theta);
    }
  }
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < radial; j++) {
    const r0 = i * (radial + 1) + j, r1 = (i + 1) * (radial + 1) + j;
    index.push(r0, r1, r0 + 1, r0 + 1, r1, r1 + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('along', new THREE.Float32BufferAttribute(alongs, 1));
  geometry.setAttribute('around', new THREE.Float32BufferAttribute(arounds, 1));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

const streamVertex = `
  attribute float along; attribute float around;
  varying float vAlong; varying float vAround; varying vec3 vNormal; varying vec3 vView;
  void main() {
    vAlong = along; vAround = around;
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal); vView = -view.xyz;
    gl_Position = projectionMatrix * view;
  }`;
const streamFragment = `
  uniform vec3 uStart, uEnd; uniform float uIntensity, uFlow, uDetail, uFilament, uFadeEnd, uCut, uSeed;
  // Issue #105 causal transport: launch weight at the retarded time of each stream coordinate.
  uniform float uLaunch[${STREAM_HISTORY_SAMPLES}];
  float launchAt(float s) {
    float f = clamp(s, 0.0, 1.0) * ${(STREAM_HISTORY_SAMPLES - 1).toFixed(1)};
    int i = int(min(floor(f), ${(STREAM_HISTORY_SAMPLES - 2).toFixed(1)}));
    float a = 0.0, b = 0.0;
    for (int k = 0; k < ${STREAM_HISTORY_SAMPLES}; k++) { if (k == i) a = uLaunch[k]; if (k == i + 1) b = uLaunch[k]; }
    return mix(a, b, f - float(i));
  }
  varying float vAlong; varying float vAround; varying vec3 vNormal; varying vec3 vView;
  ${GLSL_SMOOTH_NOISE}
  void main() {
    // Schematic modes: L1 already sits on the displayed photosphere, so the
    // photosphere-to-L1 nozzle (physical scale only) is not drawn.
    if (vAlong < uCut) discard;
    // Soft volumetric cross-section: a smooth Gaussian-like falloff from the
    // axis to the limb, so the tube never shows a hard edge or facets.
    float rim = abs(dot(normalize(vNormal), normalize(vView)));
    float core = rim * rim * (3.0 - 2.0 * rim);
    float ends = smoothstep(uCut, uCut + 0.06, vAlong) * (1.0 - smoothstep(uFadeEnd, 1.0, vAlong));
    // Density variations advected from L1 toward the accretor at the ballistic
    // flight time (uFlow wraps at one noise period: seamless).
    float s = vAlong * ${STREAM_NOISE_FREQUENCY.toFixed(1)} - uFlow;
    vec2 ring = vec2(cos(vAround), sin(vAround));
    float clumps = volNoiseS(vec3(s, ring * 0.7 + uSeed));
    float strands = volNoiseS(vec3(ring * 2.2 + uSeed * 1.7, s + 11.0));
    float density = (0.62 + 0.55 * smoothstep(0.28, 0.8, clumps)) * mix(1.0, 0.55 + 0.75 * smoothstep(0.3, 0.85, strands), uFilament);
    float structure = mix(0.85, density, uDetail);
    // Gas heats and brightens as it falls deeper into the accretor's potential (item 14).
    vec3 color = mix(uStart, uEnd, smoothstep(0.25, 1.0, vAlong)) * (0.7 + 0.6 * smoothstep(0.0, 1.0, vAlong));
    float a = clamp(core * ends * structure * uIntensity * launchAt((vAlong - uCut) / max(1.0 - uCut, 1e-3)), 0.0, 0.85);
    // Absorb-then-emit (premultiplied): translucent clumpy gas, no saturated core, no colour fringing.
    gl_FragColor = vec4(min(color, vec3(1.0)) * a, a * 0.55);
  }`;
const diskVertex = `
  varying vec2 vLocal; varying float vFacing; varying vec3 vToCamera;
  void main() {
    vLocal = position.xy;
    // Item 4/14: direction to the camera in the disk's own frame (relativistic beaming).
    vToCamera = normalize((inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz - position);
    vec4 view = modelViewMatrix * vec4(position, 1.0);
    vFacing = abs(dot(normalize(normalMatrix * vec3(0.0, 0.0, 1.0)), normalize(-view.xyz)));
    gl_Position = projectionMatrix * view;
  }`;
const diskFragment = `
  uniform vec3 uHot, uWarm; uniform float uInner, uOuter, uMu, uPhaseA, uPhaseB, uBlend, uDetail, uIntensity, uHotAngle, uHotspot, uSeed, uFlowSense;
  // Item 14: emissive T ~ r^-3/4 profile through the item 8 blackbody table (8 samples, inner -> outer).
  uniform vec3 uRamp[8];
  // Black-hole disks (uDoppler > 0): illustrative relativistic beaming and gravitational dimming.
  uniform float uDoppler;
  varying vec3 vToCamera;
  vec3 rampAt(float x) {
    float f = clamp(x, 0.0, 1.0) * 7.0; int i = int(min(floor(f), 6.0));
    vec3 a = uRamp[0], b = uRamp[1];
    for (int k = 0; k < 7; k++) if (k == i) { a = uRamp[k]; b = uRamp[k + 1]; }
    return mix(a, b, f - float(i));
  }
  varying vec2 vLocal; varying float vFacing;
  ${GLSL_SMOOTH_NOISE}
  float streaks(float r, float theta, float phase) {
    // Differential (Keplerian) rotation relative to the rotating frame: the
    // pattern is sheared into trailing arcs. Sampled on (cos, sin) of the
    // sheared angle, so there is no seam at the atan branch cut, and on log r,
    // so features keep a similar look at every radius (no repeating rings).
    float omega = sqrt(uMu) * pow(r, -1.5) - 1.0;
    float th = theta - omega * phase, lr = log(r);
    vec3 q = vec3(cos(th) * 1.6, sin(th) * 1.6, lr * 6.0 + uSeed);
    float n = volNoiseS(q) * 0.65 + volNoiseS(q * vec3(2.0, 2.0, 2.3) + 7.1) * 0.35;
    return 0.72 + 0.45 * smoothstep(0.25, 0.8, n);
  }
  void main() {
    float r = length(vLocal);
    if (r < uInner || r > uOuter) discard;
    float theta = atan(vLocal.y, vLocal.x);
    float inner = smoothstep(uInner, uInner * 1.25 + 1e-4, r);
    float outer = 1.0 - smoothstep(uOuter * 0.55, uOuter, r);
    // Schematic r^-3/4 temperature-like ramp (gas temperatures are unobserved),
    // normalised over the drawn annulus so EXAG inner gaps keep a hot rim.
    float x = clamp((r - uInner) / max(uOuter - uInner, 1e-6), 0.0, 1.0);
    float heat = pow(1.0 - x, 1.6);
    vec3 color = rampAt(x);
    // Two crossfaded phase windows keep the shear bounded at any UTC.
    float pattern = mix(streaks(r, theta, uPhaseA), streaks(r, theta, uPhaseB), uBlend);
    // Item 14: two dominant tidal spiral arms, stationary in the binary frame.
    float tidal = 0.78 + 0.22 * smoothstep(-0.4, 1.0, cos(2.0 * theta + 6.0 * log(r)));
    // Band-limited: fine streaks fade by their own pixel footprint (no moire at any zoom).
    float footprint = fwidth(log(r) * 6.0) + fwidth(theta) * 1.6;
    float aa = 1.0 - smoothstep(0.35, 0.9, footprint);
    float detail = mix(0.75, mix(1.0, pattern, aa) * tidal, uDetail);
    // Impact region (M5 Package C correction): where the stream meets the rim,
    // smeared DOWNSTREAM along the disk flow and kept inside the disk (it
    // fades to zero before the rim instead of being cut by the edge).
    float dTheta = atan(sin(theta - uHotAngle), cos(theta - uHotAngle)) * uFlowSense;
    float spread = dTheta >= 0.0 ? dTheta / 0.55 : dTheta / 0.2;
    float radial = (r - uOuter * 0.82) / (0.1 * uOuter);
    float spot = uHotspot * 0.8 * exp(-radial * radial - spread * spread) * (1.0 - smoothstep(uOuter * 0.86, uOuter * 0.98, r));
    // A thin disk seen edge-on has a longer line of sight: mildly brighter.
    float column = mix(1.0, 1.5, 1.0 - smoothstep(0.1, 0.7, vFacing));
    float alpha = (inner * outer * (0.12 + 0.88 * heat) * detail * column + spot) * uIntensity;
    if (uDoppler > 0.0) {
      // Keplerian orbital speed (illustrative fraction of c, ~0.5 c at the drawn inner edge) along the
      // flow direction; Doppler factor delta = 1 / (gamma (1 - beta cos)); intensity ~ delta^3.
      float beta = clamp(0.5 * sqrt(uInner / r), 0.0, 0.7) * uDoppler;
      vec2 flowDir = normalize(vec2(-vLocal.y, vLocal.x)) * uFlowSense;
      float cosv = dot(vec3(flowDir, 0.0), normalize(vToCamera));
      float delta = sqrt(1.0 - beta * beta) / max(1.0 - beta * cosv, 0.05);
      float boost = clamp(delta * delta * delta, 0.15, 3.0);
      // Gravitational redshift dims the innermost gas (display only).
      boost *= 1.0 - 0.45 * clamp(uInner / r, 0.0, 1.0) * uDoppler;
      color = mix(color, color * vec3(0.8, 0.9, 1.25), clamp(delta - 1.0, 0.0, 1.0));
      color = mix(color, color * vec3(1.2, 0.85, 0.65), clamp(1.0 - delta, 0.0, 1.0));
      alpha *= boost;
    }
    gl_FragColor = vec4(color + spot * vec3(0.2, 0.15, 0.1), clamp(alpha, 0.0, 1.0));
  }`;

let glowTexture: THREE.DataTexture | null = null;
let glowUsers = 0;
function acquireGlow(): THREE.DataTexture {
  if (!glowTexture) {
    // Procedural radial falloff (no DOM canvas, works in tests).
    const size = 64, data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
      const a = Math.max(0, 1 - r) ** 2.2, i = (y * size + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = 255; data[i + 3] = Math.round(255 * a);
    }
    glowTexture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    glowTexture.needsUpdate = true;
  }
  glowUsers++;
  return glowTexture;
}
function releaseGlow() {
  if (--glowUsers <= 0 && glowTexture) { glowTexture.dispose(); glowTexture = null; glowUsers = 0; }
}

interface PairObjects {
  assessment: BinaryInteractionAssessment;
  plan: InteractionVisualPlan;
  frame: THREE.Group;
  stream: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  disk: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null;
  hotspot: THREE.Sprite | null;
  /** Hotspot on an ordinary-star surface lives in display space. */
  surfaceHotspot: boolean;
  baseStream: number;
  /** Reused causal-transport state. */
  transport: CausalTransport;
  baseDisk: number;
  /** Arc-length fraction of L1 (end of the nozzle). */
  nozzleAlong: number;
  /** Display centreline (normalised frame) for the per-frame photosphere cut. */
  centreline: readonly { x: number; y: number }[];
  alongs: readonly number[];
  endWidth: number;
  state: InteractionOverlayState;
}

/** Returns null when the system has nothing to illustrate (no GPU objects). */
export function createInteractionOverlay(screen: SystemInteractionScreen, tree: BodyTree): InteractionOverlay | null {
  if (!screen.illustrated.length) return null;
  const group = new THREE.Group();
  group.name = 'stellar-interactions';
  group.visible = false;
  const pairs: PairObjects[] = [];
  const glow = acquireGlow();
  for (const assessment of screen.illustrated) {
    const plan = assessment.visual!;
    const frame = new THREE.Group();
    frame.matrixAutoUpdate = false;
    const wind = plan.kind === 'focused-wind';
    // The donor sphere has the VOLUME-EQUIVALENT radius; a lobe-filling star
    // is tidally drawn out to L1. A tapered nozzle along the axis stands in
    // for that teardrop tip (and the wind's L1-facing base). It runs from the
    // donor centre and is clipped each frame at the DISPLAYED photosphere
    // (uCut), so the stream always meets the drawn star in every mode.
    const surface = plan.hotspot === 'stellar-surface';
    // M5 Package C: one smooth centreline (nozzle + ballistic path + entry),
    // continuing into an ordinary-star accretor along its final tangent so
    // EXAG/LOG spheres hide the join (depth test) without a kink.
    const rimMerge = plan.hotspot === 'disk-edge' && plan.disk !== null && plan.accretor !== 'star';
    const centre = smoothStreamCentreline(plan.l1FromDonor, plan.stream.points,
      surface && plan.accretorRadiusFraction !== null ? { radius: plan.accretorRadiusFraction } : null, STREAM_SAMPLES,
      rimMerge ? { outer: plan.disk!.outerFraction } : null);
    const { points, along } = centre;
    const widths = wind ? WIND_WIDTH : STREAM_WIDTH;
    const smooth01 = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    // Merge into the disk (from just before the rim to the end of the display
    // continuation): the stream widens gently, flattens into the disk plane and
    // fades, so it joins the disk instead of stopping at a seam.
    const rim = centre.rimAlong ?? 1;
    const width = (s: number) => {
      const taper = widths.start + (widths.end - widths.start) * smooth01(0, 1, s);
      return rimMerge ? taper * (1 + 1.4 * smooth01(rim - 0.04, 1, s)) : taper;
    };
    const flatten = (s: number) => rimMerge ? 1 - 0.7 * smooth01(rim - 0.06, 1, s) : 1;
    const streamGeometry = streamTubeGeometry(points, along, width, 18, flatten);
    const startTint = gasTint(plan.donorTemperatureK);
    // Toward the disk the gas takes the disk rim's colour (no colour seam).
    const endTint: [number, number, number] = plan.accretor === 'star' ? startTint.map(v => Math.min(1, v * 1.05 + 0.08)) as [number, number, number]
      : [0, 1, 2].map(i => 0.45 * [0.92, 0.94, 1.0][i] + 0.55 * DISK_STYLE[plan.accretor as Exclude<AccretorKind, 'star'>].warm[i]) as [number, number, number];
    const baseStream = wind ? 0.16 : 0.62;
    const streamMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uStart: { value: new THREE.Vector3(...startTint) }, uEnd: { value: new THREE.Vector3(...endTint) },
        uIntensity: { value: baseStream }, uFlow: { value: 0 }, uDetail: { value: 1 }, uLaunch: { value: new Float32Array(STREAM_HISTORY_SAMPLES).fill(1) },
        uFilament: { value: wind ? 1 : 0.35 }, uFadeEnd: { value: plan.hotspot === 'none' ? 0.7 : rimMerge ? Math.max(0.5, rim - 0.05) : 0.94 }, uCut: { value: 0 },
        uSeed: { value: seedFor(assessment.key) }, volNoiseTex: { value: volumeNoiseTexture() }
      },
      vertexShader: streamVertex, fragmentShader: streamFragment, transparent: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      depthTest: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false
    });
    streamMaterial.customProgramCacheKey = () => STELLAR_INTERACTIONS_VERSION + ':stream';
    const stream = new THREE.Mesh(streamGeometry, streamMaterial);
    stream.renderOrder = 4;
    frame.add(stream);
    let disk: PairObjects['disk'] = null, baseDisk = 0;
    if (plan.disk && plan.accretor !== 'star') {
      const style = DISK_STYLE[plan.accretor];
      baseDisk = style.intensity * (plan.disk.strength === 'faint' ? 0.35 : 1);
      // Centred on its own origin and placed at the accretor by the object
      // matrix (double precision): float32 vertices near x = 1 would collapse.
      const geometry = diskAnnulusGeometry(plan.disk.outerFraction);
      const end = plan.stream.points[plan.stream.points.length - 1];
      const material = new THREE.ShaderMaterial({
        uniforms: {
          uHot: { value: new THREE.Vector3(...style.hot) }, uWarm: { value: new THREE.Vector3(...style.warm) },
          uInner: { value: plan.disk.innerFraction }, uOuter: { value: plan.disk.outerFraction }, uMu: { value: plan.accretorMassFraction },
          uPhaseA: { value: 0 }, uPhaseB: { value: 0 }, uBlend: { value: 0 }, uDetail: { value: 1 }, uIntensity: { value: baseDisk },
          uHotAngle: { value: Math.atan2(end.y, end.x - 1) }, uHotspot: { value: plan.hotspot === 'disk-edge' ? (plan.accretor === 'white-dwarf' ? 0.9 : 0.55) : 0 },
          uSeed: { value: seedFor(assessment.key) + 3.3 }, volNoiseTex: { value: volumeNoiseTexture() }, uFlowSense: { value: centre.flowSense },
          uRamp: { value: diskTemperatureRamp(plan.accretor) }, uDoppler: { value: plan.accretor === 'black-hole' ? 1 : 0 }
        },
        vertexShader: diskVertex, fragmentShader: diskFragment, transparent: true,
        blending: THREE.AdditiveBlending, depthTest: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false
      });
      material.customProgramCacheKey = () => STELLAR_INTERACTIONS_VERSION + ':disk';
      disk = new THREE.Mesh(geometry, material);
      disk.renderOrder = 3;
      disk.position.set(1, 0, 0);
      disk.userData.innerFactor = style.innerFactor;
      frame.add(disk);
    }
    let hotspot: THREE.Sprite | null = null;
    if (plan.hotspot !== 'none') {
      hotspot = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glow, color: new THREE.Color(...(plan.accretor === 'star' ? endTint : [1.0, 0.93, 0.82] as const)),
        transparent: true, blending: THREE.AdditiveBlending, depthTest: true, depthWrite: false, toneMapped: false,
        // Restrained at a disk rim (the disk shader carries the impact region).
        opacity: plan.hotspot === 'disk-edge' ? 0.45 : 0.85
      }));
      hotspot.renderOrder = 5;
      if (plan.hotspot === 'disk-edge') {
        const end = plan.stream.points[plan.stream.points.length - 1];
        hotspot.position.set(end.x, end.y, 0);
        hotspot.scale.setScalar(widths.end * 5);
        frame.add(hotspot);
      } else group.add(hotspot);
    }
    group.add(frame);
    pairs.push({ assessment, plan, frame, stream, disk, hotspot, surfaceHotspot: plan.hotspot === 'stellar-surface', baseStream, baseDisk,
      transport: { stream: new Float32Array(STREAM_HISTORY_SAMPLES).fill(1), disk: 1, impact: 1 }, nozzleAlong: centre.l1Along,
      centreline: points, alongs: along,
      endWidth: widths.end, state: { key: assessment.key, kind: plan.kind, visible: false, scale: 0, envelope: 1, schematic: true } });
  }

  const donor = new THREE.Vector3(), accretor = new THREE.Vector3(), xAxis = new THREE.Vector3(), yAxis = new THREE.Vector3(), zAxis = new THREE.Vector3();
  const basis = new THREE.Matrix4(), rotation = new THREE.Matrix4(), scaleMatrix = new THREE.Matrix4(), shift = new THREE.Matrix4().makeTranslation(-1, 0, 0), endPoint = new THREE.Vector3();
  const TAU = 2 * Math.PI;
  return {
    group,
    update(frame) {
      group.visible = frame.enabled;
      if (!frame.enabled) { for (const p of pairs) p.state.visible = false; return; }
      for (const p of pairs) {
        const { plan } = p;
        const d = frame.bodies(plan.donorId), a = frame.bodies(plan.accretorId);
        const normal = p.assessment.orbit.normal;
        const hide = () => { p.frame.visible = false; if (p.hotspot) p.hotspot.visible = false; p.state.visible = false; };
        if (!d?.visible || !a?.visible || !normal) { hide(); continue; }
        donor.copy(d.position); accretor.copy(a.position);
        xAxis.subVectors(accretor, donor);
        const separation = xAxis.length();
        if (!(separation > 1e-12) || !Number.isFinite(separation)) { hide(); continue; }
        xAxis.divideScalar(separation);
        zAxis.set(normal.x, normal.y, normal.z).addScaledVector(xAxis, -(normal.x * xAxis.x + normal.y * xAxis.y + normal.z * xAxis.z));
        if (zAxis.lengthSq() < 1e-10) { hide(); continue; }
        zAxis.normalize();
        yAxis.crossVectors(zAxis, xAxis);
        // Uniform scale about the accretor (see module comment). A displayed
        // donor larger than its physical fraction pulls L1 onto its surface
        // (c < 1); a smaller one never magnifies the stream (c = 1, the
        // nozzle bridges the gap). Only disk clearance may enlarge (c > 1).
        const back = 1 - plan.l1FromDonor;
        const surface = Math.min(0.9, Math.max(0, d.radius / separation));
        let c = 1;
        if (!frame.physicalScale) {
          c = Math.min(1, (1 - surface) / back);
          if (plan.disk && plan.accretor !== 'star') c = Math.max(c, diskClearance(plan.accretor) * a.radius / (plan.disk.outerFraction * separation));
          c = Math.min(c, 0.98 / back);
        }
        // Normalised x of the displayed photosphere -> nozzle clip.
        // Displayed photosphere in the normalised frame: centre (1 - 1/c, 0),
        // radius surface / c. Cut where the (curved) centreline leaves it.
        const centreX = 1 - 1 / c, sphere = surface / c;
        let cut = 0;
        for (let i = 1; i < p.centreline.length; i++) {
          const q = p.centreline[i];
          const d = Math.hypot(q.x - centreX, q.y);
          if (d >= sphere) {
            const prev = p.centreline[i - 1], d0 = Math.hypot(prev.x - centreX, prev.y);
            const w = Math.min(1, Math.max(0, (sphere - d0) / ((d - d0) || 1)));
            cut = p.alongs[i - 1] + (p.alongs[i] - p.alongs[i - 1]) * w;
            break;
          }
        }
        cut = Math.min(cut, p.nozzleAlong + 0.05);
        const unit = c * separation;
        basis.makeBasis(xAxis, yAxis, zAxis).setPosition(accretor);
        scaleMatrix.makeScale(unit, unit, unit);
        p.frame.matrix.copy(basis).multiply(scaleMatrix).multiply(shift);
        p.frame.matrixWorldNeedsUpdate = true;
        p.frame.visible = true;
        // Deterministic UTC phase: orbits elapsed since the journal epoch.
        const orbits = (frame.utcMs - plan.epochMs) / (plan.periodSec * 1000);
        const flow = orbits / Math.max(plan.stream.flightOrbits, 1e-3);
        // Wrap at one 32-unit noise period (seamless; exact for any UTC).
        const flowU = ((STREAM_NOISE_FREQUENCY * flow) % 32 + 32) % 32;
        // Fade fine structure that would strobe at high time warp.
        const cyclesPerSecond = STREAM_NOISE_FREQUENCY * Math.abs(frame.warp) / (plan.periodSec * Math.max(plan.stream.flightOrbits, 1e-3));
        const detail = 1 - Math.min(1, Math.max(0, (cyclesPerSecond - 2) / 4));
        // Causal launch -> travel -> arrival (retarded time; material persists after
        // detachment and drains). The scalar envelope is kept only as a compatibility fallback.
        const transport = causalTransport(tree, p.assessment, plan, frame.utcMs, p.transport);
        let envelope = 0;
        for (let i = 0; i < STREAM_HISTORY_SAMPLES; i++) envelope = Math.max(envelope, transport.stream[i]);
        const su = p.stream.material.uniforms;
        su.uFlow.value = flowU; su.uDetail.value = detail; su.uIntensity.value = p.baseStream;
        (su.uLaunch.value as Float32Array).set(transport.stream);
        su.uCut.value = cut;
        p.stream.visible = envelope > 0.004;
        if (p.disk) {
          const du = p.disk.material.uniforms;
          du.uInner.value = Math.max(plan.disk!.innerFraction, (p.disk.userData.innerFactor as number) * a.radius / unit);
          // Keplerian shear grows without bound; two crossfaded time windows
          // (flow-map technique) limit it to ~1.5 turns at the inner edge so
          // the pattern never winds into fine rings, at any UTC.
          const omegaInner = Math.abs(Math.sqrt(plan.accretorMassFraction) * Math.max(du.uInner.value, 1e-4) ** -1.5 - 1);
          const window = Math.min(TAU, Math.max(0.02, 3 * Math.PI / omegaInner));
          const total = orbits * TAU;
          const phaseA = ((total % window) + window) % window;
          du.uPhaseA.value = phaseA; du.uPhaseB.value = (phaseA + window / 2) % window;
          du.uBlend.value = Math.abs(2 * phaseA / window - 1);
          du.uDetail.value = detail;
          du.uIntensity.value = p.baseDisk * (plan.episodic ? 0.35 + 0.65 * transport.disk : 1);
          p.disk.visible = du.uInner.value < plan.disk!.outerFraction * 0.8;
        }
        if (p.hotspot) {
          p.hotspot.visible = p.stream.visible;
          (p.hotspot.material as THREE.SpriteMaterial).opacity = transport.impact;
          if (p.surfaceHotspot) {
            const end = plan.stream.points[plan.stream.points.length - 1];
            endPoint.set(end.x - 1, end.y, 0);
            if (endPoint.lengthSq() < 1e-16) endPoint.set(-1, 0, 0);
            endPoint.normalize().applyMatrix4(rotation.makeBasis(xAxis, yAxis, zAxis));
            p.hotspot.position.copy(accretor).addScaledVector(endPoint, a.radius > 0 ? a.radius : (plan.accretorRadiusFraction ?? 0) * unit);
            p.hotspot.scale.setScalar(Math.max(p.endWidth * 10 * unit, a.radius * 0.5));
          }
        }
        p.state = { key: p.assessment.key, kind: plan.kind, visible: p.stream.visible, scale: c, envelope, schematic: !frame.physicalScale,
          room: (separation - d.radius - a.radius) / separation };
      }
    },
    state: () => pairs.map(p => ({ ...p.state })),
    dispose() {
      for (const p of pairs) {
        p.stream.geometry.dispose(); p.stream.material.dispose();
        p.disk?.geometry.dispose(); p.disk?.material.dispose();
        (p.hotspot?.material as THREE.SpriteMaterial | undefined)?.dispose();
      }
      group.clear();
      releaseGlow();
    }
  };
}
