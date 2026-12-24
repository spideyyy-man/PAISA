import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { paisaAndroid } from '../../../modules/paisa-android';
import { formatMonth } from '../../domain/dates/localDate';
import { formatPaise, type Paise } from '../../domain/money/paise';
import {
  AccountCard, Banner, Button, Card, colors, DonutChart, EmptyState, ErrorState, Icon, IconButton, MetricCard, MoneyText, Screen,
  SectionHeader, space, TransactionRow, type, useMoney,
} from '../../design-system';
import { nextNonce, type AppStackParams, type TabParams } from '../../app/navigation/routes';
import { usePreferences } from '../../app/state/preferences';
import { useServices, useSession } from '../../app/state/session';
import { currentSessionEpoch } from '../../app/sessionController';
import { unwrap, useQuery } from '../../app/useQuery';
import { reconciliationLabel } from '../accounts/reconciliationLabel';
import { CoinLoader } from './CoinLoader';

type Props = CompositeScreenProps<BottomTabScreenProps<TabParams, 'Home'>, NativeStackScreenProps<AppStackParams>>;

/** S20 / P-17. Every figure comes from CalculateDashboardSummary (FINANCIAL_RULES §2.3, §4). */
export function HomeScreen({ navigation }: Props) {
  const services = useServices();
  const name = useSession((s) => s.vault?.displayName ?? '');
  const userId = useSession((s) => s.vault?.userId ?? '');
  const auth = useSession((s) => s.auth);
  const privacy = usePreferences((s) => s.privacyMode);
  const money = useMoney();
  const setPrefs = usePreferences((s) => s.set);
  const { state, refetch, refreshing } = useQuery(
    async () => ({
      d: await unwrap(services.summaries.dashboard()),
      n: await services.notifications.list(),
      waiting: (await services.pending.list()).length,
      rem: await services.reminders.inAppReminder(),
      budgets: await services.budgets.currentMonth(),
    }),
    ['transactions', 'accounts', 'categories', 'collection', 'settings'],
  );

  // Android side of capture status (build support + access granted); the user's opt-in and the last real
  // capture come from collection_health. Re-probed with the data so a revoked permission shows up.
  const [capture, setCapture] = useState<{ sms: boolean; notification: boolean; backlogProblem: boolean; blocked: boolean } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [sms, notif, spool, canNotify] = await Promise.all([
        paisaAndroid.isSmsCaptureAvailable(),
        paisaAndroid.isNotificationCaptureAvailable().then((a) => (a ? paisaAndroid.isNotificationAccessEnabled() : false)),
        paisaAndroid.getNotificationSpoolHealth(userId).catch(() => null),
        paisaAndroid.isAvailable() ? paisaAndroid.canNotifyUser() : true,
      ]);
      if (!cancelled) setCapture({ sms, notification: notif, backlogProblem: Boolean(spool && (spool.quarantined > 0 || spool.overflowDropped > 0)), blocked: !canNotify });
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [userId, state]);

  useEffect(() => {
    const epoch = currentSessionEpoch();
    const syncNative = () => {
      // Auto-lock fires on the same 'active' event: leave the share and the tap for after unlock.
      if (currentSessionEpoch() !== epoch) return;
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
          navigation.navigate('MainTabs', { screen: 'Pending' });
        }
        else if (pendingTxId) navigation.navigate('TransactionDetails', { id: pendingTxId });
      });
      void services.reminders.drainNativeNotifications((item) => services.ingestion.ingestObservation(item), { userId });
      void (async () => {
        const users = auth ? await auth.listUsers().catch(() => null) : null;
        const opts = users ? { isMultiUserDevice: users.length > 1 } : undefined;
        await services.reminders.syncSchedule(opts);
      })();
    };
    syncNative();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') syncNative();
    });
    return () => sub.remove();
  }, [auth, navigation, services, userId]);

  const toPending = () => navigation.navigate('MainTabs', { screen: 'Pending' });

  const togglePrivacy = () => {
    setPrefs({ privacyMode: !privacy });
    void services.catalog.setSetting('privacy_mode', !privacy);
  };
  const toTransactions = (filters?: TabParams['Transactions']) => navigation.navigate('MainTabs', { screen: 'Transactions', params: { ...filters, nonce: nextNonce() } });

  const header = (
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel="Profile and settings" onPress={() => navigation.navigate('Settings')} style={styles.avatar}>
        <Text style={[type.cardTitle, { color: colors.onLime }]}>{name.slice(0, 1).toUpperCase()}</Text>
      </Pressable>
      <View style={{ flex: 1 }}>
        <Text style={type.caption}>Hello,</Text>
        <Text style={type.section} numberOfLines={1}>
          {name}
        </Text>
      </View>
      <IconButton icon="bell" label="Notifications" badge={state.status === 'ready' ? state.data.n.length : undefined} onPress={() => navigation.navigate('Notifications')} />
    </View>
  );

  if (state.status === 'loading')
    return (
      <Screen background tabBarSpace>
        {header}
        <CoinLoader />
      </Screen>
    );
  if (state.status === 'error')
    return (
      <Screen background tabBarSpace>
        {header}
        <ErrorState message={state.message} onRetry={refetch} />
      </Screen>
    );

  const d = state.data.d;
  const m = d.metrics;
  const spendTotal = (d.topCategories.reduce((s, c) => s + c.amount, 0) + d.otherCategories) as Paise;
  const csv = d.collection.find((c) => c.source === 'csv_import');
  const collectionRows = [
    { icon: 'pencil' as const, live: true, text: 'Manual entry working' },
    {
      icon: 'file-up' as const,
      live: true,
      text: csv?.lastSuccessAt ? `Last statement import ${new Date(csv.lastSuccessAt).toLocaleDateString('en-IN')}` : 'No statements imported',
    },
    captureStatusRow('message-square', 'Bank SMS', d.collection.find((c) => c.source === 'sms'), capture?.sms ?? null),
    captureStatusRow('bell', 'Payment alerts', d.collection.find((c) => c.source === 'notification'), capture?.notification ?? null),
    ...(capture?.backlogProblem ? [{ icon: 'triangle-alert' as const, live: false, text: 'Some captured alerts could not be queued or read. Open Collection health.' }] : []),
  ];

  return (
    <Screen background tabBarSpace onRefresh={refetch} refreshing={refreshing}>
      {header}
      {capture?.blocked && (capture.sms || capture.notification) ? (
        <Pressable accessibilityRole="button" onPress={() => void Linking.openSettings()}>
          <Banner tone="warning" icon="triangle-alert" text="Notifications are off, so you won't see payments as they are caught. Tap to turn them on." />
        </Pressable>
      ) : null}
      {state.data.waiting > 0 ? (
        <Pressable accessibilityRole="button" accessibilityHint="Opens Pending" onPress={toPending} style={styles.pending}>
          <Text style={[type.money, { color: colors.onLime }]}>{state.data.waiting}</Text>
          <Text style={[type.cardTitle, { color: colors.onLime, flex: 1 }]}>payment{state.data.waiting === 1 ? '' : 's'} to tick or cross</Text>
          <Icon name="arrow-right" color={colors.onLime} />
        </Pressable>
      ) : null}
      {!d.hasAccounts ? (
        <Card>
          <EmptyState icon="wallet" title="Add your first account" body="Paisa calculates your balances from your accounts and the transactions you record. Nothing is shown until there is real data." action="Add account" onAction={() => navigation.navigate('AccountForm')} />
        </Card>
      ) : (
        <>
          <Card style={styles.hero}>
            <View style={styles.heroTop}>
              <Text style={type.caption}>Net position · calculated</Text>
              <IconButton icon={privacy ? 'eye-off' : 'eye'} label={privacy ? 'Show amounts' : 'Hide amounts'} onPress={togglePrivacy} color={colors.grey} />
            </View>
            <MoneyText value={d.netPosition} style={type.money} countUp />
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
            {d.pendingTotal !== 0 ? <MoneyText value={d.pendingTotal} prefix="Pending, not in balance: " style={type.caption} tone="transfer" /> : null}
          </Card>

          <SectionHeader title="Where the money went" action="Details" onAction={() => navigation.navigate('MainTabs', { screen: 'Analytics' })} />
          <Card>
            {spendTotal > 0 ? (
              <DonutChart
                centerLabel="This month"
                total={spendTotal}
                slices={[...d.topCategories.map((c) => ({ id: c.categoryId, label: c.name, value: c.amount })), ...(d.otherCategories > 0 ? [{ id: 'other', label: 'Other', value: d.otherCategories }] : [])]}
                onSelect={(id) => id !== 'other' && toTransactions({ filters: { range: d.month, categoryIds: [id], types: ['expense', 'refund'], label: 'Category this month' } })}
              />
            ) : (
              <Text style={[type.body, { color: colors.grey }]}>No spending recorded this month yet.</Text>
            )}
          </Card>

          {state.data.budgets.length ? (
            <>
              <SectionHeader title="Monthly budgets" action="Edit" onAction={() => navigation.navigate('Categories')} />
              <Card style={styles.budgets}>
                {state.data.budgets.map((b) => {
                  const over = b.spent > b.limit;
                  const used = privacy ? 0 : Math.min(1, Math.max(0, b.spent / b.limit));
                  return (
                    <View
                      key={b.categoryId}
                      accessible
                      accessibilityLabel={`${b.name} budget: spent ${money.speak(b.spent)} of ${money.speak(b.limit)}${over ? ', over budget' : ''}`}
                      style={{ gap: space.xs }}
                    >
                      <View style={styles.budgetRow}>
                        <Text style={[type.bodyMedium, { flex: 1 }]} numberOfLines={1}>
                          {b.name}
                        </Text>
                        <Text style={[type.caption, over && { color: colors.danger }]}>
                          {money.format(b.spent, { compactZeroPaise: true })} of {money.format(b.limit, { compactZeroPaise: true })}
                          {over ? ' · over budget' : ''}
                        </Text>
                      </View>
                      <View style={styles.track}>
                        <View style={[styles.fill, { width: `${used * 100}%` }, over && { backgroundColor: colors.danger }]} />
                      </View>
                    </View>
                  );
                })}
              </Card>
            </>
          ) : null}

          <SectionHeader title={formatMonth(d.month.start)} action="Analytics" onAction={() => navigation.navigate('MainTabs', { screen: 'Analytics' })} />
          <View style={styles.grid}>
            <MetricCard label="Income" value={m.income} tone="income" onPress={() => toTransactions({ filters: { range: d.month, types: ['income'], label: 'Income this month' } })} />
            <MetricCard label="Expenses" value={m.expenses} tone="expense" note={m.refunds ? (privacy ? 'after refunds' : `after ${formatPaise(m.refunds, { compactZeroPaise: true })} refunds`) : undefined} onPress={() => toTransactions({ filters: { range: d.month, types: ['expense', 'refund'], label: 'Expenses this month' } })} />
          </View>
          <View style={styles.grid}>
            <MetricCard label="Net cash flow" value={m.netCashFlow} tone={m.netCashFlow >= 0 ? 'income' : 'expense'} note="Transfers not counted" />
            <MetricCard label="Transactions" value={m.transactionCount} onPress={() => toTransactions({ filters: { range: d.month, label: 'This month' } })} />
          </View>

          {state.data.rem.show ? (
            <Pressable accessibilityRole="button" accessibilityHint="Opens reconciliation" onPress={() => navigation.navigate('Reconcile')}>
              <Banner
                tone="info"
                icon="scale"
                text={`Reconcile today: ${state.data.rem.accountNames.slice(0, 2).join(', ')}${state.data.rem.accountNames.length > 2 ? ` +${state.data.rem.accountNames.length - 2} more` : ''}`}
              />
            </Pressable>
          ) : null}

          <View style={styles.quick}>
            {(['expense', 'income', 'transfer'] as const).map((t) => (
              <Button key={t} label={t === 'expense' ? 'Expense' : t === 'income' ? 'Income' : 'Transfer'} variant="secondary" icon={t === 'expense' ? 'arrow-up-right' : t === 'income' ? 'arrow-down-left' : 'arrow-left-right'} onPress={() => navigation.navigate('AddTransaction', { type: t })} style={{ flex: 1 }} />
            ))}
          </View>

          <SectionHeader title="Accounts" action="See all" onAction={() => navigation.navigate('MainTabs', { screen: 'Accounts' })} />
          {d.accounts.slice(0, 4).map((a) => (
            <AccountCard key={a.id} name={a.name} kind={a.kind} institution={a.institution} last4={a.last4} balance={a.displayBalance} pending={a.pending} reconciliation={reconciliationLabel(a.reconciliation, money.format)} onPress={() => navigation.navigate('AccountDetails', { id: a.id })} />
          ))}

          <SectionHeader title="Recent" action="See all" onAction={() => toTransactions()} />
          {d.recent.length === 0 ? <Text style={[type.body, { color: colors.grey }]}>No transactions yet. Tap + to add one.</Text> : null}
          {d.recent.map((t) => (
            <TransactionRow key={t.id} item={t} showDate onPress={(id) => navigation.navigate('TransactionDetails', { id })} />
          ))}

          <SectionHeader title="Collection" action="Health" onAction={() => navigation.navigate('CollectionHealth')} />
          <Card onPress={() => navigation.navigate('CollectionHealth')} accessibilityLabel="Collection health">
            {collectionRows.map((row) => (
              <View key={row.text} style={styles.health}>
                <Icon name={row.icon} color={row.live ? colors.lime : colors.disabled} size={20} />
                <Text style={[type.body, { flex: 1 }, !row.live && { color: colors.grey }]} accessibilityLabel={row.live ? row.text : `${row.text} (not available)`}>
                  {row.text}
                </Text>
              </View>
            ))}
          </Card>
        </>
      )}
    </Screen>
  );
}

