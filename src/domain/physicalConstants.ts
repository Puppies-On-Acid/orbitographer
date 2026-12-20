/**
 * One documented set of physical constants for the inspector's
 * derived quantities and the analysis panels.
 *
 * Sources: CODATA 2018 for the fundamental constants; IAU 2015 Resolution B3
 * for the nominal solar, terrestrial and jovian GM and radii; IAU 2012
 * Resolution B2 for the exact astronomical unit. Nominal values are UNITS for
 * display and comparison only: they are never substituted for a body's
 * missing journal data.
 *
 * Rendering-coupled modules (atmosphere optics, stellar materials, review
 * fixtures) keep their own local copies where a change could alter a pinned
 * bake or parity result; the values here are identical where they overlap.
 */

/** Newtonian constant of gravitation, m^3 kg^-1 s^-2 (CODATA 2018). */
export const GRAVITATIONAL_CONSTANT = 6.6743e-11;
/** Speed of light in vacuum, m/s (exact). */
export const SPEED_OF_LIGHT = 299_792_458;
/** Boltzmann constant, J/K (exact). */
export const BOLTZMANN = 1.380649e-23;
/** Molar gas constant, J mol^-1 K^-1 (exact product N_A k). */
export const GAS_CONSTANT = 8.314462618;
/** Stefan–Boltzmann constant, W m^-2 K^-4 (CODATA 2018). */
export const STEFAN_BOLTZMANN = 5.670374419e-8;
/** Atomic mass constant, kg (CODATA 2018). */
export const ATOMIC_MASS = 1.66053906660e-27;
/** Standard gravity, m/s^2 (exact); the unit "g". */
export const STANDARD_GRAVITY = 9.80665;
/** Standard atmosphere, Pa (exact). */
export const STANDARD_ATMOSPHERE = 101_325;
/** Astronomical unit, m (exact, IAU 2012 B2). */
export const ASTRONOMICAL_UNIT = 149_597_870_700;

/** Nominal solar GM, m^3 s^-2 (IAU 2015 B3). */
export const GM_SUN = 1.3271244e20;
/** Nominal terrestrial GM, m^3 s^-2 (IAU 2015 B3). */
export const GM_EARTH = 3.986004e14;
/** Nominal jovian GM, m^3 s^-2 (IAU 2015 B3). */
export const GM_JUPITER = 1.2668653e17;
/** Nominal solar radius, m (IAU 2015 B3). */
export const SOLAR_RADIUS = 695_700_000;
/** Nominal terrestrial equatorial radius, m (IAU 2015 B3). Earth's mean radius is 0.9989 of it. */
export const EARTH_RADIUS = 6_378_100;
/** Nominal jovian equatorial radius, m (IAU 2015 B3). */
export const JUPITER_RADIUS = 71_492_000;

/** Journal unit masses in kilograms, from the nominal GM (so every module agrees). */
export const EARTH_MASS_KG = GM_EARTH / GRAVITATIONAL_CONSTANT;
export const SOLAR_MASS_KG = GM_SUN / GRAVITATIONAL_CONSTANT;

/** Comparison references (derived from the constants above, never body data). */
export const REFERENCE = Object.freeze({
  /** Lunar GM (DE440), m^3 s^-2, mean Earth–Moon distance (m) and Earth's mean radius (m). */
  moonGm: 4.9028e12, earthMoonDistanceM: 384_400_000, earthMeanRadiusM: 6_371_000,
  /** Earth's sea-level column mass P/g, kg/m^2. */
  earthColumnKgM2: STANDARD_ATMOSPHERE / STANDARD_GRAVITY,
  /** Angular diameter of the Sun seen from 1 AU, degrees. */
  sunFromEarthDeg: 2 * Math.asin(SOLAR_RADIUS / ASTRONOMICAL_UNIT) * 180 / Math.PI
});
/** The Moon's tidal acceleration on Earth, 2 G M R / d^3 (m/s^2), about 1.1e-6. */
export const MOON_TIDE_ON_EARTH = 2 * REFERENCE.moonGm * REFERENCE.earthMeanRadiusM / REFERENCE.earthMoonDistanceM ** 3;
