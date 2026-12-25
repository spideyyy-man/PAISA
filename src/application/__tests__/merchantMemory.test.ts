import { makeVault } from '../../../test/vaultHarness';

/** S33 support: merchant memory records what the user classified, pre-fills the next time, and never resurrects dead targets. */
describe('merchant memory', () => {
  async function vaultWithUnclassified() {
    const v = await makeVault();
    const acc = await v.accounts.create({
      name: 'HDFC Savings',
      institution: 'HDFC Bank',
      kind: 'savings',
      last4: '1234',
      openingBalance: 5000000,
      openingBalanceDate: '2026-11-01',
    });
    if (!acc.ok) throw new Error('setup');
    const out = await v.ingestion.ingestObservation({
      source: 'sms',
      sender: 'AD-HDFCBK',
      rawText: 'Rs. 450.00 debited from A/c XX1234 to Swiggy on 20-11-2026. UPI Ref: 601111222233',
      occurredAt: Date.parse('2026-11-20T10:15:00+05:30'),
    });
    if (!out.ok || out.value.kind !== 'created_unclassified') throw new Error('setup: no unclassified tx');
    const tx = await v.ctx.repos.transactions.findById(out.value.transactionId);
    if (!tx) throw new Error('setup: tx missing');
    return { v, tx };
  }

  test('classifyTransaction records the mapping; the next lookup pre-fills it', async () => {
    const { v, tx } = await vaultWithUnclassified();
    const food = await v.category('Food & Dining');
    expect(tx.description.toLowerCase()).toContain('swiggy');

    const before = await v.catalog.merchantMemoryFor('Swiggy');
    expect(before).toBeNull();

    const res = await v.ingestion.classifyTransaction({ transactionId: tx.id, targetType: 'expense', categoryId: food });
    expect(res.ok).toBe(true);

    // Exact, case-insensitive and padded lookups all hit.
    const memory = await v.catalog.merchantMemoryFor('Swiggy');
    expect(memory).toMatchObject({ targetType: 'expense', categoryId: food, confirms: 1 });
    expect(await v.catalog.merchantMemoryFor('swiggy')).toMatchObject({ categoryId: food });
    expect(await v.catalog.merchantMemoryFor('  SWIGGY ')).toMatchObject({ categoryId: food });
    expect(await v.catalog.merchantMemoryFor('something else')).toBeNull();
    expect(await v.catalog.merchantMemoryFor('')).toBeNull();
  });

  test('confirms grow for the same mapping and reset when the mapping changes', async () => {
    const { v, tx } = await vaultWithUnclassified();
    const food = await v.category('Food & Dining');
    const shopping = await v.category('Shopping');

    await v.ingestion.classifyTransaction({ transactionId: tx.id, targetType: 'expense', categoryId: food });

    // A second Swiggy payment arrives, is classified the same way, then re-classified differently
    // (a direct transaction edit path: classify is only for unclassified, so use recordMerchantMemory
    // to simulate the user re-teaching the mapping).
    const memory = v.catalog;
    await memory.recordMerchantMemory('Swiggy', { targetType: 'expense', categoryId: food, counterpartyAccountId: null });
    expect(await v.catalog.merchantMemoryFor('Swiggy')).toMatchObject({ categoryId: food, confirms: 2 });

    // A changed mapping resets the count — never trust a stale habit.
    await memory.recordMerchantMemory('Swiggy', { targetType: 'expense', categoryId: shopping, counterpartyAccountId: null });
    const entry = await v.catalog.merchantMemoryFor('Swiggy');
    expect(entry).toMatchObject({ categoryId: shopping, confirms: 1 });

    // A transfer mapping without category is valid and survives.
    const sbi = await v.accounts.create({ name: 'SBI', kind: 'savings', openingBalance: 0, openingBalanceDate: '2026-11-01' });
    if (!sbi.ok) throw new Error('setup');
    await memory.recordMerchantMemory('swiggy', { targetType: 'transfer', categoryId: null, counterpartyAccountId: sbi.value.id });
    expect(await v.catalog.merchantMemoryFor('Swiggy')).toMatchObject({ targetType: 'transfer', counterpartyAccountId: sbi.value.id, confirms: 1 });
  });

  test('what was remembered for money out does not switch off the name guess for money in', async () => {
    const { v } = await vaultWithUnclassified();
    const sbi = await v.accounts.create({ name: 'SBI', kind: 'savings', openingBalance: 0, openingBalanceDate: '2026-11-01' });
    if (!sbi.ok) throw new Error('setup');
    await v.catalog.recordMerchantMemory('Acme Salary', { targetType: 'expense', categoryId: await v.category('Shopping'), counterpartyAccountId: null });
    // No account named, and two to choose from: it waits as evidence, which is where Pending guesses.
    const out = await v.ingestion.ingestObservation({ source: 'notification', packageName: 'com.google.android.apps.nbu.paisa.user', title: 'Payment received', rawText: 'Received ₹900.00 from Acme Salary', occurredAt: Date.parse('2026-11-20T10:15:00+05:30') });
    expect(out.ok).toBe(true);
    const item = (await v.pending.list()).find((p) => p.kind === 'evidence');
    expect(item).toMatchObject({ direction: 'credit', targetType: 'income', categoryId: await v.category('Salary') });
  });

  test('a deleted category drops out of suggestions instead of pre-filling a dead target', async () => {
    const { v, tx } = await vaultWithUnclassified();
    const food = await v.category('Food & Dining');
    await v.ingestion.classifyTransaction({ transactionId: tx.id, targetType: 'expense', categoryId: food });
    expect(await v.catalog.merchantMemoryFor('Swiggy')).not.toBeNull();

    const archived = await v.catalog.setCategoryArchived(food, true);
    expect(archived.ok).toBe(true);
    expect(await v.catalog.merchantMemoryFor('Swiggy')).toBeNull();

    // Bulk lookup behaves the same and returns one validated (or null) entry per distinct merchant.
    const bulk = await v.catalog.merchantMemoryForMany(['Swiggy', 'Swiggy ', 'Metro Mart']);
    expect(Object.keys(bulk)).toEqual(['swiggy', 'metro mart']);
    expect(bulk['swiggy']).toBeNull();
    expect(bulk['metro mart']).toBeNull();
  });
});
