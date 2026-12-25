import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { BackHandler, StyleSheet, Text, View } from 'react-native';
import { addDays, addMonths, formatLocalDate, daysBetween, endOfMonth, formatMonth, monthRange, weekRange, type LocalDate, type LocalDateRange } from '../../domain/dates/localDate';
import { subtractPaise, type Paise } from '../../domain/money/paise';
import {
  Banner, BarChart, BottomSheet, Button, Card, colors, DateField, DonutChart, EmptyState, ErrorState, IconButton, LineChart, ListRow, MetricCard,
  MoneyText, Screen, SectionHeader, Segmented, shareLabel, SkeletonRows, space, type, useMoney,
} from '../../design-system';
import { nextNonce, type AppStackParams, type TabParams } from '../../app/navigation/routes';
import { usePreferences } from '../../app/state/preferences';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { UnsortedBanner } from './UnsortedBanner';

type Props = CompositeScreenProps<BottomTabScreenProps<TabParams, 'Analytics'>, NativeStackScreenProps<AppStackParams>>;
type Span = 'week' | 'month' | '3m' | '6m' | '12m' | 'custom';
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (month: LocalDate) => MONTHS[Number(month.slice(5, 7)) - 1]!;
/** "Jan '26", for charts that hold the same month twice. */
const monthAndYear = (month: LocalDate) => `${monthName(month)} '${month.slice(2, 4)}`;

export const NOT_REFRESHED = 'Could not refresh. These figures may be out of date. Tap to try again.';

