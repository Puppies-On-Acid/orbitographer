import { buildHierarchy } from '../domain/hierarchy.ts';
import type { BodyRecord, RawScan } from '../domain/types.ts';

/**
 * DEV-only SYNTHETIC fixtures for M3 Priority 3 batch 4 (A/B/F supergiants).
 * No owner-observed Scan or screenshot exists for these literals: every value
 * is a labelled plausible test input, never written to the journal cache and
 * never presented as observed. Each supergiant sits beside an ORDINARY star of
 * the SAME recorded temperature (so differences come from the material, not
 * the colour input) plus a Wolf–Rayet comparison and a missing-temperature
 * supergiant. Values are examples, not Deneb/Rigel/Canopus measurements.
 */
const SOLAR_RADIUS = 695_700_000;
const EPOCH = '2026-11-16T23:46:12Z';
const scan = (T: number | null, R: number, M: number, Subclass: number, Luminosity: string, RotationPeriod: number, AxialTilt: number, Age_MY: number): RawScan => {
  const out: RawScan = { Radius: R * SOLAR_RADIUS, StellarMass: M, Subclass, Luminosity, RotationPeriod, AxialTilt, Age_MY };
  if (T !== null) out.SurfaceTemperature = T;
  return out;
};
export const SUPERGIANT_STUDIES: readonly { key: string; type: string; label: string; scan: RawScan }[] = [
  { key: 'A-SG', type: 'A_BlueWhiteSuperGiant', label: 'A supergiant', scan: scan(9000, 60, 15, 2, 'Ia', 2.6e6, 0.2, 12) },
  { key: 'B-SG', type: 'B_BlueWhiteSuperGiant', label: 'B supergiant', scan: scan(20000, 40, 18, 1, 'Ia', 1.7e6, -0.25, 9) },
  { key: 'F-SG', type: 'F_WhiteSuperGiant', label: 'F supergiant', scan: scan(7000, 70, 10, 0, 'Ib', -4.3e6, 0.3, 30) },
  { key: 'WN', type: 'WN', label: 'WN (comparison)', scan: scan(60000, 2.6, 18, 6, 'VII', 2.1e5, 0.2, 4) },
  { key: 'A', type: 'A', label: 'A dwarf (comparison)', scan: scan(9000, 1.8, 2, 2, 'V', 1.2e5, 0.2, 400) },
  { key: 'B', type: 'B', label: 'B dwarf (comparison)', scan: scan(20000, 5.7, 14, 1, 'V', 1.0e5, -0.25, 40) },
  { key: 'F', type: 'F', label: 'F dwarf (comparison)', scan: scan(7000, 1.2, 1.4, 0, 'V', 2.6e5, 0.3, 1500) },
  { key: 'A-SG-unknown', type: 'A_BlueWhiteSuperGiant', label: 'A supergiant, T unknown', scan: scan(null, 60, 15, 2, 'Ia', 2.6e6, 0.2, 12) }
];

export function supergiantStudies(variation = 0) {
  return SUPERGIANT_STUDIES.map((study, index) => {
    const id = variation ? variation * 20 + index : index + 1;
    const address = String(900000000000000301n + BigInt(index) + (variation ? 200n : 0n));
    const body: BodyRecord = { id, name: 'Synthetic ' + study.label + (variation ? ' identity ' + variation : ''), kind: 'Star',
      scan: { StarType: study.type, ...study.scan, BodyID: id, SystemAddress: address, StarSystem: 'Synthetic batch-4 fixture', timestamp: EPOCH } };
    return { family: study.key, label: study.label, body, tree: buildHierarchy({ address, name: 'Synthetic batch-4 fixture', bodies: [body] }) };
  });
}

const orbit = (sma: number, period: number, meanAnomaly: number, parents: RawScan['Parents']) => ({
  Parents: parents, SemiMajorAxis: sma, Eccentricity: 0.03, OrbitalInclination: 5, Periapsis: 40, AscendingNode: 15,
  OrbitalPeriod: period, MeanAnomaly: meanAnomaly, timestamp: EPOCH
});
/** Synthetic mixed batch-4 system (NOT observed): a B supergiant with a close
 * A-supergiant companion, a distant F supergiant with a transiting rocky
 * planet, and a Wolf–Rayet for side-by-side wind comparison. Exercises
 * occlusion, companion-bounded environments, scale modes and time warp. */
export function supergiantSystem() {
  const study = (key: string) => SUPERGIANT_STUDIES.find(s => s.key === key)!;
  const star = (id: number, key: string, o: ReturnType<typeof orbit>): BodyRecord =>
    ({ id, name: 'Synthetic ' + study(key).label, kind: 'Star', scan: { StarType: study(key).type, ...study(key).scan, ...o } });
  const bodies: BodyRecord[] = [
    { id: 0, name: 'Synthetic barycentre', kind: 'Barycentre', scan: {} },
    star(1, 'B-SG', orbit(5e11, 4e9, 0, [{ Null: 0 }])),
    star(2, 'A-SG', orbit(8e11, 4e9, 180, [{ Null: 0 }])),
    star(3, 'F-SG', orbit(5e12, 4e10, 90, [{ Null: 0 }])),
    star(4, 'WN', orbit(9e12, 9e10, 270, [{ Null: 0 }])),
    { id: 5, name: 'Synthetic F-SG b', kind: 'Planet', scan: { PlanetClass: 'Rocky body', Radius: 6e6, ...orbit(1.4e11, 6e6, 70, [{ Star: 3 }, { Null: 0 }]) } },
    { id: 6, name: 'Synthetic B-SG b', kind: 'Planet', scan: { PlanetClass: 'Class II gas giant', Radius: 6e7, ...orbit(3e12, 3e10, 30, [{ Null: 0 }]) } }
  ];
  return buildHierarchy({ address: '900000000000000341', name: 'Synthetic batch-4 mixed system', bodies });
}
