import type { PendingItem } from '../../application/use-cases/pending';
import type { LocalDateRange } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import { Banner, useMoney } from '../../design-system';

type Props = {
  /** Unsorted records already in an account. */
  posted: { count: number; outgoing: Paise; incoming: Paise };
  /** Everything in Pending, or null if it could not be read. */
  waiting: readonly PendingItem[] | null;
  range: LocalDateRange;
  onOpen: () => void;
  onRetry: () => void;
};

/** Names captured money that is in no total, or says it could not be checked. */
export function UnsortedBanner({ posted, waiting, range, onOpen, onRetry }: Props) {
  const money = useMoney();
  // Captured messages without an account are in no total either, so Home and the reports name the same money.
  const unposted = (waiting ?? []).filter((p) => p.kind === 'evidence' && !p.duplicate && p.localDate >= range.start && p.localDate <= range.end);
  const add = (start: Paise, direction: 'debit' | 'credit') => unposted.filter((p) => p.direction === direction).reduce((s, p) => s + p.amount, start as number) as Paise;
  const count = posted.count + unposted.length;
  const outgoing = add(posted.outgoing, 'debit');
  const incoming = add(posted.incoming, 'credit');
  const text = (say: (v: Paise) => string) =>
    `${count === 1 ? '1 payment' : `${count} payments`} (${[outgoing ? `${say(outgoing)} out` : '', incoming ? `${say(incoming)} in` : ''].filter(Boolean).join(', ')}) ${count === 1 ? 'is not sorted yet, so it is' : 'are not sorted yet, so they are'} not in these totals.`;
  return (
    <>
      {waiting === null ? <Banner text="Could not check for payments that are not sorted yet. Tap to try again." onPress={onRetry} /> : null}
      {count > 0 ? <Banner text={text((v) => money.format(v, { compactZeroPaise: true }))} spokenText={text(money.speak)} hint="Opens Pending" onPress={onOpen} /> : null}
    </>
  );
}
