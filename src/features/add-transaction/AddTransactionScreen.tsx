import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatLocalDate, fromLocalDateTime, toLocalDate, toLocalTime, type LocalDate } from '../../domain/dates/localDate';
import type { AppError } from '../../domain/errors';
import { paiseToInput, parsePaise, type Paise } from '../../domain/money/paise';
import { guessCategoryName } from '../../domain/transactions/autoFile';
import { isUnclassified, normalizeReference, type Transaction } from '../../domain/transactions/transaction';
import { err, type Result } from '../../shared/result';
import {
  amountEcho, AmountInput, Banner, BottomSheet, Button, Card, Checkbox, colors, DateField, Dialog, ErrorState, ListRow, pressedStyle, Screen, ScreenHeader, Segmented,
  SelectField, SkeletonRows, space, TextField, TimeField, type, type SelectOption, useMoney,
} from '../../design-system';
import type { AppStackParams } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';
import { moneyError } from '../shared/moneyError';
import { useDiscardGuard } from '../shared/useDiscardGuard';
import { useAddFormData, type AddFormData } from './useAddFormData';

type Kind = 'expense' | 'income' | 'transfer' | 'refund';
type Move = 'transfer' | 'cash_withdrawal' | 'cash_deposit';

/** Why an account of kind `k` cannot be used on that side, or null. */
type Rule = (move: Move, k: string) => string | null;
const fromRule: Rule = (move, k) => (move === 'cash_deposit' && k !== 'cash' ? 'A cash deposit starts from a cash account' : move === 'cash_withdrawal' && k === 'cash' ? 'Withdraw from a bank, wallet or card' : null);
const toRule: Rule = (move, k) => (move === 'cash_withdrawal' && k !== 'cash' ? 'A cash withdrawal goes into a cash account' : move === 'cash_deposit' && k !== 'savings' && k !== 'current' ? 'Deposit into a bank account' : null);

/** S50–S57 / P-13 (and S33 edit). The screen never builds ledger entries; it calls use cases only. */
export function AddTransactionScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<AppStackParams>>();
  const route = useRoute<RouteProp<AppStackParams, 'AddTransaction' | 'EditTransaction'>>();
  const editId = route.name === 'EditTransaction' ? (route.params as { id: string }).id : undefined;
  const initial = route.name === 'AddTransaction' ? (route.params as AppStackParams['AddTransaction']) : undefined;
  const { state, refetch } = useAddFormData(editId, initial?.refundOfId);
  const data = state.data;

  if (!data)
    return (
      <Screen>
        <ScreenHeader title={editId ? 'Edit transaction' : 'Add transaction'} onBack={navigation.goBack} />
        {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : <SkeletonRows count={6} />}
      </Screen>
    );
  if (data.accounts.length === 0)
    return (
      <Screen>
        <ScreenHeader title="Add transaction" onBack={navigation.goBack} />
        <Banner tone="info" icon="info" text="Add an account first. Every transaction belongs to a real account." />
        <Button label="Add account" onPress={() => navigation.replace('AccountForm')} />
      </Screen>
    );
  return <AddForm data={data} editId={editId} initial={initial} />;
}

const isMove = (t: string): t is Move => t === 'transfer' || t === 'cash_withdrawal' || t === 'cash_deposit';

