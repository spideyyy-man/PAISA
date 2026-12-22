import { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ACCOUNT_KIND_LABEL, CONNECTION_STATE_LABEL } from '../../domain/accounts/account';
import { formatLocalDate } from '../../domain/dates/localDate';
import type { AppError } from '../../domain/errors';
import { parsePaise } from '../../domain/money/paise';
import { err, type Result } from '../../shared/result';
import { Banner, BottomSheet, Button, Card, colors, Dialog, EmptyState, ErrorState, ListRow, MoneyText, Screen, ScreenHeader, SectionHeader, SkeletonRows, space, TextField, TransactionRow, type, useMoney } from '../../design-system';
import { nextNonce, type AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';
import { moneyError } from '../shared/moneyError';
import { reconciliationLabel } from './reconciliationLabel';

/** S42 + S44 / P-12. */
export function AccountDetailsScreen({ navigation, route }: AppScreen<'AccountDetails'>) {
  const services = useServices();
  const money = useMoney();
  const id = route.params.id;
  const { state, refetch } = useQuery(
    async () => ({ account: await unwrap(services.accounts.get(id)), recent: await services.transactions.search({}, null, 20, id) }),
    ['accounts', 'transactions'],
    [id],
  );
  const [correcting, setCorrecting] = useState(false);
  const [corrected, setCorrected] = useState('');
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const correct = useCallback(async (): Promise<Result<unknown, AppError>> => {
    const v = parsePaise(corrected || '', { allowNegative: true });
    if (!v.ok) return err({ code: 'validation', message: 'Check the amount.', fieldErrors: { amount: moneyError(v.error) } });
    return services.accounts.correctOpeningBalance({ accountId: id, correctedOpeningBalance: v.value });
  }, [corrected, services, id]);
  const fix = useSubmit(correct, () => { setCorrecting(false); setCorrected(''); });

  if (state.status === 'loading') return <Screen><SkeletonRows count={6} /></Screen>;
  if (state.status === 'error') return <Screen><ScreenHeader title="Account" onBack={navigation.goBack} /><ErrorState message={state.message} onRetry={refetch} /></Screen>;
  const { account: a, recent } = state.data;
  const isCard = a.kind === 'credit_card';
  const recon = reconciliationLabel(a.reconciliation, money.format);

  const setArchived = async (archived: boolean) => {
    setBusy(true);
    const r = await services.accounts.setArchived(a.id, archived);
    setBusy(false);
    setArchiveOpen(false);
    if (!r.ok) setError(r.error.message);
  };

  return (
    <Screen>
      <ScreenHeader title={a.name} subtitle={[a.institution, ACCOUNT_KIND_LABEL[a.kind], a.last4 ? `••${a.last4}` : null].filter(Boolean).join(' · ')} onBack={navigation.goBack} right={<Button label="Edit" variant="ghost" icon="pencil" onPress={() => navigation.navigate('AccountForm', { id: a.id })} />} />
      {a.archivedAt ? <Banner tone="info" icon="archive" text="Archived. History is kept and new transactions cannot use this account." /> : null}
      <Card style={styles.hero}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={type.caption}>{isCard ? 'Outstanding (calculated)' : 'Calculated balance'}</Text>
          <Text style={[type.captionMedium, { color: a.connectionState === 'connected' ? colors.lime : a.connectionState === 'requires_attention' ? colors.warning : colors.grey }]}>
            {CONNECTION_STATE_LABEL[a.connectionState]}
          </Text>
        </View>
        <MoneyText value={a.displayBalance} style={type.money} countUp />
        {a.pending !== 0 ? <MoneyText value={a.pending} prefix="Pending, not included: " style={type.caption} tone="transfer" /> : null}
        {a.bankBalance !== null ? (
          <Text style={type.caption}>
            Bank-reported ({a.bankBalanceType ?? 'available'}): {money.format(isCard ? (-a.bankBalance as never) : a.bankBalance)}
            {a.bankBalanceAt ? ` · ${formatLocalDate(new Date(a.bankBalanceAt).toISOString().slice(0, 10) as never)}` : ''}
          </Text>
        ) : null}
        {isCard && a.availableCredit !== null ? (
          <Text style={type.caption}>Available credit (separate from assets): {money.format(a.availableCredit)}</Text>
        ) : null}
        <Text style={[type.caption, { color: recon.tone === 'warning' ? colors.warning : colors.grey }]}>{recon.label}</Text>
        <Text style={type.caption}>
          Opening {isCard ? 'outstanding' : 'balance'} {money.format(isCard ? (-a.openingBalance as never) : a.openingBalance)} on {formatLocalDate(a.openingBalanceDate)}.
          {a.connectionState === 'connected' ? ' Synced via authorized connection.' : ' Calculated from your records, not read live from the bank.'}
        </Text>
        {a.connectionError ? <Banner tone="warning" text={a.connectionError} /> : null}
      </Card>
      <View style={styles.actions}>
        {!a.archivedAt ? <Button label="Add transaction" icon="plus" onPress={() => navigation.navigate('AddTransaction', { accountId: a.id })} style={{ flex: 1 }} /> : null}
        <Button label="Reconcile" variant="secondary" icon="scale" onPress={() => navigation.navigate('Reconcile', { accountId: a.id })} style={{ flex: 1 }} />
      </View>

      <SectionHeader title="Transactions" action="See all" onAction={() => navigation.navigate('MainTabs', { screen: 'Transactions', params: { filters: { accountIds: [a.id], label: a.name }, nonce: nextNonce() } })} />
      {recent.items.length === 0 ? <EmptyState icon="list-checks" title="No transactions yet" body="Transactions you record for this account appear here." /> : null}
      {recent.items.map((t) => (
        <TransactionRow key={t.id} item={t} showDate onPress={(tid) => navigation.navigate('TransactionDetails', { id: tid })} />
      ))}

      <SectionHeader title="Manage" />
      <Card>
        {!a.archivedAt ? <ListRow icon="file-up" title="Import statement (CSV)" detail="Map columns and preview rows for this account" onPress={() => navigation.navigate('ImportStatement', { accountId: a.id })} /> : null}
        <ListRow icon="pencil" title="Correct opening balance" detail="Records an auditable adjustment instead of rewriting history" onPress={() => setCorrecting(true)} />
        <ListRow icon={a.archivedAt ? 'archive-restore' : 'archive'} title={a.archivedAt ? 'Unarchive account' : 'Archive account'} onPress={() => (a.archivedAt ? void setArchived(false) : setArchiveOpen(true))} />
      </Card>
      {error ? <Banner tone="danger" text={error} /> : null}

      <BottomSheet visible={correcting} onClose={() => setCorrecting(false)} title="Correct opening balance" footer={<Button label="Record correction" onPress={fix.submit} loading={fix.busy} success={fix.success} />}>
        <Text style={type.body}>
          Enter what the opening {isCard ? 'outstanding' : 'balance'} on {formatLocalDate(a.openingBalanceDate)} should have been. Paisa keeps the original and adds a “Balance adjustment” for the difference; it is not counted as income or expense.
        </Text>
        <TextField label={`Correct opening ${isCard ? 'outstanding' : 'balance'} (₹)`} value={corrected} onChangeText={setCorrected} keyboardType="decimal-pad" error={fix.fieldErrors.amount} />
        {fix.formError ? <Banner tone="danger" text={fix.formError} /> : null}
      </BottomSheet>
      <Dialog
        visible={archiveOpen}
        title="Archive this account?"
        body={a.calculated !== 0 ? `It still has a calculated ${isCard ? 'outstanding' : 'balance'} of ${money.format(a.displayBalance)}, which keeps counting in your totals. You can unarchive it later.` : 'History is kept. You can unarchive it later.'}
        confirmLabel="Archive"
        loading={busy}
        onCancel={() => setArchiveOpen(false)}
        onConfirm={() => void setArchived(true)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  hero: { gap: space.sm, padding: space.xl },
  actions: { flexDirection: 'row', gap: space.md },
});
