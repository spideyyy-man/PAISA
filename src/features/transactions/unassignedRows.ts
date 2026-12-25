import type { EvidenceView } from '../../application/use-cases/review';
import type { LocalDate, LocalDateRange } from '../../domain/dates/localDate';
import { parsePaise } from '../../domain/money/paise';

export type UnassignedItem = { evidence: EvidenceView; duplicate: boolean };

/**
 * Which unassigned captures belong in the current Transactions view. They have no ledger posting, so
 * account/category/status filters (which only mean something for posted transactions) hide them.
 * `oldestLoaded` keeps them in date order with a paginated list: older ones appear after "load more".
 */
export function visibleUnassigned(
  all: UnassignedItem[],
  f: {
    range?: LocalDateRange;
    text?: string;
    postedOnlyFilter: boolean;
    minAmount?: number;
    maxAmount?: number;
    oldestLoaded: LocalDate | null;
  },
): UnassignedItem[] {
  if (f.postedOnlyFilter) return [];
  const q = f.text?.trim().toLowerCase();
  const typed = q ? parsePaise(q) : null;
  return all.filter(({ evidence: e }) => {
    const d = e.localDate;
    if (f.range && d && (d < f.range.start || d > f.range.end)) return false;
    if (f.oldestLoaded && d && d < f.oldestLoaded) return false;
    if (f.minAmount !== undefined && (e.amount === null || e.amount < f.minAmount)) return false;
    if (f.maxAmount !== undefined && (e.amount === null || e.amount > f.maxAmount)) return false;
    if (q) {
      const hay = [e.merchant, e.reference, e.sender, e.amount !== null ? (e.amount / 100).toFixed(2) : null].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q) && !(typed?.ok && typed.value === e.amount)) return false;
    }
    return true;
  });
}

/** Merges by date, newest first; undated captures go first so they are never buried. */
export function mergeByDate<T extends { localDate: string }>(items: T[], unassigned: UnassignedItem[]): ({ kind: 'tx'; item: T } | { kind: 'ev'; item: UnassignedItem })[] {
  const ev = [...unassigned].sort((a, b) => (b.evidence.localDate ?? '9999').localeCompare(a.evidence.localDate ?? '9999'));
  const out: ({ kind: 'tx'; item: T } | { kind: 'ev'; item: UnassignedItem })[] = [];
  let i = 0;
  for (const it of items) {
    while (i < ev.length && (ev[i]!.evidence.localDate ?? '9999') >= it.localDate) out.push({ kind: 'ev', item: ev[i++]! });
    out.push({ kind: 'tx', item: it });
  }
  while (i < ev.length) out.push({ kind: 'ev', item: ev[i++]! });
  return out;
}
