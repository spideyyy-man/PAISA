import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { addMonths, formatLocalDate, formatMonth, monthRange } from '../../domain/dates/localDate';
import {
  Card, colors, EmptyState, ErrorState, IconButton, MoneyText, Screen, ScreenHeader, SelectField, SkeletonRows, space,
  TransactionRow, type,
} from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';

const ALL = 'all';

/** Pick a category, see each day's total (highest and lowest marked) with that day's records. */
export function CategoryReportScreen({ navigation }: AppScreen<'CategoryReport'>) {
  const services = useServices();
  const [category, setCategory] = useState(ALL);
  const [month, setMonth] = useState(() => monthRange(services.summaries.today()).start);

  const { state, refetch, refreshing } = useQuery(
    async () => ({
      categories: await services.catalog.listCategories(undefined, true),
      report: await services.summaries.categoryReport(monthRange(month), category === ALL ? null : category),
    }),
    ['transactions', 'categories'],
    [month, category],
  );

  const categories = state.data?.categories ?? [];
  const income = categories.find((c) => c.id === category)?.kind === 'income';

  return (
    <Screen onRefresh={refetch} refreshing={refreshing}>
      <ScreenHeader title="Category report" onBack={() => navigation.goBack()} />
      <SelectField
        label="Category"
        value={category}
        onChange={setCategory}
        options={[
          { value: ALL, label: 'All spending' },
          ...categories.map((c) => ({ value: c.id, label: c.name, icon: c.icon as never, detail: c.kind === 'income' ? 'Income' : 'Expense' })),
        ]}
      />
      <View style={styles.line}>
        <IconButton icon="arrow-left" label="Previous month" onPress={() => setMonth(addMonths(month, -1))} />
        <Text style={[type.cardTitle, styles.center]}>{formatMonth(month)}</Text>
        <IconButton icon="arrow-right" label="Next month" onPress={() => setMonth(addMonths(month, 1))} />
      </View>

      {state.status === 'loading' ? <SkeletonRows count={5} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready'
        ? (() => {
            const r = state.data.report;
            if (!r.days.length) return <EmptyState icon="chart-pie" title="No records" body={`Nothing recorded here in ${formatMonth(month)}.`} />;
            const max = Math.max(1, ...r.days.map((d) => d.amount));
            const day = (date: string | null) => r.days.find((d) => d.date === date);
            return (
              <>
                <Card style={styles.group}>
                  <Text style={type.caption}>{income ? 'Received this month' : 'Spent this month'}</Text>
                  <MoneyText value={r.total} style={type.section} />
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
                        <View style={[styles.bar, { width: `${(Math.max(0, d.amount) / max) * 100}%` }]} />
                      </View>
                      {d.records.map((t) => (
                        <TransactionRow key={t.id} item={t} onPress={(id) => navigation.navigate('TransactionDetails', { id })} />
                      ))}
                    </View>
                  );
                })}
                {r.truncated ? <Text style={type.caption}>Only the newest records are listed. The totals include everything.</Text> : null}
              </>
            );
          })()
        : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { flex: 1, textAlign: 'center' },
  line: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  group: { gap: space.xs },
  track: { height: 6, borderRadius: 3, backgroundColor: colors.divider, overflow: 'hidden' },
  bar: { height: 6, backgroundColor: colors.lime },
});
