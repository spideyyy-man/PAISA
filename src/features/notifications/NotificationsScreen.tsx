import { Card, EmptyState, ErrorState, ListRow, Screen, ScreenHeader, SkeletonRows } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';

/** S21 / P-24. Derived from real state; each item disappears when its cause is resolved (D-025). */
export function NotificationsScreen({ navigation }: AppScreen<'Notifications'>) {
  const services = useServices();
  const { state, refetch } = useQuery(() => services.notifications.list(), ['transactions', 'collection', 'accounts']);
  return (
    <Screen>
      <ScreenHeader title="Notifications" onBack={navigation.goBack} />
      {state.status === 'loading' ? <SkeletonRows count={3} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && state.data.length === 0 ? <EmptyState icon="bell" title="You're all caught up" body="Items that need your attention, like transactions to review, show up here." /> : null}
      {state.status === 'ready'
        ? state.data.map((n) => (
            <Card key={n.id}>
              <ListRow
                icon={n.tone === 'danger' ? 'circle-alert' : 'triangle-alert'}
                title={n.title}
                detail={n.body}
                onPress={() =>
                  n.target === 'Main/Accounts'
                    ? navigation.navigate('MainTabs', { screen: 'Accounts' })
                    : n.target === 'Review'
                      ? navigation.navigate('Review')
                      : n.target === 'Backup'
                        ? navigation.navigate('Backup')
                        : navigation.navigate('CollectionHealth')
                }
              />
            </Card>
          ))
        : null}
    </Screen>
  );
}
