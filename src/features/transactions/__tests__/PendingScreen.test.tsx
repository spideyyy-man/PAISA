import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { usePreferences } from '../../../app/state/preferences';
import { useSession } from '../../../app/state/session';
import { err } from '../../../shared/result';
import { invariant } from '../../../domain/errors';
import { fakeNavigation, renderUi } from '../../../../test/renderUi';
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

type Vault = Awaited<ReturnType<typeof setup>>['v'];

async function show(v: Vault, listen?: (event: string, run: () => void) => void) {
  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  const { nav, calls } = fakeNavigation();
  if (listen) Object.assign(nav, { addListener: (event: string, run: () => void) => (listen(event, run), () => undefined) });
  await renderUi(<PendingScreen navigation={nav} route={{ key: 'p', name: 'Pending' }} />);
  return calls;
}

/** Taps are ignored for a moment after a card leaves. */
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 450))));
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const paid = (amount: string, to: string, ref: string) => `Rs. ${amount} debited from A/c XX1111 to ${to}. UPI Ref: ${ref}`;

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
  // Some apps pad the reference with zeros.
  expect(await v.pending.findRecorded({ ...seen, reference: '000601111111111' })).toMatchObject({ waiting: true });
  expect(await v.pending.findRecorded({ ...seen, reference: null })).not.toBeNull();
  expect(await v.pending.findRecorded({ ...seen, reference: '609999999999' })).toBeNull();
  expect(await v.pending.findRecorded({ ...seen, direction: 'credit', reference: null })).toBeNull();
});

