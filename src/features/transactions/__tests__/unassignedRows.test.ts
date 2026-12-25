import type { EvidenceView } from '../../../application/use-cases/review';
import { mergeByDate, visibleUnassigned, type UnassignedItem } from '../unassignedRows';

const ev = (id: string, localDate: string | null, merchant: string, amount: number | null = 30000): UnassignedItem => ({
  evidence: { id, localDate, merchant, amount, direction: 'debit', reference: null, sender: null, accountId: null } as unknown as EvidenceView,
  duplicate: false,
});

describe('unassigned rows in Transactions', () => {
  const all = [ev('a', '2026-11-19', 'Tea Stall'), ev('b', '2026-10-02', 'Old Shop'), ev('c', null, 'Mystery')];

  it('follows the period and search, and hides for posted-only filters', () => {
    const range = { start: '2026-11-01', end: '2026-11-30' } as never;
    expect(visibleUnassigned(all, { range, postedOnlyFilter: false, oldestLoaded: null }).map((x) => x.evidence.id)).toEqual(['a', 'c']);
    expect(visibleUnassigned(all, { text: 'tea', postedOnlyFilter: false, oldestLoaded: null }).map((x) => x.evidence.id)).toEqual(['a']);
    expect(visibleUnassigned(all, { text: '300.00', postedOnlyFilter: false, oldestLoaded: null })).toHaveLength(3);
    expect(visibleUnassigned([ev('d', null, 'Shop', 125000)], { text: '1,250', postedOnlyFilter: false, oldestLoaded: null })).toHaveLength(1);
    expect(visibleUnassigned(all, { postedOnlyFilter: true, oldestLoaded: null })).toEqual([]);
    // Paginated: older captures wait for "load more"
    expect(visibleUnassigned(all, { postedOnlyFilter: false, oldestLoaded: '2026-11-10' as never }).map((x) => x.evidence.id)).toEqual(['a', 'c']);
  });

  it('interleaves by date, newest first, undated on top', () => {
    const txs = [{ id: 't1', localDate: '2026-11-20' }, { id: 't2', localDate: '2026-11-18' }];
    const merged = mergeByDate(txs, all).map((r) => (r.kind === 'tx' ? r.item.id : r.item.evidence.id));
    expect(merged).toEqual(['c', 't1', 'a', 't2', 'b']);
  });
});
