/**
 * M3 Priority 4 — the SHARED terrestrial material library.
 *
 * One registry serves all eight terrestrial planet classes (Earth-like,
 * Water, Ammonia, Rocky, Rocky-Ice, Icy, High Metal Content, Metal-Rich).
 * Materials are NOT owned by the folder/class they were acquired for: a
 * material is eligible wherever its physical substance is plausible for the
 * RECORDED journal conditions (see `materialSuitability`). Sharing a material
 * never means every class uses it — vegetation still requires an Earth-like
 * world, volcanic rock requires recorded silicate magma or extreme heat, frost and
 * ice require recorded cold, and wind/water-sorted sediments require a
 * recorded atmosphere or a liquid-bearing class.
 *
 * Each library material is one channel-packed, colourless detail tile derived
 * offline from an owner-licensed Quixel scan (scripts/m3/build_terrestrial_library.py):
 * luminance detail, roughness and an OpenGL tangent normal. Planet colour is
 * authored per biome/zone (terrestrialRecipe.ts), so scanned soil/mud hues are
 * never presented as literal planetary (e.g. ammonia) coloration.
 *
 * Catalog v2 (pre-M6 Stage 2, 2026-11-22) adds seven owner-approved tiles
 * (mafic gravel, fine ash-like sand, two solidified lava-flow surfaces, an
 * oxidised crust, a sulphur-bearing rock and smooth lake ice). Stage 3
 * activates them through the same substance rules: each is eligible only
 * where the recorded conditions support its substance (see
 * `materialSuitability`), whatever the planet class.
 *
 * The ten owner-approved 2K planetary composites of the earlier M3 pass are
 * registered here too (`TERRESTRIAL_COMPOSITES`), so the existing Rocky/Icy/
 * HMC/Metal-Rich renderer and the new composer read ONE definition.
 */
import type { AtmosphereKey } from './environment.ts';
import { normalizeEnvironment } from './environment.ts';
import { numberField } from './types.ts';
import type { RawScan } from './types.ts';
import { isSilicateMagma, parseVolcanism } from './volcanism.ts';
import type { RecordedVolcanism } from './volcanism.ts';

export const TERRESTRIAL_LIBRARY_CATALOG = 'm3-terrestrial-library-v2';
export const TERRESTRIAL_LIBRARY_ROOT = '/textures/m3-library/';

export type TerrestrialClass = 'earth' | 'water' | 'ammonia' | 'rocky' | 'rockyIce' | 'icy' | 'hmc' | 'metalRich';
/** Classes whose liquid surface is part of the game's own classification. */
export const LIQUID_CLASSES: readonly TerrestrialClass[] = ['earth', 'water', 'ammonia'];

/** Physical substance a scan represents; suitability is decided per substance. */
export type Substance = 'vegetation' | 'grass' | 'soil' | 'sand' | 'regolith' | 'mud' | 'clay' |
  'evaporite' | 'rock' | 'gravel' | 'volcanic' | 'snow' | 'wetSnow' | 'ice' | 'frostDebris' |
  /** Catalog v2 additions (Stage 3 geology). */
  'mafic' | 'ash' | 'lavaFlow' | 'altered' | 'oxidisedCrust' | 'smoothIce';

/** Surface zones the composer fills. A zone is a role, not a planet class. */
export type Zone = 'forest' | 'grassland' | 'savanna' | 'desert' | 'beach' | 'wetland' | 'tundra' |
  'highland' | 'mountain' | 'volcanic' | 'snow' | 'iceSheet' | 'seaIce' | 'frost' | 'sediment' |
  'evaporite' | 'lowland' | 'island' |
  /** Stage 1: silicate-vapour-geyser vent deposits; resurfacing where volatile frost cannot persist. */
  'vent' | 'resurfaced' |
  /** Stage 3 geology roles. */
  'lavaFlow' | 'mafic' | 'tephra' | 'altered' | 'oxidised' | 'smoothIce' |
  /** Stage 4: brecciated impact ejecta (coarse rubble of an eligible substance). */
  'ejecta';

