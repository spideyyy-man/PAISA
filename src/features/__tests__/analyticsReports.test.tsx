import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { BackHandler } from 'react-native';
import { useSession } from '../../app/state/session';
import { fakeNavigation, renderUi } from '../../../test/renderUi';
import { makeVault, when } from '../../../test/vaultHarness';
import { AnalyticsScreen } from '../analytics/AnalyticsScreen';
import { CategoryReportScreen } from '../analytics/CategoryReportScreen';

afterEach(() => jest.restoreAllMocks());

async function setup() {
  const v = await makeVault();
  v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
  const acc = await v.accounts.create({ name: 'SBI', kind: 'savings', last4: '1111', openingBalance: 5000000, openingBalanceDate: '2026-01-01' });
  if (!acc.ok) throw new Error('account');
  const spend = async (description: string, day: string) => {
    const r = await v.transactions.create({ type: 'expense', amount: 10000, accountId: acc.value.id, categoryId: await v.category('Groceries'), description, ...when(`${day}T08:00:00Z`) });
    if (!r.ok) throw new Error(r.error.message);
  };
  await spend('Sharma Stores', '2026-11-03');
  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  const nav = fakeNavigation();
  return {
    v, spend, nav,
    analytics: () => renderUi(<AnalyticsScreen navigation={nav.nav} route={{ key: 'Analytics', name: 'Analytics' } as never} />),
    history: () => renderUi(<CategoryReportScreen navigation={nav.nav} route={{ key: 'CategoryReport', name: 'CategoryReport' } as never} />),
  };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const YEAR = 'Dec 2025 – Nov 2026';

it('returns from an opened month to the period it was opened from, by button or Android Back', async () => {
  let back: (() => boolean | null | undefined) | undefined;
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_e, handler) => {
    back = handler as typeof back;
    return { remove: () => (back = undefined) } as never;
  });
  const { spend, analytics } = await setup();
  await spend('Old Shop', '2026-03-10');
  await analytics();
  await fireEvent.press(screen.getByRole('radio', { name: '12M' }));
  const openMarch = async () => {
    await fireEvent.press(await screen.findByRole('button', { name: /^Mar 2026: income/ }));
    expect(screen.queryByText(YEAR)).toBeNull();
  };
  await openMarch();
  await fireEvent.press(button(`Back to ${YEAR}`));
  expect(screen.getByText(YEAR)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();

  await openMarch();
  await act(async () => void expect(back?.()).toBe(true));
  expect(screen.getByText(YEAR)).toBeTruthy();

  await openMarch();
  await fireEvent.press(button('Previous period'));
  expect(screen.queryByRole('button', { name: /^Back to/ })).toBeNull();
});

it('opens transactions with a way back, and keeps tapping to charts with room for it', async () => {
  const { nav, analytics } = await setup();
  await analytics();
  await fireEvent.press(await screen.findByRole('button', { name: /^Expenses/ }));
  expect(nav.calls.at(-1)).toMatchObject(['navigate', 'MainTabs', { params: { filters: { label: 'Expenses', from: 'Analytics' } } }]);
  const point = () => screen.queryByRole('button', { name: /^Nov 2026: (?!income)/ });
  await fireEvent.press(screen.getByRole('radio', { name: '3M' }));
  await waitFor(() => expect(point()).toBeTruthy());
  await fireEvent.press(screen.getByRole('radio', { name: '12M' }));
  await waitFor(() => expect(point()).toBeNull());
  expect(screen.getByRole('button', { name: /^Nov 2026: income/ })).toBeTruthy();
});

it('says when unsorted payments could not be checked, and tries again', async () => {
  const { v, analytics } = await setup();
  jest.spyOn(v.pending, 'list').mockRejectedValueOnce(new Error('no'));
  await analytics();
  await fireEvent.press(await screen.findByRole('button', { name: /^Could not check for payments/ }));
  await waitFor(() => expect(screen.queryByText(/^Could not check for payments/)).toBeNull());
  expect(screen.getByText('Spending by category')).toBeTruthy();
});

it('History keeps the last report and the chosen category while another period loads or fails', async () => {
  const { v, history } = await setup();
  await history();
  await screen.findByText('Sharma Stores');
  await fireEvent.press(button('Category: All spending'));
  await fireEvent.press(await screen.findByRole('button', { name: 'Groceries' }));
  await waitFor(() => expect(button('Category: Groceries')).toBeTruthy());
  await screen.findByText('Sharma Stores');

  let fail: (e: Error) => void = () => undefined;
  jest.spyOn(v.summaries, 'categoryReport').mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
  await fireEvent.press(button('Previous month'));
  expect(screen.getByText('Sharma Stores')).toBeTruthy();
  expect(button('Category: Groceries')).toBeTruthy();
  await act(async () => fail(new Error('Report failed.')));
  // Another month's figures must not stand in for the one that failed.
  expect(await screen.findByText('Report failed.')).toBeTruthy();
  expect(screen.queryByText('Sharma Stores')).toBeNull();
  expect(button('Category: Groceries')).toBeTruthy();
});

it('History names the unsorted money that its totals leave out', async () => {
  const { v, nav, history } = await setup();
  const out = await v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-SBIINB', rawText: 'Rs. 2000.00 withdrawn at ATM from A/c XX1111.', occurredAt: Date.parse('2026-11-20T05:00:00Z') });
  expect(out.ok).toBe(true);
  await history();
  await fireEvent.press(await screen.findByRole('button', { name: /^1 payment \(.*2,000 rupees.* out\) is not sorted yet/ }));
  expect(nav.calls).toContainEqual(['popTo', 'MainTabs', { screen: 'Pending' }]);
  await fireEvent.press(button('Category: All spending'));
  await fireEvent.press(await screen.findByRole('button', { name: 'All income' }));
  await waitFor(() => expect(screen.queryByText(/not sorted yet/)).toBeNull());
});
