import { paisaAndroid } from '../../../modules/paisa-android';
import { parseNotificationObservation } from '../../domain/connectivity/observationParsers';
import { parseReceiptText } from '../../domain/connectivity/receiptParser';
import { makeVault, when } from '../../../test/vaultHarness';

const at = when('2026-11-15T06:00:00Z').occurredAt;

async function setup() {
  const v = await makeVault();
  const a = await v.accounts.create({ name: 'A', kind: 'savings', last4: '1111', openingBalance: 1_000_000, openingBalanceDate: '2025-01-01' });
  await v.accounts.create({ name: 'B', kind: 'savings', last4: '2222', openingBalance: 0, openingBalanceDate: '2025-01-01' });
  const accountId = a.ok ? a.value.id : '';
  const notify = (eventId: string, rawText: string) =>
    v.ingestion.ingestObservation({ source: 'notification', externalEventId: eventId, packageName: 'com.phonepe.app', rawText, occurredAt: at });
  const share = (rawText: string) => v.ingestion.ingestObservation({ source: 'share_intent', rawText, occurredAt: at });
  const all = async () => (await v.transactions.search({}, null, 20)).items;
  return { v, accountId, notify, share, all };
}

const evidenceId = (r: { ok: boolean; value?: unknown }) => (r.value as { evidenceId: string }).evidenceId;

describe('financial correctness', () => {
  it('confirming two sources of one UTR posts one transaction with two evidence rows', async () => {
    const { v, accountId, notify, share, all } = await setup();
    const body = 'Paid Rs. 450 to Zomato. UPI Ref: 612345678901';
    for (const r of [await notify('e1', body), await share(body)]) {
      const res = await v.ingestion.confirmEvidenceAccount({ evidenceId: evidenceId(r), accountId });
      expect(res.ok).toBe(true);
    }
    const txs = await all();
    expect(txs).toHaveLength(1);
    expect(await v.ctx.repos.imports.evidenceForTransaction(txs[0]!.id)).toHaveLength(2);
  });

  it('keeps different UTRs with the same amount separate', async () => {
    const { v, accountId, notify, all } = await setup();
    for (const r of [await notify('e1', 'Paid Rs. 450 to Zomato. UPI Ref: 612345678901'), await notify('e2', 'Paid Rs. 450 to Zomato. UPI Ref: 612345678902')]) {
      await v.ingestion.confirmEvidenceAccount({ evidenceId: evidenceId(r), accountId });
    }
    expect(await all()).toHaveLength(2);
  });

  it('does not turn an unknown status into completed', async () => {
    const { notify, all } = await setup();
    await notify('e1', 'Purchase of Rs. 450 from A/c XX1111');
    expect((await all())[0]!.status).toBe('unknown');
  });

  it('does not absorb a refund that reuses the UTR into the original debit', async () => {
    const { notify, share, all } = await setup();
    await notify('e1', 'Paid Rs. 450 to Zomato from A/c XX1111. UPI Ref: 612345678901');
    const refund = await share('Refund of Rs. 450 received in A/c XX1111. UPI Ref: 612345678901');
    expect(refund.ok && refund.value.kind).toBe('needs_review_candidates');
    expect(await all()).toHaveLength(1);
  });

  it('still links a reversal to the original debit', async () => {
    const { notify, share, all } = await setup();
    await notify('e1', 'Paid Rs. 450 to Zomato from A/c XX1111. UPI Ref: 612345678901');
    const rev = await share('Transaction reversed. Rs. 450 credited to A/c XX1111. UPI Ref: 612345678901');
    expect(rev.ok && rev.value.kind).toBe('matched_existing');
    expect((await all())[0]!.status).toBe('reversed');
  });

  it('treats a repeated notification with the same UTR as one payment, and applies its reversal', async () => {
    const { notify, all } = await setup();
    await notify('e1', 'Paid Rs. 450 to Zomato from A/c XX1111. UPI Ref: 612345678901');
    await notify('e2', 'Payment successful: Rs. 450 paid from A/c XX1111. UPI Ref: 612345678901');
    expect(await all()).toHaveLength(1);
    await notify('e3', 'Reversed: Rs. 450 credited to A/c XX1111. UPI Ref: 612345678901');
    const txs = await all();
    expect(txs).toHaveLength(1);
    expect(txs[0]!.status).toBe('reversed');
  });

  it('keeps a failed status when a transaction is created from review', async () => {
    const { v, accountId, share, all } = await setup();
    const r = await share('Payment of Rs. 450 failed');
    await v.ctx.repos.imports.updateEvidenceAccount(evidenceId(r), accountId, v.clock.now());
    const made = await v.review.createFromEvidence({ evidenceId: evidenceId(r), categoryId: await v.category((await v.ctx.repos.categories.list({ kind: 'expense' }))[0]!.name) });
    expect(made.ok).toBe(true);
    expect((await all())[0]!.status).toBe('failed');
  });

  it('records parser version and parse error on evidence', async () => {
    const { v, notify } = await setup();
    await notify('e1', 'Payment alert from your bank');
    const row = await v.db.get<{ parser_version: string; parse_error: string | null }>('SELECT parser_version, parse_error FROM transaction_evidence');
    expect(row!.parser_version).toMatch(/^notification-/);
    expect(row!.parse_error).toBeTruthy();
  });
});

