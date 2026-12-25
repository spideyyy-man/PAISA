import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { BackHandler } from 'react-native';
import { useSession } from '../../../app/state/session';
import { fakeNavigation, renderUi } from '../../../../test/renderUi';
import { makeVault, when } from '../../../../test/vaultHarness';
import { FiltersSheet } from '../FiltersSheet';
import { TransactionDetailsScreen } from '../TransactionDetailsScreen';
import { TransactionsScreen } from '../TransactionsScreen';

type MockListProps = { data: { key: string }[]; renderItem: (i: { item: unknown }) => unknown; ListHeaderComponent: unknown; ListEmptyComponent: unknown; ListFooterComponent: unknown };

// Every row is rendered: this file is about what the list holds, not about recycling.
jest.mock('@shopify/flash-list', () => {
  /* eslint-disable @typescript-eslint/no-require-imports -- jest.mock factories must use require */
  const { createElement, Fragment } = require('react');
  const { View } = require('react-native');
  /* eslint-enable @typescript-eslint/no-require-imports */
  return {
    FlashList: (p: MockListProps) =>
      createElement(View, null, p.ListHeaderComponent, ...(p.data.length ? p.data.map((item) => createElement(Fragment, { key: item.key }, p.renderItem({ item }))) : [p.ListEmptyComponent]), p.ListFooterComponent),
  };
});

const at = Date.parse('2026-11-20T10:00:00+05:30');
const slow = { timeout: 5000 };

async function setup(autoFile = false) {
  const v = await makeVault({ autoFile });
  v.clock.set(at);
  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  const a = await v.accounts.create({ name: 'HDFC', kind: 'savings', last4: '1111', openingBalance: 1000000, openingBalanceDate: '2026-09-01' });
  if (!a.ok) throw new Error('account');
  const spend = async (amount: number, description: string, iso = '2026-11-10T08:00:00Z', category = 'Food & Dining') => {
    const t = await v.transactions.create({ type: 'expense', amount, accountId: a.value.id, categoryId: await v.category(category), description, ...when(iso) });
    if (!t.ok) throw new Error(t.error.message);
    return t.value;
  };
  return { v, account: a.value.id, spend };
}

