import { useState } from 'react';
import { Text } from 'react-native';
import { maskPhone } from '../../domain/auth/credentials';
import { Card, colors, Dialog, ListRow, Screen, ScreenHeader, SectionHeader, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { lock, signOut, switchUser } from '../../app/sessionController';
import { useSession } from '../../app/state/session';

/** S70 / P-20. Explains local-only auth, isolation and backup limits; no cloud controls. */
export function SettingsScreen({ navigation }: AppScreen<'Settings'>) {
  const vault = useSession((s) => s.vault);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  return (
    <Screen>
      <ScreenHeader title="Settings" onBack={navigation.goBack} />
      <Card>
        <ListRow icon="user" title={vault?.displayName ?? ''} detail={vault ? `${maskPhone(vault.phone)} · local account on this phone` : undefined} onPress={() => navigation.navigate('Profile')} />
      </Card>

      <SectionHeader title="Security" />
      <Card>
        <ListRow icon="shield" title="Password, recovery and sign-in" detail="Change password, recovery code, stay signed in, auto-lock" onPress={() => navigation.navigate('Security')} />
        <ListRow icon="lock" title="Lock now" onPress={() => void lock()} />
      </Card>

      <SectionHeader title="Money" />
      <Card>
        <ListRow icon="tag" title="Categories" onPress={() => navigation.navigate('Categories')} />
        <ListRow icon="smartphone" title="Payment sources" detail="Which account each UPI app or card pays from" onPress={() => navigation.navigate('PaymentSources')} />
      </Card>

      <SectionHeader title="Data" />
      <Card>
        <ListRow icon="layers" title="Transaction collection" onPress={() => navigation.navigate('Collection')} />
        <ListRow icon="activity" title="Collection health" onPress={() => navigation.navigate('CollectionHealth')} />
        <ListRow icon="list-checks" title="Needs attention" onPress={() => navigation.navigate('MainTabs', { screen: 'Transactions', params: { nonce: Date.now(), filters: { types: ['unclassified_incoming', 'unclassified_outgoing'], label: 'Needs your attention' } } })} />
        <ListRow icon="file-up" title="Import a statement" onPress={() => navigation.navigate('ImportStatement')} />
        <ListRow icon="history" title="Import history" onPress={() => navigation.navigate('ImportHistory')} />
        <ListRow icon="hard-drive-download" title="Backup" onPress={() => navigation.navigate('Backup')} />
        <ListRow icon="hard-drive-upload" title="Restore" onPress={() => navigation.navigate('Restore')} />
      </Card>
      <Text style={[type.caption, { color: colors.grey }]}>
        Paisa has no cloud. Your data exists only on this phone and in backup files you create yourself. Uninstalling the app or losing the phone without a backup loses the data.
      </Text>

      <SectionHeader title="App" />
      <Card>
        <ListRow icon="settings" title="Preferences" detail="Privacy, motion, auto-lock" onPress={() => navigation.navigate('Preferences')} />
        <ListRow icon="info" title="About Paisa" onPress={() => navigation.navigate('About')} />
      </Card>

      <SectionHeader title="Account" />
      <Card>
        <ListRow icon="users" title="Switch user" detail="Each person's data is encrypted separately" onPress={() => void switchUser()} />
        <ListRow icon="log-out" title="Sign out" onPress={() => setConfirmSignOut(true)} />
        <ListRow icon="trash-2" tone="danger" title="Delete my data" onPress={() => navigation.navigate('DeleteData')} />
      </Card>

      <Dialog
        visible={confirmSignOut}
        title="Sign out?"
        body="You will need your password to open your data again. Other people's data on this phone is not affected."
        confirmLabel="Sign out"
        onCancel={() => setConfirmSignOut(false)}
        onConfirm={() => { setConfirmSignOut(false); void signOut(); }}
      />
    </Screen>
  );
}
