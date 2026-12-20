import type { StellarFamily } from './materialCatalog.ts';
import type { StellarScanFacts } from './stellarScan.ts';
import { stellarActivityProfile } from './stellarActivityProfile.ts';
import { spotContrast } from './starspots.ts';
import type { StellarActivityProfile } from './stellarActivityProfile.ts';
import { ActivitySchedule, MAX_ACTIVE_REGIONS, REGION_RECORD, flareMean, writeRegionRecord } from './stellarActivitySchedule.ts';
import type { FlareSpec } from './stellarActivitySchedule.ts';
import { MAX_MODES, gravityDarkening, modePhase, modeRetention, peculiarPatches, variabilityProfile } from './stellarVariability.ts';
import type { VariabilityProfile } from './stellarVariability.ts';
import { FIELD_BLOCK_MS, APPEARANCE_GAINS } from './stellarSurfaceField.ts';
import { ACTIVITY_EPOCH_MS, blockClock, frameExposureMs, isActivityTime, retention, TAU, clampActivityTime } from './stellarActivityTime.ts';
import { activityDraw, activitySeed } from './stellarActivityProfile.ts';
import { ultracoolAtmosphere } from './ultracoolAtmosphere.ts';
import { magnetarState, neutronHotspotDisplayContrast, neutronProfile, NEUTRON_MAPPING_MAX_U } from './neutronProfiles.ts';
import { whiteDwarfAtmosphere } from './compactObjectScreens.ts';
import type { WhiteDwarfAtmosphere } from './compactObjectScreens.ts';
import type { NeutronProfile } from './neutronProfiles.ts';
import type { UltracoolAtmosphere } from './ultracoolAtmosphere.ts';
import { positiveMod } from './stellarActivityTime.ts';

/**
 * Per-star activity runtime and preallocated GPU uniform packet.
 *
 * CPU cost per star per frame is O(1) and allocation-free: the event schedule is evaluated
 * once per window (ActivitySchedule cache); each frame only fills fixed Float32Arrays with
 * reduced phases, at most MAX_ACTIVE_REGIONS region records, retained mode amplitudes and
 * exposure-sampling weights. When UTC and the display inputs are unchanged nothing is done.
 *
 * State/sampling separation (AR-02/AR-04): `stateFor` exposes the instantaneous modeled
 * state (identical for every view). The packet applies DISPLAY sampling only: frame-exposure
 * averaging (analytic flare means, sinc-attenuated modes, 5F retention weights), Natural /
 * Enhanced gains, the Transient stellar phenomena setting and the family's existing
 * illustrative toggle. None of these change which regions/events exist or when.
 */
export const REGION_VEC4 = 5;
export const PACKET_REGION_FLOATS = MAX_ACTIVE_REGIONS * REGION_VEC4 * 4;

export interface ActivityDisplayInputs {
  /** Simulation time warp (frame exposure = |warp| x 1/30 s). */
  warp: number;
  enhanced: boolean;
  /** Transient stellar phenomena setting (flares, eruptions, CMEs, bursts). */
  transients: boolean;
  /** Whether the family's existing illustrative toggle (if any) is on, for conditional variability. */
  variabilityAllowed: boolean;
}

