import type { Rgb } from './atmosphereOptics.ts';
import { GAS_DISPLAY_LIMITS } from './gasGiantPhysics.ts';
import type { GasColumnOptics } from './gasGiantPhysics.ts';

/**
 * CPU reference of the gas-giant column shading (`rendering/gasMaterial.ts`
 * GLSL must change together; bump GAS_COLUMN_SHADING_VERSION and keep the
 * native parity check `scripts/pre-m6/gas-giant-native.mjs gpu` passing).
 *
 * Model (per R, G, B; E = the star's display irradiance at normal incidence):
 *   radiance * pi / E = A_deck mu0 T + S
 *   T = exp(-tau_ext (m0 + m))                 direct transmission, both paths
 *   S = (tau_R P_R + omega tau_a P_HG) / (4 tau_ext) * m / (m + m0) * (1 - T)
 *     single scattering of a homogeneous layer above a Lambertian deck
 *     (Chandrasekhar 1960; thin limit omega P tau / (4 mu)).
 * m = airmass(mu) = 1 / sqrt(mu^2 + 1/cap^2): plane-parallel 1/mu, capped by
 * the spherical shell (cap = sqrt(pi R / 2H)) so the limb stays finite. The view
 * path m of drawn giants uses the DISPLAY H of their limb shell (`limbAirmassCap`,
 * gasLimbHaze.ts, gas-column-5); the incidence path m0 keeps the physical cap.
 *
 * Nadir anchoring: the baked cloud map is the approved appearance seen
 * straight down. The deck albedo is solved so that at nadir (mu = mu0 = 1,
 * backscatter) the total equals the map for EVERY pixel:
 *   f = min(1, A_map / S_n)       layer share (gas-column-2)
 *   A_deck = (A_map - f S_n) / T_n,   and the layer scatter is scaled by f.
 * Where the map is darker than the layer's own nadir scatter, the haze above
 * that pixel is thinned in proportion (dark belts read as clearer columns, as
 * on real giants, where belts are the clearer, downwelling regions) instead of
 * clamping the deck to zero, which lifted dark belts to a uniform veil
 * (gas-column-1; integration code review, 2026-11-22). Pixels with
 * A_map >= S_n are unchanged.
 * The layer therefore only REDISTRIBUTES light with angle: limb veiling and
 * colour, terminator softening, forward-scattering crescents. With zero
 * optical depth it is exactly Lambert (the pre-refinement gas shading).
 * Scattering of the layer fades in over mu0 in [0, TWILIGHT_MU0] so the
 * self-shadowed night side receives none.
 */
// gas-column-5 (Issue #102 limb haze): the VIEW-path airmass cap is the display
// geometry shared with the limb shell (gasLimbHaze.ts, `limbAirmassCap`); the
// incidence path keeps the physical cap (accepted terminator); formula unchanged.
export const GAS_COLUMN_SHADING_VERSION = 'gas-column-5';
export const TWILIGHT_MU0 = 0.02;

/**
 * gas-column-3 (Issue #102): illustrative localized emission (fictional game
 * lore: rare bioluminescent upper-cloud radioplankton; exact radiance and
 * spectrum UNMEASURED). The map's alpha packs a mask (1 - alpha); emission is
 * added AFTER reflected light, so it is independent of stellar irradiance,
 * eclipses and ring shadows, and is attenuated only by the column above it
 * along the VIEW path. With mask 0 (every non-emissive map) it is exactly zero.
 * Radiance is in display units relative to the reference exposure (the
 * display key irradiance is 5): calibrate against in-game observations.
 */
export const GGG_EMISSION_RADIANCE = 0.3;
export function gasColumnEmission(mask: number, emissionLinear: Rgb, scale: number, optics: GasColumnOptics | null, muRaw: number): Rgb {
  const extinction = optics?.extinctionTau ?? [0, 0, 0];
  const m = gasAirmass(Math.max(muRaw, 0), optics ? viewCap(optics) : GAS_DISPLAY_LIMITS.defaultAirmassCap);
  return [0, 1, 2].map(i => mask * scale * emissionLinear[i] * Math.exp(-extinction[i] * m)) as unknown as Rgb;
}

/** View-path airmass cap (gas-column-5): the limb shell's display geometry when set. */
export const viewCap = (optics: GasColumnOptics) => optics.limbAirmassCap ?? optics.airmassCap;

