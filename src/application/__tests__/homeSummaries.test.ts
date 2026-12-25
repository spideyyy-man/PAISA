import { paisaAndroid, type NativeNotificationEvent } from '../../../modules/paisa-android';
import { asLocalDate } from '../../domain/dates/localDate';
import { uncountedSpend } from '../use-cases/summaries';
import { makeVault, when } from '../../../test/vaultHarness';

async function setup(now = '2026-11-20T12:00:00+05:30') {
  const v = await makeVault();
  v.clock.set(Date.parse(now));
  const open = async (name: string, last4: string) => {
    const a = await v.accounts.create({ name, kind: 'savings', last4, openingBalance: 5000000, openingBalanceDate: '2025-01-01' });
    if (!a.ok) throw new Error('account');
    return a.value.id;
  };
  const hdfc = await open('HDFC', '1111');
  const sbi = await open('SBI', '2222');
  const spend = async (amount: number, at: string, category = 'Food & Dining', status = 'completed') => {
    const r = await v.transactions.create({ type: 'expense', amount, accountId: hdfc, categoryId: await v.category(category), description: 'x', status, ...when(at) });
    if (!r.ok) throw new Error(r.error.message);
    return r.value.id;
  };
  const dash = async () => {
    const r = await v.summaries.dashboard();
    if (!r.ok) throw new Error(r.error.message);
    return r.value;
  };
  return { v, hdfc, sbi, spend, dash };
}

afterEach(() => jest.restoreAllMocks());

test('"spent today" follows the local day, without transfers or pending payments, and less refunds', async () => {
  const { v, hdfc, sbi, spend, dash } = await setup('2026-11-20T23:30:00+05:30');
  const lunch = await spend(50000, '2026-11-20T13:00:00+05:30');
  await spend(9900, '2026-11-20T14:00:00+05:30', 'Food & Dining', 'pending');
  await spend(30000, '2026-11-19T23:50:00+05:30');
  await v.transactions.createTransfer({ type: 'transfer', amount: 100000, fromAccountId: hdfc, toAccountId: sbi, ...when('2026-11-20T15:00:00+05:30') });
  await v.transactions.recordRefund({ refundOfId: lunch, amount: 20000, accountId: hdfc, ...when('2026-11-20T16:00:00+05:30') });
  expect(await dash()).toMatchObject({ today: '2026-11-20', spentToday: 30000 });
  v.clock.set(Date.parse('2026-11-21T00:30:00+05:30'));
  expect(await dash()).toMatchObject({ today: '2026-11-21', spentToday: 0 });
});

test('the slices less the net refunds make the expenses figure', async () => {
  const { v, hdfc, spend, dash } = await setup();
  const shoes = await spend(90000, '2026-10-25T12:00:00+05:30', 'Shopping');
  await spend(100000, '2026-11-05T12:00:00+05:30');
  await v.transactions.recordRefund({ refundOfId: shoes, amount: 40000, accountId: hdfc, ...when('2026-11-06T12:00:00+05:30') });
  const d = await dash();
  expect([d.netRefunds, d.metrics.expenses]).toEqual([40000, 60000]);
  expect(d.topCategories.reduce((s, c) => s + c.amount, 0) + d.otherCategories - d.netRefunds).toBe(d.metrics.expenses);
  const a = await v.summaries.analytics(d.month);
  if (!a.ok) throw new Error();
  expect(a.value.netRefunds).toEqual([expect.objectContaining({ name: 'Shopping', amount: -40000 })]);
});

test('this month is compared with the same days of last month', async () => {
  const { v, spend, dash } = await setup('2026-12-05T12:00:00+05:30');
  await spend(20000, '2026-12-02T12:00:00+05:30');
  expect((await dash()).spendingChange).toBeNull();
  await spend(50000, '2026-11-03T12:00:00+05:30');
  await spend(70000, '2026-11-20T12:00:00+05:30');
  expect((await dash()).spendingChange).toBe(-30000);
  const a = await v.summaries.analytics({ start: asLocalDate('2026-12-01'), end: asLocalDate('2026-12-31') });
  expect(a.ok && a.value).toMatchObject({ previousRange: { start: '2026-11-01', end: '2026-11-05' }, expenseDelta: -30000 });
});

