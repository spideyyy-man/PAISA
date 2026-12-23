import { addDays, addMonths, daysBetween, monthRange, monthsBetween, startOfMonth, toLocalDate, type LocalDate, type LocalDateRange } from '../../domain/dates/localDate';
import { categoryIncome, categorySpend, computePeriodMetrics, type PeriodMetrics } from '../../domain/metrics/periodMetrics';
import type { Paise } from '../../domain/money/paise';
import { merchantKeyOf } from '../../domain/transactions/merchantMemory';
import { ok, type Result } from '../../shared/result';
import type { AppError } from '../../domain/errors';
import type { CollectionHealth, ReviewCounts } from '../ports/repositories';
import { accountUseCases, type AccountWithBalance } from './accounts';
import type { VaultContext } from './context';
import { transactionUseCases, type TransactionListItem } from './transactions';

export type CategorySlice = { categoryId: string; name: string; icon: string; amount: Paise };

export type DashboardSummary = {
  month: LocalDateRange;
  hasAccounts: boolean;
  netPosition: Paise;
  assets: Paise;
  liabilities: Paise;
  pendingTotal: Paise;
  metrics: PeriodMetrics;
  accounts: AccountWithBalance[];
  topCategories: CategorySlice[];
  otherCategories: Paise;
  recent: TransactionListItem[];
  review: ReviewCounts;
  collection: CollectionHealth[];
};

export type MonthPoint = { month: LocalDate; income: Paise; expenses: Paise; net: Paise };

export type AnalyticsResult = {
  range: LocalDateRange;
  metrics: PeriodMetrics;
  months: MonthPoint[];
  spending: CategorySlice[];
  income: CategorySlice[];
  /** The same number of days immediately before `range`, for "vs previous period". */
  previous: PeriodMetrics;
  accounts: { accountId: string; name: string; inflow: Paise; outflow: Paise; count: number }[];
  /** Day by day, only for a range of a week or less. */
  days: { date: LocalDate; income: Paise; expenses: Paise }[];
  /** Who the most money went to, biggest first. */
  payees: { name: string; amount: Paise; count: number }[];
};

export type ReportDay = { date: LocalDate; amount: Paise; records: TransactionListItem[] };

export type CategoryReport = {
  total: Paise;
  /** Newest first. A day with only pending or failed records has amount 0. */
  days: ReportDay[];
  /** Among days with an amount above zero; `lowest` needs at least two of them. */
  highest: LocalDate | null;
  lowest: LocalDate | null;
  truncated: boolean;
};

// shortcut: one unpaged list per period, page it if a month ever holds more records than this
const REPORT_LIMIT = 1000;

/** The equally long period that ends the day before `range` starts. Whole months map to whole months. */
export function previousRange(range: LocalDateRange): LocalDateRange {
  if (range.start === startOfMonth(range.start) && range.end === monthRange(range.end).end) {
    const n = monthsBetween(range).length;
    return { start: addMonths(range.start, -n), end: addDays(range.start, -1) };
  }
  const days = daysBetween(range.start, range.end);
  const end = addDays(range.start, -1);
  return { start: addDays(end, -days), end };
}

