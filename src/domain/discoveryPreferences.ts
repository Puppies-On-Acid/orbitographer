import thresholds from './discoveryThresholds.json' with { type: 'json' };

export const DISCOVERY_THRESHOLDS = thresholds;
export type DiscoveryOverrides = Readonly<Record<string, number>>;
export const DEFAULT_DISCOVERY_OVERRIDES: DiscoveryOverrides = Object.freeze({});
const STORAGE_KEY = 'orbitographer.discoveryCriteria';
const VERSION = 1;
const BY_KEY = new Map(DISCOVERY_THRESHOLDS.map(row => [row.key, row]));

export function validDiscoveryThreshold(key: string, value: unknown): value is number {
  const row = BY_KEY.get(key);
  return row !== undefined && typeof value === 'number' && Number.isFinite(value)
    && value >= row.min && value <= row.max;
}

function normalized(values: unknown): DiscoveryOverrides {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return DEFAULT_DISCOVERY_OVERRIDES;
  const stored = values as Record<string, unknown>;
  return Object.fromEntries(DISCOVERY_THRESHOLDS.flatMap(row => {
    const value = stored[row.key];
    return validDiscoveryThreshold(row.key, value) && value !== row.defaultValue ? [[row.key, value]] : [];
  }));
}

export function readDiscoveryPreferences(storage: Pick<Storage, 'getItem'>): DiscoveryOverrides {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_DISCOVERY_OVERRIDES;
    const data = JSON.parse(raw);
    return data?.version === VERSION ? normalized(data.values) : DEFAULT_DISCOVERY_OVERRIDES;
  } catch {
    return DEFAULT_DISCOVERY_OVERRIDES;
  }
}

export function saveDiscoveryPreferences(storage: Pick<Storage, 'setItem'>, values: DiscoveryOverrides): DiscoveryOverrides {
  const next = normalized(values);
  storage.setItem(STORAGE_KEY, JSON.stringify({ version: VERSION, values: next }));
  return next;
}

/** Exclude settings that cannot affect the current Contents query. */
export function discoveryOverridesForFacets(values: DiscoveryOverrides, facets: readonly string[]): DiscoveryOverrides {
  return Object.fromEntries(DISCOVERY_THRESHOLDS.flatMap(row =>
    Object.hasOwn(values, row.key) && facets.includes(row.facet) ? [[row.key, values[row.key]]] : []));
}
