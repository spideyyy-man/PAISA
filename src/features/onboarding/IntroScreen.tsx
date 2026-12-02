import { StyleSheet, Text, View } from 'react-native';
import { Button, colors, Icon, Screen, space, type, type IconName } from '../../design-system';
import type { OnboardingScreen } from '../../app/navigation/routes';
import { useSession } from '../../app/state/session';

const STEPS: [IconName, string, string][] = [
  ['wallet', 'Add your accounts', 'Bank accounts, wallets, cash and credit cards, each with its opening balance.'],
  ['smartphone', 'Map payment apps', 'Tell Paisa which account GPay, PhonePe or your card pays from.'],
  ['layers', 'Choose how data comes in', 'Manual entry and bank statement import. Paisa never reads your SMS without a clear, lawful path.'],
];

/** S10 / P-06. */
export function IntroScreen({ navigation }: OnboardingScreen<'Intro'>) {
  const name = useSession((s) => s.vault?.displayName);
  return (
    <Screen background footer={<Button label="Let's set up" arrow="forward" onPress={() => navigation.navigate('Accounts')} />}>
      <Text style={[type.page, { marginTop: space.x4 }]}>Welcome, {name}</Text>
      <Text style={[type.body, { color: colors.grey }]}>Three short steps. You can change any of this later in Settings.</Text>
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
    </Screen>
  );
}

const styles = StyleSheet.create({
  step: { flexDirection: 'row', gap: space.lg, padding: space.lg, backgroundColor: colors.card, borderRadius: 16 },
  num: { width: 40, height: 40, borderRadius: 12, borderWidth: 1, borderColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
});
