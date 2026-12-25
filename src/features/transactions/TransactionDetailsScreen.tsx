import { useEffect, useState } from 'react';
import { FITS, type MerchantMemoryEntry } from '../../domain/transactions/merchantMemory';
import { StyleSheet, Text, View } from 'react-native';
import { formatLocalDate, toLocalTime } from '../../domain/dates/localDate';
import { negatePaise, type Paise } from '../../domain/money/paise';
import { canClassify, isCapturedSource } from '../../domain/transactions/autoFile';
import { allowedTransitions, isMovement, isUnclassified, TX_STATUS_LABEL, TX_TYPE_LABEL, type TxStatus } from '../../domain/transactions/transaction';
import { Banner, BottomSheet, Button, Card, colors, Dialog, ErrorState, Icon, ListRow, MoneyText, Screen, ScreenHeader, SectionHeader, SelectField, SkeletonRows, space, StatusBadge, type, useMoney } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import type { TransactionDetails } from '../../application/use-cases/transactions';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { formatInstant } from '../shared/formatInstant';

const SOURCE: Record<string, string> = {
  manual: 'Entered manually',
  csv_import: 'Statement import',
  sms: 'SMS',
  notification: 'App notification',
  share_intent: 'Shared receipt',
  account_aggregator: 'Bank connection (AA)',
  system: 'Created by Paisa',
};
const ACTION: Record<string, string> = { create: 'Created', update: 'Edited', status_change: 'Status changed', delete: 'Deleted', restore: 'Restored', link: 'Evidence linked', unlink: 'Evidence unlinked' };
/** Plain words for the codes kept in the history. */
const REASON: Record<string, string> = {
  'Deleted by user': 'by you',
  classify: 'classified',
  transfer_edited: 'transfer was edited',
  merged_into_transfer: 'merged into a transfer',
  parent_restored: 'with its transfer',
  from_evidence: 'from a captured or imported entry',
  user_confirmed_account: 'you chose its account',
  user_confirmed: 'confirmed by you',
  csv_import: 'from a statement',
};
/** Null for a code with no wording of its own. */
const reasonText = (r: string | null): string | null =>
  !r ? null : r.startsWith('__parent_cascade__:') ? 'with its transfer' : REASON[r] ?? (/_|^evidence:/.test(r) ? null : r);

type HistoryItem = TransactionDetails['history'][number];
/** The kept copies are older JSON, so nothing about their shape is assumed. */
const kept = (copy: unknown) => (copy ?? {}) as { status?: unknown; amount?: unknown };
const actionText = (h: HistoryItem, format: (v: Paise) => string): string => {
  const label = TX_STATUS_LABEL[kept(h.after).status as TxStatus] as string | undefined;
  if (h.action === 'status_change' && label) return `Marked ${label.toLowerCase()}`;
  const was = kept(h.before).amount;
  const now = kept(h.after).amount;
  if (h.action === 'update' && typeof was === 'number' && typeof now === 'number' && was !== now) return `Edited · amount was ${format(was as Paise)}`;
  return ACTION[h.action] ?? h.action;
};

