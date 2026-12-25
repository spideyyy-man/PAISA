import { z } from 'zod';
import { displayBalance, openingBalanceFromInput, type Account } from '../../domain/accounts/account';
import { toLocalDate, type LocalDate } from '../../domain/dates/localDate';
import { invariant, notFound, type AppError } from '../../domain/errors';
import { buildLedgerEntries } from '../../domain/ledger/buildLedger';
import { assertPaise, subtractPaise, type Paise } from '../../domain/money/paise';
import type { Transaction } from '../../domain/transactions/transaction';
import { err, ok, type Result } from '../../shared/result';
import type { ReconciliationRecord, VaultRepositories } from '../ports/repositories';
import { id, localDate, signedPaise } from '../schemas';
import { parseInput } from '../validate';
import type { VaultContext } from './context';

/** Noon local time on `d`: keeps the posting on that calendar day in the user's timezone. */
export const noonOf = (d: LocalDate, tzOffsetMin: number) => Date.parse(`${d}T12:00:00Z`) - tzOffsetMin * 60_000;

/**
 * Compares a statement balance with the calculated balance on that date and stores the snapshot (FINANCIAL_RULES §6).
 * `statementBalance` is asset-positive (a card owing ₹5,000 is −500000). Shared by manual and import-driven reconciliation.
 */
export async function recordReconciliation(
  r: VaultRepositories,
  ctx: Pick<VaultContext, 'clock' | 'ids'>,
  p: {
    account: Account;
    statementDate: LocalDate;
    statementBalance: Paise;
    balanceType?: 'available' | 'ledger' | 'statement';
    source?: 'manual' | 'csv_import' | 'account_aggregator' | 'sms';
    importBatchId: string | null;
    note: string | null;
  },
): Promise<ReconciliationRecord> {
  const balance = (await r.accounts.balances(p.statementDate)).find((b) => b.accountId === p.account.id);
  const calculated = balance?.calculated ?? p.account.openingBalance;
  const difference = subtractPaise(p.statementBalance, calculated);
  const rec: ReconciliationRecord = {
    id: ctx.ids.uuid(), accountId: p.account.id, statementDate: p.statementDate, statementBalance: p.statementBalance, calculatedBalance: calculated,
    difference, balanceType: p.balanceType ?? 'statement', source: p.source ?? (p.importBatchId ? 'csv_import' : 'manual'),
    status: difference === 0 ? 'matched' : 'difference_open', adjustmentTransactionId: null, importBatchId: p.importBatchId,
    note: p.note, createdAt: ctx.clock.now(), resolvedAt: difference === 0 ? ctx.clock.now() : null,
  };
  await r.reconciliations.insert(rec);
  await r.audit.record({ id: ctx.ids.uuid(), entityType: 'reconciliation', entityId: rec.id, action: 'create', after: rec, at: rec.createdAt });
  return rec;
}

/** Enough for months of daily checks, so an older statement just imported is still found. */
const HISTORY_LIMIT = 200;

/** What the screen shows: card figures as positive outstanding, like everywhere else. */
export type ReconciliationView = ReconciliationRecord & { displayStatement: Paise; displayCalculated: Paise; displayDifference: Paise };

