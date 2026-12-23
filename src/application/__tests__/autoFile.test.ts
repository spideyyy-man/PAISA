import { asLocalDate, weekRange } from '../../domain/dates/localDate';
import { guessCategoryName } from '../../domain/transactions/autoFile';
import { makeVault } from '../../../test/vaultHarness';

const at = (time: string) => Date.parse(`2026-11-20T${time}:00+05:30`);

async function setup() {
  const v = await makeVault({ autoFile: true });
  const open = async (name: string, last4: string) => {
    const a = await v.accounts.create({ name, institution: name, kind: 'savings', last4, openingBalance: 5000000, openingBalanceDate: '2026-11-01' });
    if (!a.ok) throw new Error('account');
    return a.value.id;
  };
  const hdfc = await open('HDFC', '1111');
  const sbi = await open('SBI', '2222');
  const sms = async (rawText: string, time = '10:00') => {
    const out = await v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-HDFCBK', rawText, occurredAt: at(time) });
    if (!out.ok || !('transactionId' in out.value)) throw new Error(`not posted: ${JSON.stringify(out)}`);
    return (await v.ctx.repos.transactions.findById(out.value.transactionId))!;
  };
  return { v, hdfc, sbi, sms };
}

test('a known merchant is filed with no input; an unknown one is counted but flagged', async () => {
  const { v, sms } = await setup();
  const known = await sms('Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 601111111111');
  expect(known).toMatchObject({ type: 'expense', categoryId: await v.category('Food & Dining'), needsReview: false });
  const unknown = await sms('Rs. 90.00 debited from A/c XX1111 to Sharma Stores. UPI Ref: 602222222222', '11:00');
  expect(unknown).toMatchObject({ type: 'expense', categoryId: await v.category('Uncategorised'), needsReview: true });
  const totals = await v.summaries.periodSummary(weekRange(asLocalDate('2026-11-20')));
  expect(totals.expenses).toBe(34000);
});

test('correcting an unknown merchant once teaches the next payment', async () => {
  const { v, sms } = await setup();
  const first = await sms('Rs. 90.00 debited from A/c XX1111 to Sharma Stores. UPI Ref: 602222222222');
  const groceries = await v.category('Groceries');
  const fixed = await v.ingestion.classifyTransaction({ transactionId: first.id, targetType: 'expense', categoryId: groceries });
  expect(fixed.ok).toBe(true);
  const next = await sms('Rs. 120.00 debited from A/c XX1111 to Sharma Stores. UPI Ref: 603333333333', '12:00');
  expect(next).toMatchObject({ categoryId: groceries, needsReview: false });
});

test('the same UPI reference leaving one account and reaching another becomes one transfer', async () => {
  const { v, sms } = await setup();
  const out = await sms('Rs. 1000.00 debited from A/c XX1111 to SBI. UPI Ref: 604444444444');
  const inn = await sms('Rs. 1000.00 credited to A/c XX2222. UPI Ref: 604444444444', '10:01');
  expect(inn.id).toBe(out.id);
  expect(inn.type).toBe('transfer');
  const totals = await v.summaries.periodSummary(weekRange(asLocalDate('2026-11-20')));
  expect([totals.income, totals.expenses]).toEqual([0, 0]);
});

test('a self-transfer whose second side needed an account picked is still one transfer', async () => {
  const { v, sbi, sms } = await setup();
  const out = await sms('Rs. 700.00 debited from A/c XX1111 to SBI. UPI Ref: 607777777777');
  const unknown = await v.ingestion.ingestObservation({ source: 'sms', sender: 'AD-SBIINB', rawText: 'Rs. 700.00 credited to your account. UPI Ref: 607777777777', occurredAt: at('10:02') });
  if (!unknown.ok || unknown.value.kind !== 'needs_review_ambiguous_account') throw new Error(JSON.stringify(unknown));
  const done = await v.ingestion.confirmEvidenceAccount({ evidenceId: unknown.value.evidenceId, accountId: sbi });
  expect(done.ok && [done.value.id, done.value.type]).toEqual([out.id, 'transfer']);
});

