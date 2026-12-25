import type { MatchSignal } from '../../domain/matching/matchScore';

const REASON: Record<MatchSignal, string | null> = {
  reference: 'same reference',
  account: 'same account',
  date_1d: 'same or next day',
  date_3d: 'within 3 days',
  direction: null,
  merchant: 'similar name',
};

/** Plain words for why two entries look alike: " · same account, similar name", or nothing. */
export function matchReasons(signals: readonly string[]): string {
  const words = signals.map((s) => REASON[s as MatchSignal]).filter(Boolean);
  return words.length ? ` · ${words.join(', ')}` : '';
}