/** S60–S65 / P-18, P-19. Charts use calculated data only; transfers never appear in income/expense. */
export function AnalyticsScreen({ navigation }: Props) {
  const services = useServices();
  const [span, setSpan] = useState<Span>('month');
  const [anchor, setAnchor] = useState(() => services.summaries.today());
  /** What "Next period" and the week view are measured from. */
  const today = services.summaries.today();
  const money = useMoney();
  const hidden = usePreferences((s) => s.privacyMode);
  const [customRange, setCustomRange] = useState<LocalDateRange>(() => monthRange(services.summaries.today()));
  // The sheet edits a copy, so nothing changes until Apply.
  const [draft, setDraft] = useState(customRange);
  const [customOpen, setCustomOpen] = useState(false);
  const [listMode, setListMode] = useState(false);
  /** The period a month was opened from. */
  const [back, setBack] = useState<{ span: Span; anchor: LocalDate; customRange: LocalDateRange; label: string } | null>(null);
  const goBack = useCallback(() => {
    if (!back) return;
    setSpan(back.span);
    setAnchor(back.anchor);
    setCustomRange(back.customRange);
    setBack(null);
  }, [back, setSpan, setAnchor, setCustomRange, setBack]);
  useEffect(() => {
    if (!back) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!navigation.isFocused()) return false;
      goBack();
      return true;
    });
    return () => sub.remove();
  }, [back, navigation, goBack]);

  const range: LocalDateRange =
    span === 'custom'
      ? customRange
      : span === 'week'
        ? weekRange(anchor)
        : span === 'month'
        ? monthRange(anchor)
        : services.summaries.presetRange(span, anchor);

  const label =
    span === 'custom' || span === 'week'
      ? `${formatLocalDate(range.start)} – ${formatLocalDate(range.end)}`
      : span === 'month'
        ? formatMonth(range.start)
        : `${formatMonth(range.start)} – ${formatMonth(range.end)}`;

  const { state, refetch, refreshing } = useQuery(
    async () => {
      const [a, waiting] = await Promise.all([unwrap(services.summaries.analytics(range)), services.pending.list().catch(() => null)]);
      return { a, waiting };
    },
    ['transactions', 'categories', 'accounts', 'collection'],
    [range.start, range.end],
  );
  // The last good report stays while another period loads (dimmed and not tappable) or a refresh fails.
  const [kept, setKept] = useState(state.data);
  if (state.data && state.data !== kept) setKept(state.data);
  const report = state.data ?? kept;
  const stale = !!report && (report.a.range.start !== range.start || report.a.range.end !== range.end);

  const toTx = (filters: NonNullable<TabParams['Transactions']>['filters']) => navigation.navigate('MainTabs', { screen: 'Transactions', params: { filters: { ...filters, from: 'Analytics' }, nonce: nextNonce() } });
  const step = (by: 1 | -1) => {
    setBack(null);
    setAnchor(span === 'week' ? addDays(anchor, 7 * by) : addMonths(anchor, span === 'month' ? by : by * Number(span.replace('m', ''))));
  };
  const pickSpan = (next: Span) => {
    setBack(null);
    // From a period that contains today, a week or month means this one, not the one the period starts in.
    if (today >= range.start && today <= range.end) setAnchor(today);
    setSpan(next);
  };
  /** The days of a month the report covers: a custom period may start or end inside one. */
  const daysIn = (month: LocalDate, covered = report?.a.range ?? range): LocalDateRange & { cut: boolean } => {
    const whole = { start: month, end: endOfMonth(month) };
    const start = whole.start < covered.start ? covered.start : whole.start;
    const end = whole.end > covered.end ? covered.end : whole.end;
    return { start, end, cut: start !== whole.start || end !== whole.end };
  };
  const monthTitle = (month: LocalDate) => {
    const { start, end, cut } = daysIn(month);
    return !cut ? formatMonth(month) : start === end ? formatLocalDate(start) : `${formatLocalDate(start)} – ${formatLocalDate(end)}`;
  };
  const openMonth = (month: LocalDate) => {
    const { start, end, cut } = daysIn(month);
    setBack({ span, anchor, customRange, label });
    if (cut) {
      setCustomRange({ start, end });
      return;
    }
    setSpan('month');
    setAnchor(month);
  };
  const openDay = (day: LocalDate) => toTx({ range: { start: day, end: day }, types: ['income', 'expense', 'refund'], label: 'Income and expenses' });
  const openCustom = () => {
    setDraft(range);
    setCustomOpen(true);
  };
  /** One day or month of the list view: the same figures the charts show. */
  const flowRow = (key: string, title: string, income: Paise, expenses: Paise, onPress: () => void) => {
    const net = subtractPaise(income, expenses);
    return (
      <ListRow
        key={key}
        title={title}
        detail={`In ${money.format(income, { compactZeroPaise: true })} · Out ${money.format(expenses, { compactZeroPaise: true })}`}
        right={
          <View style={styles.right}>
            <MoneyText value={net} sign="always" tone={hidden ? 'neutral' : net >= 0 ? 'income' : 'expense'} />
            <Text style={type.caption}>Net</Text>
          </View>
        }
        onPress={onPress}
      />
    );
  };

  return (
    <Screen tabBarSpace onRefresh={refetch} refreshing={refreshing}>
      <View style={styles.headerRow}>
        <Text style={[type.page, { flex: 1 }]} accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit>
          Analytics
        </Text>
        <Button label={listMode ? 'View charts' : 'View as list'} variant="ghost" onPress={() => setListMode((v) => !v)} />
      </View>

      <Button label="History by category and account" variant="secondary" icon="calendar" onPress={() => navigation.navigate('CategoryReport')} />

      <Segmented<Exclude<Span, 'custom'>>
        label="Range"
        value={span === 'custom' ? null : span}
        onChange={pickSpan}
        options={[
          { value: 'week', label: 'Week' },
          { value: 'month', label: 'Month' },
          { value: '3m', label: '3M' },
          { value: '6m', label: '6M' },
          { value: '12m', label: '12M' },
        ]}
      />

      <View style={styles.nav}>
        {span !== 'custom' ? <IconButton icon="arrow-left" label="Previous period" onPress={() => step(-1)} /> : null}
        <Text style={[type.cardTitle, { flex: 1, textAlign: 'center' }]}>{label}</Text>
        {span !== 'custom' ? <IconButton icon="arrow-right" label="Next period" onPress={() => step(1)} disabled={range.end >= today} /> : null}
        <IconButton icon="calendar" label="Custom period" onPress={openCustom} />
      </View>
      {back ? <Button label={`Back to ${back.label}`} variant="ghost" icon="arrow-left" onPress={goBack} /> : null}

      {state.status === 'loading' && !report ? <SkeletonRows count={5} /> : null}
      {state.status === 'error' && (!report || stale) ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {report && !(state.status === 'error' && stale)
        ? (() => {
            const a = report.a;
            const m = a.metrics;
            const spendTotal = a.spending.reduce((s, c) => s + c.amount, 0) as Paise;
            const incomeTotal = a.income.reduce((s, c) => s + c.amount, 0) as Paise;
            const top = a.spending.slice(0, a.spending.length > 6 ? 5 : 6);
            const rest = (spendTotal - top.reduce((s, c) => s + c.amount, 0)) as Paise;
            const from = formatLocalDate(a.previousRange.start);
            const before = a.previousRange.start === a.previousRange.end ? from : `${from} – ${formatLocalDate(a.previousRange.end)}`;
            const delta = a.expenseDelta;
            const change = Math.abs(delta) as Paise;
            const compare = (amount: string) =>
              a.previous.transactionCount === 0
                ? `Nothing recorded for ${before}`
                : delta === 0
                  ? `Same as ${before}`
                  : `${amount} ${delta > 0 ? 'more' : 'less'} than ${before}`;
            const moved = a.days.filter((d) => d.income || d.expenses);
            const byDayOnly = a.days.length > 0 && a.days.length <= 7;
            // A longer period ends its day chart at today, or at the last day with money if that is later.
            const lastMoved = moved[moved.length - 1]?.date ?? today;
            const days = byDayOnly ? a.days : !moved.length || listMode ? moved : a.days.filter((d) => d.date <= today || d.date <= lastMoved);
            const manyMonths = a.months.length > 12;
            const page = (body: ReactNode) => (
              <View style={[styles.report, stale && styles.stale]} pointerEvents={stale ? 'none' : 'auto'}>
                {state.status === 'error' ? (
                  <Banner tone="danger" text={NOT_REFRESHED} onPress={refetch} />
                ) : null}
                <UnsortedBanner posted={a.unclassified} waiting={report.waiting} range={a.range} onOpen={() => navigation.navigate('MainTabs', { screen: 'Pending' })} onRetry={refetch} />
                {body}
              </View>
            );
            if (m.transactionCount === 0)
              return page(<EmptyState icon="chart-pie" title="No data for this period" body={`Nothing recorded between ${formatLocalDate(a.range.start)} and ${formatLocalDate(a.range.end)}.`} />);
            return page(
              <>
                <View style={styles.grid}>
                  <MetricCard label="Income" value={m.income} tone="income" onPress={() => toTx({ range, types: ['income'], label: 'Income' })} />
                  <MetricCard label="Expenses" value={m.expenses} tone="expense" note={m.refunds ? (hidden ? 'after refunds' : `after ${money.format(m.refunds, { compactZeroPaise: true })} refunds`) : undefined} onPress={() => toTx({ range, types: ['expense', 'refund'], label: 'Expenses' })} />
                </View>
                <Card style={styles.net}>
                  <Text style={type.caption}>Net cash flow · transfers not counted</Text>
                  <MoneyText value={m.netCashFlow} tone={hidden ? 'neutral' : m.netCashFlow >= 0 ? 'income' : 'expense'} style={type.metric} sign="always" />
                  {hidden ? null : (
                    <>
                      <Text style={[type.caption, styles.compareTitle]}>Spending vs previous period</Text>
                      <Text style={[type.captionMedium, { color: colors.white }]} accessibilityLabel={compare(money.speak(change))}>
                        {compare(money.format(change, { compactZeroPaise: true }))}
                      </Text>
                    </>
                  )}
                </Card>

                {days.length ? (
                  <>
                    <SectionHeader title="Day by day" />
                    <Card>
                      {listMode ? (
                        days.map((d) => flowRow(d.date, formatLocalDate(d.date), d.income, d.expenses, () => openDay(d.date)))
                      ) : (
                        <BarChart
                          points={days.map((d) => ({
                            key: d.date,
                            ...(byDayOnly ? { label: DAYS[daysBetween(weekRange(d.date).start, d.date)]! } : { label: String(Number(d.date.slice(8))), spoken: formatLocalDate(d.date) }),
                            income: d.income,
                            expenses: d.expenses,
                          }))}
                          onSelect={(day) => openDay(day as LocalDate)}
                        />
                      )}
                    </Card>
                  </>
                ) : null}

                {!byDayOnly && a.months.length > 1 ? (
                  <>
                    {!listMode ? (
                      <>
                        <SectionHeader title="Income vs expenses" />
                        <Card>
                          <BarChart
                            points={a.months.map((p) => ({ key: p.month, label: manyMonths && p.month.slice(5, 7) === '01' ? monthAndYear(p.month) : monthName(p.month), spoken: monthTitle(p.month), income: p.income, expenses: p.expenses }))}
                            onSelect={(month) => openMonth(month as LocalDate)}
                          />
                        </Card>
                        <SectionHeader title="Net cash flow trend" />
                        <Card>
                          <LineChart
                            points={a.months.map((p) => ({ key: p.month, label: manyMonths ? monthAndYear(p.month) : monthName(p.month), spoken: monthTitle(p.month), value: p.net }))}
                            // Too narrow to tap past 7 months; the rows below open each one.
                            onSelect={a.months.length > 7 ? undefined : (month) => openMonth(month as LocalDate)}
                          />
                        </Card>
                      </>
                    ) : null}
                    <SectionHeader title="Monthly history" />
                    <Card>
                      {a.months.map((p) => flowRow(p.month, monthTitle(p.month), p.income, p.expenses, () => openMonth(p.month)))}
                    </Card>
                  </>
                ) : null}

                <SectionHeader title="Spending by category" />
                <Card>
                  {a.spending.length || a.netRefunds.length ? (
                    <>
                      {!listMode && a.spending.length ? (
                        <DonutChart
                          centerLabel="Spent"
                          total={spendTotal}
                          slices={[
                            ...top.map((c) => ({ id: c.categoryId, label: c.name, value: c.amount })),
                            ...(rest > 0 ? [{ id: 'other', label: 'Other', value: rest, static: true }] : []),
                          ]}
                          onSelect={(id) => toTx({ range, categoryIds: [id], types: ['expense', 'refund'], label: a.spending.find((c) => c.categoryId === id)?.name })}
                        />
                      ) : null}
                      <View style={!listMode ? { marginTop: space.md } : undefined}>
                        {/* The chart's legend already names, and opens, the biggest ones. */}
                        {(listMode ? a.spending : a.spending.slice(top.length)).map((c) => (
                          <ListRow key={c.categoryId} icon={c.icon as never} title={c.name} detail={hidden ? undefined : `${shareLabel(c.amount, spendTotal)} of spending`} right={<MoneyText value={c.amount} />} onPress={() => toTx({ range, categoryIds: [c.categoryId], types: ['expense', 'refund'], label: c.name })} />
                        ))}
                        {a.netRefunds.map((c) => (
                          <ListRow key={c.categoryId} icon={c.icon as never} title={c.name} detail="Net refund" right={<MoneyText value={c.amount} />} onPress={() => toTx({ range, categoryIds: [c.categoryId], types: ['expense', 'refund'], label: c.name })} />
                        ))}
                      </View>
                    </>
                  ) : (
                    <Text style={[type.body, { color: colors.grey }]}>No spending in this period.</Text>
                  )}
                </Card>

                {a.payees.length ? (
                  <>
                    <SectionHeader title="Top payees" />
                    <Card>
                      {a.payees.map((p) => (
                        <ListRow key={p.name} title={p.name} detail={`${p.count} payment${p.count === 1 ? '' : 's'}`} right={<MoneyText value={p.amount} />} onPress={() => toTx({ range, types: ['expense', 'refund'], payees: p.descriptions, label: p.name })} />
                      ))}
                    </Card>
                  </>
                ) : null}

                <SectionHeader title="Income sources" />
                <Card>
                  {a.income.length ? (
                    a.income.map((c) => (
                      <ListRow
                        key={c.categoryId}
                        icon={c.icon as never}
                        title={c.name}
                        detail={hidden ? undefined : `${shareLabel(c.amount, incomeTotal)} of income`}
                        right={<MoneyText value={c.amount} tone="income" />}
                        onPress={() => toTx({ range, categoryIds: [c.categoryId], types: ['income'], label: c.name })}
                      />
                    ))
                  ) : (
                    <Text style={[type.body, { color: colors.grey }]}>No income in this period.</Text>
                  )}
                </Card>

                {a.accounts.length ? (
                  <>
                    <SectionHeader title="Accounts" />
                    <Card>
                      {a.accounts.map((f) => (
                        <ListRow
                          key={f.accountId}
                          icon="wallet"
                          title={f.name}
                          detail={`${f.count} transaction${f.count === 1 ? '' : 's'} · money in / out`}
                          right={
                            <View style={styles.right}>
                              <MoneyText value={f.inflow} sign="always" />
                              <MoneyText value={-f.outflow as Paise} />
                            </View>
                          }
                          onPress={() => toTx({ range, accountIds: [f.accountId], label: f.name })}
                        />
                      ))}
                      <Text style={[type.caption, { marginTop: space.sm }]}>Money in and out of each account, including transfers between your own accounts.</Text>
                    </Card>
                  </>
                ) : null}
              </>,
            );
          })()
        : null}

      <BottomSheet
        visible={customOpen}
        onClose={() => setCustomOpen(false)}
        title="Custom period"
        footer={
          <Button
            label="Apply"
            onPress={() => {
              setBack(null);
              setCustomRange(draft);
              setSpan('custom');
              setCustomOpen(false);
            }}
            disabled={draft.start > draft.end}
          />
        }
      >
        <DateField label="From" value={draft.start} onChange={(d) => setDraft({ ...draft, start: d })} />
        <DateField label="To" value={draft.end} onChange={(d) => setDraft({ ...draft, end: d })} error={draft.start > draft.end ? '“To” must be on or after “From”.' : null} />
      </BottomSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  nav: { flexDirection: 'row', alignItems: 'center' },
  grid: { flexDirection: 'row', gap: space.md },
  net: { gap: space.xs },
  compareTitle: { marginTop: space.sm },
  right: { alignItems: 'flex-end' },
  report: { gap: space.lg },
  stale: { opacity: 0.4 },
});