export interface TerrestrialMaterial {
  /** Stable runtime ID; equals the tile name in terrestrial-library-recipes.json. */
  id: string;
  /** Megascans surface ID inside the source archive name. */
  quixelId: string;
  label: string;
  /** Folder of the external library it was acquired into: provenance only. */
  acquiredFor: 'Earthlike' | 'Water World' | 'Ammonia World' | 'Rocky Barren' | 'Icy Rocky' | 'Dark Volcanic' | 'Fab-Approved-2026-11-22';
  substance: Substance;
  /** Width:height of the ORIGINAL scan maps (tiles preserve it). */
  aspect: 1 | 2;
  zones: readonly Zone[];
}

export const TERRESTRIAL_MATERIALS: readonly TerrestrialMaterial[] = [
  { id: 'mossy_ground_vjoefgo', quixelId: 'vjoefgo', label: 'Mossy ground', acquiredFor: 'Earthlike', substance: 'vegetation', aspect: 1, zones: ['forest', 'grassland', 'wetland', 'tundra'] },
  { id: 'forest_floor_wdfhdcf', quixelId: 'wdfhdcf', label: 'Forest floor', acquiredFor: 'Earthlike', substance: 'vegetation', aspect: 1, zones: ['forest'] },
  { id: 'savanna_dry_grass_wjffcac', quixelId: 'wjffcac', label: 'Savanna dry grass', acquiredFor: 'Earthlike', substance: 'grass', aspect: 1, zones: ['savanna', 'grassland'] },
  { id: 'dry_soil_ground_wkflefr', quixelId: 'wkflefr', label: 'Dry soil ground', acquiredFor: 'Earthlike', substance: 'soil', aspect: 1, zones: ['savanna', 'desert', 'highland', 'lowland', 'sediment'] },
  { id: 'thai_beach_sand_tdsmeeko', quixelId: 'tdsmeeko', label: 'Beach sand', acquiredFor: 'Earthlike', substance: 'sand', aspect: 1, zones: ['beach', 'desert', 'island'] },
  { id: 'snow_qbarr0', quixelId: 'qbArR0', label: 'Snow', acquiredFor: 'Earthlike', substance: 'snow', aspect: 1, zones: ['snow', 'iceSheet', 'frost'] },
  { id: 'melting_snow_uepnbikfw', quixelId: 'uepnbikfw', label: 'Melting snow', acquiredFor: 'Water World', substance: 'wetSnow', aspect: 1, zones: ['seaIce', 'snow', 'frost'] },
  { id: 'salt_covered_mud_wb2jfbalw', quixelId: 'wb2jfbalw', label: 'Salt-covered mud', acquiredFor: 'Ammonia World', substance: 'evaporite', aspect: 1, zones: ['evaporite', 'lowland', 'sediment'] },
  { id: 'dry_cracked_mud_xccibi1', quixelId: 'xccibi1', label: 'Dry cracked mud', acquiredFor: 'Ammonia World', substance: 'mud', aspect: 2, zones: ['desert', 'sediment', 'lowland', 'evaporite'] },
  { id: 'soil_mud_seymaixa', quixelId: 'seymaixa', label: 'Soil mud', acquiredFor: 'Ammonia World', substance: 'mud', aspect: 1, zones: ['wetland', 'lowland', 'sediment'] },
  { id: 'hard_clay_ground_vbwpeabo', quixelId: 'vbwpeabo', label: 'Hard clay ground', acquiredFor: 'Ammonia World', substance: 'clay', aspect: 1, zones: ['sediment', 'highland', 'lowland', 'desert'] },
  { id: 'icelandic_sand_tbklac1n', quixelId: 'tbklac1n', label: 'Sand with pebbles', acquiredFor: 'Rocky Barren', substance: 'regolith', aspect: 1, zones: ['beach', 'desert', 'highland', 'lowland', 'island', 'vent', 'resurfaced'] },
  { id: 'rocky_ground_vl0hccalw', quixelId: 'vl0hccalw', label: 'Rocky ground', acquiredFor: 'Rocky Barren', substance: 'rock', aspect: 1, zones: ['mountain', 'highland', 'island', 'vent', 'ejecta'] },
  { id: 'desert_gravel_vemrbg3', quixelId: 'vemrbg3', label: 'Coarse desert gravel', acquiredFor: 'Rocky Barren', substance: 'gravel', aspect: 1, zones: ['desert', 'highland', 'mountain', 'vent', 'ejecta'] },
  { id: 'desert_dry_mud_ydsiebz', quixelId: 'ydsiebz', label: 'Dry desert mud', acquiredFor: 'Rocky Barren', substance: 'mud', aspect: 1, zones: ['desert', 'sediment', 'lowland'] },
  { id: 'ice_cliff_ud4lfh2r', quixelId: 'ud4lfh2r', label: 'Ice cliff', acquiredFor: 'Icy Rocky', substance: 'ice', aspect: 1, zones: ['iceSheet', 'frost'] },
  { id: 'icelandic_glacier_shlqci3a', quixelId: 'shlqci3a', label: 'Glacier ice', acquiredFor: 'Icy Rocky', substance: 'ice', aspect: 1, zones: ['iceSheet', 'seaIce', 'resurfaced'] },
  { id: 'sleet_gravel_tb5oaf2s', quixelId: 'tb5oaf2s', label: 'Sleet-covered gravel', acquiredFor: 'Icy Rocky', substance: 'frostDebris', aspect: 1, zones: ['tundra', 'frost', 'ejecta'] },
  { id: 'windswept_snowy_stones_tdloaf1r', quixelId: 'tdloaf1r', label: 'Windswept snowy stones', acquiredFor: 'Icy Rocky', substance: 'frostDebris', aspect: 1, zones: ['tundra', 'frost', 'snow', 'ejecta'] },
  { id: 'volcanic_rough07_yidmbc2ga', quixelId: 'yidmbc2ga', label: 'Volcanic ground 07', acquiredFor: 'Dark Volcanic', substance: 'volcanic', aspect: 1, zones: ['volcanic', 'mountain', 'island', 'mafic'] },
  { id: 'volcanic_rough11_yidmbazga', quixelId: 'yidmbazga', label: 'Volcanic ground 11', acquiredFor: 'Dark Volcanic', substance: 'volcanic', aspect: 1, zones: ['volcanic', 'mountain', 'island', 'mafic'] },
  { id: 'volcanic_yh5pdjega', quixelId: 'yh5pdjega', label: 'Volcanic rock', acquiredFor: 'Dark Volcanic', substance: 'volcanic', aspect: 1, zones: ['volcanic', 'mountain', 'island', 'mafic'] },
  // Catalog v2 (owner-approved 2026-11-22), activated in Stage 3.
  { id: 'icelandic_black_gravel_tcflbekn', quixelId: 'tcflbekn', label: 'Icelandic black gravel', acquiredFor: 'Fab-Approved-2026-11-22', substance: 'mafic', aspect: 1, zones: ['mafic', 'volcanic'] },
  { id: 'icelandic_fine_lava_sand_smtrcjdp', quixelId: 'smtrcjdp', label: 'Fine lava sand', acquiredFor: 'Fab-Approved-2026-11-22', substance: 'ash', aspect: 1, zones: ['tephra'] },
  { id: 'icelandic_lava_flow_rock_tbhoebfp', quixelId: 'tbhoebfp', label: 'Lava flow rock', acquiredFor: 'Fab-Approved-2026-11-22', substance: 'lavaFlow', aspect: 1, zones: ['lavaFlow', 'volcanic'] },
  { id: 'rippled_lava_rock_vlzheg0n', quixelId: 'vlzheg0n', label: 'Rippled lava rock', acquiredFor: 'Fab-Approved-2026-11-22', substance: 'lavaFlow', aspect: 1, zones: ['lavaFlow', 'volcanic'] },
  { id: 'desert_outback_rocky06_xiqgafr', quixelId: 'xiqgafr', label: 'Outback rocky ground', acquiredFor: 'Fab-Approved-2026-11-22', substance: 'oxidisedCrust', aspect: 1, zones: ['oxidised'] },
  { id: 'sulphur_rock_vmijee1g', quixelId: 'vmijee1g', label: 'Sulphur rock', acquiredFor: 'Fab-Approved-2026-11-22', substance: 'altered', aspect: 1, zones: ['altered'] },
  { id: 'frozen_lake_tcbkdcfr', quixelId: 'tcbkdcfr', label: 'Frozen lake ice', acquiredFor: 'Fab-Approved-2026-11-22', substance: 'smoothIce', aspect: 1, zones: ['smoothIce'] }
];

