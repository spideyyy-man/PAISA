import { useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import type { Account } from '../../domain/accounts/account';
import { parsePaise, paiseToInput } from '../../domain/money/paise';
import { TX_STATUS_LABEL, TX_STATUSES, type TxSource, type TxStatus } from '../../domain/transactions/transaction';
import type { Category, TransactionQuery } from '../../application/ports/repositories';
import { BottomSheet, Button, FilterChip, space, TextField, type } from '../../design-system';

const SOURCES: { value: TxSource; label: string }[] = [
  { value: 'manual', label: 'Manual' }, { value: 'csv_import', label: 'Statement' }, { value: 'system', label: 'System' },
];

type Advanced = Pick<TransactionQuery, 'accountIds' | 'categoryIds' | 'statuses' | 'sources' | 'minAmount' | 'maxAmount'>;

const toggle = <T,>(list: T[] | undefined, v: T): T[] => (list?.includes(v) ? list.filter((x) => x !== v) : [...(list ?? []), v]);

/** S31. Account, category, status, source and amount range. Applies on "Show results". */
export function FiltersSheet({ visible, onClose, value, onApply, accounts, categories }: { visible: boolean; onClose: () => void; value: Advanced; onApply: (v: Advanced) => void; accounts: Account[]; categories: Category[] }) {
  // Mounted only while open, so the draft starts from the applied filters each time.
  const [draft, setDraft] = useState<Advanced>(value);
  const [min, setMin] = useState(value.minAmount !== undefined ? paiseToInput(value.minAmount) : '');
  const [max, setMax] = useState(value.maxAmount !== undefined ? paiseToInput(value.maxAmount) : '');

  const apply = () => {
    const lo = min ? parsePaise(min) : null;
    const hi = max ? parsePaise(max) : null;
    onApply({ ...draft, minAmount: lo?.ok ? lo.value : undefined, maxAmount: hi?.ok ? hi.value : undefined });
    onClose();
  };

  const group = (title: string, chips: ReactNode) => (
    <View style={{ gap: space.sm }}>
      <Text style={type.captionMedium}>{title}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>{chips}</View>
    </View>
  );

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title="Filters"
      footer={
        <>
          <Button label="Show results" onPress={apply} />
          <Button label="Clear filters" variant="ghost" onPress={() => { onApply({}); onClose(); }} />
        </>
      }
    >
      {group('Account', accounts.map((a) => <FilterChip key={a.id} label={a.name} selected={!!draft.accountIds?.includes(a.id)} onPress={() => setDraft({ ...draft, accountIds: toggle(draft.accountIds, a.id) })} />))}
      {group('Category', categories.map((c) => <FilterChip key={c.id} label={c.name} selected={!!draft.categoryIds?.includes(c.id)} onPress={() => setDraft({ ...draft, categoryIds: toggle(draft.categoryIds, c.id) })} />))}
      {group('Status', TX_STATUSES.map((s: TxStatus) => <FilterChip key={s} label={TX_STATUS_LABEL[s]} selected={!!draft.statuses?.includes(s)} onPress={() => setDraft({ ...draft, statuses: toggle(draft.statuses, s) })} />))}
      {group('Source', SOURCES.map((s) => <FilterChip key={s.value} label={s.label} selected={!!draft.sources?.includes(s.value)} onPress={() => setDraft({ ...draft, sources: toggle(draft.sources, s.value) })} />))}
      <View style={{ flexDirection: 'row', gap: space.md }}>
        <View style={{ flex: 1 }}>
          <TextField label="Min amount (₹)" value={min} onChangeText={setMin} keyboardType="decimal-pad" />
        </View>
        <View style={{ flex: 1 }}>
          <TextField label="Max amount (₹)" value={max} onChangeText={setMax} keyboardType="decimal-pad" />
        </View>
      </View>
    </BottomSheet>
  );
}

export type { Advanced };