test('the screen fills in the amount and records the payment with one tick', async () => {
  const { v, sms } = await setup();
  await sms('Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 601111111111');
  await show(v);
  expect((await screen.findByLabelText('Amount paid to Swiggy')).props.value).toBe('250');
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
  expect((await v.pending.list()).find((i) => i.kind === 'evidence')).toMatchObject({ duplicate: { description: 'Cafe', localDate: '2026-11-20' } });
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

test('recording on another account moves the payment there', async () => {
  const { v, sms, spent } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  const [item] = await v.pending.list();
  const sbi = (await v.ctx.repos.accounts.list()).find((a) => a.name === 'SBI')!.id;
  await v.pending.record(item!, { ...choice, amount: item!.amount, accountId: sbi, categoryId: item!.categoryId });
  expect(await spent()).toBe(1000000);
  expect((await v.ctx.repos.accounts.balances()).find((b) => b.accountId === sbi)!.calculated).toBe(1000000 - 25000);
});

test('a payee remembered as a transfer is preselected as one', async () => {
  const { v, hdfc, sms } = await setup();
  const sbi = (await v.ctx.repos.accounts.list()).find((a) => a.name === 'SBI')!.id;
  await sms(paid('500.00', 'Asha Self', '601111111111'));
  const [first] = await v.pending.list();
  await v.pending.record(first!, { amount: first!.amount, accountId: hdfc, targetType: 'transfer', categoryId: null, counterpartyAccountId: sbi });
  await sms(paid('700.00', 'Asha Self', '602222222222'));
  expect(await v.pending.list()).toMatchObject([{ amount: 70000, targetType: 'transfer', counterpartyAccountId: sbi }]);
});

test('a payment with no account still gets a category guess, but a card bill does not', async () => {
  const { v, sms } = await setup();
  await sms('Rs. 120.00 debited from your account to Swiggy. UPI Ref: 603333333333');
  expect((await v.pending.list())[0]).toMatchObject({ kind: 'evidence', categoryId: await v.category('Food & Dining') });
  await sms('Rs. 900.00 debited from your account to BillDesk for credit card bill. UPI Ref: 604444444444');
  expect((await v.pending.list()).find((i) => i.amount === 90000)).toMatchObject({ kind: 'evidence', categoryId: null });
});

test('a payment of unclear status counts as spending once ticked; a cash withdrawal does not', async () => {
  const { v, hdfc, sms } = await setup();
  await sms('Rs. 500.00 debited from A/c XX1111 to Swiggy is pending. UPI Ref: 614444444444');
  const [item] = await v.pending.list();
  await v.pending.record(item!, { ...choice, amount: item!.amount, accountId: hdfc, categoryId: null });
  expect(await v.transactions.details(item!.id)).toMatchObject({ ok: true, value: { type: 'expense', status: 'completed' } });
  expect(await v.pending.list()).toMatchObject([{ id: item!.id, confirmed: true }]);
  await sms('Rs. 2000.00 withdrawn from A/c XX1111 at ATM is pending. Ref: 615555555555');
  const atm = (await v.pending.list()).find((i) => i.amount === 200000)!;
  await v.pending.record(atm, { ...choice, amount: atm.amount, accountId: hdfc, categoryId: null });
  expect(await v.transactions.details(atm.id)).toMatchObject({ ok: true, value: { type: 'unclassified_outgoing', status: 'completed' } });
});

test('a payment with no name shows its message, and the typed name is saved', async () => {
  const { v, hdfc, sms } = await setup();
  await sms('Rs. 75.00 debited from A/c XX1111. UPI Ref: 605555555555');
  const [item] = await v.pending.list();
  expect(item!.rawText).toContain('75.00');
  await v.pending.record(item!, { ...choice, amount: item!.amount, accountId: hdfc, categoryId: await v.category('Groceries'), description: 'Milk booth' });
  expect(await v.transactions.details(item!.id)).toMatchObject({ ok: true, value: { description: 'Milk booth' } });
});

test('two quick ticks keep both marks', async () => {
  const { v, sms } = await setup();
  await sms('Rs. 120.00 debited from your account to Cafe. UPI Ref: 603333333333');
  await sms('Rs. 80.00 debited from your account to Shop. UPI Ref: 604444444444');
  const items = await v.pending.list();
  await Promise.all(items.map((i) => v.pending.record(i, { ...choice, amount: i.amount, accountId: null, categoryId: null })));
  expect((await v.pending.list()).filter((i) => i.confirmed)).toHaveLength(2);
});

test('undoing a cross brings back the possible-copy link', async () => {
  const { v, sms } = await setup();
  await v.ingestion.ingestObservation({ source: 'notification', packageName: 'com.google.android.apps.nbu.paisa.user', title: 'Payment sent', rawText: 'Paid ₹75.00 to Cafe', occurredAt: at });
  await sms(paid('75.00', 'Cafe', '601234567890'));
  const all = await v.pending.list();
  const copy = all.find((i) => i.kind === 'evidence')!;
  const tx = all.find((i) => i.kind === 'tx')!;
  await v.ctx.repos.imports.insertCandidate({ id: v.ctx.ids.uuid(), evidenceId: copy.id, transactionId: tx.id, score: 40, reasons: ['account'], status: 'open' }, at);
  const gone = await v.pending.reject(copy);
  if (!gone.ok) throw new Error('reject');
  expect(await v.ctx.repos.imports.candidatesFor(copy.id, 'open')).toHaveLength(0);
  await v.pending.undo(gone.value);
  expect(await v.ctx.repos.imports.candidatesFor(copy.id, 'open')).toHaveLength(1);
});

test('statement rows never crowd captured payments out', async () => {
  const { v, sms } = await setup();
  await sms('Rs. 120.00 debited from your account to Cafe. UPI Ref: 603333333333');
  const list = jest.spyOn(v.ctx.repos.imports, 'pendingEvidence');
  await v.pending.list();
  expect(list.mock.calls.every((c) => c[2]?.includes('sms') && !c[2].includes('csv_import'))).toBe(true);
});

test('the notice counts exactly what Pending lists', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  expect(await v.notifications.list()).toContainEqual(expect.objectContaining({ id: 'review', title: '1 payment to check', target: 'Pending' }));
  await v.pending.reject((await v.pending.list())[0]!);
  expect((await v.notifications.list()).map((n) => n.id)).not.toContain('review');
});

test('two crosses can both be undone, and a tap right after one is ignored', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await sms(paid('90.00', 'Sharma Stores', '602222222222'));
  await show(v);
  await screen.findByLabelText('Amount paid to Swiggy');
  await press('Remove: Swiggy');
  await screen.findByRole('button', { name: 'Undo remove: Swiggy' });
  await press('Remove: Sharma Stores');
  expect(await v.pending.list()).toHaveLength(1);
  await settle();
  await press('Remove: Sharma Stores');
  await fireEvent.press(await screen.findByRole('button', { name: 'Undo remove: Sharma Stores (2)' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Undo remove: Swiggy' }));
  await waitFor(async () => expect(await v.pending.list()).toHaveLength(2));
});

test('recording one payment keeps what was typed on another, and closing the keyboard records nothing', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await sms(paid('90.00', 'Sharma Stores', '602222222222'));
  const calls = await show(v);
  const field = await screen.findByLabelText('Amount paid to Sharma Stores');
  await fireEvent.changeText(field, '95');
  await fireEvent(field, 'submitEditing');
  expect(await v.pending.list()).toHaveLength(2);
  await press('Record: Swiggy');
  await fireEvent.press(await screen.findByRole('button', { name: 'Open' }));
  expect(calls.at(-1)).toEqual(['navigate', 'TransactionDetails', { id: expect.any(String) }]);
  expect(screen.getByLabelText('Amount paid to Sharma Stores').props.value).toBe('95');
});

test('a tick on an untouched suggestion without an account keeps the payment for later', async () => {
  const { v, sms } = await setup();
  await sms('Rs. 120.00 debited from your account to Swiggy. UPI Ref: 603333333333');
  await show(v);
  await screen.findByLabelText('Amount paid to Swiggy');
  await press('Record: Swiggy');
  await waitFor(async () => expect(await v.pending.list()).toMatchObject([{ confirmed: true }]));
});

test('a failure is shown and the payment stays', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await show(v);
  await screen.findByLabelText('Amount paid to Swiggy');
  jest.spyOn(v.pending, 'record').mockResolvedValueOnce(err(invariant('x', 'That did not work.'))).mockRejectedValueOnce(new Error('disk'));
  await press('Record: Swiggy');
  expect(await screen.findByText('Swiggy: That did not work.')).toBeTruthy();
  await press('Record: Swiggy');
  expect(await screen.findByText('Swiggy: Could not save that. Try again.')).toBeTruthy();
  expect(await v.pending.list()).toHaveLength(1);
});

test('ready payments are recorded together; one the user changed is left alone', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await sms(paid('300.00', 'Zomato', '602222222222'));
  await sms(paid('400.00', 'Dominos', '603333333333'));
  await show(v);
  await fireEvent.changeText(await screen.findByLabelText('Amount paid to Dominos'), '410');
  await press('Record 2 ready');
  await press('Record');
  expect(await screen.findByText('Recorded 2 payments.')).toBeTruthy();
  await waitFor(async () => expect(await v.pending.list()).toMatchObject([{ description: 'Dominos' }]));
});

