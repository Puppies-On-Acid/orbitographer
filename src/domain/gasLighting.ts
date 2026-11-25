/** Three-band Planck approximation, white-balanced to a 5772 K review sun.
 * This is a restrained illuminant tint, not CIE spectral integration or stellar art.
 *
 * Since M3 Priority 3.5 it is used ONLY for the approved stellar photosphere
 * display colour (`stellarAppearance.ts`) and must stay byte-identical to
 * preserve those identities. Planetary illumination no longer uses it, nor a
 * single "dominant" star: see `stellarRadiometry.ts` (physical per-star
 * W/m^2, CIE visible response) and `rendering/lightingDisplay.ts`. */
export function gasStellarTint(temperature: number | null): number {
  if (temperature === null || !Number.isFinite(temperature) || temperature <= 0) return 0xffffff;
  const t = Math.max(1500, Math.min(40000, temperature));
  const channels = [650e-9, 550e-9, 450e-9].map(wavelength =>
    Math.expm1(0.01438777 / (wavelength * 5772)) / Math.expm1(0.01438777 / (wavelength * t)));
  const maximum = Math.max(...channels);
  const bytes = channels.map(value => {
    const linear = value / maximum;
    return Math.round(255 * (linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055));
  });
  return (bytes[0] << 16) | (bytes[1] << 8) | bytes[2];
}
