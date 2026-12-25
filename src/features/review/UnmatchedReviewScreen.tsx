import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { formatLocalDate } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import type { CandidateView, EvidenceView } from '../../application/use-cases/review';
import {
  Banner, BottomSheet, Button, Card, colors, EmptyState, ErrorState, ListRow, MoneyText, Screen, ScreenHeader, SelectField,
  SkeletonRows, space, TextField, type,
} from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { useSettle } from '../shared/useSettle';
import { matchReasons } from './matchReasons';

/** S81 / P-27. Imported rows without an exact match: create a transaction, link to an existing one, or ignore. */
export function UnmatchedReviewScreen({ navigation }: AppScreen<'UnmatchedReview'>) {
  const services = useServices();
  const { state, refetch, reload } = useQuery(
    async () => ({
      items: await services.review.unmatched(),
      expenseCats: await services.catalog.listCategories('expense'),
      incomeCats: await services.catalog.listCategories('income'),
      accounts: (await unwrap(services.accounts.listWithBalances())).accounts,
    }),
    ['transactions', 'categories', 'accounts'],
  );
  const isSettling = useSettle(state.status === 'ready' ? state.data.items.map((e) => `${e.id}:${e.accountId}`).join() : undefined);

  const [creating, setCreating] = useState<EvidenceView | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [desc, setDesc] = useState('');
  const [pickingAccount, setPickingAccount] = useState<EvidenceView | null>(null);
  const [pickedAccountId, setPickedAccountId] = useState<string | null>(null);

  const [linking, setLinking] = useState<EvidenceView | null>(null);
  /** Null while the search runs. */
  const [suggestions, setSuggestions] = useState<CandidateView[] | null>(null);
  /** The row just ignored, so a slip can be taken back: importing it again would not. */
  const [ignored, setIgnored] = useState<EvidenceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The row a sheet was last opened for: an answer for an earlier one is dropped. */
  const openId = useRef<string | null>(null);

  const run = async (fn: () => Promise<{ ok: boolean; error?: { message: string } }>, onOk: () => void) => {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (!r.ok) return setError(r.error?.message ?? 'Could not save your decision.');
      onOk();
      await reload();
    } catch {
      setError('Could not save that. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  };

  const openCreate = async (e: EvidenceView) => {
    if (state.status !== 'ready' || isSettling()) return;
    openId.current = e.id;
    setError(null);
    if (!e.accountId) {
      const { accounts } = state.data;
      setPickingAccount(e);
      // More than one account is a question for the user, never a guess (FINANCIAL_RULES §5.3).
      setPickedAccountId(accounts.length === 1 ? accounts[0]!.id : null);
      return;
    }
    setCreating(e);
    setCategoryId(null);
    setDesc(e.merchant ?? 'Statement entry');
    const known = await services.catalog.merchantMemoryFor(e.merchant).catch(() => null);
    if (openId.current === e.id && known?.targetType === (e.direction === 'credit' ? 'income' : 'expense')) setCategoryId((c) => c ?? known.categoryId);
  };

  const confirmAccount = () => {
    if (pickingAccount && pickedAccountId)
      void run(() => services.ingestion.confirmEvidenceAccount({ evidenceId: pickingAccount.id, accountId: pickedAccountId }), () => setPickingAccount(null));
  };

  const confirmCreate = () => {
    if (creating && (creating.ownMoney || categoryId)) void run(() => services.review.createFromEvidence({ evidenceId: creating.id, categoryId, description: desc }), () => setCreating(null));
  };

  const openLink = async (e: EvidenceView) => {
    if (isSettling()) return;
    openId.current = e.id;
    setLinking(e);
    setSuggestions(null);
    setError(null);
    try {
      const list = await services.review.linkSuggestions(e.id);
      if (openId.current === e.id) setSuggestions(list);
    } catch {
      if (openId.current === e.id) {
        setSuggestions([]);
        setError('Could not search your transactions. Close this and try again.');
      }
    }
  };

  const ignore = (e: EvidenceView) => {
    if (!isSettling()) void run(() => services.review.ignoreEvidence(e.id), () => setIgnored(e));
  };

  const confirmLink = (transactionId: string) => {
    if (linking && !busy) void run(() => services.review.linkEvidence({ evidenceId: linking.id, transactionId }), () => setLinking(null));
  };

  const errorBanner = error ? <Banner tone="danger" text={error} /> : null;

  const activeCategories =
    state.status === 'ready' && creating
      ? creating.direction === 'credit'
        ? state.data.incomeCats
        : state.data.expenseCats
      : [];

  return (
    <Screen
      footer={
        ignored ? (
          <Button
            label={`Undo ignore: ${ignored.merchant ?? 'entry'}`}
            icon="undo-2"
            variant="secondary"
            onPress={() => void run(() => services.pending.undo({ transactionId: null, evidence: [ignored] }), () => setIgnored(null))}
            disabled={busy}
          />
        ) : undefined
      }
    >
      <ScreenHeader title="Unassigned" onBack={navigation.goBack} />
      <Text style={[type.body, { color: colors.grey }]}>
        Captured payments and statement rows that are not in any balance yet. Confirm the account (or create the transaction), link to an existing entry, or ignore it.
      </Text>
      {creating || linking || pickingAccount ? null : errorBanner}
      {state.status === 'loading' ? <SkeletonRows count={4} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && state.data.items.length === 0 ? (
        <EmptyState icon="circle-check" title="Nothing unassigned" body="Every captured payment and statement row has been placed or resolved." />
      ) : null}
      {state.status === 'ready'
        ? state.data.items.map((e) => (
            <Card key={e.id} style={styles.card}>
              <View style={styles.rowTop}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={type.bodyMedium}>{e.merchant ?? (e.source === 'csv_import' ? 'Statement entry' : 'Captured payment')}</Text>
                  <Text style={type.caption}>
                    {e.localDate ? formatLocalDate(e.localDate) : 'Unknown date'} · {e.accountName}
                    {e.reference ? ` · Ref ${e.reference}` : ''}
                  </Text>
                </View>
                {e.amount !== null ? (
                  <View style={styles.rowAmount}>
                    <MoneyText value={e.direction === 'debit' ? (-e.amount as Paise) : e.amount} tone={e.direction === 'debit' ? 'expense' : 'transfer'} sign="always" />
                  </View>
                ) : null}
              </View>
              <View style={styles.actions}>
                <Button label={e.accountId ? 'Create' : 'Confirm account'} accessibilityHint={e.merchant ?? 'Statement entry'} onPress={() => void openCreate(e)} style={styles.btn} disabled={busy} />
                {/* Matches are searched on one account, so that is settled first. */}
                {e.accountId ? <Button label="Link" accessibilityHint={e.merchant ?? 'Statement entry'} variant="secondary" onPress={() => void openLink(e)} style={styles.btn} disabled={busy} /> : null}
                <Button label="Ignore" accessibilityHint={e.merchant ?? 'Statement entry'} variant="ghost" onPress={() => ignore(e)} disabled={busy} />
              </View>
            </Card>
          ))
        : null}

      <BottomSheet
        visible={!!creating}
        busy={busy}
        onClose={() => setCreating(null)}
        title="Create transaction"
        footer={<Button label="Save transaction" onPress={confirmCreate} loading={busy} disabled={!creating?.ownMoney && !categoryId} />}
      >
        {errorBanner}
        <TextField label="Description" value={desc} onChangeText={setDesc} maxLength={120} />
        {creating?.ownMoney ? (
          <Text style={[type.body, { color: colors.grey }]}>This looks like a card bill, cash or a refund. It changes the balance and waits in Pending until you sort it.</Text>
        ) : (
          <SelectField
            label="Category"
            value={categoryId}
            options={activeCategories.map((c) => ({ value: c.id, label: c.name, icon: c.icon as never }))}
            onChange={setCategoryId}
          />
        )}
      </BottomSheet>

      <BottomSheet visible={!!linking} busy={busy} onClose={() => setLinking(null)} title="Link to existing transaction">
        {errorBanner}
        {!suggestions ? (
          <SkeletonRows count={2} />
        ) : suggestions.length === 0 ? (
          <Text style={[type.body, { color: colors.grey }]}>No matching transactions with the same amount and account were found near this date.</Text>
        ) : (
          suggestions.map((s) => (
            <Card key={s.transactionId} style={styles.choice}>
              <ListRow
                title={s.description}
                detail={`${formatLocalDate(s.localDate as never)}${matchReasons(s.reasons)}${s.taken ? '. Already matched to another imported row. If this is the same payment, ignore this row.' : ''}`}
                right={<MoneyText value={s.amount as Paise} />}
                onPress={s.taken ? undefined : () => confirmLink(s.transactionId)}
              />
            </Card>
          ))
        )}
      </BottomSheet>
      <BottomSheet
        visible={!!pickingAccount}
        busy={busy}
        onClose={() => setPickingAccount(null)}
        title="Which account was used?"
        footer={<Button label="Confirm account" onPress={confirmAccount} loading={busy} disabled={!pickedAccountId} />}
      >
        {errorBanner}
        <Text style={[type.body, { color: colors.grey }]}>
          This payment could have come from more than one account. Choose the account that was debited or credited.
        </Text>
        <SelectField
          label="Account"
          value={pickedAccountId}
          options={state.status === 'ready' ? state.data.accounts.map((a) => ({ value: a.id, label: a.name })) : []}
          onChange={setPickedAccountId}
        />
      </BottomSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.md },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  // As in ListRow: a large amount must not squeeze the name to nothing.
  rowAmount: { maxWidth: '50%', flexShrink: 0, alignItems: 'flex-end' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  btn: { flexGrow: 1 },
  // The sheet has the card's own colour, so each choice needs an edge.
  choice: { borderWidth: 1, borderColor: colors.outline },
});
