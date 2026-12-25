import { Card, EmptyState, ErrorState, ListRow, Screen, ScreenHeader, SkeletonRows } from '../../design-system';
import { nextNonce, type AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { formatInstant } from '../shared/formatInstant';

/** Links to the two lists of entries still waiting for the user; nothing when both are empty. */
export function WaitingRows({ counts, onOpen }: { counts: { unmatchedEvidence: number; openDuplicates: number }; onOpen: (screen: 'UnmatchedReview' | 'DuplicateReview') => void }) {
  if (!counts.unmatchedEvidence && !counts.openDuplicates) return null;
  return (
    <Card>
      {counts.openDuplicates ? <ListRow icon="copy" title="Check possible duplicates" detail={`${counts.openDuplicates} waiting`} onPress={() => onOpen('DuplicateReview')} /> : null}
      {counts.unmatchedEvidence ? <ListRow icon="circle-help" title="Sort unassigned rows" detail={`${counts.unmatchedEvidence} waiting`} onPress={() => onOpen('UnmatchedReview')} /> : null}
    </Card>
  );
}

/** S87 / P-32. Lists real import batches. */
export function ImportHistoryScreen({ navigation }: AppScreen<'ImportHistory'>) {
  const services = useServices();
  const { state, refetch } = useQuery(
    async () => {
      const [batches, counts, overview] = await Promise.all([services.catalog.importHistory(), services.catalog.reviewCounts(), unwrap(services.accounts.listWithBalances())]);
      return { batches, counts, names: new Map([...overview.accounts, ...overview.archived].map((a) => [a.id, a.name])) };
    },
    ['transactions', 'accounts'],
  );
  return (
    <Screen>
      <ScreenHeader title="Import history" onBack={navigation.goBack} />
      {state.status === 'loading' ? <SkeletonRows count={3} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && state.data.batches.length === 0 ? (
        <EmptyState icon="history" title="No imports yet" body="Statements you import will be listed here with what was created, linked or waiting." action="Import a statement" onAction={() => navigation.navigate('ImportStatement')} />
      ) : null}
      {state.status === 'ready' ? <WaitingRows counts={state.data.counts} onOpen={(screen) => navigation.navigate(screen)} /> : null}
      {state.status === 'ready'
        ? state.data.batches.map((b) => {
            const account = state.data.names.get(b.accountId) ?? 'Unknown account';
            return (
              <Card key={b.id}>
                <ListRow
                  icon="file-text"
                  title={b.fileName}
                  detail={`${b.status === 'committed' ? '' : 'Not finished · '}${account} · ${formatInstant(b.createdAt)} · ${b.createdCount} new · ${b.linkedCount} matched · ${b.reviewCount} to review`}
                  onPress={() => navigation.popTo('MainTabs', { screen: 'Transactions', params: { filters: { accountIds: [b.accountId], label: account }, nonce: nextNonce() } })}
                />
              </Card>
            );
          })
        : null}
    </Screen>
  );
}