test('the end of a long month compares with the whole shorter month before it', async () => {
  const { spend, dash } = await setup('2026-03-31T12:00:00+05:30');
  await spend(10000, '2026-02-28T12:00:00+05:30');
  await spend(15000, '2026-03-30T12:00:00+05:30');
  expect((await dash()).spendingChange).toBe(5000);
});

test('captured money that is not sorted is reported, never counted', async () => {
  const { v, dash } = await setup();
  const seen = (rawText: string, at: string) => v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-HDFCBK', rawText, occurredAt: Date.parse(at) });
  await seen('Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 601111111111', '2026-11-20T10:00:00+05:30');
  await seen('Rs. 70.00 debited from your account to Metro. UPI Ref: 602222222222', '2026-11-20T10:05:00+05:30');
  await seen('Rs. 900.00 debited from A/c XX1111 to Zomato. UPI Ref: 603333333333', '2026-10-20T10:00:00+05:30');
  const d = await dash();
  expect([d.metrics.expenses, d.unsortedOutgoing]).toEqual([0, 25000]);
  const waiting = await v.pending.list();
  expect(waiting.filter((p) => p.kind === 'evidence')).toHaveLength(1);
  expect(uncountedSpend(d, waiting)).toBe(32000);
  const a = await v.summaries.analytics(d.month);
  expect(a.ok && a.value.unclassified).toEqual({ count: 1, outgoing: 25000, incoming: 0 });
  await seen('Rs. 40.00 debited from A/c XX1111 to Tea. UPI Ref: 604444444444', '2026-11-19T10:00:00+05:30');
  expect(await dash()).toMatchObject({ unsortedOutgoing: 29000, unsortedToday: 25000 });
});

test.each(['pending', 'unknown', 'failed', 'reversed'])('Home and Analytics name the same unsorted money when it is %s', async (status) => {
  const { v, dash } = await setup();
  await v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-HDFCBK', rawText: 'Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 601111111111', occurredAt: Date.parse('2026-11-20T10:00:00+05:30') });
  await v.db.run('UPDATE transactions SET status = ?', [status]);
  const d = await dash();
  const a = await v.summaries.analytics(d.month);
  const waits = status === 'pending' || status === 'unknown';
  expect(uncountedSpend(d, await v.pending.list())).toBe(waits ? 25000 : 0);
  expect(a.ok && a.value.unclassified).toEqual({ count: waits ? 1 : 0, outgoing: waits ? 25000 : 0, incoming: 0 });
});

test('archiving the only accounts does not make Home look new', async () => {
  const { v, hdfc, sbi, dash } = await setup();
  await v.accounts.setArchived(hdfc, true);
  await v.accounts.setArchived(sbi, true);
  expect(await dash()).toMatchObject({ hasAccounts: true, accounts: [] });
});

test('the reminder names the first account still to reconcile', async () => {
  const { v, hdfc, sbi } = await setup();
  expect((await v.reminders.inAppReminder()).accountId).toBe(hdfc);
  await v.reconciliation.reconcile({ accountId: hdfc, statementDate: v.summaries.today(), statementBalance: 5000000, balanceType: 'available' });
  expect((await v.reminders.inAppReminder()).accountId).toBe(sbi);
});

test('one captured payment that cannot be saved does not hold back the rest', async () => {
  const { v } = await setup();
  await v.ctx.repos.collection.setEnabled('sms', true, v.clock.now());
  const item = (eventId: string): NativeNotificationEvent => ({ eventId, packageName: 'sms:AD-HDFCBK', title: null, body: eventId, postedAt: v.clock.now(), parserVersion: 'kotlin' });
  jest.spyOn(paisaAndroid, 'drainNotificationSpool').mockResolvedValue([item('a'), item('b'), item('c')]);
  const ack = jest.spyOn(paisaAndroid, 'acknowledgeNotificationSpool').mockResolvedValue();
  const saved = await v.reminders.drainNativeNotifications(async (i) => {
    if (i.externalEventId === 'b') throw new Error('bad row');
    return { ok: true };
  });
  expect(saved).toBe(2);
  expect(ack.mock.calls[0]![1]).toEqual(['a', 'c']);
  expect((await v.catalog.collectionHealth()).find((h) => h.source === 'sms')).toMatchObject({ eventsFailed: 1, lastErrorMessage: expect.stringMatching(/could not be saved/) });
});
