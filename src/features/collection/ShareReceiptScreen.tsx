import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { paisaAndroid, type NativeSharePayload } from '../../../modules/paisa-android';
import { parseReceiptText, validateSharePayload } from '../../domain/connectivity/receiptParser';
import type { LocalDate } from '../../domain/dates/localDate';
import { formatPaise, parsePaise, paiseToInput } from '../../domain/money/paise';
import type { TxStatus } from '../../domain/transactions/transaction';
import {
  Banner,
  Button,
  Card,
  colors,
  DateField,
  ErrorState,
  Screen,
  ScreenHeader,
  SelectField,
  SkeletonRows,
  space,
  TextField,
  type,
} from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';

/** What was actually persisted; every screen message is derived from this, never from the form state. */
type Outcome =
  | { kind: 'saved'; transactionId: string; accountName: string | null; classifyError: string | null }
  | { kind: 'linked_existing'; transactionId: string; statusUpdated: boolean }
  | { kind: 'duplicate' }
  | { kind: 'saved_needs_account' }
  | { kind: 'saved_possible_duplicate'; candidateCount: number }
  | { kind: 'saved_evidence_only' };

/**
 * Share-to-Paisa: receipt & screenshot ingestion.
 *
 * One tap where possible. After we save a transaction the native `TransactionNotifier` posts the
 * local "Paisa — Transaction tracked" chime, so the user does not need to revisit a Review Centre.
 */