export function gasAirmass(mu: number, cap: number): number {
  // Same finite floor as the GLSL (a star on the horizon must not yield NaN).
  return 1 / Math.sqrt(Math.max(mu * mu + 1 / (cap * cap), 1e-6));
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Layer single scattering S per channel (A mu0 units). `cosScatter` = cos of
 * the angle between the incoming beam direction and the outgoing ray (-1 = back). */
export function gasLayerScatter(optics: GasColumnOptics, m0: number, m: number, cosScatter: number): Rgb {
  const pr = 0.75 * (1 + cosScatter * cosScatter);
  const g = optics.hazeG, d = 1 + g * g - 2 * g * cosScatter;
  const ph = (1 - g * g) / (d * Math.sqrt(d));
  return [0, 1, 2].map(i => {
    const ext = Math.max(optics.extinctionTau[i], 1e-6);
    return (optics.rayleighTau[i] * pr + optics.hazeScatterTau[i] * ph) / (4 * ext) * (m / (m + m0)) * (1 - Math.exp(-ext * (m + m0)));
  }) as unknown as Rgb;
}

/** Per-body constants (uploaded as uniforms): nadir scatter and transmission. */
export function gasNadir(optics: GasColumnOptics): { scatter: Rgb; transmission: Rgb } {
  const m0 = gasAirmass(1, optics.airmassCap), m = gasAirmass(1, viewCap(optics));
  return {
    scatter: gasLayerScatter(optics, m0, m, -1),
    transmission: optics.extinctionTau.map(t => Math.exp(-t * (m0 + m))) as unknown as Rgb
  };
}

/** Largest share of the giant's mean cloud albedo the layer may supply at nadir. */
export const MAP_CONSISTENCY_FRACTION = 0.5;

/**
 * Map consistency: the baked map IS the nadir reflectance, so the layer's own
 * nadir scatter must stay below it, or the deck would be solved to black and
 * the bands would vanish under a bright veil (a dark Class III under a thick
 * Rayleigh column; the owner reference GAS-013, a 0.39 g Class III, is dark
 * violet in game). Every optical depth is scaled by ONE factor (spectral
 * shape and the limb/terminator behaviour are kept) until the nadir scatter
 * is at most MAP_CONSISTENCY_FRACTION of `albedo` (linear, the family's mid
 * cloud colour) in every channel. Returns the optics unchanged when they fit.
 */
export function fitOpticsToAlbedo(optics: GasColumnOptics, albedo: Rgb, fraction = MAP_CONSISTENCY_FRACTION): { optics: GasColumnOptics; scale: number } {
  const scaled = (s: number): GasColumnOptics => ({
    ...optics,
    rayleighTau: optics.rayleighTau.map(t => t * s) as unknown as Rgb,
    hazeScatterTau: optics.hazeScatterTau.map(t => t * s) as unknown as Rgb,
    extinctionTau: optics.extinctionTau.map(t => t * s) as unknown as Rgb
  });
  const fits = (o: GasColumnOptics) => gasNadir(o).scatter.every((s, i) => s <= fraction * albedo[i]);
  if (fits(optics)) return { optics, scale: 1 };
  let lo = 0, hi = 1;
  for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (fits(scaled(mid))) lo = mid; else hi = mid; }
  return { optics: scaled(lo), scale: lo };
}

/**
 * Reflected "A mu0" factor for one star: multiply by E / pi for radiance.
 * `mapAlbedo` = linear albedo from the baked map; `mu0`, `mu` = cosines of
 * the star and view directions with the normal; `cosScatter` as above.
 * Null optics: exactly Lambert.
 */
export function gasColumnReflectance(mapAlbedo: Rgb, mu0Raw: number, muRaw: number, cosScatter: number, optics: GasColumnOptics | null): Rgb {
  const mu0 = Math.max(mu0Raw, 0), mu = Math.max(muRaw, 0);
  if (!optics) return mapAlbedo.map(a => a * mu0) as unknown as Rgb;
  const nadir = gasNadir(optics);
  const m0 = gasAirmass(mu0, optics.airmassCap), m = gasAirmass(mu, viewCap(optics));
  const scatter = gasLayerScatter(optics, m0, m, cosScatter);
  const twilight = smoothstep(0, TWILIGHT_MU0, mu0);
  return [0, 1, 2].map(i => {
    const share = Math.min(1, mapAlbedo[i] / Math.max(nadir.scatter[i], 1e-6));
    const deck = (mapAlbedo[i] - nadir.scatter[i] * share) / nadir.transmission[i];
    return deck * mu0 * Math.exp(-optics.extinctionTau[i] * (m0 + m)) + scatter[i] * share * twilight;
  }) as unknown as Rgb;
}
