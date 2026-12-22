import { parseNotificationObservation } from '../../domain/connectivity/observationParsers';
import { parseReceiptText, validateSharePayload } from '../../domain/connectivity/receiptParser';
import type { LocalDate } from '../../domain/dates/localDate';
import { makeVault, when } from '../../../test/vaultHarness';

describe('Notification parsers, Share-to-Paisa receipt ingestion, Reconciliation & Reminders', () => {
  test('supported app notification parsers extract amount, direction, UTR, last4 and app name', () => {
    const gpay = parseNotificationObservation({
      packageName: 'com.google.android.apps.nbu.paisa.user',
      title: 'Paid ₹450.00 to Zomato',
      body: 'Paid via SBI A/c XX1234. UPI Ref: 612345678901',
    });
    expect(gpay.amountPaise).toBe(45000);
    expect(gpay.direction).toBe('debit');
    expect(gpay.reference).toBe('612345678901');
    expect(gpay.accountHintLast4).toBe('1234');
    expect(gpay.paymentApp?.name).toBe('Google Pay');

    const phonepe = parseNotificationObservation({
      packageName: 'com.phonepe.app',
      title: 'Money Received',
      body: 'Received Rs. 1,200 from Rahul. UTR: 699988877766',
    });
    expect(phonepe.amountPaise).toBe(120000);
    expect(phonepe.direction).toBe('credit');
    expect(phonepe.paymentApp?.name).toBe('PhonePe');

    const malformed = parseNotificationObservation({
      packageName: 'com.phonepe.app',
      title: 'Offer for you',
      body: 'Get 10% cashback on recharge today!',
    });
    expect(malformed.amountPaise).toBeNull();
    expect(malformed.parseError).not.toBeNull();
  });

  test('receipt OCR parser & share-intent validation', () => {
    const okShare = validateSharePayload({
      kind: 'image',
      mimeType: 'image/png',
      text: null,
      fileUri: 'file:///cache/receipt.png',
      fileSizeBytes: 250_000,
    });
    expect(okShare.ok).toBe(true);

    const tooBig = validateSharePayload({
      kind: 'image',
      mimeType: 'image/png',
      text: null,
      fileUri: 'file:///cache/big.png',
      fileSizeBytes: 15 * 1024 * 1024,
    });
    expect(tooBig.ok).toBe(false);

    const badMime = validateSharePayload({
      kind: 'text',
      mimeType: 'application/x-executable',
      text: 'bad',
      fileUri: null,
      fileSizeBytes: 100,
    });
    expect(badMime.ok).toBe(false);

    const parsed = parseReceiptText('Google Pay\nPaid ₹750.50 to Blue Tokai\n15 Nov 2026\nUPI transaction ID: 612398765432\nCompleted');
    expect(parsed.amountPaise).toBe(75050);
    expect(parsed.direction).toBe('debit');
    expect(parsed.reference).toBe('612398765432');
    expect(parsed.localDate).toBe('2026-11-15');
    expect(parsed.paymentAppName).toBe('Google Pay');
    expect(parsed.confidence).toBeGreaterThanOrEqual(80);
  });

  test('same payment received via share_intent + notification links to one transaction without duplicate posting', async () => {
    const v = await makeVault();
    const sbi = await v.accounts.create({ name: 'SBI', institution: 'SBI', kind: 'savings', last4: '1234', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    expect(sbi.ok).toBe(true);
    if (!sbi.ok) return;

    const r1 = await v.ingestion.ingestObservation({
      source: 'share_intent',
      rawText: 'Paid ₹300.00 to Swiggy. UPI Ref: 655544433322',
      accountId: sbi.value.id,
      occurredAt: Date.parse('2026-11-20T12:00:00+05:30'),
    });
    expect(r1.ok && r1.value.kind === 'created_unclassified').toBe(true);

    const r2 = await v.ingestion.ingestObservation({
      source: 'notification',
      packageName: 'com.google.android.apps.nbu.paisa.user',
      rawText: 'Paid ₹300.00 to Swiggy from A/c XX1234. UTR: 655544433322',
      occurredAt: Date.parse('2026-11-20T12:00:05+05:30'),
    });
    expect(r2.ok && r2.value.kind === 'matched_existing').toBe(true);

    const bal = (await v.accounts.listWithBalances());
    expect(bal.ok && bal.value.accounts[0]!.calculated).toBe(70000);
  });

  test('reconciliation records balanceType & manual source, and daily reminders skip already-reconciled accounts', async () => {
    const v = await makeVault();
    const a1 = await v.accounts.create({ name: 'HDFC', institution: 'HDFC', kind: 'savings', last4: '1111', openingBalance: 50000, openingBalanceDate: '2026-11-01' });
    const a2 = await v.accounts.create({ name: 'Cash', institution: null, kind: 'cash', last4: null, openingBalance: 10000, openingBalanceDate: '2026-11-01' });
    expect(a1.ok && a2.ok).toBe(true);
    if (!a1.ok || !a2.ok) return;

    const today = v.summaries.today();
    let pending = await v.reminders.accountsNeedingReconciliation(today);
    expect(pending.map((p) => p.name)).toEqual(['HDFC', 'Cash']);

    // Reconcile HDFC today with explicit balanceType
    const rec = await v.reconciliation.reconcile({
      accountId: a1.value.id,
      statementDate: today,
      statementBalance: 50000,
      balanceType: 'available',
    });
    expect(rec.ok).toBe(true);
    if (rec.ok) {
      expect(rec.value.balanceType).toBe('available');
      expect(rec.value.source).toBe('manual');
    }

    pending = await v.reminders.accountsNeedingReconciliation(today);
    expect(pending.map((p) => p.name)).toEqual(['Cash']);

    // Snooze today suppresses in-app reminder
    await v.reminders.snoozeToday();
    const banner = await v.reminders.inAppReminder();
    expect(banner.show).toBe(false);
    expect(when('2026-11-01T10:00:00+05:30').tzOffsetMin).toBe(330);
    expect('2026-11-01' as LocalDate).toBe('2026-11-01');
  });

  test('initial balance snapshot (user_entered, unverified, historical date, does not count as income) & share Skip for now -> later classify', async () => {
    const v = await makeVault();
    const acc = await v.accounts.create({
      name: 'ICICI Salary',
      institution: 'ICICI Bank',
      kind: 'savings',
      last4: '8888',
      openingBalance: 250000,
      openingBalanceDate: '2026-10-15',
      balanceType: 'ledger',
    });
    expect(acc.ok).toBe(true);
    if (!acc.ok) return;
    expect(acc.value.bankBalance).toBe(250000);
    expect(acc.value.bankBalanceType).toBe('ledger');
    expect(acc.value.bankBalanceSource).toBe('user_entered');
    expect(acc.value.connectionState).toBe('manually_tracked');

    // Initial balance must NOT count as income
    const m = await v.summaries.periodSummary({ start: '2026-10-01' as LocalDate, end: '2026-10-31' as LocalDate });
    expect(m.income).toBe(0);

    // Share-to-Paisa "Skip for now": ingests as unclassified, appears in Review Centre, later classified in place
    const shared = await v.ingestion.ingestObservation({
      source: 'share_intent',
      rawText: 'Paid ₹180.00 to Metro. UPI Ref: 688877766655',
      accountId: acc.value.id,
      occurredAt: Date.parse('2026-11-21T09:00:00+05:30'),
    });
    expect(shared.ok && shared.value.kind === 'created_unclassified').toBe(true);
    if (!shared.ok || shared.value.kind !== 'created_unclassified') return;

    // Duplicate receipt share is idempotent
    const dupShare = await v.ingestion.ingestObservation({
      source: 'share_intent',
      rawText: 'Paid ₹180.00 to Metro. UPI Ref: 688877766655',
      accountId: acc.value.id,
      occurredAt: Date.parse('2026-11-21T09:00:00+05:30'),
    });
    expect(dupShare.ok && dupShare.value.kind === 'duplicate_ignored').toBe(true);

    // Appears in unclassified queue
    const sharedTxId = shared.value.transactionId;
    const uncls = await v.ingestion.listUnclassified();
    expect(uncls.some((t) => t.id === sharedTxId)).toBe(true);

    // Classify later without duplicate posting
    const transportCat = await v.category('Transport');
    const cls = await v.ingestion.classifyTransaction({
      transactionId: sharedTxId,
      targetType: 'expense',
      categoryId: transportCat,
    });
    expect(cls.ok && cls.value.id === sharedTxId).toBe(true);
    const bal = await v.accounts.listWithBalances();
    expect(bal.ok && bal.value.accounts[0]!.calculated).toBe(250000 - 18000);
  });

  test('share_intent forwards explicit localDate into occurredAt/dedupeKey and keeps non-completed statuses out of confirmed balances', async () => {
    const v = await makeVault();
    const acc = await v.accounts.create({
      name: 'Kotak Savings',
      institution: 'Kotak',
      kind: 'savings',
      last4: '4422',
      openingBalance: 100000,
      openingBalanceDate: '2026-11-01',
    });
    expect(acc.ok).toBe(true);
    if (!acc.ok) return;

    const first = await v.ingestion.ingestObservation({
      source: 'share_intent',
      rawText: 'Paid ₹250.00 to PG',
      localDate: '2026-11-10' as LocalDate,
      accountId: acc.value.id,
      structured: {
        amountPaise: 25000 as never,
        direction: 'debit',
        status: 'completed',
        merchant: 'PG',
      },
    });
    expect(first.ok && first.value.kind === 'created_unclassified').toBe(true);
    if (!first.ok || first.value.kind !== 'created_unclassified') return;

    const stored = await v.ctx.repos.transactions.findById(first.value.transactionId);
    expect(stored?.localDate).toBe('2026-11-10');

    // Re-sharing identical receipt on the same localDate deduplicates
    const repeatSameDay = await v.ingestion.ingestObservation({
      source: 'share_intent',
      rawText: 'Paid ₹250.00 to PG',
      localDate: '2026-11-10' as LocalDate,
      accountId: acc.value.id,
      structured: {
        amountPaise: 25000 as never,
        direction: 'debit',
        status: 'completed',
        merchant: 'PG',
      },
    });
    expect(repeatSameDay.ok && repeatSameDay.value.kind === 'duplicate_ignored').toBe(true);

    // Identical amount on an adjacent date with no reference cannot be told apart from a repeat: the user decides
    const nextDay = await v.ingestion.ingestObservation({
      source: 'share_intent',
      rawText: 'Paid ₹250.00 to PG',
      localDate: '2026-11-11' as LocalDate,
      accountId: acc.value.id,
      structured: {
        amountPaise: 25000 as never,
        direction: 'debit',
        status: 'completed',
        merchant: 'PG',
      },
    });
    expect(nextDay.ok && nextDay.value.kind === 'needs_review_candidates').toBe(true);
    if (!nextDay.ok || nextDay.value.kind !== 'needs_review_candidates') throw new Error('review');
    expect((await v.ingestion.confirmEvidenceAccount({ evidenceId: nextDay.value.evidenceId, accountId: acc.value.id })).ok).toBe(true);

    // Non-completed share_intent ('pending' and 'failed') records provisional items without changing confirmed balance
    const pendingShare = await v.ingestion.ingestObservation({
      source: 'share_intent',
      rawText: 'Payment of ₹400.00 pending',
      localDate: '2026-11-12' as LocalDate,
      accountId: acc.value.id,
      structured: {
        amountPaise: 40000 as never,
        direction: 'debit',
        status: 'pending',
        merchant: 'Pending Shop',
      },
    });
    expect(pendingShare.ok && pendingShare.value.kind === 'created_unclassified').toBe(true);

    const failedShare = await v.ingestion.ingestObservation({
      source: 'share_intent',
      rawText: 'Payment of ₹900.00 failed',
      localDate: '2026-11-12' as LocalDate,
      accountId: acc.value.id,
      structured: {
        amountPaise: 90000 as never,
        direction: 'debit',
        status: 'failed',
        merchant: 'Failed Shop',
      },
    });
    expect(failedShare.ok && failedShare.value.kind === 'created_unclassified').toBe(true);

    const bal = await v.accounts.listWithBalances();
    expect(bal.ok).toBe(true);
    if (bal.ok) {
      // Only the two ₹250 completed postings (₹500 total) reduce confirmed balance: 100000 - 50000 = 50000
      expect(bal.value.accounts[0]!.calculated).toBe(50000);
      expect(bal.value.accounts[0]!.pending).toBe(-40000);
    }
  });
});
