import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { boot, deleteMyData, enterVault } from '../../app/sessionController';
import { useSession } from '../../app/state/session';
import { fixedClock, memorySecureStore, nodeIds, testCrypto } from '../../../test/platformNode';
import { fakeNavigation, renderUi } from '../../../test/renderUi';
import { memoryOpener } from '../../../test/sqliteNode';
import { makeVault, when } from '../../../test/vaultHarness';
import { ImportStatementScreen } from '../collection/ImportStatementScreen';
import { UnmatchedReviewScreen } from '../review/UnmatchedReviewScreen';
import { DuplicateReviewScreen } from '../review/DuplicateReviewScreen';
import { ReconcileScreen } from '../accounts/ReconcileScreen';
import { TransactionDetailsScreen } from '../transactions/TransactionDetailsScreen';
import { BackupScreen } from '../settings/BackupScreen';
import { RestoreScreen } from '../settings/RestoreScreen';
import { AnalyticsScreen } from '../analytics/AnalyticsScreen';

const SAMPLE_CSV = [
  'Date,Narration,Withdrawal,Deposit,Ref No,Balance',
  '03/11/2026,UPI-SWIGGY,450.00,,UTR11112222,24550.00',
  '05/11/2026,SALARY NOV,,50000.00,,74550.00',
].join('\n');

