import { paisaAndroid } from '../../../modules/paisa-android';
import { makeVault } from '../../../test/vaultHarness';

const NOV_20 = Date.parse('2026-11-20T06:30:00Z');
const mapping = { hasHeader: true, date: 0, description: 1, amount: { kind: 'split' as const, debit: 2, credit: 3 }, reference: null, balance: null };

async function setup() {
  const v = await makeVault();
  v.clock.set(NOV_20);
  const a = await v.accounts.create({ name: 'Bank', kind: 'savings', openingBalance: 1000000, openingBalanceDate: '2026-11-01' });
  if (!a.ok) throw new Error('setup');
  const commit = (rows: string[], more: object = {}) =>
    v.imports.commit({ accountId: a.value.id, fileName: 'nov.csv', fileText: ['Date,Narration,Debit,Credit', ...rows].join('\n'), dateFormat: 'DD/MM/YYYY', mapping, ...more });
  return { ...v, accountId: a.value.id, commit };
}

afterEach(() => jest.restoreAllMocks());

describe('statement import', () => {
  it('moves the balance for a card bill and cash, but does not count them as spending', async () => {
    const v = await setup();
    const c = await v.commit(['03/11/2026,CREDIT CARD PAYMENT,5000.00,', '04/11/2026,ATM WDL,2000.00,', '05/11/2026,BOOK STORE,300.00,', '06/11/2026,REFUND SHOE SHOP,,100.00']);
    expect(c.ok && c.value.createdCount).toBe(4);
    expect(c.ok && (await v.review.unsortedFrom(c.value))).toBe(3);
    const { items } = await v.transactions.search({}, null, 10);
    const by = (d: string) => items.find((t) => t.description === d);
    expect(by('CREDIT CARD PAYMENT')).toMatchObject({ type: 'unclassified_outgoing', needsReview: true });
    expect(by('ATM WDL')).toMatchObject({ type: 'unclassified_outgoing' });
    expect(by('REFUND SHOE SHOP')).toMatchObject({ type: 'unclassified_incoming' });
    expect(by('BOOK STORE')).toMatchObject({ type: 'expense', needsReview: false });
    const a = await v.accounts.get(v.accountId);
    expect(a.ok && a.value.calculated).toBe(1000000 - 720000);
  });

  it('knows a payee again under another reference, also when a message taught the name', async () => {
    const v = await setup();
    const rent = await v.category('Rent');
    const upi = (ref: string) => `UPI-RAMESH KIRANA-Q12345@YBL-YESB0YBLUPI-${ref}-UPI`;
    await v.commit([`03/11/2026,${upi('612345678901')},300.00,`]);
    const first = (await v.transactions.search({}, null, 1)).items[0]!;
    await v.ingestion.classifyTransaction({ transactionId: first.id, targetType: 'expense', categoryId: rent });
    await v.commit([`04/11/2026,${upi('612345678999')},400.00,`, '05/11/2026,UPI/612345678000/lunch/shop@airtel/YES BANK,50.00,'], { fileName: 'b.csv' });
    const { items } = await v.transactions.search({}, null, 10);
    expect(await v.ctx.repos.transactions.findById(items.find((t) => t.amount === 40000)!.id)).toMatchObject({ type: 'expense', categoryId: rent });
    expect(await v.catalog.merchantMemoryFor('Ramesh Kirana')).toMatchObject({ categoryId: rent });
  });

  it('an imported payment can be made a transfer to another account', async () => {
    const v = await setup();
    const other = await v.accounts.create({ name: 'Savings', kind: 'savings', openingBalance: 0, openingBalanceDate: '2026-11-01' });
    if (!other.ok) throw new Error('setup');
    await v.commit(['05/11/2026,NEFT ASHA,300.00,']);
    const november = { start: '2026-11-01', end: '2026-11-30' } as never;
    expect((await v.summaries.periodSummary(november)).expenses).toBe(30000);
    const tx = (await v.transactions.search({}, null, 1)).items[0]!;
    expect((await v.ingestion.classifyTransaction({ transactionId: tx.id, targetType: 'transfer', counterpartyAccountId: other.value.id })).ok).toBe(true);
    expect((await v.summaries.periodSummary(november)).expenses).toBe(0);
    const balances = await Promise.all([v.accountId, other.value.id].map((id) => v.accounts.get(id)));
    expect(balances.map((a) => a.ok && a.value.calculated)).toEqual([970000, 30000]);
  });

  it('does not count a card bill as income when it is created from review', async () => {
    const v = await setup();
    const card = await v.accounts.create({ name: 'Card', kind: 'credit_card', openingBalance: 500000, openingBalanceDate: '2026-11-01' });
    if (!card.ok) throw new Error('setup');
    const before = await v.accounts.get(card.value.id);
    await v.commit(['03/11/2026,PAYMENT RECEIVED,,5000.00'], { accountId: card.value.id });
    const [row] = await v.review.unmatched();
    expect(row).toMatchObject({ merchant: 'PAYMENT RECEIVED', ownMoney: true });
    const tx = await v.review.createFromEvidence({ evidenceId: row!.id });
    expect(tx).toMatchObject({ ok: true, value: { type: 'unclassified_incoming', categoryId: null, needsReview: true } });
    expect((await v.transactions.search({ types: ['income'] }, null, 10)).items).toEqual([]);
    const after = await v.accounts.get(card.value.id);
    expect(before.ok && after.ok && after.value.calculated - before.value.calculated).toBe(500000);
  });

  it('still needs a category to create an ordinary row from review', async () => {
    const v = await setup();
    await v.commit(['03/11/2026,TEA,10.00,'], { actions: { '2': 'review' } });
    const [row] = await v.review.unmatched();
    expect(row!.ownMoney).toBe(false);
    expect(await v.review.createFromEvidence({ evidenceId: row!.id })).toMatchObject({ ok: false, error: { rule: 'category.kind' } });
  });

  it('marks a transaction that already has a statement row, so the same payment is not offered for linking', async () => {
    const v = await setup();
    await v.commit(['03/11/2026,TEA HOUSE,10.00,']);
    await v.commit(['03/11/2026,TEA HOUSE MUMBAI,10.00,'], { fileName: 'again.csv', actions: { '2': 'review' } });
    const [row] = await v.review.duplicates();
    expect(row!.candidates[0]).toMatchObject({ taken: true });
    expect((await v.review.linkSuggestions(row!.id))[0]).toMatchObject({ taken: true });
  });

  it('reads a file with lines above the table, and says which row failed in plain text', async () => {
    const v = await setup();
    const fileText = 'Account Name,ASHA\nDate,Narration,Debit,Credit\n03/11/2026,TEA,10.00,\nTotal,,10.00,';
    const seen = v.imports.inspect(fileText);
    expect(seen.ok && seen.value).toMatchObject({ columns: ['Date', 'Narration', 'Debit', 'Credit'], rowCount: 2, dates: { format: 'DD/MM/YYYY' }, guess: { kind: 'split', debit: 2, credit: 3 } });
    const p = await v.imports.preview({ accountId: v.accountId, fileName: 'a.csv', fileText, dateFormat: 'DD/MM/YYYY', mapping });
    if (!p.ok) throw new Error(p.error.message);
    expect(p.value.rows.map((r) => [r.rowNumber, r.kind, r.description])).toEqual([[3, 'new', 'TEA'], [4, 'error', 'Total · 10.00']]);
  });

  it('remembers the headings a mapping was made for', async () => {
    const v = await setup();
    const columns = ['Date', 'Narration', 'Debit', 'Credit'];
    await v.commit(['03/11/2026,TEA,10.00,'], { mapping: { ...mapping, columns } });
    expect((await v.imports.savedMapping(v.accountId))?.mapping.columns).toEqual(columns);
  });
});

