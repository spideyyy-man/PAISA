import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useSession } from '../../../app/state/session';
import { renderUi } from '../../../../test/renderUi';
import { makeVault } from '../../../../test/vaultHarness';
import { AddTransactionScreen } from '../AddTransactionScreen';

const mockNav = { goBack: jest.fn(), navigate: jest.fn(), replace: jest.fn(), popTo: jest.fn(), dispatch: jest.fn() };
let mockRoute: { name: string; params?: object } = { name: 'AddTransaction' };
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNav,
  useRoute: () => mockRoute,
  usePreventRemove: () => undefined,
}));

async function setup(kinds: ('savings' | 'cash')[] = ['savings']) {
  jest.clearAllMocks();
  mockRoute = { name: 'AddTransaction' };
  const v = await makeVault();
  v.clock.set(Date.now());
  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  const ids: string[] = [];
  for (const kind of kinds) {
    const a = await v.accounts.create({ name: kind === 'cash' ? 'Cash' : 'SBI', kind, last4: kind === 'cash' ? null : '1234', openingBalance: 1000000, openingBalanceDate: '2026-01-01' });
    if (!a.ok) throw new Error('setup');
    ids.push(a.value.id);
  }
  const all = async () => (await v.transactions.search({}, null)).items;
  return { v, ids, all };
}
const press = async (name: string | RegExp, role: 'button' | 'radio' | 'checkbox' = 'button') => fireEvent.press(await screen.findByRole(role, { name }));

afterEach(() => jest.restoreAllMocks());

test('an empty category is named beside Save', async () => {
  const { all } = await setup();
  await renderUi(<AddTransactionScreen />);
  await fireEvent.changeText(await screen.findByLabelText('Amount'), '250');
  await fireEvent.changeText(screen.getByLabelText('Merchant / description'), 'Somewhere');
  await press('Save');
  expect(await screen.findByText('Category: Choose one.')).toBeTruthy();
  expect(await all()).toHaveLength(0);
});

test('a payment already waiting in Pending is pointed out before it is added again', async () => {
  const { v, all } = await setup();
  await v.ingestion.ingestObservation({ source: 'notification', packageName: 'com.google.android.apps.nbu.paisa.user', title: 'Payment sent', rawText: 'Paid ₹250.00 to Swiggy', occurredAt: Date.now() });
  await renderUi(<AddTransactionScreen />);
  await fireEvent.changeText(await screen.findByLabelText('Amount'), '250');
  await fireEvent.changeText(screen.getByLabelText('Merchant / description'), 'Swiggy');
  // The known name fills the empty category.
  await fireEvent(screen.getByLabelText('Merchant / description'), 'blur');
  expect(await screen.findByRole('button', { name: 'Category: Food & Dining' })).toBeTruthy();
  await press('Save');
  expect(await screen.findByText(/waiting in Pending/)).toBeTruthy();
  expect(await all()).toHaveLength(0);
  await press('Open Pending');
  expect(mockNav.popTo).toHaveBeenCalledWith('MainTabs', { screen: 'Pending' });
  await press('Save');
  await press('Save anyway');
  await waitFor(async () => expect(await all()).toHaveLength(1));
});

test('a cash deposit the bank already reported is pointed out before it is counted twice', async () => {
  const { v, all } = await setup(['savings', 'cash']);
  const sms = await v.ingestion.ingestObservation({ source: 'sms', sender: 'VM-SBIINB', rawText: 'Your A/c XX1234 is credited with Rs.5000.00 by cash deposit', occurredAt: Date.now() });
  expect(sms.ok && sms.value.kind).toBe('created_unclassified');
  await renderUi(<AddTransactionScreen />);
  await press('Transfer', 'radio');
  await press('Deposit cash', 'radio');
  await fireEvent.changeText(await screen.findByLabelText('Amount'), '5000');
  await press('Save');
  expect(await screen.findByText(/waiting in Pending/)).toBeTruthy();
  expect(await all()).toHaveLength(1);
});

test('an error goes away once the form is corrected', async () => {
  await setup();
  await renderUi(<AddTransactionScreen />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.getAllByText('Enter an amount.').length).toBeGreaterThan(0));
  await fireEvent.changeText(screen.getByLabelText('Amount'), '250');
  await waitFor(() => expect(screen.queryByText('Enter an amount.')).toBeNull());
});

test('a purchase with nothing left to refund is not linked', async () => {
  const { v, ids } = await setup();
  const paid = await v.transactions.create({ type: 'expense', amount: 5000, accountId: ids[0], categoryId: await v.category('Shopping'), description: 'Shoes', occurredAt: Date.now(), tzOffsetMin: 330 });
  if (!paid.ok) throw new Error('setup');
  const back = await v.transactions.recordRefund({ refundOfId: paid.value.id, amount: 5000, accountId: ids[0], occurredAt: Date.now(), tzOffsetMin: 330 });
  if (!back.ok) throw new Error('setup');
  await renderUi(<AddTransactionScreen />);
  await press('Refund', 'radio');
  await press(/^Link the original purchase/);
  await press(/Shoes/);
  expect(await screen.findByText('Already fully refunded.')).toBeTruthy();
  expect(screen.queryByText('Refund of Shoes')).toBeNull();
});

