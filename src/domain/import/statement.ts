import { isLocalDate, type LocalDate } from '../dates/localDate';
import { parsePaise, type Paise } from '../money/paise';
import { normalizeMerchant, normalizeReference } from '../transactions/transaction';

/**
 * CSV statement rows → normalised evidence (D-019). The user maps columns and picks the date format;
 * Paisa never guesses an ambiguous date or amount direction.
 */
export const DATE_FORMATS = ['DD/MM/YYYY', 'DD-MM-YYYY', 'DD.MM.YYYY', 'DD/MM/YY', 'DD-MM-YY', 'YYYY-MM-DD', 'MM/DD/YYYY', 'DD MMM YYYY', 'DD-MMM-YYYY', 'DD-MMM-YY'] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

export type AmountMapping =
  /** One column; negative = money out. `invert` for statements that print purchases as positive (some card statements). */
  | { kind: 'signed'; column: number; invert: boolean }
  /** Separate withdrawal and deposit columns. */
  | { kind: 'split'; debit: number; credit: number }
  /** An amount column plus a Dr/Cr column. */
  | { kind: 'dr_cr'; column: number; typeColumn: number };

export type ColumnMapping = {
  hasHeader: boolean;
  date: number;
  description: number;
  amount: AmountMapping;
  reference: number | null;
  balance: number | null;
};

export type ParsedRow = {
  rowNumber: number;
  raw: string;
  localDate: LocalDate;
  amount: Paise;
  direction: 'debit' | 'credit';
  description: string;
  reference: string | null;
  balance: Paise | null;
};

export type RowError = { rowNumber: number; raw: string; error: string };

const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const PATTERNS: Record<DateFormat, { re: RegExp; order: ('d' | 'm' | 'y' | 'mon')[] }> = {
  'DD/MM/YYYY': { re: /^(\d{1,2})\/(\d{1,2})\/(\d{4})/, order: ['d', 'm', 'y'] },
  'DD-MM-YYYY': { re: /^(\d{1,2})-(\d{1,2})-(\d{4})/, order: ['d', 'm', 'y'] },
  'DD.MM.YYYY': { re: /^(\d{1,2})\.(\d{1,2})\.(\d{4})/, order: ['d', 'm', 'y'] },
  'DD/MM/YY': { re: /^(\d{1,2})\/(\d{1,2})\/(\d{2})(?!\d)/, order: ['d', 'm', 'y'] },
  'DD-MM-YY': { re: /^(\d{1,2})-(\d{1,2})-(\d{2})(?!\d)/, order: ['d', 'm', 'y'] },
  'YYYY-MM-DD': { re: /^(\d{4})-(\d{1,2})-(\d{1,2})/, order: ['y', 'm', 'd'] },
  'MM/DD/YYYY': { re: /^(\d{1,2})\/(\d{1,2})\/(\d{4})/, order: ['m', 'd', 'y'] },
  'DD MMM YYYY': { re: /^(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})/, order: ['d', 'mon', 'y'] },
  'DD-MMM-YYYY': { re: /^(\d{1,2})-([A-Za-z]{3})-(\d{4})/, order: ['d', 'mon', 'y'] },
  'DD-MMM-YY': { re: /^(\d{1,2})-([A-Za-z]{3})-(\d{2})(?!\d)/, order: ['d', 'mon', 'y'] },
};