export const TERRESTRIAL_MATERIAL_IDS: readonly string[] = TERRESTRIAL_MATERIALS.map(m => m.id);
const BY_ID = new Map(TERRESTRIAL_MATERIALS.map(m => [m.id, m] as const));
export function terrestrialMaterial(id: string): TerrestrialMaterial {
  const material = BY_ID.get(id);
  if (!material) throw new Error('Unknown terrestrial library material: ' + id);
  return material;
}
export function libraryTilePath(id: string): string {
  terrestrialMaterial(id);
  return TERRESTRIAL_LIBRARY_ROOT + id + '_detail512.png';
}

/** The ten owner-approved v01/v03 2K composites (unchanged identities and order). */
export const TERRESTRIAL_COMPOSITES = {
  hmc: ['hmc_charcoal_quixel_v01', 'hmc_copper_quixel_v01', 'hmc_slate_quixel_v01', 'hmc_ivory_quixel_v01'],
  rocky: ['rocky_regolith_quixel_v01', 'rocky_ochre_quixel_v01'],
  icy: ['icy_pale_quixel_v03', 'icy_dirty_quixel_v01'],
  rockyIce: ['rocky_ice_fractured_quixel_v01'],
  metalRich: ['metal_rich_basalt_quixel_v01']
} as const;

