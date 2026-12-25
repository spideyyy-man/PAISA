import { Card, colors, EmptyState, ErrorState, ListRow, Screen, ScreenHeader, SkeletonRows } from '../../design-system';
import type { AppNotification } from '../../application/use-cases/notifications';
import { nextNonce, type AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';

const ICON = { danger: 'circle-alert', warning: 'triangle-alert', info: 'info' } as const;
const COLOR = { danger: colors.danger, warning: colors.warning, info: colors.grey } as const;

/** S21 / P-24. Derived from real state; each item disappears when its cause is resolved (D-025). */
export function NotificationsScreen({ navigation }: AppScreen<'Notifications'>) {
  const services = useServices();
  const { state, refetch } = useQuery(() => services.notifications.list(), ['transactions', 'collection', 'accounts', 'settings']);

  const onTarget = (target: AppNotification['target']) => {
    switch (target) {
      case 'Pending':
        navigation.popTo('MainTabs', { screen: 'Pending' });
        return;
      case 'Transactions/UnknownStatus':
        navigation.popTo('MainTabs', { screen: 'Transactions', params: { filters: { statuses: ['unknown'], label: 'Unknown status' }, nonce: nextNonce() } });
        return;
      case 'ReconcileAccount':
        navigation.navigate('Reconcile');
        return;
      case 'Settings/CollectionHealth':
        navigation.navigate('CollectionHealth');
        return;
      default:
        navigation.navigate(target);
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
                icon={ICON[n.tone]}
                iconColor={COLOR[n.tone]}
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
