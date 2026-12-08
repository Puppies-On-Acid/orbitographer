import { discoveryOverridesForFacets, type DiscoveryOverrides } from './discoveryPreferences.ts';
import {
  BLACK_HOLE_FAMILIES, CARBON_FAMILIES, COOL_GIANT_FAMILIES, S_TYPE_FAMILIES,
  STELLAR_RENDERED_FAMILIES, SUPERGIANT_FAMILIES, WHITE_DWARF_FAMILIES,
  WOLF_RAYET_FAMILIES, YOUNG_STAR_FAMILIES
} from './materialCatalog.ts';
import type { StellarFamily } from './materialCatalog.ts';
import { PLANET_CLASS_JOURNAL_NAMES } from './environment.ts';
import type { PlanetClassKey } from './environment.ts';
import { whiteDwarfClass } from './whiteDwarfs.ts';
import { hotSupergiantClass } from './hotSupergiants.ts';
import { coolGiantClass } from './coolGiants.ts';
import { DISCOVERY_CRITERIA, discoveryCriterion, discoveryDetail } from './discoveryCriteria.ts';

/**
 * Journal-contents discovery for the System Catalog.
 *
 * The Rust catalog indexes RECORDED facts of every cached body as exact
 * "facets" (see `facet_select` in src-tauri/src/catalog.rs):
 *   star:<UPPERCASE StarType>         e.g. star:WO, star:A_BLUEWHITESUPERGIANT
 *   planet:<compact PlanetClass>      e.g. planet:earthlikebody
 *   terraform:terraformable           TerraformState Terraformable / Candidate
 *   landable:true                     explicit Landable=true
 * This module turns the application's own stellar and planetary taxonomy into
 * selectable criteria and exact facet lists. A criterion never uses substring
 * matching: the O class is exactly `star:O` and cannot match `WO`, `DO`, `DOV`.
 *
 * Matches describe known imported observations only. A system that is not
 * returned may still contain an unscanned body of that type.
 */
export type ContentsSectionKind = 'stars' | 'planets' | 'characteristics' | 'discoveries';
export interface ContentsCriterion {
  id: string;
  /** Compact chip text. */
  label: string;
  /** Full description (tooltip / accessible name). */
  title: string;
  facets: readonly string[];
}
export interface ContentsSection {
  id: string;
  kind: ContentsSectionKind;
  label: string;
  /** "Any member" criterion for a family with several exact codes. */
  any: ContentsCriterion | null;
  criteria: readonly ContentsCriterion[];
}
export type ContentsMatchMode = 'all' | 'any' | 'sameBody';
/** Wire format of `search_systems`' optional `contents` argument. */
export interface ContentsQuery {
  sameBody?: boolean;
  discoveryThresholds?: DiscoveryOverrides;
  groups: string[][];
  matchAll: boolean;
}

export const starFacet = (code: string) => 'star:' + code.trim().toUpperCase();
export const planetFacet = (compactClass: string) => 'planet:' + compactClass;
export const TERRAFORMABLE_FACET = 'terraform:terraformable';
export const LANDABLE_FACET = 'landable:true';

const BROWN_DWARF_FAMILIES: readonly StellarFamily[] = ['L', 'T', 'Y'];
const NEUTRON_FAMILIES: readonly StellarFamily[] = ['N'];
const SPECTRAL_ORDER = 'OBAFGKM';

function starTitle(code: StellarFamily): string {
  const dwarf = whiteDwarfClass(code);
  if (dwarf) return dwarf.name;
  const hot = hotSupergiantClass(code);
  if (hot) return hot.name;
  const cool = coolGiantClass(code);
  if (cool) return cool.name;
  if (WOLF_RAYET_FAMILIES.includes(code)) return code + ' Wolf-Rayet star';
  if (CARBON_FAMILIES.includes(code)) return code + ' carbon star';
  if (S_TYPE_FAMILIES.includes(code)) return code + ' S-type star';
  if (BROWN_DWARF_FAMILIES.includes(code)) return code + '-class brown dwarf';
  const named: Partial<Record<StellarFamily, string>> = {
    TTS: 'T Tauri star', AeBe: 'Herbig Ae/Be star', N: 'Neutron star',
    H: 'Black hole', SupermassiveBlackHole: 'Supermassive black hole'
  };
  return named[code] ?? code + '-class star';
}
function starLabel(code: StellarFamily): string {
  const hot = hotSupergiantClass(code);
  if (hot) return hot.spectral + ' supergiant';
  const cool = coolGiantClass(code);
  if (cool) return cool.spectral + ' ' + cool.size;
  const named: Partial<Record<StellarFamily, string>> = {
    TTS: 'T Tauri', AeBe: 'Herbig Ae/Be', N: 'Neutron star',
    H: 'Black hole', SupermassiveBlackHole: 'Supermassive BH'
  };
  return named[code] ?? code;
}
const starCriterion = (code: StellarFamily): ContentsCriterion => ({
  id: 'star:' + code, label: starLabel(code), title: starTitle(code) + ' (journal StarType ' + code + ')',
  facets: [starFacet(code)]
});

