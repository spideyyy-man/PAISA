import { makeVault } from '../../../test/vaultHarness';

/** Regressions from the Dec 2026 audit: unassigned evidence, cross-source dedupe, capture health. */
describe('audit regressions', () => {
  async function twoBanks() {
    const v = await makeVault();
    v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
    const a = await v.accounts.create({ name: 'SBI', kind: 'savings', last4: '1111', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    const b = await v.accounts.create({ name: 'HDFC', kind: 'savings', last4: '2222', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    if (!a.ok || !b.ok) throw new Error('setup');
    return { v, sbi: a.value.id, hdfc: b.value.id };
  }
  const balanceOf = async (v: Awaited<ReturnType<typeof makeVault>>, id: string) => {
    const r = await v.accounts.listWithBalances();
    if (!r.ok) throw new Error('balances');
    return r.value.accounts.find((x) => x.id === id)!.calculated;
  };

  test('unknown-account evidence is listed as unassigned, touches no balance, and posts exactly once on assignment', async () => {
    const { v, sbi, hdfc } = await twoBanks();
    const res = await v.ingestion.ingestObservation({ source: 'sms', sender: 'AX-HDFCBK', rawText: 'Rs.300.00 debited via UPI to Tea Stall. UPI Ref 655500001111', occurredAt: Date.parse('2026-11-19T10:00:00+05:30') });
    expect(res.ok && res.value.kind).toBe('needs_review_ambiguous_account');
    const evidenceId = res.ok && res.value.kind === 'needs_review_ambiguous_account' ? res.value.evidenceId : '';

    const listed = await v.review.unmatched();
    expect(listed.map((e) => e.id)).toContain(evidenceId);
    expect(await balanceOf(v, sbi)).toBe(100000);
    expect(await balanceOf(v, hdfc)).toBe(100000);

    const assigned = await v.ingestion.confirmEvidenceAccount({ evidenceId, accountId: hdfc });
    expect(assigned.ok).toBe(true);
    expect(await balanceOf(v, hdfc)).toBe(70000);
    expect((await v.review.unmatched()).map((e) => e.id)).not.toContain(evidenceId);

    // A second assignment (double tap, second device action) cannot post again
    const again = await v.ingestion.confirmEvidenceAccount({ evidenceId, accountId: sbi });
    expect(again.ok).toBe(false);
    expect(await balanceOf(v, hdfc)).toBe(70000);
    expect(await balanceOf(v, sbi)).toBe(100000);
    expect(await v.ingestion.listUnclassified()).toHaveLength(1);
  });

  test('one payment seen by SMS and by a payment app posts once; two identical-looking payments with different UTRs stay separate', async () => {
    const { v, sbi } = await twoBanks();
    const at = Date.parse('2026-11-19T10:00:00+05:30');
    const sms = await v.ingestion.ingestObservation({ source: 'sms', sender: 'AX-SBIINB', externalEventId: 'e1', rawText: 'Rs.250.00 debited from A/c XX1111 to Swiggy. UPI Ref 611122223333', occurredAt: at });
    expect(sms.ok && sms.value.kind).toBe('created_unclassified');
    // Same SMS delivered again
    const repeat = await v.ingestion.ingestObservation({ source: 'sms', sender: 'AX-SBIINB', externalEventId: 'e1', rawText: 'Rs.250.00 debited from A/c XX1111 to Swiggy. UPI Ref 611122223333', occurredAt: at });
    expect(repeat.ok && repeat.value.kind).toBe('duplicate_ignored');
    // Same payment from the app notification
    const app = await v.ingestion.ingestObservation({ source: 'notification', packageName: 'com.phonepe.app', externalEventId: 'n1', rawText: 'Paid ₹250.00 to Swiggy from A/c XX1111. UTR 611122223333', occurredAt: at + 5000 });
    expect(app.ok && app.value.kind).toBe('matched_existing');
    expect(await balanceOf(v, sbi)).toBe(75000);

    // A second, legitimate ₹250 payment the same day with its own UTR
    const second = await v.ingestion.ingestObservation({ source: 'sms', sender: 'AX-SBIINB', externalEventId: 'e2', rawText: 'Rs.250.00 debited from A/c XX1111 to Swiggy. UPI Ref 699988887777', occurredAt: at + 60000 });
    expect(second.ok && second.value.kind).not.toBe('matched_existing');
    expect(second.ok && second.value.kind).not.toBe('duplicate_ignored');
  });

  test('a failed payment never changes the confirmed balance', async () => {
    const { v, sbi } = await twoBanks();
    const r = await v.ingestion.ingestObservation({ source: 'sms', sender: 'AX-SBIINB', rawText: 'Rs.900.00 debit from A/c XX1111 failed. UPI Ref 600000009999', occurredAt: Date.parse('2026-11-19T10:00:00+05:30') });
    expect(r.ok).toBe(true);
    expect(await balanceOf(v, sbi)).toBe(100000);
  });

  test('SMS and notification captures record a real last-captured time for collection status', async () => {
    const { v } = await twoBanks();
    const before = (await v.ctx.repos.collection.list()).find((h) => h.source === 'sms');
    expect(before?.lastSuccessAt ?? null).toBeNull();
    await v.ingestion.ingestObservation({ source: 'sms', sender: 'AX-SBIINB', rawText: 'Rs.10.00 debited from A/c XX1111. UPI Ref 600000001234', occurredAt: Date.parse('2026-11-19T10:00:00+05:30') });
    const after = (await v.ctx.repos.collection.list()).find((h) => h.source === 'sms');
    expect(after?.lastSuccessAt).toBe(Date.parse('2026-11-20T06:30:00Z'));
  });
});
