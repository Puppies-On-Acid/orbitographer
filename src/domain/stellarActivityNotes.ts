import type { StellarRecipe } from './stellarAppearance.ts';
import { GM_SUN, stellarActivityProfile } from './stellarActivityProfile.ts';
import { variabilityProfile } from './stellarVariability.ts';
import { decretionDisk, windProfile } from './stellarWindModel.ts';
import { ejectionRecipe } from './stellarEvolvedEvents.ts';
import { NEUTRON_BUCHDAHL_U, NEUTRON_MAPPING_MAX_U, NEUTRON_PHOTON_SPHERE_U, NEUTRON_REALISTIC_EOS_MAX_U, NEUTRON_TYPICAL_MASS_MIN, neutronJetOdds, neutronLensDisplay, neutronProfile } from './neutronProfiles.ts';
import type { NeutronProfileKind } from './neutronProfiles.ts';
import { formatPeriod } from './periodFormat.ts';
import { ATYPICAL_TEMPERATURE_NOTE } from './stellarColor.ts';
import { ultracoolAtmosphere } from './ultracoolAtmosphere.ts';
import { whiteDwarfDebrisScreen } from './compactObjectScreens.ts';

/**
 * Inspector disclosure (shared by the orrery and the Body Inspector): what the living-star
 * model DERIVED from recorded facts, what is ILLUSTRATIVE (seeded per exact identity), and what is
 * UNKNOWN. Never presents illustrative activity, events, variability, winds or profiles as observed.
 */
/**
 * `forRows` (owner review, follow-up): the paragraph shown above the model rows
 * (`stellarModelRows`) leaves out everything a row already states (derived log g and Rossby number,
 * activity class, variability, wind, decretion disk, episodes, ultracool regime, debris screen,
 * atypical values) and keeps only what no row says.
 */
