/**
 * M5 Package B (ORR-084): one source for the BODY INSPECTOR's model and data
 * notes (formerly a stack of paragraphs above the rotating 3D preview).
 *
 * Each note keeps the SAME provenance text as before (recorded / derived /
 * illustrative / unknown, physical starlight, stellar model disclosures) but
 * is presented in two places:
 * - a short status chip in one compact row UNDER the 3D model, only for
 *   genuine warnings (missing or unknown data, unlit bodies, data checks) and
 *   a few essential states (starlight, display assistance, illustrative
 *   overlays). Never a paragraph;
 * - the full text in the inspector's collapsible "MODEL & DATA NOTES" group,
 *   readable with the keyboard and screen readers (not hover-only).
 *
 * Pure apart from reading the same view preferences the preview renders
 * with; it never changes appearance, physics or lighting.
 */
import { useMemo } from 'react';
import type { BodyNode, BodyTree } from '../domain/types.ts';
import { numberField } from '../domain/types.ts';
import { classifyAppearance } from '../domain/appearance.ts';
import { stellarRecipe } from '../domain/stellarAppearance.ts';
import { neutronAtypicalMassNote, neutronCompactnessNote, neutronProfileBadge, neutronProfileNotice, stellarActivityNotice } from '../domain/stellarActivityNotes.ts';
import { stellarModelRows } from '../domain/stellarModelRows.ts';
import type { ModelRow } from '../domain/stellarModelRows.ts';
import { limbLightBendingDeg, whiteDwarfClass } from '../domain/whiteDwarfs.ts';
import { evolvedStarEnvironment } from '../domain/evolvedStarEnvironment.ts';
import { unusualStellarClass } from '../domain/unusualStellarFamilies.ts';
import { hotSupergiantClass } from '../domain/hotSupergiants.ts';
import { coolGiantClass } from '../domain/coolGiants.ts';
import { formatLength } from '../domain/blackHoleLens.ts';
import { pulsarBeamModel } from '../domain/neutronEmission.ts';
import { environmentFitText, youngStarEnvironment } from '../domain/youngStarEnvironment.ts';
import type { EnvironmentFit } from '../domain/youngStarEnvironment.ts';
import { terrestrialRecipe, terrestrialSummary } from '../domain/terrestrialRecipe.ts';
import { atmosphericAerosol, cloudDeckFor } from '../domain/atmosphericClouds.ts';
import { GASES, assessAtmosphere, usesCompactAtmosphere } from '../domain/atmosphereOptics.ts';
import { interpretAtmosphere } from '../domain/atmosphericInterpretation.ts';
import { gasRecipe } from '../domain/gasAppearance.ts';
import { gasLimbOptics } from '../domain/gasLimbHaze.ts';
import { F_SED, describeDeck } from '../domain/gasAtmosphereLayers.ts';
import { GGG_CATALOGUE_STATUS, GGG_VERDICT_LABELS, gggEvidence, isRecordedGiant } from '../domain/gasGiantEvidence.ts';
import { ringModel } from '../domain/planetaryRings.ts';
import { lightingGeometryAt } from '../domain/illuminationGeometry.ts';
import { computeSystemIllumination, systemSources } from '../domain/stellarRadiometry.ts';
import type { TargetIllumination } from '../domain/stellarRadiometry.ts';
import { observerAdaptation, systemLightingExposure } from './lightingDisplay.ts';
import type { SurfaceViewMode } from './materials.ts';
import type { PlanetDisplayMode } from './planetVisibility.ts';
import { useBrownDwarfView } from './brownDwarfView.ts';
import { ultracoolLighting } from './ultracoolLighting.ts';
import type { UltracoolFamily } from '../domain/ultracoolIllumination.ts';
import { useYoungStarEnvironment } from './youngStarView.ts';
import { useEvolvedStarEnvironment } from './evolvedStarView.ts';
import { useCompactStarEffects } from './compactStarView.ts';
import { useTerrestrialLibrary } from './terrestrialView.ts';
import { useRenderFeatures } from './renderFeatureView.ts';
import { DEFAULT_RENDER_FEATURES, renderPlan, type RenderFeatures } from '../domain/renderFeatures.ts';
import { lowQualityAppearance } from '../domain/lowQualityAppearance.ts';
import { usePlanetDisplayMode } from './planetDisplayView.ts';

export type BodyModelNoteId = 'lighting' | 'display' | 'quality' | 'terrain' | 'atmosphere' | 'rings' | 'stellar' | 'brown-dwarf' | 'companion-light' | 'gas-subtype' | 'gas-model' | 'gas-decks' | 'ggg';
export interface BodyModelNote {
  readonly id: BodyModelNoteId;
  /** Section label in the inspector details. */
  readonly title: string;
  /** One-line summary (the former visible line; still the QA-hook text). */
  readonly summary: string;
  /** Full provenance text; lines separated by "\n". */
  readonly detail: string;
  /** Short status chip under the 3D model, or null for details-only notes. */
  readonly chip: string | null;
  /** Genuine missing/unknown-data or unlit state: always surfaced as a chip. */
  readonly warning: boolean;
  /** Structured illustrative-model rows (stellar note) and the lead text shown
   * with them (the class description; the rows replace the long activity paragraph in the UI). */
  readonly rows?: readonly ModelRow[];
  /** What the inspector shows in place of `detail` (owner review, follow-up): only what
   * neither the note's rows nor another inspector section already says. `detail` stays complete. */
  readonly lead?: string;
  /** Existing QA/data hooks (`data-*` attribute values). */
  readonly data?: Readonly<Record<string, string>>;
  /** Lighting note only: the physical solution behind it (DEV/QA hook). */
  readonly illumination?: TargetIllumination;
}

function formatFlux(wm2: number): string {
  if (wm2 === 0) return '0 W/m²';
  const units: [number, string][] = [[1e9, 'GW'], [1e6, 'MW'], [1e3, 'kW'], [1, 'W'], [1e-3, 'mW'], [1e-6, 'µW']];
  const [scale, unit] = units.find(([value]) => wm2 >= value) ?? [1e-9, 'nW'];
  return (wm2 / scale).toPrecision(3) + ' ' + unit + '/m²';
}
function formatDistance(metres: number): string {
  const au = metres / 149_597_870_700;
  return au >= 0.01 ? au.toPrecision(3) + ' AU' : Math.round(metres / 1000).toLocaleString('en-US') + ' km';
}

/** Display-only observer exposure of a system in photographic stops (0 = none). */
export function observerExposureStops(tree: BodyTree, estimates = false): number {
  return Math.log2(observerAdaptation(systemLightingExposure(tree, estimates).adaptationVisibleWm2));
}

