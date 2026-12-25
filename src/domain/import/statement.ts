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
  /** The file's headings when this was saved; it is reused only for a file with the same ones. */
  columns?: string[];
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

const isDate = (text: string) => DATE_FORMATS.some((f) => parseStatementDate(text, f) !== null);

/** The one format that reads every date in the column (other cells are ignored), or null when none does. */
export function detectDateFormat(cells: readonly string[]): { format: DateFormat; ambiguous: boolean } | null {
  const dates = cells.filter(isDate);
  const fits = dates.length ? DATE_FORMATS.filter((f) => dates.every((t) => parseStatementDate(t, f) !== null)) : [];
  // DD/MM comes before MM/DD in the list, so it wins when both fit.
  return fits.length ? { format: fits[0]!, ambiguous: fits.includes('DD/MM/YYYY') && fits.includes('MM/DD/YYYY') } : null;
}

/** Banks print name, address and period lines above the table: the row holding its headings, or 0 when none looks like one. */
export function headerIndex(rows: readonly (readonly string[])[]): number {
  const i = rows
    .slice(0, 40)
    .findIndex((r) => !r.some(isDate) && r.some((c, d) => /date/i.test(c) && r.some((x, j) => j !== d && /narrat|desc|partic|remark|detail|debit|withdraw|amount/i.test(x))));
  return Math.max(0, i);
}

/** Starting column for every question the mapping step asks; `kind` says which amount columns are used. */
export type ColumnGuess = {
  date: number; description: number; kind: AmountMapping['kind']; amount: number; debit: number; credit: number; type: number;
  reference: number | null; balance: number | null;
};

/** `sample` is the first data rows: a Dr/Cr column is told by its values, since "Transaction Type" often holds UPI or NEFT. */
export function guessColumns(cols: readonly string[], sample: readonly (readonly string[])[]): ColumnGuess {
  const find = (re: RegExp, not = /$^/) => cols.findIndex((c) => re.test(c) && !not.test(c));
  const or = (i: number, fallback: number) => (i >= 0 ? i : Math.max(0, Math.min(fallback, cols.length - 1)));
  const optional = (i: number) => (i >= 0 ? i : null);
  const debit = find(/withdraw|debit|\bdr\b/i, /bal/i);
  const credit = find(/deposit|credit|\bcr\b/i, /bal/i);
  const type = cols.findIndex((_, i) => {
    const values = sample.map((r) => (r[i] ?? '').trim()).filter(Boolean);
    return values.length > 0 && values.every((v) => /^(dr|cr|d|c|debit|credit|withdrawal|deposit)\.?$/i.test(v));
  });
  return {
    date: or(find(/date/i), 0),
    description: or(find(/narrat|desc|partic|remark|detail/i), 1),
    kind: debit >= 0 && credit >= 0 && debit !== credit ? 'split' : type >= 0 ? 'dr_cr' : 'signed',
    amount: or(find(/amount|amt|value/i, /dat|bal/i), 2),
    debit: or(debit, 2),
    credit: or(credit, 3),
    type: or(type, 3),
    reference: optional(find(/\bref|utr|chq|cheque|(txn|transaction)\s*(id|no|num)/i, /date/i)),
    balance: optional(find(/bal/i)),
  };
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
