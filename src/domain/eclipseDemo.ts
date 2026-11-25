import type { BodyRecord, RawScan, SystemSnapshot } from './types.ts';

/**
 * M5 Package E (ORR-089): SYNTHETIC eclipse review system "Syzygy Veil".
 * Plausible illustrative values, never journal observations or catalog
 * entries. Every orbit is coplanar (inclination 0) so alignments recur:
 *
 * - a G + M binary (different colours) at the root barycentre: a moon can
 *   eclipse one star while the other still lights the world;
 * - a ringed circumbinary gas giant with three moons:
 *   Moon a (inner) and Moon b give total moon-on-planet eclipses and are
 *   eclipsed by the giant every orbit; Moon c is small and distant enough to
 *   be ANNULAR over the giant; moon-on-moon eclipses occur when a and b line
 *   up toward a star; Moon d has NO recorded Radius and therefore casts and
 *   receives no shadow (missing-data control);
 * - an Earth-like world with recorded atmosphere and a close moon (total
 *   solar eclipses on an atmospheric world, lunar eclipses of the moon).
 *
 * Phases are chosen so representative events fall soon after the epoch; the
 * exact times are in docs/development/m5-package-e-review.md. Never part of
 * the SQLite catalog.
 */
export const ECLIPSE_DEMO_ADDRESS = '9007199254754999';
export const ECLIPSE_DEMO_NAME = 'Syzygy Veil · DEMO';
const EPOCH = '2026-11-21T00:00:00Z';
const LABEL = 'Syzygy Veil';
const AU = 149_597_870_700, RSUN = 695_700_000, GM_SUN = 1.32712440018e20, GM_EARTH = 3.986004418e14;
const period = (axis: number, gm: number) => 2 * Math.PI * Math.sqrt(axis ** 3 / gm);

const G_MASS = 1.0, M_MASS = 0.45, SEPARATION = 0.12 * AU;
const BINARY_PERIOD = period(SEPARATION, GM_SUN * (G_MASS + M_MASS));
const GIANT_MASS_EM = 320;

type Orbit = { parents: Record<string, number>[]; axis: number; period: number; meanAnomaly: number; periapsis?: number };
const orbital = (o: Orbit): RawScan => ({ Parents: o.parents, SemiMajorAxis: o.axis, OrbitalPeriod: o.period, Eccentricity: 0,
  OrbitalInclination: 0, Periapsis: o.periapsis ?? 0, AscendingNode: 0, MeanAnomaly: o.meanAnomaly });

const ROOT: Record<string, number>[] = [{ Null: 0 }];
const GIANT: Record<string, number>[] = [{ Planet: 3 }, { Null: 0 }];
const EARTH: Record<string, number>[] = [{ Planet: 8 }, { Null: 0 }];
const giantMoon = (axis: number, meanAnomaly: number): Orbit =>
  ({ parents: GIANT, axis, period: period(axis, GM_EARTH * GIANT_MASS_EM), meanAnomaly });

/** Mean anomalies at the epoch (degrees); tuned for prompt, recurring events. */
export const ECLIPSE_DEMO_PHASES = Object.freeze({ giant: 40, moonA: 200, moonB: 170, moonC: 300, moonD: 90, earth: 230, luna: 10 });