/** Honest starlight summary for a planet: physical W/m^2 per star at the
 * simulated UTC, unavailable stars and what the display does on top.
 * `estimates` (Exploration and not Recorded Data Only) adds the
 * labelled illustrative lighting. It is never mixed into the physical figures. */
export function planetLightingNotice(tree: BodyTree, body: BodyNode, utcMs: number, estimates = false): { summary: string; text: string; illumination: TargetIllumination } {
  const illumination = computeSystemIllumination(tree, utcMs, body.id, lightingGeometryAt(tree, utcMs, { estimates }));
  const prefix = tree.name.replace(/ · DEMO$/, '') + ' ';
  const name = (id: number) => { const n = tree.nodes.get(id)?.name ?? 'Star ' + id; return n.startsWith(prefix) ? n.slice(prefix.length) : n; };
  const stops = observerExposureStops(tree, estimates);
  const display = ' Display: bounded absolute visible-light gain with a compressed bright range; no ambient/night-side fill.'
    + (stops > 0.05 ? ' Observer exposure +' + stops.toFixed(1) + ' stops: the display camera adapts (partially, bounded) to this dim system; this adds no light and is the same for every body here.' : '')
    + ' Eclipses (M5 Package E): each star is treated as a finite, uniformly bright disc and dimmed separately by every planet, moon or nearer star with a recorded Radius and a resolved position (umbra, penumbra, annular; computed from physical positions at the shown UTC, never from LOG/EXAG). Bodies without a recorded Radius or position cast no shadow; occluder atmospheres, limb darkening and refraction are not modelled.'
    + ' A body’s OWN rings shadow it and are shadowed by it (see the rings note); atmospheric scattering is drawn only at High texture quality (see the atmosphere note).';
  const parts = illumination.contributions.map(c => {
    const temperature = tree.nodes.get(c.sourceId)?.scan.SurfaceTemperature;
    const detail = '(' + (typeof temperature === 'number' ? Math.round(temperature) + ' K, ' : '') + formatDistance(c.distanceM!) + ')';
    if (c.status === 'contributing') return name(c.sourceId) + ' ' + formatFlux(c.bolometricWm2) + ' ' + detail;
    if (c.status === 'estimated') return name(c.sourceId) + ' ≈' + formatFlux(c.bolometricWm2) + ' ESTIMATED ' + detail + ' on an illustrative orbit';
    return name(c.sourceId) + ': ' + (c.status === 'black-hole' ? 'black hole, no photospheric light' : c.reason ?? c.status);
  });
  const estimatedText = illumination.estimated > 0
    ? ' ESTIMATED (Exploration only, not measured): ' + illumination.estimated + ' star' + (illumination.estimated === 1 ? ' is' : 's are')
      + ' not located relative to this body by complete recorded orbits. Each uses an illustrative orbit built from its recorded orbit sizes and periods with a seeded orientation and phase (the same placement as the schematic orbits), and the same blackbody irradiance from its recorded Radius and SurfaceTemperature. Directions, phases and eclipses are therefore not measured: no eclipse is drawn from them, and Physical view shows no light from these stars.'
    : '';
  if (illumination.contributing === 0 && illumination.estimated === 0) {
    const why = illumination.reason ?? 'No starlight';
    return { illumination, summary: 'Starlight ' + (illumination.status === 'known' ? 'none modelled' : 'unknown') + ' · unlit (no invented illumination)',
      text: 'Starlight ' + (illumination.status === 'known' ? 'none modelled' : 'unknown') + ': ' + why + '.'
      + (parts.length ? ' ' + parts.join(' · ') + '.' : '') + ' No artificial inspection light is supplied; reflective surfaces remain unlit.' };
  }
  const total = illumination.contributions.length + ' star' + (illumination.contributions.length === 1 ? '' : 's');
  if (illumination.contributing === 0) {
    return { illumination,
      summary: 'Starlight ≈' + formatFlux(illumination.displayBolometricWm2) + ' bolometric · ESTIMATED · ' + illumination.estimated + '/' + total + ' (Exploration, illustrative geometry)',
      text: 'Starlight ESTIMATED: total ≈' + formatFlux(illumination.displayBolometricWm2) + ' bolometric from ' + illumination.estimated + ' of ' + total + '.'
        + estimatedText + ' ' + parts.join(' · ') + '.' + display };
  }
  const label = illumination.status === 'known' ? 'KNOWN' : 'PARTIAL';
  return { illumination, summary: 'Starlight ' + formatFlux(illumination.totalBolometricWm2) + ' bolometric · ' + illumination.contributing + '/'
      + total + ' · ' + label.toLowerCase() + (illumination.estimated ? ' + ' + illumination.estimated + ' estimated (≈' + formatFlux(illumination.displayBolometricWm2 - illumination.totalBolometricWm2) + ')' : '') + ' (blackbody estimate)',
    text: 'Starlight at simulated UTC (' + label + ', blackbody approximation from recorded Radius and SurfaceTemperature): total '
    + formatFlux(illumination.totalBolometricWm2) + ' bolometric from ' + illumination.contributing + ' of '
    + total + '.' + estimatedText + ' ' + parts.join(' · ') + '.' + display };
}

/** Planet display-assistance disclosure (the former visibility line). */
export function planetDisplayNotice(mode: PlanetDisplayMode, exposureStops: number): { summary: string; text: string } {
  return mode === 'exploration'
    ? { summary: 'Exploration · adaptive visibility',
      text: 'Display assistance only: neutral material reveal adapts smoothly to low visible illumination. Known phase directions are retained with a faint dark-side cue. Unknown lighting shows shape only. Scientific flux, spectra and atmospheric opacity are unchanged.' }
    : { summary: 'Physical · stellar light' + (exposureStops > 0.05 ? ' · exposure +' + exposureStops.toFixed(1) + ' EV' : ''),
      text: 'Calculated stellar illumination only (no visibility assistance). Display observer exposure ' + (exposureStops > 0.05 ? '+' + exposureStops.toFixed(1) + ' stops for this dim system (partial, bounded camera adaptation; adds no light, same for every body here).' : 'unadjusted (daylight reference).') + ' Night sides and genuinely negligible light stay dark.' };
}

/** Honest model disclosure for the stellar families: what is recorded, what
 * is calculated under an assumption, and what is purely illustrative. */
