import type { Paise } from '../../domain/money/paise';
import { makeVault, when } from '../../../test/vaultHarness';

const p = (n: number) => n as Paise;

async function setup() {
  const v = await makeVault();
  const sbi = await v.accounts.create({ name: 'SBI Savings', kind: 'savings', openingBalance: 2500000, openingBalanceDate: '2026-11-01' });
  const cash = await v.accounts.create({ name: 'Cash', kind: 'cash', openingBalance: 50000, openingBalanceDate: '2026-11-01' });
  const card = await v.accounts.create({ name: 'HDFC Card', kind: 'credit_card', openingBalance: 1200000, openingBalanceDate: '2026-11-01' });
  if (!sbi.ok || !cash.ok || !card.ok) throw new Error('setup failed');
  const food = await v.category('Food & Dining');
  return { ...v, sbi: sbi.value, cash: cash.value, card: card.value, food };
}

const balanceOf = async (v: Awaited<ReturnType<typeof setup>>, id: string) => {
  const o = await v.accounts.listWithBalances();
  if (!o.ok) throw new Error();
  return [...o.value.accounts, ...o.value.archived].find((a) => a.id === id)!;
};

describe('vault use cases (FINANCIAL_RULES sample, DATABASE_SCHEMA §10)', () => {
  it('reproduces the documented sample balances and month metrics', async () => {
    const v = await setup();
    const t1 = await v.transactions.create({ type: 'expense', amount: 45000, accountId: v.card.id, categoryId: v.food, description: 'Swiggy', ...when('2026-11-03T08:00:00Z') });
    expect(t1.ok).toBe(true);
    expect((await v.transactions.createTransfer({ type: 'cash_withdrawal', amount: 200000, fromAccountId: v.sbi.id, toAccountId: v.cash.id, ...when('2026-11-04T08:00:00Z') })).ok).toBe(true);
    expect((await v.transactions.createTransfer({ type: 'transfer', amount: 1200000, fromAccountId: v.sbi.id, toAccountId: v.card.id, description: 'Card bill', ...when('2026-11-05T08:00:00Z') })).ok).toBe(true);
    const refund = await v.transactions.recordRefund({ refundOfId: t1.ok ? t1.value.id : null, amount: 15000, accountId: v.card.id, ...when('2026-11-06T08:00:00Z') });
    expect(refund.ok).toBe(true);
    await v.transactions.create({ type: 'expense', amount: 99900, accountId: v.sbi.id, categoryId: await v.category('Shopping'), description: 'Amazon', status: 'pending', ...when('2026-11-07T08:00:00Z') });

    const sbi = await balanceOf(v, v.sbi.id);
    expect(sbi.calculated).toBe(1100000);
    expect(sbi.pending).toBe(-99900);
    expect((await balanceOf(v, v.cash.id)).calculated).toBe(250000);
    const card = await balanceOf(v, v.card.id);
    expect(card.calculated).toBe(-30000);
    expect(card.displayBalance).toBe(30000);

    const dash = await v.summaries.dashboard();
    if (!dash.ok) throw new Error();
    expect(dash.value.metrics).toEqual({ income: 0, grossExpenses: 45000, refunds: 15000, expenses: 30000, netCashFlow: -30000, transactionCount: 5 });
    expect(dash.value).toMatchObject({ assets: 1350000, liabilities: 30000, netPosition: 1320000 });
    expect(dash.value.topCategories).toEqual([expect.objectContaining({ name: 'Food & Dining', amount: 30000 })]);
  });

  it('a transfer changes no income, expense or net position', async () => {
    const v = await setup();
    const before = await v.summaries.dashboard();
    await v.transactions.createTransfer({ type: 'transfer', amount: 500000, fromAccountId: v.sbi.id, toAccountId: v.cash.id, ...when('2026-11-10T08:00:00Z') });
    const after = await v.summaries.dashboard();
    if (!before.ok || !after.ok) throw new Error();
    expect(after.value.netPosition).toBe(before.value.netPosition);
    expect(after.value.metrics.income).toBe(0);
    expect(after.value.metrics.expenses).toBe(0);
  });

  it('records a transfer fee as a linked expense and deletes it with the transfer', async () => {
    const v = await setup();
    const t = await v.transactions.createTransfer({ type: 'transfer', amount: 100000, fee: 1000, fromAccountId: v.sbi.id, toAccountId: v.cash.id, ...when('2026-11-10T08:00:00Z') });
    if (!t.ok) throw new Error(JSON.stringify(t.error));
    expect((await balanceOf(v, v.sbi.id)).calculated).toBe(2500000 - 100000 - 1000);
    const m = await v.summaries.periodSummary({ start: '2026-11-01' as never, end: '2026-11-30' as never });
    expect(m.expenses).toBe(1000);
    expect((await v.transactions.remove(t.value.id)).ok).toBe(true);
    expect((await balanceOf(v, v.sbi.id)).calculated).toBe(2500000);
    expect((await v.transactions.restore(t.value.id)).ok).toBe(true);
    expect((await balanceOf(v, v.sbi.id)).calculated).toBe(2500000 - 100000 - 1000);
    const restored = await v.transactions.details(t.value.id);
    expect(restored.ok && restored.value.fees).toHaveLength(1);
    expect(restored.ok && restored.value.fees[0]!.deletedAt).toBeNull();
  });

  it('leaves legacy same-reason/same-timestamp deleted fees untouched because cascade origin is ambiguous', async () => {
    const v = await setup();
    const t = await v.transactions.createTransfer({ type: 'transfer', amount: 100000, fee: 1000, fromAccountId: v.sbi.id, toAccountId: v.cash.id, ...when('2026-11-10T08:00:00Z') });
    if (!t.ok) throw new Error();
    const details = await v.transactions.details(t.value.id);
    if (!details.ok) throw new Error();
    const feeId = details.value.fees[0]!.id;
    const legacyDeletedAt = 1_800_000_000_000;
    // Pre-marker versions stored the same user-facing reason on parent and cascaded fee.
    // These fields are indistinguishable from an independent fee delete at the same clock tick.
    await v.ctx.repos.transactions.softDelete(t.value.id, 'Deleted by user', legacyDeletedAt);
    await v.ctx.repos.transactions.softDelete(feeId, 'Deleted by user', legacyDeletedAt);
    expect((await v.transactions.restore(t.value.id)).ok).toBe(true);
    expect((await v.ctx.repos.transactions.findById(feeId))?.deletedAt).toBe(legacyDeletedAt);
    expect(await v.ctx.repos.audit.forEntity('transaction', feeId)).toHaveLength(1);
  });

  it('does not revive a fee independently deleted before its parent', async () => {
    const v = await setup();
    const t = await v.transactions.createTransfer({ type: 'transfer', amount: 100000, fee: 1000, fromAccountId: v.sbi.id, toAccountId: v.cash.id, ...when('2026-11-10T08:00:00Z') });
    if (!t.ok) throw new Error();
    const details = await v.transactions.details(t.value.id);
    if (!details.ok) throw new Error();
    const feeId = details.value.fees[0]!.id;
    expect((await v.transactions.remove(feeId, 'Fee independently deleted')).ok).toBe(true);
    expect((await v.transactions.remove(t.value.id, 'Transfer deleted later')).ok).toBe(true);
    expect((await v.transactions.restore(t.value.id)).ok).toBe(true);
    expect((await v.ctx.repos.transactions.findById(feeId))?.deletedAt).not.toBeNull();
  });

  it('does not revive a fee independently deleted after its parent cascade', async () => {
    const v = await setup();
    const t = await v.transactions.createTransfer({ type: 'transfer', amount: 100000, fee: 1000, fromAccountId: v.sbi.id, toAccountId: v.cash.id, ...when('2026-11-10T08:00:00Z') });
    if (!t.ok) throw new Error();
    const details = await v.transactions.details(t.value.id);
    if (!details.ok) throw new Error();
    const fee = details.value.fees[0]!;
    expect((await v.transactions.remove(t.value.id)).ok).toBe(true);
    expect((await v.transactions.restore(fee.id)).ok).toBe(true);
    expect((await v.transactions.remove(fee.id, 'Deleted by user')).ok).toBe(true);
    expect((await v.transactions.restore(t.value.id)).ok).toBe(true);
    expect((await v.ctx.repos.transactions.findById(fee.id))?.deletedAt).not.toBeNull();
    expect((await balanceOf(v, v.sbi.id)).calculated).toBe(2500000 - 100000);
    expect((await v.ctx.repos.audit.forEntity('transaction', fee.id)).map((x) => x.action)).toEqual(['create', 'delete', 'restore', 'delete']);
  });

  it('repeated restore is a no-op and restore failures roll back parent, fee and audit together', async () => {
    const v = await setup();
    const t = await v.transactions.createTransfer({ type: 'transfer', amount: 100000, fee: 1000, fromAccountId: v.sbi.id, toAccountId: v.cash.id, ...when('2026-11-10T08:00:00Z') });
    if (!t.ok) throw new Error();
    const before = await v.transactions.details(t.value.id);
    if (!before.ok) throw new Error();
    const feeId = before.value.fees[0]!.id;
    expect((await v.transactions.remove(t.value.id)).ok).toBe(true);
    const originalRun = v.ctx.uow.run.bind(v.ctx.uow);
    v.ctx.uow.run = ((fn: Parameters<typeof originalRun>[0]) => originalRun((r) => fn({
      ...r,
      audit: {
        ...r.audit,
        record: async (event) => {
          if (event.action === 'restore' && event.entityId === feeId) throw new Error('synthetic audit failure');
          return r.audit.record(event);
        },
        forEntity: (entityType, entityId) => r.audit.forEntity(entityType, entityId),
      },
    }))) as typeof v.ctx.uow.run;
    await expect(v.transactions.restore(t.value.id)).rejects.toThrow('synthetic audit failure');
    const stillDeleted = await v.transactions.details(t.value.id);
    expect(stillDeleted.ok && stillDeleted.value.deletedAt).not.toBeNull();
    expect((await v.ctx.repos.transactions.findById(feeId))?.deletedAt).not.toBeNull();
    expect(await v.ctx.repos.audit.forEntity('transaction', t.value.id)).toHaveLength(2);
    expect(await v.ctx.repos.audit.forEntity('transaction', feeId)).toHaveLength(2);
    v.ctx.uow.run = originalRun;
    expect((await v.transactions.restore(t.value.id)).ok).toBe(true);
    const parentHistory = await v.ctx.repos.audit.forEntity('transaction', t.value.id);
    const feeHistory = await v.ctx.repos.audit.forEntity('transaction', feeId);
    expect((await v.transactions.restore(t.value.id)).ok).toBe(true);
    expect(await v.ctx.repos.audit.forEntity('transaction', t.value.id)).toHaveLength(parentHistory.length);
    expect(await v.ctx.repos.audit.forEntity('transaction', feeId)).toHaveLength(feeHistory.length);
  });

  it('does not restore a transaction across isolated profiles', async () => {
    const a = await setup();
    const b = await makeVault({ userId: '00000000-0000-4000-8000-0000000000b2' });
    const t = await a.transactions.createTransfer({ type: 'transfer', amount: 100000, fee: 1000, fromAccountId: a.sbi.id, toAccountId: a.cash.id, ...when('2026-11-10T08:00:00Z') });
    if (!t.ok) throw new Error();
    expect((await a.transactions.remove(t.value.id)).ok).toBe(true);
    const foreignRestore = await b.transactions.restore(t.value.id);
    expect(foreignRestore.ok || foreignRestore.error.code).toBe('not_found');
    expect(await b.ctx.repos.transactions.findById(t.value.id)).toBeNull();
    expect(await b.ctx.repos.audit.forEntity('transaction', t.value.id)).toHaveLength(0);
  });

  it('refunds: partial up to the original, never more; refund of non-expense rejected', async () => {
    const v = await setup();
    const t = await v.transactions.create({ type: 'expense', amount: 10000, accountId: v.sbi.id, categoryId: v.food, description: 'Dinner', ...when('2026-11-03T08:00:00Z') });
    if (!t.ok) throw new Error();
    expect((await v.transactions.recordRefund({ refundOfId: t.value.id, amount: 6000, accountId: v.sbi.id, ...when('2026-11-04T08:00:00Z') })).ok).toBe(true);
    expect(await v.transactions.refundableAmount(t.value.id)).toBe(4000);
    const tooMuch = await v.transactions.recordRefund({ refundOfId: t.value.id, amount: 4001, accountId: v.sbi.id, ...when('2026-11-04T08:00:00Z') });
    expect(tooMuch.ok || tooMuch.error.code).toBe('invariant');
    expect((await v.transactions.recordRefund({ refundOfId: t.value.id, amount: 4000, accountId: v.sbi.id, ...when('2026-11-04T08:00:00Z') })).ok).toBe(true);
    // An expense with refunds is protected from deletion and from being lowered below the refunds.
    const del = await v.transactions.remove(t.value.id);
    expect(del.ok || del.error.code).toBe('invariant');
    const lower = await v.transactions.update({ id: t.value.id, amount: 5000, ...when('2026-11-03T08:00:00Z') });
    expect(lower.ok || lower.error.code).toBe('invariant');
  });

  it('status rules: pending excluded from balance; invalid transitions rejected; changes audited', async () => {
    const v = await setup();
    const t = await v.transactions.create({ type: 'expense', amount: 5000, accountId: v.sbi.id, categoryId: v.food, description: 'Tea', status: 'pending', ...when('2026-11-03T08:00:00Z') });
    if (!t.ok) throw new Error();
    expect((await balanceOf(v, v.sbi.id)).calculated).toBe(2500000);
    expect((await v.transactions.changeStatus({ id: t.value.id, status: 'completed' })).ok).toBe(true);
    expect((await balanceOf(v, v.sbi.id)).calculated).toBe(2495000);
    const bad = await v.transactions.changeStatus({ id: t.value.id, status: 'pending' });
    expect(bad.ok || bad.error.code).toBe('invalid_status_transition');
    expect((await v.transactions.changeStatus({ id: t.value.id, status: 'reversed' })).ok).toBe(true);
    expect((await balanceOf(v, v.sbi.id)).calculated).toBe(2500000);
    const d = await v.transactions.details(t.value.id);
    expect(d.ok && d.value.history.map((h) => h.action)).toEqual(['create', 'status_change', 'status_change']);
  });

  it('edits rebuild entries atomically and keep an audit trail', async () => {
    const v = await setup();
    const t = await v.transactions.create({ type: 'expense', amount: 5000, accountId: v.sbi.id, categoryId: v.food, description: 'Tea', ...when('2026-11-03T08:00:00Z') });
    if (!t.ok) throw new Error();
    const u = await v.transactions.update({ id: t.value.id, amount: 7000, accountId: v.cash.id, description: 'Tea and snacks', ...when('2026-11-03T08:00:00Z') });
    expect(u.ok).toBe(true);
    expect((await balanceOf(v, v.sbi.id)).calculated).toBe(2500000);
    expect((await balanceOf(v, v.cash.id)).calculated).toBe(43000);
  });

  it('rejects self-transfers, wrong category kinds, archived accounts and bad input', async () => {
    const v = await setup();
    const self = await v.transactions.createTransfer({ type: 'transfer', amount: 100, fromAccountId: v.sbi.id, toAccountId: v.sbi.id, ...when('2026-11-03T08:00:00Z') });
    expect(self.ok || self.error.code).toBe('validation');
    const salary = await v.category('Salary');
    const wrongKind = await v.transactions.create({ type: 'expense', amount: 100, accountId: v.sbi.id, categoryId: salary, description: 'x', ...when('2026-11-03T08:00:00Z') });
    expect(wrongKind.ok || wrongKind.error.code).toBe('invariant');
    const floaty = await v.transactions.create({ type: 'expense', amount: 12.5, accountId: v.sbi.id, categoryId: v.food, description: 'x', ...when('2026-11-03T08:00:00Z') });
    expect(floaty.ok || floaty.error.code).toBe('validation');
    await v.accounts.setArchived(v.cash.id, true);
    const archived = await v.transactions.create({ type: 'expense', amount: 100, accountId: v.cash.id, categoryId: v.food, description: 'x', ...when('2026-11-03T08:00:00Z') });
    expect(archived.ok || archived.error.code).toBe('invariant');
  });

  it('opening balance corrections post an auditable adjustment instead of editing history', async () => {
    const v = await setup();
    const r = await v.accounts.correctOpeningBalance({ accountId: v.sbi.id, correctedOpeningBalance: 2600000 });
    expect(r.ok).toBe(true);
    const a = await balanceOf(v, v.sbi.id);
    expect(a.openingBalance).toBe(2500000);
    expect(a.calculated).toBe(2600000);
    const m = await v.summaries.periodSummary({ start: '2026-11-01' as never, end: '2026-11-30' as never });
    expect(m.income).toBe(0);
    const card = await v.accounts.correctOpeningBalance({ accountId: v.card.id, correctedOpeningBalance: 1000000 });
    expect(card.ok).toBe(true);
    expect((await balanceOf(v, v.card.id)).displayBalance).toBe(1000000);
  });

  it('entries dated before the opening date are history, not balance', async () => {
    const v = await setup();
    await v.transactions.create({ type: 'expense', amount: 1000, accountId: v.sbi.id, categoryId: v.food, description: 'Old', ...when('2026-10-20T08:00:00Z') });
    expect((await balanceOf(v, v.sbi.id)).calculated).toBe(2500000);
    expect((await v.summaries.periodSummary({ start: '2026-10-01' as never, end: '2026-10-31' as never })).expenses).toBe(1000);
  });

  it('searches by text, filters and paginates by keyset', async () => {
    const v = await setup();
    for (let i = 0; i < 7; i++)
      await v.transactions.create({ type: 'expense', amount: 1000 + i, accountId: v.sbi.id, categoryId: v.food, description: `Order ${i}`, reference: i === 3 ? 'UTR 9988 7766' : null, ...when(`2026-11-1${i}T08:00:00Z`) });
    const first = await v.transactions.search({}, null, 4);
    expect(first.items.map((i) => i.description)).toEqual(['Order 6', 'Order 5', 'Order 4', 'Order 3']);
    const second = await v.transactions.search({}, first.nextCursor, 4);
    expect(second.items.map((i) => i.description)).toEqual(['Order 2', 'Order 1', 'Order 0']);
    expect(second.nextCursor).toBeNull();
    expect((await v.transactions.search({ text: '99887766' }, null, 10)).items.map((i) => i.description)).toEqual(['Order 3']);
    expect((await v.transactions.search({ text: 'sbi sav' }, null, 10)).items).toHaveLength(7); // account name, case-insensitive
    expect((await v.transactions.search({ text: 'food & din' }, null, 10)).items).toHaveLength(7); // category name
    expect((await v.transactions.search({ text: 'hdfc' }, null, 10)).items).toHaveLength(0);
    expect((await v.transactions.search({ text: '100%' }, null, 10)).items).toHaveLength(0);
    expect((await v.transactions.search({ minAmount: p(1005) }, null, 10)).items).toHaveLength(2);
  });

  it('warns about possible duplicates within a day', async () => {
    const v = await setup();
    await v.transactions.create({ type: 'expense', amount: 45000, accountId: v.sbi.id, categoryId: v.food, description: 'Swiggy', ...when('2026-11-03T08:00:00Z') });
    const dupes = await v.transactions.possibleDuplicates({ type: 'expense', amount: p(45000), accountIds: [v.sbi.id], ...when('2026-11-04T07:00:00Z') });
    expect(dupes).toHaveLength(1);
    expect(await v.transactions.possibleDuplicates({ type: 'expense', amount: p(45000), accountIds: [v.sbi.id], ...when('2026-11-06T07:00:00Z') })).toHaveLength(0);
  });

  it('rolls back the whole unit of work on failure', async () => {
    const v = await setup();
    await expect(
      v.ctx.uow.run(async (r) => {
        await r.settings.set('privacy_mode', true, 1);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await v.ctx.repos.settings.get('privacy_mode')).toBeNull();
  });

  it('enforces unique account names and fixed categories', async () => {
    const v = await setup();
    const dup = await v.accounts.create({ name: 'sbi savings', kind: 'savings', openingBalance: 0, openingBalanceDate: '2026-11-01' });
    expect(dup.ok || dup.error.code).toBe('conflict');
    const uncategorised = (await v.catalog.listCategories('expense')).find((c) => c.name === 'Uncategorised')!;
    const arch = await v.catalog.setCategoryArchived(uncategorised.id, true);
    expect(arch.ok || arch.error.code).toBe('invariant');
    const sms = await v.catalog.setCollectionEnabled('sms', true);
    expect(sms.ok || sms.error.code).toBe('feature_unavailable');
  });

  it('emits change events only after a successful commit', async () => {
    const v = await setup();
    const seen: string[] = [];
    v.events.subscribe((t) => seen.push(...t));
    await v.transactions.create({ type: 'expense', amount: 0, accountId: v.sbi.id, categoryId: v.food, description: 'x', ...when('2026-11-03T08:00:00Z') });
    expect(seen).toEqual([]);
    await v.transactions.create({ type: 'expense', amount: 10, accountId: v.sbi.id, categoryId: v.food, description: 'x', ...when('2026-11-03T08:00:00Z') });
    expect(seen).toContain('transactions');
  });
});
