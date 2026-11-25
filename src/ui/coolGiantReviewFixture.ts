import { buildHierarchy } from '../domain/hierarchy.ts';
import type { BodyRecord, RawScan } from '../domain/types.ts';

/**
 * DEV-only SYNTHETIC fixtures for M3 Priority 3 batch 5 (K/M giants and red
 * supergiants). No owner-observed Scan or screenshot exists for these
 * literals: every value is a labelled plausible test input, never written to
 * the journal cache and never presented as observed. Each giant sits beside
 * an ordinary dwarf of the SAME recorded temperature (so differences come
 * from the material, not the colour input), plus S-type and Carbon molecular
 * comparisons and a missing-temperature red supergiant. Values are examples,
 * not Arcturus/R Doradus/Betelgeuse/Antares measurements.
 */
const SOLAR_RADIUS = 695_700_000;
const EPOCH = '2026-11-16T23:46:12Z';
const scan = (T: number | null, R: number, M: number, Subclass: number, Luminosity: string, RotationPeriod: number, AxialTilt: number, Age_MY: number): RawScan => {
  const out: RawScan = { Radius: R * SOLAR_RADIUS, StellarMass: M, Subclass, Luminosity, RotationPeriod, AxialTilt, Age_MY };
  if (T !== null) out.SurfaceTemperature = T;
  return out;
};
export const COOL_GIANT_STUDIES: readonly { key: string; type: string; label: string; scan: RawScan }[] = [
  { key: 'K-G', type: 'K_OrangeGiant', label: 'K orange giant', scan: scan(4300, 22, 1.3, 1, 'III', 5.2e7, 0.2, 4200) },
  { key: 'M-G', type: 'M_RedGiant', label: 'M red giant', scan: scan(3500, 90, 1.6, 3, 'III', 2.1e8, -0.3, 2600) },
  { key: 'M-RSG', type: 'M_RedSuperGiant', label: 'M red supergiant', scan: scan(3600, 700, 16, 2, 'Iab', -9.5e8, 0.35, 11) },
  { key: 'K', type: 'K', label: 'K dwarf (comparison)', scan: scan(4300, 0.7, 0.7, 5, 'V', 3.1e6, 0.2, 5000) },
  { key: 'M', type: 'M', label: 'M dwarf (comparison)', scan: scan(3500, 0.5, 0.5, 1, 'V', 2.4e6, -0.3, 6000) },
  { key: 'MS', type: 'MS', label: 'MS S-type (comparison)', scan: scan(3500, 120, 1.8, 4, 'III', 2.5e8, 0.1, 1800) },
  { key: 'C', type: 'C', label: 'Carbon star (comparison)', scan: scan(3000, 200, 2.2, 5, 'III', 3.3e8, 0.25, 1200) },
  { key: 'M-RSG-unknown', type: 'M_RedSuperGiant', label: 'M red supergiant, T unknown', scan: scan(null, 700, 16, 2, 'Iab', -9.5e8, 0.35, 11) }
];

export function coolGiantStudies(variation = 0) {
  return COOL_GIANT_STUDIES.map((study, index) => {
    const id = variation ? variation * 20 + index : index + 1;
    const address = String(900000000000000691n + BigInt(index) + (variation ? 200n : 0n));
    const body: BodyRecord = { id, name: 'Synthetic ' + study.label + (variation ? ' identity ' + variation : ''), kind: 'Star',
      scan: { StarType: study.type, ...study.scan, BodyID: id, SystemAddress: address, StarSystem: 'Synthetic batch-5 fixture', timestamp: EPOCH } };
    return { family: study.key, label: study.label, body, tree: buildHierarchy({ address, name: 'Synthetic batch-5 fixture', bodies: [body] }) };
  });
}

const orbit = (sma: number, period: number, meanAnomaly: number, parents: RawScan['Parents']) => ({
  Parents: parents, SemiMajorAxis: sma, Eccentricity: 0.03, OrbitalInclination: 5, Periapsis: 40, AscendingNode: 15,
  OrbitalPeriod: period, MeanAnomaly: meanAnomaly, timestamp: EPOCH
});
/** Synthetic mixed batch-5 system (NOT observed): a red supergiant with a
 * fairly close M-giant companion, a distant K giant with a transiting rocky
 * planet, an MS S-type for molecular comparison and an outer gas giant.
 * Exercises occlusion, companion-bounded environments, the very large REAL
 * radius, scale modes and time warp. A stress case, not a typical system. */
export function coolGiantSystem() {
  const study = (key: string) => COOL_GIANT_STUDIES.find(s => s.key === key)!;
  const star = (id: number, key: string, o: ReturnType<typeof orbit>): BodyRecord =>
    ({ id, name: 'Synthetic ' + study(key).label, kind: 'Star', scan: { StarType: study(key).type, ...study(key).scan, ...o } });
  const bodies: BodyRecord[] = [
    { id: 0, name: 'Synthetic barycentre', kind: 'Barycentre', scan: {} },
    star(1, 'M-RSG', orbit(1.2e12, 9e9, 0, [{ Null: 0 }])),
    star(2, 'M-G', orbit(1.1e13, 9e9, 180, [{ Null: 0 }])),
    star(3, 'K-G', orbit(4e13, 2e11, 90, [{ Null: 0 }])),
    star(4, 'MS', orbit(8e13, 5e11, 270, [{ Null: 0 }])),
    { id: 5, name: 'Synthetic K giant b', kind: 'Planet', scan: { PlanetClass: 'Rocky body', Radius: 6e6, ...orbit(2e11, 1.2e7, 70, [{ Star: 3 }, { Null: 0 }]) } },
    { id: 6, name: 'Synthetic outer giant', kind: 'Planet', scan: { PlanetClass: 'Class I gas giant', Radius: 6e7, ...orbit(1.4e14, 1.2e12, 30, [{ Null: 0 }]) } }
  ];
  return buildHierarchy({ address: '900000000000000441', name: 'Synthetic batch-5 mixed system', bodies });
}
