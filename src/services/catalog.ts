import { invoke } from '@tauri-apps/api/core';
import { DEMO_SYSTEM } from '../domain/demo.ts';
import type { ImportReport, SystemSearchPage, SystemSnapshot } from '../domain/types.ts';
import type { ContentsQuery } from '../domain/catalogContents.ts';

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
export async function getJournalDirectory(): Promise<string> {
  if (!isDesktop()) return '';
  return invoke<string>('get_journal_directory');
}
export async function setJournalDirectory(path: string): Promise<void> {
  if (!isDesktop()) throw new Error('The journal directory is configurable in the desktop app.');
  await invoke('set_journal_directory', { path });
}
