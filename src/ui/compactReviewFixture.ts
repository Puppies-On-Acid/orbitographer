import { buildHierarchy } from '../domain/hierarchy.ts';
import type { BodyRecord, RawScan } from '../domain/types.ts';

/**
 * DEV-only SYNTHETIC fixtures for M3 Priority 3 batch 6 (O stars and the
 * fifteen white-dwarf literals). No owner-observed Scan or screenshot exists
 * for these codes: every value is a labelled plausible test input, never
 * written to the journal cache and never presented as observed. Three study
 * sets of at most eight cards keep WebGL contexts bounded:
 *  - `o`: O beside B dwarf, B supergiant, WN and WO comparisons and a DO;
 *  - `wd1`: hydrogen/helium/featureless at matched temperatures, hot DO,
 *    DQ beside a Carbon giant, metal-polluted DAZ, neutron-star comparison;
 *  - `wd2`: the four pulsator-class codes and the remaining literals,
 *    including a missing-temperature white dwarf.
 */
const SOLAR_RADIUS = 695_700_000;
const EPOCH = '2026-11-16T23:46:12Z';
const scan = (T: number | null, R: number, M: number, Subclass: number, Luminosity: string, RotationPeriod: number, AxialTilt: number): RawScan => {
  const out: RawScan = { Radius: R, StellarMass: M, Subclass, Luminosity, RotationPeriod, AxialTilt, Age_MY: 400 };
  if (T !== null) out.SurfaceTemperature = T;
  return out;
};
/** Radius in solar radii for ordinary stars, metres for compact ones. */
const sun = (r: number) => r * SOLAR_RADIUS;
type Study = { key: string; type: string; label: string; scan: RawScan };
export const COMPACT_STUDY_SETS: Readonly<Record<'o' | 'wd1' | 'wd2', readonly Study[]>> = {
  o: [
    { key: 'O', type: 'O', label: 'O star', scan: scan(41000, sun(9.5), 32, 6, 'V', 3.1e5, 0.2) },
    { key: 'O-cool', type: 'O', label: 'O star, cooler', scan: scan(31000, sun(14), 24, 9, 'III', -4.2e5, 0.35) },
    { key: 'B', type: 'B', label: 'B dwarf (comparison)', scan: scan(22000, sun(5.7), 14, 1, 'V', 1.0e5, 0.2) },
    { key: 'B-SG', type: 'B_BlueWhiteSuperGiant', label: 'B supergiant (comparison)', scan: scan(20000, sun(40), 18, 1, 'Ia', 1.7e6, -0.25) },
    { key: 'WN', type: 'WN', label: 'WN (comparison)', scan: scan(60000, sun(2.6), 18, 6, 'VII', 2.1e5, 0.2) },
    { key: 'WO', type: 'WO', label: 'WO (comparison)', scan: scan(150000, sun(0.8), 15, 2, 'VII', 2.6e5, 0.1) },
    { key: 'DO', type: 'DO', label: 'DO white dwarf (not O)', scan: scan(90000, 1.2e7, 0.6, 1, 'VII', 4800, 0.2) },
    { key: 'O-unknown', type: 'O', label: 'O star, T unknown', scan: scan(null, sun(9.5), 32, 6, 'V', 3.1e5, 0.2) }
  ],
  wd1: [
    { key: 'DA-hot', type: 'DA', label: 'DA hot', scan: scan(32000, 9.0e6, 0.62, 2, 'VII', 2100, 0.2) },
    { key: 'DA', type: 'DA', label: 'DA 16000 K', scan: scan(16000, 8.7e6, 0.6, 3, 'VII', 5400, 0.3) },
    { key: 'DB', type: 'DB', label: 'DB 16000 K', scan: scan(16000, 8.6e6, 0.62, 3, 'VII', -3900, 0.1) },
    { key: 'DC', type: 'DC', label: 'DC 6000 K', scan: scan(6000, 8.2e6, 0.66, 8, 'VII', 42000, 0.4) },
    { key: 'DA-cool', type: 'DA', label: 'DA 6000 K', scan: scan(6000, 8.3e6, 0.64, 8, 'VII', 36000, 0.2) },
    { key: 'DQ', type: 'DQ', label: 'DQ 9000 K', scan: scan(9000, 8.0e6, 0.68, 6, 'VII', 2700, 0.25) },
    { key: 'C', type: 'C', label: 'Carbon giant (comparison)', scan: scan(3000, sun(200), 2.2, 5, 'III', 3.3e8, 0.25) },
    { key: 'N', type: 'N', label: 'Neutron star (comparison)', scan: scan(800000, 11000, 1.4, 0, 'VII', 1.5, 0.1) }
  ],
  wd2: [
    { key: 'DAV', type: 'DAV', label: 'DAV pulsator class', scan: scan(11800, 8.8e6, 0.6, 4, 'VII', 6800, 0.2) },
    { key: 'DBV', type: 'DBV', label: 'DBV pulsator class', scan: scan(25000, 8.9e6, 0.6, 2, 'VII', -2600, 0.3) },
    { key: 'DOV', type: 'DOV', label: 'DOV pulsator class', scan: scan(140000, 1.6e7, 0.56, 0, 'VII', 4200, 0.15) },
    { key: 'DCV', type: 'DCV', label: 'DCV variable class', scan: scan(5200, 8.1e6, 0.7, 9, 'VII', 54000, 0.35) },
    { key: 'DAZ', type: 'DAZ', label: 'DAZ metal-polluted', scan: scan(14000, 8.6e6, 0.61, 4, 'VII', 4400, 0.2) },
    { key: 'DAB', type: 'DAB', label: 'DAB', scan: scan(20000, 8.8e6, 0.6, 2, 'VII', 3600, 0.2) },
    { key: 'DAO', type: 'DAO', label: 'DAO', scan: scan(60000, 1.0e7, 0.58, 1, 'VII', 5000, 0.2) },
    { key: 'DX-unknown', type: 'DX', label: 'DX, T unknown', scan: scan(null, 8.4e6, 0.6, 5, 'VII', 7000, 0.2) }
  ]
};

