import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { addDays, addMonths, formatLocalDate, daysBetween, formatMonth, monthRange, weekRange, type LocalDateRange } from '../../domain/dates/localDate';
import { subtractPaise, type Paise } from '../../domain/money/paise';
import {
  BarChart, BottomSheet, Button, Card, colors, DateField, DonutChart, EmptyState, ErrorState, IconButton, LineChart, ListRow, MetricCard,
  MoneyText, Screen, SectionHeader, Segmented, SkeletonRows, space, type,
} from '../../design-system';
import { nextNonce, type AppStackParams, type TabParams } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';

type Props = CompositeScreenProps<BottomTabScreenProps<TabParams, 'Analytics'>, NativeStackScreenProps<AppStackParams>>;
type Span = 'week' | 'month' | '3m' | '6m' | '12m' | 'custom';
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** S60–S65 / P-18, P-19. Charts use calculated data only; transfers never appear in income/expense. */
export function AnalyticsScreen({ navigation }: Props) {
  const services = useServices();
  const [span, setSpan] = useState<Span>('month');
  const [anchor, setAnchor] = useState(() => services.summaries.today());
  const [customRange, setCustomRange] = useState<LocalDateRange>(() => monthRange(services.summaries.today()));
  const [customOpen, setCustomOpen] = useState(false);
  const [listMode, setListMode] = useState(false);

  const range: LocalDateRange =
    span === 'custom'
      ? customRange
      : span === 'week'
        ? weekRange(anchor)
        : span === 'month'
        ? monthRange(anchor)
        : services.summaries.presetRange(span, anchor);

  const { state, refetch, refreshing } = useQuery(() => unwrap(services.summaries.analytics(range)), ['transactions', 'categories', 'accounts'], [range.start, range.end]);

  const toTx = (filters: NonNullable<TabParams['Transactions']>['filters']) => navigation.navigate('MainTabs', { screen: 'Transactions', params: { filters, nonce: nextNonce() } });
  const step = (by: 1 | -1) => setAnchor(span === 'week' ? addDays(anchor, 7 * by) : addMonths(anchor, span === 'month' ? by : by * Number(span.replace('m', ''))));
  const label =
    span === 'custom' || span === 'week'
      ? `${formatLocalDate(range.start)} – ${formatLocalDate(range.end)}`
      : span === 'month'
        ? formatMonth(range.start)
        : `${formatMonth(range.start)} – ${formatMonth(range.end)}`;

  return (
    <Screen tabBarSpace onRefresh={refetch} refreshing={refreshing}>
      <View style={styles.headerRow}>
        <Text style={[type.page, { flex: 1 }]} accessibilityRole="header">
          Analytics
        </Text>
        <Button label={listMode ? 'View charts' : 'View as list'} variant="ghost" onPress={() => setListMode((v) => !v)} />
      </View>

      <Button label="History by category and account" variant="secondary" icon="calendar" onPress={() => navigation.navigate('CategoryReport')} />

      <Segmented<Span>
        label="Range"
        value={span}
        onChange={(s) => (s === 'custom' ? setCustomOpen(true) : setSpan(s))}
        options={[
          { value: 'week', label: 'Week' },
          { value: 'month', label: 'Month' },
          { value: '3m', label: '3M' },
          { value: '6m', label: '6M' },
          { value: '12m', label: '12M' },
          { value: 'custom', label: 'Custom' },
        ]}
      />

      {span !== 'custom' ? (
        <View style={styles.nav}>
          <IconButton icon="arrow-left" label="Previous period" onPress={() => step(-1)} />
          <Text style={[type.cardTitle, { flex: 1, textAlign: 'center' }]}>{label}</Text>
          <IconButton icon="arrow-right" label="Next period" onPress={() => step(1)} />
        </View>
      ) : (
        <Button label={label} variant="secondary" icon="calendar" onPress={() => setCustomOpen(true)} />
      )}

      {state.status === 'loading' ? <SkeletonRows count={5} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready'
        ? (() => {
            const a = state.data;
            const m = a.metrics;
            const spendTotal = a.spending.reduce((s, c) => s + c.amount, 0) as Paise;
            const incomeTotal = a.income.reduce((s, c) => s + c.amount, 0) as Paise;
            const expenseDelta = subtractPaise(m.expenses, a.previous.expenses);
            if (m.transactionCount === 0)
              return <EmptyState icon="chart-pie" title="No data for this period" body={`Nothing recorded between ${formatLocalDate(range.start)} and ${formatLocalDate(range.end)}.`} />;
            return (
              <>
                <View style={styles.grid}>
                  <MetricCard label="Income" value={m.income} tone="income" onPress={() => toTx({ range, types: ['income'], label: `Income, ${label}` })} />
                  <MetricCard label="Expenses" value={m.expenses} tone="expense" note={m.refunds ? 'after refunds' : undefined} onPress={() => toTx({ range, types: ['expense', 'refund'], label: `Expenses, ${label}` })} />
                </View>
                <Card style={styles.net}>
                  <Text style={type.caption}>Net cash flow · transfers not counted</Text>
                  <MoneyText value={m.netCashFlow} tone={m.netCashFlow >= 0 ? 'income' : 'expense'} style={type.section} sign="always" />
                  <View style={styles.deltaRow}>
                    <Text style={type.caption}>Spending vs previous period:</Text>
                    <MoneyText value={expenseDelta} sign="always" tone={expenseDelta <= 0 ? 'income' : 'expense'} style={type.captionMedium} />
                  </View>
                </Card>

                {span === 'week' && !listMode ? (
                  <>
                    <SectionHeader title="Day by day" />
                    <Card>
                      <BarChart points={a.days.map((d) => ({ key: d.date, label: DAYS[daysBetween(range.start, d.date)]!, income: d.income, expenses: d.expenses }))} />
                    </Card>
                  </>
                ) : null}
                {span === 'week' && listMode ? (
                  <>
                    <SectionHeader title="Day by day" />
                    <Card>
                      {a.days.map((d) => (
                        <ListRow key={d.date} title={formatLocalDate(d.date)} detail="Spent" right={<MoneyText value={d.expenses} />} />
                      ))}
                    </Card>
                  </>
                ) : null}

                {span !== 'week' && a.months.length > 1 ? (
                  <>
                    {!listMode ? (
                      <>
                        <SectionHeader title="Income vs expenses" />
                        <Card>
                          <BarChart
                            points={a.months.map((p) => ({ key: p.month, label: MONTHS[Number(p.month.slice(5, 7)) - 1]!, income: p.income, expenses: p.expenses }))}
                            onSelect={(month) => {
                              setSpan('month');
                              setAnchor(month as never);
                            }}
                          />
                        </Card>
                        <SectionHeader title="Net cash flow trend" />
                        <Card>
                          <LineChart
                            points={a.months.map((p) => ({ key: p.month, label: MONTHS[Number(p.month.slice(5, 7)) - 1]!, value: p.net }))}
                            onSelect={(month) => {
                              setSpan('month');
                              setAnchor(month as never);
                            }}
                          />
                        </Card>
                      </>
                    ) : null}
                    <SectionHeader title="Monthly history" />
                    <Card>
                      {a.months.map((p) => (
                        <ListRow
                          key={p.month}
                          title={formatMonth(p.month)}
                          detail="Income / Expenses / Net"
                          right={<MoneyText value={p.net} sign="always" tone={p.net >= 0 ? 'income' : 'expense'} />}
                          onPress={() => {
                            setSpan('month');
                            setAnchor(p.month);
                          }}
                        />
                      ))}
                    </Card>
                  </>
                ) : null}

                <SectionHeader title="Spending by category" />
                <Card>
                  {a.spending.length ? (
                    <>
                      {!listMode ? (
                        <DonutChart
                          centerLabel="Spent"
                          total={spendTotal}
                          slices={a.spending.slice(0, 6).map((c) => ({ id: c.categoryId, label: c.name, value: c.amount }))}
                          onSelect={(id) => toTx({ range, categoryIds: [id], types: ['expense', 'refund'], label: a.spending.find((c) => c.categoryId === id)?.name })}
                        />
                      ) : null}
                      <View style={!listMode ? { marginTop: space.md } : undefined}>
                        {a.spending.map((c) => (
                          <ListRow key={c.categoryId} icon={c.icon as never} title={c.name} right={<MoneyText value={c.amount} />} onPress={() => toTx({ range, categoryIds: [c.categoryId], types: ['expense', 'refund'], label: c.name })} />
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
                        <ListRow key={p.name} title={p.name} detail={`${p.count} payment${p.count === 1 ? '' : 's'}`} right={<MoneyText value={p.amount} />} />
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
                        detail={`${Math.round((c.amount * 100) / Math.max(1, incomeTotal))}% of income`}
                        right={<MoneyText value={c.amount} tone="income" />}
                        onPress={() => toTx({ range, categoryIds: [c.categoryId], types: ['income'], label: c.name })}
                      />
                    ))
                  ) : (
                    <Text style={[type.body, { color: colors.grey }]}>No income in this period.</Text>
                  )}
                </Card>

                <SectionHeader title="Accounts" />
                <Card>
                  {a.accounts.map((f) => (
                    <ListRow
                      key={f.accountId}
                      icon="wallet"
                      title={f.name}
                      detail={`${f.count} transaction${f.count === 1 ? '' : 's'} · money in / out`}
                      right={
                        <View style={{ alignItems: 'flex-end' }}>
                          <MoneyText value={f.inflow} tone="income" sign="always" />
                          <MoneyText value={-f.outflow as Paise} />
                        </View>
                      }
                      onPress={() => toTx({ range, accountIds: [f.accountId], label: f.name })}
                    />
                  ))}
                  <Text style={[type.caption, { marginTop: space.sm }]}>Money in and out of each account, including transfers between your own accounts.</Text>
                </Card>
              </>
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
              setSpan('custom');
              setCustomOpen(false);
            }}
            disabled={customRange.start > customRange.end}
          />
        }
      >
        <DateField label="From" value={customRange.start} onChange={(d) => setCustomRange({ ...customRange, start: d })} />
        <DateField label="To" value={customRange.end} onChange={(d) => setCustomRange({ ...customRange, end: d })} />
        {customRange.start > customRange.end ? <Text style={[type.caption, { color: colors.danger }]}>“From” must be on or before “To”.</Text> : null}
      </BottomSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  nav: { flexDirection: 'row', alignItems: 'center' },
  grid: { flexDirection: 'row', gap: space.md },
  net: { gap: space.xs },
  deltaRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: 2 },
});