export function stellarActivityNotice(recipe: StellarRecipe, forRows = false): string {
  if (recipe.blackHole) {
    const lens = recipe.lens;
    return lens?.lensing
      ? 'Lensing (Schwarzschild model assumption, spin unknown): exact non-rotating light deflection from a precomputed table; nearby bodies behind the hole are shown as lensed images, foreground bodies, labels and orbits are not. Not full GR ray tracing.'
      : 'Mass not recorded: no lens geometry is derived.';
  }
  const p = stellarActivityProfile(recipe.family, recipe.facts, recipe.identity);
  const parts: string[] = [];
  if (recipe.identity === null) parts.push('No exact identity: one neutral, quiet illustration.');
  // Item 8: colour provenance.
  if (recipe.temperatureAtypical && !forRows) parts.push(ATYPICAL_TEMPERATURE_NOTE);
  if (recipe.colorBasis === 'class-palette-fallback') parts.push('Colour: class palette (fallback; temperature not recorded).');
  // Item 15: derived values shown are those of the RECORDED inputs; appearance priors are disclosed.
  const d = p.recorded;
  if (p.classConsistency.note && !forRows) parts.push(p.classConsistency.note);
  const derived: string[] = [];
  if (d.loggCgs !== null) derived.push(`surface gravity log g ${d.loggCgs.toFixed(2)} (derived from recorded mass and radius)`);
  // Rossby numbers describe convective dynamos: shown only where the modeled activity uses one
  // (convective dwarfs/TTS, magnetically active cool giants), never for radiative, degenerate,
  // ultracool, wind or compact regimes (item 18).
  if (d.rossby !== null && p.magnetic.activityBasis === 'derived') derived.push(`Rossby number ${d.rossby.toFixed(2)} (recorded rotation / ${d.turnoverBasis} turnover time)`);
  if (derived.length && !forRows) parts.push('Derived: ' + derived.join('; ') + '.');
  if (forRows && (p.regime === 'convective' || p.magnetic.activity > 0)) {
    parts.push(`Living surface: ${p.magnetic.cycle.kind === 'none' ? 'no modeled cycle' : p.magnetic.cycle.kind + ' illustrative cycle'}; `
      + 'spots, flares and eruptions follow a deterministic schedule from simulation time, never a forecast or measured event.');
  } else if (p.regime === 'convective' || p.magnetic.activity > 0) {
    parts.push(`Living surface (ILLUSTRATIVE, not observed): ${p.magnetic.activityClass} activity (${p.magnetic.activityBasis === 'derived' ? 'scaled from the derived Rossby number' : 'class prior'}), `
      + `${p.magnetic.cycle.kind === 'none' ? 'no modeled cycle' : p.magnetic.cycle.kind + ' illustrative cycle'}; spots, flares and eruptions follow a deterministic schedule from simulation time, never a forecast or measured event.`);
  } else if (p.regime !== 'neutron' && p.regime !== 'ultracool') parts.push('Living surface (ILLUSTRATIVE): evolving surface structure without solar-type magnetic activity for this regime.');
  const v = variabilityProfile(p);
  if (v.kind !== 'none' && !forRows) parts.push(`Eligible ILLUSTRATIVE variability (${v.kind.replace('-', ' ')}-like${v.periodBasis === 'derived' ? ', period scaled from recorded mass and radius' : ''}); display only — not an observed variable class, period or amplitude; radius and luminosity unchanged.`);
  if (v.structure.length) parts.push('Large-scale convective asymmetry is illustrative.');
  const w = windProfile(p);
  if (w.kind !== 'none' && !forRows) parts.push(`Wind model (ILLUSTRATIVE): ${w.velocityBasis === 'derived' ? 'speed scaled from the escape velocity of recorded mass and radius' : 'class-prior speed'}; no mass-loss rate or metallicity is recorded or inferred.`);
  if (decretionDisk(p).eligible && !forRows) parts.push('Eligible for an ILLUSTRATIVE decretion disk (recorded rapid rotation; not a detected Be classification).');
  const e = ejectionRecipe(p);
  if (e.eligible && !forRows) parts.push(`Rare ILLUSTRATIVE episodic ejections (${e.reason}); not an observed eruption or evolutionary prediction.`);
  const atmosphere = ultracoolAtmosphere(p);
  if (atmosphere && forRows) parts.push(`Ultracool atmosphere: eligible condensates ${atmosphere.decks.join(', ') || 'none'}; no abundances or cloud altitudes are measured.`);
  else if (atmosphere) parts.push(`Ultracool atmosphere (ILLUSTRATIVE, ${atmosphere.regimeClass}-like regime${recipe.family === 'TTS' ? '; journal class stays TTS' : ''}): eligible condensates ${atmosphere.decks.join(', ') || 'none'}; bands ${atmosphere.bandBasis === 'derived' ? 'from recorded rotation and radius' : 'class prior'}; no abundances or cloud altitudes are measured.`);
  if (recipe.family === 'N') {
    const n = neutronProfile(p, recipe.facts.rotationPeriodSec, recipe.facts.radiusMetres, recipe.binary ?? false);
    // The profile itself (badge, why, beams/jets/bursts) is described by neutronProfileNotice in
    // the stellar model note; only the derived optics are added here (one source of truth).
    const u = n.optics.compactness;
    parts.push((n.optics.valid ? ` Derived: compactness ${u!.toFixed(3)}, optical apparent radius ×${n.optics.apparentRadiusRatio!.toFixed(3)} (drawn: the disc appears larger and ${u! >= NEUTRON_MAPPING_MAX_U ? 'the whole surface is visible' : 'more than half the surface is visible'}), gravitational redshift z ${n.optics.redshift!.toFixed(3)} (non-rotating approximation); background starlight near the limb is deflected by the same exact law (lensing, Natural and Enhanced).`
      : u !== null && u >= NEUTRON_BUCHDAHL_U ? ' Light bending not drawn: the recorded radius is below the Buchdahl limit for this mass (no static star can be that compact).'
      : ' Light bending not drawn (mass/radius missing or outside the approximation).'));
  }
  if ((recipe.family === 'DAZ' || recipe.family === 'DBZ') && !forRows) parts.push('Debris-disk screen: ' + whiteDwarfDebrisScreen(recipe.family, recipe.facts.radiusMetres, recipe.facts.temperatureK).reason + '.');
  return parts.join(' ');
}

/** Most recorded neutron-star masses in the owner's
 * cache (1,161 of 1,259; median 0.68 Msun) lie below the observed range (about 1.1-2.3 Msun). The star keeps its recorded values (light bending, apparent
 * radius), which is why less of its surface is visible than for a typical neutron star. Null otherwise. */
export function neutronAtypicalMassNote(massSolar: number | null, radiusMetres: number | null): string | null {
  if (massSolar === null || !(massSolar > 0) || massSolar >= NEUTRON_TYPICAL_MASS_MIN) return null;
  const lens = neutronLensDisplay(massSolar, radiusMetres), typical = neutronLensDisplay(1.4, radiusMetres ?? 12e3);
  return `Atypical value: recorded StellarMass ${massSolar.toFixed(2)} M☉ is below the observed range of neutron stars (about 1.1-2.3 M☉); the star is drawn from its recorded values`
    + (lens && typical ? `, so light bending shows about ${Math.round(lens.visibleFraction * 100)} % of its surface (about ${Math.round(typical.visibleFraction * 100)} % for a typical 1.4 M☉ star).` : '.');
}

