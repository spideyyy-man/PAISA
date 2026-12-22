import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { formatLocalDate, toLocalTime } from '../../domain/dates/localDate';
import { merchantKeyOf, type MerchantTargetType } from '../../domain/transactions/merchantMemory';
import { TX_TYPE_LABEL } from '../../domain/transactions/transaction';
import type { TransactionWithEntries } from '../../application/ports/repositories';
import { Banner, BottomSheet, Button, Card, colors, EmptyState, ErrorState, MoneyText, Screen, ScreenHeader, SelectField, SkeletonRows, space, type, useMoney } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';

type Suggest = {
  targetType: MerchantTargetType;
  categoryId: string | null;
  counterpartyAccountId: string | null;
};

const TARGET_OPTIONS: Record<'incoming' | 'outgoing', { value: MerchantTargetType; label: string }[]> = {
  incoming: [
    { value: 'income', label: 'Income (salary, interest, etc.)' },
    { value: 'refund', label: 'Refund' },
    { value: 'transfer', label: 'Transfer from own account' },
    { value: 'cash_deposit', label: 'Cash deposit' },
  ],
  outgoing: [
    { value: 'expense', label: 'Expense' },
    { value: 'cash_withdrawal', label: 'Cash withdrawal' },
    { value: 'transfer', label: 'Transfer / Credit card payment' },
  ],
};

const TARGET_PAST: Partial<Record<MerchantTargetType, string>> = {
  expense: 'an expense',
  income: 'income',
  refund: 'a refund',
  transfer: 'a transfer',
  cash_withdrawal: 'a cash withdrawal',
  cash_deposit: 'a cash deposit',
};

