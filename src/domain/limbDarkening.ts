import { LIMB_TABLE_DWARF, LIMB_TABLE_GIANT } from './limbDarkeningTable.ts';

/**
 * Temperature- and gravity-dependent limb darkening from PUBLISHED
 * model-atmosphere coefficients (Claret & Bloemen 2011; see limbDarkeningTable.ts), replacing the
 * former hand-tuned linear law. Quadratic law per display band (R <- Johnson R, G <- V, B <- B):
 *   I(mu) / I(1) = 1 - a (1 - mu) - b (1 - mu)^2,
 * so the limb is dimmer AND redder, by an amount that follows the recorded temperature.
 *
 * Gravity: log g from the RECORDED mass and radius when both exist (else the class default);
 * the table is interpolated linearly between log g 2.0 (giants) and 4.5 (dwarfs) and clamped
 * outside. Display only: no luminosity, flux or irradiance uses it.
 */
export const LIMB_DARKENING_VERSION = 'limb-claret2011-1';

export interface QuadraticLimb {
  /** Linear coefficients a for the R, G, B display bands. */
  readonly a: readonly [number, number, number];
  /** Quadratic coefficients b for the R, G, B display bands. */
  readonly b: readonly [number, number, number];
}

const G_SI = 6.674e-11, SOLAR_MASS_KG = 1.98847e30;

/** log10 of the surface gravity in cgs from recorded mass (solar) and radius (m), else null. */
export function recordedLogG(massSolar: number | null | undefined, radiusMetres: number | null | undefined): number | null {
  if (!(massSolar! > 0) || !(radiusMetres! > 0)) return null;
  const g = G_SI * massSolar! * SOLAR_MASS_KG / (radiusMetres! * radiusMetres!) * 100;
  return Number.isFinite(g) && g > 0 ? Math.log10(g) : null;
}

function rowAt(table: readonly (readonly number[])[], T: number): number[] {
  if (T <= table[0][0]) return [...table[0]];
  const last = table[table.length - 1];
  if (T >= last[0]) return [...last];
  let i = 1;
  while (table[i][0] < T) i++;
  const lo = table[i - 1], hi = table[i], f = (T - lo[0]) / (hi[0] - lo[0]);
  return lo.map((v, k) => v + (hi[k] - v) * f);
}

/**
 * Quadratic coefficients at a temperature and log g. Each band's coefficients are limited so the
 * extreme limb keeps at least 2 % of the centre (the coolest PHOENIX fits reach 0 or below at
 * mu = 0) and never brightens toward the limb.
 */
export function quadraticLimb(temperatureK: number, logG: number): QuadraticLimb {
  const dwarf = rowAt(LIMB_TABLE_DWARF, temperatureK);
  const giantMax = LIMB_TABLE_GIANT[LIMB_TABLE_GIANT.length - 1][0], giantMin = LIMB_TABLE_GIANT[0][0];
  // The giant grid covers only its own temperature range; outside it the dwarf row is used.
  const giant = temperatureK >= giantMin && temperatureK <= giantMax ? rowAt(LIMB_TABLE_GIANT, temperatureK) : dwarf;
  const w = Math.min(1, Math.max(0, (logG - 2.0) / 2.5));
  const row = dwarf.map((v, k) => giant[k] + (v - giant[k]) * w);
  const band = (a: number, b: number): [number, number] => {
    const edge = 1 - a - b;
    if (edge >= 0.02) return [a, b];
    const s = 0.98 / Math.max(a + b, 1e-6);
    return [a * s, b * s];
  };
  const [aR, bR] = band(row[1], row[2]), [aG, bG] = band(row[3], row[4]), [aB, bB] = band(row[5], row[6]);
  return { a: [aR, aG, aB], b: [bR, bG, bB] };
}

/** I(mu)/I(1) for one band (CPU reference of the GLSL `stellarLimbLaw`). */
export function limbIntensity(limb: QuadraticLimb, band: 0 | 1 | 2, mu: number): number {
  const x = 1 - Math.max(0, Math.min(1, mu));
  return Math.max(0, 1 - limb.a[band] * x - limb.b[band] * x * x);
}
