import { useEffect, useMemo, useState } from 'react';
import type { BodyRecordBadge, RecordBadgeMode } from '../domain/galacticRecords.ts';

type BadgeRequest = Readonly<{ address: string | null; revision: number; mode: RecordBadgeMode }>;
type BadgeResult = Readonly<{ request: BadgeRequest; rows: readonly BodyRecordBadge[] }>;
type LoadBadges = (address: string, mode: Exclude<RecordBadgeMode, 'off'>) => Promise<BodyRecordBadge[]>;
const EMPTY_BADGES: readonly BodyRecordBadge[] = [];

export function beginBadgeRequest(request: BadgeRequest, load: LoadBadges, publish: (result: BadgeResult) => void) {
  if (request.address === null || request.mode === 'off') return;
  let cancelled = false;
  void load(request.address, request.mode).then(
    rows => { if (!cancelled) publish({ request, rows }); },
    () => { if (!cancelled) publish({ request, rows: EMPTY_BADGES }); },
  );
  return () => { cancelled = true; };
}

export function visibleBadges(request: BadgeRequest, result: BadgeResult | null): readonly BodyRecordBadge[] {
  return result?.request === request ? result.rows : EMPTY_BADGES;
}

export function useRecordBadges(address: string | null, revision: number, mode: RecordBadgeMode, load: LoadBadges) {
  const [result, setResult] = useState<BadgeResult | null>(null);
  // Each change gets a new identity, including a return to a previous mode or system.
  const request = useMemo(() => ({ address, revision, mode }), [address, revision, mode]);
  useEffect(() => beginBadgeRequest(request, load, setResult), [request, load]);
  return visibleBadges(request, result);
}