const NAMED_STAR_SECTIONS: readonly { id: string; label: string; anyLabel: string | null; codes: readonly StellarFamily[] }[] = [
  { id: 'brown-dwarfs', label: 'Brown dwarfs', anyLabel: 'Any brown dwarf', codes: BROWN_DWARF_FAMILIES },
  { id: 'young', label: 'Young stars', anyLabel: 'Any young star', codes: YOUNG_STAR_FAMILIES },
  { id: 'giants', label: 'Giants & supergiants', anyLabel: 'Any giant or supergiant', codes: [...SUPERGIANT_FAMILIES, ...COOL_GIANT_FAMILIES] },
  { id: 'wolf-rayet', label: 'Wolf-Rayet', anyLabel: 'Any Wolf-Rayet', codes: WOLF_RAYET_FAMILIES },
  { id: 'carbon', label: 'Carbon stars', anyLabel: 'Any carbon star', codes: CARBON_FAMILIES },
  { id: 's-type', label: 'S-type stars', anyLabel: 'Any S-type', codes: S_TYPE_FAMILIES },
  { id: 'white-dwarfs', label: 'White dwarfs', anyLabel: 'Any white dwarf', codes: WHITE_DWARF_FAMILIES },
  { id: 'remnants', label: 'Neutron stars & black holes', anyLabel: 'Any neutron star or black hole', codes: [...NEUTRON_FAMILIES, ...BLACK_HOLE_FAMILIES] }
];
const grouped = new Set(NAMED_STAR_SECTIONS.flatMap(section => section.codes));
/** Every rendered family not in a named group: the ordinary O-M classes. */
export const MAIN_SEQUENCE_CODES: readonly StellarFamily[] = STELLAR_RENDERED_FAMILIES
  .filter(code => !grouped.has(code))
  .sort((a, b) => SPECTRAL_ORDER.indexOf(a) - SPECTRAL_ORDER.indexOf(b));

const PLANET_ORDER: readonly { key: PlanetClassKey; label: string; title: string }[] = [
  { key: 'earth', label: 'Earth-like', title: 'Earth-like world' },
  { key: 'water', label: 'Water world', title: 'Water world' },
  { key: 'ammonia', label: 'Ammonia world', title: 'Ammonia world' },
  { key: 'hmc', label: 'High metal content', title: 'High metal content world' },
  { key: 'metalRich', label: 'Metal-rich', title: 'Metal-rich body' },
  { key: 'rocky', label: 'Rocky', title: 'Rocky body' },
  { key: 'rockyIce', label: 'Rocky ice', title: 'Rocky ice body' },
  { key: 'icy', label: 'Icy', title: 'Icy body' },
  { key: 'gas1', label: 'Class I gas giant', title: 'Sudarsky class I gas giant' },
  { key: 'gas2', label: 'Class II gas giant', title: 'Sudarsky class II gas giant' },
  { key: 'gas3', label: 'Class III gas giant', title: 'Sudarsky class III gas giant' },
  { key: 'gas4', label: 'Class IV gas giant', title: 'Sudarsky class IV gas giant' },
  { key: 'gas5', label: 'Class V gas giant', title: 'Sudarsky class V gas giant' },
  { key: 'waterLife', label: 'Water-life giant', title: 'Gas giant with water-based life' },
  { key: 'ammoniaLife', label: 'Ammonia-life giant', title: 'Gas giant with ammonia-based life' },
  { key: 'helium', label: 'Helium giant', title: 'Helium gas giant' },
  { key: 'heliumRich', label: 'Helium-rich giant', title: 'Helium-rich gas giant' },
  { key: 'waterGiant', label: 'Water giant', title: 'Water giant' }
  // "Water giant with life" is defensive-only (DEFENSIVE_ONLY_PLANET_CLASSES): not offered.
];

