import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { DEMO_SYSTEM } from '../domain/demo.ts';
import { JOURNAL_CHANGED_EVENT } from '../domain/types.ts';
import type { BodyMatch, CommunityChange, CommunityFetch, CommunityImport, CommunityLocationChange, CommunitySearch, CommunityStoredSystem, CommunityStatus, GasObservation, HardwareCapacity, StartupProgress, DataConnection, ImportReport, SystemSearchPage, SystemSnapshot } from '../domain/types.ts';
import type { DiscoveryOverrides } from '../domain/discoveryPreferences.ts';
import type { ContentsQuery } from '../domain/catalogContents.ts';
import { BACKGROUND_TASK_EVENT } from '../domain/backgroundTasks.ts';
import type { BackgroundTask } from '../domain/backgroundTasks.ts';
import type { AvailableRecord, RecordLeaderboard, RecordPosition, BodyRecordBadge, RecordBadgeMode } from '../domain/galacticRecords.ts';

export function isDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function finishUninstallPreferences(acknowledge: boolean) {
  return invoke<boolean>('finish_uninstall_preferences', { acknowledge });
}
/**
 * Search across the full on-disk history, 60 rows at a time by default.
 * `contents` (optional) restricts results, by AND, to systems whose cached
 * bodies record matching journal facets (see domain/catalogContents.ts).
 */
export async function searchSystems(
  query = '', offset = 0, limit = 60, contents: ContentsQuery | null = null
): Promise<SystemSearchPage> {
  if (!isDesktop()) return { items: [], total: 0, nextOffset: null };
  return invoke<SystemSearchPage>('search_systems', { query, offset, limit, contents });
}
export async function getSystem(address: string): Promise<SystemSnapshot> {
  if (address === DEMO_SYSTEM.address) return DEMO_SYSTEM;
  if (import.meta.env.DEV) {
    // A PRIVATE, DEV-only optional module. import.meta.glob resolves to
    // {} where the file does not exist (the curated public tree), so this exported file names no
    // private module import; the DEV guard keeps it out of every production bundle.
    const devSource = import.meta.glob<{ devRealSystem(address: string): SystemSnapshot | null }>('./devRealSystems.ts')['./devRealSystems.ts'];
    const injected = devSource ? (await devSource()).devRealSystem(address) : null;
    if (injected) return injected;
  }
  if (!isDesktop()) throw new Error('Live journal import requires the Tauri desktop app.');
  return invoke<SystemSnapshot>('get_system', { address });
}
/** Read (no `change`) or update the community-data setting. */
export function communityDataSettings(change?: CommunityChange): Promise<CommunityStatus> {
  return invoke<CommunityStatus>('community_data_settings', { change });
}
/** Store Spansh systems from raw file text. Never JSON.parse it here: 64-bit ids. */
export function importCommunityData(contents: string): Promise<CommunityImport> {
  return invoke<CommunityImport>('import_community_data', { contents });
}
/**
 * Ask Spansh for one system natively (the webview never talks
 * to the network). Sends nothing while community data is off, for a stored
 * system unless `refresh`, or while the usage-policy limiter says to wait.
 */
export function fetchCommunityData(address: string, refresh = false): Promise<CommunityFetch> {
  return invoke<CommunityFetch>('fetch_community_data', { address, refresh });
}
/**
 * Search Spansh by name or address (natively; submit only).
 * Sends nothing while community data is off, for an invalid query, or while
 * the usage-policy limiter says to wait.
 */
export function searchCommunitySystems(query: string): Promise<CommunitySearch> {
  return invoke<CommunitySearch>('search_community_systems', { query });
}
/** Stored community systems matching `query` (offline; empty while off). */
export async function storedCommunitySystems(query: string): Promise<CommunityStoredSystem[]> {
  if (!isDesktop()) return [];
  return invoke<CommunityStoredSystem[]>('stored_community_systems', { query });
}
/**
 * Choose where community data is stored (native folder dialog)
 * or return it beside the catalogue. Resolves to a reader sentence; empty when
 * the dialog was cancelled.
 */
export function communityDataLocation(change: CommunityLocationChange): Promise<string> {
  return invoke<string>('community_data_location', { change });
}
/** Delete every stored community record (journal data untouched). */
export function clearCommunityData(): Promise<CommunityStatus> {
  return invoke<CommunityStatus>('clear_community_data');
}
export function getSystemDiscoveries(address: string, discoveryThresholds: DiscoveryOverrides): Promise<BodyMatch[]> {
  return invoke<BodyMatch[]>('get_system_discoveries', { address, discoveryThresholds });
}
/**
 * Record (`green` / `notGreen`) or retract (`null`) the user's own
 * observation of one exact body. Local catalog data only; returns the
 * system's observations after the change. Rejected while journals index.
 */
