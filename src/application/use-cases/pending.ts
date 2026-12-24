import { daysBetween, type LocalDate } from '../../domain/dates/localDate';
import { invariant, notFound, type AppError } from '../../domain/errors';
import type { Paise } from '../../domain/money/paise';
import { canClassify } from '../../domain/transactions/autoFile';
import type { MerchantTargetType } from '../../domain/transactions/merchantMemory';
import type { Transaction, TxSource } from '../../domain/transactions/transaction';
import { err, ok, type Result } from '../../shared/result';
import type { Evidence, TransactionWithEntries } from '../ports/repositories';
import { makeMerchantMemory } from './catalog';
import type { VaultContext } from './context';
import { ingestionUseCases } from './ingestion';
import { reviewUseCases } from './review';
import { transactionUseCases } from './transactions';

/** One captured payment waiting for the user, whether or not it could be posted to an account yet. */
export type PendingItem = {
  id: string;
  kind: 'tx' | 'evidence';
  amount: Paise;
  direction: 'debit' | 'credit';
  description: string;
  localDate: LocalDate;
  occurredAt: number;
  tzOffsetMin: number;
  source: TxSource;
  accountId: string | null;
  /** What to preselect; null when there is nothing worth guessing. */
  categoryId: string | null;
  /** The user ticked it as real but has not filled in the details. */
  confirmed: boolean;
  duplicate: boolean;
};

export type PendingChoice = {
  amount: Paise;
  accountId: string | null;
  targetType: MerchantTargetType;
  categoryId: string | null;
  counterpartyAccountId: string | null;
};

export type PendingUndo = { transactionId: string | null; evidence: Evidence[] };

type Seen = { amount: Paise; direction: 'debit' | 'credit'; localDate: LocalDate; reference: string | null };

const CAPTURED: Evidence['source'][] = ['sms', 'notification', 'share_intent'];
const needsCategory = (t: MerchantTargetType) => t === 'expense' || t === 'income' || t === 'refund';

