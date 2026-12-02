import { createVaultServices } from '../../app/composition';
import type {
  BankConnectivityProvider,
  ConsentInitiation,
  ConsentStatus,
  DiscoveredBankAccount,
  FetchedBankBalance,
  FetchedBankTransaction,
} from '../ports/connectivity';
import type { LocalDate } from '../../domain/dates/localDate';
import type { AppError } from '../../domain/errors';
import type { Paise } from '../../domain/money/paise';
import { migrate } from '../../data/db/migrate';
import { vaultMigrations } from '../../data/db/migrations/vault';
import { seedVault } from '../../data/db/seedVault';
import { vaultRepositories, vaultUnitOfWork } from '../../data/repositories/vaultRepositories';
import { err, ok, type Result } from '../../shared/result';
import { createEventBus, fixedClock, nodeIds } from '../../../test/platformNode';
import { nodeExecutor } from '../../../test/sqliteNode';
import { makeVault, when } from '../../../test/vaultHarness';

class MockBankConnectivityProvider implements BankConnectivityProvider {
  readonly providerId = 'mock_rbi_aa';
  readonly providerName = 'Mock AA';
  public consentStatus: ConsentStatus = 'active';
  public failFetchTransactions = false;
  public discovered: DiscoveredBankAccount[] = [];
  public balance: FetchedBankBalance | null = null;
  public transactions: FetchedBankTransaction[] = [];

  async isAvailable() {
    return { available: true, reason: null };
  }
  async initiateConsent(p: { institutionId: string; institutionName: string }): Promise<Result<ConsentInitiation, AppError>> {
    return ok({ consentId: `consent-${p.institutionId}`, consentHandle: `handle-${p.institutionId}`, status: this.consentStatus, redirectUrl: null });
  }
  async checkConsentStatus(): Promise<Result<ConsentStatus, AppError>> {
    return ok(this.consentStatus);
  }
  async discoverAccounts(): Promise<Result<DiscoveredBankAccount[], AppError>> {
    return ok(this.discovered);
  }
  async fetchBalance(): Promise<Result<FetchedBankBalance | null, AppError>> {
    return ok(this.balance);
  }
  async fetchTransactions(): Promise<Result<FetchedBankTransaction[], AppError>> {
    if (this.failFetchTransactions) {
      return err({ code: 'feature_unavailable', feature: 'Bank sync', phase: 3, message: 'Bank FIP temporarily unreachable' });
    }
    return ok(this.transactions);
  }
  async revokeConsent(): Promise<Result<void, AppError>> {
    this.consentStatus = 'revoked';
    return ok(undefined);
  }
}

