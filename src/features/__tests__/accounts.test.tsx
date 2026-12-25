import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useSession } from '../../app/state/session';
import type { ReconciliationSummary } from '../../application/ports/repositories';
import { recordReconciliation } from '../../application/use-cases/reconciliation';
import type { LocalDate } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import { fakeNavigation, renderUi } from '../../../test/renderUi';
import { makeVault, when } from '../../../test/vaultHarness';
import { AccountDetailsScreen } from '../accounts/AccountDetailsScreen';
import { AccountFormScreen } from '../accounts/AccountFormScreen';
import { AccountsScreen } from '../accounts/AccountsScreen';
import { PaymentSourcesScreen } from '../accounts/PaymentSourcesScreen';
import { ReconcileScreen } from '../accounts/ReconcileScreen';
import { reconciliationLabel } from '../accounts/reconciliationLabel';

let mockParams: { id?: string } | undefined;
const mockGoBack = jest.fn();
const mockNavigate = jest.fn();
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ goBack: mockGoBack, navigate: mockNavigate }),
  useRoute: () => ({ params: mockParams }),
  usePreventRemove: () => undefined,
}));

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const slow = { timeout: 3000 };

async function setup() {
  mockParams = undefined;
  const v = await makeVault();
  v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  const add = async (name: string, extra: object = {}) => {
    const a = await v.accounts.create({ name, kind: 'savings', openingBalance: 100000, openingBalanceDate: '2026-11-01', ...extra });
    if (!a.ok) throw new Error(a.error.message);
    return a.value.id;
  };
  return { v, add };
}

const reconcile = (accountId: string) => <ReconcileScreen navigation={fakeNavigation().nav} route={{ key: 'Reconcile', name: 'Reconcile', params: { accountId } } as never} />;
const details = (id: string) => <AccountDetailsScreen navigation={fakeNavigation().nav} route={{ key: 'AccountDetails', name: 'AccountDetails', params: { id } } as never} />;

describe('Reconcile', () => {
  it('announces a difference, and "Check again" closes it after the missing payment is added', async () => {
    const { v, add } = await setup();
    const id = await add('SBI');
    const u = await renderUi(reconcile(id));
    await fireEvent.changeText(await screen.findByLabelText('Statement balance (₹)'), '900');
    await press('Compare balance');
    expect(await screen.findByText('SBI: difference of ₹100.00 on 20 Nov 2026. Resolve it below.', {}, slow)).toBeTruthy();
    expect(screen.getByText('Your statement shows less money than Paisa.')).toBeTruthy();

    await v.transactions.create({ type: 'expense', amount: 10000, accountId: id, categoryId: await v.category('Transport'), description: 'Bus', ...when('2026-11-19T08:00:00Z') });
    await press('Check again');
    expect(await screen.findByText(/^SBI matched to the rupee/, {}, slow)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Open balance differences')).toBeNull(), slow);
    await u.unmount();
  });

  it('asks before recording an adjustment', async () => {
    const { v, add } = await setup();
    const id = await add('SBI');
    await v.reconciliation.reconcile({ accountId: id, statementDate: '2026-11-18', statementBalance: 90000 });
    const calculated = async () => {
      const a = await v.accounts.get(id);
      return a.ok && a.value.calculated;
    };
    const u = await renderUi(reconcile(id));
    await fireEvent.press(await screen.findByRole('button', { name: 'Record adjustment' }));
    expect(screen.getByText(/from ₹1,000\.00 to ₹900\.00/)).toBeTruthy();
    expect(await calculated()).toBe(100000);
    await press('Record');
    await waitFor(async () => expect(await calculated()).toBe(90000), slow);
    expect(await screen.findByText('Adjustment recorded. The balance now matches your statement.', {}, slow)).toBeTruthy();
    await u.unmount();
  });

  it('shows card figures as what is owed and says why an accepted difference failed to save', async () => {
    const { v, add } = await setup();
    const id = await add('Card', { kind: 'credit_card', openingBalance: 400000 });
    await v.reconciliation.reconcile({ accountId: id, statementDate: '2026-11-18', statementBalance: 500000 });
    v.reconciliation.acceptDifference = () => Promise.reject(new Error('Disk is full.'));
    const u = await renderUi(reconcile(id));
    expect(await screen.findByText('Your statement shows more owed than Paisa.')).toBeTruthy();
    expect(screen.queryByText('−₹4,000.00')).toBeNull();
    await press('Accept with note');
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Fee');
    await press('Save note & accept');
    expect(await screen.findByText('Disk is full.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save note & accept', busy: false })).toBeTruthy();
    await u.unmount();
  });
});

