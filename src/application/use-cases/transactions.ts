import { z } from 'zod';
import type { Account } from '../../domain/accounts/account';
import { toLocalDate } from '../../domain/dates/localDate';
import { invariant, notFound, type AppError } from '../../domain/errors';
import { buildLedgerEntries, type LedgerInput } from '../../domain/ledger/buildLedger';
import { computePeriodMetrics, type PeriodMetrics } from '../../domain/metrics/periodMetrics';
import { subtractPaise, type Paise } from '../../domain/money/paise';
import { canTransition, normalizeReference, type Transaction, type TxType } from '../../domain/transactions/transaction';
import { isUnattendedSource } from '../../domain/transactions/autoFile';
import { makeMerchantMemory } from './catalog';
import { err, ok, type Result } from '../../shared/result';
import type { Category, Evidence, TransactionQuery, TransactionWithEntries, TxCursor, VaultRepositories } from '../ports/repositories';
import { amountPaise, description, id, notes, optionalId, reference, txStatus, when } from '../schemas';
import { parseInput } from '../validate';
import type { VaultContext } from './context';
import type { TrackerSource, TrackedTransactionEvent } from '../ports/platform';

// ── Input schemas ────────────────────────────────────────────
const simpleInput = z.object({
  type: z.enum(['expense', 'income']),
  amount: amountPaise,
  accountId: id,
  categoryId: id,
  description,
  reference,
  notes,
  status: txStatus.default('completed'),
  ...when,
});

const transferInput = z
  .object({
    type: z.enum(['transfer', 'cash_withdrawal', 'cash_deposit']),
    amount: amountPaise,
    fromAccountId: id,
    toAccountId: id,
    description: z.string().trim().max(120).nullish(),
    reference,
    notes,
    fee: amountPaise.nullish(),
    status: txStatus.default('completed'),
    ...when,
  })
  .refine((v) => v.fromAccountId !== v.toAccountId, { path: ['toAccountId'], message: 'Choose two different accounts.' });

const refundInput = z
  .object({
    refundOfId: optionalId,
    amount: amountPaise,
    accountId: id,
    categoryId: optionalId,
    description: z.string().trim().max(120).nullish(),
    reference,
    notes,
    status: txStatus.default('completed'),
    ...when,
  })
  .refine((v) => v.refundOfId !== null || v.categoryId !== null, { path: ['categoryId'], message: 'Choose a category for a refund without an original.' });

// ── View models ──────────────────────────────────────────────
export type TransactionListItem = {
  id: string;
  type: TxType;
  status: Transaction['status'];
  amount: Paise;
  /** Signed for display: expense −, income/refund +, movement 0-signed (shown as ⇄), adjustment by entry. */
  signedAmount: Paise;
  localDate: Transaction['localDate'];
  occurredAt: number;
  tzOffsetMin: number;
  description: string;
  categoryName: string | null;
  categoryIcon: string;
  accountLabel: string;
  needsReview: boolean;
  cursor: TxCursor;
};

export type TransactionDetails = TransactionWithEntries & {
  category: Category | null;
  accounts: { id: string; name: string; amount: Paise }[];
  refundOf: Transaction | null;
  refunds: Transaction[];
  refundable: Paise;
  fees: Transaction[];
  parent: Transaction | null;
  history: { action: string; reason: string | null; at: number; before?: unknown; after?: unknown }[];
  /** Deleted, and not counted through the transfer it was merged into. */
  restorable: boolean;
};

/** A captured message that says money moved, or will. Money given back is a real credit, unlike a debit marked reversed (FINANCIAL_RULES §3.2). */
export const isPayable = (e: Pick<Evidence, 'amount' | 'direction' | 'parsedStatus' | 'source'>): boolean =>
  !!e.amount && !!e.direction && e.parsedStatus !== 'failed' && (e.parsedStatus !== 'reversed' || (e.direction === 'credit' && e.source !== 'share_intent'));

/** Its transfer still counts it, or that transfer is not known. */
const stillMerged = (t: Transaction, otherSides: Transaction[]) => t.deletedReason === 'merged_into_transfer' && (!otherSides.length || otherSides.some((o) => !o.deletedAt));

