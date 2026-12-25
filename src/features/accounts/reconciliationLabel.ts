import { formatLocalDate } from '../../domain/dates/localDate';
import { assertPaise, formatPaise } from '../../domain/money/paise';
import type { ReconciliationSummary } from '../../application/ports/repositories';

/** Account-card badge (P-11): reconciled date, records changed since, open or accepted difference, or never reconciled. */
export function reconciliationLabel(r: ReconciliationSummary | null, format = formatPaise): { label: string; tone: 'ok' | 'warning' | 'none' } {
  if (!r) return { label: 'Never reconciled', tone: 'none' };
  if (r.status === 'difference_open') return { label: `Difference ${format(assertPaise(Math.abs(r.difference)))} to review`, tone: 'warning' };
  // The books still differ, so this must not look like a match.
  if (r.status === 'difference_accepted') return { label: `Difference accepted ${formatLocalDate(r.statementDate)}`, tone: 'none' };
  if (r.stale) return { label: `Records changed since ${formatLocalDate(r.statementDate)} check`, tone: 'warning' };
  return { label: `Reconciled ${formatLocalDate(r.statementDate)}`, tone: 'ok' };
}
