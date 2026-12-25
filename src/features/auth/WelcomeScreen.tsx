import { StyleSheet, Text, View } from 'react-native';
import { Button, colors, Gap, Icon, Screen, space, type } from '../../design-system';
import type { AuthScreen } from '../../app/navigation/routes';

/** S01 / P-01. Structural only: auth visuals may be redesigned later within the brand (brief Part 14). */
export function WelcomeScreen({ navigation }: AuthScreen<'Welcome'>) {
  return (
    <Screen
      background
      footer={
        <>
          <Button label="Create a local account" arrow="forward" onPress={() => navigation.navigate('SignUp')} />
          <Button label="Sign in" variant="secondary" onPress={() => navigation.navigate('SignIn')} />
          <Button label="Restore from a backup" variant="ghost" onPress={() => navigation.navigate('Restore')} />
        </>
      }
    >
      <Gap h={space.x4} />
      <View style={styles.mark}>
        <Icon name="wallet" color={colors.onLime} size={32} />
      </View>
      <Text style={[type.page, styles.title]} accessibilityRole="header">Every rupee,{'\n'}accounted for.</Text>
      <Text style={[type.body, { color: colors.grey }]}>
        Paisa tracks your accounts, cards and cash on this phone. There is no cloud and no online account: your data stays here, encrypted, and only you can unlock it.
      </Text>
      <View style={styles.points}>
        {[
          ['message-square', 'Can record payments from bank SMS and alerts, only if you turn it on'],
          ['lock', 'Encrypted on this device'],
          ['users', 'Separate, private space for each person who uses this phone'],
          ['wifi-off', 'Works fully offline'],
        ].map(([icon, text]) => (
          <View key={text} style={styles.point}>
            <Icon name={icon!} color={colors.lime} size={20} />
            <Text style={[type.body, { flex: 1 }]}>{text}</Text>
          </View>
        ))}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  mark: { width: 64, height: 64, borderRadius: 18, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 32, lineHeight: 40, marginTop: space.lg },
  points: { gap: space.md, marginTop: space.md },
  point: { flexDirection: 'row', alignItems: 'center', gap: space.md },
});
