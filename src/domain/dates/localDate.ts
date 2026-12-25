/** Calendar date in the user's local time, 'YYYY-MM-DD'. Lexical order = chronological order. */
export type LocalDate = string & { readonly __brand: 'LocalDate' };
export type EpochMs = number;
export type LocalDateRange = { start: LocalDate; end: LocalDate };

const LOCAL_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function isLocalDate(value: string): value is LocalDate {
  if (!LOCAL_DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  // Some engines give an invalid date for 30 Feb, and toISOString would throw on it.
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function asLocalDate(value: string): LocalDate {
  if (!isLocalDate(value)) throw new Error(`Invalid local date: ${value}`);
  return value;
}

/** The calendar date at `ms` for a UTC offset in minutes (IST = 330). */
export function toLocalDate(ms: EpochMs, tzOffsetMin: number): LocalDate {
  return new Date(ms + tzOffsetMin * 60_000).toISOString().slice(0, 10) as LocalDate;
}

/** "14:32" at `ms` in the given offset. */
export function toLocalTime(ms: EpochMs, tzOffsetMin: number): string {
  return new Date(ms + tzOffsetMin * 60_000).toISOString().slice(11, 16);
}

/** Epoch ms for a local date + "HH:mm" in the given offset. */
export function fromLocalDateTime(date: LocalDate, time: string, tzOffsetMin: number): EpochMs {
  return Date.parse(`${date}T${time}:00Z`) - tzOffsetMin * 60_000;
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10) as LocalDate;
}

export function startOfMonth(date: LocalDate): LocalDate {
  return `${date.slice(0, 7)}-01` as LocalDate;
}

export function endOfMonth(date: LocalDate): LocalDate {
  const d = new Date(`${startOfMonth(date)}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return d.toISOString().slice(0, 10) as LocalDate;
}

export function addMonths(date: LocalDate, months: number): LocalDate {
  const d = new Date(`${startOfMonth(date)}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10) as LocalDate;
}

export function monthRange(date: LocalDate): LocalDateRange {
  return { start: startOfMonth(date), end: endOfMonth(date) };
}

/** Monday to Sunday. */
export function weekRange(date: LocalDate): LocalDateRange {
  const start = addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
  return { start, end: addDays(start, 6) };
}

/** Months from `start` month to `end` month inclusive, as first-of-month dates. */
export function monthsBetween(range: LocalDateRange): LocalDate[] {
  const out: LocalDate[] = [];
  for (let m = startOfMonth(range.start); m <= range.end; m = addMonths(m, 1)) out.push(m);
  return out;
}

export function daysBetween(a: LocalDate, b: LocalDate): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** `previous` cut to as many days as `range` has had by `today`; all of it when `range` is over or has not begun. */
export function comparableRange(range: LocalDateRange, previous: LocalDateRange, today: LocalDate): LocalDateRange {
  if (today < range.start || today >= range.end) return previous;
  const end = addDays(previous.start, daysBetween(range.start, today));
  return { start: previous.start, end: end < previous.end ? end : previous.end };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "28 Nov 2026" */
export function formatLocalDate(date: LocalDate): string {
  return `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
}

/** "Nov 2026" */
export function formatMonth(date: LocalDate): string {
  return `${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
}

/** "Today", "Yesterday" or "28 Nov 2026". */
export function formatRelativeDay(date: LocalDate, today: LocalDate): string {
  if (date === today) return 'Today';
  if (date === addDays(today, -1)) return 'Yesterday';
  return formatLocalDate(date);
}
