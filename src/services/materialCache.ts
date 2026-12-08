import { invoke, isTauri } from '@tauri-apps/api/core';

export interface MaterialCacheStatus {
  enabled: boolean;
  capacityGib: number;
  usedBytes: number | null;
  location: string;
  customLocation: boolean;
  problem: 'unavailable' | 'insufficientSpace' | null;
}

export type MaterialCacheChange =
  | { kind: 'update'; enabled: boolean; capacityGib: number }
  | { kind: 'chooseLocation' | 'defaultLocation' | 'clear' };

export function materialCacheSettings(change?: MaterialCacheChange): Promise<MaterialCacheStatus> {
  return invoke<MaterialCacheStatus>('material_cache_settings', { change });
}

export const materialCacheBridge = {
  load: () => isTauri() ? invoke<{ endpoint: string; token: string } | null>('material_cache_capability') : Promise.resolve(null),
  suspend: (suspended: boolean) => invoke('material_cache_suspend', { suspended }),
};
