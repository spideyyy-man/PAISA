import { addDays, type LocalDate } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import type { Transaction } from '../../domain/transactions/transaction';
import { makeVault } from '../../../test/vaultHarness';

/** W4: analytics, dashboard and list stay fast on 10k+ rows (better-sqlite3 in Node; a device is slower, so budgets are generous). */
describe('performance on 10k transactions', () => {
  it('dashboard, 12-month analytics, search and account flows', async () => {
    const v = await makeVault();
    const accounts = await Promise.all(
      ['A', 'B', 'C'].map((n) => v.accounts.create({ name: n, kind: 'savings', openingBalance: 100_000_000, openingBalanceDate: '2025-01-01' })),
    );
    const ids = accounts.map((a) => (a.ok ? a.value.id : ''));
    const cats = (await v.ctx.repos.categories.list({ kind: 'expense' })).map((c) => c.id);
    const income = (await v.ctx.repos.categories.list({ kind: 'income' }))[0]!.id;
    const N = 10_000;
    let expected = 0;
    await v.ctx.uow.run(async (r) => {
      for (let i = 0; i < N; i++) {
        const localDate = addDays('2025-12-01' as LocalDate, i % 365);
        const isIncome = i % 10 === 0;
        const amount = (100 + (i % 500)) as Paise;
        const acct = ids[i % 3]!;
        if (acct === ids[0] && !isIncome && localDate >= '2026-01-01' && localDate <= '2026-11-30') expected += amount;
        const t: Transaction = {
          id: v.ctx.ids.uuid(), type: isIncome ? 'income' : 'expense', status: 'completed', amount, occurredAt: Date.parse(`${localDate}T06:00:00Z`), tzOffsetMin: 330,
          localDate, description: `Row ${i}`, categoryId: isIncome ? income : cats[i % cats.length]!, notes: null, reference: null, refundOfId: null, parentId: null,
          adjustmentReason: null, source: 'manual', importBatchId: null, needsReview: false, deletedAt: null, deletedReason: null, createdAt: 0, updatedAt: 0,
        };
        await r.transactions.insert(t, [{ id: v.ctx.ids.uuid(), transactionId: t.id, accountId: acct, amount: (isIncome ? amount : -amount) as Paise }]);
      }
    });

    const time = async <T,>(fn: () => Promise<T>) => {
      const t0 = Date.now();
      const out = await fn();
      return { out, ms: Date.now() - t0 };
    };
    const range = { start: '2026-01-01' as LocalDate, end: '2026-11-30' as LocalDate };
    const analytics = await time(() => v.summaries.analytics(range));
    const dash = await time(() => v.summaries.dashboard());
    const page = await time(() => v.transactions.search({ text: 'row 99' }, null, 50));

    expect(analytics.out.ok && analytics.out.value.months).toHaveLength(11);
    expect(analytics.out.ok && analytics.out.value.accounts.find((a) => a.accountId === ids[0])!.outflow).toBe(expected);
    expect(dash.out.ok).toBe(true);
    expect(page.out.items.length).toBeGreaterThan(0);
    for (const [name, ms] of [['analytics', analytics.ms], ['dashboard', dash.ms], ['search', page.ms]] as const) {
      console.log(`${name}: ${ms} ms`);
      expect(ms).toBeLessThan(5000);
    }
  });
});