/**
 * One collection line. "On" needs all three: the user turned the source on, Android access is granted
 * (and the build includes it), and it says when a real event last arrived rather than implying one did.
 */
export function captureStatusRow(
  icon: 'message-square' | 'bell',
  label: string,
  health: { enabled: boolean; lastSuccessAt: number | null } | undefined,
  androidReady: boolean | null,
): { icon: 'message-square' | 'bell'; live: boolean; text: string } {
  if (!health?.enabled) return { icon, live: false, text: `${label}: off` };
  if (androidReady === null) return { icon, live: false, text: `${label}: checking…` };
  if (!androidReady) return { icon, live: false, text: `${label}: turned on, but Android access is missing` };
  return {
    icon,
    live: true,
    text: health.lastSuccessAt ? `${label}: on · last captured ${new Date(health.lastSuccessAt).toLocaleDateString('en-IN')}` : `${label}: on · nothing captured yet`,
  };
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
  hero: { padding: space.xl, gap: space.sm, borderWidth: 1, borderColor: colors.divider },
  heroTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginVertical: -space.sm },
  heroRow: { flexDirection: 'row', gap: space.lg, marginTop: space.sm },
  grid: { flexDirection: 'row', gap: space.md },
  budgets: { gap: space.md },
  budgetRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  track: { height: 6, borderRadius: 3, backgroundColor: colors.divider, overflow: 'hidden' },
  fill: { height: 6, backgroundColor: colors.lime },
  quick: { flexDirection: 'row', gap: space.sm },
  pending: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderRadius: 16, backgroundColor: colors.lime },
  health: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 32 },
});
