import { activityDraw, cycleFactor } from './stellarActivityProfile.ts';
import type { StellarActivityProfile } from './stellarActivityProfile.ts';
import { ACTIVITY_EPOCH_MS, TAU, positiveMod, windowIndex, windowStart } from './stellarActivityTime.ts';

/**
 * Deterministic bounded event windows for illustrative magnetic
 * activity — active regions (spots, faculae, filament anchors), flares (incl. complex and
 * conditional exceptional superflares), prominence eruptions that either fall back
 * (confined / failed) or escape as bounded CMEs.
 *
 * Every spec is a pure function of (identity, recipe version, window index, slot). Event IDs
 * are stable strings; occurrence, location and lifecycle never depend on camera, selection,
 * visit, frame rate, quality, appearance mode, effect visibility or time direction. A fixed
 * lookback of whole windows covers every region and event still alive at `t`, so seeking,
 * reversing and window boundaries reconstruct exactly with no duplicates and no history.
 *
 * Rates, lifetimes and sizes are ILLUSTRATIVE class priors scaled by the individual profile;
 * nothing is an observed event, measured flare energy, CME mass or space-weather forecast,
 * and no event changes physical luminosity, irradiance or habitability.
 */
export const ACTIVITY_SCHEDULE_VERSION = 'activity-schedule-1';
const DAY = 86400000, MINUTE = 60000, HOUR = 3600000;
export const ACTIVITY_WINDOW_MS = 5 * DAY;
/** Region slots per window (upper bound) and simultaneous regions the GPU packet carries. */
export const REGION_SLOTS = 6;
export const MAX_ACTIVE_REGIONS = 8;
const FLARE_SLOTS = 3;
/** Longest tail of any event after its region ends (CME expansion), used for the lookback. */
const MAX_EVENT_TAIL_MS = 14 * HOUR;

