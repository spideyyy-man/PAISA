import { useEffect, useState } from 'react';
import { BackHandler, StyleSheet, Text, View } from 'react-native';
import { Button, colors, Dialog, Icon, Screen, space, type, type IconName } from '../../design-system';
import type { OnboardingScreen } from '../../app/navigation/routes';
import { signOut } from '../../app/sessionController';
import { useSession } from '../../app/state/session';

const STEPS: [IconName, string, string][] = [
  ['wallet', 'Add your accounts', 'Bank accounts, wallets, cash and credit cards, each with its balance today.'],
  ['layers', 'Review your setup', 'Optionally map payment apps to accounts and choose how data comes in. Automatic capture stays off unless you turn it on.'],
];

/** S10 / P-06. Android Back asks before signing out, since nothing is behind this screen (NAVIGATION_SPEC §4). */
export function IntroScreen({ navigation }: OnboardingScreen<'Intro'>) {
  const name = useSession((s) => s.vault?.displayName);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!navigation.isFocused()) return false;
      setLeaving(true);
      return true;
    });
    return () => sub.remove();
  }, [navigation]);

  return (
    <Screen
      background
      footer={
        <>
          <Button label="Let's set up" arrow="forward" onPress={() => navigation.navigate('Accounts')} />
          <Button label="Sign out" variant="ghost" onPress={() => setLeaving(true)} />
        </>
      }
    >
      <Text style={[type.page, { marginTop: space.x4 }]} accessibilityRole="header">Welcome, {name}</Text>
      <Text style={[type.body, { color: colors.grey }]}>Two short steps. You can change any of this later in Settings.</Text>
      {STEPS.map(([icon, title, body], i) => (
        <View key={title} style={styles.step}>
          <View style={styles.num}>
            <Icon name={icon} color={colors.lime} size={20} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={type.cardTitle}>
              {i + 1}. {title}
            </Text>
            <Text style={type.caption}>{body}</Text>
          </View>
        </View>
      ))}
      <Dialog
        visible={leaving}
        title="Sign out?"
        body="Your space stays on this phone. You will need your password to come back and finish."
        confirmLabel="Sign out"
        onConfirm={() => void signOut()}
        onCancel={() => setLeaving(false)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  step: { flexDirection: 'row', gap: space.lg, padding: space.lg, backgroundColor: colors.card, borderRadius: 16 },
  num: { width: 40, height: 40, borderRadius: 12, borderWidth: 1, borderColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
});
