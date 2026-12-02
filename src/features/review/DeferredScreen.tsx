import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { StyleSheet, Text, View } from 'react-native';
import { Banner, Card, colors, Icon, Screen, ScreenHeader, space, type, type IconName } from '../../design-system';
import type { AppStackParams, DeferredFeature } from '../../app/navigation/routes';

type Copy = { title: string; icon: IconName; what: string; steps: string[]; now: string };

/**
 * One honest screen for features whose UI contract exists but whose behaviour ships in Phase 2
 * (brief Part 15.4): it states what will happen, and has no button that pretends to act.
 */
const COPY: Record<DeferredFeature, Copy> = {
  import: {
    title: 'Import a statement', icon: 'file-up',
    what: 'Pick the CSV statement your bank lets you download, map its columns once, then preview every row before anything is saved.',
    steps: ['Choose the account and the CSV file', 'Match columns: date, description, amount or debit/credit, reference', 'Preview: new rows, likely duplicates and errors', 'Confirm: only the rows you approve are saved'],
    now: 'Statement import is not available yet. Nothing has been read or imported.',
  },
  importMapping: { title: 'Map columns', icon: 'layers', what: 'Tell Paisa which column holds the date, amount and description.', steps: [], now: 'Not available yet.' },
  importPreview: { title: 'Import preview', icon: 'list-checks', what: 'Check every parsed row before it is saved.', steps: [], now: 'Not available yet.' },
  importReconcile: { title: 'Import reconciliation', icon: 'scale', what: 'Compare the statement closing balance with Paisa’s calculated balance.', steps: [], now: 'Not available yet.' },
  reconcile: {
    title: 'Reconcile balance', icon: 'scale',
    what: 'Enter the balance on your bank statement for a date. Paisa compares it with its calculated balance on that date and shows the difference.',
    steps: ['Enter statement date and balance', 'See the difference, if any', 'Find missing or duplicate transactions, or record an adjustment, or accept the difference with a note'],
    now: 'Reconciliation is not available yet. Your calculated balances are shown as “calculated”, never as verified.',
  },
  unmatched: {
    title: 'Unmatched items', icon: 'circle-help',
    what: 'Imported rows Paisa could not match to an existing transaction. You decide: create a transaction, link it to one, or ignore it.',
    steps: [], now: 'There is nothing to review here until statement import is available.',
  },
  duplicates: {
    title: 'Possible duplicates', icon: 'copy',
    what: 'When an imported row looks like a transaction you already have, it waits here. Paisa never merges them on its own.',
    steps: [], now: 'There is nothing to review here until statement import is available.',
  },
  backup: {
    title: 'Backup', icon: 'hard-drive-download',
    what: 'Save an encrypted backup file where you choose (phone storage, a USB drive, your own cloud folder). It opens only with your password or recovery code from the time of the backup.',
    steps: ['Choose where to save', 'Paisa writes an encrypted copy of your data', 'Copy the file somewhere other than this phone'],
    now: 'Backup is not available yet. Until then, your data exists only on this phone.',
  },
  restore: {
    title: 'Restore from backup', icon: 'hard-drive-upload',
    what: 'Open a Paisa backup file with its password or recovery code. Restoring never silently overwrites anyone’s data.',
    steps: [], now: 'Restore is not available yet.',
  },
  deleteData: {
    title: 'Delete my data', icon: 'trash-2',
    what: 'Permanently erase your encrypted database and saved sign-in from this phone, after confirming your password. Other people’s data on this phone is not touched.',
    steps: [], now: 'Deletion is not available yet. Nothing has been deleted.',
  },
};

export function DeferredScreen() {
  const navigation = useNavigation();
  const { params } = useRoute<RouteProp<AppStackParams, 'Deferred'>>();
  const c = COPY[params.feature];
  return (
    <Screen>
      <ScreenHeader title={c.title} onBack={navigation.canGoBack() ? navigation.goBack : undefined} />
      <View style={styles.icon}>
        <Icon name={c.icon} color={colors.lime} size={32} />
      </View>
      <Banner tone="info" icon="info" text={c.now} />
      <Text style={[type.body, { color: colors.grey }]}>{c.what}</Text>
      {c.steps.length ? (
        <Card>
          {c.steps.map((s, i) => (
            <Text key={s} style={[type.body, { marginVertical: 4 }]}>
              {i + 1}. {s}
            </Text>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  icon: { width: 64, height: 64, borderRadius: 32, borderWidth: 1.5, borderColor: colors.lime, alignItems: 'center', justifyContent: 'center', marginTop: space.lg },
});
