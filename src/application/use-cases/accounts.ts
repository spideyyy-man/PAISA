import { z } from 'zod';
import { displayBalance, openingBalanceFromInput, portfolioTotals, type Account, type PortfolioTotals } from '../../domain/accounts/account';
import { toLocalDate, type LocalDate } from '../../domain/dates/localDate';
import { invariant, notFound, type AppError } from '../../domain/errors';
import { buildLedgerEntries } from '../../domain/ledger/buildLedger';
import { addPaise, assertPaise, subtractPaise, type Paise } from '../../domain/money/paise';
import type { Transaction } from '../../domain/transactions/transaction';
import { err, ok, type Result } from '../../shared/result';
import type { ReconciliationSummary } from '../ports/repositories';
import { accountInput, id, signedPaise } from '../schemas';
import { parseInput } from '../validate';
import type { VaultContext } from './context';
import { noonOf } from './reconciliation';

export type AccountWithBalance = Account & {
  calculated: Paise;
  pending: Paise;
  /** What to show: card balances as positive outstanding. */
  displayBalance: Paise;
  reconciliation: ReconciliationSummary | null;
};

export type AccountsOverview = { accounts: AccountWithBalance[]; archived: AccountWithBalance[]; totals: PortfolioTotals };

export function accountUseCases(ctx: VaultContext) {
  const { repos, uow, clock, ids, events } = ctx;

  async function listWithBalances(): Promise<Result<AccountsOverview, AppError>> {
    const [all, balances, recon] = await Promise.all([
      repos.accounts.list({ includeArchived: true }),
      repos.accounts.balances(),
      repos.review.latestReconciliations(),
    ]);
    const byId = new Map(balances.map((b) => [b.accountId, b]));
    const reconBy = new Map(recon.map((r) => [r.accountId, r]));
    const rows: AccountWithBalance[] = all.map((a) => {
      const b = byId.get(a.id);
      const calculated = b?.calculated ?? a.openingBalance;
      return { ...a, calculated, pending: b?.pending ?? (0 as Paise), displayBalance: displayBalance(a.kind, calculated), reconciliation: reconBy.get(a.id) ?? null };
    });
    return ok({
      accounts: rows.filter((r) => r.archivedAt === null),
      archived: rows.filter((r) => r.archivedAt !== null),
      // Archived accounts still count while they hold money (FINANCIAL_RULES §2).
      totals: portfolioTotals(rows),
    });
  }

  /** `effectiveOpening` is the opening balance after any corrections, stored like `openingBalance`. */
  async function get(accountId: string): Promise<Result<AccountWithBalance & { effectiveOpening: Paise }, AppError>> {
    const overview = await listWithBalances();
    if (!overview.ok) return overview;
    const found = [...overview.value.accounts, ...overview.value.archived].find((a) => a.id === accountId);
    if (!found) return err(notFound('account'));
    return ok({ ...found, effectiveOpening: addPaise(found.openingBalance, await repos.accounts.openingCorrections(found.id)) });
  }

  async function create(input: unknown): Promise<Result<Account, AppError>> {
    const parsed = parseInput(accountInput, input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    if (await repos.accounts.nameTaken(v.name)) return err({ code: 'conflict', kind: 'duplicate_name', message: 'You already have an account with this name.' });
    const now = clock.now();
    const tz = clock.tzOffsetMin();
    const openingDate = v.openingBalanceDate as LocalDate;
    const existing = await repos.accounts.list({ includeArchived: true });
    const opening = openingBalanceFromInput(v.kind, assertPaise(v.openingBalance));
    const account: Account = {
      id: ids.uuid(),
      name: v.name,
      institution: v.institution,
      kind: v.kind,
      last4: v.last4,
      currency: 'INR',
      openingBalance: opening,
      openingBalanceDate: openingDate,
      connectionState: 'manually_tracked',
      connectionProvider: null,
      connectionConsentId: null,
      connectionExternalAccountId: null,
      connectionLastSyncAt: null,
      connectionError: null,
      bankBalance: v.kind === 'cash' ? null : opening,
      bankBalanceType: v.kind === 'cash' ? null : (v.balanceType ?? 'available'),
      bankBalanceSource: v.kind === 'cash' ? null : 'user_entered',
      bankBalanceAt: v.kind === 'cash' ? null : openingDate === toLocalDate(now, tz) ? now : noonOf(openingDate, tz),
      availableCredit: null,
      displayOrder: existing.length,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await uow.run(async (r) => {
      await r.accounts.insert(account);
      await r.audit.record({ id: ids.uuid(), entityType: 'account', entityId: account.id, action: 'create', after: account, at: now });
    });
    events.emit('accounts');
    return ok(account);
  }

  const updateSchema = accountInput.pick({ name: true, institution: true, last4: true }).extend({ id });

  /** Kind, opening balance and its date are fixed after creation (FINANCIAL_RULES §2). */
  async function update(input: unknown): Promise<Result<Account, AppError>> {
    const parsed = parseInput(updateSchema, input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    const before = await repos.accounts.findById(v.id);
    if (!before) return err(notFound('account'));
    if (await repos.accounts.nameTaken(v.name, v.id)) return err({ code: 'conflict', kind: 'duplicate_name', message: 'You already have an account with this name.' });
    const now = clock.now();
    const after = { ...before, name: v.name, institution: v.institution, last4: v.last4, updatedAt: now };
    await uow.run(async (r) => {
      await r.accounts.update(v.id, after);
      await r.audit.record({ id: ids.uuid(), entityType: 'account', entityId: v.id, action: 'update', before, after, at: now });
    });
    events.emit('accounts', 'transactions');
    return ok(after);
  }

  async function setArchived(accountId: string, archived: boolean): Promise<Result<void, AppError>> {
    const before = await repos.accounts.findById(accountId);
    if (!before) return err(notFound('account'));
    if (!archived && (await repos.accounts.nameTaken(before.name, accountId))) return err({ code: 'conflict', kind: 'duplicate_name', message: 'You already have an account with this name.' });
    const now = clock.now();
    await uow.run(async (r) => {
      await r.accounts.setArchived(accountId, archived ? now : null, now);
      await r.audit.record({ id: ids.uuid(), entityType: 'account', entityId: accountId, action: archived ? 'archive' : 'unarchive', at: now });
    });
    events.emit('accounts');
    return ok(undefined);
  }

  const correctionSchema = z.object({
    accountId: id,
    /** The opening balance the user says it should have been, entered like on creation (card = positive outstanding). */
    correctedOpeningBalance: signedPaise,
    reason: z.string().trim().max(200).nullish(),
  });

  /** FINANCIAL_RULES §2: the opening balance never changes; the difference is posted as an auditable adjustment. */
  async function correctOpeningBalance(input: unknown): Promise<Result<Transaction, AppError>> {
    const parsed = parseInput(correctionSchema, input);
    if (!parsed.ok) return parsed;
    const account = await repos.accounts.findById(parsed.value.accountId);
    if (!account) return err(notFound('account'));
    const target = openingBalanceFromInput(account.kind, assertPaise(parsed.value.correctedOpeningBalance));
    // Earlier corrections already moved the balance, so diff against what the opening balance effectively is now.
    const effective = addPaise(account.openingBalance, await repos.accounts.openingCorrections(account.id));
    const delta = subtractPaise(target, effective);
    if (delta === 0) return err(invariant('adjustment.none', 'That is already the opening balance. Nothing to correct.'));
    const built = buildLedgerEntries({ type: 'adjustment', signedAmount: delta, account });
    if (!built.ok) return built;
    const now = clock.now();
    // Dated on the opening date so the balance formula includes it from the start.
    const occurredAt = Date.parse(`${account.openingBalanceDate}T12:00:00Z`) - clock.tzOffsetMin() * 60_000;
    const tx: Transaction = {
      id: ids.uuid(), type: 'adjustment', status: 'completed', amount: assertPaise(Math.abs(delta)), occurredAt, tzOffsetMin: clock.tzOffsetMin(),
      localDate: toLocalDate(occurredAt, clock.tzOffsetMin()), description: 'Opening balance correction', categoryId: null,
      notes: parsed.value.reason ?? null, reference: null, refundOfId: null, parentId: null, adjustmentReason: 'opening_balance_correction',
      source: 'manual', importBatchId: null, needsReview: false, deletedAt: null, deletedReason: null, createdAt: now, updatedAt: now,
    };
    await uow.run(async (r) => {
      await r.transactions.insert(tx, built.value.map((e) => ({ ...e, id: ids.uuid(), transactionId: tx.id })));
      await r.audit.record({ id: ids.uuid(), entityType: 'account', entityId: account.id, action: 'update', reason: 'opening_balance_correction', before: { openingBalance: account.openingBalance, effectiveOpening: effective }, after: { effectiveOpening: target }, at: now });
    });
    events.emit('accounts', 'transactions');
    return ok(tx);
  }

  return { listWithBalances, get, create, update, setArchived, correctOpeningBalance };
}
