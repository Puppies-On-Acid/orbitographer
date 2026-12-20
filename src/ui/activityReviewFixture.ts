import type { BodyRecord, RawScan } from '../domain/types.ts';
import { buildHierarchy } from '../domain/hierarchy.ts';
import { stellarActivityProfile, activityIdentity } from '../domain/stellarActivityProfile.ts';
import { stellarScanFacts } from '../domain/stellarScan.ts';
import { stellarFamilyFor } from '../domain/stellarAppearance.ts';
import { ActivitySchedule, ACTIVITY_WINDOW_MS } from '../domain/stellarActivitySchedule.ts';
import { peculiarPatches, variabilityProfile } from '../domain/stellarVariability.ts';
import { windProfile, decretionDisk } from '../domain/stellarWindModel.ts';
import { ejectionRecipe } from '../domain/stellarEvolvedEvents.ts';
import { neutronProfile } from '../domain/neutronProfiles.ts';

/**
 * SYNTHETIC stellar fixtures with stable exact identities.
 * Clearly fake test inputs (address 900000000000000105), never journal observations or
 * catalogue rows. Physical inputs are plausible class values chosen for review coverage.
 * Quiet / active / highly-active individuals are found by a deterministic search over
 * BodyIDs, so they stay the same across sessions and machines.
 */
export const ACTIVITY_REVIEW_ADDRESS = '900000000000000105';
const R_SUN = 695_700_000;

export interface ActivityStudy { key: string; label: string; family: string; body: BodyRecord; tree: ReturnType<typeof buildHierarchy>; note: string }

interface Spec { key: string; label: string; scan: RawScan; want?: 'quiet' | 'active' | 'highly-active'; require?: (body: BodyRecord) => boolean; note: string }
const star = (type: string, T: number, M: number, R: number, Pdays: number | null, extra: RawScan = {}): RawScan => ({
  StarType: type, SurfaceTemperature: T, StellarMass: M, Radius: R * R_SUN, ...(Pdays === null ? {} : { RotationPeriod: Pdays * 86400 }),
  Luminosity: 'V', ...extra
});