/** Two-digit years are 2000–2099 (bank statements, not birth dates). A trailing time is ignored. */
export function parseStatementDate(text: string, format: DateFormat): LocalDate | null {
  const p = PATTERNS[format];
  const m = p.re.exec(text.trim());
  if (!m) return null;
  let d = 0;
  let mo = 0;
  let y = 0;
  p.order.forEach((part, i) => {
    const v = m[i + 1]!;
    if (part === 'd') d = Number(v);
    else if (part === 'm') mo = Number(v);
    else if (part === 'mon') mo = MON.indexOf(v.toLowerCase()) + 1;
    else y = v.length === 2 ? 2000 + Number(v) : Number(v);
  });
  const iso = `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isLocalDate(iso) ? iso : null;
}

const cell = (cells: readonly string[], i: number | null) => (i === null ? '' : (cells[i] ?? '').trim());

function money(text: string): Paise | null | 'bad' {
  if (text === '' || text === '-') return null;
  const r = parsePaise(text, { allowNegative: true });
  return r.ok ? r.value : 'bad';
}

/** Splits "1,250.00 Dr" into the number and its Dr/Cr marker. */
function drCrSuffix(text: string): { body: string; dir: 'debit' | 'credit' | null } {
  const m = /^(.*?)\s*\b(dr|cr)\.?$/i.exec(text);
  if (!m) return { body: text, dir: null };
  return { body: m[1]!, dir: m[2]!.toLowerCase() === 'dr' ? 'debit' : 'credit' };
}

function amountOf(cells: readonly string[], a: AmountMapping): { amount: Paise; direction: 'debit' | 'credit' } | string {
  if (a.kind === 'split') {
    const dr = money(cell(cells, a.debit));
    const cr = money(cell(cells, a.credit));
    if (dr === 'bad' || cr === 'bad') return 'The amount is not a number.';
    const hasDr = dr !== null && dr !== 0;
    const hasCr = cr !== null && cr !== 0;
    if (hasDr === hasCr) return hasDr ? 'Both withdrawal and deposit are filled.' : 'No amount in this row.';
    return hasDr ? { amount: Math.abs(dr!) as Paise, direction: 'debit' } : { amount: Math.abs(cr!) as Paise, direction: 'credit' };
  }
  const raw = cell(cells, a.column);
  const { body, dir: suffixDir } = drCrSuffix(raw);
  const v = money(body);
  if (v === 'bad') return 'The amount is not a number.';
  if (v === null || v === 0) return 'No amount in this row.';
  let direction: 'debit' | 'credit';
  if (a.kind === 'dr_cr') {
    const t = cell(cells, a.typeColumn).toLowerCase();
    if (/^(dr|debit|d|withdrawal)\b/.test(t)) direction = 'debit';
    else if (/^(cr|credit|c|deposit)\b/.test(t)) direction = 'credit';
    else return 'The Dr/Cr column is not Dr or Cr.';
  } else if (suffixDir) direction = suffixDir;
  else direction = (v < 0) !== a.invert ? 'debit' : 'credit';
  return { amount: Math.abs(v) as Paise, direction };
}

export function parseRow(cells: readonly string[], rowNumber: number, mapping: ColumnMapping, format: DateFormat): ParsedRow | RowError {
  const raw = JSON.stringify(cells);
  if (cells.every((c) => c.trim() === '')) return { rowNumber, raw, error: 'Empty row.' };
  const localDate = parseStatementDate(cell(cells, mapping.date), format);
  if (!localDate) return { rowNumber, raw, error: `The date does not match ${format}.` };
  const amt = amountOf(cells, mapping.amount);
  if (typeof amt === 'string') return { rowNumber, raw, error: amt };
  let balance: Paise | null = null;
  if (mapping.balance !== null) {
    const { body, dir } = drCrSuffix(cell(cells, mapping.balance));
    const b = money(body);
    if (b === 'bad') return { rowNumber, raw, error: 'The balance is not a number.' };
    balance = b === null ? null : ((dir === 'debit' ? -Math.abs(b) : b) as Paise);
  }
  const ref = normalizeReference(cell(cells, mapping.reference));
  const description = cell(cells, mapping.description).replace(/\s+/g, ' ').slice(0, 120) || ref || 'Statement entry';
  return { rowNumber, raw, localDate, ...amt, description, reference: ref ? ref.slice(0, 64) : null, balance };
}

export const isRowError = (r: ParsedRow | RowError): r is RowError => 'error' in r;

/**
 * Stable identity of a statement row for idempotent re-import (UNIQUE(source, dedupe_key)).
 * `occurrence` separates identical rows inside one file (two ₹20 teas on the same day).
 */
export function dedupeMaterial(accountId: string, r: ParsedRow, occurrence: number): string {
  return JSON.stringify([accountId, r.localDate, r.direction, r.amount, r.reference, normalizeMerchant(r.description), r.balance, occurrence]);
}
