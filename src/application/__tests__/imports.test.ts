import type { ColumnMapping } from '../../domain/import/statement';
import { makeVault, when } from '../../../test/vaultHarness';

const mapping: ColumnMapping = { hasHeader: true, date: 0, description: 1, amount: { kind: 'split', debit: 2, credit: 3 }, reference: 4, balance: 5 };

const CSV = [
  'Date,Narration,Withdrawal,Deposit,Ref No,Balance',
  '03/11/2026,UPI-SWIGGY,450.00,,UTR11112222,24550.00',
  '04/11/2026,Tea stall,20.00,,,24530.00',
  '04/11/2026,Tea stall,20.00,,,24510.00',
  '05/11/2026,SALARY NOV,,50000.00,,74510.00',
  '06/11/2026,Amazon,999.00,,,73511.00',
  'Total,,,,,',
].join('\n');

async function setup() {
  const v = await makeVault();
  const sbi = await v.accounts.create({ name: 'SBI Savings', kind: 'savings', openingBalance: 2500000, openingBalanceDate: '2026-11-01' });
  if (!sbi.ok) throw new Error('setup');
  const base = { accountId: sbi.value.id, fileName: 'sbi-nov.csv', fileText: CSV, mapping, dateFormat: 'DD/MM/YYYY' as const };
  return { ...v, sbi: sbi.value, base };
}

describe('CSV import (W1)', () => {
  it('inspects columns without storing anything', async () => {
    const v = await setup();
    const r = v.imports.inspect(CSV);
    expect(r.ok && r.value.columns).toEqual(['Date', 'Narration', 'Withdrawal', 'Deposit', 'Ref No', 'Balance']);
    expect(r.ok && r.value.rowCount).toBe(6);
    expect(v.imports.inspect('just one column\nno commas').ok).toBe(false);
  });

  it('previews new rows, an exact auto-link, a likely duplicate and errors', async () => {
    const v = await setup();
    const food = await v.category('Food & Dining');
    const shopping = await v.category('Shopping');
    const swiggy = await v.transactions.create({ type: 'expense', amount: 45000, accountId: v.sbi.id, categoryId: food, description: 'Swiggy', reference: 'UTR11112222', ...when('2026-11-03T08:00:00Z') });
    const amazon = await v.transactions.create({ type: 'expense', amount: 99900, accountId: v.sbi.id, categoryId: shopping, description: 'Amazon order', ...when('2026-11-06T08:00:00Z') });
    if (!swiggy.ok || !amazon.ok) throw new Error();

    const p = await v.imports.preview(v.base);
    if (!p.ok) throw new Error(p.error.message);
    expect(p.value.counts).toEqual({ total: 6, error: 1, already_imported: 0, auto_link: 1, duplicate: 1, new: 3 });
    expect(p.value.rows.find((r) => r.kind === 'auto_link')!.match!.transactionId).toBe(swiggy.value.id);
    expect(p.value.rows.find((r) => r.kind === 'duplicate')!.match!.transactionId).toBe(amazon.value.id);
    expect(p.value.period).toEqual({ start: '2026-11-03', end: '2026-11-06' });
    // Preview writes nothing.
    expect((await v.catalog.importHistory()).length).toBe(0);
  });

  it('commits atomically, then a re-import of the same file changes nothing', async () => {
    const v = await setup();
    const c = await v.imports.commit({ ...v.base, statement: { closingBalance: 7351100 } });
    if (!c.ok) throw new Error(c.error.message);
    expect(c.value).toMatchObject({ createdCount: 5, linkedCount: 0, reviewCount: 0, errorCount: 1, status: 'committed' });

    const sbi = (await v.accounts.get(v.sbi.id));
    if (!sbi.ok) throw new Error();
    // 25,000 − 450 − 20 − 20 + 50,000 − 999 = 73,511.00 → the statement closing balance matches.
    expect(sbi.value.calculated).toBe(7351100);
    expect(sbi.value.reconciliation).toMatchObject({ status: 'matched', statementDate: '2026-11-06' });

    const again = await v.imports.preview(v.base);
    if (!again.ok) throw new Error();
    expect(again.value.counts.already_imported).toBe(5);
    expect(again.value.alreadyImportedAt).not.toBeNull();
    const second = await v.imports.commit(v.base);
    expect(second.ok && second.value.createdCount).toBe(0);
    const after = await v.accounts.get(v.sbi.id);
    expect(after.ok && after.value.calculated).toBe(7351100);

    // The mapping is remembered for the next import to this account.
    expect(await v.imports.savedMapping(v.sbi.id)).toEqual({ mapping, dateFormat: 'DD/MM/YYYY' });
    const health = (await v.catalog.collectionHealth()).find((h) => h.source === 'csv_import')!;
    expect(health.eventsTotal).toBe(2);
    expect(health.lastSuccessAt).not.toBeNull();
  });

  it('honours per-row choices: skip, send to review', async () => {
    const v = await setup();
    const c = await v.imports.commit({ ...v.base, actions: { '2': 'skip', '5': 'review' } });
    if (!c.ok) throw new Error(c.error.message);
    expect(c.value).toMatchObject({ createdCount: 3, reviewCount: 1 });
    const unmatched = await v.review.unmatched();
    expect(unmatched.map((e) => e.merchant)).toEqual(['SALARY NOV']);
    expect((await v.catalog.reviewCounts()).unmatchedEvidence).toBe(1);
    // A skipped row is offered again by the next import of the file.
    const again = await v.imports.preview(v.base);
    expect(again.ok && again.value.counts).toMatchObject({ new: 1, already_imported: 4 });
    expect(again.ok && again.value.rows.find((r) => r.kind === 'new')?.rowNumber).toBe(2);
  });

  it('records an open difference when the closing balance disagrees', async () => {
    const v = await setup();
    await v.imports.commit({ ...v.base, statement: { periodEnd: '2026-11-06', closingBalance: 7360000 } });
    const counts = await v.catalog.reviewCounts();
    expect(counts.reconciliationDifferences).toBe(1);
    const diffs = await v.reconciliation.openDifferences();
    expect(diffs[0]).toMatchObject({ difference: 8900, accountName: 'SBI Savings' });
  });

  it('rejects mappings that point outside the file', async () => {
    const v = await setup();
    const r = await v.imports.preview({ ...v.base, mapping: { ...mapping, balance: 9 } });
    expect(!r.ok && r.error.code).toBe('validation');
  });
});

