import { useEffect, useState } from 'react';
import type { Account } from '../../domain/accounts/account';
import type { Category, TransactionWithEntries } from '../../application/ports/repositories';
import type { TransactionDetails, TransactionListItem } from '../../application/use-cases/transactions';
import { useServices } from '../../app/state/session';

type FormData =
  | { status: 'loading' }
  | {
      status: 'ready';
      accounts: Account[];
      categories: Category[];
      defaultAccountId: string | null;
      editing: TransactionDetails | null;
      original: TransactionWithEntries | null;
      recentExpenses: TransactionListItem[];
    };

/** Everything the Add/Edit form needs, loaded once through use cases. */
export function useAddFormData(editId?: string, refundOfId?: string): FormData {
  const services = useServices();
  const [data, setData] = useState<FormData>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    void (async () => {
      const [overview, categories, defaultAccountId, editing, original, recent] = await Promise.all([
        services.accounts.listWithBalances(),
        services.catalog.listCategories(),
        services.catalog.getSetting<string>('default_account_id'),
        editId ? services.transactions.details(editId) : null,
        refundOfId ? services.transactions.details(refundOfId) : null,
        services.transactions.search({ types: ['expense'], statuses: ['completed'] }, null, 30),
      ]);
      if (!alive) return;
      setData({
        status: 'ready',
        accounts: overview.ok ? overview.value.accounts : [],
        categories,
        defaultAccountId,
        editing: editing?.ok ? editing.value : null,
        original: original?.ok ? original.value : null,
        recentExpenses: recent.items,
      });
    })();
    return () => {
      alive = false;
    };
  }, [services, editId, refundOfId]);
  return data;
}
