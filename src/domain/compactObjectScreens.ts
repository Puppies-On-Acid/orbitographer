import { activityDraw } from './stellarActivityProfile.ts';
import { whiteDwarfLimbCoefficient } from './whiteDwarfLimb.ts';
import type { StellarActivityProfile } from './stellarActivityProfile.ts';
import type { StellarFamily } from './materialCatalog.ts';
import type { BodyNode, BodyTree } from './types.ts';
import { numberField, textField } from './types.ts';

/**
 * Compact-object display recipes and conservative screens.
 *
 * WHITE_DWARF_OPACITY is a small self-authored LUT (temperature bins x spectral family) of DISPLAY
 * multipliers on the temperature-led colour, inspired by where each family's dominant visible
 * opacity acts (DA Balmer blanketing ~8-20 kK, DQ C2 Swan bands below ~10 kK, DZ Ca/Mg blue
 * absorption, DB/DO/DC nearly featureless). It is not a synthetic spectrum or calibrated colour;
 * comparable-temperature families intentionally look alike. Unknown / out-of-range temperatures
 * use the featureless row. Limb darkening is mildly family dependent.
 */
export const WHITE_DWARF_ATMOSPHERE_VERSION = 'wd-atmosphere-1';
type WdGroup = 'DA' | 'DB' | 'DO' | 'DQ' | 'DZ' | 'DC';
const GROUP: Readonly<Record<string, WdGroup>> = {
  D: 'DC', DX: 'DC', DC: 'DC', DCV: 'DC', DA: 'DA', DAV: 'DA', DAB: 'DA', DAO: 'DA', DAZ: 'DZ', DB: 'DB', DBV: 'DB', DBZ: 'DZ', DO: 'DO', DOV: 'DO', DQ: 'DQ'
};
/** Temperature bin edges (K) and per-group RGB multipliers + linear limb coefficient. */
export const WD_TEMPERATURE_BINS = [5000, 8000, 12000, 20000, 40000, 80000] as const;
export const WHITE_DWARF_OPACITY: Readonly<Record<WdGroup, readonly (readonly [number, number, number, number])[]>> = {
  DA: [[1, 1, 0.99, 0.5], [1, 0.995, 0.97, 0.55], [1, 0.99, 0.95, 0.58], [1, 0.995, 0.97, 0.52], [1, 1, 0.99, 0.45], [1, 1, 1, 0.4]],
  DB: [[1, 1, 1, 0.4], [1, 1, 1, 0.42], [1, 1, 0.99, 0.44], [1, 0.995, 0.985, 0.44], [1, 1, 0.995, 0.4], [1, 1, 1, 0.36]],
  DO: [[1, 1, 1, 0.35], [1, 1, 1, 0.35], [1, 1, 1, 0.35], [1, 1, 1, 0.35], [1, 1, 0.995, 0.33], [1, 1, 0.99, 0.3]],
  DQ: [[1.03, 0.93, 0.96, 0.45], [1.02, 0.95, 0.97, 0.45], [1.01, 0.98, 0.99, 0.42], [1, 1, 1, 0.4], [1, 1, 1, 0.38], [1, 1, 1, 0.36]],
  DZ: [[1, 0.995, 0.95, 0.45], [1, 0.995, 0.96, 0.47], [1, 1, 0.975, 0.48], [1, 1, 0.985, 0.46], [1, 1, 0.995, 0.42], [1, 1, 1, 0.38]],
  DC: [[1, 1, 1, 0.35], [1, 1, 1, 0.35], [1, 1, 1, 0.35], [1, 1, 1, 0.35], [1, 1, 1, 0.33], [1, 1, 1, 0.3]]
};
export interface WhiteDwarfAtmosphere { group: WdGroup; tint: readonly [number, number, number]; limb: number; convective: boolean; magnetic: boolean; basis: 'recorded' | 'assumed-class' }