export function compactStudies(set: keyof typeof COMPACT_STUDY_SETS, variation = 0) {
  return COMPACT_STUDY_SETS[set].map((study, index) => {
    const id = variation ? variation * 20 + index : index + 1;
    const address = String(900000000000000801n + BigInt(index) + BigInt(set === 'o' ? 0 : set === 'wd1' ? 20 : 40) + (variation ? 200n : 0n));
    const body: BodyRecord = { id, name: 'Synthetic ' + study.label + (variation ? ' identity ' + variation : ''), kind: 'Star',
      scan: { StarType: study.type, ...study.scan, BodyID: id, SystemAddress: address, StarSystem: 'Synthetic batch-6 fixture', timestamp: EPOCH } };
    return { family: study.key, label: study.label, body, tree: buildHierarchy({ address, name: 'Synthetic batch-6 fixture', bodies: [body] }) };
  });
}

const orbit = (sma: number, period: number, meanAnomaly: number, parents: RawScan['Parents'], inclination = 5) => ({
  Parents: parents, SemiMajorAxis: sma, Eccentricity: 0.03, OrbitalInclination: inclination, Periapsis: 40, AscendingNode: 15,
  OrbitalPeriod: period, MeanAnomaly: meanAnomaly, timestamp: EPOCH
});
/** Synthetic mixed systems (NOT observed). `o`: an O star with a B companion
 * (wind room bounded by the companion) and a transiting planet. White-dwarf
 * sets: a close DA + DB pair, a distant variable white dwarf, an Earth-sized
 * transiting planet (occlusion of a planet-sized star) and a neutron star. */
export function compactSystem(set: keyof typeof COMPACT_STUDY_SETS) {
  const find = (key: string) => [...COMPACT_STUDY_SETS.o, ...COMPACT_STUDY_SETS.wd1, ...COMPACT_STUDY_SETS.wd2].find(s => s.key === key)!;
  const star = (id: number, key: string, o: ReturnType<typeof orbit>): BodyRecord =>
    ({ id, name: 'Synthetic ' + find(key).label, kind: 'Star', scan: { StarType: find(key).type, ...find(key).scan, ...o } });
  const bodies: BodyRecord[] = set === 'o' ? [
    { id: 0, name: 'Synthetic barycentre', kind: 'Barycentre', scan: {} },
    star(1, 'O', orbit(2.2e11, 1.6e7, 0, [{ Null: 0 }])),
    star(2, 'B', orbit(5.0e11, 1.6e7, 180, [{ Null: 0 }])),
    { id: 3, name: 'Synthetic O b', kind: 'Planet', scan: { PlanetClass: 'Class I gas giant', Radius: 7e7, ...orbit(6e12, 1.5e9, 70, [{ Null: 0 }], 0.5) } },
    { id: 4, name: 'Synthetic O c', kind: 'Planet', scan: { PlanetClass: 'Rocky body', Radius: 5e6, ...orbit(1.4e13, 5e9, 200, [{ Null: 0 }]) } }
  ] : [
    { id: 0, name: 'Synthetic barycentre', kind: 'Barycentre', scan: {} },
    star(1, 'DA', orbit(1.0e9, 9000, 0, [{ Null: 0 }])),
    star(2, 'DB', orbit(1.0e9, 9000, 180, [{ Null: 0 }])),
    star(3, set === 'wd1' ? 'DQ' : 'DAV', orbit(6e11, 5e7, 90, [{ Null: 0 }])),
    star(4, 'N', orbit(1.5e12, 2e8, 270, [{ Null: 0 }])),
    { id: 5, name: 'Synthetic WD b', kind: 'Planet', scan: { PlanetClass: 'Rocky body', Radius: 6.4e6, ...orbit(6e10, 4.5e6, 30, [{ Null: 0 }], 0.2) } },
    { id: 6, name: 'Synthetic WD c', kind: 'Planet', scan: { PlanetClass: 'Icy body', Radius: 3e6, ...orbit(3e12, 1e9, 120, [{ Null: 0 }]) } }
  ];
  return buildHierarchy({ address: set === 'o' ? '900000000000000861' : '900000000000000862', name: 'Synthetic batch-6 mixed system (' + set + ')', bodies });
}