/** S32 / P-15. */
export function TransactionDetailsScreen({ navigation, route }: AppScreen<'TransactionDetails'>) {
  const services = useServices();
  const money = useMoney();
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
  const [unlinkId, setUnlinkId] = useState<string | null>(null);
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
    try {
      const r = await fn();
      if (!r.ok) setError(r.error?.message ?? 'That did not work. Nothing was changed.');
      else after?.();
    } catch {
      setError('That did not work. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  };

  if (state.status === 'loading')
    return (
      <Screen>
        <ScreenHeader title="Transaction" onBack={navigation.goBack} />
        <SkeletonRows count={6} />
      </Screen>
    );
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
  // An adjustment is never reversed: it may be what settles a statement.
  const transitions = deleted || t.type === 'adjustment' ? [] : allowedTransitions(t.status);
  const captured = isCapturedSource(t.source);
  // The message or statement row this was made from must not come back as a new payment; a row only linked to it may.
  const madeFromEvidence = captured || evidence.some((ev) => ev.state === 'created_transaction');
  // The same merchant can also pay you: what was remembered for money out does not fit money in.
  const memory = merchantMemory && FITS[isIncoming ? 'credit' : 'debit'].includes(merchantMemory.targetType) ? merchantMemory : null;
  const outgoing = t.type === 'expense' || t.type === 'unclassified_outgoing';
  const incoming = t.type === 'income' || t.type === 'refund' || t.type === 'unclassified_incoming';
  const signed = t.type === 'adjustment' ? t.accounts[0]!.amount : outgoing ? negatePaise(t.amount) : t.amount;
  // Only money that is in a balance gets the income colour; money that never will be is struck through.
  const counted = !deleted && t.status === 'completed';
  const struck = deleted || t.status === 'failed' || t.status === 'reversed';
  const final = statusTarget === 'reversed' || statusTarget === 'failed';
  // An error belongs where the user is looking: inside the open dialog or sheet, else on the page.
  const errorBanner = error ? <Banner tone="danger" text={error} /> : null;
  const overlayOpen = !!statusTarget || confirmDelete || classifyOpen || !!unlinkId;
  const linkedBack = evidence.every((ev) => ev.source === 'csv_import') ? 'Its linked statement row goes back to review.' : 'Its linked message goes back to Pending.';
  const why = reasonText(t.deletedReason);
  const needsCash = targetType === 'cash_withdrawal' || targetType === 'cash_deposit';
  const targetAccounts = accounts.filter((a) => a.id !== t.accounts[0]?.id && (!needsCash || a.kind === 'cash'));

  const openClassify = () => {
    const defType = memory?.targetType ?? (isIncoming ? 'income' : 'expense');
    setTargetType(defType);
    // Never preselect an arbitrary category or account: one tap on Save would misfile it.
    setTargetCatId(memory?.categoryId ?? null);
    setTargetAcctId(memory?.counterpartyAccountId ?? null);
    setError(null);
    setClassifyOpen(true);
  };

  return (
    <Screen>
      <ScreenHeader title={TX_TYPE_LABEL[t.type]} onBack={navigation.goBack} right={editable ? <Button label="Edit" variant="ghost" icon="pencil" onPress={() => navigation.navigate('EditTransaction', { id: t.id })} /> : undefined} />
      {deleted ? <Banner tone="danger" icon="trash-2" text={`Deleted${why ? ` (${why})` : ''}. It is excluded from all balances and totals.`} /> : null}
      {unclassified && !struck ? (
        <Banner
          tone="warning"
          icon="circle-help"
          text={
            counted
              ? 'Unclassified transaction. It affects your account balance, but is excluded from confirmed income and expense analytics until you classify it.'
              : 'Unclassified transaction. Say what it was so it is filed correctly.'
          }
        />
      ) : null}
      <Card style={styles.hero}>
        <Text style={type.bodyMedium}>{t.description}</Text>
        <MoneyText value={signed} tone={!counted ? 'transfer' : outgoing ? 'expense' : incoming ? 'income' : 'transfer'} sign={isMovement(t.type) ? 'auto' : 'always'} style={struck ? { ...type.money, textDecorationLine: 'line-through' } : type.money} />
        <View style={styles.row}>
          <StatusBadge status={t.status} />
          <Text style={type.caption}>
            {formatLocalDate(t.localDate)} · {toLocalTime(t.occurredAt, t.tzOffsetMin)}
          </Text>
        </View>
        {classifiable ? <Button label={unclassified ? 'Classify transaction' : t.needsReview ? 'Filed automatically · change' : 'Change what this was'} variant={unclassified ? 'primary' : 'secondary'} icon="tag" onPress={openClassify} /> : null}
        {t.status !== 'completed' ? <Text style={type.caption}>{t.status === 'pending' ? 'Pending amounts are not part of your calculated balance yet.' : 'Not counted in balances or totals.'}</Text> : null}
      </Card>

      <SectionHeader title="Details" />
      <Card>
        {t.accounts.map((a) => (
          <ListRow key={a.id} icon="wallet" title={a.name} detail={a.amount < 0 ? 'Money out' : 'Money in'} right={<MoneyText value={a.amount} sign="always" tone={!counted ? 'transfer' : a.amount < 0 ? 'expense' : incoming ? 'income' : 'transfer'} style={struck ? { textDecorationLine: 'line-through' } : undefined} />} onPress={() => navigation.navigate('AccountDetails', { id: a.id })} />
        ))}
        {t.category ? <ListRow icon={t.category.icon as never} title={t.category.name} detail={t.refundOf ? 'Category of the original purchase' : 'Category'} /> : null}
        {t.reference ? <ListRow icon="tag" title={t.reference} detail="Reference / UTR" /> : null}
        {t.notes ? <ListRow icon="file-text" title={t.notes} detail="Notes" /> : null}
        <ListRow icon="info" title={SOURCE[t.source] ?? t.source} detail="Source" />
      </Card>

      {evidence.length > 0 ? (
        <>
          <SectionHeader title="Where this came from" />
          {evidence.map((ev) => (
            <Card key={ev.id} style={{ gap: space.sm }}>
              <ListRow
                icon="file-text"
                title={ev.source === 'csv_import' ? `Linked statement row: ${ev.merchant ?? 'Statement entry'}` : `${SOURCE[ev.source] ?? 'Captured'}: ${ev.merchant ?? 'entry'}`}
                detail={`${ev.localDate ? formatLocalDate(ev.localDate) : ''}${ev.reference ? ` · Ref ${ev.reference}` : ''}`}
              />
              {ev.state === 'linked' ? <Button label="Unlink" variant="secondary" icon="undo-2" onPress={() => { setError(null); setUnlinkId(ev.id); }} /> : null}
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
      {t.type === 'expense' && !deleted && (t.refunds.length > 0 || t.refundable > 0) ? (
        <>
          <SectionHeader title="Refunds" />
          {t.refunds.map((r) => (
            <ListRow key={r.id} icon="undo-2" title={r.description} detail={`${formatLocalDate(r.localDate)} · ${TX_STATUS_LABEL[r.status]}`} right={<MoneyText value={r.amount} tone={r.status === 'completed' ? 'income' : 'transfer'} sign="always" style={r.status === 'failed' || r.status === 'reversed' ? { textDecorationLine: 'line-through' } : undefined} />} onPress={() => navigation.push('TransactionDetails', { id: r.id })} />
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
              <Button key={s} label={`Mark ${TX_STATUS_LABEL[s].toLowerCase()}`} variant="secondary" onPress={() => { setError(null); setStatusTarget(s); }} style={{ flexGrow: 1 }} />
            ))}
          </View>
        </>
      ) : null}

      {overlayOpen ? null : errorBanner}
      {deleted && !t.restorable ? null : deleted ? (
        <Button label="Restore" variant="secondary" icon="archive-restore" loading={busy} onPress={() => run(() => services.transactions.restore(t.id))} />
      ) : (
        <Button label="Delete transaction" variant="danger" icon="trash-2" onPress={() => { setError(null); setConfirmDelete(true); }} />
      )}

      <SectionHeader title="History" />
      {t.history.map((h, i) => (
        <View key={i} style={styles.history}>
          <Icon name="history" color={colors.grey} size={16} />
          {/* The time goes under the action: beside it, large text leaves no room for either. */}
          <View style={{ flex: 1 }}>
            <Text style={type.caption}>
              {actionText(h, money.format)}
              {reasonText(h.reason) ? ` · ${reasonText(h.reason)}` : ''}
            </Text>
            <Text style={type.caption}>{formatInstant(h.at, true)}</Text>
          </View>
        </View>
      ))}

      <Dialog
        visible={!!statusTarget}
        title={`Mark as ${statusTarget ? TX_STATUS_LABEL[statusTarget].toLowerCase() : ''}?`}
        body={final ? 'This cannot be changed back. It will not count in balances or totals. The record and its history stay.' : statusTarget === 'completed' ? 'It will count in your calculated balance and totals.' : 'It will not count in balances or totals until it is completed.'}
        destructive={final}
        confirmLabel={`Mark ${statusTarget ? TX_STATUS_LABEL[statusTarget].toLowerCase() : ''}`}
        loading={busy}
        onCancel={() => { setStatusTarget(null); setError(null); }}
        // A captured payment is filed when it completes, as if it had arrived completed.
        onConfirm={() => run(() => (captured && statusTarget === 'completed' ? services.ingestion.completeCaptured(t.id) : services.transactions.changeStatus({ id: t.id, status: statusTarget })), () => setStatusTarget(null))}
      >
        {errorBanner}
      </Dialog>
      <Dialog
        visible={!!unlinkId}
        title="Unlink this entry?"
        body="The transaction stays. The entry goes back to review."
        confirmLabel="Unlink entry"
        loading={busy}
        onCancel={() => { setUnlinkId(null); setError(null); }}
        onConfirm={() => run(() => services.review.unlink(unlinkId!), () => setUnlinkId(null))}
      >
        {errorBanner}
      </Dialog>
      <Dialog
        visible={confirmDelete}
        destructive
        title="Delete this transaction?"
        body={[
          t.fees.length ? 'Its transfer fee will be deleted too.' : 'It will be excluded everywhere.',
          evidence.length && !madeFromEvidence ? linkedBack : '',
          'You can restore it later: choose Deleted in Transactions.',
        ].filter(Boolean).join(' ')}
        confirmLabel="Delete"
        loading={busy}
        onCancel={() => { setConfirmDelete(false); setError(null); }}
        onConfirm={() => run(() => services.transactions.remove(t.id, 'Deleted by user', madeFromEvidence ? 'ignored' : 'needs_review'), () => setConfirmDelete(false))}
      >
        {errorBanner}
      </Dialog>
      <BottomSheet
        visible={classifyOpen}
        busy={busy}
        onClose={() => { setClassifyOpen(false); setError(null); }}
        title="Classify transaction"
        footer={
          <Button
            label="Save classification"
            loading={busy}
            disabled={targetType === 'expense' || targetType === 'income' || targetType === 'refund' ? !targetCatId : !targetAcctId}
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
        {errorBanner}
        {memory ? (
          <Text style={type.caption}>
            Pre-filled from how you classified {t.description} last time. Change anything before saving.
          </Text>
        ) : null}
        <SelectField
          label="Classification"
          value={targetType}
          onChange={(v) => {
            setTargetType(v);
            setTargetCatId(null);
            setTargetAcctId(null);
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
        ) : needsCash && !targetAccounts.length ? (
          <Text style={type.caption}>Add a cash account first.</Text>
        ) : (
          <SelectField
            label={isIncoming ? 'Source account' : 'Destination account'}
            value={targetAcctId}
            onChange={setTargetAcctId}
            options={targetAccounts.map((a) => ({ value: a.id, label: a.name }))}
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
