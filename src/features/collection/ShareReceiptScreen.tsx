import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { paisaAndroid, type NativeSharePayload } from '../../../modules/paisa-android';
import { parseReceiptText, validateSharePayload } from '../../domain/connectivity/receiptParser';
import { formatLocalDate, type LocalDate } from '../../domain/dates/localDate';
import { formatPaise, parsePaise, paiseToInput } from '../../domain/money/paise';
import type { TxStatus } from '../../domain/transactions/transaction';
import {
  Banner,
  Button,
  Card,
  colors,
  DateField,
  Dialog,
  Screen,
  ScreenHeader,
  SelectField,
  SkeletonRows,
  space,
  TextField,
  type,
} from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices, useSession } from '../../app/state/session';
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
export function ShareReceiptScreen(props: AppScreen<'ShareReceipt'>) {
  // A second share while this screen is open starts again from a clean form.
  return <ShareReceipt key={props.route.params?.receivedAt ?? 0} {...props} />;
}

function ShareReceipt({ navigation }: AppScreen<'ShareReceipt'>) {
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
  /** A payment already in the books that this receipt seems to describe. */
  const [recorded, setRecorded] = useState<Awaited<ReturnType<typeof services.pending.findRecorded>>>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [parsedStatus, setParsedStatus] = useState<TxStatus>('unknown');
  const saving = useRef(false);
  const [ambiguousAmount, setAmbiguousAmount] = useState(false);
  const [confidence, setConfidence] = useState(0);
  const [accountHint, setAccountHint] = useState<string | null>(null);
  const [appName, setAppName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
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
        } else if (pending.kind === 'pdf' && pending.fileUri) {
          const pdf = await paisaAndroid.extractPdfText(pending.fileUri, null);
          if (pdf.status !== 'ok') {
            setError('Could not read this PDF. Share a screenshot of the receipt instead.');
            return;
          }
          text = pdf.text;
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
        // Anything captured since the app was last open has to be in the books before we compare.
        const userId = useSession.getState().vault?.userId;
        await services.reminders.drainNativeNotifications((item) => services.ingestion.ingestObservation(item), { userId }).catch(() => undefined);
        if (parsed.amountPaise && !parsed.ambiguousAmount && parsed.direction) {
          const found = await services.pending.findRecorded({
            amount: parsed.amountPaise,
            direction: parsed.direction,
            localDate: parsed.localDate ?? services.summaries.today(),
            reference: parsed.reference,
          });
          if (alive) setRecorded(found);
        }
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
  // With a single account there is nothing to ask; an explicit "Unassigned" ('') still wins.
  const chosenAccountId = accountId ?? (accounts.length === 1 ? accounts[0]!.id : null);
  const isNonCompleted = parsedStatus === 'pending' || parsedStatus === 'failed' || parsedStatus === 'reversed';

  /**
   * Save, then report exactly what the ingestion pipeline persisted:
   *  - status is the receipt's own; approving an `unknown` receipt marks it completed. Parser confidence
   *    never changes status.
   *  - without an identifiable account the receipt is kept as evidence and listed as Unassigned in
   *    Transactions, where picking an account posts it once.
   *  - the pending share is cleared only after ingestion succeeded.
   */
  const handleSave = async () => {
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
    // Approving is the user saying it went through.
    const saveStatus: TxStatus = parsedStatus === 'unknown' ? 'completed' : parsedStatus;
    try {
      const res = await services.ingestion.ingestObservation({
        source: 'share_intent',
        rawText: rawText || `${direction === 'debit' ? 'Paid' : 'Received'} ${formatPaise(amt.value)} ${merchant} ${reference}`.trim(),
        localDate: receiptDate,
        accountId: chosenAccountId || null,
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
          // A receipt that says it has not gone through must not be ticked as completed.
          if (!categoryId) {
            if (saveStatus === 'completed') {
              const kept = await services.pending.record({ id: out.transactionId, kind: 'tx' }, { amount: amt.value, accountId: out.accountId, targetType: direction === 'credit' ? 'income' : 'expense', categoryId: null, counterpartyAccountId: null });
              if (!kept.ok) classifyError = kept.error.message;
            }
          } else {
            const c = await services.ingestion.classifyTransaction({ transactionId: out.transactionId, targetType: direction === 'credit' ? 'income' : 'expense', categoryId });
            if (!c.ok) classifyError = c.error.message;
          }
          next = { kind: 'saved', transactionId: out.transactionId, accountName: accounts.find((x) => x.id === out.accountId)?.name ?? null, classifyError };
          break;
        }
        case 'matched_existing':
          // Refused when it is already classified, which is fine: nothing was asked to change then.
          if (categoryId) await services.ingestion.classifyTransaction({ transactionId: out.transactionId, targetType: direction === 'credit' ? 'income' : 'expense', categoryId });
          next = { kind: 'linked_existing', transactionId: out.transactionId, statusUpdated: out.statusUpdated };
          break;
        case 'duplicate_ignored':
          next = { kind: 'duplicate' };
          break;
        case 'needs_review_ambiguous_account':
          await services.pending.record({ id: out.evidenceId, kind: 'evidence' }, { amount: amt.value, accountId: null, targetType: 'expense', categoryId: null, counterpartyAccountId: null });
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
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this receipt.');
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
    const toPending = () => navigation.replace('MainTabs', { screen: 'Pending' });
    const view: { title: string; body: string; action: { label: string; onPress: () => void } } = (() => {
      switch (outcome.kind) {
        case 'saved':
          return {
            title: outcome.classifyError ? 'Saved, but not classified' : 'Receipt saved',
            body: outcome.classifyError
              ? `Saved to ${outcome.accountName ?? 'your account'}, but the category was not applied: ${outcome.classifyError} It is waiting in Pending.`
              : categoryId
                ? `Saved to ${outcome.accountName ?? 'your account'}. You will see it in Transactions.`
                : `Saved to ${outcome.accountName ?? 'your account'}. Add its category in Pending.`,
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
            body: 'Saved, but no account matched, so it is not in any balance yet. Pick the account and category in Pending.',
            action: { label: 'Open Pending', onPress: toPending },
          };
        case 'saved_possible_duplicate':
          return {
            title: 'Saved — check for a duplicate',
            body: `Saved, but it looks like ${outcome.candidateCount === 1 ? 'a transaction' : `${outcome.candidateCount} transactions`} you already have, so it was not added twice. Tick or cross it in Pending.`,
            action: { label: 'Open Pending', onPress: toPending },
          };
        case 'saved_evidence_only':
          return {
            title: 'Kept, not added',
            body: 'The receipt was kept, but it could not be turned into a transaction. You can find it in Transactions.',
            action: { label: 'Done', onPress: navigation.goBack },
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
  if (recorded) {
    const done = async () => {
      await paisaAndroid.clearPendingShare().catch(() => undefined);
    };
    return (
      <Screen
        footer={
          <View style={{ gap: space.sm }}>
            <Button
              label={recorded.waiting ? 'Add details in Pending' : 'Open transaction'}
              icon="arrow-right"
              onPress={() =>
                void done().then(() =>
                  recorded.waiting ? navigation.replace('MainTabs', { screen: 'Pending' }) : navigation.replace('TransactionDetails', { id: recorded.id }),
                )
              }
            />
            <Button label="It is a different payment" variant="secondary" onPress={() => setRecorded(null)} />
            <Button label="Close" variant="ghost" onPress={() => void done().then(() => navigation.goBack())} />
          </View>
        }
      >
        <ScreenHeader title="Shared receipt" onBack={navigation.goBack} />
        <Card>
          <Text style={type.cardTitle}>Already recorded</Text>
          <Text style={[type.body, { color: colors.grey, marginTop: space.sm }]}>
            {formatPaise(recorded.amount)} · {recorded.description} · {formatLocalDate(recorded.localDate)}
            {recorded.waiting ? '. Its details are still waiting in Pending.' : '. Nothing new was added.'}
          </Text>
        </Card>
      </Screen>
    );
  }
  if (error && !payload) {
    return (
      <Screen>
        <ScreenHeader title="Shared receipt" onBack={navigation.goBack} />
        <Banner tone="danger" text={error} />
        <Button label="Close" variant="secondary" onPress={() => void handleDiscard()} />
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
            ? 'More than one amount on this receipt. Enter the one you paid, then check the date and direction.'
            : !direction
              ? 'Could not tell whether money went out or came in. Choose the direction before approving.'
              : 'Some of this receipt was hard to read. Check the amount, date and direction.',
        }
      : {
          tone: 'info',
          icon: 'info',
          text: 'Check the details, then approve.',
        };

  return (
    <Screen
      footer={
        <View style={{ gap: space.sm }}>
          {error ? <Banner tone="danger" text={error} /> : null}
          <View style={{ flexDirection: 'row', gap: space.md }}>
            <Button label="Discard" icon="x" variant="secondary" onPress={() => setConfirmDiscard(true)} disabled={busy} style={{ flex: 1 }} />
            <Button label="Approve" icon="check" onPress={() => void handleSave()} loading={busy} style={{ flex: 1 }} />
          </View>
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
        <SelectField
          label="Account"
          value={chosenAccountId}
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
            { value: '', label: 'Later — keep in Pending' },
            ...categories.map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
      </Card>
      <Dialog
        visible={confirmDiscard}
        destructive
        title="Discard this receipt?"
        body="Nothing will be recorded from it."
        confirmLabel="Yes, discard"
        onCancel={() => setConfirmDiscard(false)}
        onConfirm={() => void handleDiscard()}
      />
    </Screen>
  );
}
