/** Issue #162 (UI-04): category expansion, persisted per user (WebView storage). */
export const GROUPS_KEY = 'orbitographer.viewSettingsGroups';
export const DEFAULT_OPEN: Record<string, boolean> = { 'view-scale': true, navigation: true };
export function decodeGroupState(text: string | null): Record<string, boolean> {
  try {
    const value = text ? JSON.parse(text) as unknown : null;
    if (!value || typeof value !== 'object') return { ...DEFAULT_OPEN };
    const out: Record<string, boolean> = { ...DEFAULT_OPEN };
    for (const [key, open] of Object.entries(value as Record<string, unknown>)) if (typeof open === 'boolean') out[key] = open;
    return out;
  } catch { return { ...DEFAULT_OPEN }; }
}