test('a category outside the first few is picked from the full list', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await show(v);
  await screen.findByLabelText('Amount paid to Swiggy');
  expect(screen.queryByRole('button', { name: 'Health' })).toBeNull();
  await press('All categories');
  await press('Health');
  await press('Record: Swiggy');
  await waitFor(async () => expect(await v.pending.list()).toHaveLength(0));
  expect((await v.transactions.search({}, null, 1)).items[0]).toMatchObject({ categoryName: 'Health' });
});

test('hidden amounts stay hidden here until tapped', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await show(v);
  await screen.findByLabelText('Amount paid to Swiggy');
  await act(async () => usePreferences.getState().set({ privacyMode: true }));
  expect(screen.queryByLabelText('Amount paid to Swiggy')).toBeNull();
  await press(/^Amount paid to Swiggy is hidden/);
  expect(screen.getByLabelText('Amount paid to Swiggy').props.value).toBe('250');
});

test('an amount shown once is hidden again after leaving the tab', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  let blur: () => void = () => undefined;
  await show(v, (event, run) => {
    if (event === 'blur') blur = run;
  });
  await screen.findByLabelText('Amount paid to Swiggy');
  await act(async () => usePreferences.getState().set({ privacyMode: true }));
  await press(/^Amount paid to Swiggy is hidden/);
  expect(screen.getByLabelText('Amount paid to Swiggy')).toBeTruthy();
  await act(async () => blur());
  expect(screen.queryByLabelText('Amount paid to Swiggy')).toBeNull();
});

