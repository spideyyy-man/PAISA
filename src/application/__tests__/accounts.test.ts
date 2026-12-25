import { toLocalDate, type LocalDate } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import { makeVault, when } from '../../../test/vaultHarness';

async function setup(last4 = '1234') {
  const v = await makeVault();
  v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
  const a = await v.accounts.create({ name: 'SBI', kind: 'savings', last4, openingBalance: 100000, openingBalanceDate: '2026-11-01' });
  if (!a.ok) throw new Error(a.error.message);
  return { v, account: a.value };
}

describe('accounts and reconciliation', () => {
  it('keeps a newer open difference when an older statement is checked', async () => {
    const { v, account } = await setup();
    const check = (statementDate: string, statementBalance: number) => v.reconciliation.reconcile({ accountId: account.id, statementDate, statementBalance });
    await check('2026-11-18', 90000);
    await check('2026-11-10', 100000);
    expect(await v.reconciliation.openDifferences()).toHaveLength(1);
    expect((await v.catalog.reviewCounts()).reconciliationDifferences).toBe(1);
    expect((await v.ctx.repos.review.latestReconciliations())[0]?.statementDate).toBe('2026-11-18');

    // Checking the same date again still replaces the earlier result.
    await check('2026-11-18', 100000);
    expect(await v.reconciliation.openDifferences()).toHaveLength(0);
    expect((await v.catalog.reviewCounts()).reconciliationDifferences).toBe(0);
  });

  it('marks a match as out of date when records up to that date change', async () => {
    const { v, account } = await setup();
    const spend = async (iso: string) => {
      const t = await v.transactions.create({ type: 'expense', amount: 10000, accountId: account.id, categoryId: await v.category('Transport'), description: 'Bus', ...when(iso) });
      if (!t.ok) throw new Error(t.error.message);
      return t.value.id;
    };
    const stale = async () => {
      const [got, history] = [await v.accounts.get(account.id), await v.reconciliation.history(account.id)];
      return [got.ok && got.value.reconciliation?.stale, history.ok && history.value.lastReconciled?.stale];
    };
    await v.reconciliation.reconcile({ accountId: account.id, statementDate: '2026-11-18', statementBalance: 100000 });
    await spend('2026-11-19T08:00:00Z');
    expect(await stale()).toEqual([false, false]);
    const early = await spend('2026-11-10T08:00:00Z');
    expect(await stale()).toEqual([true, true]);
    await v.transactions.remove(early);
    expect(await stale()).toEqual([false, false]);
    await v.accounts.correctOpeningBalance({ accountId: account.id, correctedOpeningBalance: 120000 });
    expect(await stale()).toEqual([true, true]);

    // Adjusted to match today, before noon: the adjustment itself, dated noon, still counts.
    const today = await v.reconciliation.reconcile({ accountId: account.id, statementDate: '2026-11-20', statementBalance: 100000 });
    if (!today.ok) throw new Error(today.error.message);
    v.clock.set(Date.parse('2026-11-20T05:00:00Z'));
    await v.reconciliation.resolveWithAdjustment(today.value.id);
    expect(await stale()).toEqual([false, false]);
    // A payment made after the check does not undo it; one made before it does.
    v.clock.set(Date.parse('2026-11-20T12:00:00Z'));
    await spend('2026-11-20T11:00:00Z');
    expect(await stale()).toEqual([false, false]);
    await spend('2026-11-20T04:00:00Z');
    expect(await stale()).toEqual([true, true]);
  });

  it('leaves the difference of an archived account out until it is unarchived', async () => {
    const { v, account } = await setup();
    await v.reconciliation.reconcile({ accountId: account.id, statementDate: '2026-11-18', statementBalance: 90000 });
    const open = async () => [(await v.reconciliation.openDifferences()).length, (await v.catalog.reviewCounts()).reconciliationDifferences];
    await v.accounts.setArchived(account.id, true);
    expect(await open()).toEqual([0, 0]);
    await v.accounts.setArchived(account.id, false);
    expect(await open()).toEqual([1, 1]);
  });

  it('reports the corrected opening balance beside the original', async () => {
    const { v, account } = await setup();
    await v.accounts.correctOpeningBalance({ accountId: account.id, correctedOpeningBalance: 120000 });
    await v.accounts.correctOpeningBalance({ accountId: account.id, correctedOpeningBalance: 110000 });
    const got = await v.accounts.get(account.id);
    expect(got.ok && [got.value.openingBalance, got.value.effectiveOpening, got.value.calculated]).toEqual([100000, 110000, 110000]);
  });

  it('dates a typed balance by its own day, and accepts an overpaid card', async () => {
    const { v } = await setup();
    const old = await v.accounts.create({ name: 'Old', kind: 'savings', openingBalance: 100, openingBalanceDate: '2026-10-15' });
    const today = await v.accounts.create({ name: 'Card', kind: 'credit_card', openingBalance: -50000, openingBalanceDate: '2026-11-20' });
    if (!old.ok || !today.ok) throw new Error('setup');
    expect(toLocalDate(old.value.bankBalanceAt!, 330)).toBe('2026-10-15');
    expect(today.value.bankBalanceAt).toBe(v.clock.now());
    expect(today.value.openingBalance).toBe(50000);
  });

  it('finds an account from the 3 or 4 digits a bank prints', async () => {
    const { v, account } = await setup('3123');
    const { accounts } = v.ctx.repos;
    expect((await accounts.findByLast4('3123')).map((a) => a.id)).toEqual([account.id]);
    expect((await accounts.findByLast4('123')).map((a) => a.id)).toEqual([account.id]);
    expect(await accounts.findByLast4('312')).toEqual([]);
    await v.accounts.create({ name: 'Other', kind: 'savings', last4: '9123', openingBalance: 0, openingBalanceDate: '2026-11-01' });
    expect(await accounts.findByLast4('123')).toHaveLength(2);
  });

  it('finds the built-in categories after they were renamed', async () => {
    const { v } = await setup();
    const { categories } = v.ctx.repos;
    const ids = async () => [(await categories.findSystem('expense', 'Bank charges'))?.id, (await categories.findSystem('expense', 'Uncategorised'))?.id, (await categories.findSystem('income', 'Uncategorised income'))?.id];
    const before = await ids();
    expect(new Set(before).size).toBe(3);
    await v.db.run("UPDATE categories SET name = 'Mine ' || name WHERE is_system = 1", []);
    expect(await ids()).toEqual(before);
  });

  it('counts a duplicate whose match was deleted as unassigned', async () => {
    const { v, account } = await setup();
    const paid = await v.transactions.create({ type: 'expense', amount: 45000, accountId: account.id, categoryId: await v.category('Food & Dining'), description: 'Swiggy dinner', ...when('2026-11-03T08:00:00Z') });
    if (!paid.ok) throw new Error(paid.error.message);
    const evidenceId = '00000000-0000-4000-8000-0000000000e1';
    const evidence = {
      id: evidenceId, source: 'csv_import' as const, dedupeKey: 'k'.repeat(64), importBatchId: null, rowNumber: 1, rawText: 'SWIGGY', receivedAt: v.clock.now(), localDate: '2026-11-03' as LocalDate,
      amount: 45000 as Paise, direction: 'debit' as const, reference: null, merchant: 'SWIGGY', balance: null, accountId: account.id, state: 'needs_review' as const, transactionId: null, linkMethod: null,
    };
    await v.ctx.repos.imports.insertEvidence(evidence, v.clock.now());
    await v.ctx.repos.imports.insertCandidate({ id: '00000000-0000-4000-8000-0000000000c1', evidenceId, transactionId: paid.value.id, score: 70, reasons: [], status: 'open' }, v.clock.now());
    expect(await v.catalog.reviewCounts()).toMatchObject({ openDuplicates: 1, unmatchedEvidence: 0 });
    await v.transactions.remove(paid.value.id);
    expect(await v.catalog.reviewCounts()).toMatchObject({ openDuplicates: 0, unmatchedEvidence: 1 });
  });
});