/** Mounted once data is ready, so every field starts from its real initial value (no prefill effect). */
function AddForm({ data, editId, initial }: { data: AddFormData; editId?: string; initial: AppStackParams['AddTransaction'] }) {
  const navigation = useNavigation<NativeStackNavigationProp<AppStackParams>>();
  const services = useServices();
  const money = useMoney();
  const [{ now, tz }] = useState(() => ({ now: Date.now(), tz: -new Date().getTimezoneOffset() }));
  const t = data.editing;
  const original = t ? null : data.original;
  const accounts = data.accounts;
  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const usable = (id: string | null | undefined) => (id && byId.has(id) ? id : null);
  const fallbackAccount = usable(initial?.accountId) ?? usable(data.defaultAccountId) ?? accounts[0]?.id ?? null;

  const [kind, setKind] = useState<Kind>(t ? (isMove(t.type) ? 'transfer' : t.type === 'unclassified_incoming' ? 'income' : t.type === 'unclassified_outgoing' ? 'expense' : (t.type as Kind)) : original ? 'refund' : (initial?.type ?? 'expense'));
  const [move, setMove] = useState<Move>(t && isMove(t.type) ? t.type : 'transfer');
  const [amount, setAmount] = useState(t ? paiseToInput(t.amount) : '');
  const [description, setDescription] = useState(t?.description ?? '');
  const [accountId, setAccountId] = useState<string | null>(t?.entries[0]?.accountId ?? usable(original?.entries[0]?.accountId) ?? fallbackAccount);
  const [fromId, setFromId] = useState<string | null>(t ? (t.entries.find((e) => e.amount < 0)?.accountId ?? null) : fallbackAccount);
  const [toId, setToId] = useState<string | null>(t?.entries.find((e) => e.amount > 0)?.accountId ?? null);
  const [categoryId, setCategoryId] = useState<string | null>(t?.categoryId ?? null);
  const [date, setDate] = useState<LocalDate>(t ? t.localDate : toLocalDate(now, tz));
  const [time, setTime] = useState(t ? toLocalTime(t.occurredAt, t.tzOffsetMin) : toLocalTime(now, tz));
  const [reference, setReference] = useState(t?.reference ?? '');
  const [notes, setNotes] = useState(t?.notes ?? '');
  const [fee, setFee] = useState('');
  const [pending, setPending] = useState(false);
  const [refundOf, setRefundOf] = useState<Transaction | null>(t?.refundOf ?? original);
  const [refundableFor, setRefundableFor] = useState<{ id: string; amount: Paise } | null>(null);
  const [pickOriginal, setPickOriginal] = useState(false);
  /** The purchase just tapped that has nothing left to refund. */
  const [refundedId, setRefundedId] = useState<string | null>(null);
  /** `openId` is null when the match is waiting in Pending. */
  const [dupe, setDupe] = useState<{ names: string[]; openId: string | null; sameReference?: boolean } | null>(null);
  /** The payment the user said to save anyway; changing any part of it asks again. */
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null);
  const dupeKey = [kind, move, amount, kind === 'transfer' ? fromId : accountId, date, reference].join('|');

  useEffect(() => {
    if (!refundOf || editId) return;
    let alive = true;
    void services.transactions.refundableAmount(refundOf.id).then((amount) => alive && setRefundableFor({ id: refundOf.id, amount }));
    return () => {
      alive = false;
    };
  }, [refundOf, editId, services]);
  const refundable = refundOf && !editId && refundableFor?.id === refundOf.id ? refundableFor.amount : null;

  // An unclassified payment gets its category in the classify queue, not here.
  const unclassified = !!t && isUnclassified(t.type);
  const form = JSON.stringify([kind, move, amount, description, accountId, fromId, toId, categoryId, date, time, reference, notes, fee, pending, refundOf?.id]);
  const [initialForm] = useState(form);

  const accountOptions = (exclude?: string | null, rule?: Rule): SelectOption<string>[] =>
    accounts.map((a) => {
      const reason = a.id === exclude ? 'Already chosen on the other side' : (rule?.(move, a.kind) ?? null);
      return { value: a.id, label: a.name, detail: a.institution ?? undefined, icon: a.kind === 'credit_card' ? 'credit-card' : a.kind === 'cash' ? 'banknote' : 'wallet', disabled: !!reason, disabledReason: reason ?? undefined };
    });
  const changeMove = (next: Move) => {
    setMove(next);
    if (next === 'transfer') return;
    // Drop an account the new kind does not allow, and fill in the only one it does.
    const pick = (id: string | null, rule: Rule) => {
      const allowed = accounts.filter((a) => !rule(next, a.kind));
      return allowed.find((a) => a.id === id)?.id ?? (allowed.length === 1 ? allowed[0]!.id : null);
    };
    setFromId((id) => pick(id, fromRule));
    setToId((id) => pick(id, toRule));
  };
  /** Said when a side of the move has no account it could use. */
  const missingAccount =
    kind !== 'transfer' || editId
      ? null
      : move === 'transfer'
        ? accounts.length < 2
          ? 'A transfer needs two accounts. Add the other one first.'
          : null
        : !accounts.some((a) => a.kind === 'cash')
          ? 'You have no cash account yet. Add one to record cash you withdraw or deposit.'
          : !accounts.some((a) => !(move === 'cash_withdrawal' ? fromRule : toRule)(move, a.kind))
            ? 'You have no bank account yet. Add one to record cash you withdraw or deposit.'
            : null;
  const categories = data.categories.filter((c) => c.kind === (kind === 'income' ? 'income' : 'expense'));
  const chosenCategoryId = categories.some((c) => c.id === categoryId) ? categoryId : null;

  /** The category filled in for the user, who has not chosen one. */
  const suggested = useRef<string | null>(null);
  /** Fills the category from what this merchant was last time, or a well-known name. Never replaces a choice. */
  const suggestCategory = async () => {
    if (editId || (categoryId && categoryId !== suggested.current) || (kind !== 'expense' && kind !== 'income')) return;
    const remembered = await services.catalog.merchantMemoryFor(description);
    const guess = guessCategoryName(description, kind === 'income');
    const suggestion = remembered?.targetType === kind ? remembered.categoryId : categories.find((c) => c.name === guess)?.id;
    const last = suggested.current;
    suggested.current = suggestion ?? null;
    setCategoryId((chosen) => (chosen && chosen !== last ? chosen : (suggestion ?? null)));
  };

  // A completed payment changes today's balance, so it cannot be dated later. An edit may keep the date it has.
  const today = toLocalDate(now, tz);
  const lastDate = pending || t?.status === 'pending' ? undefined : t && t.localDate > today ? t.localDate : today;

  const action = useCallback(async (): Promise<Result<unknown, AppError>> => {
    const a = parsePaise(amount);
    if (!a.ok) return err({ code: 'validation', message: 'Check the amount.', fieldErrors: { amount: moneyError(a.error) } });
    if (lastDate && date > lastDate) {
      return err({ code: 'validation', message: 'Check the date.', fieldErrors: { date: `This date is in the future. ${editId ? 'Pick' : 'Mark it as pending, or pick'} an earlier date.` } });
    }
    const occurredAt = fromLocalDateTime(date, time, tz);
    const common = { amount: a.value, occurredAt, tzOffsetMin: tz, reference: reference || null, notes: notes || null };
    if (editId) {
      return services.transactions.update({ id: editId, ...common, description: description || null, accountId, fromAccountId: fromId, toAccountId: toId, categoryId: chosenCategoryId });
    }
    const f = kind === 'transfer' && fee ? parsePaise(fee) : null;
    if (f && !f.ok) return err({ code: 'validation', message: 'Check the fee.', fieldErrors: { fee: moneyError(f.error) } });
    const paidFrom = kind === 'transfer' ? fromId : accountId;
    if (confirmedKey !== dupeKey && paidFrom) {
      const found = await services.transactions.possibleDuplicates({ type: kind === 'transfer' ? move : kind, amount: a.value, accountIds: [paidFrom], occurredAt, tzOffsetMin: tz });
      // A captured copy may have no account or type yet, so it is looked for by amount and date.
      const seen = { amount: a.value, localDate: date, reference: normalizeReference(reference) };
      let held = found.length ? null : await services.pending.findRecorded({ ...seen, direction: kind === 'income' || kind === 'refund' ? 'credit' : 'debit' });
      // The only message may be from the bank that received the money. Withdrawn cash arrives with no message.
      if (kind === 'transfer' && move !== 'cash_withdrawal' && !found.length && !held?.waiting && !held?.exact) held = await services.pending.findRecorded({ ...seen, direction: 'credit' });
      if (found.length || held?.waiting || held?.exact) {
        setDupe(
          found.length
            ? { names: found.map((d) => d.description), openId: found[0]!.id }
            : { names: held?.description ? [held.description] : [], openId: held && !held.waiting ? held.id : null, sameReference: held?.exact },
        );
        return err({ code: 'conflict', kind: 'already_exists', message: 'You may already have this payment.' });
      }
    }
    if (kind === 'transfer') {
      return services.transactions.createTransfer({ type: move, ...common, fromAccountId: fromId, toAccountId: toId, description: description || null, fee: f?.ok ? f.value : null, status: pending ? 'pending' : 'completed' });
    }
    if (kind === 'refund') {
      return services.transactions.recordRefund({ refundOfId: refundOf?.id ?? null, ...common, accountId, categoryId: refundOf ? null : chosenCategoryId, description: description || null, status: pending ? 'pending' : 'completed' });
    }
    return services.transactions.create({ type: kind, ...common, accountId, categoryId: chosenCategoryId, description, status: pending ? 'pending' : 'completed' });
  }, [amount, date, time, tz, reference, notes, editId, services, description, accountId, fromId, toId, chosenCategoryId, kind, fee, move, pending, refundOf, confirmedKey, dupeKey, lastDate]);

  const { submit, busy, success, fieldErrors, formError, failures, setFieldErrors, setFormError } = useSubmit(action, () => navigation.goBack());

  // An error is about the form as it was when Save was pressed.
  useEffect(() => {
    setFieldErrors({});
    setFormError(null);
  }, [form, setFieldErrors, setFormError]);

  useEffect(() => {
    if (confirmedKey) void submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmedKey]);

  const discardDialog = useDiscardGuard(form !== initialForm && !success);

  const parsedAmount = parsePaise(amount);
  const exceedsRefund = kind === 'refund' && refundable !== null && parsedAmount.ok && parsedAmount.value > refundable;

  const accountLabel = kind === 'income' ? 'Received in' : kind === 'refund' ? 'Refunded to' : 'Paid from';
  // "Choose one." beside Save has to say which field it means.
  const fieldNames: Record<string, string> = { accountId: accountLabel, fromAccountId: 'From', toAccountId: 'To', categoryId: 'Category', fee: 'Fee' };
  const fieldName = fieldNames[Object.keys(fieldErrors)[0] ?? ''];

  const choosePurchase = async (id: string) => {
    const r = await services.transactions.details(id);
    if (r.ok) {
      const nothingLeft = r.value.refundable === 0;
      setRefundedId(nothingLeft ? id : null);
      if (nothingLeft) return;
      setRefundOf(r.value);
      setAccountId((current) => usable(r.value.entries[0]?.accountId) ?? current);
    }
    setPickOriginal(false);
  };
  const refundDetail = refundOf ? (refundable !== null ? `${money.format(refundable)} left to refund of ${money.format(refundOf.amount)}` : money.format(refundOf.amount)) : '';

  return (
    <Screen
      footer={
        <>
          {formError && !dupe ? <Banner tone="danger" text={fieldName ? `${fieldName}: ${formError}` : formError} /> : null}
          <Button label={editId ? 'Save changes' : 'Save'} onPress={submit} loading={busy} success={success} failures={failures} disabled={exceedsRefund} />
        </>
      }
    >
      <ScreenHeader title={editId ? 'Edit transaction' : 'Add transaction'} onBack={navigation.goBack} />
      {!editId ? (
        <Segmented<Kind>
          label="Transaction type"
          value={kind}
          onChange={(k) => { setKind(k); setCategoryId(null); }}
          options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Transfer' }, { value: 'refund', label: 'Refund' }]}
        />
      ) : null}
      {kind === 'transfer' && !editId ? (
        <Segmented<Move> label="Transfer kind" value={move} onChange={changeMove} options={[{ value: 'transfer', label: 'Own accounts' }, { value: 'cash_withdrawal', label: 'Withdraw cash' }, { value: 'cash_deposit', label: 'Deposit cash' }]} />
      ) : null}

      {missingAccount ? (
        <>
          <Banner tone="info" icon="info" text={missingAccount} />
          <Button label="Add account" variant="secondary" onPress={() => navigation.navigate('AccountForm')} />
        </>
      ) : null}

      {kind === 'refund' ? (
        <Card>
          <ListRow
            icon="undo-2"
            title={refundOf ? `Refund of ${refundOf.description}` : 'Link the original purchase'}
            detail={refundOf ? refundDetail : "Recommended: the refund then reduces that category's spending"}
            onPress={editId ? undefined : () => setPickOriginal(true)}
          />
        </Card>
      ) : null}

      <AmountInput value={amount} onChangeText={setAmount} error={fieldErrors.amount ?? (exceedsRefund ? 'More than what is left to refund.' : null)} autoFocus={!editId} />
      {kind === 'refund' && refundOf && refundable !== null && !editId ? (
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          <Button label="Full refund" variant="ghost" onPress={() => setAmount(paiseToInput(refundable))} />
          <Text style={[type.caption, { alignSelf: 'center' }]}>{parsedAmount.ok && parsedAmount.value < refundable ? 'Partial refund' : parsedAmount.ok && parsedAmount.value === refundable ? 'Full refund' : ''}</Text>
        </View>
      ) : null}

      {kind === 'transfer' ? (
        <>
          <SelectField label="From" value={fromId} onChange={setFromId} options={accountOptions(toId, fromRule)} error={fieldErrors.fromAccountId} />
          <SelectField label="To" value={toId} onChange={setToId} options={accountOptions(fromId, toRule)} error={fieldErrors.toAccountId} />
          {toId && byId.get(toId)?.kind === 'credit_card' ? <Text style={type.caption}>Paying a card bill is a transfer: your card purchases were already counted as expenses.</Text> : null}
          <TextField label="Description (optional)" value={description} onChangeText={setDescription} maxLength={120} />
          {!editId ? <TextField label="Fee (optional, ₹)" value={fee} onChangeText={setFee} keyboardType="decimal-pad" error={fieldErrors.fee} helper={amountEcho(fee, { allowNegative: false }) ?? 'Recorded separately as a Bank charges expense.'} /> : null}
        </>
      ) : (
        <>
          <TextField label={kind === 'income' ? 'From / description' : 'Merchant / description'} value={description} onChangeText={setDescription} onBlur={() => void suggestCategory().catch(() => undefined)} error={fieldErrors.description} maxLength={120} placeholder={kind === 'income' ? 'Salary' : 'Swiggy'} />
          <SelectField label={accountLabel} value={accountId} onChange={setAccountId} options={accountOptions()} error={fieldErrors.accountId} />
          {!unclassified && (kind !== 'refund' || !refundOf) ? (
            <SelectField label="Category" value={chosenCategoryId} onChange={(id) => { suggested.current = null; setCategoryId(id); }} options={categories.map((c) => ({ value: c.id, label: c.name, icon: c.icon as never }))} error={fieldErrors.categoryId} />
          ) : null}
        </>
      )}

      <View style={{ flexDirection: 'row', gap: space.md }}>
        {/* A date is longer than a time, and must stay on one line with larger text. */}
        <View style={{ flex: 3 }}>
          <DateField label="Date" value={date} onChange={setDate} maximumDate={lastDate} error={fieldErrors.date} />
        </View>
        <View style={{ flex: 2 }}>
          <TimeField label="Time" value={time} onChange={setTime} />
        </View>
      </View>
      <TextField label="Reference / UTR (optional)" value={reference} onChangeText={setReference} autoCapitalize="characters" error={fieldErrors.reference} maxLength={64} />
      <TextField label="Notes (optional)" value={notes} onChangeText={setNotes} multiline error={fieldErrors.notes} maxLength={500} />
      {!editId ? <Checkbox checked={pending} onChange={setPending} label="Still pending (not yet in my balance)" /> : null}

      {discardDialog}
      <Dialog
        visible={dupe !== null}
        title="Possible duplicate"
        body={
          dupe?.openId && dupe.sameReference
            ? `You already have a payment of this amount with the same reference${dupe.names.length ? `: ${dupe.names[0]}` : ''}. Saving this one would count it twice.`
            : dupe?.openId
              ? `You already have ${dupe.names.length === 1 ? 'a transaction' : `${dupe.names.length} transactions`} for ${parsedAmount.ok ? money.format(parsedAmount.value) : 'this amount'} on this account within a day: ${dupe.names.join(', ')}.`
              : `A payment of ${parsedAmount.ok ? money.format(parsedAmount.value) : 'this amount'}${dupe?.names.length ? ` (${dupe.names[0]})` : ''} was already captured and is waiting in Pending. If it is the same one, add its details there.`
        }
        confirmLabel="Save anyway"
        cancelLabel={dupe?.openId ? 'Review' : 'Open Pending'}
        onDismiss={() => setDupe(null)}
        onCancel={() => {
          setDupe(null);
          if (dupe?.openId) navigation.navigate('TransactionDetails', { id: dupe.openId });
          else navigation.popTo('MainTabs', { screen: 'Pending' });
        }}
        onConfirm={() => { setDupe(null); setConfirmedKey(dupeKey); }}
      />

      <BottomSheet visible={pickOriginal} onClose={() => setPickOriginal(false)} title="Original purchase">
        <PurchaseList onPick={(id) => void choosePurchase(id)} refundedId={refundedId} />
        <Button label="No original: choose a category instead" variant="ghost" onPress={() => { setRefundOf(null); setPickOriginal(false); }} />
        <Text style={[type.caption, { color: colors.grey }]}>Without an original, the refund reduces the category you choose.</Text>
      </BottomSheet>
    </Screen>
  );
}

