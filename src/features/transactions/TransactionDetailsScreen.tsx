import { useEffect, useState } from 'react';
import type { MerchantMemoryEntry } from '../../domain/transactions/merchantMemory';
import { StyleSheet, Text, View } from 'react-native';
import { formatLocalDate, toLocalTime } from '../../domain/dates/localDate';
import { canClassify } from '../../domain/transactions/autoFile';
import { allowedTransitions, isUnclassified, TX_STATUS_LABEL, TX_TYPE_LABEL, type TxStatus } from '../../domain/transactions/transaction';
import { Banner, BottomSheet, Button, Card, colors, Dialog, ErrorState, Icon, ListRow, MoneyText, Screen, ScreenHeader, SectionHeader, SelectField, SkeletonRows, space, StatusBadge, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';

const SOURCE: Record<string, string> = {
  manual: 'Entered manually',
  csv_import: 'Statement import',
  sms: 'SMS',
  notification: 'App notification',
  account_aggregator: 'Bank connection (AA)',
  system: 'Created by Paisa',
};
const ACTION: Record<string, string> = { create: 'Created', update: 'Edited', status_change: 'Status changed', delete: 'Deleted', restore: 'Restored', link: 'Evidence linked', unlink: 'Evidence unlinked' };

/** S32 / P-15. */
export function TransactionDetailsScreen({ navigation, route }: AppScreen<'TransactionDetails'>) {
  const services = useServices();
  const { state, refetch } = useQuery(
    async () => ({
      tx: await unwrap(services.transactions.details(route.params.id)),
      evidence: await services.review.forTransaction(route.params.id),
      categories: await services.catalog.listCategories(),
      accounts: (await unwrap(services.accounts.listWithBalances())).accounts,
    }),
    ['transactions', 'categories', 'accounts'],
    [route.params.id],
  );
  const [statusTarget, setStatusTarget] = useState<TxStatus | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [classifyOpen, setClassifyOpen] = useState(false);
  const [targetType, setTargetType] = useState<'expense' | 'income' | 'refund' | 'transfer' | 'cash_withdrawal' | 'cash_deposit'>('expense');
  const [targetCatId, setTargetCatId] = useState<string | null>(null);
  const [targetAcctId, setTargetAcctId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Merchant memory pre-fill: when this merchant was classified before, the sheet opens
  // with that answer ready, so confirming is one tap on Save.
  const [merchantMemory, setMerchantMemory] = useState<MerchantMemoryEntry | null>(null);
  const routeId = route.params.id;
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const det = await unwrap(services.transactions.details(routeId));
        if (!alive || det.deletedAt || !canClassify(det)) return;
        setMerchantMemory(await services.catalog.merchantMemoryFor(det.description));
      } catch {
        // the main query surfaces load failures; the pre-fill is best-effort
      }
    })();
    return () => {
      alive = false;
    };
  }, [routeId, services]);

  const run = async (fn: () => Promise<{ ok: boolean; error?: { message: string } }>, after?: () => void) => {
    setBusy(true);
    setError(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) setError(r.error?.message ?? 'That did not work. Nothing was changed.');
    else after?.();
  };

  if (state.status === 'loading') return <Screen><SkeletonRows count={6} /></Screen>;
  if (state.status === 'error')
    return (
      <Screen>
        <ScreenHeader title="Transaction" onBack={navigation.goBack} />
        <ErrorState message={state.message} onRetry={refetch} />
      </Screen>
    );

  const { tx: t, evidence, categories, accounts } = state.data;
  const deleted = !!t.deletedAt;
  const editable = !deleted && t.type !== 'adjustment';
  const unclassified = !deleted && isUnclassified(t.type);
  const isIncoming = t.type === 'unclassified_incoming' || t.type === 'income';
  const classifiable = !deleted && canClassify(t);
  const transitions = deleted ? [] : allowedTransitions(t.status);

  const openClassify = () => {
    const m = merchantMemory;
    const defType = m?.targetType ?? (isIncoming ? 'income' : 'expense');
    setTargetType(defType);
    const cats = categories.filter((c) => c.kind === (defType === 'income' ? 'income' : 'expense'));
    setTargetCatId(m?.categoryId ?? cats[0]?.id ?? null);
    setTargetAcctId(m?.counterpartyAccountId ?? accounts.find((a) => a.id !== t.accounts[0]?.id)?.id ?? null);
    setClassifyOpen(true);
  };

  return (
    <Screen>
      <ScreenHeader title={TX_TYPE_LABEL[t.type]} onBack={navigation.goBack} right={editable ? <Button label="Edit" variant="ghost" icon="pencil" onPress={() => navigation.navigate('EditTransaction', { id: t.id })} /> : undefined} />
      {deleted ? <Banner tone="danger" icon="trash-2" text={`Deleted: ${t.deletedReason ?? ''}. It is excluded from all balances and totals.`} /> : null}
      {unclassified ? (
        <Banner
          tone="warning"
          icon="circle-help"
          text="Unclassified transaction. It affects your account balance, but is excluded from confirmed income and expense analytics until you classify it."
        />
      ) : null}
      <Card style={styles.hero}>
        <Text style={type.bodyMedium}>{t.description}</Text>
        <MoneyText value={t.type === 'expense' || t.type === 'unclassified_outgoing' ? (-t.amount as never) : t.amount} tone={t.type === 'expense' || t.type === 'unclassified_outgoing' ? 'expense' : t.type === 'income' || t.type === 'refund' || t.type === 'unclassified_incoming' ? 'income' : 'transfer'} sign={t.type === 'income' || t.type === 'refund' || t.type === 'unclassified_incoming' ? 'always' : 'auto'} style={type.money} />
        <View style={styles.row}>
          <StatusBadge status={t.status} />
          <Text style={type.caption}>
            {formatLocalDate(t.localDate)} · {toLocalTime(t.occurredAt, t.tzOffsetMin)}
          </Text>
        </View>
        {classifiable ? <Button label={unclassified ? 'Classify transaction' : 'Filed automatically · change'} variant={unclassified ? 'primary' : 'secondary'} icon="tag" onPress={openClassify} /> : null}
        {t.status !== 'completed' ? <Text style={type.caption}>{t.status === 'pending' ? 'Pending amounts are not part of your calculated balance yet.' : 'Not counted in balances or totals.'}</Text> : null}
      </Card>

      <SectionHeader title="Details" />
      <Card>
        {t.accounts.map((a) => (
          <ListRow key={a.id} icon="wallet" title={a.name} detail={a.amount < 0 ? 'Money out' : 'Money in'} right={<MoneyText value={a.amount} sign="always" tone={a.amount < 0 ? 'expense' : 'income'} />} onPress={() => navigation.navigate('AccountDetails', { id: a.id })} />
        ))}
        {t.category ? <ListRow icon={t.category.icon as never} title={t.category.name} detail={t.refundOf ? 'Category of the original purchase' : 'Category'} /> : null}
        {t.reference ? <ListRow icon="tag" title={t.reference} detail="Reference / UTR" /> : null}
        {t.notes ? <ListRow icon="file-text" title={t.notes} detail="Notes" /> : null}
        <ListRow icon="info" title={SOURCE[t.source] ?? t.source} detail="Source" />
      </Card>

      {evidence.length > 0 ? (
        <>
          <SectionHeader title="Linked statement evidence" />
          {evidence.map((ev) => (
            <Card key={ev.id} style={{ gap: space.sm }}>
              <ListRow
                icon="file-text"
                title={`Linked statement row: ${ev.merchant ?? 'Statement entry'}`}
                detail={`${ev.localDate ? formatLocalDate(ev.localDate) : ''}${ev.reference ? ` · Ref ${ev.reference}` : ''}`}
              />
              <Button label="Unlink" variant="secondary" icon="undo-2" loading={busy} onPress={() => void run(() => services.review.unlink(ev.id), refetch)} />
            </Card>
          ))}
        </>
      ) : null}

      {t.refundOf ? (
        <Card onPress={() => navigation.push('TransactionDetails', { id: t.refundOf!.id })} accessibilityLabel="Open the original purchase">
          <ListRow icon="undo-2" title={`Refund of ${t.refundOf.description}`} detail={formatLocalDate(t.refundOf.localDate)} right={<MoneyText value={t.refundOf.amount} />} />
        </Card>
      ) : null}
      {t.parent ? (
        <Card onPress={() => navigation.push('TransactionDetails', { id: t.parent!.id })} accessibilityLabel="Open the transfer">
          <ListRow icon="arrow-left-right" title={`Fee for ${t.parent.description}`} />
        </Card>
      ) : null}
      {t.fees.map((f) => (
        <Card key={f.id} onPress={() => navigation.push('TransactionDetails', { id: f.id })}>
          <ListRow icon="landmark" title="Transfer fee" detail="Recorded as an expense" right={<MoneyText value={-f.amount as never} />} />
        </Card>
      ))}
      {t.type === 'expense' ? (
        <>
          <SectionHeader title="Refunds" />
          {t.refunds.map((r) => (
            <ListRow key={r.id} icon="undo-2" title={r.description} detail={`${formatLocalDate(r.localDate)} · ${TX_STATUS_LABEL[r.status]}`} right={<MoneyText value={r.amount} tone="income" sign="always" />} onPress={() => navigation.push('TransactionDetails', { id: r.id })} />
          ))}
          {t.refundable > 0 ? (
            <Button label={t.refunds.length ? 'Record another refund' : 'Record a refund'} variant="secondary" icon="undo-2" onPress={() => navigation.navigate('AddTransaction', { type: 'refund', refundOfId: t.id })} />
          ) : t.refunds.length ? (
            <Text style={type.caption}>Fully refunded.</Text>
          ) : null}
        </>
      ) : null}

      {transitions.length ? (
        <>
          <SectionHeader title="Status" />
          <View style={styles.wrap}>
            {transitions.map((s) => (
              <Button key={s} label={`Mark ${TX_STATUS_LABEL[s].toLowerCase()}`} variant="secondary" onPress={() => setStatusTarget(s)} style={{ flexGrow: 1 }} />
            ))}
          </View>
        </>
      ) : null}

      {error ? <Banner tone="danger" text={error} /> : null}
      {deleted ? (
        <Button label="Restore" variant="secondary" icon="archive-restore" loading={busy} onPress={() => run(() => services.transactions.restore(t.id))} />
      ) : (
        <Button label="Delete transaction" variant="danger" icon="trash-2" onPress={() => setConfirmDelete(true)} />
      )}

      <SectionHeader title="History" />
      {t.history.map((h, i) => (
        <View key={i} style={styles.history}>
          <Icon name="history" color={colors.grey} size={16} />
          <Text style={[type.caption, { flex: 1 }]}>
            {ACTION[h.action] ?? h.action}
            {h.reason ? ` · ${h.reason}` : ''}
          </Text>
          <Text style={type.caption}>{new Date(h.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</Text>
        </View>
      ))}

      <Dialog
        visible={!!statusTarget}
        title={`Mark as ${statusTarget ? TX_STATUS_LABEL[statusTarget].toLowerCase() : ''}?`}
        body={statusTarget === 'reversed' || statusTarget === 'failed' ? 'It will stop counting in balances and totals. The record and its history stay.' : statusTarget === 'completed' ? 'It will count in your calculated balance and totals.' : undefined}
        confirmLabel="Confirm"
        loading={busy}
        onCancel={() => setStatusTarget(null)}
        onConfirm={() => run(() => services.transactions.changeStatus({ id: t.id, status: statusTarget }), () => setStatusTarget(null))}
      />
      <Dialog
        visible={confirmDelete}
        destructive
        title="Delete this transaction?"
        body={t.fees.length ? 'Its transfer fee will be deleted too. You can restore it later from this screen; the history is kept.' : 'It will be excluded everywhere. You can restore it later; the history is kept.'}
        confirmLabel="Delete"
        loading={busy}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => run(() => services.transactions.remove(t.id), () => setConfirmDelete(false))}
      />
      <BottomSheet
        visible={classifyOpen}
        onClose={() => setClassifyOpen(false)}
        title="Classify transaction"
        footer={
          <Button
            label="Save classification"
            loading={busy}
            onPress={() =>
              void run(
                () =>
                  services.ingestion.classifyTransaction({
                    transactionId: t.id,
                    targetType,
                    categoryId: targetType === 'expense' || targetType === 'income' || targetType === 'refund' ? targetCatId : null,
                    counterpartyAccountId: targetType === 'transfer' || targetType === 'cash_withdrawal' || targetType === 'cash_deposit' ? targetAcctId : null,
                  }),
                () => {
                  setClassifyOpen(false);
                  refetch();
                },
              )
            }
          />
        }
      >
        {merchantMemory ? (
          <Text style={type.caption}>
            Pre-filled from how you classified {t.description} last time. Change anything before saving.
          </Text>
        ) : null}
        <SelectField
          label="Classification"
          value={targetType}
          onChange={(v) => {
            setTargetType(v);
            if (v === 'expense' || v === 'refund') setTargetCatId(categories.find((c) => c.kind === 'expense')?.id ?? null);
            else if (v === 'income') setTargetCatId(categories.find((c) => c.kind === 'income')?.id ?? null);
          }}
          options={
            isIncoming
              ? [
                  { value: 'income', label: 'Income (salary, interest, etc.)' },
                  { value: 'refund', label: 'Refund' },
                  { value: 'transfer', label: 'Transfer from own account' },
                  { value: 'cash_deposit', label: 'Cash deposit' },
                ]
              : [
                  { value: 'expense', label: 'Expense' },
                  { value: 'cash_withdrawal', label: 'Cash withdrawal' },
                  { value: 'transfer', label: 'Transfer / Credit card payment' },
                ]
          }
        />
        {(targetType === 'expense' || targetType === 'income' || targetType === 'refund') ? (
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
            label={isIncoming ? 'Source account' : 'Destination account'}
            value={targetAcctId}
            onChange={setTargetAcctId}
            options={accounts
              .filter((a) => a.id !== t.accounts[0]?.id)
              .map((a) => ({ value: a.id, label: a.name }))}
          />
        )}
      </BottomSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  hero: { gap: space.sm, padding: space.xl },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  history: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
});
