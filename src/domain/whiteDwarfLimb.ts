/**
 * Temperature- and family-dependent white-dwarf limb
 * darkening for the visible display (V band, 550 nm), linear law I(mu)/I(1) = 1 - u (1 - mu).
 *
 * Source: a physics-based proxy, NOT transcribed model-atmosphere tables (those were not available
 * to this build; recorded as a deviation in the ledger). Grey Eddington atmosphere
 * T^4(tau) = 3/4 Teff^4 (tau + 2/3) with the Eddington-Barbier relation I_lambda(mu) ~
 * B_lambda(T(tau = mu)); u is the least-squares linear-law fit over mu in [0, 1]. Helium/carbon/
 * metal atmospheres (DB/DO/DQ/DZ groups) use the same law (grey proxy); D, DX and DC (no reliable
 * spectral family) use a conservative fixed fallback. Display only; tested against an independent
 * re-evaluation of the same integral (tests/issue105Followup.test.ts).
 */
const H = 6.62607015e-34, C = 299792458, K = 1.380649e-23, LAMBDA = 550e-9;
const planck = (T: number) => 1 / Math.expm1(H * C / (LAMBDA * K * T));
export const WD_LIMB_FALLBACK = 0.4;

/** Grey Eddington-Barbier linear limb-darkening coefficient at 550 nm for an effective temperature. */
export function eddingtonBarbierLimb(temperatureK: number): number {
  const T = Math.min(Math.max(temperatureK, 3000), 300000);
  const intensity = (mu: number) => planck(T * Math.pow(0.75 * (mu + 2 / 3), 0.25));
  const top = intensity(1);
  // Least-squares fit of y = 1 - u x (x = 1 - mu) on a uniform mu grid.
  let sxy = 0, sxx = 0;
  for (let i = 0; i <= 100; i++) { const mu = i / 100, x = 1 - mu, y = 1 - intensity(mu) / top; sxy += x * y; sxx += x * x; }
  return sxy / sxx;
}

/** Limb coefficient for a white-dwarf group; null temperature or D/DX/DC -> conservative fallback. */
export function whiteDwarfLimbCoefficient(group: string, temperatureK: number | null): number {
  if (temperatureK === null || !(temperatureK > 0) || group === 'DC') return WD_LIMB_FALLBACK;
  return eddingtonBarbierLimb(temperatureK);
}
