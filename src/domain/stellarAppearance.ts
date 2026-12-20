import type { BodyRecord } from './types.ts';
import { stellarDisplayColor, temperatureAtypical } from './stellarColor.ts';
import type { ColorBasis } from './stellarColor.ts';
import { stellarScanFacts } from './stellarScan.ts';
import {
  appearanceSeed, BLACK_HOLE_FAMILIES, STELLAR_RENDERED_FAMILIES, STELLAR_MATERIAL_VERSION, STELLAR_PROFILES,
  YOUNG_STAR_FAMILIES, S_TYPE_FAMILIES, CARBON_FAMILIES, WOLF_RAYET_FAMILIES, STELLAR_BATCH3_FAMILIES, SUPERGIANT_FAMILIES,
  COOL_GIANT_FAMILIES, O_STAR_FAMILIES, WHITE_DWARF_FAMILIES
} from './materialCatalog.ts';
import { whiteDwarfClass } from './whiteDwarfs.ts';
import type { StellarFamily } from './materialCatalog.ts';
import { blackHoleLensModel } from './blackHoleLens.ts';
import { neutronLensDisplay, type NeutronLensDisplay } from './neutronProfiles.ts';
import type { BlackHoleLensModel } from './blackHoleLens.ts';
import { activityIdentity } from './stellarActivityProfile.ts';


export interface StellarRecipe {
  family: StellarFamily;
  seed: number;
  variant: number;
  color: number;
  /** The RECORDED Parents place this star in a pair (barycentre or stellar host). */
  binary?: boolean;
  /** Where the display colour comes from (recorded temperature, fallback palette, ...). */
  colorBasis: ColorBasis;
  /** The recorded temperature lies well outside the class's reference range. */
  temperatureAtypical: boolean;
  displayEmission: number;
  /** Fifth pass F2/F3: neutron stars only (recorded mass and radius); null otherwise. */
  neutronLens?: NeutronLensDisplay | null;
  facts: ReturnType<typeof stellarScanFacts>;
  approximate: true;
  brownDwarf: boolean;
  enhanced: boolean;
  /** TTS/AeBe pre-main-sequence photosphere. */
  youngStar: boolean;
  /** Owner display choice: draw the optional ILLUSTRATIVE environment
   * (young-star toggle for TTS/AeBe; evolved-star toggle for S/Carbon/WR,
   * the A/B/F supergiants and the K/M giants; hot & compact toggle for the
   * O-star wind). */
  environment: boolean;
  /** Owner display choice (hot & compact toggle): draw the ILLUSTRATIVE,
   * unmeasured brightness variation of a V-class white dwarf. */
  variability: boolean;
  /** M5 Package C (ORR-085), owner display choice (hot & compact toggle):
   * draw the ILLUSTRATIVE pulsar beams of a neutron star. Beam geometry is
   * not journal-measured; the sweep follows the recorded RotationPeriod. */
  pulsarBeam: boolean;
  blackHole: boolean;
  /** Derived Schwarzschild-assumption lens, black holes only. */
  lens: BlackHoleLensModel | null;
  /** Exact decimal SystemAddress:BodyID text for the illustrative activity
   * namespace (independent of the base material seed), or null when not exact. */
  identity: string | null;
  /** Family whose baked base map is used: the journal family, except an ultracool TTS (ST-TT-01)
   * which uses the L/T/Y-like atmosphere map of its RECORDED temperature (classification unchanged). */
  bakeFamily: StellarFamily;
}

const EXACT_FAMILIES = new Map<string, StellarFamily>(STELLAR_RENDERED_FAMILIES.map(family => [family.toUpperCase(), family]));
/** Whole journal literal (case-insensitive) -> family. Never a first-letter
 * reduction: `TTS` is not `T`, `AeBe` is not `A`, giants are not dwarfs. */
export function stellarFamilyFor(starType: string | null): StellarFamily | null {
  return starType === null ? null : EXACT_FAMILIES.get(starType.trim().toUpperCase()) ?? null;
}

