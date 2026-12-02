import * as fc from 'fast-check';
import { portfolioTotals, type AccountKind } from '../accounts/account';
import { buildLedgerEntries, entriesAreValid, type LedgerInput } from '../ledger/buildLedger';
import { categorySpend, computePeriodMetrics, type MetricRow } from '../metrics/periodMetrics';
import type { Paise } from '../money/paise';
import { allowedTransitions, canTransition, TX_STATUSES } from '../transactions/transaction';

const p = (n: number) => n as Paise;
const acct = (id: string, kind: AccountKind = 'savings', archivedAt: number | null = null) => ({ id, kind, archivedAt, name: id });

describe('buildLedgerEntries', () => {
  it('expense debits, income and refund credit', () => {
    expect(buildLedgerEntries({ type: 'expense', amount: p(450), account: acct('A') })).toEqual({ ok: true, value: [{ accountId: 'A', amount: -450 }] });
    expect(buildLedgerEntries({ type: 'income', amount: p(450), account: acct('A') })).toEqual({ ok: true, value: [{ accountId: 'A', amount: 450 }] });
    expect(buildLedgerEntries({ type: 'refund', amount: p(150), account: acct('C', 'credit_card') })).toEqual({ ok: true, value: [{ accountId: 'C', amount: 150 }] });
  });

  it('transfers are sum-zero and refuse self-transfers', () => {
    const r = buildLedgerEntries({ type: 'transfer', amount: p(1000), from: acct('A'), to: acct('B') });
    expect(r.ok && r.value.reduce((s, e) => s + e.amount, 0)).toBe(0);
    const self = buildLedgerEntries({ type: 'transfer', amount: p(1000), from: acct('A'), to: acct('A') });
    expect(self.ok).toBe(false);
  });

  it('enforces cash withdrawal and deposit account kinds', () => {
    expect(buildLedgerEntries({ type: 'cash_withdrawal', amount: p(1), from: acct('A'), to: acct('K', 'cash') }).ok).toBe(true);
    expect(buildLedgerEntries({ type: 'cash_withdrawal', amount: p(1), from: acct('A'), to: acct('B') }).ok).toBe(false);
    expect(buildLedgerEntries({ type: 'cash_withdrawal', amount: p(1), from: acct('C', 'credit_card'), to: acct('K', 'cash') }).ok).toBe(true);
    expect(buildLedgerEntries({ type: 'cash_deposit', amount: p(1), from: acct('K', 'cash'), to: acct('A') }).ok).toBe(true);
    expect(buildLedgerEntries({ type: 'cash_deposit', amount: p(1), from: acct('K', 'cash'), to: acct('W', 'wallet') }).ok).toBe(false);
  });

  it('rejects archived accounts, zero and negative amounts', () => {
    expect(buildLedgerEntries({ type: 'expense', amount: p(1), account: acct('A', 'savings', 1) }).ok).toBe(false);
    expect(buildLedgerEntries({ type: 'expense', amount: p(0), account: acct('A') }).ok).toBe(false);
    expect(buildLedgerEntries({ type: 'adjustment', signedAmount: p(0), account: acct('A') }).ok).toBe(false);
  });

  it('every built transaction has a valid shape (property)', () => {
    const kinds: AccountKind[] = ['savings', 'current', 'wallet', 'cash', 'credit_card'];
    fc.assert(
      fc.property(
        fc.constantFrom('expense', 'income', 'refund', 'transfer', 'cash_withdrawal', 'cash_deposit', 'adjustment' as const),
        fc.integer({ min: 1, max: 10 ** 12 }),
        fc.constantFrom(...kinds),
        fc.constantFrom(...kinds),
        fc.boolean(),
        (type, amount, k1, k2, negative) => {
          const input: LedgerInput =
            type === 'adjustment'
              ? { type, signedAmount: p(negative ? -amount : amount), account: acct('A', k1) }
              : type === 'expense' || type === 'income' || type === 'refund'
                ? { type, amount: p(amount), account: acct('A', k1) }
                : { type, amount: p(amount), from: acct('A', k1), to: acct('B', k2) };
          const r = buildLedgerEntries(input);
          if (r.ok) expect(entriesAreValid(type, p(amount), r.value)).toBe(true);
        },
      ),
    );
  });
});

describe('status transitions', () => {
  it('allows only the documented moves', () => {
    expect(canTransition('pending', 'completed')).toBe(true);
    expect(canTransition('completed', 'reversed')).toBe(true);
    expect(canTransition('completed', 'pending')).toBe(false);
    expect(canTransition('failed', 'completed')).toBe(false);
    expect(allowedTransitions('reversed')).toEqual([]);
    for (const s of TX_STATUSES) expect(canTransition(s, s)).toBe(false);
  });
});

describe('period metrics', () => {
  const row = (r: Partial<MetricRow>): MetricRow => ({ type: 'expense', status: 'completed', amount: p(0), deleted: false, categoryId: 'food', refundOfCategoryId: null, ...r });

  it('excludes transfers, adjustments, non-completed and deleted rows; refunds reduce expenses', () => {
    const m = computePeriodMetrics([
      row({ amount: p(45000) }),
      row({ type: 'refund', amount: p(15000), categoryId: null, refundOfCategoryId: 'food' }),
      row({ type: 'income', amount: p(100000), categoryId: 'salary' }),
      row({ type: 'transfer', amount: p(500000), categoryId: null }),
      row({ type: 'cash_withdrawal', amount: p(200000), categoryId: null }),
      row({ type: 'adjustment', amount: p(999), categoryId: null }),
      row({ amount: p(99900), status: 'pending' }),
      row({ amount: p(7000), status: 'failed' }),
      row({ amount: p(8000), deleted: true }),
    ]);
    expect(m).toEqual({ income: 100000, grossExpenses: 45000, refunds: 15000, expenses: 30000, netCashFlow: 70000, transactionCount: 6 });
  });

  it('category spend nets refunds against the original category', () => {
    const s = categorySpend([row({ amount: p(45000) }), row({ type: 'refund', amount: p(15000), categoryId: null, refundOfCategoryId: 'food' })]);
    expect(s.get('food')).toBe(30000);
  });
});

describe('portfolio totals', () => {
  it('keeps card outstanding out of assets and counts overpaid cards as credit', () => {
    expect(
      portfolioTotals([
        { kind: 'savings', calculated: p(1100000) },
        { kind: 'cash', calculated: p(250000) },
        { kind: 'credit_card', calculated: p(-30000) },
        { kind: 'credit_card', calculated: p(5000) },
      ]),
    ).toEqual({ assets: 1355000, liabilities: 30000, netPosition: 1325000 });
  });
});
