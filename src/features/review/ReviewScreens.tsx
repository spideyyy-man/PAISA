import { Card, EmptyState, ErrorState, ListRow, Screen, ScreenHeader, SkeletonRows } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';

/** S87 / P-32. Lists real import batches. */
export function ImportHistoryScreen({ navigation }: AppScreen<'ImportHistory'>) {
  const services = useServices();
  const { state, refetch } = useQuery(() => services.catalog.importHistory(), ['transactions']);
  return (
    <Screen>
      <ScreenHeader title="Import history" onBack={navigation.goBack} />
      {state.status === 'loading' ? <SkeletonRows count={3} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && state.data.length === 0 ? (
        <EmptyState icon="history" title="No imports yet" body="Statements you import will be listed here with what was created, linked or waiting." action="Import a statement" onAction={() => navigation.navigate('ImportStatement')} />
      ) : null}
      {state.status === 'ready'
        ? state.data.map((b) => (
            <Card key={b.id}>
              <ListRow icon="file-text" title={b.fileName} detail={`${b.status} · ${b.rowCount} rows · ${b.createdCount} new · ${b.linkedCount} matched · ${b.reviewCount} to classify`} />
            </Card>
          ))
        : null}
    </Screen>
  );
}
