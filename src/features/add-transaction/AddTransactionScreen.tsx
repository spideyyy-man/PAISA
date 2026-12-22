import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { fromLocalDateTime, toLocalDate, toLocalTime, type LocalDate } from '../../domain/dates/localDate';
import type { AppError } from '../../domain/errors';
import { paiseToInput, parsePaise, type Paise } from '../../domain/money/paise';
import { isUnclassified, type Transaction } from '../../domain/transactions/transaction';
import { err, type Result } from '../../shared/result';
import {
  AmountInput, Banner, BottomSheet, Button, Card, Checkbox, colors, DateField, Dialog, ListRow, Screen, ScreenHeader, Segmented, SelectField,
  SkeletonRows, space, TextField, TimeField, type, type SelectOption, useMoney,
} from '../../design-system';
import type { AppStackParams } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';
import { moneyError } from '../shared/moneyError';
import { useDiscardGuard } from '../shared/useDiscardGuard';
import { useAddFormData } from './useAddFormData';

type Kind = 'expense' | 'income' | 'transfer' | 'refund';
type Move = 'transfer' | 'cash_withdrawal' | 'cash_deposit';

/** S50–S57 / P-13 (and S33 edit). The screen never builds ledger entries; it calls use cases only. */
export function AddTransactionScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<AppStackParams>>();
  const route = useRoute<RouteProp<AppStackParams, 'AddTransaction' | 'EditTransaction'>>();
  const editId = route.name === 'EditTransaction' ? (route.params as { id: string }).id : undefined;
  const initial = route.name === 'AddTransaction' ? (route.params as AppStackParams['AddTransaction']) : undefined;
  const data = useAddFormData(editId, initial?.refundOfId);

  if (data.status === 'loading') return <Screen><SkeletonRows count={6} /></Screen>;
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

type Ready = Extract<ReturnType<typeof useAddFormData>, { status: 'ready' }>;
const isMove = (t: string): t is Move => t === 'transfer' || t === 'cash_withdrawal' || t === 'cash_deposit';

