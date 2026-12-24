import type { VaultContext } from '../application/use-cases/context';
import { UnavailableBankConnectivityProvider, type BankConnectivityProvider } from '../application/ports/connectivity';
import { accountUseCases } from '../application/use-cases/accounts';
import { budgetUseCases } from '../application/use-cases/budgets';
import { catalogUseCases } from '../application/use-cases/catalog';
import { connectivityUseCases } from '../application/use-cases/connectivity';
import { importUseCases } from '../application/use-cases/imports';
import { ingestionUseCases } from '../application/use-cases/ingestion';
import { reconciliationUseCases } from '../application/use-cases/reconciliation';
import { reviewUseCases } from '../application/use-cases/review';
import { pendingUseCases } from '../application/use-cases/pending';
import { notificationUseCases } from '../application/use-cases/notifications';
import { reminderUseCases } from '../application/use-cases/reminders';
import { summaryUseCases } from '../application/use-cases/summaries';
import { transactionUseCases } from '../application/use-cases/transactions';
import type { Clock, Ids, TrackerPort } from '../application/ports/platform';
import { vaultRepositories, vaultUnitOfWork } from '../data/repositories/vaultRepositories';
import type { SqlExecutor } from '../data/db/executor';
import { createEventBus } from '../shared/events';

/** The use cases of one unlocked vault. Discarded on sign-out or user switch. */
export function createVaultServices(ctx: VaultContext, connectivityProvider: BankConnectivityProvider = new UnavailableBankConnectivityProvider()) {
  return {
    accounts: accountUseCases(ctx),
    budgets: budgetUseCases(ctx),
    transactions: transactionUseCases(ctx),
    summaries: summaryUseCases(ctx),
    catalog: catalogUseCases(ctx),
    notifications: notificationUseCases(ctx),
    reminders: reminderUseCases(ctx),
    imports: importUseCases(ctx),
    ingestion: ingestionUseCases(ctx),
    connectivity: connectivityUseCases({ ...ctx, connectivityProvider }),
    review: reviewUseCases(ctx),
    pending: pendingUseCases(ctx),
    reconciliation: reconciliationUseCases(ctx),
    events: ctx.events,
  };
}

export type VaultServices = ReturnType<typeof createVaultServices>;

export type VaultServiceOptions = {
  userId?: string;
  isMultiUserDevice?: () => Promise<boolean> | boolean;
  connectivityProvider?: BankConnectivityProvider;
  tracker?: TrackerPort;
  resolveAccountLabel?: (accountId: string | null) => Promise<string | null>;
};

function isBankConnectivityProvider(
  v: VaultServiceOptions | BankConnectivityProvider | undefined,
): v is BankConnectivityProvider {
  return Boolean(v && 'startConsent' in v);
}

export function servicesForVault(
  db: SqlExecutor,
  clock: Clock,
  ids: Ids,
  optionsOrProvider?: VaultServiceOptions | BankConnectivityProvider,
): VaultServices {
  const opts: VaultServiceOptions = isBankConnectivityProvider(optionsOrProvider)
    ? { connectivityProvider: optionsOrProvider }
    : (optionsOrProvider ?? {});
  let accountCache: Map<string, string> | null = null;
  const resolveAccountLabel = opts.resolveAccountLabel ?? (async (id) => {
    if (!id) return null;
    if (!accountCache) {
      const acc = await vaultRepositories(db).accounts.list({ includeArchived: true });
      accountCache = new Map(acc.map((a) => [a.id, a.name] as const));
    }
    return accountCache.get(id) ?? null;
  });
  return createVaultServices(
    {
      repos: vaultRepositories(db),
      uow: vaultUnitOfWork(db),
      clock,
      ids,
      events: createEventBus(),
      userId: opts.userId,
      isMultiUserDevice: opts.isMultiUserDevice,
      tracker: opts.tracker,
      resolveAccountLabel,
    },
    opts.connectivityProvider,
  );
}
