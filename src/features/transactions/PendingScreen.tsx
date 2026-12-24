import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { paisaAndroid, TRACKER_SOURCE_LABEL } from '../../../modules/paisa-android';
import type { PendingItem, PendingUndo } from '../../application/use-cases/pending';
import { formatLocalDate, toLocalTime } from '../../domain/dates/localDate';
import { paiseToInput, parsePaise } from '../../domain/money/paise';
import type { MerchantTargetType } from '../../domain/transactions/merchantMemory';
import {
  Banner, Card, colors, EmptyState, ErrorState, FilterChip, Icon, radius, Screen, ScreenHeader, SectionHeader, SelectField, SkeletonRows,
  space, TextField, type,
} from '../../design-system';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';

type Category = { id: string; name: string; kind: 'expense' | 'income'; archivedAt: number | null };
type Account = { id: string; name: string };

const OTHER: Record<'debit' | 'credit', { value: MerchantTargetType; label: string }[]> = {
  debit: [
    { value: 'transfer', label: 'To my own account' },
    { value: 'cash_withdrawal', label: 'Cash withdrawal' },
  ],
  credit: [
    { value: 'refund', label: 'Refund' },
    { value: 'transfer', label: 'From my own account' },
    { value: 'cash_deposit', label: 'Cash deposit' },
  ],
};