export function summaryUseCases(ctx: VaultContext) {
  const { repos, clock } = ctx;
  const accounts = accountUseCases(ctx);
  const transactions = transactionUseCases(ctx);
  const today = () => toLocalDate(clock.now(), clock.tzOffsetMin());

  async function slices(map: Map<string, Paise>): Promise<CategorySlice[]> {
    const cats = new Map((await repos.categories.list({ includeArchived: true })).map((c) => [c.id, c]));
    return [...map]
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([categoryId, amount]) => ({ categoryId, amount, name: cats.get(categoryId)?.name ?? 'Unknown', icon: cats.get(categoryId)?.icon ?? 'circle-help' }));
  }

  /** PAGE P-17. Every number comes from the domain rules; nothing is estimated. */
  async function dashboard(): Promise<Result<DashboardSummary, AppError>> {
    const month = monthRange(today());
    const [overview, rows, recent, review, collection] = await Promise.all([
      accounts.listWithBalances(),
      repos.transactions.metricRows(month),
      transactions.search({}, null, 5),
      repos.review.counts(),
      repos.collection.list(),
    ]);
    if (!overview.ok) return overview;
    const all = await slices(categorySpend(rows));
    const top = all.slice(0, 5);
    const other = all.slice(5).reduce((s, c) => s + c.amount, 0) as Paise;
    const active = overview.value.accounts;
    return ok({
      month,
      hasAccounts: active.length > 0,
      ...overview.value.totals,
      pendingTotal: active.reduce((s, a) => s + a.pending, 0) as Paise,
      metrics: computePeriodMetrics(rows),
      accounts: active,
      topCategories: top,
      otherCategories: other,
      recent: recent.items,
      review,
      collection,
    });
  }

  async function periodSummary(range: LocalDateRange): Promise<PeriodMetrics> {
    return computePeriodMetrics(await repos.transactions.metricRows(range));
  }

  /** PAGE P-18/P-19. Transfers never appear in income/expense series. */
  async function analytics(range: LocalDateRange): Promise<Result<AnalyticsResult, AppError>> {
    const rows = await repos.transactions.metricRows(range);
    const months = monthsBetween(range).map((m) => {
      const inMonth = rows.filter((r) => startOfMonth(r.localDate) === m);
      const met = computePeriodMetrics(inMonth);
      return { month: m, income: met.income, expenses: met.expenses, net: met.netCashFlow };
    });
    const [accts, flows, previous] = await Promise.all([
      repos.accounts.list({ includeArchived: true }),
      repos.transactions.accountFlows(range),
      repos.transactions.metricRows(previousRange(range)),
    ]);
    const name = new Map(accts.map((a) => [a.id, a.name]));
    const length = daysBetween(range.start, range.end) + 1;
    const days = (length <= 7 ? Array.from({ length }, (_, i) => addDays(range.start, i)) : []).map((date) => {
      const met = computePeriodMetrics(rows.filter((r) => r.localDate === date));
      return { date, income: met.income, expenses: met.expenses };
    });
    const paid = new Map<string, { name: string; amount: number; count: number }>();
    for (const r of rows) {
      if ((r.type !== 'expense' && r.type !== 'refund') || r.status !== 'completed') continue;
      const key = merchantKeyOf(r.description);
      if (!key || key === 'outgoing payment') continue;
      const p = paid.get(key) ?? { name: r.description.trim(), amount: 0, count: 0 };
      const bought = r.type === 'expense';
      paid.set(key, { name: p.name, amount: p.amount + (bought ? r.amount : -r.amount), count: p.count + (bought ? 1 : 0) });
    }
    return ok({
      days,
      payees: [...paid.values()].filter((p) => p.amount > 0).sort((a, b) => b.amount - a.amount).slice(0, 8) as AnalyticsResult['payees'],
      range,
      metrics: computePeriodMetrics(rows),
      previous: computePeriodMetrics(previous),
      months,
      spending: await slices(categorySpend(rows)),
      income: await slices(categoryIncome(rows)),
      accounts: flows
        .filter((f) => f.inflow || f.outflow)
        .map((f) => ({ ...f, name: name.get(f.accountId) ?? 'Account' }))
        .sort((a, b) => b.inflow + b.outflow - (a.inflow + a.outflow)),
    });
  }

  /** Day-by-day totals and records for all spending (`categoryId` null), or one expense or income category. */
  async function categoryReport(range: LocalDateRange, categoryId: string | null, accountId: string | null = null): Promise<CategoryReport> {
    const income = categoryId ? (await repos.categories.findById(categoryId))?.kind === 'income' : false;
    const [rows, found] = await Promise.all([
      repos.transactions.metricRows(range, accountId),
      transactions.search({ range, types: income ? ['income'] : ['expense', 'refund'], categoryIds: categoryId ? [categoryId] : undefined, accountIds: accountId ? [accountId] : undefined }, null, REPORT_LIMIT),
    ]);
    // Amounts come from the metric rows, so they stay right even if the record list is cut off.
    const sum = (subset: typeof rows) => {
      const byCategory = (income ? categoryIncome : categorySpend)(subset);
      return (categoryId ? (byCategory.get(categoryId) ?? 0) : [...byCategory.values()].reduce((s, v) => s + v, 0)) as Paise;
    };
    const days = [...new Set(found.items.map((t) => t.localDate))]
      .sort()
      .reverse()
      .map((date) => ({ date, amount: sum(rows.filter((r) => r.localDate === date)), records: found.items.filter((t) => t.localDate === date) }));
    const ranked = days.filter((d) => d.amount > 0).sort((a, b) => b.amount - a.amount);
    return {
      total: sum(rows),
      days,
      highest: ranked[0]?.date ?? null,
      lowest: ranked.length > 1 ? ranked[ranked.length - 1]!.date : null,
      truncated: found.nextCursor !== null,
    };
  }

  /** "This month", "Last 3 months"… resolved against today in the user's timezone. */
  function presetRange(preset: 'month' | 'last_month' | '3m' | '6m' | '12m', anchor: LocalDate = today()): LocalDateRange {
    if (preset === 'month') return monthRange(anchor);
    if (preset === 'last_month') return monthRange(addMonths(anchor, -1));
    const n = preset === '3m' ? 3 : preset === '6m' ? 6 : 12;
    return { start: addMonths(anchor, -(n - 1)), end: monthRange(anchor).end };
  }

  return { dashboard, periodSummary, analytics, categoryReport, presetRange, today };
}