/** Completed expenses a refund can be linked to: the newest 30, or the newest 30 that match the search. */
function PurchaseList({ onPick, refundedId }: { onPick: (id: string) => void; refundedId: string | null }) {
  const services = useServices();
  const money = useMoney();
  const [typed, setTyped] = useState('');
  const [text, setText] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setText(typed), 250);
    return () => clearTimeout(id);
  }, [typed]);
  const { state, refetch } = useQuery(() => services.transactions.search({ types: ['expense'], statuses: ['completed'], text }, null, 30), [], [text]);
  return (
    <>
      <TextField label="Search purchases" value={typed} onChangeText={setTyped} placeholder="Shop name" />
      {state.status === 'loading' ? <SkeletonRows count={3} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && state.data.items.length === 0 ? <Text style={type.body}>{text ? 'No purchase found.' : 'No expenses to link yet.'}</Text> : null}
      {state.status === 'ready'
        ? state.data.items.map((p) => (
            <Pressable key={p.id} accessibilityRole="button" onPress={() => onPick(p.id)} style={({ pressed }) => [{ minHeight: 56, justifyContent: 'center' }, pressed && pressedStyle]}>
              <Text style={type.bodyMedium}>{p.description}</Text>
              <Text style={type.caption}>
                {formatLocalDate(p.localDate)} · {money.format(p.amount)}
              </Text>
              {p.id === refundedId ? <Text style={[type.caption, { color: colors.warning }]} accessibilityLiveRegion="polite">Already fully refunded.</Text> : null}
            </Pressable>
          ))
        : null}
    </>
  );
}