export function pendingUseCases(ctx: VaultContext) {
  const { repos, uow, clock, events } = ctx;
  const ingestion = ingestionUseCases(ctx);
  const review = reviewUseCases(ctx);
  const transactions = transactionUseCases(ctx);

  const confirmedIds = async () => new Set((await repos.settings.get<string[]>('pending_confirmed')) ?? []);
  async function setConfirmed(id: string, on: boolean) {
    const ids = await confirmedIds();
    if (on === ids.has(id)) return;
    if (on) ids.add(id);
    else ids.delete(id);
    await repos.settings.set('pending_confirmed', [...ids], clock.now());
    events.emit('settings');
  }

  /** Same amount and direction, with the same reference or, when either lacks one, within a day. */
  async function posted(seen: Seen) {
    const original = seen.reference ? await repos.imports.recordedFrom({ ...seen, reference: seen.reference }) : null;
    if (original) return repos.transactions.findById(original);
    const incoming = seen.direction === 'credit';
    const pool = (await repos.imports.matchPoolAllAccounts({ amount: seen.amount, localDate: seen.localDate })).filter(
      (t) => (t.type === 'income' || t.type === 'unclassified_incoming' || t.type === 'refund') === incoming || t.type === 'transfer',
    );
    return (
      pool.find((t) => seen.reference && t.reference === seen.reference) ??
      pool.find((t) => !(seen.reference && t.reference) && Math.abs(daysBetween(t.localDate, seen.localDate)) <= 1) ??
      null
    );
  }

  async function list(): Promise<PendingItem[]> {
    // shortcut: the newest 200 waiting payments; page this if anyone lets more pile up.
    const rows = (await repos.transactions.search({ needsReview: true }, null, 200)).filter((t) => canClassify(t) && t.status !== 'failed' && t.status !== 'reversed');
    const evidence = [...(await review.unmatched()), ...(await review.duplicates())].filter(
      (e) => CAPTURED.includes(e.source) && e.amount && e.direction && e.parsedStatus !== 'failed' && e.parsedStatus !== 'reversed',
    );
    const confirmed = await confirmedIds();
    const categories = await repos.categories.list({});
    const memory = makeMerchantMemory(repos, clock);
    const suggest = async (description: string, incoming: boolean, filed: string | null) => {
      if (filed && !categories.find((c) => c.id === filed)?.name.startsWith('Uncategorised')) return filed;
      const m = await memory.merchantMemoryFor(description);
      return m && m.targetType === (incoming ? 'income' : 'expense') ? m.categoryId : null;
    };
    const out: PendingItem[] = [];
    for (const e of evidence) {
      const incoming = e.direction === 'credit';
      out.push({
        id: e.id, kind: 'evidence', amount: e.amount!, direction: e.direction!, description: e.merchant ?? '',
        localDate: e.localDate!, occurredAt: e.occurredAt ?? e.receivedAt, tzOffsetMin: clock.tzOffsetMin(), source: e.source,
        accountId: e.accountId, categoryId: await suggest(e.merchant ?? '', incoming, null), confirmed: confirmed.has(e.id),
        duplicate: e.candidates.length > 0 || Boolean(await posted({ amount: e.amount!, direction: e.direction!, localDate: e.localDate!, reference: e.reference })),
      });
    }
    for (const t of rows) {
      const incoming = t.type === 'income' || t.type === 'unclassified_incoming';
      out.push({
        id: t.id, kind: 'tx', amount: t.amount, direction: incoming ? 'credit' : 'debit', description: t.description,
        localDate: t.localDate, occurredAt: t.occurredAt, tzOffsetMin: t.tzOffsetMin, source: t.source,
        accountId: t.entries[0]?.accountId ?? null, categoryId: await suggest(t.description, incoming, t.categoryId), confirmed: confirmed.has(t.id),
        duplicate: false,
      });
    }
    return out.sort((a, b) => b.occurredAt - a.occurredAt);
  }

  /** The tick. With details filled it is recorded; without, it stays in Pending as confirmed. */
  async function record(item: Pick<PendingItem, 'id' | 'kind'>, choice: PendingChoice): Promise<Result<{ done: boolean }, AppError>> {
    const filled = needsCategory(choice.targetType) ? Boolean(choice.categoryId) : Boolean(choice.counterpartyAccountId);
    let txId = item.id;
    if (item.kind === 'evidence') {
      if (!choice.accountId) {
        if (filled) return err(invariant('pending.account', 'Choose the account this was paid from.'));
        await setConfirmed(item.id, true);
        return ok({ done: false });
      }
      const posted = await ingestion.confirmEvidenceAccount({ evidenceId: item.id, accountId: choice.accountId });
      if (!posted.ok) return posted;
      txId = posted.value.id;
      await setConfirmed(item.id, false);
    }
    const tx: TransactionWithEntries | null = await repos.transactions.findById(txId);
    if (!tx || tx.deletedAt) return err(notFound('transaction'));

    if (choice.amount !== tx.amount) {
      const edited = await transactions.update({
        id: tx.id, amount: choice.amount, description: tx.description, reference: tx.reference, notes: tx.notes,
        occurredAt: tx.occurredAt, tzOffsetMin: tx.tzOffsetMin,
      });
      if (!edited.ok) return edited;
    }
    // Ticking is the user saying it happened.
    if (tx.status === 'unknown' || tx.status === 'pending') {
      const completed = await transactions.changeStatus({ id: tx.id, status: 'completed' });
      if (!completed.ok) return completed;
    }
    // Confirming the account can merge it into an existing transfer, which needs nothing more.
    if (!canClassify(tx)) return ok({ done: true });
    if (!filled) {
      await setConfirmed(tx.id, true);
      return ok({ done: false });
    }
    const classified: Result<Transaction, AppError> = await ingestion.classifyTransaction({
      transactionId: tx.id,
      targetType: choice.targetType,
      categoryId: needsCategory(choice.targetType) ? choice.categoryId : null,
      counterpartyAccountId: needsCategory(choice.targetType) ? null : choice.counterpartyAccountId,
    });
    if (!classified.ok) return classified;
    await setConfirmed(tx.id, false);
    return ok({ done: true });
  }

  /** The cross: not a real payment. Its captured message is ignored so it cannot come back. */
  async function reject(item: Pick<PendingItem, 'id' | 'kind'>): Promise<Result<PendingUndo, AppError>> {
    if (item.kind === 'evidence') {
      const before = await repos.imports.findEvidence(item.id);
      if (!before) return err(notFound('captured payment'));
      const res = await review.ignoreEvidence(item.id);
      return res.ok ? ok({ transactionId: null, evidence: [before] }) : res;
    }
    const evidence = await review.forTransaction(item.id);
    // One write: the transaction goes and its messages are ignored, or neither happens.
    const removed = await transactions.remove(item.id, 'Not a payment', 'ignored');
    if (!removed.ok) return removed;
    return ok({ transactionId: item.id, evidence });
  }

  async function undo(u: PendingUndo): Promise<Result<void, AppError>> {
    if (u.transactionId) {
      const res = await transactions.restore(u.transactionId);
      if (!res.ok) return res;
    }
    await uow.run(async (r) => {
      for (const e of u.evidence) await r.imports.setEvidenceState(e.id, { state: e.state, transactionId: e.transactionId, linkMethod: e.linkMethod }, clock.now());
    });
    events.emit('transactions', 'accounts');
    return ok(undefined);
  }

  /** A shared receipt for a payment already seen: in the books, or captured and still waiting for an account. */
  async function findRecorded(seen: Seen) {
    const match = await posted(seen);
    const items = await list();
    if (match) {
      return { id: match.id, description: match.description, localDate: match.localDate, amount: match.amount, waiting: items.some((p) => p.id === match.id) };
    }
    const held = items.find(
      (p) => p.kind === 'evidence' && p.amount === seen.amount && p.direction === seen.direction && Math.abs(daysBetween(p.localDate, seen.localDate)) <= 1,
    );
    return held ? { id: held.id, description: held.description, localDate: held.localDate, amount: held.amount, waiting: true } : null;
  }

  return { list, record, reject, undo, findRecorded };
}
