import { array, assert, asyncProperty, boolean, constantFrom, integer, record } from 'fast-check';
import { migrate, schemaVersion } from '../../data/db/migrate';
import { vaultMigrations } from '../../data/db/migrations/vault';
import { assertVaultOwner, seedVault, VaultOwnershipError } from '../../data/db/seedVault';
import { dumpVault, loadVault, SNAPSHOT_TABLES } from '../../data/db/vaultSnapshot';
import { vaultRepositories, vaultUnitOfWork } from '../../data/repositories/vaultRepositories';
import { createVaultServices } from '../../app/composition';
import type { LocalDate } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import { createEventBus, fixedClock, nodeIds } from '../../../test/platformNode';
import { nodeExecutor } from '../../../test/sqliteNode';
import { makeVault, when } from '../../../test/vaultHarness';

describe('Overnight hardening: migrations, backup/restore, fault injection, isolation & property invariants', () => {
  test('v1 -> v2 -> v3 migration preserves populated v1 accounts, transactions, balances, and evidence', async () => {
    const db = nodeExecutor();
    const clock = fixedClock();
    const userId = '00000000-0000-4000-8000-000000000001';

    // Apply ONLY v1 migration
    await migrate(db, vaultMigrations.slice(0, 1), clock.now);
    await seedVault(db, userId, nodeIds.uuid, clock.now());

    // Populate v1 data
    const accId = nodeIds.uuid();
    const txId = nodeIds.uuid();
    const leId = nodeIds.uuid();
    const cat = await db.get<{ id: string }>("SELECT id FROM categories WHERE name = 'Food & Dining'");
    await db.run(
      `INSERT INTO accounts (id, name, institution, kind, last4, currency, opening_balance_paise, opening_balance_date, display_order, archived_at, created_at, updated_at)
       VALUES (?, 'SBI V1', 'SBI', 'savings', '4321', 'INR', 100000, '2026-11-01', 0, NULL, ?, ?)`,
      [accId, clock.now(), clock.now()],
    );
    await db.run(
      `INSERT INTO transactions (id, type, status, amount_paise, occurred_at, occurred_tz_offset_min, occurred_local_date, description, merchant_normalized,
         category_id, notes, reference, refund_of_transaction_id, parent_transaction_id, adjustment_reason, source, import_batch_id, needs_review,
         deleted_at, deleted_reason, created_at, updated_at)
       VALUES (?, 'expense', 'completed', 25000, ?, 330, '2026-11-10', 'Lunch', 'lunch', ?, NULL, 'UTR12345', NULL, NULL, NULL, 'manual', NULL, 0, NULL, NULL, ?, ?)`,
      [txId, clock.now(), cat!.id, clock.now(), clock.now()],
    );
    await db.run(
      `INSERT INTO ledger_entries (id, transaction_id, account_id, amount_paise, created_at) VALUES (?, ?, ?, -25000, ?)`,
      [leId, txId, accId, clock.now()],
    );

    // Upgrade to latest (v2 + v3 + v4)
    const applied = await migrate(db, vaultMigrations, clock.now);
    expect(applied).toEqual([2, 3, 4]);
    expect(await schemaVersion(db)).toBe(vaultMigrations.length);

    // Verify data & balances intact
    const repos = vaultRepositories(db);
    const acc = await repos.accounts.findById(accId);
    expect(acc).not.toBeNull();
    expect(acc!.connectionState).toBe('manually_tracked');
    const bals = await repos.accounts.balances();
    expect(bals.find((b) => b.accountId === accId)!.calculated).toBe(75000);
    await expect(assertVaultOwner(db, userId)).resolves.toBeUndefined();
  });

  test('backup dumpVault & loadVault preserves bank_consents and foreign keys', async () => {
    expect(SNAPSHOT_TABLES).toContain('bank_consents');
    expect(SNAPSHOT_TABLES.indexOf('bank_consents')).toBeLessThan(SNAPSHOT_TABLES.indexOf('accounts'));

    const v = await makeVault();
    const now = v.clock.now();
    const consentId = nodeIds.uuid();
    await v.ctx.repos.consents.insert({
      id: consentId,
      provider: 'test_aa',
      institutionId: 'sbi',
      institutionName: 'State Bank of India',
      consentHandle: 'h1',
      consentId: 'c1',
      status: 'active',
      lastSyncAt: now,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
    const accRes = await v.accounts.create({ name: 'Connected SBI', institution: 'SBI', kind: 'savings', last4: '9999', openingBalance: 50000, openingBalanceDate: '2026-11-01' });
    expect(accRes.ok).toBe(true);
    if (!accRes.ok) return;
    await v.ctx.repos.accounts.updateConnection(
      accRes.value.id,
      {
        connectionState: 'connected',
        connectionProvider: 'test_aa',
        connectionConsentId: consentId,
        connectionExternalAccountId: 'ext-1',
        connectionLastSyncAt: now,
        connectionError: null,
      },
      now,
    );

    const snap = await dumpVault(v.db);
    expect(snap.tables.bank_consents?.length).toBe(1);

    const freshDb = nodeExecutor();
    await loadVault(freshDb, snap, '00000000-0000-4000-8000-000000000002', now);
    const freshRepos = vaultRepositories(freshDb);
    const restoredConsent = await freshRepos.consents.findById(consentId);
    expect(restoredConsent?.status).toBe('active');
    const restoredAcc = await freshRepos.accounts.findById(accRes.value.id);
    expect(restoredAcc?.connectionConsentId).toBe(consentId);
  });

  test('atomic rollback on DB write failure inside UoW and multi-user vault isolation', async () => {
    const dbA = nodeExecutor();
    const dbB = nodeExecutor();
    const clock = fixedClock();
    const userA = '00000000-0000-4000-8000-00000000000a';
    const userB = '00000000-0000-4000-8000-00000000000b';
    await migrate(dbA, vaultMigrations, clock.now);
    await seedVault(dbA, userA, nodeIds.uuid, clock.now());
    await migrate(dbB, vaultMigrations, clock.now);
    await seedVault(dbB, userB, nodeIds.uuid, clock.now());

    await expect(assertVaultOwner(dbA, userB)).rejects.toThrow(VaultOwnershipError);

    const sA = createVaultServices({ repos: vaultRepositories(dbA), uow: vaultUnitOfWork(dbA), clock, ids: nodeIds, events: createEventBus() });
    const accA = await sA.accounts.create({ name: 'User A Bank', institution: 'SBI', kind: 'savings', last4: '1111', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    expect(accA.ok).toBe(true);

    // User B cannot see User A's accounts
    const sB = createVaultServices({ repos: vaultRepositories(dbB), uow: vaultUnitOfWork(dbB), clock, ids: nodeIds, events: createEventBus() });
    const bList = await sB.accounts.listWithBalances();
    expect(bList.ok && bList.value.accounts.length).toBe(0);

    // Fault injection: UoW rollback leaves zero partial records
    const uowA = vaultUnitOfWork(dbA);
    await expect(
      uowA.run(async (r) => {
        await r.audit.record({ id: nodeIds.uuid(), entityType: 'account', entityId: 'x', action: 'create', at: clock.now() });
        throw new Error('Simulated disk full');
      }),
    ).rejects.toThrow('Simulated disk full');
    const audits = await vaultRepositories(dbA).audit.forEntity('account', 'x');
    expect(audits.length).toBe(0);
  });

  test('property-based: unclassified ingestion + in-place classification preserves exact balance & zero duplicate postings', async () => {
    await assert(
      asyncProperty(
        array(
          record({
            amount: integer({ min: 10, max: 5000 }),
            dir: constantFrom<'debit' | 'credit'>('debit', 'credit'),
            classify: boolean(),
          }),
          { minLength: 1, maxLength: 15 },
        ),
        async (ops) => {
          const v = await makeVault();
          const opening = 10_000_000 as Paise;
          const acc = await v.accounts.create({ name: 'PropBank', institution: 'SBI', kind: 'savings', last4: '7777', openingBalance: opening, openingBalanceDate: '2026-11-01' });
          if (!acc.ok) throw new Error('Account creation failed');
          const expCat = await v.category('Food & Dining');
          const incCat = await v.category('Salary');

          let expectedBalance = opening;
          let expectedConfirmedIncome = 0;
          let expectedConfirmedExpense = 0;

          for (let i = 0; i < ops.length; i++) {
            const op = ops[i]!;
            const uniqueAmount = (op.amount * 100 + i + 1) as Paise;
            const res = await v.ingestion.ingestObservation({
              source: 'sms',
              externalEventId: `prop-evt-${i}`,
              rawText: `${op.dir === 'credit' ? 'Credited' : 'Debited'} INR ${(uniqueAmount / 100).toFixed(2)} A/c XX7777 UTR PROP${i}000`,
              occurredAt: Date.parse('2026-11-15T10:00:00+05:30') + i * 60_000,
              accountId: acc.value.id,
              structured: {
                amountPaise: uniqueAmount,
                direction: op.dir,
                status: 'completed',
                reference: `PROP${i}000`,
                merchant: 'TestMerchant',
              },
            });
            if (!res.ok || res.value.kind !== 'created_unclassified') throw new Error('Expected created_unclassified');
            expectedBalance = (op.dir === 'credit' ? expectedBalance + uniqueAmount : expectedBalance - uniqueAmount) as Paise;

            if (op.classify) {
              const cls = await v.ingestion.classifyTransaction({
                transactionId: res.value.transactionId,
                targetType: op.dir === 'credit' ? 'income' : 'expense',
                categoryId: op.dir === 'credit' ? incCat : expCat,
              });
              if (!cls.ok) throw new Error('Classification failed');
              if (op.dir === 'credit') expectedConfirmedIncome += uniqueAmount;
              else expectedConfirmedExpense += uniqueAmount;
            }
          }

          const bals = await v.accounts.listWithBalances();
          expect(bals.ok && bals.value.accounts[0]!.calculated).toBe(expectedBalance);
          const metrics = await v.summaries.periodSummary({ start: '2026-11-01' as LocalDate, end: '2026-11-30' as LocalDate });
          expect(metrics.income).toBe(expectedConfirmedIncome);
          expect(metrics.expenses).toBe(expectedConfirmedExpense);
        },
      ),
      { numRuns: 10 },
    );
  });

  test('SQLite query plan uses ix_tx_amount_date for cross-account matching', async () => {
    const v = await makeVault();
    const plan = await v.db.all<{ detail: string }>(
      `EXPLAIN QUERY PLAN SELECT id FROM transactions WHERE deleted_at IS NULL AND amount_paise = 50000 AND occurred_local_date BETWEEN '2026-11-01' AND '2026-11-07'`,
    );
    const joined = plan.map((p) => p.detail).join(' ');
    expect(joined).toContain('ix_tx_amount_date');
  });

  test('when() helper smoke', () => {
    expect(when('2026-11-01T10:00:00+05:30').tzOffsetMin).toBe(330);
  });
});
