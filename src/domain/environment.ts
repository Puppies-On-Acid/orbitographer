/**
 * Journal-only environmental reference selection, adapted from EDDiscovery
 * EliteDangerousCore BodyDefinitions.cs / Planets.cs at dbc884d0 (Apache-2.0).
 * Copyright 2016-2025 EDDiscovery development team. Modified for Orbitographer.
 * SPDX-License-Identifier: Apache-2.0
 * See docs/third-party/eddiscovery-classification.md and licenses/Apache-2.0.txt.
 * These identifiers select illustrative original art, not observed surface maps.
 */
import type { RawScan } from './types.ts';
import { numberField } from './types.ts';

export const ENVIRONMENT_RULE_VERSION = 'm3-environment-1';
export type PlanetClassKey = 'ammonia' | 'earth' | 'hmc' | 'icy' | 'metalRich' |
  'rocky' | 'rockyIce' | 'water' | 'gas1' | 'gas2' | 'gas3' | 'gas4' | 'gas5' |
  'ammoniaLife' | 'waterLife' | 'waterGiantLife' | 'waterGiant' | 'helium' | 'heliumRich';
export type AtmosphereKey = 'none' | 'earthlike' | 'ammonia' | 'water' | 'carbonDioxide' |
  'methane' | 'helium' | 'argon' | 'neon' | 'sulphurDioxide' | 'nitrogen' |
  'silicateVapour' | 'metallicVapour' | 'oxygen';

const compact = (value: string) => value.toLowerCase().replace(/[\s_-]/g, '');
const classNames: Record<string, PlanetClassKey> = {
  ammoniaworld: 'ammonia', earthlikebody: 'earth', earthlikeworld: 'earth',
  highmetalcontentbody: 'hmc', highmetalcontentworld: 'hmc', icybody: 'icy',
  metalrichbody: 'metalRich', rockybody: 'rocky', rockyicebody: 'rockyIce',
  rockyiceworld: 'rockyIce', waterworld: 'water', watergiant: 'waterGiant',
  watergiantwithlife: 'waterGiantLife', gasgiantwithwaterbasedlife: 'waterLife',
  gasgiantwithammoniabasedlife: 'ammoniaLife', heliumgasgiant: 'helium',
  heliumrichgasgiant: 'heliumRich',
  classigasgiant: 'gas1', classiigasgiant: 'gas2', classiiigasgiant: 'gas3',
  classivgasgiant: 'gas4', classvgasgiant: 'gas5',
  sudarskyclassigasgiant: 'gas1', sudarskyclassiigasgiant: 'gas2',
  sudarskyclassiiigasgiant: 'gas3', sudarskyclassivgasgiant: 'gas4',
  sudarskyclassvgasgiant: 'gas5'
};
/**
 * Class keys recognised ONLY defensively: "Water giant with life" is not an
 * observed Elite Dangerous class (no journal, EDGGG or EDAstro record found).
 * A stray record keeps its recorded class and is never misclassified, but the
 * class is not offered as a filter, demo or reference population.
 */
export const DEFENSIVE_ONLY_PLANET_CLASSES: readonly PlanetClassKey[] = ['waterGiantLife'];
/** Every compact journal `PlanetClass` spelling recognised for each class key
 * (inverse of the classification table above; used by catalog discovery). */
export const PLANET_CLASS_JOURNAL_NAMES: Readonly<Record<PlanetClassKey, readonly string[]>> =
  Object.entries(classNames).reduce((table, [name, key]) => {
    (table[key] ??= []).push(name);
    return table;
  }, {} as Record<PlanetClassKey, string[]>);
