import type { BodyRecord, RawScan, SystemSnapshot } from '../domain/types.ts';

/**
 * DEV-only SYNTHETIC fixtures for the M3 Priority 5 Stage A atmosphere review
 * (`?atmosphere-review=1`). NOT journal observations: never in the SQLite
 * catalogue or the system picker. Two systems with identities above 2^53
 * (decimal-text addresses):
 *  - Aether Test Single: one Sun-like G star lighting airless, thin, thick,
 *    Earth-like, Water, Ammonia and methane worlds plus missing-data cases;
 *  - Aether Test Binary: a K dwarf host and a G companion, so the same kinds
 *    of world are lit by two stars of different colour from different sides.
 * Every value is a plausible journal-style number; nothing here is observed.
 */
const RSUN = 695_700_000, AU = 149_597_870_700, GM_SUN = 1.32712440018e20;
const EPOCH = '2026-11-18T00:00:00Z';
export const ATMOSPHERE_REVIEW_ADDRESS = { single: '9007199254799201', binary: '9007199254799202' } as const;
const period = (axis: number, solarMasses: number) => 2 * Math.PI * Math.sqrt(axis ** 3 / (GM_SUN * solarMasses));

type Orbit = { parents: Record<string, number>[]; axis: number; host: number; m?: number; e?: number; w?: number; p?: number };
const orbital = (o: Orbit): RawScan => ({ Parents: o.parents, SemiMajorAxis: o.axis, OrbitalPeriod: o.p ?? period(o.axis, o.host),
  Eccentricity: o.e ?? 0.01, OrbitalInclination: 1, Periapsis: o.w ?? 0, AscendingNode: 0, MeanAnomaly: o.m ?? 0, timestamp: EPOCH });
const star = (id: number, prefix: string, type: string, radii: number, temperature: number, mass: number, o: Orbit | null): BodyRecord => ({
  id, name: prefix + ' ' + type, kind: 'Star', scan: { BodyID: id, StarType: type, Subclass: 2, Luminosity: 'V', Radius: radii * RSUN,
    SurfaceTemperature: temperature, StellarMass: mass, RotationPeriod: 2.2e6, AxialTilt: 0.1, ...(o ? orbital(o) : {}) } });
const world = (id: number, prefix: string, label: string, o: Orbit, scan: RawScan): BodyRecord => ({
  id, name: prefix + ' ' + label, kind: 'Planet', scan: { BodyID: id, RotationPeriod: 86400 + id * 3600, AxialTilt: 0.41, TidalLock: false,
    Volcanism: '', Landable: false, ...orbital(o), ...scan } });

// --- Recorded-style conditions ------------------------------------------------
const EARTH: RawScan = { PlanetClass: 'Earthlike body', SurfaceTemperature: 288, SurfacePressure: 101325, Atmosphere: 'Suitable for water-based life',
  AtmosphereType: 'EarthLike', SurfaceGravity: 9.8, Radius: 6.3e6, MassEM: 0.98,
  AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 77.9 }, { Name: 'Oxygen', Percent: 21.1 }, { Name: 'Argon', Percent: 0.9 }] };
const WATER: RawScan = { PlanetClass: 'Water world', SurfaceTemperature: 292, SurfacePressure: 180000, Atmosphere: 'Carbon dioxide atmosphere',
  AtmosphereType: 'CarbonDioxide', SurfaceGravity: 9.6, Radius: 6.2e6, AtmosphereComposition: [{ Name: 'CarbonDioxide', Percent: 92 }, { Name: 'Nitrogen', Percent: 8 }] };
const AMMONIA: RawScan = { PlanetClass: 'Ammonia world', SurfaceTemperature: 230, SurfacePressure: 160000, Atmosphere: 'Ammonia atmosphere',
  AtmosphereType: 'Ammonia', SurfaceGravity: 8.4, Radius: 6.0e6, AtmosphereComposition: [{ Name: 'Ammonia', Percent: 96 }, { Name: 'Nitrogen', Percent: 4 }] };
const METHANE: RawScan = { PlanetClass: 'Icy body', SurfaceTemperature: 94, SurfacePressure: 146700, Atmosphere: 'Thick methane atmosphere',
  AtmosphereType: 'Methane', SurfaceGravity: 1.35, Radius: 2.6e6, Landable: false,
  AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 95 }, { Name: 'Methane', Percent: 5 }] };