/** S33 — the nightly ritual: everything captured automatically, pre-filled with what you taught Paisa before. */
export function ClassifyQueueScreen({ navigation }: AppScreen<'ClassifyQueue'>) {
  const services = useServices();
  const { state, refetch, refreshing } = useQuery(
    async () => {
      // listUnclassified returns raw TransactionWithEntries rows — entries carry the primary account.
      const items = await services.ingestion.listUnclassified(200);
      const categories = await services.catalog.listCategories();
      const accounts = (await unwrap(services.accounts.listWithBalances())).accounts;
      const memory = await services.catalog.merchantMemoryForMany(items.map((t) => t.description));
      return { items, categories, accounts, memory };
    },
    ['transactions', 'categories', 'accounts'],
  );
  const [sheetFor, setSheetFor] = useState<string | null>(null);
  const [targetType, setTargetType] = useState<MerchantTargetType>('expense');
  const [targetCatId, setTargetCatId] = useState<string | null>(null);
  const [targetAcctId, setTargetAcctId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const money = useMoney();

  if (state.status === 'loading')
    return (
      <Screen>
        <ScreenHeader title="Classify" onBack={() => navigation.goBack()} subtitle="Payments captured automatically" />
        <SkeletonRows count={5} />
      </Screen>
    );
  if (state.status === 'error')
    return (
      <Screen>
        <ScreenHeader title="Classify" onBack={() => navigation.goBack()} />
        <ErrorState message={state.message} onRetry={refetch} />
      </Screen>
    );

  const { items, categories, accounts, memory } = state.data;

  const suggestionLabel = (s: Suggest) => {
    if (s.targetType === 'transfer' || s.targetType === 'cash_withdrawal' || s.targetType === 'cash_deposit') {
      const acct = accounts.find((a) => a.id === s.counterpartyAccountId);
      return `${TARGET_PAST[s.targetType]}${acct ? ` with ${acct.name}` : ''}`;
    }
    const cat = categories.find((c) => c.id === s.categoryId);
    return `${TARGET_PAST[s.targetType] ?? s.targetType}${cat ? ` · ${cat.name}` : ''}`;
  };

  const defaultCategoryId = (t: MerchantTargetType) =>
    categories.find((c) => c.kind === (t === 'income' ? 'income' : 'expense') && !c.archivedAt)?.id ?? null;

  const applySuggestion = async (txId: string, s: Suggest) => {
    setBusyId(txId);
    setError(null);
    const res = await services.ingestion.classifyTransaction({
      transactionId: txId,
      targetType: s.targetType,
      categoryId: s.categoryId,
      counterpartyAccountId: s.counterpartyAccountId,
    });
    setBusyId(null);
    if (!res.ok) setError(res.error.message);
    return res.ok;
  };

  const openSheet = (tx: TransactionWithEntries, s: Suggest | null) => {
    const t = s?.targetType ?? (tx.type === 'unclassified_incoming' ? 'income' : 'expense');
    setError(null);
    setSheetFor(tx.id);
    setTargetType(t);
    setTargetCatId(s?.categoryId ?? defaultCategoryId(t));
    setTargetAcctId(s?.counterpartyAccountId ?? accounts.find((a) => a.id !== tx.entries[0]?.accountId)?.id ?? null);
  };

  const sheetTx = items.find((t) => t.id === sheetFor) ?? null;

  return (
    <Screen onRefresh={refetch} refreshing={refreshing}>
      <ScreenHeader title="Classify" onBack={() => navigation.goBack()} subtitle={items.length ? `${items.length} captured payment${items.length === 1 ? '' : 's'} waiting` : undefined} />
      {error ? <Banner tone="danger" text={error} /> : null}
      {items.length === 0 ? (
        <EmptyState icon="circle-check" title="You're all caught up" body="Payments captured from SMS, notifications or receipts that need a category will appear here." />
      ) : (
        <>
          <Text style={[type.caption, { color: colors.grey, marginTop: -space.sm }]}>
            Confirming uses how you classified that name before. Tap the row to choose differently.
          </Text>
          {items.map((t) => {
            const isIncoming = t.type === 'unclassified_incoming';
            const remembered = t.description ? memory[merchantKeyOf(t.description) ?? ''] ?? null : null;
            // Memory from the opposite direction cannot be applied to this payment.
            const suggest = remembered && TARGET_OPTIONS[isIncoming ? 'incoming' : 'outgoing'].some((o) => o.value === remembered.targetType) ? remembered : null;
            return (
              <Card key={t.id} onPress={() => openSheet(t, suggest)} accessibilityLabel={`${t.description}, ${money.speak(t.amount)}${suggest ? `, ${suggestionLabel(suggest)} suggested` : ''}`}>
                <View style={styles.txLine}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={[type.bodyMedium, styles.name]} numberOfLines={1}>
                      {t.description || TX_TYPE_LABEL[t.type]}
                    </Text>
                    <Text style={type.caption}>
                      {formatLocalDate(t.localDate)} · {toLocalTime(t.occurredAt, t.tzOffsetMin)}
                      {suggest ? ` · last time: ${suggestionLabel(suggest)}` : ''}
                    </Text>
                  </View>
                  <MoneyText value={t.amount} tone={isIncoming ? 'income' : 'expense'} sign={isIncoming ? 'always' : 'auto'} style={type.bodyMoney} />
                </View>
                <View style={styles.actions}>
                  {suggest ? (
                    <Button label="Confirm" icon="check" loading={busyId === t.id} onPress={() => void applySuggestion(t.id, suggest)} style={{ flex: 1 }} />
                  ) : null}
                  <Button label={suggest ? 'Choose differently' : 'Classify'} variant="secondary" icon="tag" onPress={() => void openSheet(t, suggest)} style={{ flex: 1 }} />
                </View>
              </Card>
            );
          })}
        </>
      )}

      <BottomSheet
        visible={!!sheetTx}
        onClose={() => setSheetFor(null)}
        title={sheetTx ? `Classify: ${sheetTx.description || TX_TYPE_LABEL[sheetTx.type]}` : 'Classify'}
        footer={
          <Button
            label="Save classification"
            loading={busyId === sheetTx?.id}
            onPress={() =>
              void (async () => {
                if (!sheetTx) return;
                const saved = await applySuggestion(sheetTx.id, {
                  targetType,
                  categoryId: targetType === 'expense' || targetType === 'income' || targetType === 'refund' ? targetCatId : null,
                  counterpartyAccountId: targetType === 'transfer' || targetType === 'cash_withdrawal' || targetType === 'cash_deposit' ? targetAcctId : null,
                });
                if (saved) setSheetFor(null);
              })()
            }
          />
        }
      >
        {sheetTx ? (
          <>
            {error ? <Banner tone="danger" text={error} /> : null}
            <SelectField
              label="Classification"
              value={targetType}
              onChange={(v) => {
                setTargetType(v);
                setTargetCatId(defaultCategoryId(v));
              }}
              options={sheetTx.type === 'unclassified_incoming' ? TARGET_OPTIONS.incoming : TARGET_OPTIONS.outgoing}
            />
            {targetType === 'expense' || targetType === 'income' || targetType === 'refund' ? (
              <SelectField
                label="Category"
                value={targetCatId}
                onChange={setTargetCatId}
                options={categories
                  .filter((c) => c.kind === (targetType === 'income' ? 'income' : 'expense'))
                  .map((c) => ({ value: c.id, label: c.name }))}
              />
            ) : (
              <SelectField
                label={sheetTx.type === 'unclassified_incoming' ? 'Source account' : 'Destination account'}
                value={targetAcctId}
                onChange={setTargetAcctId}
                options={accounts
                  .filter((a) => a.id !== sheetTx.entries[0]?.accountId)
                  .map((a) => ({ value: a.id, label: a.name }))}
              />
            )}
          </>
        ) : null}
      </BottomSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  txLine: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  name: { flex: 1 },
  actions: { flexDirection: 'row', gap: space.sm, marginTop: space.md },
});
