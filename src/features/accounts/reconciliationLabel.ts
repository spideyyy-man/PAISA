import { formatLocalDate } from '../../domain/dates/localDate';
import { formatPaise } from '../../domain/money/paise';
import type { ReconciliationSummary } from '../../application/ports/repositories';

/** Account-card badge (P-11): reconciled date, open difference, or never reconciled. */
export function reconciliationLabel(r: ReconciliationSummary | null, format = formatPaise): { label: string; tone: 'ok' | 'warning' | 'none' } {
  if (!r) return { label: 'Never reconciled', tone: 'none' };
  if (r.status === 'difference_open') return { label: `Difference ${format(r.difference)} to review`, tone: 'warning' };
  return { label: `Reconciled ${formatLocalDate(r.statementDate)}`, tone: 'ok' };
}