// ---------------------------------------------------------------------------
// Recorded conditions
// ---------------------------------------------------------------------------

export interface TerrestrialConditions {
  planetClass: TerrestrialClass;
  /** Journal SurfaceTemperature (K) — never estimated from orbit. */
  temperatureK: number | null;
  /** Journal SurfacePressure (Pa). */
  pressurePa: number | null;
  /** Journal atmosphere type; 'none' only when explicitly recorded airless. */
  atmosphere: AtmosphereKey | null;
  atmosphereModifiers: number | null;
  /** Journal Volcanism, parsed without guessing (volcanism.ts): absent / none / present / unrecognised,
   * plus recorded intensity, mechanism and substance and the original string. */
  volcanism: RecordedVolcanism;
  /** Journal SurfaceGravity converted to g (9.80665 m/s²). */
  gravityG: number | null;
  /** Journal Composition fractions (0..1), when recorded. */
  composition: { ice: number; rock: number; metal: number } | null;
}

const CLASS_KEYS: Readonly<Record<string, TerrestrialClass>> = {
  earth: 'earth', water: 'water', ammonia: 'ammonia', rocky: 'rocky',
  rockyIce: 'rockyIce', icy: 'icy', hmc: 'hmc', metalRich: 'metalRich'
};

/** Recorded terrestrial conditions, or null for non-terrestrial classes. */
export function terrestrialConditions(scan: RawScan): TerrestrialConditions | null {
  const environment = normalizeEnvironment(scan);
  const planetClass = environment.planetClass ? CLASS_KEYS[environment.planetClass] : undefined;
  if (!planetClass) return null;
  const gravity = numberField(scan, 'SurfaceGravity');
  const raw = scan.Composition;
  let composition: TerrestrialConditions['composition'] = null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const c = raw as Record<string, unknown>;
    const part = (key: string) => typeof c[key] === 'number' && Number.isFinite(c[key]) && (c[key] as number) >= 0 ? c[key] as number : null;
    const ice = part('Ice'), rock = part('Rock'), metal = part('Metal');
    // Elite records fractions (0..1); reject anything that cannot be one.
    if (ice !== null && rock !== null && metal !== null && ice + rock + metal <= 1.0001) composition = { ice, rock, metal };
  }
  return {
    planetClass,
    temperatureK: environment.temperatureK,
    pressurePa: environment.atmospherePressurePa,
    atmosphere: environment.atmosphere,
    atmosphereModifiers: environment.atmosphereModifiers,
    volcanism: parseVolcanism(scan.Volcanism),
    gravityG: gravity !== null && gravity > 0 ? gravity / 9.80665 : null,
    composition
  };
}

