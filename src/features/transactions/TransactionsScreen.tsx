import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { FlashList } from '@shopify/flash-list';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatRelativeDay, monthRange, type LocalDateRange } from '../../domain/dates/localDate';
import { merchantKeyOf, type MerchantMemoryEntry } from '../../domain/transactions/merchantMemory';
import { isUnclassified, type TxType } from '../../domain/transactions/transaction';
import type { TransactionQuery, TxCursor } from '../../application/ports/repositories';
import type { TransactionListItem } from '../../application/use-cases/transactions';
import type { EvidenceView } from '../../application/use-cases/review';
import { mergeByDate, visibleUnassigned, type UnassignedItem } from './unassignedRows';
import type { Paise } from '../../domain/money/paise';
import type { PeriodMetrics } from '../../domain/metrics/periodMetrics';
import {
  Banner, Card, colors, DateField, EmptyState, ErrorState, FilterChip, IconButton, ListRow, MoneyText, pagePadding, BottomSheet, Button, SearchField, Segmented,
  size, SkeletonRows, space, TransactionRow, type,
} from '../../design-system';
import type { AppStackParams, TabParams } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { FiltersSheet, type Advanced } from './FiltersSheet';

type Props = CompositeScreenProps<BottomTabScreenProps<TabParams, 'Transactions'>, NativeStackScreenProps<AppStackParams>>;
type Chip = 'all' | 'unclassified' | 'income' | 'expense' | 'transfer' | 'refund' | 'pending';
type Period = 'month' | 'last_month' | 'all' | 'custom';
type Row =
  | { kind: 'header'; key: string; label: string }
  | { kind: 'tx'; key: string; item: TransactionListItem }
  | { kind: 'ev'; key: string; item: UnassignedItem };

const CHIPS: { value: Chip; label: string }[] = [
  { value: 'all', label: 'All' }, { value: 'unclassified', label: 'Unclassified' }, { value: 'income', label: 'Income' }, { value: 'expense', label: 'Expense' },
  { value: 'transfer', label: 'Transfer' }, { value: 'refund', label: 'Refund' }, { value: 'pending', label: 'Not cleared' },
];
const CHIP_TYPES: Partial<Record<Chip, TxType[]>> = {
  unclassified: ['unclassified_incoming', 'unclassified_outgoing'],
  income: ['income'],
  expense: ['expense'],
  transfer: ['transfer', 'cash_withdrawal', 'cash_deposit'],
  refund: ['refund'],
};

