import { makeVault, when } from '../../../test/vaultHarness';

async function setup() {
  const v = await makeVault();
  v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
  const make = async (name: string, last4: string | null = null) => {
    const r = await v.accounts.create({ name, last4, kind: 'savings', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    if (!r.ok) throw new Error('setup');
    return r.value.id;
  };
  const a = await make('SBI', '1111');
  const b = await make('HDFC', '2222');
  const balanceOf = async (id: string) => {
    const r = await v.accounts.get(id);
    if (!r.ok) throw new Error('balance');
    return r.value.calculated;
  };
  return { v, a, b, make, balanceOf, food: await v.category('Food & Dining') };
}
const day = (d: string) => when(`2026-11-${d}T08:00:00Z`);

describe('bug fix regressions', () => {
  test('a second opening-balance correction diffs against the corrected opening', async () => {
    const { v, a, balanceOf } = await setup();
    await v.accounts.correctOpeningBalance({ accountId: a, correctedOpeningBalance: 120000 });
    const second = await v.accounts.correctOpeningBalance({ accountId: a, correctedOpeningBalance: 130000 });
    expect(second.ok && second.value.amount).toBe(10000);
    expect(await balanceOf(a)).toBe(130000);
  });

  test('recording a stale reconciliation difference is refused', async () => {
    const { v, a, food, balanceOf } = await setup();
    const rec = await v.reconciliation.reconcile({ accountId: a, statementDate: '2026-11-10', statementBalance: 90000 });
    if (!rec.ok) throw new Error('reconcile');
    await v.transactions.create({ type: 'expense', amount: 10000, accountId: a, categoryId: food, description: 'late entry', ...day('05') });
    const adj = await v.reconciliation.resolveWithAdjustment(rec.value.id);
    expect(adj.ok || adj.error.code).toBe('invariant');
    expect(await balanceOf(a)).toBe(90000);
  });

  test('an entry on an archived account and category stays editable', async () => {
    const { v, a } = await setup();
    const cat = await v.catalog.createCategory({ name: 'Old', kind: 'expense', icon: 'gift' });
    if (!cat.ok) throw new Error('category');
    const tx = await v.transactions.create({ type: 'expense', amount: 100, accountId: a, categoryId: cat.value.id, description: 'x', ...day('05') });
    if (!tx.ok) throw new Error('tx');
    await v.accounts.setArchived(a, true);
    await v.catalog.setCategoryArchived(cat.value.id, true);
    const edited = await v.transactions.update({ id: tx.value.id, amount: 200, accountId: a, categoryId: cat.value.id, description: 'y', ...day('05') });
    expect(edited.ok).toBe(true);
  });

  test('editing a transfer moves its fee to the new source and date', async () => {
    const { v, a, b, make, balanceOf } = await setup();
    const c = await make('Axis');
    const tx = await v.transactions.createTransfer({ type: 'transfer', amount: 5000, fee: 500, fromAccountId: a, toAccountId: b, ...day('05') });
    if (!tx.ok) throw new Error('tx');
    const edited = await v.transactions.update({ id: tx.value.id, amount: 5000, fromAccountId: c, toAccountId: b, ...day('07') });
    expect(edited.ok).toBe(true);
    expect(await balanceOf(a)).toBe(100000);
    expect(await balanceOf(c)).toBe(94500);
    const details = await v.transactions.details(tx.value.id);
    expect(details.ok && details.value.fees[0]!.localDate).toBe('2026-11-07');
  });

  test('unarchiving over a reused account or category name returns a conflict', async () => {
    const { v, a, make } = await setup();
    await v.accounts.setArchived(a, true);
    await make('SBI');
    const acc = await v.accounts.setArchived(a, false);
    expect(acc.ok || acc.error.code).toBe('conflict');

    const old = await v.catalog.createCategory({ name: 'Pets', kind: 'expense', icon: 'gift' });
    if (!old.ok) throw new Error('category');
    await v.catalog.setCategoryArchived(old.value.id, true);
    await v.catalog.createCategory({ name: 'Pets', kind: 'expense', icon: 'gift' });
    const cat = await v.catalog.setCategoryArchived(old.value.id, false);
    expect(cat.ok || cat.error.code).toBe('conflict');
  });

  test('saving an existing payment source persists name and kind', async () => {
    const { v, a } = await setup();
    const made = await v.catalog.savePaymentSource({ name: 'GPay', kind: 'upi_app', accountIds: [a] });
    if (!made.ok) throw new Error('source');
    await v.catalog.savePaymentSource({ id: made.value.id, name: 'Wallet', kind: 'wallet_app', accountIds: [a] });
    expect(await v.catalog.listPaymentSources()).toMatchObject([{ name: 'Wallet', kind: 'wallet_app' }]);
  });

  test('classifying a debit as a transfer folds in the credit already captured on the other account', async () => {
    const { v, a, b, balanceOf } = await setup();
    const at = Date.parse('2026-11-19T10:00:00+05:30');
    const out = await v.ingestion.ingestObservation({ source: 'sms', sender: 'AX-SBIINB', rawText: 'Rs.250.00 debited from A/c XX1111. UPI Ref 611100000001', occurredAt: at });
    const inc = await v.ingestion.ingestObservation({ source: 'sms', sender: 'AX-HDFCBK', rawText: 'Rs.250.00 credited to A/c XX2222. UPI Ref 611100000001', occurredAt: at });
    if (!out.ok || out.value.kind !== 'created_unclassified' || !inc.ok || inc.value.kind !== 'created_unclassified') throw new Error('ingest');
    const res = await v.ingestion.classifyTransaction({ transactionId: out.value.transactionId, targetType: 'transfer', counterpartyAccountId: b });
    expect(res.ok).toBe(true);
    expect(await balanceOf(a)).toBe(75000);
    expect(await balanceOf(b)).toBe(125000);
    expect((await v.ctx.repos.imports.findEvidence(inc.value.evidenceId))!.transactionId).toBe(out.value.transactionId);
  });

  test('a transfer does not swallow an unrelated credit with a different reference', async () => {
    const { v, a, b, balanceOf } = await setup();
    const at = Date.parse('2026-11-19T10:00:00+05:30');
    const out = await v.ingestion.ingestObservation({ source: 'sms', sender: 'AX-SBIINB', rawText: 'Rs.250.00 debited from A/c XX1111. UPI Ref 611100000001', occurredAt: at });
    await v.ingestion.ingestObservation({ source: 'sms', sender: 'AX-HDFCBK', rawText: 'Rs.250.00 credited to A/c XX2222. UPI Ref 622200000002', occurredAt: at });
    if (!out.ok || out.value.kind !== 'created_unclassified') throw new Error('ingest');
    await v.ingestion.classifyTransaction({ transactionId: out.value.transactionId, targetType: 'transfer', counterpartyAccountId: b });
    expect(await balanceOf(a)).toBe(75000);
    expect(await balanceOf(b)).toBe(150000);
  });
});
