import { useEffect, useRef, useState } from 'react';
import { Image, Text, View } from 'react-native';
import { paisaAndroid, type NativeSharePayload } from '../../../modules/paisa-android';
import { statusText } from '../../domain/connectivity/observationParsers';
import { parseReceiptText, validateSharePayload } from '../../domain/connectivity/receiptParser';
import { formatLocalDate, type LocalDate } from '../../domain/dates/localDate';
import { formatPaise, parsePaise, paiseToInput } from '../../domain/money/paise';
import { normalizeReference, TX_STATUS_LABEL, type TxStatus } from '../../domain/transactions/transaction';
import {
  AmountInput,
  Banner,
  Button,
  Card,
  colors,
  DateField,
  Dialog,
  ErrorState,
  radius,
  Screen,
  ScreenHeader,
  Segmented,
  SelectField,
  SkeletonRows,
  space,
  TextField,
  type,
  type SelectOption,
  useMoney,
} from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices, useSession } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { moneyError } from '../shared/moneyError';
import { useDiscardGuard } from '../shared/useDiscardGuard';

/** What was actually persisted; every screen message is derived from this, never from the form state. */
type Outcome =
  | { kind: 'saved'; transactionId: string; accountName: string | null; classifyError: string | null }
  /** `recordedAs` is set when the receipt says failed or reversed and the payment is not. */
  | { kind: 'linked_existing'; transactionId: string; statusUpdated: boolean; waiting: boolean; recordedAs: TxStatus | null }
  | { kind: 'duplicate' }
  | { kind: 'saved_needs_account' }
  | { kind: 'saved_possible_duplicate'; candidateCount: number }
  | { kind: 'saved_evidence_only' }
  /** Saved with a status that never counts, so it is not in Pending either. */
  | { kind: 'saved_not_done'; status: 'failed' | 'reversed'; transactionId: string | null; classifyError: string | null };

const isNotDone = (s: TxStatus) => s === 'pending' || s === 'failed' || s === 'reversed';
const PDF_ERROR = 'Could not read this PDF. Share a screenshot of the receipt instead.';

type Services = ReturnType<typeof useServices>;

