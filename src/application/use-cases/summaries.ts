import { addDays, addMonths, comparableRange, daysBetween, monthRange, monthsBetween, startOfMonth, toLocalDate, type LocalDate, type LocalDateRange } from '../../domain/dates/localDate';
import { categoryIncome, categorySpend, computePeriodMetrics, type PeriodMetrics } from '../../domain/metrics/periodMetrics';
import { subtractPaise, type Paise } from '../../domain/money/paise';
import { merchantKeyOf } from '../../domain/transactions/merchantMemory';
import { isUnclassified, type TxStatus, type TxType } from '../../domain/transactions/transaction';
import { ok, type Result } from '../../shared/result';
import type { AppError } from '../../domain/errors';
import type { CollectionHealth, ReviewCounts } from '../ports/repositories';
import { accountUseCases, type AccountWithBalance } from './accounts';
import type { VaultContext } from './context';
import type { PendingItem } from './pending';
import { transactionUseCases, type TransactionListItem } from './transactions';

export type CategorySlice = { categoryId: string; name: string; icon: string; amount: Paise };

export type DashboardSummary = {
  today: LocalDate;
  month: LocalDateRange;
  /** True for archived accounts too: their money and history still count. */
  hasAccounts: boolean;
  spentToday: Paise;
  netPosition: Paise;
  assets: Paise;
  liabilities: Paise;
  pendingTotal: Paise;
  metrics: PeriodMetrics;
  /** Spending so far this month minus spending by the same day last month; null without records last month. */
  spendingChange: Paise | null;
  /** Captured money out this month that is not sorted, so FINANCIAL_RULES §4 keeps it out of `metrics`. */
  unsortedOutgoing: Paise;
  /** The part of `unsortedOutgoing` dated today. */
  unsortedToday: Paise;
  accounts: AccountWithBalance[];
  topCategories: CategorySlice[];
  otherCategories: Paise;
  /** Refunds beyond the spending of their category: the slices minus this is `metrics.expenses`. */
  netRefunds: Paise;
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
  /** The period before `range`, cut to as many days as have passed when `range` is not over yet. */
  previousRange: LocalDateRange;
  previous: PeriodMetrics;
  /** Expenses minus those of `previous`; entries dated after today are left out while `range` is running. */
  expenseDelta: Paise;
  /** Categories with more refunds than spending (negative amounts); `spending` plus these is `metrics.expenses`. */
  netRefunds: CategorySlice[];
  /** Captured money not sorted yet, so in neither income nor expenses. Failed and reversed payments are left out. */
  unclassified: { count: number; outgoing: Paise; incoming: Paise };
  accounts: { accountId: string; name: string; inflow: Paise; outflow: Paise; count: number }[];
  /** Day by day, only for a range of 31 days or less. */
  days: { date: LocalDate; income: Paise; expenses: Paise }[];
  /** Who the most money went to, biggest first. `descriptions` holds every recorded spelling of the name. */
  payees: { name: string; amount: Paise; count: number; descriptions: string[] }[];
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

/** Captured money that is not sorted and did move, or still may: confirmed or not, it is in no total. */
const isUnsorted = (r: { type: TxType; status: TxStatus }) => isUnclassified(r.type) && r.status !== 'failed' && r.status !== 'reversed';

/** Money out that waits in Pending and is in no total: unsorted records, plus captured messages without an account. */
export function uncountedSpend(d: Pick<DashboardSummary, 'unsortedOutgoing' | 'month'>, waiting: readonly PendingItem[]): Paise {
  return waiting
    .filter((p) => p.kind === 'evidence' && p.direction === 'debit' && !p.duplicate && p.localDate >= d.month.start && p.localDate <= d.month.end)
    .reduce((s, p) => s + p.amount, d.unsortedOutgoing as number) as Paise;
}

export function summaryUseCases(ctx: VaultContext) {
  const { repos, clock } = ctx;
  const accounts = accountUseCases(ctx);
  const transactions = transactionUseCases(ctx);
  const today = () => toLocalDate(clock.now(), clock.tzOffsetMin());

  /** Biggest first. 'negative' gives the net refunds, which a chart cannot draw. */
  async function slices(map: Map<string, Paise>, sign: 'positive' | 'negative' = 'positive'): Promise<CategorySlice[]> {
    const cats = new Map((await repos.categories.list({ includeArchived: true })).map((c) => [c.id, c]));
    return [...map]
      .filter(([, v]) => (sign === 'positive' ? v > 0 : v < 0))
      .sort((a, b) => b[1] - a[1])
      .map(([categoryId, amount]) => ({ categoryId, amount, name: cats.get(categoryId)?.name ?? 'Unknown', icon: cats.get(categoryId)?.icon ?? 'circle-help' }));
  }

  /** PAGE P-17. Every number comes from the domain rules; nothing is estimated. */
  async function dashboard(): Promise<Result<DashboardSummary, AppError>> {
    const day = today();
    const month = monthRange(day);
    const [overview, rows, before, recent, review, collection] = await Promise.all([
      accounts.listWithBalances(),
      repos.transactions.metricRows(month),
      repos.transactions.metricRows(comparableRange(month, previousRange(month), day)),
      transactions.search({}, null, 5),
      repos.review.counts(),
      repos.collection.list(),
    ]);
    if (!overview.ok) return overview;
    const spend = categorySpend(rows);
    const all = await slices(spend);
    const top = all.slice(0, 5);
    const other = all.slice(5).reduce((s, c) => s + c.amount, 0) as Paise;
    const active = overview.value.accounts;
    const lastMonth = computePeriodMetrics(before);
    const unsorted = rows.filter((r) => isUnsorted(r) && r.type === 'unclassified_outgoing');
    const sum = (list: typeof rows) => list.reduce((s, r) => s + r.amount, 0) as Paise;
    return ok({
      today: day,
      month,
      hasAccounts: active.length > 0 || overview.value.archived.length > 0,
      spentToday: computePeriodMetrics(rows.filter((r) => r.localDate === day)).expenses,
      ...overview.value.totals,
      pendingTotal: active.reduce((s, a) => s + a.pending, 0) as Paise,
      metrics: computePeriodMetrics(rows),
      spendingChange: lastMonth.transactionCount ? subtractPaise(computePeriodMetrics(rows.filter((r) => r.localDate <= day)).expenses, lastMonth.expenses) : null,
      unsortedOutgoing: sum(unsorted),
      unsortedToday: sum(unsorted.filter((r) => r.localDate === day)),
      accounts: active,
      topCategories: top,
      otherCategories: other,
      netRefunds: [...spend.values()].reduce((s, v) => s + Math.max(0, -v), 0) as Paise,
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
    const now = today();
    const before = comparableRange(range, previousRange(range), now);
    const months = monthsBetween(range).map((m) => {
      const inMonth = rows.filter((r) => startOfMonth(r.localDate) === m);
      const met = computePeriodMetrics(inMonth);
      return { month: m, income: met.income, expenses: met.expenses, net: met.netCashFlow };
    });
    const [accts, flows, previous] = await Promise.all([
      repos.accounts.list({ includeArchived: true }),
      repos.transactions.accountFlows(range),
      repos.transactions.metricRows(before),
    ]);
    const name = new Map(accts.map((a) => [a.id, a.name]));
    const length = daysBetween(range.start, range.end) + 1;
    const days = (length <= 31 ? Array.from({ length }, (_, i) => addDays(range.start, i)) : []).map((date) => {
      const met = computePeriodMetrics(rows.filter((r) => r.localDate === date));
      return { date, income: met.income, expenses: met.expenses };
    });
    const spend = categorySpend(rows);
    const beforeMetrics = computePeriodMetrics(previous);
    const unsorted = rows.filter(isUnsorted);
    const unsortedSum = (type: 'unclassified_outgoing' | 'unclassified_incoming') => unsorted.filter((r) => r.type === type).reduce((s, r) => s + r.amount, 0) as Paise;
    const paid = new Map<string, { name: string; amount: number; count: number; descriptions: string[] }>();
    for (const r of rows) {
      if ((r.type !== 'expense' && r.type !== 'refund') || r.status !== 'completed') continue;
      const key = merchantKeyOf(r.description);
      if (!key || key === 'outgoing payment') continue;
      const p = paid.get(key) ?? { name: r.description.trim(), amount: 0, count: 0, descriptions: [] };
      const bought = r.type === 'expense';
      paid.set(key, {
        name: p.name, amount: p.amount + (bought ? r.amount : -r.amount), count: p.count + (bought ? 1 : 0),
        descriptions: p.descriptions.includes(r.description) ? p.descriptions : [...p.descriptions, r.description],
      });
    }
    return ok({
      days,
      payees: [...paid.values()].filter((p) => p.amount > 0).sort((a, b) => b.amount - a.amount).slice(0, 8) as AnalyticsResult['payees'],
      range,
      metrics: computePeriodMetrics(rows),
      previousRange: before,
      previous: beforeMetrics,
      expenseDelta: subtractPaise(computePeriodMetrics(now < range.start ? rows : rows.filter((r) => r.localDate <= now)).expenses, beforeMetrics.expenses),
      netRefunds: await slices(spend, 'negative'),
      unclassified: { count: unsorted.length, outgoing: unsortedSum('unclassified_outgoing'), incoming: unsortedSum('unclassified_incoming') },
      months,
      spending: await slices(spend),
      income: await slices(categoryIncome(rows)),
      accounts: flows
        .filter((f) => f.inflow || f.outflow)
        .map((f) => ({ ...f, name: name.get(f.accountId) ?? 'Account' }))
        .sort((a, b) => b.inflow + b.outflow - (a.inflow + a.outflow)),
    });
  }

  /** Day-by-day totals and records for one category, or for all of `kind` when `categoryId` is null. */
  async function categoryReport(range: LocalDateRange, categoryId: string | null, accountId: string | null = null, kind: 'expense' | 'income' = 'expense'): Promise<CategoryReport> {
    const income = (categoryId ? (await repos.categories.findById(categoryId))?.kind : kind) === 'income';
    const [rows, found] = await Promise.all([
      repos.transactions.metricRows(range, accountId),
      transactions.search({ range, types: income ? ['income'] : ['expense', 'refund'], categoryIds: categoryId ? [categoryId] : undefined, accountIds: accountId ? [accountId] : undefined }, null, REPORT_LIMIT),
    ]);
    // Amounts come from the metric rows, so they stay right even if the record list is cut off.
    const sum = (subset: typeof rows) => {
      const byCategory = (income ? categoryIncome : categorySpend)(subset);
      return (categoryId ? (byCategory.get(categoryId) ?? 0) : [...byCategory.values()].reduce((s, v) => s + v, 0)) as Paise;
    };
    // A day past the cut-off keeps its amount with no records, so the highest and lowest days stay right too.
    const days = [...new Set([...found.items, ...rows].map((t) => t.localDate))]
      .sort()
      .reverse()
      .map((date) => ({ date, amount: sum(rows.filter((r) => r.localDate === date)), records: found.items.filter((t) => t.localDate === date) }))
      .filter((d) => d.records.length || d.amount !== 0);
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
