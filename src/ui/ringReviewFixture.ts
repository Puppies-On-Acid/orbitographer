import type { BodyRecord, RawScan, SystemSnapshot } from '../domain/types.ts';

/**
 * DEV-only SYNTHETIC fixtures for the M3 Priority 6 ring review
 * (`?ring-review=1`). NOT journal observations: never in the SQLite
 * catalogue or the system picker. Identities are above 2^53 (decimal text).
 *  - Annulus Test Single: one Sun-like G star; icy / rocky / metal-rich /
 *    metallic rings; narrow, broad, faint, dense, multiple (adjacent and
 *    gapped) rings; high and retrograde axial tilts; an atmosphere world and
 *    an airless twin; a ringless control; malformed and missing-data records;
 *    an asteroid belt on the star (kept separate from rings).
 *  - Annulus Test Binary: F + K pair lighting a circumbinary ringed giant
 *    with two independent colours/directions, and an L dwarf with a
 *    star-hosted ring (lit by its own star at grazing incidence).
 * Every value is a plausible journal-style number; nothing here is observed.
 */
const RSUN = 695_700_000, AU = 149_597_870_700, GM_SUN = 1.32712440018e20;
const EPOCH = '2026-11-18T00:00:00Z';
export const RING_REVIEW_ADDRESS = { single: '9007199254799601', binary: '9007199254799602' } as const;
const period = (axis: number, solarMasses: number) => 2 * Math.PI * Math.sqrt(axis ** 3 / (GM_SUN * solarMasses));

type Orbit = { parents: Record<string, number>[]; axis: number; host: number; m?: number; e?: number; w?: number; i?: number; node?: number; p?: number };
const orbital = (o: Orbit): RawScan => ({ Parents: o.parents, SemiMajorAxis: o.axis, OrbitalPeriod: o.p ?? period(o.axis, o.host),
  Eccentricity: o.e ?? 0.02, OrbitalInclination: o.i ?? 1, Periapsis: o.w ?? 0, AscendingNode: o.node ?? 0, MeanAnomaly: o.m ?? 0, timestamp: EPOCH });
const star = (id: number, name: string, type: string, radii: number, temperature: number, mass: number, o: Orbit | null, extra: RawScan = {}): BodyRecord => ({
  id, name, kind: 'Star', scan: { BodyID: id, StarType: type, Subclass: 2, Luminosity: 'V', Radius: radii * RSUN,
    SurfaceTemperature: temperature, StellarMass: mass, RotationPeriod: 2.2e6, AxialTilt: 0.1, ...(o ? orbital(o) : {}), ...extra } });
const world = (id: number, name: string, o: Orbit, scan: RawScan): BodyRecord => ({
  id, name, kind: 'Planet', scan: { BodyID: id, RotationPeriod: 36000 + id * 1800, AxialTilt: 0.47, TidalLock: false,
    Volcanism: '', Landable: false, ...orbital(o), ...scan } });
const ring = (name: string, ringClass: string | undefined, inner: number | undefined, outer: number | undefined, mass: number | undefined): RawScan => {
  const record: RawScan = { Name: name };
  if (ringClass !== undefined) record.RingClass = ringClass;
  if (mass !== undefined) record.MassMT = mass;
  if (inner !== undefined) record.InnerRad = inner;
  if (outer !== undefined) record.OuterRad = outer;
  return record;
};
const ICY = 'eRingClass_Icy', ROCKY = 'eRingClass_Rocky', METAL_RICH = 'eRingClass_MetalRich', METALLIC = 'eRingClass_Metalic';
const giant = (planetClass: string, radius: number, temperature: number, rings: RawScan[], extra: RawScan = {}): RawScan => ({
  PlanetClass: planetClass, Radius: radius, SurfaceTemperature: temperature, MassEM: 90, Atmosphere: '', AtmosphereType: 'None', Rings: rings, ...extra });
const WATER: RawScan = { PlanetClass: 'Water world', SurfaceTemperature: 292, SurfacePressure: 180000, Atmosphere: 'Carbon dioxide atmosphere',
  AtmosphereType: 'CarbonDioxide', SurfaceGravity: 9.6, Radius: 6.2e6, AtmosphereComposition: [{ Name: 'CarbonDioxide', Percent: 92 }, { Name: 'Nitrogen', Percent: 8 }] };