test('a completed payment cannot be dated in the future; a pending one can', async () => {
  const { all } = await setup();
  jest.spyOn(DateTimePickerAndroid, 'open').mockImplementation((params) => {
    (params as unknown as { onValueChange?: (e: unknown, d?: Date) => void }).onValueChange?.({}, new Date(new Date().getFullYear() + 1, 0, 15));
  });
  await renderUi(<AddTransactionScreen />);
  await fireEvent.changeText(await screen.findByLabelText('Amount'), '250');
  await fireEvent.changeText(screen.getByLabelText('Merchant / description'), 'Swiggy');
  await press(/^Category:/);
  await press('Food & Dining');
  await press(/^Date:/);
  await press('Save');
  expect((await screen.findAllByText(/This date is in the future/)).length).toBeGreaterThan(0);
  expect(await all()).toHaveLength(0);
  await press('Still pending (not yet in my balance)', 'checkbox');
  await press('Save');
  await waitFor(async () => expect(await all()).toHaveLength(1));
});

test('choosing withdraw or deposit fills in the accounts that fit', async () => {
  await setup(['savings', 'cash']);
  await renderUi(<AddTransactionScreen />);
  await press('Transfer', 'radio');
  await press('Withdraw cash', 'radio');
  expect(await screen.findByRole('button', { name: 'From: SBI' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'To: Cash' })).toBeTruthy();
  await press('Deposit cash', 'radio');
  expect(await screen.findByRole('button', { name: 'From: Cash' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'To: SBI' })).toBeTruthy();
});

test('a move with no account for one side offers to add it', async () => {
  await setup();
  const first = await renderUi(<AddTransactionScreen />);
  await press('Transfer', 'radio');
  expect(await screen.findByText('A transfer needs two accounts. Add the other one first.')).toBeTruthy();
  await press('Add account');
  expect(mockNav.navigate).toHaveBeenCalledWith('AccountForm');
  await press('Withdraw cash', 'radio');
  expect(await screen.findByText(/^You have no cash account yet\./)).toBeTruthy();
  await first.unmount();

  await setup(['cash']);
  const second = await renderUi(<AddTransactionScreen />);
  await press('Transfer', 'radio');
  await press('Withdraw cash', 'radio');
  expect(await screen.findByText(/^You have no bank account yet\./)).toBeTruthy();
  await press('Deposit cash', 'radio');
  expect(await screen.findByText(/^You have no bank account yet\./)).toBeTruthy();
  await second.unmount();

  await setup(['savings', 'cash']);
  await renderUi(<AddTransactionScreen />);
  await press('Transfer', 'radio');
  await press('Deposit cash', 'radio');
  expect(await screen.findByRole('button', { name: 'To: SBI' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Add account' })).toBeNull();
});

test('an edit still names the archived account and category', async () => {
  const { v, ids } = await setup(['savings', 'cash']);
  const cat = await v.catalog.createCategory({ name: 'Hobby', kind: 'expense', icon: 'gift' });
  if (!cat.ok) throw new Error('setup');
  const t = await v.transactions.create({ type: 'expense', amount: 100, accountId: ids[0], categoryId: cat.value.id, description: 'Paint', occurredAt: Date.now(), tzOffsetMin: 330 });
  if (!t.ok) throw new Error('setup');
  await v.accounts.setArchived(ids[0]!, true);
  await v.catalog.setCategoryArchived(cat.value.id, true);
  mockRoute = { name: 'EditTransaction', params: { id: t.value.id } };
  await renderUi(<AddTransactionScreen />);
  expect(await screen.findByRole('button', { name: 'Paid from: SBI (archived)' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Category: Hobby (archived)' })).toBeTruthy();
});

test('a suggested category follows the description; a chosen one stays', async () => {
  await setup();
  await renderUi(<AddTransactionScreen />);
  const describe = async (text: string) => {
    await fireEvent.changeText(await screen.findByLabelText('Merchant / description'), text);
    await fireEvent(screen.getByLabelText('Merchant / description'), 'blur');
  };
  await describe('Swiggy');
  expect(await screen.findByRole('button', { name: 'Category: Food & Dining' })).toBeTruthy();
  await describe('Uber');
  expect(await screen.findByRole('button', { name: 'Category: Transport' })).toBeTruthy();
  await describe('Somewhere');
  expect(await screen.findByRole('button', { name: 'Category: not selected' })).toBeTruthy();
  await press(/^Category:/);
  await press('Travel');
  await describe('Swiggy');
  expect(await screen.findByRole('button', { name: 'Category: Travel' })).toBeTruthy();
});

test('a reference already used by a payment of another type is pointed out', async () => {
  const { v, ids, all } = await setup(['savings', 'cash']);
  const moved = await v.transactions.createTransfer({ type: 'cash_withdrawal', amount: 25000, fromAccountId: ids[0], toAccountId: ids[1], reference: '611100000001', occurredAt: Date.now(), tzOffsetMin: 330 });
  if (!moved.ok) throw new Error('setup');
  await renderUi(<AddTransactionScreen />);
  await fireEvent.changeText(await screen.findByLabelText('Amount'), '250');
  await fireEvent.changeText(screen.getByLabelText('Merchant / description'), 'Swiggy');
  await press(/^Category:/);
  await press('Food & Dining');
  await fireEvent.changeText(screen.getByLabelText('Reference / UTR (optional)'), '6111 0000 0001');
  await press('Save');
  expect(await screen.findByText(/with the same reference: Cash withdrawal/)).toBeTruthy();
  expect(await all()).toHaveLength(1);
  await press('Review');
  expect(mockNav.navigate).toHaveBeenCalledWith('TransactionDetails', { id: moved.value.id });
});
