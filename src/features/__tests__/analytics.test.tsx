import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { usePreferences } from '../../app/state/preferences';
import { useSession } from '../../app/state/session';
import { asLocalDate, monthRange } from '../../domain/dates/localDate';
import { fakeNavigation, renderUi } from '../../../test/renderUi';
import { makeVault, when } from '../../../test/vaultHarness';
import { AnalyticsScreen } from '../analytics/AnalyticsScreen';
import { CategoryReportScreen } from '../analytics/CategoryReportScreen';

async function setup(now: string) {
  const v = await makeVault();
  v.clock.set(Date.parse(now));
  const acc = await v.accounts.create({ name: 'SBI', institution: 'SBI', last4: '1111', kind: 'savings', openingBalance: 5000000, openingBalanceDate: '2026-09-01' });
  if (!acc.ok) throw new Error('account');
  const accountId = acc.value.id;
  const add = async (type: 'expense' | 'income', amount: number, day: string, category: string, description = category) => {
    const r = await v.transactions.create({ type, amount, accountId, categoryId: await v.category(category), description, ...when(`${day}T08:00:00Z`) });
    if (!r.ok) throw new Error(r.error.message);
    return r.value.id;
  };
  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  const nav = fakeNavigation();
  const show = () => renderUi(<AnalyticsScreen navigation={nav.nav} route={{ key: 'Analytics', name: 'Analytics' } as never} />);
  return { v, accountId, add, nav, show };
}

const pick = async (field: RegExp, day: number, month = 10, year = 2026) => {
  const open = jest.spyOn(DateTimePickerAndroid, 'open').mockImplementation((o) => o.onValueChange?.({} as never, new Date(year, month, day)));
  await fireEvent.press(await screen.findByRole('button', { name: field }));
  open.mockRestore();
};

it('compares an unfinished month with the same days of the last one', async () => {
  const { v, add, show } = await setup('2026-12-05T06:30:00Z');
  await add('expense', 10000, '2026-11-03', 'Food & Dining');
  await add('expense', 90000, '2026-11-20', 'Food & Dining');
  await add('expense', 15000, '2026-12-02', 'Food & Dining');
  await add('expense', 70000, '2026-12-20', 'Food & Dining');

  const december = await v.summaries.analytics(monthRange(asLocalDate('2026-12-01')));
  // The payment dated later this month is in the total but not in the comparison.
  expect(december.ok && [december.value.metrics.expenses, december.value.expenseDelta, december.value.previous.expenses, december.value.previousRange.end]).toEqual([85000, 5000, 10000, '2026-11-05']);
  const november = await v.summaries.analytics(monthRange(asLocalDate('2026-11-01')));
  expect(november.ok && november.value.previousRange).toEqual(monthRange(asLocalDate('2026-10-01')));

  await show();
  expect(await screen.findByText('₹50 more than 1 Nov 2026 – 5 Nov 2026')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Next period', disabled: true })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Previous period' }));
  expect(await screen.findByText('Nothing recorded for 1 Oct 2026 – 31 Oct 2026')).toBeTruthy();
});

it('says which money is not in the totals and opens Pending', async () => {
  const { v, add, nav, show } = await setup('2026-11-20T06:30:00Z');
  await add('expense', 10000, '2026-11-03', 'Food & Dining');
  const out = await v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-SBIINB', rawText: 'Rs. 2000.00 withdrawn at ATM from A/c XX1111.', occurredAt: Date.parse('2026-11-20T05:00:00Z') });
  expect(out.ok).toBe(true);

  await show();
  await fireEvent.press(await screen.findByRole('button', { name: /^1 payment \(.*2,000 rupees.* out\) is not sorted yet/ }));
  expect(nav.calls).toContainEqual(['navigate', 'MainTabs', { screen: 'Pending' }]);
  const a = await v.summaries.analytics(monthRange(asLocalDate('2026-11-01')));
  expect(a.ok && [a.value.metrics.expenses, a.value.unclassified]).toEqual([10000, { count: 1, outgoing: 200000, incoming: 0 }]);
});

