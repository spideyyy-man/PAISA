import { useCallback, useState } from 'react';
import { Text } from 'react-native';
import { maskPhone } from '../../domain/auth/credentials';
import type { AppError } from '../../domain/errors';
import { err, type Result } from '../../shared/result';
import { Banner, Button, Card, colors, ListRow, Screen, ScreenHeader, SectionHeader, SelectField, TextField, Toggle, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { setScreenshotsBlocked } from '../../app/sessionController';
import { usePreferences } from '../../app/state/preferences';
import { useServices, useSession } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';

/** S71. */
export function ProfileScreen({ navigation }: AppScreen<'Profile'>) {
  const { vault, auth, set } = useSession();
  const [name, setName] = useState(vault?.displayName ?? '');
  const action = useCallback(async (): Promise<Result<void, AppError>> => {
    if (!auth || !vault) return err({ code: 'storage', message: 'Not signed in.' });
    const r = await auth.updateDisplayName(vault.userId, name);
    if (r.ok) set({ vault: { ...vault, displayName: name.trim() } });
    return r;
  }, [auth, vault, name, set]);
  const { submit, busy, success, fieldErrors } = useSubmit(action, () => navigation.goBack());
  return (
    <Screen footer={<Button label="Save" onPress={submit} loading={busy} success={success} />}>
      <ScreenHeader title="Profile" onBack={navigation.goBack} />
      <TextField label="Name" value={name} onChangeText={setName} maxLength={40} error={fieldErrors.displayName} />
      <Card>
        <ListRow icon="smartphone" title={vault ? maskPhone(vault.phone) : ''} detail="Phone number: your local sign-in name. It is not verified by any server and cannot be changed in this version." />
      </Card>
    </Screen>
  );
}

const LOCK_OPTIONS = [1, 5, 15, 30].map((m) => ({ value: String(m), label: `${m} minute${m === 1 ? '' : 's'} in background` }));

/** S72 / P-21. */
export function SecurityScreen({ navigation }: AppScreen<'Security'>) {
  const services = useServices();
  const vault = useSession((s) => s.vault);
  const autoLock = usePreferences((s) => s.autoLockMinutes);
  const blockScreenshots = usePreferences((s) => s.blockScreenshots);
  const setPrefs = usePreferences((s) => s.set);
  return (
    <Screen>
      <ScreenHeader title="Security" onBack={navigation.goBack} />
      <Card>
        <ListRow icon="key-round" title="Change password" onPress={() => navigation.navigate('ChangePassword')} />
        <ListRow icon="shield" title="Recovery code" detail="Generate a replacement recovery code (requires your password)" onPress={() => navigation.navigate('RecoveryCode')} />
      </Card>
      <SectionHeader title="Signing in & screen privacy" />
      <Card>
        <ListRow icon="lock" title="Stay signed in" detail={vault?.rememberMe ? 'On: your key is kept in Android secure storage on this phone. Sign out to turn it off.' : 'Off: your password is needed every time Paisa opens.'} />
        <ListRow
          icon="eye-off"
          title="Block screenshots"
          detail="Hides Paisa in Android Recents and blocks screenshots while open."
          right={<Toggle label="Block screenshots" value={blockScreenshots} onChange={(v) => void setScreenshotsBlocked(v)} />}
        />
      </Card>
      <SelectField
        label="Auto-lock"
        value={String(autoLock)}
        options={LOCK_OPTIONS}
        onChange={(v) => {
          setPrefs({ autoLockMinutes: Number(v) });
          void services.catalog.setSetting('auto_lock_minutes', Number(v));
        }}
      />
      <SectionHeader title="How your data is protected" />
      <Text style={[type.body, { color: colors.grey }]}>
        Your data is stored in an encrypted database that only your password, your recovery code or your saved sign-in can open. Each person on this phone has a separate encrypted database. Sign-in is local: there is no server, so nobody can reset your password without erasing the locked vault, and Paisa cannot protect data on a rooted or compromised phone.
      </Text>
      <Banner tone="warning" text="Keep your recovery code or an encrypted backup safe. Without your password or recovery code, encrypted data cannot be opened." />
    </Screen>
  );
}