const MOVEMENT_ICON: Partial<Record<TxType, string>> = { transfer: 'arrow-left-right', cash_withdrawal: 'banknote', cash_deposit: 'landmark', adjustment: 'scale' };

export function transactionUseCases(ctx: VaultContext) {
  const { repos, uow, clock, ids, events, tracker, resolveAccountLabel } = ctx;

  async function loadAccount(r: VaultRepositories, accountId: string): Promise<Result<Account, AppError>> {
    const a = await r.accounts.findById(accountId);
    return a ? ok(a) : err(notFound('account'));
  }

  async function checkCategory(r: VaultRepositories, categoryId: string, kind: 'expense' | 'income'): Promise<AppError | null> {
    const c = await r.categories.findById(categoryId);
    if (!c) return notFound('category');
    if (c.kind !== kind) return invariant('category.kind', `Choose an ${kind} category.`);
    if (c.archivedAt) return invariant('category.archived', 'That category is archived.');
    return null;
  }

  /** An edit that keeps the same account may post to it even after it was archived. */
  const keeping = (a: Account, oldId: string | undefined): Account => (a.id === oldId ? { ...a, archivedAt: null } : a);

  function newTx(partial: Pick<Transaction, 'type' | 'status' | 'amount' | 'description' | 'occurredAt' | 'tzOffsetMin'> & Partial<Transaction>): Transaction {
    const now = clock.now();
    return {
      id: ids.uuid(), categoryId: null, notes: null, reference: null, refundOfId: null, parentId: null, adjustmentReason: null, source: 'manual',
      importBatchId: null, needsReview: partial.status === 'unknown', deletedAt: null, deletedReason: null, createdAt: now, updatedAt: now,
      localDate: toLocalDate(partial.occurredAt, partial.tzOffsetMin), ...partial,
    };
  }

  const attach = (tx: Transaction, drafts: { accountId: string; amount: Paise }[]) => drafts.map((d) => ({ ...d, id: ids.uuid(), transactionId: tx.id }));

  /** Expense or income. */
  async function create(input: unknown): Promise<Result<Transaction, AppError>> {
    const parsed = parseInput(simpleInput, input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    const result = await uow.run(async (r) => {
      const account = await loadAccount(r, v.accountId);
      if (!account.ok) return account;
      const catErr = await checkCategory(r, v.categoryId, v.type);
      if (catErr) return err(catErr);
      const built = buildLedgerEntries({ type: v.type, amount: v.amount as Paise, account: account.value });
      if (!built.ok) return built;
      const tx = newTx({ ...v, amount: v.amount as Paise, reference: normalizeReference(v.reference), categoryId: v.categoryId, source: 'manual' });
      await r.transactions.insert(tx, attach(tx, built.value));
      await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: tx.id, action: 'create', after: tx, at: tx.createdAt });
      return ok(tx);
    });
    if (result.ok) {
      events.emit('transactions', 'accounts');
      await notifyTracked(result.value, v.accountId);
    }
    return result;
  }

  /** Transfer, cash withdrawal or cash deposit, with an optional fee recorded as a linked expense. */
  async function createTransfer(input: unknown): Promise<Result<Transaction, AppError>> {
    const parsed = parseInput(transferInput, input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    const notifyTargets: Transaction[] = [];
    const result = await uow.run(async (r) => {
      const from = await loadAccount(r, v.fromAccountId);
      if (!from.ok) return from;
      const to = await loadAccount(r, v.toAccountId);
      if (!to.ok) return to;
      const built = buildLedgerEntries({ type: v.type, amount: v.amount as Paise, from: from.value, to: to.value });
      if (!built.ok) return built;
      const label = v.type === 'cash_withdrawal' ? 'Cash withdrawal' : v.type === 'cash_deposit' ? 'Cash deposit' : `Transfer to ${to.value.name}`;
      const tx = newTx({ ...v, amount: v.amount as Paise, description: v.description || label, reference: normalizeReference(v.reference), notes: v.notes, source: 'manual' });
      await r.transactions.insert(tx, attach(tx, built.value));
      await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: tx.id, action: 'create', after: tx, at: tx.createdAt });
      notifyTargets.push(tx);
      if (v.fee) {
        const feeCat = await r.categories.findSystem('expense', 'Bank charges');
        if (!feeCat) throw new Error('Bank charges category missing');
        const feeEntries = buildLedgerEntries({ type: 'expense', amount: v.fee as Paise, account: from.value });
        if (!feeEntries.ok) throw new Error(feeEntries.error.message);
        const fee = newTx({ type: 'expense', status: v.status, amount: v.fee as Paise, description: `Fee: ${tx.description}`, occurredAt: v.occurredAt, tzOffsetMin: v.tzOffsetMin, categoryId: feeCat.id, parentId: tx.id, source: 'manual' });
        await r.transactions.insert(fee, attach(fee, feeEntries.value));
        await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: fee.id, action: 'create', after: fee, at: fee.createdAt });
      }
      return ok(tx);
    });
    if (result.ok) {
      events.emit('transactions', 'accounts');
      for (const tx of notifyTargets) await notifyTracked(tx, v.fromAccountId);
    }
    return result;
  }

  async function refundRules(r: VaultRepositories, refundOfId: string | null, amount: Paise, excludeRefundId?: string): Promise<Result<Transaction | null, AppError>> {
    if (!refundOfId) return ok(null);
    const original = await r.transactions.findById(refundOfId);
    if (!original || original.deletedAt) return err(notFound('original transaction'));
    if (original.type !== 'expense') return err(invariant('refund.original_type', 'Only expenses can be refunded.'));
    if (original.status !== 'completed') return err(invariant('refund.original_status', 'Only completed expenses can be refunded.'));
    const already = await r.transactions.refundedTotal(original.id, excludeRefundId);
    const remaining = subtractPaise(original.amount, already);
    if (amount > remaining) return err(invariant('refund.exceeds', 'The refund is more than what is left to refund on the original.'));
    return ok(original);
  }

  async function recordRefund(input: unknown): Promise<Result<Transaction, AppError>> {
    const parsed = parseInput(refundInput, input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    const result = await uow.run(async (r) => {
      const account = await loadAccount(r, v.accountId);
      if (!account.ok) return account;
      const original = await refundRules(r, v.refundOfId, v.amount as Paise);
      if (!original.ok) return original;
      if (!original.value && v.categoryId) {
        const catErr = await checkCategory(r, v.categoryId, 'expense');
        if (catErr) return err(catErr);
      }
      const built = buildLedgerEntries({ type: 'refund', amount: v.amount as Paise, account: account.value });
      if (!built.ok) return built;
      const tx = newTx({
        ...v, type: 'refund', amount: v.amount as Paise, description: v.description || `Refund: ${original.value?.description ?? 'purchase'}`,
        reference: normalizeReference(v.reference), refundOfId: original.value?.id ?? null, categoryId: original.value ? null : v.categoryId, source: 'manual',
      });
      await r.transactions.insert(tx, attach(tx, built.value));
      await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: tx.id, action: 'create', after: tx, at: tx.createdAt });
      return ok(tx);
    });
    if (result.ok) {
      events.emit('transactions', 'accounts');
      await notifyTracked(result.value, v.accountId);
    }
    return result;
  }

  const updateInput = z.object({
    id,
    amount: amountPaise,
    description: z.string().trim().max(120).nullish(),
    accountId: id.nullish(),
    fromAccountId: id.nullish(),
    toAccountId: id.nullish(),
    categoryId: id.nullish(),
    reference,
    notes,
    ...when,
  });

  /** Edits keep type and status; entries are rebuilt atomically and the before-image is audited (FINANCIAL_RULES §3.3). */
  async function update(input: unknown): Promise<Result<Transaction, AppError>> {
    const parsed = parseInput(updateInput, input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    let relearn: Transaction | null = null;
    const res = await uow.run(async (r) => {
      const before = await r.transactions.findById(v.id);
      if (!before || before.deletedAt) return err(notFound('transaction'));
      if (before.type === 'adjustment') return err(invariant('adjustment.locked', 'Adjustments cannot be edited. Record a new adjustment instead.'));
      let ledger: LedgerInput;
      let categoryId = before.categoryId;
      if (before.type === 'expense' || before.type === 'income') {
        const account = await loadAccount(r, v.accountId ?? before.entries[0]!.accountId);
        if (!account.ok) return account;
        categoryId = v.categoryId ?? before.categoryId;
        if (categoryId !== before.categoryId) {
          const catErr = await checkCategory(r, categoryId!, before.type);
          if (catErr) return err(catErr);
        }
        ledger = { type: before.type, amount: v.amount as Paise, account: keeping(account.value, before.entries[0]!.accountId) };
        if (before.type === 'expense') {
          const refunded = await r.transactions.refundedTotal(before.id);
          if (v.amount < refunded) return err(invariant('refund.exceeds', 'This expense has refunds larger than the new amount.'));
        }
      } else if (before.type === 'refund') {
        const account = await loadAccount(r, v.accountId ?? before.entries[0]!.accountId);
        if (!account.ok) return account;
        const original = await refundRules(r, before.refundOfId, v.amount as Paise, before.id);
        if (!original.ok) return original;
        if (!before.refundOfId) {
          categoryId = v.categoryId ?? before.categoryId;
          if (!categoryId) return err(invariant('category.required', 'Choose an expense category for this refund.'));
          if (categoryId !== before.categoryId) {
            const catErr = await checkCategory(r, categoryId, 'expense');
            if (catErr) return err(catErr);
          }
        }
        ledger = { type: 'refund', amount: v.amount as Paise, account: keeping(account.value, before.entries[0]!.accountId) };
      } else if (before.type === 'unclassified_incoming' || before.type === 'unclassified_outgoing') {
        const account = await loadAccount(r, v.accountId ?? before.entries[0]!.accountId);
        if (!account.ok) return account;
        ledger = { type: before.type, amount: v.amount as Paise, account: keeping(account.value, before.entries[0]!.accountId) };
      } else {
        const fromId = v.fromAccountId ?? before.entries.find((e) => e.amount < 0)!.accountId;
        const toId = v.toAccountId ?? before.entries.find((e) => e.amount > 0)!.accountId;
        const from = await loadAccount(r, fromId);
        if (!from.ok) return from;
        const to = await loadAccount(r, toId);
        if (!to.ok) return to;
        ledger = {
          type: before.type, amount: v.amount as Paise,
          from: keeping(from.value, before.entries.find((e) => e.amount < 0)!.accountId),
          to: keeping(to.value, before.entries.find((e) => e.amount > 0)!.accountId),
        };
      }
      const built = buildLedgerEntries(ledger);
      if (!built.ok) return built;
      const { entries: _old, ...beforeTx } = before;
      const after: Transaction = {
        ...beforeTx, amount: v.amount as Paise, description: v.description || before.description, categoryId, reference: normalizeReference(v.reference),
        notes: v.notes, occurredAt: v.occurredAt, tzOffsetMin: v.tzOffsetMin, localDate: toLocalDate(v.occurredAt, v.tzOffsetMin), updatedAt: clock.now(),
      };
      // Correcting an auto-filed category settles it, and teaches the next payment from this merchant.
      if (isUnattendedSource(before.source) && categoryId !== before.categoryId && (after.type === 'expense' || after.type === 'income')) {
        after.needsReview = false;
        relearn = { ...after, description: before.description };
      }
      await r.transactions.replace(after, attach(after, built.value));
      await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: after.id, action: 'update', before, after, at: after.updatedAt });
      // A transfer's fee is paid by its source account on the same day, so it follows the transfer.
      if ('from' in ledger && (ledger.from.id !== before.entries.find((e) => e.amount < 0)!.accountId || after.occurredAt !== before.occurredAt)) {
        for (const child of await r.transactions.children(before.id)) {
          const fee = (await r.transactions.findById(child.id))!;
          const feeEntries = buildLedgerEntries({ type: 'expense', amount: fee.amount, account: ledger.from });
          if (!feeEntries.ok) throw new Error(feeEntries.error.message);
          const { entries: _feeOld, ...feeTx } = fee;
          const moved: Transaction = { ...feeTx, occurredAt: after.occurredAt, tzOffsetMin: after.tzOffsetMin, localDate: after.localDate, updatedAt: after.updatedAt };
          await r.transactions.replace(moved, attach(moved, feeEntries.value));
          await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: fee.id, action: 'update', reason: 'transfer_edited', before: fee, after: moved, at: after.updatedAt });
        }
      }
      return ok(after);
    }).then(emitted);
    const learned = relearn as Transaction | null;
    if (res.ok && learned) {
      await makeMerchantMemory(ctx.repos, clock).recordMerchantMemory(learned.description, {
        targetType: learned.type as 'expense' | 'income',
        categoryId: learned.categoryId,
        counterpartyAccountId: null,
      });
    }
    return res;
  }

  async function changeStatus(input: unknown): Promise<Result<void, AppError>> {
    const parsed = parseInput(z.object({ id, status: txStatus, reason: z.string().trim().max(200).nullish() }), input);
    if (!parsed.ok) return parsed;
    const { id: txId, status, reason } = parsed.value;
    return uow.run(async (r): Promise<Result<void, AppError>> => {
      const tx = await r.transactions.findById(txId);
      if (!tx || tx.deletedAt) return err(notFound('transaction'));
      if (!canTransition(tx.status, status)) return err({ code: 'invalid_status_transition', from: tx.status, to: status, message: `A ${tx.status} transaction cannot become ${status}.` });
      if (status === 'reversed' && tx.type === 'expense' && (await r.transactions.refundedTotal(tx.id)) > 0)
        return err(invariant('reverse.has_refunds', 'Delete or unlink this expense’s refunds before marking it reversed.'));
      if (status === 'reversed' && (await r.reconciliations.findByAdjustmentTransactionId(txId)))
        return err(invariant('reverse.reconciliation_adjustment', 'This adjustment resolves a statement reconciliation and cannot be reversed.'));
      // Another refund may have been recorded while this one was not counted.
      if (tx.type === 'refund' && (status === 'completed' || status === 'pending')) {
        const rules = await refundRules(r, tx.refundOfId, tx.amount, tx.id);
        if (!rules.ok) return rules;
      }
      const now = clock.now();
      await r.transactions.setStatus(txId, status, now);
      for (const fee of await r.transactions.children(txId)) if (canTransition(fee.status, status)) await r.transactions.setStatus(fee.id, status, now);
      await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: txId, action: 'status_change', before: { status: tx.status }, after: { status }, reason: reason ?? undefined, at: now });
      return ok(undefined);
    }).then(emitted);
  }

  /** Soft delete. Fees go with their transfer; an expense with refunds or active reconciliation adjustment is protected; linked evidence returns to review. */
  async function remove(txId: string, reason = 'Deleted by user', captured: 'needs_review' | 'ignored' = 'needs_review'): Promise<Result<void, AppError>> {
    return uow.run(async (r): Promise<Result<void, AppError>> => {
      const tx = await r.transactions.findById(txId);
      if (!tx || tx.deletedAt) return err(notFound('transaction'));
      if ((await r.transactions.refundsOf(txId)).length) return err(invariant('delete.has_refunds', 'Delete this expense’s refunds first.'));
      if (await r.reconciliations.findByAdjustmentTransactionId(txId)) {
        return err(invariant('delete.reconciliation_adjustment', 'This adjustment resolves a statement reconciliation and cannot be deleted.'));
      }
      const now = clock.now();
      for (const t of [tx, ...(await r.transactions.children(txId))]) {
        for (const ev of await r.imports.evidenceForTransaction(t.id)) {
          await r.imports.setEvidenceState(ev.id, { state: captured, transactionId: null, linkMethod: null }, now);
          await r.audit.record({
            id: ids.uuid(), entityType: 'evidence', entityId: ev.id, action: 'unlink',
            before: { transactionId: t.id, method: ev.linkMethod, state: ev.state }, reason: 'transaction_deleted', at: now,
          });
        }
        await r.transactions.softDelete(t.id, t.id === txId ? reason : "__parent_cascade__:" + txId, now);
        await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: t.id, action: 'delete', reason, at: now });
      }
      return ok(undefined);
    }).then(emitted);
  }

  /** Brings back the transaction, the fees deleted with it, and the evidence the delete released. */
  async function restore(txId: string): Promise<Result<void, AppError>> {
    return uow.run(async (r): Promise<Result<void, AppError>> => {
      const tx = await r.transactions.findById(txId);
      if (!tx) return err(notFound('deleted transaction'));
      // Restoring an already-active transaction is an idempotent no-op.
      if (!tx.deletedAt) return ok(undefined);
      const otherSides = await r.transactions.otherSides(txId);
      if (stillMerged(tx, otherSides)) return err(invariant('restore.merged', 'This was merged into a transfer and is already counted there.'));
      const active = otherSides.find((o) => !o.deletedAt);
      if (active) return err(invariant('restore.other_side', `“${active.description}” already counts this money. Delete it first.`));
      if (tx.refundOfId) {
        const rules = await refundRules(r, tx.refundOfId, tx.amount);
        if (!rules.ok) return rules;
      }
      const now = clock.now();
      const cascadedChildren = await r.transactions.deletedChildren(txId, tx.deletedAt);
      await r.transactions.restore(txId, now);
      await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: txId, action: 'restore', at: now });
      for (const child of cascadedChildren) {
        await r.transactions.restore(child.id, now);
        await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: child.id, action: 'restore', reason: 'parent_restored', at: now });
      }
      return ok(undefined);
    }).then(emitted);
  }

  function emitted<T>(res: Result<T, AppError>): Result<T, AppError> {
    if (res.ok) events.emit('transactions', 'accounts');
    return res;
  }

  /**
   * Fire the post-commit "Transaction tracked" notification. Only tx-bearing payloads are tracked.
   * `tx.source` here is the persisted source — never invent it.
   * Caller passes the primary account ID, which is required because the persisted `Transaction`
   * row does not carry ledger entries (those live on `TransactionWithEntries`).
   */
  async function notifyTracked(tx: Transaction, primaryAccountId: string | null): Promise<void> {
    if (!tracker) return;
    if (tx.deletedAt) return;
    // We notify for: manual, sms, notification, share_intent, account_aggregator, csv_import.
    // Manual entries get the same chime so the user never wonders if Save worked.
    const source = (tx.source ?? 'manual') as TrackerSource;
    const accountName = primaryAccountId && resolveAccountLabel ? await resolveAccountLabel(primaryAccountId) : null;
    const event: TrackedTransactionEvent = {
      transactionId: tx.id,
      type: tx.type,
      status: tx.status,
      amount: tx.amount,
      description: tx.description || defaultDescription(tx.type),
      accountName,
      source,
      needsAttention: tx.needsReview || tx.status === 'unknown' || tx.status === 'pending' || tx.status === 'reversed',
    };
    await tracker.showTransactionTracked(event);
  }

  function defaultDescription(type: TxType): string {
    switch (type) {
      case 'income':
        return 'Income';
      case 'refund':
        return 'Refund';
      case 'transfer':
      case 'cash_withdrawal':
      case 'cash_deposit':
        return 'Transfer';
      case 'adjustment':
        return 'Balance adjustment';
      case 'unclassified_incoming':
        return 'Incoming payment';
      case 'unclassified_outgoing':
        return 'Outgoing payment';
      default:
        return 'Payment';
    }
  }

  async function details(txId: string): Promise<Result<TransactionDetails, AppError>> {
    const tx = await repos.transactions.findById(txId);
    if (!tx) return err(notFound('transaction'));
    const [accounts, refunds, fees, history] = await Promise.all([
      repos.accounts.list({ includeArchived: true }),
      repos.transactions.refundsOf(tx.id),
      repos.transactions.children(tx.id),
      repos.audit.forEntity('transaction', tx.id),
    ]);
    const refundOf = tx.refundOfId ? await repos.transactions.findById(tx.refundOfId) : null;
    const parent = tx.parentId ? await repos.transactions.findById(tx.parentId) : null;
    const restorable = !!tx.deletedAt && !stillMerged(tx, await repos.transactions.otherSides(tx.id));
    const catId = tx.categoryId ?? refundOf?.categoryId ?? null;
    const category = catId ? await repos.categories.findById(catId) : null;
    const name = new Map(accounts.map((a) => [a.id, a.name]));
    const refunded = tx.type === 'expense' ? await repos.transactions.refundedTotal(tx.id) : (0 as Paise);
    return ok({
      ...tx, category, refundOf, refunds, fees, parent, history, restorable,
      accounts: tx.entries.map((e) => ({ id: e.accountId, name: name.get(e.accountId) ?? 'Unknown account', amount: e.amount })),
      refundable: tx.type === 'expense' && tx.status === 'completed' ? subtractPaise(tx.amount, refunded) : (0 as Paise),
    });
  }

  /** Search + filters + keyset pagination, with names resolved for the list rows. */
  async function search(query: TransactionQuery, cursor: TxCursor | null, limit = 50, forAccountId?: string) {
    const [rows, accounts, categories] = await Promise.all([
      repos.transactions.search(forAccountId ? { ...query, accountIds: [forAccountId] } : query, cursor, limit + 1),
      repos.accounts.list({ includeArchived: true }),
      repos.categories.list({ includeArchived: true }),
    ]);
    const acc = new Map(accounts.map((a) => [a.id, a.name]));
    const cat = new Map(categories.map((c) => [c.id, c]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const missingOriginals = rows.filter((r) => r.refundOfId && !byId.has(r.refundOfId)).map((r) => r.refundOfId!);
    for (const oid of new Set(missingOriginals)) {
      const o = await repos.transactions.findById(oid);
      if (o) byId.set(o.id, o);
    }
    const items: TransactionListItem[] = rows.slice(0, limit).map((t) => {
      const category = cat.get(t.categoryId ?? byId.get(t.refundOfId ?? '')?.categoryId ?? '') ?? null;
      const from = t.entries.find((e) => e.amount < 0);
      const to = t.entries.find((e) => e.amount > 0);
      const own = forAccountId ? t.entries.find((e) => e.accountId === forAccountId) : undefined;
      const movement = t.type === 'transfer' || t.type === 'cash_withdrawal' || t.type === 'cash_deposit';
      const signed = own ? own.amount : t.type === 'expense' || t.type === 'unclassified_outgoing' ? (-t.amount as Paise) : t.type === 'adjustment' ? t.entries[0]!.amount : movement ? (0 as Paise) : t.amount;
      return {
        id: t.id, type: t.type, status: t.status, amount: t.amount, signedAmount: signed, localDate: t.localDate, occurredAt: t.occurredAt,
        tzOffsetMin: t.tzOffsetMin, description: t.description, categoryName: category?.name ?? null,
        categoryIcon: category?.icon ?? MOVEMENT_ICON[t.type] ?? 'circle-help',
        accountLabel: movement && from && to ? `${acc.get(from.accountId) ?? '?'} → ${acc.get(to.accountId) ?? '?'}` : (acc.get(t.entries[0]?.accountId ?? '') ?? ''),
        needsReview: t.needsReview || t.status === 'unknown',
        cursor: { localDate: t.localDate, occurredAt: t.occurredAt, id: t.id },
      };
    });
    return { items, nextCursor: rows.length > limit ? items[items.length - 1]!.cursor : null };
  }

  /** Income, expenses and net for the transactions `search` finds with the same query (FINANCIAL_RULES §4). */
  async function totals(query: TransactionQuery): Promise<PeriodMetrics> {
    return computePeriodMetrics(await repos.transactions.metricRowsFor(query));
  }

  /** Same type, amount and account within ±1 day: shown as a warning, never a block. */
  async function possibleDuplicates(input: { type: TxType; amount: Paise; accountIds: string[]; occurredAt: number; tzOffsetMin: number; excludeId?: string }) {
    return repos.transactions.findDuplicates({ ...input, localDate: toLocalDate(input.occurredAt, input.tzOffsetMin) });
  }

  /** Remaining refundable amount, for the refund form. */
  async function refundableAmount(originalId: string): Promise<Paise> {
    const o = await repos.transactions.findById(originalId);
    if (!o || o.deletedAt || o.type !== 'expense' || o.status !== 'completed') return 0 as Paise;
    return subtractPaise(o.amount, await repos.transactions.refundedTotal(originalId));
  }

  return { create, createTransfer, recordRefund, update, changeStatus, remove, restore, details, search, totals, possibleDuplicates, refundableAmount };
}
