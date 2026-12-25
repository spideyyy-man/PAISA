import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Banner, Button, colors, Icon, Screen, space, type } from '../../design-system';
import { unlockRemembered } from '../../app/sessionController';
import { useSession } from '../../app/state/session';

/** S06. Shown after auto-lock when Remember Me is on. Fingerprint unlock is a later enhancement. */
export function LockScreen() {
  const auth = useSession((s) => s.auth);
  const userId = useSession((s) => s.preferredUserId);
  const set = useSession((s) => s.set);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void auth
      ?.listUsers()
      .then((list) => setName(list.find((u) => u.id === userId)?.displayName ?? null))
      .catch(() => undefined); // the button then just says "Continue"
  }, [auth, userId]);

  const unlock = async () => {
    setBusy(true);
    try {
      if (!userId || !(await unlockRemembered(userId))) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen
      background
      footer={
        <>
          {failed ? null : <Button label={name ? `Continue as ${name}` : 'Continue'} arrow="forward" onPress={unlock} loading={busy} />}
          <Button label="Use password or switch user" variant={failed ? 'primary' : 'secondary'} disabled={busy} onPress={() => set({ status: 'signedOut' })} />
        </>
      }
    >
      <View style={styles.center}>
        <View style={styles.ring}>
          <Icon name="lock" color={colors.lime} size={32} />
        </View>
        <Text style={type.page} accessibilityRole="header">Paisa is locked</Text>
        <Text style={[type.body, { color: colors.grey, textAlign: 'center' }]}>Your data stays encrypted until you continue.</Text>
      </View>
      {failed ? <Banner tone="warning" text="Your saved sign-in could not open Paisa. Please sign in with your password." /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', gap: space.md, marginTop: space.x4 * 2 },
  ring: { width: 80, height: 80, borderRadius: 40, borderWidth: 1.5, borderColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
});
