import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { FadeOut, LinearTransition } from 'react-native-reanimated';
import { paisaAndroid, TRACKER_SOURCE_LABEL } from '../../../modules/paisa-android';
import type { PendingItem, PendingUndo } from '../../application/use-cases/pending';
import type { AccountKind } from '../../domain/accounts/account';
import { formatLocalDate, formatRelativeDay, toLocalTime, type LocalDate } from '../../domain/dates/localDate';
import { paiseToInput, parsePaise } from '../../domain/money/paise';
import { merchantKeyOf, type MerchantTargetType } from '../../domain/transactions/merchantMemory';
import {
  amountEcho, Banner, BottomSheet, Button, Card, colors, Dialog, EmptyState, ErrorState, FilterChip, Icon, IconButton, motion, pressedStyle, radius, Screen,
  ScreenHeader, SectionHeader, SelectField, size, SkeletonRows, space, TextField, type, useMoney, useMotionOff,
} from '../../design-system';
import type { AppStackParams, TabParams } from '../../app/navigation/routes';
import { usePreferences } from '../../app/state/preferences';
import { useServices, useSession } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { useSettle } from '../shared/useSettle';

type Props = CompositeScreenProps<BottomTabScreenProps<TabParams, 'Pending'>, NativeStackScreenProps<AppStackParams>>;
type Category = { id: string; name: string; kind: 'expense' | 'income'; archivedAt: number | null };
type Account = { id: string; name: string; kind: AccountKind };
type Notice = { text: string; problem?: boolean; openId?: string | null };

const OTHER: Record<'debit' | 'credit', { value: MerchantTargetType; label: string }[]> = {
  debit: [
    { value: 'transfer', label: 'To my own account' },
    { value: 'cash_withdrawal', label: 'Cash withdrawal' },
  ],
  credit: [
    { value: 'refund', label: 'Refund' },
    { value: 'transfer', label: 'From my own account' },
    { value: 'cash_deposit', label: 'Cash deposit' },
  ],
};

const NOT_SAVED = 'Could not save that. Try again.';
/** Categories on the card itself; the rest are one tap away. */
const CARD_CATEGORIES = 5;

const nameOf = (item: PendingItem) => item.description || (item.direction === 'credit' ? 'Money received' : 'Payment');