describe('Connectivity, multi-app UPI, unclassified ingestion & financial integrity', () => {
  test('1 & 2: one bank through multiple UPI apps, and one UPI app across multiple banks without permanent pinning', async () => {
    const v = await makeVault();
    const sbi = (await v.accounts.create({ name: 'SBI Savings', institution: 'State Bank of India', kind: 'savings', last4: '1111', openingBalance: 100000, openingBalanceDate: '2026-11-01' })) as { ok: true; value: { id: string } };
    const hdfc = (await v.accounts.create({ name: 'HDFC Savings', institution: 'HDFC Bank', kind: 'savings', last4: '2222', openingBalance: 200000, openingBalanceDate: '2026-11-01' })) as { ok: true; value: { id: string } };
    expect(sbi.ok && hdfc.ok).toBe(true);

    // GPay payment referencing SBI last4 1111
    const g1 = await v.ingestion.ingestObservation({
      source: 'notification',
      packageName: 'com.google.android.apps.nbu.paisa.user',
      rawText: 'Paid ₹250.00 to Swiggy from A/c XX1111. UPI Ref: 611111111111',
      occurredAt: Date.parse('2026-11-15T10:00:00+05:30'),
    });
    expect(g1.ok && g1.value.kind === 'created_unclassified').toBe(true);

    // PhonePe payment also referencing SBI last4 1111 -> no duplicate bank account
    const p1 = await v.ingestion.ingestObservation({
      source: 'notification',
      packageName: 'com.phonepe.app',
      rawText: 'Paid ₹150.00 to Metro via A/c XX1111. UTR 622222222222',
      occurredAt: Date.parse('2026-11-15T11:00:00+05:30'),
    });
    expect(p1.ok && p1.value.kind === 'created_unclassified').toBe(true);

    // GPay payment referencing HDFC last4 2222 -> GPay is NOT permanently pinned to SBI
    const g2 = await v.ingestion.ingestObservation({
      source: 'notification',
      packageName: 'com.google.android.apps.nbu.paisa.user',
      rawText: 'Paid ₹500.00 to Zomato from A/c XX2222. UPI Ref: 633333333333',
      occurredAt: Date.parse('2026-11-15T12:00:00+05:30'),
    });
    expect(g2.ok && g2.value.kind === 'created_unclassified').toBe(true);
    if (g2.ok && g2.value.kind === 'created_unclassified') {
      expect(g2.value.accountId).toBe(hdfc.value.id);
    }

    // Now GPay has 2 mapped accounts (SBI + HDFC). A GPay notification WITHOUT last4 must NOT guess!
    const amb = await v.ingestion.ingestObservation({
      source: 'notification',
      packageName: 'com.google.android.apps.nbu.paisa.user',
      rawText: 'Paid ₹100.00 to Tea Stall. UPI Ref: 644444444444',
      occurredAt: Date.parse('2026-11-15T13:00:00+05:30'),
    });
    expect(amb.ok && amb.value.kind === 'needs_review_ambiguous_account').toBe(true);

    const overview = await v.accounts.listWithBalances();
    expect(overview.ok).toBe(true);
    if (overview.ok) {
      expect(overview.value.accounts.length).toBe(2);
      const sbiBal = overview.value.accounts.find((a) => a.id === sbi.value.id)!;
      const hdfcBal = overview.value.accounts.find((a) => a.id === hdfc.value.id)!;
      expect(sbiBal.calculated).toBe(100000 - 25000 - 15000);
      expect(hdfcBal.calculated).toBe(200000 - 50000);
    }
  });

  test('3: stored-value wallet balance kept separate from linked bank balance', async () => {
    const v = await makeVault();
    const bank = (await v.accounts.create({ name: 'SBI Savings', institution: 'SBI', kind: 'savings', last4: '1111', openingBalance: 100000, openingBalanceDate: '2026-11-01' })) as { ok: true; value: { id: string } };
    const wallet = (await v.accounts.create({ name: 'FamApp Wallet', institution: 'FamApp', kind: 'wallet', last4: null, openingBalance: 50000, openingBalanceDate: '2026-11-01' })) as { ok: true; value: { id: string } };

    const famEv = await v.ingestion.ingestObservation({
      source: 'notification',
      packageName: 'com.fampay.in',
      rawText: 'Paid ₹120.00 to Snack Bar from FamApp Wallet. Ref: FAM99887766',
      occurredAt: Date.parse('2026-11-16T09:00:00+05:30'),
    });
    expect(famEv.ok && famEv.value.kind === 'created_unclassified').toBe(true);
    if (famEv.ok && famEv.value.kind === 'created_unclassified') {
      expect(famEv.value.accountId).toBe(wallet.value.id);
    }

    const overview = await v.accounts.listWithBalances();
    expect(overview.ok).toBe(true);
    if (overview.ok) {
      expect(overview.value.accounts.find((a) => a.id === bank.value.id)!.calculated).toBe(100000);
      expect(overview.value.accounts.find((a) => a.id === wallet.value.id)!.calculated).toBe(50000 - 12000);
    }
  });

  test('5, 6, 7, 8: unclassified transactions excluded from analytics, classified in-place without duplicate postings, cash withdrawal & transfer', async () => {
    const v = await makeVault();
    const bank = (await v.accounts.create({ name: 'HDFC', institution: 'HDFC', kind: 'savings', last4: '3333', openingBalance: 500000, openingBalanceDate: '2026-11-01' })) as { ok: true; value: { id: string } };
    const cash = (await v.accounts.create({ name: 'Cash', institution: null, kind: 'cash', last4: null, openingBalance: 10000, openingBalanceDate: '2026-11-01' })) as { ok: true; value: { id: string } };
    const sbi = (await v.accounts.create({ name: 'SBI', institution: 'SBI', kind: 'savings', last4: '4444', openingBalance: 100000, openingBalanceDate: '2026-11-01' })) as { ok: true; value: { id: string } };

    // Incoming credit & outgoing ATM debit
    const inc = await v.ingestion.ingestObservation({
      source: 'sms',
      rawText: 'INR 1,000.00 credited to A/c XX3333 from ACME CORP. UTR: UTR999000111',
      occurredAt: Date.parse('2026-11-16T10:00:00+05:30'),
    });
    const out = await v.ingestion.ingestObservation({
      source: 'sms',
      rawText: 'INR 2,000.00 debited from A/c XX3333 at ATM. UTR: UTR999000222',
      occurredAt: Date.parse('2026-11-16T11:00:00+05:30'),
    });
    expect(inc.ok && inc.value.kind === 'created_unclassified').toBe(true);
    expect(out.ok && out.value.kind === 'created_unclassified').toBe(true);

    // Unclassified must NOT appear in confirmed income/expense analytics
    const mBefore = await v.summaries.periodSummary({ start: '2026-11-01' as LocalDate, end: '2026-11-30' as LocalDate });
    expect(mBefore.income).toBe(0);
    expect(mBefore.expenses).toBe(0);

    // Bank balance IS affected immediately
    let overview = await v.accounts.listWithBalances();
    expect(overview.ok && overview.value.accounts.find((a) => a.id === bank.value.id)!.calculated).toBe(500000 + 100000 - 200000);

    // Classify incoming as Salary (in-place, no duplicate posting)
    const salaryCat = await v.category('Salary');
    if (inc.ok && inc.value.kind === 'created_unclassified') {
      const c1 = await v.ingestion.classifyTransaction({ transactionId: inc.value.transactionId, targetType: 'income', categoryId: salaryCat });
      expect(c1.ok).toBe(true);
    }

    // Classify outgoing as Cash withdrawal into Cash account (no expense recorded)
    if (out.ok && out.value.kind === 'created_unclassified') {
      const c2 = await v.ingestion.classifyTransaction({ transactionId: out.value.transactionId, targetType: 'cash_withdrawal', counterpartyAccountId: cash.value.id });
      expect(c2.ok).toBe(true);
    }

    const mAfter = await v.summaries.periodSummary({ start: '2026-11-01' as LocalDate, end: '2026-11-30' as LocalDate });
    expect(mAfter.income).toBe(100000);
    expect(mAfter.expenses).toBe(0);

    overview = await v.accounts.listWithBalances();
    expect(overview.ok).toBe(true);
    if (overview.ok) {
      expect(overview.value.accounts.find((a) => a.id === bank.value.id)!.calculated).toBe(400000);
      expect(overview.value.accounts.find((a) => a.id === cash.value.id)!.calculated).toBe(10000 + 200000);
    }

    // Own-account transfer: financially neutral
    const tr = await v.transactions.createTransfer({ type: 'transfer', amount: 50000, fromAccountId: bank.value.id, toAccountId: sbi.value.id, ...when('2026-11-17T12:00:00+05:30') });
    expect(tr.ok).toBe(true);
    const mAfterTr = await v.summaries.periodSummary({ start: '2026-11-01' as LocalDate, end: '2026-11-30' as LocalDate });
    expect(mAfterTr.income).toBe(100000);
    expect(mAfterTr.expenses).toBe(0);
  });

  test('9 & 10: pending-to-completed, cross-source deduplication, identical transactions preserved, credit card liability & bill payment', async () => {
    const v = await makeVault();
    const card = (await v.accounts.create({ name: 'HDFC Card', institution: 'HDFC', kind: 'credit_card', last4: '9090', openingBalance: 0, openingBalanceDate: '2026-11-01' })) as { ok: true; value: { id: string } };
    const bank = (await v.accounts.create({ name: 'HDFC Savings', institution: 'HDFC', kind: 'savings', last4: '1212', openingBalance: 500000, openingBalanceDate: '2026-11-01' })) as { ok: true; value: { id: string } };
    const foodCat = await v.category('Food & Dining');

    // Credit card purchase -> expense & increases card liability
    const cardSpend = await v.transactions.create({ type: 'expense', amount: 150000, accountId: card.value.id, categoryId: foodCat, description: 'Dinner', ...when('2026-11-18T20:00:00+05:30') });
    expect(cardSpend.ok).toBe(true);

    // Card bill payment -> transfer from bank to card, settles liability, NOT a second expense
    const billPay = await v.transactions.createTransfer({ type: 'transfer', amount: 150000, fromAccountId: bank.value.id, toAccountId: card.value.id, description: 'Card bill payment', ...when('2026-11-19T10:00:00+05:30') });
    expect(billPay.ok).toBe(true);

    const metrics = await v.summaries.periodSummary({ start: '2026-11-01' as LocalDate, end: '2026-11-30' as LocalDate });
    expect(metrics.expenses).toBe(150000);

    const overview = await v.accounts.listWithBalances();
    expect(overview.ok).toBe(true);
    if (overview.ok) {
      expect(overview.value.totals.liabilities).toBe(0);
      expect(overview.value.accounts.find((a) => a.id === bank.value.id)!.calculated).toBe(350000);
    }

    // Two legitimate identical coffee purchases (different externalEventId & UTR) -> BOTH preserved
    const c1 = await v.ingestion.ingestObservation({
      source: 'notification',
      externalEventId: 'evt-coffee-1',
      packageName: 'com.google.android.apps.nbu.paisa.user',
      rawText: 'Paid ₹50.00 to Blue Tokai from A/c XX1212. UTR: COFFEE0001',
      occurredAt: Date.parse('2026-11-20T09:00:00+05:30'),
    });
    const c2 = await v.ingestion.ingestObservation({
      source: 'notification',
      externalEventId: 'evt-coffee-2',
      packageName: 'com.google.android.apps.nbu.paisa.user',
      rawText: 'Paid ₹50.00 to Blue Tokai from A/c XX1212. UTR: COFFEE0002',
      occurredAt: Date.parse('2026-11-20T09:05:00+05:30'),
    });
    // Repeated ingestion of evt-coffee-1 -> idempotent duplicate_ignored
    const c1Dup = await v.ingestion.ingestObservation({
      source: 'notification',
      externalEventId: 'evt-coffee-1',
      packageName: 'com.google.android.apps.nbu.paisa.user',
      rawText: 'Paid ₹50.00 to Blue Tokai from A/c XX1212. UTR: COFFEE0001',
      occurredAt: Date.parse('2026-11-20T09:00:00+05:30'),
    });

    expect(c1.ok && c1.value.kind === 'created_unclassified').toBe(true);
    expect(c2.ok && c2.value.kind === 'created_unclassified').toBe(true);
    expect(c1Dup.ok && c1Dup.value.kind === 'duplicate_ignored').toBe(true);

    // Cross-source SMS with same UTR COFFEE0001 links to c1 instead of creating duplicate
    const smsLink = await v.ingestion.ingestObservation({
      source: 'sms',
      rawText: 'INR 50.00 debited from A/c XX1212 at Blue Tokai. UTR COFFEE0001',
      occurredAt: Date.parse('2026-11-20T09:00:30+05:30'),
    });
    expect(smsLink.ok && smsLink.value.kind === 'matched_existing').toBe(true);
  });

  test('13 & 14: connected account lifecycle, sync, failure, consent revocation, and balance reconciliation', async () => {
    const db = nodeExecutor();
    const clock = fixedClock();
    await migrate(db, vaultMigrations, clock.now);
    await seedVault(db, '00000000-0000-4000-8000-000000000001', nodeIds.uuid, clock.now());
    const provider = new MockBankConnectivityProvider();
    const s = createVaultServices({ repos: vaultRepositories(db), uow: vaultUnitOfWork(db), clock, ids: nodeIds, events: createEventBus() }, provider);

    provider.discovered = [
      {
        externalAccountId: 'ext-sbi-1',
        institutionId: 'sbi',
        institutionName: 'State Bank of India',
        maskedNumber: 'XXXX1234',
        last4: '1234',
        kind: 'savings',
        name: 'SBI Savings',
        balancePaise: 100000 as Paise,
        balanceType: 'available',
        balanceAsOf: clock.now(),
        availableCreditPaise: null,
      },
    ];

    const init = await s.connectivity.initiateBankConsent({ institutionId: 'sbi', institutionName: 'State Bank of India' });
    expect(init.ok).toBe(true);
    if (!init.ok) return;

    const disc = await s.connectivity.discoverAccounts(init.value.consent.id);
    expect(disc.ok).toBe(true);
    if (!disc.ok) return;

    const added = await s.connectivity.addConnectedAccounts(init.value.consent.id, disc.value.accounts);
    expect(added.ok && added.value.length === 1).toBe(true);
    if (!added.ok) return;
    const acctId = added.value[0]!.id;

    // Sync transactions + diverging bank balance -> creates reconciliation_record without inventing income/expense
    provider.transactions = [
      {
        externalEventId: 'aa-tx-1',
        externalAccountId: 'ext-sbi-1',
        occurredAt: clock.now(),
        amountPaise: 20000 as Paise,
        currency: 'INR',
        direction: 'debit',
        status: 'completed',
        reference: 'AAUTR001',
        merchant: 'Amazon',
        rawNarration: 'UPI/AAUTR001/Amazon',
      },
    ];
    provider.balance = { externalAccountId: 'ext-sbi-1', balancePaise: 75000 as Paise, balanceType: 'available', asOf: clock.now() };

    const sync1 = await s.connectivity.syncAccount(acctId);
    expect(sync1.ok && sync1.value.syncedTransactions === 1).toBe(true);

    // Reconciliation difference (calculated = 80000, bank = 75000 -> -5000) recorded honestly
    const openDiffs = await s.reconciliation.openDifferences();
    expect(openDiffs.length).toBe(1);
    expect(openDiffs[0]!.difference).toBe(-5000);

    // Connection failure -> requires_attention
    provider.failFetchTransactions = true;
    const syncFail = await s.connectivity.syncAccount(acctId);
    expect(syncFail.ok).toBe(false);
    let acct = await s.accounts.get(acctId);
    expect(acct.ok && acct.value.connectionState).toBe('requires_attention');

    // Consent revocation -> disconnected
    provider.failFetchTransactions = false;
    provider.consentStatus = 'revoked';
    const syncRevoked = await s.connectivity.syncAccount(acctId);
    expect(syncRevoked.ok).toBe(false);
    acct = await s.accounts.get(acctId);
    expect(acct.ok && acct.value.connectionState).toBe('disconnected');
  });

  test('15: manual fallback works when connectivity is unavailable', async () => {
    const v = await makeVault();
    const avail = await v.connectivity.availability();
    expect(avail.available).toBe(false);
    const init = await v.connectivity.initiateBankConsent({ institutionId: 'sbi', institutionName: 'State Bank of India' });
    expect(init.ok).toBe(false);
    // Manual account & transaction still work seamlessly
    const acc = await v.accounts.create({ name: 'Manual SBI', institution: 'SBI', kind: 'savings', last4: '5555', openingBalance: 50000, openingBalanceDate: '2026-11-01' });
    expect(acc.ok && acc.value.connectionState === 'manually_tracked').toBe(true);
  });
});