export interface FlareSpec {
  id: string; start: number; duration: number; amplitude: number;
  /** Second sub-peak (complex event), as a fraction of the duration and relative amplitude. */
  secondOffset: number; secondAmplitude: number;
  exceptional: boolean;
}
export interface EruptionSpec {
  id: string; start: number;
  /** Rise phase (ms) before the filament either escapes or falls back. */
  rise: number;
  escapes: boolean;
  /** Total visible duration after the rise (expansion for CMEs, drainage for confined). */
  tail: number;
  /** Maximum height (stellar radii above the surface) of the front. */
  reach: number;
}
export interface RegionSpec {
  id: string; window: number; slot: number;
  start: number; duration: number;
  latitude: number; longitude: number; width: number; strength: number;
  /** Bipole tilt about the region centre (Joy's-law-like, with scatter) and leading/following asymmetry. */
  tilt: number; asymmetry: number; separation: number;
  flares: readonly FlareSpec[];
  eruption: EruptionSpec | null;
}

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smooth = (x: number) => { x = clamp(x); return x * x * (3 - 2 * x); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Bounded lookback (whole windows) for a profile. */
export function scheduleLookback(profile: StellarActivityProfile): number {
  const maxLife = profile.magnetic.regionLife[1] * DAY;
  return Math.ceil((ACTIVITY_WINDOW_MS + maxLife + MAX_EVENT_TAIL_MS) / ACTIVITY_WINDOW_MS);
}

/** Truncated power-law amplitude in [lo, hi] with index `index` (> 1): minor events common, major rare. */
export function powerLawAmplitude(u: number, index: number, lo = 0.15, hi = 1): number {
  const k = index - 1, a = lo ** -k, b = hi ** -k;
  return (a - u * (a - b)) ** (-1 / k);
}

/** Region specs emerging in one window (pure, cacheable per window). */
export function regionSpecs(profile: StellarActivityProfile, window: number): RegionSpec[] {
  const m = profile.magnetic;
  if (profile.identity === null || m.activity <= 0 || m.emergenceRate <= 0) return [];
  const out: RegionSpec[] = [];
  const t0 = windowStart(window, ACTIVITY_WINDOW_MS);
  const level = clamp(m.activity * cycleFactor(m.cycle, t0, ACTIVITY_EPOCH_MS), 0, 1.5);
  const expected = m.emergenceRate * level * ACTIVITY_WINDOW_MS / DAY;
  const p = clamp(expected / REGION_SLOTS, 0, 0.95);
  for (let slot = 0; slot < REGION_SLOTS; slot++) {
    const id = `${profile.identity}|${ACTIVITY_SCHEDULE_VERSION}|region|${window}|${slot}`;
    const d = (key: string) => activityDraw(id, 'region', key);
    if (d('exists') >= p) continue;
    const start = t0 + Math.floor(d('start') * ACTIVITY_WINDOW_MS);
    const life = mix(m.regionLife[0], m.regionLife[1], d('lifetime') ** 2.5);
    const duration = Math.round(life * DAY);
    const hemisphere = d('hemisphere') < 0.5 ? -1 : 1;
    const minLatitude = m.topology === 'dipolar' ? 0.45 * m.maxLatitude : 0.08;
    const latitude = hemisphere * mix(minLatitude, m.maxLatitude, d('latitude') ** (m.topology === 'dipolar' ? 0.6 : 1.3));
    const longitude = TAU * d('longitude');
    const strength = mix(0.35, 1, d('strength') ** 0.8) * clamp(0.6 + 0.4 * level);
    // Larger, more complex regions on more active individuals (bounded; not a measured filling factor).
    const width = m.regionWidth * mix(0.6, 1.5, d('width')) * (0.8 + 0.4 * strength) * (1 + 0.9 * m.activity);
    // Joy's-law-like tilt (leading polarity nearer the equator) with generous scatter.
    const tilt = 0.5 * latitude + 0.45 * (d('tilt') - 0.5) * 2;
    const asymmetry = mix(0.55, 0.95, d('asymmetry'));
    const separation = mix(0.2, 0.45, d('separation'));
    const flares: FlareSpec[] = [];
    const flareExpected = m.flareRate * strength * level * life;
    for (let k = 0; k < FLARE_SLOTS; k++) {
      const fid = `${id}|flare|${k}`;
      const f = (key: string) => activityDraw(fid, 'flare', key);
      if (f('exists') >= clamp(flareExpected / FLARE_SLOTS, 0, 0.9)) continue;
      const exceptional = m.superflares && f('exceptional') < 0.06;
      const minutes = mix(m.flareMinutes[0], m.flareMinutes[1], f('duration') ** 1.6) * (exceptional ? 3 : 1);
      const flareDuration = Math.round(minutes * MINUTE);
      const flareStart = start + Math.floor(f('start') * Math.max(0, duration - flareDuration));
      const amplitude = exceptional ? mix(1.4, 2.4, f('amplitude')) : powerLawAmplitude(f('amplitude'), m.flareIndex);
      const complex = f('complex') < (profile.family === 'M' ? 0.3 : 0.12);
      flares.push({ id: fid, start: flareStart, duration: flareDuration, amplitude,
        secondOffset: complex ? mix(0.25, 0.6, f('second-offset')) : 0, secondAmplitude: complex ? mix(0.3, 0.8, f('second-amplitude')) : 0, exceptional });
    }
    let eruption: EruptionSpec | null = null;
    const eid = `${id}|eruption`;
    const e = (key: string) => activityDraw(eid, 'eruption', key);
    if (e('exists') < clamp(m.eruptionRate * strength * level * life, 0, 0.85)) {
      const escapes = e('escape') < m.cmeEscape * (0.6 + 0.4 * strength);
      eruption = { id: eid, start: start + Math.floor(mix(0.3, 0.85, e('start')) * duration),
        rise: Math.round(mix(20, 120, e('rise')) * MINUTE), escapes,
        tail: Math.round((escapes ? mix(3, 12, e('tail')) : mix(1, 3, e('tail'))) * HOUR),
        reach: escapes ? mix(4, 9, e('reach')) : mix(0.3, 1.2, e('reach')) };
    }
    out.push({ id, window, slot, start, duration, latitude, longitude, width, strength, tilt, asymmetry, separation, flares, eruption });
  }
  return out;
}

/** P1 flare shape: smooth rise to a peak at 18 %, then fast + slow decay reaching 0 at the end
 * (qualitatively after Davenport et al. 2014; original coefficients, not their fit). */
const PEAK = 0.18;
const DECAY: readonly (readonly [number, number])[] = [[0.72, 9], [0.28, 2.2]];
export function flareEnvelope(u: number): number {
  if (!(u > 0) || u >= 1) return 0;
  if (u <= PEAK) return smooth(u / PEAK);
  const x = (u - PEAK) / (1 - PEAK);
  let s = 0;
  for (const [w, k] of DECAY) s += w * (Math.exp(-k * x) - Math.exp(-k)) / -Math.expm1(-k);
  return s;
}
/** Exact integral of the envelope over normalized [a, b] (P1 analytic area). */
export function flareEnvelopeArea(a: number, b: number): number {
  const lo = clamp(a), hi = clamp(b);
  if (hi <= lo) return 0;
  let area = 0;
  if (lo < PEAK) {
    const x = lo / PEAK, y = Math.min(hi, PEAK) / PEAK;
    area += PEAK * (y - x) * (y * y + y * x + x * x - 0.5 * (y + x) * (y * y + x * x));
  }
  if (hi > PEAK) {
    const x = (Math.max(lo, PEAK) - PEAK) / (1 - PEAK), y = (hi - PEAK) / (1 - PEAK), dd = y - x;
    for (const [w, k] of DECAY) area += (1 - PEAK) * w * (Math.exp(-k * x) * -Math.expm1(-k * dd) / k - Math.exp(-k) * dd) / -Math.expm1(-k);
  }
  return Math.max(0, area);
}
/** Instantaneous normalized flare intensity (complex events add a second sub-peak). */
export function flareIntensity(f: FlareSpec, t: number): number {
  const u = (t - f.start) / f.duration;
  let v = f.amplitude * flareEnvelope(u);
  if (f.secondAmplitude > 0) v += f.amplitude * f.secondAmplitude * flareEnvelope((u - f.secondOffset) / (1 - f.secondOffset));
  return v;
}
/**
 * Exposure-averaged flare intensity over [a, b] (order-independent, exact for the envelope).
 * Used for display sampling at warp: the same event, the same timing, averaged over the frame.
 */
export function flareMean(f: FlareSpec, a: number, b: number): number {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  if (hi - lo <= 1e-6) return flareIntensity(f, lo);
  const toU = (t: number) => (t - f.start) / f.duration;
  let area = f.duration * flareEnvelopeArea(toU(lo), toU(hi));
  if (f.secondAmplitude > 0) {
    const d2 = f.duration * (1 - f.secondOffset), s2 = f.start + f.duration * f.secondOffset;
    area += f.secondAmplitude * d2 * flareEnvelopeArea((lo - s2) / d2, (hi - s2) / d2);
  }
  return f.amplitude * area / (hi - lo);
}

/** Eruption state: height factor (0 = anchored), emission factor, escape flag. */
export interface EruptionState { progress: number; height: number; emission: number; escaping: boolean }
export function eruptionAt(e: EruptionSpec, t: number): EruptionState | null {
  const s: EruptionState = { progress: 0, height: 0, emission: 0, escaping: false };
  return eruptionInto(e, t, s) ? s : null;
}
function eruptionInto(e: EruptionSpec, t: number, s: EruptionState): boolean {
  const dt = t - e.start;
  if (dt < 0 || dt > e.rise + e.tail) return false;
  s.escaping = e.escapes;
  if (dt <= e.rise) {
    const u = dt / e.rise;
    s.progress = u * 0.25; s.height = 0.25 * smooth(u); s.emission = 0.6 + 0.4 * smooth(u);
    return true;
  }
  const u = (dt - e.rise) / e.tail;
  s.progress = 0.25 + 0.75 * u;
  if (e.escapes) { s.height = 0.25 + e.reach * (1 - (1 - u) ** 1.6); s.emission = (1 - smooth(u)) * (1 - 0.5 * u); return true; }
  // Confined / failed: rises a little further, then drains back along the loop.
  const h = e.reach * Math.sin(Math.PI * Math.min(1, u * 1.15)) * (1 - 0.6 * u);
  s.height = Math.max(0, 0.25 * (1 - u) + h); s.emission = 1 - smooth(u);
  return true;
}

export interface RegionState {
  spec: RegionSpec;
  /** Unit vectors in the body frame (Y = recorded spin axis). */
  center: [number, number, number];
  footA: [number, number, number];
  footB: [number, number, number];
  width: number;
  strength: number;
  /** Display height of anchored prominences/filaments above the surface (radii). */
  prominenceHeight: number;
  flare: number;
  eruption: EruptionState | null;
}

/**
 * Region state in the BODY frame. Rigid recorded rotation is applied by the mesh transform;
 * only the bounded differential drift since emergence is added here (zero when the rotation
 * period is unknown: unknown physical rotation stays unknown).
 */
export function regionState(profile: StellarActivityProfile, r: RegionSpec, t: number, flareSample?: (f: FlareSpec) => number): RegionState | null {
  const out = new Float64Array(REGION_RECORD);
  if (!writeRegionRecord(profile, r, t, out, 0, flareSample)) return null;
  const v = (i: number): [number, number, number] => [out[i], out[i + 1], out[i + 2]];
  return { spec: r, center: v(0), footA: v(4), footB: v(8), width: out[3], strength: out[7], prominenceHeight: out[12],
    flare: out[11], eruption: r.eruption ? eruptionAt(r.eruption, t) : null };
}

/**
 * Allocation-free region evaluation into `out[offset .. offset + REGION_RECORD)`:
 * [cx, cy, cz, width, ax, ay, az, strength, bx, by, bz, flare, prominenceHeight,
 *  eruptionHeight, eruptionEmission, escaping(0/1)]. Returns false when the region is not
 * alive at `t`. This is the single implementation behind `regionState` and the GPU packet.
 */
export const REGION_RECORD = 16;
export function writeRegionRecord(profile: StellarActivityProfile, r: RegionSpec, t: number, out: Float64Array | Float32Array, offset: number,
  flareSample?: (f: FlareSpec) => number): boolean {
  const age = (t - r.start) / r.duration;
  const e = r.eruption;
  const end = Math.max(r.start + r.duration, e ? e.start + e.rise + e.tail : 0);
  if (age < 0 || t > end) return false;
  const growth = age >= 1 ? 0 : smooth(age / 0.2) * smooth((1 - age) / 0.4);
  const P = profile.derived.rotationDays;
  const sl = Math.sin(r.latitude), cl = Math.cos(r.latitude);
  const drift = P === null ? 0 : -Math.sign(P) * TAU * profile.magnetic.differential * sl * sl * (t - r.start) / (Math.abs(P) * DAY);
  const lon = positiveMod(r.longitude + drift, TAU);
  const co = Math.cos(lon), so = Math.sin(lon);
  const cx = cl * co, cy = sl, cz = cl * so;
  const ct = Math.cos(r.tilt), st = Math.sin(r.tilt);
  // axis = east * cos(tilt) + north * sin(tilt)
  const axx = -so * ct - sl * co * st, axy = cl * st, axz = co * ct - sl * so * st;
  const sep = r.width * r.separation * (0.7 + 0.6 * growth);
  const cs = Math.cos(sep), ss = Math.sin(sep);
  for (let k = 0; k < 2; k++) {
    const sign = k === 0 ? -1 : 1, o = offset + (k === 0 ? 4 : 8);
    const x = cx * cs + sign * axx * ss, y = cy * cs + sign * axy * ss, z = cz * cs + sign * axz * ss;
    const n = Math.hypot(x, y, z);
    out[o] = x / n; out[o + 1] = y / n; out[o + 2] = z / n;
  }
  let flare = 0;
  for (const f of r.flares) { const v = flareSample ? flareSample(f) : flareIntensity(f, t); if (v > flare) flare = v; }
  out[offset] = cx; out[offset + 1] = cy; out[offset + 2] = cz;
  out[offset + 3] = r.width * (0.6 + 0.4 * growth);
  out[offset + 7] = r.strength * growth;
  out[offset + 11] = flare;
  out[offset + 12] = r.width * (0.4 + 0.6 * r.strength) * growth * profile.magnetic.strandHeight;
  const live = e !== null && eruptionInto(e, t, SCRATCH);
  out[offset + 13] = live ? SCRATCH.height : 0;
  out[offset + 14] = live ? SCRATCH.emission : 0;
  out[offset + 15] = live && SCRATCH.escaping ? 1 : 0;
  return true;
}
const SCRATCH: EruptionState = { progress: 0, height: 0, emission: 0, escaping: false };

/**
 * Per-star schedule with a per-window cache (evaluated once per window, not per frame).
 * `activeSpecs` returns the specs that can be alive at `t`; the array is reused while the
 * window index is unchanged.
 */
export class ActivitySchedule {
  private cache = new Map<number, RegionSpec[]>();
  private specsWindow = Number.NaN;
  private specs: RegionSpec[] = [];
  readonly lookback: number;
  readonly profile: StellarActivityProfile;
  constructor(profile: StellarActivityProfile) { this.profile = profile; this.lookback = scheduleLookback(profile); }
  windowSpecs(window: number): RegionSpec[] {
    let specs = this.cache.get(window);
    if (!specs) {
      specs = regionSpecs(this.profile, window);
      this.cache.set(window, specs);
      if (this.cache.size > 4 * (this.lookback + 2)) this.cache.delete(this.cache.keys().next().value!);
    }
    return specs;
  }
  activeSpecs(t: number): RegionSpec[] {
    const w = windowIndex(t, ACTIVITY_WINDOW_MS);
    if (w !== this.specsWindow) {
      const list: RegionSpec[] = [];
      for (let i = w - this.lookback; i <= w; i++) for (const s of this.windowSpecs(i)) list.push(s);
      this.specs = list; this.specsWindow = w;
    }
    return this.specs;
  }
  /** All live regions at `t`, strongest first, capped at MAX_ACTIVE_REGIONS (deterministic). */
  stateAt(t: number, flareSample?: (f: FlareSpec) => number): RegionState[] {
    const out: RegionState[] = [];
    for (const s of this.activeSpecs(t)) { const r = regionState(this.profile, s, t, flareSample); if (r) out.push(r); }
    out.sort((a, b) => (b.strength + (b.eruption ? 1 : 0) + b.flare) - (a.strength + (a.eruption ? 1 : 0) + a.flare) || (a.spec.id < b.spec.id ? -1 : 1));
    if (out.length > MAX_ACTIVE_REGIONS) out.length = MAX_ACTIVE_REGIONS;
    return out;
  }
}