/** `attachTo` is the account of the payment with this receipt's reference: the same payment, so the receipt can be added to it. */
async function findRecorded(services: Services, seen: Parameters<Services['pending']['findRecorded']>[0]) {
  const found = await services.pending.findRecorded(seen);
  if (!found) return null;
  // A captured payment with no account yet is not a transaction.
  const tx = found.exact ? await services.transactions.details(found.id) : null;
  const side = tx?.ok ? tx.value.accounts.find((a) => a.amount > 0 === (seen.direction === 'credit')) : undefined;
  return { ...found, attachTo: side?.id ?? null };
}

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
  const money = useMoney();
  const { state: accState, refetch } = useQuery(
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
  const [recorded, setRecorded] = useState<Awaited<ReturnType<typeof findRecorded>>>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  /** What the receipt says; the user can correct it. */
  const [status, setStatus] = useState<TxStatus>('unknown');
  const [parsed, setParsed] = useState(() => parseReceiptText(''));
  /** The payment the user said is a different one; changing its amount, direction or date asks again. */
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null);
  const dupeKey = [amountText, direction, receiptDate].join('|');
  const notDuplicate = confirmedKey === dupeKey;
  const [fieldErrors, setFieldErrors] = useState<{ amount?: string; account?: string }>({});
  const [showAll, setShowAll] = useState(false);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  /** Confirmed outcome once we've ingested. Used by the "Done" footer to route the user onwards. */
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  /** The form as the receipt filled it in. */
  const form = JSON.stringify([amountText, receiptDate, merchant, reference, direction, accountId, categoryId, status]);
  const [openedForm, setOpenedForm] = useState<string | null>(null);
  if (!loading && openedForm === null) setOpenedForm(form);
  const [discarded, setDiscarded] = useState(false);
  const discardDialog = useDiscardGuard(
    openedForm !== null && form !== openedForm && !recorded && !outcome && !discarded,
    'Your receipt is kept, but the changes you made here are not.',
  );
  // After the guard above is off, or it would ask a second time.
  useEffect(() => {
    if (discarded) navigation.goBack();
  }, [discarded, navigation]);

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
          // Unreadable: the form still opens with the picture, and its banner says to type the details.
          text = await paisaAndroid.recognizeTextFromImage(pending.fileUri).catch(() => '');
        } else if (pending.kind === 'pdf' && pending.fileUri) {
          const pdf = await paisaAndroid.extractPdfText(pending.fileUri, null);
          if (pdf.status !== 'ok') {
            setError(pdf.status === 'password_required' ? 'This PDF is locked with a password. Share a screenshot instead.' : PDF_ERROR);
            return;
          }
          text = pdf.text;
        }
        if (!alive) return;
        setRawText(text);
        const parsed = parseReceiptText(text, today);
        setParsed(parsed);
        // Several plausible amounts: the user types the paid amount instead of us picking one.
        if (parsed.amountPaise && !parsed.ambiguousAmount) setAmountText(paiseToInput(parsed.amountPaise));
        if (parsed.localDate) setReceiptDate(parsed.localDate);
        if (parsed.merchant) setMerchant(parsed.merchant);
        if (parsed.reference) setReference(parsed.reference);
        if (parsed.direction) setDirection(parsed.direction);
        setStatus(parsed.status);
        // Anything captured since the app was last open has to be in the books before we compare.
        const userId = useSession.getState().vault?.userId;
        await services.reminders.drainNativeNotifications((item) => services.ingestion.ingestObservation(item), { userId }).catch(() => undefined);
        if (parsed.amountPaise && !parsed.ambiguousAmount && parsed.direction) {
          const found = await findRecorded(services, {
            amount: parsed.amountPaise,
            direction: parsed.direction,
            localDate: parsed.localDate ?? today,
            reference: parsed.reference,
          });
          if (alive) setRecorded(found);
        }
      } catch {
        if (alive) setError('Could not read the shared receipt.');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // Read once per share; `today` must not start it again at midnight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [services]);

  const accounts = accState.data?.accounts ?? [];
  const accountHint = parsed.accountHintLast4;
  // The digits on the receipt pick the account. With none to go by, a single account needs no question; one with other digits does.
  const shown = accountHint ? accounts.filter((a) => a.last4?.endsWith(accountHint)) : [];
  const only = accounts.length === 1 && !(accountHint && accounts[0]!.last4) ? accounts[0]! : null;
  /** '' is an explicit "Unassigned". */
  const chosenAccountId = accountId ?? (shown.length === 1 ? shown[0]!.id : (only?.id ?? null));

  const clearErrors = () => {
    setError(null);
    setFieldErrors({});
  };

  /**
   * Save, then report exactly what the ingestion pipeline persisted:
   *  - status is the receipt's own unless the user corrected it; approving an `unknown` receipt marks it completed. Parser confidence
   *    never changes status.
   *  - without an identifiable account the receipt is kept as evidence and listed as Unassigned in
   *    Transactions, where picking an account posts it once.
   *  - a payment with the same reference gets the receipt, whatever account is chosen here.
   *  - the pending share is cleared only after ingestion succeeded.
   * `attachOnly` adds the receipt to the payment already found and never makes a new one.
   */
  const handleSave = async (attachOnly = false) => {
    if (saving.current) return;
    const amt = parsePaise(amountText);
    clearErrors();
    if (!amt.ok || amt.value <= 0) {
      const message = amt.ok ? 'Enter a valid amount.' : moneyError(amt.error);
      setFieldErrors({ amount: message });
      setError(message);
      return;
    }
    if (!direction) {
      setError('Choose whether money went out or came in.');
      return;
    }
    if (categoryId && !chosenAccountId) {
      const message = 'Choose the account too, or set the category to Later.';
      setFieldErrors({ account: message });
      setError(message);
      return;
    }
    saving.current = true;
    setBusy(true);
    // Approving is the user saying it went through.
    const saveStatus: TxStatus = status === 'unknown' && !attachOnly ? 'completed' : status;
    const notDone = saveStatus === 'failed' || saveStatus === 'reversed' ? saveStatus : null;
    const targetType = direction === 'credit' ? 'income' : 'expense';
    const unassigned = accountId === '';
    try {
      // Asked again with what was typed: the receipt alone may not have said the amount or direction.
      const found = notDuplicate ? null : await findRecorded(services, { amount: amt.value, direction, localDate: receiptDate, reference: normalizeReference(reference) });
      if (found ? !found.attachTo : attachOnly) {
        setRecorded(found);
        return;
      }
      const res = await services.ingestion.ingestObservation({
        source: 'share_intent',
        // With no text to compare, two like payments would look like one receipt shared twice.
        externalEventId: rawText.trim() || !payload ? null : `share:${payload.receivedAt}`,
        rawText: rawText.trim() || `${direction === 'debit' ? 'Paid' : 'Received'} ${formatPaise(amt.value)} ${merchant} ${reference}`.trim(),
        localDate: receiptDate,
        accountId: found?.attachTo ?? (chosenAccountId || null),
        // "Unassigned" means just that: nothing on the receipt may pick an account.
        paymentAppName: unassigned ? null : parsed.paymentAppName,
        notDuplicate,
        structured: {
          accountHintLast4: unassigned ? null : accountHint,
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
              const kept = await services.pending.record({ id: out.transactionId, kind: 'tx' }, { amount: amt.value, accountId: out.accountId, targetType, categoryId: null, counterpartyAccountId: null });
              if (!kept.ok) classifyError = kept.error.message;
            }
          } else {
            const c = await services.ingestion.classifyTransaction({ transactionId: out.transactionId, targetType, categoryId });
            if (!c.ok) classifyError = c.error.message;
          }
          next = notDone
            ? { kind: 'saved_not_done', status: notDone, transactionId: out.transactionId, classifyError }
            : { kind: 'saved', transactionId: out.transactionId, accountName: accounts.find((x) => x.id === out.accountId)?.name ?? null, classifyError };
          break;
        }
        case 'matched_existing': {
          // Refused when it is already classified, which is fine: nothing was asked to change then.
          if (categoryId) await services.ingestion.classifyTransaction({ transactionId: out.transactionId, targetType, categoryId });
          const tx = await services.transactions.details(out.transactionId);
          next = {
            kind: 'linked_existing',
            transactionId: out.transactionId,
            statusUpdated: out.statusUpdated,
            waiting: (await services.pending.list()).some((p) => p.id === out.transactionId),
            recordedAs: notDone && tx.ok && tx.value.status !== notDone ? tx.value.status : null,
          };
          break;
        }
        case 'duplicate_ignored':
          next = { kind: 'duplicate' };
          break;
        case 'needs_review_ambiguous_account':
          if (saveStatus === 'completed') await services.pending.record({ id: out.evidenceId, kind: 'evidence' }, { amount: amt.value, accountId: null, targetType, categoryId: null, counterpartyAccountId: null });
          next = notDone ? { kind: 'saved_not_done', status: notDone, transactionId: null, classifyError: null } : { kind: 'saved_needs_account' };
          break;
        case 'needs_review_candidates':
          next = notDone ? { kind: 'saved_not_done', status: notDone, transactionId: null, classifyError: null } : { kind: 'saved_possible_duplicate', candidateCount: out.candidateCount };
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
    setDiscarded(true);
  };

  if (loading || !accState.data)
    return (
      <Screen>
        <ScreenHeader title="Shared receipt" onBack={navigation.goBack} />
        {accState.status === 'error' ? <ErrorState message={accState.message} onRetry={refetch} /> : <SkeletonRows count={5} />}
      </Screen>
    );
  // Back to the tabs already open underneath, not a second copy of them.
  const toPending = () => navigation.popTo('MainTabs', { screen: 'Pending' });
  if (outcome) {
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
            body: `This payment was already in Paisa, so nothing new was added. The receipt is attached to it${outcome.statusUpdated ? ' and its status was updated' : ''}.${outcome.recordedAs ? ` The receipt says it did not go through, but it is marked ${TX_STATUS_LABEL[outcome.recordedAs].toLowerCase()} here. Check which is right.` : ''}${outcome.waiting ? ' Its details are still waiting in Pending.' : ''}`,
            action: outcome.waiting ? { label: 'Open Pending', onPress: toPending } : { label: 'Open transaction', onPress: () => navigation.replace('TransactionDetails', { id: outcome.transactionId }) },
          };
        case 'saved_not_done': {
          const id = outcome.transactionId;
          return {
            title: 'Receipt kept',
            body: `Kept as a ${outcome.status} payment. ${id ? 'It does not change any balance.' : 'Nothing was added to your balance.'}${outcome.classifyError ? ` The category was not applied: ${outcome.classifyError}` : ''}`,
            action: id ? { label: 'Open transaction', onPress: () => navigation.replace('TransactionDetails', { id }) } : { label: 'Done', onPress: navigation.goBack },
          };
        }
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
            {error ? <Banner tone="danger" text={error} /> : null}
            {recorded.attachTo ? <Button label="Attach receipt" icon="check" onPress={() => void handleSave(true)} loading={busy} /> : null}
            <Button
              variant={recorded.attachTo ? 'secondary' : 'primary'}
              disabled={busy}
              label={recorded.waiting ? 'Add details in Pending' : 'Open transaction'}
              icon="arrow-right"
              onPress={() =>
                void done().then(() =>
                  recorded.waiting ? toPending() : navigation.replace('TransactionDetails', { id: recorded.id }),
                )
              }
            />
            <Button label="It is a different payment" variant="secondary" disabled={busy} onPress={() => {
                setRecorded(null);
                setConfirmedKey(dupeKey);
              }}
            />
            <Button label="Close" variant="ghost" disabled={busy} onPress={() => void done().then(() => navigation.goBack())} />
          </View>
        }
      >
        <ScreenHeader title="Shared receipt" onBack={navigation.goBack} />
        <Card>
          <Text style={type.cardTitle}>Already recorded</Text>
          <Text style={[type.body, { color: colors.grey, marginTop: space.sm }]}>
            {[money.format(recorded.amount), recorded.description, formatLocalDate(recorded.localDate)].filter(Boolean).join(' · ')}
            {recorded.waiting ? '. Its details are still waiting in Pending.' : '. Nothing new was added.'}
            {recorded.attachTo ? ' It has the same reference as this receipt. Attach the receipt to add its shop name if that is missing, and to update its status.' : ''}
            {recorded.attachTo && (status === 'failed' || status === 'reversed') ? ` The receipt says the payment ${status === 'failed' ? 'failed' : 'was reversed'}.` : ''}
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

  const categories = direction === 'credit' ? accState.data.incomeCats : accState.data.expenseCats;
  const saysNotDone = isNotDone(parsed.status);
  const dateHint = 'today is filled in. Change it if you paid on another day.';
  const warnings: string[] = [];
  if (!rawText.trim()) {
    warnings.push(`Could not read this ${payload?.kind === 'image' ? 'picture' : 'receipt'}. Type the details below. For the date, ${dateHint}`);
  } else {
    if (isNotDone(status)) warnings.push(`This receipt says the payment ${status === 'failed' ? 'failed' : status === 'reversed' ? 'was reversed' : 'is still pending'}, so it will not change your balance. If it went through, set the status to Completed.`);
    if (parsed.ambiguousAmount) warnings.push('More than one amount on this receipt. Enter the one you paid.');
    else if (!parsed.amountPaise) warnings.push('Could not find the amount. Type it below.');
    if (!direction) warnings.push('Could not tell whether money went out or came in. Choose one before approving.');
    if (!parsed.localDate) warnings.push(`No date on this receipt, so ${dateHint}`);
    // A failed or pending receipt always scores low, however clear it is.
    if (!warnings.length && parsed.confidence < 70 && !saysNotDone) warnings.push('Some of this receipt was hard to read. Check the amount, date and direction.');
    if (direction === 'credit' && status !== 'failed' && status !== 'reversed' && /\brefund/.test(statusText(rawText))) warnings.push('This looks like a refund. Leave the category for later and choose Refund in Pending, so it is not counted as income.');
  }
  const isPicture = payload?.kind === 'image' && !!payload.fileUri;
  const longText = rawText.length > 300 || rawText.split('\n').length > 8;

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
      {payload?.sharedCount && payload.sharedCount > 1 ? <Banner tone="info" icon="info" text={`Only the first of ${payload.sharedCount} files was read. Share the others one at a time.`} /> : null}
      {warnings.length ? (
        <Banner tone={status === 'failed' ? 'danger' : 'warning'} text={warnings.join(' ')} />
      ) : (
        <Banner tone="info" icon="info" text="Check the details, then approve." />
      )}
      {isPicture || rawText.trim() ? (
        <Card style={{ gap: space.sm }}>
          {isPicture ? (
            <Image
              source={{ uri: payload?.fileUri ?? undefined }}
              accessible
              accessibilityRole="image"
              accessibilityLabel="Shared receipt picture"
              resizeMode="contain"
              style={{ width: '100%', height: showAll ? 560 : 220, borderRadius: radius.input }}
            />
          ) : (
            <Text style={type.body} numberOfLines={showAll ? undefined : 8}>
              {rawText.trim()}
            </Text>
          )}
          {isPicture || longText ? <Button label={showAll ? 'Show less' : isPicture ? 'Show larger' : 'Show all'} variant="ghost" onPress={() => setShowAll((v) => !v)} /> : null}
        </Card>
      ) : null}
      <Card style={{ gap: space.md }}>
        <View style={{ gap: space.sm }}>
          <Text style={type.captionMedium}>Direction</Text>
          <Segmented
            label="Direction"
            value={direction}
            onChange={(d) => {
              setDirection(d);
              setCategoryId(null);
              clearErrors();
            }}
            options={[
              { value: 'debit', label: 'Money out' },
              { value: 'credit', label: 'Money in' },
            ]}
          />
        </View>
        {saysNotDone ? (
          <SelectField<TxStatus>
            label="Status"
            value={status}
            onChange={setStatus}
            options={[
              { value: 'completed', label: 'Completed' },
              { value: 'pending', label: 'Pending' },
              { value: 'failed', label: 'Failed' },
              { value: 'reversed', label: 'Reversed' },
            ]}
          />
        ) : null}
        <AmountInput value={amountText} onChangeText={(t) => { setAmountText(t); clearErrors(); }} error={fieldErrors.amount} />
        <DateField label="Receipt date" value={receiptDate} onChange={setReceiptDate} maximumDate={today} />
        <TextField label="Merchant / description" value={merchant} onChangeText={setMerchant} maxLength={60} />
        <TextField label="Reference / UTR (optional)" value={reference} onChangeText={setReference} maxLength={64} />
        <SelectField
          label="Account"
          value={chosenAccountId}
          onChange={(id) => { setAccountId(id); clearErrors(); }}
          options={[
            { value: '', label: 'Unassigned for now' },
            ...accounts.map((a): SelectOption<string> => ({ value: a.id, label: a.name, detail: a.institution ?? undefined, icon: a.kind === 'credit_card' ? 'credit-card' : a.kind === 'cash' ? 'banknote' : 'wallet' })),
          ]}
          error={fieldErrors.account}
        />
        {accountHint && !shown.length ? <Text style={type.caption}>Receipt shows an account ending {accountHint}.</Text> : null}
        <SelectField
          label="Category (optional)"
          value={categoryId}
          onChange={(id) => { setCategoryId(id); clearErrors(); }}
          options={[
            { value: '', label: 'Later — keep in Pending' },
            ...categories.map((c) => ({ value: c.id, label: c.name, icon: c.icon as never })),
          ]}
        />
      </Card>
      {discardDialog}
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