/** S30 / P-14. */
export function TransactionsScreen({ navigation, route }: Props) {
  const services = useServices();
  const insets = useSafeAreaInsets();
  const today = services.summaries.today();
  const [searchOpen, setSearchOpen] = useState(false);
  const [text, setText] = useState('');
  const [debounced, setDebounced] = useState('');
  const [period, setPeriod] = useState<Period>('month');
  const [custom, setCustom] = useState<LocalDateRange>(monthRange(today));
  const [customOpen, setCustomOpen] = useState(false);
  const [chip, setChip] = useState<Chip>('all');
  const [advanced, setAdvanced] = useState<Advanced>({});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [deepLabel, setDeepLabel] = useState<string | null>(null);
  const [deepTypes, setDeepTypes] = useState<TxType[] | null>(null);

  const [result, setResult] = useState<{ key: string; items: TransactionListItem[]; cursor: TxCursor | null; summary: PeriodMetrics | null; failed: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reload, setReload] = useState(0);
  const [lookups, setLookups] = useState<{ accounts: Awaited<ReturnType<typeof services.accounts.listWithBalances>>; categories: Awaited<ReturnType<typeof services.catalog.listCategories>> } | null>(null);

  // Incoming deep-link filters replace the current filter state (NAVIGATION_SPEC §6); applied during render, once per nonce.
  const nonce = route.params?.nonce;
  const [seenNonce, setSeenNonce] = useState<number | undefined>(undefined);
  if (nonce !== seenNonce) {
    setSeenNonce(nonce);
    const f = route.params?.filters;
    if (f) {
      setChip('all');
      setText('');
      setDebounced('');
      setPeriod(f.range ? 'custom' : 'all');
      if (f.range) setCustom(f.range);
      setAdvanced({ accountIds: f.accountIds, categoryIds: f.categoryIds, statuses: f.statuses });
      setDeepTypes(f.types ?? null);
      setDeepLabel(f.label ?? 'Filtered');
    }
  }

  useEffect(() => {
    const t = setTimeout(() => setDebounced(text), 250);
    return () => clearTimeout(t);
  }, [text]);

  const range: LocalDateRange | undefined = period === 'month' ? monthRange(today) : period === 'last_month' ? services.summaries.presetRange('last_month') : period === 'custom' ? custom : undefined;

  const query: TransactionQuery = {
    text: debounced || undefined,
    range,
    types: deepTypes ?? CHIP_TYPES[chip],
    statuses: chip === 'pending' ? ['pending'] : advanced.statuses,
    accountIds: advanced.accountIds,
    categoryIds: advanced.categoryIds,
    sources: advanced.sources,
    minAmount: advanced.minAmount,
    maxAmount: advanced.maxAmount,
  };
  const key = JSON.stringify(query);

  // First page + period summary, keyed by the query. "Loading" is derived from a key mismatch.
  useEffect(() => {
    let alive = true;
    const q = JSON.parse(key) as TransactionQuery;
    void (async () => {
      try {
        const page = await services.transactions.search(q, null, 50);
        const summary = q.range ? await services.summaries.periodSummary(q.range) : null;
        if (alive) setResult({ key, items: page.items, cursor: page.nextCursor, summary, failed: false });
      } catch {
        if (alive) setResult({ key, items: [], cursor: null, summary: null, failed: true });
      }
    })();
    return () => {
      alive = false;
    };
  }, [key, reload, services]);

  useEffect(() => services.events.subscribe((t) => (t.has('transactions') || t.has('categories') || t.has('accounts')) && setReload((n) => n + 1)), [services]);

  // Captured items with no ledger posting yet (unknown account, possible duplicate, unreadable). They are
  // kept as evidence, so they never touch a balance, and are listed here until the user resolves them.
  const [unassigned, setUnassigned] = useState<{ unmatched: EvidenceView[]; duplicates: EvidenceView[] } | null>(null);
  useEffect(() => {
    let alive = true;
    void Promise.all([services.review.unmatched(), services.review.duplicates()])
      .then(([unmatched, duplicates]) => alive && setUnassigned({ unmatched, duplicates }))
      .catch(() => alive && setUnassigned(null));
    return () => {
      alive = false;
    };
  }, [reload, services]);

  useEffect(() => {
    void Promise.all([services.accounts.listWithBalances(), services.catalog.listCategories(undefined, true)]).then(([accounts, categories]) => setLookups({ accounts, categories }));
  }, [services]);

  const status: 'loading' | 'ready' | 'error' = !result || result.key !== key ? 'loading' : result.failed ? 'error' : 'ready';
  const items = useMemo(() => (status === 'ready' ? result!.items : []), [status, result]);
  const cursor = status === 'ready' ? result!.cursor : null;
  const summary = result && result.key === key ? result.summary : null;

  const loadMore = async () => {
    if (!cursor || loadingMore || !result) return;
    setLoadingMore(true);
    try {
      const page = await services.transactions.search(query, cursor, 50);
      // Drop the page if the filters changed or the list reloaded while it was loading.
      setResult((cur) => (cur === result ? { ...result, items: [...result.items, ...page.items], cursor: page.nextCursor } : cur));
    } finally {
      setLoadingMore(false);
    }
  };

  // Unassigned captures sit among transactions by date and follow the same search/period; they are not
  // in the period totals because they are not in any balance yet.
  const unassignedInView =
    status === 'ready' && unassigned && (deepTypes ? deepTypes.some(isUnclassified) : chip === 'all' || chip === 'unclassified')
      ? visibleUnassigned([...unassigned.unmatched.map((evidence) => ({ evidence, duplicate: false })), ...unassigned.duplicates.map((evidence) => ({ evidence, duplicate: true }))], {
          range,
          text: debounced,
          postedOnlyFilter: Boolean(advanced.accountIds?.length || advanced.categoryIds?.length || advanced.statuses?.length || advanced.sources?.length),
          minAmount: advanced.minAmount,
          maxAmount: advanced.maxAmount,
          oldestLoaded: cursor && items.length ? items[items.length - 1]!.localDate : null,
        })
      : [];

  const rows: Row[] = [];
  {
    let last = '';
    for (const r of mergeByDate(items, unassignedInView)) {
      const d = r.kind === 'tx' ? r.item.localDate : r.item.evidence.localDate;
      const day = d ?? 'undated';
      if (day !== last) {
        rows.push({ kind: 'header', key: `h-${day}`, label: d ? formatRelativeDay(d, today) : 'Date unknown' });
        last = day;
      }
      rows.push(r.kind === 'tx' ? { kind: 'tx', key: r.item.id, item: r.item } : { kind: 'ev', key: `ev-${r.item.evidence.id}`, item: r.item });
    }
  }

  // Merchant memory: unclassified rows offer a one-tap confirm when the user has classified
  // that merchant before. Suggestions are validated by the use case (dead categories drop out).
  const [confirmFor, setConfirmFor] = useState<Record<string, MerchantMemoryEntry | null>>({});
  const [confirmError, setConfirmError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const unclassified = items.filter((it) => isUnclassified(it.type));
      if (!unclassified.length) {
        if (alive) setConfirmFor({});
        return;
      }
      const memory = await services.catalog.merchantMemoryForMany(unclassified.map((it) => it.description));
      if (!alive) return;
      const map: Record<string, MerchantMemoryEntry | null> = {};
      for (const it of unclassified) {
        const k = merchantKeyOf(it.description);
        map[it.id] = (k ? memory[k] : null) ?? null;
      }
      setConfirmFor(map);
    })().catch(() => alive && setConfirmFor({}));
    return () => {
      alive = false;
    };
  }, [items, services]);

  const confirmRow = useCallback(
    (item: TransactionListItem, entry: MerchantMemoryEntry) => {
      setConfirmError(null);
      void (async () => {
        const res = await services.ingestion.classifyTransaction({
          transactionId: item.id,
          targetType: entry.targetType,
          categoryId: entry.categoryId,
          counterpartyAccountId: entry.counterpartyAccountId,
        });
        if (!res.ok) setConfirmError(res.error.message);
        // classifyTransaction emits 'transactions', which reloads the list above.
      })();
    },
    [services],
  );

  const confirmLabelFor = useCallback(
    (item: TransactionListItem, entry: MerchantMemoryEntry) => {
      const target =
        entry.targetType === 'transfer' || entry.targetType === 'cash_withdrawal' || entry.targetType === 'cash_deposit'
          ? lookups?.accounts.ok ? lookups.accounts.value.accounts.find((a) => a.id === entry.counterpartyAccountId)?.name : undefined
          : lookups?.categories.find((c) => c.id === entry.categoryId)?.name;
      return target ? `Confirm · ${target}` : 'Confirm';
    },
    [lookups],
  );

  const advancedCount = (advanced.accountIds?.length ?? 0) + (advanced.categoryIds?.length ?? 0) + (advanced.statuses?.length ?? 0) + (advanced.sources?.length ?? 0) + (advanced.minAmount !== undefined ? 1 : 0) + (advanced.maxAmount !== undefined ? 1 : 0);
  const filtered = !!debounced || chip !== 'all' || advancedCount > 0 || !!deepTypes;
  const clearAll = () => {
    setChip('all');
    setAdvanced({});
    setText('');
    setDeepTypes(null);
    setDeepLabel(null);
  };
  const open = useCallback((id: string) => navigation.navigate('TransactionDetails', { id }), [navigation]);

  const listHeader = (
    <View style={styles.headerWrap}>
      <View style={styles.titleRow}>
        {searchOpen ? (
          <SearchField value={text} onChangeText={setText} placeholder="Merchant, category, account or UTR" onClose={() => { setSearchOpen(false); setText(''); }} />
        ) : (
          <>
            <Text style={[type.page, { flex: 1 }]} accessibilityRole="header">
              Transactions
            </Text>
            <IconButton icon="search" label="Search transactions" onPress={() => setSearchOpen(true)} />
            <IconButton icon="sliders-horizontal" label="Filters" badge={advancedCount || undefined} onPress={() => setFiltersOpen(true)} />
          </>
        )}
      </View>
      <Segmented
        label="Period"
        value={period}
        onChange={(p) => (p === 'custom' ? setCustomOpen(true) : setPeriod(p))}
        options={[
          { value: 'month', label: 'This month' },
          { value: 'last_month', label: 'Last month' },
          { value: 'all', label: 'All' },
          { value: 'custom', label: 'Custom' },
        ]}
      />
      {summary ? (
        <Card style={styles.summary}>
          <View style={{ flex: 1 }}>
            <Text style={type.caption}>Income</Text>
            <MoneyText value={summary.income} tone="income" compact />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={type.caption}>Expenses</Text>
            <MoneyText value={summary.expenses} compact />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={type.caption}>Net</Text>
            <MoneyText value={summary.netCashFlow} tone={summary.netCashFlow >= 0 ? 'income' : 'expense'} compact />
          </View>
        </Card>
      ) : null}
      {summary ? <Text style={[type.caption, { marginTop: -space.sm }]}>For the whole period. Transfers are not counted as income or expense.</Text> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {CHIPS.map((c) => (
          <FilterChip key={c.value} label={c.label} selected={!deepTypes && chip === c.value} onPress={() => { setDeepTypes(null); setChip(c.value); }} />
        ))}
      </ScrollView>
      {confirmError ? <View style={styles.confirmErrorWrap}><Banner tone="danger" text={confirmError} /></View> : null}
      {unassignedInView.length > 0 ? (
        <Text style={[type.caption, { color: colors.warning }]}>
          {unassignedInView.length} unassigned below — not in any balance or total until you pick an account.
        </Text>
      ) : null}
      {deepLabel && (deepTypes || advancedCount) ? (
        <View style={styles.deep}>
          <Text style={[type.captionMedium, { color: colors.lime, flex: 1 }]}>Filtered: {deepLabel}</Text>
          <Button label="Clear" variant="ghost" onPress={clearAll} />
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={[styles.root, { paddingTop: insets.top + space.sm }]}>
      <FlashList
        data={status === 'loading' ? [] : rows}
        keyExtractor={(r) => r.key}
        getItemType={(r) => r.kind}
        ListHeaderComponent={listHeader}
        renderItem={({ item }) =>
          item.kind === 'header' ? (
            <Text style={[type.captionMedium, styles.dayHeader]}>{item.label}</Text>
          ) : item.kind === 'ev' ? (
            <UnassignedRow item={item.item} onPress={() => {
              const e = item.item.evidence;
              // Captured payments are handled in Pending; statement rows keep their review screens.
              if (e.source !== 'csv_import' && e.amount && e.direction) navigation.navigate('MainTabs', { screen: 'Pending' });
              else navigation.navigate(item.item.duplicate ? 'DuplicateReview' : 'UnmatchedReview');
            }} />
          ) : (
            <TransactionRow
              item={item.item}
              onPress={open}
              confirm={
                confirmFor[item.item.id]
                  ? {
                      label: confirmLabelFor(item.item, confirmFor[item.item.id]!),
                      accessibilityLabel: `${confirmLabelFor(item.item, confirmFor[item.item.id]!)} for ${item.item.description}`,
                      onConfirm: () => confirmRow(item.item, confirmFor[item.item.id]!),
                    }
                  : undefined
              }
            />
          )
        }
        ListEmptyComponent={
          status === 'loading' ? (
            <SkeletonRows count={6} />
          ) : status === 'error' ? (
            <ErrorState message="Could not load transactions." onRetry={() => setReload((n) => n + 1)} />
          ) : filtered ? (
            <EmptyState icon="search" title="No matching transactions" body="Try a different search, period or filter." action="Clear filters" onAction={clearAll} />
          ) : (
            <EmptyState icon="list-checks" title="No transactions in this period" body="Record an expense, income or transfer with the + button." action="Add transaction" onAction={() => navigation.navigate('AddTransaction')} />
          )
        }
        ListFooterComponent={loadingMore ? <SkeletonRows count={2} /> : !cursor && items.length > 0 ? <Text style={[type.caption, styles.end]}>End of list</Text> : null}
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.5}
        contentContainerStyle={{ paddingHorizontal: pagePadding, paddingBottom: size.tabBar + insets.bottom + space.xl }}
      />
      {filtersOpen ? (
      <FiltersSheet
        visible
        onClose={() => setFiltersOpen(false)}
        value={advanced}
        onApply={(v) => { setAdvanced(v); setDeepLabel(null); }}
        accounts={lookups?.accounts.ok ? [...lookups.accounts.value.accounts, ...lookups.accounts.value.archived] : []}
        categories={lookups?.categories ?? []}
      />
      ) : null}
      <BottomSheet visible={customOpen} onClose={() => setCustomOpen(false)} title="Custom period" footer={<Button label="Apply" onPress={() => { setPeriod('custom'); setCustomOpen(false); }} disabled={custom.start > custom.end} />}>
        <DateField label="From" value={custom.start} onChange={(d) => setCustom({ ...custom, start: d })} />
        <DateField label="To" value={custom.end} onChange={(d) => setCustom({ ...custom, end: d })} />
        {custom.start > custom.end ? <Text style={[type.caption, { color: colors.danger }]}>“From” must be on or before “To”.</Text> : null}
      </BottomSheet>
    </View>
  );
}

function UnassignedRow({ item: { evidence: e, duplicate }, onPress }: { item: UnassignedItem; onPress: () => void }) {
  const state = duplicate ? 'Possible duplicate' : e.amount === null || !e.direction ? 'Could not be read' : e.accountId ? 'Needs a decision' : 'Unassigned · pick an account';
  return (
    <ListRow
      icon="triangle-alert"
      title={e.merchant ?? (e.amount === null ? 'Captured message' : 'Captured payment')}
      detail={state}
      right={e.amount !== null ? <MoneyText value={(e.direction === 'debit' ? -e.amount : e.amount) as Paise} tone={e.direction === 'debit' ? 'expense' : 'income'} sign="always" /> : undefined}
      onPress={onPress}
    />
  );
}

const styles = StyleSheet.create({
  confirmErrorWrap: { marginTop: space.xs },
  root: { flex: 1, backgroundColor: colors.bg },
  headerWrap: { gap: space.lg, paddingBottom: space.sm },
  titleRow: { flexDirection: 'row', alignItems: 'center', minHeight: 56, gap: space.xs },
  summary: { flexDirection: 'row', gap: space.md },
  chips: { gap: space.sm },
  deep: { flexDirection: 'row', alignItems: 'center' },
  dayHeader: { paddingTop: space.lg, paddingBottom: space.xs },
  end: { textAlign: 'center', paddingVertical: space.lg },
});
