/**
 * Stellar appearance interpretation.
 *
 * Natural favours restrained, plausible visible-light appearance; Enhanced reveals more of the
 * same modeled, explicitly illustrative structure (surface contrast, faculae, plasma, winds,
 * transients). Both modes share one underlying activity state, event identity and timing, the
 * same eligibility and the same physical luminosity / irradiance / geometry. Enhanced never
 * enables an ineligible or switched-off effect, and is not a calibrated spectral image.
 */
export type StellarDetail = 'natural' | 'enhanced';
export const STELLAR_DETAILS: readonly StellarDetail[] = ['natural', 'enhanced'];
export const DEFAULT_STELLAR_DETAIL: StellarDetail = 'natural';

/** Display gains for extended plasma / outflow presentation (state unchanged). */
export const PLASMA_GAINS = Object.freeze({
  natural: Object.freeze({ filamentOpacity: 0.65, offDiscEmission: 0.85, corona: 0.25, wind: 0.85, spicules: 0.7 }),
  enhanced: Object.freeze({ filamentOpacity: 1.45, offDiscEmission: 1.35, corona: 1.4, wind: 1.35, spicules: 1.3 })
});