export function syzygyVeilDemo(): SystemSnapshot {
  const p = ECLIPSE_DEMO_PHASES;
  const bodies: BodyRecord[] = [];
  const push = (id: number, part: string, kind: BodyRecord['kind'], fields: RawScan) => bodies.push({ id, name: LABEL + ' ' + part, kind,
    scan: { timestamp: EPOCH, BodyID: id, StarSystem: LABEL, SystemAddress: ECLIPSE_DEMO_ADDRESS, ...fields } });
  push(0, 'Barycentre', 'Barycentre', {});
  push(1, 'A', 'Star', { StarType: 'G', Subclass: 2, Luminosity: 'V', StellarMass: G_MASS, Radius: 1.0 * RSUN, SurfaceTemperature: 5772,
    RotationPeriod: 2.2e6, AxialTilt: 0.1, Age_MY: 4200,
    ...orbital({ parents: ROOT, axis: SEPARATION * M_MASS / (G_MASS + M_MASS), period: BINARY_PERIOD, meanAnomaly: 0 }) });
  push(2, 'B', 'Star', { StarType: 'M', Subclass: 1, Luminosity: 'V', StellarMass: M_MASS, Radius: 0.46 * RSUN, SurfaceTemperature: 3500,
    RotationPeriod: 1.6e6, AxialTilt: 0.2, Age_MY: 4200,
    ...orbital({ parents: ROOT, axis: SEPARATION * G_MASS / (G_MASS + M_MASS), period: BINARY_PERIOD, meanAnomaly: 0, periapsis: 180 }) });
  push(3, '1', 'Planet', { PlanetClass: 'Sudarsky class II gas giant', Radius: 6.5e7, MassEM: GIANT_MASS_EM, SurfaceTemperature: 160,
    Atmosphere: '', Landable: false, TidalLock: false, RotationPeriod: 38000, AxialTilt: 0.45,
    Rings: [{ Name: LABEL + ' 1 A Ring', RingClass: 'eRingClass_Icy', InnerRad: 1.15e8, OuterRad: 1.85e8, MassMT: 3.1e13 }],
    ...orbital({ parents: ROOT, axis: 1.6 * AU, period: period(1.6 * AU, GM_SUN * (G_MASS + M_MASS)), meanAnomaly: p.giant }) });
  push(4, '1 a', 'Planet', { PlanetClass: 'Icy body', Radius: 1.9e6, MassEM: 0.02, SurfaceTemperature: 95, Landable: true, TidalLock: true,
    RotationPeriod: period(4.0e8, GM_EARTH * GIANT_MASS_EM), ...orbital(giantMoon(4.0e8, p.moonA)) });
  push(5, '1 b', 'Planet', { PlanetClass: 'Rocky ice body', Radius: 2.7e6, MassEM: 0.05, SurfaceTemperature: 92, Landable: true, TidalLock: true,
    RotationPeriod: period(6.4e8, GM_EARTH * GIANT_MASS_EM), ...orbital(giantMoon(6.4e8, p.moonB)) });
  push(6, '1 c', 'Planet', { PlanetClass: 'Rocky body', Radius: 1.1e6, MassEM: 0.006, SurfaceTemperature: 90, Landable: true, TidalLock: true,
    RotationPeriod: period(1.15e9, GM_EARTH * GIANT_MASS_EM), ...orbital(giantMoon(1.15e9, p.moonC)) });
  // Missing-data control: no Radius, so it can neither cast nor receive an eclipse.
  push(7, '1 d', 'Planet', { PlanetClass: 'Icy body', SurfaceTemperature: 90, Landable: true, ...orbital(giantMoon(8.5e8, p.moonD)) });
  push(8, '2', 'Planet', { PlanetClass: 'Earthlike body', SurfaceTemperature: 288, SurfacePressure: 101325, Atmosphere: 'Suitable for water-based life',
    AtmosphereType: 'EarthLike', SurfaceGravity: 9.8, Radius: 6.3e6, MassEM: 0.98, Landable: false, TidalLock: false,
    RotationPeriod: 86400, AxialTilt: 0.41,
    AtmosphereComposition: [{ Name: 'Nitrogen', Percent: 77.9 }, { Name: 'Oxygen', Percent: 21.1 }, { Name: 'Argon', Percent: 0.9 }],
    ...orbital({ parents: ROOT, axis: 0.92 * AU, period: period(0.92 * AU, GM_SUN * (G_MASS + M_MASS)), meanAnomaly: p.earth }) });
  push(9, '2 a', 'Planet', { PlanetClass: 'Rocky body', Radius: 1.74e6, MassEM: 0.012, SurfaceTemperature: 250, Landable: true, TidalLock: true,
    RotationPeriod: period(1.5e8, GM_EARTH * 0.98),
    ...orbital({ parents: EARTH, axis: 1.5e8, period: period(1.5e8, GM_EARTH * 0.98), meanAnomaly: p.luna }) });
  return { address: ECLIPSE_DEMO_ADDRESS, name: ECLIPSE_DEMO_NAME, bodies };
}