it('keeps the name of a built-in category, so imports still find it', async () => {
  const v = await setup();
  const id = await v.category('Uncategorised');
  expect(await v.catalog.updateCategory({ id, name: 'Misc', icon: 'gift' })).toMatchObject({ ok: false, error: { rule: 'category.system' } });
  expect((await v.catalog.updateCategory({ id, name: 'Uncategorised', icon: 'gift' })).ok).toBe(true);
});

it('refuses to unlink the entry a transaction was made from', async () => {
  const v = await setup();
  await v.commit(['03/11/2026,TEA,10.00,']);
  const tx = (await v.transactions.search({}, null, 1)).items[0]!;
  const [e] = await v.review.forTransaction(tx.id);
  expect(await v.review.unlink(e!.id)).toMatchObject({ ok: false, error: { rule: 'unlink.origin' } });
});

it('tells Android about both capture switches, and only for the profile that owns capture', async () => {
  const v = await setup();
  jest.spyOn(paisaAndroid, 'isNotificationCaptureAvailable').mockResolvedValue(true);
  const owner = jest.spyOn(paisaAndroid, 'getNotificationOwnerUserId').mockResolvedValue(null);
  const set = jest.spyOn(paisaAndroid, 'setCaptureSources').mockResolvedValue();
  expect((await v.catalog.setCollectionEnabled('notification', true)).ok).toBe(true);
  expect(set).toHaveBeenLastCalledWith({ sms: false, notification: true });
  owner.mockResolvedValue('someone-else');
  await v.catalog.setCollectionEnabled('notification', false);
  expect(set).toHaveBeenCalledTimes(1);
  owner.mockResolvedValue(v.ctx.userId);
  await v.catalog.setCollectionEnabled('notification', false);
  expect(set).toHaveBeenLastCalledWith({ sms: false, notification: false });
});
