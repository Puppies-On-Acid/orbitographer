import { DEMO_SYSTEM } from './demo.ts';
import { tidalLanternDemo } from './binaryDemo.ts';
import { syzygyVeilDemo } from './eclipseDemo.ts';
import { bandedChoirDemo } from './gasDemo.ts';
import type { BodyRecord, RawScan, SystemSnapshot } from './types.ts';

/**
 * Explicitly SYNTHETIC, in-app visual QA systems. These are not game
 * discoveries or journal scans and are NEVER inserted into the SQLite catalog.
 * Only the selected system's renderer is mounted; the snapshots contain no
 * images, shaders or GPU allocations.
 *
 * Catalogue completeness is checked by tests/demoGallery.test.ts. Include only
 * StarType literals with implemented renderers (all 49 since batch 6). The A/B/F supergiants (batch 4) have their own
 * lightweight demo, Lucent Crown, rather than crowding an existing system:
 * EXAG giants are 4.6 scene units, so a fourth group of large stars beside
 * Pelagic's would overlap like Ember's. The K/M giants and red supergiant
 * (batch 5) likewise have their own compact demo, Vermilion Reach. Batch 6
 * adds Cobalt Throne (an O star with a B companion) and splits the fifteen
 * white dwarfs into two compact systems: Pale Lanterns (the hydrogen-line
 * family D/DA/DAB/DAO/DAZ/DAV) and Ash Meridian (DB/DBZ/DBV/DO/DOV/DQ/DC/
 * DCV/DX). White dwarfs carry no environment of any kind.
 *
 * Curated identities: appearance (including the optional illustrative
 * environment morphology) is a deterministic function of (SystemAddress,
 * BodyID). Body IDs below are CHOSEN so each demo shows a representative
 * environment, while legitimate star-only / no-dust variants are kept
 * elsewhere. The expected morphologies are pinned by tests.
 *
 * Layout: an illustrative environment needs display room inside the nearest
 * child orbit and away from other stars. Representative stars therefore form
 * a true two-body pair with the rest of the system (same period, opposite
 * phase, axes in inverse mass ratio), so the separation never collapses as
 * time runs. Crowded non-representative stars may legitimately report
 * "no room" at EXAG size; the UI states that cause.
 */
const EPOCH = '2026-11-17T12:00:00Z';
const SOLAR_RADIUS = 695_700_000;
const SOLAR_GM = 1.32712440018e20;
/** Lucent Crown triangle side (m) and world orbits as multiples of it. */
const LUCENT_SIDE = 4e12;
const LUCENT_WORLDS = [1.6, 2.2, 3] as const;
/** Vermilion Reach triangle side (m): the red supergiant's REAL radius is
 * about 3 AU, so its triangle is wider than Lucent Crown's. */
const VERMILION_SIDE = 8e12;
const ADDRESSES = [
  '9007199254742999', '9007199254743999',
  '9007199254744999', '9007199254745999', '9007199254746999', '9007199254747999',
  '9007199254748999', '9007199254749999', '9007199254750999'
] as const;

