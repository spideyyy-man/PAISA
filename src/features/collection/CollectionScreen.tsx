import { useNavigation, type ParamListBase } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, Text, View } from 'react-native';
import { paisaAndroid } from '../../../modules/paisa-android';
import type { CollectionSource } from '../../application/ports/repositories';
import { Banner, Button, Card, colors, ErrorState, Icon, Screen, ScreenHeader, SkeletonRows, space, Toggle, type, type IconName } from '../../design-system';
import { useServices, useSession } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';

const COPY: Record<CollectionSource, { icon: IconName; title: string; body: string }> = {
  manual: { icon: 'pencil', title: 'Manual entry', body: 'You add transactions yourself. Always available, works offline.' },
  csv_import: { icon: 'file-up', title: 'Bank statement import (CSV or PDF)', body: 'Import the CSV or PDF statement your bank lets you download. You review every row before anything is saved.' },
  account_aggregator: {
    icon: 'landmark',
    title: 'Bank connection',
    body: 'Not available in this version.',
  },
  sms: {
    icon: 'message-square',
    title: 'Bank SMS',
    body: 'Not in this build of Paisa. Nothing on this phone is being read.',
  },
  notification: {
    icon: 'bell',
    title: 'Payment app notifications',
    body: 'Reads only payment alerts from Google Pay, PhonePe, Paytm, FamApp, BHIM, and supported Indian banks. OTPs and private chats are never stored.',
  },
};

const NOTIF_UNAVAILABLE_BODY =
  'Not available in this build.';

const SMS_AVAILABLE_BODY =
  "Reads only transaction alerts from your bank's official sender IDs (SBI, HDFC, ICICI, Axis, Kotak and more). Personal messages, promotions and OTPs are dropped without being stored.";

/** What saves the most typing comes first. */
const ORDER: CollectionSource[] = ['sms', 'notification', 'csv_import', 'manual', 'account_aggregator'];

