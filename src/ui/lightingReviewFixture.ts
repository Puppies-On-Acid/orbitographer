import { DEMO_SYSTEMS } from '../domain/demoGallery.ts';
import type { BodyRecord, RawScan, SystemSnapshot } from '../domain/types.ts';

/**
 * DEV-only SYNTHETIC lighting fixtures for M3 Priority 3.5 review. These are
 * NOT journal observations, never enter the SQLite catalogue and never appear
 * in the system picker. Values are plausible textbook-style stars chosen so
 * that physically different multi-star situations are visible: a single
 * Sun-like star, an uneven G + M binary, an unequal-temperature twin and a
 * hierarchical trinary. The approved demo systems are reused read-only.
 */
const RSUN = 695_700_000, AU = 149_597_870_700, GM_SUN = 1.32712440018e20;
const EPOCH = '2026-11-18T00:00:00Z';
/** Above 2^53 on purpose: identities stay decimal text (one per fixture). */
const ADDRESS = { single: '9007199254799001', binary: '9007199254799002', twin: '9007199254799003', trinary: '9007199254799004' } as const;
const period = (axis: number, solarMasses: number) => 2 * Math.PI * Math.sqrt(axis ** 3 / (GM_SUN * solarMasses));

type Orbit = { parents: Record<string, number>[]; axis: number; host: number; e?: number; i?: number; w?: number; node?: number; m?: number; p?: number };
function orbital(o: Orbit): RawScan {
  return { Parents: o.parents, SemiMajorAxis: o.axis, OrbitalPeriod: o.p ?? period(o.axis, o.host), Eccentricity: o.e ?? 0.02,
    OrbitalInclination: o.i ?? 2, Periapsis: o.w ?? 0, AscendingNode: o.node ?? 0, MeanAnomaly: o.m ?? 0, timestamp: EPOCH };
}
function starBody(id: number, label: string, type: string, solarRadii: number, temperature: number, solarMass: number, o: Orbit | null, extra: RawScan = {}): BodyRecord {
  return { id, name: 'Lumen Test ' + label, kind: 'Star', scan: { BodyID: id, StarType: type, Subclass: 2, Luminosity: 'V',
    Radius: solarRadii * RSUN, SurfaceTemperature: temperature, StellarMass: solarMass, RotationPeriod: 2.2e6, AxialTilt: 0.1,
    ...(o ? orbital(o) : {}), ...extra } };
}
function world(id: number, label: string, className: string, radius: number, o: Orbit, extra: RawScan = {}): BodyRecord {
  return { id, name: 'Lumen Test ' + label, kind: 'Planet', scan: { BodyID: id, PlanetClass: className, Radius: radius,
    RotationPeriod: 80000 + id * 7000, AxialTilt: 0.2 + 0.05 * id, TidalLock: false, ...orbital(o), ...extra } };
}
const root: BodyRecord = { id: 0, name: 'Lumen Test Barycentre', kind: 'Barycentre', scan: {} };
/** Two-body pair about barycentre `parent`: shared period, opposite phase. */
function pair(m1: number, m2: number, separation: number, parents: Record<string, number>[], e = 0, phase = 30) {
  const p = period(separation, m1 + m2);
  return [
    { parents, axis: separation * m2 / (m1 + m2), host: m1 + m2, p, e, w: 0, m: phase },
    { parents, axis: separation * m1 / (m1 + m2), host: m1 + m2, p, e, w: 180, m: phase }
  ] as const;
}

export type LightingFixtureKey = 'single' | 'binary' | 'twin' | 'trinary' | 'lucent' | 'vermilion' | 'cobalt' | 'visibility';
export interface LightingFixture { key: LightingFixtureKey; label: string; description: string; system: SystemSnapshot; focus: [number, string][] }

function single(): LightingFixture {
  const s = [{ Star: 1 }];
  return { key: 'single', label: 'Single G star', description: 'One Sun-like G star (5772 K, 1 R☉): reference 1361 W/m² at 1 AU. Rocky, water, gas giant and icy moon.',
    system: { address: ADDRESS.single, name: 'Lumen Test Single · SYNTHETIC', bodies: [
      starBody(1, 'A', 'G', 1, 5772, 1, null),
      world(2, 'A 1', 'Rocky body', 3.4e6, { parents: s, axis: 0.39 * AU, host: 1, m: 40 }),
      world(3, 'A 2', 'Water world', 6.4e6, { parents: s, axis: AU, host: 1, e: 0.0167, m: 200 }),
      world(4, 'A 3', 'Class I gas giant', 7.0e7, { parents: s, axis: 5.2 * AU, host: 1, e: 0.048, m: 300 }),
      world(5, 'A 3 a', 'Icy body', 2.6e6, { parents: [{ Planet: 4 }, ...s], axis: 1.07e9, host: 0.00095, m: 10 })
    ] }, focus: [[2, 'Rocky 0.39 AU'], [3, 'Water 1 AU'], [4, 'Gas giant 5.2 AU'], [5, 'Icy moon']] };
}