export class StellarActivityRuntime {
  readonly profile: StellarActivityProfile;
  readonly schedule: ActivitySchedule;
  readonly variability: VariabilityProfile;
  readonly seed: number;
  /** [block, seconds, shear, cells] ; [granulation, magnetic, flare, colourCoupling] ; gains ; shape */
  readonly clock = new Float32Array(4);
  readonly retention = new Float32Array(4);
  readonly mode = new Float32Array(4);
  readonly shape = new Float32Array(4);
  readonly regions = new Float32Array(PACKET_REGION_FLOATS);
  readonly modes = new Float32Array(MAX_MODES * 4);
  readonly patches = new Float32Array(16);
  readonly patchContrast = new Float32Array(4);
  /** Ultracool atmosphere: [bands, contrast, window fraction, window gain] and [crossfade phase, shear, cloud cells, enabled]. */
  readonly bands = new Float32Array(4);
  readonly bandClock = new Float32Array(4);
  readonly atmosphere: UltracoolAtmosphere | null;
  /** Display-only line-of-sight dimming of the photosphere (UX Ori-like disk occultation),
   * written by the environment renderer from the current view; never part of modeled state. */
  readonly occultation = { value: 0 };
  /** Neutron stars: profile, [compactness, hotspot contrast, enabled, burst] and two hotspot caps. */
  readonly neutron: NeutronProfile | null;
  readonly neutronParams = new Float32Array(4);
  /** Fifth pass F4: [spin-smear span (rad, 0..2pi) over one displayed frame, unused x3]. */
  readonly neutronSpin = new Float32Array(4);
  private readonly spinPeriodSec: number | null;
  /** White dwarfs: family opacity tint (rgb) and limb-coefficient delta (display only). */
  readonly tint = new Float32Array([1, 1, 1, 0]);
  readonly whiteDwarf: WhiteDwarfAtmosphere | null;
  readonly spots = new Float32Array(8);
  /** Item 10: spot style [max umbra darkening, max penumbra darkening, edge softness, -]. T Tauri
   * complexes are large, soft and lower-contrast (darkening limited by an assumed spot/photosphere
   * temperature ratio ~0.8, (0.8)^4 ~ 0.4 intensity), never near-black. */
  readonly spotStyle = new Float32Array([0.96, 0.62, 0, 0]);
  /** Third pass C1: umbral intensity ratio per band (Planck at T - dT(T), starspots.ts) and w = 1
   * when a (short, narrow) penumbra is drawn (F/G/K only). */
  readonly spotRatio = new Float32Array([0.16, 0.11, 0.06, 1]);
  /** Latest magnetar-like display state (bursts/outbursts/giant flares; transients setting applied). */
  magnetar = { burst: 0, outburst: 0, giantFlare: 0 };
  regionCount = 0;
  modeCount = 0;
  patchCount = 0;
  block = 0;
  /** Increments whenever the packet content changed (consumers may skip uploads otherwise). */
  revision = 0;
  /** Region id per packet slot, and a counter that changes only when that set changes (instance rebuilds). */
  readonly slotIds: (string | null)[] = new Array(MAX_ACTIVE_REGIONS).fill(null);
  setRevision = 0;
  private readonly scratch = new Float64Array(REGION_RECORD);
  private readonly scores = new Float64Array(MAX_ACTIVE_REGIONS);
  private readonly shapeSeeds = new Map<string, number>();
  private lastUtc = Number.NaN;
  private lastFlags = -1;
  private lastWarp = Number.NaN;
  private exposure = 0;
  private sampleT = 0;
  private readonly flareSample = (f: FlareSpec) => {
    if (this.exposure <= 0) return flareMean(f, this.sampleT, this.sampleT);
    return flareMean(f, this.sampleT - this.exposure / 2, this.sampleT + this.exposure / 2);
  };

  constructor(family: StellarFamily, facts: StellarScanFacts, identity: string | null, binary = false) {
    this.profile = stellarActivityProfile(family, facts, identity);
    this.schedule = new ActivitySchedule(this.profile);
    this.variability = variabilityProfile(this.profile);
    this.seed = activitySeed(identity, 'granulation');
    this.atmosphere = ultracoolAtmosphere(this.profile);
    this.neutron = family === 'N' ? neutronProfile(this.profile, facts.rotationPeriodSec, facts.radiusMetres, binary) : null;
    this.spinPeriodSec = facts.rotationPeriodSec !== null && Number.isFinite(facts.rotationPeriodSec) && facts.rotationPeriodSec !== 0 ? Math.abs(facts.rotationPeriodSec) : null;
    if (this.neutron) {
      const caps = [this.neutron.spotA, this.neutron.spotB];
      caps.forEach((s, i) => { const cl = Math.cos(s.lat); this.spots.set([cl * Math.cos(s.lon), Math.sin(s.lat), cl * Math.sin(s.lon), s.radius], i * 4); });
    }
    if (this.atmosphere) this.bands.set([this.atmosphere.bands, this.atmosphere.bandContrast, this.atmosphere.windows, this.atmosphere.windowGain]);
    this.whiteDwarf = whiteDwarfAtmosphere(this.profile);
    const gd = gravityDarkening(this.profile);
    const peculiar = peculiarPatches(this.profile);
    if (family === 'TTS') this.spotStyle.set([0.6, 0.38, 1, 0]);
    {
      // Third pass C1: spot contrast from the photosphere temperature; T Tauri keeps its accepted
      // V-band contrast (0.4) with the matching blackbody colour; no penumbra on M dwarfs or TTS.
      const penumbra = family === 'F' || family === 'G' || family === 'K' || family === 'K_OrangeGiant';
      const c = spotContrast(this.profile.derived.temperatureK, penumbra, family === 'TTS' ? 0.4 : null);
      this.spotRatio.set([...c.umbra, c.penumbraDrawn ? 1 : 0]);
    }
    // Item 4 (ST-F): subtle shock-like disturbances in F photospheres (strength in spotStyle[3]).
    if (family === 'F') this.spotStyle[3] = 1;
    this.shape[0] = this.profile.convection.contrast;
    this.shape[1] = this.profile.magnetic.spotScale;
    this.shape[2] = gd.eligible ? gd.depth : 0;
    // Item 3: lane softness (cell units) of the live convection: soft-edged large plumes for
    // evolved cool envelopes; crisp-but-anti-aliased granules elsewhere.
    this.shape[3] = this.profile.regime === 'evolved-cool' || (this.profile.regime === 'evolved-hot' && family === 'F_WhiteSuperGiant') ? 0.35 : 0;
    if (this.whiteDwarf) {
      this.tint.set([...this.whiteDwarf.tint, this.whiteDwarf.limb - 0.45]);
      this.shape[0] = this.whiteDwarf.convective ? 0.25 : 0;
    }
    this.patchCount = Math.min(4, peculiar.patches.length);
    for (let i = 0; i < this.patchCount; i++) {
      const p = peculiar.patches[i], cl = Math.cos(p.lat);
      this.patches.set([cl * Math.cos(p.lon), Math.sin(p.lat), cl * Math.sin(p.lon), p.radius], i * 4);
      this.patchContrast[i] = p.contrast;
    }
    if (this.whiteDwarf?.magnetic && identity !== null) {
      // Conditional magnetic surface inhomogeneity: two broad, low-contrast patches (rotational modulation
      // comes from the recorded spin of the mesh). Never a measured field map.
      for (let i = 0; i < 2; i++) {
        const z = 2 * activityDraw(identity, 'wd-magnetic', 'z' + i) - 1, a = 2 * Math.PI * activityDraw(identity, 'wd-magnetic', 'a' + i), s = Math.sqrt(1 - z * z);
        this.patches.set([s * Math.cos(a), z, s * Math.sin(a), 0.5 + 0.3 * activityDraw(identity, 'wd-magnetic', 'r' + i)], i * 4);
        this.patchContrast[i] = (i === 0 ? 1 : -1) * (0.02 + 0.03 * activityDraw(identity, 'wd-magnetic', 'c' + i));
      }
      this.patchCount = 2;
    }
  }

