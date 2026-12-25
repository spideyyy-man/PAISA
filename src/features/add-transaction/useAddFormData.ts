import type { Account } from '../../domain/accounts/account';
import type { Category, TransactionWithEntries } from '../../application/ports/repositories';
import type { TransactionDetails } from '../../application/use-cases/transactions';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';

export type AddFormData = {
  accounts: Account[];
  categories: Category[];
  defaultAccountId: string | null;
  editing: TransactionDetails | null;
  original: TransactionWithEntries | null;
};

/** Everything the Add/Edit form needs. Reloads when an account is added from the form. */
export function useAddFormData(editId?: string, refundOfId?: string) {
  const services = useServices();
  return useQuery<AddFormData>(
    async () => {
      const [overview, categories, defaultAccountId, editing, original] = await Promise.all([
        unwrap(services.accounts.listWithBalances()),
        services.catalog.listCategories(undefined, true),
        services.catalog.getSetting<string>('default_account_id'),
        editId ? unwrap(services.transactions.details(editId)) : null,
        refundOfId ? services.transactions.details(refundOfId) : null,
      ]);
      // An edit still shows the archived account or category the payment already has.
      const archived = overview.archived.filter((a) => editing?.entries.some((e) => e.accountId === a.id));
      return {
        accounts: [...overview.accounts, ...archived.map((a) => ({ ...a, name: `${a.name} (archived)` }))],
        categories: categories.filter((c) => !c.archivedAt || c.id === editing?.categoryId).map((c) => (c.archivedAt ? { ...c, name: `${c.name} (archived)` } : c)),
        defaultAccountId,
        editing,
        original: original?.ok ? original.value : null,
      };
    },
    ['accounts'],
    [editId, refundOfId],
  );
}
