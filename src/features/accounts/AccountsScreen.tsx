import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { displayBalance, type AccountKind } from '../../domain/accounts/account';
import { AccountCard, Button, Card, colors, EmptyState, ErrorState, FilterChip, IconButton, MoneyText, Screen, SectionHeader, SkeletonRows, space, type, useMoney } from '../../design-system';
import type { AppStackParams, TabParams } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { reconciliationLabel } from './reconciliationLabel';

type Props = CompositeScreenProps<BottomTabScreenProps<TabParams, 'Accounts'>, NativeStackScreenProps<AppStackParams>>;
type Filter = 'all' | 'bank' | 'wallet' | 'cash' | 'credit_card';
const MATCH: Record<Filter, AccountKind[] | null> = { all: null, bank: ['savings', 'current'], wallet: ['wallet'], cash: ['cash'], credit_card: ['credit_card'] };

/** S40 / P-11. Liabilities never mix with assets (FINANCIAL_RULES §2.3). */
export function AccountsScreen({ navigation }: Props) {
  const services = useServices();
  const money = useMoney();
  const [filter, setFilter] = useState<Filter>('all');
  const [showArchived, setShowArchived] = useState(false);
  const { state, refetch, refreshing } = useQuery(() => unwrap(services.accounts.listWithBalances()), ['accounts', 'transactions']);

  const header = (
    <View style={styles.title}>
      <Text style={[type.page, { flex: 1 }]} accessibilityRole="header">
        Accounts
      </Text>
      <IconButton icon="plus" label="Add account" onPress={() => navigation.navigate('AccountForm')} />
    </View>
  );
  if (state.status === 'loading') return <Screen tabBarSpace>{header}<SkeletonRows count={4} /></Screen>;
  if (state.status === 'error') return <Screen tabBarSpace>{header}<ErrorState message={state.message} onRetry={refetch} /></Screen>;

  const { accounts, archived, totals } = state.data;
  const visible = accounts.filter((a) => !MATCH[filter] || MATCH[filter]!.includes(a.kind));
  // An overpaid card counts as an asset in the totals, so it is listed there too.
  const owed = (a: (typeof accounts)[number]) => a.kind === 'credit_card' && a.calculated <= 0;
  const assets = visible.filter((a) => !owed(a));
  const cards = visible.filter(owed);
  const card = (a: (typeof accounts)[number], dim?: boolean) => (
    <AccountCard key={a.id} name={a.name} kind={a.kind} institution={a.institution} last4={a.last4} balance={a.displayBalance} pending={displayBalance(a.kind, a.pending)} reconciliation={reconciliationLabel(a.reconciliation, money.format)} archived={dim} onPress={() => navigation.navigate('AccountDetails', { id: a.id })} />
  );

  return (
    <Screen tabBarSpace onRefresh={refetch} refreshing={refreshing}>
      {header}
      {accounts.length === 0 ? (
        <EmptyState icon="wallet" title={archived.length ? 'No active accounts' : 'No accounts'} body="Add your bank accounts, wallets, cash and cards to start tracking." action="Add account" onAction={() => navigation.navigate('AccountForm')} />
      ) : (
        <>
          <Card style={styles.summary}>
            <View style={styles.sumCol}>
              <Text style={type.caption}>Total assets</Text>
              <MoneyText value={totals.assets} style={type.metric} />
            </View>
            <View style={styles.sumCol}>
              <Text style={type.caption}>Card outstanding</Text>
              <MoneyText value={totals.liabilities} style={type.metric} />
            </View>
            <View style={[styles.sumCol, styles.full]}>
              <Text style={type.caption}>Net position · calculated from your records, not a live bank balance</Text>
              <MoneyText value={totals.netPosition} style={type.metric} tone={totals.netPosition < 0 ? 'expense' : 'neutral'} />
              {archived.some((a) => a.calculated !== 0) ? <Text style={type.caption}>Includes archived accounts that still have a balance.</Text> : null}
            </View>
          </Card>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }}>
            {([['all', 'All'], ['bank', 'Bank'], ['wallet', 'Wallets'], ['cash', 'Cash'], ['credit_card', 'Credit cards']] as [Filter, string][]).map(([v, l]) => (
              <FilterChip key={v} label={l} selected={filter === v} onPress={() => setFilter(v)} />
            ))}
          </ScrollView>
          {assets.length ? <SectionHeader title="Assets" /> : null}
          {assets.map((a) => card(a))}
          {cards.length ? <SectionHeader title="Liabilities" /> : null}
          {cards.map((a) => card(a))}
          {visible.length === 0 ? <Text style={[type.body, { color: colors.grey }]}>No accounts of this type.</Text> : null}
        </>
      )}
      {archived.length ? (
        <>
          <Button label={showArchived ? 'Hide archived' : `Show archived (${archived.length})`} variant="ghost" onPress={() => setShowArchived(!showArchived)} />
          {showArchived ? archived.map((a) => card(a, true)) : null}
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { flexDirection: 'row', alignItems: 'center', minHeight: 56 },
  summary: { flexDirection: 'row', flexWrap: 'wrap', gap: space.lg, padding: space.xl },
  sumCol: { flex: 1, minWidth: '40%', gap: 4 },
  full: { minWidth: '100%', borderTopWidth: 1, borderTopColor: colors.divider, paddingTop: space.md },
});
