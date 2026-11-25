import { buildHierarchy } from '../domain/hierarchy.ts';
import { STELLAR_BATCH3_FAMILIES } from '../domain/materialCatalog.ts';
import type { BodyRecord, RawScan } from '../domain/types.ts';

/**
 * DEV-only SYNTHETIC fixtures for M3 Priority 3 batch 3 (S-type, Carbon,
 * Wolf–Rayet). No owner-observed Scan or screenshot exists for any of these
 * literals, so every value is a labelled plausible test input — never written
 * to the journal cache and never presented as observed. Only families whose
 * renderer is implemented (STELLAR_BATCH3_FAMILIES) are listed.
 */
const SOLAR_RADIUS = 695_700_000;
const EPOCH = '2026-11-16T23:46:12Z';
const giant = (T: number, R: number, M: number, extra: RawScan = {}): RawScan =>
  ({ SurfaceTemperature: T, Radius: R * SOLAR_RADIUS, StellarMass: M, Luminosity: 'III', Subclass: 4, RotationPeriod: 9.5e7, AxialTilt: 0.18, Age_MY: 2400, ...extra });
export const UNUSUAL_STUDIES: readonly { key: string; scan: RawScan }[] = [
  { key: 'MS', scan: giant(3150, 140, 1.6) },
  { key: 'S', scan: giant(3350, 120, 1.8) },
  { key: 'CS', scan: giant(3050, 160, 1.7) },
  { key: 'C', scan: giant(2850, 210, 2.1) },
  { key: 'CN', scan: giant(2600, 260, 2.4) },
  { key: 'CJ', scan: giant(2750, 230, 2.0) },
  { key: 'CH', scan: giant(4300, 18, 0.9, { Luminosity: 'IV', Age_MY: 9000 }) },
  { key: 'CHd', scan: giant(5800, 55, 0.8, { Luminosity: 'Ib', Age_MY: 10000 }) },
  { key: 'W', scan: { SurfaceTemperature: 55000, Radius: 2.2 * SOLAR_RADIUS, StellarMass: 14, Luminosity: 'VII', Subclass: 5, RotationPeriod: 1.8e5, AxialTilt: -0.3, Age_MY: 5 } },
  { key: 'WN', scan: { SurfaceTemperature: 60000, Radius: 2.6 * SOLAR_RADIUS, StellarMass: 18, Luminosity: 'VII', Subclass: 6, RotationPeriod: 2.1e5, AxialTilt: 0.2, Age_MY: 4 } },
  { key: 'WNC', scan: { SurfaceTemperature: 70000, Radius: 1.9 * SOLAR_RADIUS, StellarMass: 16, Luminosity: 'VII', Subclass: 4, RotationPeriod: 1.6e5, AxialTilt: 0.1, Age_MY: 4.5 } },
  { key: 'WC', scan: { SurfaceTemperature: 85000, Radius: 1.3 * SOLAR_RADIUS, StellarMass: 12, Luminosity: 'VII', Subclass: 7, RotationPeriod: 1.2e5, AxialTilt: -0.15, Age_MY: 5.5 } },
  { key: 'WO', scan: { SurfaceTemperature: 150000, Radius: 0.8 * SOLAR_RADIUS, StellarMass: 15, Luminosity: 'VII', Subclass: 2, RotationPeriod: 9e4, AxialTilt: 0.25, Age_MY: 5 } }
];

export function unusualStudies(variation = 0) {
  return UNUSUAL_STUDIES.filter(study => (STELLAR_BATCH3_FAMILIES as readonly string[]).includes(study.key)).map((study, index) => {
    const id = variation ? variation * 20 + index : index + 1;
    const address = String(900000000000000101n + BigInt(index) + (variation ? 200n : 0n));
    const body: BodyRecord = { id, name: 'Synthetic ' + study.key + (variation ? ' identity ' + variation : ''), kind: 'Star',
      scan: { StarType: study.key, ...study.scan, BodyID: id, SystemAddress: address, StarSystem: 'Synthetic batch-3 fixture', timestamp: EPOCH } };
    return { family: study.key, label: study.key + ' class', body, tree: buildHierarchy({ address, name: 'Synthetic batch-3 fixture', bodies: [body] }) };
  });
}

const orbit = (sma: number, period: number, meanAnomaly: number, parents: RawScan['Parents']) => ({
  Parents: parents, SemiMajorAxis: sma, Eccentricity: 0.03, OrbitalInclination: 5, Periapsis: 40, AscendingNode: 15,
  OrbitalPeriod: period, MeanAnomaly: meanAnomaly, timestamp: EPOCH
});
/** Synthetic mixed batch-3 system (NOT observed): carbon giant (CN) with two
 * planets, an S-star companion, and a distant Wolf–Rayet (WC) with a close
 * rocky planet that transits it. Exercises occlusion, companion-bounded
 * environments, all scale modes and time warp. */
export function unusualSystem() {
  const scan = (key: string) => UNUSUAL_STUDIES.find(s => s.key === key)!.scan;
  const bodies: BodyRecord[] = [
    { id: 0, name: 'Synthetic barycentre', kind: 'Barycentre', scan: {} },
    { id: 1, name: 'Synthetic CN giant', kind: 'Star', scan: { StarType: 'CN', ...scan('CN'), ...orbit(6e11, 3e9, 0, [{ Null: 0 }]) } },
    { id: 2, name: 'Synthetic S companion', kind: 'Star', scan: { StarType: 'S', ...scan('S'), ...orbit(9e11, 3e9, 180, [{ Null: 0 }]) } },
    { id: 3, name: 'Synthetic WC', kind: 'Star', scan: { StarType: 'WC', ...scan('WC'), ...orbit(4e12, 2.5e10, 90, [{ Null: 0 }]) } },
    { id: 4, name: 'Synthetic CN b', kind: 'Planet', scan: { PlanetClass: 'Class I gas giant', Radius: 5e7, ...orbit(4e11, 6e8, 30, [{ Star: 1 }, { Null: 0 }]) } },
    { id: 5, name: 'Synthetic CN c', kind: 'Planet', scan: { PlanetClass: 'Rocky body', Radius: 5e6, ...orbit(1.4e12, 3.6e9, 250, [{ Star: 1 }, { Null: 0 }]) } },
    { id: 6, name: 'Synthetic WC b', kind: 'Planet', scan: { PlanetClass: 'Rocky body', Radius: 6e6, ...orbit(1.2e10, 8e5, 70, [{ Star: 3 }, { Null: 0 }]) } }
  ];
  return buildHierarchy({ address: '900000000000000141', name: 'Synthetic batch-3 mixed system', bodies });
}