  /** Filament shape seed per region (stable, independent substream). */
  private shapeSeed(id: string): number {
    let s = this.shapeSeeds.get(id);
    if (s === undefined) {
      s = activityDraw(this.profile.identity, 'region-shape', id);
      if (this.shapeSeeds.size > 256) this.shapeSeeds.clear();
      this.shapeSeeds.set(id, s);
    }
    return s;
  }

  /**
   * Fill the packet for simulation time `utcMs`. Returns false (and does nothing) when the
   * inputs are unchanged since the previous call.
   */
  update(utcMs: number, inputs: ActivityDisplayInputs): boolean {
    const t = isActivityTime(utcMs) ? utcMs : clampActivityTime(utcMs);
    const flags = (inputs.enhanced ? 1 : 0) | (inputs.transients ? 2 : 0) | (inputs.variabilityAllowed ? 4 : 0);
    if (t === this.lastUtc && flags === this.lastFlags && inputs.warp === this.lastWarp) return false;
    this.lastUtc = t; this.lastFlags = flags; this.lastWarp = inputs.warp;
    const p = this.profile;
    const exposure = frameExposureMs(inputs.warp);
    this.exposure = exposure; this.sampleT = t;
    // Granulation clock (dilated lifecycle for slow giant cells), reduced in float64.
    const scale = p.convection.lifetimeScale;
    const local = blockClock(ACTIVITY_EPOCH_MS + (t - ACTIVITY_EPOCH_MS) / scale, FIELD_BLOCK_MS);
    this.block = local.block;
    this.clock[0] = local.seconds;
    const P = p.derived.rotationDays;
    // Bounded oscillating shear (P1 V4): never accumulates over the calendar.
    this.clock[1] = P === null ? 0 : Math.sign(P) * p.magnetic.differential * FIELD_BLOCK_MS / (Math.abs(P) * 86400000) * Math.sin(TAU * local.seconds / 7200);
    this.clock[2] = p.convection.cellsPerRadius;
    this.clock[3] = 1;
    // 5F retention weights (display sampling only).
    const granLife = 600000 * scale;
    const turn = P === null ? 25 * 86400000 : Math.abs(P) * 86400000 / (TAU * (1 + p.magnetic.differential));
    this.retention[0] = this.atmosphere ? 0 : retention(exposure, Math.min(granLife, turn / Math.max(8, p.convection.cellsPerRadius)));
    if (this.atmosphere) {
      // Bounded zonal drift over a few rotations (recorded period, else a 5 h illustrative prior).
      const rot = P === null ? 5 * 3600000 : Math.abs(P) * 86400000, window = 4 * rot;
      const keep = retention(exposure, rot);
      this.bandClock[0] = keep > 0.5 ? positiveMod(t - ACTIVITY_EPOCH_MS, window) / window : 0.5;
      this.bandClock[1] = this.atmosphere.zonalShear * Math.sign(P ?? 1);
      this.bandClock[2] = Math.max(3, this.atmosphere.bands * 1.5);
      this.bandClock[3] = 1;
    }
    const magnetic = retention(exposure, Math.min(172800000, turn * 0.003 * 50));
    this.retention[1] = magnetic;
    this.retention[2] = inputs.transients ? Math.min(magnetic, exposure > 2 * 86400000 ? 0 : 1) : 0;
    this.retention[3] = this.variability.colour;
    if (this.neutron) {
      const ms = magnetarState(p, this.neutron, t, exposure);
      this.magnetar = inputs.transients ? ms : { burst: 0, outburst: ms.outburst, giantFlare: 0 };
      // Seventh pass C1: the surface mapping is held at u = 0.5 for more compact stars (whole surface visible).
      this.neutronParams[0] = this.neutron.optics.valid ? Math.min(this.neutron.optics.compactness!, NEUTRON_MAPPING_MAX_U) : 0;
      this.neutronParams[1] = neutronHotspotDisplayContrast(this.neutron.hotspotContrast) * (1 + 1.5 * this.magnetar.outburst);
      this.neutronParams[2] = 1;
      // Item 19: burst brightening (high-energy) is drawn only in Enhanced.
      this.neutronParams[3] = inputs.enhanced ? Math.max(this.magnetar.burst, this.magnetar.giantFlare) : 0;
      // Fifth pass F4: hotspots turn with the recorded spin; within one displayed frame they sweep
      // 2 pi x exposure / P (temporal averaging): a millisecond pulsar smears them into bands at their
      // latitudes (no strobing), a 10 s rotator shows them moving.
      this.neutronSpin[0] = this.spinPeriodSec === null ? 0 : Math.min(TAU, TAU * exposure / (this.spinPeriodSec * 1000));
    }
    const gains = inputs.enhanced ? APPEARANCE_GAINS.enhanced : APPEARANCE_GAINS.natural;
    this.mode.set(gains);
    // Active regions: strongest first (deterministic cap), allocation-free.
    let count = 0;
    const specs = this.schedule.activeSpecs(t);
    const stride = REGION_VEC4 * 4;
    for (const spec of specs) {
      if (!writeRegionRecord(p, spec, t, this.scratch, 0, this.flareSample)) continue;
      const s = this.scratch;
      const score = s[7] + (s[14] > 0 ? 1 : 0) + s[11];
      let slot = count;
      if (count === MAX_ACTIVE_REGIONS) {
        let weakest = 0;
        for (let i = 1; i < count; i++) if (this.scores[i] < this.scores[weakest]) weakest = i;
        if (score <= this.scores[weakest]) continue;
        slot = weakest;
      } else count++;
      this.scores[slot] = score;
      const o = slot * stride, r = this.regions;
      r[o] = s[0]; r[o + 1] = s[1]; r[o + 2] = s[2]; r[o + 3] = s[3];
      r[o + 4] = s[4]; r[o + 5] = s[5]; r[o + 6] = s[6]; r[o + 7] = s[7];
      r[o + 8] = s[8]; r[o + 9] = s[9]; r[o + 10] = s[10];
      r[o + 11] = inputs.transients ? s[11] * this.retention[2] : 0;
      r[o + 12] = s[12];
      r[o + 13] = inputs.transients ? s[13] : 0;
      r[o + 14] = inputs.transients ? s[14] * magnetic : 0;
      r[o + 15] = s[15];
      r[o + 16] = spec.asymmetry; r[o + 17] = this.shapeSeed(spec.id); r[o + 18] = 0; r[o + 19] = 0;
      if (this.slotIds[slot] !== spec.id) { this.slotIds[slot] = spec.id; this.setRevision++; }
    }
    for (let i = count; i < MAX_ACTIVE_REGIONS; i++) if (this.slotIds[i] !== null) { this.slotIds[i] = null; this.setRevision++; }
    this.regionCount = count;
    // Pulsation modes: wrapped phases + exact sinc attenuation over the exposure.
    let modes = 0;
    // Core photospheric structure modes first (never gated), then conditional variability.
    for (const m of this.variability.structure) {
      this.modes[modes * 4] = m.l; this.modes[modes * 4 + 1] = m.m;
      this.modes[modes * 4 + 2] = m.amplitude * modeRetention(m.periodMs, exposure);
      this.modes[modes * 4 + 3] = modePhase(m, t);
      modes++;
    }
    if (inputs.variabilityAllowed || this.variability.gate === 'photosphere') {
      for (const m of this.variability.modes) {
        const a = m.amplitude * modeRetention(m.periodMs, exposure);
        this.modes[modes * 4] = m.l; this.modes[modes * 4 + 1] = m.m; this.modes[modes * 4 + 2] = a;
        this.modes[modes * 4 + 3] = modePhase(m, t);
        modes++;
      }
    }
    this.modeCount = modes;
    this.revision++;
    return true;
  }
}
