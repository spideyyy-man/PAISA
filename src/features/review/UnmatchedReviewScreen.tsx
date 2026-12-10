import { useState } from 'react';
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

/** S81 / P-27. Imported rows without an exact match: create a transaction, link to an existing one, or ignore. */
export function UnmatchedReviewScreen({ navigation }: AppScreen<'UnmatchedReview'>) {
  const services = useServices();
  const { state, refetch } = useQuery(
    async () => ({
      items: await services.review.unmatched(),
      expenseCats: await services.catalog.listCategories('expense'),
      incomeCats: await services.catalog.listCategories('income'),
      accounts: (await unwrap(services.accounts.listWithBalances())).accounts,
    }),
    ['transactions', 'categories', 'accounts'],
  );

  const [creating, setCreating] = useState<EvidenceView | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [desc, setDesc] = useState('');
  const [pickingAccount, setPickingAccount] = useState<EvidenceView | null>(null);
  const [pickedAccountId, setPickedAccountId] = useState<string | null>(null);

  const [linking, setLinking] = useState<EvidenceView | null>(null);
  const [suggestions, setSuggestions] = useState<CandidateView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openCreate = (e: EvidenceView) => {
    if (state.status !== 'ready') return;
    if (!e.accountId) {
      setPickingAccount(e);
      setPickedAccountId(state.data.accounts[0]?.id ?? null);
      setError(null);
      return;
    }
    const cats = e.direction === 'credit' ? state.data.incomeCats : state.data.expenseCats;
    setCreating(e);
    setCategoryId(cats[0]?.id ?? null);
    setDesc(e.merchant ?? 'Statement entry');
    setError(null);
  };

  const confirmAccount = async () => {
    if (!pickingAccount || !pickedAccountId) return;
    setBusy(true);
    setError(null);
    const r = await services.ingestion.confirmEvidenceAccount({ evidenceId: pickingAccount.id, accountId: pickedAccountId });
    setBusy(false);
    if (!r.ok) setError(r.error.message);
    else {
      setPickingAccount(null);
      refetch();
    }
  };

  const confirmCreate = async () => {
    if (!creating || !categoryId) return;
    setBusy(true);
    setError(null);
    const r = await services.review.createFromEvidence({ evidenceId: creating.id, categoryId, description: desc });
    setBusy(false);
    if (!r.ok) setError(r.error.message);
    else {
      setCreating(null);
      refetch();
    }
  };

  const openLink = async (e: EvidenceView) => {
    setLinking(e);
    setError(null);
    const list = await services.review.linkSuggestions(e.id);
    setSuggestions(list);
  };

  const confirmLink = async (transactionId: string) => {
    if (!linking) return;
    setBusy(true);
    setError(null);
    const r = await services.review.linkEvidence({ evidenceId: linking.id, transactionId });
    setBusy(false);
    if (!r.ok) setError(r.error.message);
    else {
      setLinking(null);
      refetch();
    }
  };

  const handleIgnore = async (evidenceId: string) => {
    setBusy(true);
    setError(null);
    const r = await services.review.ignoreEvidence(evidenceId);
    setBusy(false);
    if (!r.ok) setError(r.error.message);
    else refetch();
  };

  const activeCategories =
    state.status === 'ready' && creating
      ? creating.direction === 'credit'
        ? state.data.incomeCats
        : state.data.expenseCats
      : [];

  return (
    <Screen>
      <ScreenHeader title="Unassigned" onBack={navigation.goBack} />
      <Text style={[type.body, { color: colors.grey }]}>
        Captured payments and statement rows that are not in any balance yet. Confirm the account (or create the transaction), link to an existing entry, or ignore it.
      </Text>
      {error ? <Banner tone="danger" text={error} /> : null}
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
                  <MoneyText value={e.direction === 'debit' ? (-e.amount as Paise) : e.amount} tone={e.direction === 'debit' ? 'expense' : 'income'} sign="always" />
                ) : null}
              </View>
              <View style={styles.actions}>
                <Button label={e.accountId ? 'Create' : 'Confirm account'} onPress={() => openCreate(e)} style={styles.btn} disabled={busy} />
                <Button label="Link" variant="secondary" onPress={() => void openLink(e)} style={styles.btn} disabled={busy} />
                <Button label="Ignore" variant="ghost" onPress={() => void handleIgnore(e.id)} disabled={busy} />
              </View>
            </Card>
          ))
        : null}

      <BottomSheet
        visible={!!creating}
        onClose={() => setCreating(null)}
        title="Create transaction"
        footer={<Button label="Save transaction" onPress={() => void confirmCreate()} loading={busy} disabled={!categoryId} />}
      >
        <TextField label="Description" value={desc} onChangeText={setDesc} maxLength={120} />
        <SelectField
          label="Category"
          value={categoryId}
          options={activeCategories.map((c) => ({ value: c.id, label: c.name, icon: c.icon as never }))}
          onChange={setCategoryId}
        />
      </BottomSheet>

      <BottomSheet visible={!!linking} onClose={() => setLinking(null)} title="Link to existing transaction">
        {suggestions.length === 0 ? (
          <Text style={[type.body, { color: colors.grey }]}>No matching transactions with the same amount and account were found near this date.</Text>
        ) : (
          suggestions.map((s) => (
            <Card key={s.transactionId}>
              <ListRow
                title={s.description}
                detail={`${formatLocalDate(s.localDate as never)}${s.reasons.length ? ` · ${s.reasons.join(', ')}` : ''}`}
                right={<MoneyText value={s.amount as Paise} />}
                onPress={() => void confirmLink(s.transactionId)}
              />
            </Card>
          ))
        )}
      </BottomSheet>
      <BottomSheet
        visible={!!pickingAccount}
        onClose={() => setPickingAccount(null)}
        title="Which account was used?"
        footer={<Button label="Confirm account" onPress={() => void confirmAccount()} loading={busy} disabled={!pickedAccountId} />}
      >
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
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  btn: { flex: 1 },
});