it('names captured money without an account, even when nothing else is recorded', async () => {
  const { v, show } = await setup('2026-11-20T06:30:00Z');
  await v.accounts.create({ name: 'HDFC', kind: 'savings', last4: '2222', openingBalance: 0, openingBalanceDate: '2026-09-01' });
  await v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-HDFCBK', rawText: 'Rs. 70.00 debited from your account to Metro. UPI Ref: 602222222222', occurredAt: Date.parse('2026-11-20T05:00:00Z') });
  expect((await v.pending.list()).map((p) => p.kind)).toEqual(['evidence']);
  await show();
  expect(await screen.findByRole('button', { name: /^1 payment \(.*70 rupees.* out\) is not sorted yet/ })).toBeTruthy();
  expect(screen.getByText('No data for this period')).toBeTruthy();
});

it('keeps the figures when a refresh fails', async () => {
  const { v, add, show } = await setup('2026-11-20T06:30:00Z');
  await add('expense', 10000, '2026-11-03', 'Groceries');
  await show();
  await screen.findByText('Spending by category');
  jest.spyOn(v.summaries, 'analytics').mockRejectedValueOnce(new Error('no'));
  await act(async () => v.events.emit('transactions'));
  await fireEvent.press(await screen.findByRole('button', { name: /^Could not refresh/ }));
  await waitFor(() => expect(screen.queryByText(/^Could not refresh/)).toBeNull());
  expect(screen.getByText('Spending by category')).toBeTruthy();
});

it('draws a month day by day, up to today', async () => {
  const { add, nav, show } = await setup('2026-11-20T06:30:00Z');
  await add('expense', 25000, '2026-11-17', 'Groceries');
  await show();
  await fireEvent.press(await screen.findByRole('button', { name: /^17 Nov 2026: income/ }));
  expect(nav.calls.at(-1)).toEqual(['navigate', 'MainTabs', expect.objectContaining({ screen: 'Transactions' })]);
  expect(screen.getByRole('button', { name: /^20 Nov 2026: income/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^21 Nov 2026: income/ })).toBeNull();
});

it('names and opens only the days of a month that the custom period covers', async () => {
  const { add, show } = await setup('2026-11-20T06:30:00Z');
  await add('expense', 10000, '2026-10-20', 'Groceries');
  await show();
  await fireEvent.press(screen.getByRole('button', { name: 'Custom period' }));
  await pick(/^From: /, 15, 9);
  await fireEvent.press(screen.getByRole('button', { name: 'Apply' }));
  expect(await screen.findByText('Nov 2026')).toBeTruthy();
  await fireEvent.press(await screen.findByText('15 Oct 2026 – 31 Oct 2026'));
  await waitFor(() => expect(screen.queryByText('Monthly history')).toBeNull());
  expect(screen.getByText('15 Oct 2026 – 31 Oct 2026')).toBeTruthy();
});

it('tells the years apart in a period longer than 12 months', async () => {
  const { add, show } = await setup('2026-11-20T06:30:00Z');
  await add('expense', 10000, '2026-11-03', 'Groceries');
  await show();
  await fireEvent.press(screen.getByRole('button', { name: 'Custom period' }));
  await pick(/^From: /, 1, 10, 2025);
  await fireEvent.press(screen.getByRole('button', { name: 'Apply' }));
  expect(await screen.findByText("Jan '26")).toBeTruthy();
  expect(screen.getByText("Nov '25")).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Nov 2025: income/ })).toBeTruthy();
});

it('lists a net refund, so the breakdown still adds up to Expenses', async () => {
  const { v, accountId, add, show } = await setup('2026-11-20T06:30:00Z');
  const shoes = await add('expense', 50000, '2026-10-10', 'Shopping');
  await add('expense', 20000, '2026-11-05', 'Groceries');
  const refund = await v.transactions.recordRefund({ amount: 30000, accountId, refundOfId: shoes, description: '', ...when('2026-11-06T08:00:00Z') });
  expect(refund.ok).toBe(true);

  const r = await v.summaries.analytics(monthRange(asLocalDate('2026-11-01')));
  if (!r.ok) throw new Error();
  expect(r.value.netRefunds.map((c) => [c.name, c.amount])).toEqual([['Shopping', -30000]]);
  expect([...r.value.spending, ...r.value.netRefunds].reduce((s, c) => s + c.amount, 0)).toBe(r.value.metrics.expenses);
  await show();
  expect(await screen.findByText('Net refund')).toBeTruthy();
});

