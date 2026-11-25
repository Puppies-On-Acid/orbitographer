import { buildHierarchy } from '../domain/hierarchy.ts';
import { schwarzschildRadiusMetres } from '../domain/blackHoleLens.ts';
import type { BodyRecord, RawScan } from '../domain/types.ts';

/**
 * DEV-only SYNTHETIC fixtures for M3 Priority 3 batch 2. No owner-observed
 * TTS/AeBe/H/SupermassiveBlackHole journal Scan exists in the private atlas
 * yet, so every value here is an explicitly labelled plausible test input,
 * never inserted into the journal cache and never presented as observed.
 * Black-hole radii are set to r_s(mass) only to exercise the shadow ratio.
 */
const SOLAR_RADIUS = 695_700_000;
const EPOCH = '2026-11-16T23:46:12Z';
export const YOUNG_COMPACT_STUDIES: readonly { key: string; label: string; scan: RawScan }[] = [
  { key: 'TTS', label: 'TTS class', scan: { StarType: 'TTS', Subclass: 4, Luminosity: 'V', StellarMass: 0.78, Radius: 1.62 * SOLAR_RADIUS,
    SurfaceTemperature: 4180, AbsoluteMagnitude: 5.2, Age_MY: 2, RotationPeriod: 267840, AxialTilt: 0.21 } },
  { key: 'AeBe', label: 'AeBe class', scan: { StarType: 'AeBe', Subclass: 2, Luminosity: 'V', StellarMass: 2.4, Radius: 2.5 * SOLAR_RADIUS,
    SurfaceTemperature: 9600, AbsoluteMagnitude: 1.1, Age_MY: 4, RotationPeriod: 112320, AxialTilt: -0.35 } },
  { key: 'H', label: 'H class', scan: { StarType: 'H', Subclass: 0, Luminosity: 'VII', StellarMass: 9.3,
    Radius: schwarzschildRadiusMetres(9.3), Age_MY: 412 } },
  { key: 'SupermassiveBlackHole', label: 'SupermassiveBlackHole class', scan: { StarType: 'SupermassiveBlackHole', Subclass: 0, Luminosity: 'VII',
    StellarMass: 4.1e6, Radius: schwarzschildRadiusMetres(4.1e6), Age_MY: 13000 } },
  { key: 'H-unknown', label: 'H (mass unknown)', scan: { StarType: 'H', Subclass: 0, Luminosity: 'VII', Radius: schwarzschildRadiusMetres(9.3) } }
];

export function youngCompactStudies(variation = 0) {
  return YOUNG_COMPACT_STUDIES.map((study, index) => {
    const id = variation ? variation * 10 + index : index + 1;
    const address = String(900000000000000011n + BigInt(index) + (variation ? 100n : 0n));
    const body: BodyRecord = { id, name: 'Synthetic ' + study.label + (variation ? ' identity ' + variation : ''), kind: 'Star',
      scan: { ...study.scan, BodyID: id, SystemAddress: address, StarSystem: 'Synthetic batch-2 fixture', timestamp: EPOCH } };
    return { family: study.key, label: study.label, body, tree: buildHierarchy({ address, name: 'Synthetic batch-2 fixture', bodies: [body] }) };
  });
}

const orbit = (sma: number, period: number, meanAnomaly: number, parents: RawScan['Parents']) => ({
  Parents: parents, SemiMajorAxis: sma, Eccentricity: 0.02, OrbitalInclination: 4, Periapsis: 30, AscendingNode: 10,
  OrbitalPeriod: period, MeanAnomaly: meanAnomaly, timestamp: EPOCH
});

/** Synthetic mixed system: a black hole with a close rocky companion that
 * transits in front of it, plus TTS/AeBe stars with planets whose orbits
 * bound the illustrative disks. These are NOT observed companions. */
export function youngCompactSystem() {
  const study = (key: string) => YOUNG_COMPACT_STUDIES.find(s => s.key === key)!.scan;
  const bodies: BodyRecord[] = [
    { id: 0, name: 'Synthetic barycentre', kind: 'Barycentre', scan: {} },
    { id: 1, name: 'Synthetic H', kind: 'Star', scan: { ...study('H'), ...orbit(3e10, 2e8, 0, [{ Null: 0 }]) } },
    { id: 2, name: 'Synthetic TTS', kind: 'Star', scan: { ...study('TTS'), ...orbit(4.5e10, 2.6e8, 120, [{ Null: 0 }]) } },
    { id: 3, name: 'Synthetic AeBe', kind: 'Star', scan: { ...study('AeBe'), ...orbit(6.2e10, 3.4e8, 240, [{ Null: 0 }]) } },
    { id: 4, name: 'Synthetic H rocky companion', kind: 'Planet', scan: { PlanetClass: 'Rocky body', Radius: 6.1e6, ...orbit(2.4e9, 4.2e5, 85, [{ Star: 1 }, { Null: 0 }]) } },
    { id: 5, name: 'Synthetic TTS planet', kind: 'Planet', scan: { PlanetClass: 'Icy body', Radius: 4.4e6, ...orbit(1.4e10, 2.9e6, 200, [{ Star: 2 }, { Null: 0 }]) } },
    { id: 6, name: 'Synthetic AeBe planet', kind: 'Planet', scan: { PlanetClass: 'Rocky body', Radius: 3.1e6, ...orbit(9e9, 1.2e6, 40, [{ Star: 3 }, { Null: 0 }]) } }
  ];
  return buildHierarchy({ address: '900000000000000021', name: 'Synthetic batch-2 mixed system', bodies });
}

/** Synthetic single young star with planets (and one moon) but NO stellar
 * (addresses chosen so the deterministic morphology has a disk: TTS classical,
 * AeBe spiral-shadow)
 * companion: exercises the LOG/EXAG orbit-crossing convention. Not observed. */
export function youngPlanetSystem(key: 'TTS' | 'AeBe') {
  const scan = YOUNG_COMPACT_STUDIES.find(s => s.key === key)!.scan;
  const bodies: BodyRecord[] = [
    { id: 1, name: 'Synthetic ' + key + ' host', kind: 'Star', scan: { ...scan, timestamp: EPOCH } },
    { id: 2, name: 'Synthetic ' + key + ' b', kind: 'Planet', scan: { PlanetClass: 'Rocky body', Radius: 3.4e6, ...orbit(3.2e10, 3.1e6, 20, [{ Star: 1 }]) } },
    { id: 3, name: 'Synthetic ' + key + ' c', kind: 'Planet', scan: { PlanetClass: 'Icy body', Radius: 5.2e6, ...orbit(8.5e10, 1.3e7, 140, [{ Star: 1 }]) } },
    { id: 4, name: 'Synthetic ' + key + ' d', kind: 'Planet', scan: { PlanetClass: 'Class I gas giant', Radius: 4.1e7, ...orbit(2.4e11, 6.2e7, 260, [{ Star: 1 }]) } },
    { id: 5, name: 'Synthetic ' + key + ' d moon', kind: 'Planet', scan: { PlanetClass: 'Icy body', Radius: 1.6e6, ...orbit(4e8, 4.5e5, 75, [{ Planet: 4 }, { Star: 1 }]) } }
  ];
  return buildHierarchy({ address: key === 'TTS' ? '900000000000000035' : '900000000000000039', name: 'Synthetic ' + key + ' planetary system', bodies });
}
