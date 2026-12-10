import { Text } from 'react-native';
import { paisaAndroid } from '../../../modules/paisa-android';
import type { AppScreen } from '../../app/navigation/routes';
import type { CollectionHealth } from '../../application/ports/repositories';
import { Card, colors, ErrorState, ListRow, Screen, ScreenHeader, SkeletonRows, type } from '../../design-system';
import { useServices, useSession } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';

const NAMES: Record<CollectionHealth['source'], string> = {
  manual: 'Manual entry',
  csv_import: 'Statement import',
  account_aggregator: 'Bank connection (AA)',
  sms: 'Bank SMS',
  notification: 'App notifications',
};

function status(h: CollectionHealth): string {
  if (h.permissionState === 'unavailable') return 'Not available in this version';
  if (!h.enabled) return 'Turned off';
  if (h.lastErrorAt && (!h.lastSuccessAt || h.lastErrorAt > h.lastSuccessAt)) return `Last attempt failed: ${h.lastErrorMessage ?? 'unknown error'}`;
  if (h.source === 'manual') return 'Working';
  const verb = h.source === 'sms' || h.source === 'notification' ? 'capture' : 'import';
  // "On" is the user's choice; whether Android is delivering is only proven by a real event.
  return h.lastSuccessAt ? `On. Last ${verb} ${new Date(h.lastSuccessAt).toLocaleDateString('en-IN')}` : `On. Nothing received yet`;
}

/** S77 / P-25. Reports only what actually happened; never claims a source is collecting. */
export function CollectionHealthScreen({ navigation }: AppScreen<'CollectionHealth'>) {
  const services = useServices();
  const userId = useSession((s) => s.vault?.userId ?? '');
  const { state, refetch } = useQuery(
    async () => ({ health: await services.catalog.collectionHealth(), spool: await paisaAndroid.getNotificationSpoolHealth(userId).catch(() => null) }),
    ['collection'],
  );
  return (
    <Screen>
      <ScreenHeader title="Collection health" onBack={navigation.goBack} />
      {state.status === 'loading' ? <SkeletonRows count={4} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && state.data.spool && (state.data.spool.pending > 0 || state.data.spool.quarantined > 0 || state.data.spool.overflowDropped > 0) ? (
        <Card>
          <ListRow
            icon={state.data.spool.quarantined > 0 || state.data.spool.overflowDropped > 0 ? 'triangle-alert' : 'circle-check'}
            title="Captured, waiting to be saved"
            detail={[
              `${state.data.spool.pending} waiting (saved when Paisa is open)`,
              state.data.spool.quarantined > 0 ? `${state.data.spool.quarantined} could not be decrypted and were set aside, not deleted` : null,
              state.data.spool.overflowDropped > 0 ? `${state.data.spool.overflowDropped} not captured because the queue was full — open Paisa more often` : null,
            ].filter(Boolean).join(' · ')}
          />
        </Card>
      ) : null}
      {state.status === 'ready'
        ? state.data.health.map((h) => (
            <Card key={h.source}>
              <ListRow
                icon={h.permissionState === 'unavailable' ? 'circle-help' : h.lastErrorAt ? 'triangle-alert' : 'circle-check'}
                title={NAMES[h.source]}
                detail={`${status(h)}${h.eventsTotal ? ` · ${h.eventsTotal} received, ${h.eventsFailed} failed` : ''}`}
              />
            </Card>
          ))
        : null}
      <Text style={[type.caption, { color: colors.grey }]}>Manage sources in Settings → Transaction collection.</Text>
      <ListRow icon="settings" title="Collection preferences" onPress={() => navigation.navigate('Collection')} />
    </Screen>
  );
}
