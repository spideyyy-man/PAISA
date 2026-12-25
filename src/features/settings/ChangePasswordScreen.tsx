import { useCallback, useState } from 'react';
import { validationError, type AppError } from '../../domain/errors';
import { err, type Result } from '../../shared/result';
import { Banner, Button, Screen, ScreenHeader, Segmented, TextField } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useSession } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';

/** S73. Needs the current password or the recovery code (SECURITY_MODEL §6). */
export function ChangePasswordScreen({ navigation }: AppScreen<'ChangePassword'>) {
  const { auth, vault } = useSession();
  const [mode, setMode] = useState<'password' | 'code'>('password');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const action = useCallback(async (): Promise<Result<void, AppError>> => {
    if (!auth || !vault) return err({ code: 'storage', message: 'Not signed in.' });
    // Asked here first: an empty field must not count as a wrong attempt.
    if (!current) return err(validationError({ current: mode === 'password' ? 'Enter your current password.' : 'Enter your recovery code.' }));
    if (next !== confirm) return err({ code: 'validation', message: 'Passwords do not match.', fieldErrors: { confirm: 'The passwords do not match.' } });
    return auth.changePassword({ userId: vault.userId, newPassword: next, ...(mode === 'password' ? { current } : { recoveryCode: current }) });
  }, [auth, vault, next, confirm, mode, current]);
  const { submit, busy, success, fieldErrors, formError, failures, reset } = useSubmit(action, () => navigation.goBack());
  return (
    <Screen footer={<Button label="Change password" onPress={submit} loading={busy} success={success} failures={failures} />}>
      <ScreenHeader title="Change password" onBack={navigation.goBack} />
      <Segmented label="Verify with" value={mode} onChange={(m) => { setMode(m); setCurrent(''); reset(); }} options={[{ value: 'password', label: 'Current password' }, { value: 'code', label: 'Recovery code' }]} />
      <TextField label={mode === 'password' ? 'Current password' : 'Recovery code'} secure={mode === 'password'} autoCapitalize={mode === 'code' ? 'characters' : 'none'} autoCorrect={false} autoComplete={mode === 'password' ? 'current-password' : 'off'} importantForAutofill={mode === 'password' ? 'auto' : 'no'} value={current} onChangeText={setCurrent} error={fieldErrors.current} />
      <TextField label="New password" secure value={next} onChangeText={setNext} autoComplete="new-password" error={fieldErrors.newPassword} helper="At least 8 characters, not only digits." />
      <TextField label="Confirm new password" secure value={confirm} onChangeText={setConfirm} autoComplete="new-password" error={fieldErrors.confirm} />
      {formError ? <Banner tone="danger" text={formError} /> : null}
      <Banner tone="info" icon="info" text="Backups made earlier still open with the password that was set when they were made." />
    </Screen>
  );
}
