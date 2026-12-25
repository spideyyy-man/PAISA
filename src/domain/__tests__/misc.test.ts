import { encodeRecoveryCode, isWellFormedRecoveryCode, lockoutMs, maskPhone, normalizePhone, normalizeRecoveryCode, passwordProblem, type PhoneE164 } from '../auth/credentials';
import { addMonths, comparableRange, endOfMonth, fromLocalDateTime, isLocalDate, monthsBetween, toLocalDate, type LocalDate } from '../dates/localDate';
import { decideMatch, scoreMatch, type CandidateTx } from '../matching/matchScore';
import type { Paise } from '../money/paise';

const d = (s: string) => s as LocalDate;

describe('local dates', () => {
  it('keeps 23:30 IST on the Indian calendar day', () => {
    const ms = Date.parse('2026-11-30T18:00:00Z'); // 23:30 IST
    expect(toLocalDate(ms, 330)).toBe('2026-11-30');
    expect(toLocalDate(ms, 0)).toBe('2026-11-30');
    expect(toLocalDate(Date.parse('2026-11-30T19:00:00Z'), 330)).toBe('2026-12-01');
    expect(fromLocalDateTime(d('2026-12-01'), '00:30', 330)).toBe(Date.parse('2026-11-30T19:00:00Z'));
  });

  it('handles month ends and leap years', () => {
    expect(endOfMonth(d('2028-02-10'))).toBe('2028-02-29');
    expect(endOfMonth(d('2026-02-10'))).toBe('2026-02-28');
    expect(addMonths(d('2026-01-31'), 1)).toBe('2026-02-01');
    expect(monthsBetween({ start: d('2026-10-15'), end: d('2026-12-31') })).toEqual(['2026-10-01', '2026-11-01', '2026-12-01']);
    expect(isLocalDate('2026-02-30')).toBe(false);
  });
});

describe('credentials', () => {
  it('normalises Indian numbers', () => {
    expect(normalizePhone('98765 43210')).toEqual({ ok: true, value: '+919876543210' });
    expect(normalizePhone('+91 98765-43210')).toEqual({ ok: true, value: '+919876543210' });
    expect(normalizePhone('09876543210')).toEqual({ ok: true, value: '+919876543210' });
    expect(normalizePhone('12345').ok).toBe(false);
    expect(normalizePhone('5876543210').ok).toBe(false);
    expect(maskPhone('+919876543210' as PhoneE164)).toBe('+91 ••••• •210');
  });

  it('applies the password policy', () => {
    expect(passwordProblem('short')).toMatch(/at least 8/);
    expect(passwordProblem('12345678901')).toMatch(/only digits/);
    expect(passwordProblem('Password123')).toMatch(/too common/);
    expect(passwordProblem('x9876543210', '+919876543210')).toMatch(/phone/);
    expect(passwordProblem('green-mango-42')).toBeNull();
  });

  it('recovery codes are 26 Crockford characters and tolerate O/I/L typos', () => {
    const code = encodeRecoveryCode(new Uint8Array(16).fill(0xff));
    expect(code).toHaveLength(26);
    expect(isWellFormedRecoveryCode(code)).toBe(true);
    expect(normalizeRecoveryCode('0o1i-L')).toBe('00111');
  });

  it('locks out progressively', () => {
    expect(lockoutMs(4)).toBe(0);
    expect(lockoutMs(5)).toBe(30_000);
    expect(lockoutMs(8)).toBe(900_000);
    expect(lockoutMs(20)).toBe(3_600_000);
  });
});

it('compares only the days that have passed in both periods', () => {
  const range = (start: string, end: string) => ({ start: d(start), end: d(end) });
  const [nov, dec] = [range('2026-11-01', '2026-11-30'), range('2026-12-01', '2026-12-31')];
  expect(comparableRange(dec, nov, d('2026-12-05'))).toEqual(range('2026-11-01', '2026-11-05'));
  expect(comparableRange(dec, nov, d('2026-12-31'))).toEqual(nov);
  expect(comparableRange(nov, range('2026-10-01', '2026-10-31'), d('2026-12-05'))).toEqual(range('2026-10-01', '2026-10-31'));
  // 30 March has no matching day in February.
  expect(comparableRange(range('2026-03-01', '2026-03-31'), range('2026-02-01', '2026-02-28'), d('2026-03-30'))).toEqual(range('2026-02-01', '2026-02-28'));
});

describe('matching', () => {
  type Cand = CandidateTx & { hasEvidenceFromSameSource: boolean };
  const tx = (over: Partial<Cand> = {}): Cand => ({
    id: 't1', type: 'expense', amount: 45000 as Paise, localDate: d('2026-11-15'), reference: 'UTR123456', accountIds: ['A'], description: 'Swiggy order', hasEvidenceFromSameSource: false, ...over,
  });
  const probe = { amount: 45000 as Paise, direction: 'debit' as const, localDate: d('2026-11-15'), reference: 'UTR123456', accountId: 'A', merchant: 'SWIGGY ORDER BLR' };

  it('never matches a different amount', () => {
    expect(scoreMatch({ ...probe, amount: 45001 as Paise }, tx())).toBeNull();
  });

  it('auto-links only an exact, unique, unlinked match', () => {
    expect(decideMatch(probe, [tx()])).toEqual({ kind: 'auto_link', transactionId: 't1' });
    expect(decideMatch(probe, [tx(), tx({ id: 't2' })]).kind).toBe('review');
    expect(decideMatch(probe, [tx({ hasEvidenceFromSameSource: true })]).kind).toBe('review');
  });

  it('sends a close but unproven match to review and weak ones to unmatched', () => {
    expect(decideMatch({ ...probe, reference: null }, [tx()]).kind).toBe('review');
    expect(decideMatch({ ...probe, reference: null, accountId: null, localDate: d('2026-11-30'), merchant: null }, [tx()]).kind).toBe('unmatched');
  });
});
