import { useCallback, useEffect, useState } from 'react';
import { BackHandler, StyleSheet, Text, View } from 'react-native';
import { normalizeRecoveryCode } from '../../domain/auth/credentials';
import type { AppError } from '../../domain/errors';
import { err, type Result } from '../../shared/result';
import { Banner, Button, colors, radius, Screen, ScreenHeader, space, TextField, type } from '../../design-system';
import { confirmRecoveryCode, postponeRecoveryCode, protectScreen, saveFile } from '../../app/sessionController';
import { useSession } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';

type NavLike = { canGoBack: () => boolean; goBack: () => void; replace?: (route: string) => void };

/** S03b + W6 regeneration. Shows a newly generated recovery code once, until it is saved as a file or its 3rd group is typed back; when signed in without a pending code, allows generating a replacement. */
export function RecoveryCodeScreen({ navigation }: { navigation?: NavLike }) {
  const code = useSession((s) => s.pendingRecoveryCode);
  const auth = useSession((s) => s.auth);
  const vault = useSession((s) => s.vault);
  const missing = useSession((s) => s.recoveryCodeMissing);
  const set = useSession((s) => s.set);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [replaced, setReplaced] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  /** Android Back was pressed before the code was saved. */
  const [backBlocked, setBackBlocked] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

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
      setSaved(false);
      setBackBlocked(false);
      setReplaced(true);
      set({ pendingRecoveryCode: newCode });
    },
    150,
    true,
  );

  const expected = (code ?? '').split('-')[2];

  const leave = () => {
    if (navigation?.canGoBack()) navigation.goBack();
    else navigation?.replace?.(useSession.getState().status === 'signedIn' ? 'MainTabs' : 'Intro');
  };
  const finish = () => {
    confirmRecoveryCode();
    leave();
  };

  useEffect(() => {
    if (!code) return;
    protectScreen(true);
    return () => protectScreen(false);
  }, [code]);

  // Leaving now would lose the code for good, so Android Back only works once a file holds it.
  useEffect(() => {
    if (!code) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (saved) finish();
      else setBackBlocked(true);
      return true;
    });
    return () => sub.remove();
    // `finish` only uses the stable navigation object
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, saved]);

  if (!code) {
    return (
      <Screen
        footer={
          <>
            <Button label="Generate new code" icon="refresh-cw" onPress={regen.submit} loading={regen.busy} success={regen.success} failures={regen.failures} />
            {missing && !navigation?.canGoBack() ? (
              <Button
                label="Do this later"
                variant="ghost"
                disabled={regen.busy}
                onPress={() => {
                  postponeRecoveryCode();
                  leave();
                }}
              />
            ) : null}
          </>
        }
      >
        <ScreenHeader title="Recovery code" onBack={navigation?.canGoBack() ? () => (regen.busy ? undefined : navigation.goBack()) : undefined} />
        <Text style={[type.body, { color: colors.grey }]}>
          {missing
            ? 'You did not finish saving your recovery code. Enter your password to get a new one.'
            : 'Your recovery code was shown once when you created your account, and Paisa keeps no readable copy. Enter your current password to generate a replacement recovery code.'}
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
    if (!saved && normalizeRecoveryCode(typed) !== expected) {
      setError('That does not match. Check the third group of your code.');
      return;
    }
    finish();
  };

  const saveAsFile = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      if (await saveFile('paisa-recovery-code.txt', `Paisa recovery code\n${code}\nKeep this away from your phone.\n`, 'text/plain')) {
        setSaved(true);
        setError(null);
      }
    } catch {
      setSaveError('The file could not be saved. Choose another folder, or write the code down.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen
      footer={
        <>
          {backBlocked && !saved ? (
            <Banner tone="danger" text={replaced ? 'Save this code first. Your old code no longer works.' : 'Save this code first. You will need it if you forget your password.'} />
          ) : null}
          <Button label="I have saved it" arrow="forward" onPress={confirm} disabled={!saved && typed.trim().length < 5} />
        </>
      }
    >
      <ScreenHeader title="Save your recovery code" />
      <Text style={[type.body, { color: colors.grey }]}>
        If you forget your password, this code is the only way back into your data. Paisa has no server and cannot reset it for you. Write it down or save it as a file, and keep it somewhere safe, away from this phone.
      </Text>
      <View style={styles.codeBox} accessible accessibilityLabel={`Recovery code. ${code.split('-').map((g, i) => `Group ${i + 1}: ${g.split('').join(' ')}`).join('. ')}`}>
        {code.split('-').map((g, i) => (
          <Text key={i} style={styles.group} selectable>
            {g}
          </Text>
        ))}
      </View>
      <Button label="Save as a file" variant="secondary" icon="file-text" onPress={() => void saveAsFile()} loading={saving} />
      {saveError ? <Banner tone="danger" text={saveError} /> : null}
      {saved ? <Banner tone="success" text="Saved. Move this file off this phone: anyone who has it can open your data." /> : null}
      <Banner tone="warning" text="If you lose both your password and this code, your data cannot be recovered by anyone." />
      {saved ? null : (
        <TextField label="Type the 3rd group to confirm" value={typed} onChangeText={(t) => { setTyped(t); setError(null); }} autoCapitalize="characters" autoCorrect={false} autoComplete="off" importantForAutofill="no" maxLength={5} error={error} />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  codeBox: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md, padding: space.xl, borderRadius: radius.card, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.lime, justifyContent: 'center' },
  group: { ...type.section, fontVariant: ['tabular-nums'], letterSpacing: 2, color: colors.lime },
});
