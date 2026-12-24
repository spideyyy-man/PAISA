import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useSession } from '../../../app/state/session';
import { renderUi } from '../../../../test/renderUi';
import { makeVault } from '../../../../test/vaultHarness';
import { PendingScreen } from '../PendingScreen';

const at = Date.parse('2026-11-20T10:00:00+05:30');

async function setup() {
  const v = await makeVault({ autoFile: true });
  v.clock.set(at);
  const open = async (name: string, last4: string) => {
    const a = await v.accounts.create({ name, kind: 'savings', last4, openingBalance: 1000000, openingBalanceDate: '2026-11-01' });
    if (!a.ok) throw new Error('account');
    return a.value.id;
  };
  const hdfc = await open('HDFC', '1111');
  await open('SBI', '2222');
  const sms = (rawText: string) => v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-HDFCBK', rawText, occurredAt: at });
  const spent = async () => (await v.ctx.repos.accounts.balances()).find((b) => b.accountId === hdfc)!.calculated;
  return { v, hdfc, sms, spent };
}

const choice = { targetType: 'expense' as const, counterpartyAccountId: null };

test('a tick without details keeps it pending; with a category and a corrected amount it is recorded', async () => {
  const { v, sms, spent } = await setup();
  await sms('Rs. 90.00 debited from A/c XX1111 to Sharma Stores. UPI Ref: 602222222222');
  const [item] = await v.pending.list();
  expect(item).toMatchObject({ amount: 9000, categoryId: null, confirmed: false });

  const first = await v.pending.record(item!, { ...choice, amount: item!.amount, accountId: item!.accountId, categoryId: null });
  expect(first.ok && first.value.done).toBe(false);
  expect(await v.pending.list()).toMatchObject([{ id: item!.id, confirmed: true }]);

  const second = await v.pending.record(item!, { ...choice, amount: 9500 as never, accountId: item!.accountId, categoryId: await v.category('Groceries') });
  expect(second.ok && second.value.done).toBe(true);
  expect(await v.pending.list()).toHaveLength(0);
  expect(await spent()).toBe(1000000 - 9500);
});

test('a cross removes the payment, and undo brings it back', async () => {
  const { v, sms, spent } = await setup();
  await sms('Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 601111111111');
  const [item] = await v.pending.list();
  expect(item!.categoryId).toBe(await v.category('Food & Dining'));
  const gone = await v.pending.reject(item!);
  expect(await v.pending.list()).toHaveLength(0);
  expect(await spent()).toBe(1000000);
  if (!gone.ok) throw new Error('reject');
  await v.pending.undo(gone.value);
  expect(await v.pending.list()).toHaveLength(1);
  expect(await spent()).toBe(1000000 - 25000);
});

test('a payment with no account is listed too, and needs one only once details are filled in', async () => {
  const { v, hdfc, sms, spent } = await setup();
  await sms('Rs. 120.00 debited from your account to Cafe. UPI Ref: 603333333333');
  const [item] = await v.pending.list();
  expect(item).toMatchObject({ kind: 'evidence', accountId: null });
  const noDetails = await v.pending.record(item!, { ...choice, amount: item!.amount, accountId: null, categoryId: null });
  expect(noDetails.ok && noDetails.value.done).toBe(false);
  const food = await v.category('Food & Dining');
  const noAccount = await v.pending.record(item!, { ...choice, amount: item!.amount, accountId: null, categoryId: food });
  expect(noAccount.ok).toBe(false);
  const filled = await v.pending.record(item!, { ...choice, amount: item!.amount, accountId: hdfc, categoryId: food });
  expect(filled.ok && filled.value.done).toBe(true);
  expect(await spent()).toBe(1000000 - 12000);
});

test('a receipt for something already captured is recognised', async () => {
  const { v, sms } = await setup();
  await sms('Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 601111111111');
  const seen = { amount: 25000 as never, direction: 'debit' as const, localDate: '2026-11-20' as never };
  expect(await v.pending.findRecorded({ ...seen, reference: '601111111111' })).toMatchObject({ waiting: true });
  expect(await v.pending.findRecorded({ ...seen, reference: null })).not.toBeNull();
  expect(await v.pending.findRecorded({ ...seen, reference: '609999999999' })).toBeNull();
  expect(await v.pending.findRecorded({ ...seen, direction: 'credit', reference: null })).toBeNull();
});