/** One waiting payment: amount, what it was, then cross or tick. */
function PendingCard({ item, categories, accounts, onDone, onRemoved }: {
  item: PendingItem;
  categories: Category[];
  accounts: Account[];
  onDone: (message: string) => void;
  onRemoved: (undo: PendingUndo) => void;
}) {
  const services = useServices();
  const [amountText, setAmountText] = useState(paiseToInput(item.amount));
  const [targetType, setTargetType] = useState<MerchantTargetType>(item.direction === 'credit' ? 'income' : 'expense');
  const [categoryId, setCategoryId] = useState<string | null>(item.categoryId);
  const [accountId, setAccountId] = useState<string | null>(item.accountId ?? (accounts.length === 1 ? accounts[0]!.id : null));
  const [otherId, setOtherId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const byCategory = targetType === 'expense' || targetType === 'income' || targetType === 'refund';
  const kind = targetType === 'income' ? 'income' : 'expense';
  const usable = categories.filter((c) => c.kind === kind && !c.archivedAt && !c.name.startsWith('Uncategorised'));
  // The preselected one leads, so it is visible without scrolling.
  const chips = [...usable].sort((a, b) => Number(b.id === item.categoryId) - Number(a.id === item.categoryId));
  const name = item.description || (item.direction === 'credit' ? 'Money received' : 'Payment');

  const tick = async () => {
    const amount = parsePaise(amountText);
    if (!amount.ok || amount.value <= 0) return setError('Enter a valid amount.');
    setBusy(true);
    setError(null);
    const res = await services.pending.record(item, {
      amount: amount.value,
      accountId,
      targetType,
      categoryId,
      counterpartyAccountId: byCategory ? null : otherId,
    });
    setBusy(false);
    if (!res.ok) return setError(res.error.message);
    onDone(res.value.done ? `Recorded ${name}.` : `${name} kept in Pending. Add its details any time.`);
  };

  const cross = async () => {
    setBusy(true);
    const res = await services.pending.reject(item);
    setBusy(false);
    if (!res.ok) return setError(res.error.message);
    onRemoved(res.value);
  };

  return (
    <Card style={{ gap: space.md }}>
      <View>
        <Text style={type.cardTitle} numberOfLines={1}>{name}</Text>
        <Text style={type.caption}>
          {formatLocalDate(item.localDate)} · {toLocalTime(item.occurredAt, item.tzOffsetMin)} · {TRACKER_SOURCE_LABEL[item.source]}
        </Text>
      </View>
      {item.duplicate ? <Banner tone="warning" icon="triangle-alert" text="Looks like one you already have. Cross it if it is the same payment." /> : null}
      <TextField label={item.direction === 'credit' ? 'Amount received (₹)' : 'Amount paid (₹)'} value={amountText} onChangeText={setAmountText} keyboardType="decimal-pad" />
      {item.kind === 'evidence' ? (
        <SelectField label="Account" value={accountId} placeholder="Which account?" onChange={setAccountId} options={accounts.map((a) => ({ value: a.id, label: a.name }))} />
      ) : null}
      {byCategory ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.chips}>
          {chips.map((c) => (
            <FilterChip key={c.id} label={c.name} selected={c.id === categoryId} onPress={() => setCategoryId(c.id === categoryId ? null : c.id)} />
          ))}
        </ScrollView>
      ) : (
        <SelectField
          label="Other account"
          value={otherId}
          placeholder="Choose account"
          onChange={setOtherId}
          options={accounts.filter((a) => a.id !== accountId).map((a) => ({ value: a.id, label: a.name }))}
        />
      )}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.chips}>
        {OTHER[item.direction].map((o) => (
          <FilterChip
            key={o.value}
            label={o.label}
            selected={o.value === targetType}
            onPress={() => {
              setTargetType(o.value === targetType ? (item.direction === 'credit' ? 'income' : 'expense') : o.value);
              setCategoryId(null);
            }}
          />
        ))}
      </ScrollView>
      {error ? <Banner tone="danger" text={error} /> : null}
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Not a payment: ${name}`} disabled={busy} onPress={() => void cross()} style={[styles.action, styles.cross]}>
          <Icon name="x" color={colors.danger} size={28} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`Record: ${name}`} disabled={busy} onPress={() => void tick()} style={[styles.action, styles.tick, busy && styles.busy]}>
          <Icon name="check" color={colors.onLime} size={28} />
        </Pressable>
      </View>
    </Card>
  );
}

/** Every captured payment the user has not finished with, on one page. */
export function PendingScreen() {
  const services = useServices();
  const { state, refetch, refreshing } = useQuery(
    async () => ({
      items: await services.pending.list(),
      categories: await services.catalog.listCategories(),
      accounts: (await services.accounts.listWithBalances()),
    }),
    ['transactions', 'categories', 'accounts', 'settings'],
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [undo, setUndo] = useState<PendingUndo | null>(null);

  // The pop-ups have done their job once the list is on screen.
  useEffect(() => {
    void paisaAndroid.cancelCaptureAlerts().catch(() => undefined);
  }, []);

  if (state.status === 'loading') return <Screen tabBarSpace><ScreenHeader title="Pending" /><SkeletonRows count={4} /></Screen>;
  if (state.status === 'error') return <Screen tabBarSpace><ScreenHeader title="Pending" /><ErrorState message={state.message} onRetry={refetch} /></Screen>;

  const { items, categories } = state.data;
  const accounts = state.data.accounts.ok ? state.data.accounts.value.accounts : [];
  const groups = [
    { title: 'New', list: items.filter((i) => !i.confirmed) },
    { title: 'Waiting for details', list: items.filter((i) => i.confirmed) },
  ].filter((g) => g.list.length);

  return (
    <Screen tabBarSpace onRefresh={refetch} refreshing={refreshing}>
      <ScreenHeader title="Pending" subtitle={items.length ? '✓ records it · ✕ means it was not a payment' : undefined} />
      {notice ? <Banner tone="info" icon="info" text={notice} /> : null}
      {undo ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Undo remove"
          onPress={() => void services.pending.undo(undo).then((r) => { setNotice(r.ok ? 'Brought back.' : r.error.message); setUndo(null); })}
          style={styles.undo}
        >
          <Text style={[type.bodyMedium, { color: colors.lime }]}>Removed. Tap to undo.</Text>
        </Pressable>
      ) : null}
      {items.length === 0 ? (
        <EmptyState icon="circle-check" title="Nothing pending" body="Payments from bank SMS, payment apps and shared receipts appear here to tick or cross." />
      ) : (
        groups.map((g) => (
          <View key={g.title} style={{ gap: space.lg }}>
            <SectionHeader title={`${g.title} · ${g.list.length}`} />
            {g.list.map((item) => (
              <PendingCard
                key={item.id}
                item={item}
                categories={categories}
                accounts={accounts}
                onDone={(m) => { setNotice(m); setUndo(null); }}
                onRemoved={(u) => { setUndo(u); setNotice(null); }}
              />
            ))}
          </View>
        ))
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { gap: space.sm },
  actions: { flexDirection: 'row', gap: space.md },
  action: { flex: 1, height: 56, borderRadius: radius.button, alignItems: 'center', justifyContent: 'center' },
  cross: { borderWidth: 1.5, borderColor: colors.danger },
  tick: { backgroundColor: colors.lime },
  busy: { opacity: 0.5 },
  undo: { minHeight: 48, justifyContent: 'center' },
});
