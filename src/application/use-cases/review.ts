import { z } from 'zod';
import { invariant, notFound, type AppError } from '../../domain/errors';
import { buildLedgerEntries } from '../../domain/ledger/buildLedger';
import { scoreMatch } from '../../domain/matching/matchScore';
import { looksLikeOwnMoney } from '../../domain/transactions/autoFile';
import type { Account } from '../../domain/accounts/account';
import type { Transaction } from '../../domain/transactions/transaction';
import { err, ok, type Result } from '../../shared/result';
import type { Evidence, ImportBatch, VaultRepositories } from '../ports/repositories';
import { description, id } from '../schemas';
import { parseInput } from '../validate';
import type { VaultContext } from './context';
import { noonOf } from './reconciliation';

export type CandidateView = { candidateId: string | null; transactionId: string; description: string; localDate: string; amount: number; type: Transaction['type']; score: number; reasons: string[]; /** Another row from the same source is already matched to it, so this one cannot be. */ taken: boolean };
/** `ownMoney`: a card bill, cash or refund, which is recorded without a category (FINANCIAL_RULES §5.1). */
export type EvidenceView = Evidence & { accountName: string; ownMoney: boolean; candidates: CandidateView[] };

/** A captured message says what it was in its text; a statement row says it in its description. */
const isOwnMoney = (e: Evidence, account: Account) =>
  !!e.direction && looksLikeOwnMoney(e.source === 'csv_import' ? (e.merchant ?? '') : `${e.merchant ?? ''} ${e.rawText}`, account.kind, e.direction);

const isTaken = async (r: Pick<VaultRepositories, 'imports'>, transactionId: string, source: Evidence['source']) =>
  (await r.imports.evidenceForTransaction(transactionId)).some((x) => x.source === source);