type StellarSpec = { temperature: number; solarRadii: number; solarMass: number; subclass?: number; luminosity?: string };
const STARS: Readonly<Record<string, StellarSpec>> = {
  A: { temperature: 9300, solarRadii: 1.8, solarMass: 2.0, subclass: 0, luminosity: 'V' },
  F: { temperature: 7100, solarRadii: 1.2, solarMass: 1.4, subclass: 2, luminosity: 'V' },
  N: { temperature: 8_273_001, solarRadii: 0.000016, solarMass: 1.5, luminosity: 'VII' },
  L: { temperature: 1974, solarRadii: 0.10, solarMass: 0.070, subclass: 0, luminosity: 'V' },
  T: { temperature: 1273, solarRadii: 0.095, solarMass: 0.045, subclass: 0, luminosity: 'V' },
  Y: { temperature: 632, solarRadii: 0.09, solarMass: 0.018, subclass: 0, luminosity: 'V' },
  MS: { temperature: 3150, solarRadii: 140, solarMass: 1.6, luminosity: 'III' },
  S: { temperature: 3350, solarRadii: 120, solarMass: 1.8, luminosity: 'III' },
  CS: { temperature: 3050, solarRadii: 160, solarMass: 1.7, luminosity: 'III' },
  C: { temperature: 2850, solarRadii: 210, solarMass: 2.1, luminosity: 'III' },
  CN: { temperature: 2600, solarRadii: 260, solarMass: 2.4, luminosity: 'III' },
  CJ: { temperature: 2750, solarRadii: 230, solarMass: 2.0, luminosity: 'III' },
  CH: { temperature: 4300, solarRadii: 18, solarMass: 0.9, luminosity: 'IV' },
  CHd: { temperature: 5800, solarRadii: 55, solarMass: 0.8, luminosity: 'Ib' },
  TTS: { temperature: 4180, solarRadii: 1.62, solarMass: 0.78, luminosity: 'V' },
  AeBe: { temperature: 9600, solarRadii: 2.5, solarMass: 2.4, luminosity: 'V' },
  H: { temperature: 0, solarRadii: 2953 * 9.3 / SOLAR_RADIUS, solarMass: 9.3, luminosity: 'VII' },
  SupermassiveBlackHole: { temperature: 0, solarRadii: 2953 * 4.1e6 / SOLAR_RADIUS, solarMass: 4.1e6, luminosity: 'VII' },
  // W radius 2.2 -> 3.2 Rsun so 4 pi R^2 sigma T^4 (~8.4e4 Lsun) is a Wolf-Rayet luminosity.
  W: { temperature: 55000, solarRadii: 3.2, solarMass: 14, luminosity: 'VII' },
  WN: { temperature: 60000, solarRadii: 2.6, solarMass: 18, luminosity: 'VII' },
  WNC: { temperature: 70000, solarRadii: 1.9, solarMass: 16, luminosity: 'VII' },
  WC: { temperature: 85000, solarRadii: 1.3, solarMass: 12, luminosity: 'VII' },
  WO: { temperature: 150000, solarRadii: 0.8, solarMass: 15, luminosity: 'VII' },
  B: { temperature: 22000, solarRadii: 5.7, solarMass: 14, subclass: 1, luminosity: 'V' },
  // An M6 dwarf is ~0.15 Rsun; the 0.35 Rsun / 0.30 Msun sample is an M4 (3150 K).
  M: { temperature: 3150, solarRadii: 0.35, solarMass: 0.30, subclass: 4, luminosity: 'V' },
  // M5 Package D (Umbral Harbor): G and K dwarfs, previously only in Asterion.
  G: { temperature: 5772, solarRadii: 1.0, solarMass: 1.0, subclass: 2, luminosity: 'V' },
  K: { temperature: 4400, solarRadii: 0.7, solarMass: 0.7, subclass: 5, luminosity: 'V' },
  // Batch-4 supergiants: plausible examples, not Deneb/Rigel/Canopus values.
  A_BlueWhiteSuperGiant: { temperature: 9100, solarRadii: 60, solarMass: 15, subclass: 2, luminosity: 'Ia' },
  B_BlueWhiteSuperGiant: { temperature: 19500, solarRadii: 40, solarMass: 18, subclass: 1, luminosity: 'Ia' },
  F_WhiteSuperGiant: { temperature: 6900, solarRadii: 70, solarMass: 10, subclass: 0, luminosity: 'Ib' },
  // Batch-5 cool giants: plausible examples, not Arcturus/R Dor/Betelgeuse values.
  K_OrangeGiant: { temperature: 4400, solarRadii: 24, solarMass: 1.4, subclass: 1, luminosity: 'III' },
  M_RedGiant: { temperature: 3450, solarRadii: 95, solarMass: 1.7, subclass: 4, luminosity: 'III' },
  M_RedSuperGiant: { temperature: 3550, solarRadii: 650, solarMass: 16, subclass: 2, luminosity: 'Iab' },
  // Batch 6: plausible examples only. White-dwarf radii are ~0.012-0.02 Rsun
  // (Earth-sized); hot to cool temperatures, never forced to one value.
  O: { temperature: 40000, solarRadii: 9.5, solarMass: 32, subclass: 6, luminosity: 'V' },
  D: { temperature: 9000, solarRadii: 0.0125, solarMass: 0.6, subclass: 6, luminosity: 'VII' },
  DA: { temperature: 24000, solarRadii: 0.013, solarMass: 0.6, subclass: 2, luminosity: 'VII' },
  DAB: { temperature: 21000, solarRadii: 0.013, solarMass: 0.6, subclass: 2, luminosity: 'VII' },
  DAO: { temperature: 65000, solarRadii: 0.016, solarMass: 0.56, subclass: 1, luminosity: 'VII' },
  DAZ: { temperature: 13500, solarRadii: 0.0125, solarMass: 0.62, subclass: 4, luminosity: 'VII' },
  DAV: { temperature: 11800, solarRadii: 0.0127, solarMass: 0.6, subclass: 4, luminosity: 'VII' },
  DB: { temperature: 19000, solarRadii: 0.0124, solarMass: 0.62, subclass: 3, luminosity: 'VII' },
  DBZ: { temperature: 15500, solarRadii: 0.0122, solarMass: 0.64, subclass: 3, luminosity: 'VII' },
  DBV: { temperature: 26000, solarRadii: 0.0128, solarMass: 0.6, subclass: 2, luminosity: 'VII' },
  DO: { temperature: 95000, solarRadii: 0.019, solarMass: 0.58, subclass: 1, luminosity: 'VII' },
  DOV: { temperature: 150000, solarRadii: 0.024, solarMass: 0.56, subclass: 0, luminosity: 'VII' },
  DQ: { temperature: 9500, solarRadii: 0.0118, solarMass: 0.68, subclass: 5, luminosity: 'VII' },
  DC: { temperature: 5800, solarRadii: 0.0118, solarMass: 0.66, subclass: 9, luminosity: 'VII' },
  DCV: { temperature: 5000, solarRadii: 0.0115, solarMass: 0.7, subclass: 9, luminosity: 'VII' },
  DX: { temperature: 8000, solarRadii: 0.012, solarMass: 0.64, subclass: 6, luminosity: 'VII' }
};

