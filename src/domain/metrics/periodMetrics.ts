import { ZERO, addPaise, assertPaise, subtractPaise, type Paise } from '../money/paise';
import type { TxStatus, TxType } from '../transactions/transaction';

/** The minimum a period calculation needs to know about a transaction. */
export type MetricRow = {
  type: TxType;
  status: TxStatus;
  amount: Paise;
  deleted: boolean;
  categoryId: string | null;
  /** For refunds linked to an original: the original's category (FINANCIAL_RULES §4). */
  refundOfCategoryId: string | null;
};

export type PeriodMetrics = {
  income: Paise;
  grossExpenses: Paise;
  refunds: Paise;
  /** Gross expenses − refunds. */
  expenses: Paise;
  netCashFlow: Paise;
  /** Completed + pending, all types except adjustments. */
  transactionCount: number;
};

/** FINANCIAL_RULES §4. Transfers, cash moves and adjustments never touch income/expense. */
export function computePeriodMetrics(rows: readonly MetricRow[]): PeriodMetrics {
  let income: Paise = ZERO;
  let gross: Paise = ZERO;
  let refunds: Paise = ZERO;
  let count = 0;
  for (const r of rows) {
    if (r.deleted) continue;
    const amt = assertPaise(r.amount);
    if ((r.status === 'completed' || r.status === 'pending') && r.type !== 'adjustment') count++;
    if (r.status !== 'completed') continue;
    if (r.type === 'income') income = addPaise(income, amt);
    else if (r.type === 'expense') gross = addPaise(gross, amt);
    else if (r.type === 'refund') refunds = addPaise(refunds, amt);
  }
  const expenses = subtractPaise(gross, refunds);
  return {
    income,
    grossExpenses: gross,
    refunds,
    expenses,
    netCashFlow: subtractPaise(income, expenses),
    transactionCount: count,
  };
}

/** Net spend per category (expenses − refunds attributed to the original's category). May be negative. */
export function categorySpend(rows: readonly MetricRow[]): Map<string, Paise> {
  const out = new Map<string, Paise>();
  for (const r of rows) {
    if (r.deleted || r.status !== 'completed') continue;
    const amt = assertPaise(r.amount);
    if (r.type === 'expense' && r.categoryId) out.set(r.categoryId, addPaise(out.get(r.categoryId) ?? ZERO, amt));
    if (r.type === 'refund') {
      const cat = r.refundOfCategoryId ?? r.categoryId;
      if (cat) out.set(cat, subtractPaise(out.get(cat) ?? ZERO, amt));
    }
  }
  return out;
}

/** Income per category. */
export function categoryIncome(rows: readonly MetricRow[]): Map<string, Paise> {
  const out = new Map<string, Paise>();
  for (const r of rows) {
    if (r.deleted || r.status !== 'completed' || r.type !== 'income' || !r.categoryId) continue;
    const amt = assertPaise(r.amount);
    out.set(r.categoryId, addPaise(out.get(r.categoryId) ?? ZERO, amt));
  }
  return out;
}
