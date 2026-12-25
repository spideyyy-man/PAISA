import { useCallback, useState } from 'react';
import { Text } from 'react-native';
import { maskPhone } from '../../domain/auth/credentials';
import { validationError, type AppError } from '../../domain/errors';
import { err, type Result } from '../../shared/result';
import { Banner, Button, Card, colors, ListRow, Screen, ScreenHeader, TextField, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { deleteMyData } from '../../app/sessionController';
import { useSession } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';
import { BackupFirst } from './BackupFirst';

/** S7A / P-35. Permanently erases this local user's encrypted vault and saved sign-in without touching other users. */
export function DeleteDataScreen({ navigation }: AppScreen<'DeleteData'>) {
  const vault = useSession((s) => s.vault);
  const [password, setPassword] = useState('');
  const [phrase, setPhrase] = useState('');

  const action = useCallback(async (): Promise<Result<void, AppError>> => {
    const errors: Record<string, string> = {};
    if (!password) errors.password = 'Enter your current password.';
    if (phrase.trim().toUpperCase() !== 'DELETE') errors.phrase = 'Type DELETE to confirm permanent removal.';
    if (Object.keys(errors).length) return err(validationError(errors));
    return deleteMyData(password);
  }, [password, phrase]);

  const { submit, busy, success, fieldErrors, formError, failures } = useSubmit(action, undefined, 150);

  return (
    <Screen footer={<Button label="Delete my data permanently" variant="danger" icon="trash-2" onPress={submit} loading={busy} success={success} failures={failures} />}>
      <ScreenHeader title="Delete my data" onBack={navigation.goBack} />
      <Banner
        tone="danger"
        text="This permanently erases your encrypted database, accounts, transactions and saved sign-in from this phone. It cannot be undone unless you have saved a .paisabackup file elsewhere."
      />
      <BackupFirst onBackup={() => navigation.navigate('Backup')} />
      <Card>
        <ListRow icon="user" title={vault?.displayName ?? 'Current user'} detail={vault ? `${maskPhone(vault.phone)} · only this space will be erased` : undefined} />
      </Card>
      <Text style={[type.body, { color: colors.grey }]}>
        Other people who have local accounts on this phone keep their own encrypted databases untouched.
      </Text>
      <TextField label="Current password" secure value={password} onChangeText={setPassword} autoComplete="current-password" error={fieldErrors.password} />
      <TextField label="Type DELETE to confirm" value={phrase} onChangeText={setPhrase} autoCapitalize="characters" autoCorrect={false} placeholder="DELETE" error={fieldErrors.phrase} />
      {formError ? <Banner tone="danger" text={formError} /> : null}
    </Screen>
  );
}