export function reconciliationUseCases(ctx: VaultContext) {
  const { repos, uow, clock, ids, events } = ctx;
  const today = () => toLocalDate(clock.now(), clock.tzOffsetMin());

  const view = (a: Account, rec: ReconciliationRecord): ReconciliationView => ({
    ...rec,
    displayStatement: displayBalance(a.kind, rec.statementBalance),
    displayCalculated: displayBalance(a.kind, rec.calculatedBalance),
    // Positive = the statement shows more money (or less card debt) than Paisa.
    displayDifference: rec.difference,
  });

  const reconcileInput = z.object({
    accountId: id,
    statementDate: localDate,
    /** As printed on the statement: card outstanding entered as a positive number. */
    statementBalance: signedPaise,
    balanceType: z.enum(['available', 'ledger', 'statement']).optional(),
    note: z.string().trim().max(200).nullish(),
  });

  async function reconcile(input: unknown): Promise<Result<ReconciliationView, AppError>> {
    const parsed = parseInput(reconcileInput, input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    const account = await repos.accounts.findById(v.accountId);
    if (!account) return err(notFound('account'));
    const date = v.statementDate as LocalDate;
    if (date < account.openingBalanceDate) return err({ code: 'validation', message: 'Choose a date on or after the opening balance date.', fieldErrors: { statementDate: 'Choose a date on or after the opening balance date.' } });
    if (date > today()) return err({ code: 'validation', message: 'The statement date cannot be in the future.', fieldErrors: { statementDate: 'The statement date cannot be in the future.' } });
    const rec = await uow.run((r) =>
      recordReconciliation(r, ctx, {
        account,
        statementDate: date,
        statementBalance: openingBalanceFromInput(account.kind, assertPaise(v.statementBalance)),
        balanceType: v.balanceType ?? 'statement',
        source: 'manual',
        importBatchId: null,
        note: v.note ?? null,
      }),
    );
    events.emit('accounts');
    return ok(view(account, rec));
  }

  async function openRecord(r: VaultRepositories, recordId: string): Promise<Result<{ rec: ReconciliationRecord; account: Account }, AppError>> {
    const rec = await r.reconciliations.findById(recordId);
    if (!rec) return err(notFound('reconciliation'));
    if (rec.status !== 'difference_open') return err(invariant('reconciliation.closed', 'This difference is already resolved.'));
    const account = await r.accounts.findById(rec.accountId);
    if (!account) return err(notFound('account'));
    return ok({ rec, account });
  }

  /** Posts the difference as a 'reconciliation' adjustment on the statement date: auditable, never income or expense. */
  async function resolveWithAdjustment(recordId: string, note?: string | null): Promise<Result<Transaction, AppError>> {
    const res = await uow.run(async (r): Promise<Result<Transaction, AppError>> => {
      const open = await openRecord(r, recordId);
      if (!open.ok) return open;
      const { rec, account } = open.value;
      const current = (await r.accounts.balances(rec.statementDate)).find((b) => b.accountId === account.id)?.calculated ?? account.openingBalance;
      if (subtractPaise(rec.statementBalance, current) !== rec.difference)
        return err(invariant('reconciliation.stale', 'Your records changed since this check. Reconcile again before recording an adjustment.'));
      const built = buildLedgerEntries({ type: 'adjustment', signedAmount: rec.difference, account });
      if (!built.ok) return built;
      const now = clock.now();
      const occurredAt = noonOf(rec.statementDate, clock.tzOffsetMin());
      const tx: Transaction = {
        id: ids.uuid(), type: 'adjustment', status: 'completed', amount: assertPaise(Math.abs(rec.difference)), occurredAt, tzOffsetMin: clock.tzOffsetMin(),
        localDate: rec.statementDate, description: 'Reconciliation adjustment', categoryId: null, notes: note?.trim() || null, reference: null, refundOfId: null,
        parentId: null, adjustmentReason: 'reconciliation', source: 'manual', importBatchId: null, needsReview: false, deletedAt: null, deletedReason: null,
        createdAt: now, updatedAt: now,
      };
      await r.transactions.insert(tx, built.value.map((e) => ({ ...e, id: ids.uuid(), transactionId: tx.id })));
      await r.reconciliations.resolve(rec.id, { status: 'resolved_with_adjustment', adjustmentTransactionId: tx.id, note: note?.trim() || rec.note }, now);
      await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: tx.id, action: 'create', after: tx, at: now });
      await r.audit.record({ id: ids.uuid(), entityType: 'reconciliation', entityId: rec.id, action: 'update', reason: 'resolved_with_adjustment', at: now });
      return ok(tx);
    });
    if (res.ok) events.emit('accounts', 'transactions');
    return res;
  }

  /** Keeps the books as they are and records why the difference is acceptable. A note is required. */
  async function acceptDifference(recordId: string, note: string): Promise<Result<void, AppError>> {
    const text = note.trim();
    if (!text) return err({ code: 'validation', message: 'Add a note explaining the difference.', fieldErrors: { note: 'Add a note explaining the difference.' } });
    const res = await uow.run(async (r): Promise<Result<void, AppError>> => {
      const open = await openRecord(r, recordId);
      if (!open.ok) return open;
      const now = clock.now();
      await r.reconciliations.resolve(recordId, { status: 'difference_accepted', adjustmentTransactionId: null, note: text.slice(0, 200) }, now);
      await r.audit.record({ id: ids.uuid(), entityType: 'reconciliation', entityId: recordId, action: 'update', reason: 'difference_accepted', at: now });
      return ok(undefined);
    });
    if (res.ok) events.emit('accounts');
    return res;
  }

  /** `lastReconciled` is the newest date whose latest check matched or was adjusted to match. */
  async function history(accountId: string): Promise<Result<{ account: Account; records: ReconciliationView[]; lastReconciled: ReconciliationView | null }, AppError>> {
    const account = await repos.accounts.findById(accountId);
    if (!account) return err(notFound('account'));
    const records = (await repos.reconciliations.history(accountId, HISTORY_LIMIT)).map((rec) => view(account, rec));
    const last = records.find(
      (rec, i) => (rec.status === 'matched' || rec.status === 'resolved_with_adjustment') && records.findIndex((x) => x.statementDate === rec.statementDate) === i,
    );
    return ok({ account, records, lastReconciled: last ? { ...last, stale: await repos.review.isReconciliationStale(last.id) } : null });
  }

  /** The latest record per account in use, where it still has an open difference. An archived account cannot be adjusted, so its difference waits until it is unarchived. */
  async function openDifferences(): Promise<(ReconciliationView & { accountName: string })[]> {
    const out: (ReconciliationView & { accountName: string })[] = [];
    for (const a of await repos.accounts.list()) {
      const [latest] = await repos.reconciliations.history(a.id, 1);
      if (latest?.status === 'difference_open') out.push({ ...view(a, latest), accountName: a.name });
    }
    return out;
  }

  return { reconcile, resolveWithAdjustment, acceptDifference, history, openDifferences };
}