/** Exact journal type selects the prototype; giant/exotic strings are NOT
 * silently reduced to their first letter. Uncovered types retain legacy art. */
export function stellarRecipe(body: BodyRecord, address: string, enhanced = false, youngEnvironment = false, evolvedEnvironment = false,
  compactEffects = false): StellarRecipe | null {
  if (body.kind !== 'Star') return null;
  const facts = stellarScanFacts(body.scan);
  const family = stellarFamilyFor(facts.starType);
  if (family === null) return null;
  const profile = STELLAR_PROFILES[family];
  // Missing identity has one explicit neutral illustration, never a fake ID.
  let seed = 0;
  if (/^\d+$/.test(address) && Number.isSafeInteger(body.id) && body.id >= 0) {
    seed = appearanceSeed(address, body.id);
    for (const c of STELLAR_MATERIAL_VERSION) seed = Math.imul(seed ^ c.charCodeAt(0), 16777619) >>> 0;
  }
  // ST-TT-01: a TTS with a RECORDED L/T/Y-like temperature takes the ultracool atmosphere path.
  const ultracoolTts = family === 'TTS' && facts.temperatureK !== null && facts.temperatureK < 2400;
  const bakeFamily: StellarFamily = ultracoolTts ? (facts.temperatureK! >= 1300 ? 'L' : facts.temperatureK! >= 500 ? 'T' : 'Y') : family;
  const brownDwarf = ['L', 'T', 'Y'].includes(family) || ultracoolTts;
  const blackHole = BLACK_HOLE_FAMILIES.includes(family), youngStar = YOUNG_STAR_FAMILIES.includes(family);
  const evolvedGiant = SUPERGIANT_FAMILIES.includes(family) || COOL_GIANT_FAMILIES.includes(family);
  const whiteDwarf = WHITE_DWARF_FAMILIES.includes(family);
  const base = ultracoolTts ? STELLAR_PROFILES[bakeFamily].color : profile.color;
  // Colour follows the RECORDED temperature
  // (blackbody chromaticity table; replaces the M5 Package D 35 % temperature lead). The class
  // palette remains only for molecular (L/T/Y, ultracool TTS) atmospheres, non-photospheres and as
  // the labelled fallback when the temperature is missing.
  const display = stellarDisplayColor(family, facts.temperatureK, base, ultracoolTts);
  const color = display.hex;
  const thermal = facts.temperatureK === null ? 1 : Math.max(0.75, Math.min(1.15, (facts.temperatureK / 5772) ** 0.12));
  // Recorded subtype offsets the bounded original pattern pool; this is an
  // artistic variation, not a claim that subclass measures convection cells.
  return { family, seed, brownDwarf, enhanced: brownDwarf && enhanced, variant: (seed + (facts.subclass ?? 0)) % 3,
    binary: Array.isArray(body.scan.Parents) && body.scan.Parents.length > 0 && typeof body.scan.Parents[0] === 'object' && body.scan.Parents[0] !== null
      && ('Null' in (body.scan.Parents[0] as object) || 'Star' in (body.scan.Parents[0] as object)),
    color: blackHole ? 0x000000 : color, colorBasis: display.basis, temperatureAtypical: temperatureAtypical(family, facts.temperatureK), youngStar, blackHole,
    environment: (youngStar && youngEnvironment) || (((STELLAR_BATCH3_FAMILIES as readonly string[]).includes(family) || evolvedGiant) && evolvedEnvironment)
      || ((O_STAR_FAMILIES.includes(family) || family === 'B') && compactEffects),
    variability: whiteDwarf && compactEffects && whiteDwarfClass(family)!.variable,
    pulsarBeam: family === 'N' && compactEffects,
    lens: blackHole ? blackHoleLensModel(facts) : null,
    // Fifth pass F2/F3: neutron-star apparent disc and background lens (display ratios; never a black-hole lens).
    neutronLens: family === 'N' ? neutronLensDisplay(facts.massSolar, facts.radiusMetres) : null,
    // Dark cloud readability only; localized subsurface heat is a separate
    // display component. Neither invents a measured temperature/luminosity.
    // Item 17: white dwarfs read as brilliant emissive discs (display emission x2), not flat grey.
    displayEmission: blackHole ? 0 : brownDwarf ? brownDisplayEmission(bakeFamily as 'L' | 'T' | 'Y', facts.temperatureK, enhanced) : family === 'N' ? 1.25 : whiteDwarf ? WHITE_DWARF_DISPLAY_GAIN * thermal : thermal,
    facts, approximate: true, identity: activityIdentity(address, body.id), bakeFamily };
}