describe('Reconcile messages', () => {
  it('drops an old error once a new comparison works', async () => {
    const { v, add } = await setup();
    const id = await add('SBI');
    await v.reconciliation.reconcile({ accountId: id, statementDate: '2026-11-18', statementBalance: 90000 });
    v.reconciliation.resolveWithAdjustment = () => Promise.reject(new Error('Your records changed.'));
    const u = await renderUi(reconcile(id));
    await fireEvent.press(await screen.findByRole('button', { name: 'Record adjustment' }));
    await press('Record');
    expect(await screen.findByText('Your records changed.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Statement balance (₹)'), '1000');
    await press('Compare balance');
    expect(await screen.findByText(/^SBI matched to the rupee/, {}, slow)).toBeTruthy();
    expect(screen.queryByText('Your records changed.')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Statement balance (₹)'), '');
    await press('Compare balance');
    await waitFor(() => expect(screen.queryByText(/matched to the rupee/)).toBeNull());
    await u.unmount();
  });
});

describe('Older statements', () => {
  it('shows the difference of an older imported statement, without an adjustment, and opens it again from the history', async () => {
    const { v, add } = await setup();
    const id = await add('SBI');
    await v.reconciliation.reconcile({ accountId: id, statementDate: '2026-11-18', statementBalance: 100000 });
    v.clock.advance(1000);
    const account = await v.accounts.get(id);
    if (!account.ok) throw new Error('setup');
    await recordReconciliation(v.ctx.repos, v.ctx, { account: account.value, statementDate: '2026-11-10' as LocalDate, statementBalance: 90000 as Paise, source: 'csv_import', importBatchId: null, note: null });

    const u = await renderUi(reconcile(id));
    expect(await screen.findByText('Open balance differences')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record adjustment' })).toBeNull();
    v.clock.advance(1000);
    await press('Check again');
    expect(await screen.findByText('SBI: difference of ₹100.00 on 10 Nov 2026. Resolve it below.', {}, slow)).toBeTruthy();
    // One row for the date, and the figure still counts as the statement's.
    expect(screen.getAllByText('10 Nov 2026')).toHaveLength(1);
    expect(screen.getByText('Difference open')).toBeTruthy();
    await u.unmount();

    v.clock.advance(1000);
    await v.reconciliation.reconcile({ accountId: id, statementDate: '2026-11-19', statementBalance: 100000 });
    const again = await renderUi(reconcile(id));
    await fireEvent.press(await screen.findByText('Difference open. Tap to review'));
    await press('Accept with note');
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Fee');
    await press('Save note & accept');
    expect(await screen.findByText('Accepted · Fee', {}, slow)).toBeTruthy();
    await again.unmount();
  });
});

describe('Payment sources', () => {
  it('offers to add an account when there is none to pay from', async () => {
    await setup();
    const u = await renderUi(<PaymentSourcesScreen />);
    await screen.findByText('No payment sources');
    await press('Add payment source');
    await press('Add account');
    expect(mockNavigate).toHaveBeenCalledWith('AccountForm');
    await u.unmount();
  });

  it('saves a second source in the same visit', async () => {
    const { v, add } = await setup();
    await add('SBI');
    const u = await renderUi(<PaymentSourcesScreen />);
    await screen.findByText('No payment sources');
    for (const name of ['One', 'Two']) {
      await press('Add payment source');
      await fireEvent.changeText(screen.getByLabelText('Name'), name);
      await press('Save');
      await screen.findByText(name, {}, slow);
      await waitFor(() => expect(screen.queryByLabelText('Name')).toBeNull(), slow);
    }
    expect(await v.catalog.listPaymentSources()).toHaveLength(2);
    await u.unmount();
  });

  it('drops an archived account when a source is edited, and asks before removing it', async () => {
    const { v, add } = await setup();
    const [a, b] = [await add('A'), await add('B')];
    await v.catalog.savePaymentSource({ name: 'GPay', kind: 'upi_app', accountIds: [a, b], defaultAccountId: b });
    await v.accounts.setArchived(b, true);
    const u = await renderUi(<PaymentSourcesScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: /^GPay/ }));
    await press('Save');
    await waitFor(async () => expect((await v.catalog.listPaymentSources())[0]!.mappings.map((m) => m.accountId)).toEqual([a]), slow);
    await waitFor(() => expect(screen.queryByLabelText('Name')).toBeNull(), slow);

    await fireEvent.press(screen.getByRole('button', { name: /^GPay/ }));
    await press('Remove source');
    expect(await v.catalog.listPaymentSources()).toHaveLength(1);
    await press('Remove');
    await waitFor(async () => expect(await v.catalog.listPaymentSources()).toHaveLength(0), slow);
    await u.unmount();
  });
});