/** One orbiting body placed by id: parent id, semi-major axis (m) and phase. */
type Orbit = { parent: number; axis: number; period?: number; periapsis?: number; meanAnomaly?: number; eccentricity?: number };
/** `spec` overrides the code's synthetic sample (e.g. two Y dwarfs at
 * different temperatures in one system). Still synthetic, never journal data. */
type StarSlot = { code: string; id: number; spec?: Partial<StellarSpec> } & Orbit;
const starSpec = (slot: StarSlot): StellarSpec => ({ ...STARS[slot.code], ...slot.spec });
type WorldSlot = { id: number; className: string; temperature: number; atmosphere?: string; landable?: boolean } & Orbit;
interface DemoPlan {
  /** Barycentres other than the root (id 0). */
  barycentres: ({ id: number; mass: number } & Orbit)[];
  stars: StarSlot[];
  worlds: WorldSlot[];
  moon: { id: number; host: number };
  belt?: { host: number; inner: number; outer: number; clusterId: number };
  unknownId: number;
}

/** True two-body barycentric pair: shared period, opposite phase, a1*m1 = a2*m2. */
function pair(m1: number, m2: number, separation: number, periapsis = 40, meanAnomaly = 75) {
  const period = 2 * Math.PI * Math.sqrt(separation ** 3 / (SOLAR_GM * (m1 + m2)));
  return [
    { axis: separation * m2 / (m1 + m2), period, periapsis, meanAnomaly },
    { axis: separation * m1 / (m1 + m2), period, periapsis: (periapsis + 180) % 360, meanAnomaly }
  ] as const;
}

function buildDemo(address: string, name: string, plan: DemoPlan): SystemSnapshot {
  // Body names use the display name (without " · DEMO") like the original
  // fixture, so list/scene labels shorten to "TTS", "World 1", ...
  const label = name.replace(/ · DEMO$/, '');
  const kinds = new Map<number, 'Null' | 'Star' | 'Planet'>([[0, 'Null']]);
  const parents = new Map<number, number>();
  const masses = new Map<number, number>();
  for (const b of plan.barycentres) { kinds.set(b.id, 'Null'); parents.set(b.id, b.parent); masses.set(b.id, b.mass); }
  for (const s of plan.stars) { kinds.set(s.id, 'Star'); parents.set(s.id, s.parent); masses.set(s.id, starSpec(s).solarMass); }
  for (const w of plan.worlds) { kinds.set(w.id, 'Planet'); parents.set(w.id, w.parent); }
  masses.set(0, [...plan.stars].reduce((sum, s) => sum + starSpec(s).solarMass, 0));
  const chain = (parent: number): Record<string, number>[] => {
    const out: Record<string, number>[] = [];
    for (let id: number | undefined = parent; id !== undefined; id = parents.get(id)) out.push({ [kinds.get(id)!]: id });
    return out;
  };
  const orbital = (orbit: Orbit, number: number): RawScan => {
    const hostMass = masses.get(orbit.parent) ?? 1;
    return {
      Parents: chain(orbit.parent), SemiMajorAxis: orbit.axis,
      OrbitalPeriod: orbit.period ?? 2 * Math.PI * Math.sqrt(orbit.axis ** 3 / (SOLAR_GM * Math.max(0.08, hostMass))),
      Eccentricity: orbit.eccentricity ?? (orbit.period !== undefined ? 0.03 : number % 5 === 0 ? 0.21 : 0.03),
      OrbitalInclination: orbit.period !== undefined ? 4 : (number * 7) % 33,
      Periapsis: orbit.periapsis ?? (number * 17) % 360, AscendingNode: orbit.period !== undefined ? 20 : (number * 29) % 360,
      MeanAnomaly: orbit.meanAnomaly ?? (number * 53) % 360
    };
  };
  const bodies: BodyRecord[] = [];
  const push = (id: number, part: string, kind: BodyRecord['kind'], fields: RawScan) => bodies.push({ id, name: label + ' ' + part, kind,
    scan: { timestamp: EPOCH, BodyID: id, StarSystem: label, SystemAddress: address, ...fields } });
  push(0, 'Barycentre', 'Barycentre', {});
  for (const b of plan.barycentres) push(b.id, 'Barycentre ' + b.id, 'Barycentre', orbital(b, b.id));
  plan.stars.forEach((slot, index) => {
    if (!STARS[slot.code]) throw new Error('No synthetic sample for ' + slot.code);
    const source = starSpec(slot);
    const fields: RawScan = {
      StarType: slot.code, Subclass: source.subclass ?? 3, Luminosity: source.luminosity ?? 'V',
      StellarMass: source.solarMass, Radius: source.solarRadii * SOLAR_RADIUS,
      RotationPeriod: slot.code === 'N' ? 1.5255 : Math.max(36000, 2.5e5 * (index + 1)),
      AxialTilt: (index % 4) * 0.15, Age_MY: 800, ...orbital(slot, slot.id)
    };
    // Nonluminous black holes have no observed SurfaceTemperature or luminosity in watts.
    if (slot.code !== 'H' && slot.code !== 'SupermassiveBlackHole') fields.SurfaceTemperature = source.temperature;
    if (plan.belt?.host === slot.id) fields.Rings = [{
      Name: label + ' ' + slot.code + ' Belt', RingClass: 'eRingClass_Rocky',
      InnerRad: plan.belt.inner, OuterRad: plan.belt.outer, MassMT: 4.2e11
    }];
    push(slot.id, slot.code, 'Star', fields);
  });
  plan.worlds.forEach((world, index) => {
    const base = /gas giant|water giant/i.test(world.className) ? 6e7 : 5.8e6;
    const fields: RawScan = {
      PlanetClass: world.className, Radius: base * (0.9 + index * 0.03),
      SurfaceTemperature: world.temperature,
      Atmosphere: world.atmosphere ?? 'No atmosphere',
      AtmosphereType: world.atmosphere ?? 'No atmosphere',
      Landable: world.landable ?? false,
      TidalLock: index % 3 === 0,
      MassEM: 0.8 + index * 0.17, TerraformState: index === 0 ? 'Terraformable' : 'Not terraformable',
      RotationPeriod: 54000 + index * 5100, ...orbital(world, world.id)
    };
    if (/based life|with life|helium/i.test(world.className)) fields.AtmosphereComposition =
      [{ Name: 'Oxygen', Percent: 4 }, { Name: 'Hydrogen', Percent: 93 }, { Name: 'Helium', Percent: 3 }];
    if (/gas giant/i.test(world.className) && index % 3 === 0) fields.Rings = [
      { Name: label + ' Ring ' + (index + 1), RingClass: 'eRingClass_Icy', InnerRad: base * 1.5, OuterRad: base * 2.6 }
    ];
    push(world.id, 'World ' + (index + 1), 'Planet', fields);
  });
  // An icy moon, a separate journal belt cluster, and a missing-data body.
  // They test hierarchy, label/selection honesty and physical parent-relative scale.
  push(plan.moon.id, 'Moon a', 'Planet', {
    PlanetClass: 'Icy body', Radius: 1.7e6, SurfaceTemperature: 87, Landable: true, TidalLock: true,
    Parents: chain(plan.moon.host), SemiMajorAxis: 1.2e9, OrbitalPeriod: 2 * Math.PI * Math.sqrt(1.2e9 ** 3 / (SOLAR_GM * 0.012)),
    Eccentricity: 0.03, OrbitalInclination: 6, Periapsis: 30, AscendingNode: 20, MeanAnomaly: 120
  });
  if (plan.belt) push(plan.belt.clusterId, plan.belt.host === 0 ? 'Belt Cluster 1' : 'A Belt Cluster 1', 'Unknown', {
    ScanType: 'AutoScan', Parents: [{ Ring: plan.belt.clusterId }, ...chain(plan.belt.host)], DistanceFromArrivalLS: 182.7
  });
  push(plan.unknownId, 'Unclassified candidate', 'Unknown', { ScanType: 'AutoScan', Parents: chain(plan.stars[0].id) });
  return { address, name, bodies };
}

