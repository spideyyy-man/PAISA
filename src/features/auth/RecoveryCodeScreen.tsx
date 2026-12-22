import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { AppError } from '../../domain/errors';
import { err, type Result } from '../../shared/result';
import { Banner, Button, colors, radius, Screen, ScreenHeader, space, TextField, type } from '../../design-system';
import { useSession } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';

type NavLike = { canGoBack: () => boolean; goBack: () => void; replace?: (route: string) => void };

/** S03b + W6 regeneration. Shows a newly generated recovery code once and verifies the 3rd group; when signed in without a pending code, allows generating a replacement. */
export function RecoveryCodeScreen({ navigation }: { navigation?: NavLike }) {
  const code = useSession((s) => s.pendingRecoveryCode);
  const auth = useSession((s) => s.auth);
  const vault = useSession((s) => s.vault);
  const set = useSession((s) => s.set);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');

  const regenerateAction = useCallback(async (): Promise<Result<string, AppError>> => {
    if (!auth || !vault) return err({ code: 'storage', message: 'Not signed in.' });
    return auth.regenerateRecoveryCode({ userId: vault.userId, password });
  }, [auth, vault, password]);

  const regen = useSubmit(
    regenerateAction,
    (newCode) => {
      setPassword('');
      setTyped('');
      setError(null);
      set({ pendingRecoveryCode: newCode });
    },
    150,
  );

  const raw = (code ?? '').replace(/-/g, '');
  const challenge = useMemo(() => ({ start: 10, length: 5 }), []);
  const expected = raw.slice(challenge.start, challenge.start + challenge.length);

  if (!code) {
    return (
      <Screen footer={<Button label="Generate new code" icon="refresh-cw" onPress={regen.submit} loading={regen.busy} success={regen.success} />}>
        <ScreenHeader title="Recovery code" onBack={navigation?.canGoBack() ? navigation.goBack : undefined} />
        <Text style={[type.body, { color: colors.grey }]}>
          Your recovery code was shown once when you created your account, and Paisa keeps no readable copy. Enter your current password to generate a replacement recovery code.
        </Text>
        <Banner
          tone="warning"
          text="Generating a new code immediately replaces your previous code on this phone. Encrypted backups created earlier still open with the password or code from when they were exported."
        />
        <TextField label="Current password" secure value={password} onChangeText={setPassword} autoComplete="current-password" error={regen.fieldErrors.password} />
        {regen.formError ? <Banner tone="danger" text={regen.formError} /> : null}
      </Screen>
    );
  }

  const confirm = () => {
    if (typed.trim().toUpperCase() !== expected) {
      setError('That does not match. Check the third group of your code.');
      return;
    }
    set({ pendingRecoveryCode: null });
    if (navigation?.canGoBack()) navigation.goBack();
    else navigation?.replace?.(useSession.getState().status === 'signedIn' ? 'MainTabs' : 'Intro');
  };

  return (
    <Screen footer={<Button label="I have saved it" arrow="forward" onPress={confirm} disabled={typed.length < 5} />}>
      <ScreenHeader title="Save your recovery code" />
      <Text style={[type.body, { color: colors.grey }]}>
        If you forget your password, this code is the only way back into your data. Paisa has no server and cannot reset it for you. Write it down and keep it somewhere safe, away from this phone.
      </Text>
      <View style={styles.codeBox} accessible accessibilityLabel={`Recovery code: ${code.split('').join(' ')}`}>
        {code.split('-').map((g, i) => (
          <Text key={i} style={styles.group}>
            {g}
          </Text>
        ))}
      </View>
      <Banner tone="warning" text="If you lose both your password and this code, your data cannot be recovered by anyone." />
      <TextField label="Type the 3rd group to confirm" value={typed} onChangeText={(t) => { setTyped(t); setError(null); }} autoCapitalize="characters" autoCorrect={false} maxLength={5} error={error} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  codeBox: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md, padding: space.xl, borderRadius: radius.card, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.lime, justifyContent: 'center' },
  group: { ...type.section, fontVariant: ['tabular-nums'], letterSpacing: 2, color: colors.lime },
});