const AIRLESS: RawScan = { PlanetClass: 'Rocky body', SurfaceTemperature: 330, SurfacePressure: 0, Atmosphere: '', AtmosphereType: 'None',
  SurfaceGravity: 3.1, Radius: 2.6e6, Landable: true };
const THIN_N2: RawScan = { PlanetClass: 'Icy body', SurfaceTemperature: 85, SurfacePressure: 2000, Atmosphere: 'Thin nitrogen atmosphere',
  AtmosphereType: 'Nitrogen', SurfaceGravity: 1.2, Radius: 2.0e6, Landable: true, AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 99 }, { Name: 'Methane', Percent: 1 }] };
const THIN_CO2: RawScan = { PlanetClass: 'High metal content body', SurfaceTemperature: 230, SurfacePressure: 650, Atmosphere: 'Thin carbon dioxide atmosphere',
  AtmosphereType: 'CarbonDioxide', SurfaceGravity: 3.7, Radius: 3.4e6, Landable: true, AtmosphereComposition: [{ Name: 'CarbonDioxide', Percent: 95 }, { Name: 'Nitrogen', Percent: 3 }, { Name: 'Argon', Percent: 2 }] };
const THICK_CO2: RawScan = { PlanetClass: 'Water world', SurfaceTemperature: 735, SurfacePressure: 9.2e6, Atmosphere: 'Hot thick carbon dioxide atmosphere',
  AtmosphereType: 'CarbonDioxide', SurfaceGravity: 8.9, Radius: 6.05e6, AtmosphereComposition: [{ Name: 'CarbonDioxide', Percent: 96.5 }, { Name: 'Nitrogen', Percent: 3.5 }] };

export function atmosphereReviewSingle(): SystemSnapshot {
  const prefix = 'Aether Test', s = [{ Star: 1 }];
  const at = (axisAu: number, m: number): Orbit => ({ parents: s, axis: axisAu * AU, host: 1, m });
  return { address: ATMOSPHERE_REVIEW_ADDRESS.single, name: 'Aether Test Single · SYNTHETIC', bodies: [
    star(1, prefix, 'G', 1, 5772, 1, null),
    world(10, prefix, 'Rocky airless', at(0.7, 20), AIRLESS),
    world(11, prefix, 'Icy thin N2', at(6, 80), THIN_N2),
    world(12, prefix, 'HMC thin CO2', at(1.5, 140), THIN_CO2),
    world(13, prefix, 'WW hot thick CO2', at(0.72, 200), THICK_CO2),
    world(20, prefix, 'ELW 1 atm', at(1.0, 260), EARTH),
    world(21, prefix, 'WW CO2 1.8 atm', at(1.1, 300), WATER),
    world(22, prefix, 'AW 1.6 atm', at(2.2, 340), AMMONIA),
    world(23, prefix, 'Icy thick CH4/N2', at(9.5, 10), METHANE),
    // The Priority 4 liquid-ammonia review conditions (225 K, 4 atm).
    world(24, prefix, 'AW 4 atm', at(2.4, 20), { ...AMMONIA, SurfaceTemperature: 225, SurfacePressure: 400000 }),
    world(30, prefix, 'AW P not recorded', at(2.0, 50), { ...AMMONIA, SurfacePressure: undefined }),
    world(31, prefix, 'ELW g from mass', at(0.95, 110), { ...EARTH, SurfaceGravity: undefined }),
    world(32, prefix, 'ELW composition from type', at(1.05, 170), { ...EARTH, AtmosphereComposition: undefined }),
    world(33, prefix, 'Rocky atmosphere unrecorded', at(0.8, 230), { PlanetClass: 'Rocky body', SurfaceTemperature: 310, Radius: 2.4e6, SurfaceGravity: 2.9 }),
    ...[.1,1,5,10000].map((pressure,i)=>world(50+i,prefix,'Correction CO2 '+pressure+' atm',at(1,20+i*40),{
      PlanetClass:'High metal content body',Radius:6e6,SurfaceTemperature:500,SurfaceGravity:10,SurfacePressure:pressure*101325,
      Atmosphere:'Carbon dioxide atmosphere',AtmosphereType:'CarbonDioxide',AtmosphereComposition:[{Name:'CarbonDioxide',Percent:100}]
    })),
    ...[['Nitrogen','Rocky body'],['Methane','Icy body'],['Water','Rocky ice body'],['SulphurDioxide','Metal rich body']].map(([gas,klass],i)=>
      world(54+i,prefix,'Correction '+gas+' 5 atm',at(1,180+i*40),{
        PlanetClass:klass,Radius:6e6,SurfaceTemperature:500,SurfaceGravity:10,SurfacePressure:5*101325,
        Atmosphere:gas+' atmosphere',AtmosphereType:gas,AtmosphereComposition:[{Name:gas,Percent:100}]
      }))
  ] };
}

