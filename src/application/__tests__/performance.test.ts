import { addDays, type LocalDate } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import type { Transaction } from '../../domain/transactions/transaction';
import { makeVault } from '../../../test/vaultHarness';

// PAISA_PERF_SIZES=1000,10000,50000,100000 for the full measurement; the default keeps the suite quick.
const SIZES: number[] = String(process.env.PAISA_PERF_SIZES ?? '10000').split(',').map(Number);

/** W4: analytics, dashboard and list stay fast on 10k+ rows (better-sqlite3 in Node; a device is slower, so budgets are generous). */
for (const N of SIZES) describe(`performance on ${N} transactions`, () => {
  it('dashboard, 12-month analytics, search and account flows', async () => {
    const v = await makeVault();
    const accounts = await Promise.all(
      ['A', 'B', 'C'].map((n) => v.accounts.create({ name: n, kind: 'savings', openingBalance: 100_000_000, openingBalanceDate: '2025-01-01' })),
    );
    const ids = accounts.map((a) => (a.ok ? a.value.id : ''));
    const cats = (await v.ctx.repos.categories.list({ kind: 'expense' })).map((c) => c.id);
    const income = (await v.ctx.repos.categories.list({ kind: 'income' }))[0]!.id;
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

    const day = '2026-06-15' as LocalDate;
    const match = await time(() => v.ctx.repos.imports.matchPool({ accountId: ids[0]!, amount: 300 as Paise, localDate: day }));
    const balances = await time(() => v.ctx.repos.accounts.balances(day));
    const plan = await v.db.all<{ detail: string }>(
      "EXPLAIN QUERY PLAN SELECT t.id FROM transactions t WHERE t.deleted_at IS NULL AND t.amount_paise = 300 AND t.occurred_local_date BETWEEN '2026-06-12' AND '2026-06-18' AND t.status NOT IN ('failed','reversed')",
    );
    const heapMb = Math.round(process.memoryUsage().heapUsed / 1e6);
    process.stdout.write(`PERF n=${N} analytics=${analytics.ms} dashboard=${dash.ms} search=${page.ms} match=${match.ms} balances=${balances.ms} heapMB=${heapMb} plan=${plan.map((p) => p.detail).join('; ')}
`);

    expect(analytics.out.ok && analytics.out.value.months).toHaveLength(11);
    expect(analytics.out.ok && analytics.out.value.accounts.find((a) => a.accountId === ids[0])!.outflow).toBe(expected);
    expect(dash.out.ok).toBe(true);
    expect(page.out.items.length).toBeGreaterThan(0);
    for (const [name, ms] of [['analytics', analytics.ms], ['dashboard', dash.ms], ['search', page.ms]] as const) {
      if (N <= 10_000) expect({ name, slow: ms >= 5000 }).toEqual({ name, slow: false });
    }
  }, 1_200_000);
});
