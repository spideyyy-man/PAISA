import { Text } from 'react-native';
import { Button, colors, type } from '../../design-system';
import { useSession } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';
import { formatInstant } from '../shared/formatInstant';

/** Shown before the vault is replaced or erased: says when the last backup was made and leads to making one. */
export function BackupFirst({ onBackup }: { onBackup: () => void }) {
  // Erasing the vault clears the services while this screen may still be mounted.
  const services = useSession((s) => s.services);
  const { state } = useQuery(async () => (await services?.catalog.backups())?.find((b) => b.kind === 'export' && b.status === 'completed') ?? null, ['settings']);
  return (
    <>
      {state.status === 'ready' ? (
        <Text style={[type.body, { color: state.data ? colors.grey : colors.warning }]}>
          {state.data ? `Last backup: ${formatInstant(state.data.createdAt)}` : 'You have never made a backup.'}
        </Text>
      ) : null}
      <Button label="Save a backup first" variant="secondary" icon="hard-drive-download" onPress={onBackup} />
    </>
  );
}