function buildSections(): ContentsSection[] {
  const starSections: ContentsSection[] = [
    { id: 'main-sequence', kind: 'stars', label: 'Main sequence', any: null, criteria: MAIN_SEQUENCE_CODES.map(starCriterion) },
    ...NAMED_STAR_SECTIONS.map(section => ({
      id: section.id, kind: 'stars' as const, label: section.label,
      any: section.anyLabel ? {
        id: 'star-group:' + section.id, label: 'Any', title: section.anyLabel + ' (' + section.codes.join(', ') + ')',
        facets: section.codes.map(starFacet)
      } : null,
      criteria: section.codes.map(starCriterion)
    }))
  ];
  const planets: ContentsSection = {
    id: 'planet-classes', kind: 'planets', label: 'Planet & moon classes', any: null,
    criteria: PLANET_ORDER.map(entry => ({
      id: 'planet:' + entry.key, label: entry.label, title: entry.title + ' (recorded PlanetClass)',
      facets: PLANET_CLASS_JOURNAL_NAMES[entry.key].map(planetFacet)
    }))
  };
  const characteristics: ContentsSection = {
    id: 'characteristics', kind: 'characteristics', label: 'Recorded characteristics', any: null,
    criteria: [
      { id: 'trait:terraformable', label: 'Terraformable', title: 'Recorded TerraformState: Terraformable (candidate)', facets: [TERRAFORMABLE_FACET] },
      { id: 'trait:landable', label: 'Landable', title: 'Recorded Landable: true', facets: [LANDABLE_FACET] }
    ]
  };
  const discoveries: ContentsSection[] = ([
    ['physical', 'Physical characteristics'], ['orbits', 'Orbital characteristics'],
    ['rings', 'Rings'], ['landable', 'Landable destinations'], ['stellar', 'Stellar discoveries'], ['giants', 'Green Gas Giants']
  ] as const).map(([id, label]) => ({
    id: 'discoveries-' + id, kind: 'discoveries', label, any: null,
    criteria: DISCOVERY_CRITERIA.filter(criterion => criterion.section === id).map(criterion => ({
      id: criterion.id, label: criterion.label, title: discoveryDetail(criterion, {}), facets: [criterion.id]
    }))
  }));
  return [...starSections, planets, characteristics, ...discoveries];
}

export const CONTENTS_SECTIONS: readonly ContentsSection[] = buildSections();
const CRITERIA = new Map<string, ContentsCriterion>(CONTENTS_SECTIONS.flatMap(section =>
  [...(section.any ? [section.any] : []), ...section.criteria].map(criterion => [criterion.id, criterion] as const)));
export function contentsCriterion(id: string): ContentsCriterion | null {
  return CRITERIA.get(id) ?? null;
}

/** Each selected criterion is one group of alternatives; unknown ids are ignored. */
export function contentsQuery(selectedIds: readonly string[], mode: ContentsMatchMode, overrides: DiscoveryOverrides = {}): ContentsQuery | null {
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const id of selectedIds) {
    const criterion = CRITERIA.get(id);
    if (!criterion || seen.has(id)) continue;
    seen.add(id);
    groups.push([...criterion.facets]);
  }
  if (!groups.length) return null;
  const discoveryThresholds = discoveryOverridesForFacets(overrides, groups.flat());
  return { groups, matchAll: mode !== 'any', ...(mode === 'sameBody' ? { sameBody: true } : {}),
    ...(Object.keys(discoveryThresholds).length ? { discoveryThresholds } : {}) };
}

/** A short, human summary of the active filter for the sidebar. */
export function contentsSummary(selectedIds: readonly string[]): string {
  return selectedIds.map(id => {
    const criterion = CRITERIA.get(id);
    if (!criterion) return null;
    if (id.startsWith('star-group:')) {
      return CONTENTS_SECTIONS.find(section => section.any?.id === id)?.label ?? criterion.label;
    }
    return criterion.label;
  }).filter((label): label is string => label !== null).join(', ');
}

const FACET_LABELS = new Map<string, string>([
  ...CONTENTS_SECTIONS.flatMap(section => section.criteria)
    .filter(criterion => criterion.id.startsWith('star:'))
    .map(criterion => [criterion.facets[0], criterion.title.replace(/ \(journal StarType .*\)$/, '')] as const),
  ...PLANET_ORDER.flatMap(entry => PLANET_CLASS_JOURNAL_NAMES[entry.key]
    .map(name => [planetFacet(name), entry.title] as const)),
  [TERRAFORMABLE_FACET, 'Terraformable'],
  [LANDABLE_FACET, 'Landable']
]);
/** Label for a matched facet returned by the catalog ("why did this match"). */
export function facetLabel(facet: string): string {
  return FACET_LABELS.get(facet) ?? discoveryCriterion(facet)?.label ?? facet;
}