const AIRLESS: RawScan = { PlanetClass: 'Rocky body', SurfaceTemperature: 300, SurfacePressure: 0, Atmosphere: '', AtmosphereType: 'None',
  SurfaceGravity: 3.1, Radius: 2.6e6, Landable: true };

export function ringReviewSingle(): SystemSnapshot {
  const p = 'Annulus Test', s = [{ Star: 1 }];
  const at = (axisAu: number, m: number, extra: Partial<Orbit> = {}): Orbit => ({ parents: s, axis: axisAu * AU, host: 1, m, ...extra });
  const n = (label: string) => p + ' ' + label;
  return { address: RING_REVIEW_ADDRESS.single, name: 'Annulus Test Single · SYNTHETIC', bodies: [
    star(1, n('A'), 'G', 1, 5772, 1, null, { Rings: [ring(n('A A Belt'), ROCKY, 6.0e11, 7.4e11, 4e13)] }),
    world(10, n('1'), at(5.2, 20), giant('Class I gas giant', 5.8e7, 120, [
      ring(n('1 A Ring'), ICY, 7.0e7, 1.05e8, 1.5e11), ring(n('1 B Ring'), ICY, 1.05e8, 1.4e8, 6e10)])),
    world(11, n('2'), at(3.1, 70), giant('Class II gas giant', 5.0e7, 180, [ring(n('2 A Ring'), ROCKY, 6.5e7, 8.8e7, 2e10)])),
    world(12, n('3'), at(1.6, 120), { PlanetClass: 'High metal content body', Radius: 6.5e6, SurfaceTemperature: 250, SurfaceGravity: 9, Atmosphere: '',
      AtmosphereType: 'None', SurfacePressure: 0, Landable: true, Rings: [ring(n('3 A Ring'), METAL_RICH, 9e6, 1.6e7, 5e8)] }),
    world(13, n('4'), at(1.2, 160), { PlanetClass: 'Metal rich body', Radius: 3e6, SurfaceTemperature: 300, SurfaceGravity: 5, Atmosphere: '',
      AtmosphereType: 'None', SurfacePressure: 0, Landable: true, Rings: [ring(n('4 A Ring'), METALLIC, 7.2e6, 7.5e6, 4e7)] }),
    world(14, n('5'), at(7.5, 200), giant('Class I gas giant', 7.0e7, 95, [ring(n('5 A Ring'), ICY, 1.0e8, 1.9e8, 2e8)])),
    world(15, n('6'), at(9.0, 240), giant('Class I gas giant', 6.5e7, 90, [ring(n('6 A Ring'), ICY, 8.0e7, 1.6e8, 1e12)])),
    world(16, n('7'), at(0.9, 280), { ...AIRLESS, Radius: 2.5e6, Rings: [ring(n('7 A Ring'), ROCKY, 5.0e6, 5.15e6, 1e7)] }),
    world(17, n('8'), at(4.2, 310), giant('Class II gas giant', 6.0e7, 170, [
      ring(n('8 A Ring'), ICY, 7.5e7, 1.0e8, 8e10), ring(n('8 B Ring'), ROCKY, 1.1e8, 1.25e8, 5e9), ring(n('8 C Ring'), METAL_RICH, 1.25e8, 1.3e8, 1e9)])),
    world(18, n('9'), at(6.0, 340, { i: 25, node: 60 }), giant('Class I gas giant', 5.5e7, 110, [ring(n('9 A Ring'), ICY, 7.0e7, 1.2e8, 5e10)], { AxialTilt: 1.4 })),
    world(19, n('10'), at(11, 30), giant('Class II gas giant', 5.2e7, 150, [ring(n('10 A Ring'), ROCKY, 6.6e7, 1.0e8, 3e10)], { AxialTilt: 2.6 })),
    world(20, n('11'), at(1.1, 60), { ...WATER, AxialTilt: 0.4, Rings: [ring(n('11 A Ring'), ICY, 9e6, 1.5e7, 3e9)] }),
    world(21, n('12'), at(1.05, 100), { ...AIRLESS, AxialTilt: 0.4, Rings: [ring(n('12 A Ring'), ROCKY, 4e6, 6.5e6, 1e8)] }),
    world(22, n('13'), at(5.0, 150), giant('Class I gas giant', 5.9e7, 118, [])),
    world(23, n('14'), at(2.0, 190), { ...AIRLESS, Radius: 3e6, Rings: [
      ring(n('14 A Ring'), ICY, undefined, 6e6, 1e8),
      ring(n('14 B Ring'), ROCKY, 8e6, 7e6, 1e8),
      ring(n('14 C Ring'), ICY, 5e6, 6e6, 2e8),
      ring(n('14 C Ring'), ICY, 5e6, 6e6, 2e8),
      ring(n('14 D Ring'), 'eRingClass_Glassy', 5.8e6, 7e6, 2e8),
      ring(n('14 E Ring'), undefined, 7.4e6, 8.2e6, -5),
      ring(n('14 F Ring'), ROCKY, 2.5e6, 3.6e6, 1e8),
      ring(n('14 G Ring'), METALLIC, 8.6e6, 9.4e6, undefined),
      ring(n('14 A Belt'), ROCKY, 1.2e7, 1.4e7, 1e9)] }),
    world(24, n('15'), at(8.0, 220), { PlanetClass: 'Class II gas giant', SurfaceTemperature: 160, Rings: [ring(n('15 A Ring'), ICY, 7e7, 1e8, 1e10)] })
  ] };
}

