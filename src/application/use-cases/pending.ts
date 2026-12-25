import { daysBetween, type LocalDate } from '../../domain/dates/localDate';
import { invariant, notFound, type AppError } from '../../domain/errors';
import type { Paise } from '../../domain/money/paise';
import { awaitsSorting, guessCategoryName, looksLikeOwnMoney } from '../../domain/transactions/autoFile';
import { provenDifferent, refKey } from '../../domain/matching/matchScore';
import { FITS, merchantKeyOf, type MerchantTargetType } from '../../domain/transactions/merchantMemory';
import type { Transaction, TxSource } from '../../domain/transactions/transaction';
import { err, ok, type Result } from '../../shared/result';
import type { Evidence, TransactionWithEntries } from '../ports/repositories';
import { makeMerchantMemory } from './catalog';
import type { VaultContext } from './context';
import { ingestionUseCases } from './ingestion';
import { reviewUseCases } from './review';
import { isPayable, transactionUseCases } from './transactions';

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
  reference: string | null;
  /** What to preselect; the ids are null when there is nothing worth guessing. */
  targetType: MerchantTargetType;
  categoryId: string | null;
  counterpartyAccountId: string | null;
  /** The original message, only when the payment has no name to show. */
  rawText: string | null;
  /** The user ticked it as real but has not filled in the details. */
  confirmed: boolean;
  /** The message did not say the money moved ("processing"), so ticking it would be a guess. */
  unconfirmed: boolean;
  /** The recorded payment this may be a copy of. */
  duplicate: { description: string; localDate: LocalDate } | null;
};