test('cash choices are offered only where the account allows them', async () => {
  const { v } = await setup();
  const wallet = await v.accounts.create({ name: 'Purse', kind: 'wallet', last4: '3333', openingBalance: 0, openingBalanceDate: '2026-11-01' });
  if (!wallet.ok) throw new Error('wallet');
  await v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-HDFCBK', rawText: 'Rs. 90.00 credited to A/c XX3333 from Rahul. UPI Ref: 602222222222', occurredAt: at });
  await show(v);
  await screen.findByLabelText('Amount received from Rahul');
  expect(screen.queryByRole('button', { name: 'Cash deposit' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Refund' })).toBeTruthy();
});

test('pulling down fetches what was caught while Paisa was open', async () => {
  const { v } = await setup();
  const drain = jest.spyOn(v.reminders, 'drainNativeNotifications').mockImplementation(async (ingest) => {
    await ingest({ source: 'sms', externalEventId: 'e1', sender: 'AD-HDFCBK', rawText: paid('250.00', 'Swiggy', '601111111111'), occurredAt: at });
    return 1;
  });
  const calls = await show(v);
  await screen.findByText('Nothing pending');
  await press('Turn on capture');
  expect(calls.at(-1)).toEqual(['navigate', 'Collection']);
  let page = screen.getByText('Nothing pending').parent;
  while (page && !page.props.refreshControl) page = page.parent;
  await act(async () => page!.props.refreshControl.props.onRefresh());
  expect(drain).toHaveBeenCalled();
  expect(await screen.findByLabelText('Amount paid to Swiggy')).toBeTruthy();
});

test('pulling down says when caught payments could not be read', async () => {
  const { v } = await setup();
  jest.spyOn(v.reminders, 'drainNativeNotifications').mockRejectedValueOnce(new Error('queue'));
  await show(v);
  let page = (await screen.findByText('Nothing pending')).parent;
  while (page && !page.props.refreshControl) page = page.parent;
  await act(async () => page!.props.refreshControl.props.onRefresh());
  expect(await screen.findByText(/^Could not check for new payments/)).toBeTruthy();
});

test('a type picked without its details is asked about, not dropped', async () => {
  const { v, sms } = await setup();
  const cash = await v.accounts.create({ name: 'Wallet', kind: 'cash', openingBalance: 0, openingBalanceDate: '2026-11-01' });
  if (!cash.ok) throw new Error('cash');
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await sms('Rs. 90.00 credited to A/c XX1111 from Rahul. UPI Ref: 602222222222');
  await show(v);
  await screen.findByLabelText('Amount paid to Swiggy');
  const record = jest.spyOn(v.pending, 'record');
  await press('To my own account');
  await press('Record: Swiggy');
  expect(await screen.findByText('Choose the other account.')).toBeTruthy();
  await press('To my own account');
  expect(screen.queryByText('Choose the other account.')).toBeNull();
  await press('Refund');
  await press('Record: Rahul');
  expect(await screen.findByText('Choose a category.')).toBeTruthy();
  expect(record).not.toHaveBeenCalled();
});

test('the list reads what it remembers about payees once', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await sms(paid('90.00', 'Sharma Stores', '602222222222'));
  await sms('Rs. 120.00 debited from your account to Cafe. UPI Ref: 603333333333');
  const get = jest.spyOn(v.ctx.repos.settings, 'get');
  expect(await v.pending.list()).toHaveLength(3);
  expect(get.mock.calls.filter(([key]) => key === 'merchant_memory')).toHaveLength(1);
});

test('a tap right after a slow reload moves the cards is ignored', async () => {
  const { v, sms } = await setup();
  await sms('Rs. 120.00 debited from your account to Cafe. UPI Ref: 603333333333');
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await show(v);
  await screen.findByLabelText('Amount paid to Swiggy');
  const list = v.pending.list;
  jest.spyOn(v.pending, 'list').mockImplementation(async () => {
    await new Promise((r) => setTimeout(r, 600));
    return list();
  });
  const record = jest.spyOn(v.pending, 'record');
  await press('Record: Cafe');
  await screen.findByText('Waiting for details · 1', {}, { timeout: 4000 });
  await press('Record: Swiggy');
  expect(record).toHaveBeenCalledTimes(1);
});

test('a payment the bank has not confirmed says so and is not recorded in the batch', async () => {
  const { v, sms } = await setup();
  await sms(paid('90.00', 'Sharma Stores', '605555555555'));
  const [known] = await v.pending.list();
  await v.pending.record(known!, { ...choice, amount: known!.amount, accountId: known!.accountId, categoryId: await v.category('Groceries') });
  await sms('Rs. 95.00 debited from A/c XX1111 to Sharma Stores is processing. UPI Ref: 604444444444');
  await sms('Rs. 70.00 debited from your account to Cafe is processing. UPI Ref: 606666666666');
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await sms(paid('300.00', 'Zomato', '602222222222'));
  const items = await v.pending.list();
  expect(items.find((i) => i.amount === 9500)).toMatchObject({ kind: 'tx', unconfirmed: true, categoryId: await v.category('Groceries') });
  expect(items.find((i) => i.amount === 7000)).toMatchObject({ kind: 'evidence', unconfirmed: true });
  expect(items.find((i) => i.amount === 25000)).toMatchObject({ unconfirmed: false });
  await show(v);
  expect(await screen.findAllByText(/^Not confirmed by the bank yet/)).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Record 2 ready' })).toBeTruthy();
});

test('a filed category that was archived is no longer suggested', async () => {
  const { v, sms } = await setup();
  const made = await v.catalog.createCategory({ name: 'Old', kind: 'expense', icon: 'gift' });
  if (!made.ok) throw new Error('category');
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  const [item] = await v.pending.list();
  await v.db.run('UPDATE transactions SET category_id = ? WHERE id = ?', [made.value.id, item!.id]);
  expect(await v.pending.list()).toMatchObject([{ categoryId: made.value.id }]);
  await v.catalog.setCategoryArchived(made.value.id, true);
  expect(await v.pending.list()).toMatchObject([{ categoryId: null }]);
});

test('a waiting payment is found before an unrelated finished one of the same amount', async () => {
  const { v, hdfc, sms } = await setup();
  const tea = await v.transactions.create({ type: 'expense', amount: 5000, accountId: hdfc, categoryId: await v.category('Groceries'), description: 'Tea', occurredAt: at - 86_400_000, tzOffsetMin: 330 });
  if (!tea.ok) throw new Error('tea');
  const seen = { amount: 5000 as never, direction: 'debit' as const, localDate: '2026-11-20' as never, reference: null };
  expect(await v.pending.findRecorded(seen)).toMatchObject({ id: tea.value.id, waiting: false });
  await sms('Rs. 50.00 debited from your account to Cafe.');
  expect(await v.pending.findRecorded(seen)).toMatchObject({ description: 'Cafe', waiting: true });
});

test('editing keeps the batch button in place, and a failed batch names the payment', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await sms(paid('300.00', 'Zomato', '602222222222'));
  await show(v);
  await screen.findByLabelText('Amount paid to Zomato');
  jest.spyOn(v.pending, 'record').mockResolvedValueOnce(err(invariant('x', 'That did not work.')));
  await press('Record 2 ready');
  expect(screen.getAllByText(/ · HDFC$/)).toHaveLength(2);
  await press('Record');
  expect(await screen.findByText(/^Recorded 0 of 2\. (Swiggy|Zomato): That did not work\.$/)).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Amount paid to Zomato'), '310');
  expect(screen.getByRole('button', { name: 'Record 1 ready' })).toBeDisabled();
  expect(screen.getByText('Payments you have edited are recorded one by one.')).toBeTruthy();
  // Back to what it was, so it is ready again.
  await fireEvent.changeText(screen.getByLabelText('Amount paid to Zomato'), '300');
  expect(screen.getByRole('button', { name: 'Record 2 ready' })).toBeEnabled();
});

test('a failed reload keeps the cards and what was typed', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await show(v);
  await fireEvent.changeText(await screen.findByLabelText('Amount paid to Swiggy'), '260');
  jest.spyOn(v.pending, 'list').mockRejectedValueOnce(new Error('disk'));
  await act(async () => v.ctx.events.emit('transactions'));
  expect(await screen.findByText(/^Could not refresh/)).toBeTruthy();
  expect(screen.getByLabelText('Amount paid to Swiggy').props.value).toBe('260');
});