describe('daily reminder', () => {
  afterEach(() => jest.restoreAllMocks());

  it('stays scheduled from tomorrow when snoozed or fully reconciled', async () => {
    const { v } = await setup();
    v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
    const schedule = jest.spyOn(paisaAndroid, 'scheduleDailyReminder').mockResolvedValue(true);
    const cancel = jest.spyOn(paisaAndroid, 'cancelDailyReminder').mockResolvedValue();

    await v.reminders.snoozeToday();
    expect(cancel).not.toHaveBeenCalled();
    expect(schedule.mock.calls.at(-1)![5]).toBe('2026-11-20');

    await v.reminders.updateSettings({ snoozedUntilDate: null });
    expect(schedule.mock.calls.at(-1)![5]).toBeNull();
    for (const acc of await v.ctx.repos.accounts.list()) {
      await v.reconciliation.reconcile({ accountId: acc.id, statementDate: '2026-11-20', statementBalance: acc.openingBalance });
    }
    await v.reminders.syncSchedule();
    expect(cancel).not.toHaveBeenCalled();
    expect(schedule.mock.calls.at(-1)![5]).toBe('2026-11-20');
  });
});

describe('receipt dates', () => {
  it.each([
    ['Paid ₹10 on Nov 15, 2026', '2026-11-15'],
    ['Paid ₹10 on 15-Nov-26', '2026-11-15'],
    ['Paid ₹10 on 15/11/26', '2026-11-15'],
    ['Paid ₹10 on 15th November 2026', '2026-11-15'],
  ])('reads %s', (text, date) => {
    expect(parseReceiptText(text).localDate).toBe(date);
  });
});

// Invented, realistic-shaped fixtures. Replace with masked real samples after device testing.
describe('notification fixtures per supported source', () => {
  it.each([
    ['com.google.android.apps.nbu.paisa.user', 'You paid ₹120.00 to Chai Point', 'debit', 12000],
    ['com.phonepe.app', 'Paid ₹1,299 to Decathlon. UTR: 612345678901', 'debit', 129900],
    ['net.one97.paytm', 'Rs. 75 paid to Metro Recharge from Paytm Wallet', 'debit', 7500],
    ['com.fampay.in', '₹50 sent to Rohan', 'debit', 5000],
    ['in.org.npci.upiapp', 'Rs.500.00 received from ravi@okaxis', 'credit', 50000],
    ['com.whatsapp', 'You received ₹200 from Priya', 'credit', 20000],
    ['com.sbi.lotusintouch', 'A/c XX1111 debited by Rs.340.00 on 15-11-26. Avl Bal Rs.9,660.00', 'debit', 34000],
    ['com.snapwork.hdfc', 'Rs 2,000.00 credited to A/c XX1111 on 15-11-26', 'credit', 200000],
    ['com.csam.icici.bank.imobile', 'ICICI Bank Acct XX111 debited for Rs 99.00; Netflix credited', 'debit', 9900],
    ['com.axis.mobile', 'INR 650.00 debited from A/c no. XX1111', 'debit', 65000],
    ['com.msf.kbank.mobile', 'Sent Rs.80.00 from Kotak Bank AC X1111 to shop@ybl', 'debit', 8000],
    ['com.idfcfirstbank.optimus', 'Your A/C XXXX1111 is debited by INR 1,050.50', 'debit', 105050],
  ] as const)('%s', (packageName, body, direction, amount) => {
    const p = parseNotificationObservation({ packageName, body });
    expect({ amount: p.amountPaise, direction: p.direction }).toEqual({ amount, direction });
  });
});
