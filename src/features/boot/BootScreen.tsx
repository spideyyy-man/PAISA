import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, ErrorState, GeometricBackground, Icon, space, type } from '../../design-system';
import { retryBoot } from '../../app/sessionController';
import { useSession } from '../../app/state/session';

/** S00. A brand mark while the registry opens; a blocking, honest error if encryption is unavailable. */
export function BootScreen() {
  const status = useSession((s) => s.status);
  const message = useSession((s) => s.fatalMessage);
  return (
    <View style={styles.root}>
      <GeometricBackground />
      {status === 'fatal' ? (
        <ScrollView contentContainerStyle={styles.fatal}>
          <ErrorState message={`Your data has not been changed. ${message ?? 'Paisa could not start.'}`} onRetry={() => void retryBoot()} />
        </ScrollView>
      ) : (
        <View style={styles.center} accessibilityLabel="Opening Paisa">
          <View style={styles.mark}>
            <Icon name="wallet" color={colors.onLime} size={32} />
          </View>
          <Text style={type.page}>Paisa</Text>
          <Text style={type.caption}>Opening your secure storage…</Text>
          <ActivityIndicator color={colors.lime} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.xl },
  fatal: { flexGrow: 1, justifyContent: 'center', padding: space.xl },
  mark: { width: 72, height: 72, borderRadius: 20, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center', marginBottom: space.sm },
});
