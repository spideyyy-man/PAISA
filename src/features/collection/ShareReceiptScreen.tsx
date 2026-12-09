import { useEffect, useState } from 'react';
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

type Outcome =
  | { kind: 'saved'; transactionId: string }
  | { kind: 'duplicate'; message: string }
  | { kind: 'saved_needs_account' }
  | { kind: 'parse_failed' };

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
  const [direction, setDirection] = useState<'debit' | 'credit'>('debit');
  const [accountId, setAccountId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [parsedStatus, setParsedStatus] = useState<TxStatus>('unknown');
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
        if (parsed.amountPaise) setAmountText(paiseToInput(parsed.amountPaise));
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

  const isNonCompleted = parsedStatus === 'pending' || parsedStatus === 'failed' || parsedStatus === 'reversed';

  /**
   * One-tap save:
   *  - If amount + direction + confidence are good, status becomes 'completed' and it lands in the
   *    Transaction list directly (no intermediate "saved to review centre" step).
   *  - If amount/direction is unknown, we save as `unknown` evidence only — never a fake tx.
   *  - If an account is identifiable we always set it; otherwise the tx stays unassigned and shows
   *    up with the "Unassigned" badge in Transactions, where it can be assigned in one tap.
   */
  const handleSave = async (classifyNow: boolean) => {
    const amt = parsePaise(amountText);
    if (!amt.ok || amt.value <= 0) {
      setError('Enter a valid amount.');
      return;
    }
    setBusy(true);
    setError(null);
    const saveStatus: TxStatus = isNonCompleted
      ? parsedStatus // 'pending'/'failed'/'reversed' — never auto-complete
      : confidence >= 70 && !ambiguousAmount
        ? 'completed'
        : 'unknown';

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
      setBusy(false);
      setError(res.error.message);
      return;
    }
    const out = res.value;
    let parsedOutcome: Outcome;
    if (out.kind === 'created_unclassified' || out.kind === 'matched_existing') {
      if (classifyNow && categoryId) {
        await services.ingestion.classifyTransaction({
          transactionId: out.transactionId,
          targetType: direction === 'credit' ? 'income' : 'expense',
          categoryId,
        }).catch(() => undefined);
      }
      parsedOutcome = { kind: 'saved', transactionId: out.transactionId };
    } else if (out.kind === 'duplicate_ignored') {
      parsedOutcome = { kind: 'duplicate', message: 'This receipt was already saved. Nothing new was added.' };
    } else if (out.kind === 'needs_review_ambiguous_account') {
      parsedOutcome = { kind: 'saved_needs_account' };
    } else {
      parsedOutcome = { kind: 'parse_failed' };
    }
    await paisaAndroid.clearPendingShare();
    setBusy(false);
    setOutcome(parsedOutcome);
  };

  const handleDiscard = async () => {
    await paisaAndroid.clearPendingShare();
    navigation.goBack();
  };

  if (loading || accState.status === 'loading') return <Screen><SkeletonRows count={5} /></Screen>;
  if (outcome) {
    const action = (() => {
      switch (outcome.kind) {
        case 'saved':
          return (
            <Button
              label={accountId ? 'Open transaction' : 'Open unassigned transaction'}
              icon="arrow-right"
              onPress={() => {
                navigation.replace('TransactionDetails', { id: outcome.transactionId });
              }}
            />
          );
        case 'saved_needs_account':
          return (
            <Button
              label="Open Transactions list"
              icon="arrow-right"
              onPress={() => navigation.replace('MainTabs', { screen: 'Transactions' })}
            />
          );
        case 'duplicate':
          return (
            <Button label="Done" icon="check" onPress={navigation.goBack} />
          );
        case 'parse_failed':
        default:
          return <Button label="Done" icon="check" onPress={navigation.goBack} />;
      }
    })();
    const tail = (() => {
      switch (outcome.kind) {
        case 'saved':
          return accountId ? 'Saved. You will see it in Transactions.' : "Saved, but the account is unknown. It appears in Transactions with an 'Unassigned' badge until you pick an account.";
        case 'saved_needs_account':
          return 'Saved — but no account matched automatically. Pick an account from Transactions.';
        case 'duplicate':
          return outcome.message;
        case 'parse_failed':
        default:
          return 'Some details could not be read. Nothing was added yet.';
      }
    })();
    return (
      <Screen footer={action}>
        <ScreenHeader title="Shared receipt" onBack={navigation.goBack} />
        <Card>
          <Text style={type.cardTitle}>
            {outcome.kind === 'saved' ? 'Receipt saved' : outcome.kind === 'duplicate' ? 'Already saved' : outcome.kind === 'saved_needs_account' ? 'Saved — needs an account' : 'Saving failed'}
          </Text>
          <Text style={[type.body, { color: colors.grey, marginTop: space.sm }]}>{tail}</Text>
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

  const accounts = accState.status === 'ready' ? accState.data.accounts : [];
  const categories = accState.status === 'ready' ? (direction === 'credit' ? accState.data.incomeCats : accState.data.expenseCats) : [];

  const bannerProps: { tone: 'info' | 'warning' | 'danger'; icon: 'info' | 'triangle-alert'; text: string } = isNonCompleted
    ? {
        tone: parsedStatus === 'failed' ? 'danger' : 'warning',
        icon: 'triangle-alert',
        text: `Receipt status appears ${parsedStatus}. Non-completed items do not change confirmed balances.`,
      }
    : ambiguousAmount || confidence < 70
      ? {
          tone: 'warning',
          icon: 'triangle-alert',
          text: `Multiple amounts or uncertain text detected (${confidence}% confidence). Verify the amount, date, and direction.`,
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