/** Mounted once data is ready, so every field starts from its real initial value (no prefill effect). */
function AddForm({ data, editId, initial }: { data: Ready; editId?: string; initial: AppStackParams['AddTransaction'] }) {
  const navigation = useNavigation<NativeStackNavigationProp<AppStackParams>>();
  const services = useServices();
  const money = useMoney();
  const [{ now, tz }] = useState(() => ({ now: Date.now(), tz: -new Date().getTimezoneOffset() }));
  const t = data.editing;
  const original = t ? null : data.original;
  const fallbackAccount = initial?.accountId ?? data.defaultAccountId ?? data.accounts[0]?.id ?? null;

  const [kind, setKind] = useState<Kind>(t ? (isMove(t.type) ? 'transfer' : t.type === 'unclassified_incoming' ? 'income' : t.type === 'unclassified_outgoing' ? 'expense' : (t.type as Kind)) : original ? 'refund' : (initial?.type ?? 'expense'));
  const [move, setMove] = useState<Move>(t && isMove(t.type) ? t.type : 'transfer');
  const [amount, setAmount] = useState(t ? paiseToInput(t.amount) : '');
  const [description, setDescription] = useState(t?.description ?? '');
  const [accountId, setAccountId] = useState<string | null>(t?.entries[0]?.accountId ?? original?.entries[0]?.accountId ?? fallbackAccount);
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
  const [dupes, setDupes] = useState<Transaction[]>([]);
  const [confirmedDupe, setConfirmedDupe] = useState(false);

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

  const accounts = data.accounts;
  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const accountOptions = (exclude?: string | null, rule?: (k: string) => string | null): SelectOption<string>[] =>
    accounts.map((a) => {
      const reason = a.id === exclude ? 'Already chosen on the other side' : (rule?.(a.kind) ?? null);
      return { value: a.id, label: a.name, detail: a.institution ?? undefined, icon: a.kind === 'credit_card' ? 'credit-card' : a.kind === 'cash' ? 'banknote' : 'wallet', disabled: !!reason, disabledReason: reason ?? undefined };
    });
  const fromRule = (k: string) => (move === 'cash_deposit' && k !== 'cash' ? 'A cash deposit starts from a cash account' : move === 'cash_withdrawal' && k === 'cash' ? 'Withdraw from a bank, wallet or card' : null);
  const toRule = (k: string) => (move === 'cash_withdrawal' && k !== 'cash' ? 'A cash withdrawal goes into a cash account' : move === 'cash_deposit' && k !== 'savings' && k !== 'current' ? 'Deposit into a bank account' : null);
  const categories = data.categories.filter((c) => c.kind === (kind === 'income' ? 'income' : 'expense'));

  const action = useCallback(async (): Promise<Result<unknown, AppError>> => {
    const a = parsePaise(amount);
    if (!a.ok) return err({ code: 'validation', message: 'Check the amount.', fieldErrors: { amount: moneyError(a.error) } });
    const occurredAt = fromLocalDateTime(date, time, tz);
    const common = { amount: a.value, occurredAt, tzOffsetMin: tz, reference: reference || null, notes: notes || null };
    if (editId) {
      return services.transactions.update({ id: editId, ...common, description: description || null, accountId, fromAccountId: fromId, toAccountId: toId, categoryId });
    }
    if (kind === 'transfer') {
      const f = fee ? parsePaise(fee) : null;
      if (f && !f.ok) return err({ code: 'validation', message: 'Check the fee.', fieldErrors: { fee: moneyError(f.error) } });
      return services.transactions.createTransfer({ type: move, ...common, fromAccountId: fromId, toAccountId: toId, description: description || null, fee: f?.ok ? f.value : null, status: pending ? 'pending' : 'completed' });
    }
    if (kind === 'refund') {
      return services.transactions.recordRefund({ refundOfId: refundOf?.id ?? null, ...common, accountId, categoryId: refundOf ? null : categoryId, description: description || null, status: pending ? 'pending' : 'completed' });
    }
    if (!confirmedDupe && accountId) {
      const found = await services.transactions.possibleDuplicates({ type: kind, amount: a.value, accountIds: [accountId], occurredAt, tzOffsetMin: tz });
      if (found.length) {
        setDupes(found);
        return err({ code: 'conflict', kind: 'already_exists', message: 'Looks like a possible duplicate. Confirm to save anyway.' });
      }
    }
    return services.transactions.create({ type: kind, ...common, accountId, categoryId, description, status: pending ? 'pending' : 'completed' });
  }, [amount, date, time, tz, reference, notes, editId, services, description, accountId, fromId, toId, categoryId, kind, fee, move, pending, refundOf, confirmedDupe]);

  const { submit, busy, success, fieldErrors, formError } = useSubmit(action, () => navigation.goBack());

  useEffect(() => {
    if (confirmedDupe) void submit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmedDupe]);

  const discardDialog = useDiscardGuard(form !== initialForm && !success);

  const parsedAmount = parsePaise(amount);
  const exceedsRefund = kind === 'refund' && refundable !== null && parsedAmount.ok && parsedAmount.value > refundable;

  return (
    <Screen footer={<Button label={editId ? 'Save changes' : 'Save'} onPress={submit} loading={busy} success={success} disabled={exceedsRefund} />}>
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
        <Segmented<Move> label="Transfer kind" value={move} onChange={setMove} options={[{ value: 'transfer', label: 'Own accounts' }, { value: 'cash_withdrawal', label: 'Withdraw cash' }, { value: 'cash_deposit', label: 'Deposit cash' }]} />
      ) : null}

      {kind === 'refund' ? (
        <Card onPress={editId ? undefined : () => setPickOriginal(true)} accessibilityLabel="Choose the original purchase">
          {refundOf ? (
            <ListRow icon="undo-2" title={`Refund of ${refundOf.description}`} detail={refundable !== null ? `${money.format(refundable)} left to refund of ${money.format(refundOf.amount)}` : money.format(refundOf.amount)} right={editId ? <View /> : undefined} />
          ) : (
            <ListRow icon="undo-2" title="Link the original purchase" detail="Recommended: the refund then reduces that category's spending" />
          )}
        </Card>
      ) : null}

      <AmountInput value={amount} onChangeText={setAmount} error={fieldErrors.amount ?? (exceedsRefund ? 'More than what is left to refund.' : null)} autoFocus={!editId} />
      {refundOf && refundable !== null && !editId ? (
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
          {!editId ? <TextField label="Fee (optional, ₹)" value={fee} onChangeText={setFee} keyboardType="decimal-pad" error={fieldErrors.fee} helper="Recorded separately as a Bank charges expense." /> : null}
        </>
      ) : (
        <>
          <TextField label={kind === 'income' ? 'From / description' : 'Merchant / description'} value={description} onChangeText={setDescription} error={fieldErrors.description} maxLength={120} placeholder={kind === 'income' ? 'Salary' : 'Swiggy'} />
          <SelectField label={kind === 'income' ? 'Received in' : kind === 'refund' ? 'Refunded to' : 'Paid from'} value={accountId} onChange={setAccountId} options={accountOptions()} error={fieldErrors.accountId} />
          {!unclassified && (kind !== 'refund' || !refundOf) ? (
            <SelectField label="Category" value={categoryId} onChange={setCategoryId} options={categories.map((c) => ({ value: c.id, label: c.name, icon: c.icon as never }))} error={fieldErrors.categoryId} />
          ) : null}
        </>
      )}

      <View style={{ flexDirection: 'row', gap: space.md }}>
        <DateField label="Date" value={date} onChange={setDate} />
        <TimeField label="Time" value={time} onChange={setTime} />
      </View>
      <TextField label="Reference / UTR (optional)" value={reference} onChangeText={setReference} autoCapitalize="characters" error={fieldErrors.reference} maxLength={64} />
      <TextField label="Notes (optional)" value={notes} onChangeText={setNotes} multiline error={fieldErrors.notes} maxLength={500} />
      {!editId ? <Checkbox checked={pending} onChange={setPending} label="Still pending (not yet in my balance)" /> : null}
      {formError && !dupes.length ? <Banner tone="danger" text={formError} /> : null}

      {discardDialog}
      <Dialog
        visible={dupes.length > 0}
        title="Possible duplicate"
        body={`You already have ${dupes.length === 1 ? 'a transaction' : `${dupes.length} transactions`} for ${parsedAmount.ok ? money.format(parsedAmount.value) : 'this amount'} on this account within a day: ${dupes.map((d) => d.description).join(', ')}.`}
        confirmLabel="Save anyway"
        cancelLabel="Review"
        onCancel={() => { const id = dupes[0]?.id; setDupes([]); if (id) navigation.navigate('TransactionDetails', { id }); }}
        onConfirm={() => { setDupes([]); setConfirmedDupe(true); }}
      />

      <BottomSheet visible={pickOriginal} onClose={() => setPickOriginal(false)} title="Original purchase">
        {data.recentExpenses.length === 0 ? <Text style={type.body}>No recent expenses to link.</Text> : null}
        {data.status === 'ready'
          ? data.recentExpenses.map((t) => (
              <Pressable key={t.id} accessibilityRole="button" onPress={() => void services.transactions.details(t.id).then((r) => { if (r.ok) { setRefundOf(r.value); setAccountId(r.value.entries[0]?.accountId ?? accountId); } setPickOriginal(false); })} style={{ minHeight: 56, justifyContent: 'center' }}>
                <Text style={type.bodyMedium}>{t.description}</Text>
                <Text style={type.caption}>
                  {t.localDate} · {money.format(t.amount)}
                </Text>
              </Pressable>
            ))
          : null}
        <Button label="No original: choose a category instead" variant="ghost" onPress={() => { setRefundOf(null); setPickOriginal(false); }} />
        <Text style={[type.caption, { color: colors.grey }]}>Without an original, the refund reduces the category you choose.</Text>
      </BottomSheet>
    </Screen>
  );
}

