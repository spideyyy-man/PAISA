import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { addDays, addMonths, formatLocalDate, formatMonth, monthRange, weekRange, type LocalDate } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import {
  Banner, Button, Card, colors, EmptyState, ErrorState, IconButton, MoneyText, Screen, ScreenHeader, Segmented, SelectField, SkeletonRows, space,
  TransactionRow, type,
} from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { usePreferences } from '../../app/state/preferences';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { NOT_REFRESHED } from './AnalyticsScreen';
import { UnsortedBanner } from './UnsortedBanner';

const ALL = 'all';
const ALL_INCOME = 'income';
/** A busy month can hold hundreds of records, too many to draw at once. */
const SHOWN_PER_DAY = 5;

/** Pick a category, see each day's total (highest and lowest marked) with that day's records. */
export function CategoryReportScreen({ navigation }: AppScreen<'CategoryReport'>) {
  const services = useServices();
  const hidden = usePreferences((s) => s.privacyMode);
  const [category, setCategory] = useState(ALL);
  const [account, setAccount] = useState(ALL);
  const [span, setSpan] = useState<'week' | 'month'>('month');
  const [anchor, setAnchor] = useState(() => services.summaries.today());
  /** Days listed in full. */
  const [openDays, setOpenDays] = useState<LocalDate[]>([]);
  const today = services.summaries.today();
  const range = span === 'week' ? weekRange(anchor) : monthRange(anchor);
  const period = span === 'week' ? `${formatLocalDate(range.start)} – ${formatLocalDate(range.end)}` : formatMonth(range.start);
  const step = (by: 1 | -1) => setAnchor(span === 'week' ? addDays(anchor, 7 * by) : addMonths(anchor, by));
  const pickSpan = (next: 'week' | 'month') => {
    // From a period that contains today, go to this week or month, not the one the period starts in.
    if (today >= range.start && today <= range.end) setAnchor(today);
    setSpan(next);
  };

  // Loaded apart from the report, so the chosen category and account keep their names while it changes.
  const lists = useQuery(
    async () => {
      const [categories, accounts] = await Promise.all([services.catalog.listCategories(undefined, true), unwrap(services.accounts.listWithBalances())]);
      return { categories, accounts: [...accounts.accounts, ...accounts.archived] };
    },
    ['categories', 'accounts'],
  );
  const categories = lists.state.data?.categories ?? [];
  const accounts = lists.state.data?.accounts ?? [];

  const everything = category === ALL || category === ALL_INCOME;
  const income = category === ALL_INCOME || categories.find((c) => c.id === category)?.kind === 'income';
  const accountId = account === ALL ? null : account;
  const key = [range.start, range.end, category, account].join('|');
  const { state, refetch, refreshing } = useQuery(
    async () => {
      const [report, found, waiting] = await Promise.all([
        services.summaries.categoryReport(range, everything ? null : category, accountId, income ? 'income' : 'expense'),
        // shortcut: counts the newest 1,000 unsorted records, use a sum in SQL if a month ever holds more
        everything
          ? services.transactions.search({ range, types: [income ? 'unclassified_incoming' : 'unclassified_outgoing'], accountIds: accountId ? [accountId] : undefined }, null, 1000)
          : null,
        everything ? services.pending.list().catch(() => null) : [],
      ]);
      // The same records Home and Analytics name: money that moved, or still may.
      const unsorted = (found?.items ?? []).filter((t) => t.status !== 'failed' && t.status !== 'reversed');
      const sum = unsorted.reduce((s, t) => s + t.amount, 0) as Paise;
      const none = 0 as Paise;
      return {
        key, range, span, period, income, report,
        posted: { count: unsorted.length, outgoing: income ? none : sum, incoming: income ? sum : none },
        waiting: waiting && waiting.filter((p) => p.direction === (income ? 'credit' : 'debit') && (!accountId || p.accountId === accountId)),
      };
    },
    ['transactions', 'categories', 'accounts', 'collection'],
    [range.start, range.end, category, account],
  );
  // As in Analytics, the last good report stays while another loads (dimmed and not tappable) or a refresh fails.
  const [kept, setKept] = useState(state.data);
  if (state.data && state.data !== kept) setKept(state.data);
  const shown = state.data ?? kept;
  const stale = !!shown && shown.key !== key;
  const refresh = () => {
    void lists.refetch();
    void refetch();
  };

  return (
    <Screen onRefresh={refresh} refreshing={refreshing || lists.refreshing}>
      <ScreenHeader title="History" onBack={() => navigation.goBack()} />
      {lists.state.status === 'error' ? <Banner text="Could not load your categories and accounts. Tap to try again." onPress={lists.refetch} /> : null}
      <SelectField
        label="Category"
        value={category}
        onChange={setCategory}
        options={[
          { value: ALL, label: 'All spending' },
          { value: ALL_INCOME, label: 'All income' },
          ...categories.map((c) => ({ value: c.id, label: c.name, icon: c.icon as never, detail: `${c.kind === 'income' ? 'Income' : 'Expense'}${c.archivedAt ? ' · Archived' : ''}` })),
        ]}
      />
      <SelectField
        label="Account"
        value={account}
        onChange={setAccount}
        options={[{ value: ALL, label: 'All accounts' }, ...accounts.map((a) => ({ value: a.id, label: a.name, detail: a.archivedAt ? 'Archived' : undefined }))]}
      />
      <Segmented<'week' | 'month'> label="Period" value={span} onChange={pickSpan} options={[{ value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }]} />
      <View style={styles.line}>
        <IconButton icon="arrow-left" label={`Previous ${span}`} onPress={() => step(-1)} />
        <Text style={[type.cardTitle, styles.center]}>{period}</Text>
        <IconButton icon="arrow-right" label={`Next ${span}`} onPress={() => step(1)} disabled={range.end >= today} />
      </View>

      {state.status === 'loading' && !shown ? <SkeletonRows count={5} /> : null}
      {state.status === 'error' && (!shown || stale) ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {shown && !(state.status === 'error' && stale)
        ? (() => {
            const r = shown.report;
            const page = (body: ReactNode) => (
              <View style={[styles.report, stale && styles.stale]} pointerEvents={stale ? 'none' : 'auto'}>
                {state.status === 'error' ? <Banner tone="danger" text={NOT_REFRESHED} onPress={refetch} /> : null}
                <UnsortedBanner posted={shown.posted} waiting={shown.waiting} range={shown.range} onOpen={() => navigation.popTo('MainTabs', { screen: 'Pending' })} onRetry={refetch} />
                {body}
              </View>
            );
            if (!r.days.length) return page(<EmptyState icon="chart-pie" title="No records" body={`Nothing recorded here in ${shown.period}.`} />);
            const max = Math.max(1, ...r.days.map((d) => d.amount));
            const day = (date: string | null) => r.days.find((d) => d.date === date);
            return page(
              <>
                <Card style={styles.group}>
                  <Text style={type.caption}>{`${shown.income ? 'Received' : 'Spent'} in this ${shown.span}`}</Text>
                  <MoneyText value={r.total} style={type.metric} />
                  {([['Highest day', day(r.highest)], ['Lowest day', day(r.lowest)]] as const).map(([name, d]) =>
                    d ? (
                      <View key={name} style={styles.line}>
                        <Text style={[type.caption, styles.flex]}>{`${name} · ${formatLocalDate(d.date)}`}</Text>
                        <MoneyText value={d.amount} />
                      </View>
                    ) : null,
                  )}
                  <Text style={type.caption}>Highest and lowest compare only days with an amount. Pending and failed records are listed but not counted.</Text>
                </Card>

                {r.days.map((d) => {
                  const mark = d.date === r.highest ? 'Highest' : d.date === r.lowest ? 'Lowest' : null;
                  return (
                    <View key={d.date} style={styles.group}>
                      <View style={styles.line}>
                        <Text style={[type.cardTitle, styles.flex]} accessibilityRole="header">
                          {formatLocalDate(d.date)}
                          {mark ? <Text style={[type.captionMedium, { color: colors.lime }]}>{`  ${mark}`}</Text> : null}
                        </Text>
                        <MoneyText value={d.amount} />
                      </View>
                      <View style={styles.track}>
                        <View style={[styles.bar, { width: hidden ? 0 : `${(Math.max(0, d.amount) / max) * 100}%` }]} />
                      </View>
                      {(openDays.includes(d.date) ? d.records : d.records.slice(0, SHOWN_PER_DAY)).map((t) => (
                        <TransactionRow key={t.id} item={t} onPress={(id) => navigation.navigate('TransactionDetails', { id })} />
                      ))}
                      {d.records.length > SHOWN_PER_DAY && !openDays.includes(d.date) ? (
                        <Button label={`Show all ${d.records.length}`} accessibilityHint={formatLocalDate(d.date)} variant="ghost" onPress={() => setOpenDays((v) => [...v, d.date])} />
                      ) : null}
                    </View>
                  );
                })}
                {r.truncated ? <Text style={type.caption}>Only the newest 1,000 records are listed. The totals include everything.</Text> : null}
              </>,
            );
          })()
        : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  report: { gap: space.lg },
  stale: { opacity: 0.4 },
  flex: { flex: 1 },
  center: { flex: 1, textAlign: 'center' },
  line: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  group: { gap: space.xs },
  track: { height: 6, borderRadius: 3, backgroundColor: colors.outline, overflow: 'hidden' },
  bar: { height: 6, backgroundColor: colors.lime },
});