export function atmosphereReviewChemistry(): SystemSnapshot {
  const prefix = 'Chemistry Test';
  const at = (axisAu: number, m: number): Orbit => ({ parents: [{ Star: 1 }], axis: axisAu * AU, host: 1, m });
  return { address: '9007199254799203', name: 'Chemistry Test · SYNTHETIC', bodies: [
    star(1, prefix, 'G', 1, 5772, 1, null),
    ...[
      ['Cold methane', 'Icy body', 118, 50_000, 1.4, { Methane: 92, Nitrogen: 8 }],
      ['Rocky CO₂ frost', 'Rocky body', 184, 3900, 2.5, { CarbonDioxide: 100 }],
      ['Cool steam', 'Rocky ice body', 350, 2200, 5, { Water: 80, Nitrogen: 20 }],
      ['Ammonia', 'High metal content body', 289, 90_000, 8, { Ammonia: 85, Nitrogen: 15 }],
      ['SO₂', 'Metal rich body', 365, 210_000, 10, { SulphurDioxide: 100 }],
      ['Silicate at 9,000 atm', 'Metal rich body', 3450, 911_925_000, 18, { Silicates: 93, Iron: 7 }],
      ['N₂/CH₄/NH₃ at 22 atm', 'Rocky ice body', 305, 2_229_150, 8, { Nitrogen: 74, Methane: 23, Ammonia: 3 }],
      ['Light gases', 'High metal content body', 48, 32_000, 21, { Helium: 80, Hydrogen: 19, Neon: 1 }]
    ].map(([name, klass, temperature, pressure, gravity, gases], i) => world(60 + i, prefix, String(name), at(.9 + .09 * i, 20 + i * 39), {
      PlanetClass: klass, Radius: 5.2e6, AtmosphereType: 'WaterRich', RotationPeriod: 18_000 + i * 23_000,
      SurfaceTemperature: temperature, SurfacePressure: pressure, SurfaceGravity: gravity,
      AtmosphereComposition: Object.entries(gases as Record<string, number>).map(([Name, Percent]) => ({ Name, Percent }))
    }))
  ] };
}

/** K-dwarf host with a G companion 1.4 AU away: worlds orbiting the K star at
 * 0.25-0.5 AU receive more light from their host than from the companion.
 * Orbital phases are chosen so that, at the review epoch, the two stars
 * light each world from ~100 degrees apart (two separate terminators). */
export function atmosphereReviewBinary(): SystemSnapshot {
  const prefix = 'Aether Test Binary', root = [{ Null: 0 }];
  const separation = 1.4 * AU, mK = 0.75, mG = 1.0, p = period(separation, mK + mG);
  const host = [{ Star: 2 }, ...root];
  const at = (axisAu: number, m: number): Orbit => ({ parents: host, axis: axisAu * AU, host: mK, m });
  return { address: ATMOSPHERE_REVIEW_ADDRESS.binary, name: 'Aether Test Binary · SYNTHETIC', bodies: [
    { id: 0, name: prefix + ' Barycentre', kind: 'Barycentre', scan: {} },
    star(1, prefix, 'G', 1, 5772, mG, { parents: root, axis: separation * mK / (mK + mG), host: mK + mG, p, w: 0, m: 30 }),
    star(2, prefix, 'K', 0.75, 4400, mK, { parents: root, axis: separation * mG / (mK + mG), host: mK + mG, p, w: 180, m: 30 }),
    world(40, prefix, 'ELW 1 atm', at(0.33, 95), EARTH),
    world(41, prefix, 'WW CO2 1.8 atm', at(0.36, 330), WATER),
    world(42, prefix, 'Icy thin N2', at(0.5, 90), THIN_N2),
    world(43, prefix, 'Rocky airless', at(0.25, 320), AIRLESS)
  ] };
}

