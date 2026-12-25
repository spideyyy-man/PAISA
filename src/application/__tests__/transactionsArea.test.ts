import { makeVault, when } from '../../../test/vaultHarness';

const november = { start: '2026-11-01', end: '2026-11-30' } as never;

async function setup() {
  const v = await makeVault();
  const a = await v.accounts.create({ name: 'SBI', kind: 'savings', openingBalance: 1000000, openingBalanceDate: '2026-11-01' });
  if (!a.ok) throw new Error('account');
  const food = await v.category('Food & Dining');
  const spend = async (amount: number, description: string, extra: object = {}) => {
    const t = await v.transactions.create({ type: 'expense', amount, accountId: a.value.id, categoryId: food, description, ...when('2026-11-10T08:00:00Z'), ...extra });
    if (!t.ok) throw new Error(t.error.message);
    return t.value;
  };
  const find = async (q: object) => (await v.transactions.search(q, null, 50)).items.map((t) => t.description);
  return { v, account: a.value.id, food, spend, find };
}

test('totals follow the filters, count linked refunds and leave pending out', async () => {
  const { v, account, food, spend } = await setup();
  const lunch = await spend(45000, 'Lunch');
  await spend(9900, 'Held', { status: 'pending' });
  await spend(20000, 'Tickets', { categoryId: await v.category('Travel') });
  expect((await v.transactions.recordRefund({ refundOfId: lunch.id, amount: 5000, accountId: account, ...when('2026-11-11T08:00:00Z') })).ok).toBe(true);

  expect(await v.transactions.totals({ range: november })).toEqual(await v.summaries.periodSummary(november));
  expect(await v.transactions.totals({ range: november, categoryIds: [food] })).toMatchObject({ expenses: 40000, refunds: 5000 });
});

test('a payee finds its exact spellings and its refunds, and adds up to its amount in Analytics', async () => {
  const { v, account, spend, find } = await setup();
  const cafe = await spend(45000, 'Café  Uno');
  await spend(10000, 'café uno');
  await spend(9900, 'Café Uno Express');
  await v.transactions.recordRefund({ refundOfId: cafe.id, amount: 5000, accountId: account, description: 'Money back', ...when('2026-11-11T08:00:00Z') });
  const a = await v.summaries.analytics(november);
  const payee = a.ok ? a.value.payees[0]! : null;
  expect(payee).toMatchObject({ amount: 50000, count: 2 });
  expect((await find({ payees: payee!.descriptions })).sort()).toEqual(['Café  Uno', 'Money back', 'café uno'].sort());
  expect((await v.transactions.totals({ range: november, payees: payee!.descriptions })).expenses).toBe(50000);
});

test('an amount finds posted payments, and a category name finds its refunds', async () => {
  const { v, account, spend, find } = await setup();
  const big = await spend(125000, 'Fridge');
  await spend(45000, 'Lunch');
  await v.transactions.recordRefund({ refundOfId: big.id, amount: 100, accountId: account, description: 'Money back', ...when('2026-11-11T08:00:00Z') });
  expect(await find({ text: '450' })).toEqual(['Lunch']);
  expect(await find({ text: '450.00' })).toEqual(['Lunch']);
  expect(await find({ text: '1,250' })).toEqual(['Fridge']);
  expect(await find({ text: 'dining' })).toContain('Money back');
});

test('the deleted list holds what the user deleted, not cascaded fees or merged twins', async () => {
  const { v, account, spend, find } = await setup();
  const cash = await v.accounts.create({ name: 'Cash', kind: 'cash', openingBalance: 0, openingBalanceDate: '2026-11-01' });
  if (!cash.ok) throw new Error('cash');
  const lunch = await spend(45000, 'Lunch');
  const twin = await spend(7000, 'Twin');
  const moved = await v.transactions.createTransfer({ type: 'transfer', amount: 10000, fee: 100, fromAccountId: account, toAccountId: cash.value.id, description: 'Moved', ...when('2026-11-09T08:00:00Z') });
  if (!moved.ok) throw new Error('transfer');
  await v.transactions.remove(lunch.id);
  await v.transactions.remove(moved.value.id);
  await v.ctx.repos.transactions.softDelete(twin.id, 'merged_into_transfer', v.clock.now());

  expect(await find({})).toEqual([]);
  expect(await find({ deleted: true })).toEqual(['Lunch', 'Moved']);

  const again = await v.transactions.restore(twin.id);
  expect(!again.ok && again.error.message).toMatch(/already counted/);
  expect((await v.transactions.restore(lunch.id)).ok).toBe(true);
  expect(await find({})).toEqual(['Lunch']);
  expect(await find({ deleted: true })).toEqual(['Moved']);
});

const importLunch = async (v: Awaited<ReturnType<typeof setup>>['v'], accountId: string) => {
  const done = await v.imports.commit({
    accountId, fileName: 'nov.csv', fileText: 'Date,Narration,Debit,Credit\n10/11/2026,Lunch,450.00,', dateFormat: 'DD/MM/YYYY',
    mapping: { hasHeader: true, date: 0, description: 1, amount: { kind: 'split', debit: 2, credit: 3 }, reference: null, balance: null },
  });
  if (!done.ok) throw new Error(done.error.message);
};

