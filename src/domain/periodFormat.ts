/**
 * One period formatter for the inspector, from
 * sub-millisecond neutron-star spins to multi-day rotations. Sub-second values are no longer
 * rounded to "0 seconds" (a recorded 0.00366 s period shows as "3.655 ms"). Days and hours keep
 * the established inspector precision. Sign is the caller's (retrograde) concern; this formats |s|.
 */
export function formatPeriod(seconds: number): string {
  const s = Math.abs(seconds);
  if (!Number.isFinite(s)) return 'unknown';
  const sig = (value: number) => value.toPrecision(4);
  if (s >= 86400) return (s / 86400).toLocaleString('en-US', { maximumFractionDigits: 3 }) + ' days';
  if (s >= 3600) return (s / 3600).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' hours';
  if (s >= 60) return s.toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' seconds';
  if (s >= 1) return sig(s) + ' seconds';
  if (s >= 1e-3) return sig(s * 1e3) + ' ms';
  if (s > 0) return sig(s * 1e6) + ' µs';
  return '0 seconds';
}
