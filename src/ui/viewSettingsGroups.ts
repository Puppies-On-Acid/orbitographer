/**
 * Retired by the unified Settings panel: the View Settings dialog's collapsible-category state
 * no longer exists (the Settings panel shows one category at a time and saves
 * only the last-open category, `domain/settingsModel.ts`). The key is kept so
 * an uninstall that clears saved view preferences still removes any value an
 * earlier version wrote.
 */
export const GROUPS_KEY = 'orbitographer.viewSettingsGroups';