const list = (params?: object) => <TransactionsScreen navigation={fakeNavigation().nav} route={{ key: 'Transactions', name: 'Transactions', params } as never} />;
const details = (id: string) => <TransactionDetailsScreen navigation={fakeNavigation().nav} route={{ key: 'TransactionDetails', name: 'TransactionDetails', params: { id } } as never} />;
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('Transactions list', () => {
  it('shows a deleted payment only under Deleted', async () => {
    const { v, spend } = await setup();
    await spend(5000, 'Kept');
    await v.transactions.remove((await spend(7000, 'Gone')).id);
    await renderUi(list());
    await waitFor(() => expect(screen.getByText('Kept')).toBeTruthy(), slow);
    expect(screen.queryByText('Gone')).toBeNull();
    await fireEvent.press(button('Deleted'));
    await waitFor(() => expect(screen.getByText('Gone')).toBeTruthy(), slow);
    expect(screen.queryByText('Kept')).toBeNull();
  });

  it('a link with no filters replaces the filters of an earlier one', async () => {
    const { spend } = await setup();
    await spend(5000, 'Lunch');
    const view = await renderUi(list({ nonce: 1, filters: { types: ['income'], label: 'Income' } }));
    await waitFor(() => expect(screen.getByText('Filtered: Income')).toBeTruthy(), slow);
    await view.unmount();
    await renderUi(list({ nonce: 2 }));
    await waitFor(() => expect(screen.getByText('Lunch')).toBeTruthy(), slow);
    expect(screen.queryByText(/^Filtered/)).toBeNull();
  });

  it('a search that finds nothing this month can look through all dates', async () => {
    const { spend } = await setup();
    await spend(5000, 'Old Shop', '2026-09-10T08:00:00Z');
    await renderUi(list());
    await fireEvent.press(button('Search transactions'));
    expect(button('Filters')).toBeTruthy();
    await fireEvent.changeText(screen.getByPlaceholderText(/Merchant, amount/), 'old');
    await waitFor(() => expect(button('Search all dates')).toBeTruthy(), slow);
    await fireEvent.press(button('Search all dates'));
    await waitFor(() => expect(screen.getByText('Old Shop')).toBeTruthy(), slow);
  });

  it('offers a one-tap confirm only for money moving the remembered way', async () => {
    const { v } = await setup();
    const sms = (text: string) => v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-HDFCBK', rawText: text, occurredAt: at });
    await sms('Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 603333333333');
    const [paid] = await v.pending.list();
    const done = await v.ingestion.classifyTransaction({ transactionId: paid!.id, targetType: 'expense', categoryId: await v.category('Food & Dining') });
    expect(done.ok).toBe(true);
    await sms('Rs. 90.00 debited from A/c XX1111 to Swiggy. UPI Ref: 604444444444');
    await sms('Rs. 70.00 credited to A/c XX1111 from Swiggy. UPI Ref: 605555555555');
    const waiting = await v.pending.list();
    expect(waiting.map((p) => [p.direction, p.description]).sort()).toEqual([['credit', 'Swiggy'], ['debit', 'Swiggy']]);
    await renderUi(list());
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^Confirm/ })).toHaveLength(1), slow);
  });

  it('a failed payment is neither listed nor counted as unassigned', async () => {
    const { v } = await setup();
    // With two accounts, "your account" names neither.
    await v.accounts.create({ name: 'SBI', kind: 'savings', last4: '2222', openingBalance: 0, openingBalanceDate: '2026-09-01' });
    const sms = (rawText: string) => v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-HDFCBK', rawText, occurredAt: at });
    await sms('Payment of Rs. 80.00 to Shop from your account failed.');
    await sms('Rs. 120.00 debited from your account to Cafe.');
    expect(await v.review.unmatched()).toHaveLength(2);
    await renderUi(list());
    await waitFor(() => expect(screen.getByText(/^1 unassigned below/)).toBeTruthy(), slow);
    expect(screen.queryByText('Shop')).toBeNull();
  });

  it('a link keeps its name for another period, and drops it for another category', async () => {
    const { v, spend } = await setup();
    await spend(5000, 'Lunch');
    await spend(6000, 'October lunch', '2026-10-10T08:00:00Z');
    const range = { start: '2026-11-01', end: '2026-11-30' };
    await renderUi(list({ nonce: 1, filters: { range, categoryIds: [await v.category('Food & Dining')], types: ['expense', 'refund'], label: 'Food & Dining' } }));
    await waitFor(() => expect(screen.getByText('Lunch')).toBeTruthy(), slow);
    await fireEvent.press(screen.getByText('Last month'));
    await waitFor(() => expect(screen.getByText('October lunch')).toBeTruthy(), slow);
    expect(screen.getByText('Filtered: Food & Dining')).toBeTruthy();
    await fireEvent.press(button(/^Filters/));
    await fireEvent.press(button('Travel'));
    await fireEvent.press(button('Show results'));
    await waitFor(() => expect(screen.getByText('Filtered: by type')).toBeTruthy(), slow);
  });

  it('offers no confirm on a deleted payment, and no totals where nothing is counted', async () => {
    const { v } = await setup();
    const sms = (text: string) => v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-HDFCBK', rawText: text, occurredAt: at });
    await sms('Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 603333333333');
    const [paid] = await v.pending.list();
    await v.ingestion.classifyTransaction({ transactionId: paid!.id, targetType: 'expense', categoryId: await v.category('Food & Dining') });
    await sms('Rs. 90.00 debited from A/c XX1111 to Swiggy. UPI Ref: 604444444444');
    const [waiting] = await v.pending.list();
    await renderUi(list());
    await waitFor(() => expect(button(/^Confirm/)).toBeTruthy(), slow);
    expect(screen.getByText('Net')).toBeTruthy();
    await fireEvent.press(button('Unclassified'));
    expect(screen.queryByText('Net')).toBeNull();
    await v.transactions.remove(waiting!.id, 'Not a payment', 'ignored');
    await waitFor(() => expect(screen.getByText('No matching transactions')).toBeTruthy(), slow);
    const remembered = jest.spyOn(v.catalog, 'merchantMemoryForMany');
    await fireEvent.press(button('Deleted'));
    await waitFor(() => expect(screen.getByText('Swiggy')).toBeTruthy(), slow);
    expect(remembered).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /^Confirm/ })).toBeNull();
  });

  it('Back returns to Analytics while its link is on, after closing the search', async () => {
    await setup();
    const handlers: Parameters<typeof BackHandler.addEventListener>[1][] = [];
    const spy = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_e, handler) => {
      handlers.push(handler);
      return { remove: () => void handlers.splice(handlers.indexOf(handler), 1) };
    });
    const { nav, calls } = fakeNavigation();
    const params = { nonce: 1, filters: { types: ['expense'], label: 'Expenses', from: 'Analytics' } };
    await renderUi(<TransactionsScreen navigation={nav} route={{ key: 'Transactions', name: 'Transactions', params } as never} />);
    await fireEvent.press(button('Search transactions'));
    expect(handlers).toHaveLength(1);
    await act(async () => void handlers[0]!({} as never));
    expect(calls).toEqual([]);
    expect(button('Search transactions')).toBeTruthy();
    expect(handlers[0]!({} as never)).toBe(true);
    expect(calls).toEqual([['navigate', 'Analytics']]);
    await fireEvent.press(button('Income'));
    expect(handlers).toEqual([]);
    spy.mockRestore();
  });

  it('a payee link lists that payee and its refunds until another filter is chosen', async () => {
    const { v, account, spend } = await setup();
    const lunch = await spend(5000, 'Lunch');
    await spend(6000, 'Lunch box');
    await v.transactions.recordRefund({ refundOfId: lunch.id, amount: 1000, accountId: account, description: 'Money back', ...when('2026-11-11T08:00:00Z') });
    await renderUi(list({ nonce: 1, filters: { types: ['expense', 'refund'], payees: ['Lunch'], label: 'Lunch' } }));
    await waitFor(() => expect(screen.getByText('Money back')).toBeTruthy(), slow);
    expect(screen.getByText('Filtered: Lunch')).toBeTruthy();
    expect(screen.getByText('Lunch')).toBeTruthy();
    expect(screen.queryByText('Lunch box')).toBeNull();
    await fireEvent.press(button('Expense'));
    await waitFor(() => expect(screen.getByText('Lunch box')).toBeTruthy(), slow);
    expect(screen.queryByText(/^Filtered/)).toBeNull();
  });
});

