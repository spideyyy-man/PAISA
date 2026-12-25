import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { paisaAndroid } from '../../../modules/paisa-android';
import { uncountedSpend } from '../../application/use-cases/summaries';
import { displayBalance } from '../../domain/accounts/account';
import { formatMonth, formatRelativeDay } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import {
  AccountCard, Banner, Button, Card, colors, DonutChart, EmptyState, ErrorState, Icon, IconButton, MetricCard, MoneyText, motion, pressedStyle,
  Screen, SectionHeader, size, space, TransactionRow, type, useMoney, useMotionOff, type IconName,
} from '../../design-system';
import { nextNonce, type AppStackParams, type TabParams } from '../../app/navigation/routes';
import { usePreferences } from '../../app/state/preferences';
import { useServices, useSession } from '../../app/state/session';
import { currentSessionEpoch } from '../../app/sessionController';
import { unwrap, useQuery } from '../../app/useQuery';
import { reconciliationLabel } from '../accounts/reconciliationLabel';
import { formatInstant } from '../shared/formatInstant';
import { CoinLoader } from './CoinLoader';

type Props = CompositeScreenProps<BottomTabScreenProps<TabParams, 'Home'>, NativeStackScreenProps<AppStackParams>>;

const SHOWN_BUDGETS = 4;

/** One part of Home that may fail on its own: null means "could not load", never an empty list. */
const optional = <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

