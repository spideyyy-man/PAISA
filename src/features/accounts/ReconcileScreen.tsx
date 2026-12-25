import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { displayBalance } from '../../domain/accounts/account';
import { formatLocalDate, type LocalDate } from '../../domain/dates/localDate';
import type { AppError } from '../../domain/errors';
import { negatePaise, parsePaise } from '../../domain/money/paise';
import type { ReconciliationView } from '../../application/use-cases/reconciliation';
import { err, type Result } from '../../shared/result';
import {
  amountEcho, Banner, BottomSheet, Button, Card, colors, DateField, Dialog, EmptyState, ErrorState, ListRow, MoneyText, Screen, ScreenHeader,
  SectionHeader, SelectField, SkeletonRows, space, TextField, type, useMoney,
} from '../../design-system';
import { nextNonce, type AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';
import { formatInstant } from '../shared/formatInstant';
import { moneyError } from '../shared/moneyError';

/** Where a reported balance came from, in the user's words. */
const BALANCE_SOURCE: Record<string, string> = { sms: 'a bank SMS', notification: 'an app alert', share_intent: 'a shared receipt', account_aggregator: 'your bank connection', csv_import: 'a statement' };

/** S43 / P-31. Compares statement balance on a date with Paisa's calculated balance and resolves differences auditably. */
export function ReconcileScreen({ navigation, route }: AppScreen<'Reconcile'>) {
  const services = useServices();
  const money = useMoney();
  const [accountId, setAccountId] = useState<string | null>(route.params?.accountId ?? null);
  const [statementDate, setStatementDate] = useState<LocalDate>(() => services.summaries.today());
  const [balanceText, setBalanceText] = useState('');
  const [balanceType, setBalanceType] = useState<'statement' | 'available' | 'ledger'>('statement');
  const [note, setNote] = useState('');
  const [lastResult, setLastResult] = useState<ReconciliationView | null>(null);
  /** Said after a difference is closed, because its card disappears. */
  const [resolved, setResolved] = useState<string | null>(null);

  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState<(ReconciliationView & { accountName: string }) | null>(null);
  const [acceptNote, setAcceptNote] = useState('');
  /** The difference being compared again, so only its own button spins. */
  const [checkingId, setCheckingId] = useState<string | null>(null);
  /** An older open difference opened from Recent checks. */
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [resolveBusy, setResolveBusy] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const { state, refetch, reload } = useQuery(
    async () => {
      const accountsRes = await services.accounts.listWithBalances();
      const openDiffs = await services.reconciliation.openDifferences();
      const targetId = accountId ?? (accountsRes.ok ? accountsRes.value.accounts[0]?.id ?? null : null);
      const historyRes = targetId ? await services.reconciliation.history(targetId) : null;
      const [counts, unclassified] = await Promise.all([services.catalog.reviewCounts(), services.ingestion.listUnclassified(200)]);
      return {
        targetId,
        accountsRes,
        openDiffs,
        history: historyRes?.ok ? historyRes.value.records : [],
        lastReconciled: historyRes?.ok ? historyRes.value.lastReconciled : null,
        unmatched: counts.unmatchedEvidence + counts.openDuplicates,
        unmatchedEvidence: counts.unmatchedEvidence,
        unclassified: unclassified.filter((t) => t.entries.some((e) => e.accountId === targetId)).length,
      };
    },
    ['accounts', 'transactions'],
  );
  // Not a query dependency: that would blank the page each time another account is picked.
  const firstRun = useRef(true);
  useEffect(() => {
    if (!firstRun.current) void reload();
    firstRun.current = false;
  }, [accountId, reload]);

  const activeAccounts = useMemo(() => (state.status === 'ready' && state.data.accountsRes.ok ? state.data.accountsRes.value.accounts : []), [state]);
  // An archived account is not offered here, so it is never compared behind an empty picker.
  const resolvedAccountId = accountId ? (activeAccounts.some((a) => a.id === accountId) ? accountId : null) : (activeAccounts[0]?.id ?? null);
  const selectedAccount = activeAccounts.find((a) => a.id === resolvedAccountId) ?? null;

  const checkAction = useCallback(async (): Promise<Result<ReconciliationView, AppError>> => {
    setLastResult(null);
    setResolved(null);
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

  /** False for the moment after picking another account, while the figures are still the old one's. */
  const current = state.status === 'ready' && state.data.targetId === resolvedAccountId;
  const history = current ? state.data.history : [];
  // One row per statement date: the newest check of that date comes first.
  const checks = history.filter((h, i) => history.findIndex((x) => x.statementDate === h.statementDate) === i);
  const lastReconciled = current ? state.data.lastReconciled : null;

  const checkSub = useSubmit(
    checkAction,
    (rec) => {
      setLastResult(rec);
      setResolveError(null);
      setBalanceText('');
      setNote('');
      refetch();
      // A matched account no longer needs today's reminder.
      void services.reminders.syncSchedule();
    },
    100,
  );

  async function resolve<T>(op: () => Promise<Result<T, AppError>>, done: (value: T) => void) {
    setResolveBusy(true);
    setResolveError(null);
    setResolved(null);
    try {
      const r = await op();
      if (r.ok) {
        done(r.value);
        refetch();
      } else setResolveError(r.error.message);
    } catch (e) {
      setResolveError(e instanceof Error ? e.message : 'Something went wrong. Nothing was saved.');
    } finally {
      setResolveBusy(false);
    }
  }

  const handleAdjust = async () => {
    if (!adjusting) return;
    await resolve(() => services.reconciliation.resolveWithAdjustment(adjusting.id), () => {
      setLastResult(null);
      setResolved('Adjustment recorded. The balance now matches your statement.');
    });
    setAdjusting(null);
  };

  const handleAccept = () => {
    if (!acceptingId) return;
    void resolve(
      () => services.reconciliation.acceptDifference(acceptingId, acceptNote),
      () => {
        setAcceptingId(null);
        setAcceptNote('');
        setLastResult(null);
        setResolved('Difference accepted.');
      },
    );
  };

  /** The same statement figure against the records as they are now, after a missing payment was added. */
  const checkAgain = async (d: ReconciliationView) => {
    setCheckingId(d.id);
    await resolve(
      () => services.reconciliation.reconcile({ accountId: d.accountId, statementDate: d.statementDate, statementBalance: d.displayStatement, balanceType: d.balanceType, note: d.note }),
      (rec) => {
        setLastResult(rec);
        void services.reminders.syncSchedule();
      },
    );
    setCheckingId(null);
  };

  if (state.status === 'loading') {
    return (
      <Screen>
        <ScreenHeader title="Reconcile balance" onBack={navigation.goBack} />
        <SkeletonRows count={5} />
      </Screen>
    );
  }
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

  const { accounts, archived } = state.data.accountsRes.value;
  const lastName = [...accounts, ...archived].find((a) => a.id === lastResult?.accountId)?.name ?? 'Account';
  const overpaid = selectedAccount?.kind === 'credit_card' && selectedAccount.displayBalance < 0;
  const isCard = (id: string) => [...accounts, ...archived].some((a) => a.id === id && a.kind === 'credit_card');
  // The check just made comes first, so its result is not lost among other accounts.
  const openDiffs = [...state.data.openDiffs].sort((a, b) => Number(b.id === lastResult?.id) - Number(a.id === lastResult?.id));
  /** Open, but a newer statement date was checked since. An adjustment here would break that newer check. */
  const isOlder = (r: ReconciliationView) => r.status === 'difference_open' && !openDiffs.some((d) => d.id === r.id);
  const named = (r: ReconciliationView) => ({ ...r, accountName: selectedAccount?.name ?? '' });
  // An older statement that was only just checked or imported is still what the user came to look at.
  const justMade = checks.reduce<ReconciliationView | null>((last, r) => (last && last.createdAt >= r.createdAt ? last : r), null);
  const cards = justMade && isOlder(justMade) ? [named(justMade), ...openDiffs] : openDiffs;
  const lastIsOpen = cards.some((d) => d.id === lastResult?.id);
  // "Check again" stores a new record, but the figure still came from the statement or the bank.
  const typedByUser = (r: ReconciliationView) =>
    !history.some((x) => (x.importBatchId !== null || x.source !== 'manual') && x.statementDate === r.statementDate && x.statementBalance === r.statementBalance);

  const difference = (d: ReconciliationView & { accountName: string }) => (
    <>
      <Text style={type.cardTitle}>
        {d.accountName} · {formatLocalDate(d.statementDate)}
      </Text>
      <View style={styles.diffRow}>
        <Text style={[type.caption, styles.shrink]}>Statement</Text>
        <MoneyText value={d.displayStatement} />
      </View>
      <View style={styles.diffRow}>
        <Text style={[type.caption, styles.shrink]}>Calculated in Paisa</Text>
        <MoneyText value={d.displayCalculated} />
      </View>
      <View style={styles.diffRow}>
        <Text style={[type.captionMedium, styles.shrink]}>Difference</Text>
        <MoneyText value={d.displayDifference} sign="always" tone="warning" />
      </View>
      <Text style={type.caption}>
        {d.displayDifference > 0
          ? isCard(d.accountId) ? 'Your statement shows less owed than Paisa.' : 'Your statement shows more money than Paisa.'
          : isCard(d.accountId) ? 'Your statement shows more owed than Paisa.' : 'Your statement shows less money than Paisa.'}
      </Text>
      {isOlder(d) ? <Text style={type.caption}>You have checked a newer date since, so this one cannot be adjusted.</Text> : null}
      <View style={styles.actions}>
        {isOlder(d) ? null : <Button label="Record adjustment" onPress={() => setAdjusting(d)} disabled={resolveBusy} style={styles.btn} />}
        <Button
          label="Accept with note"
          variant="secondary"
          onPress={() => {
            setAcceptingId(d.id);
            setAcceptNote('');
            setResolveError(null);
          }}
          disabled={resolveBusy}
          style={styles.btn}
        />
      </View>
      <Text style={type.caption}>These figures are from your last check. After adding or fixing a transaction, check again.</Text>
      <Button label="Check again" variant="secondary" icon="refresh-cw" onPress={() => void checkAgain(d)} loading={checkingId === d.id} disabled={resolveBusy} />
      <Button
        label="Check or correct transactions"
        variant="ghost"
        onPress={() => navigation.popTo('MainTabs', { screen: 'Transactions', params: { filters: { accountIds: [d.accountId], label: d.accountName }, nonce: nextNonce() } })}
      />
    </>
  );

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
          error={checkSub.fieldErrors.accountId}
          options={activeAccounts.map((a) => ({ value: a.id, label: a.name, icon: a.kind === 'credit_card' ? 'credit-card' : 'landmark' }))}
          onChange={(id) => {
            setAccountId(id);
            setLastResult(null);
            setResolved(null);
            setBalanceText('');
            setNote('');
            setResolveError(null);
            setOpenedId(null);
            checkSub.reset();
          }}
        />
        {selectedAccount ? (
          <View style={styles.diffRow}>
            <Text style={[type.caption, styles.shrink]}>{overpaid ? 'Card credit in Paisa today' : 'Calculated in Paisa today'}</Text>
            <MoneyText value={overpaid ? negatePaise(selectedAccount.displayBalance) : selectedAccount.displayBalance} />
          </View>
        ) : null}
        {selectedAccount && selectedAccount.pending !== 0 ? (
          <View style={styles.diffRow}>
            <Text style={[type.caption, styles.shrink]}>Pending (not in calculated)</Text>
            <MoneyText value={displayBalance(selectedAccount.kind, selectedAccount.pending)} tone="transfer" />
          </View>
        ) : null}
        {selectedAccount && selectedAccount.bankBalance !== null ? (
          <View style={styles.diffRow}>
            <Text style={[type.caption, { flex: 1 }]}>
              Reported {selectedAccount.bankBalanceType ?? 'available'} balance ·{' '}
              {selectedAccount.bankBalanceSource === 'user_entered' ? 'entered by you, not verified' : `from ${BALANCE_SOURCE[selectedAccount.bankBalanceSource ?? ''] ?? 'your bank'}`}
              {selectedAccount.bankBalanceAt ? ` · as of ${formatInstant(selectedAccount.bankBalanceAt)}` : ''}
            </Text>
            <Text style={type.captionMedium}>{money.format(displayBalance(selectedAccount.kind, selectedAccount.bankBalance))}</Text>
          </View>
        ) : null}
        {current ? (
          <>
            <Text style={[type.caption, lastReconciled?.stale && { color: colors.warning }]}>
              {lastReconciled ? `Last reconciled ${formatLocalDate(lastReconciled.statementDate)} at ${money.format(lastReconciled.displayStatement)}${lastReconciled.stale ? '. Records up to that date have changed since, so check it again.' : ''}` : 'Not reconciled yet'}
            </Text>
            <Text style={type.caption}>{state.data.unclassified} unclassified on this account</Text>
          </>
        ) : null}
        {state.data.unmatched > 0 ? (
          <Button
            label={`See ${state.data.unmatched} unmatched items`}
            variant="ghost"
            onPress={() => navigation.navigate(state.data.unmatchedEvidence > 0 ? 'UnmatchedReview' : 'DuplicateReview')}
          />
        ) : null}
        <Button label="Add a missing transaction" variant="ghost" onPress={() => navigation.navigate('AddTransaction', { accountId: resolvedAccountId ?? undefined })} />
        <DateField label="Statement date" value={statementDate} onChange={setStatementDate} maximumDate={services.summaries.today()} error={checkSub.fieldErrors.statementDate} />
        <TextField
          label={selectedAccount?.kind === 'credit_card' ? 'Statement balance / card outstanding (₹)' : 'Statement balance (₹)'}
          value={balanceText}
          onChangeText={setBalanceText}
          // 'numeric' asks Android for a minus key; 'decimal-pad' does not.
          keyboardType="numeric"
          error={checkSub.fieldErrors.statementBalance}
          helper={amountEcho(balanceText) ?? undefined}
        />
        <SelectField
          label="Balance type"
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
        <TextField label="Note (optional)" value={note} onChangeText={setNote} maxLength={200} />
        {checkSub.formError && Object.keys(checkSub.fieldErrors).length === 0 ? <Banner tone="danger" text={checkSub.formError} /> : null}
        <Button label="Compare balance" icon="scale" onPress={checkSub.submit} loading={checkSub.busy} failures={checkSub.failures} />
      </Card>

      {resolved ? <Banner tone="success" text={resolved} /> : null}

      {lastResult?.status === 'matched' ? (
        <Banner tone="success" text={`${lastName} matched to the rupee on ${formatLocalDate(lastResult.statementDate)}.`} />
      ) : null}

      {lastResult?.status === 'difference_open' ? (
        <View accessibilityLiveRegion="polite">
          <Banner
            tone="warning"
            text={`${lastName}: difference of ${money.format(lastResult.displayDifference, { sign: 'none' })} on ${formatLocalDate(lastResult.statementDate)}.${lastIsOpen ? ' Resolve it below.' : ''}`}
          />
        </View>
      ) : null}

      {resolveError && !acceptingId ? <Banner tone="danger" text={resolveError} /> : null}

      {cards.length > 0 ? (
        <>
          <SectionHeader title="Open balance differences" />
          {cards.map((d) => (
            <Card key={d.id} style={styles.diffCard}>
              {difference(d)}
            </Card>
          ))}
        </>
      ) : null}

      {checks.length > 0 ? (
        <>
          <SectionHeader title="Recent checks" />
          <Card>
            {checks.map((h, i) => {
              const canOpen = isOlder(h) && h.id !== justMade?.id;
              if (i >= 20 && h.status !== 'difference_open') return null;
              return (
                <View key={h.id}>
                  <ListRow
                    icon={h.status === 'matched' ? 'circle-check' : 'scale'}
                    iconColor={h.status === 'matched' ? colors.lime : h.status === 'difference_open' ? colors.warning : colors.grey}
                    title={formatLocalDate(h.statementDate)}
                    detail={
                      (typedByUser(h) ? 'Entered by you · ' : '') +
                      (h.status === 'matched'
                        ? 'Matched'
                        : h.status === 'resolved_with_adjustment'
                          ? 'Resolved with adjustment'
                          : h.status === 'difference_accepted'
                            ? `Accepted · ${h.note ?? ''}`
                            : `Difference open${canOpen ? (openedId === h.id ? '. Tap to hide' : '. Tap to review') : ''}`)
                    }
                    onPress={canOpen ? () => setOpenedId(openedId === h.id ? null : h.id) : undefined}
                    right={<MoneyText value={h.displayStatement} />}
                  />
                  {canOpen && openedId === h.id ? <View style={styles.diffCard}>{difference(named(h))}</View> : null}
                </View>
              );
            })}
          </Card>
        </>
      ) : null}

      <BottomSheet
        visible={!!acceptingId}
        busy={resolveBusy}
        onClose={() => setAcceptingId(null)}
        title="Accept difference"
        footer={<Button label="Save note & accept" onPress={handleAccept} loading={resolveBusy} disabled={!acceptNote.trim()} />}
      >
        <Text style={[type.body, { color: colors.grey }]}>
          Your transactions and calculated balance stay unchanged, and this note explains why the bank statement differed on that date.
        </Text>
        <TextField label="Reason" value={acceptNote} onChangeText={setAcceptNote} maxLength={200} placeholder="e.g. Uncleared cheque or bank interest posted next day" />
        {resolveError ? <Banner tone="danger" text={resolveError} /> : null}
      </BottomSheet>
      <Dialog
        visible={!!adjusting}
        title="Record this adjustment?"
        body={adjusting ? `Paisa changes the balance of ${adjusting.accountName} on ${formatLocalDate(adjusting.statementDate)} from ${money.format(adjusting.displayCalculated)} to ${money.format(adjusting.displayStatement)}. It is not income or expense, and it cannot be deleted later. Look for a missing or duplicate transaction first.` : undefined}
        confirmLabel="Record"
        loading={resolveBusy}
        onCancel={() => setAdjusting(null)}
        onConfirm={() => void handleAdjust()}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  formCard: { gap: space.md },
  diffCard: { gap: space.sm },
  diffRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', columnGap: space.md },
  shrink: { flexShrink: 1 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
  btn: { flexGrow: 1, flexBasis: 'auto' },
});
