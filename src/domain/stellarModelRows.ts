import type { StellarRecipe } from './stellarAppearance.ts';
import { stellarActivityProfile } from './stellarActivityProfile.ts';
import { variabilityProfile } from './stellarVariability.ts';
import { decretionDisk, windProfile } from './stellarWindModel.ts';
import { ejectionRecipe } from './stellarEvolvedEvents.ts';
import { neutronJetOdds, neutronProfile } from './neutronProfiles.ts';
import { ultracoolAtmosphere } from './ultracoolAtmosphere.ts';
import { whiteDwarfDebrisScreen } from './compactObjectScreens.ts';
import { youngStarEnvironment } from './youngStarEnvironment.ts';
import { formatPeriod } from './periodFormat.ts';
import { ATYPICAL_TEMPERATURE_NOTE } from './stellarColor.ts';

/**
 * The structured illustrative-model panel. One
 * labelled row per model aspect, each tagged recorded / derived / illustrative / unknown with a
 * short "why", from the SAME profile objects that drive rendering (one source of truth). Derived
 * values appear only where they apply (a Rossby number only where the modeled activity uses one).
 */
export type ModelProvenance = 'recorded' | 'derived' | 'illustrative' | 'unknown';
export interface ModelRow { label: string; value: string; provenance: ModelProvenance; why: string }

