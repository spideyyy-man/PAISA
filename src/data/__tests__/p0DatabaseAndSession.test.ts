import { boot, enterVault, switchUser } from '../../app/sessionController';
import { useSession } from '../../app/state/session';
import { DomainInvariantError } from '../../domain/errors';
import type { Paise } from '../../domain/money/paise';
import { DatabaseIntegrityError, migrate } from '../db/migrate';
import { vaultMigrations } from '../db/migrations/vault';
import { fixedClock, memorySecureStore, nodeIds, testCrypto } from '../../../test/platformNode';
import { memoryOpener, nodeExecutor } from '../../../test/sqliteNode';
import { makeVault, when } from '../../../test/vaultHarness';

describe('P0 database savepoints, ledger boundary checks, refund/delete safety & session fencing', () => {
  it('rolls back an inner nested transaction via SAVEPOINT when caught by the outer transaction', async () => {
    const db = nodeExecutor();
    await db.exec('CREATE TABLE items (id TEXT PRIMARY KEY) STRICT');

    await db.transaction(async (outer) => {
      await outer.run('INSERT INTO items (id) VALUES (?)', ['outer-1']);
      try {
        await outer.transaction(async (inner) => {
          await inner.run('INSERT INTO items (id) VALUES (?)', ['inner-rolled-back']);
          throw new Error('inner failure');
        });
      } catch {
        // outer recovers and continues
      }
      await outer.run('INSERT INTO items (id) VALUES (?)', ['outer-2']);
    });

    const rows = await db.all<{ id: string }>('SELECT id FROM items ORDER BY id');
    expect(rows.map((r) => r.id)).toEqual(['outer-1', 'outer-2']);
    await db.close();
  });

  it('rejects unbalanced ledger entries directly at SqlTransactionRepository.insert and rolls back partial writes', async () => {
    const v = await makeVault();
    const acc1 = await v.accounts.create({ name: 'HDFC', kind: 'savings', openingBalance: 0 as Paise, openingBalanceDate: '2026-11-01' });
    const acc2 = await v.accounts.create({ name: 'SBI', kind: 'savings', openingBalance: 0 as Paise, openingBalanceDate: '2026-11-01' });
    if (!acc1.ok || !acc2.ok) throw new Error('setup failed');

    const badTxId = nodeIds.uuid();
    await expect(
      v.ctx.repos.transactions.insert(
        {
          id: badTxId, type: 'transfer', status: 'completed', amount: 10000 as Paise, occurredAt: Date.now(), tzOffsetMin: 330,
          localDate: '2026-11-10' as never, description: 'Bad transfer', categoryId: null, notes: null, reference: null, refundOfId: null,
          parentId: null, adjustmentReason: null, source: 'manual', importBatchId: null, needsReview: false, deletedAt: null, deletedReason: null,
          createdAt: 1, updatedAt: 1,
        },
        [
          { id: nodeIds.uuid(), transactionId: badTxId, accountId: acc1.value.id, amount: -10000 as Paise },
          { id: nodeIds.uuid(), transactionId: badTxId, accountId: acc2.value.id, amount: 5000 as Paise }, // unbalanced!
        ],
      ),
    ).rejects.toThrow(DomainInvariantError);

    expect(await v.ctx.repos.transactions.findById(badTxId)).toBeNull();
    await v.db.close();
  });

  it('blocks refunding a failed, pending, or reversed expense and validates category on unlinked refund edits', async () => {
    const v = await makeVault();
    const acc = await v.accounts.create({ name: 'Main', kind: 'savings', openingBalance: 50000 as Paise, openingBalanceDate: '2026-11-01' });
    if (!acc.ok) throw new Error('setup failed');
    const foodCat = await v.category('Food & Dining');
    const salaryCat = await v.category('Salary');

    const failedExp = await v.transactions.create({
      type: 'expense', amount: 5000, accountId: acc.value.id, categoryId: foodCat, description: 'Failed UPI', status: 'failed', ...when('2026-11-05T10:00:00Z'),
    });
    if (!failedExp.ok) throw new Error('setup failed');

    const badRefund = await v.transactions.recordRefund({
      refundOfId: failedExp.value.id, amount: 5000, accountId: acc.value.id, ...when('2026-11-06T10:00:00Z'),
    });
    expect(badRefund.ok).toBe(false);
    if (!badRefund.ok) expect(badRefund.error.code).toBe('invariant');

    expect(await v.transactions.refundableAmount(failedExp.value.id)).toBe(0);

    const incoming = await v.ingestion.ingestObservation({ source: 'account_aggregator', accountId: acc.value.id, rawText: 'Refund received', occurredAt: Date.parse('2026-11-06T12:00:00Z'), structured: { amountPaise: 2500 as Paise, direction: 'credit', status: 'completed' } });
    expect(incoming.ok && incoming.value.kind).toBe('created_unclassified');
    if (incoming.ok && incoming.value.kind === 'created_unclassified') {
      const badClassifiedRefund = await v.ingestion.classifyTransaction({ transactionId: incoming.value.transactionId, targetType: 'refund', refundOfId: failedExp.value.id });
      expect(badClassifiedRefund.ok).toBe(false);
      if (!badClassifiedRefund.ok) expect(badClassifiedRefund.error.code).toBe('invariant');
    }

    // Unlinked refund cannot be edited to point at an income category
    const unlinked = await v.transactions.recordRefund({
      refundOfId: null, amount: 2500, accountId: acc.value.id, categoryId: foodCat, description: 'Merchant credit', ...when('2026-11-06T11:00:00Z'),
    });
    if (!unlinked.ok) throw new Error('setup failed');

    const badEdit = await v.transactions.update({
      id: unlinked.value.id, amount: 2500, categoryId: salaryCat, description: 'Merchant credit', ...when('2026-11-06T11:00:00Z'),
    });
    expect(badEdit.ok).toBe(false);
    await v.db.close();
  });

  it('unlinks attached evidence on transaction soft-delete and protects active reconciliation adjustments from deletion', async () => {
    const v = await makeVault();
    const acc = await v.accounts.create({ name: 'Bank', kind: 'savings', openingBalance: 10000 as Paise, openingBalanceDate: '2026-11-01' });
    if (!acc.ok) throw new Error('setup failed');

    // Import a CSV row that creates a transaction
    const csv = 'Date,Narration,Debit,Credit\n05/11/2026,Coffee Shop,250.00,';
    const committed = await v.imports.commit({
      accountId: acc.value.id,
      fileName: 'stmt.csv',
      fileText: csv,
      dateFormat: 'DD/MM/YYYY',
      mapping: { hasHeader: true, date: 0, description: 1, amount: { kind: 'split', debit: 2, credit: 3 }, reference: null, balance: null },
    });
    if (!committed.ok) throw new Error('commit failed');

    const list = await v.transactions.search({}, null, 10);
    const createdTx = list.items[0]!;
    const delRes = await v.transactions.remove(createdTx.id);
    expect(delRes.ok).toBe(true);

    // Evidence must return to needs_review instead of staying attached to a deleted transaction
    const unmatched = await v.review.unmatched();
    expect(unmatched.some((e) => e.amount === 25000 && e.transactionId === null && e.state === 'needs_review')).toBe(true);

    // Create a reconciliation adjustment and verify it cannot be deleted behind reconciliation's back
    const recon = await v.reconciliation.reconcile({ accountId: acc.value.id, statementDate: '2026-11-10', statementBalance: 15000 });
    if (!recon.ok) throw new Error('reconcile failed');
    const adj = await v.reconciliation.resolveWithAdjustment(recon.value.id, 'Bank interest');
    if (!adj.ok) throw new Error('resolve failed');

    const delAdj = await v.transactions.remove(adj.value.id);
    expect(delAdj.ok).toBe(false);
    if (!delAdj.ok) expect(delAdj.error.code).toBe('invariant');

    await v.db.close();
  });

  it('detects tampered schema_migrations or user_version mismatch in migrate()', async () => {
    const db = nodeExecutor();
    const clock = fixedClock();
    await migrate(db, vaultMigrations, clock.now);

    await db.exec('PRAGMA user_version = 99');
    await expect(migrate(db, vaultMigrations, clock.now)).rejects.toThrow(DatabaseIntegrityError);
    await db.close();
  });

  it('fences stale enterVault resolutions across concurrent switchUser()', async () => {
    const opener = memoryOpener();
    const clock = fixedClock();
    const secureStore = memorySecureStore();
    await boot({
      opener, crypto: testCrypto, secureStore, clock, ids: nodeIds, appVersion: '1.0.0',
      files: { saveText: async () => ({ uri: 'file:///backup' }), pickText: async () => null },
      screen: { setBlocked: async () => undefined },
    });

    const slowDb = nodeExecutor();
    await migrate(slowDb, vaultMigrations, clock.now);
    const originalGet = slowDb.get.bind(slowDb);
    let releaseGet!: () => void;
    const gate = new Promise<void>((r) => {
      releaseGet = r;
    });
    slowDb.get = async <T,>(sql: string, params?: never) => {
      if (sql.includes('app_settings')) await gate;
      return originalGet<T>(sql, params);
    };

    const entering = enterVault({
      userId: '00000000-0000-4000-8000-000000000099',
      displayName: 'User A',
      phone: '+919876543210' as never,
      db: slowDb,
      rememberMe: false,
    });

    // User switches before User A's preference read resolves
    await switchUser();
    releaseGet();
    await entering;

    expect(useSession.getState().status).toBe('signedOut');
    expect(useSession.getState().vault).toBeNull();
  });
});
