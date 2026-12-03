import { makeVault } from '../../../test/vaultHarness';

describe('observationIngestion end-to-end vault tests (PARS-01)', () => {
  test('extracts debit transaction amount while preserving leading Avl Bal as observed bankBalance', async () => {
    const v = await makeVault();
    const acc = await v.accounts.create({
      name: 'HDFC Savings',
      institution: 'HDFC Bank',
      kind: 'savings',
      last4: '1234',
      openingBalance: 5000000,
      openingBalanceDate: '2026-11-01',
    });
    expect(acc.ok).toBe(true);
    if (!acc.ok) return;

    const out = await v.ingestion.ingestObservation({
      source: 'sms',
      sender: 'AD-HDFCBK',
      rawText: 'Avl Bal: ₹48,900.25. Rs. 650.00 debited from A/c XX1234 to Metro Mart on 20-11-2026. UPI Ref: 601234567890',
      occurredAt: Date.parse('2026-11-20T10:15:00+05:30'),
    });
    expect(out.ok && out.value.kind === 'created_unclassified').toBe(true);
    if (!out.ok || out.value.kind !== 'created_unclassified') return;

    const tx = await v.ctx.repos.transactions.findById(out.value.transactionId);
    expect(tx?.amount).toBe(65000);
    expect(tx?.type).toBe('unclassified_outgoing');

    const refreshed = await v.ctx.repos.accounts.findById(acc.value.id);
    expect(refreshed?.bankBalance).toBe(4890025);
    expect(refreshed?.bankBalanceType).toBe('available');
  });

  test('ignores INR-prefixed UTR tokens when extracting amount and stores normalized uppercase reference', async () => {
    const v = await makeVault();
    const acc = await v.accounts.create({
      name: 'SBI Savings',
      institution: 'SBI',
      kind: 'savings',
      last4: '7788',
      openingBalance: 200000,
      openingBalanceDate: '2026-11-01',
    });
    expect(acc.ok).toBe(true);
    if (!acc.ok) return;

    const out = await v.ingestion.ingestObservation({
      source: 'notification',
      packageName: 'com.google.android.apps.nbu.paisa.user',
      title: 'Ref: inr123456789012',
      rawText: 'Paid ₹299.00 to Bookshop from A/c XX7788. Get up to ₹50 cashback!',
      occurredAt: Date.parse('2026-11-20T14:00:00+05:30'),
    });
    expect(out.ok && out.value.kind === 'created_unclassified').toBe(true);
    if (!out.ok || out.value.kind !== 'created_unclassified') return;

    const tx = await v.ctx.repos.transactions.findById(out.value.transactionId);
    expect(tx?.amount).toBe(29900);
    expect(tx?.type).toBe('unclassified_outgoing');
    expect(tx?.reference).toBe('INR123456789012');
  });

  test('routes balance-only and promo-only alerts to parse_failed_needs_review without posting ledger transactions', async () => {
    const v = await makeVault();
    const acc = await v.accounts.create({
      name: 'ICICI Savings',
      institution: 'ICICI',
      kind: 'savings',
      last4: '1234',
      openingBalance: 1200000,
      openingBalanceDate: '2026-11-01',
    });
    expect(acc.ok).toBe(true);

    const balOnly = await v.ingestion.ingestObservation({
      source: 'sms',
      sender: 'VM-ICICIB',
      rawText: 'Avl Bal in A/c XX1234 is ₹12,000.00 as of today.',
      occurredAt: Date.parse('2026-11-20T16:00:00+05:30'),
    });
    expect(balOnly.ok && balOnly.value.kind === 'parse_failed_needs_review').toBe(true);

    const promoOnly = await v.ingestion.ingestObservation({
      source: 'notification',
      packageName: 'com.phonepe.app',
      title: 'Special Offer',
      rawText: 'Win up to ₹100 cashback on UPI payments today!',
      occurredAt: Date.parse('2026-11-20T16:05:00+05:30'),
    });
    expect(promoOnly.ok && promoOnly.value.kind === 'parse_failed_needs_review').toBe(true);

    const uncls = await v.ingestion.listUnclassified();
    expect(uncls).toHaveLength(0);
  });
});