/** S20 / P-17. Every figure comes from CalculateDashboardSummary (FINANCIAL_RULES §2.3, §4). */
export function HomeScreen({ navigation }: Props) {
  const services = useServices();
  const name = useSession((s) => s.vault?.displayName ?? '');
  const userId = useSession((s) => s.vault?.userId ?? '');
  const auth = useSession((s) => s.auth);
  const privacy = usePreferences((s) => s.privacyMode);
  const money = useMoney();
  const setPrefs = usePreferences((s) => s.set);
  const [allBudgets, setAllBudgets] = useState(false);
  const [snoozeFailed, setSnoozeFailed] = useState(false);
  const { state, refetch, reload, refreshing } = useQuery(
    async () => {
      const [d, n, waiting, rem, budgets] = await Promise.all([
        unwrap(services.summaries.dashboard()),
        optional(services.notifications.list()),
        optional(services.pending.list()),
        optional(services.reminders.inAppReminder()),
        optional(services.budgets.currentMonth()),
      ]);
      return { d, n, waiting, rem, budgets };
    },
    ['transactions', 'accounts', 'categories', 'collection', 'settings'],
  );

  // Android side of capture status (build support + access granted); the user's opt-in and the last real
  // capture come from collection_health. Re-probed with the data so a revoked permission shows up.
  const [capture, setCapture] = useState<{ sms: boolean; notification: boolean; cutOff: boolean; backlogProblem: boolean; blocked: boolean } | null>(null);
  useEffect(() => {
    let cancelled = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      const [sms, notif, spool, canNotify] = await Promise.all([
        paisaAndroid.isSmsCaptureAvailable(),
        paisaAndroid.isNotificationCaptureAvailable().then((a) => (a ? paisaAndroid.isNotificationAccessEnabled() : false)),
        paisaAndroid.getNotificationSpoolHealth(userId).catch(() => null),
        paisaAndroid.isAvailable() ? paisaAndroid.canNotifyUser() : true,
      ]);
      if (cancelled) return;
      const disconnected = notif && spool?.connected === false;
      setCapture((prev) => ({ sms, notification: notif, cutOff: disconnected && !!prev?.cutOff, backlogProblem: Boolean(spool && (spool.quarantined > 0 || spool.overflowDropped > 0 || spool.failed > 0)), blocked: !canNotify }));
      // Android reconnects a few seconds after Paisa opens, so one "no" is not yet a problem.
      if (disconnected)
        again = setTimeout(() => {
          void paisaAndroid.getNotificationSpoolHealth(userId).catch(() => null).then((s) => {
            if (!cancelled) setCapture((prev) => prev && { ...prev, cutOff: s?.connected === false });
          });
        }, 3000);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
      clearTimeout(again);
    };
  }, [userId, state]);

  /** Takes caught payments out of Android's queue; what it saves refreshes this screen by itself. */
  const [drainFailed, setDrainFailed] = useState(false);
  const drain = useCallback(
    () =>
      services.reminders
        .drainNativeNotifications((item) => services.ingestion.ingestObservation(item), { userId })
        .then(() => setDrainFailed(false))
        .catch(() => setDrainFailed(true)),
    [services, userId],
  );

  /** Account names stay out of Android's reminder when the phone has more than one profile. */
  const reminderOptions = useCallback(async () => {
    const users = auth ? await auth.listUsers().catch(() => null) : null;
    return users ? { isMultiUserDevice: users.length > 1 } : undefined;
  }, [auth]);

  useEffect(() => {
    const epoch = currentSessionEpoch();
    const syncNative = () => {
      // Without this permission the capture pop-up is silently dropped by Android.
      void services.catalog.collectionHealth().then((c) => {
        if (c.some((s) => (s.source === 'sms' || s.source === 'notification') && s.enabled)) return paisaAndroid.requestNotificationPermission();
      });
      void paisaAndroid.getPendingShare().then((s) => {
        if (s) navigation.navigate('ShareReceipt', { receivedAt: s.receivedAt });
      });
      // A tap on a "Transaction tracked" notification leaves its tx id on the launch intent; pull it here.
      void paisaAndroid.consumePendingTransaction().then((pendingTxId) => {
        // The capture pop-up carries 'pending'; other notifications carry a transaction id.
        if (pendingTxId === 'pending') {
          void paisaAndroid.cancelCaptureAlerts();
          // The app may have come back on a pushed screen, where navigate would open a second copy of the tabs.
          navigation.popTo('MainTabs', { screen: 'Pending' });
        }
        else if (pendingTxId) navigation.navigate('TransactionDetails', { id: pendingTxId });
      });
      void drain();
      void reminderOptions().then((opts) => services.reminders.syncSchedule(opts));
    };
    syncNative();
    const sub = AppState.addEventListener('change', (s) => {
      // Auto-lock fires on the same 'active' event: leave the share and the tap for after unlock.
      if (s !== 'active' || currentSessionEpoch() !== epoch) return;
      syncNative();
      // shortcut: "today" moves on at the next return to the app or data change, not at midnight on an open screen.
      void reload();
    });
    // A payment caught while Paisa is on screen shows up without leaving the app. In the background it waits for
    // the return above: taking it now would remove the pop-up the user has not seen yet.
    const stopListening = paisaAndroid.addCaptureListener(() => {
      if (AppState.currentState === 'active' && currentSessionEpoch() === epoch) void drain();
    });
    return () => {
      sub.remove();
      stopListening();
    };
  }, [drain, navigation, reload, reminderOptions, services]);

  const refresh = () => {
    void refetch();
    void drain();
  };

  const toPending = () => navigation.navigate('MainTabs', { screen: 'Pending' });

  const togglePrivacy = () => {
    setPrefs({ privacyMode: !privacy });
    void services.catalog.setSetting('privacy_mode', !privacy);
  };
  const toTransactions = (filters?: TabParams['Transactions']) => navigation.navigate('MainTabs', { screen: 'Transactions', params: { ...filters, nonce: nextNonce() } });

  const toAnalytics = () => navigation.navigate('MainTabs', { screen: 'Analytics' });

  const notToday = () =>
    void reminderOptions()
      .then((opts) => services.reminders.snoozeToday(opts))
      .then(() => setSnoozeFailed(false))
      .catch(() => {
        setSnoozeFailed(true);
        void reload();
      });

  const header = (
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel="Profile and settings" onPress={() => navigation.navigate('Settings')} style={({ pressed }) => [styles.avatar, pressed && pressedStyle]}>
        <Text style={type.cardTitle}>{name.slice(0, 1).toUpperCase()}</Text>
      </Pressable>
      <View style={{ flex: 1 }}>
        <Text style={type.caption}>Hello,</Text>
        <Text style={type.section} numberOfLines={1}>
          {name}
        </Text>
      </View>
      <IconButton icon={privacy ? 'eye-off' : 'eye'} label={privacy ? 'Show amounts' : 'Hide amounts'} onPress={togglePrivacy} />
      <IconButton icon="bell" label="Notifications" badge={state.data?.n?.length} onPress={() => navigation.navigate('Notifications')} />
    </View>
  );

  // The last good figures stay on screen when a later read fails; only a first failure is a full-page error.
  const data = state.data;
  if (!data)
    return (
      <Screen background tabBarSpace>
        {header}
        {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : <CoinLoader />}
      </Screen>
    );

  const { d, rem } = data;
  const m = d.metrics;
  const budgets = data.budgets ?? [];
  const waiting = data.waiting?.length ?? 0;
  const short = (v: Paise) => money.format(v, { compactZeroPaise: true });
  const spendTotal = (d.topCategories.reduce((s, c) => s + c.amount, 0) + d.otherCategories) as Paise;
  const started = d.recent.length > 0;

  const uncounted = uncountedSpend(d, data.waiting ?? []);
  const notCounted = (v: Paise) => (v > 0 ? `+ ${short(v)} waiting, not counted` : null);
  const uncountedNote = notCounted(uncounted);
  const todayNote = notCounted(uncountedSpend({ unsortedOutgoing: d.unsortedToday, month: { start: d.today, end: d.today } }, data.waiting ?? []));
  const change = d.spendingChange;
  const changeNote =
    change === null || privacy ? null : change === 0 ? 'Same as at this point last month' : `${short(Math.abs(change) as Paise)} ${change < 0 ? 'less' : 'more'} than at this point last month`;
  // Not said twice when all of it is from today.
  const monthNote = (uncountedNote === todayNote ? null : uncountedNote) ?? changeNote;
  const expensesNote = [m.refunds ? (privacy ? 'after refunds' : `after ${short(m.refunds)} refunds`) : null, uncountedNote].filter(Boolean).join(' · ') || undefined;

  const source = (s: 'sms' | 'notification' | 'csv_import') => d.collection.find((c) => c.source === s);
  const capturing = (['sms', 'notification'] as const).some((s) => capture?.[s] && source(s)?.enabled);
  const lastImport = source('csv_import')?.lastSuccessAt;
  const collectionRows: CollectionRow[] = [
    captureStatusRow('message-square', 'Bank SMS', source('sms'), capture?.sms ?? null),
    captureStatusRow('bell', 'Payment alerts', source('notification'), capture?.notification ?? null, capture?.cutOff),
    ...(lastImport ? [{ icon: 'file-up' as const, live: true, text: `Last statement import ${formatInstant(lastImport)}` }] : []),
    ...(capture?.backlogProblem ? [{ icon: 'triangle-alert' as const, live: false, problem: true as const, text: 'Some captured alerts could not be queued or read. Open Collection health.' }] : []),
  ];

  return (
    <Screen background tabBarSpace onRefresh={refresh} refreshing={refreshing}>
      {header}
      {state.status === 'error' ? (
        <Banner tone="danger" text="Could not refresh. These figures may be out of date. Tap to try again." onPress={refresh} />
      ) : drainFailed || !data.n || !data.waiting || !rem || !data.budgets ? (
        <Banner tone="warning" text="Some of Home could not load. Tap to try again." onPress={refresh} />
      ) : null}
      {capture?.blocked && capturing ? (
        <Banner tone="warning" text="Notifications are off, so you won't see payments as they are caught. Tap to turn them on." onPress={() => void Linking.openSettings()} />
      ) : null}
      {waiting > 0 ? (
        <Pressable accessibilityRole="button" accessibilityHint="Opens Pending" onPress={toPending} style={({ pressed }) => [styles.pending, pressed && pressedStyle]}>
          <Text style={[type.money, { color: colors.onLime }]}>{waiting}</Text>
          <Text style={[type.cardTitle, { color: colors.onLime, flex: 1 }]}>payment{waiting === 1 ? '' : 's'} to check</Text>
          <Icon name="arrow-right" color={colors.onLime} />
        </Pressable>
      ) : null}
      {rem?.show ? (
        <View style={{ gap: space.sm }}>
          <Banner
            tone="info"
            icon="scale"
            hint="Opens reconciliation"
            text={`Reconcile today: ${rem.accountNames.slice(0, 2).join(', ')}${rem.accountNames.length > 2 ? ` +${rem.accountNames.length - 2} more` : ''}`}
            onPress={() => navigation.navigate('Reconcile', rem.accountId ? { accountId: rem.accountId } : undefined)}
          />
          <Button label="Not today" variant="secondary" accessibilityHint="Hides this reminder until tomorrow" onPress={notToday} />
          {snoozeFailed ? <Text style={[type.caption, { color: colors.danger }]} accessibilityLiveRegion="polite">Could not hide this reminder. Try again.</Text> : null}
        </View>
      ) : null}
      {!d.hasAccounts ? (
        <Card>
          <EmptyState icon="wallet" title="Add your first account" body="Paisa calculates your balances from your accounts and the transactions you record. Nothing is shown until there is real data." action="Add account" onAction={() => navigation.navigate('AccountForm')} />
        </Card>
      ) : (
        <>
          {started ? (
            <Card
              style={styles.hero}
              accessibilityLabel={`Spent today, ${money.speak(d.spentToday)}${todayNote ? `. ${todayNote}` : ''}. This month, ${money.speak(m.expenses)}${monthNote ? `. ${monthNote}` : ''}. Show today's spending`}
              onPress={() => toTransactions({ filters: { range: { start: d.today, end: d.today }, types: ['expense', 'refund'], label: 'Expenses' } })}
            >
              <Text style={type.caption}>Spent today</Text>
              <MoneyText value={d.spentToday} style={type.money} compact />
              {todayNote ? <Text style={type.caption}>{todayNote}</Text> : null}
              <View style={styles.monthLine}>
                <Text style={type.caption}>This month</Text>
                <MoneyText value={m.expenses} compact />
              </View>
              {monthNote ? <Text style={type.caption}>{monthNote}</Text> : null}
            </Card>
          ) : null}

          {/* Before the first record, the starter card below offers the same action. */}
          {started && d.accounts.length ? (
            <View style={styles.quick}>
              {(['expense', 'income', 'transfer'] as const).map((t) => (
                <Button key={t} label={t === 'expense' ? 'Expense' : t === 'income' ? 'Income' : 'Transfer'} variant="secondary" onPress={() => navigation.navigate('AddTransaction', { type: t })} style={{ flexGrow: 1 }} />
              ))}
            </View>
          ) : null}

          {budgets.length ? (
            <>
              <SectionHeader title="Monthly budgets" action="Edit" onAction={() => navigation.navigate('Categories')} />
              <Card style={styles.budgets}>
                {(allBudgets ? budgets : budgets.slice(0, SHOWN_BUDGETS)).map((b) => {
                  const spent = Math.max(0, b.spent) as Paise;
                  // Hidden amounts hide how close to the limit it is, too.
                  const over = !privacy && spent > b.limit;
                  const near = !privacy && !over && spent * 10 >= b.limit * 8;
                  const rest = Math.abs(b.limit - spent) as Paise;
                  const left = (amount: string) => (over ? `${amount} over budget` : rest === 0 ? 'Fully used' : `${amount} left${near ? ' · nearly used' : ''}`);
                  const color = over ? colors.danger : near ? colors.warning : undefined;
                  return (
                    <Pressable
                      key={b.categoryId}
                      accessibilityRole="button"
                      accessibilityLabel={`${b.name} budget: spent ${money.speak(spent)} of ${money.speak(b.limit)}${privacy ? '' : `, ${left(money.speak(rest))}`}. Show transactions`}
                      onPress={() => toTransactions({ filters: { range: d.month, categoryIds: [b.categoryId], types: ['expense', 'refund'], label: b.name } })}
                      style={({ pressed }) => [styles.budget, pressed && pressedStyle]}
                    >
                      <View style={styles.budgetRow}>
                        <Text style={[type.bodyMedium, { flexShrink: 1 }]} numberOfLines={2}>
                          {b.name}
                        </Text>
                        <Text style={type.caption}>
                          {short(spent)} of {short(b.limit)}
                        </Text>
                      </View>
                      <BudgetBar used={privacy ? 0 : Math.min(1, spent / b.limit)} color={color ?? colors.lime} />
                      {privacy ? null : <Text style={[type.caption, color && { color }]}>{left(short(rest))}</Text>}
                    </Pressable>
                  );
                })}
                {budgets.length > SHOWN_BUDGETS ? <Button label={allBudgets ? 'Show fewer' : `Show all ${budgets.length} budgets`} variant="ghost" onPress={() => setAllBudgets((v) => !v)} /> : null}
              </Card>
            </>
          ) : null}

          {started ? (
            <>
              <SectionHeader title="Where the money went" action="Details" onAction={toAnalytics} />
              <Card style={styles.breakdown}>
                {spendTotal > 0 ? (
                  <DonutChart
                    centerLabel="This month"
                    total={spendTotal}
                    slices={[...d.topCategories.map((c) => ({ id: c.categoryId, label: c.name, value: c.amount })), ...(d.otherCategories > 0 ? [{ id: 'other', label: 'Other', value: d.otherCategories }] : [])]}
                    onSelect={(id) => (id === 'other' ? toAnalytics() : toTransactions({ filters: { range: d.month, categoryIds: [id], types: ['expense', 'refund'], label: d.topCategories.find((c) => c.categoryId === id)?.name } }))}
                  />
                ) : null}
                {d.netRefunds > 0 ? (
                  <Text style={type.caption}>{`Net refund ${short(d.netRefunds)} from other categories, so spending is ${short(m.expenses)}.`}</Text>
                ) : spendTotal === 0 ? (
                  <Text style={[type.body, { color: colors.grey }]}>No spending recorded this month yet.</Text>
                ) : null}
              </Card>

              <SectionHeader title={formatMonth(d.month.start)} action="Analytics" onAction={toAnalytics} />
              <View style={styles.grid}>
                <MetricCard label="Income" value={m.income} tone="income" onPress={() => toTransactions({ filters: { range: d.month, types: ['income'], label: 'Income' } })} />
                <MetricCard label="Expenses" value={m.expenses} tone="expense" note={expensesNote} onPress={() => toTransactions({ filters: { range: d.month, types: ['expense', 'refund'], label: 'Expenses' } })} />
              </View>
              <View style={styles.grid}>
                <MetricCard label="Net cash flow" value={m.netCashFlow} tone={privacy ? 'neutral' : m.netCashFlow >= 0 ? 'income' : 'expense'} note="Transfers not counted" />
                <MetricCard label="Transactions" value={m.transactionCount} onPress={() => toTransactions({ filters: { range: d.month } })} />
              </View>

              <SectionHeader title="Recent" action="See all" onAction={() => toTransactions()} />
              {d.recent.map((t) => (
                <TransactionRow key={t.id} item={t} dateLabel={formatRelativeDay(t.localDate, d.today)} onPress={(id) => navigation.navigate('TransactionDetails', { id })} />
              ))}
            </>
          ) : d.accounts.length ? (
            <Card>
              <EmptyState icon="receipt" title="Record your first payment" body="Add one yourself, or let Paisa catch bank SMS and payment alerts on this phone." action="Add expense" onAction={() => navigation.navigate('AddTransaction', { type: 'expense' })} />
              <View style={{ gap: space.sm }}>
                {source('sms')?.enabled || source('notification')?.enabled ? null : <Button label="Record payments automatically" variant="secondary" onPress={() => navigation.navigate('Collection')} />}
                <Button label="Import a statement" variant="secondary" onPress={() => navigation.navigate('ImportStatement')} />
              </View>
            </Card>
          ) : null}

          <Card style={styles.hero}>
            <Text style={type.caption}>Net position · calculated</Text>
            <MoneyText value={d.netPosition} style={type.money} />
            <View style={styles.heroRow}>
              <View style={{ flex: 1 }}>
                <Text style={type.caption}>Assets</Text>
                <MoneyText value={d.assets} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={type.caption}>Card outstanding</Text>
                <MoneyText value={d.liabilities} />
              </View>
            </View>
            {d.pendingTotal !== 0 ? <Text style={type.caption} accessibilityLabel={`Not cleared, not in balance: ${money.speak(d.pendingTotal)}`}>{`Not cleared, not in balance: ${money.format(d.pendingTotal)}`}</Text> : null}
          </Card>

          <SectionHeader title="Accounts" action="See all" onAction={() => navigation.navigate('MainTabs', { screen: 'Accounts' })} />
          {d.accounts.length === 0 ? (
            <>
              <Text style={[type.body, { color: colors.grey }]}>No active accounts.</Text>
              <Button label="Add account" variant="secondary" onPress={() => navigation.navigate('AccountForm')} />
            </>
          ) : null}
          {d.accounts.slice(0, 4).map((a) => (
            <AccountCard key={a.id} name={a.name} kind={a.kind} institution={a.institution} last4={a.last4} balance={a.displayBalance} pending={displayBalance(a.kind, a.pending)} reconciliation={reconciliationLabel(a.reconciliation, money.format)} onPress={() => navigation.navigate('AccountDetails', { id: a.id })} />
          ))}

          <SectionHeader title="Collection" action="Health" onAction={() => navigation.navigate('CollectionHealth')} />
          <Card onPress={() => navigation.navigate('CollectionHealth')} accessibilityLabel={['Collection health', ...collectionRows.map((r) => r.text)].join('. ')}>
            {collectionRows.map((row) => (
              <View key={row.text} style={styles.health}>
                <Icon name={row.icon} color={row.problem ? colors.warning : row.live ? colors.lime : colors.grey} size={20} />
                <Text style={[type.body, { flex: 1 }, !row.live && !row.problem && { color: colors.grey }]}>{row.text}</Text>
              </View>
            ))}
          </Card>
        </>
      )}
    </Screen>
  );
}