const atmosphereNames: Record<string, AtmosphereKey> = {
  no: 'none', none: 'none', noatmosphere: 'none',
  earthlike: 'earthlike', suitableforwaterbasedlife: 'earthlike',
  ammonia: 'ammonia', ammoniaandoxygen: 'ammonia', water: 'water', carbondioxide: 'carbonDioxide',
  methane: 'methane', helium: 'helium', argon: 'argon', neon: 'neon',
  sulphurdioxide: 'sulphurDioxide', sulfurdioxide: 'sulphurDioxide',
  nitrogen: 'nitrogen', silicatevapour: 'silicateVapour',
  metallicvapour: 'metallicVapour', oxygen: 'oxygen'
};
function ownValue<T>(table: Record<string, T>, key: string): T | null {
  return Object.hasOwn(table, key) ? table[key] : null;
}
const modifierValues = { hot: 1, thick: 2, thin: 4, rich: 64 } as const;

export interface JournalEnvironment {
  planetClass: PlanetClassKey | null;
  temperatureK: number | null;
  atmosphere: AtmosphereKey | null;
  /** Named modifiers only; pressure never supplies a missing modifier/type. */
  atmosphereModifiers: number | null;
  atmospherePressurePa: number | null;
  composition: ReadonlyMap<string, number> | null;
  landable: boolean | null;
  tidalLock: boolean | null;
  terraformable: boolean | null;
  massEarth: number | null;
}

function namedAtmosphere(value: unknown): { type: AtmosphereKey | null; modifiers: number } | null {
  if (typeof value !== 'string') return null;
  if (!value.trim()) return { type: 'none', modifiers: 0 };
  let modifiers = 0;
  const base = value.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
    .replace(/[_-]/g, ' ').replace(/\b(hot|thick|thin|rich)\b/g, word => {
    modifiers |= modifierValues[word as keyof typeof modifierValues];
    return '';
  }).replace(/\batmosphere\b/g, '');
  return { type: ownValue(atmosphereNames, compact(base)), modifiers };
}

function observedComposition(value: unknown): Map<string, number> | null {
  if (!Array.isArray(value)) return null;
  const result = new Map<string, number>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || typeof entry.Name !== 'string' ||
        !entry.Name.trim() || typeof entry.Percent !== 'number' ||
        !Number.isFinite(entry.Percent) || entry.Percent < 0 || entry.Percent > 100) return null;
    const name = compact(entry.Name);
    if (result.has(name)) return null;
    result.set(name, entry.Percent);
  }
  // Preserve incomplete observed totals, but reject physically invalid totals.
  return [...result.values()].reduce((a, b) => a + b, 0) <= 100.01 ? result : null;
}

/** No orbit-derived temperature, inferred landing permission or majority-gas type. */
export function normalizeEnvironment(scan: RawScan): JournalEnvironment {
  const type = namedAtmosphere(scan.AtmosphereType);
  const description = namedAtmosphere(scan.Atmosphere);
  const conflict = type?.type && description?.type && type.type !== description.type;
  const temperature = numberField(scan, 'SurfaceTemperature');
  const pressure = numberField(scan, 'SurfacePressure'); // journal unit: pascals
  const mass = numberField(scan, 'MassEM');
  const terraform = typeof scan.TerraformState === 'string' ? compact(scan.TerraformState) : null;
  return {
    planetClass: typeof scan.PlanetClass === 'string' ? ownValue(classNames, compact(scan.PlanetClass)) : null,
    temperatureK: temperature !== null && temperature >= 0 ? temperature : null,
    atmosphere: conflict ? null : type?.type ?? description?.type ?? null,
    // AtmosphereType usually names only the gas. It cannot establish absence
    // of Thick/Thin/Hot/Rich when the descriptive Atmosphere field is missing.
    atmosphereModifiers: conflict ? null : description?.type
      ? description.modifiers | (type?.type ? type.modifiers : 0)
      : type?.type && (type.modifiers !== 0 || type.type === 'none') ? type.modifiers : null,
    atmospherePressurePa: pressure !== null && pressure >= 0 ? pressure : null,
    composition: observedComposition(scan.AtmosphereComposition),
    landable: typeof scan.Landable === 'boolean' ? scan.Landable : null,
    tidalLock: typeof scan.TidalLock === 'boolean' ? scan.TidalLock : null,
    terraformable: terraform === '' || terraform === 'notterraformable' ? false
      : terraform === 'terraformable' || terraform === 'terraforming' || terraform === 'terraformed' ? true : null,
    massEarth: mass !== null && mass > 0 ? mass : null
  };
}

