import { Text } from 'react-native';
import { Card, colors, EmptyState, ErrorState, ListRow, Screen, ScreenHeader, SkeletonRows, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';

/** S80 / P-26. Real counts from the vault; resolution flows for imported evidence arrive with import (Phase 2). */
export function ReviewScreen({ navigation }: AppScreen<'Review'>) {
  const services = useServices();
  const { state, refetch } = useQuery(
    async () => ({
      counts: await services.catalog.reviewCounts(),
      unclassified: await services.ingestion.listUnclassified(50),
      unknown: await services.transactions.search({ statuses: ['unknown'] }, null, 50),
    }),
    ['transactions'],
  );
  return (
    <Screen>
      <ScreenHeader title="Review Centre" onBack={navigation.goBack} />
      <Text style={[type.body, { color: colors.grey }]}>Anything Paisa cannot place with confidence waits here. Nothing is merged or assigned to an account without your decision.</Text>
      {state.status === 'loading' ? <SkeletonRows count={3} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' ? (
        <>
          <Card>
            <ListRow icon="circle-help" title="Unmatched imported items" detail={`${state.data.counts.unmatchedEvidence} waiting`} onPress={() => navigation.navigate('UnmatchedReview')} />
            <ListRow icon="copy" title="Possible duplicates" detail={`${state.data.counts.openDuplicates} waiting`} onPress={() => navigation.navigate('DuplicateReview')} />
            <ListRow icon="scale" title="Balance differences" detail={`${state.data.counts.reconciliationDifferences} accounts`} onPress={() => navigation.navigate('Reconcile')} />
          </Card>
          {state.data.unclassified.length > 0 ? (
            <>
              <Text style={type.captionMedium}>Unclassified transactions ({state.data.unclassified.length})</Text>
              <Card>
                {state.data.unclassified.map((t) => (
                  <ListRow
                    key={t.id}
                    icon="tag"
                    title={t.description}
                    detail={`${t.localDate} · ${t.type === 'unclassified_incoming' ? 'Incoming' : 'Outgoing'} · Tap to classify`}
                    onPress={() => navigation.navigate('TransactionDetails', { id: t.id })}
                  />
                ))}
              </Card>
            </>
          ) : null}
          <Text style={type.captionMedium}>Transactions with unknown status</Text>
          {state.data.unknown.items.length === 0 ? (
            <EmptyState icon="circle-check" title="Nothing to review" body="When a transaction's outcome is unclear, mark it Unknown and decide later here." />
          ) : (
            <Card>
              {state.data.unknown.items.map((t) => (
                <ListRow key={t.id} icon={t.categoryIcon as never} title={t.description} detail={`${t.localDate} · ${t.accountLabel}`} onPress={() => navigation.navigate('TransactionDetails', { id: t.id })} />
              ))}
            </Card>
          )}
        </>
      ) : null}
    </Screen>
  );
}

/** S87 / P-32. Lists real import batches (none until statement import ships). */
export function ImportHistoryScreen({ navigation }: AppScreen<'ImportHistory'>) {
  const services = useServices();
  const { state, refetch } = useQuery(() => services.catalog.importHistory(), ['transactions']);
  return (
    <Screen>
      <ScreenHeader title="Import history" onBack={navigation.goBack} />
      {state.status === 'loading' ? <SkeletonRows count={3} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && state.data.length === 0 ? (
        <EmptyState icon="history" title="No imports yet" body="Statements you import will be listed here with what was created, linked or sent to review." action="Import a statement" onAction={() => navigation.navigate('ImportStatement')} />
      ) : null}
      {state.status === 'ready'
        ? state.data.map((b) => (
            <Card key={b.id}>
              <ListRow icon="file-text" title={b.fileName} detail={`${b.status} · ${b.rowCount} rows · ${b.createdCount} new · ${b.linkedCount} matched · ${b.reviewCount} to review`} />
            </Card>
          ))
        : null}
    </Screen>
  );
}