export function stellarNotice(body: BodyNode, systemAddress: string, youngEnvironment: boolean, fit?: EnvironmentFit, evolvedEnvironment = false,
  compactEffects = false): string | null {
  const recipe = stellarRecipe(body, systemAddress, false, youngEnvironment, evolvedEnvironment, compactEffects);
  if (!recipe) return null;
  // Append the living-star model disclosure (derived / illustrative / unknown).
  const base = baseStellarNotice(body, systemAddress, youngEnvironment, fit, evolvedEnvironment, compactEffects);
  const activity = stellarActivityNotice(recipe);
  return base ? (activity ? base + ' ' + activity : base) : activity || null;
}
/** Fifth pass E1: light bending at a white dwarf's limb (4GM/(Rc^2), recorded mass and radius); never drawn. */
export function whiteDwarfLensText(massSolar: number | null, radiusMetres: number | null): string {
  const deg = limbLightBendingDeg(massSolar, radiusMetres);
  return deg === null
    ? 'Light bending at the limb is real but tiny (about a hundredth of a degree); it is not computed because StellarMass or Radius is not recorded, and no lens is drawn.'
    : 'Light bending at the limb is real but only about ' + deg.toPrecision(2) + '° (4GM/Rc² from the recorded StellarMass and Radius), far too small to display, so no lens is drawn.';
}

/** `forRows`: the paragraph above the model rows, which never repeats what the rows say (owner review, follow-up). */
function baseStellarNotice(body: BodyNode, systemAddress: string, youngEnvironment: boolean, fit?: EnvironmentFit, evolvedEnvironment = false,
  compactEffects = false, forRows = false): string | null {
  const recipe = stellarRecipe(body, systemAddress, false, youngEnvironment, evolvedEnvironment, compactEffects);
  if (!recipe) return null;
  const tempText = recipe.facts.temperatureK === null ? 'class only (temperature unknown)' : 'recorded temperature';
  if (recipe.family === 'O') {
    const base = 'O-class star: original hot radiative photosphere; colour led by ' + tempText
      + '; fine turbulence and broad structure illustrative, not measured. No wind speed, mass-loss rate, magnetic field, pulsation or surrounding nebula is recorded.';
    if (!recipe.environment) return base + ' Wind is not drawn; enable “Hot & compact stars: Illustrative effects” for an original schematic radiation-driven wind.';
    const env = evolvedStarEnvironment(recipe)!;
    return base + ' ILLUSTRATIVE environment (not detected): ' + env.label + '. Schematic stellar-radius dimensions; flows independently of the photosphere’s rotation.'
      + (fit ? ' ' + environmentFitText(fit) : '');
  }
  const whiteDwarf = whiteDwarfClass(recipe.family);
  if (whiteDwarf) {
    const base = whiteDwarf.name[0].toUpperCase() + whiteDwarf.name.slice(1) + ': original compact high-gravity photosphere; colour led by ' + tempText
      + '. The spectral letters describe absorption features, not visible surface bands; physical radius preserved (REAL size may be sub-pixel). '
      + (whiteDwarf.metals ? 'Metal lines do not imply a metallic surface, debris disk or accretion. ' : '')
      + 'No disk, jet, nebula or companion interaction is recorded; the photosphere draws none (the optional Stellar-interactions overlay may illustrate a companion-fed disk for a screened candidate).'
      + ' ' + whiteDwarfLensText(recipe.facts.massSolar, recipe.facts.radiusMetres);
    if (!whiteDwarf.variable) return base;
    return base + (recipe.variability
      ? ' ILLUSTRATIVE variation ON: subtle schematic nonradial brightness modes; no period, frequency or amplitude is recorded or implied; independent of rotation; fades at high time warp.'
      : ' Pulsator-class code: brightness variation is not drawn; enable “Hot & compact stars: Illustrative effects” for a subtle, unmeasured illustration.');
  }
  const supergiant = hotSupergiantClass(recipe.family);
  if (supergiant) {
    const base = supergiant.name[0].toUpperCase() + supergiant.name.slice(1) + ' (' + supergiant.code + '): original low-gravity photosphere; colour led by '
      + tempText + '; surface structure illustrative, not measured. No wind, mass-loss rate, pulsation period or companion is recorded.';
    if (!recipe.environment) return base + ' Extended atmosphere/wind is not drawn; enable “Evolved stars: Illustrative environment” for an original schematic model.';
    const env = evolvedStarEnvironment(recipe)!;
    return base + ' ILLUSTRATIVE environment (not detected): ' + env.label + '. Schematic stellar-radius dimensions; flows independently of the photosphere’s rotation.'
      + (fit ? ' ' + environmentFitText(fit) : '');
  }
  const giant = coolGiantClass(recipe.family);
  if (giant) {
    const base = giant.name[0].toUpperCase() + giant.name.slice(1) + ' (' + giant.code + '): original low-gravity convective photosphere; colour led by '
      + tempText + '; convection and molecular opacity illustrative, not measured; slow surface evolution is independent of the recorded rotation. '
      + 'No pulsation period, mass-loss rate, dust, chemistry or companion is recorded.';
    if (!recipe.environment) return base + ' Extended atmosphere, outflow and dust are not drawn; enable “Evolved stars: Illustrative environment” for an original schematic model.';
    const env = evolvedStarEnvironment(recipe)!;
    if (env.morphology === 'none') return base + ' ILLUSTRATIVE environment: none drawn for this identity (thin or no extended envelope is a valid variation).';
    return base + ' ILLUSTRATIVE environment (not detected): ' + env.label + '. Schematic stellar-radius dimensions; flows independently of the photosphere’s rotation.'
      + (fit ? ' ' + environmentFitText(fit) : '');
  }
  const unusual = unusualStellarClass(recipe.family);
  if (unusual) {
    const base = unusual.group + ' (' + unusual.code + '): original photosphere; colour led by ' + tempText
      + (unusual.group === 'Wolf-Rayet' ? '; illustrative outflowing wind, schematic extent (shown at EXAG and REAL body size; photosphere radius unchanged).' : '; molecular-band structure illustrative, not measured.');
    if (!recipe.environment) return base + ' Dust, envelopes and nebulae are not recorded; enable “Evolved stars: Illustrative environment” for an original schematic model.';
    const env = evolvedStarEnvironment(recipe)!;
    return base + ' ILLUSTRATIVE environment (not detected): ' + env.label + '. Schematic stellar-radius dimensions, not measured sizes; no companion inferred.'
      + (fit ? ' ' + environmentFitText(fit) : '');
  }
  if (recipe.family === 'N' && recipe.identity !== null) {
    // One source of truth. The illustrative profile drives the badge, this note
    // and the rendering; the legacy M5 jet/beam text applies only without an exact identity.
    const tilt = recipe.facts.axialTiltRad === null ? 'axial tilt not recorded, so the untilted pole is assumed' : 'recorded axial tilt';
    const atypical = [neutronAtypicalMassNote(recipe.facts.massSolar, recipe.facts.radiusMetres),
      neutronCompactnessNote(recipe.facts.massSolar, recipe.facts.radiusMetres)].filter(Boolean).join(' ');
    const base = 'Neutron star: original compact photosphere; physical radius preserved (REAL size is usually sub-pixel); spin axis from the ' + tilt + '.';
    // The profile, its reasons, beams, jets and bursts are the model rows' own lines.
    if (forRows) return base + (atypical ? ' ' + atypical : '');
    return base + ' ' + neutronProfileNotice(recipe, recipe.pulsarBeam) + (atypical ? ' ' + atypical : '');
  }
  if (recipe.family === 'N') {
    // M5 Package C (ORR-085): jets (outflow) vs pulsar beams (radiation).
    const tilt = recipe.facts.axialTiltRad === null ? 'axial tilt not recorded, so the untilted pole is assumed' : 'recorded axial tilt';
    const base = 'Neutron star: original compact photosphere; physical radius preserved (REAL size is usually sub-pixel). '
      + 'Jets: ILLUSTRATIVE collimated outflow along the spin axis (' + tilt + '); knots move outward at a display cadence on simulated time '
      + '(real jet speeds would cross the drawn jet in milliseconds). Length, speed, precession and power are not journal-measured.';
    if (!recipe.pulsarBeam) return base + ' Pulsar beams are not drawn; enable \u201cHot & compact stars: Illustrative effects\u201d for an illustrative beam sweep at the recorded rotation period.';
    const beam = pulsarBeamModel(recipe.facts.rotationPeriodSec, recipe.seed);
    if (beam.status !== 'animated' || beam.periodSec === null) return base + ' Pulsar beams: rotation period not recorded (or invalid), so no beam sweep is drawn.';
    return base + ' ILLUSTRATIVE pulsar beams ON: they sweep with the recorded rotation period (' + Math.abs(beam.periodSec).toPrecision(4) + ' s, '
      + (beam.periodSec < 0 ? 'retrograde' : 'prograde') + '), carried by the star\u2019s own spin phase. Magnetic-axis inclination ('
      + Math.round(beam.obliquityRad * 180 / Math.PI) + '\u00b0), beam width and brightness are illustrative; no pulse phase, beam direction toward any observer or pulsar detection is implied. '
      + 'When single sweeps are too fast for a 30 fps display (high time warp or very short periods) the beams are averaged into the cone they trace.';
  }
  if (recipe.lens) {
    const lens = recipe.lens;
    if (!lens.lensing) return 'Black hole: StellarMass not recorded, so no lens geometry is invented. Dark selection proxy only (faint rim marks the proxy). No disk or jet recorded.';
    return 'Black hole: background lensing calculated from recorded StellarMass under a non-rotating Schwarzschild model assumption (spin unknown). '
      + 'r_s = 2GM/c² = ' + formatLength(lens.schwarzschildRadiusMetres) + '; shadow radius 3√3GM/c² = ' + formatLength(lens.criticalImpactMetres)
      + '. Journal Radius ' + formatLength(lens.journalRadiusMetres) + ' unchanged. Preview starfield is synthetic. No accretion disk or jet: none recorded.';
  }
  if (!recipe.youngStar) return null;
  const name = recipe.family === 'TTS' ? 'T Tauri' : 'Herbig Ae/Be';
  const base = name + ': original young-star photosphere; colour led by ' + tempText + ', illustrative.';
  if (!recipe.environment) return base + ' Disk, accretion and outflow are not recorded; enable “Young stars: Illustrative environment” for an original schematic model.';
  const env = youngStarEnvironment(recipe)!;
  // With model rows, the environment's name is the Disk and debris screens row; the paragraph keeps its geometry.
  return base + (forRows ? ' ILLUSTRATIVE environment (not detected): schematic' : ' ILLUSTRATIVE environment (not detected): ' + env.label + '. Schematic')
    + ' stellar-radius dimensions, not AU; orientation follows the recorded spin axis by assumption; '
    + (env.periodBasis === 'kepler-at-schematic-rim' ? 'disk motion uses Kepler’s law at the schematic rim' : 'disk motion period is illustrative (mass/radius unknown)')
    + (env.spinSenseBasis === 'recorded-stellar-rotation'
      ? '; disk assumed to co-rotate with the recorded stellar spin (' + (env.spinSense > 0 ? 'prograde' : 'retrograde') + '), not measured.'
      : '; prograde disk rotation assumed (stellar rotation not recorded).')
    + (fit ? ' ' + environmentFitText(fit) : '');
}