export interface EnvironmentalSelection {
  version: typeof ENVIRONMENT_RULE_VERSION;
  environment: JournalEnvironment;
  /** null means use neutral family art, not an invented environmental variant. */
  reference: string | null;
  status: 'journal-rule' | 'insufficient-data' | 'unknown-class';
  /** First missing field that prevents a deterministic rule selection. */
  missingFields: string[];
}

class MissingField extends Error {}
function need<T>(name: string, value: T | null): T {
  if (value === null) throw new MissingField(name);
  return value;
}
function band(t: number, limits: readonly number[], ids: readonly string[]): string {
  return ids[limits.findIndex(limit => t < limit)] ?? ids[ids.length - 1];
}
const gasBands: Partial<Record<PlanetClassKey, readonly [readonly number[], readonly string[]]>> = {
  gas1: [[35, 40, 45, 50, 55, 60, 65, 70, 78, 85, 90, 100, 110, 130, 135, 140, 150, 170],
    ['GG1v15', 'GG1v13', 'GG1v4', 'GG1v9', 'GG1v2', 'GG1v16', 'GG1v19', 'GG1v18', 'GG1v11', 'GG1v3', 'GG1v6', 'GG1v8', 'GG1v1', 'GG1v5', 'GG1v17', 'GG1v20', 'GG1v14', 'GG1v7', 'GG1v10']],
  // Deliberate correction: upstream <2450 makes the next three bands unreachable.
  gas2: [[160, 175, 200, 245, 260, 275, 300], ['GG2v4', 'GG2v7', 'GG2v5', 'GG2v8', 'GG2v6', 'GG2v1', 'GG2v2', 'GG2v3']],
  gas3: [[300, 340, 370, 400, 500, 570, 600, 620, 660, 700, 742, 760],
    ['GG3v2', 'GG3v3', 'GG3v12', 'GG3v1', 'GG3v5', 'GG3v4', 'GG3v8', 'GG3v10', 'GG3v7', 'GG3v9', 'GG3v11', 'GG3v13', 'GG3v6']],
  gas4: [[810, 830, 880, 950, 1010, 1070, 1125, 1200, 1220, 1240, 1270, 1300],
    ['GG4v9', 'GG4v6', 'GG4v4', 'GG4v10', 'GG4v3', 'GG4v1', 'GG4v7', 'GG4v2', 'GG4v13', 'GG4v11', 'GG4v8', 'GG4v12', 'GG4v5']],
  gas5: [[1600, 1620, 1700, 1850], ['GG5v3', 'GG5v4', 'GG5v1', 'GG5v2', 'GG5v5']],
  ammoniaLife: [[105, 110, 115, 120, 124, 128, 130, 134, 138, 142, 148, 152],
    ['GGAv8', 'GGAv11', 'GGAv9', 'GGAv2', 'GGAv12', 'GGAv14', 'GGAv7', 'GGAv13', 'GGAv6', 'GGAv1', 'GGAv3', 'GGAv5', 'GGAv4']],
  waterGiant: [[155, 160, 165, 170, 180, 190], ['WTGv6', 'WTGv2', 'WTGv1', 'WTGv3', 'WTGv4', 'WTGv5', 'WTGv7']]
};