/** Review Centre actions (W2). Every decision is the user's; each one is audited and reversible from Transaction details. */
export function reviewUseCases(ctx: VaultContext) {
  const { repos, uow, clock, ids, events } = ctx;

  async function decorate(list: Evidence[], withCandidates: boolean): Promise<EvidenceView[]> {
    const accounts = new Map((await repos.accounts.list({ includeArchived: true })).map((a) => [a.id, a]));
    const out: EvidenceView[] = [];
    for (const e of list) {
      const candidates: CandidateView[] = [];
      if (withCandidates)
        for (const c of await repos.imports.candidatesFor(e.id, 'open')) {
          const t = await repos.transactions.findById(c.transactionId);
          if (t && !t.deletedAt) candidates.push({ candidateId: c.id, transactionId: t.id, description: t.description, localDate: t.localDate, amount: t.amount, type: t.type, score: c.score, reasons: c.reasons, taken: await isTaken(repos, t.id, e.source) });
        }
      const account = accounts.get(e.accountId ?? '');
      out.push({ ...e, accountName: account?.name ?? 'Unknown account', ownMoney: !!account && isOwnMoney(e, account), candidates });
    }
    return out;
  }

  /** Imported rows with no likely match: create, link or ignore. */
  const unmatched = async () => decorate(await repos.imports.pendingEvidence(false, 200), false);
  /** Imported rows that look like a transaction you already have. Never merged automatically. */
  const duplicates = async () => decorate(await repos.imports.pendingEvidence(true, 200), true);

  async function pending(r: VaultRepositories, evidenceId: string): Promise<Result<Evidence, AppError>> {
    const e = await r.imports.findEvidence(evidenceId);
    if (!e) return err(notFound('imported item'));
    if (e.state !== 'new' && e.state !== 'needs_review') return err(invariant('evidence.resolved', 'This item has already been resolved.'));
    return ok(e);
  }

  const done = <T>(res: Result<T, AppError>) => {
    if (res.ok) events.emit('transactions', 'accounts');
    return res;
  };

  const createInput = z.object({ evidenceId: id, categoryId: id.nullish(), description: description.nullish() });

  /** Debit → expense, credit → income, on the account the statement belongs to. Own money needs no category: it moves the balance and waits to be sorted. */
  async function createFromEvidence(input: unknown): Promise<Result<Transaction, AppError>> {
    const parsed = parseInput(createInput, input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    return done(
      await uow.run(async (r): Promise<Result<Transaction, AppError>> => {
        const ev = await pending(r, v.evidenceId);
        if (!ev.ok) return ev;
        const e = ev.value;
        if (!e.amount || !e.direction || !e.localDate || !e.accountId) return err(invariant('evidence.incomplete', 'This item has no usable amount, date or account.'));
        const account = await r.accounts.findById(e.accountId);
        if (!account) return err(notFound('account'));
        const own = isOwnMoney(e, account);
        const kind = e.direction === 'debit' ? 'expense' : 'income';
        const type = !own ? kind : e.direction === 'debit' ? 'unclassified_outgoing' : 'unclassified_incoming';
        const cat = !own && v.categoryId ? await r.categories.findById(v.categoryId) : null;
        if (!own && (!cat || cat.kind !== kind || cat.archivedAt)) return err(invariant('category.kind', `Choose an active ${kind} category.`));
        const built = buildLedgerEntries({ type, amount: e.amount, account });
        if (!built.ok) return built;
        const now = clock.now();
        const tz = clock.tzOffsetMin();
        const tx: Transaction = {
          id: ids.uuid(), type, status: e.parsedStatus ?? 'completed', amount: e.amount, occurredAt: noonOf(e.localDate, tz), tzOffsetMin: tz, localDate: e.localDate,
          description: v.description || e.merchant || 'Statement entry', categoryId: cat?.id ?? null, notes: null, reference: e.reference, refundOfId: null, parentId: null,
          adjustmentReason: null, source: e.source, importBatchId: e.importBatchId, needsReview: own, deletedAt: null, deletedReason: null, createdAt: now, updatedAt: now,
        };
        await r.transactions.insert(tx, built.value.map((x) => ({ ...x, id: ids.uuid(), transactionId: tx.id })));
        await r.imports.setEvidenceState(e.id, { state: 'created_transaction', transactionId: tx.id, linkMethod: 'user_created' }, now);
        await r.imports.decideCandidates(e.id, null, now);
        await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: tx.id, action: 'create', reason: 'from_evidence', after: tx, at: now });
        await r.audit.record({ id: ids.uuid(), entityType: 'evidence', entityId: e.id, action: 'link', reason: 'user_created', after: { transactionId: tx.id }, at: now });
        return ok(tx);
      }),
    );
  }

  /** Same amount, same account, and no other statement row already attached to that transaction. */
  async function linkEvidence(input: unknown): Promise<Result<void, AppError>> {
    const parsed = parseInput(z.object({ evidenceId: id, transactionId: id }), input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    return done(
      await uow.run(async (r): Promise<Result<void, AppError>> => {
        const ev = await pending(r, v.evidenceId);
        if (!ev.ok) return ev;
        const e = ev.value;
        const tx = await r.transactions.findById(v.transactionId);
        if (!tx || tx.deletedAt) return err(notFound('transaction'));
        if (tx.amount !== e.amount) return err(invariant('link.amount', 'The amounts differ, so these cannot be the same transaction.'));
        if (e.accountId && !tx.entries.some((x) => x.accountId === e.accountId)) return err(invariant('link.account', 'That transaction is on a different account.'));
        if (await isTaken(r, tx.id, e.source)) return err(invariant('link.taken', 'Another imported row is already linked to that transaction.'));
        const now = clock.now();
        await r.imports.setEvidenceState(e.id, { state: 'linked', transactionId: tx.id, linkMethod: 'user_confirmed' }, now);
        await r.imports.decideCandidates(e.id, tx.id, now);
        await r.audit.record({ id: ids.uuid(), entityType: 'evidence', entityId: e.id, action: 'link', reason: 'user_confirmed', after: { transactionId: tx.id }, at: now });
        return ok(undefined);
      }),
    );
  }

  async function ignoreEvidence(evidenceId: string): Promise<Result<void, AppError>> {
    return done(
      await uow.run(async (r): Promise<Result<void, AppError>> => {
        const ev = await pending(r, evidenceId);
        if (!ev.ok) return ev;
        const now = clock.now();
        await r.imports.setEvidenceState(evidenceId, { state: 'ignored', transactionId: null, linkMethod: null }, now);
        await r.imports.decideCandidates(evidenceId, null, now);
        await r.audit.record({ id: ids.uuid(), entityType: 'evidence', entityId: evidenceId, action: 'update', reason: 'ignored', at: now });
        return ok(undefined);
      }),
    );
  }

  /** "Not the same": the row moves to Unmatched once no candidate is left. */
  async function rejectCandidate(candidateId: string): Promise<Result<void, AppError>> {
    await repos.imports.rejectCandidate(candidateId, clock.now());
    events.emit('transactions');
    return ok(undefined);
  }

  /** Undo a link from Transaction details. The transaction stays; the row goes back to review. */
  async function unlink(evidenceId: string): Promise<Result<void, AppError>> {
    return done(
      await uow.run(async (r): Promise<Result<void, AppError>> => {
        const e = await r.imports.findEvidence(evidenceId);
        if (!e || !e.transactionId) return err(notFound('link'));
        // Back in review it would be recorded, and counted, a second time.
        if (e.state === 'created_transaction') return err(invariant('unlink.origin', 'This transaction was made from this entry. Delete the transaction instead.'));
        const now = clock.now();
        await r.imports.setEvidenceState(e.id, { state: 'needs_review', transactionId: null, linkMethod: null }, now);
        await r.audit.record({ id: ids.uuid(), entityType: 'evidence', entityId: e.id, action: 'unlink', before: { transactionId: e.transactionId, method: e.linkMethod }, at: now });
        return ok(undefined);
      }),
    );
  }

  /** Transactions this row could be, scored, for a manual link. */
  async function linkSuggestions(evidenceId: string): Promise<CandidateView[]> {
    const e = await repos.imports.findEvidence(evidenceId);
    if (!e?.amount || !e.localDate || !e.accountId) return [];
    const pool = await repos.imports.matchPool({ accountId: e.accountId, amount: e.amount, localDate: e.localDate });
    const views = await Promise.all(
      pool.map(async (t) => {
        const s = scoreMatch({ amount: e.amount!, direction: e.direction, localDate: e.localDate, reference: e.reference, accountId: e.accountId, merchant: e.merchant }, { ...t, accountIds: t.entries.map((x) => x.accountId) });
        return { candidateId: null, transactionId: t.id, description: t.description, localDate: t.localDate, amount: t.amount, type: t.type, score: s?.score ?? 0, reasons: s?.signals ?? [], taken: await isTaken(repos, t.id, e.source) };
      }),
    );
    return views.sort((a, b) => b.score - a.score);
  }

  /** Rows of one import that were recorded but still wait in Pending to be sorted. */
  const unsortedFrom = async (batch: Pick<ImportBatch, 'id' | 'accountId'>): Promise<number> =>
    // shortcut: counts within the 200 newest to sort, as many as Pending lists.
    (await repos.transactions.search({ accountIds: [batch.accountId], needsReview: true }, null, 200)).filter((t) => t.importBatchId === batch.id).length;

  const forTransaction = (transactionId: string) => repos.imports.evidenceForTransaction(transactionId);

  return { unmatched, duplicates, createFromEvidence, linkEvidence, ignoreEvidence, rejectCandidate, unlink, linkSuggestions, unsortedFrom, forTransaction };
}
