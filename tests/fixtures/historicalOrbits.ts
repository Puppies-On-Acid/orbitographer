import type { BodyRecord, RawScan, SystemSnapshot } from '../../src/domain/types.ts';

export const HISTORICAL_EPOCH = '2021-01-18T12:00:00Z';

export function fullOrbit(parents: RawScan['Parents'], axis: number): RawScan {
  return {
    Parents: parents, SemiMajorAxis: axis, Eccentricity: 0.08, OrbitalInclination: 5,
    Periapsis: 23, AscendingNode: 47, MeanAnomaly: 31, OrbitalPeriod: 86400, timestamp: HISTORICAL_EPOCH
  };
}

export function body(id: number, name: string, kind: BodyRecord['kind'], scan: RawScan): BodyRecord {
  return { id, name, kind, scan: { BodyID: id, ...scan } };
}

/** Chraufao NC-D b42-1 ancestry and orbital-field availability with synthetic measurements. */
export function historicalSystem(): SystemSnapshot {
  const name = 'Synthetic Historical Binary';
  return {
    name, address: '2816828975465',
    bodies: [17, 18, 20, 21, 22, 23].map((id, index) => {
      const Parents = [...(index < 4 ? [{ Null: index < 2 ? 16 : 19 }] : []), { Star: 2 }, { Null: 0 }];
      return body(id, name + ' B ' + (index + 1), 'Planet', {
        PlanetClass: 'High metal content body', Radius: 3.5e6, SurfaceTemperature: 310,
        Landable: true, Atmosphere: 'thin carbon dioxide atmosphere',
        Parents, SemiMajorAxis: (1 + index * 0.75) * 1e10, Eccentricity: 0.08,
        OrbitalInclination: 5, Periapsis: 23, OrbitalPeriod: 86400 * (index + 1), timestamp: HISTORICAL_EPOCH,
        ...(index === 0 ? { Rings: [
          { Name: name + ' B 1 A Ring', RingClass: 'eRingClass_Rocky', MassMT: 1e8, InnerRad: 7e6, OuterRad: 9e6 },
          { Name: name + ' B 1 A Belt', RingClass: 'eRingClass_Metalic', MassMT: 1e8, InnerRad: 1.1e7, OuterRad: 1.6e7 }
        ] } : {})
      });
    })
  };
}

export function mixedSystem(): SystemSnapshot {
  const name = 'Synthetic Mixed';
  return {
    name, address: '9007199254740993',
    bodies: [
      body(0, name, 'Star', { StarType: 'K', Radius: 5e8, SurfaceTemperature: 4800, StellarMass: 0.7 }),
      body(1, name + ' 1', 'Planet', { ...fullOrbit([{ Star: 0 }], 2e10), PlanetClass: 'Rocky body', Radius: 3e6 }),
      body(2, name + ' 2', 'Planet', { ...fullOrbit([{ Star: 0 }], 6e10), AscendingNode: null, MeanAnomaly: null, PlanetClass: 'Rocky body', Radius: 3e6 }),
      body(3, name + ' 2 a', 'Planet', { ...fullOrbit([{ Planet: 2 }, { Star: 0 }], 4e8), PlanetClass: 'Rocky body', Radius: 1e6 })
    ]
  };
}
