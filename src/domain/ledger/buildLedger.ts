import type { Account } from '../accounts/account';
import { invariant, type AppError } from '../errors';
import { assertPaise, negatePaise, type Paise } from '../money/paise';
import type { TxType } from '../transactions/transaction';
import { err, ok, type Result } from '../../shared/result';

export type EntryDraft = { accountId: string; amount: Paise };

type AccountRef = Pick<Account, 'id' | 'kind' | 'archivedAt' | 'name'>;

export type LedgerInput =
  | { type: 'expense' | 'income' | 'refund' | 'unclassified_incoming' | 'unclassified_outgoing'; amount: Paise; account: AccountRef }
  | { type: 'transfer' | 'cash_withdrawal' | 'cash_deposit'; amount: Paise; from: AccountRef; to: AccountRef }
  | { type: 'adjustment'; signedAmount: Paise; account: AccountRef };

function active(a: AccountRef): AppError | null {
  return a.archivedAt === null ? null : invariant('account.archived', `${a.name} is archived. Unarchive it to add transactions.`);
}

/** FINANCIAL_RULES §3.1: the only place ledger entries are shaped. */
export function buildLedgerEntries(input: LedgerInput): Result<EntryDraft[], AppError> {
  switch (input.type) {
    case 'expense':
    case 'unclassified_outgoing':
    case 'income':
    case 'unclassified_incoming':
    case 'refund': {
      if (input.amount <= 0) return err(invariant('amount.positive', 'Amount must be more than zero.'));
      const blocked = active(input.account);
      if (blocked) return err(blocked);
      const amount = input.type === 'expense' || input.type === 'unclassified_outgoing' ? negatePaise(input.amount) : input.amount;
      return ok([{ accountId: input.account.id, amount }]);
    }
    case 'transfer':
    case 'cash_withdrawal':
    case 'cash_deposit': {
      const { from, to, amount, type } = input;
      if (amount <= 0) return err(invariant('amount.positive', 'Amount must be more than zero.'));
      if (from.id === to.id) return err(invariant('transfer.self', 'Choose two different accounts.'));
      const blocked = active(from) ?? active(to);
      if (blocked) return err(blocked);
      if (type === 'cash_withdrawal' && (to.kind !== 'cash' || from.kind === 'cash'))
        return err(invariant('cash_withdrawal.kinds', 'A cash withdrawal moves money from a bank, wallet or card into a cash account.'));
      if (type === 'cash_deposit' && (from.kind !== 'cash' || (to.kind !== 'savings' && to.kind !== 'current')))
        return err(invariant('cash_deposit.kinds', 'A cash deposit moves money from a cash account into a bank account.'));
      return ok([
        { accountId: from.id, amount: negatePaise(amount) },
        { accountId: to.id, amount },
      ]);
    }
    case 'adjustment': {
      if (input.signedAmount === 0) return err(invariant('amount.nonzero', 'The adjustment amount cannot be zero.'));
      const blocked = active(input.account);
      if (blocked) return err(blocked);
      return ok([{ accountId: input.account.id, amount: assertPaise(input.signedAmount) }]);
    }
  }
}

/** Verifies a stored transaction's entries still have the right shape (used in tests and before commit). */
export function entriesAreValid(type: TxType, amount: Paise, entries: readonly EntryDraft[]): boolean {
  const accounts = new Set(entries.map((e) => e.accountId));
  if (accounts.size !== entries.length) return false;
  switch (type) {
    case 'expense':
    case 'unclassified_outgoing':
      return entries.length === 1 && entries[0]!.amount === -amount;
    case 'income':
    case 'unclassified_incoming':
    case 'refund':
      return entries.length === 1 && entries[0]!.amount === amount;
    case 'transfer':
    case 'cash_withdrawal':
    case 'cash_deposit':
      return entries.length === 2 && entries[0]!.amount + entries[1]!.amount === 0 && Math.abs(entries[0]!.amount) === amount;
    case 'adjustment':
      return entries.length === 1 && Math.abs(entries[0]!.amount) === amount;
  }
}
