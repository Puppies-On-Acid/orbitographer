import { useEffect, useMemo, useState } from 'react';
import { indexedDiscoveries, type SystemHighlight } from '../domain/systemHighlights.ts';
import type { DiscoveryOverrides } from '../domain/discoveryPreferences.ts';
import type { BodyMatch, SystemSnapshot } from '../domain/types.ts';
import { getSystemDiscoveries } from '../services/catalog.ts';

export interface SystemDiscoveryView {
  items: SystemHighlight[];
  pending: boolean;
  error: string | null;
}

export function useSystemDiscoveries(
  system: SystemSnapshot, desktopCatalog: boolean, revision: number, thresholds: DiscoveryOverrides
): SystemDiscoveryView {
  const custom = desktopCatalog && Object.keys(thresholds).length > 0;
  const [result, setResult] = useState<{
    system: SystemSnapshot; revision: number; thresholds: DiscoveryOverrides; matches: BodyMatch[]; error: string | null;
  } | null>(null);

  useEffect(() => {
    if (!desktopCatalog || (!custom && !system.discoveryMatches?.length)) return;
    let cancelled = false;
    void getSystemDiscoveries(system.address, thresholds).then(matches => {
      if (!cancelled) setResult({ system, revision, thresholds, matches, error: null });
    }).catch(cause => {
      if (!cancelled) setResult({ system, revision, thresholds, matches: [], error: String(cause) });
    });
    return () => { cancelled = true; };
  }, [desktopCatalog, custom, system, revision, thresholds]);

  return useMemo(() => {
    const fallback = custom ? [] : indexedDiscoveries(system);
    if (!desktopCatalog || (!custom && !system.discoveryMatches?.length)) {
      return { items: fallback, pending: false, error: null };
    }
    if (result?.system !== system || result.revision !== revision || result.thresholds !== thresholds) {
      return { items: [], pending: true, error: null };
    }
    const items = result.error ? fallback : indexedDiscoveries(system, result.matches, thresholds);
    return { items, pending: false, error: result.error };
  }, [desktopCatalog, custom, system, revision, thresholds, result]);
}