describe('Account pages', () => {
  it('reaches an archived account when no other account is left, and lists an overpaid card under Assets', async () => {
    const { v, add } = await setup();
    const id = await add('Old bank');
    await v.accounts.setArchived(id, true);
    const nav = fakeNavigation();
    const u = await renderUi(<AccountsScreen navigation={nav.nav} route={{ key: 'Accounts', name: 'Accounts' } as never} />);
    expect(await screen.findByText('No active accounts')).toBeTruthy();
    await press('Show archived (1)');
    expect(screen.getByText('Old bank')).toBeTruthy();

    await add('Card', { kind: 'credit_card', openingBalance: -50000 });
    expect(await screen.findByText('card credit')).toBeTruthy();
    expect(screen.getByText('Assets')).toBeTruthy();
    expect(screen.queryByText('Liabilities')).toBeNull();
    await u.unmount();
  });

  it('shows the corrected opening balance, and hides both checks on an archived account', async () => {
    const { v, add } = await setup();
    const id = await add('SBI');
    await v.accounts.correctOpeningBalance({ accountId: id, correctedOpeningBalance: 120000 });
    const u = await renderUi(details(id));
    expect(await screen.findByText(/₹1,000\.00 \(corrected to ₹1,200\.00\) on 1 Nov 2026/)).toBeTruthy();
    expect(screen.getByText(/You entered \(available\)/)).toBeTruthy();
    await v.accounts.setArchived(id, true);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reconcile' })).toBeNull());
    expect(screen.queryByText('Correct opening balance')).toBeNull();
    await u.unmount();
  });

  it('shows how a typed balance was read, and card pending as a change in what is owed', async () => {
    const { v, add } = await setup();
    const form = await renderUi(<AccountFormScreen />);
    await fireEvent.changeText(screen.getByLabelText('Balance (₹)'), '12,50');
    expect(screen.getByText('₹1,250')).toBeTruthy();
    await form.unmount();

    const id = await add('Card', { kind: 'credit_card', openingBalance: 500000 });
    await v.transactions.create({ type: 'expense', status: 'pending', amount: 50000, accountId: id, categoryId: await v.category('Transport'), description: 'Cab', ...when('2026-11-19T08:00:00Z') });
    const u = await renderUi(details(id));
    expect(await screen.findByText('Pending, not included: ₹500.00')).toBeTruthy();
    await u.unmount();
  });

  it('calls an overpaid card credit, and says how to undo an account added by mistake', async () => {
    const { add } = await setup();
    const id = await add('Card', { kind: 'credit_card', openingBalance: -50000 });
    const u = await renderUi(details(id));
    expect(await screen.findByText('Card credit (calculated)')).toBeTruthy();
    expect(screen.getByText('₹500.00')).toBeTruthy();
    await press('Archive account');
    expect(screen.getByText(/card credit of ₹500\.00.*Added by mistake\?/)).toBeTruthy();
    await u.unmount();
    const r = await renderUi(reconcile(id));
    expect(await screen.findByText('Card credit in Paisa today')).toBeTruthy();
    await r.unmount();
  });

  it('says during setup that an opening balance is corrected afterwards', async () => {
    const { add } = await setup();
    mockParams = { id: await add('SBI') };
    useSession.getState().set({ status: 'onboarding' });
    const u = await renderUi(<AccountFormScreen />);
    expect(await screen.findByText(/finish setup, then open the account/)).toBeTruthy();
    await u.unmount();
  });

  it('asks for a balance instead of saving zero, and shows an error for an unknown account', async () => {
    const { v } = await setup();
    const u = await renderUi(<AccountFormScreen />);
    await fireEvent.changeText(screen.getByLabelText('Account name'), 'SBI');
    await press('Add account');
    expect((await screen.findAllByText('Enter an amount.')).length).toBeGreaterThan(0);
    const all = await v.accounts.listWithBalances();
    expect(all.ok && all.value.accounts).toHaveLength(0);
    await u.unmount();

    mockParams = { id: '00000000-0000-4000-8000-00000000dead' };
    const missing = await renderUi(<AccountFormScreen />);
    await waitFor(() => expect(screen.queryByLabelText('Loading')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Add account' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy();
    await missing.unmount();
  });
});

it('labels each reconciliation state, and never shows an accepted difference as a match', () => {
  const label = (status: ReconciliationSummary['status']) =>
    reconciliationLabel({ accountId: 'a', statementDate: '2026-11-18' as LocalDate, statementBalance: 0 as Paise, difference: -10000 as Paise, status });
  expect(label('matched')).toEqual({ label: 'Reconciled 18 Nov 2026', tone: 'ok' });
  expect(label('resolved_with_adjustment')).toEqual({ label: 'Reconciled 18 Nov 2026', tone: 'ok' });
  expect(reconciliationLabel({ accountId: 'a', statementDate: '2026-11-18' as LocalDate, statementBalance: 0 as Paise, difference: 0 as Paise, status: 'matched', stale: true })).toEqual({ label: 'Records changed since 18 Nov 2026 check', tone: 'warning' });
  expect(label('difference_open')).toEqual({ label: 'Difference ₹100.00 to review', tone: 'warning' });
  expect(label('difference_accepted')).toEqual({ label: 'Difference accepted 18 Nov 2026', tone: 'none' });
});