/** F + K pair 0.2 AU apart; a circumbinary ringed giant at 2.5 AU and an L
 * dwarf with its own ring at 40 AU from the barycentre. */
export function ringReviewBinary(): SystemSnapshot {
  const p = 'Annulus Test Binary', root = [{ Null: 0 }];
  const separation = 0.2 * AU, mF = 1.3, mK = 0.8, pair = period(separation, mF + mK);
  const n = (label: string) => p + ' ' + label;
  return { address: RING_REVIEW_ADDRESS.binary, name: 'Annulus Test Binary · SYNTHETIC', bodies: [
    { id: 0, name: n('Barycentre'), kind: 'Barycentre', scan: {} },
    star(1, n('A'), 'F', 1.3, 6600, mF, { parents: root, axis: separation * mK / (mF + mK), host: mF + mK, p: pair, w: 0, m: 40 }),
    star(2, n('B'), 'K', 0.8, 4300, mK, { parents: root, axis: separation * mF / (mF + mK), host: mF + mK, p: pair, w: 180, m: 40 }),
    world(30, n('1'), { parents: root, axis: 2.5 * AU, host: mF + mK, m: 75 }, giant('Class I gas giant', 6.2e7, 140, [
      ring(n('1 A Ring'), ICY, 7.8e7, 1.12e8, 1.2e11), ring(n('1 B Ring'), ICY, 1.16e8, 1.5e8, 4e10)], { AxialTilt: 0.35 })),
    star(3, n('C'), 'L', 0.1, 1900, 0.075, { parents: root, axis: 40 * AU, host: mF + mK, m: 200 }, {
      Rings: [ring(n('C A Ring'), ROCKY, 3.0e8, 6.0e8, 5e11)], AxialTilt: 0.3 })
  ] };
}

export type RingReviewSystem = 'single' | 'binary';
/** Inspector view relative to the RING PLANE: elevation above it (positive
 * = sunlit face, negative = unlit face) and the azimuth from the projected
 * mean light direction (0 = light behind the camera). */
