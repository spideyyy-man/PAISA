import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { FlashList } from '@shopify/flash-list';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatLocalDate, formatRelativeDay, monthRange, type LocalDateRange } from '../../domain/dates/localDate';
import { FITS, merchantKeyOf, type MerchantMemoryEntry } from '../../domain/transactions/merchantMemory';
import { isUnclassified, type TxType } from '../../domain/transactions/transaction';
import type { TransactionQuery, TxCursor } from '../../application/ports/repositories';
import { isPayable, type TransactionListItem } from '../../application/use-cases/transactions';
import type { EvidenceView } from '../../application/use-cases/review';
import { mergeByDate, visibleUnassigned, type UnassignedItem } from './unassignedRows';
import type { Paise } from '../../domain/money/paise';
import { computePeriodMetrics, type PeriodMetrics } from '../../domain/metrics/periodMetrics';
import {
  Banner, Card, colors, DateField, EmptyState, ErrorState, FilterChip, IconButton, ListRow, MoneyText, pagePadding, BottomSheet, Button, SearchField, Segmented,
  size, Skeleton, SkeletonRows, space, TransactionRow, type,
} from '../../design-system';
import type { AppStackParams, TabParams } from '../../app/navigation/routes';
import { usePreferences } from '../../app/state/preferences';
import { useServices } from '../../app/state/session';
import { useSettle } from '../shared/useSettle';
import { FiltersSheet, type Advanced } from './FiltersSheet';

type Props = CompositeScreenProps<BottomTabScreenProps<TabParams, 'Transactions'>, NativeStackScreenProps<AppStackParams>>;
type Chip = 'all' | 'unclassified' | 'income' | 'expense' | 'transfer' | 'refund' | 'pending' | 'deleted';
type Period = 'month' | 'last_month' | 'all' | 'custom';
type Row =
  | { kind: 'header'; key: string; label: string; spent: Paise }
  | { kind: 'tx'; key: string; item: TransactionListItem }
  | { kind: 'ev'; key: string; item: UnassignedItem };

const CHIPS: { value: Chip; label: string }[] = [
  { value: 'all', label: 'All' }, { value: 'unclassified', label: 'Unclassified' }, { value: 'income', label: 'Income' }, { value: 'expense', label: 'Expense' },
  { value: 'transfer', label: 'Transfer' }, { value: 'refund', label: 'Refund' }, { value: 'pending', label: 'Not cleared' },
  { value: 'deleted', label: 'Deleted' },
];
const CHIP_TYPES: Partial<Record<Chip, TxType[]>> = {
  unclassified: ['unclassified_incoming', 'unclassified_outgoing'],
  income: ['income'],
  expense: ['expense'],
  transfer: ['transfer', 'cash_withdrawal', 'cash_deposit'],
  refund: ['refund'],
};

/** Chips whose rows are never income or expense, or are not counted: totals would only say zero. */
const NO_TOTALS: Chip[] = ['unclassified', 'transfer', 'pending', 'deleted'];

/** A captured payment, which Pending handles; statement rows and unreadable messages have their own review screens. */
const isPendingCapture = (e: EvidenceView) => e.source !== 'csv_import' && !!e.amount && !!e.direction;
/** No money moved in a failed payment, so there is nothing to assign; Pending leaves it out too. */
const needsUser = (e: EvidenceView) => !isPendingCapture(e) || isPayable(e);

const PAGE = 50;