it('Filters keeps a wrong amount range on screen instead of dropping it', async () => {
  const onApply = jest.fn();
  await renderUi(<FiltersSheet visible onClose={jest.fn()} value={{}} onApply={onApply} onClear={jest.fn()} accounts={[]} categories={[]} />);
  await fireEvent.changeText(screen.getByLabelText('Min amount (₹)'), '500');
  await fireEvent.changeText(screen.getByLabelText('Max amount (₹)'), '100');
  await fireEvent.press(button('Show results'));
  expect(screen.getByText('Must be at least the minimum.')).toBeTruthy();
  expect(screen.getByText('Max amount: Must be at least the minimum.')).toBeTruthy();
  expect(onApply).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('Max amount (₹)'), '');
  await fireEvent.press(button('Bank SMS'));
  await fireEvent.press(button('Show results'));
  expect(onApply).toHaveBeenCalledWith({ sources: ['sms'], minAmount: 50000, maxAmount: undefined });
});

describe('Transaction details', () => {
  it('a deleted captured payment does not come back to Pending, before or after a restore', async () => {
    const { v } = await setup(true);
    await v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-HDFCBK', rawText: 'Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 601111111111', occurredAt: at });
    const [item] = await v.pending.list();
    await renderUi(details(item!.id));
    await waitFor(() => expect(button('Delete transaction')).toBeTruthy(), slow);
    // The message the payment was made from cannot be unlinked: it would be listed and counted again.
    expect(screen.queryByRole('button', { name: 'Unlink' })).toBeNull();
    await fireEvent.press(button('Delete transaction'));
    await fireEvent.press(button('Delete'));
    await waitFor(() => expect(button('Restore')).toBeTruthy(), slow);
    expect(await v.pending.list()).toHaveLength(0);
    expect((await v.transactions.restore(item!.id)).ok).toBe(true);
    expect((await v.pending.list()).map((p) => p.id)).toEqual([item!.id]);
  });

  it('says inside the dialog why a delete was refused', async () => {
    const { v, account, spend } = await setup();
    const lunch = await spend(5000, 'Lunch');
    await v.transactions.recordRefund({ refundOfId: lunch.id, amount: 1000, accountId: account, ...when('2026-11-11T08:00:00Z') });
    await renderUi(details(lunch.id));
    await waitFor(() => expect(button('Delete transaction')).toBeTruthy(), slow);
    await fireEvent.press(button('Delete transaction'));
    await fireEvent.press(button('Delete'));
    await waitFor(() => expect(screen.getAllByText(/refunds first/)).toHaveLength(1), slow);
    expect(screen.getByText('Delete this transaction?')).toBeTruthy();
  });

  it('never picks the other account by itself', async () => {
    const { v } = await setup();
    await v.accounts.create({ name: 'SBI', kind: 'savings', last4: '2222', openingBalance: 0, openingBalanceDate: '2026-09-01' });
    await v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-HDFCBK', rawText: 'Rs. 90.00 debited from A/c XX1111 to Sharma Stores. UPI Ref: 602222222222', occurredAt: at });
    const [item] = await v.pending.list();
    await renderUi(details(item!.id));
    await waitFor(() => expect(button('Classify transaction')).toBeTruthy(), slow);
    await fireEvent.press(button('Classify transaction'));
    await fireEvent.press(button(/^Classification:/));
    await fireEvent.press(button('Transfer / Credit card payment'));
    expect(button('Destination account: not selected')).toBeTruthy();
    expect(button('Save classification')).toBeDisabled();
  });

  it('history says what the status became and what the amount was', async () => {
    const { v, spend } = await setup();
    const lunch = await spend(5000, 'Lunch');
    const real = await v.transactions.details(lunch.id);
    if (!real.ok) throw new Error('details');
    jest.spyOn(v.transactions, 'details').mockResolvedValue({
      ok: true,
      value: {
        ...real.value,
        history: [
          { action: 'update', reason: null, at, before: { amount: 4000 }, after: { amount: 5000 } },
          { action: 'status_change', reason: null, at, before: { status: 'pending' }, after: { status: 'completed' } },
          { action: 'update', reason: null, at },
        ],
      },
    });
    await renderUi(details(lunch.id));
    await waitFor(() => expect(screen.getByText('Edited · amount was ₹40.00')).toBeTruthy(), slow);
    expect(screen.getByText('Marked completed')).toBeTruthy();
    expect(screen.getByText('Edited')).toBeTruthy();
  });

  it('a refund cannot be completed once another refund has used up the purchase', async () => {
    const { v, account, spend } = await setup();
    const shoes = await spend(10000, 'Shoes');
    const refund = (status: string) => v.transactions.recordRefund({ refundOfId: shoes.id, amount: 10000, accountId: account, status, ...when('2026-11-11T08:00:00Z') });
    const first = await refund('pending');
    if (!first.ok) throw new Error(first.error.message);
    expect((await v.transactions.changeStatus({ id: first.value.id, status: 'unknown' })).ok).toBe(true);
    expect((await refund('completed')).ok).toBe(true);
    const again = await v.transactions.changeStatus({ id: first.value.id, status: 'completed' });
    expect(!again.ok && again.error.message).toMatch(/more than what is left to refund/);
  });
});
