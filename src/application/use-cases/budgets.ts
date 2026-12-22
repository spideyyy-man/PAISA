import { monthRange, toLocalDate } from '../../domain/dates/localDate';
import type { AppError } from '../../domain/errors';
import { categorySpend } from '../../domain/metrics/periodMetrics';
import type { Paise } from '../../domain/money/paise';
import { err, ok, type Result } from '../../shared/result';
import type { VaultContext } from './context';

/** Monthly limit per expense category, kept in app_settings so backups carry it. */
export type Budgets = Record<string, Paise>;

export type BudgetStatus = { categoryId: string; name: string; icon: string; limit: Paise; spent: Paise };

const KEY = 'budgets';

export function budgetUseCases({ repos, uow, clock, events }: VaultContext) {
  const limits = async (): Promise<Budgets> => (await repos.settings.get<Budgets>(KEY)) ?? {};

  /** `limit` null removes the budget. */
  async function setLimit(categoryId: string, limit: Paise | null): Promise<Result<void, AppError>> {
    const invalid = (message: string) => err<AppError>({ code: 'validation', message, fieldErrors: { limit: message } });
    if (limit !== null && !(Number.isSafeInteger(limit) && limit > 0)) return invalid('Enter a limit above zero, or leave it empty.');
    const category = await repos.categories.findById(categoryId);
    if (category?.kind !== 'expense') return invalid('Budgets apply to expense categories.');
    await uow.run(async (r) => {
      const all = (await r.settings.get<Budgets>(KEY)) ?? {};
      if (limit === null) delete all[categoryId];
      else all[categoryId] = limit;
      await r.settings.set(KEY, all, clock.now());
    });
    events.emit('settings');
    return ok(undefined);
  }

  /** This calendar month against each limit, most used first. Spend is net of refunds. */
  async function currentMonth(): Promise<BudgetStatus[]> {
    const month = monthRange(toLocalDate(clock.now(), clock.tzOffsetMin()));
    const [all, categories, rows] = await Promise.all([limits(), repos.categories.list({ kind: 'expense' }), repos.transactions.metricRows(month)]);
    const spend = categorySpend(rows);
    return categories
      .filter((c) => !c.archivedAt && all[c.id])
      .map((c) => ({ categoryId: c.id, name: c.name, icon: c.icon, limit: all[c.id]!, spent: spend.get(c.id) ?? (0 as Paise) }))
      .sort((a, b) => b.spent / b.limit - a.spent / a.limit);
  }

  return { limits, setLimit, currentMonth };
}