/** [BodyID, caption]; `system` picks the fixture. */
export interface AtmosphereReviewGroup { key: string; label: string; system: 'single' | 'binary' | 'chemistry'; description: string; bodies: [number, string][] }
export const ATMOSPHERE_REVIEW_GROUPS: readonly AtmosphereReviewGroup[] = [
  { key: 'chemistry-cold', label: 'Chemistry: cold & temperate', system: 'chemistry',
    description: 'Synthetic phase-eligibility controls. Methane cells, CO₂ frost, water convection and ammonia bands use one illustrative deck each when the profile supports it.',
    bodies: [[60, 'Cold methane'], [61, 'Rocky CO₂ frost'], [62, 'Cool steam'], [63, 'Ammonia']] },
  { key: 'chemistry-hot', label: 'Chemistry: hot & unresolved', system: 'chemistry',
    description: 'Synthetic SO₂, extreme silicates, a mixed 22-atm atmosphere and a clear light-gas control.',
    bodies: [[64, 'SO₂'], [65, 'Silicate at 9,000 atm'], [66, 'N₂/CH₄/NH₃ at 22 atm'], [67, 'Light gases']] },
  { key:'correction-pressure',label:'Corrections: CO2 pressure',system:'single',description:'SYNTHETIC HMC controls at identical gravity, temperature, material inputs and 1 AU: 0.1, 1, 5 and 10,000 atm CO2 gas. No measured aerosol/cloud deck.',
    bodies:[[50,'HMC CO2 0.1 atm'],[51,'HMC CO2 1 atm'],[52,'HMC CO2 5 atm'],[53,'HMC CO2 10,000 atm']] },
  { key:'correction-composition',label:'Corrections: compositions',system:'single',description:'SYNTHETIC equal-pressure/equal-gravity/equal-temperature gas columns across four terrestrial classes: N2, CH4, H2O vapour and SO2. Gas optics are separate from unmeasured aerosols.',
    bodies:[[54,'Rocky N2 5 atm'],[55,'Icy CH4 5 atm'],[56,'Rocky ice H2O 5 atm'],[57,'Metal rich SO2 5 atm']] },
  { key: 'columns', label: 'Airless · thin · thick', system: 'single',
    description: 'Airless control; thin N2 (2 kPa) and CO2 (650 Pa) gas columns; dense CO2 (91 atm). Gas extinction is computed independently of a restrained unmeasured aerosol background.',
    bodies: [[10, 'Rocky airless'], [11, 'Icy thin N₂ 2 kPa'], [12, 'HMC thin CO₂ 650 Pa'], [13, 'WW hot thick CO₂ 91 atm']] },
  { key: 'classes', label: 'Earth-like · Water · Ammonia', system: 'single',
    description: 'Earth-like 1 atm N2/O2; Water world 1.8 atm CO2; Ammonia world 1.6 atm NH3; icy N2/CH4. Composition sets gas scattering/absorption; tan/orange opaque aerosols are not inferred from gas names.',
    bodies: [[20, 'ELW 1 atm'], [21, 'WW CO₂ 1.8 atm'], [22, 'AW NH₃ 1.6 atm'], [23, 'Icy thick N₂/CH₄']] },
  { key: 'refine', label: 'Refinement (AW · WW · CO₂)', system: 'single',
    description: 'Previous round-2 conditions retained as gas-column controls: NH3 1.6/4 atm, CO2 1.8/91 atm. Acid/chromophore aerosols and opaque condensed cloud decks are not established by these recorded gas fields.',
    bodies: [[22, 'AW NH₃ 1.6 atm'], [24, 'AW NH₃ 4 atm'], [21, 'WW CO₂ 1.8 atm'], [13, 'WW hot thick CO₂ 91 atm']] },
  { key: 'binary', label: 'Multi-star', system: 'binary',
    description: 'K-dwarf host + G companion: each star is attenuated and scattered independently from its own direction and colour. Airless control included.',
    bodies: [[40, 'ELW (K host + G)'], [41, 'WW (K host + G)'], [42, 'Icy thin N₂ (K + G)'], [43, 'Rocky airless (K + G)']] },
  { key: 'provenance', label: 'Missing data', system: 'single',
    description: 'Pressure not recorded (ILLUSTRATIVE column, labelled); gravity derived from MassEM + Radius; composition assumed from the recorded type; atmosphere type not recorded (nothing drawn).',
    bodies: [[30, 'AW pressure not recorded'], [31, 'ELW g from MassEM/Radius'], [32, 'ELW composition from type'], [33, 'Rocky atmosphere unrecorded']] }
];