/** Recorded atmosphere other than explicit 'none'. Unknown is NOT an atmosphere. */
export const hasRecordedAtmosphere = (c: TerrestrialConditions) => c.atmosphere !== null && c.atmosphere !== 'none';

export interface Suitability { ok: boolean; reason: string }

/**
 * Environmental selection rule for one material in one zone.
 *
 * - vegetation / grass: only Earth-like worlds (the game's classification of
 *   water-based life). Never on Water, Ammonia or airless worlds.
 * - soil, mud, clay, sand: weathered/sorted sediments need a fluid —
 *   a liquid-bearing class or a RECORDED atmosphere. Unknown atmosphere is
 *   not enough.
 * - evaporite (salt crust): liquid-bearing class or recorded water/ammonia
 *   atmosphere (something must evaporate).
 * - volcanic: recorded rocky/silicate/metallic MAGMA, recorded surface
 *   ≥ 700 K, or the basaltic HMC / Metal-Rich classes whose approved
 *   composites already use it. Silicate vapour geysers, volatile
 *   (cryo)volcanism and unrecognised volcanism do not qualify (Stage 1).
 * - snow / ice / frost debris: class Icy/Rocky-Ice, or a recorded temperature
 *   (the composer then places it only where its latitude model is cold enough).
 *   Wet (melting) snow additionally needs a liquid-water class. In the
 *   'resurfaced' zone ice structure is used only on ice-bearing classes.
 * - rock, gravel, pebbly regolith: universal.
 * - mafic (dark basaltic gravel): as volcanic (recorded silicate magma,
 *   ≥ 700 K, or HMC/Metal-Rich).
 * - lavaFlow, ash (solidified flows, fine tephra): recorded rocky/silicate/
 *   metallic MAGMA only; never geysers.
 * - altered (sulphur-bearing rock): recorded sulphur evidence only, i.e. a
 *   sulphur dioxide atmosphere or SO2 magma; never silicate vapour geysers.
 * - oxidisedCrust: a recorded oxidising atmosphere (O2, H2O, CO2) or a
 *   liquid-water class.
 * - smoothIce (smooth lake ice): ice-bearing classes (Icy, Rocky-Ice).
 */
