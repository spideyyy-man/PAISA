import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { boot, enterVault } from '../../app/sessionController';
import { usePreferences } from '../../app/state/preferences';
import { useSession } from '../../app/state/session';
import { paisaAndroid } from '../../../modules/paisa-android';
import { fixedClock, memorySecureStore, nodeIds, testCrypto } from '../../../test/platformNode';
import { fakeNavigation, renderUi } from '../../../test/renderUi';
import { memoryOpener } from '../../../test/sqliteNode';
import { makeVault, when } from '../../../test/vaultHarness';
import { CollectionHealthScreen } from '../collection/CollectionHealthScreen';
import { ImportStatementScreen } from '../collection/ImportStatementScreen';
import { NotificationsScreen } from '../notifications/NotificationsScreen';
import { DuplicateReviewScreen } from '../review/DuplicateReviewScreen';
import { UnmatchedReviewScreen } from '../review/UnmatchedReviewScreen';
import { BackupScreen } from '../settings/BackupScreen';
import { CategoriesScreen } from '../settings/CategoriesScreen';
import { ChangePasswordScreen } from '../settings/ChangePasswordScreen';
import { PreferencesScreen } from '../settings/PreferencesAboutScreens';
import { SecurityScreen } from '../settings/ProfileSecurityScreens';
import { RestoreScreen } from '../settings/RestoreScreen';

const NOV_20 = Date.parse('2026-11-20T06:30:00Z');
const route = (name: string, params?: object) => ({ key: name, name, params }) as never;
const button = (name: string | RegExp) => screen.getByRole('button', { name });

/** Signed in on a real vault, with the file picker and saver under the test's control. */
async function signedIn(files: { csv?: string; save?: () => { uri: string } | null } = {}) {
  await boot({
    opener: memoryOpener(), crypto: testCrypto, secureStore: memorySecureStore(), clock: fixedClock(NOV_20), ids: nodeIds,
    files: { pickText: async () => ({ name: 'nov.csv', text: files.csv ?? '', size: 1 }), saveText: async () => (files.save ? files.save() : null) },
    screen: { setBlocked: async () => undefined }, appVersion: '1.0.0',
  });
  const created = await useSession.getState().auth!.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe: false });
  if (!created.ok) throw new Error('setup');
  await enterVault(created.value.vault);
  return useSession.getState().services!;
}

async function vault() {
  const v = await makeVault();
  v.clock.set(NOV_20);
  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  return v;
}

afterEach(() => jest.restoreAllMocks());