test('leaving the tab clears the last result; undo stays until closed', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await sms(paid('90.00', 'Sharma Stores', '602222222222'));
  let blur: () => void = () => undefined;
  await show(v, (event, run) => {
    if (event === 'blur') blur = run;
  });
  await screen.findByLabelText('Amount paid to Swiggy');
  await press('Remove: Sharma Stores');
  await screen.findByRole('button', { name: 'Undo remove: Sharma Stores' });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove: Sharma Stores' })).toBeNull());
  await settle();
  await press('Record: Swiggy');
  await screen.findByText('Recorded Swiggy.');
  await act(async () => blur());
  expect(screen.queryByText('Recorded Swiggy.')).toBeNull();
  await press('Close undo');
  expect(screen.queryByRole('button', { name: /^Undo remove/ })).toBeNull();
});

test('closing an undo drops only the one it names', async () => {
  const { v, sms } = await setup();
  await sms(paid('250.00', 'Swiggy', '601111111111'));
  await sms(paid('90.00', 'Sharma Stores', '602222222222'));
  await show(v);
  await screen.findByLabelText('Amount paid to Swiggy');
  await press('Remove: Swiggy');
  await screen.findByRole('button', { name: 'Undo remove: Swiggy' });
  await settle();
  await press('Remove: Sharma Stores');
  await screen.findByRole('button', { name: 'Undo remove: Sharma Stores (2)' });
  await press('Close undo');
  expect(screen.getByRole('button', { name: 'Undo remove: Swiggy' })).toBeTruthy();
});
