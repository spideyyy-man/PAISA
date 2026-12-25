import { useEffect, useState } from 'react';
import Constants from 'expo-constants';
import { AppState, Linking, Text, View } from 'react-native';
import { paisaAndroid } from '../../../modules/paisa-android';
import type { ReminderSettings } from '../../application/use-cases/reminders';
import { Banner, Button, Card, colors, ErrorState, ListRow, Screen, ScreenHeader, SectionHeader, SelectField, SkeletonRows, space, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { usePreferences } from '../../app/state/preferences';
import { useServices, useSession } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';

/** S78 / P-23. */
export function PreferencesScreen({ navigation }: AppScreen<'Preferences'>) {
  const services = useServices();
  const auth = useSession((s) => s.auth);
  const { privacyMode, reduceMotion, set } = usePreferences();
  // Read before anything is drawn, so a switch never shows "on" for something that is off.
  const { state, refetch } = useQuery(
    async () => ({ autoFile: (await services.catalog.getSetting<boolean>('auto_file_captured')) !== false, rem: await services.reminders.getSettings() }),
    ['settings'],
  );
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const check = () => {
      if (paisaAndroid.isAvailable()) void paisaAndroid.canNotifyUser().then((can) => setBlocked(!can), () => undefined);
    };
    check();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') check();
    });
    return () => sub.remove();
  }, []);

  const save = (change: () => Promise<unknown>, restore?: () => void) => {
    setError(null);
    void change().catch(() => {
      setError('Could not save that change. Try again.');
      restore?.();
    });
  };

  const resolveReminderOpts = async () => {
    const users = auth ? await auth.listUsers().catch(() => null) : null;
    return users ? { isMultiUserDevice: users.length > 1 } : undefined;
  };
  const updateRem = (patch: Partial<ReminderSettings>) => save(async () => services.reminders.updateSettings(patch, await resolveReminderOpts()));

  const rem = state.status === 'ready' ? state.data.rem : null;
  const snoozed = !!rem?.snoozedUntilDate && rem.snoozedUntilDate >= services.summaries.today();

  return (
    <Screen>
      <ScreenHeader title="Preferences" onBack={navigation.goBack} />
      {error ? <Banner tone="danger" text={error} /> : null}
      <Card>
        <ListRow title="Hide amounts" detail="Shows ₹ •••• everywhere until you tap the eye on Home." toggle={{ value: privacyMode, onChange: (v) => { set({ privacyMode: v }); save(() => services.catalog.setSetting('privacy_mode', v), () => set({ privacyMode: !v })); } }} />
        <ListRow title="Reduce motion" detail="Turns off animations in Paisa. Android's “Remove animations” setting is always respected." toggle={{ value: reduceMotion, onChange: (v) => { set({ reduceMotion: v }); save(() => services.catalog.setSetting('reduce_motion', v), () => set({ reduceMotion: !v })); } }} />
      </Card>
      {state.status === 'loading' ? <SkeletonRows count={2} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && rem ? (
        <>
          <SectionHeader title="Captured payments" />
          <Card>
            <ListRow title="File automatically" detail="Payments captured from alerts count in your reports straight away. Unknown merchants go to Uncategorised. Turn off to sort each one yourself." toggle={{ value: state.data.autoFile, onChange: (v) => save(() => services.catalog.setSetting('auto_file_captured', v)) }} />
          </Card>
          <SectionHeader title="Daily reconciliation reminder" />
          {rem.enabled && blocked ? (
            <>
              <Banner tone="warning" text="Android is blocking Paisa's notifications, so this reminder cannot appear." />
              <Button label="Open notification settings" variant="secondary" icon="settings" onPress={() => void Linking.openSettings()} />
            </>
          ) : null}
          <Card>
            <ListRow title="Daily balance check" detail="Reminds you to reconcile accounts not yet checked today." toggle={{ value: rem.enabled, onChange: (enabled) => updateRem({ enabled, snoozedUntilDate: null }) }} />
            {rem.enabled ? (
              <>
                <SelectField
                  label="Reminder time"
                  value={String(rem.hour)}
                  onChange={(h) => updateRem({ hour: Number(h), minute: 0 })}
                  options={[
                    { value: '20', label: '8:00 PM' },
                    { value: '21', label: '9:00 PM (default)' },
                    { value: '22', label: '10:00 PM' },
                  ]}
                />
                <View style={{ height: space.sm }} />
                <Button
                  label={snoozed ? 'Snoozed for today' : 'Snooze for today'}
                  variant="secondary"
                  disabled={snoozed}
                  onPress={() => save(async () => services.reminders.snoozeToday(await resolveReminderOpts()))}
                />
              </>
            ) : null}
          </Card>
        </>
      ) : null}
    </Screen>
  );
}

/** S79. */
export function AboutScreen({ navigation }: AppScreen<'About'>) {
  return (
    <Screen>
      <ScreenHeader title="About Paisa" onBack={navigation.goBack} />
      <Card>
        <ListRow icon="info" title={`Version ${Constants.expoConfig?.version ?? '1.0.0'}`} detail="Local-first encrypted personal finance" />
      </Card>
      <SectionHeader title="How Paisa works" />
      <Text style={[type.body, { color: colors.grey }]}>
        Paisa is local-first. It has no server, no cloud sync and no analytics. Sign-in, balances and reports are calculated on this phone from what you record. Balances are calculated from your records; they are not read from your bank and can differ from it until you reconcile. This version is in English and uses Indian rupees only.
      </Text>
      <Text style={[type.body, { color: colors.grey }]}>
        Each person who uses this phone has a separate encrypted database. Bank SMS and payment notification capture are optional, off until you turn them on, and offered only by builds that include them. What they capture is encrypted on-device and isolated to a single profile.
      </Text>
      <SectionHeader title="Open-source software" />
      <Text style={[type.caption, { color: colors.grey }]}>
        Built with React Native, Expo, SQLCipher, React Navigation, Zustand, Zod, Reanimated, Lucide icons (ISC) and the Urbanist typeface (SIL Open Font License 1.1). Argon2id by the Legion of the Bouncy Castle (MIT).
      </Text>
    </Screen>
  );
}
