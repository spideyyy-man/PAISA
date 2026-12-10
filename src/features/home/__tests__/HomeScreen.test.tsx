import { fireEvent, screen, waitFor } from '@testing-library/react-native';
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
    // Expenses metric and spending donut both show ₹450; the ₹2,000 withdrawal is not spending.
    expect(screen.getAllByText('₹450')).toHaveLength(2);
    expect(screen.queryByText('₹2,450')).toBeNull();
    expect(screen.getByText('Swiggy')).toBeTruthy();
    expect(screen.getByText('Cash withdrawal')).toBeTruthy();
  });
});

describe('captureStatusRow', () => {
  it('never says a source is on from capability or permission alone', () => {
    expect(captureStatusRow('bell', 'Payment alerts', { enabled: false, lastSuccessAt: null }, true)).toEqual({ icon: 'bell', live: false, text: 'Payment alerts: off' });
    expect(captureStatusRow('bell', 'Payment alerts', { enabled: true, lastSuccessAt: null }, false).live).toBe(false);
    expect(captureStatusRow('bell', 'Payment alerts', { enabled: true, lastSuccessAt: null }, false).text).toMatch(/Android access is missing/);
    expect(captureStatusRow('bell', 'Payment alerts', { enabled: true, lastSuccessAt: null }, true).text).toBe('Payment alerts: on · nothing captured yet');
    expect(captureStatusRow('message-square', 'Bank SMS', { enabled: true, lastSuccessAt: Date.parse('2026-11-20T06:30:00Z') }, true).text).toMatch(/^Bank SMS: on · last captured /);
    expect(captureStatusRow('message-square', 'Bank SMS', undefined, true).live).toBe(false);
  });
});
