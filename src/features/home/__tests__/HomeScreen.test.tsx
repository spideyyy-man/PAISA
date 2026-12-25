import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { paisaAndroid } from '../../../../modules/paisa-android';
import { usePreferences } from '../../../app/state/preferences';
import { useSession } from '../../../app/state/session';
import { fakeNavigation, renderUi } from '../../../../test/renderUi';
import { makeVault, when } from '../../../../test/vaultHarness';
import { captureStatusRow, HomeScreen } from '../HomeScreen';

async function mount() {
  const v = await makeVault();
  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  const nav = fakeNavigation();
  return { v, nav };
}

describe('HomeScreen (P-17)', () => {
  it('shows an honest empty state, not zeros, for a new vault', async () => {
    const { nav } = await mount();
    await renderUi(<HomeScreen navigation={nav.nav} route={{ key: 'Home', name: 'Home' } as never} />);
    expect(await screen.findByText('Add your first account')).toBeTruthy();
    expect(screen.queryByText('Net position · calculated')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Add account' }));
    expect(nav.calls).toContainEqual(['navigate', 'AccountForm']);
  });

  it('shows ledger-derived figures and excludes transfers from expenses', async () => {
    const { v, nav } = await mount();
    v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
    const sbi = await v.accounts.create({ name: 'SBI Savings', kind: 'savings', openingBalance: 2500000, openingBalanceDate: '2026-11-01' });
    const cash = await v.accounts.create({ name: 'Cash', kind: 'cash', openingBalance: 0, openingBalanceDate: '2026-11-01' });
    if (!sbi.ok || !cash.ok) throw new Error();
    await v.transactions.create({ type: 'expense', amount: 45000, accountId: sbi.value.id, categoryId: await v.category('Food & Dining'), description: 'Swiggy', ...when('2026-11-10T08:00:00Z') });
    await v.transactions.createTransfer({ type: 'cash_withdrawal', amount: 200000, fromAccountId: sbi.value.id, toAccountId: cash.value.id, ...when('2026-11-11T08:00:00Z') });

    await renderUi(<HomeScreen navigation={nav.nav} route={{ key: 'Home', name: 'Home' } as never} />);
    await waitFor(() => expect(screen.getByText('Net position · calculated')).toBeTruthy());
    // Net position = 25,000 − 450 (the withdrawal only moves money between own accounts).
    expect(screen.getAllByText('₹24,550.00').length).toBeGreaterThan(0);
    // The month line on top, the Expenses card and the donut show ₹450; the ₹2,000 withdrawal is not spending.
    expect(screen.getAllByText('₹450')).toHaveLength(3);
    expect(screen.queryByText('₹2,450')).toBeNull();
    expect(screen.getByText('Swiggy')).toBeTruthy();
    expect(screen.getByText('Cash withdrawal')).toBeTruthy();
  });
});

const route = { key: 'Home', name: 'Home' } as never;

/** One account and ₹450 of food on 10 Nov, seen on 20 Nov at noon. */
async function withSpending() {
  const { v, nav } = await mount();
  v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
  const sbi = await v.accounts.create({ name: 'SBI Savings', kind: 'savings', last4: '1111', openingBalance: 2500000, openingBalanceDate: '2026-11-01' });
  if (!sbi.ok) throw new Error();
  const food = await v.category('Food & Dining');
  const spend = (amount: number, iso = '2026-11-10T08:00:00Z', categoryId = food) => v.transactions.create({ type: 'expense', amount, accountId: sbi.value.id, categoryId, description: 'Swiggy', ...when(iso) });
  await spend(45000);
  return { v, nav, sbi: sbi.value, food, spend };
}

describe('Home: what a user relies on', () => {
  afterEach(() => jest.restoreAllMocks());

  it('leads with today and opens the payments behind it', async () => {
    const { nav, spend } = await withSpending();
    await spend(12300, '2026-11-20T05:00:00Z');
    await renderUi(<HomeScreen navigation={nav.nav} route={route} />);
    await fireEvent.press(await screen.findByRole('button', { name: /^Spent today/ }));
    expect(screen.getByText('₹123')).toBeTruthy();
    expect(nav.calls.at(-1)).toEqual(['navigate', 'MainTabs', { screen: 'Transactions', params: expect.objectContaining({ filters: { range: { start: '2026-11-20', end: '2026-11-20' }, types: ['expense', 'refund'], label: 'Expenses' } }) }]);
  });

  it('says how much captured money is not in the total, and masks it', async () => {
    const { v, nav } = await withSpending();
    await v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-HDFCBK', rawText: 'Rs. 250.00 debited from A/c XX1111 to Zomato. UPI Ref: 601111111111', occurredAt: Date.parse('2026-11-20T05:00:00Z') });
    await renderUi(<HomeScreen navigation={nav.nav} route={route} />);
    expect((await screen.findAllByText('+ ₹250 waiting, not counted')).length).toBeGreaterThan(0);
    expect(screen.getByText('payment to check')).toBeTruthy();
    // Today's figure carries its own note, and the month under it does not repeat it.
    expect(screen.getAllByText('+ ₹250 waiting, not counted')).toHaveLength(2);
    expect(screen.getByRole('button', { name: /^Spent today, [^.]*\. \+ ₹250 waiting, not counted\. This month/ })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Hide amounts' }));
    await waitFor(() => expect(screen.getAllByText('+ ₹ •••• waiting, not counted').length).toBeGreaterThan(0));
    expect(screen.queryByText(/₹250/)).toBeNull();
  });

  it('keeps the figures when one part cannot load, and when a later refresh fails', async () => {
    const { v, nav } = await withSpending();
    jest.spyOn(v.pending, 'list').mockRejectedValue(new Error('locked'));
    await renderUi(<HomeScreen navigation={nav.nav} route={route} />);
    expect(await screen.findByText('Net position · calculated')).toBeTruthy();
    expect(screen.getByText(/Some of Home could not load/)).toBeTruthy();
    jest.spyOn(v.summaries, 'dashboard').mockRejectedValue(new Error('disk'));
    await act(async () => v.events.emit('settings'));
    expect(await screen.findByText(/Could not refresh/)).toBeTruthy();
    expect(screen.getByText('Net position · calculated')).toBeTruthy();
  });

  it('moves to the new month when the app comes back', async () => {
    const { v, nav } = await withSpending();
    jest.mocked(AppState.addEventListener).mockClear();
    await renderUi(<HomeScreen navigation={nav.nav} route={route} />);
    expect(await screen.findByText('Nov 2026')).toBeTruthy();
    v.clock.set(Date.parse('2026-12-01T06:30:00Z'));
    await act(async () => {
      for (const [event, listener] of jest.mocked(AppState.addEventListener).mock.calls) if (event === 'change') (listener as (s: string) => void)('active');
    });
    expect(await screen.findByText('Dec 2026')).toBeTruthy();
  });

  it('takes in a payment caught while Paisa is open, and leaves the pop-up alone in the background', async () => {
    const { v, nav } = await withSpending();
    let caught = () => undefined as void;
    jest.spyOn(paisaAndroid, 'addCaptureListener').mockImplementation((l) => {
      caught = l;
      return () => undefined;
    });
    const drain = jest.spyOn(v.reminders, 'drainNativeNotifications').mockResolvedValue(0);
    await renderUi(<HomeScreen navigation={nav.nav} route={route} />);
    await screen.findByText('Net position · calculated');
    expect(drain).toHaveBeenCalledTimes(1);
    AppState.currentState = 'background';
    await act(async () => caught());
    expect(drain).toHaveBeenCalledTimes(1);
    AppState.currentState = 'active';
    await act(async () => caught());
    expect(drain).toHaveBeenCalledTimes(2);
  });

  it('warns about blocked notifications only while Paisa is meant to catch payments', async () => {
    const { v, nav } = await withSpending();
    jest.spyOn(paisaAndroid, 'isAvailable').mockReturnValue(true);
    jest.spyOn(paisaAndroid, 'canNotifyUser').mockResolvedValue(false);
    jest.spyOn(paisaAndroid, 'isSmsCaptureAvailable').mockResolvedValue(true);
    await renderUi(<HomeScreen navigation={nav.nav} route={route} />);
    expect(await screen.findByRole('button', { name: /Bank SMS: off/ })).toBeTruthy();
    expect(screen.queryByText(/Notifications are off/)).toBeNull();
    await v.ctx.repos.collection.setEnabled('sms', true, v.clock.now());
    await act(async () => v.events.emit('collection'));
    expect(await screen.findByText(/Notifications are off/)).toBeTruthy();
  });

  it('says so when Android stays disconnected, but only after a second look', async () => {
    const { v, nav } = await withSpending();
    await v.ctx.repos.collection.setEnabled('notification', true, v.clock.now());
    jest.spyOn(paisaAndroid, 'isNotificationCaptureAvailable').mockResolvedValue(true);
    jest.spyOn(paisaAndroid, 'isNotificationAccessEnabled').mockResolvedValue(true);
    jest.spyOn(paisaAndroid, 'getNotificationSpoolHealth').mockResolvedValue({ pending: 0, quarantined: 0, overflowDropped: 0, failed: 0, connected: false });
    await renderUi(<HomeScreen navigation={nav.nav} route={route} />);
    expect(await screen.findByText('Payment alerts: on · nothing captured yet')).toBeTruthy();
    expect(await screen.findByText(/^Payment alerts: Android has disconnected Paisa/, {}, { timeout: 4500 })).toBeTruthy();
  });

  it('opens the account that still needs reconciling, and can be put off for the day', async () => {
    const { v, nav, sbi } = await withSpending();
    await renderUi(<HomeScreen navigation={nav.nav} route={route} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Reconcile today: SBI Savings' }));
    expect(nav.calls).toContainEqual(['navigate', 'Reconcile', { accountId: sbi.id }]);
    const snooze = jest.spyOn(v.reminders, 'snoozeToday').mockRejectedValueOnce(new Error('disk'));
    await fireEvent.press(screen.getByRole('button', { name: 'Not today' }));
    expect(await screen.findByText('Could not hide this reminder. Try again.')).toBeTruthy();
    snooze.mockRestore();
    await fireEvent.press(screen.getByRole('button', { name: 'Not today' }));
    await waitFor(() => expect(screen.queryByText(/^Reconcile today/)).toBeNull());
    expect((await v.reminders.getSettings()).snoozedUntilDate).toBe('2026-11-20');
  });

  it.each([
    [35500, '₹95 left'],
    [36000, '₹90 left · nearly used'],
    [45000, 'Fully used'],
    [45100, '₹1 over budget'],
  ])('a ₹450 budget with %i paise spent says %s', async (total, text) => {
    const { v, nav } = await mount();
    v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
    const a = await v.accounts.create({ name: 'SBI', kind: 'savings', openingBalance: 2500000, openingBalanceDate: '2026-11-01' });
    const food = await v.category('Food & Dining');
    if (!a.ok) throw new Error();
    await v.transactions.create({ type: 'expense', amount: total, accountId: a.value.id, categoryId: food, description: 'x', ...when('2026-11-10T08:00:00Z') });
    await v.budgets.setLimit(food, 45000 as never);
    await renderUi(<HomeScreen navigation={nav.nav} route={route} />);
    expect(await screen.findByText(text)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /^Food & Dining budget/ }));
    expect(nav.calls.at(-1)).toEqual(['navigate', 'MainTabs', { screen: 'Transactions', params: expect.objectContaining({ filters: expect.objectContaining({ categoryIds: [food] }) }) }]);
    await act(async () => usePreferences.getState().set({ privacyMode: true }));
    expect(screen.queryByText(/left|over budget|Fully used/)).toBeNull();
  });

  it('opens and closes a long budget list', async () => {
    const { v, nav } = await withSpending();
    for (const c of ['Food & Dining', 'Groceries', 'Transport', 'Fuel', 'Shopping']) await v.budgets.setLimit(await v.category(c), 100000 as never);
    await renderUi(<HomeScreen navigation={nav.nav} route={route} />);
    const shown = () => screen.getAllByRole('button', { name: / budget: spent/ }).length;
    await fireEvent.press(await screen.findByRole('button', { name: 'Show all 5 budgets' }));
    expect(shown()).toBe(5);
    await fireEvent.press(screen.getByRole('button', { name: 'Show fewer' }));
    expect(shown()).toBe(4);
  });

  it('points a new user to the first payment instead of showing zeros', async () => {
    const { v, nav } = await mount();
    await v.accounts.create({ name: 'SBI', kind: 'savings', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    await renderUi(<HomeScreen navigation={nav.nav} route={route} />);
    expect(await screen.findByText('Record your first payment')).toBeTruthy();
    expect(screen.queryByText('Net cash flow')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Expense' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Record payments automatically' }));
    expect(nav.calls).toContainEqual(['navigate', 'Collection']);
  });
});

describe('captureStatusRow', () => {
  it('never says a source is on from capability or permission alone', () => {
    expect(captureStatusRow('bell', 'Payment alerts', { enabled: false, lastSuccessAt: null, lastErrorAt: null }, true)).toEqual({ icon: 'bell', live: false, text: 'Payment alerts: off' });
    expect(captureStatusRow('bell', 'Payment alerts', { enabled: true, lastSuccessAt: null, lastErrorAt: null }, false)).toMatchObject({ live: false, problem: true });
    expect(captureStatusRow('bell', 'Payment alerts', { enabled: true, lastSuccessAt: null, lastErrorAt: null }, null).problem).toBeUndefined();
    expect(captureStatusRow('bell', 'Payment alerts', { enabled: true, lastSuccessAt: null, lastErrorAt: null }, false).text).toMatch(/Android access is missing/);
    expect(captureStatusRow('bell', 'Payment alerts', { enabled: true, lastSuccessAt: null, lastErrorAt: null }, true).text).toBe('Payment alerts: on · nothing captured yet');
    expect(captureStatusRow('message-square', 'Bank SMS', { enabled: true, lastSuccessAt: Date.parse('2026-11-20T06:30:00Z'), lastErrorAt: null }, true).text).toBe('Bank SMS: on · last captured 20 Nov 2026');
    expect(captureStatusRow('message-square', 'Bank SMS', undefined, true).live).toBe(false);
  });

  it('shows a source that failed after its last success as a problem', () => {
    const row = (lastSuccessAt: number | null, lastErrorAt: number) => captureStatusRow('message-square', 'Bank SMS', { enabled: true, lastSuccessAt, lastErrorAt }, true);
    expect(row(1000, 2000)).toMatchObject({ live: false, problem: true, text: 'Bank SMS: last payment could not be saved' });
    expect(row(null, 2000).problem).toBe(true);
    expect(row(2000, 1000).live).toBe(true);
  });
});
