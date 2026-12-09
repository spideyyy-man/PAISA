import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { formatLocalDate, toLocalDate, type LocalDate } from '../../domain/dates/localDate';
import type { AppError } from '../../domain/errors';
import { formatPaise, parsePaise } from '../../domain/money/paise';
import type { ReconciliationView } from '../../application/use-cases/reconciliation';
import { err, type Result } from '../../shared/result';
import {
  Banner, BottomSheet, Button, Card, colors, DateField, EmptyState, ErrorState, ListRow, MoneyText, Screen, ScreenHeader,
  SectionHeader, SelectField, SkeletonRows, space, TextField, type,
} from '../../design-system';
import { nextNonce, type AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';
import { moneyError } from '../shared/moneyError';

/** S43 / P-31. Compares statement balance on a date with Paisa's calculated balance and resolves differences auditably. */
export function ReconcileScreen({ navigation, route }: AppScreen<'Reconcile'>) {
  const services = useServices();
  const [accountId, setAccountId] = useState<string | null>(route.params?.accountId ?? null);
  const [statementDate, setStatementDate] = useState<LocalDate>(() => services.summaries.today());
  const [balanceText, setBalanceText] = useState('');
  const [balanceType, setBalanceType] = useState<'statement' | 'available' | 'ledger'>('statement');
  const [note, setNote] = useState('');
  const [lastResult, setLastResult] = useState<ReconciliationView | null>(null);

  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const [acceptNote, setAcceptNote] = useState('');
  const [resolveBusy, setResolveBusy] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const { state, refetch } = useQuery(
    async () => {
      const accountsRes = await services.accounts.listWithBalances();
      const openDiffs = await services.reconciliation.openDifferences();
      const targetId = accountId ?? (accountsRes.ok ? accountsRes.value.accounts[0]?.id ?? null : null);
      const historyRes = targetId ? await services.reconciliation.history(targetId) : null;
      const [counts, unclassified] = await Promise.all([services.catalog.reviewCounts(), services.ingestion.listUnclassified(200)]);
      return {
        accountsRes,
        openDiffs,
        history: historyRes?.ok ? historyRes.value.records : [],
        unmatched: counts.unmatchedEvidence + counts.openDuplicates,
        unclassified: unclassified.filter((t) => t.entries.some((e) => e.accountId === targetId)).length,
      };
    },
    ['accounts', 'transactions'],
    [accountId],
  );

  const activeAccounts = useMemo(() => (state.status === 'ready' && state.data.accountsRes.ok ? state.data.accountsRes.value.accounts : []), [state]);
  const resolvedAccountId = accountId ?? activeAccounts[0]?.id ?? null;
  const selectedAccount = activeAccounts.find((a) => a.id === resolvedAccountId) ?? null;

  const checkAction = useCallback(async (): Promise<Result<ReconciliationView, AppError>> => {
    if (!resolvedAccountId) return err({ code: 'validation', message: 'Choose an account.', fieldErrors: { accountId: 'Choose an account.' } });
    const parsed = parsePaise(balanceText || '', { allowNegative: true });
    if (!parsed.ok) return err({ code: 'validation', message: moneyError(parsed.error), fieldErrors: { statementBalance: moneyError(parsed.error) } });
    return services.reconciliation.reconcile({
      accountId: resolvedAccountId,
      statementDate,
      statementBalance: parsed.value,
      balanceType,
      note: note.trim() || null,
    });
  }, [balanceText, balanceType, note, resolvedAccountId, services.reconciliation, statementDate]);

  const lastReconciled = state.status === 'ready' ? state.data.history.find((h) => h.status !== 'difference_open') : undefined;

  const checkSub = useSubmit(
    checkAction,
    (rec) => {
      setLastResult(rec);
      setBalanceText('');
      setNote('');
      refetch();
      // A matched account no longer needs today's reminder.
      void services.reminders.syncSchedule();
    },
    100,
  );

  const handleAdjust = async (recordId: string) => {
    setResolveBusy(true);
    setResolveError(null);
    const r = await services.reconciliation.resolveWithAdjustment(recordId);
    setResolveBusy(false);
    if (!r.ok) setResolveError(r.error.message);
    else {
      setLastResult(null);
      refetch();
    }
  };

  const handleAccept = async () => {
    if (!acceptingId) return;
    setResolveBusy(true);
    setResolveError(null);
    const r = await services.reconciliation.acceptDifference(acceptingId, acceptNote);
    setResolveBusy(false);
    if (!r.ok) setResolveError(r.error.message);
    else {
      setAcceptingId(null);
      setAcceptNote('');
      setLastResult(null);
      refetch();
    }
  };

  if (state.status === 'loading') return <Screen><SkeletonRows count={5} /></Screen>;
  if (state.status === 'error') {
    return (
      <Screen>
        <ScreenHeader title="Reconcile balance" onBack={navigation.goBack} />
        <ErrorState message={state.message} onRetry={refetch} />
      </Screen>
    );
  }
  if (!state.data.accountsRes.ok) {
    return (
      <Screen>
        <ScreenHeader title="Reconcile balance" onBack={navigation.goBack} />
        <ErrorState message={state.data.accountsRes.error.message} onRetry={refetch} />
      </Screen>
    );
  }
  if (activeAccounts.length === 0) {
    return (
      <Screen>
        <ScreenHeader title="Reconcile balance" onBack={navigation.goBack} />
        <EmptyState icon="scale" title="No accounts yet" body="Add an account before comparing its calculated balance against a bank statement." action="Add account" onAction={() => navigation.navigate('AccountForm')} />
      </Screen>
    );
  }

  return (
    <Screen>
      <ScreenHeader title="Reconcile balance" onBack={navigation.goBack} />
      <Text style={[type.body, { color: colors.grey }]}>
        Enter the balance shown on your bank or card statement for a date. Paisa compares it with your calculated balance on that date.
      </Text>

      <Card style={styles.formCard}>
        <SelectField
          label="Account"
          value={resolvedAccountId}
          options={activeAccounts.map((a) => ({ value: a.id, label: a.name, icon: a.kind === 'credit_card' ? 'credit-card' : 'landmark' }))}
          onChange={(id) => {
            setAccountId(id);
            setLastResult(null);
          }}
        />
        {selectedAccount ? (
          <View style={styles.diffRow}>
            <Text style={type.caption}>Calculated in Paisa</Text>
            <MoneyText value={selectedAccount.displayBalance} />
          </View>
        ) : null}
        {selectedAccount && selectedAccount.pending !== 0 ? (
          <View style={styles.diffRow}>
            <Text style={type.caption}>Pending (not in calculated)</Text>
            <MoneyText value={selectedAccount.pending} tone="transfer" />
          </View>
        ) : null}
        {selectedAccount && selectedAccount.bankBalance !== null ? (
          <View style={styles.diffRow}>
            <Text style={[type.caption, { flex: 1 }]}>
              Reported {selectedAccount.bankBalanceType ?? 'available'} balance ·{' '}
              {selectedAccount.bankBalanceSource === 'user_entered' ? 'entered by you, not verified' : `from ${selectedAccount.bankBalanceSource ?? 'an observation'}`}
              {selectedAccount.bankBalanceAt ? ` · as of ${formatLocalDate(toLocalDate(selectedAccount.bankBalanceAt, -new Date().getTimezoneOffset()))}` : ''}
            </Text>
            <Text style={type.captionMedium}>{formatPaise(selectedAccount.bankBalance)}</Text>
          </View>
        ) : null}
        <Text style={type.caption}>
          {lastReconciled ? `Last reconciled ${formatLocalDate(lastReconciled.statementDate)} at ${formatPaise(lastReconciled.displayStatement)}` : 'Not reconciled yet'}
        </Text>
        <Text style={type.caption}>{state.data.unclassified} unclassified on this account</Text>
        {state.data.unmatched > 0 ? (
          <Button
            label={`See ${state.data.unmatched} unmatched items`}
            variant="ghost"
            onPress={() =>
              navigation.navigate('MainTabs', {
                screen: 'Transactions',
                params: { nonce: Date.now(), filters: { types: ['unclassified_incoming', 'unclassified_outgoing'], accountIds: resolvedAccountId ? [resolvedAccountId] : [], label: 'Unassigned on this account' } },
              })
            }
          />
        ) : null}
        <Button label="Add a missing transaction" variant="ghost" onPress={() => navigation.navigate('AddTransaction', { accountId: resolvedAccountId ?? undefined })} />
        <SelectField
          label="Balance type (manual entry is never marked bank-verified)"
          value={balanceType}
          onChange={setBalanceType}
          options={[
            { value: 'statement', label: 'Statement / closing balance' },
            { value: 'available', label: 'Available balance' },
            { value: 'ledger', label: 'Ledger / clear balance' },
          ]}
        />
        {selectedAccount?.bankBalanceType && balanceType !== 'statement' && selectedAccount.bankBalanceType !== balanceType ? (
          <Banner tone="warning" icon="triangle-alert" text={`Careful: your last observed bank balance was "${selectedAccount.bankBalanceType}", while you selected "${balanceType}". Available and ledger balances can differ due to pending holds.`} />
        ) : null}
        <DateField label="Statement date" value={statementDate} onChange={setStatementDate} maximumDate={services.summaries.today()} />
        <TextField
          label={selectedAccount?.kind === 'credit_card' ? 'Statement balance / card outstanding (₹)' : 'Statement balance (₹)'}
          value={balanceText}
          onChangeText={setBalanceText}
          keyboardType="decimal-pad"
          error={checkSub.fieldErrors.statementBalance ?? checkSub.fieldErrors.statementDate}
        />
        <TextField label="Note (optional)" value={note} onChangeText={setNote} maxLength={200} />
        {checkSub.formError ? <Banner tone="danger" text={checkSub.formError} /> : null}
        <Button label="Compare balance" icon="scale" onPress={checkSub.submit} loading={checkSub.busy} />
      </Card>

      {lastResult?.status === 'matched' ? (
        <Banner tone="info" icon="circle-check" text={`Matched to the rupee on ${formatLocalDate(lastResult.statementDate)}.`} />
      ) : null}

      {resolveError ? <Banner tone="danger" text={resolveError} /> : null}

      {state.data.openDiffs.length > 0 ? (
        <>
          <SectionHeader title="Open balance differences" />
          {state.data.openDiffs.map((d) => (
            <Card key={d.id} style={styles.diffCard}>
              <Text style={type.cardTitle}>
                {d.accountName} · {formatLocalDate(d.statementDate)}
              </Text>
              <View style={styles.diffRow}>
                <Text style={type.caption}>Statement</Text>
                <MoneyText value={d.displayStatement} />
              </View>
              <View style={styles.diffRow}>
                <Text style={type.caption}>Calculated in Paisa</Text>
                <MoneyText value={d.displayCalculated} />
              </View>
              <View style={styles.diffRow}>
                <Text style={type.captionMedium}>Difference</Text>
                <MoneyText value={d.displayDifference} sign="always" tone={d.displayDifference >= 0 ? 'income' : 'expense'} />
              </View>
              <View style={styles.actions}>
                <Button label="Record adjustment" onPress={() => void handleAdjust(d.id)} loading={resolveBusy} style={styles.btn} />
                <Button
                  label="Accept with note"
                  variant="secondary"
                  onPress={() => {
                    setAcceptingId(d.id);
                    setAcceptNote('');
                  }}
                  disabled={resolveBusy}
                  style={styles.btn}
                />
              </View>
              <Button
                label="Check or correct transactions"
                variant="ghost"
                onPress={() => navigation.navigate('MainTabs', { screen: 'Transactions', params: { filters: { accountIds: [d.accountId], label: d.accountName }, nonce: nextNonce() } })}
              />
            </Card>
          ))}
        </>
      ) : null}

      {state.data.history.length > 0 ? (
        <>
          <SectionHeader title="Recent checks" />
          <Card>
            {state.data.history.map((h) => (
              <ListRow
                key={h.id}
                icon={h.status === 'matched' ? 'circle-check' : 'scale'}
                title={formatLocalDate(h.statementDate)}
                detail={
                  (h.source === 'manual' ? 'Entered by you · ' : '') +
                  (h.status === 'matched'
                    ? 'Matched'
                    : h.status === 'resolved_with_adjustment'
                      ? 'Resolved with adjustment'
                      : h.status === 'difference_accepted'
                        ? `Accepted · ${h.note ?? ''}`
                        : 'Difference open')
                }
                right={<MoneyText value={h.displayStatement} />}
              />
            ))}
          </Card>
        </>
      ) : null}

      <BottomSheet
        visible={!!acceptingId}
        onClose={() => setAcceptingId(null)}
        title="Accept difference"
        footer={<Button label="Save note & accept" onPress={() => void handleAccept()} loading={resolveBusy} disabled={!acceptNote.trim()} />}
      >
        <Text style={[type.body, { color: colors.grey }]}>
          Your transactions and calculated balance stay unchanged, and this note explains why the bank statement differed on that date.
        </Text>
        <TextField label="Reason" value={acceptNote} onChangeText={setAcceptNote} maxLength={200} placeholder="e.g. Uncleared cheque or bank interest posted next day" />
      </BottomSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  formCard: { gap: space.md },
  diffCard: { gap: space.sm },
  diffRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  actions: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
  btn: { flex: 1 },
});