// Pelagic Spectrum: an MS giant (representative S-type dust) paired with a
// compact group of B/A/F, neutron and brown-dwarf stars carrying gas worlds.
const PELAGIC_PAIR = pair(1.6, 19.0, 7e12);
const PELAGIC: DemoPlan = {
  barycentres: [{ id: 1, mass: 19.0, parent: 0, ...PELAGIC_PAIR[1] }],
  stars: [
    { code: 'MS', id: 2, parent: 0, ...PELAGIC_PAIR[0] },
    { code: 'B', id: 3, parent: 1, axis: 2e11 }, { code: 'A', id: 4, parent: 1, axis: 4e11 },
    { code: 'F', id: 5, parent: 1, axis: 6e11 }, { code: 'N', id: 6, parent: 1, axis: 8e11 },
    { code: 'L', id: 7, parent: 1, axis: 1.0e12 }, { code: 'T', id: 8, parent: 1, axis: 1.2e12 },
    { code: 'Y', id: 9, parent: 1, axis: 1.4e12 }
  ],
  worlds: [
    { id: 10, className: 'Class I gas giant', temperature: 110, parent: 2, axis: 3.4e12, eccentricity: 0.03 },
    { id: 11, className: 'Class II gas giant', temperature: 260, parent: 4, axis: 6e10 },
    { id: 12, className: 'Class III gas giant', temperature: 570, parent: 5, axis: 5e10 },
    { id: 13, className: 'Gas giant with ammonia based life', temperature: 128, parent: 7, axis: 3e10 },
    { id: 14, className: 'Gas giant with water based life', temperature: 180, parent: 8, axis: 3e10 },
    { id: 15, className: 'Water giant', temperature: 190, parent: 9, axis: 3e10 }
  ],
  moon: { id: 16, host: 10 },
  belt: { host: 4, inner: 8.5e9, outer: 1.25e10, clusterId: 17 },
  unknownId: 18
};