const NEUTRON_LABEL = { quiescent: 'Quiescent', 'pulsar-like': 'Pulsar-like', 'magnetar-like': 'Magnetar-like', combined: 'Pulsar- and magnetar-like (combined)' } as const;
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function stellarModelRows(recipe: StellarRecipe): ModelRow[] {
  if (recipe.blackHole) {
    return [{ label: 'Lensing', value: recipe.lens?.lensing ? 'Schwarzschild (spin unknown)' : 'not derived', provenance: recipe.lens?.lensing ? 'derived' : 'unknown',
      why: recipe.lens?.lensing ? 'exact non-rotating deflection from the recorded StellarMass (precomputed table)' : 'StellarMass not recorded' }];
  }
  const p = stellarActivityProfile(recipe.family, recipe.facts, recipe.identity);
  const rows: ModelRow[] = [];
  const P = recipe.facts.rotationPeriodSec;
  rows.push({ label: 'Rotation period', value: P === null ? 'not recorded' : formatPeriod(P) + (P < 0 ? ' (retrograde)' : ''),
    provenance: P === null ? 'unknown' : 'recorded', why: P === null ? 'RotationPeriod absent from the Scan' : 'journal RotationPeriod' });
  const d = p.recorded;
  // Surface gravity (with log g) is shown once, under Physical characteristics.
  if (d.rossby !== null && p.magnetic.activityBasis === 'derived')
    rows.push({ label: 'Rossby number', value: d.rossby.toFixed(2), provenance: 'derived', why: 'recorded rotation / ' + d.turnoverBasis + ' convective turnover time' });
  // Activity class.
  if (recipe.family === 'N') {
    const n = neutronProfile(p, P, recipe.facts.radiusMetres, recipe.binary ?? false);
    const odds = Math.round(100 * neutronJetOdds(n.periodSec, recipe.binary ?? false));
    // Owner review (follow-up): the provenance tag already says "illustrative", so values do not
    // repeat it, and these rows carry everything the Stellar model paragraph used to repeat about them.
    rows.push({ label: 'Activity profile', value: NEUTRON_LABEL[n.kind], provenance: 'illustrative',
      why: 'seeded from the exact identity, weighted by the recorded rotation period; Elite records every neutron star as type N and shows cones on all, '
        + 'so four profiles are modeled (quiescent, pulsar-like, magnetar-like, combined); not an observed pulsar or magnetar classification' });
    const beamNote = 'beams are high-energy radiation, not visible light, drawn with Hot & compact stars on (Enhanced)';
    rows.push({ label: 'Beams / jets / bursts', value: [n.beams ? 'beams (Enhanced)' : 'no beams', n.jets ? 'jet' : 'no jet', n.magnetar ? 'bursts and twisted magnetosphere (Enhanced)' : 'no bursts'].join(' · '),
      provenance: 'illustrative', why: !n.beams ? 'this profile has no beams or jets'
        : beamNote + '; ' + (n.periodSec === null ? 'no jet odds (rotation period not recorded)' : `jet odds ~${odds} % for this period${recipe.binary ? ' with a binary companion' : ''}`) });
  } else {
    const basis = p.magnetic.activityBasis;
    rows.push({ label: 'Activity class', value: p.magnetic.activity > 0 ? cap(p.magnetic.activityClass.replace('-', ' ')) : 'Quiet (no solar-type dynamo)',
      provenance: 'illustrative', why: p.magnetic.activity > 0 ? (basis === 'derived' ? 'scaled from the derived Rossby number' : 'class prior (rotation not usable)') : p.regime + ' regime' });
  }
  const v = variabilityProfile(p);
  rows.push({ label: 'Variability type', value: v.kind === 'none' ? 'none' : v.kind.replace(/-/g, ' ') + '-like', provenance: v.kind === 'none' ? 'unknown' : 'illustrative',
    why: v.kind === 'none' ? 'not eligible in this model (no variability is recorded)'
      : 'eligible by recorded class/temperature' + (v.periodBasis === 'derived' ? '; period scaled from recorded mass and radius' : '')
        + '; display only, not an observed variable class, period or amplitude; radius and luminosity unchanged' });
  const w = windProfile(p);
  if (w.kind !== 'none') rows.push({ label: 'Wind model', value: w.kind.replace(/-/g, ' ') + `, ~${Math.round(w.terminalKms)} km/s`, provenance: 'illustrative',
    why: (w.velocityBasis === 'derived' ? 'speed scaled from the escape velocity of recorded mass and radius' : 'class-prior speed') + '; no mass-loss rate or metallicity is recorded or inferred' });
  const e = ejectionRecipe(p);
  if (e.eligible) rows.push({ label: 'Episodes', value: e.reason, provenance: 'illustrative', why: 'rare seeded episodic ejections; never an observed eruption or evolutionary prediction' });
  const atmosphere = ultracoolAtmosphere(p);
  if (atmosphere) rows.push({ label: 'Ultracool regime', value: atmosphere.regimeClass + '-like, ' + atmosphere.bands + ' bands', provenance: 'illustrative',
    why: atmosphere.bandBasis === 'derived' ? 'Rhines-scale bands from recorded rotation, radius and gravity' : 'class-prior band count' });
  const screens: string[] = [];
  const young = recipe.youngStar ? youngStarEnvironment(recipe) : null;
  if (young) screens.push(young.morphology === 'diskless' ? 'no disk' : young.label);
  if (decretionDisk(p).eligible) screens.push('decretion disk eligible (recorded rapid rotation; not a detected Be classification)');
  if (recipe.family === 'DAZ' || recipe.family === 'DBZ') screens.push('debris: ' + whiteDwarfDebrisScreen(recipe.family, recipe.facts.radiusMetres, recipe.facts.temperatureK).reason);
  if (screens.length) rows.push({ label: 'Disk and debris screens', value: screens.join('; '), provenance: 'illustrative', why: 'screens from recorded values; nothing is detected' });
  const notes: string[] = [];
  if (recipe.temperatureAtypical) notes.push(ATYPICAL_TEMPERATURE_NOTE.replace(/^Recorded temperature/, 'Temperature'));
  if (p.classConsistency.note) notes.push(p.classConsistency.note);
  // The value is the note itself; "recorded" is the tag, so the why names the comparison only.
  if (notes.length) rows.push({ label: 'Atypical values', value: notes.join(' '), provenance: 'recorded', why: 'outside the class reference range' });
  return rows;
}