const SPECS: Spec[] = [
  { key: 'G-quiet', label: 'G quiet', scan: star('G', 5780, 1, 1, 25.4), want: 'quiet', note: 'solar-like slow rotator' },
  { key: 'G-active', label: 'G active', scan: star('G', 5700, 1, 0.98, 9), want: 'active', note: 'faster rotator' },
  { key: 'G-highly', label: 'G highly active', scan: star('G', 5650, 0.95, 0.95, 2.5), want: 'highly-active', note: 'young fast rotator' },
  { key: 'K-early', label: 'K early', scan: star('K', 5000, 0.8, 0.78, 20), note: 'early K dwarf' },
  { key: 'K-late', label: 'K late active', scan: star('K', 4100, 0.62, 0.62, 6), want: 'active', note: 'late K' },
  { key: 'M-partial', label: 'M early (partly convective)', scan: star('M', 3700, 0.5, 0.5, 15), note: 'mass above ~0.35 Msun' },
  { key: 'M-full', label: 'M late (fully convective)', scan: star('M', 3000, 0.18, 0.21, 0.8), want: 'highly-active', note: 'flare star, confined eruptions' },
  { key: 'F-cool', label: 'F cool (below Kraft break)', scan: star('F', 6150, 1.15, 1.2, 8), note: 'solar-like magnetism' },
  { key: 'F-hot', label: 'F hot (delta Scuti range)', scan: star('F', 7200, 1.6, 1.7, 1.2), require: b => variabilityProfile(prof(b)).kind !== 'none', note: 'restrained magnetism, eligible pulsation' },
  { key: 'A-normal', label: 'A ordinary', scan: star('A', 8800, 2.1, 1.8, 1.4), note: 'magnetically quiet, gravity darkening from rotation' },
  { key: 'A-peculiar', label: 'A peculiar (Ap-like)', scan: star('A', 9500, 2.3, 2.0, 4), require: b => apLike(b), note: 'conditional abundance patches' },
  { key: 'B-late', label: 'B late (SPB range)', scan: star('B', 14000, 3.8, 2.6, 2.1), note: 'faint wind' },
  { key: 'B-be', label: 'B rapid rotator (Be-like)', scan: star('B', 20000, 7, 4, 0.85), require: b => decretionDisk(prof(b)).eligible, note: 'conditional decretion disk (Hot & compact)' },
  { key: 'O-main', label: 'O dwarf', scan: star('O', 38000, 30, 9, 4), require: b => windProfile(prof(b)).cirCount > 0, note: 'beta-law wind with CIRs (Hot & compact)' },
  // Phase 2: evolved, chemically peculiar and windy (Evolved stars toggle for environments/variability).
  { key: 'KG', label: 'K giant', scan: star('K_OrangeGiant', 4500, 1.4, 11, 200, { Luminosity: 'III' }), note: 'solar-like oscillations, sparse outflow' },
  { key: 'MG-mira', label: 'M giant (Mira-like)', scan: star('M_RedGiant', 3100, 1.2, 250, 900, { Luminosity: 'III' }), require: b => variabilityProfile(prof(b)).kind === 'mira', note: 'Mira-like display variability, outward shocks' },
  { key: 'MSG', label: 'Red supergiant', scan: star('M_RedSuperGiant', 3500, 15, 800, 8000, { Luminosity: 'Ia' }), require: b => ejectionRecipe(prof(b)).eligible, note: 'asymmetry, plumes, conditional SMEs' },
  { key: 'FSG-cep', label: 'F supergiant (Cepheid-like)', scan: star('F_WhiteSuperGiant', 6000, 6, 50, 40, { Luminosity: 'Ib' }), require: b => variabilityProfile(prof(b)).kind === 'cepheid', note: 'Q-relation period from recorded M, R' },
  { key: 'FSG-yhg', label: 'F hypergiant-like', scan: star('F_WhiteSuperGiant', 6500, 30, 700, 900, { Luminosity: '0' }), require: b => ejectionRecipe(prof(b)).kind === 'yhg', note: 'conditional yellow-hypergiant-like instability' },
  { key: 'ASG', label: 'A supergiant (alpha Cyg)', scan: star('A_BlueWhiteSuperGiant', 8500, 19, 200, 600, { Luminosity: 'Ia' }), require: b => variabilityProfile(prof(b)).kind === 'alpha-cyg', note: 'multiperiodic nonradial, slow structured wind' },
  { key: 'BSG-lbv', label: 'B supergiant (LBV-like)', scan: star('B_BlueWhiteSuperGiant', 20000, 50, 90, 200, { Luminosity: 'Ia' }), require: b => ejectionRecipe(prof(b)).kind === 'lbv', note: 'strict LBV-like eligibility, bi-stability side' },
  { key: 'C', label: 'Carbon C', scan: star('C', 2900, 1.5, 300, 1500, { Luminosity: 'III' }), require: b => windProfile(prof(b)).dust.chemistry === 'carbon', note: 'carbon dust, conditional detached shell' },
  { key: 'CH', label: 'Carbon CH', scan: star('CH', 4300, 0.9, 12, 300, { Luminosity: 'III' }), note: 'conservative dust eligibility' },
  { key: 'S', label: 'S-type', scan: star('S', 3300, 1.4, 180, 1200, { Luminosity: 'III' }), note: 'mixed-chemistry dust conditional' },
  { key: 'WC', label: 'Wolf-Rayet WC', scan: star('WC', 70000, 12, 2, 3), note: 'optically thick wind, launch-time clumps' },
  { key: 'WN', label: 'Wolf-Rayet WN', scan: star('WN', 45000, 18, 4, 5), note: 'dense clumpy wind' },
  // Phase 3: ultracool and young objects (Young stars toggle for environments).
  { key: 'L', label: 'L dwarf', scan: star('L', 1900, 0.075, 0.1, 0.2), note: 'iron/silicate decks, bands from recorded rotation' },
  { key: 'T-early', label: 'T dwarf (L/T transition)', scan: star('T', 1250, 0.05, 0.095, 0.15), note: 'patchy cloud windows peak' },
  { key: 'Y', label: 'Y dwarf', scan: star('Y', 380, 0.015, 0.1, 0.25), note: 'near-dark in Natural; conditional water clouds' },
  { key: 'TTS', label: 'T Tauri', scan: star('TTS', 4300, 0.8, 2, 6), note: 'spotted, flaring; disk/funnels/outflow (Young stars)' },
  { key: 'TTS-ultracool', label: 'TTS ultracool (ST-TT-01)', scan: star('TTS', 1500, 0.03, 0.2, 1.2), note: 'L/T-like atmosphere, classification stays TTS' },
  { key: 'AeBe', label: 'Herbig Ae/Be', scan: star('AeBe', 9500, 2.5, 2.5, 1.5), note: 'radiative, pulsation-eligible; Herbig disk' },
  // Phase 4: compact objects (Hot & compact for beams / WD variability).
  { key: 'N-pulsar', label: 'Neutron (pulsar-like)', scan: { StarType: 'N', SurfaceTemperature: 900000, StellarMass: 1.4, Radius: 12000, RotationPeriod: 0.003 }, require: b => neutronKind(b) === 'pulsar-like', note: 'beams + eligible jets, bent hotspots' },
  { key: 'N-magnetar', label: 'Neutron (magnetar-like)', scan: { StarType: 'N', SurfaceTemperature: 900000, StellarMass: 1.4, Radius: 12000, RotationPeriod: 6 }, require: b => neutronKind(b) === 'magnetar-like', note: 'bursts, outbursts, rare giant flares' },
  { key: 'DAV', label: 'White dwarf DAV', scan: { StarType: 'DAV', SurfaceTemperature: 11800, StellarMass: 0.6, Radius: 8.7e6, RotationPeriod: 40000 }, note: 'minutes-scale pulsation modes (Hot & compact)' },
  { key: 'DQ', label: 'White dwarf DQ (cool)', scan: { StarType: 'DQ', SurfaceTemperature: 7000, StellarMass: 0.6, Radius: 8.7e6 }, note: 'Swan-band opacity proxy' }
];

