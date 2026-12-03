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

/** S-Share: Share-to-Paisa receipt & screenshot ingestion. Never auto-posts uncertain OCR as completed. */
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
  const [busy, setBusy] = useState(false);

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

  const handleSave = async (classifyNow: boolean) => {
    const amt = parsePaise(amountText);
    if (!amt.ok || amt.value <= 0) {
      setError('Enter a valid amount.');
      return;
    }
    setBusy(true);
    setError(null);
    const saveStatus: TxStatus = isNonCompleted
      ? parsedStatus
      : confidence >= 70 && !ambiguousAmount
        ? 'completed'
        : 'unknown';
    const res = await services.ingestion.ingestObservation({
      source: 'share_intent',
      rawText: rawText || `${direction === 'debit' ? 'Paid' : 'Received'} ${formatPaise(amt.value)} ${merchant} ${reference}`.trim(),
      localDate: receiptDate,
      accountId: accountId || null,
      structured: {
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
    if (classifyNow && categoryId && res.value.kind === 'created_unclassified') {
      await services.ingestion.classifyTransaction({
        transactionId: res.value.transactionId,
        targetType: direction === 'credit' ? 'income' : 'expense',
        categoryId,
      });
    }
    await paisaAndroid.clearPendingShare();
    setBusy(false);
    navigation.goBack();
  };

  const handleDiscard = async () => {
    await paisaAndroid.clearPendingShare();
    navigation.goBack();
  };

  if (loading || accState.status === 'loading') return <Screen><SkeletonRows count={5} /></Screen>;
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
        text: `Receipt status appears ${parsedStatus}. Verify before saving — non-completed items do not change confirmed balances.`,
      }
    : ambiguousAmount || confidence < 70
      ? {
          tone: 'warning',
          icon: 'triangle-alert',
          text: `Multiple amounts or uncertain text detected (${confidence}% confidence). Verify the amount, date, and direction carefully.`,
        }
      : {
          tone: 'info',
          icon: 'info',
          text: `Extracted with ${confidence}% confidence. Review the date and details below before saving.`,
        };

  return (
    <Screen
      footer={
        <View style={{ gap: space.sm }}>
          <Button label={categoryId ? 'Save & classify' : 'Save receipt'} icon="check" onPress={() => void handleSave(true)} loading={busy} />
          <Button label="Skip for now (classify later)" variant="secondary" onPress={() => void handleSave(false)} disabled={busy} />
          <Button label="Discard" variant="ghost" onPress={() => void handleDiscard()} disabled={busy} />
        </View>
      }
    >
      <ScreenHeader title="Shared receipt" onBack={() => void handleDiscard()} />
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
          label="Account (optional — leave blank to match by UTR)"
          value={accountId}
          onChange={setAccountId}
          options={[
            { value: '', label: 'Auto-match or decide in Review Centre' },
            ...accounts.map((a) => ({ value: a.id, label: a.name })),
          ]}
        />
        <SelectField
          label="Category (optional — or Skip for now)"
          value={categoryId}
          onChange={setCategoryId}
          options={[
            { value: '', label: 'Leave unclassified for Review Centre' },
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