/** S13 / S76 / P-09. Shows real permission status only; no fake "collecting" states (INTEGRATION_LIMITATIONS §5). */
export function CollectionScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const onboarding = useSession((s) => s.status) === 'onboarding';
  const currentUserId = useSession((s) => s.vault?.userId ?? null);
  const services = useServices();
  const { state, refetch } = useQuery(() => services.catalog.collectionHealth(), ['collection']);
  const [notifGranted, setNotifGranted] = useState<boolean | null>(null);
  const [notifOwnerId, setNotifOwnerId] = useState<string | null>(null);
  const [smsAvailable, setSmsAvailable] = useState(false);
  const [smsGranted, setSmsGranted] = useState(false);
  const [notifAvailable, setNotifAvailable] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const checkNativeStatus = useCallback(() => {
    void paisaAndroid.isNotificationAccessEnabled().then(setNotifGranted);
    void paisaAndroid.getNotificationOwnerUserId().then(setNotifOwnerId);
    void paisaAndroid.isSmsReceiverDeclared().then(setSmsAvailable);
    void paisaAndroid.isSmsCaptureAvailable().then(setSmsGranted);
    void paisaAndroid.isNotificationCaptureAvailable().then(setNotifAvailable);
  }, []);

  useEffect(() => {
    checkNativeStatus();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') checkNativeStatus();
    });
    return () => sub.remove();
  }, [checkNativeStatus]);

  const handleToggle = async (source: CollectionSource, enabled: boolean) => {
    setError(null);
    try {
      await applyToggle(source, enabled);
    } catch {
      setError('Could not save that change. Try again.');
    }
    checkNativeStatus();
  };

  const applyToggle = async (source: CollectionSource, enabled: boolean) => {
    const res = await services.catalog.setCollectionEnabled(source, enabled);
    if (!res.ok) {
      setError(res.error.message);
    } else if (enabled && (source === 'sms' || source === 'notification')) {
      // The pop-up for a caught payment is dropped by Android without this.
      await paisaAndroid.requestNotificationPermission();
    }
    if (res.ok && source === 'notification' && enabled && !(await paisaAndroid.isNotificationAccessEnabled())) {
      // Android only lets the user grant notification access on its own settings page; take them straight there.
      await paisaAndroid.openNotificationAccessSettings();
    }
  };

  return (
    <Screen footer={onboarding ? <Button label="Done" onPress={() => navigation.goBack()} /> : undefined}>
      <ScreenHeader title="Transaction collection" onBack={navigation.goBack} subtitle={onboarding ? 'Optional' : undefined} />
      <Text style={[type.body, { color: colors.grey }]}>Choose how transactions get into Paisa. Everything stays on this phone.</Text>
      {error ? <Banner tone="danger" text={error} /> : null}
      {state.status === 'error' ? (
        <ErrorState message={state.message} onRetry={refetch} />
      ) : state.status !== 'ready' ? (
        <SkeletonRows count={3} />
      ) : (
        // A direct bank connection cannot be switched on in this version, so it is not offered.
        state.data.filter((h) => h.source !== 'account_aggregator' || h.enabled).sort((a, b) => ORDER.indexOf(a.source) - ORDER.indexOf(b.source)).map((h) => {
          const isNotif = h.source === 'notification' && notifAvailable;
          const smsLive = h.source === 'sms' && smsAvailable;
          const c = smsLive
            ? { ...COPY.sms, body: SMS_AVAILABLE_BODY }
            : h.source === 'notification' && !notifAvailable
              ? { ...COPY.notification, body: NOTIF_UNAVAILABLE_BODY }
              : COPY[h.source];
          const unavailable = h.source === 'notification' ? !notifAvailable : h.permissionState === 'unavailable' && !smsLive;
          const ownedByOtherProfile = Boolean((isNotif || smsLive) && notifOwnerId && currentUserId && notifOwnerId !== currentUserId);
          const noAccess = isNotif ? notifGranted === false : smsLive && !smsGranted;
          // The same colours as Collection health: working, a problem, off.
          const iconColor = unavailable || ownedByOtherProfile ? colors.disabled : !h.enabled ? colors.grey : noAccess ? colors.warning : colors.lime;
          return (
            <Card key={h.source} style={{ gap: space.sm }}>
              <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'flex-start' }}>
                <Icon name={c.icon} color={iconColor} />
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={[type.cardTitle, unavailable && { color: colors.grey }]}>{c.title}</Text>
                  <Text style={type.caption}>{c.body}</Text>
                  {isNotif ? (
                    <Text style={[type.captionMedium, { color: ownedByOtherProfile ? colors.warning : notifGranted ? colors.lime : colors.warning }]}>
                      {ownedByOtherProfile
                        ? 'Assigned to another profile on this phone'
                        : notifGranted
                          ? 'Android notification access granted'
                          : 'Android notification access not granted'}
                    </Text>
                  ) : null}
                  {smsLive && !ownedByOtherProfile ? (
                    <Text style={[type.captionMedium, { color: smsGranted ? colors.lime : colors.warning }]}>
                      {smsGranted ? 'Android SMS access granted' : 'Android SMS access not granted — turn on to be asked'}
                    </Text>
                  ) : null}
                </View>
                {h.source === 'manual' ? (
                  <Text style={[type.captionMedium, { color: colors.lime }]}>Always on</Text>
                ) : unavailable ? (
                  <Text style={type.captionMedium}>Unavailable</Text>
                ) : (
                  <Toggle
                    label={c.title}
                    value={h.enabled && !ownedByOtherProfile}
                    disabled={ownedByOtherProfile}
                    onChange={(v) => void handleToggle(h.source, v)}
                  />
                )}
              </View>
              {isNotif && !notifGranted && !ownedByOtherProfile ? (
                <Button
                  label="Open Android Notification Access"
                  variant="secondary"
                  icon="settings"
                  onPress={() => void paisaAndroid.openNotificationAccessSettings()}
                />
              ) : null}
              {isNotif && !notifGranted && !ownedByOtherProfile ? (
                <Text style={type.caption}>If Android says this is a restricted setting, open Settings → Apps → Paisa, tap ⋮, choose “Allow restricted settings”, then try again.</Text>
              ) : null}
              {smsLive && h.enabled && !smsGranted && !ownedByOtherProfile ? (
                <Button label="Open Paisa app settings" variant="secondary" icon="settings" onPress={() => void Linking.openSettings()} />
              ) : null}
              {smsLive && !smsGranted && error?.includes('restricted') ? (
                <Button label="Open app settings to allow restricted settings" variant="secondary" icon="settings" onPress={() => void Linking.openSettings()} />
              ) : null}
            </Card>
          );
        })
      )}
      {smsAvailable || notifAvailable ? (
        <Card style={{ gap: space.sm }}>
          <Text style={type.cardTitle}>Missing payments?</Text>
          <Text style={type.caption}>Keep Bank SMS on as well: it catches payments an app alert misses. On Xiaomi, Oppo, Vivo and Realme phones, also open the app settings for Paisa, allow Autostart and set Battery to No restrictions.</Text>
          <Button label="Open Android settings for Paisa" variant="secondary" icon="settings" onPress={() => void Linking.openSettings()} />
        </Card>
      ) : null}
      <Banner tone="info" icon="info" text="Paisa never assumes that a message or file belongs to you. Anything it cannot match with confidence is kept and waits in Pending. It does not count in any balance until you pick an account." />
    </Screen>
  );
}
