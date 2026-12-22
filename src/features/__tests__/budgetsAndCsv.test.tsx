import { exportTransactionsCsv } from '../../application/use-cases/exportCsv';
import type { Paise } from '../../domain/money/paise';
import { makeVault, when } from '../../../test/vaultHarness';

it('tracks a monthly limit against category spend, exports formula-safe CSV, and removes the limit', async () => {
  const v = await makeVault();
  v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
  const a = await v.accounts.create({ name: 'A', kind: 'savings', openingBalance: 100000, openingBalanceDate: '2026-10-01' });
  if (!a.ok) throw new Error('setup');
  const food = await v.category('Food & Dining');
  expect((await v.budgets.setLimit(food, 0 as Paise)).ok).toBe(false);
  expect((await v.budgets.setLimit(food, 40000 as Paise)).ok).toBe(true);
  const spend = (amount: number, at: string, description: string) =>
    v.transactions.create({ type: 'expense', amount, accountId: a.value.id, categoryId: food, description, ...when(at) });
  await spend(45000, '2026-11-03T08:00:00Z', '=HYPERLINK("x")');
  await spend(999, '2026-10-03T08:00:00Z', 'last month');

  expect(await v.budgets.currentMonth()).toMatchObject([{ categoryId: food, limit: 40000, spent: 45000 }]);

  const { csv, count } = await exportTransactionsCsv(v.transactions);
  expect(count).toBe(2);
  expect(csv).toContain(',-450,');
  expect(csv).toContain(`"'=HYPERLINK(""x"")"`);

  await v.budgets.setLimit(food, null);
  expect(await v.budgets.currentMonth()).toEqual([]);
});