/** One waiting payment: amount, what it was, then cross or tick. */
function PendingCard({ item, today, categories, accounts, isSettling, revealed, onReveal, onChanged, onDone, onRemoved, onProblem, onAddAccount }: {
  item: PendingItem;
  today: LocalDate;
  categories: Category[];
  accounts: Account[];
  isSettling: () => boolean;
  revealed: boolean;
  onReveal: () => void;
  /** Whether the card holds something other than what it was given. */
  onChanged: (changed: boolean) => void;
  onDone: (message: string, openId: string | null) => void;
  onRemoved: (undo: PendingUndo) => void;
  onProblem: (message: string) => void;
  onAddAccount: () => void;
}) {
  const services = useServices();
  const hideAmounts = usePreferences((s) => s.privacyMode);
  const [amountText, setAmountText] = useState(paiseToInput(item.amount));
  const [nameText, setNameText] = useState('');
  const [targetType, setTargetType] = useState(item.targetType);
  // Undefined until the user picks, so a better suggestion still shows and typed text is kept.
  const [pickedCategory, setPickedCategory] = useState<string | null>();
  const [pickedAccount, setPickedAccount] = useState<string>();
  const [pickedOther, setPickedOther] = useState<string>();
  const [allOpen, setAllOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ at: 'amount' | 'account' | 'category' | 'other'; text: string } | null>(null);

  const incoming = item.direction === 'credit';
  const plainType: MerchantTargetType = incoming ? 'income' : 'expense';
  const suggested = targetType === item.targetType;
  const accountId = pickedAccount ?? item.accountId ?? (accounts.length === 1 ? accounts[0]!.id : null);
  const categoryId = pickedCategory !== undefined ? pickedCategory : suggested ? item.categoryId : null;

  const byCategory = targetType === 'expense' || targetType === 'income' || targetType === 'refund';
  const otherAccountsFor = (t: MerchantTargetType) => accounts.filter((a) => a.id !== accountId && (t === 'transfer' || a.kind === 'cash'));
  const otherAccounts = otherAccountsFor(targetType);
  const otherId = otherAccounts.find((a) => a.id === (pickedOther ?? (suggested ? item.counterpartyAccountId : null)))?.id ?? null;

  const ownKind = accounts.find((a) => a.id === accountId)?.kind;
  // Cash cannot be withdrawn from cash, and is only deposited in a bank account (buildLedgerEntries).
  const fits = (t: MerchantTargetType) => !ownKind || (t === 'cash_withdrawal' ? ownKind !== 'cash' : t !== 'cash_deposit' || ownKind === 'savings' || ownKind === 'current');

  const changed =
    amountText !== paiseToInput(item.amount) ||
    nameText !== '' ||
    !suggested ||
    (pickedCategory !== undefined && pickedCategory !== item.categoryId) ||
    (pickedAccount !== undefined && pickedAccount !== item.accountId) ||
    (!byCategory && pickedOther !== undefined && pickedOther !== item.counterpartyAccountId);
  useEffect(() => {
    onChanged(changed);
  }, [changed, onChanged]);

  const addOther = targetType === 'transfer' ? 'Add your other account first.' : 'Add a cash account first.';

  const kind = targetType === 'income' ? 'income' : 'expense';
  const usable = categories.filter((c) => c.kind === kind && !c.archivedAt && !c.name.startsWith('Uncategorised'));
  // The suggested one leads. One chosen from the full list joins the front, so it is always visible.
  const ordered = [...usable].sort((a, b) => Number(b.id === item.categoryId) - Number(a.id === item.categoryId));
  const few = ordered.length <= CARD_CATEGORIES + 1 ? ordered : ordered.slice(0, CARD_CATEGORIES);
  const chosen = ordered.find((c) => c.id === categoryId);
  const chips = chosen && !few.includes(chosen) ? [chosen, ...few] : few;

  const name = nameOf(item);
  const unnamed = merchantKeyOf(item.description) === null;
  const amountLabel = incoming ? 'Amount received' : 'Amount paid';
  const spokenAmount = unnamed ? amountLabel : `${amountLabel} ${incoming ? 'from' : 'to'} ${name}`;
  const masked = hideAmounts && !revealed;
  const half = 126 * useWindowDimensions().fontScale;

  const pickCategory = (id: string) => {
    setError(null);
    setPickedCategory(id === categoryId ? null : id);
  };

  const attempt = async (work: () => Promise<void>) => {
    if (busy || isSettling()) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch {
      onProblem(NOT_SAVED);
    } finally {
      setBusy(false);
    }
  };

  const tick = () =>
    attempt(async () => {
      const amount = parsePaise(amountText);
      if (!amount.ok || amount.value <= 0) return setError({ at: 'amount', text: 'Enter a valid amount.' });
      const typedName = unnamed ? nameText.trim() : '';
      // Without an account nothing is posted yet, so these would be lost.
      if (!accountId && (amount.value !== item.amount || typedName)) return setError({ at: 'account', text: 'Choose an account to keep what you changed.' });
      // Checked before anything is posted.
      if (!fits(targetType)) return setError({ at: 'account', text: targetType === 'cash_deposit' ? 'Cash is deposited in a savings or current account.' : 'Cash is withdrawn from a bank account, wallet or card.' });
      // A type the user picked is saved only with its details, so without them it would be lost.
      if (!suggested && !(byCategory ? categoryId : otherId)) return setError(byCategory ? { at: 'category', text: 'Choose a category.' } : { at: 'other', text: 'Choose the other account.' });
      // A suggestion nobody touched is not an answer: without an account the tick just keeps the payment for later.
      const untouched = !accountId && suggested && pickedCategory === undefined && pickedOther === undefined;
      const res = await services.pending.record(item, {
        amount: amount.value,
        accountId,
        targetType,
        categoryId: untouched ? null : categoryId,
        counterpartyAccountId: byCategory || untouched ? null : otherId,
        description: typedName || undefined,
      });
      if (!res.ok) {
        if (res.error.code === 'invariant' && res.error.rule === 'pending.account') return setError({ at: 'account', text: res.error.message });
        // Part of it may already be saved, which replaces this card, so the message goes to the page.
        return onProblem(res.error.message);
      }
      onDone(res.value.done ? `Recorded ${typedName || name}.` : `${typedName || name} kept in Pending. Add its details any time.`, res.value.done ? res.value.transactionId : null);
    });

  const cross = () =>
    attempt(async () => {
      const res = await services.pending.reject(item);
      if (res.ok) onRemoved(res.value);
      else onProblem(res.error.message);
    });

  return (
    <Card style={{ gap: space.md }}>
      <View style={styles.title}>
        <Icon name={incoming ? 'arrow-down-left' : 'arrow-up-right'} color={incoming ? colors.lime : colors.white} />
        <View style={styles.titleText}>
          <Text style={type.cardTitle} numberOfLines={2}>{name}</Text>
          <Text style={type.caption}>
            {formatRelativeDay(item.localDate, today)} · {toLocalTime(item.occurredAt, item.tzOffsetMin)} · {TRACKER_SOURCE_LABEL[item.source]}
          </Text>
        </View>
      </View>
      {item.duplicate ? (
        <Banner tone="warning" icon="triangle-alert" text={`May be the same as ${item.duplicate.description} on ${formatLocalDate(item.duplicate.localDate)}. Remove it only if it is.`} />
      ) : null}
      {item.unconfirmed ? <Banner tone="warning" text="Not confirmed by the bank yet. Record it only if it went through." /> : null}
      {/* Side by side, so the tick stays in view; large text puts them under each other. */}
      <View style={styles.pair}>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: masked ? '100%' : half }}>
          {masked ? (
            <Button variant="secondary" icon="eye" label={`${spokenAmount} is hidden. Tap to show and edit`} onPress={onReveal} />
          ) : (
            <TextField
              label={`${amountLabel} (₹)`}
              spokenLabel={spokenAmount}
              value={amountText}
              onChangeText={(t) => {
                setAmountText(t);
                setError(null);
              }}
              keyboardType="decimal-pad"
              returnKeyType="done"
              error={error?.at === 'amount' ? error.text : null}
              helper={amountEcho(amountText, { allowNegative: false }) ?? undefined}
            />
          )}
        </View>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: half }}>
          {accounts.length ? (
            <SelectField
              label="Account"
              spokenLabel={`Account for ${name}`}
              value={accountId}
              placeholder={accountId ? 'Archived account' : 'Which account?'}
              onChange={(id) => {
                setPickedAccount(id);
                setError(null);
              }}
              options={accounts.map((a) => ({ value: a.id, label: a.name }))}
              error={error?.at === 'account' ? error.text : null}
            />
          ) : (
            <>
              <Button label="Add an account" variant="secondary" icon="plus" onPress={onAddAccount} />
              {error?.at === 'account' ? <Banner tone="danger" text={error.text} /> : null}
            </>
          )}
        </View>
      </View>
      {unnamed ? (
        <>
          {item.rawText && !masked ? <Text style={type.caption}>{item.rawText}</Text> : null}
          <TextField
            label={incoming ? 'Received from' : 'Paid to'}
            value={nameText}
            onChangeText={(t) => {
              setNameText(t);
            }}
            placeholder="Name (optional)"
            maxLength={120}
            returnKeyType="done"
          />
        </>
      ) : null}
      {byCategory ? (
        <View>
          <Text style={type.captionMedium}>Category</Text>
          <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
            {chips.map((c) => (
              <FilterChip key={c.id} label={c.name} selected={c.id === categoryId} onPress={() => pickCategory(c.id)} />
            ))}
            {few.length < ordered.length ? <FilterChip label="All categories" selected={false} onPress={() => setAllOpen(true)} /> : null}
          </ScrollView>
          {error?.at === 'category' ? <Banner tone="danger" text={error.text} /> : null}
          <BottomSheet visible={allOpen} onClose={() => setAllOpen(false)} title="All categories">
            <View style={styles.chips}>
              {ordered.map((c) => (
                <FilterChip
                  key={c.id}
                  label={c.name}
                  selected={c.id === categoryId}
                  onPress={() => {
                    pickCategory(c.id);
                    setAllOpen(false);
                  }}
                />
              ))}
            </View>
          </BottomSheet>
        </View>
      ) : otherAccounts.length ? (
        <SelectField
          label="Other account"
          spokenLabel={`Other account for ${name}`}
          value={otherId}
          placeholder="Choose account"
          onChange={(id) => {
            setPickedOther(id);
            setError(null);
          }}
          options={otherAccounts.map((a) => ({ value: a.id, label: a.name }))}
          error={error?.at === 'other' ? error.text : null}
        />
      ) : (
        <>
          {error?.at === 'other' ? <Banner tone="danger" text={addOther} /> : <Text style={type.caption}>{addOther}</Text>}
          {accounts.length ? <Button label="Add an account" variant="secondary" icon="plus" onPress={onAddAccount} /> : null}
        </>
      )}
      <View>
        <Text style={type.captionMedium}>Or was it</Text>
        <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
          {OTHER[item.direction].filter((o) => fits(o.value) || o.value === targetType).map((o) => (
            <FilterChip
              key={o.value}
              label={o.label}
              selected={o.value === targetType}
              onPress={() => {
                const next = o.value === targetType ? plainType : o.value;
                const options = otherAccountsFor(next);
                setError(null);
                setTargetType(next);
                setPickedCategory(undefined);
                setPickedOther(options.length === 1 ? options[0]!.id : undefined);
              }}
            />
          ))}
        </ScrollView>
      </View>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Remove: ${name}`} accessibilityHint="Not a real payment" disabled={busy} onPress={() => void cross()} style={({ pressed }) => [styles.action, styles.cross, busy && styles.busy, pressed && pressedStyle]}>
          <Icon name="x" color={colors.danger} />
          <Text style={[type.button, styles.actionText, { color: colors.danger }]}>Remove</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`Record: ${name}`} disabled={busy} onPress={() => void tick()} style={({ pressed }) => [styles.action, styles.tick, busy && styles.busy, pressed && pressedStyle]}>
          <Icon name="check" color={colors.onLime} />
          <Text style={[type.button, styles.actionText, { color: colors.onLime }]}>Record</Text>
        </Pressable>
      </View>
    </Card>
  );
}

/** Every captured payment the user has not finished with, on one page. */
export function PendingScreen({ navigation }: Props) {
  const services = useServices();
  const userId = useSession((s) => s.vault?.userId);
  const money = useMoney();
  const off = useMotionOff();
  // Headings and buttons between the cards slide with them, so nothing overlaps.
  const slide = off ? undefined : LinearTransition.duration(motion.reveal);
  const { state, refetch, refreshing } = useQuery(
    async () => ({
      items: await services.pending.list(),
      categories: await services.catalog.listCategories(),
      accounts: (await unwrap(services.accounts.listWithBalances())).accounts,
      capturing: (await services.catalog.collectionHealth()).some((h) => (h.source === 'sms' || h.source === 'notification') && h.enabled),
    }),
    ['transactions', 'categories', 'accounts', 'settings', 'collection'],
  );
  const [notice, setNotice] = useState<Notice | null>(null);
  const [undos, setUndos] = useState<{ undo: PendingUndo; name: string }[]>([]);
  const [undoing, setUndoing] = useState(false);
  /** Cards the user has changed: "Record all ready" leaves them alone. */
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set());
  /** Amounts shown while amounts are hidden; hidden again on leaving the tab. */
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [batch, setBatch] = useState<PendingItem[] | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  // Each card is heavy; a long backlog is shown a screenful at a time.
  const [limit, setLimit] = useState(20);

  // The pop-ups have done their job once the list is on screen.
  useEffect(() => {
    void paisaAndroid.cancelCaptureAlerts().catch(() => undefined);
  }, []);

  const data = state.data;
  const failed = state.status === 'error';
  // The result of a tap, a reload long after it, or a new payment can each move the cards under the finger.
  const result = notice && !notice.problem ? notice.text : '';
  const isSettling = useSettle(data && [failed, undos.length, result, ...data.items.map((i) => `${i.id}:${i.confirmed}:${i.unconfirmed}:${i.duplicate !== null}`)].join());

  // The tab stays mounted, so an old result would otherwise wait here. Undo stays until it is used or closed.
  useEffect(
    () =>
      navigation.addListener('blur', () => {
        setNotice(null);
        setRevealed(new Set());
      }),
    [navigation],
  );

  if (!data)
    return (
      <Screen tabBarSpace>
        <ScreenHeader title="Pending" />
        {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : <SkeletonRows count={4} />}
      </Screen>
    );

  const { items, categories, accounts, capturing } = data;
  const today = services.summaries.today();
  const fresh = items.filter((i) => !i.confirmed);
  const waiting = items.filter((i) => i.confirmed);
  const visible = new Set([...fresh, ...waiting].slice(0, limit));
  const complete = fresh.filter(
    (i) => visible.has(i) && !i.duplicate && !i.unconfirmed && i.categoryId && (i.targetType === 'expense' || i.targetType === 'income') && accounts.some((a) => a.id === i.accountId),
  );
  const ready = complete.filter((i) => !edited.has(i.id));

  /** Also asks Android for payments caught while Paisa was open. Each one saved reloads the list. */
  const refresh = () => {
    setNotice(null);
    refetch();
    if (userId)
      void services.reminders
        .drainNativeNotifications((i) => services.ingestion.ingestObservation(i), { userId })
        .catch(() => setNotice({ text: 'Could not check for new payments. Pull down to try again.', problem: true }));
  };

  const bringBack = async (last: { undo: PendingUndo; name: string }) => {
    setUndoing(true);
    try {
      const res = await services.pending.undo(last.undo);
      if (res.ok) setUndos((s) => s.filter((u) => u !== last));
      setNotice(res.ok ? { text: `${last.name} is back.` } : { text: res.error.message, problem: true });
    } catch {
      setNotice({ text: 'Could not bring that back. Try again.', problem: true });
    } finally {
      setUndoing(false);
    }
  };

  const recordBatch = async (list: PendingItem[]) => {
    setBatchBusy(true);
    let done = 0;
    let problem: string | null = null;
    let at = '';
    try {
      for (const i of list) {
        at = nameOf(i);
        const res = await services.pending.record(i, { amount: i.amount, accountId: i.accountId, targetType: i.targetType, categoryId: i.categoryId, counterpartyAccountId: null });
        if (!res.ok) {
          problem = `${at}: ${res.error.message}`;
          break;
        }
        done++;
      }
    } catch {
      problem = `${at}: ${NOT_SAVED}`;
    }
    setBatchBusy(false);
    setBatch(null);
    setNotice(problem ? { text: `Recorded ${done} of ${list.length}. ${problem}`, problem: true } : { text: `Recorded ${done} payments.` });
  };

  const last = undos.at(-1);
  const feedback = notice || last ? (
    <View style={styles.feedback} accessibilityLiveRegion={notice?.problem ? 'none' : 'polite'}>
      {notice?.problem ? <Banner tone="danger" text={notice.text} /> : notice ? (
        <View style={styles.notice}>
          <Text style={[type.body, styles.titleText]}>{notice.text}</Text>
          {notice.openId ? <Button label="Open" variant="ghost" onPress={() => navigation.navigate('TransactionDetails', { id: notice.openId! })} /> : null}
        </View>
      ) : null}
      {last ? (
        <View style={styles.notice}>
          <Button style={styles.titleText} label={`Undo remove: ${last.name}${undos.length > 1 ? ` (${undos.length})` : ''}`} variant="secondary" loading={undoing} onPress={() => void bringBack(last)} />
          <IconButton icon="x" label="Close undo" disabled={undoing} onPress={() => setUndos((s) => s.slice(0, -1))} />
        </View>
      ) : null}
    </View>
  ) : null;

  // One flat list, so a card that changes group keeps what the user has typed.
  const rows = [{ title: 'New', list: fresh }, { title: 'Waiting for details', list: waiting }].flatMap((g) => {
    const cards = g.list.filter((i) => visible.has(i));
    return cards.length
      ? [
          <Animated.View key={g.title} layout={slide}>
            <SectionHeader title={`${g.title} · ${g.list.length}`} />
          </Animated.View>,
          ...cards.map((item) => (
            <Animated.View
              // A change made elsewhere (details screen, another message) must reset what the card holds.
              key={`${item.id}:${item.amount}:${item.accountId}`}
              layout={slide}
              exiting={off ? undefined : FadeOut.duration(motion.press)}
            >
              <PendingCard
                item={item}
                today={today}
                categories={categories}
                accounts={accounts}
                isSettling={isSettling}
                revealed={revealed.has(item.id)}
                onReveal={() => setRevealed((s) => new Set(s).add(item.id))}
                onChanged={(changed) =>
                  setEdited((s) => {
                    if (s.has(item.id) === changed) return s;
                    const next = new Set(s);
                    if (changed) next.add(item.id);
                    else next.delete(item.id);
                    return next;
                  })
                }
                onDone={(text, openId) => setNotice({ text, openId })}
                onRemoved={(undo) => {
                  setUndos((s) => [...s, { undo, name: nameOf(item) }]);
                  setNotice(null);
                }}
                onProblem={(text) => setNotice({ text: `${nameOf(item)}: ${text}`, problem: true })}
                onAddAccount={() => navigation.navigate('AccountForm')}
              />
            </Animated.View>
          )),
        ]
      : [];
  });

  return (
    // The result of a tick or cross stays on screen however far down the list the card was.
    <Screen onRefresh={refresh} refreshing={refreshing} footer={feedback ?? undefined} tabBarSpace>
      <ScreenHeader title="Pending" />
      {failed ? <Banner tone="danger" text="Could not refresh. This list may be out of date. Pull down to try again." /> : null}
      {items.length > 0 ? null : capturing ? (
        <EmptyState icon="circle-check" title="Nothing pending" body="Payments from bank SMS, payment apps and shared receipts appear here to record or remove." />
      ) : (
        <EmptyState
          icon="message-square"
          title="Nothing pending"
          body="Capture is off, so payments from bank SMS and payment apps will not appear here. Receipts you share still will."
          action="Turn on capture"
          onAction={() => navigation.navigate('Collection')}
        />
      )}
      {/* Editing a card disables this rather than removing it, so the cards stay put. */}
      {complete.length > 1 ? (
        <View style={styles.batch}>
          <Button label={`Record ${ready.length} ready`} variant="secondary" icon="check" accessibilityHint="Shows the list first" disabled={ready.length < 2} onPress={() => setBatch(ready)} />
          <Text style={type.caption}>Payments you have edited are recorded one by one.</Text>
        </View>
      ) : null}
      {rows}
      {items.length > limit ? (
        <Animated.View layout={slide}>
          <Button label="Show more" variant="secondary" onPress={() => setLimit(limit + 20)} />
        </Animated.View>
      ) : null}
      <Dialog
        visible={batch !== null}
        title={`Record ${batch?.length ?? 0} payments?`}
        confirmLabel="Record"
        loading={batchBusy}
        onCancel={() => setBatch(null)}
        onConfirm={() => {
          if (batch) void recordBatch(batch);
        }}
      >
        {batch?.map((i) => {
          const category = categories.find((c) => c.id === i.categoryId)?.name;
          const account = accounts.find((a) => a.id === i.accountId)?.name;
          return (
            <View key={i.id} accessible>
              <Text style={type.bodyMedium}>{nameOf(i)}</Text>
              <Text style={type.caption} accessibilityLabel={`${money.speak(i.amount)}, ${category}, ${account}`}>
                {i.direction === 'credit' ? '+' : ''}{money.format(i.amount)} · {category} · {account}
              </Text>
            </View>
          );
        })}
      </Dialog>
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { flexDirection: 'row', gap: space.sm },
  batch: { gap: space.xs },
  titleText: { flex: 1 },
  // The chips are 48dp tall already, so rows need no gap.
  chips: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.sm },
  row: { flexDirection: 'row', gap: space.sm },
  pair: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  action: { flexGrow: 1, flexDirection: 'row', gap: space.sm, paddingHorizontal: space.sm, minHeight: 56, borderRadius: radius.button, alignItems: 'center', justifyContent: 'center' },
  actionText: { flexShrink: 1, textAlign: 'center' },
  cross: { borderWidth: 1.5, borderColor: colors.danger },
  tick: { backgroundColor: colors.lime },
  busy: { opacity: 0.5 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: size.touch },
  feedback: { marginBottom: size.tabBar, gap: space.sm },
});