/**
 * M5 Package D: external (reflected) starlight on an L/T/Y dwarf, the same
 * calculation the orrery and inspector draw. Separates recorded inputs,
 * calculated irradiance and the MODEL-CHOICE albedo; unknown stays unknown.
 */
export function companionLightNotice(tree: BodyTree, body: BodyNode, simTime: number, estimates = false) {
  const t = body.scan.SurfaceTemperature;
  const temperature = typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : null;
  const lit = ultracoolLighting(tree, simTime, body.id, String(body.scan.StarType) as UltracoolFamily, temperature,
    systemLightingExposure(tree, estimates), lightingGeometryAt(tree, simTime, { estimates }));
  const { illumination, balance, reflectance } = lit;
  const albedo = 'model albedo ' + reflectance.albedoY.toFixed(2) + ' (' + reflectance.regime
    + (reflectance.basis === 'assumed-class' ? '; class-typical assumption because the temperature is not recorded' : '; from the recorded temperature') + ')';
  const own = 'The dwarf never lights itself: its own thermal glow is the separate visible-light emission.';
  if (illumination.estimated > 0) {
    const mixed = illumination.contributing > 0;
    const chip = mixed ? 'Recorded + estimated companion light' : 'Estimated companion light';
    const recorded = mixed ? 'Recorded-geometry visible irradiance ' + formatFlux(balance.incidentVisibleY) + ' (CIE-Y). ' : '';
    return { illumination, unknown: illumination.unavailable > 0, chip,
      summary: chip + ' · ' + formatFlux(lit.displayBalance.incidentVisibleY) + ' visible (display CIE-Y)',
      text: recorded + 'Exploration reflection includes estimates from illustrative orbital geometry. Physical view and Recorded Data Only omit those contributions. '
        + (illumination.unavailable > 0 ? 'Other companion contributions remain unresolved. ' : '')
        + 'Uses ' + albedo + ' and modelled Lambert scattering. ' + own };
  }
  if (illumination.contributing === 0) {
    // Only the dwarf itself is recorded: no external source exists in the
    // data, so nothing is reflected (not a missing-data warning).
    const alone = !systemSources(tree).some(source => source.id !== body.id);
    if (alone) return { illumination, unknown: false, chip: null, summary: 'No other star recorded · no reflected light',
      text: 'No other star is recorded in this system, so no companion starlight is reflected. ' + own };
    const unknown = illumination.status !== 'known';
    const why = illumination.reason ?? 'no other star';
    return { illumination, unknown, chip: unknown ? 'Companion light unknown' : null,
      summary: unknown ? 'Companion starlight unknown · no reflected light drawn' : 'No companion starlight · night-dark atmosphere',
      text: (unknown ? 'Companion starlight UNKNOWN (' + why + '): no reflected light is drawn and none is invented. '
        : 'No other luminous star (' + why + '): no reflected light. ') + own };
  }
  const share = balance.reflectedShare, partial = illumination.status === 'partial';
  return { illumination, unknown: partial, chip: partial ? 'Companion light partial' : null,
    summary: 'Companion starlight ' + formatFlux(balance.incidentVisibleY) + ' visible (CIE-Y) · ' + illumination.contributing + ' star'
      + (illumination.contributing === 1 ? '' : 's') + (partial ? ' · partial' : ''),
    text: 'Reflected companion starlight (calculated from other stars\u2019 recorded Radius and SurfaceTemperature at the simulated UTC, '
      + (partial ? 'PARTIAL: some stars have no resolvable contribution' : 'all luminous stars resolved') + '): visible irradiance '
      + formatFlux(balance.incidentVisibleY) + ' (CIE-Y weighted), ' + albedo + ', Lambert scattering (model choice). '
      + (balance.intrinsicVisibleY === null ? 'Intrinsic visible emission unknown (temperature not recorded), so reflected light is drawn in full. '
        : 'Reflected share of the physical day-side visible light ' + (share * 100).toPrecision(share > 0.995 || share < 0.01 ? 3 : 2)
          + '%' + (lit.weight < share * 0.999 ? '; drawn no brighter than that ratio allows relative to the drawn glow' : '')
          + (share < 0.2 ? ', so this dwarf\u2019s own glow dominates. ' : '. '))
      + 'Displayed with the planetary display contract (same irradiance, observer exposure and tone curve as a planet here; '
      + (lit.exposureBasis === 'calibration' ? 'no illuminated planet in this system, so the fixed 1 AU solar calibration without adaptation is used' : 'no Exploration cue')
      + '). The night side receives none. Light from other brown dwarfs is included like any star; eclipses/occultations are not modelled. ' + own };
}

