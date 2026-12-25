import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { maskPhone } from '../../domain/auth/credentials';
import { validationError, type AppError } from '../../domain/errors';
import { err, ok, type Result } from '../../shared/result';
import { Banner, BottomSheet, Button, Checkbox, colors, Icon, pressedStyle, Screen, ScreenHeader, space, TextField, type } from '../../design-system';
import type { AuthScreen } from '../../app/navigation/routes';
import { enterVault } from '../../app/sessionController';
import { useSession } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';

type LocalUserItem = { id: string; displayName: string; phone: string };

/** S02 + S05 (account switching). Same error for unknown phone and wrong password (SECURITY_MODEL §4). */
export function SignInScreen({ navigation }: AuthScreen<'SignIn'>) {
  const auth = useSession((s) => s.auth);
  const preferred = useSession((s) => s.preferredUserId);
  /** null until read, so a returning user never sees the empty number field first. */
  const [users, setUsers] = useState<LocalUserItem[] | null>(null);
  const [chosen, setChosen] = useState<LocalUserItem | null>(null);
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [switcher, setSwitcher] = useState(false);

  useEffect(() => {
    void auth?.listUsers().then((list) => {
      setUsers(list);
      const pre = list.find((u) => u.id === preferred) ?? (list.length === 1 ? list[0] : undefined);
      if (pre) setChosen(pre);
      else if (list.length > 1) setSwitcher(true);
    }).catch(() => setUsers([])); // then the number is typed
  }, [auth, preferred]);

  const action = useCallback(async (): Promise<Result<void, AppError>> => {
    if (!auth) return err({ code: 'storage', message: 'Secure storage is not ready.' });
    if (!password) return err({ code: 'validation', message: 'Enter your password.', fieldErrors: { password: 'Enter your password.' } });
    const r = await auth.signIn({ phone: chosen?.phone ?? phone, password, rememberMe: remember });
    // The chosen person is already listed on this screen, so naming the password as the wrong part reveals nothing.
    if (!r.ok) return chosen && r.error.code === 'auth_failed' ? err(validationError({ password: 'That password is incorrect.' })) : r;
    try {
      await enterVault(r.value);
    } catch {
      return err({ code: 'storage', message: 'Paisa could not open your data. Try again.' });
    }
    return ok(undefined);
  }, [auth, chosen, phone, password, remember]);

  const { submit, busy, success, fieldErrors, formError, failures } = useSubmit(action);
  // Both fields sit right here, so their own error is enough.
  const banner = Object.keys(fieldErrors).length ? null : formError;
  const goBack = navigation.canGoBack() ? navigation.goBack : () => navigation.replace('Welcome');

  return (
    <Screen background footer={<Button label="Sign in" arrow="forward" onPress={submit} loading={busy} success={success} failures={failures} />}>
      <ScreenHeader title="Sign in" onBack={() => (busy ? undefined : goBack())} />
      {(users?.length ?? 0) > 1 || chosen ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Signing in as ${chosen?.displayName ?? 'someone else'}. Switch user`} onPress={() => setSwitcher(true)} style={({ pressed }) => [styles.who, pressed && pressedStyle]}>
          <View style={styles.avatar}>
            <Text style={[type.cardTitle, { color: colors.onLime }]}>{(chosen?.displayName ?? '?').slice(0, 1).toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={type.bodyMedium}>{chosen?.displayName ?? 'Another person'}</Text>
            <Text style={type.caption}>{chosen ? maskPhone(chosen.phone as never) : 'Enter a phone number below'}</Text>
          </View>
          <Text style={[type.bodyMedium, { color: colors.lime }]}>Switch</Text>
        </Pressable>
      ) : null}
      {users && !chosen ? (
        <TextField label="Phone number" prefix="+91" value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="username" error={fieldErrors.phone} placeholder="98765 43210" />
      ) : null}
      <TextField label="Password" secure value={password} onChangeText={setPassword} autoComplete="current-password" error={fieldErrors.password} onSubmitEditing={submit} returnKeyType="go" />
      {banner ? <Banner tone="danger" text={banner} /> : null}
      <Checkbox checked={remember} onChange={setRemember} label="Keep me signed in on this phone" />
      <Text style={type.caption}>
        Staying signed in keeps your key in Android’s secure storage. Anyone who can unlock this phone could then open your Paisa data. Turn it off on shared phones.
      </Text>
      <Button label="Forgot password?" variant="ghost" onPress={() => navigation.navigate('PasswordRecovery', chosen ? { userId: chosen.id } : undefined)} />

      <BottomSheet visible={switcher} onClose={() => setSwitcher(false)} title="Who is signing in?">
        {users?.map((u) => (
          <Pressable key={u.id} accessibilityRole="button" accessibilityLabel={`${u.displayName}, ${maskPhone(u.phone as never)}`} onPress={() => { setChosen(u); setSwitcher(false); }} style={({ pressed }) => [styles.userRow, pressed && pressedStyle]}>
            <View style={styles.avatar}>
              <Text style={[type.cardTitle, { color: colors.onLime }]}>{u.displayName.slice(0, 1).toUpperCase()}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={type.bodyMedium}>{u.displayName}</Text>
              <Text style={type.caption}>{maskPhone(u.phone as never)}</Text>
            </View>
            {chosen?.id === u.id ? <Icon name="check" color={colors.lime} /> : null}
          </Pressable>
        ))}
        <Pressable accessibilityRole="button" onPress={() => { setChosen(null); setSwitcher(false); }} style={({ pressed }) => [styles.userRow, pressed && pressedStyle]}>
          <Icon name="user" color={colors.grey} />
          <Text style={type.bodyMedium}>Use another phone number</Text>
        </Pressable>
        <Button label="Create a new local account" variant="secondary" onPress={() => { setSwitcher(false); navigation.navigate('SignUp'); }} />
        <Text style={type.caption}>Each person’s data is encrypted separately. Nobody can see another person’s accounts or balances.</Text>
      </BottomSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  who: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, backgroundColor: colors.card, borderRadius: 16 },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
  userRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 60 },
});
