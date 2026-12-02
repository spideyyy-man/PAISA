import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Banner, Button, colors, Icon, Screen, space, type } from '../../design-system';
import { signOut, unlockRemembered } from '../../app/sessionController';
import { useSession } from '../../app/state/session';

/** S06. Shown after auto-lock when Remember Me is on. Fingerprint unlock is a later enhancement. */
export function LockScreen() {
  const userId = useSession((s) => s.preferredUserId);
  const set = useSession((s) => s.set);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const unlock = async () => {
    if (!userId) return;
    setBusy(true);
    const ok = await unlockRemembered(userId);
    setBusy(false);
    if (!ok) setFailed(true);
  };

  return (
    <Screen
      background
      footer={
        <>
          <Button label="Continue" arrow="forward" onPress={unlock} loading={busy} />
          <Button label="Use password or switch user" variant="secondary" onPress={() => set({ status: 'signedOut' })} />
        </>
      }
    >
      <View style={styles.center}>
        <View style={styles.ring}>
          <Icon name="lock" color={colors.lime} size={32} />
        </View>
        <Text style={type.page}>Paisa is locked</Text>
        <Text style={[type.body, { color: colors.grey, textAlign: 'center' }]}>Locked after being in the background. Your data stays encrypted until you continue.</Text>
      </View>
      {failed ? (
        <>
          <Banner tone="warning" text="Your saved sign-in has expired. Please sign in with your password." />
          <Button label="Sign in" variant="secondary" onPress={() => void signOut()} />
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', gap: space.md, marginTop: space.x4 * 2 },
  ring: { width: 80, height: 80, borderRadius: 40, borderWidth: 1.5, borderColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
});
