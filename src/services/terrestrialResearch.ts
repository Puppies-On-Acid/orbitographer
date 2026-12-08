import { invoke, isTauri } from '@tauri-apps/api/core';

export const terrestrialResearchBridge = {
  load: async () => {
    const config = isTauri() ? await invoke<{ endpoint: string; token: string } | null>('issue130_material_config') : null;
    return config ? { ...config, research: true as const } : null;
  },
  suspend: (suspended: boolean) => invoke('issue130_engine_control', { action: suspended ? 'low' : 'standard' }),
};