describe('Phase 2 UI flows (Steps 2–4: Import, Review, Reconcile, Backup/Restore, Analytics)', () => {
  it('ImportStatementScreen picks a CSV, maps split debit/credit columns, previews, and commits rows', async () => {
    const opener = memoryOpener();
    const clock = fixedClock(Date.parse('2026-11-20T06:30:00Z'));
    await boot({
      opener,
      crypto: testCrypto,
      secureStore: memorySecureStore(),
      clock,
      ids: nodeIds,
      files: {
        pickText: async () => ({ name: 'sbi-nov.csv', text: SAMPLE_CSV, size: SAMPLE_CSV.length }),
        saveText: async () => ({ uri: 'file:///out' }),
      },
      screen: { setBlocked: async () => undefined },
      appVersion: '1.0.0',
    });
    const auth = useSession.getState().auth!;
    const created = await auth.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe: false });
    if (!created.ok) throw new Error();
    await enterVault(created.value.vault);
    const services = useSession.getState().services!;
    const sbi = await services.accounts.create({ name: 'SBI Savings', kind: 'savings', openingBalance: 2500000, openingBalanceDate: '2026-11-01' });
    if (!sbi.ok) throw new Error();

    const nav = fakeNavigation();
    await renderUi(<ImportStatementScreen navigation={nav.nav} route={{ key: 'ImportStatement', name: 'ImportStatement', params: { accountId: sbi.value.id } } as never} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose CSV file' })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Choose CSV file' }));

    await waitFor(() => expect(screen.getByText(/sbi-nov\.csv/)).toBeTruthy());
    await fireEvent.press(screen.getByRole('radio', { name: 'Debit + Credit' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Preview rows' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Import statement' })).toBeTruthy(), { timeout: 3000 });
    await fireEvent.press(screen.getByRole('button', { name: 'Import statement' }));

    await waitFor(() => expect(screen.getByText(/Statement imported/i)).toBeTruthy(), { timeout: 3000 });
    const batches = await services.catalog.importHistory();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.createdCount).toBe(2);
  });

  it('UnmatchedReviewScreen, DuplicateReviewScreen, and TransactionDetailsScreen unlink handle evidence end-to-end', async () => {
    const v = await makeVault();
    v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
    useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
    const sbi = await v.accounts.create({ name: 'SBI Savings', kind: 'savings', openingBalance: 2500000, openingBalanceDate: '2026-11-01' });
    if (!sbi.ok) throw new Error();
    const foodId = await v.category('Food & Dining');
    const existingSwiggy = await v.transactions.create({
      type: 'expense',
      amount: 45000,
      accountId: sbi.value.id,
      categoryId: foodId,
      description: 'Swiggy dinner',
      ...when('2026-11-03T08:00:00Z'),
    });
    if (!existingSwiggy.ok) throw new Error();

    const csv = [
      'Date,Narration,Withdrawal,Deposit',
      '03/11/2026,SWIGGY ORDER,450.00,',
      '06/11/2026,BOOK STORE,299.00,',
    ].join('\n');
    const committed = await v.imports.commit({
      accountId: sbi.value.id,
      fileName: 'nov.csv',
      fileText: csv,
      mapping: { hasHeader: true, date: 0, description: 1, amount: { kind: 'split', debit: 2, credit: 3 }, reference: null, balance: null },
      dateFormat: 'DD/MM/YYYY',
      actions: { '3': 'review' },
    });
    if (!committed.ok) throw new Error(committed.error.message);

    // 1. UnmatchedReviewScreen: ignore BOOK STORE
    const nav1 = fakeNavigation();
    const u1 = await renderUi(<UnmatchedReviewScreen navigation={nav1.nav} route={{ key: 'UnmatchedReview', name: 'UnmatchedReview' } as never} />);
    await waitFor(() => expect(screen.getByText('BOOK STORE')).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Ignore' }));
    await waitFor(() => expect(screen.queryByText('BOOK STORE')).toBeNull());
    await u1.unmount();

    // 2. DuplicateReviewScreen: link SWIGGY ORDER to existingSwiggy
    const nav2 = fakeNavigation();
    const u2 = await renderUi(<DuplicateReviewScreen navigation={nav2.nav} route={{ key: 'DuplicateReview', name: 'DuplicateReview' } as never} />);
    await waitFor(() => expect(screen.getByText('SWIGGY ORDER')).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Link as same' }));
    await waitFor(() => expect(screen.queryByText('SWIGGY ORDER')).toBeNull());
    await u2.unmount();

    // 3. TransactionDetailsScreen: shows linked statement evidence and allows Unlink
    const nav3 = fakeNavigation();
    const u3 = await renderUi(<TransactionDetailsScreen navigation={nav3.nav} route={{ key: 'TransactionDetails', name: 'TransactionDetails', params: { id: existingSwiggy.value.id } } as never} />);
    await waitFor(() => expect(screen.getByText(/Linked statement row/i)).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Unlink' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Unlink entry' }));
    await waitFor(() => expect(screen.queryByText(/Linked statement row/i)).toBeNull());
    await u3.unmount();
  });

  it('ReconcileScreen checks statement balance and resolves difference with an adjustment', async () => {
    const v = await makeVault();
    v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
    useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
    const sbi = await v.accounts.create({ name: 'SBI Savings', kind: 'savings', openingBalance: 2500000, openingBalanceDate: '2026-11-01' });
    if (!sbi.ok) throw new Error();

    const nav = fakeNavigation();
    await renderUi(<ReconcileScreen navigation={nav.nav} route={{ key: 'Reconcile', name: 'Reconcile', params: { accountId: sbi.value.id } } as never} />);

    await waitFor(() => expect(screen.getByLabelText(/Statement balance/i)).toBeTruthy());
    await fireEvent.changeText(screen.getByLabelText(/Statement balance/i), '24900');
    await fireEvent.press(screen.getByRole('button', { name: 'Compare balance' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Record adjustment' })).toBeTruthy(), { timeout: 3000 });
    await fireEvent.press(screen.getByRole('button', { name: 'Record adjustment' }));
    // Nothing changes until the user confirms it.
    const before = await v.accounts.get(sbi.value.id);
    expect(before.ok && before.value.calculated).toBe(2500000);
    await fireEvent.press(screen.getByRole('button', { name: 'Record' }));

    await waitFor(async () => {
      const acct = await v.accounts.get(sbi.value.id);
      expect(acct.ok && acct.value.calculated).toBe(2490000);
    });
  });

  it('BackupScreen exports an encrypted .paisabackup and RestoreScreen restores it for a signed-out user', async () => {
    let savedBackupText = '';
    let savedBackupName = '';
    const opener = memoryOpener();
    const clock = fixedClock(Date.parse('2026-11-20T06:30:00Z'));
    await boot({
      opener,
      crypto: testCrypto,
      secureStore: memorySecureStore(),
      clock,
      ids: nodeIds,
      files: {
        pickText: async () => ({ name: savedBackupName, text: savedBackupText, size: savedBackupText.length }),
        saveText: async (name, text) => {
          savedBackupName = name;
          savedBackupText = text;
          return { uri: `file:///${name}` };
        },
      },
      screen: { setBlocked: async () => undefined },
      appVersion: '1.0.0',
    });

    const auth = useSession.getState().auth!;
    const created = await auth.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe: false });
    if (!created.ok) throw new Error();
    await enterVault(created.value.vault);
    await useSession.getState().services!.accounts.create({ name: 'HDFC Bank', kind: 'savings', openingBalance: 123400, openingBalanceDate: '2026-11-01' });

    const nav = fakeNavigation();
    const bView = await renderUi(<BackupScreen navigation={nav.nav} route={{ key: 'Backup', name: 'Backup' } as never} />);
    await waitFor(() => expect(screen.getByLabelText('Current password')).toBeTruthy());
    await fireEvent.changeText(screen.getByLabelText('Current password'), 'green-mango-42');
    await fireEvent.press(screen.getByRole('button', { name: 'Save encrypted backup' }));

    await waitFor(() => expect(savedBackupText.length).toBeGreaterThan(20), { timeout: 3000 });
    await bView.unmount();

    await deleteMyData('green-mango-42');
    expect(useSession.getState().status).toBe('signedOut');

    const rView = await renderUi(<RestoreScreen navigation={nav.nav} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose backup file' }));
    await waitFor(() => expect(screen.getByText(new RegExp(savedBackupName))).toBeTruthy());

    await fireEvent.changeText(screen.getByLabelText('Backup password or recovery code'), 'green-mango-42');
    await fireEvent.changeText(screen.getByLabelText('New password for this phone'), 'new-papaya-55');
    await fireEvent.press(screen.getByRole('button', { name: 'Restore backup' }));
    await waitFor(() => expect(screen.getAllByText('The passwords do not match.').length).toBeGreaterThan(0));
    await fireEvent.changeText(screen.getByLabelText('Confirm new password'), 'new-papaya-55');
    await fireEvent.press(screen.getByRole('button', { name: 'Restore backup' }));

    await waitFor(() => expect(useSession.getState().vault?.displayName).toBe('Asha'), { timeout: 3000 });
    const accts = await useSession.getState().services!.accounts.listWithBalances();
    expect(accts.ok && accts.value.accounts[0]?.name).toBe('HDFC Bank');
    await rView.unmount();
  });

  it('AnalyticsScreen renders multi-month trend chart, vs previous period comparison, and View as list mode', async () => {
    const v = await makeVault();
    v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
    useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
    const sbi = await v.accounts.create({ name: 'SBI', kind: 'savings', openingBalance: 5000000, openingBalanceDate: '2026-09-01' });
    if (!sbi.ok) throw new Error();
    const food = await v.category('Food & Dining');
    await v.transactions.create({ type: 'expense', amount: 30000, accountId: sbi.value.id, categoryId: food, description: 'Lunch', ...when('2026-10-10T08:00:00Z') });
    await v.transactions.create({ type: 'expense', amount: 50000, accountId: sbi.value.id, categoryId: food, description: 'Dinner', ...when('2026-11-10T08:00:00Z') });

    const nav = fakeNavigation();
    await renderUi(<AnalyticsScreen navigation={nav.nav} route={{ key: 'Analytics', name: 'Analytics' } as never} />);

    await waitFor(() => expect(screen.getByText(/vs previous period/i)).toBeTruthy());
    await fireEvent.press(screen.getByRole('radio', { name: '3M' }));
    await waitFor(() => expect(screen.getByText('Net cash flow trend')).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'View as list' }));
    expect(screen.getByRole('button', { name: 'View charts' })).toBeTruthy();
  });
});