const recordedTemperature = (body: BodyNode) => {
  const t = body.scan.SurfaceTemperature;
  return typeof t === 'number' && Number.isFinite(t) && t > 0;
};
const isBrownDwarf = (body: BodyNode) => body.kind === 'Star' && ['L', 'T', 'Y'].includes(String(body.scan.StarType));

export interface BodyModelNoteInput {
  readonly body: BodyNode;
  readonly lightingTree?: BodyTree;
  readonly systemAddress: string;
  readonly surfaceMode: SurfaceViewMode;
  readonly simTime: number;
  readonly orreryEnvironmentFit?: EnvironmentFit;
  readonly planetDisplayMode: PlanetDisplayMode;
  /** Labelled illustrative lighting is on (Exploration and not Recorded Data Only). */
  readonly estimatedLighting?: boolean;
  readonly brownEnhanced: boolean;
  readonly youngEnvironment: boolean;
  readonly evolvedEnvironment: boolean;
  readonly compactEffects: boolean;
  readonly terrestrialLibrary: boolean;
  /** false: rings are not drawn (DEV review A/B), so no ring note. */
  readonly rings?: boolean;
  /** v0.5.6 render features (default: all on); see renderFeatures.ts. */
  readonly features?: RenderFeatures;
}

/** Every model/data note for a selected body, in display order. */
export function buildBodyModelNotes(input: BodyModelNoteInput): BodyModelNote[] {
  const { body, lightingTree, systemAddress, surfaceMode, simTime } = input;
  const notes: BodyModelNote[] = [];
  const spherical = body.kind === 'Star' || body.kind === 'Planet';
  const plan = renderPlan(surfaceMode, input.features ?? DEFAULT_RENDER_FEATURES);

  if (body.kind === 'Planet' && lightingTree) {
    const estimates = input.estimatedLighting === true && input.planetDisplayMode === 'exploration';
    const lighting = planetLightingNotice(lightingTree, body, simTime, estimates);
    const estimated = lighting.illumination.estimated > 0;
    const unlit = lighting.illumination.contributing === 0 && !estimated;
    const partial = !unlit && lighting.illumination.status !== 'known';
    notes.push({ id: 'lighting', title: 'Starlight', summary: lighting.summary, detail: lighting.text, warning: unlit || partial,
      illumination: lighting.illumination,
      chip: unlit ? (lighting.illumination.status === 'known' ? 'No starlight modelled · unlit' : 'Starlight unknown · unlit')
        : lighting.illumination.contributing === 0 ? 'Starlight ≈' + formatFlux(lighting.illumination.displayBolometricWm2) + ' · ESTIMATED'
        : 'Starlight ' + formatFlux(lighting.illumination.totalBolometricWm2) + (partial ? ' · partial' : '') + (estimated ? ' + estimated' : '') });
    const display = planetDisplayNotice(input.planetDisplayMode, observerExposureStops(lightingTree, estimates));
    notes.push({ id: 'display', title: 'Planet display', summary: display.summary, detail: display.text, warning: false,
      chip: input.planetDisplayMode === 'exploration' ? 'Exploration view' : display.summary.replace('Physical · stellar light', 'Physical view') });
  }

  // v0.5.6 Low texture quality: one honest note instead of the procedural-art notes.
  if (plan.minimal && spherical) {
    const low = lowQualityAppearance(body, classifyAppearance(body));
    const summary = low.fallback
      ? 'Low texture quality: classification not supported, so a neutral hatched placeholder is shown.'
      : 'Low texture quality: lightweight schematic appearance for this class (' + low.id.replace(/^(star|planet):/, '') + ').';
    notes.push({ id: 'quality', title: 'Texture quality', summary,
      detail: summary + ' No procedural or 2K surface, geology, craters, atmosphere, clouds, stellar plasma, lensing or eclipse shadows are generated; '
        + 'the class tint is an illustrative identification colour. Positions, orbits, physical lighting and every recorded value above are unchanged.',
      warning: low.fallback, chip: low.fallback ? 'Unsupported class · placeholder' : 'Low quality view', data: { 'low-quality': low.id } });
  }

  // Standard and High share the enhanced terrestrial base art; only High
  // generates crater and atmosphere/cloud effects.
  const terrain = surfaceMode === 'm3-preview' || surfaceMode === 'm3-standard'
    ? terrestrialRecipe(body, systemAddress, input.terrestrialLibrary, { craters: plan.craters, clouds: plan.clouds }) : null;
  if (terrain) {
    const lines = [...terrain.notes.recorded.map(n => 'Recorded: ' + n), ...terrain.notes.derived.map(n => 'Derived: ' + n),
      ...terrain.notes.illustrative.map(n => 'Illustrative: ' + n)];
    notes.push({ id: 'terrain', title: 'Surface', summary: terrestrialSummary(terrain), detail: lines.join('\n'), warning: false, chip: null,
      data: { 'terrestrial-mode': terrain.mode } });
    // M3 Priority 5: atmosphere provenance (recorded / derived / illustrative / unknown).
    const atmosphere = assessAtmosphere(body.scan);
    if (atmosphere) {
      let summary = atmosphere.summary;
      const lines2 = [...atmosphere.notes.recorded.map(n => 'Recorded: ' + n), ...atmosphere.notes.derived.map(n => 'Derived: ' + n),
        ...atmosphere.notes.illustrative.map(n => 'Illustrative: ' + n), ...atmosphere.notes.unknown.map(n => 'Unknown: ' + n)];
      const science = atmosphere.state === 'atmosphere' && terrain.mode === 'overlay' ? interpretAtmosphere(body.scan) : null;
      const { optics, aerosol } = atmosphericAerosol(atmosphere.optics, science, systemAddress, body.id, body.scan);
      if (science) {
        if (science.recordedComposition) {
          lines2.push('Recorded composition: ' + science.recordedComposition.map(entry => entry.name + ' ' + entry.percent + '%').join(', ') + '.');
          if (science.unknownPercent) lines2.push('Unknown: ' + science.unknownPercent.toPrecision(5) + ' percentage points unidentified or unreported.');
        }
        for (const limit of science.limits) lines2.push('Unknown: ' + limit);
        if (science.surfaceInconsistencies.length) lines2.push('Data check: pure-component surface saturation exceeded for ' +
          science.surfaceInconsistencies.map(gas => GASES[gas].label).join(', ') + '. Recorded values kept.');
        if (science.scaleHeightM) lines2.push('Derived: known-mixture ideal scale height ≈ ' + formatLength(science.scaleHeightM) + '.');
        const layer = science.layer;
        const deck = cloudDeckFor(terrain, body, systemAddress, science, optics, lightingTree);
        if (layer) {
          lines2.push('Illustrative: ' + GASES[layer.species].label + ' ' + layer.phase + ' candidate at ≈ ' + formatLength(layer.altitudeM) +
            ' above the surface (' + formatLength(layer.altitudeRangeM[0]) + ' to ' + formatLength(layer.altitudeRangeM[1]) +
            ' across assumed cooling profiles, ' + layer.confidence + ').');
          lines2.push('Illustrative: the assumed hydrostatic profile cools as pressure falls. ' +
            (deck ? 'Display shell placed using the atmosphere’s display scale height.' : 'The candidate does not fit the represented atmosphere.'));
        } else lines2.push('Cloud layer: ' + (science.eligibility === 'clear' ? 'No eligible condensate in the modeled profile.' : 'Unresolved.'));
        if (aerosol && optics) {
          summary = 'Base ' + atmosphere.summary + ' · computed with additional illustrative aerosol';
          lines2.push('Illustrative: ' + (aerosol.explanation ?? 'Faint ' + aerosol.family + ' haze scenario. Particle abundance and production are unknown.')
            + ' Scenario aerosol τ₅₅₀ ≈ ' + optics.hazeTau[1].toPrecision(2) + '.');
        }
        if (optics && atmosphere.optics && optics.displayScaleHeight !== atmosphere.optics.displayScaleHeight) {
          lines2.push('Illustrative: display height compressed to fit an optically thin outer boundary. The molecular column is preserved.');
        }
      }
      if (optics && usesCompactAtmosphere(optics)) {
        lines2.push('Illustrative: the estimated atmosphere exceeds the local constant-gravity model. Eclipse lighting uses a compact optical column; the glow does not measure the physical extent.');
      }
      if (atmosphere.state === 'atmosphere') lines2.push('Unknown: the journal contains no cloud, weather, or aerosol observations.');
      // Missing data only: an airless body or a recorded zero pressure is not a warning.
      const missing = atmosphere.state === 'unrecorded' || (atmosphere.optics === null && /unavailable/.test(atmosphere.summary));
      if (!plan.atmospheres) lines2.push(surfaceMode === 'm3-standard'
        ? 'Display: atmospheric scattering and clouds are not generated at Standard quality (recorded values unchanged).'
        : 'Display: atmospheric scattering switched off in View Settings (not generated; recorded values unchanged).');
      notes.push({ id: 'atmosphere', title: 'Atmosphere', summary, detail: lines2.join('\n'), warning: missing,
        chip: atmosphere.state === 'unrecorded' ? 'Atmosphere not recorded' : missing ? 'Atmosphere optics unavailable' : null,
        data: { 'atmosphere-state': atmosphere.state, ...(science ? { 'cloud-eligibility': science.eligibility } : {}) } });
    }
  }

  // M3 Priority 6: ring provenance (recorded / derived / illustrative / unknown / data checks).
  const rings = spherical && input.rings !== false ? ringModel(body.scan, body.kind, systemAddress, body.id) : null;
  if (rings) {
    const radius = numberField(body.scan, 'Radius');
    const unscaled = rings.rings.length > 0 && !(radius !== null && radius > 0);
    const lines = [...rings.notes.recorded.map(n => 'Recorded: ' + n), ...rings.notes.derived.map(n => 'Derived: ' + n),
      ...rings.notes.illustrative.map(n => 'Illustrative: ' + n), ...rings.notes.unknown.map(n => 'Unknown: ' + n),
      ...rings.notes.checks.map(n => 'Data check: ' + n),
      ...(unscaled ? ['Inspector: host Radius not recorded, so rings cannot be drawn to scale here (the orrery still shows them).'] : [])];
    const dataNotes = rings.issues.some(i => i.excluded || i.kind !== 'tau-clamped');
    // The inspector's Rings section already lists the summary, recorded radii and mass, surface density,
    // each ring's optical depth, the radial-structure recipe and the data checks; the note keeps the rest.
    const lead = [
      ...rings.notes.illustrative.filter(n => !/^Radial structure/.test(n))
        .map(n => 'Illustrative: ' + n.replace(/: drawn mean optical depth [^(]*\(illustrative default; no valid mass\)\. /, ': ')),
      ...rings.notes.unknown.map(n => 'Unknown: ' + n),
      ...(unscaled ? ['Inspector: host Radius not recorded, so rings cannot be drawn to scale here (the orrery still shows them).'] : [])].join('\n');
    notes.push({ id: 'rings', title: 'Rings', summary: rings.summary, detail: lines.join('\n'), lead, warning: dataNotes || unscaled || rings.rings.length === 0,
      chip: rings.rings.length === 0 ? 'Rings not drawable' : unscaled ? 'Rings not to scale here' : dataNotes ? 'Ring data notes' : null,
      data: { 'ring-count': String(rings.rings.length), 'ring-issues': rings.issues.map(i => i.kind).join(' ') } });
  }

  if (body.kind === 'Star' && !plan.minimal) {
    const notice = stellarNotice(body, systemAddress, input.youngEnvironment, input.orreryEnvironmentFit, input.evolvedEnvironment, input.compactEffects);
    const off = [!plan.stellarPlasma ? 'stellar plasma (corona, prominences, jets, winds)' : null,
      !plan.lensing && /lens/i.test(notice ?? '') ? 'black-hole lensing' : null].filter(Boolean);
    const text = notice && off.length ? notice + ' Switched off in View Settings (not generated): ' + off.join(', ') + '.' : notice;
    if (text) {
      const recipe = stellarRecipe(body, systemAddress, false, input.youngEnvironment, input.evolvedEnvironment, input.compactEffects);
      // Neutron colour is not temperature-led, so a missing temperature is not a display caveat there.
      const temperatureUnknown = !recipe?.lens && recipe?.family !== 'N' && recipe?.facts.temperatureK === null;
      const massUnknown = !!recipe?.lens && !recipe.lens.lensing;
      const beamWithoutPeriod = /Pulsar beams: rotation period not recorded|recorded rotation period \(not recorded\)/.test(text);
      const illustrative = /ILLUSTRATIVE (environment \(not detected\)|variation ON)/.test(text);
      const rows = recipe ? stellarModelRows(recipe) : undefined;
      // The paragraph above the rows says only what the rows do not (owner review, follow-up).
      const leadBase = baseStellarNotice(body, systemAddress, input.youngEnvironment, input.orreryEnvironmentFit, input.evolvedEnvironment, input.compactEffects, true);
      const leadActivity = recipe ? stellarActivityNotice(recipe, true).trim() : '';
      const lead = rows ? [leadBase, leadActivity].filter(Boolean).join(' ') : undefined;
      notes.push({ id: 'stellar', title: 'Stellar model', summary: text.split(/(?<=[.;])\s/)[0], detail: text, rows, lead,
        warning: temperatureUnknown || massUnknown || beamWithoutPeriod,
        chip: massUnknown ? 'StellarMass not recorded · no lens' : temperatureUnknown ? 'Temperature unknown'
          : beamWithoutPeriod ? 'Rotation period not recorded'
          : recipe && neutronProfileBadge(recipe) ? neutronProfileBadge(recipe)
          : /ILLUSTRATIVE pulsar beams ON/.test(text) ? 'Illustrative pulsar beams'
          : illustrative ? 'Illustrative environment' : null });
    }
  }
  // Low draws neither the visible-light brown-dwarf model nor its companion light.
  if (isBrownDwarf(body) && !plan.minimal) {
    const known = recordedTemperature(body);
    const summary = input.brownEnhanced ? 'Enhanced exposure: illustrative cloud structure; thin cloud glows brighter and warmer than thick cloud; colors not calibrated.'
      : 'Dim visible approximation: brighter and warmer where clouds thin over deeper, hotter layers (illustrative); colors not calibrated.';
    notes.push({ id: 'brown-dwarf', title: 'Brown dwarf view', summary, detail: summary + (known ? '' : ' Temperature unknown.'),
      warning: !known, chip: known ? null : 'Temperature unknown' });
    if (lightingTree) {
      const companion = companionLightNotice(lightingTree, body, simTime, input.estimatedLighting === true && input.planetDisplayMode === 'exploration');
      notes.push({ id: 'companion-light', title: 'Companion starlight', summary: companion.summary, detail: companion.text,
        warning: companion.unknown, chip: companion.chip, illumination: companion.illumination });
    }
  }

  const appearance = classifyAppearance(body);
  if (appearance.family === 'gas' && appearance.environment?.status === 'insufficient-data') {
    const text = 'Illustrative ' + appearance.label + ': environmental subtype unknown (missing ' + appearance.environment.missingFields.join(', ') + ').';
    notes.push({ id: 'gas-subtype', title: 'Gas giant subtype', summary: text, detail: text, warning: true, chip: 'Gas subtype unknown' });
  }
  // Pre-M6: which recorded fields drive this giant's bands, tone and limb layer.
  const recipe = appearance.family === 'gas' && body.kind === 'Planet' && !plan.minimal
    ? gasRecipe(body, appearance, systemAddress, lightingTree?.gasObservations ?? null, lightingTree?.gasCatalogue ?? null) : null;
  const gas = recipe?.model ?? null;
  // The shell drawn above a giant with a column (gasLimbHaze.ts).
  const limb = recipe ? gasLimbOptics(recipe) : null;
  if (recipe && gas) {
    const lines = [...gas.notes.recorded.map(n => 'Recorded: ' + n), ...gas.notes.derived.map(n => 'Derived: ' + n),
      ...gas.notes.illustrative.map(n => 'Illustrative: ' + n), ...gas.notes.unknown.map(n => 'Unknown: ' + n),
      ...(limb ? ['Display: at High with Atmospheres & clouds, the limb haze above the cloud tops is drawn by the same atmosphere shell as terrestrial worlds, from this giant\u2019s own column; '
        + 'its thickness is shown at ' + (limb.displayScaleHeight * 100).toFixed(1) + '% of the radius per scale height'
        + (limb.physicalScaleHeight !== undefined && limb.physicalScaleHeight < limb.displayScaleHeight
          ? ' (\u00d7' + (limb.displayScaleHeight / limb.physicalScaleHeight).toFixed(0) + ' the hydrostatic scale height) so the limb is resolvable; vertical optical depth unchanged, limb optical depth lower than physical.'
          : '.')] : []),
      ...(recipe.layerScale < 1 ? ['Display: layer optical depths ×' + recipe.layerScale.toFixed(2) + ' so the layer supplies at most half of this giant’s mean cloud albedo straight down (the cloud map is the nadir appearance).'] : []),
      ...(recipe.bake.layers?.style ? ['Illustrative: per-giant colours and cloud patterns are original procedural art within class appearance ranges' +
        (recipe.bake.layers.style.groupSource === 'ladder' ? '; the number of colour groups follows the cloud-layer temperature bands published by the EDGGG community research (ed-ggg.github.io)' : '') +
        '. Cloud-top relief and shadows are display-exaggerated and generated from the procedural map\u2019s cloud brightness (bright = higher), not measured heights.'] : [])];
    const summary = 'Journal-driven cloud art: band scale ×' + gas.circulation.jetRatio.toFixed(2) +
      (recipe.optics ? ', limb layer from gravity ' + gas.facts.gravity!.toPrecision(3) + ' m/s²' : ', no limb layer (gravity unknown)') + '; colours, storms, band layout and relief illustrative.';
    notes.push({ id: 'gas-model', title: 'Gas giant model', summary, detail: lines.join('\n'), warning: !recipe.optics,
      chip: recipe.optics ? null : 'Gas column unknown',
      data: { 'gas-jets': gas.circulation.jetRatio.toFixed(3), 'gas-column': recipe.optics ? 'on' : 'none', 'gas-layer-scale': recipe.layerScale.toFixed(3) } });
    // Candidate condensate decks (assumed profile; not recorded).
    const decks = recipe.decks;
    if (decks) {
      const deckLines = [...decks.notes.map(n => 'Assumption/derived: ' + n),
        ...decks.decks.map(d => 'Candidate deck: ' + describeDeck(d)),
        'Illustrative: particle sizes, sedimentation (f_sed ' + F_SED + ') and single-scattering albedos set the optical depths; the game records no clouds.',
        'Separate from the seven Elite appearance layers, which are a game colour ladder rather than measured cloud levels.'];
      notes.push({ id: 'gas-decks', title: 'Atmospheric structure (model)',
        summary: decks.decks.length ? decks.decks.length + ' candidate condensate deck(s); reflecting level ' + decks.reflectingLevelBar.toPrecision(2) + ' bar (' + decks.reflectingSource + ').'
          : 'No candidate condensate deck in the modelled range.',
        detail: deckLines.join('\n'), warning: false, chip: null,
        data: { 'gas-decks': String(decks.decks.length), 'gas-reflecting-bar': decks.reflectingLevelBar.toPrecision(3) } });
    }
  }
  // GGG evidence is cheap arithmetic, shown at every quality level
  // (Low draws no gas map, so the rendered-green lore line is omitted there).
  const observed = lightingTree?.gasObservations?.find(item => item.bodyId === body.id) ?? null;
  const listed = lightingTree?.gasCatalogue?.find(item => item.bodyId === body.id) ?? null;
  const ggg = isRecordedGiant(body) || observed ? recipe?.ggg ?? gggEvidence(body, observed, listed) : null;
  if (ggg && (ggg.verdict !== 'not-a-giant' || ggg.observation)) {
    const p = ggg.prediction;
    const gggLines = [...ggg.notes,
      ...(p.ladder ? ['Model (' + p.version + '): float32 surface ' + p.ladder.temperatureK.toFixed(6) + ' K, density ' + p.ladder.densityKgM3.toFixed(1)
        + ' kg/m³, step ' + p.ladder.stepK.toFixed(4) + ' K; rungs ' + p.ladder.rungs.map(r => r.toFixed(6)).join(', ') + ' K'
        + (p.hit ? '; rung ' + (p.hit.rung + 1) + ' exactly on the ' + p.hit.crackK + ' K crack' : '') + '.'] : []),
      ...(p.nudge && p.nudge !== 'none' ? ['A hidden random temperature adjustment ' + (p.nudge === 'always' ? 'always applies' : 'may apply') + ' at this temperature.'] : []),
      ...(p.gravityResidual !== null ? ['Diagnostic: recorded gravity differs from MassEM/Radius by ' + (100 * p.gravityResidual).toPrecision(2) + '% (not used for classification).'] : []),
      ...(ggg.observation ? ['Your observation: ' + (ggg.observation.observation === 'green' ? 'green' : 'not green') + ', updated ' + ggg.observation.updatedAt.slice(0, 10)
        + (ggg.observation.note ? ' — ' + ggg.observation.note : '') + '. Local data, not a journal fact.'] : []),
      ...(ggg.renderGreen && !plan.minimal ? ['Illustrative: green placement, coverage and localized bioluminescence follow fictional game lore (rare upper-cloud radioplankton); radiance and spectrum are unmeasured and uncalibrated.'] : []),
      'Appearance rule researched and published by EDGGG (https://ed-ggg.github.io/edggg/); independent implementation. ' + GGG_CATALOGUE_STATUS];
    notes.push({ id: 'ggg', title: 'Green Gas Giant evidence', summary: GGG_VERDICT_LABELS[ggg.verdict] + '.', detail: gggLines.join('\n'),
      warning: ggg.verdict === 'conflict', chip: ggg.verdict === 'confirmed' ? 'Green (your observation)'
      : ggg.verdict === 'catalogued' ? 'Green (EDGGG catalogue)' : ggg.verdict === 'predicted' ? 'Green (predicted)'
        : ggg.verdict === 'candidate' ? 'Possible green' : ggg.verdict === 'conflict' ? 'Green evidence conflict' : null,
      data: { 'ggg-verdict': ggg.verdict, 'ggg-status': p.status } });
  }
  return notes;
}

/** Notes for the selected body using the live view preferences (shared by preview and inspector). */
export function useBodyModelNotes(args: Omit<BodyModelNoteInput, 'planetDisplayMode' | 'brownEnhanced' | 'youngEnvironment' | 'evolvedEnvironment' | 'compactEffects' | 'terrestrialLibrary'>
  & { terrestrialLibraryOverride?: boolean }, enabled = true): BodyModelNote[] {
  const planetDisplayMode = usePlanetDisplayMode();
  const brownEnhanced = useBrownDwarfView();
  const youngEnvironment = useYoungStarEnvironment();
  const evolvedEnvironment = useEvolvedStarEnvironment();
  const compactEffects = useCompactStarEffects();
  const installed = useTerrestrialLibrary();
  const terrestrialLibrary = args.terrestrialLibraryOverride ?? installed;
  const features = useRenderFeatures();
  const { body, lightingTree, systemAddress, surfaceMode, simTime, orreryEnvironmentFit, rings, estimatedLighting } = args;
  return useMemo(() => enabled ? buildBodyModelNotes({ body, lightingTree, systemAddress, surfaceMode, simTime, orreryEnvironmentFit, rings, estimatedLighting,
    planetDisplayMode, brownEnhanced, youngEnvironment, evolvedEnvironment, compactEffects, terrestrialLibrary, features }) : [],
  [enabled, body, lightingTree, systemAddress, surfaceMode, simTime, orreryEnvironmentFit, rings, estimatedLighting,
    planetDisplayMode, brownEnhanced, youngEnvironment, evolvedEnvironment, compactEffects, terrestrialLibrary, features]);
}