export function whiteDwarfAtmosphere(p: StellarActivityProfile): WhiteDwarfAtmosphere | null {
  const group = GROUP[p.family as string];
  if (!group) return null;
  const T = p.derived.temperatureK;
  let i = WD_TEMPERATURE_BINS.findIndex(edge => T < edge);
  if (i < 0) i = WD_TEMPERATURE_BINS.length - 1;
  const row = (p.derived.temperatureBasis === 'recorded' ? WHITE_DWARF_OPACITY[group] : WHITE_DWARF_OPACITY.DC)[i];
  // Surface convection: cool H atmospheres below ~12 kK; He atmospheres below ~30 kK (approximate).
  const convective = (group === 'DA' && T < 12000) || ((group === 'DB' || group === 'DQ' || group === 'DC' || group === 'DZ') && T < 30000);
  // Item 17: limb darkening from the grey Eddington-Barbier law at the recorded temperature (fallback
  // for D/DX/DC and missing temperatures). `limb` keeps its shader scale (effective u = 0.7 x limb).
  const u = whiteDwarfLimbCoefficient(group, p.derived.temperatureBasis === 'recorded' ? T : null);
  return { group, tint: [row[0], row[1], row[2]], limb: u / 0.7, convective,
    // Magnetic surface inhomogeneity: a conditional seeded minority (~15 %), never a measured field.
    magnetic: p.identity !== null && activityDraw(p.identity, 'wd-magnetic', 'eligible') < 0.15,
    basis: p.derived.temperatureBasis };
}

export interface ScreenResult { eligible: boolean; rendered: false; reason: string; values: Record<string, number | null> }
const R_SUN = 6.957e8;
/**
 * DAZ/DBZ compact debris-disk SCREEN (separately gated research: never rendered). Metal
 * pollution alone proves nothing; the screen only checks that a dust disk would be thermally possible
 * inside the tidal-disruption radius (~1 R_sun for rocky bodies) given the recorded radius/temperature.
 */
export function whiteDwarfDebrisScreen(family: StellarFamily, radiusMetres: number | null, temperatureK: number | null): ScreenResult {
  const tidal = 1.0 * R_SUN;
  if (family !== 'DAZ' && family !== 'DBZ') return { eligible: false, rendered: false, reason: 'only DAZ/DBZ are screened', values: { tidalRadiusMetres: tidal } };
  if (radiusMetres === null || temperatureK === null) return { eligible: false, rendered: false, reason: 'radius or temperature not recorded', values: { tidalRadiusMetres: tidal } };
  const sublimation = radiusMetres / 2 * (temperatureK / 1500) ** 2;
  return { eligible: sublimation < tidal, rendered: false,
    reason: sublimation < tidal ? 'thermally possible compact dust disk (screen only; rendering separately gated)' : 'dust would sublimate inside the tidal radius',
    values: { tidalRadiusMetres: tidal, sublimationRadiusMetres: sublimation } };
}

/**
 * ST-BH addendum: Sagittarius A*-like weak hot-flow SUPPLY screen from the ACTUAL resolved system.
 * Eligible only if at least one star orbits the supermassive hole with a recorded orbit, radius and
 * temperature (a plausible wind donor); otherwise the supply is UNKNOWN and the effect is withheld.
 * The recorded Elite mass is used, never a real-world substitute.
 */
export function sgrAStarSupplyScreen(tree: BodyTree, hole: BodyNode): ScreenResult {
  if (textField(hole.scan, 'StarType') !== 'SupermassiveBlackHole') return { eligible: false, rendered: false, reason: 'not a supermassive black hole', values: {} };
  const mass = numberField(hole.scan, 'StellarMass');
  let donors = 0;
  for (const id of hole.children) {
    const child = tree.nodes.get(id);
    if (!child || child.kind !== 'Star' || !child.orbit.geometry) continue;
    if (numberField(child.scan, 'Radius') !== null && numberField(child.scan, 'SurfaceTemperature') !== null) donors++;
  }
  return donors > 0
    ? { eligible: true, rendered: false, reason: 'resolved stellar wind donors orbit the hole (weak hot flow conditional on Stellar interactions)', values: { donors, massSolar: mass } }
    : { eligible: false, rendered: false, reason: 'material supply unknown in the resolved system: weak hot flow withheld', values: { donors, massSolar: mass } };
}
