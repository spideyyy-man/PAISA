import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { paisaAndroid } from '../../../modules/paisa-android';
import type { AppScreen } from '../../app/navigation/routes';
import type { CollectionHealth } from '../../application/ports/repositories';
import { Button, Card, colors, ErrorState, ListRow, Screen, ScreenHeader, SkeletonRows } from '../../design-system';
import { useServices, useSession } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';
import { formatInstant } from '../shared/formatInstant';

const NAMES: Record<CollectionHealth['source'], string> = {
  manual: 'Manual entry',
  csv_import: 'Statement import',
  account_aggregator: 'Bank connection',
  sms: 'Bank SMS',
  notification: 'App notifications',
};

const failing = (h: CollectionHealth) => !!h.lastErrorAt && (!h.lastSuccessAt || h.lastErrorAt > h.lastSuccessAt);

/** `noAccess`: switched on in Paisa, but Android does not let it read this source. `cutOff`: access is there, but Android stopped sending. */
function status(h: CollectionHealth, noAccess: boolean, cutOff: boolean): string {
  if (!h.enabled) return h.source === 'sms' || h.source === 'notification' ? 'Turned off. Tap to turn it on.' : 'Turned off';
  if (noAccess) return 'On in Paisa, but Android access is off. Nothing is being captured. Tap to fix it.';
  if (cutOff) return 'Android has disconnected Paisa. Turn notification access off and on. Tap to open the setting.';
  if (failing(h)) return `Last attempt failed: ${h.lastErrorMessage ?? 'unknown error'}`;
  if (h.source === 'manual') return 'Working';
  const verb = h.source === 'sms' || h.source === 'notification' ? 'capture' : 'import';
  // "On" is the user's choice; whether Android is delivering is only proven by a real event.
  return h.lastSuccessAt ? `On. Last ${verb} ${formatInstant(h.lastSuccessAt)}` : `On. Nothing received yet`;
}

/** S77 / P-25. Reports only what actually happened; never claims a source is collecting. */
export function CollectionHealthScreen({ navigation }: AppScreen<'CollectionHealth'>) {
  const services = useServices();
  const userId = useSession((s) => s.vault?.userId ?? '');
  const { state, refetch, reload } = useQuery(
    async () => {
      const [health, spool, notification, sms] = await Promise.all([
        services.catalog.collectionHealth(),
        paisaAndroid.getNotificationSpoolHealth(userId).catch(() => null),
        paisaAndroid.isNotificationAccessEnabled(),
        paisaAndroid.isSmsCaptureAvailable(),
      ]);
      return { health, spool, noAccess: { notification: !notification, sms: !sms } as Partial<Record<CollectionHealth['source'], boolean>> };
    },
    ['collection'],
  );
  // Access is changed in Android's settings, so it is read again on the way back.
  const [checkedTwice, setCheckedTwice] = useState(false);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') return;
      setCheckedTwice(false);
      void reload();
    });
    return () => sub.remove();
  }, [reload]);
  const spool = state.data?.spool;
  // Android reconnects a few seconds after Paisa opens, so one "no" is not yet a problem.
  const notConnected = spool?.connected === false && !state.data?.noAccess.notification && !!state.data?.health.some((h) => h.source === 'notification' && h.enabled);
  useEffect(() => {
    if (!notConnected || checkedTwice) return;
    const id = setTimeout(() => void reload().then(() => setCheckedTwice(true)), 3000);
    return () => clearTimeout(id);
  }, [notConnected, checkedTwice, reload]);
  const lost = !!spool && (spool.quarantined > 0 || spool.overflowDropped > 0 || spool.failed > 0);
  return (
    <Screen>
      <ScreenHeader title="Collection health" onBack={navigation.goBack} />
      {state.status === 'loading' ? <SkeletonRows count={4} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && spool && (spool.pending > 0 || lost) ? (
        <Card>
          <ListRow
            icon={lost ? 'triangle-alert' : 'circle-check'}
            iconColor={lost ? colors.warning : colors.lime}
            title="Captured, waiting to be saved"
            detail={[
              `${spool.pending} waiting (saved when Paisa is open)`,
              spool.quarantined > 0 ? `${spool.quarantined} could not be decrypted and were set aside, not deleted` : null,
              spool.overflowDropped > 0 ? `${spool.overflowDropped} not captured because the queue was full. Open Paisa more often` : null,
              spool.failed > 0 ? `${spool.failed} could not be stored on this phone` : null,
            ].filter(Boolean).join(' · ')}
          />
          {spool.overflowDropped > 0 || spool.failed > 0 ? (
            // Home shows the same warning, so it is told too.
            <Button label="Got it" variant="secondary" onPress={() => void paisaAndroid.clearNotificationLossCounters(userId).then(() => services.events.emit('collection')).catch(() => undefined)} />
          ) : null}
        </Card>
      ) : null}
      {state.status === 'ready'
        ? state.data.health.filter((h) => h.source !== 'account_aggregator' || h.enabled).map((h) => {
            const noAccess = h.enabled && !!state.data.noAccess[h.source];
            const cutOff = notConnected && checkedTwice && h.source === 'notification';
            const problem = noAccess || cutOff || (h.enabled && failing(h));
            return (
              <Card key={h.source}>
                <ListRow
                  icon={problem ? 'triangle-alert' : h.enabled ? 'circle-check' : 'circle-help'}
                  iconColor={problem ? colors.warning : h.enabled ? colors.lime : colors.grey}
                  title={NAMES[h.source]}
                  detail={`${status(h, noAccess, cutOff)}${h.eventsTotal ? ` · ${h.eventsTotal} received, ${h.eventsFailed} failed` : ''}`}
                  onPress={cutOff ? () => void paisaAndroid.openNotificationAccessSettings() : noAccess || (!h.enabled && (h.source === 'sms' || h.source === 'notification')) ? () => navigation.navigate('Collection') : undefined}
                />
              </Card>
            );
          })
        : null}
      <Card>
        <ListRow icon="settings" title="Transaction collection" onPress={() => navigation.navigate('Collection')} />
      </Card>
    </Screen>
  );
}
