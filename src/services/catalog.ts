import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { DEMO_SYSTEM } from '../domain/demo.ts';
import type { BodyMatch, GasObservation, HardwareCapacity, StartupProgress, DataConnection, ImportReport, SystemSearchPage, SystemSnapshot } from '../domain/types.ts';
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
  if (!isDesktop()) throw new Error('Live journal import requires the Tauri desktop app.');
  return invoke<SystemSnapshot>('get_system', { address });
}
export function getSystemDiscoveries(address: string, discoveryThresholds: DiscoveryOverrides): Promise<BodyMatch[]> {
  return invoke<BodyMatch[]>('get_system_discoveries', { address, discoveryThresholds });
}
/**
 * Issue #102: record (`green` / `notGreen`) or retract (`null`) the user's own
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

/** Native event adapter: React components receive typed tasks, never Tauri events. */
export function subscribeBackgroundTasks(
  onUpdate: (tasks: BackgroundTask[]) => void
): Promise<() => void> {
  return listen<BackgroundTask[]>(BACKGROUND_TASK_EVENT, event => onUpdate(event.payload));
}