export function editGasGiantObservation(address: string, bodyId: number, observation: GasObservation['observation'] | null,
  note: string | null): Promise<GasObservation[]> {
  return invoke<GasObservation[]>('edit_gas_giant_observation', { address, bodyId, observation, note });
}
export async function getCurrentSystemAddress(): Promise<string | null> {
  if (!isDesktop()) return null;
  return invoke<string | null>('current_system_address');
}
export async function refreshCatalog(): Promise<ImportReport | null> {
  if (!isDesktop()) return null;
  return invoke<ImportReport>('refresh_catalog');
}
export async function getHardwareCapacity(): Promise<HardwareCapacity | null> {
  if (!isDesktop()) return null;
  return invoke<HardwareCapacity>('get_hardware_capacity');
}
export function getStartupProgress(): Promise<StartupProgress | null> {
  return invoke<StartupProgress | null>('get_startup_progress');
}
export function getDataConnection(): Promise<DataConnection> {
  return invoke<DataConnection>('get_data_connection');
}
export function saveDataConnection(
  journalDirectory: string,
  databaseDirectory: string,
  useExisting: boolean,
  confirmReplace = false
): Promise<DataConnection> {
  return invoke<DataConnection>('save_data_connection', { journalDirectory, databaseDirectory, useExisting, confirmReplace });
}
export function cancelDataConnectionChange(): Promise<boolean> {
  return invoke<boolean>('cancel_data_connection_change');
}
export function browseDataFolder(initialDirectory: string): Promise<string | null> {
  return invoke<string | null>('browse_data_folder', { initialDirectory });
}
/** The three fixed About links; the page never sends an address. */
export type ProjectLink = 'repository' | 'discord' | 'email';
/** Open a project link in the default browser or email app (desktop app only). */
export async function openProjectLink(link: ProjectLink): Promise<boolean> {
  if (!isDesktop()) return false;
  await invoke<void>('open_project_link', { link });
  return true;
}
export function exitDataSetup(): Promise<void> {
  return getCurrentWindow().close();
}

/** Indexed journal-only leaderboard categories; no raw galactic Scan transfer. */
export async function listRecordMetrics(): Promise<AvailableRecord[]> {
  if (!isDesktop()) return [];
  return invoke<AvailableRecord[]>('list_record_metrics');
}
export async function listRecordPlanetClasses(): Promise<string[]> {
  if (!isDesktop()) return [];
  return invoke<string[]>('list_record_planet_classes');
}
/**
 * One bounded page (1-200 rows) of a leaderboard. Ranks and ties are computed
 * natively over the complete filtered population, so they stay correct across
 * page boundaries; exact SystemAddress values remain decimal strings.
 */
export async function getRecordLeaderboardPage(
  metric: string, scope: 'all' | 'planet' | 'moon' | 'star',
  planetClass: string | null, ascending: boolean, offset: number, limit: number
): Promise<RecordLeaderboard> {
  if (!isDesktop()) return { metric, qualifyingBodies: 0, offset, generation: 0, entries: [] };
  return invoke<RecordLeaderboard>('get_record_leaderboard_page', { metric, scope, planetClass, ascending, offset, limit });
}

/** Exact row position of one body in a leaderboard population (badge navigation). */
export async function getRecordPosition(
  metric: string, scope: 'all' | 'planet' | 'moon' | 'star', planetClass: string | null, ascending: boolean,
  systemAddress: string, bodyId: number
): Promise<RecordPosition> {
  if (!isDesktop()) return { generation: 0, total: 0, index: null, rank: null, tied: false };
  return invoke<RecordPosition>('get_record_position', { metric, scope, planetClass, ascending, systemAddress, bodyId });
}

/** Current-system top-ten body badges eligible for the selected display mode. */
export async function getSystemRecordBadges(address: string, mode: Exclude<RecordBadgeMode, 'off'>): Promise<BodyRecordBadge[]> {
  if (!isDesktop()) return [];
  return invoke<BodyRecordBadge[]>('get_system_record_badges', { address, mode });
}

/** Snapshot complements progress events; safe if import started before UI mounted. */
export async function getBackgroundTasks(): Promise<BackgroundTask[]> {
  if (!isDesktop()) return [];
  return invoke<BackgroundTask[]>('get_background_tasks');
}

/** Called as soon as a journal grows or a new journal appears (native watch). */
export function subscribeJournalChanges(onChange: () => void): Promise<() => void> {
  return listen(JOURNAL_CHANGED_EVENT, () => onChange());
}

/** Native event adapter: React components receive typed tasks, never Tauri events. */
export function subscribeBackgroundTasks(
  onUpdate: (tasks: BackgroundTask[]) => void
): Promise<() => void> {
  return listen<BackgroundTask[]>(BACKGROUND_TASK_EVENT, event => onUpdate(event.payload));
}
