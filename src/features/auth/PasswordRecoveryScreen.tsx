import { useCallback, useState } from 'react';
import { Text } from 'react-native';
import type { AppError } from '../../domain/errors';
import { err, type Result } from '../../shared/result';
import { Banner, Button, Checkbox, colors, Screen, ScreenHeader, Segmented, TextField, type } from '../../design-system';
import type { AuthScreen } from '../../app/navigation/routes';
import { enterVault } from '../../app/sessionController';
import { useSession } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';
import type { VaultHandle } from '../../security/authService';

/** S04 / P-04. Offline recovery: recovery code unlock, or explicit confirmed fresh-vault reset when both secrets are lost. */
export function PasswordRecoveryScreen({ navigation }: AuthScreen<'PasswordRecovery'>) {
  const auth = useSession((s) => s.auth);
  const [mode, setMode] = useState<'code' | 'erase'>('code');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [remember, setRemember] = useState(false);

  const recoverAction = useCallback(async (): Promise<Result<VaultHandle, AppError>> => {
    if (!auth) return err({ code: 'storage', message: 'Secure storage is not ready.' });
    return auth.recoverWithCode({ phone, recoveryCode: code, newPassword: password, rememberMe: remember });
  }, [auth, phone, code, password, remember]);

  const eraseAction = useCallback(async (): Promise<Result<{ vault: VaultHandle; recoveryCode: string }, AppError>> => {
    if (!auth) return err({ code: 'storage', message: 'Secure storage is not ready.' });
    return auth.resetForgottenUser({ phone, newPassword: password, confirmPhrase, rememberMe: remember });
  }, [auth, phone, password, confirmPhrase, remember]);

  const recover = useSubmit(recoverAction, (vault) => void enterVault(vault), 200);
  const erase = useSubmit(eraseAction, (r) => void enterVault(r.vault, r.recoveryCode), 200);

  return (
    <Screen
      footer={
        mode === 'code' ? (
          <Button label="Reset password" arrow="forward" onPress={recover.submit} loading={recover.busy} success={recover.success} />
        ) : (
          <Button label="Erase & start fresh" variant="danger" icon="trash-2" onPress={erase.submit} loading={erase.busy} success={erase.success} />
        )
      }
    >
      <ScreenHeader title="Forgot password" onBack={navigation.goBack} />
      <Segmented
        label="Recovery method"
        value={mode}
        onChange={(m) => {
          setMode(m);
          setConfirmPhrase('');
        }}
        options={[
          { value: 'code', label: 'Have recovery code' },
          { value: 'erase', label: 'Lost recovery code' },
        ]}
      />

      {mode === 'code' ? (
        <>
          <Text style={[type.body, { color: colors.grey }]}>
            Paisa works offline, so there is no server reset. Enter the recovery code you saved when you created your account to unlock your existing data and set a new password.
          </Text>
          <TextField label="Phone number" prefix="+91" value={phone} onChangeText={setPhone} keyboardType="phone-pad" error={recover.fieldErrors.phone} />
          <TextField label="Recovery code" value={code} onChangeText={setCode} autoCapitalize="characters" autoCorrect={false} placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-X" />
          <TextField label="New password" secure value={password} onChangeText={setPassword} autoComplete="new-password" error={recover.fieldErrors.newPassword} helper="At least 8 characters, not only digits." />
          <Checkbox checked={remember} onChange={setRemember} label="Keep me signed in on this phone" />
          {recover.formError ? <Banner tone="danger" text={recover.formError} /> : null}
        </>
      ) : (
        <>
          <Banner
            tone="danger"
            text="Without your password or recovery code, your encrypted vault cannot be decrypted by anyone. Resetting permanently erases that locked vault on this phone and creates a brand-new empty space with a new recovery code. Other local users on this phone are not affected."
          />
          <Button label="Restore from a backup instead" variant="secondary" icon="hard-drive-upload" onPress={() => navigation.navigate('Restore')} />
          <TextField label="Phone number" prefix="+91" value={phone} onChangeText={setPhone} keyboardType="phone-pad" error={erase.fieldErrors.phone} />
          <TextField label="New password" secure value={password} onChangeText={setPassword} autoComplete="new-password" error={erase.fieldErrors.newPassword} helper="At least 8 characters, not only digits." />
          <TextField label="Type ERASE to confirm" value={confirmPhrase} onChangeText={setConfirmPhrase} autoCapitalize="characters" autoCorrect={false} placeholder="ERASE" error={erase.fieldErrors.confirmPhrase} />
          <Checkbox checked={remember} onChange={setRemember} label="Keep me signed in on this phone" />
          {erase.formError ? <Banner tone="danger" text={erase.formError} /> : null}
        </>
      )}
    </Screen>
  );
}
