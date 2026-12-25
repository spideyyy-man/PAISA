import { fireEvent, screen } from '@testing-library/react-native';
import { useSession } from '../../app/state/session';
import { asLocalDate } from '../../domain/dates/localDate';
import { fakeNavigation, renderUi } from '../../../test/renderUi';
import { makeVault, when } from '../../../test/vaultHarness';
import { CategoryReportScreen } from '../analytics/CategoryReportScreen';

const NOV = { start: asLocalDate('2026-11-01'), end: asLocalDate('2026-11-30') };

it('totals each day per category, marks highest and lowest, and lists the records', async () => {
  const v = await makeVault();
  v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
  const acc = await v.accounts.create({ name: 'SBI', kind: 'savings', openingBalance: 1000000, openingBalanceDate: '2026-11-01' });
  if (!acc.ok) throw new Error();
  const food = await v.category('Food & Dining');
  const add = (amount: number, description: string, at: string, status = 'completed') =>
    v.transactions.create({ type: 'expense', amount, accountId: acc.value.id, categoryId: food, description, status, ...when(at) });
  await add(10000, 'Tea', '2026-11-05T08:00:00Z');
  await add(30000, 'Dinner', '2026-11-10T08:00:00Z');
  await add(20000, 'Lunch', '2026-11-10T09:00:00Z');
  await add(99900, 'Not yet charged', '2026-11-12T08:00:00Z', 'pending');

  const r = await v.summaries.categoryReport(NOV, food);
  expect(r.total).toBe(60000);
  expect(r.days.map((d) => [d.date, d.amount, d.records.length])).toEqual([
    ['2026-11-12', 0, 1],
    ['2026-11-10', 50000, 2],
    ['2026-11-05', 10000, 1],
  ]);
  expect([r.highest, r.lowest]).toEqual(['2026-11-10', '2026-11-05']);
  expect((await v.summaries.categoryReport(NOV, null)).total).toBe(60000);

  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  await renderUi(<CategoryReportScreen navigation={fakeNavigation().nav} route={{ key: 'CategoryReport', name: 'CategoryReport' } as never} />);
  expect(await screen.findByText('Dinner')).toBeTruthy();
  expect(screen.getByText('Highest day · 10 Nov 2026')).toBeTruthy();
  expect(screen.getByText('Lowest day · 5 Nov 2026')).toBeTruthy();
});

it('draws only the first five records of a busy day until asked for the rest', async () => {
  const v = await makeVault();
  v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
  const acc = await v.accounts.create({ name: 'SBI', kind: 'savings', openingBalance: 1000000, openingBalanceDate: '2026-11-01' });
  if (!acc.ok) throw new Error();
  const food = await v.category('Food & Dining');
  for (let i = 0; i < 7; i++) await v.transactions.create({ type: 'expense', amount: 1000, accountId: acc.value.id, categoryId: food, description: `Tea ${i}`, ...when(`2026-11-05T08:0${i}:00Z`) });
  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  await renderUi(<CategoryReportScreen navigation={fakeNavigation().nav} route={{ key: 'CategoryReport', name: 'CategoryReport' } as never} />);
  const more = await screen.findByRole('button', { name: 'Show all 7' });
  expect(screen.getAllByText(/^Tea \d$/)).toHaveLength(5);
  await fireEvent.press(more);
  expect(screen.getAllByText(/^Tea \d$/)).toHaveLength(7);
});