test.each([['sms', 'notification'], ['notification', 'sms']] as const)('one payment seen by %s then %s is counted once', async (first, second) => {
  const { v } = await setup();
  const seen = {
    sms: { source: 'sms' as const, sender: 'AD-HDFCBK', rawText: 'Rs. 340.00 debited from A/c XX1111 to Zomato. UPI Ref: 608888888888' },
    notification: { source: 'notification' as const, packageName: 'com.google.android.apps.nbu.paisa.user', title: 'Payment sent', rawText: 'Paid ₹340.00 to Zomato from A/c XX1111' },
  };
  await v.ingestion.ingestObservation({ ...seen[first], occurredAt: at('10:00') });
  await v.ingestion.ingestObservation({ ...seen[second], occurredAt: at('10:01') });
  expect((await v.summaries.periodSummary(weekRange(asLocalDate('2026-11-20')))).expenses).toBe(34000);
});

test('a category chosen for one unnamed payment is not copied to the next', async () => {
  const { v, sms } = await setup();
  const first = await sms('Rs. 15000.00 debited from A/c XX1111. UPI Ref: 611111111111');
  await v.ingestion.classifyTransaction({ transactionId: first.id, targetType: 'expense', categoryId: await v.category('Rent') });
  const next = await sms('Rs. 40.00 debited from A/c XX1111. UPI Ref: 612222222222', '11:00');
  expect(next).toMatchObject({ categoryId: await v.category('Uncategorised'), needsReview: true });
});

test('a refund credit is not counted as income', async () => {
  const { sms } = await setup();
  const back = await sms('Refund of Rs. 500.00 credited to A/c XX1111. UPI Ref: 613333333333');
  expect(back.type).toBe('unclassified_incoming');
});

test('a payment first seen as pending is filed once it completes', async () => {
  const { sms } = await setup();
  const first = await sms('Rs. 500.00 debited from A/c XX1111 to Swiggy is pending. UPI Ref: 614444444444');
  expect(first).toMatchObject({ type: 'unclassified_outgoing', status: 'pending' });
  const done = await sms('Rs. 500.00 debited from A/c XX1111 to Swiggy. UPI Ref: 614444444444', '10:05');
  expect(done).toMatchObject({ id: first.id, type: 'expense', status: 'completed' });
});

test('the second half of a self-transfer still updates that account’s bank balance', async () => {
  const { v, sbi, sms } = await setup();
  await sms('Rs. 800.00 debited from A/c XX1111 to SBI. UPI Ref: 615555555555');
  await sms('Rs. 800.00 credited to A/c XX2222. Avl Bal Rs. 20,000.00. UPI Ref: 615555555555', '10:01');
  expect((await v.ctx.repos.accounts.findById(sbi))?.bankBalance).toBe(2000000);
});

test('cash and card-bill movements are left for the user, not counted as spending', async () => {
  const { sms } = await setup();
  const atm = await sms('Rs. 2000.00 withdrawn at ATM from A/c XX1111.');
  expect(atm.type).toBe('unclassified_outgoing');
  const bill = await sms('Rs. 5000.00 debited from A/c XX1111 towards credit card bill. UPI Ref: 605555555555', '13:00');
  expect(bill.type).toBe('unclassified_outgoing');
});

test('merchant guesses prefer the narrower name; weeks run Monday to Sunday', () => {
  expect(guessCategoryName('Amazon Prime Video')).toBe('Entertainment');
  expect(guessCategoryName('Swiggy Instamart')).toBe('Groceries');
  expect(guessCategoryName('Ravi Kumar')).toBeNull();
  expect(guessCategoryName('ACME PAYROLL', true)).toBe('Salary');
  expect(guessCategoryName('Swiggy', true)).toBeNull();
  expect(weekRange(asLocalDate('2026-11-22'))).toEqual({ start: '2026-11-16', end: '2026-11-22' });
});

test('the history report can be limited to one account and lists top payees', async () => {
  const { v, sbi, sms } = await setup();
  await sms('Rs. 250.00 debited from A/c XX1111 to Swiggy. UPI Ref: 601111111111');
  await sms('Rs. 100.00 debited from A/c XX2222 to Uber. UPI Ref: 606666666666', '14:00');
  const week = weekRange(asLocalDate('2026-11-20'));
  expect((await v.summaries.categoryReport(week, null, sbi)).total).toBe(10000);
  const a = await v.summaries.analytics(week);
  expect(a.ok && a.value.payees.map((p) => p.amount)).toEqual([25000, 10000]);
  expect(a.ok && a.value.days).toHaveLength(7);
});