it('imports: asks for the account, goes back to the columns, and reports rows it could not read', async () => {
  const s = await signedIn({ csv: 'Account Name,ASHA\nDate,Narration,Withdrawal,Deposit\n03/11/2026,TEA,10.00,\nTotal,,10.00,' });
  for (const name of ['One', 'Two']) await s.accounts.create({ name, kind: 'savings', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
  await renderUi(<ImportStatementScreen navigation={fakeNavigation().nav} route={route('ImportStatement')} />);
  await waitFor(() => button('Choose CSV file'));
  await fireEvent.press(button('Choose CSV file'));
  await waitFor(() => screen.getByText(/2 data rows/));
  await fireEvent.press(button('Preview rows'));
  await waitFor(() => expect(screen.getAllByText('Choose an account.').length).toBeGreaterThan(0));
  await fireEvent.press(button(/^Account/));
  await waitFor(() => screen.getByText('Two'));
  await fireEvent.press(screen.getByText('Two'));
  await waitFor(() => expect(screen.queryByText('Choose an account.')).toBeNull());
  await fireEvent.press(button('Preview rows'));
  await waitFor(() => screen.getByText(/2 rows checked/), { timeout: 3000 });
  await fireEvent.press(button('Back to column mapping'));
  await waitFor(() => button('Preview rows'));
  await fireEvent.press(button('Preview rows'));
  await waitFor(() => button('Import statement'), { timeout: 3000 });
  await fireEvent.press(button('Import statement'));
  await waitFor(() => screen.getByText('1 row could not be read'), { timeout: 3000 });
});

it('imports: nothing can be imported when no row is readable', async () => {
  const s = await signedIn({ csv: 'Date,Narration,Withdrawal,Deposit\nsoon,TEA,10.00,' });
  await s.accounts.create({ name: 'One', kind: 'savings', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
  await renderUi(<ImportStatementScreen navigation={fakeNavigation().nav} route={route('ImportStatement')} />);
  await waitFor(() => button('Choose CSV file'));
  await fireEvent.press(button('Choose CSV file'));
  await waitFor(() => screen.getByText(/1 data rows/));
  await fireEvent.press(button('Preview rows'));
  await waitFor(() => screen.getByText(/No row can be imported/), { timeout: 3000 });
  expect(button('Import statement').props.accessibilityState).toMatchObject({ disabled: true });
});

it('backup: a closed folder picker is never reported as a saved backup', async () => {
  await signedIn({ save: () => null });
  await renderUi(<BackupScreen navigation={fakeNavigation().nav} route={route('Backup')} />);
  await fireEvent.changeText(screen.getByLabelText('Current password'), 'green-mango-42');
  await fireEvent.press(button('Save encrypted backup'));
  await waitFor(() => screen.getByText('No folder was chosen. Nothing was saved.'), { timeout: 3000 });
  expect(screen.queryByText(/^Saved/)).toBeNull();
});

it('categories: a second one can be added straight after the first', async () => {
  const v = await vault();
  await renderUi(<CategoriesScreen navigation={fakeNavigation().nav} route={route('Categories')} />);
  for (const name of ['Pets', 'Toys']) {
    await waitFor(() => button(/Add category/i));
    await fireEvent.press(button(/Add category/i));
    await waitFor(() => screen.getByLabelText('Name'));
    await fireEvent.changeText(screen.getByLabelText('Name'), name);
    await fireEvent.press(button(/^Save|^Add$/));
    await waitFor(async () => expect((await v.catalog.listCategories('expense')).some((c) => c.name === name)).toBe(true));
    await waitFor(() => expect(screen.queryByLabelText('Name')).toBeNull(), { timeout: 3000 });
  }
});

it('notifications: a statement row waiting opens the page that lists it', async () => {
  const v = await vault();
  const a = await v.accounts.create({ name: 'Bank', kind: 'savings', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
  if (!a.ok) throw new Error('setup');
  await v.imports.commit({
    accountId: a.value.id, fileName: 'n.csv', fileText: 'Date,Narration,Debit,Credit\n03/11/2026,TEA,10.00,', dateFormat: 'DD/MM/YYYY', actions: { '2': 'review' },
    mapping: { hasHeader: true, date: 0, description: 1, amount: { kind: 'split', debit: 2, credit: 3 }, reference: null, balance: null },
  });
  const nav = fakeNavigation();
  const list = await renderUi(<NotificationsScreen navigation={nav.nav} route={route('Notifications')} />);
  await waitFor(() => screen.getByText('1 statement row to sort'));
  await fireEvent.press(screen.getByText('1 statement row to sort'));
  expect(nav.calls).toContainEqual(['navigate', 'UnmatchedReview']);
  await list.unmount();

  // Ignored by mistake: it can be taken back.
  await renderUi(<UnmatchedReviewScreen navigation={nav.nav} route={route('UnmatchedReview')} />);
  await waitFor(() => screen.getByText('TEA'));
  await fireEvent.press(button('Ignore'));
  await waitFor(() => expect(screen.queryByText('TEA')).toBeNull());
  await fireEvent.press(button('Undo ignore: TEA'));
  await waitFor(() => screen.getByText('TEA'));
});

it('change password: an empty current password is asked for, not counted as a wrong attempt', async () => {
  await signedIn();
  const change = jest.spyOn(useSession.getState().auth!, 'changePassword');
  await renderUi(<ChangePasswordScreen navigation={fakeNavigation().nav} route={route('ChangePassword')} />);
  await fireEvent.press(button(/change password|save/i));
  await waitFor(() => expect(screen.getAllByText('Enter your current password.').length).toBeGreaterThan(0));
  expect(change).not.toHaveBeenCalled();
});

it('preferences: says when Android blocks the reminder, and snoozes it once', async () => {
  const v = await vault();
  jest.spyOn(paisaAndroid, 'isAvailable').mockReturnValue(true);
  jest.spyOn(paisaAndroid, 'canNotifyUser').mockResolvedValue(false);
  await v.reminders.updateSettings({ enabled: true });
  await renderUi(<PreferencesScreen navigation={fakeNavigation().nav} route={route('Preferences')} />);
  await waitFor(() => screen.getByText(/Android is blocking/));
  await fireEvent.press(button('Snooze for today'));
  await waitFor(() => expect(button('Snoozed for today').props.accessibilityState).toMatchObject({ disabled: true }));
  usePreferences.getState().reset();
});

it('collection health: says so when a source is on but Android gives no access', async () => {
  const v = await vault();
  await v.ctx.repos.collection.setEnabled('notification', true, NOV_20);
  await renderUi(<CollectionHealthScreen navigation={fakeNavigation().nav} route={route('CollectionHealth')} />);
  await waitFor(() => screen.getByText(/Android access is off/));
});

it('collection health: a lost Android connection is reported only after a second look', async () => {
  const v = await vault();
  await v.ctx.repos.collection.setEnabled('notification', true, NOV_20);
  jest.spyOn(paisaAndroid, 'isNotificationAccessEnabled').mockResolvedValue(true);
  jest.spyOn(paisaAndroid, 'getNotificationSpoolHealth').mockResolvedValue({ pending: 0, quarantined: 0, overflowDropped: 0, failed: 2, connected: false });
  await renderUi(<CollectionHealthScreen navigation={fakeNavigation().nav} route={route('CollectionHealth')} />);
  await waitFor(() => screen.getByText(/2 could not be stored on this phone/));
  expect(screen.queryByText(/Android has disconnected Paisa/)).toBeNull();
  await waitFor(() => screen.getByText(/Android has disconnected Paisa/), { timeout: 4500 });
  const open = jest.spyOn(paisaAndroid, 'openNotificationAccessSettings').mockResolvedValue(true);
  await fireEvent.press(screen.getByText(/Android has disconnected Paisa/));
  expect(open).toHaveBeenCalled();
});

it('collection health: lost captures can be marked as read', async () => {
  await vault();
  const health = { pending: 0, quarantined: 0, overflowDropped: 0, failed: 2, connected: true };
  const read = jest.spyOn(paisaAndroid, 'getNotificationSpoolHealth').mockResolvedValue(health);
  const clear = jest.spyOn(paisaAndroid, 'clearNotificationLossCounters').mockImplementation(async () => void read.mockResolvedValue({ ...health, failed: 0 }));
  await renderUi(<CollectionHealthScreen navigation={fakeNavigation().nav} route={route('CollectionHealth')} />);
  await waitFor(() => screen.getByText(/could not be stored on this phone/));
  await fireEvent.press(button('Got it'));
  expect(clear).toHaveBeenCalledWith('u');
  await waitFor(() => expect(screen.queryByText(/could not be stored on this phone/)).toBeNull());
});

it('restore: says that the data was replaced before going back', async () => {
  const files = { csv: '' };
  const s = await signedIn(files);
  const { auth, vault: open } = useSession.getState();
  const backup = await auth!.exportBackup({ userId: open!.userId, password: 'green-mango-42', db: open!.db, appVersion: '1.0.0' });
  if (!backup.ok) throw new Error('setup');
  files.csv = backup.value.text;
  await s.accounts.create({ name: 'Added later', kind: 'savings', openingBalance: 100, openingBalanceDate: '2026-11-01' });
  const nav = fakeNavigation();
  await renderUi(<RestoreScreen navigation={nav.nav} />);
  await fireEvent.press(button('Choose backup file'));
  await waitFor(() => screen.getByLabelText('Backup password or recovery code'));
  await fireEvent.changeText(screen.getByLabelText('Backup password or recovery code'), 'green-mango-42');
  await fireEvent.changeText(screen.getByLabelText('Current password on this phone'), 'green-mango-42');
  await fireEvent.press(screen.getByRole('checkbox', { name: /I understand this replaces/ }));
  await fireEvent.press(button('Replace my data from backup'));
  await waitFor(() => screen.getByText('Your data was restored from nov.csv.'), { timeout: 3000 });
  expect(nav.calls).toEqual([]);
  const accounts = await useSession.getState().services!.accounts.listWithBalances();
  expect(accounts.ok && accounts.value.accounts).toEqual([]);
  await fireEvent.press(button('Done'));
  expect(nav.calls).toEqual([['goBack']]);
});

it('categories: the last list stays, but cannot be opened, while the other kind loads', async () => {
  const v = await vault();
  await renderUi(<CategoriesScreen navigation={fakeNavigation().nav} route={route('Categories')} />);
  await waitFor(() => screen.getByText('Groceries'));
  jest.spyOn(v.catalog, 'listCategories').mockReturnValueOnce(new Promise(() => undefined));
  await fireEvent.press(screen.getByRole('radio', { name: 'Income' }));
  await fireEvent.press(screen.getByText('Groceries'));
  expect(screen.queryByText('Edit category')).toBeNull();
  await act(async () => v.events.emit('categories'));
  await waitFor(() => screen.getByText('Salary'));
  expect(screen.queryByText('Groceries')).toBeNull();
});

it('categories: a taken name is explained beside Save', async () => {
  const v = await vault();
  await v.catalog.createCategory({ name: 'Pets', kind: 'expense', icon: 'gift' });
  await renderUi(<CategoriesScreen navigation={fakeNavigation().nav} route={route('Categories')} />);
  await fireEvent.press(button(/Add category/i));
  await waitFor(() => screen.getByLabelText('Name'));
  await fireEvent.changeText(screen.getByLabelText('Name'), 'Pets');
  await fireEvent.press(button('Save'));
  await waitFor(() => screen.getByText('A category with this name already exists.'));
});

it('security: a change that could not be saved is reported and taken back', async () => {
  const s = await signedIn();
  await renderUi(<SecurityScreen navigation={fakeNavigation().nav} route={route('Security')} />);
  const before = usePreferences.getState().blockScreenshots;
  jest.spyOn(s.catalog, 'setSetting').mockRejectedValue(new Error('disk full'));
  await fireEvent.press(screen.getByRole('switch', { name: 'Block screenshots' }));
  await waitFor(() => screen.getByText('Could not save that change. Try again.'));
  await waitFor(() => expect(usePreferences.getState().blockScreenshots).toBe(before));
  usePreferences.getState().reset();
});

it('preferences: a switch goes back when its change could not be saved', async () => {
  const v = await vault();
  await renderUi(<PreferencesScreen navigation={fakeNavigation().nav} route={route('Preferences')} />);
  const before = usePreferences.getState().privacyMode;
  jest.spyOn(v.catalog, 'setSetting').mockRejectedValue(new Error('disk full'));
  await fireEvent.press(screen.getByRole('switch', { name: /Hide amounts/ }));
  await waitFor(() => screen.getByText('Could not save that change. Try again.'));
  expect(usePreferences.getState().privacyMode).toBe(before);
  usePreferences.getState().reset();
});

it('duplicates: a second tap does not decide the card that moved under the finger', async () => {
  const v = await vault();
  const a = await v.accounts.create({ name: 'Bank', kind: 'savings', openingBalance: 2500000, openingBalanceDate: '2026-11-01' });
  if (!a.ok) throw new Error('setup');
  const categoryId = await v.category('Shopping');
  await v.transactions.create({ type: 'expense', amount: 45000, accountId: a.value.id, categoryId, description: 'Swiggy dinner', ...when('2026-11-03T08:00:00Z') });
  await v.transactions.create({ type: 'expense', amount: 99900, accountId: a.value.id, categoryId, description: 'Amazon order', ...when('2026-11-06T08:00:00Z') });
  await v.imports.commit({
    accountId: a.value.id, fileName: 'n.csv', fileText: 'Date,Narration,Debit,Credit\n03/11/2026,SWIGGY ORDER,450.00,\n06/11/2026,Amazon,999.00,', dateFormat: 'DD/MM/YYYY',
    mapping: { hasHeader: true, date: 0, description: 1, amount: { kind: 'split', debit: 2, credit: 3 }, reference: null, balance: null },
  });
  const link = jest.spyOn(v.review, 'linkEvidence');
  await renderUi(<DuplicateReviewScreen navigation={fakeNavigation().nav} route={route('DuplicateReview')} />);
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Link as same' })).toHaveLength(2));
  await fireEvent.press(screen.getAllByRole('button', { name: 'Link as same' })[0]!);
  await fireEvent.press(screen.getAllByRole('button', { name: 'Link as same' })[0]!);
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Link as same' })).toHaveLength(1));
  expect(link).toHaveBeenCalledTimes(1);
  // Once the list is still again, the next card can be decided.
  await act(async () => void (await new Promise((r) => setTimeout(r, 450))));
  await fireEvent.press(button('Link as same'));
  await waitFor(() => screen.getByText('No possible duplicates'));
  expect(link).toHaveBeenCalledTimes(2);
});

it('imports: the date format read from the file beats the one saved last time', async () => {
  const s = await signedIn({ csv: 'Date,Narration,Debit,Credit\n2026-11-15,TEA,10.00,' });
  const a = await s.accounts.create({ name: 'One', kind: 'savings', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
  if (!a.ok) throw new Error('setup');
  await s.imports.commit({
    accountId: a.value.id, fileName: 'old.csv', fileText: 'Date,Narration,Debit,Credit\n14/11/2026,TEA,12.00,', dateFormat: 'DD/MM/YYYY',
    mapping: { hasHeader: true, date: 0, description: 1, amount: { kind: 'split', debit: 2, credit: 3 }, reference: null, balance: null, columns: ['Date', 'Narration', 'Debit', 'Credit'] },
  });
  await renderUi(<ImportStatementScreen navigation={fakeNavigation().nav} route={route('ImportStatement')} />);
  await waitFor(() => button('Choose CSV file'));
  await fireEvent.press(button('Choose CSV file'));
  await waitFor(() => screen.getByText(/1 data rows/));
  await fireEvent.press(button('Preview rows'));
  await waitFor(() => screen.getByText(/1 new/), { timeout: 3000 });
  await fireEvent.press(screen.getByRole('radio', { name: 'Skip' }));
  await fireEvent.press(button('Import statement'));
  await waitFor(() => screen.getByText('1 row skipped'), { timeout: 3000 });
});