export interface RingReviewView { elevationDeg: number; phaseDeg: number }
export interface RingReviewGroup {
  key: string; label: string; system: RingReviewSystem; description: string;
  bodies: [number, string, RingReviewView?][];
}
export const RING_REVIEW_GROUPS: readonly RingReviewGroup[] = [
  { key: 'compositions', label: 'Compositions', system: 'single',
    description: 'Icy (two adjacent mass-dense rings), rocky (moderate), metal-rich (moderate, high-metal host) and metallic (narrow) rings: albedo, colour and particle phase differ; structure is illustrative.',
    bodies: [[10, 'Icy A + B (adjacent)'], [11, 'Rocky'], [12, 'Metal-rich'], [13, 'Metallic (narrow)']] },
  { key: 'structures', label: 'Narrow · multiple · faint · dense', system: 'single',
    description: 'Narrow rocky ringlet; three rings with a recorded gap (icy, rocky, metal-rich); faint low-mass dusty ring (bright when backlit); very massive dense ring (opaque, banded by albedo).',
    bodies: [[16, 'Narrow ringlet'], [17, 'Multiple (gap)'], [14, 'Faint (low mass), backlit', { elevationDeg: 12, phaseDeg: 155 }], [15, 'Dense (high mass)']] },
  { key: 'geometry', label: 'Top · oblique · edge-on', system: 'single',
    description: 'The same icy system from 70°, 25°, 6° and 1° above the ring plane: transparency follows exp(−τ/μ) — rings thicken toward edge-on without becoming a solid disk, and vanish only at exact edge-on (zero recorded thickness).',
    bodies: [[10, '70° above ring plane', { elevationDeg: 70, phaseDeg: 35 }], [10, '25° oblique', { elevationDeg: 25, phaseDeg: 35 }],
      [10, '6° near edge-on', { elevationDeg: 6, phaseDeg: 35 }], [10, '1° edge-on', { elevationDeg: 1, phaseDeg: 35 }]] },
  { key: 'shadows', label: 'Shadows', system: 'single',
    description: 'Planet shadow on its rings and ring shadow on the planet from the physical star direction (no LOG/EXAG geometry): 80°-tilted giant (wide ring-shadow band), phase 70° and 120° on the sunlit face (planet shadow across the ring), and the UNLIT face (dense ring dark, light diffusely transmitted).',
    bodies: [[18, 'Tilted 80°, phase 20°', { elevationDeg: 28, phaseDeg: 20 }], [10, 'Phase 70°', { elevationDeg: 28, phaseDeg: 70 }],
      [10, 'Phase 120°', { elevationDeg: 28, phaseDeg: 120 }], [10, 'Unlit face, phase 150°', { elevationDeg: -22, phaseDeg: 150 }]] },
  { key: 'atmosphere', label: 'Atmosphere · inclined', system: 'single',
    description: 'Water world (1.8 atm CO₂, recorded optics) with an icy ring: ring shadow on surface and clouds, reddened atmospheric fringe on the planet shadow; airless twin; 80° tilt with 25° orbital inclination; retrograde 149° tilt.',
    bodies: [[20, 'Water world + ring', { elevationDeg: 22, phaseDeg: 105 }], [21, 'Airless twin + ring', { elevationDeg: 22, phaseDeg: 105 }],
      [18, 'Tilt 80°, inclined orbit'], [19, 'Retrograde tilt 149°']] },
  { key: 'multistar', label: 'Multi-star · star ring', system: 'binary',
    description: 'Circumbinary ringed giant lit by an F and a K star: two independently coloured planet shadows on the ring; an L dwarf’s own ring lit at grazing incidence by its star (plus the distant pair).',
    bodies: [[30, 'F + K: phase 60°', { elevationDeg: 26, phaseDeg: 60 }], [30, 'F + K: phase 130°', { elevationDeg: 26, phaseDeg: 130 }],
      [30, 'F + K: top', { elevationDeg: 75, phaseDeg: 30 }], [3, 'L dwarf ring']] },
  { key: 'data', label: 'Missing / malformed', system: 'single',
    description: 'Malformed records (missing/invalid radii, duplicate, overlap, unknown or missing class, invalid/missing mass, inside the host) drawn only as recorded and listed; host Radius not recorded (orrery only); ringless control; star with an asteroid belt (point-cloud placeholder, not a ring).',
    bodies: [[23, 'Malformed records', { elevationDeg: 35, phaseDeg: 40 }], [24, 'Host radius unknown'], [22, 'Ringless control'], [1, 'Star with belt only']] }
];