// Ember Atlas: a CS giant (representative carbon dust) paired with a wider
// S/carbon group. Group members sit ~3e12 m apart so their own dust has room
// at REAL body size; at EXAG size they crowd each other (explicit "no room").
// S and CH are legitimate star-only variants.
const EMBER_PAIR = pair(1.7, 10.0, 6e13);
const EMBER: DemoPlan = {
  barycentres: [{ id: 1, mass: 10.0, parent: 0, ...EMBER_PAIR[1] }],
  stars: [
    { code: 'CS', id: 9, parent: 0, ...EMBER_PAIR[0] },
    { code: 'S', id: 3, parent: 1, axis: 1e12 }, { code: 'C', id: 16, parent: 1, axis: 4e12 },
    { code: 'CN', id: 4, parent: 1, axis: 7e12 }, { code: 'CJ', id: 17, parent: 1, axis: 1e13 },
    { code: 'CH', id: 6, parent: 1, axis: 1.3e13 }, { code: 'CHd', id: 7, parent: 1, axis: 1.6e13 }
  ],
  worlds: [
    { id: 20, className: 'Earthlike body', temperature: 288, atmosphere: 'Suitable for water-based life', landable: false, parent: 9, axis: 2.4e13, eccentricity: 0.03 },
    { id: 21, className: 'Water world', temperature: 290, atmosphere: 'Carbon dioxide', landable: false, parent: 9, axis: 2.6e13 },
    { id: 22, className: 'Ammonia world', temperature: 180, atmosphere: 'Ammonia', landable: false, parent: 3, axis: 7e11 },
    { id: 23, className: 'High metal content body', temperature: 955, atmosphere: 'No atmosphere', landable: true, parent: 16, axis: 1.1e12 },
    { id: 24, className: 'Metal rich body', temperature: 1080, atmosphere: 'No atmosphere', landable: true, parent: 4, axis: 1.3e12 },
    { id: 25, className: 'Rocky body', temperature: 360, atmosphere: 'No atmosphere', landable: true, parent: 17, axis: 1.2e12 },
    { id: 26, className: 'Rocky ice body', temperature: 135, atmosphere: 'Thin nitrogen', landable: true, parent: 6, axis: 2e11 },
    { id: 27, className: 'Icy body', temperature: 90, atmosphere: 'No atmosphere', landable: true, parent: 7, axis: 4e11 },
    { id: 28, className: 'Class IV gas giant', temperature: 1010, parent: 4, axis: 1.45e12 },
    { id: 29, className: 'Helium gas giant', temperature: 250, parent: 6, axis: 3e11 }
  ],
  moon: { id: 30, host: 20 },
  belt: { host: 6, inner: 3e10, outer: 4.5e10, clusterId: 31 },
  unknownId: 32
};

// Quiet Horizon: a T Tauri / Herbig Ae/Be pair, both with room for their
// illustrative disks in every distance/size mode.
const QUIET_PAIR = pair(0.78, 2.4, 8e12);
const QUIET: DemoPlan = {
  barycentres: [],
  stars: [{ code: 'TTS', id: 1, parent: 0, ...QUIET_PAIR[0] }, { code: 'AeBe', id: 2, parent: 0, ...QUIET_PAIR[1] }],
  worlds: [
    { id: 3, className: 'Rocky body', temperature: 410, landable: true, parent: 1, axis: 4e12 },
    { id: 4, className: 'Icy body', temperature: 98, landable: true, parent: 2, axis: 3.6e12 },
    { id: 5, className: 'Class V gas giant', temperature: 1700, parent: 2, axis: 4.3e12 },
    // Formerly "Water giant with life", which is not an observed Elite class.
    { id: 6, className: 'Water giant', temperature: 205, parent: 2, axis: 5e12 }
  ],
  moon: { id: 7, host: 3 },
  unknownId: 8
};

// Radiant Maelstrom: five Wolf–Rayet winds, a cool M dwarf and two black-hole
// lens types. W shows an ejecta nebula and WC dust arcs; WN/WNC/WO are wind
// only. This crowded group is not used for environment-room coverage.
const radiant = (code: string, id: number, index: number): StarSlot =>
  ({ code, id, parent: 0, axis: index === 0 ? 7e10 : (index + 1) * 3e12 });
const RADIANT: DemoPlan = {
  barycentres: [],
  stars: [radiant('W', 6, 0), radiant('WN', 1, 1), radiant('WNC', 2, 2), radiant('WC', 8, 3), radiant('WO', 3, 4),
    radiant('M', 4, 5), radiant('H', 5, 6), radiant('SupermassiveBlackHole', 7, 7)],
  worlds: [
    { id: 10, className: 'Rocky ice body', temperature: 180, landable: true, parent: 4, axis: 4.7e11 },
    { id: 11, className: 'Class III gas giant', temperature: 620, parent: 4, axis: 9.7e11 },
    { id: 12, className: 'Helium-rich gas giant', temperature: 165, parent: 6, axis: 1.2e12 }
  ],
  moon: { id: 13, host: 10 },
  unknownId: 14
};

