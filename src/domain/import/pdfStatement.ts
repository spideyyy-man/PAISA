import { DATE_FORMATS, parseStatementDate, type DateFormat } from './statement';

/**
 * Text extracted from a bank/card PDF statement → the five-column table the CSV import already
 * understands (Date, Description, Withdrawal, Deposit, Balance). Deterministic, on-device.
 *
 * Direction is never guessed: it comes from a Dr/Cr marker, or from the running balance moving by
 * exactly the amount. Rows where neither works keep both amount columns empty, so the import
 * preview lists them as errors instead of inventing a direction.
 */
export type PdfStatementTable = {
  header: string[];
  rows: string[][];
  dateFormat: DateFormat;
  /** True when DD/MM and MM/DD both fit every date; DD/MM was chosen and the user can change it. */
  dateFormatAmbiguous: boolean;
  unresolved: number;
};

const DATE_TOKEN = /^(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[ -][A-Za-z]{3}[a-z]*[ -]\d{2,4})(?=\s|$)/;
/** Two decimals only, so reference numbers and cheque numbers are never read as money. */
const MONEY_TAIL = /(?:^|\s)(-?(?:\d{1,3}(?:,\d{2,3})+|\d+)\.\d{2})\s*(cr|dr)?\.?\s*$/i;
const NOISE = /\b(page \d+|statement of account|opening balance|closing balance|total|brought forward|carried forward|generated on|this is a computer)/i;

type Num = { paise: number; marker: 'debit' | 'credit' | null };

function takeTrailingNumbers(line: string): { rest: string; nums: Num[] } {
  const nums: Num[] = [];
  let rest = line;
  for (let i = 0; i < 3; i++) {
    const m = MONEY_TAIL.exec(rest);
    if (!m) break;
    const paise = Math.round(Number(m[1]!.replace(/,/g, '')) * 100);
    const marker = m[2] ? (m[2].toLowerCase() === 'dr' ? 'debit' : 'credit') : null;
    nums.unshift({ paise, marker });
    rest = rest.slice(0, m.index).trimEnd();
  }
  return { rest, nums };
}

const signed = (n: Num) => (n.marker === 'debit' ? -Math.abs(n.paise) : n.paise);
const fmt = (paise: number) => (paise / 100).toFixed(2);

function pickDateFormat(tokens: string[]): { format: DateFormat; ambiguous: boolean } | null {
  const fits = DATE_FORMATS.filter((f) => tokens.every((t) => parseStatementDate(t, f) !== null));
  if (!fits.length) return null;
  const format = fits[0]!;
  const ambiguous = (fits.includes('DD/MM/YYYY') && fits.includes('MM/DD/YYYY')) || false;
  return { format, ambiguous };
}

export function pdfTextToStatementTable(text: string): PdfStatementTable | null {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);

  // Opening balance, when printed, lets the first row's direction be worked out too.
  let prevBalance: number | null = null;
  const opening = lines.find((l) => /opening balance/i.test(l));
  if (opening) {
    const n = takeTrailingNumbers(opening).nums.at(-1);
    if (n) prevBalance = signed(n);
  }

  type Raw = { date: string; desc: string; nums: Num[] };
  const raws: Raw[] = [];
  for (const line of lines) {
    const d = DATE_TOKEN.exec(line);
    if (d) {
      let rest = line.slice(d[0].length).trim();
      const valueDate = DATE_TOKEN.exec(rest); // "Txn date  Value date  Narration ..."
      if (valueDate) rest = rest.slice(valueDate[0].length).trim();
      const { rest: desc, nums } = takeTrailingNumbers(rest);
      if (nums.length) {
        raws.push({ date: d[1]!, desc, nums });
        continue;
      }
    }
    // A wrapped narration line continues the row above it.
    const last = raws.at(-1);
    if (last && !d && line.length < 90 && !NOISE.test(line) && !MONEY_TAIL.test(line)) last.desc = `${last.desc} ${line}`.trim();
  }
  if (!raws.length) return null;
  const df = pickDateFormat(raws.map((r) => r.date));
  if (!df) return null;

  // The running balance only explains a row when read oldest first; some banks print newest first.
  // shortcut: a statement whose rows all share one date is read as oldest first.
  const newestFirst = parseStatementDate(raws[0]!.date, df.format)! > parseStatementDate(raws.at(-1)!.date, df.format)!;

  let unresolved = 0;
  const rows = (newestFirst ? [...raws].reverse() : raws).map((r) => {
    const balance = r.nums.length >= 2 ? r.nums[r.nums.length - 1]! : null;
    const amounts = balance ? r.nums.slice(0, -1) : r.nums;
    // Withdrawal and deposit columns side by side: one is usually 0.00.
    const nonZero = amounts.filter((a) => a.paise !== 0);
    let debit = '';
    let credit = '';
    if (nonZero.length === 1) {
      const a = nonZero[0]!;
      let dir = a.marker;
      if (!dir && balance && prevBalance !== null) {
        const b = signed(balance);
        if (prevBalance - a.paise === b) dir = 'debit';
        else if (prevBalance + a.paise === b) dir = 'credit';
      }
      if (!dir && amounts.length === 2) dir = amounts[0]!.paise !== 0 ? 'debit' : 'credit';
      if (dir === 'debit') debit = fmt(a.paise);
      else if (dir === 'credit') credit = fmt(a.paise);
      else unresolved++;
    } else unresolved++;
    if (balance) prevBalance = signed(balance);
    return [r.date, r.desc.slice(0, 120), debit, credit, balance ? fmt(signed(balance)) : ''];
  });

  if (newestFirst) rows.reverse();

  return { header: ['Date', 'Description', 'Withdrawal', 'Deposit', 'Balance'], rows, dateFormat: df.format, dateFormatAmbiguous: df.ambiguous, unresolved };
}

/** RFC 4180 CSV so the existing importer reads it unchanged. */
export function tableToCsv(t: { header: string[]; rows: string[][] }): string {
  const q = (c: string) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
  return [t.header, ...t.rows].map((r) => r.map(q).join(',')).join('\n');
}
