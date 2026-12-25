import type { LocalDate } from '../../domain/dates/localDate';
import type { ObservationInput } from '../use-cases/ingestion';
import { makeVault } from '../../../test/vaultHarness';

const GPAY = 'com.google.android.apps.nbu.paisa.user';

async function setup(autoFile = false) {
  const v = await makeVault({ autoFile });
  const open = async (name: string, last4: string) => {
    const a = await v.accounts.create({ name, institution: name, kind: 'savings', last4, openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    if (!a.ok) throw new Error('account');
    return a.value.id;
  };
  const see = async (input: Omit<ObservationInput, 'occurredAt'>, at = '2026-11-20T10:00') => {
    const res = await v.ingestion.ingestObservation({ ...input, occurredAt: Date.parse(`${at}:00+05:30`) });
    if (!res.ok) throw new Error(res.error.message);
    return res.value;
  };
  const sms = (rawText: string, at?: string, sender = 'AD-HDFCBK') => see({ source: 'sms', sender, rawText }, at);
  const app = (rawText: string, at?: string, packageName = GPAY) => see({ source: 'notification', packageName, rawText }, at);
  const share = (rawText: string, more: Partial<ObservationInput> = {}) => see({ source: 'share_intent', rawText, localDate: '2026-11-20' as LocalDate, ...more });
  const all = async () => (await v.transactions.search({}, null, 20)).items;
  const balance = async (id: string) => {
    const r = await v.accounts.get(id);
    return r.ok ? r.value.calculated : null;
  };
  return { v, open, sms, app, share, all, balance };
}

test('two equal payments to one UPI ID on different days are two payments', async () => {
  const { open, sms, all } = await setup();
  await open('HDFC', '1111');
  await sms('Rs. 20.00 debited from A/c XX1111 to Tea. UPI ID 9876543210@paytm', '2026-11-10T10:00');
  await sms('Rs. 20.00 debited from A/c XX1111 to Tea. UPI ID 9876543210@paytm', '2026-11-20T10:00');
  expect(await all()).toHaveLength(2);
});

test('the bank SMS and the app alert of one UPI number are one payment, which takes the name and the balance', async () => {
  const { v, open, sms, app, all } = await setup();
  const id = await open('ICICI', '1111');
  await app('₹99 debited from A/c XX1111. UPI Ref: 543210987654');
  expect((await all())[0]!.description).toBe('Outgoing payment');
  await sms('Acct XX1111 debited for Rs 99.00 on 20-Nov-26; SWIGGY credited. UPI:543210987654. Avl Bal Rs 900.00', '2026-11-20T10:01');
  expect(await all()).toMatchObject([{ description: 'SWIGGY' }]);
  expect(await v.ctx.repos.accounts.findById(id)).toMatchObject({ bankBalance: 90000 });
  // Read late: an older message never replaces a newer balance.
  await sms('Rs 5.00 debited from A/c XX1111. Avl Bal Rs 5,000.00', '2026-11-19T10:00');
  expect(await v.ctx.repos.accounts.findById(id)).toMatchObject({ bankBalance: 90000 });
});

test('a name the user confirmed is not replaced by a later message', async () => {
  const { v, open, sms, app, all } = await setup();
  await open('ICICI', '1111');
  await sms('Rs 99.00 debited from A/c XX1111. UPI Ref: 543210987654');
  const [tx] = await all();
  await v.ingestion.classifyTransaction({ transactionId: tx!.id, targetType: 'expense', categoryId: await v.category('Rent'), description: 'My rent' });
  await app('Paid ₹99 to Chai Point from A/c XX1111. UPI Ref: 543210987654', '2026-11-20T10:01');
  expect(await all()).toMatchObject([{ description: 'My rent' }]);
});

test('an app linked to one account does not claim a payment that names another', async () => {
  const { open, app } = await setup();
  await open('SBI', '1111');
  expect((await app('Paid ₹10 to Tea from A/c XX1111. UPI Ref: 611111111111')).kind).toBe('created_unclassified');
  expect((await app('Paid ₹20 to Tea from A/c XX9999. UPI Ref: 611111111112')).kind).toBe('needs_review_ambiguous_account');
  expect((await app('Paid ₹30 to Tea. UPI Ref: 611111111113')).kind).toBe('created_unclassified');
});

test('a bank app alert teaches Paisa which account it belongs to', async () => {
  const { open, app } = await setup();
  await open('HDFC', '1111');
  await app('Rs 10 debited from A/c XX1111 to Tea', undefined, 'com.hdfcbank.android.now');
  expect((await app('Rs 25 debited to Milk', undefined, 'com.hdfcbank.android.now')).kind).toBe('created_unclassified');
});

test('two accounts with the same last digits are told apart by the bank that sent the SMS', async () => {
  const { open, sms } = await setup();
  await open('SBI', '1111');
  const hdfc = await open('HDFC', '1111');
  expect(await sms('Rs 10 debited from A/c XX1111 to Tea')).toMatchObject({ kind: 'created_unclassified', accountId: hdfc });
  expect((await sms('Rs 15 debited from A/c XX1111 to Tea', undefined, 'AD-UNKNWN')).kind).toBe('needs_review_ambiguous_account');
});

test('money returned without the original reference is added back once, not lost as a reversed row', async () => {
  const { open, sms, app, all, balance } = await setup(true);
  const id = await open('HDFC', '1111');
  await sms('Rs 500.00 debited from A/c XX1111 to Shop. UPI Ref: 611111111111');
  await sms('Rs 500 credited to A/c XX1111. Reversal of UPI txn. UPI Ref: 699999999999', '2026-11-23T10:00');
  await app('Rs 500 credited to A/c XX1111. Reversal of UPI txn. UPI Ref: 699999999999', '2026-11-23T10:01');
  expect(await balance(id)).toBe(100000);
  expect(await all()).toHaveLength(2);
  expect((await all()).find((t) => t.type !== 'expense')).toMatchObject({ type: 'unclassified_incoming', status: 'completed', needsReview: true });
});

test('a crossed receipt can be shared again; an uncrossed one, or a crossed SMS, cannot come back', async () => {
  const { v, open, sms, share } = await setup();
  await open('HDFC', '1111');
  const text = 'Paid ₹300.00 to Swiggy from A/c XX1111. UPI Ref: 655544433322';
  for (let round = 0; round < 2; round++) {
    const first = await share(text);
    if (first.kind !== 'created_unclassified') throw new Error(first.kind);
    expect((await share(text)).kind).toBe('duplicate_ignored');
    expect((await v.pending.reject({ id: first.transactionId, kind: 'tx' })).ok).toBe(true);
  }
  const body = 'Rs. 40.00 debited from A/c XX1111 to Tea. UPI Ref: 655544433323';
  const seen = await sms(body);
  if (seen.kind !== 'created_unclassified') throw new Error(seen.kind);
  await v.pending.reject({ id: seen.transactionId, kind: 'tx' });
  expect((await sms(body)).kind).toBe('duplicate_ignored');
});

test('"it is a different payment" posts instead of asking again; the same reference still links', async () => {
  const { open, sms, share, all } = await setup();
  const accountId = await open('HDFC', '1111');
  await sms('Rs. 80.00 debited from A/c XX1111 to Cafe. UPI Ref: 655544433324');
  expect((await share('Paid ₹80 to Cafe', { accountId, notDuplicate: true })).kind).toBe('created_unclassified');
  expect((await share('Paid ₹80 to Cafe. UPI Ref: 655544433324', { accountId, notDuplicate: true })).kind).toBe('matched_existing');
  expect(await all()).toHaveLength(2);
});

test('confirming an unclear capture files it as spending, except cash', async () => {
  const { v, open, sms, all } = await setup(true);
  await open('HDFC', '1111');
  const buy = await sms('Purchase of Rs 60 from A/c XX1111 is processing');
  const cash = await sms('Rs 200 ATM purchase of cash from A/c XX1111 is processing');
  for (const t of [buy, cash]) if (t.kind === 'created_unclassified') expect((await v.ingestion.completeCaptured(t.transactionId)).ok).toBe(true);
  expect((await all()).map((t) => [t.amount, t.type, t.status]).sort()).toEqual([
    [20000, 'unclassified_outgoing', 'completed'],
    [6000, 'expense', 'completed'],
  ]);
});

test('two coffees at one shop with their own references both post; an app id beside a bank reference still asks', async () => {
  const { open, sms, app } = await setup();
  await open('HDFC', '1111');
  expect((await sms('Rs 50 debited from A/c XX1111 to Blue Tokai. UPI Ref: 655544433301')).kind).toBe('created_unclassified');
  expect((await sms('Rs 50 debited from A/c XX1111 to Blue Tokai. UPI Ref: 655544433302', '2026-11-20T10:05')).kind).toBe('created_unclassified');
  expect((await app('Paid ₹50 to Blue Tokai from A/c XX1111. Transaction ID T2611201005001', '2026-11-20T10:05')).kind).toBe('needs_review_candidates');
});

test('naming an unnamed payment while sorting it teaches that name', async () => {
  const { v, open, sms } = await setup();
  await open('HDFC', '1111');
  const seen = await sms('Rs 60 debited from A/c XX1111');
  if (seen.kind !== 'created_unclassified') throw new Error(seen.kind);
  const categoryId = await v.category('Rent');
  await v.ingestion.classifyTransaction({ transactionId: seen.transactionId, targetType: 'expense', categoryId, description: 'Landlord' });
  expect(await v.catalog.merchantMemoryFor('Landlord')).toMatchObject({ categoryId });
});

test('a possible duplicate moves to unassigned when its match is deleted, and undoing a cross brings the match back', async () => {
  const { v, open, sms, share } = await setup();
  const accountId = await open('HDFC', '1111');
  const first = await sms('Rs. 80.00 debited from A/c XX1111 to Cafe');
  const second = await share('Paid ₹80 to Cafe', { accountId });
  if (first.kind !== 'created_unclassified' || second.kind !== 'needs_review_candidates') throw new Error('setup');
  const repo = v.ctx.repos.imports;
  const open1 = async () => (await repo.pendingEvidence(true, 10)).length;

  await v.review.ignoreEvidence(second.evidenceId);
  await (repo as unknown as { reopenCandidates(id: string): Promise<void> }).reopenCandidates(second.evidenceId);
  await repo.setEvidenceState(second.evidenceId, { state: 'needs_review', transactionId: null, linkMethod: null }, v.clock.now());
  expect(await open1()).toBe(1);

  await v.transactions.remove(first.transactionId, 'mistake');
  expect(await open1()).toBe(0);
  expect((await v.review.unmatched()).map((e) => e.id)).toContain(second.evidenceId);
});

test('checking an older date does not hide a newer open difference', async () => {
  const { v, open } = await setup();
  const accountId = await open('HDFC', '1111');
  v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
  await v.reconciliation.reconcile({ accountId, statementDate: '2026-11-18', statementBalance: 90000 });
  v.clock.advance(1000);
  await v.reconciliation.reconcile({ accountId, statementDate: '2026-11-10', statementBalance: 100000 });
  expect(await v.reconciliation.openDifferences()).toMatchObject([{ statementDate: '2026-11-18' }]);
});

test('a refund from a shop does not stop the next purchase there being filed, or forget its category', async () => {
  const { v, open, sms, all } = await setup(true);
  await open('HDFC', '1111');
  const shopping = await v.category('Shopping');
  const groceries = await v.category('Groceries');
  const refund = async (text: string, at: string) => {
    const back = await sms(text, at);
    if (back.kind !== 'created_unclassified') throw new Error(back.kind);
    expect((await v.ingestion.classifyTransaction({ transactionId: back.transactionId, targetType: 'refund', categoryId: shopping })).ok).toBe(true);
  };
  const latest = async () => (await all())[0];
  await refund('Refund of Rs 300 credited to A/c XX1111 from Amazon. UPI Ref: 655544433401', '2026-11-20T10:00');
  const buy = await sms('Rs 400 debited from A/c XX1111 to Amazon. UPI Ref: 655544433402', '2026-11-20T11:00');
  expect(await latest()).toMatchObject({ amount: 40000, type: 'expense', categoryName: 'Shopping' });

  if (buy.kind !== 'created_unclassified') throw new Error(buy.kind);
  await v.ingestion.classifyTransaction({ transactionId: buy.transactionId, targetType: 'expense', categoryId: groceries });
  await refund('Refund of Rs 100 credited to A/c XX1111 from Amazon. UPI Ref: 655544433403', '2026-11-20T12:00');
  await sms('Rs 500 debited from A/c XX1111 to Amazon. UPI Ref: 655544433404', '2026-11-20T13:00');
  expect(await latest()).toMatchObject({ amount: 50000, type: 'expense', categoryName: 'Groceries' });
  // Money back without the word "refund" is still not counted as income.
  await sms('Rs 50 credited to A/c XX1111 from Amazon. UPI Ref: 655544433405', '2026-11-20T14:00');
  expect(await latest()).toMatchObject({ amount: 5000, type: 'unclassified_incoming' });
});

test('an app linked to two accounts uses the one that is left when the other is archived', async () => {
  const { v, open, app } = await setup();
  const old = await open('SBI', '1111');
  const kept = await open('HDFC', '2222');
  await app('Paid ₹10 to Tea from A/c XX1111. UPI Ref: 611111111111');
  await app('Paid ₹20 to Tea from A/c XX2222. UPI Ref: 611111111112');
  expect((await app('Paid ₹30 to Tea. UPI Ref: 611111111113')).kind).toBe('needs_review_ambiguous_account');
  expect((await v.accounts.setArchived(old, true)).ok).toBe(true);
  expect(await app('Paid ₹40 to Tea. UPI Ref: 611111111114')).toMatchObject({ kind: 'created_unclassified', accountId: kept });
});

test('a credit that quotes its number as "(UPI ...)" joins the debit from the other account as one transfer', async () => {
  const { open, sms, all } = await setup(true);
  await open('SBI', '1111');
  await open('HDFC', '2222');
  await sms('Rs 700.00 debited from A/c XX1111 to Arun. UPI Ref: 512345678901');
  await sms('Credit Alert! Rs.700.00 credited to HDFC Bank A/c XX2222 on 20-11-26 from VPA arun@oksbi (UPI 512345678901)', '2026-11-20T10:01');
  expect(await all()).toMatchObject([{ type: 'transfer', amount: 70000 }]);
});

test('an app alert that names an unnamed payment also files it under that shop, unless the bank said it was cash', async () => {
  const { open, sms, app, all } = await setup(true);
  await open('HDFC', '1111');
  await sms('Rs 99.00 debited from A/c XX1111. UPI Ref: 543210987654');
  expect(await all()).toMatchObject([{ categoryName: 'Uncategorised' }]);
  await app('Paid ₹99 to Swiggy from A/c XX1111. UPI Ref: 543210987654', '2026-11-20T10:01');
  expect(await all()).toMatchObject([{ description: 'Swiggy', type: 'expense', categoryName: 'Food & Dining', needsReview: true }]);

  await sms('Rs 200.00 withdrawn from A/c XX1111. UPI Ref: 543210987655', '2026-11-20T11:00');
  await app('Paid ₹200 to Ravi from A/c XX1111. UPI Ref: 543210987655', '2026-11-20T11:01');
  expect((await all())[0]).toMatchObject({ description: 'Ravi', type: 'unclassified_outgoing' });
});

test('an alert that waited for its account joins the bank SMS with the same reference, names it and teaches the app', async () => {
  const { v, open, sms, app, all, balance } = await setup(true);
  const id = await open('HDFC', '1111');
  expect((await app('Paid ₹99 to Swiggy. UPI Ref: 543210987654')).kind).toBe('needs_review_ambiguous_account');
  expect((await app('Paid ₹99 to Zomato. UPI Ref: 543210987655')).kind).toBe('needs_review_ambiguous_account');
  await sms('Rs 99.00 debited from A/c XX1111. UPI Ref: 543210987654', '2026-11-20T10:01');
  expect(await all()).toMatchObject([{ description: 'Swiggy', categoryName: 'Food & Dining', needsReview: true }]);
  // A different number is a different payment and still waits.
  expect((await v.pending.list()).filter((i) => i.kind === 'evidence')).toMatchObject([{ description: 'Zomato' }]);
  expect(await balance(id)).toBe(100000 - 9900);
  expect((await app('Paid ₹30 to Tea. UPI Ref: 543210987656', '2026-11-20T11:00')).kind).toBe('created_unclassified');
});

test('a receipt with a recorded reference joins that payment even when another account was picked', async () => {
  const { v, open, sms, share, all } = await setup();
  await open('HDFC', '1111');
  const other = await open('SBI', '2222');
  await sms('Rs 60 debited from A/c XX1111. UPI Ref: 655544433601');
  expect((await share('Paid ₹60 to Cafe. UPI Ref: 000655544433601', { accountId: other })).kind).toBe('matched_existing');
  expect(await all()).toMatchObject([{ description: 'Cafe' }]);
  expect(await v.pending.findRecorded({ amount: 6000 as never, direction: 'debit', localDate: '2026-11-20' as LocalDate, reference: '655544433601' })).toMatchObject({ exact: true, waiting: true });
  expect(await v.pending.findRecorded({ amount: 6000 as never, direction: 'debit', localDate: '2026-11-20' as LocalDate, reference: null })).toMatchObject({ exact: false });
});

test('a payment still waiting for an account is the same one only by its reference', async () => {
  const { v, open, sms } = await setup();
  await open('HDFC', '1111');
  await open('SBI', '2222');
  await sms('Rs 60 debited from your account to Tea. UPI Ref: 655544433601');
  await sms('Rs 60 debited from your account to Cafe. UPI Ref: 655544433602');
  const seen = { amount: 6000 as never, direction: 'debit' as const, localDate: '2026-11-20' as LocalDate };
  for (const [reference, description] of [['000655544433601', 'Tea'], ['655544433602', 'Cafe']] as const) {
    expect(await v.pending.findRecorded({ ...seen, reference })).toMatchObject({ exact: true, waiting: true, description });
  }
  expect(await v.pending.findRecorded({ ...seen, reference: null })).toMatchObject({ exact: false, waiting: true });
});

test('a payment posted to two accounts, by the bank SMS and by its app, asks once if it is one', async () => {
  const { v, open, sms, app, all } = await setup(true);
  await open('HDFC', '1111');
  await open('SBI', '2222');
  await app('Paid ₹10 to Tea from A/c XX1111. UPI Ref: 611111111111');
  await sms('Rs 250 debited from A/c XX2222 to Swiggy', '2026-11-20T11:00');
  await app('Paid ₹250 to Swiggy', '2026-11-20T11:01');
  expect(await all()).toHaveLength(3);
  const list = await v.pending.list();
  expect(list.filter((i) => i.duplicate)).toHaveLength(1);
  expect(list.find((i) => i.amount === 1000)).toMatchObject({ duplicate: null });
});

test('statement rows of a self transfer can be made one transfer, but not with a row the user has edited', async () => {
  const { v, open, all, balance } = await setup();
  const a = await open('HDFC', '1111');
  const b = await open('SBI', '2222');
  const row = async (type: 'expense' | 'income', accountId: string, amount: number) => {
    const made = await v.transactions.create({ type, amount, accountId, categoryId: await v.category(type === 'expense' ? 'Uncategorised' : 'Uncategorised income'), description: 'NEFT SELF', occurredAt: Date.parse('2026-11-20T10:00:00+05:30'), tzOffsetMin: 330 });
    if (!made.ok) throw new Error('row');
    await v.db.run("UPDATE transactions SET source = 'csv_import', needs_review = 0, updated_at = created_at WHERE id = ?", [made.value.id]);
    return made.value.id;
  };
  const out = await row('expense', a, 50000);
  await row('income', b, 50000);
  expect((await v.ingestion.classifyTransaction({ transactionId: out, targetType: 'transfer', counterpartyAccountId: b })).ok).toBe(true);
  expect(await all()).toMatchObject([{ id: out, type: 'transfer' }]);
  expect([await balance(a), await balance(b)]).toEqual([50000, 150000]);

  const second = await row('expense', a, 7000);
  const gift = await row('income', b, 7000);
  await v.db.run('UPDATE transactions SET updated_at = created_at + 1 WHERE id = ?', [gift]);
  await v.ingestion.classifyTransaction({ transactionId: second, targetType: 'transfer', counterpartyAccountId: b });
  expect((await all()).map((t) => t.id)).toContain(gift);
});

test('a payment request on an app linked to one account posts nothing', async () => {
  const { open, app, all } = await setup(true);
  await open('SBI', '1111');
  await app('Paid ₹10 to Tea from A/c XX1111. UPI Ref: 611111111111');
  expect((await app('Rahul Sharma has sent you a payment request of Rs 500')).kind).toBe('parse_failed_needs_review');
  expect(await all()).toHaveLength(1);
});

test('the same shared text can be a second payment when the user says so, unless its reference proves otherwise', async () => {
  const { open, share, all } = await setup();
  const accountId = await open('HDFC', '1111');
  expect((await share('Paid ₹60 to Cafe', { accountId })).kind).toBe('created_unclassified');
  expect((await share('Paid ₹60 to Cafe', { accountId })).kind).toBe('duplicate_ignored');
  expect((await share('Paid ₹60 to Cafe', { accountId, notDuplicate: true })).kind).toBe('created_unclassified');
  expect(await all()).toHaveLength(2);
  const numbered = 'Paid ₹70 to Cafe. UPI Ref: 655544433501';
  await share(numbered, { accountId });
  expect((await share(numbered, { accountId, notDuplicate: true })).kind).toBe('duplicate_ignored');
  expect(await all()).toHaveLength(3);
});

test('a waiting payment can still be recorded after its account is archived, but not moved to an archived one', async () => {
  const { v, open, sms, balance } = await setup();
  const id = await open('HDFC', '1111');
  const other = await open('SBI', '2222');
  const seen = await sms('Rs 60 debited from A/c XX1111 to Tea');
  if (seen.kind !== 'created_unclassified') throw new Error(seen.kind);
  await v.accounts.setArchived(id, true);
  await v.accounts.setArchived(other, true);
  expect((await v.ingestion.classifyTransaction({ transactionId: seen.transactionId, targetType: 'transfer', counterpartyAccountId: other })).ok).toBe(false);
  expect((await v.ingestion.classifyTransaction({ transactionId: seen.transactionId, targetType: 'expense', categoryId: await v.category('Rent') })).ok).toBe(true);
  expect(await balance(id)).toBe(94000);
});

test("a payment app's own id beside the bank's number is still flagged as a possible copy", async () => {
  const { v, open, sms, app } = await setup();
  await app('Paid ₹50 to Blue Tokai. Transaction ID T2611201005001');
  await open('SBI', '1111');
  await sms('Rs 50 debited from A/c XX1111 to Blue Tokai. UPI Ref: 655544433301', '2026-11-20T10:01');
  const list = await v.pending.list();
  expect(list).toHaveLength(2);
  expect(list.filter((i) => i.duplicate)).toHaveLength(1);
  // Two different bank numbers are two payments.
  await sms('Rs 50 debited from A/c XX1111 to Blue Tokai. UPI Ref: 655544433302', '2026-11-20T10:05');
  expect((await v.pending.list()).filter((i) => i.duplicate)).toHaveLength(1);
});
