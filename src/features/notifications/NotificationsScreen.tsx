import { useNavigation } from '@react-navigation/native';
import { Card, EmptyState, ErrorState, ListRow, Screen, ScreenHeader, SkeletonRows } from '../../design-system';
import { nextNonce, type AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';

/** S21 / P-24. Derived from real state; each item disappears when its cause is resolved (D-025). */
export function NotificationsScreen({ navigation }: AppScreen<'Notifications'>) {
  const root = useNavigation();
  const services = useServices();
  const { state, refetch } = useQuery(() => services.notifications.list(), ['transactions', 'collection', 'accounts']);

  const onTarget = (target: 'Transactions/Unassigned' | 'Main/Accounts' | 'Settings/CollectionHealth' | 'Backup' | 'ReconcileAccount') => {
    switch (target) {
      case 'Transactions/Unassigned':
        navigation.navigate('MainTabs', { screen: 'Transactions', params: { nonce: nextNonce(), filters: { types: ['unclassified_incoming', 'unclassified_outgoing'], label: 'Needs your attention' } } });
        return;
      case 'ReconcileAccount':
        navigation.navigate('Reconcile');
        return;
      case 'Main/Accounts':
        navigation.navigate('MainTabs', { screen: 'Accounts' });
        return;
      case 'Settings/CollectionHealth':
        navigation.navigate('CollectionHealth');
        return;
      case 'Backup':
        navigation.navigate('Backup');
        return;
      default:
        // unreachable
        root.goBack();
    }
  };

  return (
    <Screen>
      <ScreenHeader title="Notifications" onBack={navigation.goBack} />
      {state.status === 'loading' ? <SkeletonRows count={3} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && state.data.length === 0 ? <EmptyState icon="bell" title="You're all caught up" body="Items that need your attention, like transactions to assign an account or category to, show up here." /> : null}
      {state.status === 'ready'
        ? state.data.map((n) => (
            <Card key={n.id}>
              <ListRow
                icon={n.tone === 'danger' ? 'circle-alert' : 'triangle-alert'}
                title={n.title}
                detail={n.body}
                onPress={() => onTarget(n.target)}
              />
            </Card>
          ))
        : null}
    </Screen>
  );
}