export type PendingChoice = {
  amount: Paise;
  accountId: string | null;
  targetType: MerchantTargetType;
  categoryId: string | null;
  counterpartyAccountId: string | null;
  /** A name for a payment that arrived without one. */
  description?: string;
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
    // Read and written in one go, so two quick ticks cannot overwrite each other.
    const changed = await uow.run(async (r) => {
      const ids = new Set((await r.settings.get<string[]>('pending_confirmed')) ?? []);
      if (on === ids.has(id)) return false;
      if (on) ids.add(id);
      else ids.delete(id);
      await r.settings.set('pending_confirmed', [...ids], clock.now());
      return true;
    });
    if (changed) events.emit('settings');
  }

  const isMoneyIn = (t: Pick<Transaction, 'type'>) => t.type === 'income' || t.type === 'unclassified_incoming' || t.type === 'refund';

  /** Same amount and direction, with the same reference or, unless the references prove two payments, within a day. */
  async function posted(seen: Seen): Promise<{ exact: TransactionWithEntries | null; near: TransactionWithEntries[] }> {
    const original = seen.reference ? await repos.imports.recordedFrom({ ...seen, reference: seen.reference }) : null;
    if (original) return { exact: await repos.transactions.findById(original), near: [] };
    const incoming = seen.direction === 'credit';
    const pool = (await repos.imports.matchPoolAllAccounts({ amount: seen.amount, localDate: seen.localDate })).filter(
      (t) => isMoneyIn(t) === incoming || t.type === 'transfer',
    );
    return {
      exact: pool.find((t) => refKey(seen.reference) && refKey(t.reference) === refKey(seen.reference)) ?? null,
      near: pool.filter((t) => !provenDifferent(refKey(seen.reference), refKey(t.reference)) && Math.abs(daysBetween(t.localDate, seen.localDate)) <= 1),
    };
  }

  /**
   * An app alert goes to the account its app was last seen with, so the bank's own SMS may have posted the same payment to another.
   * Only the later of the two is flagged, and only the user can say they are one.
   */
  async function copyElsewhere(t: TransactionWithEntries): Promise<TransactionWithEntries | null> {
    const pool = await repos.imports.matchPoolAllAccounts({ amount: t.amount, localDate: t.localDate });
    const sources = pool.find((o) => o.id === t.id)?.evidenceSources ?? [];
    return (
      pool.find(
        (o) =>
          (o.createdAt < t.createdAt || (o.createdAt === t.createdAt && o.id < t.id)) &&
          isMoneyIn(o) === isMoneyIn(t) &&
          Math.abs(daysBetween(o.localDate, t.localDate)) <= 1 &&
          !provenDifferent(refKey(o.reference), refKey(t.reference)) &&
          !o.evidenceSources.some((s) => sources.includes(s)) &&
          !o.entries.some((e) => t.entries.some((mine) => mine.accountId === e.accountId)),
      ) ?? null
    );
  }

  async function list(): Promise<PendingItem[]> {
    // shortcut: the newest 200 waiting payments; page this if anyone lets more pile up.
    const rows = (await repos.transactions.search({ needsReview: true }, null, 200)).filter((t) => awaitsSorting(t) && t.status !== 'failed' && t.status !== 'reversed');
    const possibleCopies = await repos.imports.pendingEvidence(true, 200, CAPTURED);
    const evidence = [...(await repos.imports.pendingEvidence(false, 200, CAPTURED)), ...possibleCopies].filter(isPayable);
    const confirmed = await confirmedIds();
    const categories = await repos.categories.list({});
    const memory = await makeMerchantMemory(repos, clock).merchantMemoryForMany([...evidence.map((e) => e.merchant), ...rows.map((t) => t.description)]);
    const suggest = (name: string, direction: PendingItem['direction'], filed: string | null, unpostedText?: string): Pick<PendingItem, 'targetType' | 'categoryId' | 'counterpartyAccountId'> => {
      const incoming = direction === 'credit';
      const plain = { targetType: incoming ? ('income' as const) : ('expense' as const), categoryId: null, counterpartyAccountId: null };
      // An archived category is not in the list, and cannot be recorded to either.
      const filedCategory = categories.find((c) => c.id === filed);
      if (filedCategory && !filedCategory.name.startsWith('Uncategorised')) return { ...plain, categoryId: filedCategory.id };
      const key = merchantKeyOf(name);
      const m = key ? memory[key] : null;
      if (m && FITS[direction].includes(m.targetType)) return { targetType: m.targetType, categoryId: m.categoryId, counterpartyAccountId: m.counterpartyAccountId };
      // Posted payments were already guessed at when they were filed.
      if (unpostedText === undefined || looksLikeOwnMoney(`${name} ${unpostedText}`, 'savings', direction)) return plain;
      const guess = guessCategoryName(name, incoming);
      return { ...plain, categoryId: categories.find((c) => c.kind === plain.targetType && c.name === guess && !c.archivedAt)?.id ?? null };
    };
    const candidateOf = async (evidenceId: string) => {
      for (const c of await repos.imports.candidatesFor(evidenceId, 'open')) {
        const t = await repos.transactions.findById(c.transactionId);
        if (t && !t.deletedAt) return t;
      }
      return null;
    };
    const out: PendingItem[] = [];
    for (const e of evidence) {
      let same = await candidateOf(e.id);
      if (!same) {
        const { exact, near } = await posted({ amount: e.amount!, direction: e.direction!, localDate: e.localDate!, reference: e.reference });
        same = exact ?? near[0] ?? null;
      }
      out.push({
        id: e.id, kind: 'evidence', amount: e.amount!, direction: e.direction!, description: e.merchant ?? '',
        localDate: e.localDate!, occurredAt: e.occurredAt ?? e.receivedAt, tzOffsetMin: clock.tzOffsetMin(), source: e.source,
        accountId: e.accountId, reference: e.reference, ...suggest(e.merchant ?? '', e.direction!, null, e.rawText ?? ''), confirmed: confirmed.has(e.id),
        unconfirmed: !e.parsedStatus || e.parsedStatus === 'pending' || e.parsedStatus === 'unknown',
        rawText: merchantKeyOf(e.merchant) ? null : e.rawText,
        duplicate: same ? { description: same.description, localDate: same.localDate } : null,
      });
    }
    for (const t of rows) {
      const copy = await copyElsewhere(t);
      const direction = t.type === 'income' || t.type === 'unclassified_incoming' ? 'credit' : 'debit';
      out.push({
        id: t.id, kind: 'tx', amount: t.amount, direction, description: t.description,
        localDate: t.localDate, occurredAt: t.occurredAt, tzOffsetMin: t.tzOffsetMin, source: t.source,
        accountId: t.entries[0]?.accountId ?? null, reference: t.reference, ...suggest(t.description, direction, t.categoryId), confirmed: confirmed.has(t.id),
        unconfirmed: t.status !== 'completed',
        rawText: merchantKeyOf(t.description) ? null : ((await repos.imports.evidenceForTransaction(t.id))[0]?.rawText ?? null),
        duplicate: copy && { description: copy.description, localDate: copy.localDate },
      });
    }
    return out.sort((a, b) => b.occurredAt - a.occurredAt);
  }

  /** The tick. With details filled it is recorded; without, it stays in Pending as confirmed. */
  async function record(item: Pick<PendingItem, 'id' | 'kind'>, choice: PendingChoice): Promise<Result<{ done: boolean; transactionId: string | null }, AppError>> {
    const filled = needsCategory(choice.targetType) ? Boolean(choice.categoryId) : Boolean(choice.counterpartyAccountId);
    let txId = item.id;
    if (item.kind === 'evidence') {
      if (!choice.accountId) {
        if (filled) return err(invariant('pending.account', 'Choose the account for this payment.'));
        await setConfirmed(item.id, true);
        return ok({ done: false, transactionId: null });
      }
      const posted = await ingestion.confirmEvidenceAccount({ evidenceId: item.id, accountId: choice.accountId });
      if (!posted.ok) return posted;
      txId = posted.value.id;
      await setConfirmed(item.id, false);
    }
    const tx: TransactionWithEntries | null = await repos.transactions.findById(txId);
    if (!tx || tx.deletedAt) return err(notFound('transaction'));

    const moveTo = item.kind === 'tx' && awaitsSorting(tx) && choice.accountId !== tx.entries[0]?.accountId ? choice.accountId : null;
    const description = choice.description?.trim() || tx.description;
    if (choice.amount !== tx.amount || moveTo || description !== tx.description) {
      const edited = await transactions.update({
        id: tx.id, amount: choice.amount, description, accountId: moveTo, reference: tx.reference, notes: tx.notes,
        occurredAt: tx.occurredAt, tzOffsetMin: tx.tzOffsetMin,
      });
      if (!edited.ok) return edited;
    }
    // Ticking is the user saying it happened, so it is filed as any completed payment is.
    if (tx.status === 'unknown' || tx.status === 'pending') {
      const completed = await ingestion.completeCaptured(tx.id);
      if (!completed.ok) return completed;
    }
    // Confirming the account can merge it into a transfer or a payment already sorted, which needs nothing more.
    if (!awaitsSorting(tx)) return ok({ done: true, transactionId: tx.id });
    if (!filled) {
      await setConfirmed(tx.id, true);
      return ok({ done: false, transactionId: tx.id });
    }
    const classified: Result<Transaction, AppError> = await ingestion.classifyTransaction({
      transactionId: tx.id,
      targetType: choice.targetType,
      categoryId: needsCategory(choice.targetType) ? choice.categoryId : null,
      counterpartyAccountId: needsCategory(choice.targetType) ? null : choice.counterpartyAccountId,
    });
    if (!classified.ok) return classified;
    await setConfirmed(tx.id, false);
    return ok({ done: true, transactionId: tx.id });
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
      for (const e of u.evidence) {
        await r.imports.reopenCandidates(e.id);
        await r.imports.setEvidenceState(e.id, { state: e.state, transactionId: e.transactionId, linkMethod: e.linkMethod }, clock.now());
      }
    });
    events.emit('transactions', 'accounts');
    return ok(undefined);
  }

  /** A payment already seen; `exact` when it has the same reference, so there is nothing to ask. Without a matching reference, one still in Pending comes before a finished one of the same amount. */
  async function findRecorded(seen: Seen) {
    const { exact, near } = await posted(seen);
    const items = await list();
    const isWaiting = (t: Transaction) => items.some((p) => p.id === t.id);
    const found = (t: Transaction) => ({ id: t.id, description: t.description, localDate: t.localDate, amount: t.amount, waiting: isWaiting(t), exact: t === exact });
    const sameRef = (p: PendingItem) => !!refKey(seen.reference) && refKey(p.reference) === refKey(seen.reference);
    const copies = items.filter(
      (p) => p.kind === 'evidence' && p.amount === seen.amount && p.direction === seen.direction && Math.abs(daysBetween(p.localDate, seen.localDate)) <= 1,
    );
    const heldExact = copies.find(sameRef);
    const sure = exact ?? (heldExact ? null : near.find(isWaiting));
    if (sure) return found(sure);
    const held = heldExact ?? copies[0];
    if (held) return { id: held.id, description: held.description, localDate: held.localDate, amount: held.amount, waiting: true, exact: held === heldExact };
    return near[0] ? found(near[0]) : null;
  }

  return { list, record, reject, undo, findRecorded };
}
