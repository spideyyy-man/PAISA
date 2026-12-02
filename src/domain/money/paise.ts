import { DomainInvariantError } from '../errors';
import { err, ok, type Result } from '../../shared/result';

/** Integer paise. ₹125.50 = 12550. Never a float. */
export type Paise = number & { readonly __brand: 'Paise' };

/** Maximum single monetary magnitude supported (₹9,999,999,999,999.99 = 999,999,999,999,999 paise < Number.MAX_SAFE_INTEGER). */
export const MAX_PAISE = 999_999_999_999_999 as Paise;

export function assertPaise(value: number): Paise {
  if (!Number.isSafeInteger(value)) throw new DomainInvariantError('money.safe_integer', 'Amount is out of the supported range.');
  return value as Paise;
}

export const ZERO = 0 as Paise;

export function addPaise(a: Paise, b: Paise): Paise {
  return assertPaise(a + b);
}

export function subtractPaise(a: Paise, b: Paise): Paise {
  return assertPaise(a - b);
}

export function negatePaise(a: Paise): Paise {
  return assertPaise(a === 0 ? 0 : -a);
}

export function sumPaise(values: readonly Paise[]): Paise {
  let total = 0;
  for (const v of values) total = assertPaise(total + v);
  return total as Paise;
}

/** Share of `part` in `whole` as integer basis points (0–10000), for charts only. */
export function basisPoints(part: Paise, whole: Paise): number {
  if (whole <= 0 || part <= 0) return 0;
  return Math.min(10000, Math.round((part * 10000) / whole));
}

export type ParseMoneyError = 'empty' | 'invalid' | 'too_many_decimals' | 'overflow' | 'negative';

/**
 * Parses user/CSV text into paise without floating-point arithmetic.
 * Accepts: "125", "125.5", "1,25,000.50", "₹ 1,250", "Rs.99", "INR 10", "-40", "(40.00)".
 * Negative values are rejected unless `allowNegative`.
 */
export function parsePaise(input: string, opts: { allowNegative?: boolean } = {}): Result<Paise, ParseMoneyError> {
  let s = input.trim();
  if (s === '') return err('empty');

  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    s = s.slice(1).trim();
  }
  s = s.replace(/^(₹|rs\.?|inr)\s*/i, '');
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  }

  // Commas are only allowed between digits.
  if (/(^,)|(,$)|(,,)|(,\.)|(\.,)/.test(s)) return err('invalid');
  s = s.replace(/,/g, '');

  if (/^\d+\.\d{3,}$/.test(s)) return err('too_many_decimals');
  const m = /^(\d+)(?:\.(\d{0,2}))?$/.exec(s) ?? /^()\.(\d{1,2})$/.exec(s);
  if (!m) return err('invalid');

  const rupeeDigits = (m[1] ?? '').replace(/^0+(?=\d)/, '') || '0';
  const paiseDigits = (m[2] ?? '').padEnd(2, '0');
  if (rupeeDigits.length > 13) return err('overflow'); // ≤ ₹9,999,999,999,999 keeps paise inside the safe range
  const value = Number(rupeeDigits) * 100 + Number(paiseDigits);
  if (!Number.isSafeInteger(value)) return err('overflow');
  if (negative && value !== 0 && !opts.allowNegative) return err('negative');
  return ok((negative && value !== 0 ? -value : value) as Paise);
}

/** Groups an integer string the Indian way: 1234567 → 12,34,567. */
function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
}

export type FormatOptions = {
  /** 'auto' shows "−" for negatives only; 'always' adds "+" for positives; 'none' drops the sign. */
  sign?: 'auto' | 'always' | 'none';
  /** Hide paise when they are zero (₹1,250 instead of ₹1,250.00). */
  compactZeroPaise?: boolean;
  symbol?: boolean;
};

export function formatPaise(value: Paise, opts: FormatOptions = {}): string {
  const { sign = 'auto', compactZeroPaise = false, symbol = true } = opts;
  const abs = Math.abs(value);
  const rupees = Math.trunc(abs / 100);
  const paise = abs % 100;
  const body = `${symbol ? '₹' : ''}${groupIndian(String(rupees))}${compactZeroPaise && paise === 0 ? '' : `.${String(paise).padStart(2, '0')}`}`;
  if (sign === 'none' || value === 0) return body;
  if (value < 0) return `−${body}`;
  return sign === 'always' ? `+${body}` : body;
}

/** Plain text for screen readers: "minus 1,250 rupees 50 paise". */
export function speakPaise(value: Paise): string {
  const abs = Math.abs(value);
  const rupees = Math.trunc(abs / 100);
  const paise = abs % 100;
  const parts = [`${groupIndian(String(rupees))} rupees`];
  if (paise) parts.push(`${paise} paise`);
  return `${value < 0 ? 'minus ' : ''}${parts.join(' ')}`;
}

/** Text for an editable field: 12550 → "125.50", 12500 → "125". */
export function paiseToInput(value: Paise): string {
  const abs = Math.abs(value);
  const paise = abs % 100;
  return `${value < 0 ? '-' : ''}${Math.trunc(abs / 100)}${paise ? `.${String(paise).padStart(2, '0')}` : ''}`;
}