test('the screen fills in the amount and records the payment with one tick', async () => {
  const { v, sms } = await setup();
  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  await sms('Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 601111111111');
  await renderUi(<PendingScreen />);
  expect((await screen.findByLabelText('Amount paid (₹)')).props.value).toBe('250');
  await fireEvent.press(screen.getByRole('button', { name: /^Record:/ }));
  await waitFor(async () => expect(await v.pending.list()).toHaveLength(0));
  expect(await screen.findByText('Nothing pending')).toBeTruthy();
});

test('an SBI alert with no currency symbol is captured', async () => {
  const { v, sms } = await setup();
  await sms('Dear UPI user A/C X1111 debited by 500.0 on date 20Nov26 trf to RAHUL Refno 436512345678');
  expect(await v.pending.list()).toMatchObject([{ amount: 50000, direction: 'debit' }]);
});

test('a crossed payment does not come back when the payment app announces it too', async () => {
  const { v, sms, spent } = await setup();
  await sms('Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 601111111111');
  const [item] = await v.pending.list();
  await v.pending.reject(item!);
  await v.ingestion.ingestObservation({ source: 'notification', packageName: 'com.google.android.apps.nbu.paisa.user', title: 'Payment sent', rawText: 'Paid ₹250.00 to Swiggy', occurredAt: at + 60_000 });
  expect(await v.pending.list()).toHaveLength(0);
  expect(await spent()).toBe(1000000);
});

test('the copy with no account is flagged once the bank SMS has posted the payment', async () => {
  const { v, sms } = await setup();
  await v.ingestion.ingestObservation({ source: 'notification', packageName: 'com.google.android.apps.nbu.paisa.user', title: 'Payment sent', rawText: 'Paid ₹75.00 to Cafe', occurredAt: at });
  await sms('Rs. 75.00 debited from A/c XX1111 to Cafe. UPI Ref: 601234567890');
  expect((await v.pending.list()).find((i) => i.kind === 'evidence')).toMatchObject({ duplicate: true });
});

test('sharing something captured but not yet posted is recognised, and failed captures are not listed', async () => {
  const { v, sms } = await setup();
  await sms('Rs. 120.00 debited from your account to Cafe.');
  await sms('Payment of Rs. 80.00 to Shop from your account failed.');
  expect(await v.pending.list()).toHaveLength(1);
  const found = await v.pending.findRecorded({ amount: 12000 as never, direction: 'debit', localDate: '2026-11-20' as never, reference: null });
  expect(found).toMatchObject({ waiting: true });
});

test('a payment whose amount was corrected is still recognised when its receipt or app alert arrives', async () => {
  const { v, sms } = await setup();
  await sms('Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 601111111111');
  const [item] = await v.pending.list();
  await v.pending.record(item!, { amount: 27500 as never, accountId: item!.accountId, targetType: 'expense', categoryId: null, counterpartyAccountId: null });
  const seen = { amount: 25000 as never, direction: 'debit' as const, localDate: '2026-11-20' as never, reference: '601111111111' };
  expect(await v.pending.findRecorded(seen)).toMatchObject({ id: item!.id, amount: 27500 });
  expect(await v.pending.findRecorded({ ...seen, direction: 'credit' })).toBeNull();
  await v.ingestion.ingestObservation({ source: 'notification', packageName: 'com.google.android.apps.nbu.paisa.user', title: 'Payment sent', rawText: 'Paid ₹250.00 to Swiggy. UPI Ref: 601111111111', occurredAt: at + 60_000 });
  expect(await v.pending.list()).toHaveLength(1);
});

test('a shared payment approved without a category counts as spending and waits for its details', async () => {
  const { v, sms } = await setup();
  await sms('Rs. 10.00 debited from A/c XX1111 to Tea. UPI Ref: 601111111119');
  const accountId = (await v.pending.list())[0]!.accountId;
  const out = await v.ingestion.ingestObservation({ source: 'share_intent', accountId, rawText: 'Paid Rs. 99.00 to Metro Card. UPI Ref No: 777712345678. Payment successful', occurredAt: at });
  if (!out.ok || !('transactionId' in out.value)) throw new Error('not recorded');
  const id = out.value.transactionId;
  expect(await v.pending.record({ id, kind: 'tx' }, { amount: 9900 as never, accountId, targetType: 'expense', categoryId: null, counterpartyAccountId: null })).toMatchObject({ ok: true, value: { done: false } });
  expect((await v.pending.list()).find((i) => i.id === id)).toMatchObject({ confirmed: true });
  expect(await v.transactions.details(id)).toMatchObject({ ok: true, value: { type: 'expense' } });
});