/** Fills to `used` (0 to 1) with a transform only, so it stays cheap on slow phones. */
function BudgetBar({ used, color }: { used: number; color: string }) {
  const off = useMotionOff();
  const fill = useSharedValue(off ? used : 0);
  useEffect(() => {
    fill.set(off ? used : withTiming(used, { duration: motion.count, easing: Easing.out(Easing.cubic) }));
  }, [fill, off, used]);
  const style = useAnimatedStyle(() => ({ transform: [{ scaleX: fill.value }] }));
  return (
    <View style={styles.track}>
      <Animated.View style={[styles.fill, { backgroundColor: color }, style]} />
    </View>
  );
}

/** `problem` marks a source that is on but losing payments, so it never looks like one that is off. */
type CollectionRow = { icon: IconName; live: boolean; problem?: true; text: string };

/**
 * One collection line. "On" needs all three: the user turned the source on, Android access is granted
 * (and the build includes it), and it says when a real event last arrived rather than implying one did.
 */
export function captureStatusRow(
  icon: 'message-square' | 'bell',
  label: string,
  health: { enabled: boolean; lastSuccessAt: number | null; lastErrorAt: number | null } | undefined,
  androidReady: boolean | null,
  /** Access is granted, but Android has stopped sending. */
  cutOff = false,
): CollectionRow {
  if (!health?.enabled) return { icon, live: false, text: `${label}: off` };
  if (androidReady === null) return { icon, live: false, text: `${label}: checking…` };
  if (!androidReady) return { icon, live: false, problem: true, text: `${label}: turned on, but Android access is missing` };
  if (cutOff) return { icon, live: false, problem: true, text: `${label}: Android has disconnected Paisa. Open Collection health.` };
  if (health.lastErrorAt && (!health.lastSuccessAt || health.lastErrorAt > health.lastSuccessAt)) return { icon, live: false, problem: true, text: `${label}: last payment could not be saved` };
  return {
    icon,
    live: true,
    text: health.lastSuccessAt ? `${label}: on · last captured ${formatInstant(health.lastSuccessAt)}` : `${label}: on · nothing captured yet`,
  };
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  avatar: { width: size.touch, height: size.touch, borderRadius: size.touch / 2, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.outline, alignItems: 'center', justifyContent: 'center' },
  hero: { padding: space.xl, gap: space.sm, borderWidth: 1, borderColor: colors.divider },
  monthLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: space.md },
  heroRow: { flexDirection: 'row', gap: space.lg, marginTop: space.sm },
  grid: { flexDirection: 'row', gap: space.md },
  breakdown: { gap: space.md },
  budgets: { gap: space.md },
  budget: { gap: space.xs, minHeight: size.touch, justifyContent: 'center' },
  budgetRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: space.sm },
  track: { height: 6, borderRadius: 3, backgroundColor: colors.outline, overflow: 'hidden' },
  fill: { height: 6, width: '100%', transformOrigin: 'left' },
  quick: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  pending: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderRadius: 16, backgroundColor: colors.lime },
  health: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 32 },
});