/** S30 / P-14. */
export function TransactionsScreen({ navigation, route }: Props) {
  const services = useServices();
  const insets = useSafeAreaInsets();
  const hidden = usePreferences((s) => s.privacyMode);
  const today = services.summaries.today();
  const [searchOpen, setSearchOpen] = useState(false);
  const [text, setText] = useState('');
  const [debounced, setDebounced] = useState('');
  const [period, setPeriod] = useState<Period>('month');
  const [custom, setCustom] = useState<LocalDateRange>(monthRange(today));
  const [customOpen, setCustomOpen] = useState(false);
  /** Dates being picked; the list follows `custom`, which changes on Apply. */
  const [draft, setDraft] = useState(custom);
  const [chip, setChip] = useState<Chip>('all');
  const [advanced, setAdvanced] = useState<Advanced>({});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filtersKey, setFiltersKey] = useState(0);
  const [deepLabel, setDeepLabel] = useState<string | null>(null);
  const [deepTypes, setDeepTypes] = useState<TxType[] | null>(null);
  const [deepPayees, setDeepPayees] = useState<string[] | undefined>(undefined);
  /** The report the link came from, while its filters are on. */
  const [deepFrom, setDeepFrom] = useState<'Analytics' | undefined>(undefined);

  const [result, setResult] = useState<{ key: string; items: TransactionListItem[]; cursor: TxCursor | null; summary: PeriodMetrics | null; failed: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  /** The query whose next page could not be loaded. */
  const [moreFailed, setMoreFailed] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [lookups, setLookups] = useState<{ accounts: Awaited<ReturnType<typeof services.accounts.listWithBalances>>; categories: Awaited<ReturnType<typeof services.catalog.listCategories>> } | null>(null);

  // Incoming deep-link filters replace the current filter state (NAVIGATION_SPEC §6); applied during render, once per nonce.
  const nonce = route.params?.nonce;
  const [seenNonce, setSeenNonce] = useState<number | undefined>(undefined);
  if (nonce !== seenNonce) {
    setSeenNonce(nonce);
    if (nonce !== undefined) {
      // No filters ("See all") means this month, unfiltered.
      const f = route.params?.filters;
      setChip('all');
      setText('');
      setDebounced('');
      setSearchOpen(false);
      setPeriod(f?.range ? 'custom' : f ? 'all' : 'month');
      if (f?.range) setCustom(f.range);
      setAdvanced({ accountIds: f?.accountIds, categoryIds: f?.categoryIds, statuses: f?.statuses });
      setDeepTypes(f?.types ?? null);
      setDeepPayees(f?.payees);
      setDeepLabel(f?.label ?? null);
      setDeepFrom(f?.from);
    }
  }

  useEffect(() => {
    const t = setTimeout(() => setDebounced(text), 250);
    return () => clearTimeout(t);
  }, [text]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setText('');
    setDebounced('');
  }, [setSearchOpen, setText, setDebounced]);
  // Android Back closes the search first; it must not leave a hidden search running.
  useEffect(() => {
    if (!searchOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!navigation.isFocused()) return false;
      closeSearch();
      return true;
    });
    return () => sub.remove();
  }, [searchOpen, navigation, closeSearch]);
  // Back returns to the report a link came from; an open search closes first.
  useEffect(() => {
    if (!deepFrom || searchOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!navigation.isFocused()) return false;
      navigation.navigate(deepFrom);
      return true;
    });
    return () => sub.remove();
  }, [deepFrom, searchOpen, navigation]);

  const range: LocalDateRange | undefined = period === 'month' ? monthRange(today) : period === 'last_month' ? services.summaries.presetRange('last_month') : period === 'custom' ? custom : undefined;

  const query: TransactionQuery = {
    text: debounced || undefined,
    range,
    types: deepTypes ?? CHIP_TYPES[chip],
    statuses: chip === 'pending' ? ['pending'] : advanced.statuses,
    accountIds: advanced.accountIds,
    categoryIds: advanced.categoryIds,
    payees: deepPayees,
    sources: advanced.sources,
    minAmount: advanced.minAmount,
    maxAmount: advanced.maxAmount,
    deleted: chip === 'deleted' || undefined,
  };
  const key = JSON.stringify(query);

  // First page + totals, keyed by the query. "Loading" is derived from a key mismatch.
  // A reload after a data change asks for as many rows as were loaded, so the list does not jump back.
  const loaded = useRef({ key: '', count: PAGE });
  useEffect(() => {
    let alive = true;
    const q = JSON.parse(key) as TransactionQuery;
    void (async () => {
      try {
        const [page, summary] = await Promise.all([
          services.transactions.search(q, null, loaded.current.key === key ? loaded.current.count : PAGE),
          q.deleted ? null : services.transactions.totals(q),
        ]);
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
      .then(([unmatched, duplicates]) => alive && setUnassigned({ unmatched: unmatched.filter(needsUser), duplicates: duplicates.filter(needsUser) }))
      .catch(() => alive && setUnassigned(null));
    return () => {
      alive = false;
    };
  }, [reload, services]);

  useEffect(() => {
    let alive = true;
    void Promise.all([services.accounts.listWithBalances(), services.catalog.listCategories(undefined, true)])
      .then(([accounts, categories]) => alive && setLookups({ accounts, categories }))
      .catch(() => undefined); // keeps the names it already has
    return () => {
      alive = false;
    };
  }, [reload, services]);

  const status: 'loading' | 'ready' | 'error' = !result || result.key !== key ? 'loading' : result.failed ? 'error' : 'ready';
  // While a new filter loads, the previous rows stay (dimmed and not tappable) so the page does not jump.
  const stale = status === 'loading' && !!result;
  const items = useMemo(() => result?.items ?? [], [result]);
  useEffect(() => {
    if (result) loaded.current = { key: result.key, count: Math.max(PAGE, result.items.length) };
  }, [result]);
  const cursor = status === 'ready' ? result!.cursor : null;
  const summary = status === 'ready' ? result!.summary : null;

  const loadMore = async () => {
    if (!cursor || loadingMore || !result) return;
    setLoadingMore(true);
    setMoreFailed(null);
    try {
      const page = await services.transactions.search(query, cursor, PAGE);
      // Drop the page if the filters changed or the list reloaded while it was loading.
      setResult((cur) => (cur === result ? { ...result, items: [...result.items, ...page.items], cursor: page.nextCursor } : cur));
    } catch {
      setMoreFailed(key);
    } finally {
      setLoadingMore(false);
    }
  };

  // Unassigned captures sit among transactions by date and follow the same search/period; they are not
  // in the totals because they are not in any balance yet. `shown` is the query the rows belong to.
  const shown = useMemo(() => (result ? (JSON.parse(result.key) as TransactionQuery) : null), [result]);
  const unassignedInView =
    shown && !result?.failed && unassigned && !shown.deleted && (!shown.types || shown.types.some(isUnclassified))
      ? visibleUnassigned([...unassigned.unmatched.map((evidence) => ({ evidence, duplicate: false })), ...unassigned.duplicates.map((evidence) => ({ evidence, duplicate: true }))], {
          range: shown.range,
          text: shown.text,
          postedOnlyFilter: Boolean(shown.accountIds?.length || shown.categoryIds?.length || shown.statuses?.length || shown.sources?.length),
          minAmount: shown.minAmount,
          maxAmount: shown.maxAmount,
          oldestLoaded: result?.cursor && items.length ? items[items.length - 1]!.localDate : null,
        })
      : [];

  // What each day cost, only without filters. The last day is left out until all of it is loaded.
  const spentByDay = useMemo(() => {
    const out = new Map<string, Paise>();
    if (!shown || Object.keys(shown).some((k) => k !== 'range')) return out;
    const partial = result?.cursor ? items[items.length - 1]?.localDate : null;
    for (const day of new Set(items.map((it) => it.localDate))) {
      if (day === partial) continue;
      const ofDay = items.filter((it) => it.localDate === day);
      out.set(day, computePeriodMetrics(ofDay.map((it) => ({ type: it.type, status: it.status, amount: it.amount, deleted: false, categoryId: null, refundOfCategoryId: null }))).expenses);
    }
    return out;
  }, [shown, result, items]);

  const rows: Row[] = [];
  {
    let last = '';
    for (const r of mergeByDate(items, unassignedInView)) {
      const d = r.kind === 'tx' ? r.item.localDate : r.item.evidence.localDate;
      const day = d ?? 'undated';
      if (day !== last) {
        rows.push({ kind: 'header', key: `h-${day}`, label: d ? formatRelativeDay(d, today) : 'Date unknown', spent: spentByDay.get(day) ?? (0 as Paise) });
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
      // A deleted payment cannot be classified.
      const unclassified = shown?.deleted ? [] : items.filter((it) => isUnclassified(it.type));
      if (!unclassified.length) {
        if (alive) setConfirmFor({});
        return;
      }
      const memory = await services.catalog.merchantMemoryForMany(unclassified.map((it) => it.description));
      if (!alive) return;
      const map: Record<string, MerchantMemoryEntry | null> = {};
      for (const it of unclassified) {
        const k = merchantKeyOf(it.description);
        const entry = k ? memory[k] : null;
        // A refund needs its purchase or a category, so it cannot be confirmed in one tap.
        const fits = entry && entry.targetType !== 'refund' && FITS[it.type === 'unclassified_incoming' ? 'credit' : 'debit'].includes(entry.targetType);
        map[it.id] = fits ? entry : null;
      }
      setConfirmFor(map);
    })().catch(() => alive && setConfirmFor({}));
    return () => {
      alive = false;
    };
  }, [items, shown, services]);

  // Ids stay here once confirmed, so a quick second tap does nothing; a failed one may be tried again.
  const confirming = useRef(new Set<string>());
  const isSettling = useSettle(rows.length ? rows.map((r) => r.key).join() : undefined);
  const confirmRow = useCallback(
    (item: TransactionListItem, entry: MerchantMemoryEntry) => {
      if (isSettling() || confirming.current.has(item.id)) return;
      confirming.current.add(item.id);
      setConfirmError(null);
      void (async () => {
        const res = await services.ingestion.classifyTransaction({
          transactionId: item.id,
          targetType: entry.targetType,
          categoryId: entry.categoryId,
          counterpartyAccountId: entry.counterpartyAccountId,
        });
        if (!res.ok) {
          confirming.current.delete(item.id);
          setConfirmError(res.error.message);
        }
        // classifyTransaction emits 'transactions', which reloads the list above.
      })().catch(() => {
        confirming.current.delete(item.id);
        setConfirmError('That did not work. Nothing was changed.');
      });
    },
    [services, isSettling],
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
    setDebounced('');
    setDeepTypes(null);
    setDeepPayees(undefined);
    setDeepLabel(null);
    setDeepFrom(undefined);
  };
  const open = useCallback((id: string) => navigation.navigate('TransactionDetails', { id }), [navigation]);

  const total = (label: string, value: Paise | undefined, tone?: 'income' | 'expense' | 'neutral') => (
    <View style={styles.total}>
      <Text style={type.caption}>{label}</Text>
      {value === undefined ? <Skeleton width={72} height={22} /> : <MoneyText value={value} tone={tone} compact />}
    </View>
  );

  const listHeader = (
    <View style={styles.headerWrap}>
      <View style={styles.titleRow}>
        {searchOpen ? (
          <SearchField value={text} onChangeText={setText} placeholder="Merchant, amount, account or UTR" onClose={closeSearch} />
        ) : (
          <>
            <Text style={[type.page, { flex: 1 }]} accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit>
              Transactions
            </Text>
            <IconButton icon="search" label="Search transactions" onPress={() => setSearchOpen(true)} />
          </>
        )}
        <IconButton icon="sliders-horizontal" label="Filters" badge={advancedCount || undefined} badgeWord="active" onPress={() => { setFiltersKey((k) => k + 1); setFiltersOpen(true); }} />
      </View>
      <Segmented
        label="Period"
        value={period}
        onChange={(p) => {
          if (p !== 'custom') return setPeriod(p);
          setDraft(custom);
          setCustomOpen(true);
        }}
        options={[
          { value: 'month', label: 'This month' },
          { value: 'last_month', label: 'Last month' },
          { value: 'all', label: 'All' },
          { value: 'custom', label: 'Custom' },
        ]}
      />
      {period === 'custom' ? (
        <Text style={type.caption}>
          {formatLocalDate(custom.start)} to {formatLocalDate(custom.end)}
        </Text>
      ) : null}
      {/* Above the totals, which some chips hide: the chips must not move under the finger. */}
      <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {CHIPS.map((c) => (
          <FilterChip key={c.value} label={c.label} selected={!deepTypes && chip === c.value} onPress={() => { setDeepTypes(null); setDeepPayees(undefined); setDeepFrom(undefined); setChip(c.value); if (c.value === 'pending') setAdvanced((a) => ({ ...a, statuses: undefined })); }} />
        ))}
      </ScrollView>
      {status !== 'error' && !NO_TOTALS.includes(chip) ? (
        <>
          <Card style={styles.summary}>
            {total('Income', summary?.income, 'income')}
            {total('Expenses', summary?.expenses)}
            {total('Net', summary?.netCashFlow, hidden ? 'neutral' : (summary?.netCashFlow ?? 0) >= 0 ? 'income' : 'expense')}
          </Card>
          <Text style={[type.caption, { marginTop: -space.sm }]}>
            {filtered ? 'Totals for these filters, completed payments only.' : 'For the whole period.'} Transfers and unclassified payments are not counted as income or expense.
          </Text>
        </>
      ) : null}
      {confirmError ? <View style={styles.confirmErrorWrap}><Banner tone="danger" text={confirmError} /></View> : null}
      {unassignedInView.length > 0 ? (
        <Text style={[type.caption, { color: colors.warning }]}>
          {unassignedInView.length} unassigned below — not in any balance or total until you pick an account.
        </Text>
      ) : null}
      {deepTypes || (deepLabel && advancedCount) ? (
        <View style={styles.deep}>
          <Text style={[type.captionMedium, { color: colors.lime, flex: 1 }]}>Filtered: {deepLabel ?? 'by type'}</Text>
          <Button label="Clear" variant="ghost" onPress={clearAll} />
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={[styles.root, { paddingTop: insets.top + space.sm }]}>
      <FlashList
        data={rows}
        stickyHeaderIndices={rows.flatMap((r, i) => (r.kind === 'header' ? [i] : []))}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        keyExtractor={(r) => r.key}
        getItemType={(r) => r.kind}
        ListHeaderComponent={listHeader}
        renderItem={({ item }) => (
          <View style={[styles.padded, stale && styles.stale]} pointerEvents={stale ? 'none' : 'auto'}>
            {item.kind === 'header' ? (
              <View style={styles.dayHeader}>
                <Text style={[type.bodyMedium, styles.dayLabel]} accessibilityRole="header">
                  {item.label}
                </Text>
                {item.spent > 0 ? <MoneyText value={item.spent} prefix="Spent " tone="transfer" style={type.caption} compact /> : null}
              </View>
            ) : item.kind === 'ev' ? (
              <UnassignedRow item={item.item} onPress={() => {
                const e = item.item.evidence;
                if (isPendingCapture(e)) navigation.navigate('MainTabs', { screen: 'Pending' });
                else navigation.navigate(item.item.duplicate ? 'DuplicateReview' : 'UnmatchedReview');
              }} />
            ) : (
              <TransactionRow
                item={item.item}
                onPress={open}
                deleted={!!shown?.deleted}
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
            )}
          </View>
        )}
        ListEmptyComponent={
          <View style={styles.padded} accessibilityLiveRegion="polite">
            {status === 'loading' ? (
              <SkeletonRows count={6} />
            ) : status === 'error' ? (
              <ErrorState message="Could not load transactions." onRetry={() => { setResult(null); setReload((n) => n + 1); }} />
            ) : filtered && period !== 'all' ? (
              <EmptyState icon="search" title="No matching transactions" body="Nothing in this period." action="Search all dates" onAction={() => setPeriod('all')} />
            ) : filtered ? (
              <EmptyState icon="search" title="No matching transactions" body="Try a different search or filter." action="Clear filters" onAction={clearAll} />
            ) : (
              <EmptyState icon="list-checks" title="No transactions in this period" body="Record an expense, income or transfer with the + button." action="Add transaction" onAction={() => navigation.navigate('AddTransaction')} />
            )}
          </View>
        }
        ListFooterComponent={
          <View style={styles.padded}>
            {loadingMore ? (
              <SkeletonRows count={2} />
            ) : cursor && moreFailed === key ? (
              <Button label="Could not load more. Try again" variant="secondary" onPress={() => void loadMore()} />
            ) : status === 'ready' && !cursor && items.length > 0 ? (
              <Text style={[type.caption, styles.end]}>End of list</Text>
            ) : null}
          </View>
        }
        onEndReached={() => void loadMore()}
        onEndReachedThreshold={0.5}
        contentContainerStyle={{ paddingBottom: size.tabBar + insets.bottom + space.xl }}
      />
      <FiltersSheet
        key={filtersKey}
        visible={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        value={advanced}
        onApply={(v) => {
          setAdvanced(v);
          if (v.statuses?.length && chip === 'pending') setChip('all');
          // The link's name described the filters it came with; a payee stays filtered whatever is changed here.
          const linked = (a: Advanced) => JSON.stringify([a.accountIds, a.categoryIds, a.statuses]);
          if (!deepPayees && (!deepTypes || linked(v) !== linked(advanced))) {
            setDeepLabel(null);
            setDeepFrom(undefined);
          }
        }}
        onClear={clearAll}
        accounts={lookups?.accounts.ok ? [...lookups.accounts.value.accounts, ...lookups.accounts.value.archived] : []}
        categories={lookups?.categories ?? []}
      />
      <BottomSheet visible={customOpen} onClose={() => setCustomOpen(false)} title="Custom period" footer={<Button label="Apply" onPress={() => { setCustom(draft); setPeriod('custom'); setCustomOpen(false); }} disabled={draft.start > draft.end} />}>
        <DateField label="From" value={draft.start} onChange={(d) => setDraft({ ...draft, start: d })} />
        <DateField label="To" value={draft.end} onChange={(d) => setDraft({ ...draft, end: d })} error={draft.start > draft.end ? '“From” must be on or before “To”.' : null} />
      </BottomSheet>
    </View>
  );
}

function UnassignedRow({ item: { evidence: e, duplicate }, onPress }: { item: UnassignedItem; onPress: () => void }) {
  const state = duplicate ? 'Possible duplicate' : e.amount === null || !e.direction ? 'Could not be read' : e.accountId ? 'Needs a decision' : 'Unassigned · pick an account';
  return (
    <ListRow
      icon="triangle-alert"
      iconColor={colors.warning}
      title={e.merchant ?? (e.amount === null ? 'Captured message' : 'Captured payment')}
      detail={state}
      right={e.amount !== null ? <MoneyText value={(e.direction === 'debit' ? -e.amount : e.amount) as Paise} tone={e.direction === 'debit' ? 'expense' : 'transfer'} sign="always" /> : undefined}
      onPress={onPress}
    />
  );
}

const styles = StyleSheet.create({
  confirmErrorWrap: { marginTop: space.xs },
  root: { flex: 1, backgroundColor: colors.bg },
  /** On the parts, not the list: a stuck day header is drawn outside the list's own padding. */
  padded: { paddingHorizontal: pagePadding },
  headerWrap: { paddingHorizontal: pagePadding, gap: space.lg, paddingBottom: space.sm },
  titleRow: { flexDirection: 'row', alignItems: 'center', minHeight: 56, gap: space.xs },
  summary: { flexDirection: 'row', gap: space.md },
  chips: { gap: space.sm },
  deep: { flexDirection: 'row', alignItems: 'center' },
  total: { flex: 1, gap: 2 },
  stale: { opacity: 0.4 },
  /** Opaque: it sticks to the top while rows scroll under it. */
  dayHeader: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingTop: space.lg, paddingBottom: space.xs, backgroundColor: colors.bg },
  dayLabel: { flex: 1, color: colors.grey },
  end: { textAlign: 'center', paddingVertical: space.lg },
});