// Lucent Crown: a supergiant triple in Lagrange's equilateral configuration
// (a genuine Kepler solution for any masses, though not a long-term stability
// claim): each star circles the common centre of mass on a circular orbit with
// the shared period, so all three separations stay equal and constant and
// every supergiant keeps orrery room for its illustrative atmosphere/wind in
// all distance/size modes. Worlds orbit the whole triple, well outside it.
function lagrangeTriple(masses: readonly number[], side: number, startDeg = 90) {
  const total = masses.reduce((a, b) => a + b, 0);
  const period = 2 * Math.PI * Math.sqrt(side ** 3 / (SOLAR_GM * total));
  const vertices = masses.map((_, i) => {
    const angle = (startDeg + i * 120) * Math.PI / 180, r = side / Math.sqrt(3);
    return [r * Math.cos(angle), r * Math.sin(angle)];
  });
  const com = [0, 1].map(k => vertices.reduce((sum, v, i) => sum + v[k] * masses[i], 0) / total);
  return vertices.map(([x, y]) => ({
    axis: Math.hypot(x - com[0], y - com[1]), period, eccentricity: 0, meanAnomaly: 0,
    periapsis: ((Math.atan2(y - com[1], x - com[0]) * 180 / Math.PI) % 360 + 360) % 360
  }));
}
const LUCENT_TRIPLE = lagrangeTriple([18, 15, 10], LUCENT_SIDE);
const LUCENT: DemoPlan = {
  barycentres: [],
  stars: [
    { code: 'B_BlueWhiteSuperGiant', id: 1, parent: 0, ...LUCENT_TRIPLE[0] },
    { code: 'A_BlueWhiteSuperGiant', id: 2, parent: 0, ...LUCENT_TRIPLE[1] },
    { code: 'F_WhiteSuperGiant', id: 3, parent: 0, ...LUCENT_TRIPLE[2] }
  ],
  worlds: [
    { id: 4, className: 'Class II gas giant', temperature: 210, parent: 0, axis: LUCENT_SIDE * LUCENT_WORLDS[0], eccentricity: 0.04 },
    { id: 5, className: 'Rocky ice body', temperature: 120, landable: true, parent: 0, axis: LUCENT_SIDE * LUCENT_WORLDS[1] },
    { id: 6, className: 'Icy body', temperature: 70, landable: true, parent: 0, axis: LUCENT_SIDE * LUCENT_WORLDS[2] }
  ],
  moon: { id: 7, host: 4 },
  unknownId: 8
};

// Vermilion Reach: the cool-giant triple uses the same Lagrange equilateral
// configuration (constant separations) so the red supergiant, M giant and K
// giant keep orrery room for their illustrative layers in every mode. With a
// 16 Msun supergiant the centre of mass sits near it; the two giants circle
// it at nearly the full triangle side. Worlds orbit the whole triple.
const VERMILION_TRIPLE = lagrangeTriple([16, 1.7, 1.4], VERMILION_SIDE, 30);
const VERMILION: DemoPlan = {
  barycentres: [],
  stars: [
    { code: 'M_RedSuperGiant', id: 2, parent: 0, ...VERMILION_TRIPLE[0] },
    { code: 'M_RedGiant', id: 3, parent: 0, ...VERMILION_TRIPLE[1] },
    { code: 'K_OrangeGiant', id: 1, parent: 0, ...VERMILION_TRIPLE[2] }
  ],
  worlds: [
    { id: 4, className: 'Class I gas giant', temperature: 120, parent: 0, axis: VERMILION_SIDE * 1.6, eccentricity: 0.05 },
    { id: 5, className: 'Rocky body', temperature: 160, landable: true, parent: 0, axis: VERMILION_SIDE * 2.3 },
    { id: 6, className: 'Icy body', temperature: 60, landable: true, parent: 0, axis: VERMILION_SIDE * 3.1 }
  ],
  moon: { id: 7, host: 4 },
  unknownId: 8
};

// Cobalt Throne: an O star and a B dwarf as a true two-body pair, wide
// enough that the optional O wind keeps orrery room in every mode; worlds
// orbit the pair. No H II nebula is drawn (none is recorded).
const COBALT_SEPARATION = 6e12;
const COBALT_PAIR = pair(32, 14, COBALT_SEPARATION, 30, 20);
const COBALT: DemoPlan = {
  barycentres: [],
  stars: [{ code: 'O', id: 1, parent: 0, ...COBALT_PAIR[0] }, { code: 'B', id: 2, parent: 0, ...COBALT_PAIR[1] }],
  worlds: [
    { id: 3, className: 'Class I gas giant', temperature: 140, parent: 0, axis: COBALT_SEPARATION * 1.5, eccentricity: 0.04 },
    { id: 4, className: 'Rocky body', temperature: 310, landable: true, parent: 0, axis: COBALT_SEPARATION * 2.0 },
    { id: 5, className: 'Icy body', temperature: 60, landable: true, parent: 0, axis: COBALT_SEPARATION * 2.6 }
  ],
  moon: { id: 6, host: 3 },
  unknownId: 7
};

