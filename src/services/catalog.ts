import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { DEMO_SYSTEM } from '../domain/demo.ts';
import type { DataConnection, ImportReport, SystemSearchPage, SystemSnapshot } from '../domain/types.ts';
import type { ContentsQuery } from '../domain/catalogContents.ts';
import { BACKGROUND_TASK_EVENT } from '../domain/backgroundTasks.ts';
import type { BackgroundTask } from '../domain/backgroundTasks.ts';
import type { AvailableRecord, RecordLeaderboard, BodyRecordBadge } from '../domain/galacticRecords.ts';

export function isDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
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
export async function getCurrentSystemAddress(): Promise<string | null> {
  if (!isDesktop()) return null;
  return invoke<string | null>('current_system_address');
}
export async function refreshCatalog(): Promise<ImportReport | null> {
  if (!isDesktop()) return null;
  return invoke<ImportReport>('refresh_catalog');
}
export function getDataConnection(): Promise<DataConnection> {
  return invoke<DataConnection>('get_data_connection');
}
export function saveDataConnection(journalDirectory: string, databaseDirectory: string, useExisting: boolean): Promise<DataConnection> {
  return invoke<DataConnection>('save_data_connection', { journalDirectory, databaseDirectory, useExisting });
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
export async function getRecordLeaderboard(
  metric: string, scope: 'all' | 'planet' | 'moon' | 'star',
  planetClass: string | null = null, ascending = false
): Promise<RecordLeaderboard> {
  if (!isDesktop()) return { metric, qualifyingBodies: 0, entries: [] };
  return invoke<RecordLeaderboard>('get_record_leaderboard', { metric, scope, planetClass, ascending });
}

/** Current-system body ranks, obtained from bounded indexed SQLite top fives. */
export async function getSystemRecordBadges(address: string): Promise<BodyRecordBadge[]> {
  if (!isDesktop()) return [];
  return invoke<BodyRecordBadge[]>('get_system_record_badges', { address });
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