export function materialSuitability(material: TerrestrialMaterial, zone: Zone, c: TerrestrialConditions): Suitability {
  if (!material.zones.includes(zone)) return { ok: false, reason: 'zone not served by ' + material.label };
  const liquid = LIQUID_CLASSES.includes(c.planetClass);
  const fluid = liquid || hasRecordedAtmosphere(c);
  switch (material.substance) {
    case 'vegetation':
    case 'grass':
      return c.planetClass === 'earth'
        ? { ok: true, reason: 'Earth-like world (recorded class)' }
        : { ok: false, reason: 'vegetation only on Earth-like worlds' };
    case 'soil': case 'mud': case 'clay': case 'sand':
      return fluid ? { ok: true, reason: liquid ? 'liquid-bearing class' : 'recorded atmosphere' }
        : { ok: false, reason: 'needs a liquid class or a recorded atmosphere' };
    case 'evaporite':
      return liquid || c.atmosphere === 'water' || c.atmosphere === 'ammonia'
        ? { ok: true, reason: liquid ? 'liquid-bearing class' : 'recorded volatile atmosphere' }
        : { ok: false, reason: 'needs a liquid or recorded water/ammonia atmosphere' };
    case 'volcanic':
      if (isSilicateMagma(c.volcanism)) return { ok: true, reason: 'recorded rocky/silicate/metallic magma' };
      if (c.temperatureK !== null && c.temperatureK >= 700) return { ok: true, reason: 'recorded surface ≥ 700 K' };
      if (c.planetClass === 'hmc' || c.planetClass === 'metalRich') return { ok: true, reason: 'basaltic metal-rich class' };
      return { ok: false, reason: 'no recorded silicate magma or extreme heat' };
    case 'snow': case 'ice': case 'frostDebris':
      if (c.planetClass === 'icy' || c.planetClass === 'rockyIce') return { ok: true, reason: 'ice-bearing class' };
      if (zone === 'resurfaced') return { ok: false, reason: 'resurfaced terrain uses ice structure only on ice-bearing classes' };
      return c.temperatureK !== null ? { ok: true, reason: 'placed only where recorded temperature allows' }
        : { ok: false, reason: 'temperature not recorded' };
    case 'mafic':
      if (isSilicateMagma(c.volcanism)) return { ok: true, reason: 'recorded rocky/silicate/metallic magma' };
      if (c.temperatureK !== null && c.temperatureK >= 700) return { ok: true, reason: 'recorded surface ≥ 700 K' };
      if (c.planetClass === 'hmc' || c.planetClass === 'metalRich') return { ok: true, reason: 'basaltic metal-rich class' };
      return { ok: false, reason: 'no recorded silicate magma, extreme heat or metal-rich class' };
    case 'lavaFlow': case 'ash':
      return isSilicateMagma(c.volcanism) ? { ok: true, reason: 'recorded rocky/silicate/metallic magma' }
        : { ok: false, reason: 'flows and tephra need recorded silicate magma (never geysers)' };
    case 'altered':
      return c.atmosphere === 'sulphurDioxide' || (c.volcanism.status === 'present' && c.volcanism.substance === 'sulphurDioxide')
        ? { ok: true, reason: 'recorded sulphur dioxide' } : { ok: false, reason: 'no recorded sulphur evidence' };
    case 'oxidisedCrust':
      return c.planetClass === 'earth' || c.planetClass === 'water' || c.atmosphere === 'oxygen' || c.atmosphere === 'water' || c.atmosphere === 'carbonDioxide'
        ? { ok: true, reason: 'recorded oxidant' } : { ok: false, reason: 'no recorded oxidising atmosphere or liquid water' };
    case 'smoothIce':
      return c.planetClass === 'icy' || c.planetClass === 'rockyIce' ? { ok: true, reason: 'ice-bearing class' }
        : { ok: false, reason: 'smooth resurfaced ice needs an ice-bearing class' };
    case 'wetSnow':
      return (c.planetClass === 'earth' || c.planetClass === 'water') && c.temperatureK !== null
        ? { ok: true, reason: 'liquid water near freezing' } : { ok: false, reason: 'needs liquid water and a recorded temperature' };
    default:
      return { ok: true, reason: 'universal rock/regolith' };
  }
}

/** Every material suitable for a zone under the recorded conditions. */
export function suitableMaterials(zone: Zone, c: TerrestrialConditions): TerrestrialMaterial[] {
  return TERRESTRIAL_MATERIALS.filter(m => materialSuitability(m, zone, c).ok);
}

/** Install-manifest gate: the exact library catalog and every material ID. */
export function hasCompleteTerrestrialLibrary(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const manifest = value as { schema?: unknown; catalog?: unknown; materials?: unknown };
  if (manifest.schema !== 1 || manifest.catalog !== TERRESTRIAL_LIBRARY_CATALOG || !Array.isArray(manifest.materials)) return false;
  const ids = manifest.materials.map(item => (item as { id?: unknown })?.id);
  return ids.length === TERRESTRIAL_MATERIAL_IDS.length && new Set(ids).size === ids.length &&
    TERRESTRIAL_MATERIAL_IDS.every(id => ids.includes(id));
}