describe('Review Centre (W2)', () => {
  async function withDuplicate() {
    const v = await setup();
    const shopping = await v.category('Shopping');
    const amazon = await v.transactions.create({ type: 'expense', amount: 99900, accountId: v.sbi.id, categoryId: shopping, description: 'Amazon order', ...when('2026-11-06T08:00:00Z') });
    if (!amazon.ok) throw new Error();
    await v.imports.commit(v.base);
    const [dup] = await v.review.duplicates();
    return { ...v, amazon: amazon.value, dup: dup!, shopping };
  }

  it('links a duplicate to the existing transaction without creating a new one', async () => {
    const v = await withDuplicate();
    expect(v.dup.candidates[0]!.transactionId).toBe(v.amazon.id);
    const r = await v.review.linkEvidence({ evidenceId: v.dup.id, transactionId: v.amazon.id });
    expect(r.ok).toBe(true);
    expect(await v.review.duplicates()).toEqual([]);
    expect((await v.review.forTransaction(v.amazon.id))[0]).toMatchObject({ state: 'linked', linkMethod: 'user_confirmed' });
    const bal = await v.accounts.get(v.sbi.id);
    expect(bal.ok && bal.value.calculated).toBe(2500000 - 45000 - 2000 - 2000 + 5000000 - 99900);

    // Undo from Transaction details: the row returns to review, the transaction stays.
    expect((await v.review.unlink(v.dup.id)).ok).toBe(true);
    expect((await v.review.unmatched()).map((e) => e.id)).toContain(v.dup.id);
    expect((await v.transactions.details(v.amazon.id)).ok).toBe(true);
  });

  it('"not the same" moves the row to Unmatched, where it can be created with a category', async () => {
    const v = await withDuplicate();
    await v.review.rejectCandidate(v.dup.candidates[0]!.candidateId!);
    expect((await v.review.unmatched()).map((e) => e.id)).toContain(v.dup.id);
    const tx = await v.review.createFromEvidence({ evidenceId: v.dup.id, categoryId: v.shopping });
    if (!tx.ok) throw new Error(tx.error.message);
    expect(tx.value).toMatchObject({ type: 'expense', amount: 99900, localDate: '2026-11-06', source: 'csv_import' });
    expect((await v.review.createFromEvidence({ evidenceId: v.dup.id, categoryId: v.shopping })).ok).toBe(false);
  });

  it('refuses links that cannot be the same transaction', async () => {
    const v = await withDuplicate();
    const food = await v.category('Food & Dining');
    const other = await v.transactions.create({ type: 'expense', amount: 100, accountId: v.sbi.id, categoryId: food, description: 'x', ...when('2026-11-06T08:00:00Z') });
    if (!other.ok) throw new Error();
    const r = await v.review.linkEvidence({ evidenceId: v.dup.id, transactionId: other.value.id });
    expect(!r.ok && r.error.message).toMatch(/amounts differ/);
    expect((await v.review.ignoreEvidence(v.dup.id)).ok).toBe(true);
    expect(await v.review.duplicates()).toEqual([]);
  });
});