export function ShareReceiptScreen({ navigation }: AppScreen<'ShareReceipt'>) {
  const services = useServices();
  const today = services.summaries.today();
  const { state: accState } = useQuery(
    async () => ({
      accounts: (await unwrap(services.accounts.listWithBalances())).accounts,
      expenseCats: await services.catalog.listCategories('expense'),
      incomeCats: await services.catalog.listCategories('income'),
    }),
    ['accounts', 'categories'],
  );
  const [loading, setLoading] = useState(true);
  const [payload, setPayload] = useState<NativeSharePayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rawText, setRawText] = useState('');
  const [amountText, setAmountText] = useState('');
  const [receiptDate, setReceiptDate] = useState<LocalDate>(today);
  const [merchant, setMerchant] = useState('');
  const [reference, setReference] = useState('');
  // Unknown until the receipt says so or the user picks; never defaulted.
  const [direction, setDirection] = useState<'debit' | 'credit' | null>(null);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [parsedStatus, setParsedStatus] = useState<TxStatus>('unknown');
  /** Only for an `unknown` receipt: the user may state that it went through. Confidence never does. */
  const [userConfirmedCompleted, setUserConfirmedCompleted] = useState(false);
  const saving = useRef(false);
  const [ambiguousAmount, setAmbiguousAmount] = useState(false);
  const [confidence, setConfidence] = useState(0);
  const [accountHint, setAccountHint] = useState<string | null>(null);
  const [appName, setAppName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Confirmed outcome once we've ingested. Used by the "Done" footer to route the user onwards. */
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const pending = await paisaAndroid.getPendingShare();
        if (!alive) return;
        if (!pending) {
          setError('No shared receipt was found.');
          setLoading(false);
          return;
        }
        const check = validateSharePayload(pending);
        if (!check.ok) {
          setError(check.reason);
          await paisaAndroid.clearPendingShare();
          setLoading(false);
          return;
        }
        setPayload(pending);
        let text = pending.text ?? '';
        if (pending.kind === 'image' && pending.fileUri) {
          text = await paisaAndroid.recognizeTextFromImage(pending.fileUri);
        }
        if (!alive) return;
        setRawText(text);
        const parsed = parseReceiptText(text);
        // Several plausible amounts: the user types the paid amount instead of us picking one.
        if (parsed.amountPaise && !parsed.ambiguousAmount) setAmountText(paiseToInput(parsed.amountPaise));
        setReceiptDate(parsed.localDate ?? services.summaries.today());
        if (parsed.merchant) setMerchant(parsed.merchant);
        if (parsed.reference) setReference(parsed.reference);
        if (parsed.direction) setDirection(parsed.direction);
        setParsedStatus(parsed.status);
        setAmbiguousAmount(parsed.ambiguousAmount);
        setConfidence(parsed.confidence);
        setAccountHint(parsed.accountHintLast4);
        setAppName(parsed.paymentAppName);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'Could not read the shared receipt.');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [services]);

  const accounts = accState.status === 'ready' ? accState.data.accounts : [];
  const isNonCompleted = parsedStatus === 'pending' || parsedStatus === 'failed' || parsedStatus === 'reversed';

  /**
   * Save, then report exactly what the ingestion pipeline persisted:
   *  - status is the receipt's own (completed/pending/failed/reversed) or `unknown`; only the user can
   *    confirm an unknown receipt as completed. Parser confidence never changes status.
   *  - without an identifiable account the receipt is kept as evidence and listed as Unassigned in
   *    Transactions, where picking an account posts it once.
   *  - the pending share is cleared only after ingestion succeeded.
   */
  const handleSave = async (classifyNow: boolean) => {
    if (saving.current) return;
    const amt = parsePaise(amountText);
    if (!amt.ok || amt.value <= 0) {
      setError('Enter a valid amount.');
      return;
    }
    if (!direction) {
      setError('Choose whether money went out or came in.');
      return;
    }
    saving.current = true;
    setBusy(true);
    setError(null);
    const saveStatus: TxStatus = parsedStatus === 'unknown' && userConfirmedCompleted ? 'completed' : parsedStatus;
    try {
      const res = await services.ingestion.ingestObservation({
        source: 'share_intent',
        rawText: rawText || `${direction === 'debit' ? 'Paid' : 'Received'} ${formatPaise(amt.value)} ${merchant} ${reference}`.trim(),
        localDate: receiptDate,
        accountId: accountId || null,
        paymentAppName: appName,
        structured: {
          accountHintLast4: accountHint,
          amountPaise: amt.value,
          direction,
          status: saveStatus,
          reference: reference.trim() || null,
          merchant: merchant.trim() || null,
        },
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      const out = res.value;
      let next: Outcome;
      switch (out.kind) {
        case 'created_unclassified': {
          let classifyError: string | null = null;
          if (classifyNow && categoryId) {
            const c = await services.ingestion.classifyTransaction({ transactionId: out.transactionId, targetType: direction === 'credit' ? 'income' : 'expense', categoryId });
            if (!c.ok) classifyError = c.error.message;
          }
          next = { kind: 'saved', transactionId: out.transactionId, accountName: accounts.find((x) => x.id === out.accountId)?.name ?? null, classifyError };
          break;
        }
        case 'matched_existing':
          next = { kind: 'linked_existing', transactionId: out.transactionId, statusUpdated: out.statusUpdated };
          break;
        case 'duplicate_ignored':
          next = { kind: 'duplicate' };
          break;
        case 'needs_review_ambiguous_account':
          next = { kind: 'saved_needs_account' };
          break;
        case 'needs_review_candidates':
          next = { kind: 'saved_possible_duplicate', candidateCount: out.candidateCount };
          break;
        case 'parse_failed_needs_review':
          next = { kind: 'saved_evidence_only' };
          break;
      }
      await paisaAndroid.clearPendingShare().catch(() => undefined);
      setOutcome(next);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const handleDiscard = async () => {
    await paisaAndroid.clearPendingShare();
    navigation.goBack();
  };

  if (loading || accState.status === 'loading') return <Screen><SkeletonRows count={5} /></Screen>;
  if (outcome) {
    const toTransactions = () => navigation.replace('MainTabs', { screen: 'Transactions' });
    const view: { title: string; body: string; action: { label: string; onPress: () => void } } = (() => {
      switch (outcome.kind) {
        case 'saved':
          return {
            title: outcome.classifyError ? 'Saved, but not classified' : 'Receipt saved',
            body: outcome.classifyError
              ? `Saved to ${outcome.accountName ?? 'your account'}, but the category was not applied: ${outcome.classifyError} It stays Unclassified in Transactions.`
              : `Saved to ${outcome.accountName ?? 'your account'}. You will see it in Transactions.`,
            action: { label: 'Open transaction', onPress: () => navigation.replace('TransactionDetails', { id: outcome.transactionId }) },
          };
        case 'linked_existing':
          return {
            title: 'Already recorded',
            body: `This payment was already in Paisa, so nothing new was added. The receipt is attached to it${outcome.statusUpdated ? ' and its status was updated' : ''}.`,
            action: { label: 'Open transaction', onPress: () => navigation.replace('TransactionDetails', { id: outcome.transactionId }) },
          };
        case 'duplicate':
          return { title: 'Already saved', body: 'This receipt was already saved. Nothing new was added.', action: { label: 'Done', onPress: navigation.goBack } };
        case 'saved_needs_account':
          return {
            title: 'Saved — needs an account',
            body: 'Saved, but no account matched automatically, so it is not in any balance yet. It is listed as Unassigned at the top of Transactions. Pick an account from Transactions.',
            action: { label: 'Open Transactions', onPress: toTransactions },
          };
        case 'saved_possible_duplicate':
          return {
            title: 'Saved — check for a duplicate',
            body: `Saved, but it looks like ${outcome.candidateCount === 1 ? 'a transaction' : `${outcome.candidateCount} transactions`} you already have, so it was not added twice. Confirm it from the Unassigned list in Transactions.`,
            action: { label: 'Open Transactions', onPress: toTransactions },
          };
        case 'saved_evidence_only':
          return {
            title: 'Kept, not added',
            body: 'The receipt was kept, but it could not be turned into a transaction. It is listed as Unassigned in Transactions, where you can finish or ignore it.',
            action: { label: 'Open Transactions', onPress: toTransactions },
          };
      }
    })();
    return (
      <Screen footer={<Button label={view.action.label} icon={view.action.label === 'Done' ? 'check' : 'arrow-right'} onPress={view.action.onPress} />}>
        <ScreenHeader title="Shared receipt" onBack={navigation.goBack} />
        <Card>
          <Text style={type.cardTitle}>{view.title}</Text>
          <Text style={[type.body, { color: colors.grey, marginTop: space.sm }]}>{view.body}</Text>
        </Card>
      </Screen>
    );
  }
  if (error && !payload) {
    return (
      <Screen>
        <ScreenHeader title="Shared receipt" onBack={navigation.goBack} />
        <ErrorState message={error} onRetry={() => void handleDiscard()} />
      </Screen>
    );
  }

  const categories = accState.status === 'ready' ? (direction === 'credit' ? accState.data.incomeCats : accState.data.expenseCats) : [];

  const bannerProps: { tone: 'info' | 'warning' | 'danger'; icon: 'info' | 'triangle-alert'; text: string } = isNonCompleted
    ? {
        tone: parsedStatus === 'failed' ? 'danger' : 'warning',
        icon: 'triangle-alert',
        text: `Receipt status appears ${parsedStatus}. Non-completed items do not change confirmed balances.`,
      }
    : ambiguousAmount || confidence < 70 || !direction
      ? {
          tone: 'warning',
          icon: 'triangle-alert',
          text: ambiguousAmount
            ? `Multiple amounts or uncertain text detected (${confidence}% confidence). Enter the amount that was paid, and check the date and direction.`
            : !direction
              ? 'Could not tell whether money went out or came in. Choose the direction before saving.'
              : `Multiple amounts or uncertain text detected (${confidence}% confidence). Verify the amount, date, and direction.`,
        }
      : {
          tone: 'info',
          icon: 'info',
          text: `Extracted with ${confidence}% confidence. Confirm the date and details below, then save.`,
        };

  return (
    <Screen
      footer={
        <View style={{ gap: space.sm }}>
          <Button label={categoryId ? 'Save & classify' : 'Save receipt'} icon="check" onPress={() => void handleSave(true)} loading={busy} />
          <Button label="Skip for now (no category)" variant="secondary" onPress={() => void handleSave(false)} disabled={busy} />
          <Button label="Discard" variant="ghost" onPress={() => void handleDiscard()} disabled={busy} />
        </View>
      }
    >
      {/* Back keeps the pending receipt; only the Discard button removes it. */}
      <ScreenHeader title="Shared receipt" onBack={navigation.goBack} />
      <Banner tone={bannerProps.tone} icon={bannerProps.icon} text={bannerProps.text} />
      <Card style={{ gap: space.md }}>
        <SelectField
          label="Direction"
          value={direction}
          placeholder="Choose — money out or in?"
          onChange={setDirection}
          options={[
            { value: 'debit', label: 'Money out (Debit)' },
            { value: 'credit', label: 'Money in (Credit)' },
          ]}
        />
        <TextField label="Amount (₹)" value={amountText} onChangeText={setAmountText} keyboardType="decimal-pad" />
        <DateField label="Receipt date" value={receiptDate} onChange={setReceiptDate} maximumDate={today} />
        <TextField label="Merchant / Payee" value={merchant} onChangeText={setMerchant} maxLength={60} />
        <TextField label="UTR / Reference (optional)" value={reference} onChangeText={setReference} maxLength={64} />
        {parsedStatus === 'unknown' ? (
          <SelectField
            label="Did this payment go through?"
            value={userConfirmedCompleted ? 'yes' : 'unsure'}
            onChange={(v) => setUserConfirmedCompleted(v === 'yes')}
            options={[
              { value: 'unsure', label: 'Not sure — keep it unconfirmed' },
              { value: 'yes', label: 'Yes, it was completed' },
            ]}
          />
        ) : null}
        <SelectField
          label="Account"
          value={accountId}
          onChange={setAccountId}
          options={[
            { value: '', label: 'Unassigned for now' },
            ...accounts.map((a) => ({ value: a.id, label: a.name })),
          ]}
        />
        <SelectField
          label="Category (optional)"
          value={categoryId}
          onChange={setCategoryId}
          options={[
            { value: '', label: 'Skip — leave unclassified' },
            ...categories.map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
      </Card>
      {rawText ? (
        <Card>
          <Text style={type.captionMedium}>Extracted receipt text</Text>
          <Text style={[type.caption, { color: colors.grey, marginTop: 4 }]} numberOfLines={6}>
            {rawText}
          </Text>
        </Card>
      ) : null}
      {error ? <Banner tone="danger" text={error} /> : null}
    </Screen>
  );
}
