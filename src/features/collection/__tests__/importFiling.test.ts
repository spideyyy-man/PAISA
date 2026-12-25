import { makeVault } from '../../../../test/vaultHarness';

it('import: files each row by the last choice, then a known name, and leaves remembered transfers to be sorted', async () => {
  const v = await makeVault();
  const a = await v.accounts.create({ name: 'Bank', kind: 'savings', openingBalance: 1000000, openingBalanceDate: '2026-11-01' });
  if (!a.ok) throw new Error('setup');
  const [rent, food, salary, none, noneIn] = await Promise.all(['Travel', 'Food & Dining', 'Salary', 'Uncategorised', 'Uncategorised income'].map(v.category));
  await v.catalog.recordMerchantMemory('RAVI KUMAR', { targetType: 'expense', categoryId: rent!, counterpartyAccountId: null });
  await v.catalog.recordMerchantMemory('ASHA SAVINGS', { targetType: 'transfer', categoryId: null, counterpartyAccountId: a.value.id });
  await v.catalog.recordMerchantMemory('BOOK STORE', { targetType: 'refund', categoryId: null, counterpartyAccountId: null });

  const rows = [
    '03/11/2026,RAVI KUMAR,10.00,', '04/11/2026,UPI-SWIGGY,20.00,', '05/11/2026,TEA,30.00,', '06/11/2026,ASHA SAVINGS,40.00,',
    '07/11/2026,BOOK STORE,50.00,', '08/11/2026,SALARY NOV,,60.00', '09/11/2026,RAVI KUMAR,,70.00', '10/11/2026,MEENA,,80.00',
  ];
  const done = await v.imports.commit({
    accountId: a.value.id, fileName: 'n.csv', fileText: ['Date,Narration,Debit,Credit', ...rows].join('\n'), dateFormat: 'DD/MM/YYYY',
    mapping: { hasHeader: true, date: 0, description: 1, amount: { kind: 'split', debit: 2, credit: 3 }, reference: null, balance: null },
  });
  if (!done.ok) throw new Error(done.error.message);
  expect(done.value).toMatchObject({ createdCount: 8, uncategorisedCount: 3 });

  const saved = await v.ctx.repos.transactions.search({ accountIds: [a.value.id] }, null, 50);
  const byAmount = (amount: number) => saved.find((t) => t.amount === amount);
  expect(byAmount(1000)).toMatchObject({ type: 'expense', categoryId: rent, needsReview: false });
  expect(byAmount(2000)).toMatchObject({ type: 'expense', categoryId: food, needsReview: false });
  expect(byAmount(3000)).toMatchObject({ type: 'expense', categoryId: none });
  expect(byAmount(4000)).toMatchObject({ type: 'unclassified_outgoing', categoryId: null, needsReview: true });
  // A remembered refund says nothing about the next purchase.
  expect(byAmount(5000)).toMatchObject({ type: 'expense', categoryId: none });
  expect(byAmount(6000)).toMatchObject({ type: 'income', categoryId: salary });
  // Money back from someone the user pays is likely a refund, so it is asked about.
  expect(byAmount(7000)).toMatchObject({ type: 'unclassified_incoming', categoryId: null, needsReview: true });
  expect(byAmount(8000)).toMatchObject({ type: 'income', categoryId: noneIn });
});
