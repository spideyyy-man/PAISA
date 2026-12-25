import { useCallback, useState } from 'react';
import { Text } from 'react-native';
import { maskPhone } from '../../domain/auth/credentials';
import { validationError, type AppError } from '../../domain/errors';
import { err, type Result } from '../../shared/result';
import { Banner, Button, Card, Checkbox, colors, ListRow, Screen, ScreenHeader, TextField, type } from '../../design-system';
import { pickFile, restoreAsNewUser, restoreMyData } from '../../app/sessionController';
import { useSession } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';
import { formatInstant } from '../shared/formatInstant';
import { BackupFirst } from './BackupFirst';

type NavLike = { canGoBack: () => boolean; goBack: () => void; navigate?: (screen: 'Backup') => void };

/** S91 / P-34. Restores an encrypted .paisabackup file either as a new local user (signed out) or replacing the signed-in user's vault. */
export function RestoreScreen({ navigation }: { navigation?: NavLike } = {}) {
  const auth = useSession((s) => s.auth);
  const vault = useSession((s) => s.vault);

  const [file, setFile] = useState<{ name: string; text: string; createdAt: number; appVersion: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [secret, setSecret] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [remember, setRemember] = useState(false);
  const [confirmedReplace, setConfirmedReplace] = useState(false);
  /** The file that replaced this user's data. */
  const [restored, setRestored] = useState<string | null>(null);

  const handlePick = async () => {
    setFileError(null);
    if (!auth) {
      setFileError('Secure storage is not ready yet.');
      return;
    }
    try {
      const picked = await pickFile('backup');
      if (!picked) return;
      const info = auth.inspectBackup(picked.text);
      if (!info.ok) {
        setFile(null);
        setFileError(info.error.message);
        return;
      }
      setFile({ name: picked.name, text: picked.text, createdAt: info.value.createdAt, appVersion: info.value.appVersion });
    } catch (e) {
      setFileError(e instanceof Error ? e.message : 'Could not read that backup file.');
    }
  };

  const action = useCallback(async (): Promise<Result<void, AppError>> => {
    if (!file) return err(validationError({ file: 'Choose a .paisabackup file first.' }, 'Choose a .paisabackup file first.'));
    if (!secret) return err(validationError({ secret: 'Enter the password or recovery code for this backup.' }));
    if (vault) {
      const errs: Record<string, string> = {};
      if (!currentPassword) errs.password = 'Enter your current password on this phone.';
      if (!confirmedReplace) errs.confirm = 'Confirm that you want to replace your current data.';
      if (Object.keys(errs).length) return err(validationError(errs, errs.confirm));
      return restoreMyData({ password: currentPassword, fileText: file.text, fileName: file.name, secret });
    }
    if (newPassword !== confirm) return err(validationError({ confirm: 'The passwords do not match.' }));
    return restoreAsNewUser({ fileText: file.text, fileName: file.name, secret, newPassword, rememberMe: remember });
  }, [confirm, confirmedReplace, currentPassword, file, newPassword, remember, secret, vault]);

  const { submit, busy, success, fieldErrors, formError, failures } = useSubmit(
    action,
    () => {
      if (vault && file) setRestored(file.name);
    },
    150,
  );

  if (restored)
    return (
      <Screen footer={<Button label="Done" onPress={() => navigation?.canGoBack() && navigation.goBack()} />}>
        <ScreenHeader title="Restore from backup" />
        <Banner tone="success" text={`Your data was restored from ${restored}.`} />
      </Screen>
    );

  return (
    <Screen
      footer={
        <Button
          label={vault ? 'Replace my data from backup' : 'Restore backup'}
          variant={vault ? 'danger' : 'primary'}
          icon="hard-drive-upload"
          onPress={submit}
          loading={busy}
          success={success}
          failures={failures}
          disabled={!file}
        />
      }
    >
      <ScreenHeader title="Restore from backup" onBack={navigation?.canGoBack() ? () => (busy ? undefined : navigation.goBack()) : undefined} />
      <Text style={[type.body, { color: colors.grey }]}>
        {vault
          ? 'Open a .paisabackup file belonging to your phone number and replace your current data on this phone. Other local users on this phone are never touched.'
          : 'Open an encrypted .paisabackup file to recreate your local space on this phone with a fresh password and recovery code.'}
      </Text>

      <Button label={file ? 'Choose a different backup file' : 'Choose backup file'} variant={file ? 'secondary' : 'primary'} icon="hard-drive-upload" onPress={() => void handlePick()} disabled={busy} />
      {fileError ? <Banner tone="danger" text={fileError} /> : null}

      {file ? (
        <Card>
          <ListRow
            icon="file-text"
            title={file.name}
            detail={`Created ${formatInstant(file.createdAt, true)} · App v${file.appVersion}`}
          />
        </Card>
      ) : null}

      {file ? (
        <>
          <TextField
            label="Backup password or recovery code"
            secure
            value={secret}
            onChangeText={setSecret}
            error={fieldErrors.secret}
            helper="Use the password or recovery code that was set when this backup was saved."
          />

          {vault ? (
            <>
              <Banner
                tone="warning"
                text={`Restoring replaces all current accounts and transactions for ${vault.displayName} (${maskPhone(vault.phone)}) on this phone with the contents of this backup.`}
              />
              <BackupFirst onBackup={() => navigation?.navigate?.('Backup')} />
              <TextField label="Current password on this phone" secure value={currentPassword} autoComplete="current-password" onChangeText={setCurrentPassword} error={fieldErrors.password} />
              <Checkbox checked={confirmedReplace} onChange={setConfirmedReplace} label="I understand this replaces my current data on this phone" />
              {fieldErrors.confirm ? <Text style={[type.caption, { color: colors.danger }]}>{fieldErrors.confirm}</Text> : null}
            </>
          ) : (
            <>
              <TextField
                label="New password for this phone"
                secure
                value={newPassword}
                onChangeText={setNewPassword}
                autoComplete="new-password"
                error={fieldErrors.newPassword}
                helper="At least 8 characters, not only digits."
              />
              <TextField label="Confirm new password" secure value={confirm} onChangeText={setConfirm} autoComplete="new-password" error={fieldErrors.confirm} />
              <Checkbox checked={remember} onChange={setRemember} label="Keep me signed in on this phone" />
            </>
          )}
        </>
      ) : null}

      {formError ? <Banner tone="danger" text={formError} /> : null}
    </Screen>
  );
}
