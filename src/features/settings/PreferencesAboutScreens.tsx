import { useEffect, useState } from 'react';
import Constants from 'expo-constants';
import { Text, View } from 'react-native';
import type { ReminderSettings } from '../../application/use-cases/reminders';
import { Button, Card, colors, ListRow, Screen, ScreenHeader, SectionHeader, SelectField, space, Toggle, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { usePreferences } from '../../app/state/preferences';
import { useServices, useSession } from '../../app/state/session';

/** S78 / P-23. */
export function PreferencesScreen({ navigation }: AppScreen<'Preferences'>) {
  const services = useServices();
  const auth = useSession((s) => s.auth);
  const { privacyMode, reduceMotion, set } = usePreferences();
  const [rem, setRem] = useState<ReminderSettings | null>(null);
  const [autoFile, setAutoFile] = useState(true);

  useEffect(() => {
    void services.catalog.getSetting<boolean>('auto_file_captured').then((v) => setAutoFile(v !== false));
    void services.reminders.getSettings().then(setRem);
  }, [services]);

  const resolveReminderOpts = async () => {
    const users = auth ? await auth.listUsers().catch(() => null) : null;
    return users ? { isMultiUserDevice: users.length > 1 } : undefined;
  };

  const updateRem = (patch: Partial<ReminderSettings>) => {
    void (async () => {
      const opts = await resolveReminderOpts();
      setRem(await services.reminders.updateSettings(patch, opts));
    })();
  };

  return (
    <Screen>
      <ScreenHeader title="Preferences" onBack={navigation.goBack} />
      <Card>
        <ListRow title="Hide amounts" detail="Shows ₹ •••• everywhere until you tap the eye on Home." right={<Toggle label="Hide amounts" value={privacyMode} onChange={(v) => { set({ privacyMode: v }); void services.catalog.setSetting('privacy_mode', v); }} />} />
        <ListRow title="Reduce motion" detail="Turns off animations in Paisa. Android's “Remove animations” setting is always respected." right={<Toggle label="Reduce motion" value={reduceMotion} onChange={(v) => { set({ reduceMotion: v }); void services.catalog.setSetting('reduce_motion', v); }} />} />
      </Card>
      <SectionHeader title="Captured payments" />
      <Card>
        <ListRow title="File automatically" detail="Payments captured from alerts count in your reports straight away. Unknown merchants go to Uncategorised. Turn off to sort each one yourself." right={<Toggle label="File automatically" value={autoFile} onChange={(v) => { setAutoFile(v); void services.catalog.setSetting('auto_file_captured', v); }} />} />
      </Card>
      <SectionHeader title="Daily reconciliation reminder" />
      <Card>
        <ListRow
          title="Daily balance check"
          detail="Reminds you to reconcile accounts not yet checked today. Runs locally via Android WorkManager."
          right={
            <Toggle
              label="Daily balance check"
              value={rem?.enabled ?? true}
              onChange={(enabled) => updateRem({ enabled, snoozedUntilDate: null })}
            />
          }
        />
        {rem?.enabled ? (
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
              label="Snooze for today"
              variant="secondary"
              onPress={() =>
                void (async () => {
                  const opts = await resolveReminderOpts();
                  setRem(await services.reminders.snoozeToday(opts));
                })()
              }
            />
          </>
        ) : null}
      </Card>
      <SectionHeader title="Not available yet" />
      <Card>
        <ListRow title="Language" detail="English only in this version" />
        <ListRow title="Currency" detail="INR only" />
      </Card>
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
        Paisa is local-first. It has no server, no cloud sync and no analytics. Sign-in, balances and reports are calculated on this phone from what you record. Balances are calculated from your records; they are not read from your bank and can differ from it until you reconcile.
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
