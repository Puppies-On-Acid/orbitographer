import { finishUninstallPreferences, isDesktop } from '../services/catalog.ts';
import { VIEW_PREFERENCES_KEY } from '../domain/viewPreferences.ts';
import { WORKSPACE_LAYOUT_KEY } from '../domain/workspaceLayout.ts';
import { GROUPS_KEY } from './viewSettingsGroups.ts';
import { SETTINGS_CATEGORY_KEY } from '../domain/settingsModel.ts';
import { INSPECTOR_ORDER_KEY, INSPECTOR_SECTIONS_KEY } from '../domain/inspectorDisclosure.ts';

/** Apply the request left by the Beta uninstaller before restoring the view. */
export async function clearRequestedViewPreferences() {
  if (!isDesktop()) return;
  try {
    if (!await finishUninstallPreferences(false)) return;
    for (const key of [VIEW_PREFERENCES_KEY, WORKSPACE_LAYOUT_KEY, GROUPS_KEY, SETTINGS_CATEGORY_KEY, INSPECTOR_SECTIONS_KEY, INSPECTOR_ORDER_KEY]) localStorage.removeItem(key);
    await finishUninstallPreferences(true);
  } catch { /* A failed reset remains pending for the next launch. */ }
}