function binary(): LightingFixture {
  const root0 = [{ Null: 0 }];
  const [g, m] = pair(1, 0.3, 0.8 * AU, root0, 0.3, 60);
  return { key: 'binary', label: 'Uneven G + M binary', description: 'G star (5772 K, 1 R☉) and M dwarf (3100 K, 0.35 R☉), eccentric 0.8 AU pair. Circumbinary gas giant with icy moon; hot rocky planet close to the M dwarf lit from two sides.',
    system: { address: ADDRESS.binary, name: 'Lumen Test Binary · SYNTHETIC', bodies: [root,
      starBody(1, 'A', 'G', 1, 5772, 1, g),
      starBody(2, 'B', 'M', 0.35, 3100, 0.3, m),
      world(3, 'AB 1', 'Class II gas giant', 6.5e7, { parents: root0, axis: 3 * AU, host: 1.3, m: 120, i: 3 }),
      world(4, 'AB 1 a', 'Icy body', 2.1e6, { parents: [{ Planet: 3 }, ...root0], axis: 1.4e9, host: 0.0006, m: 90 }),
      world(5, 'B 1', 'Rocky body', 4.4e6, { parents: [{ Star: 2 }, ...root0], axis: 0.045 * AU, host: 0.3, m: 0 }),
      world(6, 'A 1', 'Water world', 6.0e6, { parents: [{ Star: 1 }, ...root0], axis: 0.18 * AU, host: 1, m: 250 })
    ] }, focus: [[5, 'Rocky near M'], [6, 'Water near G'], [3, 'Circumbinary gas'], [4, 'Icy moon']] };
}

function twin(): LightingFixture {
  const root0 = [{ Null: 0 }];
  const [a, b] = pair(1.3, 0.75, 0.5 * AU, root0, 0.05, 0);
  return { key: 'twin', label: 'Unequal-temperature twin', description: 'Equal radii (1.1 R☉), unequal temperatures (6800 K F star and 3900 K K star) in a 0.5 AU pair: equal geometry, ~9× bolometric and different colours. Circumbinary rocky and gas worlds.',
    system: { address: ADDRESS.twin, name: 'Lumen Test Twin · SYNTHETIC', bodies: [root,
      starBody(1, 'A', 'F', 1.1, 6800, 1.3, a),
      starBody(2, 'B', 'K', 1.1, 3900, 0.75, b),
      world(3, 'AB 1', 'High metal content body', 4.8e6, { parents: root0, axis: 1.4 * AU, host: 2.05, m: 0, i: 1 }),
      world(4, 'AB 2', 'Class III gas giant', 6.8e7, { parents: root0, axis: 2.6 * AU, host: 2.05, m: 160, i: 4 })
    ] }, focus: [[3, 'Rocky 1.4 AU'], [4, 'Gas giant 2.6 AU']] };
}

function trinary(): LightingFixture {
  const root0 = [{ Null: 0 }];
  const inner = [{ Null: 1 }, ...root0];
  const [ab, c] = pair(2.6, 0.25, 8 * AU, root0, 0.1, 200);
  const [a, b] = pair(1.9, 0.7, 0.5 * AU, inner, 0.15, 30);
  return { key: 'trinary', label: 'Hierarchical trinary', description: 'Inner A (9000 K, 1.8 R☉) + K (4500 K, 0.75 R☉) pair at 0.5 AU; distant M dwarf (3200 K, 0.3 R☉) at 8 AU. The M-dwarf planet sees its red host and the blue-white A star from different sides.',
    system: { address: ADDRESS.trinary, name: 'Lumen Test Trinary · SYNTHETIC', bodies: [root,
      { id: 1, name: 'Lumen Test Barycentre 1', kind: 'Barycentre', scan: { BodyID: 1, ...orbital(ab) } },
      starBody(2, 'A', 'A', 1.8, 9000, 1.9, a),
      starBody(3, 'B', 'K', 0.75, 4500, 0.7, b),
      starBody(4, 'C', 'M', 0.3, 3200, 0.25, c),
      world(5, 'AB 1', 'Class I gas giant', 7.1e7, { parents: inner, axis: 2.2 * AU, host: 2.6, m: 70, i: 5 }),
      world(6, 'AB 2', 'Rocky ice body', 3.1e6, { parents: inner, axis: 1.3 * AU, host: 2.6, m: 300, i: 2 }),
      world(7, 'C 1', 'Rocky body', 5.1e6, { parents: [{ Star: 4 }, ...root0], axis: 0.06 * AU, host: 0.25, m: 140 })
    ] }, focus: [[7, 'Rocky near M'], [6, 'Rocky ice 1.3 AU'], [5, 'Gas giant 2.2 AU']] };
}

function demo(key: LightingFixtureKey, name: string, label: string, description: string, focus: [number, string][]): LightingFixture {
  return { key, label, description: 'Approved synthetic demo, unchanged (read-only): ' + description, system: DEMO_SYSTEMS.find(s => s.name === name)!, focus };
}

export function lightingFixtures(): LightingFixture[] {
  const visibility = single();
  visibility.key = 'visibility';
  visibility.label = 'Dim Y visibility';
  visibility.description = 'SYNTHETIC 632 K Y dwarf. Same rock/water/gas/ice geometry as the G control; neutral visibility is display assistance, not converted infrared energy.';
  visibility.system = { ...visibility.system, address: '9007199254799010', name: 'Y Visibility · SYNTHETIC',
    bodies: [starBody(1, 'Y', 'Y', 0.09, 632, 0.03, null), ...visibility.system.bodies.slice(1).map(b =>
      b.id === 5 ? b : { ...b, scan: { ...b.scan, OrbitalPeriod: (b.scan.OrbitalPeriod as number) / Math.sqrt(0.03) } })] };
  return [single(), visibility, binary(), twin(), trinary(),
    demo('lucent', 'Lucent Crown · DEMO', 'Lucent Crown', 'B/A/F supergiant triple.', [[4, 'Gas giant'], [5, 'Rocky ice'], [6, 'Icy']]),
    demo('vermilion', 'Vermilion Reach · DEMO', 'Vermilion Reach', 'red supergiant, M and K giant triple.', [[4, 'Gas giant'], [5, 'Rocky'], [6, 'Icy']]),
    demo('cobalt', 'Cobalt Throne · DEMO', 'Cobalt Throne', 'O star with a B dwarf.', [[3, 'Gas giant'], [4, 'Rocky'], [5, 'Icy']])];
}
