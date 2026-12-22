import { transactionsToCsv } from '../../domain/export/transactionsCsv';
import type { TxCursor } from '../ports/repositories';
import type { TransactionListItem, transactionUseCases } from './transactions';

/** Every non-deleted transaction, newest first, as CSV text. */
export async function exportTransactionsCsv(transactions: Pick<ReturnType<typeof transactionUseCases>, 'search'>): Promise<{ csv: string; count: number }> {
  const items: TransactionListItem[] = [];
  let cursor: TxCursor | null = null;
  do {
    const page: { items: TransactionListItem[]; nextCursor: TxCursor | null } = await transactions.search({}, cursor, 500);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return { csv: transactionsToCsv(items), count: items.length };
}