function selectReference(e: JournalEnvironment, kind: PlanetClassKey): string {
  const t = () => need('SurfaceTemperature', e.temperatureK);
  const locked = () => need('TidalLock', e.tidalLock);
  const landable = () => need('Landable', e.landable);
  const atmosphere = () => need('AtmosphereType/Atmosphere', e.atmosphere);
  const has = (names: string[]) => {
    const composition = need('AtmosphereComposition', e.composition);
    return names.some(name => (composition.get(name) ?? 0) > 0);
  };
  const gas = gasBands[kind];
  if (gas) {
    const temperature = t();
    if (kind === 'gas1' && temperature <= 30) return 'GG1v12';
    return band(temperature, gas[0], gas[1]);
  }
  if (kind === 'waterLife' || kind === 'waterGiantLife') {
    const temperature = t();
    if (temperature >= 152 && temperature < 155) return has(['oxygen']) ? 'GGWv1' : 'GGWv16';
    if (temperature >= 236) return has(['oxygen']) ? 'GGWv19' : 'GGWv4';
    return band(temperature, [152, 155, 158, 160, 162, 165, 172, 175, 180, 185, 190, 200, 205, 210, 213, 216, 219, 222, 225, 228, 232, 236],
      ['GGWv24', 'GGWv16', 'GGWv3', 'GGWv14', 'GGWv22', 'GGWv20', 'GGWv25', 'GGWv2', 'GGWv13', 'GGWv9', 'GGWv21', 'GGWv7', 'GGWv8', 'GGWv15', 'GGWv17', 'GGWv6', 'GGWv18', 'GGWv10', 'GGWv11', 'GGWv23', 'GGWv5', 'GGWv12', 'GGWv4']);
  }
  if (kind === 'helium' || kind === 'heliumRich') {
    const temperature = t();
    if (temperature < 110) return has(['antimony', 'cadmium', 'niobium']) ? 'GGHv7' : 'GGHv3';
    return band(temperature, [125, 140, 180, 270, 600, 700], ['GGHv6', 'GGHv2', 'GGHv5', 'GGHv4', 'GGHv1', 'GGHv9', 'GGHv8']);
  }
  switch (kind) {
    case 'ammonia': {
      if (need('TerraformState', e.terraformable)) return 'AMWv2';
      const modifiers = need('Atmosphere', e.atmosphereModifiers);
      if (modifiers === 2 || modifiers === 1) return 'AMWv3';
      if (modifiers === 64) return 'AMWv4';
      if (e.landable === true || (e.atmosphere === 'none' && t() < 140)) return 'AMWv5';
      // Unknown landing permission could still take the higher-priority branch.
      landable();
      if (t() < 140) atmosphere();
      return band(t(), [190, 200, 210], ['AMWv6', 'AMWv3', 'AMWv1', 'AMWv4']);
    }
    case 'earth': {
      const temperature = t();
      // Match the pinned C# integer cast (truncation toward zero), not exact
      // floating-point mass equality: positive masses in [1, 2) share this
      // illustrative exemplar at the source's exact 288 K condition.
      if (temperature === 288 && Math.trunc(need('MassEM', e.massEarth)) === 1) return 'ELWv1';
      if (locked()) return 'ELWv7';
      if (temperature < 262 && need('MassEM', e.massEarth) < 0.15) return 'ELWv4';
      return band(temperature, [270, 285, 300], ['ELWv8', 'ELWv2', 'ELWv3', 'ELWv5']);
    }
    case 'hmc': {
      // Explicitly airless HMC takes this branch even if Landable is absent.
      if (e.landable === true || e.atmosphere === 'none') {
        const temperature = t();
        if (temperature < 300) return locked() ? 'HMCv30' : 'HMCv27';
        if (temperature >= 900 && temperature < 1000) return locked() ? 'HMCv33' : 'HMCv35';
        return band(temperature, [500, 700, 900, 1000], ['HMCv34', 'HMCv32', 'HMCv31', 'HMCv35', 'HMCv36']);
      }
      landable();
      switch (atmosphere()) {
        case 'ammonia': return locked() ? 'HMCv29' : 'HMCv17';
        case 'argon': return 'HMCv26';
        case 'methane': return locked() ? 'HMCv19' : 'HMCv11';
        case 'nitrogen': return t() < 200 ? 'HMCv2' : 'HMCv5';
        case 'sulphurDioxide': return t() < 700 ? 'HMCv23' : 'HMCv37';
        case 'water': return band(t(), [400, 700, 1000], ['HMCv4', 'HMCv13', 'HMCv16', 'HMCv20']);
        case 'carbonDioxide': {
          const temperature = t();
          if (temperature >= 350 && temperature < 400) return locked() ? 'HMCv7' : 'HMCv8';
          if (temperature >= 400 && temperature < 600) return locked() ? 'HMCv1' : 'HMCv24';
          if (temperature > 1250) return 'HMCv14';
          return band(temperature, [220, 250, 285, 350, 600, 700, 900],
            ['HMCv9', 'HMCv12', 'HMCv6', 'HMCv28', 'HMCv24', 'HMCv3', 'HMCv25', 'HMCv18']);
        }
        default: return 'HMCv3';
      }
    }
    case 'icy': {
      if (landable()) return 'ICYv7';
      const type = atmosphere();
      if (type === 'helium') return 'ICYv10';
      if (type === 'neon' || has(['neon'])) return t() < 55 ? 'ICYv6' : 'ICYv9';
      if (type === 'argon') return t() < 100 ? 'ICYv1' : 'ICYv5';
      if (type === 'nitrogen') return band(t(), [105, 150], ['ICYv2', 'ICYv3', 'ICYv4']);
      if (type === 'methane') return locked() ? 'ICYv3' : 'ICYv8';
      return 'ICYv5';
    }
    case 'metalRich':
      return landable()
        ? band(t(), [1000, 1200, 2000], ['MRBv7', 'MRBv2', 'MRBv12', 'MRBv8'])
        : band(t(), [1600, 1800, 1900, 2000, 2200, 2400, 2600, 3500, 5000, 6000],
          ['MRBv9', 'MRBv3', 'MRBv4', 'MRBv10', 'MRBv11', 'MRBv14', 'MRBv8', 'MRBv13', 'MRBv1', 'MRBv5', 'MRBv6']);
    case 'rocky':
      if (t() === 55 && !landable()) return 'RBDv6';
      return band(t(), [150, 300, 400, 500], ['RBDv2', 'RBDv1', 'RBDv3', 'RBDv4', 'RBDv5']);
    case 'rockyIce': {
      if (locked()) return 'RIBv3';
      const modifiers = need('Atmosphere', e.atmosphereModifiers);
      // Retain upstream exact flag combinations; do not broaden equality to any overlap.
      if (modifiers === (2 | 64)) return 'RIBv4';
      if (modifiers === (1 | 4)) return 'RIBv1';
      return band(t(), [50, 150], ['RIBv1', 'RIBv2', 'RIBv4']);
    }
    case 'water': {
      const type = atmosphere();
      if (type === 'none') return 'WTRv10';
      if (type === 'carbonDioxide') return band(t(), [260, 280, 300, 400], ['WTRv6', 'WTRv5', 'WTRv7', 'WTRv2', 'WTRv11']);
      if (type === 'nitrogen') return t() < 250 ? 'WTRv3' : 'WTRv8';
      if (type === 'ammonia') {
        if (locked()) return 'WTRv12';
        return band(t(), [275, 350, 380], ['WTRv1', 'WTRv13', 'WTRv9', 'WTRv4']);
      }
      return 'WTRv7';
    }
  }
  return 'Unknown'; // All recognized gas classes returned before the terrestrial switch.
}

export function classifyEnvironment(scan: RawScan): EnvironmentalSelection {
  const environment = normalizeEnvironment(scan);
  const common = { version: ENVIRONMENT_RULE_VERSION, environment } as const;
  if (!environment.planetClass) return { ...common, reference: null, status: 'unknown-class', missingFields: ['PlanetClass'] };
  try {
    return { ...common, reference: selectReference(environment, environment.planetClass), status: 'journal-rule', missingFields: [] };
  } catch (error) {
    if (!(error instanceof MissingField)) throw error;
    return { ...common, reference: null, status: 'insufficient-data', missingFields: [error.message] };
  }
}