function prof(body: BodyRecord) {
  const facts = stellarScanFacts(body.scan);
  return stellarActivityProfile(stellarFamilyFor(facts.starType)!, facts, activityIdentity(ACTIVITY_REVIEW_ADDRESS, body.id));
}
const apLike = (body: BodyRecord) => peculiarPatches(prof(body)).eligible;
const neutronKind = (body: BodyRecord) => { const f = stellarScanFacts(body.scan); return neutronProfile(prof(body), f.rotationPeriodSec, f.radiusMetres).kind; };

export function activityStudies(): ActivityStudy[] {
  return SPECS.map((spec, index) => {
    let chosen: BodyRecord | null = null;
    for (let id = 1 + index * 1000; id < 1000 + index * 1000 && !chosen; id++) {
      const body: BodyRecord = { id, name: `Synthetic ${spec.label} #${id}`, kind: 'Star', scan: { ...spec.scan, BodyID: id, SystemAddress: ACTIVITY_REVIEW_ADDRESS } };
      const p = prof(body);
      if (spec.want && p.magnetic.activityClass !== spec.want) continue;
      if (spec.require && !spec.require(body)) continue;
      chosen = body;
    }
    const body = chosen ?? { id: 1 + index * 1000, name: `Synthetic ${spec.label}`, kind: 'Star' as const, scan: { ...spec.scan, BodyID: 1 + index * 1000, SystemAddress: ACTIVITY_REVIEW_ADDRESS } };
    return { key: spec.key, label: spec.label, family: String(spec.scan.StarType), body, note: spec.note + (chosen ? '' : ' (no identity met the review criterion; first identity shown)'),
      tree: buildHierarchy({ address: ACTIVITY_REVIEW_ADDRESS, name: 'Synthetic stellar activity gallery', bodies: [body] }) };
  });
}

/** Next scheduled flare / eruption start after `utcMs` for review seeking (searches a bounded horizon). */
export function nextEvent(body: BodyRecord, utcMs: number, kind: 'flare' | 'eruption'): number | null {
  const schedule = new ActivitySchedule(prof(body));
  let best: number | null = null;
  for (let w = 0; w < 60 && best === null; w++) {
    const t = utcMs + w * ACTIVITY_WINDOW_MS;
    for (const spec of schedule.activeSpecs(t)) {
      const starts = kind === 'flare' ? spec.flares.map(f => f.start) : spec.eruption ? [spec.eruption.start] : [];
      for (const s of starts) if (s > utcMs && (best === null || s < best)) best = s;
    }
  }
  return best;
}
