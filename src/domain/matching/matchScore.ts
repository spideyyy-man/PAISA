import { daysBetween, type LocalDate } from '../dates/localDate';
import type { Paise } from '../money/paise';
import { normalizeMerchant, type TxType } from '../transactions/transaction';

/** FINANCIAL_RULES §5.2. Deterministic, integer 0–100. */
export type EvidenceProbe = {
  amount: Paise;
  direction: 'debit' | 'credit' | null;
  localDate: LocalDate | null;
  reference: string | null;
  accountId: string | null;
  merchant: string | null;
  /** A reversal is money coming back, so it may link to an original of the opposite direction. */
  isReversal?: boolean;
};

export type CandidateTx = {
  id: string;
  type: TxType;
  amount: Paise;
  localDate: LocalDate;
  reference: string | null;
  accountIds: readonly string[];
  description: string;
};

export type MatchSignal = 'reference' | 'account' | 'date_1d' | 'date_3d' | 'direction' | 'merchant';
export type MatchScore = { score: number; signals: MatchSignal[] };

/** 35 = amount + account + date + direction: enough to ask before posting a second time. */
export const REVIEW_THRESHOLD = 35;

const debitTypes: readonly TxType[] = ['expense', 'transfer', 'cash_withdrawal', 'unclassified_outgoing'];
const creditTypes: readonly TxType[] = ['income', 'refund', 'cash_deposit', 'transfer', 'unclassified_incoming'];

function tokenOverlap(a: string, b: string): number {
  const ta = new Set(normalizeMerchant(a).split(' ').filter((t) => t.length > 2));
  const tb = new Set(normalizeMerchant(b).split(' ').filter((t) => t.length > 2));
  if (!ta.size || !tb.size) return 0;
  let hit = 0;
  for (const t of ta) if (tb.has(t)) hit++;
  return hit / Math.min(ta.size, tb.size);
}

/** For comparing only: statements print the 12-digit UPI number padded with zeros ("0000612345678901"). */
export const refKey = (r: string | null): string | null => (r && /^\d+$/.test(r) ? r.replace(/^0+/, '') || null : r);

/** Returns null when the amount gate fails: a different amount is never a candidate. */
export function scoreMatch(e: EvidenceProbe, tx: CandidateTx): MatchScore | null {
  if (e.amount !== tx.amount) return null;
  const signals: MatchSignal[] = [];
  let score = 0;
  if (refKey(e.reference) && refKey(e.reference) === refKey(tx.reference)) {
    score += 60;
    signals.push('reference');
  }
  if (e.accountId && tx.accountIds.includes(e.accountId)) {
    score += 15;
    signals.push('account');
  }
  if (e.localDate) {
    const gap = Math.abs(daysBetween(e.localDate, tx.localDate));
    if (gap <= 1) {
      score += 15;
      signals.push('date_1d');
    } else if (gap <= 3) {
      score += 5;
      signals.push('date_3d');
    }
  }
  if (e.direction && (e.direction === 'debit' ? debitTypes : creditTypes).includes(tx.type)) {
    score += 5;
    signals.push('direction');
  }
  if (e.merchant && tokenOverlap(e.merchant, tx.description) >= 0.5) {
    score += 5;
    signals.push('merchant');
  }
  return { score: Math.min(100, score), signals };
}

/** Two different numbers of the same kind (both 12-digit UPI references, say) are two payments, however alike the rest is. */
export const provenDifferent = (a: string | null, b: string | null) => Boolean(a && b && a !== b && a.replace(/\d/g, '0') === b.replace(/\d/g, '0'));

export type MatchDecision =
  | { kind: 'auto_link'; transactionId: string }
  | { kind: 'review'; candidates: { transactionId: string; score: MatchScore }[] }
  | { kind: 'unmatched' };

/**
 * Auto-link only on reference + amount + account equality with exactly one such transaction
 * that has no other evidence from the same source. Everything else goes to review. Never merges silently.
 */
export function decideMatch(
  e: EvidenceProbe,
  candidates: readonly (CandidateTx & { hasEvidenceFromSameSource: boolean })[],
): MatchDecision {
  const scored = candidates
    .map((c) => ({ c, s: scoreMatch(e, c) }))
    .filter((x): x is { c: (typeof candidates)[number]; s: MatchScore } => x.s !== null);

  const exact = scored.filter((x) => x.s.signals.includes('reference') && x.s.signals.includes('account'));
  // Opposite direction with the same reference is usually a refund: the user decides, never auto-merged.
  if (exact.length === 1 && !exact[0]!.c.hasEvidenceFromSameSource && (e.isReversal || exact[0]!.s.signals.includes('direction'))) return { kind: 'auto_link', transactionId: exact[0]!.c.id };

  const ref = refKey(e.reference);
  const review = scored
    .map((x) => ({ ...x, theirs: refKey(x.c.reference) }))
    // An app's own id beside a bank reference may still be one payment, but needs a stronger match.
    .filter((x) => !provenDifferent(ref, x.theirs) && x.s.score >= (ref && x.theirs && ref !== x.theirs ? 40 : REVIEW_THRESHOLD))
    .sort((a, b) => b.s.score - a.s.score)
    .map((x) => ({ transactionId: x.c.id, score: x.s }));
  return review.length ? { kind: 'review', candidates: review } : { kind: 'unmatched' };
}
