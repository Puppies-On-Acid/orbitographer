import type { BodyRecord, RawScan, SystemSnapshot } from './types.ts';

const EPOCH = '2026-11-12T12:00:00Z';
const SYSTEM = '9007199254741999'; // intentional > Number.MAX_SAFE_INTEGER, for precision checks
function body(id: number, name: string, kind: BodyRecord['kind'], scan: RawScan): BodyRecord {
  return { id, name, kind, scan: { timestamp: EPOCH, ...scan } };
}
function orbit(a: number, period: number, e: number, inc: number,
  peri: number, node: number, anomaly: number, parents: Array<Record<string, number>>) {
  return { SemiMajorAxis: a, OrbitalPeriod: period, Eccentricity: e,
    OrbitalInclination: inc, Periapsis: peri, AscendingNode: node,
    MeanAnomaly: anomaly, Parents: parents };
}

/** Fictional demonstration system; never represent this as an actual ED discovery. */
export const DEMO_SYSTEM: SystemSnapshot = {
  address: SYSTEM,
  name: 'Asterion Reach · DEMO',
  bodies: [
    body(0, 'Asterion Barycentre', 'Barycentre', {}),
    body(1, 'Asterion Reach A', 'Star', {
      StarType: 'G', Subclass: 2, Luminosity: 'V', StellarMass: 1.1,
      AbsoluteMagnitude: 4.7, Age_MY: 4_900,
      Radius: 6.5e8, SurfaceTemperature: 5740, RotationPeriod: 2_300_000,
      ...orbit(1.2e10, 22_000_000, 0.18, 8, 55, 17, 25, [{ Null: 0 }])
    }),
    body(2, 'Asterion Reach B', 'Star', {
      StarType: 'K', Subclass: 6, Luminosity: 'V', StellarMass: 0.7,
      AbsoluteMagnitude: 6.5, Age_MY: 5_100,
      Radius: 2.8e8, SurfaceTemperature: 4210,
      // The star's Belt and its separate cluster Scan exercise both journal forms.
      Rings: [{ Name: 'Asterion Reach B A Belt',
        RingClass: 'eRingClass_Rocky', InnerRad: 7.3e8,
        OuterRad: 1.45e9, MassMT: 8.2e11 }],
      ...orbit(4.8e10, 22_000_000, 0.18, 8, 55, 17, 205, [{ Null: 0 }])
    }),
    body(3, 'Asterion Reach A 1', 'Planet', {
      PlanetClass: 'High metal content body', Radius: 4.5e6, SurfaceTemperature: 687,
      Atmosphere: 'No atmosphere', Landable: true, MassEM: 0.51,
      ...orbit(4.5e10, 5_400_000, 0.06, 2, 77, 20, 86, [{ Star: 1 }, { Null: 0 }])
    }),
    body(4, 'Asterion Reach A 2', 'Planet', {
      PlanetClass: 'Earthlike body', Radius: 6.7e6, SurfaceTemperature: 292,
      Atmosphere: 'Suitable for water-based life', AtmosphereType: 'Suitable for water-based life',
      AtmosphereComposition: [
        { Name: 'Nitrogen', Percent: 76 }, { Name: 'Oxygen', Percent: 23 },
        { Name: 'Argon', Percent: 1 }
      ],
      Composition: { Rock: 0.67, Metal: 0.32, Ice: 0.01 },
      SurfacePressure: 118_000, SurfaceGravity: 10.2,
      RotationPeriod: 91_000, AxialTilt: 0.42,
      TidalLock: false, Landable: false, Volcanism: 'No volcanism', MassEM: 1.13,
      ...orbit(1.45e11, 32_000_000, 0.09, 4, 45, 90, 105, [{ Star: 1 }, { Null: 0 }])
    }),
    body(5, 'Asterion Reach A 2 a', 'Planet', {
      PlanetClass: 'Rocky body', Radius: 1.8e6, SurfaceTemperature: 238,
      Landable: true, MassEM: 0.021, TidalLock: true,
      SurfaceGravity: 1.48, Volcanism: 'Minor Silicate Vapour Geysers',
      Materials: [{ Name: 'Iron', Percent: 18.3 }, { Name: 'Sulphur', Percent: 11.2 }],
      FSSSignals: [{ Type: '$SAA_SignalType_Geological;', Count: 3 }],
      SAAObservations: [{ BodyName: 'Asterion Reach A 2 a',
        Signals: [{ Type: '$SAA_SignalType_Geological;', Type_Localised: 'Geological', Count: 3 }],
        Genuses: [{ Genus: '$Codex_Ent_Bacterial_Genus_Name;', Genus_Localised: 'Bacterium' }]
      }],
      ...orbit(5.8e8, 1_500_000, 0.04, 19, 5, 110, 10, [{ Planet: 4 }, { Star: 1 }, { Null: 0 }])
    }),
    body(6, 'Asterion Reach A 3', 'Planet', {
      PlanetClass: 'Sudarsky class I gas giant', Radius: 6.3e7, SurfaceTemperature: 133,
      ReserveLevel: 'Pristine',
      Rings: [
        { Name: 'Asterion Reach A 3 A Ring',
          RingClass: 'eRingClass_Icy', InnerRad: 8.4e7, OuterRad: 1.28e8 },
        { Name: 'Asterion Reach A 3 B Ring',
          RingClass: 'eRingClass_Rocky', InnerRad: 1.52e8, OuterRad: 1.94e8 }
      ],
      ...orbit(7.6e11, 345_000_000, 0.2, 13, 17, 58, 278, [{ Star: 1 }, { Null: 0 }])
    }),
    body(7, 'Asterion Reach A 3 a', 'Planet', {
      PlanetClass: 'Icy body', Radius: 2.4e6, SurfaceTemperature: 74,
      Landable: true, ...orbit(3.2e9, 2_200_000, 0.08, 9, 60, 55, 87,
        [{ Planet: 6 }, { Star: 1 }, { Null: 0 }])
    }),
    body(8, 'Asterion Reach A 4', 'Planet', {
      PlanetClass: 'Ammonia world', Radius: 6.9e6, SurfaceTemperature: 182,
      Atmosphere: 'Ammonia', ...orbit(3.1e11, 104_000_000, 0.26, 22, 91, 30, 45, [{ Star: 1 }, { Null: 0 }])
    }),
    body(9, 'Asterion Reach B 1', 'Planet', {
      PlanetClass: 'Rocky ice body', Radius: 3.7e6, SurfaceTemperature: 97,
      Landable: true, ...orbit(8.4e10, 17_000_000, 0.14, 31, 14, 58, 140,
        [{ Star: 2 }, { Null: 0 }])
    }),
    body(10, 'Asterion Reach B 2', 'Planet', {
      PlanetClass: 'Gas giant with water based life', Radius: 7.6e7, SurfaceTemperature: 171,
      ...orbit(2.1e11, 68_000_000, 0.12, 6, 19, 67, 355, [{ Star: 2 }, { Null: 0 }])
    }),
    body(11, 'Asterion Reach B 2 a', 'Planet', {
      PlanetClass: 'Metal rich body', Radius: 1.3e6, SurfaceTemperature: 208,
      ...orbit(8.1e8, 2_850_000, 0.21, 38, 24, 41, 38,
        [{ Planet: 10 }, { Star: 2 }, { Null: 0 }])
    }),
    body(12, 'Asterion Reach B A Belt Cluster 1', 'Unknown', {
      ScanType: 'AutoScan', Parents: [{ Ring: 101 }, { Star: 2 }, { Null: 0 }],
      DistanceFromArrivalLS: 182.7
    })
  ]
};
