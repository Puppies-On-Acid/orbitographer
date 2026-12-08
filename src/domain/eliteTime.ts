/**
 * Elite Dangerous uses UTC wall-clock time with its calendar year displaced
 * by 1286 years (2014 -> 3300). Keep Kepler ephemerides in ordinary Unix UTC;
 * never apply the offset to orbital epochs or elapsed durations.
 *
 * Leap-day calendars differ across a 1286-year offset. An Elite calendar
 * date without a valid one-to-one UTC counterpart is rejected, not silently
 * normalized to March 1. The game's own Feb 29 convention needs validation.
 */
export const ELITE_YEAR_OFFSET = 1286;
// Deliberately narrower than ECMAScript TimeClip. The largest UTC epoch is
// below 2^52 milliseconds, leaving sub-millisecond binary64 spacing and
// headroom for encounter midpoint arithmetic. This is not a guarantee of
// accurate physical evolution of unchanged recorded orbits for millennia.
export const MAX_ELITE_YEAR = 99_999;
export const MIN_SIMULATION_UTC_MS = Date.UTC(-ELITE_YEAR_OFFSET, 0, 1);
export const MAX_SIMULATION_UTC_MS = Date.UTC(MAX_ELITE_YEAR - ELITE_YEAR_OFFSET, 11, 31, 23, 59, 59, 999);

export function isSupportedSimulationTime(utcMs: number): boolean {
  return Number.isFinite(utcMs) && utcMs >= MIN_SIMULATION_UTC_MS && utcMs <= MAX_SIMULATION_UTC_MS;
}
const pad = (value: number, digits = 2): string => String(value).padStart(digits, '0');

function parts(utcMs: number): Date | null {
  return isSupportedSimulationTime(utcMs) ? new Date(utcMs) : null;
}

export function formatEliteUtc(utcMs: number): string {
  const date = parts(utcMs);
  if (!date) return 'Time out of supported range';
  return pad(date.getUTCFullYear() + ELITE_YEAR_OFFSET, 4) + '-' +
    pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate()) + ' ' +
    pad(date.getUTCHours()) + ':' + pad(date.getUTCMinutes()) + ':' +
    pad(date.getUTCSeconds()) + ' UTC (Elite)';
}

export function eliteTimeInput(utcMs: number): string {
  const date = parts(utcMs);
  if (!date) return '';
  return pad(date.getUTCFullYear() + ELITE_YEAR_OFFSET, 4) + '-' +
    pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate()) + 'T' +
    pad(date.getUTCHours()) + ':' + pad(date.getUTCMinutes()) + ':' +
    pad(date.getUTCSeconds());
}

/** Parse the Elite year explicitly as UTC; browser-local time zones never enter. */
export function parseEliteTimeInput(value: string): number | null {
  const match = /^(\d{4}|[1-9]\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]) - ELITE_YEAR_OFFSET;
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] ?? '0');
  if (month < 1 || month > 12 || day < 1 || day > 31 ||
      hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day || date.getUTCHours() !== hour ||
      date.getUTCMinutes() !== minute || date.getUTCSeconds() !== second) return null;
  return isSupportedSimulationTime(date.getTime()) ? date.getTime() : null;
}