// White-dwarf demos: one white dwarf pairs with an inner barycentre; the
// others share ONE circular orbit around it at evenly spaced phases and a
// common period (a rosette-style display arrangement, not a claim of
// long-term stability), so their spacing is constant in every distance/size
// mode and every compact star is separately focusable. Two worlds orbit
// outside. No disk, nebula, jet or accretion is drawn for any white dwarf.
function whiteDwarfPlan(codes: readonly string[]): DemoPlan {
  const inner = codes.slice(1);
  const innerMass = inner.reduce((sum, code) => sum + STARS[code].solarMass, 0);
  const RING = 4e12, OUTER = 1.6e13;
  const ringPeriod = 2 * Math.PI * Math.sqrt(RING ** 3 / (SOLAR_GM * innerMass));
  const outer = pair(STARS[codes[0]].solarMass, innerMass, OUTER, 50, 10);
  return {
    barycentres: [{ id: 1, mass: innerMass, parent: 0, ...outer[1] }],
    stars: [
      { code: codes[0], id: 2, parent: 0, ...outer[0] },
      ...inner.map((code, i) => ({ code, id: 3 + i, parent: 1, axis: RING, period: ringPeriod, eccentricity: 0, periapsis: 0, meanAnomaly: i * 360 / inner.length }))
    ],
    worlds: [
      { id: 20, className: 'Rocky body', temperature: 180, landable: true, parent: 0, axis: OUTER * 1.5 },
      { id: 21, className: 'Class I gas giant', temperature: 90, parent: 0, axis: OUTER * 2, eccentricity: 0.05 }
    ],
    moon: { id: 22, host: 21 },
    unknownId: 23
  };
}
// M5 Package D (ORR-083): companion starlight on ultracool dwarfs.
// Umbral Harbor: an inner G + K dwarf pair (0.6 AU) with circumbinary L, T
// and Y dwarfs, so each is lit by two stars of different colour and
// direction that change as the pair orbits; 60 AU away a 2900 K M dwarf has
// a close (0.06 AU) 450 K Y companion lit mostly by that red star. Body IDs,
// radii and temperatures are synthetic examples, not observations.
const AU_M = 1.495978707e11;
const UMBRAL_OUTER = pair(1.0 + 0.7 + 0.018 + 0.045 + 0.07, 0.3 + 0.012, 60 * AU_M, 70, 30);
const UMBRAL_INNER = pair(1.0, 0.7, 0.6 * AU_M, 10, 0);
const UMBRAL_RED = pair(0.3, 0.012, 0.06 * AU_M, 200, 90);
const UMBRAL: DemoPlan = {
  barycentres: [{ id: 10, mass: 1.833, parent: 0, ...UMBRAL_OUTER[0] }, { id: 11, mass: 0.312, parent: 0, ...UMBRAL_OUTER[1] }],
  stars: [
    { code: 'G', id: 1, parent: 10, ...UMBRAL_INNER[0] },
    { code: 'K', id: 3, parent: 10, ...UMBRAL_INNER[1] },
    { code: 'Y', id: 2, parent: 10, axis: 1.5 * AU_M, eccentricity: 0.04 },
    { code: 'T', id: 5, parent: 10, axis: 3 * AU_M, eccentricity: 0.02, spec: { temperature: 1050, subclass: 6 } },
    { code: 'L', id: 6, parent: 10, axis: 2.2 * AU_M, eccentricity: 0.03 },
    { code: 'M', id: 4, parent: 11, ...UMBRAL_RED[0] },
    { code: 'Y', id: 7, parent: 11, ...UMBRAL_RED[1], spec: { temperature: 450, solarRadii: 0.085, solarMass: 0.012 } }
  ],
  worlds: [
    // A temperate rocky world inside the dwarfs' orbits sets daylight-like
    // observer adaptation (its orbit-median light is about 1 AU sunlight).
    { id: 20, className: 'Rocky body', temperature: 290, landable: true, parent: 10, axis: 1.15 * AU_M },
    { id: 21, className: 'Icy body', temperature: 90, landable: true, parent: 11, axis: 0.15 * AU_M }
  ],
  moon: { id: 22, host: 20 },
  unknownId: 23
};
// Hollow Cinder: a lone 520 K Y dwarf. No other star exists, so no companion
// light: in visible light it should stay extremely dark (its icy world too).
const HOLLOW: DemoPlan = {
  barycentres: [],
  stars: [{ code: 'Y', id: 1, parent: 0, axis: 1e6, spec: { temperature: 520 } }],
  worlds: [{ id: 2, className: 'Icy body', temperature: 30, landable: true, parent: 1, axis: 0.02 * AU_M }],
  moon: { id: 3, host: 2 },
  unknownId: 4
};

const PALE = whiteDwarfPlan(['DA', 'D', 'DAB', 'DAO', 'DAZ', 'DAV']);
const ASH = whiteDwarfPlan(['DB', 'DBZ', 'DBV', 'DO', 'DOV', 'DQ', 'DC', 'DCV', 'DX']);

