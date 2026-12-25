import { formatLocalDate, toLocalDate, toLocalTime, type EpochMs } from '../../domain/dates/localDate';

/** "28 Nov 2026", or "28 Nov 2026, 14:32" with the time, on this phone's clock. */
export function formatInstant(ms: EpochMs, withTime = false): string {
  const tz = -new Date(ms).getTimezoneOffset();
  const day = formatLocalDate(toLocalDate(ms, tz));
  return withTime ? `${day}, ${toLocalTime(ms, tz)}` : day;
}
