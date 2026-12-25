import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useSession } from '../../../app/state/session';
import { fakeNavigation, renderUi } from '../../../../test/renderUi';
import { makeVault, when } from '../../../../test/vaultHarness';
import { TransactionsScreen } from '../TransactionsScreen';

type MockListProps = { data: { key: string }[]; renderItem: (i: { item: unknown }) => unknown; ListHeaderComponent: unknown; ListEmptyComponent: unknown };

jest.mock('@shopify/flash-list', () => {
  /* eslint-disable @typescript-eslint/no-require-imports -- jest.mock factories must use require */
  const { createElement, Fragment } = require('react');
  const { View } = require('react-native');
  /* eslint-enable @typescript-eslint/no-require-imports */
  return {
    FlashList: (p: MockListProps) =>
      createElement(View, null, p.ListHeaderComponent, ...(p.data.length ? p.data.map((item) => createElement(Fragment, { key: item.key }, p.renderItem({ item }))) : [p.ListEmptyComponent])),
  };
});

it('keeps the totals card and blocks the old rows while a new filter loads', async () => {
  const v = await makeVault();
  v.clock.set(Date.parse('2026-11-20T10:00:00+05:30'));
  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  const a = await v.accounts.create({ name: 'HDFC', kind: 'savings', last4: '1111', openingBalance: 1000000, openingBalanceDate: '2026-09-01' });
  if (!a.ok) throw new Error('account');
  const categoryId = await v.category('Food & Dining');
  for (const [amount, description, iso] of [[5000, 'Lunch', '2026-11-10T08:00:00Z'], [7000, 'Dinner', '2026-11-12T08:00:00Z']] as const) {
    const t = await v.transactions.create({ type: 'expense', amount, accountId: a.value.id, categoryId, description, ...when(iso) });
    if (!t.ok) throw new Error(t.error.message);
  }
  const { nav, calls } = fakeNavigation();
  await renderUi(<TransactionsScreen navigation={nav} route={{ key: 'Transactions', name: 'Transactions' } as never} />);
  await waitFor(() => expect(screen.getByText('Lunch')).toBeTruthy(), { timeout: 5000 });
  // Only the totals add the two days up.
  expect(screen.getByText('₹120')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: /Lunch/ }));
  expect(calls).toHaveLength(1);

  jest.spyOn(v.transactions, 'search').mockReturnValue(new Promise(() => undefined));
  await fireEvent.press(screen.getByRole('button', { name: 'Expense' }));
  expect(screen.getAllByText('Income')).toHaveLength(2); // the filter chip and the totals card
  expect(screen.queryByText('₹120')).toBeNull();
  await fireEvent.press(screen.getByText('Lunch'));
  expect(calls).toHaveLength(1);
});