/** A close moon for in-app limb overlap and foreground disk checks. */
function cyanTransitDemo(): SystemSnapshot {
  const address = '9007199254756999', label = 'Cyan Transit';
  const record = (id: number, part: string, kind: BodyRecord['kind'], fields: RawScan): BodyRecord => ({
    id, name: label + ' ' + part, kind,
    scan: { timestamp: EPOCH, BodyID: id, StarSystem: label, SystemAddress: address, ...fields }
  });
  const orbit = (axis: number, period: number, angle: number, parents: Record<string, number>[]) => ({
    Parents: parents, SemiMajorAxis: axis, OrbitalPeriod: period, Eccentricity: 0,
    Periapsis: 0, OrbitalInclination: 0, AscendingNode: 0, MeanAnomaly: angle
  });
  const nitrogen = { Atmosphere: 'Nitrogen atmosphere', AtmosphereType: 'Nitrogen',
    AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 100 }] };
  const planetAxis = 1.35 * AU_M, moonAxis = 12e6, planetMass = 0.31;
  const moonPeriod = 2 * Math.PI * Math.sqrt(moonAxis ** 3 / (3.986004418e14 * planetMass));
  return { address, name: label + ' · DEMO', bodies: [
    record(0, 'A', 'Star', { StarType: 'G', Subclass: 2, Luminosity: 'V', Radius: SOLAR_RADIUS,
      StellarMass: 1, SurfaceTemperature: 5772, RotationPeriod: 2.2e6, AxialTilt: 0.12 }),
    record(1, 'A 1', 'Planet', { PlanetClass: 'Rocky body', Radius: 5.4e6, MassEM: planetMass,
      SurfaceGravity: 4.24, SurfacePressure: 76_000, SurfaceTemperature: 350, RotationPeriod: 36_000,
      AxialTilt: .15, ...nitrogen, ...orbit(planetAxis, 2 * Math.PI * Math.sqrt(planetAxis ** 3 / SOLAR_GM), 0, [{ Star: 0 }]) }),
    record(2, 'A 1 a', 'Planet', { PlanetClass: 'Rocky ice body', Radius: 3.2e6, MassEM: .085,
      SurfaceGravity: 3.31, SurfacePressure: 62_000, SurfaceTemperature: 240, RotationPeriod: moonPeriod, TidalLock: true,
      ...nitrogen, ...orbit(moonAxis, moonPeriod, 79,
        [{ Planet: 1 }, { Star: 0 }]) })
  ] };
}

/** The original Asterion binary remains the startup fixture, unchanged. */
export const DEMO_SYSTEMS: readonly SystemSnapshot[] = [
  DEMO_SYSTEM,
  buildDemo(ADDRESSES[0], 'Pelagic Spectrum · DEMO', PELAGIC),
  buildDemo(ADDRESSES[1], 'Ember Atlas · DEMO', EMBER),
  buildDemo(ADDRESSES[2], 'Quiet Horizon · DEMO', QUIET),
  buildDemo(ADDRESSES[3], 'Radiant Maelstrom · DEMO', RADIANT),
  buildDemo(ADDRESSES[4], 'Lucent Crown · DEMO', LUCENT),
  buildDemo(ADDRESSES[5], 'Vermilion Reach · DEMO', VERMILION),
  buildDemo(ADDRESSES[6], 'Cobalt Throne · DEMO', COBALT),
  buildDemo(ADDRESSES[7], 'Pale Lanterns · DEMO', PALE),
  buildDemo(ADDRESSES[8], 'Ash Meridian · DEMO', ASH),
  // M3 P5 Stage B: two resolved interacting-pair candidates (B supergiant ->
  // black hole; M dwarf -> DA white dwarf). Synthetic; see binaryDemo.ts.
  tidalLanternDemo(),
  // M5 Package D: companion-lit and isolated ultracool dwarfs.
  buildDemo('9007199254752999', 'Umbral Harbor · DEMO', UMBRAL),
  buildDemo('9007199254753999', 'Hollow Cinder · DEMO', HOLLOW),
  // M5 Package E: coplanar binary-lit system for mutual eclipses (ORR-089).
  syzygyVeilDemo(),
  // Pre-M6 gas-giant refinement: every gas family plus single-field contrasts.
  bandedChoirDemo(),
  cyanTransitDemo()
];

/** Curated representative environments (pinned by tests; never journal data). */
export const DEMO_ENVIRONMENT_REPRESENTATIVES: readonly { address: string; bodyId: number; code: string; morphology: string }[] = [
  { address: ADDRESSES[0], bodyId: 2, code: 'MS', morphology: 'thin-dust' },
  { address: ADDRESSES[1], bodyId: 9, code: 'CS', morphology: 'detached-shell' },
  { address: ADDRESSES[2], bodyId: 1, code: 'TTS', morphology: 'classical-disk' },
  { address: ADDRESSES[2], bodyId: 2, code: 'AeBe', morphology: 'spiral-shadow' },
  // Supergiant layers are drawn for every identity; listed for room coverage.
  { address: ADDRESSES[4], bodyId: 1, code: 'B_BlueWhiteSuperGiant', morphology: 'radiative-wind' },
  { address: ADDRESSES[4], bodyId: 2, code: 'A_BlueWhiteSuperGiant', morphology: 'extended-atmosphere' },
  { address: ADDRESSES[4], bodyId: 3, code: 'F_WhiteSuperGiant', morphology: 'atmospheric-haze' },
  // Cool giants: chosen identities show dust on the M giant and red
  // supergiant and a dust-free outflow on the K giant (star-only and no-dust
  // identities remain valid elsewhere; pools are pinned by tests).
  { address: ADDRESSES[5], bodyId: 2, code: 'M_RedSuperGiant', morphology: 'plumes-dust' },
  { address: ADDRESSES[5], bodyId: 3, code: 'M_RedGiant', morphology: 'molecular-dust' },
  { address: ADDRESSES[5], bodyId: 1, code: 'K_OrangeGiant', morphology: 'sparse-outflow' },
  // O wind (hot & compact toggle): every O identity draws the same morphology.
  { address: ADDRESSES[6], bodyId: 1, code: 'O', morphology: 'o-wind' }
];

/** Address comparison is literal: NEVER convert these >2^53 identities to JS Number. */
export function demoByAddress(address: string): SystemSnapshot | undefined {
  return DEMO_SYSTEMS.find(system => system.address === address);
}