it('groups the rest of the categories as Other, and hides every share with the amounts', async () => {
  const { add, show } = await setup('2026-11-20T06:30:00Z');
  for (const [i, name] of ['Food & Dining', 'Groceries', 'Transport', 'Fuel', 'Shopping', 'Entertainment', 'Uncategorised'].entries()) await add('expense', 80000 - i * 10000, '2026-11-05', name);
  await show();
  // 300 + 200 of 3,500.
  expect(await screen.findByLabelText(/^Other, 500 rupees.*14%/)).toBeTruthy();
  // The legend names the other five; the list names all of them.
  expect(screen.getAllByText(/% of spending/)).toHaveLength(2);
  await fireEvent.press(screen.getByRole('button', { name: 'View as list' }));
  expect(screen.getAllByText(/% of spending/)).toHaveLength(7);
  await fireEvent.press(screen.getByRole('button', { name: 'View charts' }));
  expect(screen.getByText('Spending vs previous period')).toBeTruthy();
  await act(async () => usePreferences.getState().set({ privacyMode: true }));
  expect(screen.queryByText(/%/)).toBeNull();
  expect(screen.queryByText('Spending vs previous period')).toBeNull();
});

it('shows money in and out in the list view, and returns to this week from this month', async () => {
  const { add, show } = await setup('2026-11-20T06:30:00Z');
  await add('income', 100000, '2026-11-17', 'Salary');
  await add('expense', 25000, '2026-11-17', 'Groceries');
  await show();
  await fireEvent.press(screen.getByRole('button', { name: 'Previous period' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Next period' }));
  await fireEvent.press(screen.getByRole('radio', { name: 'Week' }));
  expect(screen.getByText('16 Nov 2026 – 22 Nov 2026')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'View as list' }));
  expect(await screen.findByText('In ₹1,000 · Out ₹250')).toBeTruthy();
});

it('changes the custom period only on Apply, and names its days', async () => {
  const { add, nav, show } = await setup('2026-11-20T06:30:00Z');
  await add('expense', 25000, '2026-11-18', 'Groceries', 'Sharma Stores');
  await show();
  await fireEvent.press(screen.getByRole('button', { name: 'Custom period' }));
  await pick(/^From: /, 18);
  await fireEvent.press(screen.getByRole('button', { name: 'Close Custom period' }));
  expect(screen.getByText('Nov 2026')).toBeTruthy();

  await fireEvent.press(screen.getByRole('button', { name: 'Custom period' }));
  await pick(/^From: /, 18);
  await pick(/^To: /, 20);
  await fireEvent.press(screen.getByRole('button', { name: 'Apply' }));
  expect(await screen.findByText('18 Nov 2026 – 20 Nov 2026')).toBeTruthy();
  await waitFor(() => expect(screen.getByRole('button', { name: /^Wed: income/ })).toBeTruthy());
  expect(screen.getByRole('button', { name: /^Fri: income/ })).toBeTruthy();

  await fireEvent.press(screen.getByRole('button', { name: /^Sharma Stores/ }));
  expect(JSON.stringify(nav.calls.at(-1))).toContain('"payees":["Sharma Stores"]');
});

it('reports all income and includes archived accounts', async () => {
  const { v, accountId, add } = await setup('2026-11-20T06:30:00Z');
  await add('income', 100000, '2026-11-02', 'Salary');
  await add('expense', 25000, '2026-11-02', 'Groceries');
  const report = await v.summaries.categoryReport(monthRange(asLocalDate('2026-11-01')), null, null, 'income');
  expect([report.total, report.highest]).toEqual([100000, '2026-11-02']);
  await v.accounts.setArchived(accountId, true);

  await renderUi(<CategoryReportScreen navigation={fakeNavigation().nav} route={{ key: 'CategoryReport', name: 'CategoryReport' } as never} />);
  await screen.findByText('Spent in this month');
  await fireEvent.press(screen.getByRole('button', { name: /^Account/ }));
  expect(await screen.findByText('Archived')).toBeTruthy();
});
