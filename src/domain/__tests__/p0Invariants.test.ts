import { portfolioTotals } from '../accounts/account';
import { DomainInvariantError } from '../errors';
import { categorySpend, computePeriodMetrics, type MetricRow } from '../metrics/periodMetrics';
import { MAX_PAISE, type Paise } from '../money/paise';
import { resolveObservedStatus } from '../transactions/transaction';

describe('P0 financial & lifecycle domain invariants', () => {
  it('exposes MAX_PAISE within safe integer bounds', () => {
    expect(MAX_PAISE).toBe(999_999_999_999_999);
    expect(Number.isSafeInteger(MAX_PAISE)).toBe(true);
  });

  it('catches intermediate precision-loss overflow inside categorySpend before subtraction masks it', () => {
    const rows: MetricRow[] = [
      { type: 'expense', status: 'completed', amount: 9_007_199_254_740_000 as Paise, deleted: false, categoryId: 'cat-1', refundOfCategoryId: null },
      { type: 'expense', status: 'completed', amount: 2_001 as Paise, deleted: false, categoryId: 'cat-1', refundOfCategoryId: null },
      { type: 'refund', status: 'completed', amount: 2_000 as Paise, deleted: false, categoryId: null, refundOfCategoryId: 'cat-1' },
    ];
    expect(() => categorySpend(rows)).toThrow(DomainInvariantError);
  });

  it('catches intermediate precision-loss overflow inside computePeriodMetrics', () => {
    const rows: MetricRow[] = [
      { type: 'expense', status: 'completed', amount: 9_007_199_254_740_000 as Paise, deleted: false, categoryId: 'cat-1', refundOfCategoryId: null },
      { type: 'expense', status: 'completed', amount: 2_001 as Paise, deleted: false, categoryId: 'cat-1', refundOfCategoryId: null },
    ];
    expect(() => computePeriodMetrics(rows)).toThrow(DomainInvariantError);
  });

  it('throws DomainInvariantError (not raw Error) on portfolioTotals intermediate or final overflow', () => {
    expect(() =>
      portfolioTotals([
        { kind: 'savings', calculated: 9_007_199_254_740_000 as Paise },
        { kind: 'current', calculated: 2_001 as Paise },
        { kind: 'wallet', calculated: -2_000 as Paise },
      ]),
    ).toThrow(DomainInvariantError);
  });

  it('enforces monotonic observation status transitions (delayed pending never downgrades completed)', () => {
    expect(resolveObservedStatus('completed', 'pending')).toEqual({ nextStatus: 'completed', changed: false, ignoredRegression: true });
    expect(resolveObservedStatus('completed', 'unknown')).toEqual({ nextStatus: 'completed', changed: false, ignoredRegression: true });
    expect(resolveObservedStatus('completed', 'completed')).toEqual({ nextStatus: 'completed', changed: false, ignoredRegression: false });
    expect(resolveObservedStatus('pending', 'completed')).toEqual({ nextStatus: 'completed', changed: true, ignoredRegression: false });
    expect(resolveObservedStatus('unknown', 'completed')).toEqual({ nextStatus: 'completed', changed: true, ignoredRegression: false });
    expect(resolveObservedStatus('completed', 'reversed')).toEqual({ nextStatus: 'reversed', changed: true, ignoredRegression: false });
    expect(resolveObservedStatus('reversed', 'completed')).toEqual({ nextStatus: 'reversed', changed: false, ignoredRegression: true });
    expect(resolveObservedStatus('failed', 'pending')).toEqual({ nextStatus: 'failed', changed: false, ignoredRegression: true });
  });
});
