import { useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import type { Account } from '../../domain/accounts/account';
import { parsePaise, paiseToInput } from '../../domain/money/paise';
import { TX_STATUS_LABEL, TX_STATUSES, type TxSource, type TxStatus } from '../../domain/transactions/transaction';
import type { Category, TransactionQuery } from '../../application/ports/repositories';
import { amountEcho, Banner, BottomSheet, Button, FilterChip, space, TextField, type } from '../../design-system';
import { moneyError } from '../shared/moneyError';

const SOURCES: { value: TxSource; label: string }[] = [
  { value: 'manual', label: 'Manual' }, { value: 'sms', label: 'Bank SMS' }, { value: 'notification', label: 'App notification' },
  { value: 'share_intent', label: 'Shared receipt' }, { value: 'csv_import', label: 'Statement' }, { value: 'system', label: 'System' },
];

type Advanced = Pick<TransactionQuery, 'accountIds' | 'categoryIds' | 'statuses' | 'sources' | 'minAmount' | 'maxAmount'>;

/** An empty list becomes undefined, so it reads as "no filter". */
const toggle = <T,>(list: T[] | undefined, v: T): T[] | undefined => {
  const next = list?.includes(v) ? list.filter((x) => x !== v) : [...(list ?? []), v];
  return next.length ? next : undefined;
};

/** S31. Account, category, status, source and amount range. Applies on "Show results". */
export function FiltersSheet({ visible, onClose, value, onApply, onClear, accounts, categories }: { visible: boolean; onClose: () => void; value: Advanced; onApply: (v: Advanced) => void; onClear: () => void; accounts: Account[]; categories: Category[] }) {
  // Give it a new `key` each time it opens, so the draft starts from the applied filters.
  const [draft, setDraft] = useState<Advanced>(value);
  const [min, setMin] = useState(value.minAmount !== undefined ? paiseToInput(value.minAmount) : '');
  const [max, setMax] = useState(value.maxAmount !== undefined ? paiseToInput(value.maxAmount) : '');

  // Errors wait for the first "Show results", so "1," on the way to "1,250" is not called wrong.
  const [tried, setTried] = useState(false);
  const lo = min.trim() ? parsePaise(min) : null;
  const hi = max.trim() ? parsePaise(max) : null;
  const loError = lo && !lo.ok ? moneyError(lo.error) : null;
  const hiError = hi && !hi.ok ? moneyError(hi.error) : lo?.ok && hi?.ok && hi.value < lo.value ? 'Must be at least the minimum.' : null;

  const apply = () => {
    if (loError || hiError) {
      setTried(true);
      return;
    }
    onApply({ ...draft, minAmount: lo?.ok ? lo.value : undefined, maxAmount: hi?.ok ? hi.value : undefined });
    onClose();
  };

  const group = (title: string, chips: ReactNode) => (
    <View style={{ gap: space.sm }}>
      <Text style={type.captionMedium}>{title}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: space.sm }}>{chips}</View>
    </View>
  );

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title="Filters"
      footer={
        <>
          {/* The fields may be scrolled out of sight. */}
          {tried && (loError || hiError) ? <Banner tone="danger" text={loError ? `Min amount: ${loError}` : `Max amount: ${hiError}`} /> : null}
          <Button label="Show results" onPress={apply} />
          <Button label="Clear filters" variant="ghost" onPress={() => { onClear(); onClose(); }} />
        </>
      }
    >
      {group('Account', accounts.map((a) => <FilterChip key={a.id} label={a.name} selected={!!draft.accountIds?.includes(a.id)} onPress={() => setDraft({ ...draft, accountIds: toggle(draft.accountIds, a.id) })} />))}
      {group('Category', categories.map((c) => <FilterChip key={c.id} label={c.name} selected={!!draft.categoryIds?.includes(c.id)} onPress={() => setDraft({ ...draft, categoryIds: toggle(draft.categoryIds, c.id) })} />))}
      {group('Status', TX_STATUSES.map((s: TxStatus) => <FilterChip key={s} label={TX_STATUS_LABEL[s]} selected={!!draft.statuses?.includes(s)} onPress={() => setDraft({ ...draft, statuses: toggle(draft.statuses, s) })} />))}
      {group('Source', SOURCES.map((s) => <FilterChip key={s.value} label={s.label} selected={!!draft.sources?.includes(s.value)} onPress={() => setDraft({ ...draft, sources: toggle(draft.sources, s.value) })} />))}
      <View style={{ flexDirection: 'row', gap: space.md }}>
        <View style={{ flex: 1 }}>
          <TextField label="Min amount (₹)" value={min} onChangeText={setMin} keyboardType="decimal-pad" error={tried ? loError : null} helper={amountEcho(min, { allowNegative: false }) ?? undefined} />
        </View>
        <View style={{ flex: 1 }}>
          <TextField label="Max amount (₹)" value={max} onChangeText={setMax} keyboardType="decimal-pad" error={tried ? hiError : null} helper={amountEcho(max, { allowNegative: false }) ?? undefined} />
        </View>
      </View>
    </BottomSheet>
  );
}

export type { Advanced };