// Separate namespaces keep every accepted B/A/F/G/K/M/N/L/T/Y map key unchanged.
export const stellarTextureKey = (recipe: Pick<StellarRecipe, 'family' | 'variant'> & { bakeFamily?: StellarFamily }) => stellarTextureKeyFor({ family: recipe.bakeFamily ?? recipe.family, variant: recipe.variant });
const stellarTextureKeyFor = (recipe: Pick<StellarRecipe, 'family' | 'variant'>) =>
  // brown-dwarf-4 (M5 Package D): patchy L condensate clumps, clearing heat.
  (['L','T','Y'].includes(recipe.family) ? 'brown-dwarf-4'
    // young-star-2: the TTS map carries no baked spots (one spot system:
    // the live active regions); AeBe keeps its accepted young-star-1 map.
    : recipe.family === 'TTS' ? 'young-star-2'
    : YOUNG_STAR_FAMILIES.includes(recipe.family) ? 'young-star-1'
    : BLACK_HOLE_FAMILIES.includes(recipe.family) ? 'black-hole-1'
    : S_TYPE_FAMILIES.includes(recipe.family) ? 's-type-1'
    : CARBON_FAMILIES.includes(recipe.family) ? 'carbon-1'
    : WOLF_RAYET_FAMILIES.includes(recipe.family) ? 'wolf-rayet-1'
    : SUPERGIANT_FAMILIES.includes(recipe.family) ? 'supergiant-1'
    // cool-giant-2 (M5 Package D): K-giant regularity, RSG broad contrast.
    : COOL_GIANT_FAMILIES.includes(recipe.family) ? 'cool-giant-2'
    : O_STAR_FAMILIES.includes(recipe.family) ? 'o-star-1'
    : WHITE_DWARF_FAMILIES.includes(recipe.family) ? 'white-dwarf-1'
    // M5 Package D: B/A/F/G/K/M main-sequence fields (granulation, network or
    // radiative patches, fine, spots) for the kind-4 shading branch.
    : DWARF_PHOTOSPHERE_NAMESPACE) + ':' + recipe.family + ':' + recipe.variant;
export const DWARF_PHOTOSPHERE_NAMESPACE = 'dwarf-photosphere-2';
/** Item 17: white-dwarf display-emission gain (a class display gain, not a thermal scale). */
export const WHITE_DWARF_DISPLAY_GAIN = 2;

/** L/T/Y display emission: the dim visible-mode proxy with its existing
 * readability floors (L/T/Y 0.04/0.028/0.024), or the illustrative enhanced
 * exposure level. Shared by the recipe and the companion-light cap. */
export function brownDisplayEmission(family: 'L' | 'T' | 'Y', temperatureK: number | null, enhanced: boolean): number {
  return enhanced ? 0.8 : Math.max(family === 'L' ? 0.04 : family === 'T' ? 0.028 : 0.024, brownVisibleEmission(temperatureK));
}

/** Relative 650 nm Planck-tail proxy, NOT calibrated broadband photometry.
 * Missing temperature has no invented thermal emission; enhanced view is art. */
export function brownVisibleEmission(temperatureK: number | null) {
  if (temperatureK === null || !Number.isFinite(temperatureK) || temperatureK <= 0) return 0;
  const exponent = 22135 / Math.min(temperatureK, 5000);
  return Math.min(0.2, 0.04 * Math.expm1(22135 / 1974) / Math.expm1(Math.min(700, exponent)));
}