test.each(['needs_review', 'ignored'] as const)('restoring an imported payment takes its row back (%s)', async (left) => {
  const { v, account } = await setup();
  await importLunch(v, account);
  const id = (await v.transactions.search({}, null, 10)).items[0]!.id;
  await v.transactions.remove(id, 'Deleted by user', left);
  expect(await v.review.unmatched()).toHaveLength(left === 'ignored' ? 0 : 1);
  expect((await v.transactions.restore(id)).ok).toBe(true);
  expect(await v.review.unmatched()).toEqual([]);
  expect(await v.review.forTransaction(id)).toMatchObject([{ state: 'created_transaction', linkMethod: 'user_created' }]);
});

test('a restore leaves alone a row the user has since recorded or unlinked', async () => {
  const { v, account, food, spend } = await setup();
  await importLunch(v, account);
  const id = (await v.transactions.search({}, null, 10)).items[0]!.id;
  await v.transactions.remove(id);
  const [row] = await v.review.unmatched();
  const again = await v.review.createFromEvidence({ evidenceId: row!.id, categoryId: food });
  if (!again.ok) throw new Error(again.error.message);
  const both = await v.transactions.restore(id);
  expect(!both.ok && both.error.message).toMatch(/already counts this money/);
  expect(await v.review.forTransaction(id)).toEqual([]);
  expect(await v.review.forTransaction(again.value.id)).toHaveLength(1);

  await v.transactions.remove(again.value.id);
  const other = await spend(45000, 'Lunch, typed');
  expect((await v.review.linkEvidence({ evidenceId: row!.id, transactionId: other.id })).ok).toBe(true);
  expect((await v.review.unlink(row!.id)).ok).toBe(true);
  await v.transactions.restore(again.value.id);
  expect(await v.review.forTransaction(again.value.id)).toEqual([]);
});

test('the history keeps what the amount was', async () => {
  const { v, account, food, spend } = await setup();
  const lunch = await spend(45000, 'Lunch');
  expect((await v.transactions.update({ id: lunch.id, amount: 50000, description: 'Lunch', accountId: account, categoryId: food, ...when('2026-11-10T08:00:00Z') })).ok).toBe(true);
  const d = await v.transactions.details(lunch.id);
  expect(d.ok && d.value.history.find((h) => h.action === 'update')).toMatchObject({ before: { amount: 45000 }, after: { amount: 50000 } });
});

test('an adjustment that settles a statement cannot be reversed', async () => {
  const { v, account } = await setup();
  const check = await v.reconciliation.reconcile({ accountId: account, statementDate: '2026-11-10', statementBalance: 1005000 });
  if (!check.ok) throw new Error(check.error.message);
  const fix = await v.reconciliation.resolveWithAdjustment(check.value.id, 'Bank interest');
  if (!fix.ok) throw new Error(fix.error.message);
  const reversed = await v.transactions.changeStatus({ id: fix.value.id, status: 'reversed' });
  expect(!reversed.ok && reversed.error.message).toMatch(/cannot be reversed/);
});

test('a payment merged into a transfer can come back once that transfer is deleted, but never both', async () => {
  const v = await makeVault();
  const make = async (name: string, last4: string) => {
    const r = await v.accounts.create({ name, kind: 'savings', last4, openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    if (!r.ok) throw new Error(r.error.message);
    return r.value.id;
  };
  const a = await make('SBI', '1111');
  const b = await make('HDFC', '2222');
  const sms = async (sender: string, rawText: string) => {
    const r = await v.ingestion.ingestObservation({ source: 'sms', sender, rawText, occurredAt: Date.parse('2026-11-10T10:00:00+05:30') });
    if (!r.ok || r.value.kind !== 'created_unclassified') throw new Error('ingest');
    return r.value.transactionId;
  };
  const out = await sms('AX-SBIINB', 'Rs.500.00 debited from A/c XX1111. UPI Ref 611100000001');
  const twin = await sms('AX-HDFCBK', 'Rs.500.00 credited to A/c XX2222. UPI Ref 611100000001');
  const balances = async () => {
    const all = await v.ctx.repos.accounts.balances();
    return [a, b].map((id) => all.find((x) => x.accountId === id)!.calculated);
  };
  const deleted = async () => (await v.transactions.search({ deleted: true }, null, 10)).items.map((t) => t.id);
  const restorable = async (id: string) => {
    const r = await v.transactions.details(id);
    return r.ok && r.value.restorable;
  };
  expect((await v.ingestion.classifyTransaction({ transactionId: out, targetType: 'transfer', counterpartyAccountId: b })).ok).toBe(true);
  expect(await balances()).toEqual([50000, 150000]);
  expect(await restorable(twin)).toBe(false);
  expect((await v.transactions.restore(twin)).ok).toBe(false);

  await v.transactions.remove(out, 'Deleted by user', 'ignored');
  expect((await deleted()).sort()).toEqual([out, twin].sort());
  expect(await restorable(twin)).toBe(true);

  expect((await v.transactions.restore(twin)).ok).toBe(true);
  expect(await balances()).toEqual([100000, 150000]);
  expect(await v.review.forTransaction(twin)).toMatchObject([{ state: 'created_transaction' }]);
  const both = await v.transactions.restore(out);
  expect(!both.ok && both.error.message).toMatch(/already counts this money/);

  // The other way round: the transfer comes back, and the twin deleted on its own stays out.
  await v.transactions.remove(twin, 'Deleted by user', 'ignored');
  expect((await v.transactions.restore(out)).ok).toBe(true);
  expect((await v.transactions.restore(twin)).ok).toBe(false);
  expect(await balances()).toEqual([50000, 150000]);
  expect(await v.review.forTransaction(out)).toHaveLength(1);
});
