import { useSyncExternalStore } from 'react';
import { DEFAULT_ATMOSPHERIC_DETAIL } from '../domain/atmosphericClouds.ts';
import type { AtmosphericDetail } from '../domain/atmosphericClouds.ts';

let detail = DEFAULT_ATMOSPHERIC_DETAIL;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const getAtmosphericDetail = () => detail;
export const useAtmosphericDetail = () => useSyncExternalStore(subscribe, getAtmosphericDetail, () => DEFAULT_ATMOSPHERIC_DETAIL);

export function setAtmosphericDetail(next: AtmosphericDetail) {
  if (next === detail) return;
  detail = next;
  listeners.forEach(listener => listener());
}