describe('Reconciliation (W3)', () => {
  it('matches, then resolves a difference with an adjustment or accepts it with a note', async () => {
    const v = await setup();
    const matched = await v.reconciliation.reconcile({ accountId: v.sbi.id, statementDate: '2026-11-10', statementBalance: 2500000 });
    expect(matched.ok && matched.value.status).toBe('matched');

    const diff = await v.reconciliation.reconcile({ accountId: v.sbi.id, statementDate: '2026-11-10', statementBalance: 2490000 });
    if (!diff.ok) throw new Error();
    expect(diff.value).toMatchObject({ status: 'difference_open', difference: -10000 });
    const adj = await v.reconciliation.resolveWithAdjustment(diff.value.id, 'Missed ATM fee');
    if (!adj.ok) throw new Error(adj.error.message);
    expect(adj.value).toMatchObject({ type: 'adjustment', adjustmentReason: 'reconciliation', amount: 10000, localDate: '2026-11-10' });
    const bal = await v.accounts.get(v.sbi.id);
    expect(bal.ok && bal.value.calculated).toBe(2490000);
    expect((await v.reconciliation.resolveWithAdjustment(diff.value.id)).ok).toBe(false);
    // Adjustments are not spending.
    const dash = await v.summaries.dashboard();
    expect(dash.ok && dash.value.metrics.expenses).toBe(0);

    const second = await v.reconciliation.reconcile({ accountId: v.sbi.id, statementDate: '2026-11-12', statementBalance: 2491000 });
    if (!second.ok) throw new Error();
    expect((await v.reconciliation.acceptDifference(second.value.id, '  ')).ok).toBe(false);
    expect((await v.reconciliation.acceptDifference(second.value.id, 'Interest credited later')).ok).toBe(true);
    expect((await v.catalog.reviewCounts()).reconciliationDifferences).toBe(0);
  });

  it('uses card outstanding as printed and validates the date', async () => {
    const v = await setup();
    const card = await v.accounts.create({ name: 'Card', kind: 'credit_card', openingBalance: 500000, openingBalanceDate: '2026-11-01' });
    if (!card.ok) throw new Error();
    const r = await v.reconciliation.reconcile({ accountId: card.value.id, statementDate: '2026-11-10', statementBalance: 500000 });
    expect(r.ok && r.value.status).toBe('matched');
    expect((await v.reconciliation.reconcile({ accountId: card.value.id, statementDate: '2026-10-01', statementBalance: 1 })).ok).toBe(false);
    expect((await v.reconciliation.reconcile({ accountId: card.value.id, statementDate: '2027-01-01', statementBalance: 1 })).ok).toBe(false);
  });
});