const C_LIGHT = 299_792_458;
/** Atypical compactness of the RECORDED radius for the recorded mass (rendering keeps
 * the recorded values). u = r_s / R: above 0.6 (GM/Rc^2 > 0.3) the radius is smaller than realistic equations of
 * state allow (Lattimer & Prakash 2016); above 2/3 the surface lies inside its own photon sphere; at or above 8/9
 * (Buchdahl limit) no static star can exist and no light bending is drawn. Null for ordinary compactness. */
export function neutronCompactnessNote(massSolar: number | null, radiusMetres: number | null): string | null {
  if (massSolar === null || radiusMetres === null || !(massSolar > 0) || !(radiusMetres > 0)) return null;
  const rs = 2 * GM_SUN * massSolar / (C_LIGHT * C_LIGHT), u = rs / radiusMetres;
  if (!(u > NEUTRON_REALISTIC_EOS_MAX_U)) return null;
  const km = (m: number) => (m / 1000).toFixed(1) + ' km';
  const head = `Atypical value: recorded Radius ${km(radiusMetres)} is smaller than realistic neutron-star equations of state allow for StellarMass ${massSolar.toFixed(2)} M☉ (compactness r_s/R = ${u.toFixed(2)}, above about 0.6; Schwarzschild radius r_s = ${km(rs)})`;
  if (u >= NEUTRON_BUCHDAHL_U) return head + '; it is even below the Buchdahl limit (R > 9/8 r_s), so no static star can be that compact: light bending is not drawn.';
  const lens = neutronLensDisplay(massSolar, radiusMetres)!;
  if (u > NEUTRON_PHOTON_SPHERE_U) return head + `. The surface lies inside its own photon sphere (R < 1.5 r_s): the apparent edge is the photon sphere's capture radius (about ${km(lens.apparentRatio * radiusMetres)}), the whole surface is seen and parts of it more than once (the repeated images are a thin band at the edge, not drawn separately); the star is drawn from its recorded values.`;
  return head + `; the star is drawn from its recorded values (apparent radius about ${km(lens.apparentRatio * radiusMetres)}, whole surface visible).`;
}

const NEUTRON_LABEL: Record<NeutronProfileKind, string> = {
  quiescent: 'Quiescent', 'pulsar-like': 'Pulsar-like', 'magnetar-like': 'Magnetar-like', combined: 'Pulsar- and magnetar-like (combined)'
};

/** The inspector badge of a neutron star's illustrative profile (null without one). */
export function neutronProfileBadge(recipe: StellarRecipe): string | null {
  if (recipe.family !== 'N' || recipe.identity === null) return null;
  const n = neutronProfile(stellarActivityProfile('N', recipe.facts, recipe.identity), recipe.facts.rotationPeriodSec, recipe.facts.radiusMetres, recipe.binary ?? false);
  return NEUTRON_LABEL[n.kind] + ' (illustrative)';
}

/**
 * ONE description of a neutron star's illustrative profile, from the same
 * profile that drives rendering (badge, why, and what it means here: beams, jets, bursts).
 * `beamsDrawn`: the Hot & compact stars control is on (beams are drawn only then).
 */
export function neutronProfileNotice(recipe: StellarRecipe, beamsDrawn: boolean): string | null {
  if (recipe.family !== 'N' || recipe.identity === null) return null;
  const n = neutronProfile(stellarActivityProfile('N', recipe.facts, recipe.identity), recipe.facts.rotationPeriodSec, recipe.facts.radiusMetres, recipe.binary ?? false);
  const period = n.periodSec === null ? 'not recorded' : formatPeriod(n.periodSec);
  const beams = n.beams ? (beamsDrawn ? 'illustrative high-energy beams (not visible light; drawn in Enhanced) sweep with the recorded rotation period' : 'illustrative beams (drawn with Hot & compact stars on, Enhanced)') : 'no beams';
  const odds = Math.round(100 * neutronJetOdds(n.periodSec, recipe.binary ?? false));
  const jets = n.jets ? `an illustrative material jet along the spin axis (period-weighted odds ~${odds} %${recipe.binary ? ', binary companion' : ''})`
    : n.beams ? (n.periodSec === null ? 'no jet (rotation period not recorded)' : `no jet (period-weighted odds ~${odds} %${recipe.binary ? ' with a binary companion' : ''}; not selected for this identity)`)
    : 'no jet (this profile has none)';
  const bursts = n.magnetar ? 'occasional illustrative magnetar-like bursts and outbursts (Transient stellar phenomena)' : 'no bursts';
  return `Activity profile: ${NEUTRON_LABEL[n.kind]} (illustrative). Why: seeded from this star's exact identity and weighted by the recorded rotation period (${period}); `
    + 'Elite records every neutron star as type N and shows beam cones on all of them, so Orbitographer models four illustrative profiles '
    + '(quiescent, pulsar-like, magnetar-like, combined); none is an observed pulsar or magnetar classification. '
    + `Here: ${beams}; ${jets}; ${bursts}.`;
}
