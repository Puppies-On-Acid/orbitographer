import {
  ATMOSPHERE_MODEL_VERSION, DISPLAY_DEFAULT_SCALE_HEIGHT, DISPLAY_MAX_SCALE_HEIGHT, DISPLAY_MIN_SCALE_HEIGHT,
  atmosphereTopAltitude, multipleScatteringFactor
} from './atmosphereOptics.ts';
import type { AtmosphereOptics, Rgb } from './atmosphereOptics.ts';
import { GAS_CLASS_PHYSICS } from './gasGiantPhysics.ts';
import type { GasColumnOptics, GasGiantFacts } from './gasGiantPhysics.ts';

/**
 * Issue #102 limb-haze remediation (owner acceptance 2026-12-06: "the haze
 * around the planetary limb looks more glossy than anything else; the haze on
 * terrestrial planets looks much more convincing").
 *
 * Root cause: a gas giant drew ALL of its column scattering on the opaque
 * sphere, with no atmosphere above the silhouette. Near the edge the grazing
 * airmass (capped at the PHYSICAL sqrt(pi R / 2H), 40-300) saturates the layer
 * scatter while the deck term vanishes, so the lit limb stayed near full
 * brightness to the last pixel and then stopped dead at the silhouette: a
 * bright rim on a hard edge, which reads as a polished (glossy) ball.
 * Terrestrial worlds instead get the shared limb shell, whose haze continues
 * above the surface and fades outward over a resolvable display scale height.
 *
 * Fix (gas-limb-1): the SAME shell (`createAtmosphereShell`, CPU reference
 * `atmosphereScattering.ts`) now draws above every gas giant that has a drawn
 * column, fed by the giant's own column optics (this adapter); and the disc's
 * VIEW-path limb airmass uses the same display geometry as that shell, so the
 * disc edge hands over to the shell instead of ending in a saturated rim. The
 * incidence (sun) path keeps the physical cap: the accepted terminator and
 * atmospheric-depth shading are unchanged.
 *
 * Physical content (no new invented data):
 * - Optical depths are exactly the drawn (albedo-fitted) column above the
 *   reflecting level: Rayleigh from the recorded/proxy composition and
 *   gravity, the class's illustrative haze, and methane/water absorption.
 * - The scale height is H = RT/(Mg) from the recorded temperature, gravity
 *   and mean molar mass (gasGiantPhysics), shown with the terrestrial display
 *   floor (0.7 % of the radius) so the limb is resolvable: the vertical
 *   optical depth is unchanged, the limb optical depth is lower than physical
 *   by about sqrt(H / H_display). Missing T or R: the terrestrial default.
 * - The haze is distributed like the gas (illustrative: no measured aerosol
 *   profile); the shell's multiple-scattering source uses the shared
 *   Monte-Carlo-calibrated two-stream factor.
 * Disc shading keeps its own nadir anchoring, Henyey-Greenstein haze phase
 * and standard tone mapping (accepted art); only its limb airmass changes.
 */
export const GAS_LIMB_VERSION = 'gas-limb-1';
/** Aerosol scale height relative to the gas (illustrative; no recorded profile). */
export const GAS_LIMB_HAZE_HEIGHT_RATIO = 1;

export interface GasLimbGeometry {
  /** Gas scale height of the display geometry, planet radii (shared with the shell). */
  displayScaleHeight: number;
  /** Hydrostatic H / R, when temperature, gravity and radius are recorded. */
  physicalScaleHeight: number | null;
  /** Disc VIEW-path limb airmass cap of that display geometry: sqrt(pi / (2 H_display)). */
  airmassCap: number;
}

export function gasLimbGeometry(facts: Pick<GasGiantFacts, 'scaleHeightM' | 'radiusM'>): GasLimbGeometry {
  const ratio = facts.scaleHeightM !== null && facts.radiusM !== null && facts.radiusM > 0 ? facts.scaleHeightM / facts.radiusM : null;
  const physicalScaleHeight = ratio !== null && Number.isFinite(ratio) && ratio > 0 ? ratio : null;
  const displayScaleHeight = physicalScaleHeight === null ? DISPLAY_DEFAULT_SCALE_HEIGHT
    : Math.min(DISPLAY_MAX_SCALE_HEIGHT, Math.max(DISPLAY_MIN_SCALE_HEIGHT, physicalScaleHeight));
  return { displayScaleHeight, physicalScaleHeight, airmassCap: Math.sqrt(Math.PI / (2 * displayScaleHeight)) };
}

/** The drawn column with the disc's VIEW-path limb airmass of the shared display
 * geometry; the incidence path keeps the physical cap (accepted terminator). */
export function withGasLimbGeometry(optics: GasColumnOptics, facts: Pick<GasGiantFacts, 'scaleHeightM' | 'radiusM'>): GasColumnOptics {
  return { ...optics, limbAirmassCap: gasLimbGeometry(facts).airmassCap };
}

/**
 * Limb-shell optics of a gas giant (null without a drawn column: unknown
 * gravity, Low quality or the atmosphere switch off upstream).
 * `optics` must be the DRAWN column (the recipe's albedo-fitted optics).
 */
export function gasLimbOptics(recipe: { model: { facts: GasGiantFacts }; optics: GasColumnOptics | null }): AtmosphereOptics | null {
  const column = recipe.optics, facts = recipe.model.facts;
  if (!column) return null;
  const physics = GAS_CLASS_PHYSICS[facts.kind];
  const albedo = physics.haze.albedo as Rgb;
  const hazeTau = [0, 1, 2].map(c => column.hazeScatterTau[c] / Math.max(albedo[c], 1e-6)) as unknown as Rgb;
  const absorptionTau = [0, 1, 2].map(c => Math.max(0, column.extinctionTau[c] - column.rayleighTau[c] - hazeTau[c])) as unknown as Rgb;
  const multipleScattering = [0, 1, 2].map(c => {
    const scattering = column.rayleighTau[c] + column.hazeScatterTau[c];
    const g = scattering > 0 ? column.hazeScatterTau[c] * column.hazeG / scattering : 0;
    return multipleScatteringFactor(scattering, column.extinctionTau[c], g);
  }) as unknown as Rgb;
  const geometry = gasLimbGeometry(facts);
  const hazeScaleHeight = geometry.displayScaleHeight * GAS_LIMB_HAZE_HEIGHT_RATIO;
  const topAltitude = atmosphereTopAltitude(Math.max(...column.rayleighTau) + Math.max(...absorptionTau), Math.max(...hazeTau),
    geometry.displayScaleHeight, hazeScaleHeight);
  return {
    version: ATMOSPHERE_MODEL_VERSION,
    rayleighTau: column.rayleighTau, absorptionTau, hazeTau, hazeAlbedo: albedo, hazeG: column.hazeG, multipleScattering,
    displayScaleHeight: geometry.displayScaleHeight, physicalScaleHeight: geometry.physicalScaleHeight ?? undefined,
    hazeScaleHeight, topAltitude,
    rayleighProvenance: facts.compositionSource === 'recorded' ? 'derived' : 'illustrative',
    hazeLabel: physics.hazeLabel,
    geometryProvenance: geometry.physicalScaleHeight !== null ? 'derived' : 'illustrative'
  };
}
